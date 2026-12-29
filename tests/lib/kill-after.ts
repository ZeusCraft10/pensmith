// tests/lib/kill-after.ts — loaded into a CLI process with `node --import`:
// kills it, as a power cut would, right after it has removed the file of the
// paper that PENSMITH_TEST_KILL_AFTER names (a path below `.paper/`).
//
// Not a test file (the runner collects only *.test.ts).

import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const below = process.env['PENSMITH_TEST_KILL_AFTER'];
if (below !== undefined) {
  const named = path.join('.paper', ...below.split('/'));
  const rm = fsp.rm;
  fsp.rm = async (file, options) => {
    await rm(file, options);
    if (String(file).endsWith(named)) process.kill(process.pid, 'SIGKILL');
  };
  syncBuiltinESMExports();
}
