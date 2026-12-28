#!/usr/bin/env node
// hooks/session-start.ts — the plugin's SessionStart hook (bundled to
// plugin/dist/hook.mjs).
//
// Claude Code runs this at session start, resume, /clear and compaction in
// every project where the plugin is enabled. In every one it writes the
// session's record in pensmith's data folder (session-record.ts), so that the
// CLI can tell that the hooks are running, and removes old records. Outside a
// paper workspace it prints nothing and touches nothing in the project. Inside
// one it prints a single JSON frame whose
// hookSpecificOutput.additionalContext tells Claude where the paper stands.
//
// stdout is the hook protocol channel: empty, or exactly one JSON line.
// Diagnostics go to stderr. The hook always exits 0 so it can never block a
// session from starting.

import path from 'node:path';
import { findPaperRoot, isSessionId, realPath } from '../bin/lib/paths.js';
import { pruneSessionRecords, recordSessionStart } from './session-record.js';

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
 * were off. A record that cannot be written leaves the context as it is.
 */
async function keepRecord(sessionId: unknown, source: string): Promise<void> {
  if (!isSessionId(sessionId)) return;
  try {
    await recordSessionStart(sessionId, source);
    await pruneSessionRecords(sessionId);
  } catch (err) {
    skipped('the session record was not kept', err);
  }
}

async function main(): Promise<void> {
  const input = parseInput(await readStdin());
  const source = typeof input.source === 'string' ? input.source : '';
  await keepRecord(input.session_id, source);
  // The gate: the paper the session is in, found as the CLI finds it (a
  // session opened in a subfolder of a paper is in that paper). A .paper/
  // that holds no file of pensmith's is another tool's, or empty, and the
  // CLI there says there is no paper; the hook says nothing. The CLI stands
  // in the real folder, so a folder reached through a link is resolved first.
  const root = findPaperRoot(realPath(projectDirFrom(input.cwd)));
  if (root === null) return;

  // Load the router only for paper projects, and resolve paths the way the
  // CLI does when it runs from the paper's folder.
  process.chdir(root);
  const { buildSessionContext } = await import('./session-context.js');
  const additionalContext = await buildSessionContext(root, source, process.env['CLAUDE_PLUGIN_ROOT']);
  const frame = { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext } };
  await new Promise<void>((resolve) => process.stdout.write(JSON.stringify(frame) + '\n', () => resolve()));
}

try {
  await main();
} catch (err) {
  skipped('skipped', err);
}
process.exit(0);
