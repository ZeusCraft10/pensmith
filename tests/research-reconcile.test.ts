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
// answers of 2026-12-21, except doi-org/synthetic-reconcile-unregistered.json:
// doi.org's 404 page, written to its shape, since the adapter reads only the
// status), then the real `pensmith verify` on the bibliography the library
// writes from what research kept.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyLibrary, importBibliography, mergeCandidates } from '../bin/lib/library.js';
import { runResearchOrchestrator } from '../bin/lib/research-orchestrator.js';
import * as openalex from '../bin/lib/sources/openalex.js';
import * as pubmed from '../bin/lib/sources/pubmed.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';
import { cli, storedEntries } from './lib/export-fixture.js';
import { reconcileWithRegistry } from '../bin/lib/sources/reconcile.js';
import { throughLibrary } from './lib/library-views.js';
import { requestOf } from './lib/draft-script.js';
import { started } from './lib/paper-stages.js';
import { evaluationAnswer, scopesAnswer } from './lib/research-script.js';
import { playTier1, stepStreams } from './lib/tier1-sim.js';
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

test('Pass 1 reads the title PubMed prints, marker and all, as PubMed\'s own: an entry cited by PMID alone with the printed title is OK as well', async () => {
  // A PubMed export gives the title as PubMed prints it ("… Registered Nurses [Formula: see text]."), and PubMed is
  // the registry that entry is checked against, so the printed form is not a mismatch.
  const king = await pubmedRecord('43155415');
  const entry = (title: string): string => `@article{king2026,\n  title = {${title}},\n  author = {King, Heather C. and Gonzalez, Tatiana M. and Mueller, Shelby K.},\n  journal = {Journal of the American Psychiatric Nurses Association},\n  year = {2026},\n  pmid = {${king.pmid}},\n}\n`;
  for (const title of [`${KING_TITLE} [Formula: see text].`, `${KING_TITLE} [Formula: see text]`, KING_TITLE]) {
    const v = verifySection(citingDraft(['king2026']), entry(title));
    assert.deepEqual(citationVerdicts(v.record), { king2026: 'OK' }, `${title}\n${v.out}`);
  }
  const other = verifySection(citingDraft(['king2026']), entry('Mindfulness Training For Hospital Pharmacists: A Randomized Trial [Formula: see text].'));
  assert.deepEqual(citationVerdicts(other.record), { king2026: 'MIS-CITED' }, other.out);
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

test('the warning for a DOI kept only to find the work again says what finds the work: a .bib entry that prints it, and not `pensmith add` of the DOI alone', async () => {
  const doi = '10.1016/j.jped.2026.101659';
  const { works, stderr } = await researched([await pubmedRecord('43143111')]);
  const { root } = await throughLibrary(works, started());
  const [held] = storedEntries<{ id: string }>(root);
  assert.ok(held, 'research kept the work');

  // `add` asks the registries for the DOI before it looks in the library, and no registry holds this one.
  const alone = cli(root, ['add', doi]);
  assert.equal(alone.status, 2, alone.out);
  assert.match(alone.out, /no registry holds DOI/, alone.out);
  assert.equal(storedEntries(root).length, 1, 'no second work was added');

  // An entry that prints the DOI for the same work is matched to it by the identifiers the library keeps.
  const title = 'Obesogenic environments in early life: ultra-processed foods, behavioral programming and health trajectories';
  writeFileSync(join(root, 'refs.bib'), `@article{santana2026, title={${title}}, author={Santana E Meneses, J. F. and Neri, D.}, journal={Jornal de pediatria}, year={2026}, doi={${doi}}}\n`);
  const viaBib = cli(root, ['add', 'refs.bib']);
  assert.equal(viaBib.status, 0, viaBib.out);
  assert.match(viaBib.out, new RegExp(`already in the library as ${held.id}; nothing added`), viaBib.out);
  assert.equal(storedEntries(root).length, 1);

  // The warning says the same, and does not promise what `add` of the DOI alone does not do.
  assert.match(stderr, /a \.bib entry that prints that DOI for this work is matched to it/, stderr);
  assert.match(stderr, /`pensmith add` with the DOI alone is refused/, stderr);
  assert.doesNotMatch(stderr, /adding that DOI later finds it/, stderr);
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

/** What an OpenAlex search gives for a work (the fields a test sets are the ones it is about). */
function openalexWork(over: Partial<SourceCandidate> & Pick<SourceCandidate, 'title' | 'authors' | 'names'>): SourceCandidate {
  return {
    source: 'openalex', id: 'https://openalex.org/W9', doi: '10.1177/001979399204600105', year: 2021,
    abstract: 'An abstract OpenAlex gave for this work.', oa_pdf_url: 'https://example.org/this-work.pdf',
    retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'neumark2021', raw: {}, ...over,
  };
}

test('a DOI that names another work by an author with the same surname does not swap the work: the source\'s record, abstract and link stay (neumark: Sarah, 2021, and David, 1992)', async () => {
  // Neumark and Wascher (1992) hold this DOI. A nurses' trial by Sarah Neumark shares only a surname with it.
  const nurses = openalexWork({
    title: 'Sleep hygiene education for night-shift nurses', authors: ['Neumark, Sarah', 'Okafor, Chidi'],
    names: [{ family: 'Neumark', given: 'Sarah' }, { family: 'Okafor', given: 'Chidi' }],
  });
  const { works, stderr } = await researched([nurses], 'economics');
  assert.equal(works.length, 1);
  assert.equal(works[0]!.title, nurses.title, 'not "Employment Effects of Minimum and Subminimum Wages"');
  assert.deepEqual(works[0]!.authors, nurses.authors);
  assert.equal(works[0]!.abstract, nurses.abstract);
  assert.equal(works[0]!.oa_pdf_url, nurses.oa_pdf_url);
  assert.match(stderr, /10\.1177\/001979399204600105/, stderr);
  assert.match(stderr, /another work/, stderr);
  assert.doesNotMatch(stderr, /not checked against/, 'the registry answered (a cassette that misses reads as no answer)');
  const stored = await storedAndVerified(works);
  assert.deepEqual(Object.values(stored.verdicts), ['MIS-CITED'], 'the DOI is another work\'s, and verify says so');
  assert.notEqual(stored.status, 0, stored.out);
});

test('a surname both authors have is not the same author when the given names differ or the first author is another person', async () => {
  // David Neumark is the second author here, and the first author's surname is Okafor.
  const second = openalexWork({
    title: 'Night work and school meals', authors: ['Okafor, Chidi', 'Neumark, David'], year: 1992,
    names: [{ family: 'Okafor', given: 'Chidi' }, { family: 'Neumark', given: 'David' }],
  });
  // Sarah Neumark's work is dated in the year of the registry's (1992), and it is a different author.
  const sarah = openalexWork({ title: 'Sleep hygiene education for night-shift nurses', authors: ['Neumark, Sarah'], names: [{ family: 'Neumark', given: 'Sarah' }], year: 1992 });
  for (const wrong of [second, sarah]) {
    const { works, stderr } = await researched([wrong], 'economics');
    assert.equal(works[0]!.title, wrong.title, wrong.authors.join('; '));
    assert.equal(works[0]!.abstract, wrong.abstract);
    assert.match(stderr, /another work/, stderr);
    const stored = await storedAndVerified(works);
    assert.deepEqual(Object.values(stored.verdicts), ['MIS-CITED'], stored.out);
  }
});

test('a registry\'s record whose title differs but whose first author and year agree is stored, without the abstract and open-access link of the record it replaces', async () => {
  // PubMed's English translation reads differently from the title Crossref has (ohashi2010), and the first author and the year agree.
  const ohashi = { ...(await pubmedRecord('21921566')), abstract: 'An abstract that may be another work\'s.', oa_pdf_url: 'https://example.org/ohashi.pdf' };
  const { works, stderr } = await researched([ohashi]);
  assert.equal(works.length, 1);
  assert.equal(works[0]!.title, 'The state of neurological medical services in the suburbs of Tokyo: The difference between urban regions and rural districts');
  assert.equal(works[0]!.pmid, '21921566', 'the PubMed ID stays');
  assert.equal(works[0]!.abstract, undefined, 'a shared author joins records but does not carry text');
  assert.equal(works[0]!.oa_pdf_url, undefined);
  assert.match(stderr, /21921566|10\.5692\/clinicalneurol\.50\.1066/, stderr);
  assert.match(stderr, /abstract/, 'the warning says what was dropped');
  assert.doesNotMatch(stderr, /not checked against/);
  const stored = await storedAndVerified(works);
  assert.deepEqual(Object.values(stored.verdicts), ['OK'], stored.out);
});

test('a registry\'s record that has the work\'s whole title keeps the abstract and link, and says nothing', async () => {
  const king = { ...(await pubmedRecord('43155415')), abstract: 'An abstract PubMed gave.', oa_pdf_url: 'https://example.org/king.pdf' };
  const { works, stderr } = await researched([king]);
  assert.equal(works[0]!.abstract, 'An abstract PubMed gave.');
  assert.equal(works[0]!.oa_pdf_url, 'https://example.org/king.pdf');
  assert.doesNotMatch(stderr, /WARN/, stderr);
});

test('a warning names a DOI without a control, format or bidirectional character, and a malformed DOI as one', async () => {
  const at = (over: Partial<SourceCandidate>): SourceCandidate => ({
    source: 'pubmed', id: '40000002', pmid: '40000002', title: 'A study of unusual identifiers.', authors: ['Roe, J.'],
    names: [{ family: 'Roe', given: 'J.' }], year: 2025, retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'roe2025', raw: {}, ...over,
  });
  // The DOI as a source typed it holds a right-to-left override, which would reorder the text after it in a terminal
  // (research's merge refuses such a DOI, but `revise --research` hands its hits to reconcile as they came). A DOI that
  // holds a direction character is no DOI, so the warning calls it malformed and prints none of it.
  const [bidi] = await reconcileWithRegistry([at({ doi: '10.0000/pensmith-bidi\u202etest\u2066' })]);
  assert.doesNotMatch(bidi!.warning ?? '', /[\u202a-\u202e\u2066-\u2069\u200e\u200f]/, 'no bidirectional character is printed');
  assert.doesNotMatch(bidi!.warning ?? '', /pensmith-bidi/, bidi!.warning);
  assert.match(bidi!.warning ?? '', /a malformed DOI/, bidi!.warning);

  // A DOI that is none: the work is kept under its PubMed ID and the warning does not call it "DOI a malformed DOI".
  const kept = await researched([at({ doi: 'not-a-doi' })]);
  assert.equal(kept.works.length, 1);
  assert.equal(kept.works[0]!.doi, undefined);
  assert.match(kept.stderr, /a malformed DOI/, kept.stderr);
  assert.doesNotMatch(kept.stderr, /DOI a malformed DOI/, kept.stderr);
  // No DOI is kept to find the work by, so the warning does not say that something finds it by that DOI.
  assert.deepEqual(kept.works[0]!.also_known_as ?? [], []);
  assert.match(kept.stderr, /The work is kept under its PubMed ID\.\n/, kept.stderr);
  assert.doesNotMatch(kept.stderr, /\.bib entry|pensmith add/, kept.stderr);

  const [only] = await reconcileWithRegistry([at({ pmid: undefined, id: 'W1', source: 'openalex', doi: 'not-a-doi' })]);
  assert.equal(only!.work, null);
  assert.match(only!.warning ?? '', /its only identifier is a malformed DOI/, only!.warning);
  assert.doesNotMatch(only!.warning ?? '', /DOI a malformed DOI/, only!.warning);
});

test('a DOI that is not well formed is said to be one, and no registry is said to hold or lack it', async () => {
  // A zero-width space inside the DOI: normalizeDoi refuses it, so no registry is asked and none can have said anything.
  const work = (over: Partial<SourceCandidate>): SourceCandidate => ({
    source: 'pubmed', id: '40000004', pmid: '40000004', title: 'A study of invisible characters.', authors: ['Roe, J.'],
    names: [{ family: 'Roe', given: 'J.' }], year: 2025, retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'roe2025', raw: {},
    doi: '10.1234/a\u200bbc', ...over,
  });
  const [only] = await reconcileWithRegistry([work({ source: 'openalex', id: 'W6', pmid: undefined })]);
  assert.equal(only!.work, null, 'a work whose only identifier is that DOI is still left out');
  const [kept] = await reconcileWithRegistry([work({})]);
  assert.ok(kept!.work, 'a work with a PubMed ID is still kept');
  assert.equal(kept!.work!.doi, undefined, 'the DOI is still not printed');
  for (const r of [only!, kept!]) {
    const warning = r.warning ?? '';
    assert.match(warning, /a malformed DOI/, warning);
    assert.match(warning, /no registry was asked/, warning);
    assert.doesNotMatch(warning, /holds? it|has no record|have no record/, 'nothing was asked, so no registry can have no record of it: ' + warning);
    assert.doesNotMatch(warning, /[\p{Cc}\p{Cf}]/u, 'the invisible character is not printed');
  }
  assert.match(kept!.warning ?? '', /it is not well formed, so no registry was asked\. The work is kept under its PubMed ID\./);
});

/**
 * A DOI of 400 characters under the test prefix, made from `stem`: what a registry could hand over, since a DOI
 * is any run of printable characters after its prefix. The registries' recorded answers for it are
 * tests/fixtures/cassettes/<registry>/synthetic-reconcile-long-doi.json (stems `missing` and `another`) and
 * openalex/synthetic-research-long-doi.json (`search`); a stem with no recording is a request no registry answers.
 */
function longDoi(stem: string): string {
  const head = `10.0000/pensmith-long-${stem}-`;
  return head + 'x'.repeat(400 - head.length);
}

/** A PubMed work for the long-DOI tests: `over` gives it its DOI and changes whatever else a case needs. */
const longDoiWork = (over: Partial<SourceCandidate>): SourceCandidate => ({
  source: 'pubmed', id: '40000003', pmid: '40000003', title: 'A study of long identifiers.', authors: ['Roe, J.'],
  names: [{ family: 'Roe', given: 'J.' }], year: 2025, retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'roe2025', raw: {}, ...over,
});

test('a warning names at most 80 characters of a DOI, followed by an ellipsis, for each work a long DOI is found on', async () => {
  const cases: Array<[string, SourceCandidate, RegExp]> = [
    ['no registry answered', longDoiWork({ doi: longDoi('unreached') }), /was not checked against its registry/],
    ['no registry holds it, and the work has a PubMed ID', longDoiWork({ doi: longDoi('missing') }), /is not printed for a work/],
    ['no registry holds it, and the work has no other identifier', longDoiWork({ source: 'openalex', id: 'W4', pmid: undefined, doi: longDoi('missing') }), /was left out/],
    ['it is registered for another work', longDoiWork({ source: 'openalex', id: 'W5', pmid: undefined, authors: ['Okafor, C.'], names: [{ family: 'Okafor', given: 'C.' }], year: 2021, doi: longDoi('another') }), /registered for another work/],
  ];
  for (const [what, work, kind] of cases) {
    const [r] = await reconcileWithRegistry([work]);
    const warning = r!.warning ?? '';
    const doi = work.doi!;
    assert.equal(doi.length, 400);
    assert.match(warning, kind, `${what}: ${warning}`);
    assert.ok(warning.includes(`DOI ${doi.slice(0, 80)}\u2026`), `${what}: the first 80 characters, then an ellipsis\n${warning}`);
    assert.ok(!warning.includes(doi.slice(0, 81)), `${what}: nothing past the 80th character\n${warning}`);
    assert.ok(warning.length < 400, `${what}: ${warning.length} characters\n${warning}`);
  }
});

test('a DOI of 80 characters is named whole, one of 81 is cut, and the cut falls between characters, not inside one', async () => {
  const head = '10.0000/pensmith-long-edge-';
  const exact = head + 'y'.repeat(80 - head.length);
  const [whole] = await reconcileWithRegistry([longDoiWork({ doi: exact })]);
  assert.ok((whole!.warning ?? '').includes(`DOI ${exact} was not checked`), whole!.warning);
  const [cut] = await reconcileWithRegistry([longDoiWork({ doi: `${exact}y` })]);
  assert.ok((cut!.warning ?? '').includes(`DOI ${exact}\u2026 was not checked`), cut!.warning);

  // Mathematical letters are two UTF-16 units each: a cut at the 80th unit would leave half of one.
  const astral = '10.0000/a' + '\u{1D4B3}'.repeat(100);
  const [letters] = await reconcileWithRegistry([longDoiWork({ doi: astral })]);
  const warning = letters!.warning ?? '';
  assert.ok(warning.includes(`DOI ${[...astral].slice(0, 80).join('')}\u2026`), `the cut is after the 80th character, with no half of one\n${warning}`);
});

test('inside Claude Code, the research step names at most 80 characters of a DOI its search result carried, and nothing past them reaches the session', () => {
  // OpenAlex's recorded answer to the topic holds one work whose DOI is 400 characters long (cassettes/openalex/synthetic-research-long-doi.json).
  // No registry holds that DOI's record, so research asks and warns. The steps run as the skill runs them: the scope and the screening
  // are the worker's, the search is `run research`.
  const topic = 'registry doi length bound';
  const doi = longDoi('search');
  const root = started({ 'INTAKE.md': `# Intake\n\nTopic: ${topic}\nDiscipline: other\n`, 'config.toml': '[project]\ngoal = "draft"\n' });
  const played = playTier1(root, {
    model: (prompt, action) => (action.role === 'topic-disambiguator' ? scopesAnswer([{ label: 'long identifiers', queries: [topic] }]) : evaluationAnswer(requestOf(prompt))),
    until: (r) => existsSync(join(r, '.paper', 'LIBRARY.json')),
  });
  assert.equal(played.end, 'until');
  const search = played.steps.find((s) => s.action.type === 'run' && s.action.verb === 'research');
  assert.ok(search && 'cli' in search, 'the stream handed out the search');
  assert.equal(search.cli.status, 0, search.cli.stderr);
  assert.match(search.cli.stderr, /WARN — DOI 10\.0000\/pensmith-long-search-x+\u2026 was not checked against its registry/, search.cli.stderr);
  // What each step printed, and the action the stream handed out for it (`next --json`'s own output, which the skill reads too).
  const longest = (text: string): number => Math.max(0, ...(text.match(/x+/g) ?? []).map((run) => run.length));
  const bounded = longest([...doi].slice(0, 80).join(''));
  for (const [i, step] of played.steps.entries()) {
    const printed = stepStreams(step);
    const out = `${printed?.stdout ?? ''}${printed?.stderr ?? ''}${JSON.stringify(step.action)}`;
    assert.ok(longest(out) <= bounded, `step ${i + 1} (${step.action.type}) printed a longer stretch of the DOI than the 80 characters\n${out}`);
  }
});

test('a work kept for another identifier is kept under the one it has: the arXiv ID its own arXiv DOI spells is the DOI again, not an identifier', async () => {
  // An arXiv DOI no registry holds (cassettes/{crossref,datacite,doi-org}/synthetic-reconcile-arxiv-doi.json: each registry's 404, written to its shape).
  const doi = '10.48550/arxiv.2101.99999';
  const at = (over: Partial<SourceCandidate>): SourceCandidate => ({
    source: 'openalex', id: 'W3', title: 'A study of identifiers a registry does not hold.', authors: ['Roe, J.'], names: [{ family: 'Roe', given: 'J.' }],
    year: 2021, doi, retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: 'roe2021', raw: {}, ...over,
  });
  // Its arXiv ID is the DOI's own, so the work is kept for its ISBN, and the warning says so.
  const [byIsbn] = await reconcileWithRegistry([at({ arxiv: '2101.99999', isbn: '9780306406157' })]);
  assert.ok(byIsbn!.work, byIsbn!.warning);
  assert.equal(byIsbn!.work.doi, undefined, 'the DOI is kept only to find the work again');
  assert.deepEqual(byIsbn!.work.also_known_as, [`doi:${doi}`], 'under the DOI\'s own key, not the arXiv ID it spells');
  assert.match(byIsbn!.warning ?? '', /kept under its ISBN,/, byIsbn!.warning);
  assert.doesNotMatch(byIsbn!.warning ?? '', /arXiv ID/, byIsbn!.warning);
  // Another arXiv ID is an identifier, and so is a PubMed ID, which is named before it.
  const [byArxiv] = await reconcileWithRegistry([at({ arxiv: '1706.03762', isbn: '9780306406157' })]);
  assert.match(byArxiv!.warning ?? '', /kept under its arXiv ID,/, byArxiv!.warning);
  const [byPubmed] = await reconcileWithRegistry([at({ pmid: '12345', arxiv: '1706.03762', isbn: '9780306406157' })]);
  assert.match(byPubmed!.warning ?? '', /kept under its PubMed ID,/, byPubmed!.warning);
  // With the arXiv DOI's own ID and nothing else the work is left out, as before.
  const [none] = await reconcileWithRegistry([at({ arxiv: '2101.99999' })]);
  assert.equal(none!.work, null);
  assert.match(none!.warning ?? '', /left out/, none!.warning);
});

test('a work whose reconcile throws stops the lookups: when every worker has thrown, no other work of the list is asked about', async () => {
  const started = new Set<number>();
  const at = (i: number, poisoned: boolean): SourceCandidate => {
    const w = {
      source: 'openalex', id: `W${i}`, title: `A study of lookups, ${i}.`, authors: ['Roe, J.'], names: [{ family: 'Roe', given: 'J.' }],
      year: 2025, retracted: false, last_verified: '2026-12-21T00:00:00.000Z', citekey: `roe2025${i}`, raw: {},
      // A merged_from that is no list: reconcile throws when it reads it.
      ...(poisoned ? { merged_from: {} } : {}),
    } as unknown as SourceCandidate;
    // The DOI is the first thing reconcile reads of a work, so a work whose DOI was read is a work it started on.
    Object.defineProperty(w, 'doi', { enumerable: true, get: () => { started.add(i); return `10.0000/pensmith-pool-${i}`; } });
    return w;
  };
  // Four workers read the first four works, and each throws on its own: they are all gone, with seven works left.
  const works = Array.from({ length: 11 }, (_, i) => at(i, i < 4));
  await assert.rejects(reconcileWithRegistry(works), TypeError);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual([...started].sort((a, b) => a - b), [0, 1, 2, 3], 'the seven works after the four that threw are never asked about');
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
  // The DOI's registry answered (a request no cassette holds reads as no answer, and the work is kept with this warning).
  assert.doesNotMatch(r.out, /was not checked against/, r.out);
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
