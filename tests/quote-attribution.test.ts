// tests/quote-attribution.test.ts — which work a quotation is checked against,
// through the real `pensmith verify` on recorded works.
//
// A quotation is checked against the work its sentence credits. Two readings
// of a sentence that cites two works used to let a quotation of the wrong work
// pass and to block a correct one:
//
//   - a work credited before the quotation (`@key`, `[-@key]`) lost it to a
//     citation later in the same sentence, so Wrochna's words credited to
//     Leuchtner were checked against Wrochna and verified, and Leuchtner's own
//     words were checked against Wrochna and blocked;
//   - a bracket that adds a `see also` work had the quotation checked against
//     that work too.
//
// The recordings are arXiv's PDFs of "A Note on Visible Islands"
// (arXiv:2109.00022) and "A note on hardness of promise hypergraph colouring"
// (arXiv:2205.14719), both under tests/fixtures/cassettes/oa-pdf.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifySection, VISIBLE_ISLANDS_BIB, type VerifiedSection } from './lib/verify-cli.js';

const WROCHNA_BIB =
  '@misc{wrochna2022,\n  title = {A note on hardness of promise hypergraph colouring},\n  author = {Wrochna, Marcin},\n' +
  '  year = {2022},\n  eprint = {2205.14719},\n  archiveprefix = {arXiv}\n}\n';
const BIB = VISIBLE_ISLANDS_BIB('islands') + WROCHNA_BIB;

// Page 1 of each paper, word for word.
const WROCHNA_SAYS = 'Thus instead of a more quantitative analysis, we use only constants everywhere';
const ISLANDS_SAYS = 'In this paper, we study a relaxed version of this question by replacing holes with visible islands';

const verify = (sentence: string): VerifiedSection => verifySection(`# Introduction\n\n${sentence}\n`, BIB);

/** Each quotation row as [citekey, verdict]. */
const rows = (v: VerifiedSection): Array<[string, string]> => v.record.quotes.map((q) => [q.citekey, q.verdict]);

test('Wrochna\'s words credited to Leuchtner by [-@key] are checked against Leuchtner, and blocked', () => {
  const v = verify(`Leuchtner and colleagues [-@islands, p. 1] close by announcing that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed', v.out);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], v.out);
  assert.match(v.record.quotes[0]!.reason, /arxiv\.org\/pdf\/2109\.00022/);
});

test('Wrochna\'s words credited to Leuchtner by a narrative @key are checked against Leuchtner, and blocked', () => {
  const v = verify(`@islands [p. 1] closes by announcing that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed', v.out);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], v.out);
  assert.match(v.record.quotes[0]!.reason, /arxiv\.org\/pdf\/2109\.00022/);
});

test('Leuchtner\'s own words, credited to him before the quotation, are not blocked against a work cited after', () => {
  const v = verify(`Leuchtner and colleagues [-@islands, p. 1] open with the observation that "${ISLANDS_SAYS}", a view later echoed [@wrochna2022].`);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified', v.out);
  assert.deepEqual(rows(v), [['islands', 'OK']], v.out);
});

test('a citation right after the closing mark still wins over one before the quotation', () => {
  const v = verify(`Building on [@wrochna2022], Leuchtner and colleagues wrote "${ISLANDS_SAYS}" [@islands].`);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(rows(v), [['islands', 'OK']], v.out);
});

test('a plain parenthetical citation before the quotation does not take it from a later one', () => {
  const v = verify(`Prior work [@wrochna2022] differs from the note's aim, "${ISLANDS_SAYS}", as stated in [@islands].`);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(rows(v), [['islands', 'OK']], v.out);
});

test('a see-also work in the quotation\'s own bracket is not checked against the quotation', () => {
  const v = verify(`The authors state that "${ISLANDS_SAYS}" [@islands, p. 1; see also @wrochna2022].`);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified', v.out);
  assert.deepEqual(rows(v), [['islands', 'OK']], v.out);
});

test('a work cited in the same bracket with no prefix is still checked, and blocks a quotation it does not hold', () => {
  const v = verify(`The authors state that "${ISLANDS_SAYS}" [@islands, p. 1; @wrochna2022].`);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rows(v).sort(), [['islands', 'OK'], ['wrochna2022', 'NOT_FOUND']], v.out);
});

test('a bracket whose every work has a prefix checks them all', () => {
  const v = verify(`The authors state that "${ISLANDS_SAYS}" [see @wrochna2022].`);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rows(v), [['wrochna2022', 'NOT_FOUND']], v.out);
});

test('a quotation cited to a work with a signal and one without is checked against the one without', () => {
  const real = verify(`The authors state that "${WROCHNA_SAYS}" [see @islands; @wrochna2022].`);
  assert.equal(real.status, 0, real.out);
  assert.deepEqual(rows(real), [['wrochna2022', 'OK']], real.out);

  const invented = verify(`The authors state that "${ISLANDS_SAYS}" [see @islands; @wrochna2022].`);
  assert.equal(invented.status, 2, invented.out);
  assert.equal(invented.record.status, 'failed', invented.out);
  assert.deepEqual(rows(invented), [['wrochna2022', 'NOT_FOUND']], invented.out);
});
