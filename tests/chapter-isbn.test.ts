// tests/chapter-isbn.test.ts — a chapter's ISBN is its book's.
//
// Crossref gives every chapter of an edited volume or proceedings (every
// Springer LNCS paper, for example) the volume's ISBN, and a reference list
// prints it on an @incollection or @inproceedings entry. It names the book,
// not the chapter, so:
//   - it is not an identity key: two chapters of one volume stay two works
//     through research, `pensmith add <doi>`, a .bib import and a library an
//     older pensmith wrote;
//   - Pass 1 does not look the chapter up by it and compare the chapter with
//     the book's record (a false MIS-CITED). With no identifier of its own,
//     the chapter is UNRESOLVED, saying why. The book itself, cited by the
//     same ISBN, is still checked.
//
// Registry answers are recordings of the real Crossref and Open Library
// (tests/fixtures/cassettes/crossref/book-chapters.json,
// tests/fixtures/cassettes/openlibrary/pdp-volume.json).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './lib/export-fixture.js';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';
import { groupCandidates, importBibliography, mergeCandidates } from '../bin/lib/library.js';
import type { Library, LibraryItem } from '../bin/lib/schemas/library.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';

const AT = '2026-11-27T00:00:00.000Z';
const emptyLibrary = (): Library => ({ $schemaVersion: 2, entries: [], bibtex_preamble: [] });

/** Two chapters of MICCAI 2015 (LNCS 9351) as Crossref gives them: their own DOIs, the volume's ISBN. */
const chapter = (doi: string, title: string, family: string, citekey: string): SourceCandidate => ({
  source: 'crossref', id: doi, doi, title, authors: [`${family}, A.`], names: [{ family, given: 'A.' }], year: 2015,
  isbn: '9783319245737', csl_type: 'chapter', container_title: 'Medical Image Computing and Computer-Assisted Intervention – MICCAI 2015',
  retracted: false, last_verified: AT, citekey, raw: null,
});
const UNET = chapter('10.1007/978-3-319-24574-4_28', 'U-Net: Convolutional Networks for Biomedical Image Segmentation', 'Ronneberger', 'ronneberger2015');
const BROSCH = chapter('10.1007/978-3-319-24574-4_1', 'Deep Convolutional Encoder Networks for Multiple Sclerosis Lesion Segmentation', 'Brosch', 'brosch2015');

test('two chapters of one volume found by research stay two works', () => {
  const { works } = groupCandidates([UNET, BROSCH]);
  assert.deepEqual(works.map((w) => w.doi), [UNET.doi, BROSCH.doi]);
  const lib = emptyLibrary();
  const r = mergeCandidates(lib, [UNET, BROSCH], AT);
  assert.deepEqual(r.works.map((w) => [w.citekey, w.status]), [['ronneberger2015', 'added'], ['brosch2015', 'added']]);
  for (const item of lib.entries) {
    assert.ok(!item.custom.identities.some((k) => k.startsWith('isbn:')), `a chapter is not known by its book's ISBN: ${item.custom.identities.join(', ')}`);
    assert.equal(item.ISBN, '9783319245737', 'the bibliography still prints the book\'s ISBN');
  }
});

test('a chapter in a library an older pensmith wrote, keyed by its book\'s ISBN, does not take in another chapter', () => {
  const lib = emptyLibrary();
  mergeCandidates(lib, [UNET], AT);
  // The identity an older pensmith recorded for the chapter.
  lib.entries[0]!.custom.identities.push('isbn:9783319245737');
  const r = mergeCandidates(lib, [BROSCH], AT);
  assert.deepEqual(r.works.map((w) => [w.citekey, w.status]), [['brosch2015', 'added']]);
  assert.equal(lib.entries.length, 2);
});

test('a book is still one work whatever ISBN spelling each record gives', () => {
  const book = (isbn: string, citekey: string): SourceCandidate => ({
    source: 'crossref', id: isbn, title: 'Introduction to Algorithms', authors: ['Cormen, Thomas H.'], year: 2009,
    isbn, csl_type: 'book', retracted: false, last_verified: AT, citekey, raw: null,
  });
  const r = mergeCandidates(emptyLibrary(), [book('9780262033848', 'cormen2009'), book('0-262-03384-4', 'cormen2009a')], AT);
  assert.deepEqual(r.works.map((w) => w.status), ['added']);
});

test('two @incollection entries of one volume in a .bib are both imported', async () => {
  const bib =
    '@incollection{ronneberger2015unet,\n  title = {U-Net: Convolutional Networks for Biomedical Image Segmentation},\n' +
    '  author = {Ronneberger, Olaf and Fischer, Philipp and Brox, Thomas},\n  booktitle = {MICCAI 2015},\n  year = {2015},\n  isbn = {978-3-319-24573-7}\n}\n\n' +
    '@inproceedings{brosch2015deep,\n  title = {Deep Convolutional Encoder Networks for Multiple Sclerosis Lesion Segmentation},\n' +
    '  author = {Brosch, Tom and Yoo, Youngjin},\n  booktitle = {MICCAI 2015},\n  year = {2015},\n  isbn = {978-3-319-24573-7}\n}\n';
  const lib = emptyLibrary();
  const r = await importBibliography(lib, bib, AT, 'chapters.bib');
  assert.deepEqual(r.works.map((w) => [w.citekey, w.status]), [['ronneberger2015unet', 'added'], ['brosch2015deep', 'added']]);
  assert.deepEqual(r.unidentified, ['ronneberger2015unet', 'brosch2015deep'], 'neither has an identifier of its own');
  const items: LibraryItem[] = lib.entries;
  assert.equal(items.length, 2);
});

test('pensmith add <doi> adds a second chapter of the same volume', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-chapter-add-'));
  mkdirSync(join(root, '.paper'));
  const first = cli(root, ['add', '10.1007/978-3-319-24574-4_28']);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /added ronneberger2015/);
  const second = cli(root, ['add', '10.1007/978-3-319-24574-4_1']);
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /added brosch2015/, second.out);
  assert.doesNotMatch(second.out, /already in the library/);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.equal([...bib.matchAll(/^@/gm)].length, 2, bib);
});

const PDP_CHAPTER =
  '@incollection{rumelhart1986learning,\n  title = {Learning Internal Representations by Error Propagation},\n' +
  '  author = {Rumelhart, David E. and Hinton, Geoffrey E. and Williams, Ronald J.},\n' +
  '  booktitle = {Parallel Distributed Processing: Explorations in the Microstructure of Cognition, Volume 1: Foundations},\n' +
  '  editor = {Rumelhart, David E. and McClelland, James L.},\n  pages = {318--362},\n  year = {1986},\n  publisher = {MIT Press},\n' +
  '  isbn = {978-0-262-68053-0}\n}\n';
const PDP_BOOK =
  '@book{rumelhart1986pdp,\n  title = {Parallel Distributed Processing: Explorations in the Microstructure of Cognition},\n' +
  '  author = {Rumelhart, David E.},\n  year = {1986},\n  publisher = {MIT Press},\n  isbn = {978-0-262-68053-0}\n}\n';

test('Pass 1 does not compare a chapter with its book\'s ISBN record: with no identifier of its own it is UNRESOLVED, and says why', () => {
  const v = verifySection(citingDraft(['rumelhart1986learning', 'rumelhart1986pdp']), `${PDP_CHAPTER}\n${PDP_BOOK}`);
  assert.deepEqual(citationVerdicts(v.record), { rumelhart1986learning: 'UNRESOLVED', rumelhart1986pdp: 'OK' }, JSON.stringify(v.record.citations, null, 1));
  const c = v.record.citations.find((x) => x.citekey === 'rumelhart1986learning')!;
  assert.notEqual(c.retry, true, 'verify again would say the same');
  assert.match(c.reason, /ISBN 978-0-262-68053-0 is the book's/);
  assert.match(c.reason, /DOI/);
  assert.doesNotMatch(c.reason, /MIS-CITED|Open Library/);
  assert.equal(v.status, 2, v.out);
});

test('adding the same .bib again does not add a chapter whose only identifier is its book\'s ISBN a second time', () => {
  // A user re-runs `pensmith add refs.bib` after re-exporting it from Zotero.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-chapter-reimport-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, 'refs.bib'), PDP_CHAPTER);
  const first = cli(root, ['add', join(root, 'refs.bib')]);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /added rumelhart1986learning\./);
  const again = cli(root, ['add', join(root, 'refs.bib')]);
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /already in the library as rumelhart1986learning; nothing added/, again.out);
  assert.doesNotMatch(again.out, /added rumelhart1986learning/);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.equal([...bib.matchAll(/^@/gm)].length, 1, bib);
  assert.ok(bib.includes(PDP_CHAPTER.trim()), 'the entry is written back as it was imported');
});

test('an entry with no identifier is found again under the key an earlier import gave it, and a different work under its key is still added', async () => {
  const lib = emptyLibrary();
  // Another work already holds the chapter's key, so the first import files it under the next free one.
  const other = '@misc{rumelhart1986learning,\n  title = {Lecture notes on learning},\n  author = {Rumelhart, David E.},\n  year = {1986}\n}\n';
  await importBibliography(lib, other, AT, 'notes.bib');
  const first = await importBibliography(lib, PDP_CHAPTER, AT, 'refs.bib');
  assert.deepEqual(first.works.map((w) => [w.citekey, w.status]), [['rumelhart1986learninga', 'added']]);
  const again = await importBibliography(lib, PDP_CHAPTER, AT, 'refs.bib');
  assert.deepEqual(again.works.map((w) => [w.citekey, w.status]), [['rumelhart1986learninga', 'existing']]);
  assert.deepEqual(lib.entries.map((e) => e.id), ['rumelhart1986learning', 'rumelhart1986learninga']);
  // A third file with a different work under the same key: nothing but the key says it is the same, so it is added.
  const third = '@misc{rumelhart1986learning,\n  title = {Seminar notes on learning},\n  author = {Rumelhart, David E.},\n  year = {1986}\n}\n';
  const r = await importBibliography(lib, third, AT, 'seminar.bib');
  assert.deepEqual(r.works.map((w) => [w.citekey, w.status]), [['rumelhart1986learningb', 'added']]);
});

test('pensmith add warns that a chapter with only its book\'s ISBN cannot be confirmed', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-chapter-bib-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, 'chapter.bib'), PDP_CHAPTER);
  const r = cli(root, ['add', join(root, 'chapter.bib')]);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /rumelhart1986learning has no DOI, arXiv ID or PubMed ID of its own/);
  assert.match(r.out, /book/);
});

test('a chapter in a book series is filed under its volume, with the series as the series', () => {
  // Crossref gives a Springer chapter's container-title as [series, volume]:
  // ["Lecture Notes in Computer Science", "Medical Image Computing and
  // Computer-Assisted Intervention – MICCAI 2015"]. The volume is what a
  // reference list prints as the book the chapter is in.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-chapter-series-'));
  mkdirSync(join(root, '.paper'));
  const r = cli(root, ['add', '10.1007/978-3-319-24574-4_28']);
  assert.equal(r.status, 0, r.out);
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as Library;
  const item = lib.entries[0]!;
  assert.equal(item['container-title'], 'Medical Image Computing and Computer-Assisted Intervention – MICCAI 2015');
  assert.equal(item['collection-title'], 'Lecture Notes in Computer Science');
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.match(bib, /booktitle = \{Medical \{Image\} \{Computing\}/, bib);
  assert.match(bib, /series = \{Lecture \{Notes\} in \{Computer\} \{Science\}\}/, bib);
  // What add wrote, verify confirms.
  const v = verifySection(citingDraft([item.id]), bib);
  assert.deepEqual(citationVerdicts(v.record), { [item.id]: 'OK' }, JSON.stringify(v.record.citations));
});
