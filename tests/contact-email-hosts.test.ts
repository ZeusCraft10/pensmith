// tests/contact-email-hosts.test.ts — where PENSMITH_CONTACT_EMAIL goes.
//
// The contact address is for the registries whose polite pools ask for one
// (Crossref, OpenAlex, Unpaywall, NCBI's E-utilities). It used to ride in the
// User-Agent of every request: DuckDuckGo searches for phrases of the paper,
// the GPTZero POST of its text, publisher and PDF hosts a registry record
// points to, and pages named to `pensmith add <url>`. Every host here is
// answered by an undici MockAgent that refuses real connections, and the
// address is a reserved .invalid one, so nothing real is sent anywhere.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONTACT_EMAIL_HOSTS, fetch, fetchFollowingRedirects, _resetWarnedForTest, type HttpSource } from '../bin/lib/http.js';
import { VERSION } from '../bin/lib/version.generated.js';
import { runPlagiarism } from '../bin/lib/plagiarism.js';
import { scoreHonestyWithOptions } from '../bin/lib/honesty.js';
import { workText } from '../bin/lib/verify/source-text.js';
import { lookupDoi as lookupCrossref } from '../bin/lib/sources/crossref.js';
import { lookupOaPdfs as lookupOpenAlexPdfs } from '../bin/lib/sources/openalex.js';
import { lookupOaPdfs as lookupUnpaywallPdfs } from '../bin/lib/sources/unpaywall.js';
import { JSON_HEADERS, useMockRegistries, withPublicDns } from './lib/mock-registries.js';

const mockAgent = useMockRegistries('pensmith-contact-');

const PROBE = 'probe@example.invalid';
const WITH_EMAIL = `pensmith/${VERSION} (${PROBE})`;
const PLAIN = `pensmith/${VERSION}`;

interface Seen {
  method: string;
  path: string;
  headers: Record<string, string>;
}

/** Answer every request to `origin` with `status` and `body`, recording each. */
function record(agent: ReturnType<typeof mockAgent>, origin: string, seen: Map<string, Seen[]>, status = 200, body = '{}', headers: Record<string, string> = JSON_HEADERS): void {
  seen.set(origin, []);
  agent.get(origin).intercept({ path: () => true, method: () => true }).reply((opts) => {
    const h: Record<string, string> = {};
    for (const [k, v] of Object.entries((opts.headers ?? {}) as Record<string, string>)) h[k.toLowerCase()] = String(v);
    seen.get(origin)!.push({ method: opts.method, path: opts.path, headers: h });
    return { statusCode: status, data: body, responseOptions: { headers } };
  }).persist();
}

/** Assert that nothing `origin` was sent carries the probe address, and its User-Agent is the plain one. */
function noAddress(seen: Map<string, Seen[]>, origin: string): void {
  const reqs = seen.get(origin) ?? [];
  assert.ok(reqs.length > 0, `${origin} was asked`);
  for (const r of reqs) {
    assert.equal(r.headers['user-agent'], PLAIN, `${origin}${r.path}`);
    assert.ok(!JSON.stringify(r).includes('probe'), `${origin} was sent the address: ${JSON.stringify(r)}`);
  }
}

function withAddress(seen: Map<string, Seen[]>, origin: string): void {
  const reqs = seen.get(origin) ?? [];
  assert.ok(reqs.length > 0, `${origin} was asked`);
  for (const r of reqs) assert.equal(r.headers['user-agent'], WITH_EMAIL, `${origin}${r.path}`);
}

test('http.ts puts the contact address in the User-Agent only for the polite-pool registries, host by host', async () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = PROBE;
  const agent = mockAgent();
  const seen = new Map<string, Seen[]>();
  const asks: Array<[url: string, source: HttpSource, polite: boolean]> = [
    ['https://api.crossref.org/works/10.1000%2Fx', 'crossref', true],
    ['https://api.openalex.org/works/doi:10.1000/x', 'openalex', true],
    ['https://api.unpaywall.org/v2/10.1000%2Fx', 'unpaywall', true],
    ['https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=1&retmode=json', 'pubmed', true],
    ['https://api.datacite.org/dois/10.1000%2Fx', 'datacite', false],
    ['https://doi.org/10.1000/x', 'doi', false],
    ['https://export.arxiv.org/api/query?id_list=2003.02433', 'arxiv', false],
    ['https://openlibrary.org/isbn/9780306406157.json', 'openlibrary', false],
    ['https://api.semanticscholar.org/graph/v1/paper/search?query=x', 'semanticscholar', false],
    // A registry's name inside another host's is not that registry.
    ['https://api.crossref.org.mirror.example/works/x', 'generic', false],
    ['https://pubmed.ncbi.nlm.nih.gov/1/', 'generic', false],
  ];
  for (const [url] of asks) record(agent, new URL(url).origin, seen);
  await withPublicDns(async () => {
    for (const [url, source] of asks) await fetch(url, { source, noCache: true });
  });
  for (const [url, , polite] of asks) {
    const origin = new URL(url).origin;
    if (polite) withAddress(seen, origin);
    else noAddress(seen, origin);
  }
  assert.deepEqual([...CONTACT_EMAIL_HOSTS].sort(), ['api.crossref.org', 'api.openalex.org', 'api.unpaywall.org', 'eutils.ncbi.nlm.nih.gov']);
});

test('the address goes in the query as `mailto` to Crossref and OpenAlex and as `email` to Unpaywall, and the README row says so', async () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = PROBE;
  const agent = mockAgent();
  const seen = new Map<string, Seen[]>();
  for (const origin of ['https://api.crossref.org', 'https://api.openalex.org', 'https://api.unpaywall.org']) record(agent, origin, seen);
  await withPublicDns(async () => {
    await lookupCrossref('10.1000/x');
    await lookupOpenAlexPdfs('10.1000/x');
    await lookupUnpaywallPdfs('10.1000/x');
  });
  // The query parameter each polite-pool registry is given, read off the requests made.
  const parameterOf = (origin: string): string[] =>
    [...new Set((seen.get(origin) ?? []).flatMap((r) => [...new URL(r.path, origin).searchParams].filter(([, v]) => v === PROBE).map(([k]) => k)))];
  assert.deepEqual(parameterOf('https://api.crossref.org'), ['mailto']);
  assert.deepEqual(parameterOf('https://api.openalex.org'), ['mailto']);
  assert.deepEqual(parameterOf('https://api.unpaywall.org'), ['email']);
  const readme = readFileSync(fileURLToPath(new URL('../docs/guide/configuration.md', import.meta.url)), 'utf8');
  const row = readme.split('\n').find((line) => line.startsWith('| `PENSMITH_CONTACT_EMAIL`'));
  assert.ok(row, 'the README has a row for PENSMITH_CONTACT_EMAIL');
  assert.match(row, /Crossref and OpenAlex also as a `mailto` parameter/);
  assert.match(row, /Unpaywall as an `email` parameter/);
});

test('the DuckDuckGo phrase searches never carry the contact address', async () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = PROBE;
  const seen = new Map<string, Seen[]>();
  record(mockAgent(), 'https://html.duckduckgo.com', seen, 200, '<html><body>No results.</body></html>', { 'content-type': 'text/html' });
  const draft = 'Glaciers in the northern ranges retreated faster than any survey had predicted for that decade.\n\n' +
    'Meltwater channels carved unusual braided patterns across the lower outwash plains every summer.\n';
  const results = await runPlagiarism(draft);
  assert.ok(results.length > 0);
  noAddress(seen, 'https://html.duckduckgo.com');
});

test('the GPTZero POST of the paper text never carries the contact address', async () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = PROBE;
  const saved = process.env['GPTZERO_API_KEY'];
  process.env['GPTZERO_API_KEY'] = 'gptzero-dummy-key';
  const paper = mkdtempSync(path.join(tmpdir(), 'pensmith-contact-paper-'));
  mkdirSync(path.join(paper, '.paper'), { recursive: true });
  const seen = new Map<string, Seen[]>();
  record(mockAgent(), 'https://api.gptzero.me', seen, 200, JSON.stringify({ documents: [{ completely_generated_prob: 0.1 }] }));
  try {
    await scoreHonestyWithOptions('Some paper text to score.', { consentGranted: true, disclosed: true, paperRoot: paper });
  } finally {
    if (saved === undefined) delete process.env['GPTZERO_API_KEY'];
    else process.env['GPTZERO_API_KEY'] = saved;
    rmSync(paper, { recursive: true, force: true });
  }
  assert.equal(seen.get('https://api.gptzero.me')![0]?.method, 'POST');
  noAddress(seen, 'https://api.gptzero.me');
});

test('a page named to add <url>, and every redirect it takes, never carries the contact address', async () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = PROBE;
  const agent = mockAgent();
  const seen = new Map<string, Seen[]>();
  record(agent, 'https://journal.example', seen, 301, '', { location: 'https://publisher.example/article/1' });
  record(agent, 'https://publisher.example', seen, 200, '<html><head><title>A</title></head></html>', { 'content-type': 'text/html' });
  const got = await withPublicDns(() => fetchFollowingRedirects('https://journal.example/a/1'));
  assert.equal(got.url, 'https://publisher.example/article/1');
  noAddress(seen, 'https://journal.example');
  noAddress(seen, 'https://publisher.example');
});

test('Pass 3 asks OpenAlex and Unpaywall with the address, and the PDF hosts they name, and arXiv, without it', async () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = PROBE;
  const agent = mockAgent();
  const seen = new Map<string, Seen[]>();
  record(agent, 'https://api.openalex.org', seen, 200, JSON.stringify({ id: 'https://openalex.org/W1', best_oa_location: { is_oa: true, pdf_url: 'https://pdfs.publisher.example/p.pdf' }, locations: [] }));
  record(agent, 'https://api.unpaywall.org', seen, 200, JSON.stringify({ doi: '10.1000/x', is_oa: true, best_oa_location: { url_for_pdf: 'https://repository.example/q.pdf' } }));
  record(agent, 'https://pdfs.publisher.example', seen, 404, 'gone', { 'content-type': 'text/plain' });
  record(agent, 'https://repository.example', seen, 404, 'gone', { 'content-type': 'text/plain' });
  record(agent, 'https://arxiv.org', seen, 404, 'gone', { 'content-type': 'text/plain' });
  const got = await withPublicDns(() => workText({ doi: '10.1000/x', arxiv: '2003.02433' }, { title: 'A Paper', names: [{ family: 'Smith' }] }, new Map()));
  assert.equal(got.kind, 'none');
  withAddress(seen, 'https://api.openalex.org');
  withAddress(seen, 'https://api.unpaywall.org');
  noAddress(seen, 'https://pdfs.publisher.example');
  noAddress(seen, 'https://repository.example');
  noAddress(seen, 'https://arxiv.org');
});

test('with no contact address set, only a polite-pool registry gets the no-contact User-Agent and the one warning', async () => {
  delete process.env['PENSMITH_CONTACT_EMAIL'];
  _resetWarnedForTest();
  const agent = mockAgent();
  const seen = new Map<string, Seen[]>();
  record(agent, 'https://doi.org', seen);
  record(agent, 'https://api.crossref.org', seen);
  const err = process.stderr.write.bind(process.stderr);
  let stderr = '';
  process.stderr.write = ((c: string | Uint8Array) => { stderr += String(c); return true; }) as typeof process.stderr.write;
  try {
    await fetch('https://doi.org/10.1000/x', { source: 'doi', noCache: true });
    assert.equal(stderr, '', 'a host that does not ask for an address is no reason to warn');
    await fetch('https://api.crossref.org/works/x', { source: 'crossref', noCache: true });
    await fetch('https://api.crossref.org/works/y', { source: 'crossref', noCache: true });
  } finally {
    process.stderr.write = err;
  }
  assert.equal(seen.get('https://doi.org')![0]!.headers['user-agent'], PLAIN);
  assert.equal(seen.get('https://api.crossref.org')![0]!.headers['user-agent'], `pensmith/${VERSION} (no-contact)`);
  assert.equal(stderr.match(/PENSMITH_CONTACT_EMAIL is not set/g)?.length, 1, stderr);
});

test('PRIVACY.md names exactly the hosts the contact address is sent to', () => {
  const privacy = readFileSync(fileURLToPath(new URL('../PRIVACY.md', import.meta.url)), 'utf8');
  const para = privacy.split(/\n\s*\n/).find((p) => /^When `PENSMITH_CONTACT_EMAIL` is set/.test(p));
  assert.ok(para, 'PRIVACY.md has a paragraph on the contact address');
  const named = [...para.matchAll(/`([a-z0-9.-]+\.[a-z]{2,})`/g)].map((m) => m[1]!);
  assert.deepEqual([...new Set(named)].sort(), [...CONTACT_EMAIL_HOSTS].sort());
  assert.match(para, /\bonly\b/);
  assert.match(para, /DuckDuckGo/);
  assert.match(para, /GPTZero/);
});
