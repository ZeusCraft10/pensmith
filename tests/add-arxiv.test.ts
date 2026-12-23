// tests/add-arxiv.test.ts — `pensmith add` finds a preprint as verify does.
//
// add looked arXiv IDs up with the adapter's fetchById, which returns null
// for any failure, so a 429, a 5xx or a timeout read "arXiv has no record of
// <id>": a real preprint was refused as if it did not exist. It now asks
// verify's resolver (resolveId), which tells "no such paper" from "no
// answer". A PDF's own old-style arXiv ID (an `arXiv:math/0211159v1` stamp, a
// bare `math.DG/0211159`) was not read at all, so the PDF went to a title
// search instead. Each case runs on recorded answers: arXiv's real feeds for
// old-style IDs, and a synthetic 503 and empty feed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, storedEntries } from './lib/export-fixture.js';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';
import { hydrateFromText } from '../bin/lib/source-hydrate.js';

/** An entry of `.paper/LIBRARY.json` as these tests read it. */
interface StoredWork {
  id: string;
  author: Array<{ family: string; given?: string }>;
}

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-add-arxiv-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  return root;
}

test('add arXiv:<id> that arXiv answers with a 503 says arXiv could not be reached, not that it has no record', () => {
  const root = project();
  const r = cli(root, ['add', 'arXiv:2301.99999', '--yolo']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /arXiv could not be reached for arXiv:2301\.99999 \(HTTP 503\)/, r.out);
  assert.doesNotMatch(r.out, /has no record/, r.out);
  assert.equal(existsSync(join(root, '.paper', 'CITATIONS.bib')), false);
});

test('add arXiv:<id> that arXiv has no paper for says so', () => {
  const root = project();
  const r = cli(root, ['add', 'arXiv:2301.99998', '--yolo']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /arXiv has no record of 2301\.99998/, r.out);
});

test('add <old-style arXiv ID> adds the preprint from arXiv\'s record', () => {
  const root = project();
  const r = cli(root, ['add', 'math/0211159', '--yolo']);
  assert.equal(r.status, 0, r.out);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.match(bib, /eprint = \{math\/0211159\}/, bib);
  assert.match(bib, /The entropy formula for the \{?Ricci\}? flow/, bib);
});

const PERELMAN = ['The entropy formula for the Ricci flow and its geometric applications', 'Grisha Perelman'];
const ABSTRACT = 'Abstract We present a monotonic expression for the Ricci flow, valid in all dimensions and without curvature assumptions.';

for (const [what, stamp] of [
  ['arXiv\'s stamp', 'arXiv:math/0211159v1 [math.DG] 11 Nov 2002'],
  ['its archive and class alone', 'math.DG/0211159'],
] as const) {
  test(`add <pdf> reads the old-style arXiv ID the PDF prints (${what})`, async () => {
    const r = await hydrateFromText([...PERELMAN, stamp, ABSTRACT].join('\n'));
    assert.equal(r.kind, 'found', JSON.stringify(r));
    assert.equal(r.kind === 'found' ? r.candidate.arxiv : '', 'math/0211159');
    assert.match(r.kind === 'found' ? r.via : '', /arXiv ID printed in the PDF \(math\/0211159\)/);
  });
}

test('an old-style ID in a URL path or with an archive arXiv never had is not read as the PDF\'s own', async () => {
  const r = await hydrateFromText([...PERELMAN, 'See https://example.org/math/0211159 and foo/0211159.', ABSTRACT].join('\n'));
  assert.doesNotMatch(r.kind === 'found' ? r.via : JSON.stringify(r), /arXiv ID printed in the PDF/);
});

// A submitter's affiliation typed after the authors ("..., Chair of Physics,
// 8700 Leoben, Austria.") is listed by arXiv as more authors. add stored them,
// and verify then called pensmith's own entry MIS-CITED for authors the paper
// does not have. Recorded answers: arxiv/affiliations-as-authors.json.
for (const [id, people] of [
  ['2304.06533', ['Khan, Muhammad Zubair', 'Peil, Oleg E.', 'Sharma, Apoorva', 'Selyshchev, Oleksandr', 'Valencia, Sergio', 'Kronast, Florian', 'Zimmermann, Maik', 'Aslam, Muhammad Awais', 'Raith, Johann G.', 'Teichert, Christian', 'Zahn, Dietrich R. T.', 'Salvan, Georgeta', 'Matković, Aleksandar']],
  ['2102.13455', ['Mazier, Arnaud', 'Bilger, Alexandre', 'Forte, Antonio E.', 'Peterlik, Igor', 'Hale, Jack S.', 'Bordas, Stéphane P. A.']],
] as const) {
  test(`add arXiv:${id} stores the paper's people only, and verify finds the entry OK`, () => {
    const root = project();
    const r = cli(root, ['add', `arXiv:${id}`, '--yolo']);
    assert.equal(r.status, 0, r.out);
    const [entry] = storedEntries<StoredWork>(root);
    assert.deepEqual(entry!.author.map((a) => `${a.family}, ${a.given}`), people, JSON.stringify(entry!.author));
    const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
    for (const piece of ['Chair of Physics', '8700', 'Austria', 'D-09107', 'Institute of Computational Engineering', '{.}']) {
      assert.ok(!bib.includes(piece), `${piece} is not an author:\n${bib}`);
    }
    const v = verifySection(citingDraft([entry!.id]), bib);
    assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, `${v.out}\n${JSON.stringify(v.record.citations)}`);
    assert.doesNotMatch(v.out, /not an author|not authors/, v.out);
  });
}

// A surname that holds the word "in" (Dutch "in 't Veld", "in het Panhuis") is a
// person's, not the start of an affiliation. add cut the author list at it, so
// the stored entry named only the authors before the surname, and a correct
// bibliography entry that named them all was called MIS-CITED against arXiv's
// own list. A synthetic feed with invented authors
// (arxiv/synthetic-particle-surname.json).
const PARTICLE_PAPER = {
  id: '2201.04117',
  title: 'Tide gauges of the Wadden Sea, read again',
};

test('add arXiv:<id> stores every author of a paper whose list holds a surname with "in", and verify finds the entry OK', () => {
  const root = project();
  const r = cli(root, ['add', `arXiv:${PARTICLE_PAPER.id}`, '--yolo']);
  assert.equal(r.status, 0, r.out);
  const [entry] = storedEntries<StoredWork>(root);
  // The author after the surname with "in" is stored; and so is the one with it.
  assert.equal(entry!.author.length, 3, JSON.stringify(entry!.author));
  assert.match(JSON.stringify(entry!.author[1]), /Veld/, JSON.stringify(entry!.author));
  assert.equal(entry!.author[2]!.family, 'Brandsma', JSON.stringify(entry!.author));
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  const v = verifySection(citingDraft([entry!.id]), bib);
  assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, `${v.out}\n${JSON.stringify(v.record.citations)}`);
  assert.doesNotMatch(v.out, /not an author|not authors/, v.out);
});

for (const [how, authors] of [
  ['as BibTeX writes a name with a particle', "Ruiter, Anneke and in 't Veld, Joost and Brandsma, Lotte"],
  ['in the order the paper prints them', "Anneke Ruiter and Joost in 't Veld and Lotte Brandsma"],
] as const) {
  test(`a bibliography entry that names every author of that paper, ${how}, verifies OK`, () => {
    const bib = `@misc{ruiter2022,\n  title = {${PARTICLE_PAPER.title}},\n  author = {${authors}},\n  year = {2022},\n  eprint = {${PARTICLE_PAPER.id}},\n  archivePrefix = {arXiv}\n}\n`;
    const v = verifySection(citingDraft(['ruiter2022']), bib);
    assert.deepEqual(citationVerdicts(v.record), { ruiter2022: 'OK' }, `${v.out}\n${JSON.stringify(v.record.citations)}`);
    assert.doesNotMatch(v.out, /not an author|not authors/, v.out);
  });
}

// arXiv prints a name as its submitter typed it, given name first ("Quoc V.
// Le", "Weinan E"), and a surname that is a particle or one letter used to
// lose its word between add's stored entry and the arXiv record Pass 1 asks
// again: `add 1409.3215` then verify gave MIS-CITED, "Le is not an author".
// The feed is synthetic (arxiv/synthetic-sequence-to-sequence.json): it copies
// the paper's title, authors and dates, and no live request is made here.
test('add arXiv:1409.3215 stores Le as a surname, and verify finds the entry OK', () => {
  const root = project();
  const r = cli(root, ['add', 'arXiv:1409.3215', '--yolo']);
  assert.equal(r.status, 0, r.out);
  const [entry] = storedEntries<StoredWork>(root);
  assert.deepEqual(entry!.author.map((a) => a.family), ['Sutskever', 'Vinyals', 'Le'], JSON.stringify(entry!.author));
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  const v = verifySection(citingDraft([entry!.id]), bib);
  assert.deepEqual(citationVerdicts(v.record), { [entry!.id]: 'OK' }, `${v.out}\n${JSON.stringify(v.record.citations)}`);
  assert.doesNotMatch(v.out, /not an author|not authors/, v.out);
  assert.doesNotMatch(v.out, /could not be asked/, 'every lookup was recorded');
});

// Names an arXiv record may print, each read by the entry that spells it as a
// bibliography does (arxiv/synthetic-display-name-surnames.json: invented).
// The order of a display name is not known: "Wang Li" and "Li Wang" are one
// name either way, a second surname follows the first, and "Vaswani A" is a
// surname and an initial.
const DISPLAY_NAMES_ID = '2212.99991';
const DISPLAY_NAMES = 'Wang, L. and García, María and Le, Quoc V. and E, Weinan and De, Soham and Du, Simon S. and Bin, Heejin and Do, Minh N. and Vaswani, Ashish';

test('an arXiv record that prints display names in any order is the entry that names the same people (Le, De, Du, Do, Bin, E, Wang Li, García López, Vaswani A)', () => {
  const bib = (author: string) => `@misc{names2022,\n  title = {Reading names given first, from arXiv's feed},\n  author = {${author}},\n  year = {2022},\n  eprint = {${DISPLAY_NAMES_ID}},\n  archivePrefix = {arXiv}\n}\n`;
  const ok = verifySection(citingDraft(['names2022']), bib(DISPLAY_NAMES));
  assert.deepEqual(citationVerdicts(ok.record), { names2022: 'OK' }, `${ok.out}\n${JSON.stringify(ok.record.citations)}`);
  assert.doesNotMatch(ok.out, /not an author|not authors/, ok.out);
  assert.doesNotMatch(ok.out, /could not be asked/, 'every lookup was recorded');
  // Another surname is another person: Lo is not Le, and Dee is not De.
  for (const [stranger, name] of [['Lo, Quoc V.', 'Le, Quoc V.'], ['Dee, Soham', 'De, Soham'], ['Ee, Weinan', 'E, Weinan']] as const) {
    const bad = verifySection(citingDraft(['names2022']), bib(DISPLAY_NAMES.replace(name, stranger)));
    assert.deepEqual(citationVerdicts(bad.record), { names2022: 'MIS-CITED' }, `${stranger}: ${bad.out}`);
  }
});
