// tests/sources/retraction-cache.test.ts — an answer that carries a work's
// retraction status is not kept for a week.
//
// A work retracted this week must not pass because a registry's earlier answer
// is still in the cache. Crossref and OpenAlex answers were already kept for
// one day; the lookups of PubMed, DataCite and doi.org, whose records feed the
// same retraction reader, kept the week every other registry answer gets. An
// arXiv answer carries no retraction status, so it keeps its week.
//
// Each case asks, ages every cached answer, changes what the registry says, and
// asks again, against an undici MockAgent on a fresh cache folder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { _resetBucketsForTest, withFreshRetractionStatus } from '../../bin/lib/http.js';
import { lookupArxiv } from '../../bin/lib/sources/arxiv.js';
import { lookupDoi as crossrefLookup } from '../../bin/lib/sources/crossref.js';
import { lookupRetraction } from '../../bin/lib/sources/openalex.js';
import { lookupDoi as dataciteLookup } from '../../bin/lib/sources/datacite.js';
import { lookupDoi as doiOrgLookup } from '../../bin/lib/sources/doi-content.js';
import { lookupPmid } from '../../bin/lib/sources/pubmed.js';
import type { Lookup } from '../../bin/lib/sources/work-record.js';
import { describeSignal, recordRetraction } from '../../bin/lib/verify/retraction.js';
import { ageHttpCache, BEFORE_THIS_RUN_MS, DAY_MS } from '../lib/http-cache-age.js';
import { ATOM_HEADERS, JSON_HEADERS, useMockRegistries } from '../lib/mock-registries.js';

const agent = useMockRegistries('pensmith-retraction-cache-');

function found(r: Lookup): Extract<Lookup, { kind: 'found' }> {
  assert.equal(r.kind, 'found', JSON.stringify(r));
  return r as Extract<Lookup, { kind: 'found' }>;
}

const signals = (r: Lookup): string[] => recordRetraction(found(r).record).map(describeSignal);

// ---- PubMed ----

const PMID = '9500320';
const WAKEFIELD = 'Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children.';

const esummary = (pubtype: string[]): string => JSON.stringify({
  header: { type: 'esummary', version: '0.3' },
  result: {
    uids: [PMID],
    [PMID]: {
      uid: PMID, title: WAKEFIELD, pubdate: '1998 Feb 28', fulljournalname: 'Lancet', source: 'Lancet',
      authors: [{ name: 'Wakefield AJ', authtype: 'Author' }], pubtype,
      articleids: [{ idtype: 'doi', value: '10.1016/s0140-6736(97)11096-0' }],
    },
  },
});

/** PubMed answers the PMID with `state.pubtype`, which a test may change, and counts its requests. */
function pubmedHolds(state: { pubtype: string[]; asked: number }): void {
  agent().get('https://eutils.ncbi.nlm.nih.gov')
    .intercept({ path: (p) => p.startsWith('/entrez/eutils/esummary.fcgi?') && p.includes(`id=${PMID}&`), method: 'GET' })
    .reply(() => {
      state.asked += 1;
      return { statusCode: 200, data: esummary(state.pubtype), responseOptions: { headers: JSON_HEADERS } };
    })
    .persist();
}

test('PubMed: a work retracted since the answer was cached, two days ago, is RETRACTED when PubMed is asked again', async () => {
  const state = { pubtype: ['Journal Article'], asked: 0 };
  pubmedHolds(state);
  assert.deepEqual(signals(await lookupPmid(PMID)), [], 'not retracted yet');
  assert.equal(state.asked, 1);

  assert.ok((await ageHttpCache(2 * DAY_MS)) > 0, 'PubMed\'s answer was cached');
  state.pubtype = ['Journal Article', 'Retracted Publication'];
  _resetBucketsForTest();
  assert.deepEqual(signals(await lookupPmid(PMID)), ['a Retracted Publication (per PubMed)']);
  assert.equal(state.asked, 2, 'PubMed was asked again');
});

test('PubMed: an answer an hour old is still served, so one verify run asks once', async () => {
  const state = { pubtype: ['Journal Article'], asked: 0 };
  pubmedHolds(state);
  await lookupPmid(PMID);
  await ageHttpCache(3_600_000);
  await lookupPmid(PMID);
  assert.equal(state.asked, 1);
});

// ---- DataCite and doi.org ----

const DATACITE_DOI = '10.5281/zenodo.4321';

test('DataCite: a record relabelled "RETRACTED:" since the answer was cached, two days ago, is read when DataCite is asked again', async () => {
  const state = { title: 'Survey of Estuary Sediments', asked: 0 };
  agent().get('https://api.datacite.org')
    .intercept({ path: (p) => p.startsWith(`/dois/${encodeURIComponent(DATACITE_DOI)}`), method: 'GET' })
    .reply(() => {
      state.asked += 1;
      return {
        statusCode: 200,
        data: JSON.stringify({ data: { id: DATACITE_DOI, type: 'dois', attributes: {
          doi: DATACITE_DOI, titles: [{ title: state.title }], publicationYear: 2021,
          creators: [{ name: 'Roe, Jane', givenName: 'Jane', familyName: 'Roe', nameType: 'Personal' }],
          types: { resourceTypeGeneral: 'Dataset' },
        } } }),
        responseOptions: { headers: { 'content-type': 'application/vnd.api+json' } },
      };
    })
    .persist();
  assert.deepEqual(signals(await dataciteLookup(DATACITE_DOI)), []);

  await ageHttpCache(2 * DAY_MS);
  state.title = 'RETRACTED: Survey of Estuary Sediments';
  _resetBucketsForTest();
  const [signal] = signals(await dataciteLookup(DATACITE_DOI));
  assert.match(signal ?? '', /^titled "RETRACTED: Survey of Estuary Sediments" \(per DataCite\)$/);
  assert.equal(state.asked, 2);
});

const DOI_ORG_DOI = '10.5555/csl.1';

test('doi.org: a record relabelled "RETRACTED:" since the answer was cached, two days ago, is read when doi.org is asked again', async () => {
  const state = { title: 'Tides and Sediment', asked: 0 };
  agent().get('https://doi.org')
    .intercept({ path: `/${DOI_ORG_DOI}`, method: 'GET' })
    .reply(() => {
      state.asked += 1;
      return {
        statusCode: 200,
        data: JSON.stringify({
          DOI: DOI_ORG_DOI, type: 'article-journal', title: state.title, 'container-title': 'Journal of Fixtures',
          author: [{ family: 'Roe', given: 'Jane' }], issued: { 'date-parts': [[2020]] },
        }),
        responseOptions: { headers: { 'content-type': 'application/vnd.citationstyles.csl+json' } },
      };
    })
    .persist();
  assert.deepEqual(signals(await doiOrgLookup(DOI_ORG_DOI)), []);

  await ageHttpCache(2 * DAY_MS);
  state.title = 'RETRACTED: Tides and Sediment';
  _resetBucketsForTest();
  const [signal] = signals(await doiOrgLookup(DOI_ORG_DOI));
  assert.match(signal ?? '', /^titled "RETRACTED: Tides and Sediment" \(per doi\.org\)$/);
  assert.equal(state.asked, 2);
});

// ---- arXiv: no retraction status, so the week stays ----

/** An arXiv feed holding the one preprint `id`. */
const ARXIV_FEED = (id: string): string =>
  '<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">\n' +
  `  <entry>\n    <id>http://arxiv.org/abs/${id}v2</id>\n    <title>Tidal Heating in Icy Moons</title>\n` +
  '    <published>2018-11-02T10:00:00Z</published>\n    <updated>2019-01-20T10:00:00Z</updated>\n' +
  '    <author>\n      <name>Jane Roe</name>\n    </author>\n  </entry>\n</feed>\n';

test('arXiv: an answer two days old is still served, since an arXiv record carries no retraction status', async () => {
  const id = '1811.00001';
  let asked = 0;
  agent().get('https://export.arxiv.org')
    .intercept({ path: (p) => p === `/api/query?id_list=${encodeURIComponent(id)}`, method: 'GET' })
    .reply(() => {
      asked += 1;
      return { statusCode: 200, data: ARXIV_FEED(id), responseOptions: { headers: ATOM_HEADERS } };
    })
    .persist();
  found(await lookupArxiv(id));
  await ageHttpCache(2 * DAY_MS);
  found(await lookupArxiv(id));
  assert.equal(asked, 1);
});

// ---- the check before an export reads status fresh ----

const CROSSREF_DOI = '10.5555/crossref.scope';

/** Crossref answers the DOI with `state.updatedBy` as the work's notices, or with `state.status` when that is set, which a test may change, and counts its requests. */
function crossrefHolds(state: { updatedBy: Array<Record<string, unknown>>; asked: number; status?: number | undefined }): void {
  agent().get('https://api.crossref.org')
    .intercept({ path: (p) => p.startsWith(`/works/${encodeURIComponent(CROSSREF_DOI)}`), method: 'GET' })
    .reply(() => {
      state.asked += 1;
      if (state.status !== undefined) return { statusCode: state.status, data: '', responseOptions: { headers: { 'content-type': 'text/plain' } } };
      return {
        statusCode: 200,
        data: JSON.stringify({ status: 'ok', message: {
          DOI: CROSSREF_DOI, type: 'journal-article', title: ['Marsh Carbon'], author: [{ family: 'Roe', given: 'Jane' }],
          'container-title': ['Journal of Fixtures'], issued: { 'date-parts': [[2020]] },
          ...(state.updatedBy.length > 0 ? { 'updated-by': state.updatedBy } : {}),
        } }),
        responseOptions: { headers: JSON_HEADERS },
      };
    })
    .persist();
}

const RETRACTION = [{ DOI: '10.5555/crossref.scope.notice', type: 'retraction', label: 'Retraction', source: 'retraction-watch' }];

test('a lookup read for an export asks the registry again for an answer an earlier run cached an hour ago, and an ordinary lookup does not', async () => {
  const state = { updatedBy: [] as Array<Record<string, unknown>>, asked: 0 };
  crossrefHolds(state);
  assert.deepEqual(signals(await crossrefLookup(CROSSREF_DOI)), []);
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.updatedBy = RETRACTION;

  // Within the day an ordinary lookup (verify) reuses the answer.
  assert.deepEqual(signals(await crossrefLookup(CROSSREF_DOI)), [], 'the answer an hour old is reused');
  assert.equal(state.asked, 1);

  const fresh = await withFreshRetractionStatus(() => crossrefLookup(CROSSREF_DOI));
  assert.match(signals(fresh).join(), /Retraction, notice 10\.5555\/crossref\.scope\.notice/);
  assert.equal(state.asked, 2, 'the registry was asked again');
});

test('a lookup read for an export reuses what this run saved, so a work is asked once however many times the export checks it', async () => {
  const state = { updatedBy: [] as Array<Record<string, unknown>>, asked: 0 };
  crossrefHolds(state);
  await withFreshRetractionStatus(async () => {
    await crossrefLookup(CROSSREF_DOI);
    await crossrefLookup(CROSSREF_DOI);
  });
  assert.equal(state.asked, 1);
});

test('a lookup read for an export keeps an answer that carries no retraction status: arXiv is not asked again', async () => {
  const id = '1811.00002';
  let asked = 0;
  agent().get('https://export.arxiv.org')
    .intercept({ path: (p) => p === `/api/query?id_list=${encodeURIComponent(id)}`, method: 'GET' })
    .reply(() => {
      asked += 1;
      return { statusCode: 200, data: ARXIV_FEED(id), responseOptions: { headers: ATOM_HEADERS } };
    })
    .persist();
  found(await lookupArxiv(id));
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  await withFreshRetractionStatus(async () => found(await lookupArxiv(id)));
  assert.equal(asked, 1);
});

test('PubMed is asked again inside the scope, and what the scope saved an ordinary lookup after it reuses', async () => {
  const state = { pubtype: ['Journal Article'], asked: 0 };
  pubmedHolds(state);
  await lookupPmid(PMID);
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.pubtype = ['Journal Article', 'Retracted Publication'];
  _resetBucketsForTest();
  const inScope = await withFreshRetractionStatus(() => lookupPmid(PMID));
  assert.deepEqual(signals(inScope), ['a Retracted Publication (per PubMed)']);
  assert.equal(state.asked, 2);
  await lookupPmid(PMID);
  assert.equal(state.asked, 2, 'the answer the scope saved is this run\'s');
});

test('OpenAlex\'s answer about a retraction is read fresh too: a work it listed as not retracted an hour before an earlier run, and lists as retracted now', async () => {
  const state = { retracted: false, asked: 0 };
  agent().get('https://api.openalex.org')
    .intercept({ path: (p) => p.startsWith('/works/doi:'), method: 'GET' })
    .reply(() => {
      state.asked += 1;
      return { statusCode: 200, data: JSON.stringify({ id: 'https://openalex.org/W1', is_retracted: state.retracted }), responseOptions: { headers: JSON_HEADERS } };
    })
    .persist();
  assert.deepEqual(await lookupRetraction('10.5555/openalex.scope'), { kind: 'found', retracted: false });
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.retracted = true;
  assert.deepEqual(await lookupRetraction('10.5555/openalex.scope'), { kind: 'found', retracted: false }, 'an ordinary lookup reuses the answer');
  assert.deepEqual(await withFreshRetractionStatus(() => lookupRetraction('10.5555/openalex.scope')), { kind: 'found', retracted: true });
  assert.equal(state.asked, 2);
});

// ---- a retraction an earlier run saw, and a registry that cannot be asked now ----
//
// A failed ask must not make the check forget a retraction it already knew
// about; it must not make a clean answer stand in for the registry either, since
// "not reached" is UNRESOLVED, never "checked".

/** OpenAlex answers `is_retracted` as `state.retracted`, or with `state.status` when that is not 200, and counts its requests. */
function openAlexHolds(state: { retracted: boolean; status: number; asked: number }): void {
  agent().get('https://api.openalex.org')
    .intercept({ path: (p) => p.startsWith('/works/doi:'), method: 'GET' })
    .reply(() => {
      state.asked += 1;
      if (state.status !== 200) return { statusCode: state.status, data: '', responseOptions: { headers: { 'content-type': 'text/plain' } } };
      return { statusCode: 200, data: JSON.stringify({ id: 'https://openalex.org/W1', is_retracted: state.retracted }), responseOptions: { headers: JSON_HEADERS } };
    })
    .persist();
}

const inScope = <T>(fn: () => Promise<T>): Promise<T> => withFreshRetractionStatus(fn);

test('a lookup read for an export that OpenAlex fails to answer keeps the retraction an earlier run saw', async () => {
  const state = { retracted: true, status: 200, asked: 0 };
  openAlexHolds(state);
  assert.deepEqual(await lookupRetraction('10.5555/openalex.kept'), { kind: 'found', retracted: true });
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.status = 503;
  _resetBucketsForTest();
  assert.deepEqual(await inScope(() => lookupRetraction('10.5555/openalex.kept')), { kind: 'found', retracted: true });
  assert.ok(state.asked > 1, 'OpenAlex was asked again first');
});

test('a lookup read for an export that OpenAlex does not answer is unavailable when the earlier answer said the work is not retracted', async () => {
  const state = { retracted: false, status: 200, asked: 0 };
  openAlexHolds(state);
  await lookupRetraction('10.5555/openalex.clean');
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.status = 403;
  _resetBucketsForTest();
  assert.deepEqual(await inScope(() => lookupRetraction('10.5555/openalex.clean')), { kind: 'unavailable', detail: 'HTTP 403' });
});

test('a lookup read for an export that Crossref does not answer keeps the retraction notice an earlier run saw', async () => {
  const state = { updatedBy: RETRACTION as Array<Record<string, unknown>>, asked: 0, status: undefined as number | undefined };
  crossrefHolds(state);
  assert.match(signals(await crossrefLookup(CROSSREF_DOI)).join(), /Retraction/);
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  // The registry now answers with a status it does not retry.
  state.status = 403;
  _resetBucketsForTest();
  const kept = await inScope(() => crossrefLookup(CROSSREF_DOI));
  assert.match(signals(kept).join(), /Retraction, notice 10\.5555\/crossref\.scope\.notice/);
});

test('a lookup read for an export that Crossref does not answer is unavailable when the earlier answer listed no retraction', async () => {
  const state = { updatedBy: [] as Array<Record<string, unknown>>, asked: 0, status: undefined as number | undefined };
  crossrefHolds(state);
  found(await crossrefLookup(CROSSREF_DOI));
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.status = 403;
  _resetBucketsForTest();
  assert.deepEqual(await inScope(() => crossrefLookup(CROSSREF_DOI)), { kind: 'unavailable', registry: 'Crossref', detail: 'HTTP 403' });
});

test('a lookup read for an export that DataCite does not answer keeps the "RETRACTED:" label an earlier run saw', async () => {
  const state = { status: undefined as number | undefined };
  agent().get('https://api.datacite.org')
    .intercept({ path: (p) => p.startsWith(`/dois/${encodeURIComponent(DATACITE_DOI)}`), method: 'GET' })
    .reply(() => {
      if (state.status !== undefined) return { statusCode: state.status, data: '', responseOptions: { headers: { 'content-type': 'text/plain' } } };
      return {
        statusCode: 200,
        data: JSON.stringify({ data: { id: DATACITE_DOI, type: 'dois', attributes: {
          doi: DATACITE_DOI, titles: [{ title: 'RETRACTED: Survey of Estuary Sediments' }], publicationYear: 2021,
          creators: [{ name: 'Roe, Jane', givenName: 'Jane', familyName: 'Roe', nameType: 'Personal' }],
          types: { resourceTypeGeneral: 'Dataset' },
        } } }),
        responseOptions: { headers: { 'content-type': 'application/vnd.api+json' } },
      };
    })
    .persist();
  assert.match(signals(await dataciteLookup(DATACITE_DOI)).join(), /RETRACTED: Survey of Estuary Sediments/);
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.status = 403;
  _resetBucketsForTest();
  assert.match(signals(await inScope(() => dataciteLookup(DATACITE_DOI))).join(), /RETRACTED: Survey of Estuary Sediments/);
});

test('a registry\'s answer in the scope wins over the retraction an earlier run saw', async () => {
  const state = { updatedBy: RETRACTION as Array<Record<string, unknown>>, asked: 0 };
  crossrefHolds(state);
  assert.match(signals(await crossrefLookup(CROSSREF_DOI)).join(), /Retraction/);
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  state.updatedBy = [];
  assert.deepEqual(signals(await inScope(() => crossrefLookup(CROSSREF_DOI))), []);
  assert.equal(state.asked, 2);
});

test('an earlier run\'s answer is no stand-in for a request that cannot be made: offline, a retraction it held is not served', async () => {
  const state = { retracted: true, status: 200, asked: 0 };
  openAlexHolds(state);
  await lookupRetraction('10.5555/openalex.offline');
  await ageHttpCache(BEFORE_THIS_RUN_MS());
  process.env['PENSMITH_OFFLINE'] = '1';
  const answer = await inScope(() => lookupRetraction('10.5555/openalex.offline'));
  assert.equal(answer.kind, 'unavailable');
  assert.equal(state.asked, 1, 'nothing was asked offline');
});
