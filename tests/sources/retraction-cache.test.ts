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
import { _resetBucketsForTest } from '../../bin/lib/http.js';
import { lookupArxiv } from '../../bin/lib/sources/arxiv.js';
import { lookupDoi as dataciteLookup } from '../../bin/lib/sources/datacite.js';
import { lookupDoi as doiOrgLookup } from '../../bin/lib/sources/doi-content.js';
import { lookupPmid } from '../../bin/lib/sources/pubmed.js';
import type { Lookup } from '../../bin/lib/sources/work-record.js';
import { describeSignal, recordRetraction } from '../../bin/lib/verify/retraction.js';
import { ageHttpCache, DAY_MS } from '../lib/http-cache-age.js';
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
