// tests/lib/edit-on-touch.ts — an edit the user saves while a command runs,
// loaded into the CLI process with `node --import`.
//
// The first time the process looks at the file PENSMITH_TEST_TOUCH names (it
// asks whether it exists, stats it or reads it), PENSMITH_TEST_EDIT_TEXT is
// written to PENSMITH_TEST_EDIT_FILE, as if the user had saved an edit at
// that moment. A test names a file the command first looks at between the two
// steps it wants the edit to fall between.
//
// Not a test file (the runner collects only *.test.ts).

import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const touch = process.env['PENSMITH_TEST_TOUCH'];
const file = process.env['PENSMITH_TEST_EDIT_FILE'];
const text = process.env['PENSMITH_TEST_EDIT_TEXT'];
if (!touch || !file || text === undefined) throw new Error('edit-on-touch: PENSMITH_TEST_TOUCH, PENSMITH_TEST_EDIT_FILE and PENSMITH_TEST_EDIT_TEXT are all needed');

const target = path.resolve(touch);
const write = fs.writeFileSync;
let edited = false;
const onTouch = (p: unknown): void => {
  if (edited || typeof p !== 'string' || path.resolve(p) !== target) return;
  edited = true;
  write(file, text);
};

const node = fs as unknown as Record<'existsSync' | 'lstatSync' | 'statSync' | 'readFileSync', (p: unknown, ...rest: unknown[]) => unknown>;
for (const name of ['existsSync', 'lstatSync', 'statSync', 'readFileSync'] as const) {
  const real = node[name];
  node[name] = (p: unknown, ...rest: unknown[]): unknown => {
    onTouch(p);
    return real(p, ...rest);
  };
}
// ESM imports of node:fs see the wrapped functions too.
syncBuiltinESMExports();
