// tests/research-reconcile.test.ts — research stores the DOI registry's record.
//
// research kept the preferred source's record of a work whole, so a PubMed or
// OpenAlex record was stored in place of the one the work's DOI names, and
// Pass 1, which compares an entry with the DOI registry's record, called the
// stored entry MIS-CITED (a title that ends "[Formula: see text].", a journal
// OpenAlex spells in full where Crossref has "ILR Review", an English
// translation PubMed puts in brackets). A DOI that no registry holds was stored
// as the work's DOI, and verify gave MIS-CITED or UNRESOLVED for a work
// research had found itself.
//
// Each case runs research's own fan-out, merge and approval on the recorded
// answers of the registries (tests/fixtures/cassettes/*/reconcile-*.json, live
// answers of 2026-12-21), then the real `pensmith verify` on the bibliography
// the library writes from what research kept.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyLibrary, importBibliography, mergeCandidates } from '../bin/lib/library.js';
import { runResearchOrchestrator } from '../bin/lib/research-orchestrator.js';
import * as openalex from '../bin/lib/sources/openalex.js';
import * as pubmed from '../bin/lib/sources/pubmed.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';
import { cli } from './lib/export-fixture.js';
import { throughLibrary } from './lib/library-views.js';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';

const KING_TITLE = 'Cognitive Behavioral Therapy for Insomnia Essentials: A Brief Introduction for Advanced Practice Registered Nurses';

/** The PubMed record of `pmid` as research reads it. */
async function pubmedRecord(pmid: string): Promise<SourceCandidate> {
  const c = await pubmed.fetchById(pmid);
  assert.ok(c, `PubMed's recorded answer for ${pmid}`);
  return c;
}

/** The OpenAlex record of the work with `doi` as research reads it. */
async function openalexRecord(doi: string): Promise<SourceCandidate> {
  const c = await openalex.fetchById(`doi:${doi}`);
  assert.ok(c, `OpenAlex's recorded answer for ${doi}`);
  return c;
}

/**
 * The works research's fan-out gives when each of `candidates`' registries
 * answers a search with its candidates, and what it wrote to stderr.
 */
async function researched(candidates: SourceCandidate[], discipline = 'other'): Promise<{ works: SourceCandidate[]; stderr: string }> {
  const registry = Object.fromEntries(
    [...new Set(candidates.map((c) => c.source))].map((source) => [source, { search: async (): Promise<SourceCandidate[]> => candidates.filter((c) => c.source === source) }]),
  );
  const write = process.stderr.write.bind(process.stderr);
  let stderr = '';
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    stderr += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  try {
    const works = await runResearchOrchestrator(['reconcile'], { discipline, __adapterRegistry: registry });
    return { works, stderr };
  } finally {
    process.stderr.write = write;
  }
}

interface Stored {
  bib: string;
  /** Each key of the bibliography, with the verdict Pass 1 gave it. */
  verdicts: Record<string, string>;
  out: string;
  status: number | null;
}

/** `works` stored by the library and verified by the real `pensmith verify`. */
async function storedAndVerified(works: SourceCandidate[]): Promise<Stored> {
  const { bibPath } = await throughLibrary(works);
  const bib = readFileSync(bibPath, 'utf8');
  const keys = [...bib.matchAll(/^@\w+\{([^,\s]+),/gm)].map((m) => m[1]!);
  const v = verifySection(citingDraft(keys), bib);
  return { bib, verdicts: citationVerdicts(v.record), out: v.out, status: v.status };
}

test('PubMed text: a title that ends in "[Formula: see text]." and one in brackets are the article\'s titles, as printed', async () => {
  const king = await pubmedRecord('43155415');
  assert.equal(king.title.replace(/\.$/, ''), KING_TITLE, 'PubMed puts a marker where the title holds a formula');
  const ohashi = await pubmedRecord('21921566');
  assert.equal(
    ohashi.title.replace(/\.$/, ''),
    'State of neurological medical services in the suburbs of Tokyo: the difference between urban and rural districts',
    'the brackets are PubMed\'s sign of a translated title',
  );
});

test('research stores the DOI registry\'s title for a PubMed record whose title ends "[Formula: see text]." (king2026)', async () => {
  const { works } = await researched([await pubmedRecord('43155415')]);
  assert.equal(works.length, 1);
  assert.equal(works[0]!.title, KING_TITLE);
  assert.equal(works[0]!.pmid, '43155415', 'the PubMed ID stays');
  assert.equal(works[0]!.doi, '10.1177/10783903261498826');
  const stored = await storedAndVerified(works);
  assert.deepEqual(Object.values(stored.verdicts), ['OK'], stored.out);
  assert.equal(stored.status, 0, stored.out);
});

test('research stores the journal Crossref gives for a PubMed-only hit (SERIEs)', async () => {
  const { works } = await researched([await pubmedRecord('41773086')], 'psychology');
  assert.equal(works[0]!.container_title, 'SERIEs', 'not "SERIEs : journal of the Spanish Economic Association"');
  assert.equal(works[0]!.pmid, '41773086');
  const stored = await storedAndVerified(works);
  assert.deepEqual(Object.values(stored.verdicts), ['OK'], stored.out);
});

test('research stores Crossref\'s English title for a translated PubMed title with no vernacular one (ohashi2010, tomiyama2010)', async () => {
  const { works } = await researched([await pubmedRecord('21921566'), await pubmedRecord('21921565')]);
  assert.deepEqual(
    works.map((w) => w.title).sort(),
    [
      'Regional disparities on medical care for neurological diseases in Aomori prefecture',
      'The state of neurological medical services in the suburbs of Tokyo: The difference between urban regions and rural districts',
    ],
  );
  const stored = await storedAndVerified(works);
  assert.deepEqual(Object.values(stored.verdicts), ['OK', 'OK'], stored.out);
  assert.equal(stored.status, 0, stored.out);
});

test('research stores the journal Crossref gives where OpenAlex spells it in full (neumark1992: "ILR Review")', async () => {
  const alex = await openalexRecord('10.1177/001979399204600105');
  assert.equal(alex.container_title, 'Industrial and Labor Relations Review', 'OpenAlex\'s own spelling');
  const { works } = await researched([alex], 'economics');
  assert.equal(works[0]!.container_title, 'ILR Review');
  assert.equal(works[0]!.source, 'openalex', 'the work was found through OpenAlex');
  const stored = await storedAndVerified(works);
  assert.deepEqual(Object.values(stored.verdicts), ['OK'], stored.out);
  assert.match(stored.bib, /ILR Review/);
});

test('research keeps what the adapter knows that the registry\'s record lacks: an abstract, the retraction flag, the PubMed ID', async () => {
  const king = { ...(await pubmedRecord('43155415')), abstract: 'An abstract PubMed\'s search gave.', retracted: true, retraction_details: 'Retracted Publication' };
  const { works } = await researched([king]);
  assert.equal(works[0]!.abstract, 'An abstract PubMed\'s search gave.');
  assert.equal(works[0]!.retracted, true);
  assert.equal(works[0]!.retraction_details, 'Retracted Publication');
  assert.equal(works[0]!.source, 'pubmed', 'its provenance is the source that found it, not the registry asked after');
  assert.equal(works[0]!.merged_from, undefined);
});

// ---------------------------------------------------------------------------
// A DOI no registry holds is not printed.
// ---------------------------------------------------------------------------

test('research keeps a PubMed article whose DOI no registry holds under its PMID, with the DOI only to find it again (santanaemeneses2026)', async () => {
  const { works, stderr } = await researched([await pubmedRecord('43143111')]);
  assert.equal(works.length, 1);
  assert.equal(works[0]!.doi, undefined, 'no DOI is printed');
  assert.equal(works[0]!.pmid, '43143111');
  assert.ok(works[0]!.also_known_as?.includes('doi:10.1016/j.jped.2026.101659'), JSON.stringify(works[0]!.also_known_as));
  assert.match(stderr, /10\.1016\/j\.jped\.2026\.101659/, 'the DOI is named in a warning');
  const stored = await storedAndVerified(works);
  assert.doesNotMatch(stored.bib, /jped\.2026/i, 'not printed anywhere in the bibliography');
  assert.doesNotMatch(stored.bib, /^\s*doi\s*=/im);
  assert.deepEqual(Object.values(stored.verdicts), ['OK'], stored.out);
  assert.equal(stored.status, 0, stored.out);
});

test('Pass 1 reads the PubMed record of an entry cited by PMID alone as research stores it: no "[Formula: see text]" in its title', async () => {
  // The record Pass 1 compares an entry with and the candidate research stores come from one reading of PubMed's title.
  const king = await pubmedRecord('43155415');
  const bib = `@article{king2026,\n  title = {${KING_TITLE}},\n  author = {King, Heather C. and Gonzalez, Tatiana M. and Mueller, Shelby K.},\n  journal = {Journal of the American Psychiatric Nurses Association},\n  year = {2026},\n  pmid = {${king.pmid}},\n}\n`;
  const v = verifySection(citingDraft(['king2026']), bib);
  assert.deepEqual(citationVerdicts(v.record), { king2026: 'OK' }, v.out);
});

test('research keeps the retraction the DOI\'s registry records for a work its search did not mark as retracted', async () => {
  // OpenAlex's record lags: it has the work as not retracted, and Crossref lists Retraction Watch's notice
  // (recorded: crossref/pass1-retracted-spaced-subscript.json). The registry's record is in hand at research
  // time, so the approval gate and the bibliography show the work as retracted.
  const lagging: SourceCandidate = {
    source: 'openalex', id: 'https://openalex.org/W1', doi: '10.1039/c5cy01380a', title: 'Novel Rh-substituted hexaaluminate catalysts for N2O decomposition',
    authors: ['Amrousse, R.', 'Tsutsumi, A.'], names: [{ family: 'Amrousse', given: 'R.' }, { family: 'Tsutsumi', given: 'A.' }], year: 2016,
    retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'amrousse2016', raw: { is_retracted: false },
  };
  const { works } = await researched([lagging]);
  assert.equal(works.length, 1);
  assert.equal(works[0]!.source, 'openalex');
  assert.equal(works[0]!.retracted, true, 'the registry says so');
  assert.ok(works[0]!.retraction_details, 'and how it is known');
  const stored = await storedAndVerified(works);
  assert.match(stored.bib, /note = \{RETRACTED\}/, stored.bib);
});

test('a .bib entry that prints the DOI research kept only to find the work again finds that work if it names it, and is added as its own if not', async () => {
  const AT = '2026-12-21T00:00:00.000Z';
  const { works } = await researched([await pubmedRecord('43143111')]);
  const lib = emptyLibrary();
  mergeCandidates(lib, works, AT);
  assert.equal(lib.entries.length, 1);
  const heldAs = lib.entries[0]!.id;
  const doi = '10.1016/j.jped.2026.101659';
  const title = 'Obesogenic environments in early life: ultra-processed foods, behavioral programming and health trajectories';

  const sameWork = `@article{santana2026, title={${title}}, author={Santana E Meneses, J. F. and Neri, D.}, journal={Jornal de pediatria}, year={2026}, doi={${doi}}}\n`;
  const found = await importBibliography(lib, sameWork, AT, 'refs.bib');
  assert.deepEqual(found.works.map((w) => [w.status, w.citekey]), [['existing', heldAs]], 'the held work, under its own key');
  assert.equal(lib.entries.length, 1);

  const otherWork = `@article{doe2026, title={A Different Study Of Something Else Entirely}, author={Doe, Jordan}, journal={Another Journal}, year={2026}, doi={${doi}}}\n`;
  const added = await importBibliography(lib, otherWork, AT, 'refs.bib');
  assert.deepEqual(added.works.map((w) => w.status), ['added'], 'a DOI named for another work is not that work');
  assert.equal(lib.entries.length, 2);
});

test('research keeps the two ISTIC articles under their PMIDs: their DOIs are registered, and their agency offers no metadata (cho2012, li2022)', async () => {
  const { works } = await researched([await pubmedRecord('23677000'), await pubmedRecord('37699694')]);
  assert.deepEqual(works.map((w) => w.doi), [undefined, undefined]);
  assert.deepEqual(works.map((w) => w.pmid).sort(), ['23677000', '37699694']);
  const stored = await storedAndVerified(works);
  assert.deepEqual(Object.values(stored.verdicts), ['OK', 'OK'], stored.out);
  assert.equal(stored.status, 0, stored.out);
});

test('research leaves out a work whose only identifier is a DOI no registry holds, and names the DOI', async () => {
  const onlyDoi: SourceCandidate = {
    source: 'openalex', id: 'https://openalex.org/W7246064669', title: 'Obesogenic environments in early life', authors: ['Santana E Meneses, J. F.'],
    names: [{ family: 'Santana E Meneses', given: 'J. F.' }], year: 2026, doi: '10.1016/j.jped.2026.101659',
    retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'santanaemeneses2026', raw: {},
  };
  const { works, stderr } = await researched([onlyDoi]);
  assert.deepEqual(works, []);
  assert.match(stderr, /10\.1016\/j\.jped\.2026\.101659/, stderr);
  assert.match(stderr, /left out/, stderr);
});

// ---------------------------------------------------------------------------
// A registry that gives no answer, and a DOI that names another work.
// ---------------------------------------------------------------------------

test('a registry that gives no answer leaves the work as its source gave it, with a warning', async () => {
  // Crossref answers 429, DataCite and doi.org 503 (cassettes/registry-errors/synthetic-429-503.json).
  const down: SourceCandidate = {
    source: 'pubmed', id: '40000001', pmid: '40000001', doi: '10.0000/pensmith-registry-down', title: 'A study of registries that are down.', authors: ['Roe, J.'],
    names: [{ family: 'Roe', given: 'J.' }], year: 2025, retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'roe2025', raw: {},
  };
  const { works, stderr } = await researched([down]);
  assert.equal(works.length, 1);
  assert.equal(works[0]!.title, 'A study of registries that are down.');
  assert.equal(works[0]!.doi, '10.0000/pensmith-registry-down', 'still the DOI the source gave; verify checks it later');
  assert.match(stderr, /10\.0000\/pensmith-registry-down/, stderr);
  assert.match(stderr, /not checked against/, stderr);
});

test('a DOI that names another work gives the registry\'s record no place in the work: the source\'s record stays, with a warning', async () => {
  // PubMed's record of the King article, with Neumark and Wascher's DOI typed in its place.
  const wrong: SourceCandidate = { ...(await pubmedRecord('43155415')), doi: '10.1177/001979399204600105' };
  const { works, stderr } = await researched([wrong]);
  assert.equal(works.length, 1);
  assert.match(works[0]!.title, /^Cognitive Behavioral Therapy for Insomnia Essentials/, 'not "Employment Effects of Minimum and Subminimum Wages"');
  assert.deepEqual(works[0]!.authors, wrong.authors);
  assert.match(stderr, /10\.1177\/001979399204600105/, stderr);
  assert.match(stderr, /another work/, stderr);
});

// ---------------------------------------------------------------------------
// The real `pensmith research --yolo`.
// ---------------------------------------------------------------------------

test('research --yolo writes Crossref\'s title to LIBRARY.json for a work only PubMed\'s search found (king2026)', () => {
  // The topic is the search query (no model). PubMed's answer to it holds the one article; the other
  // registries have no recording of it, so each is named in a warning and research goes on.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-research-reconcile-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: Insomnia Essentials Advanced Practice Registered Nurses\nDiscipline: psychology\n');
  const r = cli(root, ['research', '--yolo']);
  assert.equal(r.status, 0, r.out);
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string; title: string; DOI?: string; PMID?: string }> };
  assert.equal(lib.entries.length, 1, r.out);
  assert.equal(lib.entries[0]!.title, KING_TITLE, 'the title Crossref gives, with no "[Formula: see text]"');
  assert.equal(lib.entries[0]!.PMID, '43155415');
  assert.equal(lib.entries[0]!.DOI, '10.1177/10783903261498826');
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.doesNotMatch(bib, /Formula: see text/, bib);
  const v = verifySection(citingDraft([lib.entries[0]!.id]), bib);
  assert.deepEqual(Object.values(citationVerdicts(v.record)), ['OK'], v.out);
});
