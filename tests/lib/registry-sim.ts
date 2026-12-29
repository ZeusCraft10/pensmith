// tests/lib/registry-sim.ts — simulated scholarly registries holding one
// invented literature: 60 works, found by a handful of searches and then
// looked up by DOI, so that a test can run the real commands over a whole
// paper and count what they ask.
//
// The answers go through the real transport (bin/lib/http.ts): an undici
// MockAgent that refuses every connection it was not told to answer stands in
// for the network, after `latencyMs`. The committed recordings cannot serve
// here: a replayed answer is never paced, and none of them is a 429.
//
// The searches, the PubMed and arXiv records and the latency are for timing a
// whole paper's research, verify and done by hand; no test in the suite asks
// them.
//
// Not a test file (the runner collects only *.test.ts).

import { appendFileSync, readFileSync } from 'node:fs';
import { MockAgent } from 'undici';

/** The registry that alone returns a work to the searches. */
export type FoundBy = 'crossref' | 'openalex' | 'pubmed' | 'arxiv' | 'semanticscholar';

export interface SimWork {
  n: number;
  doi: string;
  title: string;
  given: string;
  family: string;
  year: number;
  journal: string;
  foundBy: FoundBy;
}

const WORDS = [
  'tides', 'lichen', 'basalt', 'ferries', 'orchards', 'glaciers', 'archives', 'beacons', 'kelp', 'granaries',
  'meanders', 'quarries', 'lanterns', 'estuaries', 'terraces', 'windmills', 'harbors', 'almanacs', 'dunes', 'aqueducts',
];
const PLACES = ['coastal', 'upland', 'riverine', 'northern', 'island', 'arid'];
const FAMILIES = ['Abara', 'Bellweather', 'Castellan', 'Dunmore', 'Eastvale', 'Farrow', 'Greaves', 'Hollis', 'Ivers', 'Jessup', 'Kestrel', 'Lowry'];

/** How many of the 60 works each registry finds that no other does. */
const SHARE: ReadonlyArray<[FoundBy, number]> = [['crossref', 25], ['openalex', 20], ['pubmed', 5], ['arxiv', 5], ['semanticscholar', 5]];

export const SIM_WORKS: readonly SimWork[] = SHARE.flatMap(([by, count]) => Array<FoundBy>(count).fill(by)).map((foundBy, i) => {
  const n = i + 1;
  return {
    n,
    doi: `10.5555/sim.${n}`,
    title: `Seasonal change in ${PLACES[i % PLACES.length]} ${WORDS[i % WORDS.length]} observed over ${n + 4} years`,
    given: 'Rowan',
    family: `${FAMILIES[i % FAMILIES.length]}`,
    year: 2001 + (i % 20),
    journal: 'Journal of Simulated Field Studies',
    foundBy,
  };
});

/** The searches a simulated paper's research runs. */
export const SIM_QUERIES: readonly string[] = [
  'seasonal change coastal ecology', 'upland field studies change', 'riverine observation long term', 'northern seasonal ecology record',
  'island field change survey', 'arid terrace seasonal study', 'long term observation ecology',
];

export interface SimOptions {
  /** How long each answer takes, in milliseconds. */
  latencyMs?: number;
  /** A file that gets one line for each request: `<time> <method> <url>`. */
  log?: string;
  /** A host that answers every request 429, asking for this many seconds. */
  limited?: { host: string; retryAfterS: number };
}

/** The works of one registry that the search numbered `q` returns, at most ten; every work appears in some search. */
function found(by: FoundBy, q: number): SimWork[] {
  const mine = SIM_WORKS.filter((w) => w.foundBy === by);
  const per = Math.min(10, mine.length);
  return Array.from({ length: per }, (_, k) => mine[(q * Math.ceil(mine.length / SIM_QUERIES.length) + k) % mine.length]!);
}

const crossrefItem = (w: SimWork): Record<string, unknown> => ({
  DOI: w.doi, title: [w.title], author: [{ given: w.given, family: w.family }], issued: { 'date-parts': [[w.year]] },
  'container-title': [w.journal], type: 'journal-article', volume: '3', issue: '1', page: `${w.n}-${w.n + 9}`,
});

const openAlexWork = (w: SimWork): Record<string, unknown> => ({
  id: `https://openalex.org/W${1000 + w.n}`, doi: `https://doi.org/${w.doi}`, title: w.title, display_name: w.title,
  authorships: [{ author: { display_name: `${w.given} ${w.family}` } }], publication_year: w.year, type: 'article',
  primary_location: { source: { display_name: w.journal, type: 'journal' } }, is_retracted: false,
});

const arxivEntry = (w: SimWork): string =>
  `<entry><id>http://arxiv.org/abs/2101.${String(10000 + w.n)}v1</id><title>${w.title}</title><summary>A record.</summary>` +
  `<published>${w.year}-01-01T00:00:00Z</published><author><name>${w.given} ${w.family}</name></author></entry>`;

const byDoi = (doi: string): SimWork | undefined => SIM_WORKS.find((w) => w.doi === doi.toLowerCase());
const queryNumber = (text: string): number => Math.max(0, SIM_QUERIES.indexOf(text));

interface Answer { status: number; type: string; body: string; headers?: Record<string, string> }
const json = (value: unknown, status = 200): Answer => ({ status, type: 'application/json', body: JSON.stringify(value) });
const notFound = (): Answer => ({ status: 404, type: 'text/plain', body: 'not found' });

/** What the simulated registry at `url` answers. */
export function simAnswer(method: string, url: URL): Answer {
  const q = url.searchParams;
  const path = decodeURIComponent(url.pathname);
  switch (url.hostname) {
    case 'api.crossref.org': {
      if (path === '/works') return json({ message: { items: found('crossref', queryNumber(q.get('query') ?? '')).map(crossrefItem) } });
      const w = byDoi(path.slice('/works/'.length));
      return w ? json({ message: crossrefItem(w) }) : notFound();
    }
    case 'api.openalex.org': {
      if (path === '/works') return json({ results: found('openalex', queryNumber(q.get('search') ?? '')).map(openAlexWork) });
      const w = byDoi(path.replace(/^\/works\/doi:/, ''));
      return w ? json(openAlexWork(w)) : notFound();
    }
    case 'export.arxiv.org': {
      const asked = q.has('search_query')
        ? found('arxiv', queryNumber(q.get('search_query')!))
        : SIM_WORKS.filter((w) => `2101.${10000 + w.n}` === q.get('id_list'));
      const entries = asked.map(arxivEntry).join('');
      return { status: 200, type: 'application/atom+xml', body: `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom">${entries}</feed>` };
    }
    case 'eutils.ncbi.nlm.nih.gov': {
      if (path.endsWith('esearch.fcgi')) {
        return json({ esearchresult: { idlist: found('pubmed', queryNumber(q.get('term') ?? '')).map((w) => String(9000000 + w.n)) } });
      }
      const ids = (q.get('id') ?? '').split(',');
      const result: Record<string, unknown> = { uids: ids };
      for (const id of ids) {
        const w = SIM_WORKS[Number(id) - 9000000 - 1];
        if (w) {
          result[id] = {
            uid: id, title: w.title, pubdate: `${w.year} Jan 1`, fulljournalname: w.journal, pubtype: ['Journal Article'],
            authors: [{ name: `${w.family} ${w.given[0]}`, authtype: 'Author' }], articleids: [{ idtype: 'doi', value: w.doi }],
          };
        }
      }
      return json({ result });
    }
    case 'api.semanticscholar.org': {
      const works = found('semanticscholar', queryNumber(q.get('query') ?? ''));
      return json({ data: works.map((w) => ({ paperId: `s2-${w.n}`, title: w.title, authors: [{ name: `${w.given} ${w.family}` }], year: w.year, venue: w.journal, externalIds: { DOI: w.doi } })) });
    }
    case 'doi.org':
      return byDoi(path.slice(1)) && method === 'HEAD' ? { status: 302, type: 'text/plain', body: '', headers: { location: 'https://example.org/' } } : notFound();
    case 'html.duckduckgo.com':
    case 'duckduckgo.com':
      return { status: 200, type: 'text/html', body: '<html><body></body></html>' };
    default:
      return notFound();
  }
}

const ORIGINS = [
  'https://api.crossref.org', 'https://api.openalex.org', 'https://export.arxiv.org', 'https://eutils.ncbi.nlm.nih.gov',
  'https://api.semanticscholar.org', 'https://doi.org', 'https://api.datacite.org', 'https://data.crosscite.org',
  'https://api.unpaywall.org', 'https://openlibrary.org', 'https://html.duckduckgo.com', 'https://duckduckgo.com',
];

/** A MockAgent that is the simulated registries and nothing else. */
export function registrySim(opts: SimOptions = {}): MockAgent {
  const agent = new MockAgent();
  agent.disableNetConnect();
  for (const origin of ORIGINS) {
    for (const method of ['GET', 'HEAD']) {
      const reply = agent.get(origin)
        .intercept({ path: () => true, method })
        .reply((o) => {
          const url = new URL(String(o.path), origin);
          if (opts.log) appendFileSync(opts.log, `${Date.now()} ${method} ${url.href}\n`);
          const a = opts.limited?.host === url.hostname
            ? { status: 429, type: 'text/plain', body: 'too many requests', headers: { 'retry-after': String(opts.limited.retryAfterS) } }
            : simAnswer(method, url);
          return { statusCode: a.status, data: a.body, responseOptions: { headers: { 'content-type': a.type, ...a.headers } } };
        });
      (opts.latencyMs ? reply.delay(opts.latencyMs) : reply).persist();
    }
  }
  return agent;
}

export interface SimRequest { at: number; method: string; url: string }

/** The requests logged to `log`, oldest first. */
export function simRequests(log: string): SimRequest[] {
  return readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => {
    const [at, method, url] = l.split(' ');
    return { at: Number(at), method: method!, url: url! };
  });
}
