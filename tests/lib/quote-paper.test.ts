// tests/lib/quote-paper.test.ts — a quotation paper is built once and copied, and a build that failed is not kept.
//
// quotePaper builds its paper once for each text and hands every caller a copy.
// A build that failed (a verify that timed out, a registry answer that was not
// recorded) failed the test that asked for it, and the next call built again.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VerificationRecordSchema } from '../../bin/lib/verify/verification-record.js';
import { quotePaper } from './quote-paper.js';

/** The variables `os.tmpdir()` reads: the first on POSIX, the other two on Windows. */
const TEMP_VARIABLES = ['TMPDIR', 'TMP', 'TEMP'] as const;

/** `fn`, run while the temp folder is one that does not exist: whatever makes a folder there fails, as a build that could not finish does. */
async function withNoTempFolder<T>(fn: () => Promise<T>): Promise<T> {
  const missing = join(mkdtempSync(join(tmpdir(), 'pensmith-no-temp-')), 'missing');
  const before = TEMP_VARIABLES.map((name) => process.env[name]);
  for (const name of TEMP_VARIABLES) process.env[name] = missing;
  try {
    return await fn();
  } finally {
    TEMP_VARIABLES.forEach((name, i) => {
      const value = before[i];
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    });
  }
}

const SECTION = join('.paper', 'sections', '01-intro');

test('a paper that could not be built is built again by the next call, not failed again with the same error', async () => {
  await assert.rejects(withNoTempFolder(() => quotePaper()), { code: 'ENOENT' });

  // The folder is back: the paper is built, verified and compiled by the real commands.
  const root = await quotePaper();
  const record = VerificationRecordSchema.parse(JSON.parse(readFileSync(join(root, SECTION, 'VERIFICATION.json'), 'utf8')));
  assert.equal(record.status, 'unverifiable');
  assert.deepEqual(record.quotes.map((q) => q.verdict), ['PDF_UNAVAILABLE']);
});

test('each call gets a folder of its own, so a test may change the paper it is given', async () => {
  const [first, second] = [await quotePaper(), await quotePaper()];
  assert.notEqual(first, second);
  const draft = (root: string): string => readFileSync(join(root, SECTION, 'DRAFT.md'), 'utf8');
  const original = draft(second);
  writeFileSync(join(first, SECTION, 'DRAFT.md'), 'changed\n');
  assert.equal(draft(second), original);
});
