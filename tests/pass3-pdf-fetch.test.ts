// tests/pass3-pdf-fetch.test.ts — how Pass 3 fetches an open-access PDF over
// the live transport (http.ts against an undici MockAgent).
//
// The PDF must arrive byte for byte: a real PDF's compressed streams do not
// survive a UTF-8 decode, and pdf.js then extracts nothing. A PDF is never
// written to the HTTP cache, which stores text. The link comes from a
// registry record, not from pensmith, so it is fetched as an untrusted URL:
// the SSRF guard refuses a private address, and a redirect is followed only
// through the same guard.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fsp from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runPass3, type Pass3Result } from '../bin/lib/verify/pass3.js';
import { _resetWarnedForTest } from '../bin/lib/http.js';
import { isBlockingVerdict } from '../bin/lib/verify/verdict-rows.js';
import { pensmithHttpCacheDir } from '../bin/lib/paths.js';
import { JSON_HEADERS, listOaPdfs, showPass3, useMockRegistries } from './lib/mock-registries.js';
import { ARXIV_ID, ARXIV_PDF, COPY_HEAD, arxivDoiPass3 } from './lib/arxiv-pass3.js';
import { runTogether } from './lib/pdf-labels.js';
import { textPdf } from './lib/pdf-fixture.js';
import { FAITHFUL_SENTENCE, VISIBLE_ISLANDS_CSL } from './lib/verify-cli.js';

// Live transport against a MockAgent with net connect disabled, not cassette
// replay, with an empty HTTP cache for each test.
const mockAgent = useMockRegistries('pensmith-pass3-fetch-');

const PDF = readFileSync(fileURLToPath(new URL('./fixtures/cassettes/oa-pdf/arxiv-2109.00022.pdf', import.meta.url)));
const DOI = '10.1234/abc';
// A public address written as an IP literal, so the SSRF guard needs no DNS.
const OA = 'https://93.184.215.14';

const DRAFT = [
  '# Results',
  '',
  'As the authors write, "In this paper, we study a relaxed version of this question by replacing holes with visible islands" [@k, p. 1].',
  '',
  'They also write that "In this paper, we study a stronger version of this question by replacing holes with visible islands" [@k, p. 1].',
  '',
].join('\n');
// The work the served PDF is: Pass 3 reads a PDF only as the work whose title and byline head it.
const BIB = new Map([['k', { DOI, ...VISIBLE_ISLANDS_CSL }]]);

interface Served {
  pdfUrl: string;
  /** Further PDF links OpenAlex lists after `pdfUrl`, best first. */
  morePdfUrls?: string[];
  /** The draft checked; DRAFT when not given. */
  draft?: string;
  /** The PDF Unpaywall names, when not `pdfUrl`. */
  unpaywallPdfUrl?: string;
  /** The contact email; null for none. */
  email?: string | null;
  routes: Record<string, (hits: number) => { statusCode: number; data: Buffer | string; headers: Record<string, string> }>;
}

/**
 * Run Pass 3 on DRAFT with OpenAlex and Unpaywall naming `pdfUrl` (or
 * `unpaywallPdfUrl`) as the open-access PDF, and `routes` answering on the OA
 * hosts. Returns the verdicts, how often each route and registry was asked,
 * and the HTTP cache files left.
 */
async function pass3With(s: Served): Promise<{ results: Pass3Result[]; hits: Record<string, number>; cacheFiles: string[] }> {
  if (s.email !== null) process.env['PENSMITH_CONTACT_EMAIL'] = s.email ?? 'test@example.org';
  _resetWarnedForTest();

  const agent = mockAgent();
  const hits: Record<string, number> = { unpaywall: 0 };
  listOaPdfs(agent, [s.pdfUrl, ...(s.morePdfUrls ?? [])]);
  agent.get('https://api.unpaywall.org').intercept({ path: (p) => p.startsWith('/v2/'), method: 'GET' }).reply(() => {
    hits['unpaywall']! += 1;
    const body = { doi: DOI, title: 'A Paper', year: 2020, is_oa: true, z_authors: [{ given: 'Ann', family: 'Smith' }], best_oa_location: { url_for_pdf: s.unpaywallPdfUrl ?? s.pdfUrl } };
    return { statusCode: 200, data: JSON.stringify(body), responseOptions: { headers: JSON_HEADERS } };
  }).persist();
  for (const [url, answer] of Object.entries(s.routes)) {
    const u = new URL(url);
    hits[url] = 0;
    agent.get(u.origin).intercept({ path: u.pathname, method: 'GET' }).reply(() => {
      hits[url]! += 1;
      const a = answer(hits[url]!);
      return { statusCode: a.statusCode, data: a.data, responseOptions: { headers: a.headers } };
    }).persist();
  }

  const results = await runPass3(s.draft ?? DRAFT, BIB);
  let cacheFiles: string[] = [];
  try {
    const dir = pensmithHttpCacheDir();
    cacheFiles = await Promise.all((await fsp.readdir(dir)).map((f) => fsp.readFile(path.join(dir, f), 'utf8')));
  } catch { /* no cache directory: nothing was cached */ }
  return { results, hits, cacheFiles };
}

const pdfRoute = (body: Buffer) => () => ({ statusCode: 200, data: body, headers: { 'content-type': 'application/pdf' } });
const pdf = pdfRoute(PDF);

test('pass 3: a real (compressed) PDF arrives byte for byte, so the misquotation is NOT_FOUND', async () => {
  const { results } = await pass3With({ pdfUrl: `${OA}/paper.pdf`, routes: { [`${OA}/paper.pdf`]: pdf } });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
});

// A server may label a real PDF with a type the HTTP cache treats as text
// (JavaScript, BibTeX, RIS). Only text/*, JSON and XML mean the body is not a
// PDF; the bytes are checked otherwise, so the misquotation still blocks.
for (const type of ['application/javascript', 'application/x-bibtex', 'application/x-research-info-systems']) {
  test(`pass 3: a real PDF served as ${type} is still read, so the misquotation is NOT_FOUND`, async () => {
    const { results } = await pass3With({
      pdfUrl: `${OA}/paper.pdf`,
      routes: { [`${OA}/paper.pdf`]: () => ({ statusCode: 200, data: PDF, headers: { 'content-type': type } }) },
    });
    assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
  });
}

for (const type of ['text/plain', 'application/json']) {
  test(`pass 3: a body served as ${type} is not read as a PDF, even when it starts with the PDF header`, async () => {
    const { results } = await pass3With({
      pdfUrl: `${OA}/paper.pdf`,
      email: null,
      routes: { [`${OA}/paper.pdf`]: () => ({ statusCode: 200, data: PDF, headers: { 'content-type': type } }) },
    });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'PDF_UNAVAILABLE'], showPass3(results));
    assert.ok(results[0]!.reason.includes(`served ${type} rather than a PDF`), results[0]!.reason);
  });
}

test('pass 3: the PDF is never written to the HTTP cache', async () => {
  const { results, cacheFiles } = await pass3With({ pdfUrl: `${OA}/paper.pdf`, routes: { [`${OA}/paper.pdf`]: pdf } });
  assert.ok(results.length > 0);
  assert.deepEqual(cacheFiles.filter((f) => f.includes('%PDF') || /application\/pdf/.test(f)), [], 'no cached PDF');
});

test('pass 3: a redirect from the open-access link is followed to the PDF', async () => {
  const { results, hits } = await pass3With({
    pdfUrl: `${OA}/download`,
    routes: {
      [`${OA}/download`]: () => ({ statusCode: 302, data: '', headers: { location: `${OA}/files/paper.pdf` } }),
      [`${OA}/files/paper.pdf`]: pdf,
    },
  });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
  assert.ok(hits[`${OA}/files/paper.pdf`]! >= 1);
});

test('pass 3: an open-access link to a private address is refused before any request', async () => {
  const { results, hits } = await pass3With({ pdfUrl: 'http://127.0.0.1:9/paper.pdf', routes: { 'http://127.0.0.1:9/paper.pdf': pdf } });
  assert.equal(hits['http://127.0.0.1:9/paper.pdf'], 0, 'the private address was never asked');
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'PDF_UNAVAILABLE'], showPass3(results));
});

test('pass 3: a redirect to a private address is refused', async () => {
  const { results, hits } = await pass3With({
    pdfUrl: `${OA}/download`,
    routes: {
      [`${OA}/download`]: () => ({ statusCode: 302, data: '', headers: { location: 'http://127.0.0.1:9/paper.pdf' } }),
      'http://127.0.0.1:9/paper.pdf': pdf,
    },
  });
  assert.equal(hits['http://127.0.0.1:9/paper.pdf'], 0, 'the private address was never asked');
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'PDF_UNAVAILABLE'], showPass3(results));
});

// Any 3xx that names a location is a redirect to the PDF, a 304 included:
// Pass 3 asks for no cached copy, so a 304 is the host's own way of sending
// it on. Stopping there would leave the misquotation unchecked, a
// non-blocking PDF_UNAVAILABLE in place of a blocking NOT_FOUND.
test('pass 3: a 304 that names a location is followed to the PDF, so the misquotation is NOT_FOUND', async () => {
  const { results, hits } = await pass3With({
    pdfUrl: `${OA}/download`,
    routes: {
      [`${OA}/download`]: () => ({ statusCode: 304, data: '', headers: { location: `${OA}/files/paper.pdf` } }),
      [`${OA}/files/paper.pdf`]: pdf,
    },
  });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
  assert.ok(isBlockingVerdict(results[1]!.verdict), 'the misquotation blocks compile and export');
  assert.ok(hits[`${OA}/files/paper.pdf`]! >= 1, 'the PDF the 304 names was read');
});

// A redirect Pass 3 cannot follow reads PDF_UNAVAILABLE, and the reason the
// verification record keeps says why in Pass 3's own words.
for (const [what, status, location, reason] of [
  ['answers 302 with no location', 302, undefined, 'HTTP 302 without a location'],
  ['answers 304 with no location', 304, undefined, 'HTTP 304 without a location'],
  ['redirects to a location that cannot be read', 302, 'http://[', 'a redirect to an unreadable location'],
  ['redirects away from http(s)', 302, 'ftp://93.184.215.14/paper.pdf', 'a redirect away from http(s)'],
  ['redirects to itself', 302, `${OA}/download`, 'too many redirects'],
] as const) {
  test(`pass 3: an open-access link that ${what} reads PDF_UNAVAILABLE, with the reason "${reason}"`, async () => {
    const { results } = await pass3With({
      pdfUrl: `${OA}/download`,
      email: null,
      routes: { [`${OA}/download`]: () => ({ statusCode: status, data: '', headers: location === undefined ? {} : { location } }) },
    });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'PDF_UNAVAILABLE'], showPass3(results));
    assert.equal(results[0]!.reason,
      `PDF fetch/parse failed: ${OA}/download: ${reason}; set PENSMITH_CONTACT_EMAIL so Unpaywall can be asked too`);
  });
}

// OpenAlex may list only links that fail (a login page, a 404). Unpaywall
// often knows another copy, so with a contact email it is asked then too.
const login = () => ({ statusCode: 200, data: '<!doctype html><title>Sign in</title>', headers: { 'content-type': 'text/html' } });

test('pass 3: when every OpenAlex link fails, Unpaywall is asked for another', async () => {
  const { results, hits } = await pass3With({
    pdfUrl: `${OA}/login`,
    unpaywallPdfUrl: `${OA}/paper.pdf`,
    routes: { [`${OA}/login`]: login, [`${OA}/paper.pdf`]: pdf },
  });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
  assert.ok(hits[`${OA}/login`]! >= 1, 'the OpenAlex link was tried first');
});

test('pass 3: when every OpenAlex link fails and no contact email is set, the reason says Unpaywall was not asked', async () => {
  const { results, hits } = await pass3With({
    pdfUrl: `${OA}/login`,
    unpaywallPdfUrl: `${OA}/paper.pdf`,
    email: null,
    routes: { [`${OA}/login`]: login, [`${OA}/paper.pdf`]: pdf },
  });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'PDF_UNAVAILABLE'], showPass3(results));
  assert.equal(hits['unpaywall'], 0);
  assert.match(results[0]!.reason, /served text\/html rather than a PDF/);
  assert.match(results[0]!.reason, /PENSMITH_CONTACT_EMAIL/);
});

// pdf.js rejects a damaged PDF asynchronously, and an unhandled rejection
// would end the verify run. A damaged PDF must read as no source text, with
// nothing left unhandled.
const DAMAGED: Record<string, Buffer> = {
  truncated: PDF.subarray(0, Math.floor(PDF.length / 3)),
  'garbage after the header': Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37 + 11) % 256))]),
  'header only': Buffer.from('%PDF-1.4\n%%EOF\n'),
};

for (const [what, bytes] of Object.entries(DAMAGED)) {
  test(`pass 3: a damaged PDF (${what}) reads PDF_UNAVAILABLE, and nothing is left unhandled`, async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown): void => { unhandled.push(err); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const { results } = await pass3With({
        pdfUrl: `${OA}/damaged.pdf`,
        routes: { [`${OA}/damaged.pdf`]: pdfRoute(bytes) },
      });
      assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'PDF_UNAVAILABLE'], showPass3(results));
      assert.match(results[0]!.reason, /could not be read/);
      // Let any rejection pdf.js left behind surface before checking.
      await new Promise((r) => setTimeout(r, 50));
      assert.deepEqual(unhandled, []);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
}

// Each quotation reads the best-ranked copy it can reach. A link that failed
// for one quotation (a 403, a timeout) is asked again for the next, and a
// quotation found only in that copy is checked against it, not against the
// lower-ranked copy an earlier quotation fell back to. Both copies are the
// work's: its version of record and its preprint, which words one sentence
// differently.
const VOR = textPdf([...COPY_HEAD, 'In this paper, we study a relaxed version of this question by replacing holes with visible islands.']);
const PREPRINT = textPdf([...COPY_HEAD, 'Here we study a weaker form of this question, replacing holes by visible islands.']);

test('pass 3: a link that failed for one quotation is asked again for the next quotation of the same work', async () => {
  const draft = [
    '# Results',
    '',
    'The preprint says "Here we study a weaker form of this question, replacing holes by visible islands" [@k, p. 1].',
    '',
    'The published version says "In this paper, we study a relaxed version of this question by replacing holes with visible islands" [@k, p. 1].',
    '',
  ].join('\n');
  const { results, hits } = await pass3With({
    pdfUrl: `${OA}/vor.pdf`,
    morePdfUrls: [`${OA}/preprint.pdf`],
    email: null,
    draft,
    routes: {
      // Refused once, then served.
      [`${OA}/vor.pdf`]: (n) => (n === 1 ? { statusCode: 403, data: '', headers: { 'content-type': 'text/html' } } : { statusCode: 200, data: VOR, headers: { 'content-type': 'application/pdf' } }),
      [`${OA}/preprint.pdf`]: pdfRoute(PREPRINT),
    },
  });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'OK'], showPass3(results));
  assert.match(results[0]!.reason, /preprint\.pdf/);
  assert.match(results[1]!.reason, /vor\.pdf/);
  assert.equal(hits[`${OA}/vor.pdf`], 2, 'the failed link was asked again');
  assert.equal(hits[`${OA}/preprint.pdf`], 1);
});

// A supplement that prints the work's title and byline and sets its own label
// under them is not the work, whichever copy the registry lists first: the
// work's real sentence is found in the article, and not refused against the
// supplement (nor the sentence the supplement does not print passed on it).
const ISLANDS_DRAFT = `# Results\n\nThe authors write "${FAITHFUL_SENTENCE}" [@k, p. 1].\n`;
const ISLANDS_ARTICLE = textPdf([...COPY_HEAD, `${FAITHFUL_SENTENCE}.`]);
const ISLANDS_SUPPLEMENT = (label: string): Buffer =>
  textPdf([COPY_HEAD[0]!, COPY_HEAD[1]!, label, COPY_HEAD[2]!, 'Table S1 lists the sample coverage for each county in the study.']);

// The label can be run together, as a PDF whose extraction runs its words
// together prints it ("PeerReviewFile").
const SUPPLEMENT_LABELS = ['Supplementary Material', 'Online Appendix', 'Supporting Information', 'Peer Review File', 'Response to Reviewers'];
for (const label of [...SUPPLEMENT_LABELS, ...SUPPLEMENT_LABELS.map(runTogether)]) {
  for (const [order, urls] of [['first', ['supp', 'article']], ['second', ['article', 'supp']]] as const) {
    test(`pass 3: a supplement headed "${label}" under its title and byline, listed ${order}, does not stand for the article`, async () => {
      const { results, hits } = await pass3With({
        pdfUrl: `${OA}/${urls[0]}.pdf`,
        morePdfUrls: [`${OA}/${urls[1]}.pdf`],
        email: null,
        draft: ISLANDS_DRAFT,
        routes: {
          [`${OA}/supp.pdf`]: pdfRoute(ISLANDS_SUPPLEMENT(label)),
          [`${OA}/article.pdf`]: pdfRoute(ISLANDS_ARTICLE),
        },
      });
      assert.deepEqual(results.map((r) => r.verdict), ['OK'], showPass3(results));
      assert.match(results[0]!.reason, /article\.pdf$/);
      assert.ok(hits[`${OA}/article.pdf`]! >= 1, 'the article was read');
    });
  }
}

// A peer review file that prints the work's title and byline, and then its
// reviewers' sentences, is no copy of the work: a sentence of it, put to the
// work, is not verified as the work's own, whether its label is spaced or not.
for (const label of ['Peer Review File', 'PeerReviewFile', 'Supplementary Material', 'SupplementaryMaterial']) {
  test(`pass 3: a sentence of a "${label}" served alone is not verified as the work's own`, async () => {
    const reviewers = 'The reviewer notes that the argument proves a stronger version of this question than the authors claim.';
    const { results } = await pass3With({
      pdfUrl: `${OA}/review.pdf`,
      email: null,
      draft: `# Results\n\nThe reviewer writes "${reviewers.replace(/\.$/, '')}" [@k, p. 1].\n`,
      routes: { [`${OA}/review.pdf`]: pdfRoute(textPdf([COPY_HEAD[0]!, COPY_HEAD[1]!, label, COPY_HEAD[2]!, reviewers])) },
    });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  });
}

// A PDF that reads as scanned images, with no text to check, is a failure
// like any other: it is not kept for the run, so the next quotation of the
// same work fetches the link again. When the host then serves the work's text
// (an image-only placeholder first, the real PDF after), the misquotation is
// checked against that text and NOT_FOUND, not passed as TEXT_UNAVAILABLE.
test('pass 3: a PDF that was scanned images for one quotation is fetched again for the next, so the misquotation is NOT_FOUND', async (t) => {
  t.mock.method(console, 'warn', () => {}); // extractPdfText's image-only WARN
  const scan = textPdf('Fig. 1');
  const { results, hits } = await pass3With({
    pdfUrl: `${OA}/scan.pdf`,
    email: null,
    routes: {
      [`${OA}/scan.pdf`]: (n) => ({ statusCode: 200, data: n === 1 ? scan : PDF, headers: { 'content-type': 'application/pdf' } }),
    },
  });
  assert.deepEqual(results.map((r) => r.verdict), ['TEXT_UNAVAILABLE', 'NOT_FOUND'], showPass3(results));
  assert.match(results[0]!.reason, /scan\.pdf: the PDF appears to be scanned images, with no text to check/);
  assert.match(results[1]!.reason, /checked against the OA PDF https:\/\/93\.184\.215\.14\/scan\.pdf$/);
  assert.equal(hits[`${OA}/scan.pdf`], 2, 'the scanned PDF was fetched again');
});

// OpenAlex lists an arXiv preprint's PDF at the very address Pass 3 reads the
// work's arXiv PDF from (https://arxiv.org/pdf/<id>). When that link fails as
// the DOI's (an HTML page, a 404), arXiv's PDF is still asked for as the
// arXiv ID's: one failed answer must not leave a misquotation unchecked. A
// PDF already read is not fetched again.
const MISQUOTE = '# Results\n\nThey write that "In this paper, we study a stronger version of this question by replacing holes with visible islands" [@k, p. 1].\n';

test('pass 3: arXiv\'s PDF that failed as the DOI\'s open-access link is asked for again as the arXiv ID\'s, so the misquotation is NOT_FOUND', async () => {
  const { results, hits } = await arxivDoiPass3(mockAgent(), MISQUOTE, (n) => (n === 1 ? login() : pdf()));
  assert.deepEqual(results.map((r) => r.verdict), ['NOT_FOUND'], showPass3(results));
  assert.match(results[0]!.reason, /checked against the arXiv PDF https:\/\/arxiv\.org\/pdf\/2109\.00022$/);
  assert.equal(hits, 2, 'arXiv was asked again');
});

test('pass 3: when arXiv\'s PDF fails as the DOI\'s link and as the arXiv ID\'s, the reason names both', async () => {
  const { results, hits } = await arxivDoiPass3(mockAgent(), MISQUOTE, () => ({ statusCode: 404, data: '', headers: { 'content-type': 'text/html' } }));
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.equal(hits, 2);
  assert.equal(results[0]!.reason,
    `PDF fetch/parse failed: ${ARXIV_PDF}: HTTP 404; set PENSMITH_CONTACT_EMAIL so Unpaywall can be asked too; ` +
    `the arXiv PDF of ${ARXIV_ID} could not be read: ${ARXIV_PDF}: HTTP 404`);
});

test('pass 3: arXiv\'s PDF read as the DOI\'s open-access link is not fetched again', async () => {
  const { results, hits } = await arxivDoiPass3(mockAgent(), DRAFT, pdf);
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
  assert.match(results[0]!.reason, /checked against the OA PDF https:\/\/arxiv\.org\/pdf\/2109\.00022$/);
  assert.equal(hits, 1);
});

// The harness removes each test's HTTP cache folder after the test.
let previousCacheHome: string | undefined;

test('pass 3 fetch tests: each test has its own HTTP cache folder', () => {
  previousCacheHome = process.env['XDG_CACHE_HOME'];
  assert.ok(previousCacheHome && existsSync(previousCacheHome));
});

test('pass 3 fetch tests: the previous test\'s HTTP cache folder is gone', (t) => {
  if (!previousCacheHome) return t.skip('the previous test did not run');
  assert.notEqual(process.env['XDG_CACHE_HOME'], previousCacheHome);
  assert.equal(existsSync(previousCacheHome), false, `${previousCacheHome} was left behind`);
});
