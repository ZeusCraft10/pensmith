// tests/lib/export-fixture.test.ts
//
// A test that runs `done` once for each of several drafts reads the failing
// draft from the failure's message, so refusedDone and nothingExported open
// it with the case's label. Without a label the message is what done printed,
// or "nothing is exported".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { citingDraft, VISIBLE_ISLANDS_BIB } from './verify-cli.js';
import { compiledPaper, nothingExported, pathWithoutPandoc, refusedDone } from './export-fixture.js';

const KEY = 'islands';

/** A paper `done --format md` exports: its one section cites a recorded work. */
const exportablePaper = (): Promise<string> =>
  compiledPaper({
    title: 'Visible Islands',
    bib: VISIBLE_ISLANDS_BIB(KEY),
    sections: [{ slug: 'intro', title: 'Introduction', draft: citingDraft([KEY]), sources: [KEY] }],
  });

/** The message of the assertion that `check` fails with. */
function failureOf(check: () => unknown): string {
  try {
    check();
  } catch (err) {
    assert.ok(err instanceof assert.AssertionError, `a test failure, not a crash: ${String(err)}`);
    return err.message;
  }
  return assert.fail('the check passed');
}

test("refusedDone opens its failure with the case's label, then what done printed", async () => {
  const PATH = pathWithoutPandoc();
  const [labelled, plain] = await Promise.all([exportablePaper(), exportablePaper()]);
  // done exports this paper (exit 0), as a re-check that let a draft through would.
  const named = failureOf(() => refusedDone(labelled, 'md', { PATH }, 'a definition'));
  assert.ok(named.startsWith('a definition\npensmith done: exported '), named);
  assert.ok(named.includes(join(labelled, '.paper', 'export', 'DRAFT.md')), named);
  // With no label, the message opens with what done printed.
  const unnamed = failureOf(() => refusedDone(plain, 'md', { PATH }));
  assert.ok(unnamed.startsWith('pensmith done: exported '), unnamed);
  assert.ok(unnamed.includes(join(plain, '.paper', 'export', 'DRAFT.md')), unnamed);
});

test("nothingExported passes with no export folder or an empty one, and opens its failure with the case's label", () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-nothing-exported-'));
  nothingExported(root, 'a note');
  mkdirSync(join(root, '.paper', 'export'), { recursive: true });
  nothingExported(root, 'a note');
  writeFileSync(join(root, '.paper', 'export', 'DRAFT.md'), 'A draft.\n');
  assert.match(failureOf(() => nothingExported(root, 'a note')), /^a note: nothing is exported(?:\n|$)/);
  assert.match(failureOf(() => nothingExported(root)), /^nothing is exported(?:\n|$)/);
});
