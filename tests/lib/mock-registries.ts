// tests/lib/mock-registries.ts — the harness for in-process tests that answer
// registry requests with an undici MockAgent that refuses every connection it
// was not told to answer (tests/sources/registry-lookups.test.ts,
// tests/sources/retraction-signals.test.ts, tests/pass3-pdf-fetch.test.ts,
// tests/pass3-pdf-identity.test.ts, tests/http-binary-body.test.ts).
//
// Not a test file (the runner collects only *.test.ts).

import { beforeEach, afterEach, mock } from 'node:test';
import dns from 'node:dns';
import dnsPromises from 'node:dns/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { MockAgent, setGlobalDispatcher, getGlobalDispatcher, type Dispatcher } from 'undici';
import { _resetBucketsForTest } from '../../bin/lib/http.js';
import type { Pass3Result } from '../../bin/lib/verify/pass3.js';

const ENV_KEYS = ['PENSMITH_TEST_CASSETTES', 'PENSMITH_OFFLINE', 'PENSMITH_CONTACT_EMAIL', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA', 'HOME'];

export const JSON_HEADERS = { 'content-type': 'application/json' };
export const ATOM_HEADERS = { 'content-type': 'application/atom+xml; charset=utf-8' };
export const TEXT_HEADERS = { 'content-type': 'text/plain' };

/**
 * Around each test of the calling file: live mode with no contact address,
 * a fresh, empty HTTP cache under a `tmpPrefix` folder (so nothing cached
 * answers in place of a request), fresh rate-limit buckets, and a MockAgent
 * as the global dispatcher. Everything is put back, and the folder removed,
 * afterwards. Returns the current test's agent.
 */
export function useMockRegistries(tmpPrefix: string): () => MockAgent {
  const savedEnv: Record<string, string | undefined> = {};
  let prevDispatcher: Dispatcher;
  let agent: MockAgent | undefined;
  let data: string | undefined;

  beforeEach(() => {
    for (const k of ENV_KEYS) savedEnv[k] = process.env[k];
    delete process.env['PENSMITH_TEST_CASSETTES'];
    delete process.env['PENSMITH_OFFLINE'];
    delete process.env['PENSMITH_CONTACT_EMAIL'];
    data = mkdtempSync(path.join(tmpdir(), tmpPrefix));
    for (const k of ['XDG_DATA_HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA', 'HOME']) process.env[k] = data;
    _resetBucketsForTest();
    prevDispatcher = getGlobalDispatcher();
    agent = new MockAgent();
    agent.disableNetConnect();
    setGlobalDispatcher(agent);
  });

  afterEach(async () => {
    setGlobalDispatcher(prevDispatcher);
    await agent?.close();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    if (data) rmSync(data, { recursive: true, force: true });
    data = undefined;
  });

  return () => {
    if (!agent) throw new Error('useMockRegistries: no agent outside a test');
    return agent;
  };
}

/** Answer GET eutils esummary for `pmid` (and only that) with `status` and `body`. */
export function pubmedAnswers(
  agent: MockAgent,
  pmid: string,
  status: number,
  body: string,
  headers: Record<string, string> = JSON_HEADERS,
): void {
  agent.get('https://eutils.ncbi.nlm.nih.gov')
    .intercept({
      path: (p) => p.startsWith('/entrez/eutils/esummary.fcgi?') && p.includes(`id=${pmid}&`),
      method: 'GET',
    })
    .reply(status, body, { headers })
    .persist();
}

/** Answer GET export.arxiv.org/api/query?id_list=<id> (and only that) with `status` and `body`. */
export function arxivAnswers(
  agent: MockAgent,
  id: string,
  status: number,
  body: string,
  headers: Record<string, string> = ATOM_HEADERS,
): void {
  agent.get('https://export.arxiv.org')
    .intercept({ path: (p) => p === `/api/query?id_list=${encodeURIComponent(id)}`, method: 'GET' })
    .reply(status, body, { headers })
    .persist();
}

/**
 * An arXiv Atom feed holding the one preprint `id` (Tidal Heating in Icy Moons,
 * by Jane Roe), which gives `journalDoi` as the DOI of its journal version when
 * that is set.
 */
export function arxivFeed(id: string, journalDoi?: string): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">\n' +
    `  <entry>\n    <id>http://arxiv.org/abs/${id}v2</id>\n    <title>Tidal Heating in Icy Moons</title>\n` +
    '    <published>2018-11-02T10:00:00Z</published>\n    <updated>2019-01-20T10:00:00Z</updated>\n' +
    '    <author>\n      <name>Jane Roe</name>\n    </author>\n' +
    (journalDoi ? `    <arxiv:doi>${journalDoi}</arxiv:doi>\n` : '') +
    '  </entry>\n</feed>\n'
  );
}

/** Answer every OpenAlex DOI lookup with `urls` as the work's open-access PDF links, best first. */
export function listOaPdfs(agent: MockAgent, urls: readonly string[]): void {
  agent.get('https://api.openalex.org').intercept({ path: (p) => p.startsWith('/works/doi:'), method: 'GET' }).reply(200,
    JSON.stringify({
      id: 'https://openalex.org/W1',
      best_oa_location: { is_oa: true, pdf_url: urls[0] },
      locations: urls.slice(1).map((u) => ({ is_oa: true, pdf_url: u })),
    }),
    { headers: JSON_HEADERS }).persist();
}

/** What a DNS lookup answers: every address of the name. */
export type DnsAnswer = Array<{ address: string; family: number }>;

/**
 * Answer every DNS lookup in this process, the socket's own (dns.lookup) and
 * the promise API's alike, with `answer(hostname, n)`, where n counts the
 * lookups from 1. Undefined means the name does not resolve; a promise
 * answers when it settles (late, or never). The lookups are put back
 * afterwards.
 */
export async function withDns<T>(
  answer: (hostname: string, n: number) => DnsAnswer | undefined | Promise<DnsAnswer | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  let n = 0;
  const notFound = (hostname: string): Error =>
    Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND', hostname });
  type Cb = (err: Error | null, address?: string | DnsAnswer, family?: number) => void;
  const callbackLookup = mock.method(dns, 'lookup', (hostname: string, options: unknown, cb?: Cb) => {
    const done = (typeof options === 'function' ? options : cb) as Cb;
    const all = typeof options === 'object' && options !== null && (options as { all?: boolean }).all === true;
    const reply = (got: DnsAnswer | undefined): void => {
      if (!got) done(notFound(hostname));
      else if (all) done(null, got);
      else done(null, got[0]!.address, got[0]!.family);
    };
    const got = answer(hostname, ++n);
    if (got instanceof Promise) void got.then(reply, (err: Error) => done(err));
    else process.nextTick(() => reply(got));
  });
  const promiseLookup = mock.method(dnsPromises, 'lookup', async (hostname: string, options?: { all?: boolean }) => {
    const got = await answer(hostname, ++n);
    if (!got) throw notFound(hostname);
    return options?.all ? got : got[0];
  });
  syncBuiltinESMExports();
  try {
    return await fn();
  } finally {
    callbackLookup.mock.restore();
    promiseLookup.mock.restore();
    syncBuiltinESMExports();
  }
}

/**
 * `fn` run with DNS answering every host name with a public address: the
 * SSRF guard resolves a host name (arxiv.org) before a request, and a public
 * address answers in place of real DNS.
 */
export async function withPublicDns<T>(fn: () => Promise<T>): Promise<T> {
  return withDns(() => [{ address: '93.184.215.14', family: 4 }], fn);
}

/** Pass 3's verdicts and reasons, one per line, for an assertion's message. */
export const showPass3 = (results: readonly Pass3Result[]): string => results.map((r) => `${r.verdict}: ${r.reason}`).join('\n');
