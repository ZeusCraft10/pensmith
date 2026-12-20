// tests/lib/named-pipe.ts — a named pipe where a paper file belongs.
//
// A pipe nobody reads or writes blocks any open of it, so the tests of what
// the engine does with one share how they make it and when they are skipped.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

/** The option of a test of a named pipe: skipped where there is no mkfifo (Windows has no such pipe in a folder). */
export const POSIX = { skip: process.platform === 'win32' ? 'a named pipe in a folder is a POSIX facility' : false };

/** Make a named pipe at `file`. */
export function makePipe(file: string): void {
  const r = spawnSync('mkfifo', [file]);
  assert.equal(r.status, 0, `mkfifo: ${r.stderr}`);
}
