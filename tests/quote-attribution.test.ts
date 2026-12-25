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
import { FABRICATED_QUOTE, JSLIS_BIB, verifySection, verifySectionAsync, VISIBLE_ISLANDS_BIB, WROCHNA_NOTE_BIB, type VerifiedSection } from './lib/verify-cli.js';
import { needsTool, pandocLegs } from './lib/export-fixture.js';
import { findQuotes } from '../bin/lib/citation-grammar.js';
import { bodiesOfText, NOTE_MARKS_KEPT, NOTE_MARKS_LEFT_OUT, NOTE_MARKS_PRINTED, type Form } from './lib/citation-text-forms.js';
import { mapPool } from './lib/map-pool.js';

const BIB = VISIBLE_ISLANDS_BIB('islands') + WROCHNA_NOTE_BIB;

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

/** `sentence`, which must exit 2 on a row of `key` that names the ambiguity, not the sources. */
function assertAmbiguous(sentence: string, key = 'islands'): void {
  const v = verify(sentence);
  assert.equal(v.status, 2, sentence + '\n' + v.out);
  assert.equal(v.record.status, 'failed', sentence + '\n' + v.out);
  assert.deepEqual(rows(v), [[key, 'NOT_FOUND']], sentence + '\n' + v.out);
  const reason = v.record.quotes[0]!.reason;
  assert.match(reason, AMBIGUOUS_REASON, sentence);
  assert.match(reason, CITE_AFTER_THE_MARK, sentence);
}

test('Wrochna\'s words credited to Leuchtner are blocked where a joining word, a ";" or a quotation stands before them', () => {
  assertAmbiguous(`@islands [p. 1] grants the point but "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assertAmbiguous(`@islands [p. 1] studies a relaxed version and "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assertAmbiguous(`@islands [p. 1] concedes this while "${WROCHNA_SAYS}", as [@wrochna2022] later notes.`);
  assertAmbiguous(`@islands [p. 1] states the aim; "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assertAmbiguous(`@islands [p. 1] calls them "islands" and writes that "${WROCHNA_SAYS}", as [@wrochna2022] notes.`);
});

test('Leuchtner\'s words are blocked where a sentence names him first and then a new subject before them', () => {
  assertAmbiguous(`As @islands showed, Wrochna later wrote "${ISLANDS_SAYS}", in [@wrochna2022].`);
  assertAmbiguous(`@islands [p. 1] studies a variant, and Wrochna claims that "${ISLANDS_SAYS}" in his note [@wrochna2022].`);
  assertAmbiguous(`Leuchtner [-@islands] studies a variant, whereas Wrochna holds that "${ISLANDS_SAYS}", in [@wrochna2022, p. 1].`);
  assertAmbiguous(`@islands [p. 1] studies a variant; Wrochna instead writes that "${ISLANDS_SAYS}", in [@wrochna2022].`);
  assertAmbiguous(`@islands [p. 1] studies a variant: Wrochna instead writes that "${ISLANDS_SAYS}", in [@wrochna2022].`);
  // The same sentences with the words credited to Leuchtner's later clause.
  assertAmbiguous(`@islands [p. 1] studies a variant, and "${ISLANDS_SAYS}" is the claim made in [@wrochna2022].`);
  assertAmbiguous(`Leuchtner [-@islands] studies a variant, whereas "${ISLANDS_SAYS}" is how Wrochna puts it [@wrochna2022, p. 1] in his note.`);
});

test('a comma that opens a clause, or a dash, between the credit and the quotation leaves the sentence ambiguous', () => {
  assertAmbiguous(`According to @islands [p. 1], the authors conclude that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assertAmbiguous(`According to @islands [p. 1], the authors conclude that "${ISLANDS_SAYS}", a remark later built on in [@wrochna2022].`);
  assertAmbiguous(`As @islands showed, Wrochna later wrote "${WROCHNA_SAYS}", in [@wrochna2022].`);
  assertAmbiguous(`Leuchtner and colleagues [-@islands, p. 1] revisit the question and close by announcing that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assertAmbiguous(`Leuchtner and colleagues [-@islands, p. 1], in their opening, announce that "${WROCHNA_SAYS}", a remark later built on in [@wrochna2022].`);
  assertAmbiguous(`@islands [p. 1] studies a variant, as does Wrochna \u2014 "${ISLANDS_SAYS}", in [@wrochna2022].`);
});

// A `;` is a sign unless it ends a character reference. Text that is only
// shaped like one (`1&2;`) is no reference, and Pandoc prints it as typed. The
// pattern that masked anything shaped `&`, word characters, `;` hid this `;`,
// and Leuchtner's words verified under a sentence that credits them to Wrochna.
test('a ";" after text shaped like a character reference is a sign: Leuchtner\'s words are not verified as Wrochna\'s', () => {
  assertAmbiguous(`@islands [p. 1] studies cases 1&2; Wrochna instead writes that "${ISLANDS_SAYS}", in [@wrochna2022].`);
  assertAmbiguous(`@islands [p. 1] studies a variant &#12ab; Wrochna instead writes that "${ISLANDS_SAYS}", in [@wrochna2022].`);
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
  const wrochna = [
    `@islands [p. 1] states the aim; "${WROCHNA_SAYS}" [@wrochna2022].`,
    `@islands [p. 1] studies a relaxed version and "${WROCHNA_SAYS}" [@wrochna2022, p. 1].`,
    `As @islands showed, Wrochna later wrote "${WROCHNA_SAYS}" [@wrochna2022].`,
  ];
  for (const sentence of wrochna) {
    const v = verify(sentence);
    assert.equal(v.status, 0, sentence + '\n' + v.out);
    assert.equal(v.record.status, 'verified', sentence + '\n' + v.out);
    assert.deepEqual(rows(v), [['wrochna2022', 'OK']], sentence + '\n' + v.out);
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
    // A character reference is no sign: its `;` ends it.
    `@islands [p. 1]&nbsp;wrote that "${ISLANDS_SAYS}", as [@wrochna2022] notes.`,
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

// The marks that open and close a quotation, and the signs that may end a
// credit, are the same whether they are typed as themselves or as a character
// reference: Pandoc prints the reference as the character it names. A
// sentence reader that knew only the typed characters took a quotation that
// opens a new sentence with `&ldquo;`, `«` or `*"` for part of the sentence
// before it, so Leuchtner's words were checked as the work that sentence
// credits (verified under Wrochna's name), and a `&mdash;`, `&semi;` or
// `&#59;` was no sign, so a quotation after one was credited to the work
// before it.
//
// Each case is one paragraph of one draft (and the text of a footnote it
// uses), whose quotation rows come back in order, so a leg is one run of the
// real CLI; the paragraphs are apart, and a sentence never crosses a blank
// line.

interface Case {
  /** One paragraph, and a footnote's text where it uses one: `{I}` is Leuchtner's page 1 sentence, `{W}` Wrochna's. */
  draft: string;
  /**
   * The row its quotation gets, as `citekey:verdict`; where it holds more than
   * one that is checked, the row of each in order, and the last is the one the
   * case is about.
   */
  expect: string | readonly string[];
  /** What the reason of the last row says, where the case is about the reason. */
  reason?: RegExp;
}

const fill = (s: string): string => s.replaceAll('{I}', ISLANDS_SAYS).replaceAll('{W}', WROCHNA_SAYS);

/** Verifies every case in one section, and checks the rows each one gets. */
function verifyCases(cases: readonly Case[], env: Record<string, string>): void {
  const v = verifySection(`# Introduction\n\n${cases.map((c) => fill(c.draft)).join('\n\n')}\n`, BIB, env);
  const got = v.record.quotes.map((q) => `${q.citekey}:${q.verdict}`);
  const wanted = cases.map((c) => [c.expect].flat());
  assert.equal(got.length, wanted.flat().length, `the rows each case names, got ${JSON.stringify(got)}\n${v.out}`);
  let at = 0;
  const failures = cases.flatMap((c, k) => {
    const rows = got.slice(at, at + wanted[k]!.length);
    at += wanted[k]!.length;
    const last = v.record.quotes[at - 1]!;
    const reason = c.reason && !c.reason.test(last.reason) ? ` (reason: ${last.reason})` : '';
    return rows.join(' | ') === wanted[k]!.join(' | ') && reason === '' ? [] : [`${c.draft}\n  expected ${wanted[k]!.join(' | ')}, got ${rows.join(' | ')}${reason}`];
  });
  assert.deepEqual(failures, [], `${failures.length} of ${cases.length} cases${v.out ? `\n${v.out}` : ''}`);
}

/** Wrochna's turn: a quotation of Leuchtner's, after a sentence that credits him, is checked as Wrochna's and blocked. */
const wrochnas = (draft: string): Case => ({ draft, expect: 'wrochna2022:NOT_FOUND' });
/** Leuchtner's credit runs on into the quotation, and his own words verify. */
const leuchtners = (draft: string): Case => ({ draft, expect: 'islands:OK' });
/** A sign ended the credit: the quotation is checked against neither. */
const ambiguous = (draft: string): Case => ({ draft, expect: 'islands:NOT_FOUND', reason: AMBIGUOUS_REASON });

/** Each pair of marks twice: typed as a character reference, then as itself. */
const MARKS: ReadonlyArray<readonly [reference: readonly [string, string], typed: readonly [string, string]]> = [
  [['&ldquo;', '&rdquo;'], ['\u201c', '\u201d']],
  [['&#8220;', '&#8221;'], ['\u201c', '\u201d']],
  [['&#x201C;', '&#x201D;'], ['\u201c', '\u201d']],
  [['&quot;', '&quot;'], ['"', '"']],
  [['&laquo;', '&raquo;'], ['\u00ab', '\u00bb']],
  [['&raquo;', '&laquo;'], ['\u00bb', '\u00ab']],
  [['&bdquo;', '&ldquo;'], ['\u201e', '\u201c']],
  [['&lsquo;', '&rsquo;'], ['\u2018', '\u2019']],
  [['&lsaquo;', '&rsaquo;'], ['\u2039', '\u203a']],
  [['&sbquo;', '&lsquo;'], ['\u201a', '\u2018']],
];
/** Marks that have no reference form in common use, typed as themselves. */
const TYPED_MARKS: ReadonlyArray<readonly [string, string]> = [
  ['*"', '"*'], ['\u300c', '\u300d'], ['\u300e', '\u300f'], ['``', "''"],
];

const afterStop = (stop: string, [open, close]: readonly [string, string]): string =>
  `@islands [p. 1] made a point${stop} ${open}{I}${close} is what Wrochna wrote [@wrochna2022].`;

const NEW_SENTENCE: Case[] = [
  // A quotation that opens a sentence is that sentence's, whatever opens it:
  // each is checked against the work its own sentence cites, so Leuchtner's
  // words under Wrochna's name are blocked.
  ...MARKS.flatMap(([reference, typed], k) => [afterStop(k % 2 === 0 ? '.' : '!', reference), afterStop(k % 2 === 0 ? '.' : '!', typed)].map(wrochnas)),
  ...TYPED_MARKS.map((marks) => wrochnas(afterStop('.', marks))),
  wrochnas(afterStop('?', ['&ldquo;', '&rdquo;'])),
  wrochnas(afterStop('?', ['\u201c', '\u201d'])),
  // A line break is as good as a space between two sentences.
  wrochnas('@islands [p. 1] made a point.\n&ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] made a point.\n\u201c{I}\u201d is what Wrochna wrote [@wrochna2022].'),
  // A closing mark typed as a reference, before the stop's space or after the
  // stop, ends the sentence as the typed one does.
  wrochnas('@islands [p. 1] calls it &ldquo;a point.&rdquo; "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] calls it \u201ca point.\u201d "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] calls it &lsquo;a point.&rsquo; "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] calls it &laquo;a point.&raquo; "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] calls it \u00aba point.\u00bb "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] calls it *"a point."* "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] made a point.&nbsp;&ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  // The stop typed as a character reference is the stop Pandoc prints: it ends
  // the sentence as the typed one does, whatever opens the next.
  ...['&period;', '&#46;', '&#x2E;', '&#x2e;', '&excl;', '&#33;', '&quest;', '&#63;'].flatMap((stop) => [
    wrochnas(`@islands [p. 1] made a point${stop} "{I}" is what Wrochna wrote [@wrochna2022].`),
    wrochnas(`@islands [p. 1] made a point${stop} &ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].`),
    wrochnas(`@islands [p. 1] made a point${stop} Wrochna wrote "{I}", as [@wrochna2022] has it.`),
  ]),
  wrochnas('@islands [p. 1] made a point&period;\n&ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] calls it &ldquo;a point&period;&rdquo; "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] calls it *a point&period;* "{I}" is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] made a point&period;[^n4] Wrochna wrote "{I}", as [@wrochna2022] has it.\n\n[^n4]: A note on the point.'),
  // Where the stop typed as a reference ends a sentence, the quotation after it
  // is the next work's, and a quotation of that work verifies.
  { draft: '@islands [p. 1] made a point&period; "{W}" is what Wrochna wrote [@wrochna2022].', expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] made a point&excl; &ldquo;{W}&rdquo; is what Wrochna wrote [@wrochna2022].', expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] made a point&#46; Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'wrochna2022:OK' },
  // An abbreviation or an initial before it is the same whether its stop is typed or referenced.
  leuchtners('@islands [p. 1] wrote that Leuchtner et al&period; &ldquo;{I}&rdquo; is a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote that Leuchtner et al&#46; "{I}" is a view later echoed [@wrochna2022].'),
  { draft: '@islands [p. 1] wrote that Leuchtner et al&period; "{W}" is a view later echoed [@wrochna2022].', expect: 'islands:NOT_FOUND' },
  leuchtners('@islands [p. 1] wrote that e&period;g&period; &ldquo;{I}&rdquo; is a view later echoed [@wrochna2022].'),
  // The other ends Pandoc prints: the ellipsis, whether typed `...`, `…` or as a reference.
  ...['...', '\u2026', '&hellip;', '&#8230;'].map((stop) => wrochnas(`@islands [p. 1] made a point${stop} "{I}" is what Wrochna wrote [@wrochna2022].`)),
  { draft: '@islands [p. 1] made a point&hellip; &ldquo;{W}&rdquo; is what Wrochna wrote [@wrochna2022].', expect: 'wrochna2022:OK' },
  // An inline note, a backslash line break and a `<br>` after the stop are the
  // note's mark and the space Pandoc prints there.
  wrochnas('@islands [p. 1] made a point.^[a short note] Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.^[a short note] &ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] made a point.^[a note with [brackets] in it] Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.^[a note with a stop. And more.] Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.\\\nWrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.\\\n&ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] made a point.<br> Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.<br/> &ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] made a point.<br />\nWrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.<br>\tWrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.<br>&nbsp;Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  // A `<br>` after a space or a line break prints nothing, and the space is there.
  wrochnas('@islands [p. 1] made a point. <br>Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('@islands [p. 1] made a point.\n<br>&ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  wrochnas('@islands [p. 1] made a point.<br> <br>Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  { draft: '@islands [p. 1] made a point. <br>Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] made a point.^[a short note] Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] made a point.\\\nWrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] made a point.<br> Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'wrochna2022:OK' },
  // Where no stop ends the sentence, a note or a break after a comma changes nothing.
  leuchtners('@islands [p. 1] made the point,^[a short note] that "{I}", a view later echoed [@wrochna2022].'),
  // A footnote's mark after the stop belongs to the sentence it ends.
  wrochnas('@islands [p. 1] made a point.[^n1] Wrochna wrote "{I}", as [@wrochna2022] has it.\n\n[^n1]: A note on the point.'),
  wrochnas('@islands [p. 1] made a point.[^n2] &ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].\n\n[^n2]: A note on the point.'),
  // A list item starts a sentence, with a stop at the end of the one before or none.
  wrochnas('- @islands [p. 1] made this point\n- Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('* @islands [p. 1] made this point\n* Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('+ @islands [p. 1] made this point.\n+ Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('1. @islands [p. 1] made this point\n2. Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('1) @islands [p. 1] made this point\n2) &ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  wrochnas('- @islands [p. 1] made this point\n  - Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  wrochnas('> - @islands [p. 1] made this point\n> - Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  // The markers of Pandoc's fancy lists: letters, roman numerals, a number in parentheses.
  ...['(1)', 'a)', 'a.', 'A)', '(A)', 'A.  ', 'i.', 'iv)', 'IV.', '(a)', '#.'].map((m) => wrochnas(`${m} @islands [p. 1] made this point\n${m} Wrochna wrote "{I}", as [@wrochna2022] has it.`)),
  // The line break of a wrapped sentence, and emphasis at the start of a line, are no list item.
  // Nor is a marker where Pandoc reads none: in a block whose first line has no
  // marker, or an initial with one space (`A. Smith`). Such a line does not end
  // the sentence, so the credit holds and a quotation of the other work blocks.
  { draft: '@islands [p. 1] with\n- Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'islands:NOT_FOUND' },
  { draft: '@islands [p. 1] with\n1) Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'islands:NOT_FOUND' },
  { draft: '@islands [p. 1] with\n(a) Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'islands:NOT_FOUND' },
  { draft: '@islands [p. 1] with\nJ. Smith closes by announcing that "{W}", a remark later built on in [@wrochna2022].', expect: 'islands:NOT_FOUND' },
  { draft: 'A. @islands [p. 1] made this point\nA. Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'islands:NOT_FOUND' },
  // Where a sentence does end, the quotation after it is the next work's, and a
  // quotation of that work verifies: no false block, whichever way the sentence opens.
  { draft: '@islands [p. 1] calls it a point. &ldquo;{W}&rdquo; is what Wrochna wrote [@wrochna2022].', expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] calls it a point. \u00ab{W}\u00bb is what Wrochna wrote [@wrochna2022].', expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] calls it a point. *"{W}"* is what Wrochna wrote [@wrochna2022].', expect: 'wrochna2022:OK' },
  { draft: "@islands [p. 1] calls it a point. ``{W}'' is what Wrochna wrote [@wrochna2022].", expect: 'wrochna2022:OK' },
  { draft: '@islands [p. 1] made a point.[^n3] Wrochna wrote "{W}", as [@wrochna2022] has it.\n\n[^n3]: A note on the point.', expect: 'wrochna2022:OK' },
  { draft: '- @islands [p. 1] made this point\n- Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'wrochna2022:OK' },
  { draft: '1. @islands [p. 1] made this point\n   - Wrochna wrote "{W}", as [@wrochna2022] has it.', expect: 'wrochna2022:OK' },
  leuchtners('- @islands [p. 1] wrote that\n  "{I}", a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote that\n"{I}", a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote that\n*really* "{I}", a view later echoed [@wrochna2022].'),
  // The stop of a quotation's words ends nothing the writer's sentence says,
  // and an earlier sentence's quotation without a citation stays without one.
  { draft: 'Someone wrote "{W}" long ago. &ldquo;Short term&rdquo; is from [@wrochna2022].', expect: '(no citation):UNATTRIBUTED' },
  { draft: 'Someone wrote "{W}" long ago. \u201cShort term\u201d is from [@wrochna2022].', expect: '(no citation):UNATTRIBUTED' },
  // Where no sentence has ended, the credit runs on, in either spelling.
  leuchtners('@islands [p. 1] made the point that &ldquo;{I}&rdquo;, a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] made the point that \u201c{I}\u201d, a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote that Leuchtner et al. &ldquo;{I}&rdquo; is a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote that Leuchtner et al. \u201c{I}\u201d is a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote that &laquo;{I}&raquo; is a view later echoed [@wrochna2022].'),
];

const SIGNS: Case[] = [
  // A sign typed as a character reference is the sign: Pandoc prints it so.
  ...['&mdash;', '&#8212;', '&#x2014;', '&semi;', '&#59;', '&#x3B;'].map((sign) => ambiguous(`@islands [p. 1] grants the point${sign} "{I}" is the remark built on in [@wrochna2022].`)),
  ambiguous('@islands [p. 1] grants the point &ndash; "{I}" is the remark built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] grants the point&mdash;"{I}" is the remark built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] grants the point&semi; "{I}" is the remark built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] grants the point&comma; Wrochna wrote that "{I}", in [@wrochna2022].'),
  ambiguous('@islands [p. 1] grants the point&colon; Wrochna wrote that "{I}", in [@wrochna2022].'),
  // The same signs typed as themselves.
  ...[';', '\u2014'].map((sign) => ambiguous(`@islands [p. 1] grants the point${sign} "{I}" is the remark built on in [@wrochna2022].`)),
  ambiguous('@islands [p. 1] grants the point \u2013 "{I}" is the remark built on in [@wrochna2022].'),
  // Text that is no reference is printed as typed, and its `;` is a sign.
  ambiguous('@islands [p. 1] grants the point at AT&T; "{I}" is the remark built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] grants the point\\&nbsp; "{I}" is the remark built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] grants the point&amp;nbsp; "{I}" is the remark built on in [@wrochna2022].'),
  // A reference that names no sign is none: a space, a hyphen or an ampersand.
  leuchtners('@islands [p. 1]&nbsp;wrote that "{I}", as [@wrochna2022] notes.'),
  leuchtners('@islands [p. 1] wrote the non&#8209;trivial remark that "{I}", as [@wrochna2022] notes.'),
  leuchtners('@islands [p. 1] wrote about R&amp;D in the remark that "{I}", as [@wrochna2022] notes.'),
];

// A stop with a lower-case letter after it may end a sentence (`van Leeuwen
// wrote`) or not (`the U.S. government`), and the reader cannot tell. A
// quotation that leans on a credit across one, with a work cited after it, is
// the source of neither work, as it is across a `;`.
const UNSURE_STOPS: Case[] = [
  ambiguous('@islands [p. 1] made a point. wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point! van Leeuwen wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point? de Bruijn wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point.&nbsp;wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point.) wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point&period; wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point&#46; wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point&excl; van Leeuwen wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point&quest; de Bruijn wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point&hellip; wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point&period; wrochna wrote "{W}", as [@wrochna2022] has it.'),
  // An abbreviation's stop typed as a reference is read as the stop it prints:
  // an initial inside `U.S.` is no word of its own, and `Inc.` is none of the listed ones.
  ambiguous('@islands [p. 1] writes of the U&period;S. government that "{I}", as [@wrochna2022] notes.'),
  ambiguous('@islands [p. 1] writes of the U.S&period; government that "{I}", as [@wrochna2022] notes.'),
  ambiguous('@islands [p. 1] of Acme Inc&period; (the sponsor) closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  // Raw HTML right after a stop may hide the end of a sentence (`<sup>1</sup>`
  // is a footnote's mark typed by hand), so it is a sign like the rest.
  ambiguous('@islands [p. 1] made a point.<sup>1</sup> Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point.<sup>1</sup> Wrochna wrote "{W}", as [@wrochna2022] has it.'),
  // Pandoc prints no space for a `<br>` that has none after it (`point.Wrochna`
  // in a docx, in LaTeX and in plain text), so it is raw HTML like the rest,
  // and the sentence may or may not end there.
  ambiguous('@islands [p. 1] made a point.<br>Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point.<br>Wrochna wrote "{W}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point.<br/>Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point.<br />Wrochna wrote "{W}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point.<BR>&ldquo;{I}&rdquo; is what Wrochna wrote [@wrochna2022].'),
  ambiguous('@islands [p. 1] made a point.<br><br>Wrochna wrote "{I}", as [@wrochna2022] has it.'),
  leuchtners('@islands [p. 1] made a point.<sup>1</sup> Wrochna wrote "{I}".'),
  ambiguous('@islands [p. 1] writes of the U.S. government that "{I}", as [@wrochna2022] notes.'),
  // What after a stop is no sure start of a sentence (a bracket, code, math, a
  // lower-case word after emphasis) is a sign too, and with words of the other
  // work it must block as well: the sentence is not split there, or the
  // quotation would be checked against the work cited after it.
  ambiguous('@islands [p. 1] made a point. (Wrochna\'s words "{I}" are cited in [@wrochna2022].)'),
  ambiguous('@islands [p. 1] of Acme Inc. (the sponsor) closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] of Acme Inc. `the sponsor` closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] of Acme Inc. *the sponsor* closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] made a point. wrochna wrote "{W}", as [@wrochna2022] has it.'),
  // After emphasis only a quotation mark is a sure start: `Inc. *Sponsor*` and
  // `Thm. *2*` look the same as `point. *Nature*`, and a split would drop the
  // credit, so the stop is a sign whichever work's words follow.
  ambiguous('@islands [p. 1] made a point. *Nature* wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point. **Nature** wrote "{I}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] made a point. *Nature* wrote "{W}", as [@wrochna2022] has it.'),
  ambiguous('@islands [p. 1] of Acme Inc. *Sponsor* closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] of Acme Inc. *[the sponsor]* closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] in Thm. *2* states that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] in Thm. _2_ states that "{W}", a remark later built on in [@wrochna2022].'),
  // Two backticks open a TeX quotation only where the quotation reader reads
  // one; a code span is no mark, so a stop before it is a sign.
  ambiguous('@islands [p. 1] of Acme Inc. ``the sponsor`` closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] of Acme Inc. *``the sponsor``* closes by announcing that "{W}", a remark later built on in [@wrochna2022].'),
  ambiguous('@islands [p. 1] of Acme Inc. ``the sponsor`` closes by announcing that "{I}", a remark later built on in [@wrochna2022].'),
  // With no work cited after the quotation there is nothing to tell apart.
  leuchtners('@islands [p. 1] made a point. wrochna wrote "{I}".'),
  leuchtners('@islands [p. 1] writes of the U.S. government that "{I}".'),
  // A stop that is no end of a sentence in any reading: an abbreviation the
  // reader knows, or one in a short parenthesis, which no sign is read in.
  leuchtners('@islands [p. 1] wrote about islands vs. holes that "{I}", a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote about islands vs&period; holes that "{I}", a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote that cf. the note "{I}", a view later echoed [@wrochna2022].'),
  leuchtners('@islands [p. 1] wrote (see ibid. the same point) that "{I}", a view later echoed [@wrochna2022].'),
];

// A stop inside the words of another quotation is no end of the writer's
// sentence: it ends a sentence of the quoted text. An ellipsis there (`… Then`,
// `… [T]hen`), a full stop and a capital are the common shapes. Where such a
// stop was read as the end of the sentence, the credit before the quotation
// fell out of reach and the quotation was checked against the work cited after
// it, so a later work's words verified under a sentence that credits the
// earlier work. Only a stop that closes the quotation ends the sentence
// (`"a point." "..."`).
/** How a stop is spelled inside a quotation's words, with the space before it where it is usual. */
const STOPS_IN_WORDS = [' \u2026', ' ...', ' &hellip;', ' &#8230;', '.', '!', '?', '&period;'] as const;
const ELLIPSES_IN_WORDS = STOPS_IN_WORDS.slice(0, 4);
const TEN_WORDS = 'one two three four five six seven eight nine ten';

const INSIDE_A_QUOTATION: Case[] = [
  ...STOPS_IN_WORDS.flatMap((stop) => ['{W}', '{I}'].flatMap((last) => [
    // The words of an earlier quotation are not in the work, so it blocks; the last is the one in question.
    ambiguousAfter(`@islands [p. 1] wrote "short${stop} Then more words here" and that "${last}", as [@wrochna2022] notes.`),
    ambiguousAfter(`@islands [p. 1] wrote "short${stop} [T]hen more words here" and that "${last}", as [@wrochna2022] notes.`),
    ambiguousAfter(`@islands [p. 1] wrote "${TEN_WORDS}${stop} Then more words here" and that "${last}", as [@wrochna2022] notes.`),
  ])),
  // An earlier quotation of two words is a term and gets no row; its ellipsis
  // opens the quotation, or stands in the middle of it. Its words are a sign
  // when they hold a joining word (`And then`), and none when they do not: the
  // credit then runs on into the quotation, and only Leuchtner's words verify.
  ...ELLIPSES_IN_WORDS.flatMap((stop) => ['{W}', '{I}'].map((last) =>
    ambiguous(`@islands [p. 1] said "${stop.trim()} And then" in that "${last}", as [@wrochna2022] notes.`))),
  ...ELLIPSES_IN_WORDS.flatMap((stop) => [
    leuchtners(`@islands [p. 1] said "a${stop} Then" in that "{I}", as [@wrochna2022] notes.`),
    leuchtners(`@islands [p. 1] said "${stop.trim()} Then" in that "{I}", as [@wrochna2022] notes.`),
    { draft: `@islands [p. 1] said "a${stop} Then" in that "{W}", as [@wrochna2022] notes.`, expect: 'islands:NOT_FOUND', reason: /arxiv\.org\/pdf\/2109\.00022/ } satisfies Case,
  ]),
  // A quotation that comes after the one in question holds a stop too.
  ...ELLIPSES_IN_WORDS.flatMap((stop) => ['{W}', '{I}'].map((first) =>
    ambiguous(`@islands [p. 1] grants the point but "${first}" and "a${stop} Then" as [@wrochna2022] notes.`))),
  ambiguous('@islands [p. 1] grants the point but "{I}" and "so. Then" as [@wrochna2022] notes.'),
  // A quotation of Wrochna's words that stands apart from the credit: the stop
  // inside the earlier quotation is no sentence end, so nothing splits it from
  // the credit, and the quotation is as ambiguous as it is without that stop.
  ambiguousAfter('@islands [p. 1] wrote "short \u2026 [T]hen more words here" and that "{W}", as [@wrochna2022] notes.'),
  // Where the stop closes the quotation, the sentence ends, and the next
  // quotation is the next work's.
  ...ELLIPSES_IN_WORDS.flatMap((stop) => [
    { draft: `@islands [p. 1] calls it "a point${stop}" "{I}" is what Wrochna wrote [@wrochna2022].`, expect: 'wrochna2022:NOT_FOUND' },
    { draft: `@islands [p. 1] calls it "a point${stop}" "{W}" is what Wrochna wrote [@wrochna2022].`, expect: 'wrochna2022:OK' },
    { draft: `@islands [p. 1] wrote "short${stop} Then more words here." "{I}" is what Wrochna wrote [@wrochna2022].`, expect: ['islands:NOT_FOUND', 'wrochna2022:NOT_FOUND'] },
    { draft: `@islands [p. 1] wrote "short${stop} Then more words here." "{W}" is what Wrochna wrote [@wrochna2022].`, expect: ['islands:NOT_FOUND', 'wrochna2022:OK'] },
  ] satisfies Case[]),
  // An ellipsis outside any quotation ends the sentence, as a full stop does.
  ...ELLIPSES_IN_WORDS.flatMap((stop) => [
    wrochnas(`@islands [p. 1] said${stop} And then "{I}", as [@wrochna2022] notes.`),
    { draft: `@islands [p. 1] said${stop} And then "{W}", as [@wrochna2022] notes.`, expect: 'wrochna2022:OK' } satisfies Case,
  ]),
];

/** A case whose quotation, after one that is not in the work, is checked against neither work. */
function ambiguousAfter(draft: string): Case {
  return { draft, expect: ['islands:NOT_FOUND', 'islands:NOT_FOUND'], reason: AMBIGUOUS_REASON };
}

const LEGS = pandocLegs(needsTool('pandoc'));

for (const [label, legEnv, tool] of LEGS) {
  const env = legEnv();
  test(`verify ${label}: a quotation is checked against the work its own sentence credits, wherever a sentence ends before it`, tool, () => {
    verifyCases(NEW_SENTENCE, env);
  });
  test(`verify ${label}: a sign typed as a character reference ends a credit, and text that is no reference stays as typed`, tool, () => {
    verifyCases(SIGNS, env);
  });
  test(`verify ${label}: a stop before a lower-case letter may end the credit, and a quotation across one is the source of neither work`, tool, () => {
    verifyCases(UNSURE_STOPS, env);
  });
  test(`verify ${label}: a stop inside another quotation's words ends no sentence, and one that closes the quotation does`, tool, () => {
    verifyCases(INSIDE_A_QUOTATION, env);
  });

  test(`verify ${label}: a range typed with -- is compared with the source as the dash Pandoc prints`, tool, () => {
    const pages = (range: string): VerifiedSection => verifySection(
      '# Introduction\n\nThe note cites a symposium paper printed in ' +
        `"Salt Lake City, UT, USA, January 5-8, 2020. SIAM, 2020, pp. ${range}" [@wrochna2022, p. 9].\n`, BIB, env);
    const faithful = pages('1479--1495');
    assert.equal(faithful.status, 0, faithful.out);
    assert.deepEqual(rows(faithful), [['wrochna2022', 'OK']], faithful.out);
    const changed = pages('1479--1496');
    assert.equal(changed.status, 2, changed.out);
    assert.deepEqual(rows(changed), [['wrochna2022', 'NOT_FOUND']], changed.out);
  });

  test(`verify ${label}: a line break typed as <br> with a space beside it is the space Pandoc prints`, tool, () => {
    const broken = ISLANDS_SAYS.replace('question by', 'question <br> by');
    const v = verifySection(`# Introduction\n\nThey write "${broken}" [@islands].\n`, BIB, env);
    assert.equal(v.status, 0, v.out);
    assert.deepEqual(rows(v), [['islands', 'OK']], v.out);
  });

  const quotationsOf = async (forms: readonly Form[], check: (v: VerifiedSection, name: string) => void): Promise<void> => {
    await mapPool(forms, 4, async ([name, draft]) => check(await verifySectionAsync(`# Introduction\n\n${draft}`, BIB, env), name));
  };

  test(`verify ${label}: a made-up quotation is checked against the work cited after a bracket left open at its paragraph's end`, tool, async () => {
    await quotationsOf([
      ['a bracket after it', `They write "${FABRICATED_QUOTE}" [\n\n@islands, p. 1].\n`],
      ['a bracket around it', `They [state that "${FABRICATED_QUOTE}"\n\nas shown in @islands].\n`],
      ['a bracket after a block quotation', `> ${FABRICATED_QUOTE} [see\n\nalso @islands].\n`],
    ], (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], name);
    });
    // The sentence credits one work and the bracket another: it is checked against both, unless it is cited right after its closing mark.
    const two = verifySection(`# Introduction\n\nAs @wrochna2022 says, "${WROCHNA_SAYS}" [see\n\nalso @islands].\n`, BIB, env);
    assert.equal(two.status, 2, two.out);
    assert.deepEqual(rows(two), [['wrochna2022', 'OK'], ['islands', 'NOT_FOUND']], two.out);
    const cited = verifySection(`# Introduction\n\nAs they say, "${WROCHNA_SAYS}" [@wrochna2022] [see\n\nalso @islands].\n`, BIB, env);
    assert.equal(cited.status, 0, cited.out);
    assert.deepEqual(rows(cited), [['wrochna2022', 'OK']], cited.out);
  });

  test(`verify ${label}: a block quotation keeps its source beside a raw format's text that cites another work`, tool, () => {
    const v = verifySection(`# Introduction\n\n> ${FABRICATED_QUOTE} [@islands]\n\`\`\`{=latex}\n[@wrochna2022]\n\`\`\`\n`, BIB, env);
    assert.equal(v.status, 2, v.out);
    assert.ok(rows(v).some(([key, verdict]) => key === 'islands' && verdict === 'NOT_FOUND'), v.out);
  });

  test(`verify ${label}: a made-up quotation under a fence that only looks like a chunk is checked`, tool, async () => {
    await quotationsOf(bodiesOfText(`They write "${FABRICATED_QUOTE}" [@islands].`), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], name);
    });
  });

  test(`verify ${label}: a footnote mark is no word of the quotation it stands in where Pandoc surely reads the note`, tool, async () => {
    await quotationsOf(NOTE_MARKS_LEFT_OUT, (v, name) => {
      assert.equal(v.status, 0, `${name}: ${v.out}`);
      assert.deepEqual(rows(v), [['islands', 'OK']], name);
    });
    const end = verifySection(`# Introduction\n\nThey write "${ISLANDS_SAYS}[^1]" [@islands].\n\n[^1]: Emphasis added.\n`, BIB, env);
    assert.equal(end.status, 0, end.out);
    assert.deepEqual(rows(end), [['islands', 'OK']], end.out);
  });

  test(`verify ${label}: a footnote mark Pandoc prints as typed, or may, is part of the quotation, which is not in the source`, tool, async () => {
    await quotationsOf([...NOTE_MARKS_PRINTED, ...NOTE_MARKS_KEPT], (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.ok(v.record.quotes.some((q) => q.citekey === 'islands' && q.verdict === 'NOT_FOUND'), `${name}: ${JSON.stringify(rows(v))}`);
    });
    // The reason names the mark, and moving it as it says clears the verdict.
    const marked = verifySection(`# Introduction\n\nThey write "${ISLANDS_SAYS}[^1]" [@islands].\n\n  [^1]: Emphasis added.\n`, BIB, env);
    assert.equal(marked.status, 2, marked.out);
    assert.match(marked.record.quotes[0]!.reason, /the footnote mark \[\^1\] was read as words of the quotation: put it after the quotation's citation/);
    const moved = verifySection(`# Introduction\n\nThey write "${ISLANDS_SAYS}" [@islands].[^1]\n\n  [^1]: Emphasis added.\n`, BIB, env);
    assert.equal(moved.status, 0, moved.out);
  });

  test(`verify ${label}: a made-up quotation that opens with a footnote mark is read, whatever its quotation marks`, tool, async () => {
    const [first, ...rest] = FABRICATED_QUOTE.split(' ');
    const madeUp = `[^1]${first} ${rest.slice(0, 2).join(' ')}[^1] ${rest.slice(2).join(' ')}`;
    const marks = [['"', '"'], ['“', '”'], ['&ldquo;', '&rdquo;'], ['„', '“'], ['«', '»']] as const;
    await quotationsOf(marks.map(([a, b]): Form => [a, `They write ${a}${madeUp}${b} [@islands].\n\n[^1]: A note.\n`]), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], name);
    });
  });
}

// Pandoc reads a bare `-@key` as a hyphen and a narrative citation, and prints
// `-Author (year)` (only `[-@key]` leaves the author out). Right after a
// quotation it takes the quotation, as `@key` does, from a work the sentence or
// the paragraph before names.

/** Drafts that print `words` right before a `-@wrochna2022`, `[-@wrochna2022]` among them, under another work's name. */
const beforeDashAt = (words: string): ReadonlyArray<readonly [string, string]> => [
  ['after the closing mark', `See @islands words "${words}" -@wrochna2022.`],
  ['after the closing mark with no space', `See @islands words "${words}"-@wrochna2022.`],
  ['after a locator in parentheses', `See @islands words "${words}" (p. 1) -@wrochna2022.`],
  ['in brackets', `See @islands words "${words}" [-@wrochna2022].`],
  ['in an inline note', `See the note.[^x](@islands) words^["${words}" -@wrochna2022]`],
  ['opening the paragraph after a block quotation', `As @islands argues:\n\n> ${words}\n\n-@wrochna2022.`],
];

test('a -@key right after a quotation is the work it is attributed to', () => {
  for (const [name, draft] of beforeDashAt(WROCHNA_SAYS)) {
    assert.deepEqual(findQuotes(draft).map((q) => q.citation?.items.map((i) => i.key)), [['wrochna2022']], name);
  }
  // After words of its own the citation is not the quotation's.
  assert.equal(findQuotes(`See @islands words "${WROCHNA_SAYS}" and -@wrochna2022.`)[0]!.citation?.items[0]!.key, 'islands');
});

for (const [leg, env, tool] of pandocLegs(needsTool('pandoc'))) {
  test(`verify ${leg}: a quotation before -@key is checked against that work, not one named earlier`, tool, async () => {
    for (const [words, verdict, status] of [[ISLANDS_SAYS, 'NOT_FOUND', 2], [WROCHNA_SAYS, 'OK', 0]] as const) {
      await mapPool(beforeDashAt(words), 3, async ([name, draft]) => {
        const v = await verifySectionAsync(`# Introduction\n\n${draft}\n`, BIB, env());
        assert.equal(v.status, status, `${name}: ${v.out}`);
        assert.deepEqual(rows(v), [['wrochna2022', verdict]], `${name}: ${v.out}`);
      });
    }
  });
}

// A citation that opens a parenthesis right after a quotation is printed beside
// it, as one in square brackets is, though a short parenthesis there is
// otherwise read past as a page note or an aside.

/** Drafts that print `words` right before a parenthesis `@wrochna2022` opens, under another work's name. */
const beforeParenthesis = (words: string): ReadonlyArray<readonly [string, string]> => [
  ['(@key)', `See @islands words "${words}" (@wrochna2022).`],
  ['(-@key)', `See @islands words "${words}" (-@wrochna2022).`],
  ['(@key, p. 1)', `See @islands words "${words}" (@wrochna2022, p. 1).`],
  ['(@key [p. 1])', `See @islands words "${words}" (@wrochna2022 [p. 1]).`],
  ['([@key])', `See @islands words "${words}" ([@wrochna2022]).`],
  ['several works', `See @islands words "${words}" (@wrochna2022, pp. 1-2; @wrochna2022 [p. 3]).`],
  ['after a page in parentheses', `See @islands words "${words}" (p. 1) (@wrochna2022).`],
  ['after a stop inside the marks', `See @islands words "${words}." (@wrochna2022)`],
  ['in an inline note', `See the note.[^x](@islands) words^["${words}" (@wrochna2022)]`],
  ['opening the paragraph after a block quotation', `As @islands argues:\n\n> ${words}\n\n(@wrochna2022, p. 1)`],
];

const attributedTo = (md: string): string[][] => findQuotes(md).map((q) => q.citation?.items.map((i) => i.key) ?? []);

test('a citation that opens a parenthesis right after a quotation is the work it is attributed to', () => {
  for (const [name, draft] of beforeParenthesis(WROCHNA_SAYS)) assert.deepEqual(attributedTo(draft), [['wrochna2022']], name);
  // A citation that follows the parenthesis keeps the quotation, and one that does not open it is not right after it.
  for (const [after, key] of [
    [' (@wrochna2022) [@c]', 'c'], [' (p. 4) [@c]', 'c'], [' (see @wrochna2022)', 'islands'], [', as @wrochna2022 notes', 'islands'],
  ] as const) {
    assert.deepEqual(attributedTo(`See @islands words "${WROCHNA_SAYS}"${after}.`), [[key]], after);
  }
});

for (const [leg, env, tool] of pandocLegs(needsTool('pandoc'))) {
  test(`verify ${leg}: a quotation before (@key) is checked against that work, not one named earlier`, tool, async () => {
    for (const [words, verdict, status] of [[ISLANDS_SAYS, 'NOT_FOUND', 2], [WROCHNA_SAYS, 'OK', 0]] as const) {
      await mapPool(beforeParenthesis(words), 3, async ([name, draft]) => {
        const v = await verifySectionAsync(`# Introduction\n\n${draft}\n`, BIB, env());
        assert.equal(v.status, status, `${name}: ${v.out}`);
        assert.deepEqual(rows(v), [['wrochna2022', verdict]], `${name}: ${v.out}`);
      });
    }
  });
}

// A parenthesis takes the quotation before it only where it holds nothing but
// citations and their locators: one that goes on in words is the writer's own
// remark about the work it opens with.

// A bare `@key` right after a quotation is not the quotation's where a full
// stop or a blank line ended the quoted sentence, the sentence goes on after
// the key with a word, and the sentence names an earlier work: the key is the
// subject of the next sentence. English prose read by signs, no parse.

/** Drafts that print `words` under Leuchtner's name, then turn to Wrochna's work. */
const thenTurnsTo = (words: string): ReadonlyArray<readonly [string, string]> => [
  ['(@key disagrees.)', `@islands [p. 1] wrote "${words}" (@wrochna2022 disagrees.)`],
  ['(@key, however, …)', `@islands wrote "${words}" (@wrochna2022, however, disagrees.)`],
  ['(@key\'s reply …)', `@islands wrote "${words}" (@wrochna2022's reply is short.)`],
  ['(@key …) as the next paragraph', `@islands wrote "${words}"\n\n(@wrochna2022 shows otherwise.)`],
  ['(@key …) after a block quotation', `As @islands argues:\n\n> ${words}\n\n(@wrochna2022 disagrees.)`],
  ['a stop inside the marks', `As @islands [p. 1] wrote, "${words}." @wrochna2022 disagrees.`],
  ['a stop after the marks', `As @islands [p. 1] wrote, "${words}". @wrochna2022 disagrees.`],
  ['a -@key that starts the next sentence', `As @islands wrote, "${words}." -@wrochna2022 disagrees.`],
  ['a next paragraph', `As @islands [p. 1] wrote, "${words}."\n\n@wrochna2022 disagrees.`],
  ['a next paragraph after a block quotation', `As @islands argues:\n\n> ${words}\n\n@wrochna2022 disagrees.`],
];

for (const [leg, env, tool] of pandocLegs(needsTool('pandoc'))) {
  test(`verify ${leg}: a remark or a new sentence about another work leaves the quotation to the work credited`, tool, async () => {
    for (const [words, verdict, status] of [[WROCHNA_SAYS, 'NOT_FOUND', 2], [ISLANDS_SAYS, 'OK', 0]] as const) {
      await mapPool(thenTurnsTo(words), 3, async ([name, draft]) => {
        const v = await verifySectionAsync(`# Introduction\n\n${draft}\n`, BIB, env());
        assert.equal(v.status, status, `${name}: ${v.out}`);
        assert.deepEqual(rows(v), [['islands', verdict]], `${name}: ${v.out}`);
      });
    }
  });
}

/** Whose each quotation of `md` is: its keys, and `or` the key it is ambiguous with. */
const read = (md: string): string =>
  findQuotes(md).map((q) => {
    const keys = q.citation?.items.map((i) => i.key) ?? [];
    const rivals = q.rival?.items.map((i) => i.key).filter((k) => !keys.includes(k)) ?? [];
    return [keys.join('+'), ...rivals.map((k) => `or ${k}`)].join(' ');
  }).join(', ');

test('a parenthesis takes a quotation only where it holds nothing but citations and their locators', () => {
  const after = (paren: string): string => read(`@a wrote "${WROCHNA_SAYS}" ${paren}`);
  for (const paren of ['(@b).', '(-@b; @c).', '(@b [p. 1]; @c, p. 2).', '(@b, pp. 4-5).', '(@b, chap. 2)', '( @b , p. 4 ).']) {
    assert.match(after(paren), /^b\b/, paren);
  }
  for (const paren of [
    '(@b disagrees.)', '(@b, however, disagrees.)', '(@b\'s reply)', '(@b, p. 4, disagreeing)', '(@b; see @c).', '(@b and others).',
  ]) {
    assert.equal(after(paren), 'a', paren);
  }
});

test('a bare @key that goes on into a new sentence is not the quotation before the stop', () => {
  const W = WROCHNA_SAYS;
  for (const [draft, expect] of [
    // Stays with the key right after the quotation.
    [`As @a wrote, "${W}," @b wrote.`, 'b'],
    [`As @a wrote, "${W}" @b agrees.`, 'b'],
    [`As @a wrote, "${W}." @b.`, 'b'],
    [`As @a wrote, "${W}." @b [p. 4].`, 'b'],
    [`As @a wrote, "${W}." -@b, p. 4.`, 'b'],
    [`As @a wrote, "${W}." [@b] disagrees.`, 'b'],
    [`"${W}." @b argued.`, 'b'],
    [`"${W}?" @b asked.`, 'b'],
    // The next sentence's subject.
    [`As @a wrote, "${W}." @b, however, disagrees.`, 'a'],
    [`As @a wrote, "${W}." @b's reply is short.`, 'a'],
    [`As @a wrote, "${W}." @b [p. 4] disagrees.`, 'a'],
    [`As @a wrote, "${W}." (p. 4) @b disagrees.`, 'a'],
    [`As @a wrote, "${W}" (p. 4). @b disagrees.`, 'a'],
    [`Some agree [@a]: "${W}." @b disagrees.`, 'a'],
    [`As @a wrote, "${W}." @b disagrees [@c].`, 'a'],
    // A `?` or `!` of the quoted words may not end the writer's sentence.
    [`As @a wrote, "${W}?" @b disagrees.`, 'a or b'],
    [`As @a wrote, "${W}!" @b disagrees.`, 'a or b'],
    [`As @a wrote, "${W}?" @a adds.`, 'a'],
    // A block quotation and the paragraph after it.
    [`As @a argues:\n\n> ${W}\n\n@b [p. 4] records this.`, 'a'],
    [`As @a argues:\n\n> ${W}\n\n@b [p. 4]`, 'b'],
    [`As @a argues:\n\n> ${W}\n\n[@c, p. 4]`, 'c'],
    [`As @a argues:\n\n> ${W}\n\n[@c] records this.`, 'c'],
    [`As @a argues.\n\n> ${W}\n\n@b records this.`, 'b'],
    [`The point is plain:\n\n> ${W}\n\n@b records this.`, 'b'],
  ] as const) {
    assert.equal(read(draft), expect, draft);
  }
});
