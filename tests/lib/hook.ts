// tests/lib/hook.ts — run the plugin's SessionStart hook as Claude Code does.
//
// The real hook entry runs as a subprocess with hook JSON on stdin. Not a
// test file (the runner collects only *.test.ts).

import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('../../hooks/session-start.ts', import.meta.url));
// Absolute loader URL so the child can load tsx from any cwd.
const TSX_LOADER = import.meta.resolve('tsx');

export interface HookRun { status: number | null; stdout: string; stderr: string }

/** A command in backticks that only a `pensmith` on PATH could run; the hook's context must hold none. */
export const BARE_PENSMITH_COMMAND = /`pensmith(\s[^`]*)?`/;

/**
 * Run the hook in `processCwd` with `stdin`. CLAUDE_PROJECT_DIR is set only
 * from `projectDir`; `env` adds further variables.
 */
export function runHook(opts: { processCwd: string; stdin: string; projectDir?: string; env?: Record<string, string> }): HookRun {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['CLAUDE_PROJECT_DIR'];
  if (opts.projectDir !== undefined) env['CLAUDE_PROJECT_DIR'] = opts.projectDir;
  Object.assign(env, opts.env);
  const res = spawnSync(process.execPath, ['--import', TSX_LOADER, HOOK], {
    cwd: opts.processCwd,
    input: opts.stdin,
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

/** The JSON Claude Code gives the hook for a session in `cwd`. */
export function hookInput(cwd: string, source = 'startup'): string {
  return JSON.stringify({
    session_id: 'test-session',
    transcript_path: join(cwd, 'transcript.jsonl'),
    cwd,
    hook_event_name: 'SessionStart',
    source,
  });
}
