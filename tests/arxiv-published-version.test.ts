// tests/arxiv-published-version.test.ts — a preprint and its published version.
//
// arXiv's feed gives a preprint's journal DOI (<arxiv:doi>) when the authors
// record one. That DOI names the published version: another title, other
// years, sometimes another author list. Two mistakes followed from treating
// it as the preprint's own DOI, or from dropping it:
//   - an arXiv record Pass 1 fetched kept the DOI out of sight, so a work cited
//     by its arXiv ID was never checked against OpenAlex, and the retracted
//     "Quantized Majorana conductance" (arXiv:1710.10701, Nature 2018,
//     retracted 2021) verified OK and exported;
//   - a source pensmith added itself from arXiv printed that DOI beside the
//     preprint's own title and year, so verify compared the preprint with
//     the journal version's Crossref record and called it MIS-CITED.
// Now the DOI is a related identifier: OpenAlex is asked about it, and it is
// never printed as the preprint's `doi`.
//
// The real CLI on recordings (tests/fixtures/cassettes/*/published-version.json):
// the arXiv feeds are arXiv's live answers of 2026-11-26, the OpenAlex and
// Crossref answers live answers of 2026-12-02.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli, type CliOutput } from './lib/export-fixture.js';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';
import { withNetworkEnv } from './lib/net-harness.js';
import { fetchById, lookupArxiv } from '../bin/lib/sources/arxiv.js';
import { candidateFromCrossref, lookupDoi, type CrossrefItem } from '../bin/lib/sources/crossref.js';
import { lookupDoi as lookupDataciteDoi } from '../bin/lib/sources/datacite.js';
import { groupCandidates } from '../bin/lib/library.js';
import { itemFromCandidate } from '../bin/lib/library-item.js';

const MAJORANA =
  '@misc{zhang2018,\n  title = {Quantized Majorana conductance},\n  author = {Zhang, Hao and Kouwenhoven, Leo P.},\n' +
  '  year = {2017},\n  eprint = {1710.10701},\n  archiveprefix = {arXiv}\n}\n';

test('a retracted work cited by its arXiv ID alone is RETRACTED, through the journal DOI arXiv gives', () => {
  const v = verifySection(citingDraft(['zhang2018']), MAJORANA);
  assert.equal(v.status, 2, `a retracted work blocks\n${v.out}`);
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'RETRACTED', JSON.stringify(c));
  assert.match(c?.reason ?? '', /10\.1038\/nature26142/, 'the reason names the published version it was found through');
  assert.match(c?.reason ?? '', /OpenAlex/);
  assert.match(c?.reason ?? '', /pensmith ack 1 zhang2018/, 'it can be acknowledged like any retraction');
});

// The same class of work cited by its arXiv DOI. The DOI chain answers a
// 10.48550/arXiv.* DOI from DataCite, and OpenAlex holds the preprint as a work
// of its own that is not retracted; asked about that DOI alone, the retracted
// "Chiral Majorana edge state…" (arXiv:1606.05712, Science 2017, retracted
// 2022) verified OK and exported. DataCite's record names the published
// version (IsVersionOf), and OpenAlex is asked about it too. Recordings
// (cassettes/*/arxiv-doi-published-version.json) are live answers of 2026-12-10.
const CHIRAL_FIELDS =
  '  author = {{He}, Qing Lin and {Pan}, Lei and {Wang}, Kang L.},\n' +
  '  title = "{Chiral Majorana edge state in a quantum anomalous Hall insulator-superconductor structure}",\n' +
  '  journal = {arXiv e-prints},\n  year = 2016,\n  doi = {10.48550/arXiv.1606.05712}';
// As NASA ADS and Google Scholar print a preprint: the arXiv DOI beside the eprint.
const CHIRAL_WITH_EPRINT = `@article{he2016,\n${CHIRAL_FIELDS},\n  archivePrefix = {arXiv},\n  eprint = {1606.05712}\n}\n`;
const CHIRAL_DOI_ALONE = `@article{he2016,\n${CHIRAL_FIELDS}\n}\n`;

for (const [shape, bib] of [['beside its eprint', CHIRAL_WITH_EPRINT], ['alone', CHIRAL_DOI_ALONE]] as const) {
  test(`a retracted work cited by its arXiv DOI ${shape} is RETRACTED, through the published version DataCite names`, () => {
    const v = verifySection(citingDraft(['he2016']), bib);
    assert.equal(v.status, 2, `a retracted work blocks\n${v.out}`);
    const [c] = v.record.citations;
    assert.equal(c?.verdict, 'RETRACTED', JSON.stringify(c));
    assert.match(c?.reason ?? '', /its published version, DOI 10\.1126\/science\.aag2792, is listed as retracted \(per OpenAlex\)/);
    assert.match(c?.reason ?? '', /pensmith ack 1 he2016/, 'it can be acknowledged like any retraction');
  });
}

test('the DataCite record Pass 1 reads keeps the DOIs of the versions it names as related DOIs', async () => {
  const r = await withNetworkEnv({ PENSMITH_TEST_CASSETTES: '1' }, () => lookupDataciteDoi('10.48550/arXiv.1606.05712'));
  assert.equal(r.kind, 'found');
  if (r.kind !== 'found') return;
  assert.equal(r.record.doi, '10.48550/arxiv.1606.05712', 'the preprint\'s own DOI');
  assert.deepEqual(r.record.relatedDois, ['10.1126/science.aag2792']);
});

test('the arXiv record Pass 1 reads keeps the journal DOI as a related DOI, not as the preprint\'s own', async () => {
  const r = await withNetworkEnv({ PENSMITH_TEST_CASSETTES: '1' }, () => lookupArxiv('1710.10701'));
  assert.equal(r.kind, 'found');
  if (r.kind !== 'found') return;
  assert.equal(r.record.doi, undefined, 'the journal DOI is not the preprint\'s own');
  assert.deepEqual(r.record.relatedDois, ['10.1038/nature26142']);
});

/** `pensmith add <arg>` in `root`. */
const add = (root: string, arg: string): CliOutput => cli(root, ['add', arg]);

test('a preprint pensmith adds from arXiv is printed without its journal DOI, and verifies OK', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-arxiv-version-'));
  mkdirSync(join(root, '.paper'));
  for (const id of ['0901.0400', '0811.1602']) {
    const r = add(root, id);
    assert.equal(r.status, 0, r.out);
  }
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  // The preprint's own year, its eprint, and no DOI of another version.
  assert.match(bib, /year = \{2008\}/, bib);
  assert.match(bib, /eprint = \{0901\.0400\}/, bib);
  assert.match(bib, /eprint = \{0811\.1602\}/, bib);
  assert.doesNotMatch(bib, /^\s*doi\s*=/m, `no journal DOI beside the preprint's metadata\n${bib}`);
  // The journal DOI still identifies the work, so adding it again finds it.
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string; title: string; custom: { identities: string[] } }> };
  const book = lib.entries.find((e) => e.custom.identities.includes('arxiv:0901.0400'));
  assert.equal(book?.title, 'Star Formation Around Supergiant Shells in the LMC', 'the preprint\'s own title');
  assert.ok(book?.custom.identities.includes('doi:10.1088/0004-6256/137/3/3599'), JSON.stringify(lib.entries));
  const keys = lib.entries.map((e) => e.id);
  const v = verifySection(citingDraft(keys), bib);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(citationVerdicts(v.record), Object.fromEntries(keys.map((k) => [k, 'OK'])), JSON.stringify(v.record.citations));
  // OpenAlex answered for the journal DOI and for the arXiv DOI alike.
  for (const c of v.record.citations) assert.doesNotMatch(c.reason, /could not be asked/, c.reason);
});

test('adding the journal DOI of a preprint the library holds finds the preprint and adds nothing', () => {
  // The journal's DOI is registered (Crossref holds its record), so `add` can look it up, and the library knows it as the preprint's other identifier.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-arxiv-version-'));
  mkdirSync(join(root, '.paper'));
  const first = add(root, '0901.0400');
  assert.equal(first.status, 0, first.out);
  const again = add(root, '10.1088/0004-6256/137/3/3599');
  assert.equal(again.status, 0, again.out);
  assert.match(again.out, /already in the library as book2009; nothing added/, again.out);
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string }> };
  assert.deepEqual(lib.entries.map((e) => e.id), ['book2009']);
});

test('research: a preprint merged with its journal version prints only the identifiers of the record it is printed from', async () => {
  const { arxiv, crossref } = await withNetworkEnv({ PENSMITH_TEST_CASSETTES: '1' }, async () => {
    const a = await fetchById('0901.0400');
    const c = await lookupDoi('10.1088/0004-6256/137/3/3599');
    return { arxiv: a, crossref: c.kind === 'found' ? candidateFromCrossref(c.record.raw as CrossrefItem) : null };
  });
  assert.ok(arxiv && crossref);
  assert.equal(arxiv.doi, undefined, 'arXiv\'s candidate carries no DOI of its own');
  assert.ok(arxiv.also_known_as?.includes('doi:10.1088/0004-6256/137/3/3599'), JSON.stringify(arxiv.also_known_as));
  const at = '2026-12-02T00:00:00.000Z';
  // Computer science prefers arXiv: the preprint is printed, with its eprint and no DOI.
  const cs = groupCandidates([crossref, arxiv], ['arxiv', 'crossref']);
  assert.equal(cs.works.length, 1, 'one work');
  const preprint = itemFromCandidate(cs.works[0]!, 'book2009', at);
  assert.equal(preprint.DOI, undefined);
  assert.equal(preprint.custom.arxiv, '0901.0400');
  assert.equal(preprint.title, 'Star Formation Around Supergiant Shells in the LMC');
  // Another discipline prefers Crossref: the journal version is printed, with its own DOI and title.
  const other = groupCandidates([arxiv, crossref], ['crossref', 'arxiv']);
  const journal = itemFromCandidate(other.works[0]!, 'book2009', at);
  assert.equal(journal.DOI, '10.1088/0004-6256/137/3/3599');
  assert.equal(journal.custom.arxiv, undefined, 'the preprint\'s arXiv ID is not printed beside the journal version');
  assert.match(journal.title, /LARGE MAGELLANIC CLOUD/i);
});
