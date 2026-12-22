// tests/import-list-fields.test.ts — a bibliography's publisher, school,
// institution, organization and address are the name of one body or place,
// whatever "and" they hold.
//
// citation-js reads these BibTeX fields as lists and splits them at " and ",
// so Crossref's own `publisher = {Springer Science and Business Media {LLC}}`
// arrived as two names. The library holds `publisher` as text, so `pensmith
// add crossref.bib` was refused with a dump of the schema's issues, and `add
// <doi>` stopped with an uncaught error whenever CITATIONS.bib held such an
// entry.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';

const SPRINGER = 'Springer Science and Business Media LLC';

// What Crossref's own BibTeX for 10.1007/s11263-015-0816-y says, and the same
// with the company's name typed plainly.
const CROSSREF_ENTRY = [
  '@article{Russakovsky_2015,',
  '\tdoi = {10.1007/s11263-015-0816-y},',
  '\tyear = 2015,',
  '\tpublisher = {Springer Science and Business Media {LLC}},',
  '\tvolume = {115},',
  '\tnumber = {3},',
  '\tpages = {211--252},',
  '\tauthor = {Olga Russakovsky and Jia Deng and Hao Su},',
  '\ttitle = {{ImageNet} Large Scale Visual Recognition Challenge},',
  '\tjournal = {International Journal of Computer Vision}',
  '}',
].join('\n');
// Another work, so that it is not the first one again: its key, DOI and title are its own.
const PLAIN_ENTRY = CROSSREF_ENTRY.replace('{LLC}', 'LLC').replace('Russakovsky_2015', 'russakovsky2016')
  .replace('10.1007/s11263-015-0816-y', '10.1007/s11263-016-0001-x').replace('{ImageNet} Large Scale', 'Another Large Scale');
const THESIS = '@phdthesis{lee2020, title={Notes on Graphs}, author={Lee, A.}, year={2020}, school={Ecole Polytechnique and Universite Paris-Saclay}}';
const REPORT = '@techreport{roe2019, title={Tidal Reports}, author={Roe, J.}, year={2019}, number={7}, institution={Department of Health and Human Services}}';

function project(files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-list-fields-'));
  mkdirSync(join(root, '.paper'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

type Stored = Record<string, unknown> & { id: string };
const library = (root: string): Stored[] =>
  (JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Stored[] }).entries;
const bibOf = (root: string): string => readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');

test('a .bib whose publisher holds " and " is added, and the library holds the publisher as one text', () => {
  const root = project({ 'crossref.bib': CROSSREF_ENTRY + '\n\n' + PLAIN_ENTRY + '\n' });
  const r = runCli(['add', 'crossref.bib'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /ZodError|invalid_type|"code"/);
  const entries = library(root);
  assert.deepEqual(entries.map((e) => e.id).sort(), ['Russakovsky_2015', 'russakovsky2016']);
  for (const e of entries) assert.equal(e['publisher'], SPRINGER, JSON.stringify(e['publisher']));
  // The entry itself is written back exactly as the file had it.
  assert.ok(bibOf(root).includes(CROSSREF_ENTRY), bibOf(root));
  assert.ok(bibOf(root).includes(PLAIN_ENTRY), bibOf(root));
});

test('a school, an institution and an organization that hold " and " are one body, as TeX writes it', () => {
  const accented = '@phdthesis{moreau2018, title={Sheaves}, author={Moreau, C.}, year={2018}, school={{\\\'E}cole Polytechnique and Universit{\\\'e} Paris-Saclay}}';
  const conference = '@inproceedings{kay2020, title={Proceedings Paper}, author={Kay, A.}, booktitle={Proc.}, year={2020}, organization={Wiley \\& Sons and Elsevier}}';
  const root = project({ 'refs.bib': [THESIS, REPORT, accented, conference].join('\n\n') + '\n' });
  const r = runCli(['add', 'refs.bib'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const publisher = new Map(library(root).map((e) => [e.id, e['publisher']]));
  assert.equal(publisher.get('lee2020'), 'Ecole Polytechnique and Universite Paris-Saclay');
  assert.equal(publisher.get('roe2019'), 'Department of Health and Human Services');
  // The accents and the ampersand are the text a reader sees, not the TeX that writes them.
  assert.equal(publisher.get('moreau2018'), 'École Polytechnique and Université Paris-Saclay');
  assert.equal(publisher.get('kay2020'), 'Wiley & Sons and Elsevier');
  assert.ok(bibOf(root).includes(accented), 'an imported entry is written back as it was');
});

test('a place that holds " and " (address) is one text too', () => {
  const book = '@book{ng2015, title={A Book}, author={Ng, A.}, year={2015}, publisher={Coastal Press}, address={Berlin and Heidelberg}, isbn={9780306406157}}';
  const root = project({ 'refs.bib': book + '\n' });
  const r = runCli(['add', 'refs.bib'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const e = library(root)[0]!;
  assert.equal(e['publisher-place'], 'Berlin and Heidelberg');
  assert.equal(e['publisher'], 'Coastal Press');
});

test('with such an entry in CITATIONS.bib and no LIBRARY.json, add <doi> stores both works', () => {
  const root = project();
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), CROSSREF_ENTRY + '\n');
  const r = runCli(['add', '10.1038/nature14539'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout + r.stderr, /ZodError|invalid_type|\n\s+at /);
  const entries = library(root);
  assert.equal(entries.length, 2, JSON.stringify(entries.map((e) => e.id)));
  assert.ok(entries.some((e) => e.id === 'Russakovsky_2015'));
  assert.ok(entries.some((e) => e['DOI'] === '10.1038/nature14539'));
  assert.equal(entries.find((e) => e.id === 'Russakovsky_2015')!['publisher'], SPRINGER);
  assert.ok(bibOf(root).includes(CROSSREF_ENTRY), bibOf(root));
});
