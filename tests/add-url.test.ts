// tests/add-url.test.ts — `pensmith add <url>` takes only the DOI the page names as its own.
//
// add <url> took the first DOI-shaped text anywhere on a page with no
// citation_doi meta tag (a news item, a reference, a sidebar) and filed that
// work, exit 0: a page about one paper added another, self-consistent, so
// Pass 1 could never catch it. It scraped error pages too, and a handle in
// dc.identifier before citation_doi made it refuse a page that names its DOI.
// It made one request and did not follow redirects, so an article link pasted
// as http://, or one a publisher sends on, read as "the page names no DOI".
// Each case runs the real CLI on synthetic recorded pages
// (cassettes/web/synthetic-add-url-own-doi.json) and the recorded registry
// answers; the redirect guard runs against a MockAgent on the live transport.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './lib/export-fixture.js';
import { useMockRegistries } from './lib/mock-registries.js';
import { fetchFollowingRedirects, RedirectNotFollowedError, SsrfBlockedError } from '../bin/lib/http.js';

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-add-url-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  return root;
}

const bibOf = (root: string): string => readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');

test('add <url> of a page whose only DOIs are other works\' is refused, and nothing is added', () => {
  const root = project();
  const r = cli(root, ['add', 'https://example.org/pensmith-page-cites-a-doi', '--yolo']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /the page names no DOI of its own/, r.out);
  assert.match(r.out, /pensmith add <doi>/, r.out);
  assert.doesNotMatch(r.out, /aspelmeyer|nphys1170.*added/i, r.out);
  assert.equal(existsSync(join(root, '.paper', 'CITATIONS.bib')), false, 'nothing was written');
});

test('add <url> follows a redirect and takes the DOI the page\'s citation metadata names, after a handle in dc.identifier', () => {
  const root = project();
  const r = cli(root, ['add', 'http://example.org/pensmith-numpy-article', '--yolo']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /added vanderwalt2011/, r.out);
  assert.match(bibOf(root), /doi = \{10\.1109\/mcse\.2011\.37\}/);
  assert.doesNotMatch(bibOf(root), /nphys1170/, 'not the DOI cited in the page body');
});

test('add <url> reads the article\'s own DOI from JSON-LD, not a cited work\'s nested in it', () => {
  const root = project();
  const r = cli(root, ['add', 'https://example.org/pensmith-numpy-jsonld', '--yolo']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /added vanderwalt2011/, r.out);
  assert.doesNotMatch(bibOf(root), /nphys1170/);
});

for (const [what, url, why] of [
  ['names two different DOIs in its metadata', 'https://example.org/pensmith-two-dois', /names more than one DOI \(10\.1109\/mcse\.2011\.37, 10\.1038\/nphys1170\)/],
  ['is titled otherwise than its DOI\'s record', 'https://example.org/pensmith-wrong-title', /the page is titled "Arrays of Telescopes for Numerical Astronomy"/],
  ['answers 404, whatever its error page says', 'https://example.org/pensmith-gone', /the page answered HTTP 404/],
  ['redirects without end', 'https://example.org/pensmith-redirect-loop', /more than 5 redirects/],
] as const) {
  test(`add <url> of a page that ${what} is refused`, () => {
    const root = project();
    const r = cli(root, ['add', url, '--yolo']);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, why, r.out);
    assert.match(r.out, /Source NOT added/, r.out);
    assert.equal(existsSync(join(root, '.paper', 'CITATIONS.bib')), false, 'nothing was written');
  });
}

// Live transport against a MockAgent: every hop is fetched as an untrusted URL.
const mockAgent = useMockRegistries('pensmith-add-url-redirects-');
// A public address written as an IP literal, so the SSRF guard needs no DNS.
const PUBLIC = 'http://93.184.215.14';

test('a redirect to a private address is refused before it is asked, and one to a public page is followed', async () => {
  const agent = mockAgent();
  const asked: string[] = [];
  const route = (origin: string, path: string, status: number, headers: Record<string, string>, data = ''): void => {
    agent.get(origin).intercept({ path, method: 'GET' }).reply(() => {
      asked.push(`${origin}${path}`);
      return { statusCode: status, data, responseOptions: { headers } };
    }).persist();
  };
  route(PUBLIC, '/to-private', 302, { location: 'http://127.0.0.1:9/admin' });
  route('http://127.0.0.1:9', '/admin', 200, { 'content-type': 'text/html' }, 'secret');
  await assert.rejects(fetchFollowingRedirects(`${PUBLIC}/to-private`, { noCache: true }), SsrfBlockedError);
  assert.deepEqual(asked, [`${PUBLIC}/to-private`], 'the private address was never asked');

  route(PUBLIC, '/old', 301, { location: '/new' });
  route(PUBLIC, '/new', 200, { 'content-type': 'text/html' }, '<html></html>');
  const { response, url } = await fetchFollowingRedirects(`${PUBLIC}/old`, { noCache: true });
  assert.equal(response.status, 200);
  assert.equal(url, `${PUBLIC}/new`);

  route(PUBLIC, '/nowhere', 302, {});
  await assert.rejects(fetchFollowingRedirects(`${PUBLIC}/nowhere`, { noCache: true }), (err: Error) => {
    assert.ok(err instanceof RedirectNotFollowedError);
    assert.match(err.message, /HTTP 302 with no location/);
    return true;
  });
});
