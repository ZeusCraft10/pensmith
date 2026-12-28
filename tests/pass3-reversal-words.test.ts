// tests/pass3-reversal-words.test.ts — an ellipsis or a bracket may not turn a
// quotation against its source.
//
// The matcher watched plain negations only, so an ellipsis that left out
// "failed to" or "rarely", and a bracket that put "[much]" for "little",
// "[hardly]" or "[unintuitive]" into a quotation, were found word for word and
// Pass 3 gave OK for the opposite of what the source says.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchQuote } from '../bin/lib/verify/quote-match.js';
import { FAITHFUL, REVERSALS } from './lib/reversal-quotations.js';
import { verificationMd, verifySection, VISIBLE_ISLANDS_BIB, WROCHNA_NOTE_BIB } from './lib/verify-cli.js';

/** The faithful quotations the matcher refuses: what each drops is in the clause it quotes. */
const REFUSED = [
  // A bracket inside a word keeps its letters, so "recommend[ed]" is not "recommends".
  'a changed tense',
  // A set-off aside that opens as no clause of its own.
  '"few expected" dropped',
  '"with little fanfare" dropped',
  '"a few" dropped from the clause',
  '"with little delay" dropped',
  'a lead bracket after "failed" with no comma',
  '"but failed" clause with no comma',
  '"with few exceptions" dropped',
  '"in no small part" dropped',
  '"results not shown" dropped',
  // Its own predicate could not be told from the main one: more stands between.
  'a second aside after the clause with the watched word',
  // Past verbs after the clause read as its list, or a noun list does.
  'a "which rarely attended" clause, then two more past verbs',
  'a "little backing" clause, then three past verbs',
  'a "lack access" clause, then "rely on ... and"',
];

test('a quotation reversed by an elided or bracketed word is not found, and the reason names the word', () => {
  for (const [label, source, quote, word] of REVERSALS) {
    const r = matchQuote(quote, source);
    assert.equal(r.found, false, label);
    assert.ok(r.reason.includes(`"${word}`), `${label}: ${r.reason}`);
  }
});

test('a refused quotation is found once it is typed as the reason says', () => {
  const refused = REVERSALS.map(([label, source, quote]) => ({ label, source, quote }))
    .concat(FAITHFUL.filter(([label]) => REFUSED.includes(label)).map(([label, source, quote]) => ({ label, source, quote })));
  for (const { label, source, quote } of refused) {
    const { reason } = matchQuote(quote, source);
    const whole = /type "([^"]+)" whole, or paraphrase/.exec(reason);
    if (whole && !/\.\.\.|\[/.test(quote)) {
      // The reason names the whole word: the quotation as typed, with that word.
      const retyped = quote.replace(/^\S+/, whole[1]!);
      assert.equal(matchQuote(retyped, source).found, true, `${label}: ${retyped}`);
    } else {
      assert.match(reason, /type the passage whole, without the ellipsis or the bracket, or paraphrase/, label);
      // The passage whole, without its full stop.
      assert.equal(matchQuote(source.replace(/\.$/, ''), source).found, true, label);
    }
  }
});

test('a bracket at the edge does not reach across a number for a watched word, nor pass over one', () => {
  const source = 'In the second arm not 12 patients improved on the treatment.';
  for (const quote of ['[All] patients improved on the treatment', '[Not all] patients improved on the treatment']) {
    assert.equal(matchQuote(quote, source).found, false, quote);
  }
});

test('faithful quotations with an ellipsis or a bracket are found, but for those listed', () => {
  assert.ok(FAITHFUL.length >= 60, `${FAITHFUL.length} faithful quotations`);
  const refused = FAITHFUL.filter(([, source, quote]) => !matchQuote(quote, source).found).map(([label]) => label);
  assert.deepEqual(refused, REFUSED);
});

test('the reason of a quotation found across a gap says which', () => {
  const source = 'The clinic, which opened in the spring, now serves four villages in the valley.';
  const reason = (quote: string): string => matchQuote(quote, source).reason;
  assert.equal(reason('The clinic, which opened in the spring'), 'found word for word');
  assert.equal(reason('... now serves four villages'), 'found word for word');
  assert.equal(reason('[T]he clinic, which opened [sic] in the spring'), 'found word for word');
  assert.equal(reason('The clinic ... now serves four villages'), 'found, with an elided passage');
  assert.equal(reason('[The practice] now serves four villages'), 'found, with a bracketed insertion');
  assert.equal(reason('The clinic ... now serves [several] villages'), 'found, with an elided passage and a bracketed insertion');
});

// ---------------------------------------------------------------------------
// Through `pensmith verify`, on the recorded PDFs of two arXiv works
// ---------------------------------------------------------------------------

const BIB = VISIBLE_ISLANDS_BIB('islands') + WROCHNA_NOTE_BIB;
const verify = (quote: string, key: string): ReturnType<typeof verifySection> =>
  verifySection(`# Introduction\n\nThe authors write that "${quote}" [@${key}].\n`, BIB);

test('verify blocks a bracket that turns the source round, and names the word', () => {
  for (const [key, quote, word] of [
    ['wrochna2022', 'The problem with applying this directly is that there may be [few] disjoint', 'few'],
    ['islands', 'In this paper, we [hardly] study a relaxed version of this question', 'hardly'],
    ['islands', 'Unfortunately, Theorem 2 shows that this is not [impossible]', 'impossible'],
    ['islands', 'Unfortunately, Theorem 2 shows that this is not [im] possible', 'im'],
    ['islands', '[Fortunately], Theorem 2 shows that this is not possible', 'Fortunately'],
  ] as const) {
    const v = verify(quote, key);
    assert.equal(v.status, 2, v.out);
    assert.equal(v.record.status, 'failed', v.out);
    assert.deepEqual(v.record.quotes.map((q) => q.verdict), ['NOT_FOUND'], v.out);
    assert.ok(v.record.quotes[0]!.reason.includes(`"${word}"`), v.record.quotes[0]!.reason);
  }
});

test('verify passes a faithful ellipsis and bracket, and records what was bridged', () => {
  const v = verify('In this paper, we study ... by replacing [the] holes with visible islands', 'islands');
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), ['OK'], v.out);
  assert.match(v.record.quotes[0]!.reason, /^quote found, with an elided passage and a bracketed insertion, checked against /);
  // The heading claims no more than the rows under it do.
  assert.match(verificationMd(v), /^## Pass-3 \(quote integrity, deterministic\)$/m);
});
