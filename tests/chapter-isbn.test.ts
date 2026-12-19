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
import { groupCandidates, importBibliography, importCslJson, mergeCandidates } from '../bin/lib/library.js';
import { candidateIdentities, itemIdentities } from '../bin/lib/library-item.js';
import { candidateFromCrossref, type CrossrefItem } from '../bin/lib/sources/crossref.js';
import { candidateFromRecord } from '../bin/lib/sources/record-candidate.js';
import type { WorkRecord } from '../bin/lib/sources/work-record.js';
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

// ---------------------------------------------------------------------------
// A Crossref record typed "other" (Wiley files a book's chapters so) is a
// chapter all the same: a work in a container that carries an ISBN is a part
// of that book, whose ISBN every other part shares.
// (tests/fixtures/cassettes/crossref/wiley-chapters-other-type.json holds the
// recorded answers for chapters 9 to 11 of one Wiley book.)
// ---------------------------------------------------------------------------

const WILEY_BOOK = 'Stem Cells in Birth Defects Research and Developmental Toxicology';
const WILEY_DOIS = ['10.1002/9781119283249.ch11', '10.1002/9781119283249.ch10', '10.1002/9781119283249.ch9'];
const WILEY_ISBNS = ['isbn:9781119283218', 'isbn:9781119283249'];

/** The work records a Crossref cassette holds, in order. */
function recordedWorks(file: string): CrossrefItem[] {
  const cassette = JSON.parse(readFileSync(new URL(`./fixtures/cassettes/crossref/${file}`, import.meta.url), 'utf8')) as Array<{ response: { message: CrossrefItem } }>;
  return cassette.map((c) => c.response.message);
}

const candidatesOf = (file: string): SourceCandidate[] =>
  recordedWorks(file).map((w) => candidateFromCrossref(w)).filter((c): c is SourceCandidate => c !== null);

test('chapters Crossref types "other" are added one by one, each a chapter of its book with no ISBN identity', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-wiley-add-'));
  mkdirSync(join(root, '.paper'));
  for (const doi of WILEY_DOIS) {
    const r = cli(root, ['add', doi]);
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /pensmith add: added \w+\./, r.out);
    assert.doesNotMatch(r.out, /already in the library/, r.out);
  }
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as Library;
  assert.equal(lib.entries.length, 3);
  assert.deepEqual(lib.entries.map((e) => e.DOI).sort(), [...WILEY_DOIS].sort());
  for (const item of lib.entries) {
    assert.equal(item.type, 'chapter', item.id);
    assert.equal(item['container-title'], WILEY_BOOK, item.id);
    for (const isbn of WILEY_ISBNS) assert.ok(!item.custom.identities.includes(isbn), `${item.id} is not known by ${isbn}: ${item.custom.identities.join(', ')}`);
    assert.deepEqual(itemIdentities(item).filter((k) => k.startsWith('isbn:')), [], `${item.id} answers to no ISBN`);
  }
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  const entries = bib.split(/^(?=@)/m).filter((b) => b.startsWith('@'));
  assert.equal(entries.length, 3, bib);
  for (const e of entries) {
    assert.match(e, /^@inbook\{/, e);
    assert.match(e, /booktitle = \{Stem \{Cells\} in \{Birth\} \{Defects\}/, e);
  }
});

test('the same three chapters found by research are three works', () => {
  const found = candidatesOf('wiley-chapters-other-type.json');
  assert.equal(found.length, 3);
  for (const c of found) {
    assert.equal(c.csl_type, 'chapter', c.doi);
    assert.equal(c.container_title, WILEY_BOOK, c.doi);
    assert.deepEqual(candidateIdentities(c).filter((k) => k.startsWith('isbn:')), [], `${c.doi} is not known by its book's ISBN`);
  }
  assert.deepEqual(groupCandidates(found).works.map((w) => w.doi), found.map((c) => c.doi));
  const lib = emptyLibrary();
  const r = mergeCandidates(lib, found, AT);
  assert.deepEqual(r.works.map((w) => w.status), ['added', 'added', 'added']);
  assert.equal(lib.entries.length, 3);
});

test('a work of no specific type in a container, with its own DOI, is not known by the ISBN it shares with its siblings', () => {
  const part = (n: number): SourceCandidate => ({
    source: 'doi.org', id: `10.1000/part${n}`, doi: `10.1000/part${n}`, title: `Part ${n} of the Volume`, authors: [`Roe, ${'ABC'[n]}.`], names: [{ family: 'Roe', given: `${'ABC'[n]}.` }],
    year: 2020, isbn: '9780262033848', csl_type: 'document', container_title: 'The Volume', retracted: false, last_verified: AT, citekey: `roe2020${n}`, raw: null,
  });
  const parts = [part(0), part(1), part(2)];
  assert.equal(groupCandidates(parts).works.length, 3);
  const lib = emptyLibrary();
  assert.deepEqual(mergeCandidates(lib, parts, AT).works.map((w) => w.status), ['added', 'added', 'added']);
  for (const item of lib.entries) assert.deepEqual(itemIdentities(item).filter((k) => k.startsWith('isbn:')), [], item.id);
  // The stored item is asked too: an ISBN-only record of the volume is not any of its parts.
  const volume: SourceCandidate = { source: 'openalex', id: 'W1', title: 'The Volume', authors: ['Roe, A.'], year: 2020, isbn: '9780262033848', csl_type: 'book', retracted: false, last_verified: AT, citekey: 'roe2020', raw: null };
  assert.deepEqual(mergeCandidates(lib, [volume], AT).works.map((w) => w.status), ['added']);
  assert.equal(lib.entries.length, 4);
});

test('a whole book a registry files in a series is still known by its ISBN', () => {
  // Crossref gives the volume record (type book) its series as its container title.
  const volume = recordedWorks('book-chapters.json').find((w) => w.type === 'book');
  assert.ok(volume?.['container-title'], 'the recorded volume has a container title');
  const crossref = candidateFromCrossref(volume!)!;
  assert.equal(crossref.csl_type, 'book');
  assert.ok(candidateIdentities(crossref).includes('isbn:9783319245737'), candidateIdentities(crossref).join(', '));
  const lib = emptyLibrary();
  mergeCandidates(lib, [crossref], AT);
  const catalogue: SourceCandidate = {
    source: 'openalex', id: 'W2', title: crossref.title, authors: ['Navab, Nassir'], year: 2015, isbn: '9783319245737', csl_type: 'book',
    retracted: false, last_verified: AT, citekey: 'navab2015', raw: null,
  };
  const r = mergeCandidates(lib, [catalogue], AT);
  assert.deepEqual(r.works.map((w) => w.status), ['existing'], 'the catalogue record is the volume');
  assert.equal(lib.entries.length, 1);
});

test('imported works of no specific type in a container, each with its own DOI, are not one work through their shared ISBN', async () => {
  const bib = (n: number): string =>
    `@misc{part${n}, title = {Part ${n} of the Volume}, author = {Roe, Jane}, booktitle = {The Volume}, year = {2020}, doi = {10.1000/part${n}}, isbn = {978-0-262-03384-8}}\n`;
  const fromBib = emptyLibrary();
  const r = await importBibliography(fromBib, bib(1) + bib(2), AT, 'parts.bib');
  assert.deepEqual(r.works.map((w) => [w.citekey, w.status]), [['part1', 'added'], ['part2', 'added']]);

  const csl = (n: number): Record<string, unknown> => ({
    id: `part${n}`, type: 'document', title: `Part ${n} of the Volume`, author: [{ family: 'Roe', given: 'Jane' }], issued: { 'date-parts': [[2020]] },
    'container-title': 'The Volume', DOI: `10.1000/part${n}`, ISBN: '978-0-262-03384-8',
  });
  const fromCsl = emptyLibrary();
  const c = importCslJson(fromCsl, [csl(1), csl(2)], AT, 'parts.json');
  assert.deepEqual(c.works.map((w) => [w.citekey, w.status]), [['part1', 'added'], ['part2', 'added']]);
});

// ---------------------------------------------------------------------------
// A doi.org record (the agencies Crossref and DataCite do not cover) is read
// by `candidateFromRecord` with the same type rule: only a record typed
// "other" that sits in a container and carries an ISBN is a chapter of that
// book. Any other type, "document" included, is kept as the agency typed it.
// ---------------------------------------------------------------------------

/** The record `pensmith add <doi>` reads from doi.org for a part of "The Volume", typed `type`. */
function doiOrgRecord(type: string | undefined, n = 1): WorkRecord {
  return {
    registry: 'doi.org',
    doi: `10.1000/part${n}`,
    title: `Part ${n} of the Volume`,
    authors: [{ family: 'Roe', given: 'Jane' }],
    years: [2020],
    venues: ['The Volume'],
    journalArticle: false,
    raw: {
      ...(type !== undefined ? { type } : {}),
      author: [{ family: 'Roe', given: 'Jane' }],
      ISBN: ['978-0-262-03384-8'],
      publisher: 'MIT Press',
    },
  };
}

const isbnKeys = (c: SourceCandidate): string[] => candidateIdentities(c).filter((k) => k.startsWith('isbn:'));

test('a doi.org record typed "other", in a container and with an ISBN, is a chapter of that book and has no ISBN identity', () => {
  const c = candidateFromRecord(doiOrgRecord('other'))!;
  assert.equal(c.csl_type, 'chapter');
  assert.equal(c.container_title, 'The Volume');
  assert.equal(c.isbn, '9780262033848', 'the bibliography still prints the book\'s ISBN');
  assert.deepEqual(isbnKeys(c), [], 'the book\'s ISBN is not an identity of its part');
  // Its siblings are other works, found through their own DOIs.
  assert.equal(groupCandidates([c, candidateFromRecord(doiOrgRecord('other', 2))!]).works.length, 2);
});

test('a doi.org record the agency typed as a whole book keeps its type and its ISBN identity', () => {
  const c = candidateFromRecord(doiOrgRecord('book'))!;
  assert.equal(c.csl_type, 'book');
  assert.deepEqual(isbnKeys(c), ['isbn:9780262033848']);
  assert.equal(candidateFromRecord(doiOrgRecord('chapter'))!.csl_type, 'chapter');
});

test('a doi.org record with no specific type is not retyped: a whole report in a series is not made a chapter', () => {
  for (const type of [undefined, 'document']) {
    const c = candidateFromRecord(doiOrgRecord(type))!;
    assert.equal(c.csl_type, 'document', String(type));
    // The identity guard, not the type, keeps such a part apart from its siblings.
    assert.deepEqual(isbnKeys(c), [], String(type));
  }
});
