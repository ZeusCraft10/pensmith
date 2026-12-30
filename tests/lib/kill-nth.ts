// tests/lib/kill-nth.ts — loaded into a CLI process with `node --import`: kills
// it, as a power cut would, right after its Nth change of a file below
// `.paper/` (PENSMITH_TEST_KILL_NTH), and writes the changes it saw, in order,
// to PENSMITH_TEST_KILL_SEEN, so that a test can kill after each in turn. Or it
// kills right after one named file of the paper is removed
// (PENSMITH_TEST_KILL_AFTER, a path below `.paper/`).
//
// A change is a file renamed into place, removed, or appended to. The locks
// are kept outside the paper, so none is counted.
//
// Not a test file (the runner collects only *.test.ts).

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';

const nth = Number(process.env['PENSMITH_TEST_KILL_NTH'] ?? '0');
const seenFile = process.env['PENSMITH_TEST_KILL_SEEN'];
const below = process.env['PENSMITH_TEST_KILL_AFTER'];
const named = below === undefined ? undefined : path.join('.paper', ...below.split('/'));

if (nth > 0 || seenFile !== undefined || named !== undefined) {
  const writeSeen = fs.writeFileSync;
  const seen: string[] = [];
  const changed = (file: unknown): void => {
    const parts = String(file).split(path.sep);
    const at = parts.lastIndexOf('.paper');
    if (at === -1) return;
    seen.push(parts.slice(at + 1).join('/'));
    if (seenFile !== undefined) writeSeen(seenFile, JSON.stringify(seen));
    if (seen.length === nth) process.kill(process.pid, 'SIGKILL');
  };
  const { rename, rm, unlink, open } = fsp;
  fsp.rename = async (from, to) => {
    await rename(from, to);
    changed(to);
  };
  fsp.rm = async (file, options) => {
    await rm(file, options);
    if (named !== undefined && String(file).endsWith(named)) process.kill(process.pid, 'SIGKILL');
    changed(file);
  };
  fsp.unlink = async (file) => {
    await unlink(file);
    changed(file);
  };
  fsp.open = (async (file: fs.PathLike, flags?: string | number, mode?: fs.Mode) => {
    const handle = await open(file, flags, mode);
    if (flags === 'a' || (typeof flags === 'number' && (flags & fs.constants.O_APPEND) !== 0)) {
      const close = handle.close.bind(handle);
      handle.close = async () => {
        await close();
        changed(file);
      };
    }
    return handle;
  }) as typeof fsp.open;
  syncBuiltinESMExports();
}
