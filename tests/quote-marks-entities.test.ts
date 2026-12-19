// tests/quote-marks-entities.test.ts — a quotation whose marks are typed as
// character references is checked like any other.
//
// Pandoc prints `&ldquo;`, `&#8220;`, `&quot;` and the other references to a
// quotation mark as the marks themselves, so the export shows the words in
// quotation marks beside the citation. The grammar read only the characters,
// so a quotation typed that way was never checked against its source: an
// invented one verified, compiled and exported. Pandoc reads no quotation
// there either (it prints the marks as plain text), so its cross-check stayed
// silent too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REFERENCE_MARK_FORMS, VISIBLE_ISLANDS_BIB, verifyClippedWordMarks, verifyMarkerInReferenceMarks, verifyQuotationInCitationInQuotation, verifySection } from './lib/verify-cli.js';
import { compiledPaper, nothingExported, pathWithoutPandoc, refusedDone, runCli } from './lib/export-fixture.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);
// Not in "A Note on Visible Islands".
const INVENTED = 'visible islands of every size exist in every large point set we tried';
// Page 1 of it, word for word.
const FAITHFUL = 'In this paper, we study a relaxed version of this question by replacing holes with visible islands';

const quoting = ([open, close]: readonly [string, string], words: string): string =>
  `Its authors concluded that ${open}${words}${close} [@${KEY}, p. 2].`;

test('verify checks a quotation in marks typed as character references against its source: an invented one is NOT_FOUND, a faithful one OK', () => {
  const paragraphs = REFERENCE_MARK_FORMS.flatMap((form) => [quoting(form, INVENTED), quoting(form, FAITHFUL)]);
  const v = verifySection(`# Introduction\n\n${paragraphs.join('\n\n')}\n`, BIB);
  const rows = v.record.quotes;
  assert.equal(rows.length, paragraphs.length, `one quotation row per paragraph:\n${JSON.stringify(rows, null, 1)}\n${v.out}`);
  REFERENCE_MARK_FORMS.forEach(([open], k) => {
    const invented = rows[2 * k]!;
    const faithful = rows[2 * k + 1]!;
    assert.equal(invented.verdict, 'NOT_FOUND', `${open}: ${JSON.stringify(invented)}`);
    assert.match(invented.reason, /arxiv\.org\/pdf\/2109\.00022/, `${open}: checked against its arXiv PDF`);
    assert.equal(faithful.verdict, 'OK', `${open}: ${JSON.stringify(faithful)}`);
    for (const row of [invented, faithful]) {
      assert.ok(!row.quote.includes('&'), `${open}: the quotation is read decoded: ${row.quote}`);
      assert.equal(row.citekey, KEY);
    }
    assert.ok(INVENTED.startsWith(invented.quote), `${open}: ${invented.quote}`);
    assert.ok(FAITHFUL.startsWith(faithful.quote), `${open}: ${faithful.quote}`);
  });
  // The grammar reads every one of them, so a cross-check with Pandoc finds
  // no quotation it missed.
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test("verify takes a source's own marker in a quotation in marks typed as character references for the quotation's, not a citation typed as text", () => {
  // Page 1 of the work, with its own reference marker. The quotation is
  // checked against the source, so the marker is the source's; Pandoc prints
  // the marks as text, and its prose is read the same way.
  verifyMarkerInReferenceMarks(KEY);
});

const paper = (): Promise<string> => compiledPaper({
  title: 'Visible Islands',
  bib: BIB,
  sections: [{ slug: 'intro', title: 'Introduction', draft: `${quoting(REFERENCE_MARK_FORMS[0]!, INVENTED)}\n`, sources: [KEY] }],
});

test('verify and compile refuse a section that quotes invented words in marks typed as character references', async () => {
  // compile gates on the verdicts verify records, so verify runs first.
  const root = await paper();
  const verified = runCli(['verify', '1'], root);
  assert.equal(verified.status, 2, verified.stdout + verified.stderr);
  const compiled = runCli(['compile'], root);
  assert.equal(compiled.status, 2, compiled.stdout + compiled.stderr);
  assert.match(compiled.stdout + compiled.stderr, /NOT_FOUND/);
});

test('done refuses to export invented words in marks typed as character references, though the section was recorded as verified', async () => {
  // The paper's records say verified, as verify wrote them before it read
  // these marks: done's own check of the text it exports is what refuses.
  const root = await paper();
  const out = refusedDone(root, 'docx');
  assert.match(out, /NOT_FOUND/, out);
  nothingExported(root);
});

// A single mark typed as a reference before a clipped word (`&lsquo;Tis`,
// `&lsquo;em`) is no apostrophe: it is the opening mark the author typed, and
// the export prints it as one. Pandoc reads no quotation there, so without it
// the grammar is the only reader, and the words from the mark to its closer
// are checked against the source. With Pandoc the same check runs from the
// cross-check test, which the export lane runs.
test('verify without Pandoc: quotations that open with a mark typed as a reference before a clipped word are read, and checked against the source', () => {
  verifyClippedWordMarks(KEY, { PATH: pathWithoutPandoc() });
});

// The checked text of a quotation leaves out the prefix and suffix of a
// citation inside it, so a quotation in a suffix is read for itself, as one of
// that citation, or no reader checks the words: without Pandoc the grammar is
// the only one. The same check with Pandoc runs from the cross-check test.
test('verify without Pandoc: a quotation in the suffix of a citation inside a quotation is read, and checked against the source', () => {
  verifyQuotationInCitationInQuotation(KEY, { PATH: pathWithoutPandoc() });
});

// The paper's records say verified, as verify wrote them before it read the
// suffix: the checks of compile and done read the text they use.
const nestedPaper = (): Promise<string> => compiledPaper({
  title: 'Visible Islands',
  bib: BIB,
  sections: [{
    slug: 'intro',
    title: 'Introduction',
    draft: `The authors write “n(k, ℓ) exists [@${KEY}, p. 2, "${INVENTED}"] by the result of Abel” here.\n`,
    sources: [KEY],
  }],
});

test('verify and compile refuse invented words in the suffix of a citation inside a quotation', async () => {
  const root = await nestedPaper();
  const verified = runCli(['verify', '1'], root);
  assert.equal(verified.status, 2, verified.stdout + verified.stderr);
  const compiled = runCli(['compile'], root);
  assert.equal(compiled.status, 2, compiled.stdout + compiled.stderr);
  assert.match(compiled.stdout + compiled.stderr, /NOT_FOUND/);
});

test('done refuses to export invented words in the suffix of a citation inside a quotation, though the section was recorded as verified', async () => {
  const root = await nestedPaper();
  const out = refusedDone(root, 'docx');
  assert.match(out, /NOT_FOUND/, out);
  nothingExported(root);
});
