// tests/import-duplicate-key.test.ts — a .bib that gives one key to two works.
//
// `pensmith add refs.bib` read each block's text from the block but its CSL
// from a last-key-wins map, so a file with two `smith2015` entries stored
// the text of the first work and the CSL of the second: CITATIONS.bib named
// one work and LIBRARY.json another, and verify said OK against the first
// for a claim about the second. A file that gives one key to two works is
// now refused whole, naming the key and both titles; two blocks of one work
// are read as Pass 1 reads them, the last block counting for its text and
// its CSL alike.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { importBibliography } from '../bin/lib/library.js';
import type { Library } from '../bin/lib/schemas/library.js';

const AT = '2026-12-19T00:00:00.000Z';
const emptyLibrary = (): Library => ({ $schemaVersion: 2, entries: [], bibtex_preamble: [] });

const DEEP = '@article{smith2015, title={Deep learning}, author={LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey}, journal={Nature}, year={2015}, doi={10.1038/nature14539}}';
const GO = '@article{smith2015, title={Mastering the game of Go with deep neural networks and tree search}, author={Silver, David and others}, journal={Nature}, year={2016}, doi={10.1038/nature16961}}';

function project(bib: string): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-dup-key-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, 'refs.bib'), bib);
  return root;
}

const library = (root: string): { entries: Array<Record<string, unknown> & { id: string }> } =>
  JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<Record<string, unknown> & { id: string }> };

test('a .bib that gives one key to two works is refused whole, naming the key and both titles, and nothing is written', () => {
  const root = project(`${DEEP}\n\n${GO}\n`);
  const r = runCli(['add', 'refs.bib'], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /smith2015/);
  assert.match(r.stderr, /Deep learning/);
  assert.match(r.stderr, /Mastering the game of Go/);
  assert.doesNotMatch(r.stdout + r.stderr, /added smith2015|already in the library/);
  assert.ok(!existsSync(join(root, '.paper', 'LIBRARY.json')), 'LIBRARY.json is not written');
  assert.ok(!existsSync(join(root, '.paper', 'CITATIONS.bib')), 'CITATIONS.bib is not written');
});

test('two blocks of one work under one key import as one work, and the last block gives its text and its CSL alike', () => {
  const second = DEEP.replace(/\}$/, ', note={second}}');
  const root = project(`${DEEP}\n\n${second}\n`);
  const r = runCli(['add', 'refs.bib'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal([...(r.stdout.matchAll(/added smith2015\./g))].length, 1, r.stdout);
  assert.doesNotMatch(r.stdout, /already in the library/);
  const entries = library(root).entries;
  assert.deepEqual(entries.map((e) => e.id), ['smith2015']);
  assert.equal(entries[0]!['note'], 'second', 'LIBRARY.json has the CSL of the last block');
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.equal([...bib.matchAll(/^@/gm)].length, 1, bib);
  assert.match(bib, /note=\{second\}/, 'CITATIONS.bib has the text of the last block');
});

test('a work is the same when the blocks share an identifier, and different when each names one that the other lacks', async () => {
  const same = emptyLibrary();
  await importBibliography(same, `${DEEP}\n${DEEP.replace('{Deep learning}', '{Deep Learning (preprint)}')}\n`, AT, 'a.bib');
  assert.deepEqual(same.entries.map((e) => [e.id, e.title]), [['smith2015', 'Deep Learning (preprint)']], 'a shared DOI is one work, whatever the title');

  // One title, two identifiers and none shared: an article and a book of one name are two works.
  const article = '@article{lee2020, title={Notes on Graphs}, author={Lee, A.}, year={2020}, doi={10.1000/graph-article}}';
  const book = '@book{lee2020, title={Notes on Graphs}, author={Lee, A.}, year={2020}, isbn={9780262033848}}';
  await assert.rejects(() => importBibliography(emptyLibrary(), `${article}\n${book}\n`, AT, 'b.bib'), /lee2020/);
});

test('with no identifier to go by, two blocks are one work only when their whole titles agree', async () => {
  const note = (title: string): string => `@misc{roe2019, title={${title}}, author={Roe, J.}, year={2019}}`;
  const lib = emptyLibrary();
  const r = await importBibliography(lib, `${note('Lecture notes')}\n${note('Lecture Notes')}\n`, AT, 'c.bib');
  assert.deepEqual(r.works.map((w) => [w.citekey, w.status]), [['roe2019', 'added']]);
  assert.equal(lib.entries.length, 1);

  const refused = emptyLibrary();
  await assert.rejects(
    () => importBibliography(refused, `${note('Lecture notes')}\n${note('Seminar notes')}\n`, AT, 'd.bib'),
    (e: unknown) => e instanceof Error && /roe2019/.test(e.message) && /Lecture notes/.test(e.message) && /Seminar notes/.test(e.message),
  );
  assert.deepEqual(refused.entries, [], 'nothing is added');
  assert.deepEqual(refused.bibtex_preamble, [], 'nothing of the file is kept');
});

test('a third block of the first work after a block of another is still refused', async () => {
  await assert.rejects(
    () => importBibliography(emptyLibrary(), `${DEEP}\n${GO}\n${DEEP}\n`, AT, 'e.bib'),
    /smith2015/,
  );
});

test('blocks that use an @string macro are read with it, to tell the work they name', async () => {
  const macro = '@string{nat = "Nature"}\n';
  const entry = (title: string, doi: string): string => `@article{smith2015, title={${title}}, author={Smith, A.}, journal=nat, year={2015}, doi={${doi}}}`;
  const lib = emptyLibrary();
  await importBibliography(lib, `${macro}${entry('Deep learning', '10.1038/nature14539')}\n${entry('Deep learning', '10.1038/nature14539')}\n`, AT, 'f.bib');
  assert.equal(lib.entries.length, 1);
  await assert.rejects(
    () => importBibliography(emptyLibrary(), `${macro}${entry('Deep learning', '10.1038/nature14539')}\n${entry('Go', '10.1038/nature16961')}\n`, AT, 'g.bib'),
    /smith2015/,
  );
});
