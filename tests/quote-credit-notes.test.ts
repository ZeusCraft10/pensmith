// tests/quote-credit-notes.test.ts — a quotation credited through a note is
// checked against the note's work.
//
// A note-style paper (Chicago notes) cites a quotation in a footnote. Such a
// quotation used to be credited to nobody: a warning at ten words or more, and
// nothing at all below, so an invented quotation read `verified` and was kept
// by compile. The note's first citation is now the quotation's work, as if it
// were typed where the mark stands.
//
// The recordings are arXiv's PDF of "A Note on Visible Islands"
// (arXiv:2109.00022) and DataCite's record of arXiv:1706.03762.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifySection, VISIBLE_ISLANDS_BIB, WROCHNA_NOTE_BIB, type VerifiedSection } from './lib/verify-cli.js';
import { findQuotes } from '../bin/lib/citation-grammar.js';
import { extractQuotes } from '../bin/lib/quote-extractor.js';

const BIB = VISIBLE_ISLANDS_BIB('islands') + WROCHNA_NOTE_BIB;

const VASWANI = '@misc{vaswani2017,\n  title = {Attention Is All You Need},\n' +
  '  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},\n' +
  '  year = {2017},\n  doi = {10.48550/arXiv.1706.03762}\n}\n';

// Page 1 of the islands paper, word for word.
const ISLANDS_SAYS = 'we study a relaxed version of this question by replacing holes with visible islands';
// Words the paper does not hold.
const INVENTED = 'visible islands of every size exist in every large point set we tried';

const verify = (body: string, bib = BIB): VerifiedSection => verifySection(`# Introduction\n\n${body}\n`, bib);
const rows = (v: VerifiedSection): Array<[string, string]> => v.record.quotes.map((q) => [q.citekey, q.verdict]);
const credited = (md: string): Array<[string, string]> => extractQuotes(md).map((q) => [q.citekey, q.text]);

test('an invented quotation credited through a footnote is checked, and the section is not verified', () => {
  const v = verify(
    'Vaswani and colleagues claim that "attention always beats every other architecture on every benchmark"[^1].\n\n' +
    '[^1]: @vaswani2017, p. 1.',
    VASWANI,
  );
  assert.notEqual(v.record.status, 'verified', v.out);
  assert.deepEqual(rows(v).map(([k]) => k), ['vaswani2017'], v.out);
  assert.notEqual(v.record.quotes[0]!.verdict, 'OK', v.out);
});

test('an invented quotation is blocked wherever the note mark stands', () => {
  // One invented quotation for each position, told apart by its first word.
  const positions: Array<[string, (q: string, label: string) => string]> = [
    ['Before', (q, n) => `The authors say "${q}"[^${n}].`],
    ['After', (q, n) => `The authors say "${q}."[^${n}]`],
    ['Comma', (q, n) => `They found "${q}",[^${n}] and moved on.`],
    ['Stop', (q, n) => `They found "${q}".[^${n}] More follows.`],
    ['Emphasis', (q, n) => `The authors say *"${q}"*[^${n}].`],
    ['Later', (q, n) => `The claim "${q}" is made early on.[^${n}]`],
    ['Listed', (q, n) => `- The authors say "${q}"[^${n}].`],
    ['Celled', (q, n) => `| Claim | Source |\n|---|---|\n| "${q}"[^${n}] | islands |`],
    ['Blocked', (q, n) => `> ${q}[^${n}]`],
    ['Headed', (q, n) => `## "${q}"[^${n}]`],
    ['Parted', (q, n) => `The authors say "${q}" (p. 1).[^${n}]`],
  ];
  const texts = positions.map(([word]) => `${word} ${INVENTED}`);
  const body = positions.map(([, form], i) => form(texts[i]!, `n${i}`)).join('\n\n');
  const notes = positions.map((_, i) => `[^n${i}]: @islands, p. 1.`).join('\n\n');
  const v = verify(`${body}\n\nTwice "First ${INVENTED}"[^a] and "Second ${INVENTED}"[^b] in one sentence.\n\n${notes}\n\n[^a]: @islands, p. 1.\n\n[^b]: @islands, p. 2.`);
  const got = v.record.quotes.map((q) => [q.quote.split(' ')[0], q.citekey, q.verdict]);
  const want = [...positions.map(([word]) => word), 'First', 'Second'].map((word) => [word, 'islands', 'NOT_FOUND']);
  assert.deepEqual(got.sort(), want.sort(), v.out);
  assert.equal(v.status, 2, v.out);
});

test('a definition above, far below, indented over two paragraphs or given twice is followed', () => {
  const quoted = (label: string): string => `They say "${INVENTED}"[^${label}].`;
  const filler = 'Nothing else is claimed here.\n\n'.repeat(30);
  for (const [what, md] of [
    ['above', `[^1]: @islands, p. 1.\n\n${quoted('1')}`],
    ['far below', `${quoted('1')}\n\n${filler}[^1]: @islands, p. 1.`],
    ['second paragraph', `${quoted('1')}\n\n[^1]: A remark on method.\n\n    The words are from @islands, p. 1.`],
    // Pandoc prints the last of two definitions.
    ['twice', `${quoted('1')}\n\n[^1]: @wrochna2022.\n\n[^1]: @islands, p. 1.`],
  ] as const) {
    assert.deepEqual(credited(md), [['islands', INVENTED]], what);
  }
});

test('a real quotation credited through a footnote or an inline note is found', () => {
  const v = verify(
    `In their words, "${ISLANDS_SAYS}"[^1].\n\nThey repeat that "${ISLANDS_SAYS}".^[See [@islands, p. 1].]\n\n` +
    '[^1]: See [@islands, p. 1].',
  );
  assert.deepEqual(rows(v), [['islands', 'OK'], ['islands', 'OK']], v.out);
  assert.equal(v.record.status, 'verified', v.out);
});

test('a short quotation with an inline note whose text has a full stop is checked', () => {
  const v = verify(`They say "${INVENTED}"^[See Smith. @islands, p. 1.].`);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], v.out);
});

test('a citation right after the quotation wins over its note', () => {
  for (const md of [
    `"${INVENTED}" [@islands, p. 1][^1].\n\n[^1]: Compare @wrochna2022.`,
    `"${INVENTED}"[^1] [@islands, p. 1].\n\n[^1]: Compare @wrochna2022.`,
    `"${INVENTED}"^[Compare @wrochna2022.] [@islands, p. 1].`,
  ]) {
    assert.deepEqual(credited(md), [['islands', INVENTED]], md);
  }
});

test('a note that cites several works is read by its first citation', () => {
  const md = `"${INVENTED}"[^1]\n\n[^1]: @islands, p. 1; compare @wrochna2022.`;
  assert.deepEqual(credited(md), [['islands', INVENTED]]);
});

test('a note that holds no citation leaves the quotation unattributed, and lists it at any length', () => {
  const short = 'every set of points';
  const v = verify(`They say "${short}"[^1], which @islands disputes elsewhere.\n\n[^1]: A remark on method.\n\n` +
    `Prior work [@islands] exists.\n\nOthers say "${short} again"^[A remark on method.].\n\nA label "${short} once more"[^nowhere] with no note.`);
  assert.deepEqual(credited(`"${short}"[^1]\n\n[^1]: A remark.`), [['', short]]);
  assert.deepEqual(credited(`"${short}"^[A remark.]`), [['', short]]);
  // A label with no definition is no note.
  assert.deepEqual(credited(`"${short}"[^nowhere]`), []);
  assert.ok(rows(v).some(([k, verdict]) => k === '(no citation)' && verdict === 'UNATTRIBUTED'), v.out);
  // A term of a word or two is left alone, as with a typed citation.
  assert.deepEqual(credited('"deep learning"[^1]\n\n[^1]: A remark.'), []);
});

test('the note\'s work and a work the sentence names are two works: the quotation is checked against neither', () => {
  const v = verify(`@wrochna2022 writes that "${ISLANDS_SAYS}"[^1].\n\n[^1]: @islands, p. 1.`);
  assert.equal(rows(v).length, 1, v.out);
  assert.equal(v.status, 2, v.out);
  assert.match(v.record.quotes[0]!.reason, /checked it against neither/);
});

test('a footnote on a heading, a row or an item gives no work to another one', () => {
  for (const md of [
    `## The "so called visible islands" question\nA sentence.[^1]\n\n[^1]: @islands.`,
    `| a | b |\n|---|---|\n| "so called visible islands" | x |\n| y | z[^1] |\n\n[^1]: @islands.`,
    `- The "so called visible islands" question\n- Another point.[^1]\n\n[^1]: @islands.`,
    `A "so called visible islands" question. Another point.[^1]\n\n[^1]: @islands.`,
  ]) {
    assert.deepEqual(credited(md), [], md);
  }
});

test('a note inside a note is no note, and a quotation in a note is read as before', () => {
  const md = 'See the remark.[^1]\n\n[^1]: He writes "so called visible islands"[^2] there.\n\n[^2]: @islands.';
  assert.deepEqual(credited(md), []);
  const cited = 'See the remark.[^1]\n\n[^1]: He writes "so called visible islands" [@islands].';
  assert.deepEqual(credited(cited), [['islands', 'so called visible islands']]);
  // The sentence of the draft still credits a quotation in an inline note.
  assert.deepEqual(credited('@islands argues^[He calls it "so called visible islands".] so.'), [['islands', 'so called visible islands']]);
});

test('the citation a note-credited quotation holds stands where the mark stands', () => {
  const md = `They say "${INVENTED}"[^1].\n\n[^1]: @islands, p. 1.`;
  const [q] = findQuotes(md);
  assert.equal(md.slice(q!.citation!.start, q!.citation!.end), '[^1]');
  assert.equal(md.slice(q!.noteCitation!.start, q!.noteCitation!.end), '@islands');
});

const block = `> ${INVENTED}`;

test('a block quotation takes the work of the dash line under it', () => {
  for (const line of [
    '--- [@islands, p. 3]', '-- [@islands]', '— [@islands]', '– Ada Lovelace [@islands]', '&mdash; [@islands]', '--- Lovelace[^1]',
  ]) {
    assert.deepEqual(credited(`${block}\n\n${line}\n\n[^1]: @islands.`), [['islands', INVENTED]], line);
  }
  // The dash line names the source over an introduction that cites another work.
  assert.deepEqual(credited(`@wrochna2022 is blunt:\n\n${block}\n\n— [@islands]`), [['islands', INVENTED]]);
  // A rule is no dash line, and a dash line with no citation credits nothing.
  for (const md of [`${block}\n\n---\n\nSee the rest [@islands].`, `${block}\n\n— Ada Lovelace`]) {
    assert.deepEqual(credited(md), [['', INVENTED]], md);
  }
});

test('a dash line inside a block quotation credits it, and a bare dash is no quoted word', () => {
  for (const line of ['--- [@islands, p. 3]', '— [@islands]', '— [^1]']) {
    assert.deepEqual(credited(`> ${ISLANDS_SAYS}\n> ${line}\n\n[^1]: @islands.`), [['islands', ISLANDS_SAYS]], line);
  }
});

test('an introduction that ends in a comma and holds a citation credits the quotation', () => {
  for (const md of [
    `In their words [@islands, p. 3],\n\n${block}`,
    `In their words,[^1]\n\n${block}\n\n[^1]: @islands.`,
    `As @islands puts it,\n\n${block}`,
    `In their words [@islands, p. 3],\n\n"${INVENTED}."`,
    `In their words [@islands, p. 3]:\n\n"${INVENTED}."`,
    `The authors write:[^1]\n\n[^1]: @islands.\n\n"${INVENTED}"`,
  ]) {
    assert.deepEqual(credited(md), [['islands', INVENTED]], md);
  }
  // With no citation in it, an introduction credits nothing.
  assert.deepEqual(credited(`Put simply,\n\n${block}\n\n`), [['', INVENTED]]);
});

test('an invented quotation under a dash line or a comma introduction is blocked by verify', () => {
  const v = verify(`In their words [@islands, p. 3],\n\n> First ${INVENTED}\n\nMore follows.\n\n> Second ${INVENTED}\n\n--- [@islands, p. 3]`);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND'], ['islands', 'NOT_FOUND']], v.out);
  assert.equal(v.status, 2, v.out);
});
