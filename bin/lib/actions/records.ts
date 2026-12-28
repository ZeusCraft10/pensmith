// bin/lib/actions/records.ts — the engine's records of the agent actions it issued, and where they are kept.
//
// What a record is (its schema), the files an action's brief and answer are
// in, and the reads of them: the records of one scope, the one for an id,
// whether an action is open for some work, and whether its answer is
// written. Reading only, and light: the router (bin/lib/router.ts) asks
// whether a section's draft is the answer of an action it has open, and it
// is bundled into the SessionStart hook, so this file cannot import what
// issues an action (store.ts), which would bring every role and the guard
// with it. store.ts re-exports all of this, and writes the records.

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { readdirOrNullSync } from '../atomic-write.js';
import { readJsonRecord } from '../json-record.js';
import {
  WORK_BRIEF,
  actionRecordFile,
  actionRecordsDir,
  actionScopeKey,
  actionSectionScopesDir,
  actionWorkDir,
  parseActionId,
  parseSectionDirName,
  workOutputName,
} from '../paths.js';
import { HEX64 } from '../verify/verification-record.js';
import type { RoleRequest } from './roles.js';

export const ActionRecordSchema = z.object({
  $schemaVersion: z.literal(1),
  id: z.string().min(1),
  type: z.literal('agent'),
  role: z.string().min(1),
  /** The section the action is for; null for the paper as a whole. */
  section: z.object({ n: z.number().int().min(1), slug: z.string().min(1), folder: z.string().min(1) }).strict().nullable(),
  /** The name of the action's work folder. */
  token: z.string().regex(/^[0-9a-f]{32}$/),
  status: z.enum(['open', 'accepted', 'failed', 'superseded']),
  attempt: z.number().int().min(1),
  max_attempts: z.number().int().min(1),
  /** Of the nonce the current attempt's brief gives. */
  nonce_sha256: HEX64,
  /** Of BRIEF.md as the engine wrote it for the current attempt. */
  brief_sha256: HEX64,
  /** Of the current attempt's prompt: the JSON array of its system and user text. */
  prompt_sha256: HEX64,
  /** How long those two texts are, which is how they are read back out of the brief. */
  prompt: z.object({ system_chars: z.number().int().min(0).nullable(), user_chars: z.number().int().min(0) }).strict(),
  /**
   * Hashes of what the prompt was made from, and of the first attempt's
   * prompt itself (bindingOf); an answer is used only while they all still match.
   */
  binding: z.record(HEX64),
  /** The paper's files the prompt was made from, relative to the paper's folder. */
  inputs: z.array(z.string().min(1)),
  /** Whether the action does again what was already done. */
  force: z.boolean(),
  /** The outline author's: whether the counterargument section the intake asks for was waived. Absent for any other action. */
  no_counter: z.boolean().optional(),
  /** What the role put aside at issue, to put back if no answer is accepted. */
  restore: z.string().nullable(),
  /** The problems of each refused answer. They may quote the answer, so they are shown to nobody but the next attempt. */
  refused: z.array(z.object({ attempt: z.number().int().min(1), problems: z.array(z.string()) }).strict()),
  /** Of the answer that was accepted. */
  output_sha256: HEX64.nullable(),
  issued_at: z.string().min(1),
  closed_at: z.string().min(1).nullable(),
}).strict();

export type ActionRecord = z.infer<typeof ActionRecordSchema>;

// ---- where things are ----

export const folderOf = (record: Pick<ActionRecord, 'section'>): string | null => record.section?.folder ?? null;

/** The file `record` is kept in. */
export function recordFile(paperRoot: string, record: Pick<ActionRecord, 'id' | 'section'>): string {
  return actionRecordFile(record.id, folderOf(record), paperRoot);
}

/** The action's work folder. */
export function workDir(paperRoot: string, record: Pick<ActionRecord, 'token' | 'section'>): string {
  return actionWorkDir(record.token, folderOf(record), paperRoot);
}

/** The brief of the action's current attempt. Every attempt's is written to this one name. */
export function briefFile(paperRoot: string, record: Pick<ActionRecord, 'token' | 'section'>): string {
  return path.join(workDir(paperRoot, record), WORK_BRIEF);
}

/** The file the action's current attempt is answered in. */
export function outputFile(paperRoot: string, record: Pick<ActionRecord, 'token' | 'section' | 'attempt'>): string {
  return path.join(workDir(paperRoot, record), workOutputName(record.attempt));
}

/**
 * Whether an answer is written at `output`, the output path of an action's
 * current attempt: a file, reached through no link, with something in it.
 * Whether it is an answer that can be used is submit's to say.
 */
export function answerWritten(output: string): boolean {
  try {
    const stat = lstatSync(output);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * The record of the action `id` in one scope's folder (a section's folder
 * name, or null for the paper's own), or null when there is none that can be
 * read there. A record is the action its file is named for, in the scope its
 * folder is named for.
 */
function recordIn(paperRoot: string, id: string, sectionFolder: string | null): ActionRecord | null {
  const parsed = parseActionId(id);
  if (parsed === null || parsed.scope !== (sectionFolder === null ? null : actionScopeKey(sectionFolder))) return null;
  const record = readJsonRecord(actionRecordFile(id, sectionFolder, paperRoot), ActionRecordSchema);
  return record !== null && record.id === id && folderOf(record) === sectionFolder ? record : null;
}

/** The record of the action with this id, or null when there is none that can be read. */
export function readActionRecord(paperRoot: string, id: string): ActionRecord | null {
  // An id says which scope its record is under: the paper's own, or the section whose folder it names (a long folder name by actionScopeKey).
  const parsed = parseActionId(id);
  if (parsed === null) return null;
  if (parsed.scope === null) return recordIn(paperRoot, id, null);
  for (const folder of sectionScopeFolders(paperRoot)) {
    if (actionScopeKey(folder) !== parsed.scope) continue;
    const record = recordIn(paperRoot, id, folder);
    if (record !== null) return record;
  }
  return null;
}

/** The folders of the sections that have records, by their own names. */
export function sectionScopeFolders(paperRoot: string): string[] {
  return (readdirOrNullSync(actionSectionScopesDir(paperRoot)) ?? []).filter((name) => parseSectionDirName(name) !== null);
}

/** Every record of one scope: a section's folder name, or null for the paper's own. */
export function scopeRecords(paperRoot: string, sectionFolder: string | null): ActionRecord[] {
  const dir = actionRecordsDir(sectionFolder, paperRoot);
  return (readdirOrNullSync(dir) ?? [])
    .filter((name) => name.endsWith('.json'))
    .map((name) => recordIn(paperRoot, name.slice(0, -'.json'.length), sectionFolder))
    .filter((r): r is ActionRecord => r !== null);
}

/** Every record of the paper: its own, and each section's. */
export function allActionRecords(paperRoot: string): ActionRecord[] {
  return [null, ...sectionScopeFolders(paperRoot)].flatMap((folder) => scopeRecords(paperRoot, folder));
}

/** Oldest issue first. */
export const byIssue = (a: ActionRecord, b: ActionRecord): number => a.issued_at.localeCompare(b.issued_at) || a.id.localeCompare(b.id);

/** The actions that are open, the one issued first first. */
export const openActionRecords = (paperRoot: string): ActionRecord[] => allActionRecords(paperRoot).filter((r) => r.status === 'open').sort(byIssue);

/** The record last issued for `role` in one scope (a section's folder name, or null), or null. */
export function lastRecord(paperRoot: string, role: string, sectionFolder: string | null): ActionRecord | null {
  return scopeRecords(paperRoot, sectionFolder).filter((r) => r.role === role).sort(byIssue).at(-1) ?? null;
}

/** The open records of one scope that are `role`'s: a section's folder name, or null for the paper's own. */
export function openRecordsOf(paperRoot: string, role: string, sectionFolder: string | null): ActionRecord[] {
  return scopeRecords(paperRoot, sectionFolder).filter((r) => r.status === 'open' && r.role === role);
}

/** Whether `record` was issued for work asked with `request`'s `force` and, for the outline author, its waiver. */
export function sameRequest(record: ActionRecord, request: Pick<RoleRequest, 'force' | 'noCounter'>): boolean {
  return record.force === request.force && (record.no_counter === true) === (request.noCounter === true);
}

/**
 * Whether an action of `role`, asked with `force` and, for the outline
 * author, under the waiver `noCounter`, is open in one scope: a section's
 * folder name, or null for the paper's own.
 */
export function hasOpenAction(paperRoot: string, role: string, sectionFolder: string | null, force: boolean, noCounter = false): boolean {
  return openRecordsOf(paperRoot, role, sectionFolder).some((r) => sameRequest(r, { force, noCounter }));
}

/** Whether `record`'s current attempt has its answer written. A record whose work folder cannot be named has none. */
function hasWrittenAnswer(paperRoot: string, record: ActionRecord): boolean {
  try {
    return answerWritten(outputFile(paperRoot, record));
  } catch {
    return false;
  }
}

/**
 * Whether an action of `role`, asked as hasOpenAction asks it, is open in one
 * scope and has its current attempt's answer written: work whose answer is
 * waiting to be handed in, by `submit` or by the terminal's own step.
 */
export function hasAnsweredAction(paperRoot: string, role: string, sectionFolder: string | null, force: boolean, noCounter = false): boolean {
  return openRecordsOf(paperRoot, role, sectionFolder).some((r) => sameRequest(r, { force, noCounter }) && hasWrittenAnswer(paperRoot, r));
}
