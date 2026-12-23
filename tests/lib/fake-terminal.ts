// tests/lib/fake-terminal.ts — a terminal for a spawned CLI that has none.
//
// Not a test file (the runner collects only *.test.ts).

/**
 * A module to load with `node --import`: it makes the CLI see a terminal on
 * stdin and stderr while its stdin is a pipe the test writes the answer into.
 * With PENSMITH_PROMPT_MODE=numbered, done then asks the export question on
 * stderr and reads the answer from stdin, exactly as it does for a person at a
 * terminal.
 */
export const FAKE_TERMINAL_STDERR = 'data:text/javascript,process.stdin.isTTY=true;process.stderr.isTTY=true;';
