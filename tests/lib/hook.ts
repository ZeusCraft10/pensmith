// tests/lib/hook.ts — run the plugin's hooks as Claude Code does.
//
// A hook entry runs as a subprocess with hook JSON on stdin: the SessionStart
// hook from its source, the guard from the bundle the plugin ships or from
// its source. Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtPluginFile, PLUGIN_DIR } from './built-plugin.js';
import { hookPayload, withToolPath } from './hook-payload.js';

const HOOKS_DIR = fileURLToPath(new URL('../../hooks/', import.meta.url));
// Absolute loader URL so the child can load tsx from any cwd.
const TSX_LOADER = import.meta.resolve('tsx');

export interface HookRun { status: number | null; stdout: string; stderr: string }

/** Start `node` with `args` in `cwd`, the hook input on stdin. A run that outlives `timeoutMs` is killed and has no status. */
function spawnNode(args: string[], cwd: string, stdin: string, env: NodeJS.ProcessEnv, timeoutMs = 30_000): HookRun {
  // SIGKILL: a process stuck in a blocking open does not act on SIGTERM.
  const res = spawnSync(process.execPath, args, { cwd, input: stdin, encoding: 'utf8', env, timeout: timeoutMs, killSignal: 'SIGKILL' });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

/** A command in backticks that only a `pensmith` on PATH could run; the hook's context must hold none. */
export const BARE_PENSMITH_COMMAND = /`pensmith(\s[^`]*)?`/;

/**
 * Run the hook in `processCwd` with `stdin`. CLAUDE_PROJECT_DIR is set only
 * from `projectDir`; `env` adds further variables. A hook that runs longer
 * than `timeoutMs` (default 30 s) is killed, and its status is null.
 */
export function runHook(opts: { processCwd: string; stdin: string; projectDir?: string; env?: Record<string, string>; timeoutMs?: number }): HookRun {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['CLAUDE_PROJECT_DIR'];
  if (opts.projectDir !== undefined) env['CLAUDE_PROJECT_DIR'] = opts.projectDir;
  Object.assign(env, opts.env);
  return spawnNode(['--import', TSX_LOADER, join(HOOKS_DIR, 'session-start.ts')], opts.processCwd, opts.stdin, env, opts.timeoutMs);
}

/** The JSON Claude Code gives the hook for a session in `cwd`. */
export function hookInput(cwd: string, source = 'startup', sessionId = 'test-session'): string {
  return JSON.stringify({
    session_id: sessionId,
    transcript_path: join(cwd, 'transcript.jsonl'),
    cwd,
    hook_event_name: 'SessionStart',
    source,
  });
}

/** Where a tool hook runs from: the bundle the plugin ships (`dist/guard.mjs`), a source entry in hooks/ (`guard.ts`), or a built hook at a path of the test's. */
export type HookScript = { built: string } | { source: string } | { file: string };

/**
 * Run a tool hook with `stdin`, the hook input as Claude Code gives it. The
 * process starts in `cwd` (a folder that has nothing to do with the call,
 * unless the test gives one). `pluginRoot` is the CLAUDE_PLUGIN_ROOT Claude
 * Code sets for a plugin's hook; without it the variable is not set, whatever
 * the shell this test runs from holds. `env` adds further variables.
 */
export function runToolHook(script: HookScript, stdin: string, opts: { cwd?: string; pluginRoot?: string; env?: Record<string, string> } = {}): HookRun {
  // `file` is a built hook elsewhere, such as in a copy of the plugin.
  const args = 'built' in script
    ? [builtPluginFile(PLUGIN_DIR, script.built)]
    : 'file' in script
      ? [script.file]
      : ['--import', TSX_LOADER, join(HOOKS_DIR, script.source)];
  const env: NodeJS.ProcessEnv = { ...process.env, ...opts.env };
  delete env['CLAUDE_PLUGIN_ROOT'];
  if (opts.pluginRoot !== undefined) env['CLAUDE_PLUGIN_ROOT'] = opts.pluginRoot;
  return spawnNode(args, opts.cwd ?? tmpdir(), stdin, env);
}

/** What a PreToolUse hook answered: `none` when it left the call to Claude Code's own permissions. */
export interface ToolDecision { decision: 'allow' | 'deny' | 'none'; reason: string }

/**
 * Read a PreToolUse hook's answer. A decision is exit 0 with one JSON frame
 * on stdout and nothing else anywhere: with `onFailure: "block"` any other
 * exit code blocks the call whatever was printed.
 */
export function toolDecision(run: HookRun): ToolDecision {
  assert.equal(run.status, 0, `a decision is given with exit 0; stderr: ${run.stderr}`);
  assert.equal(run.stderr, '', 'a decision prints nothing on stderr');
  if (run.stdout === '') return { decision: 'none', reason: '' };
  const frame = JSON.parse(run.stdout) as { hookSpecificOutput?: Record<string, unknown> };
  assert.deepEqual(Object.keys(frame), ['hookSpecificOutput'], run.stdout);
  const out = frame.hookSpecificOutput!;
  assert.deepEqual(Object.keys(out).sort(), ['hookEventName', 'permissionDecision', 'permissionDecisionReason'], run.stdout);
  assert.equal(out['hookEventName'], 'PreToolUse');
  const decision = out['permissionDecision'];
  assert.ok(decision === 'allow' || decision === 'deny', `permissionDecision is ${String(decision)}`);
  const reason = out['permissionDecisionReason'];
  assert.ok(typeof reason === 'string' && reason.length > 0, 'a decision gives its reason');
  return { decision, reason };
}

/** The recorded inputs of a worker agent's two calls: a write of its answer, and a read of its brief (tests/fixtures/hook-payloads/). */
const WORKER_CALLS = { write: 'pretooluse-write-worker-output.json', read: 'pretooluse-read-worker-brief.json' } as const;

/**
 * What the plugin's guard, as it ships (`dist/guard.mjs`), answers the worker
 * agent's `tool` call on `file`, made in the project folder `project`.
 */
export function workerGuardDecision(project: string, tool: keyof typeof WORKER_CALLS, file: string): ToolDecision['decision'] {
  return toolDecision(runToolHook({ built: 'dist/guard.mjs' }, JSON.stringify(withToolPath(hookPayload(WORKER_CALLS[tool], { project }), file)))).decision;
}

/**
 * What the plugin's guard, as it ships (`dist/guard.mjs`), answers the main
 * session's write of `file`, made in the project folder `project`: the recorded
 * call of a write of an answers file (tests/fixtures/hook-payloads/), pointed at `file`.
 */
export function mainWriteDecision(project: string, file: string): ToolDecision['decision'] {
  return toolDecision(runToolHook({ built: 'dist/guard.mjs' }, JSON.stringify(withToolPath(hookPayload('pretooluse-write-main-answers.json', { project }), file)))).decision;
}

/** The context the SessionStart hook hands Claude Code: stdout is one line, the hook's JSON frame. */
export function parseContext(stdout: string): string {
  const lines = stdout.trim().split('\n');
  assert.equal(lines.length, 1, `hook stdout must be exactly one JSON line, got:\n${stdout}`);
  const frame = JSON.parse(lines[0]!) as {
    hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
  };
  assert.equal(frame.hookSpecificOutput?.hookEventName, 'SessionStart');
  const ctx = frame.hookSpecificOutput?.additionalContext;
  assert.equal(typeof ctx, 'string', 'additionalContext must be a string');
  return ctx!;
}
