// tests/sources/retraction-signals.test.ts — which registry answers make a
// citation RETRACTED, on the live request path, against an undici MockAgent
// that refuses every connection it was not told to answer.
//
//   - Crossref `updated-by` of type retraction, partial_retraction, withdrawal
//     or removal is a retraction; expression_of_concern only warns; a
//     correction is neither.
//   - A record whose own `update-to` names another DOI is the notice, not the
//     retracted work: citing a retraction notice is not citing retracted work.
//   - A "RETRACTED:" title from any registry is a retraction.
//   - OpenAlex is asked when the record says nothing; a work it lists as
//     retracted is RETRACTED, and no answer from it never blocks or accuses.
//     It is asked about the work's own DOI and about each other version the
//     record names (arXiv's journal DOI, DataCite's IsVersionOf, Crossref's
//     is-preprint-of), and a DOI it holds as not retracted does not end the
//     asking.
//   - An alias DOI is judged by the record the registry returns for it.
//   - A retraction recorded in CITATIONS.bib blocks even offline.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workBinding } from '../../bin/lib/verify/acknowledgements.js';
import { runPass1 } from '../../bin/lib/verify/pass1.js';
import { isBlockingVerdict } from '../../bin/lib/verify/verdict-rows.js';
import { bibFile, pass1Verdict } from '../lib/bib-fixture.js';
import { arxivAnswers, JSON_HEADERS, pubmedAnswers, useMockRegistries } from '../lib/mock-registries.js';

const agent = useMockRegistries('pensmith-retraction-signals-');

const WORK = {
  title: ['Tidal Heating in Icy Moons'],
  author: [{ family: 'Roe', given: 'Jane' }],
  'container-title': ['Icarus'],
  issued: { 'date-parts': [[2019]] },
  type: 'journal-article',
};
const entry = (doi: string, extra = ''): string =>
  `@article{roe2019,\n  title = {Tidal Heating in Icy Moons},\n  author = {Roe, Jane},\n  journal = {Icarus},\n  year = {2019},\n  doi = {${doi}}${extra}\n}\n`;

const notice = (type: string, doi: string, label: string): Record<string, unknown> => ({
  DOI: doi, type, label, source: 'retraction-watch',
  updated: { 'date-parts': [[2021, 3, 4]], 'date-time': '2021-03-04T00:00:00Z', timestamp: 1614816000000 },
});

/** Crossref answers `message` for `doi` (any case). */
function crossrefHolds(doi: string, message: Record<string, unknown>): void {
  agent().get('https://api.crossref.org')
    .intercept({ path: (p) => p.toLowerCase().startsWith(`/works/${encodeURIComponent(doi).toLowerCase()}`), method: 'GET' })
    .reply(200, JSON.stringify({ status: 'ok', message }), { headers: JSON_HEADERS })
    .persist();
}

/** What OpenAlex answers for one DOI: a status, and its record or the body as it stands. */
interface OpenAlexAnswer { status: number; work: Record<string, unknown> | string }

/** OpenAlex answers each DOI as `answer` says; each DOI asked goes into `asked`. */
function openAlexReplies(asked: string[], answer: (doi: string) => OpenAlexAnswer): void {
  agent().get('https://api.openalex.org')
    .intercept({ path: (p) => p.startsWith('/works/doi:'), method: 'GET' })
    .reply((opts) => {
      const doi = decodeURIComponent(new URL(String(opts.path), 'https://api.openalex.org').pathname.slice('/works/doi:'.length));
      asked.push(doi);
      const { status, work } = answer(doi);
      return { statusCode: status, data: typeof work === 'string' ? work : JSON.stringify(work), responseOptions: { headers: JSON_HEADERS } };
    })
    .persist();
}

/** OpenAlex answers every DOI with `status` and `work`; each DOI asked goes into `asked`. */
function openAlexAnswers(asked: string[], status: number, work: Record<string, unknown> | string): void {
  openAlexReplies(asked, () => ({ status, work }));
}
const notRetracted = { id: 'https://openalex.org/W1', title: 'Tidal Heating in Icy Moons', is_retracted: false };

for (const [type, label] of [
  ['retraction', 'Retraction'],
  ['partial_retraction', 'Partial retraction'],
  ['withdrawal', 'Withdrawal'],
  ['removal', 'Removal'],
] as const) {
  test(`Pass 1: Crossref updated-by of type ${type} is RETRACTED, naming the notice`, async () => {
    const asked: string[] = [];
    openAlexAnswers(asked, 200, notRetracted);
    crossrefHolds('10.5555/tidal.1', { ...WORK, DOI: '10.5555/tidal.1', 'updated-by': [notice(type, '10.5555/tidal.notice', label)] });
    const r = await pass1Verdict(entry('10.5555/tidal.1'));
    assert.equal(r.verdict, 'RETRACTED', r.reason);
    assert.match(r.reason, new RegExp(label, 'i'));
    assert.match(r.reason, /10\.5555\/tidal\.notice/);
    assert.match(r.reason, /2021-03-04/);
    assert.deepEqual(asked, [], 'Crossref already answered; OpenAlex is not asked');
  });
}

test('Pass 1: an expression of concern is EXPRESSION_OF_CONCERN, which does not block', async () => {
  openAlexAnswers([], 200, notRetracted);
  crossrefHolds('10.5555/tidal.2', { ...WORK, DOI: '10.5555/tidal.2', 'updated-by': [notice('expression_of_concern', '10.5555/tidal.eoc', 'Expression of concern')] });
  const r = await pass1Verdict(entry('10.5555/tidal.2'));
  assert.equal(r.verdict, 'EXPRESSION_OF_CONCERN', r.reason);
  assert.match(r.reason, /10\.5555\/tidal\.eoc/);
  assert.equal(isBlockingVerdict(r.verdict), false);
});

test('Pass 1: a correction alone is OK', async () => {
  openAlexAnswers([], 200, notRetracted);
  crossrefHolds('10.5555/tidal.3', { ...WORK, DOI: '10.5555/tidal.3', 'updated-by': [notice('correction', '10.5555/tidal.fix', 'Correction')] });
  const r = await pass1Verdict(entry('10.5555/tidal.3'));
  assert.equal(r.verdict, 'OK', r.reason);
});

test('Pass 1: citing the retraction notice itself (update-to another DOI) is not RETRACTED', async () => {
  openAlexAnswers([], 200, notRetracted);
  crossrefHolds('10.5555/tidal.notice', {
    ...WORK,
    DOI: '10.5555/tidal.notice',
    title: ['Retraction: Tidal Heating in Icy Moons'],
    'update-to': [notice('retraction', '10.5555/tidal.1', 'Retraction')],
  });
  const r = await pass1Verdict(entry('10.5555/tidal.notice').replace('title = {Tidal', 'title = {Retraction: Tidal'));
  assert.equal(r.verdict, 'OK', r.reason);
});

test('Pass 1: a work retracted in place (update-to its own DOI) is RETRACTED', async () => {
  openAlexAnswers([], 200, notRetracted);
  crossrefHolds('10.5555/tidal.4', { ...WORK, DOI: '10.5555/tidal.4', 'update-to': [notice('retraction', '10.5555/TIDAL.4', 'Retraction')] });
  const r = await pass1Verdict(entry('10.5555/tidal.4'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
});

test('Pass 1: a DataCite record titled "RETRACTED: …" is RETRACTED, and the label does not make the title a mismatch', async () => {
  openAlexAnswers([], 404, '{"error":"Not Found"}');
  agent().get('https://api.crossref.org')
    .intercept({ path: (p) => p.startsWith('/works/10.5555%2Fdata.1'), method: 'GET' })
    .reply(404, 'Resource not found.')
    .persist();
  agent().get('https://api.datacite.org')
    .intercept({ path: (p) => p.startsWith('/dois/10.5555%2Fdata.1'), method: 'GET' })
    .reply(200, JSON.stringify({
      data: {
        id: '10.5555/data.1',
        attributes: {
          doi: '10.5555/data.1',
          titles: [{ title: 'RETRACTED: Tidal Heating in Icy Moons' }],
          creators: [{ nameType: 'Personal', givenName: 'Jane', familyName: 'Roe', name: 'Roe, Jane' }],
          publicationYear: 2019,
          types: { resourceTypeGeneral: 'Dataset' },
        },
      },
    }), { headers: { 'content-type': 'application/vnd.api+json' } })
    .persist();
  const r = await pass1Verdict(entry('10.5555/data.1'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /title/i);
});

test('Pass 1: OpenAlex listing a work as retracted that Crossref does not is RETRACTED, naming OpenAlex', async () => {
  const asked: string[] = [];
  openAlexAnswers(asked, 200, { ...notRetracted, is_retracted: true });
  crossrefHolds('10.5555/tidal.5', { ...WORK, DOI: '10.5555/tidal.5' });
  const r = await pass1Verdict(entry('10.5555/tidal.5'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /OpenAlex/);
  assert.deepEqual(asked, ['10.5555/tidal.5']);
});

test('Pass 1: no answer from OpenAlex does not block; the verdict says it could not be asked', { timeout: 60_000 }, async () => {
  openAlexAnswers([], 503, 'Service Unavailable');
  crossrefHolds('10.5555/tidal.6', { ...WORK, DOI: '10.5555/tidal.6' });
  const r = await pass1Verdict(entry('10.5555/tidal.6'));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /OpenAlex could not be asked/);
});

test('Pass 1: an alias DOI whose canonical record carries the retraction is RETRACTED', async () => {
  openAlexAnswers([], 200, notRetracted);
  // Crossref answers the alias with the canonical work's record.
  crossrefHolds('10.5555/alias.7', { ...WORK, DOI: '10.5555/canonical.7', 'updated-by': [notice('retraction', '10.5555/notice.7', 'Retraction')] });
  const r = await pass1Verdict(entry('10.5555/alias.7'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
});

test('Pass 1: a retraction recorded in CITATIONS.bib (note = {RETRACTED}) is RETRACTED even offline, without a request', async () => {
  process.env['PENSMITH_OFFLINE'] = '1';
  const r = await pass1Verdict(entry('10.5555/tidal.8', ',\n  note = {RETRACTED}'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /CITATIONS\.bib|when it was added/);
});

test('Pass 1: a mismatched entry whose DOI names a retracted work is MIS-CITED, and says the work is retracted', async () => {
  openAlexAnswers([], 200, notRetracted);
  crossrefHolds('10.5555/tidal.9', { ...WORK, DOI: '10.5555/tidal.9', title: ['Ocean Worlds Beneath the Ice'], 'updated-by': [notice('retraction', '10.5555/notice.9', 'Retraction')] });
  const r = await pass1Verdict(entry('10.5555/tidal.9'));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /retract/i);
});

test('Pass 1: a retraction recorded in CITATIONS.bib and acknowledged stays RETRACTED_ACKNOWLEDGED when the record shows none', async () => {
  // The bibliography says the work is retracted; the acknowledgement is what
  // lets it pass, not the registry's silence.
  openAlexAnswers([], 200, notRetracted);
  crossrefHolds('10.5555/tidal.10', { ...WORK, DOI: '10.5555/tidal.10' });
  const binding = workBinding({ DOI: '10.5555/tidal.10' });
  assert.ok(binding);
  const ack = {
    kind: 'retracted' as const, citekey: 'roe2019', work: binding.work, work_sha256: binding.sha256,
    reason: 'The section discusses the retraction.', acknowledged_at: '2026-11-26T00:00:00.000Z',
  };
  const bib = bibFile(entry('10.5555/tidal.10', ',\n  note = {RETRACTED}'));
  const draft = '# S\n\nA claim [@roe2019].\n';
  const [acked] = await runPass1(draft, bib, { acknowledgements: [ack], section: 1 });
  assert.equal(acked?.verdict, 'RETRACTED_ACKNOWLEDGED', acked?.reason);
  assert.match(acked!.reason, /recorded as retracted in CITATIONS\.bib/);
  assert.match(acked!.reason, /The section discusses the retraction\./);
  // Without the acknowledgement it blocks, with no lookup needed.
  const [blocked] = await runPass1(draft, bib, { section: 1 });
  assert.equal(blocked?.verdict, 'RETRACTED', blocked?.reason);
});

test('Pass 1: a PubMed record linked to an expression of concern is EXPRESSION_OF_CONCERN, which does not block', async () => {
  const pmid = '31000001';
  // An esummary record shaped as PubMed gives one (see the recorded Wakefield
  // record): a journal article, not a Retracted Publication, with an
  // "Expression of concern in" link.
  pubmedAnswers(agent(), pmid, 200, JSON.stringify({
    header: { type: 'esummary', version: '0.3' },
    result: {
      uids: [pmid],
      [pmid]: {
        uid: pmid, pubdate: '2019 Mar', source: 'Icarus', fulljournalname: 'Icarus',
        title: 'Tidal Heating in Icy Moons.', authors: [{ name: 'Roe J', authtype: 'Author', clusterid: '' }],
        pubtype: ['Journal Article'], articleids: [{ idtype: 'pubmed', idtypen: 1, value: pmid }],
        references: [
          { refsource: 'Icarus. 2020 Jan;335:113001.', reftype: 'Comment in', pmid: 32000001, note: '' },
          { refsource: 'Icarus. 2021 Mar;350:114001. doi: 10.5555/tidal.eoc.', reftype: 'Expression of concern in', pmid: 33000001, note: '' },
        ],
      },
    },
  }));
  const r = await pass1Verdict(
    '@article{roe2019,\n  title = {Tidal Heating in Icy Moons},\n  author = {Roe, Jane},\n  journal = {Icarus},\n  year = {2019},\n  pmid = {31000001}\n}\n',
  );
  assert.equal(r.verdict, 'EXPRESSION_OF_CONCERN', r.reason);
  assert.match(r.reason, /expression of concern in Icarus\. 2021 Mar;350:114001/);
  assert.match(r.reason, /per PubMed/);
  assert.doesNotMatch(r.reason, /Comment in|113001/, 'a comment is not a concern');
  assert.equal(isBlockingVerdict(r.verdict), false);
});

/** arXiv answers `id` with a one-entry feed for the Tidal Heating preprint, giving `journalDoi` when it is set. */
function arxivHolds(id: string, journalDoi?: string): void {
  const feed =
    '<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">\n' +
    `  <entry>\n    <id>http://arxiv.org/abs/${id}v2</id>\n    <title>Tidal Heating in Icy Moons</title>\n` +
    '    <published>2018-11-02T10:00:00Z</published>\n    <updated>2019-01-20T10:00:00Z</updated>\n' +
    '    <author>\n      <name>Jane Roe</name>\n    </author>\n' +
    (journalDoi ? `    <arxiv:doi>${journalDoi}</arxiv:doi>\n` : '') +
    '  </entry>\n</feed>\n';
  arxivAnswers(agent(), id, 200, feed);
}
const arxivEntry = (id: string): string =>
  `@misc{roe2019,\n  title = {Tidal Heating in Icy Moons},\n  author = {Roe, Jane},\n  year = {2018},\n  eprint = {${id}},\n  archiveprefix = {arXiv}\n}\n`;

test('Pass 1: a work cited by its arXiv ID alone is asked of OpenAlex by the journal DOI arXiv gives', async () => {
  const asked: string[] = [];
  openAlexAnswers(asked, 200, { ...notRetracted, is_retracted: true });
  arxivHolds('1811.00001', '10.5555/tidal.journal');
  const r = await pass1Verdict(arxivEntry('1811.00001'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /10\.5555\/tidal\.journal/, 'the reason names the version found retracted');
  assert.deepEqual(asked, ['10.5555/tidal.journal']);
});

test('Pass 1: a work cited by its arXiv ID, with no journal DOI, is asked of OpenAlex by its arXiv DOI', async () => {
  const asked: string[] = [];
  openAlexAnswers(asked, 200, { ...notRetracted, is_retracted: true });
  arxivHolds('1811.00002');
  const r = await pass1Verdict(arxivEntry('1811.00002'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.deepEqual(asked, ['10.48550/arxiv.1811.00002']);
});

test('Pass 1: a preprint OpenAlex lists as not retracted is OK, once it is asked about each DOI of the work', async () => {
  const asked: string[] = [];
  openAlexAnswers(asked, 200, notRetracted);
  arxivHolds('1811.00003', '10.5555/tidal.journal3');
  const r = await pass1Verdict(arxivEntry('1811.00003'));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.doesNotMatch(r.reason, /could not be asked/);
  // A DOI OpenAlex holds as not retracted does not end the asking: it may hold another version apart.
  assert.deepEqual(asked, ['10.5555/tidal.journal3', '10.48550/arxiv.1811.00003']);
});

/** Crossref has no record of `doi`; DataCite holds the Tidal Heating preprint under it, with `related` as its relatedIdentifiers. */
function dataciteHolds(doi: string, related: Array<Record<string, string>>): void {
  agent().get('https://api.crossref.org')
    .intercept({ path: (p) => p.toLowerCase().startsWith(`/works/${encodeURIComponent(doi).toLowerCase()}`), method: 'GET' })
    .reply(404, 'Resource not found.')
    .persist();
  agent().get('https://api.datacite.org')
    .intercept({ path: (p) => p.toLowerCase().startsWith(`/dois/${encodeURIComponent(doi).toLowerCase()}`), method: 'GET' })
    .reply(200, JSON.stringify({
      data: {
        id: doi.toLowerCase(),
        attributes: {
          doi: doi.toLowerCase(),
          titles: [{ title: 'Tidal Heating in Icy Moons' }],
          creators: [{ nameType: 'Personal', givenName: 'Jane', familyName: 'Roe', name: 'Roe, Jane' }],
          publicationYear: 2019,
          types: { resourceTypeGeneral: 'Preprint' },
          relatedIdentifiers: related,
        },
      },
    }), { headers: { 'content-type': 'application/vnd.api+json' } })
    .persist();
}
const versionOf = (doi: string, relationType = 'IsVersionOf'): Record<string, string> =>
  ({ relationType, relatedIdentifier: doi, relatedIdentifierType: 'DOI' });

/** OpenAlex answers each DOI in `works` with its record, and has no record of any other; each DOI asked goes into `asked`. */
function openAlexHolds(asked: string[], works: Record<string, { status: number; retracted?: boolean }>): void {
  openAlexReplies(asked, (doi) => {
    const held = works[doi] ?? { status: 404 };
    return { status: held.status, work: held.status === 200 ? { ...notRetracted, is_retracted: held.retracted === true } : '{"error":"x"}' };
  });
}

test('Pass 1: a work cited by its arXiv DOI is asked of OpenAlex by that DOI and by the published version DataCite names', async () => {
  const asked: string[] = [];
  // OpenAlex holds the preprint as a work of its own, not retracted; the published version is.
  openAlexHolds(asked, { '10.48550/arxiv.1811.00004': { status: 200 }, '10.5555/tidal.journal4': { status: 200, retracted: true } });
  dataciteHolds('10.48550/arXiv.1811.00004', [versionOf('10.5555/Tidal.Journal4')]);
  const r = await pass1Verdict(entry('10.48550/arXiv.1811.00004'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /its published version, DOI 10\.5555\/tidal\.journal4, is listed as retracted \(per OpenAlex\)/);
  assert.deepEqual(asked, ['10.48550/arxiv.1811.00004', '10.5555/tidal.journal4']);
});

test('Pass 1: an earlier version of a retracted work (IsPreviousVersionOf) is RETRACTED, though OpenAlex has no record of its own DOI', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.5555/tidal.v2': { status: 200, retracted: true } });
  dataciteHolds('10.5555/tidal.v1', [versionOf('10.5555/tidal.v2', 'IsPreviousVersionOf')]);
  const r = await pass1Verdict(entry('10.5555/tidal.v1'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /another version of the work, DOI 10\.5555\/tidal\.v2, is listed as retracted \(per OpenAlex\)/);
  assert.deepEqual(asked, ['10.5555/tidal.v1', '10.5555/tidal.v2']);
});

test('Pass 1: OpenAlex failing for the work\'s own DOI does not end the asking: the published version it lists as retracted blocks', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.48550/arxiv.1811.00005': { status: 503 }, '10.5555/tidal.journal5': { status: 200, retracted: true } });
  dataciteHolds('10.48550/arXiv.1811.00005', [versionOf('10.5555/tidal.journal5')]);
  const r = await pass1Verdict(entry('10.48550/arXiv.1811.00005'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.doesNotMatch(r.reason, /could not be asked/);
});

test('Pass 1: when OpenAlex cannot be asked about the published version, the verdict says so and does not block', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.48550/arxiv.1811.00006': { status: 200 }, '10.5555/tidal.journal6': { status: 503 } });
  dataciteHolds('10.48550/arXiv.1811.00006', [versionOf('10.5555/tidal.journal6')]);
  const r = await pass1Verdict(entry('10.48550/arXiv.1811.00006'));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /OpenAlex could not be asked whether it is retracted/);
  assert.deepEqual([...new Set(asked)], ['10.48550/arxiv.1811.00006', '10.5555/tidal.journal6']);
});

test('Pass 1: a work DataCite links in another way is not asked about: a release of a concept DOI, the work a new version replaces, a cited work, a URL', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, {});
  dataciteHolds('10.5555/tidal.concept', [
    versionOf('10.5555/tidal.release', 'HasVersion'),
    versionOf('10.5555/tidal.replaced', 'IsNewVersionOf'),
    versionOf('10.5555/tidal.cited', 'References'),
    { relationType: 'IsVersionOf', relatedIdentifier: 'https://example.org/10.5555/tidal.url', relatedIdentifierType: 'URL' },
    versionOf('10.5555/TIDAL.concept'),
  ]);
  const r = await pass1Verdict(entry('10.5555/tidal.concept'));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.deepEqual(asked, ['10.5555/tidal.concept']);
});

// Crossref registers preprints too (bioRxiv, medRxiv, SSRN, Research Square),
// and its record names the published article in `relation.is-preprint-of`.
// OpenAlex may hold such a preprint as a work of its own, not retracted.
const preprintOf = (...ids: Array<Record<string, string>>): Record<string, unknown> => ({ 'is-preprint-of': ids });
const doiId = (id: string): Record<string, string> => ({ 'id-type': 'doi', id, 'asserted-by': 'subject' });

test('Pass 1: a retracted article cited by the DOI of its preprint is RETRACTED: Crossref names the published version', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.5555/tidal.preprint': { status: 200 }, '10.5555/tidal.article': { status: 200, retracted: true } });
  crossrefHolds('10.5555/tidal.preprint', { ...WORK, DOI: '10.5555/tidal.preprint', relation: preprintOf(doiId('10.5555/Tidal.Article')) });
  const r = await pass1Verdict(entry('10.5555/tidal.preprint'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /another version of the work, DOI 10\.5555\/tidal\.article, is listed as retracted \(per OpenAlex\)/);
  assert.deepEqual(asked, ['10.5555/tidal.preprint', '10.5555/tidal.article']);
});

test('Pass 1: a work Crossref links in another way is not asked about: its own preprint, a work it reviews, an id that is no DOI', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.5555/tidal.linked': { status: 200 } });
  crossrefHolds('10.5555/tidal.linked', {
    ...WORK,
    DOI: '10.5555/tidal.linked',
    relation: {
      'has-preprint': [doiId('10.5555/tidal.itspreprint')],
      'is-review-of': [doiId('10.5555/tidal.reviewed')],
      ...preprintOf({ 'id-type': 'uri', id: 'https://example.org/10.5555/tidal.uri', 'asserted-by': 'subject' }, doiId('10.5555/TIDAL.linked')),
    },
  });
  const r = await pass1Verdict(entry('10.5555/tidal.linked'));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.deepEqual(asked, ['10.5555/tidal.linked']);
});

// arXiv's own record names a preprint's published version too. Pass 1 holds
// DataCite's record for an arXiv DOI, and when DataCite's API does not answer,
// doi.org's, which names no other version: the published version was then
// never asked about, and a retracted work verified OK with nothing said.

/** Crossref has no record of `doi`, DataCite answers `dataciteStatus`, and doi.org sends the request on to DataCite's CSL-JSON of the Tidal Heating preprint. */
function doiOrgHolds(doi: string, dataciteStatus = 503): void {
  const path = (p: string): boolean => p.toLowerCase().includes(encodeURIComponent(doi).toLowerCase()) || p.toLowerCase().includes(doi.toLowerCase());
  agent().get('https://api.crossref.org').intercept({ path, method: 'GET' }).reply(404, 'Resource not found.').persist();
  agent().get('https://api.datacite.org').intercept({ path, method: 'GET' }).reply(dataciteStatus, '{"errors":[{"status":"503"}]}', { headers: JSON_HEADERS }).persist();
  agent().get('https://doi.org').intercept({ path, method: 'GET' })
    .reply(302, '', { headers: { location: `https://data.crosscite.org/${encodeURIComponent(doi)}` } }).persist();
  agent().get('https://data.crosscite.org').intercept({ path, method: 'GET' })
    .reply(200, JSON.stringify({
      type: 'article', DOI: doi.toLowerCase(), title: 'Tidal Heating in Icy Moons', author: [{ family: 'Roe', given: 'Jane' }],
      issued: { 'date-parts': [[2019]] }, publisher: 'arXiv',
    }), { headers: { 'content-type': 'application/vnd.citationstyles.csl+json' } }).persist();
}

test('Pass 1: a retracted work cited by its arXiv DOI is RETRACTED when DataCite does not answer: arXiv names its published version', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.48550/arxiv.1811.00099': { status: 200 }, '10.5555/tidal.journal99': { status: 200, retracted: true } });
  doiOrgHolds('10.48550/arXiv.1811.00099');
  arxivHolds('1811.00099', '10.5555/Tidal.Journal99');
  const r = await pass1Verdict(entry('10.48550/arXiv.1811.00099'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /the doi\.org record for DOI 10\.48550\/arXiv\.1811\.00099/);
  assert.match(r.reason, /its published version, DOI 10\.5555\/tidal\.journal99, is listed as retracted \(per OpenAlex\)/);
  assert.deepEqual(asked, ['10.48550/arxiv.1811.00099', '10.5555/tidal.journal99']);
});

test('Pass 1: when neither DataCite nor arXiv can say whether an arXiv DOI has a published version, the verdict says so and does not block', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.48550/arxiv.1811.00098': { status: 200 } });
  doiOrgHolds('10.48550/arXiv.1811.00098');
  arxivAnswers(agent(), '1811.00098', 503, 'Service Unavailable', { 'content-type': 'text/plain' });
  const results = await runPass1('A claim [@roe2019].', bibFile(entry('10.48550/arXiv.1811.00098')));
  const r = results[0]!;
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /arXiv could not be asked for its published version \(HTTP 503\)/);
  assert.equal(r.retractionRecordOnly, true, 'verify warns that the check was not complete');
  assert.deepEqual(asked, ['10.48550/arxiv.1811.00098']);
});

test('Pass 1: an arXiv DOI whose DataCite record names no other version is asked of arXiv too', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.48550/arxiv.1811.00097': { status: 200 }, '10.5555/tidal.journal97': { status: 200, retracted: true } });
  dataciteHolds('10.48550/arXiv.1811.00097', []);
  arxivHolds('1811.00097', '10.5555/tidal.journal97');
  const r = await pass1Verdict(entry('10.48550/arXiv.1811.00097'));
  assert.equal(r.verdict, 'RETRACTED', r.reason);
  assert.match(r.reason, /its published version, DOI 10\.5555\/tidal\.journal97, is listed as retracted \(per OpenAlex\)/);
});

test('Pass 1: an arXiv DOI with no published version in DataCite\'s record or arXiv\'s is OK, with nothing left unasked', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.48550/arxiv.1811.00096': { status: 200 } });
  doiOrgHolds('10.48550/arXiv.1811.00096');
  arxivHolds('1811.00096');
  const results = await runPass1('A claim [@roe2019].', bibFile(entry('10.48550/arXiv.1811.00096')));
  const r = results[0]!;
  assert.equal(r.verdict, 'OK', r.reason);
  assert.doesNotMatch(r.reason, /could not be asked/);
  assert.equal(r.retractionRecordOnly, undefined);
  assert.deepEqual(asked, ['10.48550/arxiv.1811.00096']);
});

test('Pass 1: arXiv is not asked about an arXiv DOI whose DataCite record names the published version, nor about any other DOI', async () => {
  const asked: string[] = [];
  openAlexHolds(asked, { '10.48550/arxiv.1811.00095': { status: 200 }, '10.5555/tidal.journal95': { status: 200 }, '10.5555/tidal.plain': { status: 200 } });
  // No arXiv answer is set up: a request to it would be refused, and the verdict would say arXiv could not be asked.
  dataciteHolds('10.48550/arXiv.1811.00095', [versionOf('10.5555/tidal.journal95')]);
  dataciteHolds('10.5555/tidal.plain', []);
  for (const doi of ['10.48550/arXiv.1811.00095', '10.5555/tidal.plain']) {
    const r = await pass1Verdict(entry(doi));
    assert.equal(r.verdict, 'OK', r.reason);
    assert.doesNotMatch(r.reason, /could not be asked/, doi);
  }
});
