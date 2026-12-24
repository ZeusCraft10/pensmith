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
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cli, projectWith, storedEntries } from './lib/export-fixture.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { opening, SOIL_PAGE } from './lib/pdf-openings.js';
import { textPdf } from './lib/pdf-fixture.js';

interface LibraryEntry {
  DOI?: string;
  title: string;
  custom: { arxiv?: string; local_text?: string };
}

/** Adds a PDF of `lines` in a new project: what the command printed, and the library it wrote. */
function addPdf(lines: readonly string[]): { status: number | null; out: string; root: string; entries: LibraryEntry[] } {
  // The paper's folder is there, so that its EGRESS.log is written: a request makes none.
  const root = projectWith('pensmith-add-shapes-');
  writeFileSync(join(root, 'paper.pdf'), textPdf(lines));
  const { status, out } = cli(root, ['add', 'paper.pdf']);
  let entries: LibraryEntry[] = [];
  try {
    entries = storedEntries<LibraryEntry>(root);
  } catch {
    // A refused PDF writes no library.
  }
  return { status, out, root, entries };
}

/** The requests to Crossref that adding the PDF in `root` made, as its EGRESS.log records them. */
const crossrefRequests = (root: string) => egressLines(egressLogOf(root)).filter((l) => l.host === 'api.crossref.org');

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
  const crossref = crossrefRequests(r.root);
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
  const crossref = crossrefRequests(r.root);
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
  const crossref = crossrefRequests(r.root);
  assert.equal(crossref.length, 1, JSON.stringify(crossref));
});

test('a title that holds an affiliation word is the line sent to Crossref, and the byline under it is not', () => {
  const r = addPdf(['Why University Rankings Fail to Measure Teaching', 'Jane Roe', 'Abstract We study rankings of universities.']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.entries[0]!.title, 'Why University Rankings Fail to Measure Teaching');
  const crossref = crossrefRequests(r.root);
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
  const crossref = crossrefRequests(r.root);
  assert.deepEqual(crossref, []);
});

test('an institution\'s name printed above the title is never sent to Crossref, and the title is', () => {
  for (const header of ['Department of Physics, University of Somewhere', 'University of Somewhere Working Paper Series']) {
    const r = addPdf([header, 'Why University Rankings Fail to Measure Teaching', 'Jane Roe', 'Abstract We study rankings of universities.']);
    // The one request is the title's (a request for the header has no recording, and is refused where the cassettes are read).
    const crossref = crossrefRequests(r.root);
    assert.equal(crossref.length, 1, `${header}: ${JSON.stringify(crossref)}`);
    assert.equal(crossref[0]!.outcome, 'replayed', header);
    assert.doesNotMatch(r.out, /could not be searched/, r.out);
  }
});

test('a PDF that prints a byline above a title holding an affiliation word is searched for by both lines, and added', () => {
  const r = addPdf(['Jane Roe', 'Why University Rankings Fail to Measure Teaching', 'Abstract We study rankings of universities.']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.entries[0]!.title, 'Why University Rankings Fail to Measure Teaching');
  const crossref = crossrefRequests(r.root);
  assert.equal(crossref.length, 2, JSON.stringify(crossref));
  assert.ok(crossref.every((l) => l.outcome === 'replayed'), JSON.stringify(crossref));
});

// Two works titled alike, the earlier with fewer authors: a PDF that runs its
// title and its byline together prints the byline over many lines (one mark of
// affiliation to a line), and the PDF is neither of them until it is told
// which. The work with fewer authors is never added in the other's place.
test('add refuses a PDF with a run-together title and a byline over many lines when Crossref holds two works of that title', () => {
  const plos = opening('synthetic-plos-glued-doi').lines.filter((l) => !/doi\.org|^\/\d+$/.test(l)).slice(0, 16);
  for (const [what, byline] of [
    ['glued names over six lines', plos],
    ['spaced names on one line', [...plos.slice(0, 4), 'Anna Lindqvist, Ben Okafor, Carla Mendes', ...plos.slice(10)]],
    ['spaced names over six lines', [...plos.slice(0, 4), 'Anna Lindqvist', '1,2*', ', Ben Okafor', '3*', ', Carla Mendes', '4', ...plos.slice(10)]],
  ] as const) {
    const r = addPdf(byline);
    assert.notEqual(r.status, 0, `${what}: ${r.out}`);
    assert.equal(r.entries.length, 0, `${what}: ${r.out}`);
    assert.match(r.out, /Crossref has several works titled "Sleepdurationandscreentimeamong" whose authors the PDF names alike/, `${what}: ${r.out}`);
    assert.match(r.out, /pensmith-glued-byline-three/, r.out);
    assert.match(r.out, /pensmith-glued-byline-two/, r.out);
    assert.doesNotMatch(r.out, /added /, r.out);
  }
});

test('add takes the PDF of a run-together title with a byline over many lines when Crossref holds only that work', () => {
  const r = addPdf(SOIL_PAGE);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.entries.length, 1, r.out);
  assert.equal(r.entries[0]!.DOI, '10.0000/pensmith-glued-byline-only');
});

// A title that goes on in the line under it is another work's title. The work
// titled by the first line alone is found by Crossref's title search, and by
// a DOI the PDF prints: neither is the PDF's.
test('add refuses a PDF whose title goes on in the next line, though an earlier work is titled by its first line alone', () => {
  const lines = ['Graph signals on sensor networks', 'A survey for 2020', 'Jane Roe, John Doe', 'Abstract', 'We study graph signals on sensor networks.'];
  for (const [what, pdf] of [
    ['a title search', lines],
    ['a printed DOI', [...lines, 'See also https://doi.org/10.0000/pensmith-two-line-short']],
    ['a title that runs together', ['Graphsignalsonsensornetworks', 'Asurveyfor2020', 'JaneRoe, JohnDoe', 'Abstract', 'We study.']],
  ] as const) {
    const r = addPdf(pdf);
    assert.notEqual(r.status, 0, `${what}: ${r.out}`);
    assert.equal(r.entries.length, 0, `${what}: ${r.out}`);
    assert.doesNotMatch(r.out, /added |found Graph signals on sensor networks/, `${what}: ${r.out}`);
  }
  // The same page without the second line is that earlier work.
  const alone = addPdf([lines[0]!, ...lines.slice(2)]);
  assert.equal(alone.status, 0, alone.out);
  assert.equal(alone.entries[0]!.DOI, '10.0000/pensmith-two-line-short');
});

// A part's marker, a year and a line that names an author without being a
// byline are the title's own: the work titled by the first line alone is not
// the PDF's, whichever way it is found.
test('add refuses a PDF whose title goes on in a part marker, a year or a line that only names an author', () => {
  for (const second of ['Part II', '2020', 'Volume 2', 'A reply to Roe']) {
    const lines = ['Graph signals on sensor networks', second, 'Jane Roe, John Doe', 'Abstract', 'We study graph signals on sensor networks.'];
    for (const [what, pdf] of [
      ['a title search', lines],
      ['a printed DOI', [...lines, 'See also https://doi.org/10.0000/pensmith-two-line-short']],
    ] as const) {
      const r = addPdf(pdf);
      assert.notEqual(r.status, 0, `${second}, ${what}: ${r.out}`);
      assert.equal(r.entries.length, 0, `${second}, ${what}: ${r.out}`);
      assert.doesNotMatch(r.out, /added |found Graph signals on sensor networks/, `${second}, ${what}: ${r.out}`);
    }
  }
  // A report's label, a letter's heading or the marks of affiliations under the title do not make it go on.
  for (const second of ['Working Paper No. 12', 'Letter to the Editor', 'a,b']) {
    const r = addPdf(['Graph signals on sensor networks', second, 'Jane Roe, John Doe', 'Abstract', 'We study graph signals on sensor networks.']);
    assert.equal(r.status, 0, `${second}: ${r.out}`);
    assert.equal(r.entries[0]!.DOI, '10.0000/pensmith-two-line-short', second);
  }
});

// A byline can name whom the authors write for, or join them by another language's "and", and be the only line that names them.
test('add takes a PDF whose only byline holds more than names', () => {
  for (const byline of ['J. Roe on behalf of the ATLAS Collaboration', 'Jane Roe und John Doe', 'Jane Roe, John Doe, and others']) {
    const lines = ['Graph signals on sensor networks', byline, 'Abstract', 'We study graph signals on sensor networks.'];
    for (const pdf of [lines, [...lines, 'See also https://doi.org/10.0000/pensmith-two-line-short']]) {
      const r = addPdf(pdf);
      assert.equal(r.status, 0, `${byline}: ${r.out}`);
      assert.equal(r.entries[0]!.DOI, '10.0000/pensmith-two-line-short', byline);
    }
  }
});

// What leaves the machine for a title search is the PDF's own text, and a
// contact address under a line that runs on is not part of a title.
test('the e-mail address under a byline that runs on is never sent to Crossref', () => {
  const r = addPdf(['Jane Roe, John Doe,', 'jane.roe@example.org', 'A study of something interesting', 'Abstract', 'We study.']);
  assert.notEqual(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /@/, r.out);
  assert.match(r.out, /"Jane Roe, John Doe,"/, r.out);
  assert.equal(crossrefRequests(r.root).length, 1, JSON.stringify(crossrefRequests(r.root)));
});
