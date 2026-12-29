// tests/quote-credit-corpus.test.ts — which quotations are checked or blocked,
// in note style and in author-date style.
//
// Each row of fixtures/quote-credit-forms.json is a short draft. `caught`: a
// quotation a citation is meant for, which must be checked against the cited
// work or block. `pass`: ordinary writing, in which nothing is checked or
// blocked. `cost`: ordinary writing that is checked or blocked all the same,
// which README names. `limit`: a form let through, which README names too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { extractQuotes, uncreditedQuotes } from '../bin/lib/quote-extractor.js';

interface Row {
  want: 'caught' | 'pass' | 'cost' | 'limit';
  style: 'note' | 'author-date';
  form: string;
  md: string;
}

const ROWS = JSON.parse(readFileSync(new URL('./fixtures/quote-credit-forms.json', import.meta.url), 'utf8')) as Row[];

const acted = (md: string): boolean => extractQuotes(md).some((q) => q.citekey !== '') || uncreditedQuotes(md).length > 0;

test('the corpus has rows enough each way, in both styles', () => {
  for (const style of ['note', 'author-date'] as const) {
    for (const want of ['caught', 'pass'] as const) {
      assert.ok(ROWS.filter((r) => r.style === style && r.want === want).length >= 60, `${style} ${want}`);
    }
  }
});

for (const [want, checked, what] of [
  ['caught', true, 'every quotation a citation is meant for is checked or blocked'],
  ['pass', false, 'ordinary writing is neither checked nor blocked'],
  ['cost', true, 'the known costs stay as README names them'],
  ['limit', false, 'the forms let through stay as README names them'],
] as const) {
  test(what, () => {
    const wrong = ROWS.filter((r) => r.want === want && acted(r.md) !== checked).map((r) => `${r.style}, ${r.form}: ${r.md}`);
    assert.deepEqual(wrong, []);
  });
}
