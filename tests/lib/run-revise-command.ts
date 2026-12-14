// tests/lib/run-revise-command.ts — the standalone `revise` command, run as a
// process of its own (tests/revise-command.test.ts).
//
// No verb dispatches bin/cli/revise.ts, so the CLI cannot reach it. This is
// the main module that stands in for the dispatcher: it runs the command on
// the process's arguments with citty's runCommand, and reports a failure the
// command throws as bin/pensmith.ts reports a verb's (reportFailure: a typed
// refusal is one line and its exit code, not a stack trace). The command's
// own writes to stdout and stderr and the exit code are what the test reads.
//
// Not a test file (the runner collects only *.test.ts).

import { runCommand } from 'citty';
import { reviseCommand } from '../../bin/cli/revise.js';
import { reportFailure } from '../../bin/lib/failure.js';

try {
  await runCommand(reviseCommand, { rawArgs: process.argv.slice(2) });
} catch (e) {
  if (!reportFailure(e)) throw e;
}
