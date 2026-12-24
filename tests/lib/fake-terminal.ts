// tests/lib/fake-terminal.ts — a terminal for a spawned CLI that has none.
//
// Not a test file (the runner collects only *.test.ts).

import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isolatedCliEnv } from './cli-env.js';

const PENSMITH_TS = fileURLToPath(new URL('../../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

/**
 * A module to load with `node --import`: it makes the CLI see a terminal on
 * stdin and stderr while its stdin is a pipe the test writes the answer into.
 * With PENSMITH_PROMPT_MODE=numbered, done then asks the export question on
 * stderr and reads the answer from stdin, exactly as it does for a person at a
 * terminal.
 */
export const FAKE_TERMINAL_STDERR = 'data:text/javascript,process.stdin.isTTY=true;process.stderr.isTTY=true;';

/**
 * The real CLI run with `args` in the paper at `root`, at that terminal, with
 * `answer` piped in for its prompt: no model and no provider key, on the
 * recorded registry answers.
 */
export function runAtTerminal(root: string, args: readonly string[], answer: string): SpawnSyncReturns<string> {
  const env = isolatedCliEnv({
    ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: undefined, GPTZERO_API_KEY: undefined,
    PENSMITH_NO_LLM: '1', PENSMITH_OFFLINE: undefined, PENSMITH_TEST_CASSETTES: '1', PENSMITH_PROMPT_MODE: 'numbered',
  });
  return spawnSync(process.execPath, ['--import', FAKE_TERMINAL_STDERR, '--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd: root, env, encoding: 'utf8', input: answer, stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000,
  });
}
