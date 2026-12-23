// tests/ris-particles.test.ts — RIS keeps the lowercase particles of a name.
//
// The export reads CITATIONS.bib back with citation-js, which splits "van der
// Walt, Stefan" into a family ("Walt") and a particle ("van der"), and its RIS
// writer prints no particle: the exported CITATIONS.ris listed "Walt, Stefan"
// while the exported BibTeX and the reference list said "van der Walt". The
// particle is folded into the name before the RIS is written, so every reader
// of formatRis (the export and the working CITATIONS.ris) keeps it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatRis } from '../bin/lib/citations.js';
import { cli, compiledPaper, projectWith, runCli } from './lib/export-fixture.js';

const entry = (names: Record<string, unknown>): Record<string, unknown> => ({
  id: 'k1', type: 'article-journal', title: 'A Title', 'container-title': 'A Journal', issued: { 'date-parts': [[2007]] }, ...names,
});

const authors = (ris: string): string[] => [...ris.matchAll(/^AU {2}- (.+)$/gm)].map((m) => m[1]!);

test('formatRis: a non-dropping particle stays before the family, a dropping particle after the given name', () => {
  const ris = formatRis([
    entry({ author: [{ family: 'Luxburg', 'non-dropping-particle': 'von', given: 'Ulrike' }] }),
    { ...entry({ author: [{ family: 'Beethoven', 'dropping-particle': 'van', given: 'Ludwig' }] }), id: 'k2' },
  ]);
  assert.deepEqual(authors(ris), ['von Luxburg, Ulrike', 'Beethoven, Ludwig van'], ris);
});

test('formatRis: both particles, an apostrophe particle, editors and a name that already holds its particle', () => {
  const ris = formatRis([entry({
    author: [
      { family: 'Alembert', 'non-dropping-particle': 'd’', given: 'Jean' },
      { family: 'Sade', 'non-dropping-particle': 'de', 'dropping-particle': 'du', given: 'Marie' },
      { family: 'van der Walt', 'non-dropping-particle': 'van der', given: 'Stefan' },
      { literal: 'World Health Organization' },
    ],
  })]);
  assert.deepEqual(authors(ris), ['d’Alembert, Jean', 'de Sade, Marie du', 'van der Walt, Stefan', 'World Health Organization'], ris);
});

test('formatRis: the editors of a chapter keep their particles too', () => {
  const ris = formatRis([entry({
    type: 'chapter',
    author: [{ family: 'Luxburg', 'non-dropping-particle': 'von', given: 'Ulrike' }],
    editor: [{ family: 'Neumann', 'non-dropping-particle': 'von', given: 'Johanna' }],
  })]);
  assert.match(ris, /^A2 {2}- von Neumann, Johanna$/m, ris);
  assert.match(ris, /^AU {2}- von Luxburg, Ulrike$/m, ris);
});

// A list that holds something other than a name next to a name (a hand-edited
// LIBRARY.json is the one way to get one: the library schema checks `author`
// and `editor`) still keeps the particle of the name. Only the name is read
// here; what the writer prints for the other element is citation-js's own.
test('formatRis: a name list with an element that is not a name still keeps the particles of its names', () => {
  const luxburg = { family: 'Luxburg', 'non-dropping-particle': 'von', given: 'Ulrike' };
  for (const other of ['junk', null, ['x']]) {
    const ris = formatRis([
      entry({ author: [luxburg, other] }),
      { ...entry({ type: 'chapter', editor: [luxburg, other] }), id: 'k2' },
    ]);
    assert.ok(authors(ris).includes('von Luxburg, Ulrike'), `author beside ${JSON.stringify(other)}: ${ris}`);
    assert.match(ris, /^A2 {2}- von Luxburg, Ulrike$/m, `editor beside ${JSON.stringify(other)}: ${ris}`);
  }
});

test('formatRis: the entries it is given are not changed', () => {
  const given = [entry({ author: [{ family: 'Luxburg', 'non-dropping-particle': 'von', given: 'Ulrike' }] })];
  const before = JSON.stringify(given);
  formatRis(given);
  assert.equal(JSON.stringify(given), before);
});

const project = (files: Record<string, string> = {}): string => projectWith('pensmith-ris-particles-', files);

test('the working CITATIONS.ris of a bibliography read in keeps a particle', () => {
  const bib = '@article{luxburg2007, title={A tutorial on spectral clustering}, author={von Luxburg, Ulrike}, journal={Statistics and Computing}, year={2007}, doi={10.1007/s11222-007-9033-z}}\n';
  const root = project({ 'refs.bib': bib });
  const r = runCli(['add', 'refs.bib'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(authors(readFileSync(join(root, '.paper', 'CITATIONS.ris'), 'utf8')), ['von Luxburg, Ulrike']);
});

// "van der Walt" is Crossref's own family name for the NumPy paper
// (crossref/pass1-particle-surname.json): the library holds it whole, writes it
// to CITATIONS.bib as "van der Walt, Stefan", and the export reads it back.
const NUMPY = '10.1109/MCSE.2011.37';

test('done: the exported CITATIONS.ris names a work\'s author as the paper and the library do', async () => {
  const added = project();
  const run = cli(added, ['add', NUMPY]);
  assert.equal(run.status, 0, run.out);
  const bib = readFileSync(join(added, '.paper', 'CITATIONS.bib'), 'utf8');
  const key = /^@\w+\{([^,]+),/m.exec(bib)![1]!;
  // The working view comes from the library, which holds the family whole.
  assert.equal(authors(readFileSync(join(added, '.paper', 'CITATIONS.ris'), 'utf8'))[0], 'van der Walt, Stefan');

  const root = await compiledPaper({
    bib,
    sections: [{ slug: 'intro', title: 'Introduction', draft: `The array is the common structure of numerical Python [@${key}].\n`, sources: [key] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, `stdout=${r.stdout}\nstderr=${r.stderr}`);
  const ris = readFileSync(join(root, '.paper', 'export', 'CITATIONS.ris'), 'utf8');
  assert.deepEqual(authors(ris), ['van der Walt, Stefan', 'Colbert, S. Chris', 'Varoquaux, Gael'], ris);
  assert.match(readFileSync(join(root, '.paper', 'export', 'CITATIONS.bib'), 'utf8'), /author = \{van der Walt, Stefan and /);
});
