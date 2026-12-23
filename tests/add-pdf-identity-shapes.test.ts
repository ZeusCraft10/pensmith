// tests/add-pdf-identity-shapes.test.ts — `pensmith add <pdf>` reads the identity a first page prints.
//
// The text pdf.js reads off a first page is not always the clean title and
// DOI of the paper: the title's words and its authors' names run together, a
// DOI has a date or a journal's address run into it, and above the title sit
// a journal's citation line, a banner, or a conference's place and dates. Each
// of those used to make `add` refuse a PDF whose own DOI or arXiv ID names it
// ("names another work"), or search for a footer in place of the title. The
// openings are the synthetic first pages in tests/fixtures/pdf-openings (the
// real shapes, in words written for the tests), set as the text of a real PDF
// and added with the real CLI on the recorded registry answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { opening } from './lib/pdf-openings.js';
import { textPdf } from './lib/pdf-fixture.js';

interface LibraryEntry {
  DOI?: string;
  title: string;
  custom: { arxiv?: string; local_text?: string };
}

/** Adds a PDF of `lines` in a new project: what the command printed, and the library it wrote. */
function addPdf(lines: readonly string[]): { status: number | null; out: string; root: string; entries: LibraryEntry[] } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-add-shapes-'));
  // The paper's folder is there, so that its EGRESS.log is written: a request makes none.
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, 'paper.pdf'), textPdf(lines));
  const r = runCli(['add', 'paper.pdf'], root);
  let entries: LibraryEntry[] = [];
  try {
    entries = (JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: LibraryEntry[] }).entries;
  } catch {
    // A refused PDF writes no library.
  }
  return { status: r.status, out: r.stdout + r.stderr, root, entries };
}

const shapes: Array<{ name: string; title: RegExp; id: RegExp }> = [
  { name: 'synthetic-arxiv-adam', title: /^Adam: A Method for Stochastic Optimization$/, id: /1412\.6980/ },
  { name: 'synthetic-plos-glued-doi', title: /./, id: /10\.0000\/pensmith\.pone\.0262768/ },
  { name: 'synthetic-plos-medicine-banner', title: /^Why Most Published Research Findings Are False$/, id: /10\.1371\/journal\.pmed\.0020124/ },
  { name: 'synthetic-mdpi-glued-doi', title: /./, id: /10\.0000\/pensmith-su12010001/ },
  { name: 'synthetic-copernicus-citation-line', title: /./, id: /10\.0000\/pensmith-acp-20-1-2020/ },
  { name: 'acp-19-3515-2019', title: /^The CAMS reanalysis of atmospheric composition$/, id: /10\.5194\/acp-19-3515-2019/ },
  { name: 'se-10-1685-2019', title: /^Subsurface characterization of a quick-clay/, id: /10\.5194\/se-10-1685-2019/ },
  { name: 'synthetic-acl-footer', title: /^BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding$/, id: /10\.18653\/v1\/N19-1423/i },
];

for (const { name, title, id } of shapes) {
  test(`add reads the PDF whose first page is shaped like ${name} as the work it prints`, () => {
    const r = addPdf(opening(name).lines);
    assert.equal(r.status, 0, r.out);
    assert.equal(r.entries.length, 1, r.out);
    const [entry] = r.entries;
    assert.match(entry!.title, title);
    assert.match(`${entry!.DOI ?? ''} ${entry!.custom.arxiv ?? ''}`, id, r.out);
    // The PDF's own text is what a quotation is checked against.
    assert.match(entry!.custom.local_text ?? '', /^sources\/.+\.txt$/, 'the PDF is recorded as the work\'s local text');
    assert.doesNotMatch(r.out, /names another work|whose title the PDF prints but not as its own/);
  });
}

test('a glued DOI is asked for as it is printed, and then as the DOI before the run-on text, and the work is added by the clean one', () => {
  const r = addPdf(opening('synthetic-plos-glued-doi').lines.filter((l) => !l.startsWith('Citation:')));
  assert.equal(r.status, 0, r.out);
  assert.equal(r.entries[0]!.DOI?.toLowerCase(), '10.0000/pensmith.pone.0262768');
  assert.match(r.out, /10\.0000\/pensmith\.pone\.0262768/);
  assert.doesNotMatch(r.out, /january21,20221/i);
});

test('an ACL paper is searched for by its wrapped title, in one request, not by the place and date of the conference', () => {
  const r = addPdf(opening('synthetic-acl-footer').lines);
  assert.equal(r.status, 0, r.out);
  // The PDF prints no DOI: the one request is Crossref's search, and it was answered for the title (a request for the footer has no recording).
  const crossref = egressLines(egressLogOf(r.root)).filter((l) => l.host === 'api.crossref.org');
  assert.equal(crossref.length, 1, JSON.stringify(crossref));
  assert.equal(crossref[0]!.outcome, 'replayed');
  assert.match(r.out, /a Crossref title search for "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"/);
});

test('a PDF that prints no identifier and whose title nothing finds is refused with the way to import a .bib, one search for the wrapped title', () => {
  const r = addPdf(opening('synthetic-jmlr-wrapped').lines);
  assert.notEqual(r.status, 0, r.out);
  assert.equal(r.entries.length, 0);
  assert.match(r.out, /Crossref has no work titled "Dropout: A Simple Way to Prevent Neural Networks from Overfitting" by an author the PDF names/, r.out);
  assert.match(r.out, /pensmith add refs\.bib/, r.out);
  assert.doesNotMatch(r.out, /add it by its DOI|pensmith add <doi>/, r.out);
  const crossref = egressLines(egressLogOf(r.root)).filter((l) => l.host === 'api.crossref.org');
  assert.equal(crossref.length, 1, `the authors' lines and their department are not asked about: ${JSON.stringify(crossref)}`);
});

test('a PDF that prints a DOI which is not its own work\'s is still refused, with the DOI to add it by', () => {
  const lines = ['Some Remarks on Array Computing in Python', 'J. Roe', 'Abstract We study arrays.', 'doi:10.1109/MCSE.2011.37'];
  const r = addPdf(lines);
  assert.notEqual(r.status, 0, r.out);
  assert.match(r.out, /names another work, "The NumPy Array/, r.out);
  assert.match(r.out, /pensmith add <doi>/, r.out);
  assert.equal(r.entries.length, 0);
});

test('the lines under a title (contact addresses, an affiliation, an address, keywords) are never sent to Crossref', () => {
  const jmlr = opening('synthetic-jmlr-wrapped').lines;
  const r = addPdf([
    ...jmlr.slice(0, 8),
    'firstname.lastname@cs.example.edu',
    '{first,second}@cs.example.edu',
    'Example Research Laboratory, Springfield, ST',
    '1 Example Street, Springfield, ST 00000',
    'Keywords: neural networks, regularization, model combination',
    ...jmlr.slice(8),
  ]);
  assert.notEqual(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /could not be searched|@/, r.out);
  const crossref = egressLines(egressLogOf(r.root)).filter((l) => l.host === 'api.crossref.org');
  assert.equal(crossref.length, 1, JSON.stringify(crossref));
});

test('a title that holds an affiliation word is the line sent to Crossref, and the byline under it is not', () => {
  const r = addPdf(['Why University Rankings Fail to Measure Teaching', 'Jane Roe', 'Abstract We study rankings of universities.']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.entries[0]!.title, 'Why University Rankings Fail to Measure Teaching');
  const crossref = egressLines(egressLogOf(r.root)).filter((l) => l.host === 'api.crossref.org');
  assert.equal(crossref.length, 1, JSON.stringify(crossref));
  assert.equal(crossref[0]!.outcome, 'replayed');
  assert.match(r.out, /a Crossref title search for "Why University Rankings Fail to Measure Teaching"/);
});

test('a PDF whose title is one word sends nothing to Crossref, not the byline under it, and is told to import a .bib', () => {
  const r = addPdf(['Metamorphosis', 'Jane Roe', 'Some Second Line of words about insects', 'Abstract We study insects.']);
  assert.notEqual(r.status, 0, r.out);
  assert.equal(r.entries.length, 0);
  assert.match(r.out, /no title line could be read from the PDF/, r.out);
  assert.match(r.out, /pensmith add refs\.bib/, r.out);
  const crossref = egressLines(egressLogOf(r.root)).filter((l) => l.host === 'api.crossref.org');
  assert.deepEqual(crossref, []);
});

test('an institution\'s name printed above the title is never sent to Crossref, and the title is', () => {
  for (const header of ['Department of Physics, University of Somewhere', 'University of Somewhere Working Paper Series']) {
    const r = addPdf([header, 'Why University Rankings Fail to Measure Teaching', 'Jane Roe', 'Abstract We study rankings of universities.']);
    // The one request is the title's (a request for the header has no recording, and is refused where the cassettes are read).
    const crossref = egressLines(egressLogOf(r.root)).filter((l) => l.host === 'api.crossref.org');
    assert.equal(crossref.length, 1, `${header}: ${JSON.stringify(crossref)}`);
    assert.equal(crossref[0]!.outcome, 'replayed', header);
    assert.doesNotMatch(r.out, /could not be searched/, r.out);
  }
});

test('a PDF that prints a byline above a title holding an affiliation word is searched for by both lines, and added', () => {
  const r = addPdf(['Jane Roe', 'Why University Rankings Fail to Measure Teaching', 'Abstract We study rankings of universities.']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.entries[0]!.title, 'Why University Rankings Fail to Measure Teaching');
  const crossref = egressLines(egressLogOf(r.root)).filter((l) => l.host === 'api.crossref.org');
  assert.equal(crossref.length, 2, JSON.stringify(crossref));
  assert.ok(crossref.every((l) => l.outcome === 'replayed'), JSON.stringify(crossref));
});
