// tests/bib-macro-import.test.ts — importing a .bib never changes an entry already in the library.
//
// A .bib file can abbreviate a field with an @string macro (`journal = jfm`).
// Importing a second file that defines the same macro with another value
// appended a second definition, and the later one wins when CITATIONS.bib is
// read: an entry already in the library (Brown and Roshko 1974, Journal of
// Fluid Mechanics) then read, verified and exported as Journal of Financial
// Markets while its own bytes were unchanged. Each case runs the real CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './lib/export-fixture.js';
import { parseBibForPass1 } from '../bin/lib/verify/pass1.js';

const BROWN =
  '@article{brown1974,\n  title = {On density effects and large structure in turbulent mixing layers},\n' +
  '  author = {Brown, Garry L. and Roshko, Anatol},\n  journal = jfm,\n  volume = {64},\n  pages = {775--816},\n' +
  '  year = {1974},\n  doi = {10.1017/S002211207400190X}\n}\n';
const AMIHUD =
  '@article{amihud2002,\n  title = {Illiquidity and stock returns: cross-section and time-series effects},\n' +
  '  author = {Amihud, Yakov},\n  journal = jfm,\n  volume = {5},\n  pages = {31--56},\n  year = {2002},\n' +
  '  doi = {10.1016/S1386-4181(01)00024-6}\n}\n';

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-bib-macro-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  return root;
}

const paperFile = (root: string, name: string): string => readFileSync(join(root, '.paper', name), 'utf8');

/** The journal CITATIONS.bib gives `key`, read as verify reads it. */
async function journalOf(root: string, key: string): Promise<unknown> {
  const bib = await parseBibForPass1(paperFile(root, 'CITATIONS.bib'));
  return bib.entries.get(key)?.['container-title'];
}

test('a .bib that defines a macro the library already has with another value is refused, and nothing changes', async () => {
  const root = project();
  writeFileSync(join(root, 'a.bib'), `@string{jfm = "Journal of Fluid Mechanics"}\n\n${BROWN}`);
  writeFileSync(join(root, 'b.bib'), `@string{jfm = "Journal of Financial Markets"}\n\n${AMIHUD}`);
  const first = cli(root, ['add', 'a.bib', '--yolo']);
  assert.equal(first.status, 0, first.out);
  assert.equal(await journalOf(root, 'brown1974'), 'Journal of Fluid Mechanics');
  const before = { bib: paperFile(root, 'CITATIONS.bib'), lib: paperFile(root, 'LIBRARY.json'), ris: paperFile(root, 'CITATIONS.ris') };

  const second = cli(root, ['add', 'b.bib', '--yolo']);
  assert.equal(second.status, 2, second.out);
  assert.match(second.out, /@string jfm/, second.out);
  assert.match(second.out, /Journal of Financial Markets/, second.out);
  assert.match(second.out, /Journal of Fluid Mechanics/, second.out);
  assert.match(second.out, /Nothing added/, second.out);
  assert.equal(paperFile(root, 'CITATIONS.bib'), before.bib, 'CITATIONS.bib is unchanged');
  assert.equal(paperFile(root, 'LIBRARY.json'), before.lib, 'LIBRARY.json is unchanged');
  assert.equal(paperFile(root, 'CITATIONS.ris'), before.ris, 'CITATIONS.ris is unchanged');
  assert.equal(await journalOf(root, 'brown1974'), 'Journal of Fluid Mechanics', 'the existing entry still reads as it did');
});

test('macro names are compared as BibTeX compares them, ignoring case', () => {
  const root = project();
  writeFileSync(join(root, 'a.bib'), `@string{jfm = "Journal of Fluid Mechanics"}\n\n${BROWN}`);
  writeFileSync(join(root, 'b.bib'), `@STRING{JFM = {Journal of Financial Markets}}\n\n${AMIHUD.replace('jfm', 'JFM')}`);
  assert.equal(cli(root, ['add', 'a.bib', '--yolo']).status, 0);
  const second = cli(root, ['add', 'b.bib', '--yolo']);
  assert.equal(second.status, 2, second.out);
  assert.doesNotMatch(paperFile(root, 'CITATIONS.bib'), /Financial/);
});

test('a macro defined again with the same value is kept once, and a new macro is added', async () => {
  const root = project();
  writeFileSync(join(root, 'a.bib'), `@string{jfm = "Journal of Fluid Mechanics"}\n\n${BROWN}`);
  // The same value in braces, spaced otherwise, and a macro the library does not have.
  writeFileSync(
    join(root, 'b.bib'),
    `@String{ jfm  =  {Journal of Fluid Mechanics} }\n@string{jfe = "Journal of Financial Economics"}\n\n${AMIHUD.replace('jfm', 'jfe')}`,
  );
  assert.equal(cli(root, ['add', 'a.bib', '--yolo']).status, 0);
  const second = cli(root, ['add', 'b.bib', '--yolo']);
  assert.equal(second.status, 0, second.out);
  const bib = paperFile(root, 'CITATIONS.bib');
  assert.equal(bib.match(/@string\s*\{\s*jfm\b/gi)?.length, 1, bib);
  assert.equal(await journalOf(root, 'brown1974'), 'Journal of Fluid Mechanics');
  assert.equal(await journalOf(root, 'amihud2002'), 'Journal of Financial Economics');
});

test('a .bib that defines one macro twice with different values is refused, naming the file and not the library', () => {
  const root = project();
  writeFileSync(
    join(root, 'c.bib'),
    `@string{jfm = "Journal of Fluid Mechanics"}\n@string{JFM = "Journal of Financial Markets"}\n\n${BROWN}`,
  );
  const r = cli(root, ['add', 'c.bib', '--yolo']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /c\.bib defines @string jfm twice, with different values \("Journal of Fluid Mechanics" and "Journal of Financial Markets"\)/, r.out);
  assert.doesNotMatch(r.out, /the library already defines/, r.out);
  assert.match(r.out, /Nothing added/, r.out);
  assert.equal(existsSync(join(root, '.paper', 'LIBRARY.json')), false, 'nothing is written');
});
