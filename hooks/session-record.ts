// hooks/session-record.ts — what pensmith's hooks write about a Claude Code session.
//
// One JSON file per session, `<data folder>/sessions/<session id>.json`. The
// hooks are its only writers; the engine reads it (bin/lib/host.ts) and takes
// from it that the hooks are running, what the user answered in the question
// dialog (capture.ts) and, later, what they typed. The plugin's guard keeps
// Claude's file tools off the folder.
//
// Every hook writes through mergeSessionRecord, so the merge rule is one:
// under the record's lock, read what is kept, change only the keys the hook
// owns, keep every other key (another hook's), and put the whole file in
// place at once. A record that cannot be believed is replaced by a new one,
// which says nothing the user did. A record of another schema version is one
// of those, so keys a later plugin adds are kept only while it keeps the
// version.
//
// Its imports stay small: every hook bundles it, and no hook may reach the
// network.

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, readdirOrNullSync, removePath } from '../bin/lib/atomic-write.js';
import { readSessionRecord, type SessionRecord } from '../bin/lib/host.js';
import { stubFor, withLock } from '../bin/lib/lock.js';
import { isSessionId, pensmithSessionRecord, pensmithSessionsDir } from '../bin/lib/paths.js';

/**
 * Whether this plugin's hooks record the answers given in the question dialog
 * (capture.ts, on AskUserQuestion in hooks.json). The engine holds a question
 * for the dialog only where this is true: with it true and no hook to record
 * an answer, nobody could answer.
 */
const DIALOG_CAPTURE = true;

/** A hook does not stall a session for another's write. */
const LOCK_TIMEOUT_MS = 2000;

/** How long a record of a session that has not started, resumed or compacted since is kept. */
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** Change the record of the session `id` with `change`, starting a new one when none is kept. */
export async function mergeSessionRecord(id: string, change: (record: SessionRecord) => SessionRecord): Promise<void> {
  const file = pensmithSessionRecord(id);
  await withLock(
    file,
    async () => {
      const kept = readSessionRecord(id) ?? { $schemaVersion: 1, session_id: id, hooks: true, dialog_capture: DIALOG_CAPTURE, yolo: false, asked: [], answers: [] };
      await atomicWriteFile(file, `${JSON.stringify(change(kept))}\n`);
    },
    { timeoutMs: LOCK_TIMEOUT_MS },
  );
}

/**
 * The session's start hook ran, for `source` (startup, resume, clear,
 * compact, fork): the hooks are running, as this version of the plugin has them. A
 * typed --yolo lasts through a compaction, which goes on with the same work,
 * and through nothing else: a flag typed before a resume, a clear or a branch, or in
 * a way this version does not know, must not approve anything now.
 */
export function recordSessionStart(id: string, source: string): Promise<void> {
  return mergeSessionRecord(id, (record) => ({
    ...record,
    dialog_capture: DIALOG_CAPTURE,
    yolo: source === 'compact' && record.yolo,
  }));
}

/** What a hook says when a typed --yolo could be neither cleared nor removed with its record. */
export const YOLO_MAY_STAND = 'pensmith: a typed --yolo may still be in force; type /pensmith to clear it.';

/**
 * A write that should have cleared a typed --yolo did not happen (the lock was
 * held too long, the disk is full, the folder refuses new files), so the
 * record is removed, which needs neither the lock nor space. The session then
 * has no record, as far as every gate can tell. True when that failed too and
 * the record still says the user typed --yolo.
 */
export async function removeUnclearedRecord(id: string): Promise<boolean> {
  try {
    await removePath(pensmithSessionRecord(id), { recursive: false });
    return false;
  } catch {
    return readSessionRecord(id)?.yolo === true;
  }
}

/** The session id in the name of a record, or of the temporary file of a write of one that was cut short; else null. */
function recordId(name: string): string | null {
  const id = /^([^.]+)\.json(?:\.[0-9a-f]+\.tmp)?$/.exec(name)?.[1];
  return isSessionId(id) ? id : null;
}

/**
 * Remove the records nobody has written for a week, but never the one of the
 * session `current`. A file is taken for a record by its name alone
 * (`<id>.json`, or the temporary file of a write of it), whatever it holds.
 * The folder also holds folders of the session log: those are left alone, as
 * is a file of any other name.
 */
export async function pruneSessionRecords(current: string): Promise<void> {
  const dir = pensmithSessionsDir();
  const oldest = Date.now() - KEPT_MS;
  for (const name of readdirOrNullSync(dir) ?? []) {
    const id = recordId(name);
    if (id === null || id === current) continue;
    const file = path.join(dir, name);
    try {
      const stat = lstatSync(file);
      if (stat.isDirectory() || stat.mtimeMs >= oldest) continue;
      // The record's lock stub goes with it: one is made for every session. It
      // is named by the record's real path, so it is found before the record goes.
      const stub = await stubFor(pensmithSessionRecord(id));
      await removePath(file, { recursive: false });
      await removePath(stub, { recursive: false });
    } catch {
      // Gone already, or not ours to remove: the next session start tries again.
    }
  }
}
