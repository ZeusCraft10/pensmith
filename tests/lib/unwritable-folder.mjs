// tests/lib/unwritable-folder.mjs — a preload that makes one folder refuse writes.
//
// A hook that cannot write the session's record must still not leave a typed
// --yolo behind. A test cannot take write access away from a folder it owns
// when it runs as root, so the process under test is given a folder that
// refuses: loaded through NODE_OPTIONS (`--import <file URL>`), every new file
// opened for writing below PENSMITH_TEST_UNWRITABLE fails as on a full disk,
// and with PENSMITH_TEST_UNREMOVABLE=1 nothing below it can be removed either.
//
// Not a test file (the runner collects only *.test.ts).

import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const folder = process.env.PENSMITH_TEST_UNWRITABLE;
if (folder) {
  const below = (p) => typeof p === 'string' && path.resolve(p).startsWith(path.resolve(folder) + path.sep);
  const refusal = (code) => Promise.reject(Object.assign(new Error(`${code}: refused by the test`), { code }));
  const { open, rm } = fs.promises;
  fs.promises.open = (p, flags, ...rest) => (below(p) && flags !== undefined && flags !== 'r' ? refusal('ENOSPC') : open(p, flags, ...rest));
  if (process.env.PENSMITH_TEST_UNREMOVABLE === '1') fs.promises.rm = (p, ...rest) => (below(p) ? refusal('EACCES') : rm(p, ...rest));
  syncBuiltinESMExports();
}
