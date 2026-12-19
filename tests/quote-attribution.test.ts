// tests/quote-attribution.test.ts — which work a quotation is checked against,
// through the real `pensmith verify` on recorded works. A sentence blocked as
// ambiguous is decided by Pass 3 with no lookup, so those are read in process
// (runPass3); the test of a long quotation runs one end to end.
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
import { extractQuotes } from '../bin/lib/quote-extractor.js';
import { runPass3 } from '../bin/lib/verify/pass3.js';
import { FABRICATED_QUOTE, JSLIS_BIB, verifySection, VISIBLE_ISLANDS_BIB, type VerifiedSection } from './lib/verify-cli.js';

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

// Where a sign between the work a sentence credits and the quotation may have
// ended the credit (a `;`, a joining word, a comma that opens a new clause, a
// dash, or another quotation) and a citation follows the quotation, the
// sentence does not say whose words they are: the credit may run on into the
// quotation, or the clause may have moved on to the work cited after it. No
// reading of those signs is safe both ways. Taking the credit to the earlier
// work blocks the later work's words but verifies the earlier one's under a
// sentence that credits the later; taking it to the later one does the
// reverse, and verified Wrochna's words credited to Leuchtner. So the
// quotation is checked against neither and blocked, and its writer cites its
// source right after the closing mark, which is read first.

const AMBIGUOUS_REASON = /cannot tell which of them it is from/;
const CITE_AFTER_THE_MARK = /right after the closing quote mark/;

/**
 * `sentence`, which Pass 3 must block with a row of `key` that names the
 * ambiguity, not the sources. The ambiguous branch looks nothing up, so it
 * needs no bibliography; the end-to-end case is the test of a long quotation
 * below, which runs through `pensmith verify` and its exit status.
 */
async function assertAmbiguous(sentence: string, key = 'islands'): Promise<void> {
  const results = await runPass3(`# Introduction\n\n${sentence}\n`, new Map());
  assert.deepEqual(results.map((r) => [r.citekey, r.verdict]), [[key, 'NOT_FOUND']], sentence);
  assert.match(results[0]!.reason, AMBIGUOUS_REASON, sentence);
  assert.match(results[0]!.reason, CITE_AFTER_THE_MARK, sentence);
}

test('Wrochna\'s words credited to Leuchtner are blocked where a joining word, a ";" or a quotation stands before them', async () => {
  await assertAmbiguous(`@islands [p. 1] grants the point but "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  await assertAmbiguous(`@islands [p. 1] studies a relaxed version and "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  await assertAmbiguous(`@islands [p. 1] concedes this while "${WROCHNA_SAYS}", as [@wrochna2022] later notes.`);
  await assertAmbiguous(`@islands [p. 1] states the aim; "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  await assertAmbiguous(`@islands [p. 1] calls them "islands" and writes that "${WROCHNA_SAYS}", as [@wrochna2022] notes.`);
});

test('Leuchtner\'s words are blocked where a sentence names him first and then a new subject before them', async () => {
  await assertAmbiguous(`As @islands showed, Wrochna later wrote "${ISLANDS_SAYS}", in [@wrochna2022].`);
  await assertAmbiguous(`@islands [p. 1] studies a variant, and Wrochna claims that "${ISLANDS_SAYS}" in his note [@wrochna2022].`);
  await assertAmbiguous(`Leuchtner [-@islands] studies a variant, whereas Wrochna holds that "${ISLANDS_SAYS}", in [@wrochna2022, p. 1].`);
  await assertAmbiguous(`@islands [p. 1] studies a variant; Wrochna instead writes that "${ISLANDS_SAYS}", in [@wrochna2022].`);
  await assertAmbiguous(`@islands [p. 1] studies a variant: Wrochna instead writes that "${ISLANDS_SAYS}", in [@wrochna2022].`);
  // The same sentences with the words credited to Leuchtner's later clause.
  await assertAmbiguous(`@islands [p. 1] studies a variant, and "${ISLANDS_SAYS}" is the claim made in [@wrochna2022].`);
  await assertAmbiguous(`Leuchtner [-@islands] studies a variant, whereas "${ISLANDS_SAYS}" is how Wrochna puts it [@wrochna2022, p. 1] in his note.`);
});

test('a comma that opens a clause, or a dash, between the credit and the quotation leaves the sentence ambiguous', async () => {
  await assertAmbiguous(`According to @islands [p. 1], the authors conclude that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  await assertAmbiguous(`According to @islands [p. 1], the authors conclude that "${ISLANDS_SAYS}", a remark later built on in [@wrochna2022].`);
  await assertAmbiguous(`As @islands showed, Wrochna later wrote "${WROCHNA_SAYS}", in [@wrochna2022].`);
  await assertAmbiguous(`Leuchtner and colleagues [-@islands, p. 1] revisit the question and close by announcing that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  await assertAmbiguous(`Leuchtner and colleagues [-@islands, p. 1], in their opening, announce that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  await assertAmbiguous(`@islands [p. 1] studies a variant, as does Wrochna \u2014 "${ISLANDS_SAYS}", in [@wrochna2022].`);
});

test('a long quotation between the credit and another quotation leaves the sentence ambiguous', () => {
  // The first quotation follows the credit with nothing between and is Leuchtner's; the second has the first before it.
  const v = verify(`@islands [p. 1] wrote "${ISLANDS_SAYS}", "${WROCHNA_SAYS}", says [@wrochna2022].`);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed', v.out);
  assert.deepEqual(rows(v), [['islands', 'OK'], ['islands', 'NOT_FOUND']], v.out);
  assert.match(v.record.quotes[1]!.reason, AMBIGUOUS_REASON);
});

// The remedy the reason names: the citation right after the closing mark is
// read first, so a quotation cited there is checked against that work alone.
test('the same sentences verify once the quotation\'s source is cited right after the closing mark', () => {
  const [first, ...others] = [
    `@islands [p. 1] states the aim; "${WROCHNA_SAYS}" [@wrochna2022].`,
    `@islands [p. 1] studies a relaxed version and "${WROCHNA_SAYS}" [@wrochna2022, p. 1].`,
    `As @islands showed, Wrochna later wrote "${WROCHNA_SAYS}" [@wrochna2022].`,
  ];
  const v = verify(first!);
  assert.equal(v.status, 0, first + '\n' + v.out);
  assert.equal(v.record.status, 'verified', first + '\n' + v.out);
  assert.deepEqual(rows(v), [['wrochna2022', 'OK']], first + '\n' + v.out);
  // The others differ only in the words before the quotation, which decide
  // nothing once a citation follows the closing mark: they are checked against
  // the work cited there, and against no other.
  for (const sentence of others) {
    assert.deepEqual(extractQuotes(sentence).map((q) => [q.citekey, q.ambiguousWith]), [['wrochna2022', undefined]], sentence);
  }
  const islands = verify(`According to @islands [p. 1], the authors conclude that "${ISLANDS_SAYS}" [@islands, p. 1], a remark built on in [@wrochna2022].`);
  assert.equal(islands.status, 0, islands.out);
  assert.deepEqual(rows(islands), [['islands', 'OK']], islands.out);
});

// What does not leave a sentence ambiguous: no sign between the two, or a sign
// that is not one.
test('with no sign between the credit and the quotation, the credited work keeps it', () => {
  // A sentence with no sign at all is the third test above. A comma right
  // before the opening mark, or a one-word or short quoted term earlier in the
  // clause, is not a sign.
  for (const sentence of [
    `@islands [p. 1] wrote, "${ISLANDS_SAYS}", as [@wrochna2022] notes.`,
    `@islands [p. 1] calls the points "visible islands" in the sense that "${ISLANDS_SAYS}", a view later echoed [@wrochna2022].`,
  ]) {
    const kept = verify(sentence);
    assert.equal(kept.status, 0, sentence + '\n' + kept.out);
    assert.deepEqual(rows(kept), [['islands', 'OK']], sentence + '\n' + kept.out);
  }

  // Wrochna's words in such a sentence are checked against Leuchtner, and blocked on the real lookup.
  const blocked = verify(`@islands [p. 1] calls the points "visible islands" in the sense that "${WROCHNA_SAYS}", a view later echoed [@wrochna2022].`);
  assert.equal(blocked.status, 2, blocked.out);
  assert.deepEqual(rows(blocked), [['islands', 'NOT_FOUND']], blocked.out);
  assert.match(blocked.record.quotes[0]!.reason, /arxiv\.org\/pdf\/2109\.00022/);
});

test('with no citation after the quotation, or only the credited work, a sign leaves nothing to tell apart', () => {
  const alone = verify(`@islands [p. 1] studies a variant, and "${ISLANDS_SAYS}" is the claim made.`);
  assert.equal(alone.status, 0, alone.out);
  assert.deepEqual(rows(alone), [['islands', 'OK']], alone.out);

  const same = verify(`@islands [p. 1] states the aim; "${ISLANDS_SAYS}", as [@islands, p. 3] notes.`);
  assert.equal(same.status, 0, same.out);
  assert.deepEqual(rows(same), [['islands', 'OK']], same.out);
});

// A work with no open-access text cannot be read, so a quotation credited to
// it is not checked, as when it is the only work cited. These two sentences
// used to block only because a second work happened to be cited beside it.
const verifyWithUnreadable = (sentence: string): VerifiedSection => verifySection(`# Introduction\n\n${sentence}\n`, JSLIS_BIB + VISIBLE_ISLANDS_BIB('islands'));

test('a quotation credited to a work with no readable text is unverifiable, never verified, whatever is cited after it', () => {
  const v = verifyWithUnreadable(`@jslis [p. 1] wrote that "${FABRICATED_QUOTE}", as [@islands] notes.`);
  assert.notEqual(v.record.status, 'verified', v.out);
  assert.equal(v.record.status, 'unverifiable', v.out);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(rows(v), [['jslis', 'PDF_UNAVAILABLE']], v.out);
});

test('a quotation in a bracket that adds an open work with "see also" to one with no readable text is unverifiable, never verified', () => {
  const v = verifyWithUnreadable(`The authors claim that "${FABRICATED_QUOTE}" [@jslis; see also @islands].`);
  assert.notEqual(v.record.status, 'verified', v.out);
  assert.equal(v.record.status, 'unverifiable', v.out);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(rows(v), [['jslis', 'PDF_UNAVAILABLE']], v.out);
});
