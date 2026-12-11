// bin/lib/host.ts — whether Claude Code started this process.
//
// Inside Claude Code the user's own session does the writing, so pensmith
// calls no model there, with or without an API key. This file is the one place
// that reads Claude Code's variables to tell.

/**
 * The variables Claude Code sets for the commands it runs, that pensmith
 * reads. The test harness removes exactly these (scripts/run-tests.mjs,
 * tests/lib/cli-env.ts), so that no test depends on the session it is run
 * from; nothing else removes them.
 */
export const HOST_ENV_VARS = ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID'] as const;

/**
 * True when Claude Code started this process: a command its Bash tool runs
 * (for a subagent too), a hook, or a terminal it opened. Either variable is
 * enough: CLAUDECODE is the documented one, CLAUDE_CODE_CHILD_SESSION is set
 * for tool and hook processes only.
 */
export function insideClaudeCode(): boolean {
  return process.env['CLAUDECODE'] === '1' || process.env['CLAUDE_CODE_CHILD_SESSION'] === '1';
}
