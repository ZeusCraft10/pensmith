// tests/pass3-arxiv.test.ts — quotations of a work known by its arXiv record.
//
// Computer science prefers arXiv's record of a work, so a work kept under it
// prints only its arXiv identifiers, and many computer-science papers (those
// posted only to arXiv) have no DOI at all. Pass 3 found a work's text only
// through a DOI, so every quotation of such a work was PDF_UNAVAILABLE: never
// checked, and never blocked. Its text is at its arXiv PDF.
//
// The recordings are arXiv's own answers: its record and PDF of "A note on
// hardness of promise hypergraph colouring" (arXiv:2205.14719, no DOI), and
// its PDF of "A Note on Visible Islands" (arXiv:2109.00022, which also has a
// DOI).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reCheckFinalMd } from '../bin/cli/done.js';
import { runPass3 } from '../bin/lib/verify/pass3.js';
import { parseBibForPass1 } from '../bin/lib/verify/pass1.js';
import { readIntake } from '../bin/lib/intake-record.js';
import { runCli } from './lib/export-fixture.js';
import { verifySection } from './lib/verify-cli.js';

// As CITATIONS.bib writes a work kept under its arXiv record.
const NOTE_BIB =
  '@misc{wrochna2022,\n  title = {A note on hardness of promise hypergraph colouring},\n  author = {Wrochna, Marcin},\n' +
  '  year = {2022},\n  eprint = {2205.14719},\n  archiveprefix = {arXiv}\n}\n';
const ISLANDS_BIB =
  '@misc{leuchtner2022,\n  title = {A Note on Visible Islands},\n  author = {Leuchtner, Sophie and Nicol{\\\'a}s, Carlos M. and Suk, Andrew},\n' +
  '  year = {2022},\n  eprint = {2109.00022},\n  archiveprefix = {arXiv}\n}\n';

// Page 1 of the note, and the same sentence with one word changed.
const NOTE_SAYS = 'Thus instead of a more quantitative analysis, we use only constants everywhere';
const NOTE_CHANGED = 'Thus instead of a more quantitative analysis, we use only variables everywhere';
const ISLANDS_SAYS = 'In this paper, we study a relaxed version of this question by replacing holes with visible islands';

const quoting = (key: string, quote: string): string => `# Introduction\n\nAs the authors put it, "${quote}" [@${key}, p. 1].\n`;

async function quoteVerdicts(draft: string, bibText: string): Promise<Array<{ verdict: string; reason: string }>> {
  const bib = await parseBibForPass1(bibText);
  return runPass3(draft, bib.entries, bib.fields);
}

test('a quotation of a work known only by its arXiv ID is checked against its arXiv PDF and found', async () => {
  const [r] = await quoteVerdicts(quoting('wrochna2022', NOTE_SAYS), NOTE_BIB);
  assert.equal(r?.verdict, 'OK', r?.reason);
  assert.match(r!.reason, /https:\/\/arxiv\.org\/pdf\/2205\.14719/);
});

test('a quotation of a work known only by its arXiv ID that its arXiv PDF does not print is NOT_FOUND', async () => {
  const [r] = await quoteVerdicts(quoting('wrochna2022', NOTE_CHANGED), NOTE_BIB);
  assert.equal(r?.verdict, 'NOT_FOUND', r?.reason);
});

// An arXiv ID that names another paper reads that paper's PDF, which does
// not print the cited work's title: its words are not taken for the cited
// work's, so they are checked against nothing.
test('a quotation of a work whose arXiv ID names another paper is not checked against that paper\'s PDF', async () => {
  const wrongId = NOTE_BIB.replace('title = {A note on hardness of promise hypergraph colouring}', 'title = {Promise Colourings of Imaginary Hypergraphs}');
  const [r] = await quoteVerdicts(quoting('wrochna2022', NOTE_SAYS), wrongId);
  assert.equal(r?.verdict, 'PDF_UNAVAILABLE', r?.reason);
  assert.match(r!.reason, /the arXiv PDF of 2205\.14719 was not taken for the cited work: https:\/\/arxiv\.org\/pdf\/2205\.14719: could not be confirmed as the cited work: its opening does not print its title/);
});

test('a work with a DOI, printed with only its arXiv ID, is checked against its arXiv PDF', async () => {
  // Under computer-science the arXiv record is kept and only its eprint printed.
  const [r] = await quoteVerdicts(quoting('leuchtner2022', ISLANDS_SAYS), ISLANDS_BIB);
  assert.equal(r?.verdict, 'OK', r?.reason);
});

// Google Scholar prints the ID in the journal field and has no eprint. A chapter's
// ISBN is its book's, so it is no identifier of the chapter, and the text's ID is the one read.
test('a quotation of a work whose arXiv ID is only in its journal field is checked against its arXiv PDF, a chapter whose book has an ISBN too', async () => {
  const scholar = (type: string, extra = ''): string =>
    `@${type}{wrochna2022,\n  title = {A note on hardness of promise hypergraph colouring},\n  author = {Wrochna, Marcin},\n` +
    `  year = {2022},\n  journal = {arXiv preprint arXiv:2205.14719}${extra}\n}\n`;
  const article = scholar('article');
  const [alone] = await quoteVerdicts(quoting('wrochna2022', NOTE_SAYS), article);
  assert.equal(alone?.verdict, 'OK', alone?.reason);
  const chapter = scholar('incollection', ',\n  booktitle = {Collected Notes},\n  isbn = {978-0-262-03384-8}');
  const [r] = await quoteVerdicts(quoting('wrochna2022', NOTE_SAYS), chapter);
  assert.equal(r?.verdict, 'OK', r?.reason);
  assert.match(r!.reason, /https:\/\/arxiv\.org\/pdf\/2205\.14719/);
  const [changed] = await quoteVerdicts(quoting('wrochna2022', NOTE_CHANGED), chapter);
  assert.equal(changed?.verdict, 'NOT_FOUND', changed?.reason);
});

// citation-js reads an ISBN the entry's own fields do not give: a bare number
// is not a string to the raw-field reader, and a crossref hands it down from
// the parent. Quotation checking reads only the entry's DOI, URL, type and raw
// fields, so such an entry's arXiv ID in its text is still the work its
// quotations are checked against, and a changed quotation stays NOT_FOUND
// (a hard block) and does not fall to PDF_UNAVAILABLE (acknowledged away).
test('a quotation of a work whose ISBN only citation-js read is still checked against the arXiv PDF its note names', async () => {
  const wrochna =
    '  title = {A note on hardness of promise hypergraph colouring},\n  author = {Wrochna, Marcin},\n  year = {2022},\n';
  const bares = `@book{wrochna2022,\n${wrochna}  isbn = 9780262033848,\n  note = {arXiv:2205.14719}\n}\n`;
  const inherited =
    `@book{series,\n  title = {Collected Notes},\n  isbn = {9780262033848}\n}\n` +
    `@book{wrochna2022,\n${wrochna}  crossref = {series},\n  note = {arXiv:2205.14719}\n}\n`;
  for (const [shape, bibText] of [['a bare number', bares], ['inherited by crossref', inherited]] as const) {
    const parsed = await parseBibForPass1(bibText);
    // The precondition: the entry has an ISBN that its raw fields do not give.
    assert.equal(parsed.entries.get('wrochna2022')?.ISBN, '9780262033848', shape);
    assert.equal(parsed.fields.get('wrochna2022')?.['isbn'], undefined, shape);

    const [real] = await quoteVerdicts(quoting('wrochna2022', NOTE_SAYS), bibText);
    assert.equal(real?.verdict, 'OK', `${shape}: ${real?.reason}`);
    assert.match(real!.reason, /https:\/\/arxiv\.org\/pdf\/2205\.14719/, shape);
    const [changed] = await quoteVerdicts(quoting('wrochna2022', NOTE_CHANGED), bibText);
    assert.equal(changed?.verdict, 'NOT_FOUND', `${shape}: ${changed?.reason}`);
  }
});

test('verify checks a quotation of a computer-science work added by its arXiv ID, and blocks a changed one', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-pass3-arxiv-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: promise constraint satisfaction\nDiscipline: computer-science\n');
  assert.equal(readIntake(root)?.discipline, 'computer-science');

  const added = runCli(['add', 'arXiv:2205.14719', '--yolo'], root);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.match(bib, /eprint = \{2205\.14719\}/, bib);
  assert.doesNotMatch(bib, /\bdoi = /i, 'kept under its arXiv record alone');
  const key = /^@\w+\{([^,]+),/m.exec(bib)![1]!;

  // verify reads no intake, so the bibliography `add` wrote is verified on its own.
  const ok = verifySection(quoting(key, NOTE_SAYS), bib);
  assert.equal(ok.status, 0, ok.out);
  assert.deepEqual(ok.record.quotes.map((q) => q.verdict), ['OK'], ok.out);

  const changed = verifySection(quoting(key, NOTE_CHANGED), bib);
  assert.equal(changed.status, 2, changed.out);
  assert.deepEqual(changed.record.quotes.map((q) => q.verdict), ['NOT_FOUND'], changed.out);
});

// Page 2 of the note reads "We aim to show that f in a way “distinguishes” a
// constant number of coordinates" (pdf.js runs "that f in" together). A
// quotation that runs "a way" into "away" changes a word, though every letter
// is the source's.
test('verify blocks a quotation that runs two of its source\'s words into another word', () => {
  const said = 'We aim to show that f in a way distinguishes a constant number of coordinates';
  const ok = verifySection(quoting('wrochna2022', said), NOTE_BIB);
  assert.equal(ok.status, 0, ok.out);
  assert.deepEqual(ok.record.quotes.map((q) => q.verdict), ['OK'], ok.out);

  const joined = verifySection(quoting('wrochna2022', said.replace('a way', 'away')), NOTE_BIB);
  assert.equal(joined.status, 2, joined.out);
  assert.deepEqual(joined.record.quotes.map((q) => q.verdict), ['NOT_FOUND'], joined.out);
  assert.match(joined.record.quotes[0]!.reason, /"a way"/, joined.out);
});

test('verify reads a work\'s arXiv ID from its eprint field alone, as a hand-written bibliography gives it', () => {
  const ok = verifySection(quoting('wrochna2022', NOTE_SAYS), NOTE_BIB);
  assert.equal(ok.status, 0, ok.out);
  assert.deepEqual(ok.record.quotes.map((q) => q.verdict), ['OK'], ok.out);
  const changed = verifySection(quoting('wrochna2022', NOTE_CHANGED), NOTE_BIB);
  assert.equal(changed.status, 2, changed.out);
  assert.deepEqual(changed.record.quotes.map((q) => q.verdict), ['NOT_FOUND'], changed.out);
});

test('done\'s check of a humanized FINAL.md reads a work\'s arXiv ID from its eprint field, and blocks a quotation its arXiv PDF does not print', async () => {
  // The humanizer's output is checked against the source itself, not only
  // against DRAFT.md: a DRAFT.md quotation that was never in the source must
  // not reach the export because FINAL.md repeats it word for word.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-pass3-arxiv-final-'));
  const bibPath = join(root, 'CITATIONS.bib');
  writeFileSync(bibPath, NOTE_BIB);

  const real = quoting('wrochna2022', NOTE_SAYS);
  assert.deepEqual(await reCheckFinalMd(real, real, bibPath), { passed: true, reason: '' });

  const changed = quoting('wrochna2022', NOTE_CHANGED);
  const r = await reCheckFinalMd(changed, changed, bibPath);
  assert.equal(r.passed, false, r.reason);
  assert.match(r.reason, /Pass-3 quote NOT_FOUND in humanized FINAL\.md: \[@wrochna2022\]/);
});
