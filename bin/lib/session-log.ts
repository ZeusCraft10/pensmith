// bin/lib/session-log.ts — JSONL session logger (ARCH-16 / D-49 / D-50 / D-51 / D-52).
//
// Single chokepoint for all phase-1 logging output. Every record on disk has
// shape `{at, kind, run_id, ...payload}` per D-49. No `ts`/`level`/`msg`/`ctx`
// field names appear anywhere — payload is spread inline so downstream
// replay (D-53) can read fields directly.
//
// Threat model (mitigated):
//   T-01-06 (PII to disk)        — every string field redacted via redactPii (W8)
//   T-01-07 (secrets in logs)    — every object field redacted via redactKeys (W8)
//   T-01-LOG-01 (unbounded log)  — D-51 size-based rotation at 50 MB, depth=3
//   T-01-LOG-02 (partial line)   — atomic append (W2 — D-04); oversize lines truncated
//   T-01-LOG-03 (spillover leak) — spill payload built FROM the redacted record;
//                                  no raw payload bypasses redaction
//
// Imports (allowed): node:fs, node:path, node:crypto, ./atomic-write.js,
// ./pii.js, ./paths.js. Nothing else.
//
// run_id source (D-64): Per RESEARCH §V3 line 972, crypto.randomUUID() is
// explicitly accepted as a substitute for ULID. We have no `ulid` dep —
// using the Node built-in keeps the dep list lean and is uniqueness-equivalent
// for our purposes (per-handle identifier, not a secret, not sortable
// requirement).

import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicAppendFile, atomicRename, atomicWriteFile, isDryRun, removePath } from './atomic-write.js';
import { redactKeys, deepRedactPii } from './pii.js';
import { isFolder, paperDir, pensmithDataDir, pensmithSessionsDir, projectRoot } from './paths.js';

// ---------------------------------------------------------------------------
// Public types (per D-49 / D-50 / D-51 / D-52).
// ---------------------------------------------------------------------------

export type Kind =
  | 'prompt'
  | 'response'
  | 'tool_call'
  | 'tool_result'
  | 'cost'
  | 'event'
  | 'warn'
  | 'error';

export interface SessionLogger {
  prompt(payload: Record<string, unknown>): void;
  response(payload: Record<string, unknown>): void;
  toolCall(payload: Record<string, unknown>): void;     // wire `kind` = 'tool_call'
  toolResult(payload: Record<string, unknown>): void;   // wire `kind` = 'tool_result'
  cost(payload: Record<string, unknown>): void;
  event(payload: Record<string, unknown>): void;
  warn(payload: Record<string, unknown>): void;
  error(payload: Record<string, unknown>): void;
  child(bindings: Record<string, unknown>): SessionLogger;
  close(): Promise<void>;
}

export interface OpenSessionLogOptions {
  scope?: 'paper' | 'global' | 'auto';   // default 'auto'
  cwd?: string;                          // override for tests
  maxBytes?: number;                     // default 50 * 1024 * 1024 (D-51)
  maxBackups?: number;                   // default 3 (D-51)
  maxRecordBytes?: number;               // default 16 * 1024 (D-50)
}

// ---------------------------------------------------------------------------
// Constants (D-50, D-51).
// ---------------------------------------------------------------------------

const MAX_LOG_BYTES = 50 * 1024 * 1024;   // D-51 — 50 MB rotation threshold
const MAX_BACKUPS = 3;                    // D-51 — last 3 rotated files kept
const MAX_RECORD_BYTES = 16 * 1024;       // D-50 — per-record size limit
const HEAD_TAIL_BYTES = 4 * 1024;         // D-50 — head + tail slice when truncating

// ---------------------------------------------------------------------------
// D-52 stderr mirror (module-scope): the CLI's --show-prompts calls
// setMirrorPromptsToStderr(true). With it on, complete() hands every prompt
// to mirrorPrompt before it is sent (to stderr only: complete() writes none
// into SESSION.log), and every kind:'prompt' log record is also echoed to
// stderr as it is logged (mirrorIfPrompt).
// ---------------------------------------------------------------------------

let mirrorPromptsToStderr = false;

export function setMirrorPromptsToStderr(enabled: boolean): void {
  mirrorPromptsToStderr = !!enabled;
}

/** With --show-prompts, the prompt about to be sent to `model` for `role`, in full on stderr. */
export function mirrorPrompt(
  role: string,
  model: string,
  system: string,
  messages: ReadonlyArray<{ role: string; content: string }>,
): void {
  if (!mirrorPromptsToStderr) return;
  process.stderr.write(
    `[prompt role=${role} model=${model}]\n--- system ---\n${system}\n` +
      messages.map((m) => `--- ${m.role} ---\n${m.content}\n`).join('') + '[end prompt]\n',
  );
}

// ---------------------------------------------------------------------------
// Path resolution (D-50).
//
// 'paper'  — paperDir(cwd)/SESSION.log
// 'global' — pensmithDataDir()/session.log  (lowercase intentional)
// 'auto'   — paper if cwd/.paper exists as a directory, else global
//
// Note: paperDir() does NOT throw — it just joins root + '.paper'. The
// PLAN snippet's try/catch on paperDir is therefore inert. We instead
// stat the candidate path (isFolder) and fall back to global when it's not a
// directory. Documented in 01-09-SUMMARY.md as a Rule 3 deviation.
// ---------------------------------------------------------------------------

interface ResolvedRoot {
  logFile: string;
  spillRoot: string;
}

/** The file name of a paper's own session log, and of the global one (lowercase intentional). */
const PAPER_LOG = 'SESSION.log';
const GLOBAL_LOG = 'session.log';

/** The paper's `.paper/` folder when `cwd` has one: where scope 'auto' logs. Null where it logs globally. */
function paperFolderOf(cwd: string): string | null {
  const candidate = paperDir(cwd);
  return isFolder(candidate) ? candidate : null;
}

function resolveRoot(scope: NonNullable<OpenSessionLogOptions['scope']>, cwd: string): ResolvedRoot {
  let root: string;
  let useGlobalName = false;

  if (scope === 'paper') {
    root = paperDir(cwd);
  } else if (scope === 'global') {
    root = pensmithDataDir();
    useGlobalName = true;
  } else {
    // 'auto' — paper if .paper/ exists as a directory; else global
    const folder = paperFolderOf(cwd);
    if (folder !== null) {
      root = folder;
    } else {
      root = pensmithDataDir();
      useGlobalName = true;
    }
  }

  const logFile = path.join(root, useGlobalName ? GLOBAL_LOG : PAPER_LOG);
  // The global log's spill folder is the one the file-tool guard protects, so
  // it is asked for by the same function and the two cannot drift apart. A
  // paper's spill folder lies inside `.paper/`, which the guard covers whole.
  const spillRoot = useGlobalName ? pensmithSessionsDir() : path.join(root, 'sessions');
  return { logFile, spillRoot };
}

/**
 * The session log a command run in `cwd` writes to: the paper's own
 * (`.paper/SESSION.log`) when `cwd` has a `.paper/` folder, else the global
 * one. A dry run names it from here, so for the global one it names no file:
 * where that lives is not resolved (it can fail where the dry run need not).
 */
export function sessionLogTarget(cwd: string): { global: false; file: string } | { global: true } {
  const folder = paperFolderOf(cwd);
  return folder === null ? { global: true } : { global: false, file: path.join(folder, PAPER_LOG) };
}

// ---------------------------------------------------------------------------
// Record construction (D-49 — `{at, kind, run_id, ...payload}`).
//
// Order:
//   1. Merge bindings + payload (payload wins on key clash).
//   2. redactKeys(merged) — produces a fresh structurally-cloned object
//      (per W8 — uses Object.create(null) containers internally; we receive
//      it as a fresh container we may mutate in place). Replaces VALUES
//      under SENSITIVE key names (authorization, token, secret, …) at
//      ANY depth.
//   3. deepRedactPii per key — recurses into every string leaf at any depth
//      so PII (phone, email, SSN, name, …) under non-sensitive nested keys
//      is also redacted (HARD-03 / T-15-03). Includes top-level strings.
//   4. Return `{at, kind, run_id, ...redactedFields}`.
// ---------------------------------------------------------------------------

interface BaseRecord {
  at: string;          // ISO-8601 — new Date().toISOString()
  kind: Kind;
  run_id: string;
  [key: string]: unknown;
}

function buildRecord(
  kind: Kind,
  payload: Record<string, unknown>,
  bindings: Record<string, unknown>,
  run_id: string,
): BaseRecord {
  const merged: Record<string, unknown> = { ...bindings, ...payload };
  const safe = redactKeys(merged) as Record<string, unknown>;

  // Two-stage redaction (HARD-03 / T-15-03):
  //   Stage 1 — redactKeys (above): replaces VALUES under SENSITIVE key names
  //             (authorization, token, secret, api_key, …) at ANY depth via
  //             walkAndRedact's recursion. Already done by redactKeys().
  //   Stage 2 — deepRedactPii (below): walks EVERY remaining string leaf at
  //             any depth and applies redactPii so PII (email, phone, SSN,
  //             name, …) under non-sensitive nested keys is also redacted.
  //             Top-level strings are included — deepRedactPii handles them
  //             identically to the old top-level-only loop.
  // The spill payload in writeLineOrTruncate is built FROM the `record`
  // returned below, which already incorporates both stages — no raw payload
  // ever bypasses redaction (invariant T-01-LOG-03 preserved).
  for (const k of Object.keys(safe)) {
    safe[k] = deepRedactPii(safe[k]);
  }

  return {
    at: new Date().toISOString(),
    kind,
    run_id,
    ...safe,
  };
}

// ---------------------------------------------------------------------------
// Truncation + spillover (D-50).
//
// If the serialized line exceeds maxRecordBytes:
//   1. Spill the FULL redacted record via atomicWriteFile to
//      `${spillRoot}/${run_id}/${seq}.json` (best-effort).
//   2. Build a TRUNCATED replacement line with shape:
//        { at, kind, run_id, head, tail, truncated: true, spilled_to }
//      where head/tail are HEAD_TAIL_BYTES slices of the stringified
//      payload (i.e. the record minus {at, kind, run_id}).
//   3. Return the truncated line for the main log.
// ---------------------------------------------------------------------------

interface SeqRef {
  value: number;
}

async function writeLineOrTruncate(
  spillRoot: string,
  run_id: string,
  seqRef: SeqRef,
  record: BaseRecord,
  maxRecordBytes: number,
): Promise<string> {
  const line = JSON.stringify(record) + '\n';
  const sizeBytes = Buffer.byteLength(line, 'utf8');
  if (sizeBytes <= maxRecordBytes) return line;

  // Oversize: separate header from payload.
  const { at, kind, run_id: rid, ...payload } = record;
  const seq = seqRef.value++;
  const spillFile = path.join(spillRoot, run_id, `${seq}.json`);
  try {
    await atomicWriteFile(spillFile, JSON.stringify(record, null, 2) + '\n');
  } catch {
    /* spill is best-effort; truncated line still written */
  }

  const stringified = JSON.stringify(payload);
  const head = stringified.slice(0, HEAD_TAIL_BYTES);
  const tail = stringified.slice(-HEAD_TAIL_BYTES);
  // Path written into the line is RELATIVE to the log file's parent so
  // it's grep-friendly and not host-specific. The spill folder lies directly
  // in that parent, and its name is read from the folder the file went to.
  const spillRel = `${path.basename(spillRoot)}/${run_id}/${seq}.json`;
  const truncated: BaseRecord = {
    at,
    kind,
    run_id: rid,
    head,
    tail,
    truncated: true,
    spilled_to: spillRel,
  };
  return JSON.stringify(truncated) + '\n';
}

// ---------------------------------------------------------------------------
// In-flight write chain.
//
// Methods on SessionLogger return void synchronously (callers don't await),
// but writes are async via atomicAppendFile. We serialize them on a single
// promise chain so concurrent calls don't interleave appends. The second
// arg to .then() ensures one rejection doesn't break the chain.
// ---------------------------------------------------------------------------

let chain: Promise<void> = Promise.resolve();

function enqueue(work: () => Promise<void>): void {
  chain = chain.then(work, work);
}

// ---------------------------------------------------------------------------
// Module-level flush.
//
// `chain` is the single module-scope write queue shared by EVERY logger handle
// (each handle's close() awaits the same `chain`). closeSessionLog() drains
// that queue without needing a handle, so a short-lived process (such as the
// SessionStart hook) can flush before it exits. If no logger ever opened, `chain`
// is the initial resolved promise, so this resolves immediately. enqueue()
// installs `work` as both fulfil + reject handlers so a prior rejected write
// never breaks the chain — awaiting it here therefore never rejects.
// ---------------------------------------------------------------------------

export async function closeSessionLog(): Promise<void> {
  await chain;
}

// ---------------------------------------------------------------------------
// Rotation (D-51 — 50 MB threshold, 3 backups).
//
// Algorithm (highest-numbered slot first; Windows-rename safe):
//   For maxBackups=3:
//     - unlink .3 (drop oldest; a folder there is never deleted)
//     - rename .2 → .3
//     - rename .1 → .2
//     - rename current → .1
//
// Each step swallows ENOENT/EACCES/EPERM. Logger never throws.
// ---------------------------------------------------------------------------

async function maybeRotate(filePath: string, maxBytes: number, maxBackups: number): Promise<void> {
  if (maxBackups < 1) return;
  try {
    const st = await fs.promises.stat(filePath);
    if (st.size <= maxBytes) return;

    // Through the write chokepoint, so no step goes through a link in .paper/.
    for (let i = maxBackups; i >= 1; i--) {
      const src = i === 1 ? filePath : `${filePath}.${i - 1}`;
      const dst = `${filePath}.${i}`;
      if (i === maxBackups) {
        try {
          // Only a file: a folder in this slot is not a backup, so it stays.
          await removePath(dst, { recursive: false });
        } catch {
          /* a folder, refused (a link in .paper/) or not allowed: keep it */
        }
      }
      try {
        await atomicRename(src, dst);
      } catch {
        /* ENOENT ok — empty backup slot */
      }
    }
  } catch {
    /* logger must never throw */
  }
}

// ---------------------------------------------------------------------------
// Stderr mirror helper (D-52).
//
// Only kind === 'prompt' records mirror. Mirror is in addition to the
// file write, not a replacement. Runs synchronously before the async
// file write so the caller doesn't race the queue.
// ---------------------------------------------------------------------------

function mirrorIfPrompt(record: BaseRecord): void {
  if (!mirrorPromptsToStderr) return;
  if (record.kind !== 'prompt') return;
  try {
    process.stderr.write(
      `[prompt ${record.at} ${record.run_id}] ${JSON.stringify(record, null, 2)}\n`,
    );
  } catch {
    /* never throw from logger */
  }
}

// ---------------------------------------------------------------------------
// Public API.
// ---------------------------------------------------------------------------

export function openSessionLog(opts: OpenSessionLogOptions = {}): SessionLogger {
  const scope = opts.scope ?? 'auto';
  const cwd = opts.cwd ?? projectRoot();
  const maxBytes = opts.maxBytes ?? MAX_LOG_BYTES;
  const maxBackups = opts.maxBackups ?? MAX_BACKUPS;
  const maxRecordBytes = opts.maxRecordBytes ?? MAX_RECORD_BYTES;
  const { logFile, spillRoot } = resolveRoot(scope, cwd);

  // run_id: per-handle unique identifier. Per D-64 we have no `ulid` dep —
  // crypto.randomUUID() (UUIDv4) per RESEARCH §V3 (line 972).
  const run_id = randomUUID();
  // Per-handle monotonic counter for spill files. Shared with child() loggers.
  const seqRef: SeqRef = { value: 0 };

  function makeLogger(bindings: Record<string, unknown>): SessionLogger {
    function emit(kind: Kind, payload: Record<string, unknown>): void {
      const record = buildRecord(kind, payload, bindings, run_id);
      // Mirror BEFORE async write so it's synchronous from caller's POV.
      mirrorIfPrompt(record);
      // A dry run changes no file, the log included.
      if (isDryRun()) return;
      enqueue(async () => {
        try {
          const line = await writeLineOrTruncate(
            spillRoot,
            run_id,
            seqRef,
            record,
            maxRecordBytes,
          );
          await atomicAppendFile(logFile, line);
          await maybeRotate(logFile, maxBytes, maxBackups);
        } catch {
          /* swallow — logger must never throw */
        }
      });
    }

    return {
      prompt: (p) => emit('prompt', p),
      response: (p) => emit('response', p),
      toolCall: (p) => emit('tool_call', p),
      toolResult: (p) => emit('tool_result', p),
      cost: (p) => emit('cost', p),
      event: (p) => emit('event', p),
      warn: (p) => emit('warn', p),
      error: (p) => emit('error', p),
      child: (b) =>
        makeLogger({
          ...bindings,
          ...(redactKeys(b) as Record<string, unknown>),
        }),
      close: async () => {
        await chain;
      },
    };
  }

  return makeLogger({});
}
