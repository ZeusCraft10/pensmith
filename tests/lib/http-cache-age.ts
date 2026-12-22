// tests/lib/http-cache-age.ts — make the cached registry answers older.
//
// Not a test file (the runner collects only *.test.ts).

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from '../../bin/lib/atomic-write.js';
import { pensmithHttpCacheDir } from '../../bin/lib/paths.js';

/** One day, in milliseconds. */
export const DAY_MS = 24 * 3_600_000;

/**
 * Move every cached answer's save time back by `ms`, as if it had been asked
 * that long ago. Gives the number of answers aged, so a test can show that
 * there was something to age.
 */
export async function ageHttpCache(ms: number): Promise<number> {
  const dir = pensmithHttpCacheDir();
  const files = await readdir(dir);
  for (const name of files) {
    const file = path.join(dir, name);
    const envelope = JSON.parse(await readFile(file, 'utf8')) as { savedAt: string };
    envelope.savedAt = new Date(Date.parse(envelope.savedAt) - ms).toISOString();
    await atomicWriteFile(file, JSON.stringify(envelope));
  }
  return files.length;
}

/**
 * An age that puts a cached answer before this process started, yet within a
 * day: what an answer saved by an earlier run looks like. An hour and the
 * process's own age, so that a long-running test process cannot make the answer
 * look as if it had been saved by this run.
 */
export const BEFORE_THIS_RUN_MS = (): number => 3_600_000 + performance.now();
