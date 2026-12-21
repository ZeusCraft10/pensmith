// tests/research-library-merge.test.ts — research merges into the library.
//
// research wrote LIBRARY.json and CITATIONS.bib afresh on every run, giving
// each citekey to whichever same-author-same-year work the sources returned
// first. A second run whose results came back in another order gave `wu2017`
// to a different paper, so a draft's [@wu2017] silently named another work
// (and Pass 1, comparing the entry with its own DOI, still said OK); and a
// source added with `pensmith add` between runs was deleted. Every case runs
// the real CLI on recorded registry answers (synthetic works under the
// 10.0000 test prefix, tests/fixtures/cassettes/crossref/synthetic-research-rerun.json),
// with no model: the topic is the search query.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './lib/export-fixture.js';
import { crossrefWorks } from './lib/crossref-cassette.js';
import { parseBibForPass1 } from '../bin/lib/verify/pass1.js';
import { emptyLibrary, groupCandidates, importBibliography, mergeCandidates } from '../bin/lib/library.js';
import { candidateFromArxiv } from '../bin/lib/sources/arxiv.js';
import { candidateFromCrossref } from '../bin/lib/sources/crossref.js';
import * as openalex from '../bin/lib/sources/openalex.js';
import * as pubmed from '../bin/lib/sources/pubmed.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';

/** Run research with no model for the rest of test `t`: the source evaluator, a model call, then keeps every candidate. */
function withoutModel(t: TestContext): void {
  const saved = process.env['PENSMITH_NO_LLM'];
  process.env['PENSMITH_NO_LLM'] = '1';
  t.after(() => {
    if (saved === undefined) delete process.env['PENSMITH_NO_LLM'];
    else process.env['PENSMITH_NO_LLM'] = saved;
  });
}

function project(topic: string, discipline = 'other'): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-research-merge-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeIntake(root, topic, discipline);
  return root;
}

function writeIntake(root: string, topic: string, discipline = 'other'): void {
  writeFileSync(join(root, '.paper', 'INTAKE.md'), `# Intake\n\nTopic: ${topic}\nDiscipline: ${discipline}\n`);
}

/** The DOI each citekey of CITATIONS.bib names. */
async function keysToDois(root: string): Promise<Record<string, string>> {
  const bib = await parseBibForPass1(readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8'));
  return Object.fromEntries([...bib.entries].map(([k, e]) => [k, String(e.DOI ?? '').toLowerCase()]));
}

test('a second research run keeps every citekey on the work it named, and keeps a source added by hand', async () => {
  const root = project('citekey stability first run');
  const first = cli(root, ['research', '--yolo']);
  assert.equal(first.status, 0, first.out);
  const before = await keysToDois(root);
  assert.equal(before['wu2017'], '10.0000/rerun-a', JSON.stringify(before));

  const added = cli(root, ['add', '10.1109/MCSE.2011.37', '--yolo']);
  assert.equal(added.status, 0, added.out);

  // The second run's results come back in another order: work B first, then A.
  writeIntake(root, 'citekey stability second run');
  const second = cli(root, ['research', '--yolo']);
  assert.equal(second.status, 0, second.out);
  const after = await keysToDois(root);

  for (const [key, doi] of Object.entries(before)) {
    assert.equal(after[key], doi, `[@${key}] must still name ${doi}; the bibliography now maps it to ${after[key]}`);
  }
  assert.equal(after['wu2017a'], '10.0000/rerun-b', 'the new work gets a key no work has had');
  assert.ok(Object.values(after).includes('10.1109/mcse.2011.37'), 'the source added with `pensmith add` is still in the bibliography');

  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { $schemaVersion: number; entries: Array<{ id: string; DOI?: string }> };
  assert.equal(lib.$schemaVersion, 2);
  assert.deepEqual(
    lib.entries.map((e) => `${e.id}=${e.DOI}`).sort(),
    Object.entries(after).map(([k, d]) => `${k}=${d}`).sort(),
    'LIBRARY.json and CITATIONS.bib hold the same works under the same keys',
  );
  assert.match(second.out, /1 new, 1 already in the library/, second.out);
});

test('research marks a work its own record shows as retracted before it reaches the bibliography', async () => {
  const root = project('citekey stability first run');
  const r = cli(root, ['research', '--yolo']);
  assert.equal(r.status, 0, r.out);
  const bib = await parseBibForPass1(readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8'));
  const retracted = [...bib.entries].filter(([, e]) => e.note === 'RETRACTED').map(([, e]) => String(e.DOI));
  assert.deepEqual(retracted, ['10.0000/rerun-c']);
});

test('the discipline\'s source preference decides whose record of a work the library keeps', () => {
  // OpenAlex and arXiv both return "A Note on Visible Islands" for this search
  // (recorded: tests/fixtures/cassettes/{openalex,arxiv}/journey-visible-islands.json).
  // computer-science prefers arXiv to OpenAlex; other prefers OpenAlex and lists no arXiv.
  const keptFrom = (discipline: string): string[] => {
    const root = project('visible islands point sets', discipline);
    const r = cli(root, ['research', '--yolo']);
    assert.equal(r.status, 0, r.out);
    const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as {
      entries: Array<{ id: string; title: string; custom: { provenance: Array<{ source: string }> } }>;
    };
    const item = lib.entries.find((e) => /visible islands/i.test(e.title));
    assert.ok(item, JSON.stringify(lib.entries.map((e) => e.id)));
    return item.custom.provenance.map((p) => p.source);
  };
  assert.deepEqual(keptFrom('computer-science'), ['arxiv', 'openalex']);
  assert.deepEqual(keptFrom('other'), ['openalex', 'arxiv']);
});

test('a retraction only one source\'s record shows survives the merge of a work\'s records', async (t) => {
  // OpenAlex's record (preferred under `other`) says nothing; PubMed's lists
  // the article as a Retracted Publication.
  const { runResearchOrchestrator } = await import('../bin/lib/research-orchestrator.js');
  withoutModel(t);
  const base = { title: 'A Retracted Study', authors: ['Roe, Jane'], year: 2019, doi: '10.0000/merged-retraction', retracted: false, last_verified: '2026-11-25T00:00:00.000Z', citekey: 'roe2019' };
  const works = await runResearchOrchestrator(['merged retraction'], {
    discipline: 'other',
    __adapterRegistry: {
      openalex: { search: async () => [{ ...base, source: 'openalex' as const, id: 'https://openalex.org/W1', raw: { is_retracted: false } }] },
      pubmed: { search: async () => [{ ...base, source: 'pubmed' as const, id: '31000002', pmid: '31000002', raw: { uid: '31000002', pubtype: ['Journal Article', 'Retracted Publication'] } }] },
    },
  });
  assert.equal(works.length, 1, 'one work');
  assert.equal(works[0]!.source, 'openalex', 'its metadata from the preferred source');
  assert.equal(works[0]!.retracted, true, 'retracted, as PubMed\'s record says');
});

test('research leaves out a chapter whose only identifier is its book\'s ISBN, and says the ISBN is the book\'s', async (t) => {
  const { runResearchOrchestrator } = await import('../bin/lib/research-orchestrator.js');
  withoutModel(t);
  const writes: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    writes.push(String(chunk));
    return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stderr.write;
  t.after(() => {
    process.stderr.write = write;
  });
  const chapter = (title: string, citekey: string) => ({
    source: 'zotero-mcp' as const, id: citekey, title, authors: ['Roe, Jane'], year: 2015, isbn: '9783319245737', csl_type: 'chapter',
    retracted: false, last_verified: '2026-11-25T00:00:00.000Z', citekey, raw: {},
  });
  const works = await runResearchOrchestrator(['chapters'], {
    discipline: 'other',
    __adapterRegistry: { 'zotero-mcp': { search: async () => [chapter('One Chapter', 'roe2015'), chapter('Another Chapter', 'roe2015a')] } },
  });
  assert.equal(works.length, 0, 'neither chapter can be verified, and they are not one work');
  assert.match(writes.join(''), /2 candidate\(s\) had no DOI, arXiv ID, PubMed ID or ISBN of their own \(a chapter's ISBN is its book's\)/);
});

// ---------------------------------------------------------------------------
// The DOI an arXiv submitter types is a claim, not an identifier of the
// preprint. Another work's DOI typed there must not merge the preprint into
// that work, copy its abstract in, or stop the real DOI being added.
// ---------------------------------------------------------------------------

const AT = '2026-12-19T00:00:00.000Z';

/** Crossref's recorded answer for "Deep learning" (LeCun, Bengio and Hinton; 10.1038/nature14539). */
function deepLearning(): SourceCandidate {
  const c = candidateFromCrossref(crossrefWorks('consortium-names')[0]!);
  assert.equal(c?.doi, '10.1038/nature14539');
  return c!;
}

/** OpenAlex's record of the same DOI, under a title of its own and an author (Jane Roe) the Crossref record does not have. */
const roeRecord = (): SourceCandidate => ({
  source: 'openalex', id: 'https://openalex.org/W1', doi: '10.1038/nature14539', title: 'A field changes: deep learning', authors: ['Roe, Jane'],
  names: [{ family: 'Roe', given: 'Jane' }], year: 2015, retracted: false, last_verified: AT, citekey: 'roe2015', raw: {},
});

const SUMMARY = 'We prove that deep learning cannot generalise beyond its training set.';
function arxivWork(title: string, authors: string[], doi = '10.1038/nature14539'): SourceCandidate {
  const c = candidateFromArxiv({ id: 'http://arxiv.org/abs/2412.99999v1', title, published: '2024-12-20T10:00:00Z', updated: undefined, authors, doi, summary: SUMMARY });
  assert.deepEqual(c?.also_known_as, [`doi:${doi}`], 'the submitter\'s DOI is only kept to find the work again');
  return c!;
}

test('an arXiv record whose submitter typed another work\'s DOI stays its own work, and gives that work nothing', () => {
  const crossref = deepLearning();
  const preprint = arxivWork('Why deep networks cannot generalise', ['Ample Writer']);
  for (const order of [[preprint, crossref], [crossref, preprint]]) {
    assert.equal(groupCandidates(order).works.length, 2, 'two works, whichever answered first');
    const lib = emptyLibrary();
    const r = mergeCandidates(lib, order, AT);
    assert.deepEqual(r.works.map((w) => w.status), ['added', 'added']);
    const real = lib.entries.find((e) => e.DOI === '10.1038/nature14539')!;
    assert.equal(real.abstract, undefined, 'the arXiv abstract is not copied into the DOI\'s entry');
    assert.deepEqual(real.custom.provenance.map((p) => p.source), ['crossref']);
  }
});

test('with the arXiv work held, the real DOI can still be added, and the other way round', () => {
  const crossref = deepLearning();
  const preprint = arxivWork('Why deep networks cannot generalise', ['Ample Writer']);
  const first = emptyLibrary();
  mergeCandidates(first, [preprint], AT);
  const added = mergeCandidates(first, [crossref], AT);
  assert.deepEqual(added.works.map((w) => w.status), ['added'], 'not "existing as" the preprint');
  assert.equal(first.entries.length, 2);
  assert.equal(first.entries.find((e) => e.DOI === '10.1038/nature14539')!.abstract, undefined);

  const second = emptyLibrary();
  mergeCandidates(second, [crossref], AT);
  assert.deepEqual(mergeCandidates(second, [preprint], AT).works.map((w) => w.status), ['added']);
  assert.equal(second.entries.length, 2);
  assert.equal(second.entries.find((e) => e.DOI === '10.1038/nature14539')!.abstract, undefined);
});

test('through the real CLI: an arXiv paper that names another work\'s DOI does not stop that DOI being added', () => {
  const root = project('declared doi');
  const first = cli(root, ['add', '2412.99999']);
  assert.equal(first.status, 0, first.out);
  assert.match(first.out, /added \w+\./, first.out);
  const second = cli(root, ['add', '10.1038/nature14539']);
  assert.equal(second.status, 0, second.out);
  assert.match(second.out, /added lecun2015\./, second.out);
  assert.doesNotMatch(second.out, /already in the library/);
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string; DOI?: string; abstract?: string }> };
  assert.equal(lib.entries.length, 2);
  assert.equal(lib.entries.find((e) => e.DOI === '10.1038/nature14539')?.abstract, undefined);
});

test('control: an arXiv record whose typed DOI is the same work is still one work, and with the same title its abstract is kept', () => {
  const crossref = deepLearning();
  // One work either way: the whole titles agree, or the records share an author. A shared author
  // alone joins them but is not proof enough that the abstract is this work's.
  const cases: Array<[SourceCandidate, string | undefined]> = [
    [arxivWork('Deep learning', ['Yann LeCun']), SUMMARY],
    [arxivWork('Deep learning: a preprint', ['Yoshua Bengio', 'Someone Else']), undefined],
  ];
  for (const [preprint, abstract] of cases) {
    assert.equal(groupCandidates([preprint, crossref]).works.length, 1, preprint.title);
    const lib = emptyLibrary();
    assert.deepEqual(mergeCandidates(lib, [preprint, crossref], AT).works.map((w) => w.status), ['added']);
    assert.equal(lib.entries.length, 1);
    assert.equal(lib.entries[0]!.abstract, abstract, preprint.title);
    // Found again from either side.
    assert.deepEqual(mergeCandidates(lib, [crossref], AT).works.map((w) => w.status), ['existing']);
    assert.deepEqual(mergeCandidates(lib, [preprint], AT).works.map((w) => w.status), ['existing']);
  }
});

test('control: two records that both own the DOI are one work, and the second one\'s abstract is kept whatever its title', () => {
  const crossref = deepLearning();
  const alex: SourceCandidate = {
    source: 'openalex', id: 'https://openalex.org/W1', doi: '10.1038/nature14539', title: 'Deep learning: how a field changed', authors: ['LeCun, Yann'],
    names: [{ family: 'LeCun', given: 'Yann' }], year: 2015, abstract: 'Deep learning allows models to learn representations.', oa_pdf_url: 'https://example.org/dl.pdf',
    retracted: false, last_verified: AT, citekey: 'lecun2015a', raw: {},
  };
  assert.equal(groupCandidates([crossref, alex]).works.length, 1);
  const lib = emptyLibrary();
  mergeCandidates(lib, [crossref, alex], AT);
  assert.equal(lib.entries[0]!.abstract, alex.abstract);
  assert.equal(lib.entries[0]!.custom.oa_pdf_url, alex.oa_pdf_url);
});

test('a .bib entry for the DOI an arXiv submitter typed for another work is added, and for the same work is found', async () => {
  const entry = '@article{lecun2015, title={Deep learning}, author={LeCun, Yann and Bengio, Yoshua and Hinton, Geoffrey}, journal={Nature}, year={2015}, doi={10.1038/nature14539}}\n';
  const other = emptyLibrary();
  mergeCandidates(other, [arxivWork('Why deep networks cannot generalise', ['Ample Writer'])], AT);
  const added = await importBibliography(other, entry, AT, 'refs.bib');
  assert.deepEqual(added.works.map((w) => [w.citekey, w.status]), [['lecun2015', 'added']], 'not "existing as" the preprint');
  assert.equal(other.entries.length, 2);

  const same = emptyLibrary();
  mergeCandidates(same, [arxivWork('Deep learning', ['Yann LeCun'])], AT);
  const found = await importBibliography(same, entry, AT, 'refs.bib');
  assert.deepEqual(found.works.map((w) => w.status), ['existing']);
  assert.equal(same.entries.length, 1);
});

test('a record tied to a work only through another record\'s title gives the work no abstract', () => {
  // The OpenAlex record shares the DOI with Crossref's, which joins them; the
  // preprint names that DOI and agrees with OpenAlex's title and authors, not
  // with Crossref's, so it is in the group but is not the preferred record's work.
  const crossref = deepLearning();
  const alex = roeRecord();
  const preprint = arxivWork('A field changes: deep learning', ['Jane Roe']);
  const { works } = groupCandidates([crossref, alex, preprint]);
  assert.equal(works.length, 1, 'one group');
  assert.equal(works[0]!.source, 'crossref');
  assert.equal(works[0]!.abstract, undefined, 'the preprint\'s abstract is not the DOI\'s');
  const lib = emptyLibrary();
  mergeCandidates(lib, [crossref, alex, preprint], AT);
  assert.equal(lib.entries.length, 1);
  assert.equal(lib.entries[0]!.abstract, undefined);
});

test('a held work takes no abstract from a merged record that is not its own work, however the sources answer', () => {
  // The held preprint and OpenAlex's record agree; Crossref's record, which
  // shares the DOI with OpenAlex's, agrees with neither, and has an abstract.
  const crossref: SourceCandidate = { ...deepLearning(), abstract: 'The abstract Crossref holds.' };
  const alex = roeRecord();
  const preprint = arxivWork('A field changes: deep learning', ['Jane Roe']);
  delete preprint.abstract;
  for (const order of [[crossref, alex], [alex, crossref]]) {
    const lib = emptyLibrary();
    mergeCandidates(lib, [preprint], AT);
    const r = mergeCandidates(lib, order, AT);
    assert.deepEqual(r.works.map((w) => w.status), ['existing']);
    assert.equal(lib.entries.length, 1);
    assert.equal(lib.entries[0]!.abstract, undefined);
  }
});

// ---------------------------------------------------------------------------
// A DOI typed on an arXiv record joins it to a work that shares one author with
// it (a common surname is enough), so the join is weaker than a title that
// agrees. The abstract and the open-access link are the preprint's own: they
// go into the work only when the whole titles agree or both records own the DOI.
// ---------------------------------------------------------------------------

test('a record joined to a work only through a shared surname gives it no abstract and no open-access link', () => {
  const crossref: SourceCandidate = {
    source: 'crossref', id: '10.1000/xyz', doi: '10.1000/xyz', title: 'Deep learning', authors: ['Wang, Li'], names: [{ family: 'Wang', given: 'Li' }],
    year: 2015, retracted: false, last_verified: AT, citekey: 'wang2015', raw: {},
  };
  const preprint: SourceCandidate = { ...arxivWork('An unrelated study of graphs', ['Hao Wang'], '10.1000/xyz'), oa_pdf_url: 'https://arxiv.org/pdf/2412.99999' };
  for (const order of [[preprint, crossref], [crossref, preprint]]) {
    for (const g of groupCandidates(order).works) {
      assert.equal(g.abstract, g.source === 'arxiv' ? SUMMARY : undefined, `${g.source}'s abstract stays with ${g.source}`);
      assert.equal(g.oa_pdf_url, g.source === 'arxiv' ? preprint.oa_pdf_url : undefined);
    }
    const lib = emptyLibrary();
    mergeCandidates(lib, order, AT);
    for (const item of lib.entries.filter((e) => e.DOI === '10.1000/xyz')) {
      assert.equal(item.abstract, undefined, 'the DOI\'s entry takes no abstract from the preprint');
      assert.equal(item.custom.oa_pdf_url, undefined, 'and no open-access link');
    }
  }
  // With the DOI's work held, the preprint merged in later gives it nothing either.
  const held = emptyLibrary();
  mergeCandidates(held, [crossref], AT);
  mergeCandidates(held, [preprint], AT);
  for (const item of held.entries.filter((e) => e.DOI === '10.1000/xyz')) {
    assert.equal(item.abstract, undefined);
    assert.equal(item.custom.oa_pdf_url, undefined);
  }
});

test('an author is the same author whether a record keeps the particle in the family or beside it', () => {
  // A published article and its retitled preprint, tied by the DOI the submitter typed and by
  // nothing but the author, whose "van der" one record writes in the family and the other beside it.
  const published: SourceCandidate = {
    source: 'crossref', id: '10.1000/berg', doi: '10.1000/berg', title: 'Tidal flow in the lower estuary', authors: ['van der Berg, Hans'],
    names: [{ family: 'van der Berg', given: 'Hans' }], year: 2019, retracted: false, last_verified: AT, citekey: 'berg2019', raw: {},
  };
  const preprint: SourceCandidate = {
    source: 'arxiv', id: 'http://arxiv.org/abs/2001.00001', arxiv: '2001.00001', title: 'Estuary tides, a first look', authors: ['Berg, Hans van der'],
    names: [{ family: 'Berg', given: 'Hans', 'non-dropping-particle': 'van der' }], year: 2019, also_known_as: ['doi:10.1000/berg'],
    retracted: false, last_verified: AT, citekey: 'berg2019a', raw: {},
  };
  for (const order of [[published, preprint], [preprint, published]]) {
    assert.equal(groupCandidates(order).works.length, 1, 'one work, whichever answered first');
    const lib = emptyLibrary();
    mergeCandidates(lib, [order[0]!], AT);
    assert.deepEqual(mergeCandidates(lib, [order[1]!], AT).works.map((w) => w.status), ['existing'], 'found again from the library');
    assert.equal(lib.entries.length, 1);
  }
  // A record that gives only the bare family is still the same author as one that keeps the particle beside it.
  const bare: SourceCandidate = { ...published, names: [{ family: 'Berg', given: 'Hans' }], authors: ['Berg, Hans'] };
  assert.equal(groupCandidates([bare, preprint]).works.length, 1);
  // A different author with a similar family is still another author.
  const other: SourceCandidate = { ...preprint, names: [{ family: 'Bergman', given: 'Hans' }], authors: ['Bergman, Hans'] };
  assert.equal(groupCandidates([published, other]).works.length, 2);
});

// ---------------------------------------------------------------------------
// Pass 1 compares an entry with the record the DOI's registry holds. When the
// sources' answers for one DOI are merged, the preferred source's text of the
// work used to stand whole, so a work OpenAlex or PubMed was preferred for
// was stored with that source's title and journal spelling and called
// MIS-CITED. The registry's own record is the work's text when the preferred
// record prints the same DOI; everything only the source knows stays.
// (tests/fixtures/cassettes/{crossref,openalex,pubmed}/reconcile-*.json)
// ---------------------------------------------------------------------------

const NEUMARK_DOI = '10.1177/001979399204600105';
const KING_DOI = '10.1177/10783903261498826';

test('a work whose preferred record is OpenAlex\'s is stored with the registry\'s title, people and journal, whichever answered first', async () => {
  const crossref = candidateFromCrossref(crossrefWorks('reconcile-works').find((w) => w.DOI === NEUMARK_DOI)!)!;
  const alex = await openalex.fetchById(`doi:${NEUMARK_DOI}`);
  assert.ok(alex);
  assert.equal(alex.container_title, 'Industrial and Labor Relations Review', 'OpenAlex\'s own spelling');
  for (const order of [[alex, crossref], [crossref, alex]]) {
    const { works } = groupCandidates(order, ['openalex', 'crossref']);
    assert.equal(works.length, 1);
    const w = works[0]!;
    assert.equal(w.source, 'openalex', 'the preferred source still names the work');
    assert.equal(w.id, alex.id);
    assert.equal(w.doi, NEUMARK_DOI);
    assert.equal(w.title, crossref.title);
    assert.deepEqual(w.authors, crossref.authors);
    assert.equal(w.year, crossref.year);
    assert.equal(w.container_title, 'ILR Review');
    assert.deepEqual(w.merged_from?.map((m) => m.source), ['crossref'], 'the registry\'s record is named as merged in');
  }
});

test('the registry\'s text replaces the source\'s, and what only the source knows stays: identifiers, abstract and open-access link', async () => {
  const crossref = candidateFromCrossref(crossrefWorks('reconcile-works').find((w) => w.DOI === KING_DOI)!)!;
  const record = await pubmed.fetchById('43155415');
  assert.ok(record);
  assert.equal(record.doi, KING_DOI);
  const held: SourceCandidate = { ...record, abstract: 'An abstract only PubMed holds.', oa_pdf_url: 'https://example.org/king.pdf' };
  for (const order of [[held, crossref], [crossref, held]]) {
    const w = groupCandidates(order, ['pubmed', 'crossref']).works[0]!;
    assert.equal(w.source, 'pubmed');
    assert.equal(w.title, crossref.title, 'Crossref\'s title, without PubMed\'s "[Formula: see text]"');
    assert.equal(w.pmid, '43155415');
    assert.equal(w.doi, KING_DOI);
    assert.equal(w.abstract, 'An abstract only PubMed holds.');
    assert.equal(w.oa_pdf_url, 'https://example.org/king.pdf');
    const lib = emptyLibrary();
    mergeCandidates(lib, order, AT, { preference: ['pubmed', 'crossref'] });
    assert.equal(lib.entries.length, 1);
    assert.equal(lib.entries[0]!.title, crossref.title);
    assert.equal(lib.entries[0]!.abstract, 'An abstract only PubMed holds.');
  }
});

/** A candidate a test builds by hand (the fields it is about are the ones it sets). */
function handBuilt(over: Partial<SourceCandidate> & Pick<SourceCandidate, 'source' | 'id' | 'title'>): SourceCandidate {
  return {
    doi: NEUMARK_DOI, authors: ['Neumark, David'], names: [{ family: 'Neumark', given: 'David' }], year: 1992,
    retracted: false, last_verified: AT, citekey: 'neumark1992', raw: {}, ...over,
  };
}

test('a registry\'s record of the work is the one that prints its DOI, whatever its id is', () => {
  // A record whose source is a DOI registry and that prints the preferred record's DOI is that registry's record of the work,
  // however it names itself (an imported or edited record can carry a handle for an id, not the DOI).
  const alex = handBuilt({ source: 'openalex', id: 'https://openalex.org/W9', title: 'Title as OpenAlex spells it', container_title: 'Journal as OpenAlex spells it' });
  const registry = handBuilt({ source: 'crossref', id: 'cr-1', title: 'Title as the registry has it' });
  for (const order of [[alex, registry], [registry, alex]]) {
    const w = groupCandidates(order, ['openalex', 'crossref']).works[0]!;
    assert.equal(w.source, 'openalex', 'the preferred source still names the work');
    assert.equal(w.title, 'Title as the registry has it');
    assert.equal(w.container_title, undefined, 'the registry gives no journal, and a journal is the registry\'s as a set');
  }
});

test('a preferred record that is a registry\'s own is not replaced by another registry\'s record of the same DOI', () => {
  const crossref = handBuilt({ source: 'crossref', id: 'cr-1', title: 'Title as Crossref has it' });
  const datacite = handBuilt({ source: 'datacite', id: NEUMARK_DOI, title: 'Title as DataCite has it' });
  for (const order of [[crossref, datacite], [datacite, crossref]]) {
    const w = groupCandidates(order, ['crossref', 'datacite']).works[0]!;
    assert.equal(w.source, 'crossref');
    assert.equal(w.title, 'Title as Crossref has it');
  }
});

test('control: an arXiv record that only names the journal\'s DOI keeps its own title, and prints no DOI of the journal\'s', () => {
  // The preprint is the preferred record and prints no DOI (the submitter's is a claim): the
  // registry's record is the journal version's, not the preprint's, and does not replace it.
  const crossref = deepLearning();
  const preprint = arxivWork('Deep learning: a preprint', ['Yann LeCun']);
  for (const order of [[preprint, crossref], [crossref, preprint]]) {
    const w = groupCandidates(order, ['arxiv', 'crossref']).works[0]!;
    assert.equal(w.source, 'arxiv');
    assert.equal(w.title, 'Deep learning: a preprint');
    assert.equal(w.doi, undefined);
    assert.deepEqual(w.authors, preprint.authors);
  }
});
