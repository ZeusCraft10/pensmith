// scripts/test-env.mjs — the variables the test runner never passes on.
//
// Claude Code sets these for the commands it runs, and pensmith reads them
// (bin/lib/host.ts keeps the same list for the product). The runner is a plain
// script and cannot import that TypeScript file; tests/harness-env.test.ts
// fails when the two lists differ. scripts/tier1-e2e.mjs removes the same
// variables from the environment of the Claude Code session it starts.

export const HOST_ENV_VARS = ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID'];
