// tests/verify-citekey-extraction.test.ts — audit #2/#20 regression.
//
// The verifier must SEE every citation-shaped reference so an unrecognized one
// produces a BLOCKING verdict instead of silently vanishing. Before the fix, the
// Pass-1 extraction regex matched only lowercase-first BARE `[@key]` tokens, so
// uppercase keys, Pandoc locator forms, and multi-citation clusters produced NO
// verdict at all and passed every gate. This covers both the keys Pass 1 reads
// (through the citation grammar) and the end-to-end runPass1 fail-closed
// behavior.
//
// Offline only (cassettes + PENSMITH_NETWORK_TESTS unset). FABRICATED verdicts
// for keys absent from the bib are returned BEFORE any network call.

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pass1CitedKeys, runPass1 } from '../bin/lib/verify/pass1.js';
import { findQuotes, isSignalPrefix } from '../bin/lib/citation-grammar.js';
import { extractQuotes } from '../bin/lib/quote-extractor.js';

test('pass1CitedKeys: catches uppercase, locator, and multi-cite forms', () => {
  const md = [
    'Bare lowercase [@smith2020].',
    'Uppercase [@Vaswani2017].',
    'Locator [@jones2019, p. 5] and [@doe2021, pp. 10-15].',
    'Multi-cite [@a; @b] and [see @c; also @d].',
    'Email-like [contact me at name@host.com] must NOT match.',
  ].join('\n');

  const keys = pass1CitedKeys(md);
  // Every citation key, case + locator-stripped, deduped in order.
  assert.deepEqual(keys, [
    'smith2020', 'Vaswani2017', 'jones2019', 'doe2021', 'a', 'b', 'c', 'd',
  ]);
  // The email-style @host inside brackets is NOT a citation key.
  assert.ok(!keys.includes('host'), 'email-style name@host must not be extracted');
});

test('pass1CitedKeys: bare lowercase output is unchanged (no regression)', () => {
  assert.deepEqual(
    pass1CitedKeys('text [@smith2020] and [@jones-2019], [@smith2020] again'),
    ['smith2020', 'jones-2019'],
  );
});

test('runPass1 (audit #2): an uppercase citekey absent from the bib is FABRICATED, not invisible', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-extract-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  // Bib contains ONLY a lowercase entry; the draft cites an uppercase key plus a
  // locator-form fabricated key — both previously produced zero verdicts.
  const bib = [
    '@article{smith2020,',
    '  title = {A Real Source},',
    '  author = {Smith, Alice},',
    '  doi = {10.0000/real-source},',
    '  year = {2020},',
    '}',
    '',
  ].join('\n');
  const bibPath = join(root, '.paper', 'CITATIONS.bib');
  writeFileSync(bibPath, bib);
  const draftMd =
    '# Section\n\nEstablished work [@Vaswani2017] and [@madeupghost2099, pp. 10-15].\n';

  const results = await runPass1(draftMd, bibPath);
  const byKey = new Map(results.map((r) => [r.citekey, r]));
  assert.equal(byKey.get('Vaswani2017')?.verdict, 'FABRICATED', 'uppercase key not in bib must be FABRICATED');
  assert.equal(byKey.get('madeupghost2099')?.verdict, 'FABRICATED', 'locator-form key not in bib must be FABRICATED');
});

const QUOTED = 'attention mechanisms alone suffice for sequence transduction';

/** The keys each quotation of `md` is checked against, as the extractor reads them. */
const checkedKeys = (md: string): string[] => extractQuotes(md).map((q) => q.citekey);

test('extractQuotes: a work a bracket adds with a signal is not checked against the quotation', () => {
  for (const signal of ['see', 'see also', 'see, e.g.,', 'but see', 'cf.', 'compare', 'e.g.', 'also', 'contra', 'See also']) {
    assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [@a, p. 1; ${signal} @b].`), ['a'], signal);
    assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [${signal} @b; @a, p. 1].`), ['a'], signal);
  }
  // Each work with a signal is left out, and each without one is checked.
  assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [@a; see @b; @c; cf. @d].`), ['a', 'c']);
});

test('extractQuotes: a bracket with no signal, or with one on every work, is checked whole', () => {
  assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [@a, p. 1; @b].`), ['a', 'b']);
  assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [see @b].`), ['b']);
  assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [see @a; see also @b].`), ['a', 'b']);
  // A narrative citation has no bracket to add a work to.
  assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" @a [p. 1].`), ['a']);
});

test('extractQuotes: a prefix that is not a signal word does not exempt its work', () => {
  for (const prefix of ['as quoted in', 'i.e.', 'see generally', 'quoted in see', 'seen in']) {
    assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [@a, p. 1; ${prefix} @b].`), ['a', 'b'], prefix);
  }
});

test('extractQuotes: a work cited both with and without a signal is still checked', () => {
  assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [@a; see also @a].`), ['a']);
  assert.deepEqual(checkedKeys(`They wrote "${QUOTED}" [@a; see also @b; @b].`), ['a', 'b']);
});

test('extractQuotes: a quotation whose credit may have ended carries the works it is ambiguous with', () => {
  const ambiguous = (md: string): Array<[string, string[] | undefined]> =>
    extractQuotes(md).map((q) => [q.citekey, q.ambiguousWith ? [...q.ambiguousWith] : undefined]);
  // One entry per credited work, each marked with the later citation's works, never with its own.
  assert.deepEqual(ambiguous(`@a [p. 1] states the aim; "${QUOTED}", as [@b] notes.`), [['a', ['b']]]);
  assert.deepEqual(ambiguous(`[-@a; @c] state the aim; "${QUOTED}", as [@b; @c] notes.`), [['a', ['b']], ['c', ['b']]]);
  // A work the later bracket adds with a signal is not one of them.
  assert.deepEqual(ambiguous(`@a [p. 1] states the aim; "${QUOTED}", as [@b; see also @d] notes.`), [['a', ['b']]]);
  // Nothing to tell apart: no citation after the quotation, only the credited work, or no sign.
  assert.deepEqual(ambiguous(`@a [p. 1] states the aim; "${QUOTED}" is the claim.`), [['a', undefined]]);
  assert.deepEqual(ambiguous(`@a [p. 1] states the aim; "${QUOTED}", as [@a, p. 3] notes.`), [['a', undefined]]);
  assert.deepEqual(ambiguous(`@a [p. 1] states the aim, "${QUOTED}", as [@b] notes.`), [['a', undefined]]);
  assert.deepEqual(ambiguous(`@a [p. 1] states the aim; "${QUOTED}" [@b].`), [['b', undefined]]);
});

test('isSignalPrefix: only a prefix made wholly of signal words is one', () => {
  for (const p of ['see', 'see also', 'See also', 'see, also', 'cf.', 'compare', 'contra', 'but see', 'but see also', 'e.g.', 'see, e.g.,', 'also']) {
    assert.equal(isSignalPrefix(p), true, p);
  }
  for (const p of [undefined, '', 'i.e.', 'as quoted in', 'see generally', 'but', 'seen', 'in', 'quoted in see']) {
    assert.equal(isSignalPrefix(p), false, String(p));
  }
});

test('findQuotes keeps the whole bracket as the attribution; the signal prefixes stay on its items', () => {
  const [q] = findQuotes(`They wrote "${QUOTED}" [@a, p. 1; see also @b].`);
  assert.deepEqual(q?.citation?.items.map((i) => [i.key, i.prefix]), [['a', undefined], ['b', 'see also']]);
});
