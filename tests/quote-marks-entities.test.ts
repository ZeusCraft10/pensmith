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
import { VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';
import { compiledPaper, nothingExported, refusedDone, runCli } from './lib/export-fixture.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);
// Not in "A Note on Visible Islands".
const INVENTED = 'visible islands of every size exist in every large point set we tried';
// Page 1 of it, word for word.
const FAITHFUL = 'In this paper, we study a relaxed version of this question by replacing holes with visible islands';

// Each pair of marks, typed as character references: named, decimal and
// hexadecimal, double and single, guillemets set off with spaces, and German
// low-high marks.
const FORMS: ReadonlyArray<readonly [string, string]> = [
  ['&ldquo;', '&rdquo;'],
  ['&#8220;', '&#8221;'],
  ['&#x201C;', '&#x201D;'],
  ['&quot;', '&quot;'],
  ['&laquo; ', ' &raquo;'],
  ['&bdquo;', '&ldquo;'],
  ['&lsquo;', '&rsquo;'],
];

const quoting = ([open, close]: readonly [string, string], words: string): string =>
  `Its authors concluded that ${open}${words}${close} [@${KEY}, p. 2].`;

test('verify checks a quotation in marks typed as character references against its source: an invented one is NOT_FOUND, a faithful one OK', () => {
  const paragraphs = FORMS.flatMap((form) => [quoting(form, INVENTED), quoting(form, FAITHFUL)]);
  const v = verifySection(`# Introduction\n\n${paragraphs.join('\n\n')}\n`, BIB);
  const rows = v.record.quotes;
  assert.equal(rows.length, paragraphs.length, `one quotation row per paragraph:\n${JSON.stringify(rows, null, 1)}\n${v.out}`);
  FORMS.forEach(([open], k) => {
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
  const said = 'However, a famous construction due to Horton [2] shows that this is false';
  const draft = FORMS.map(([open, close]) => `The authors write ${open}${said}${close} [@${KEY}].`).join('\n\n');
  const v = verifySection(`# Introduction\n\n${draft}\n`, BIB);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), FORMS.map(() => 'OK'), JSON.stringify(v.record.quotes, null, 1));
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

const paper = (): Promise<string> => compiledPaper({
  title: 'Visible Islands',
  bib: BIB,
  sections: [{ slug: 'intro', title: 'Introduction', draft: `${quoting(FORMS[0]!, INVENTED)}\n`, sources: [KEY] }],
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
