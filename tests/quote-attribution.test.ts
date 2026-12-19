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

// The credit before a quotation ends where the clause visibly does: a `;` or a
// joining word right before the opening mark, or another quotation. There the
// sentence has moved on to another work, and the quotation is checked as it
// was before the credit existed: against the citation after it.

test('Leuchtner\'s words after a new clause that credits Wrochna are checked against Wrochna, and blocked', () => {
  const v = verify(`@islands [p. 1] studies a variant, and "${ISLANDS_SAYS}" is the claim made in [@wrochna2022].`);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed', v.out);
  assert.deepEqual(rows(v), [['wrochna2022', 'NOT_FOUND']], v.out);
});

test('the same, with the work credited as [-@key] and the clause opened by "whereas"', () => {
  const v = verify(`Leuchtner [-@islands] studies a variant, whereas "${ISLANDS_SAYS}" is how Wrochna puts it [@wrochna2022, p. 1] in his note.`);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed', v.out);
  assert.deepEqual(rows(v), [['wrochna2022', 'NOT_FOUND']], v.out);
});

// A comma, or a joining word that is not the last before the quotation, ends
// nothing: the prose still runs from the work it credits into the quotation.
// Reading such a sentence as a break would check Wrochna's words credited to
// Leuchtner against Wrochna, and verify them.
test('Wrochna\'s words credited to Leuchtner through a clause with a comma or a joining word are checked against Leuchtner, and blocked', () => {
  const sentences = [
    `According to @islands [p. 1], the authors conclude that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`,
    `Leuchtner and colleagues [-@islands, p. 1] revisit the question and close by announcing that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`,
    `Leuchtner and colleagues [-@islands, p. 1], in their opening, announce that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`,
  ];
  for (const sentence of sentences) {
    const v = verify(sentence);
    assert.equal(v.status, 2, sentence + '\n' + v.out);
    assert.equal(v.record.status, 'failed', sentence + '\n' + v.out);
    assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], sentence + '\n' + v.out);
  }
});

// A known limit, and the safe side of it: a work named in an aside before the
// quotation takes it when no sign right before the opening mark ends the
// clause, so Wrochna's words are blocked against Leuchtner. The writer cites
// Wrochna right after the quotation, which is checked first.
test('a work named in an aside before a quotation still takes it, and a citation right after the quotation takes it back', () => {
  const aside = verify(`As @islands showed, Wrochna later wrote "${WROCHNA_SAYS}", in [@wrochna2022].`);
  assert.equal(aside.status, 2, aside.out);
  assert.deepEqual(rows(aside), [['islands', 'NOT_FOUND']], aside.out);

  const fixed = verify(`As @islands showed, Wrochna later wrote "${WROCHNA_SAYS}" [@wrochna2022].`);
  assert.equal(fixed.status, 0, fixed.out);
  assert.equal(fixed.record.status, 'verified', fixed.out);
  assert.deepEqual(rows(fixed), [['wrochna2022', 'OK']], fixed.out);
});

// A work with no open-access text cannot be read, so a quotation credited to
// it is not checked, as when it is the only work cited. These two sentences
// used to block only because a second work happened to be cited beside it.
const JALC_BIB =
  '@article{jslis,\n  title = {起業者の情報行動からみた公共図書館のビジネス支援サービス},\n  author = {滑川, 貴之},\n' +
  '  journal = {日本図書館情報学会誌},\n  year = {2016},\n  doi = {10.20651/jslis.62.1_1}\n}\n';
const INVENTED = 'Visible islands of every size exist in every sufficiently large point set with no four collinear members';
const verifyWithUnreadable = (sentence: string): VerifiedSection => verifySection(`# Introduction\n\n${sentence}\n`, JALC_BIB + VISIBLE_ISLANDS_BIB('islands'));

test('a quotation credited to a work with no readable text is unverifiable, never verified, whatever is cited after it', () => {
  const v = verifyWithUnreadable(`@jslis [p. 1] wrote that "${INVENTED}", as [@islands] notes.`);
  assert.notEqual(v.record.status, 'verified', v.out);
  assert.equal(v.record.status, 'unverifiable', v.out);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(rows(v), [['jslis', 'PDF_UNAVAILABLE']], v.out);
});

test('a quotation in a bracket that adds an open work with "see also" to one with no readable text is unverifiable, never verified', () => {
  const v = verifyWithUnreadable(`The authors claim that "${INVENTED}" [@jslis; see also @islands].`);
  assert.notEqual(v.record.status, 'verified', v.out);
  assert.equal(v.record.status, 'unverifiable', v.out);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(rows(v), [['jslis', 'PDF_UNAVAILABLE']], v.out);
});
