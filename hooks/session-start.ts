#!/usr/bin/env node
// hooks/session-start.ts — the plugin's SessionStart hook (bundled to
// plugin/dist/hook.mjs).
//
// Claude Code runs this at session start, resume, /clear, compaction and a
// branch (`fork`) in every project where the plugin is enabled. In every one it writes the
// session's record in pensmith's data folder (session-record.ts), so that the
// CLI can tell that the hooks are running, and removes old records. Outside a
// paper workspace it prints nothing (but for a typed --yolo it could not clear)
// and touches nothing in the project. Inside
// one it prints a single JSON frame whose
// hookSpecificOutput.additionalContext tells Claude where the paper stands.
//
// stdout is the hook protocol channel: empty, or exactly one JSON line.
// Diagnostics go to stderr. The hook always exits 0 so it can never block a
// session from starting.

import path from 'node:path';
import { isSessionId, paperOfHookFolder } from '../bin/lib/paths.js';
import { pruneSessionRecords, recordSessionStart, removeUnclearedRecord, YOLO_MAY_STAND } from './session-record.js';

const STDIN_TIMEOUT_MS = 1000;

/** Read the hook's JSON input; resolves to '' when there is none. */
function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    let data = '';
    const done = (): void => {
      clearTimeout(timer);
      process.stdin.removeAllListeners();
      process.stdin.pause();
      resolve(data);
    };
    const timer = setTimeout(done, STDIN_TIMEOUT_MS);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: string) => {
      data += chunk;
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
  });
}

/** The hook input's keys the hook reads; {} for input that is no JSON object. */
function parseInput(raw: string): { cwd?: unknown; session_id?: unknown; source?: unknown } {
  try {
    const input: unknown = JSON.parse(raw);
    return input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  } catch {
    return {};
  }
}

/** The session's project directory: hook input `cwd`, then CLAUDE_PROJECT_DIR, then our own cwd. */
function projectDirFrom(cwd: unknown): string {
  if (typeof cwd === 'string' && path.isAbsolute(cwd)) return cwd;
  const envDir = process.env['CLAUDE_PROJECT_DIR'];
  if (envDir && path.isAbsolute(envDir)) return envDir;
  return process.cwd();
}

const skipped = (what: string, err: unknown): void => {
  process.stderr.write(`[pensmith session-start] ${what}: ${err instanceof Error ? err.message : String(err)}\n`);
};

/**
 * Write the session's record and drop old ones. Before anything about a
 * paper, and with or without one: a new paper must not look as if the hooks
 * were off. A record that cannot be written leaves the context as it is,
 * except where it was to clear a typed --yolo: then it is removed, and the
 * result says when even that left the flag standing. A compaction clears
 * nothing, so its record stays.
 */
async function keepRecord(sessionId: unknown, source: string): Promise<string | null> {
  if (!isSessionId(sessionId)) return null;
  try {
    await recordSessionStart(sessionId, source);
  } catch (err) {
    skipped('the session record was not kept', err);
    return source !== 'compact' && (await removeUnclearedRecord(sessionId)) ? YOLO_MAY_STAND : null;
  }
  try {
    await pruneSessionRecords(sessionId);
  } catch (err) {
    skipped('old session records were not removed', err);
  }
  return null;
}

async function say(additionalContext: string): Promise<void> {
  const frame = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } };
  await new Promise<void>((resolve) => process.stdout.write(JSON.stringify(frame) + '\n', () => resolve()));
}

async function main(): Promise<void> {
  const input = parseInput(await readStdin());
  const source = typeof input.source === 'string' ? input.source : '';
  const warning = await keepRecord(input.session_id, source);
  // The gate: the paper the session is in, found as the CLI finds it (a
  // session opened in a subfolder of a paper is in that paper). A .paper/
  // that holds no file of pensmith's is another tool's, or empty, and the
  // CLI there says there is no paper; the hook says nothing.
  const root = paperOfHookFolder(projectDirFrom(input.cwd));
  if (root === null) {
    // Said with no paper too: the flag would hold in any paper the session goes to.
    if (warning !== null) await say(warning);
    return;
  }

  // Load the router only for paper projects, and resolve paths the way the
  // CLI does when it runs from the paper's folder.
  process.chdir(root);
  const { buildSessionContext } = await import('./session-context.js');
  const stands = await buildSessionContext(root, source, process.env['CLAUDE_PLUGIN_ROOT'], isSessionId(input.session_id) ? input.session_id : null);
  await say(warning === null ? stands : `${warning} ${stands}`);
}

try {
  await main();
} catch (err) {
  skipped('skipped', err);
}
process.exit(0);
