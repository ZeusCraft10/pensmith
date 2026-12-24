// tests/export-publisher-and.test.ts — a publisher whose name holds " and " is one
// name all the way through an export.
//
// `add refs.bib` keeps Crossref's own BibTeX (`publisher = {Springer Science and
// Business Media {LLC}}`, single braces) as it is, and the export reads
// CITATIONS.bib back with citation-js, which splits a publisher, an institution,
// a school and an organization (and an address) at " and " into a list. The
// exported CITATIONS.bib then said `publisher = {Coastal Press}`, the RIS
// `PB  - Coastal Press`, and the reference list printed no publisher at all,
// because citeproc was handed a list for a variable it reads as text. The export's
// reader of CITATIONS.bib (readBibEntries) makes each of them one text again, as
// `add` does. parseBib, which Pass 1 hashes, is left as it was.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { readBibEntries } from '../bin/lib/export-bib.js';
import { compiledPaper, runCli } from './lib/export-fixture.js';

// The ISBN is recorded in the Open Library cassettes, so done can check the work.
const BIB = [
  '@book{alpha2019,',
  '  author = {Alpha, Al},',
  '  title = {Barrage Effects on Estuaries},',
  '  publisher = {Coastal Press and Sons},',
  '  address = {Berlin and Heidelberg},',
  '  year = {2019},',
  '  isbn = {978-0-306-40615-7}',
  '}',
  '',
].join('\n');

const THESES = [
  '@phdthesis{ng2015, author = {Ng, A.}, title = {A Thesis}, school = {Ecole Polytechnique and Universite Paris-Saclay}, year = {2015}}',
  '@techreport{lee2020, author = {Lee, A.}, title = {A Report}, institution = {Dept. of Water and Power}, year = {2020}}',
  '@book{plain2018, author = {Plain, P.}, title = {Plain}, publisher = {Coastal Press}, address = {Berlin}, year = {2018}}',
  '',
].join('\n');

test('readBibEntries: a publisher, school, institution or address that holds " and " is one text', async () => {
  const [book] = await readBibEntries(BIB);
  assert.equal(book!['publisher'], 'Coastal Press and Sons');
  assert.equal(book!['publisher-place'], 'Berlin and Heidelberg');

  const byId = new Map((await readBibEntries(THESES)).map((e) => [e.id, e]));
  assert.equal(byId.get('ng2015')!['publisher'], 'Ecole Polytechnique and Universite Paris-Saclay');
  assert.equal(byId.get('lee2020')!['publisher'], 'Dept. of Water and Power');
  // A name with no " and " reads as it did.
  assert.equal(byId.get('plain2018')!['publisher'], 'Coastal Press');
  assert.equal(byId.get('plain2018')!['publisher-place'], 'Berlin');
});

test('done: the exported .bib, .ris and reference list keep a publisher that holds " and "', async () => {
  const root = await compiledPaper({
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'A book on barrages [@alpha2019].\n', sources: ['alpha2019'] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const out = join(root, '.paper', 'export');

  const bib = readFileSync(join(out, 'CITATIONS.bib'), 'utf8');
  // citation-js braces a name it writes whole, so BibTeX and a reader of this file
  // take "Coastal Press and Sons" as one publisher.
  assert.match(bib, /publisher = \{\{Coastal Press and Sons\}\}/, bib);
  assert.match(bib, /address = \{\{Berlin and Heidelberg\}\}/, bib);
  const [again] = await readBibEntries(bib);
  assert.equal(again!['publisher'], 'Coastal Press and Sons');
  assert.equal(again!['publisher-place'], 'Berlin and Heidelberg');

  const ris = readFileSync(join(out, 'CITATIONS.ris'), 'utf8');
  assert.match(ris, /^PB {2}- Coastal Press and Sons$/m, ris);
  assert.match(ris, /^CY {2}- Berlin and Heidelberg$/m, ris);

  const md = readFileSync(join(out, 'DRAFT.md'), 'utf8');
  assert.match(md, /Alpha, A\. \(2019\)\. \*Barrage Effects on Estuaries\*\. Coastal Press and Sons\./, md);
});

test('done: chicago-author-date prints the publisher that holds " and " too', async () => {
  const root = await compiledPaper({
    bib: BIB,
    configToml: '[project]\ncitation_style = "chicago-author-date"\n',
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'A book on barrages [@alpha2019].\n', sources: ['alpha2019'] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const md = readFileSync(join(root, '.paper', 'export', 'DRAFT.md'), 'utf8');
  assert.match(md, /Alpha, Al\. 2019\. \*Barrage Effects on Estuaries\*\. Berlin and Heidelberg: Coastal Press and Sons\./, md);
});
