// tests/lib/hang-in-open.ts — a preload (`node --import`) that stops the process
// in a blocking open of the named pipe PENSMITH_TEST_HANG_PIPE names, as a read
// of a pipe where a paper file belongs does.
//
// The CLI has handlers for SIGTERM (its lock library's exit hooks), and a thread
// blocked in open() cannot run them, so SIGTERM does not end the process: only
// SIGKILL does. The handler here stands in for those, so the test of a time
// limit does not depend on which of them are loaded by then.
//
// It is a preload and exports nothing.
//
// Not a test file (the runner collects only *.test.ts).

import { readFileSync, writeSync } from 'node:fs';

process.on('SIGTERM', () => undefined);
writeSync(2, 'hang-in-open: blocked\n');
readFileSync(process.env['PENSMITH_TEST_HANG_PIPE']!);
