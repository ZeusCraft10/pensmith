// tests/pass3-pdf-identity.test.ts — Pass 3 reads an open-access PDF as a
// work's text only when the PDF is that work.
//
// A registry can list for a DOI a PDF that is another work. OpenAlex's only
// open-access PDF for the Elsevier chapter 10.1016/B978-0-12-819178-1.00052-6
// (Pesapane et al., "Regulatory issues for artificial intelligence in
// radiology") is Ryan Calo's law review essay "Artificial Intelligence Policy:
// A Primer and Roadmap"; a 1921 Nature letter's PDF is the whole page, which
// it shares with its neighbours; a Food Policy article's best link is its
// online appendix. Pass 3 matched quotations against whatever PDF came back,
// so Calo's sentence cited to Pesapane verified OK and was exported, a
// neighbouring letter's sentence verified as Jeffreys's, and a real quotation
// from the article was refused as NOT_FOUND against the appendix. A PDF whose
// opening does not print the cited work's title with its byline is not that
// work: no quotation is checked against it, and with no other copy the
// quotation is unverifiable (PDF_UNAVAILABLE), never OK and never NOT_FOUND.
//
// The PDFs are built from the title blocks of those real PDFs and the
// sentences quoted from them (the PDFs themselves are not freely licensed).
// The registries answer on the live request path from an undici MockAgent;
// the last test runs the real `pensmith verify` on recorded answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runPass3, type Pass3Result } from '../bin/lib/verify/pass3.js';
import { parseBibForPass1 } from '../bin/lib/verify/pass1.js';
import { _resetWarnedForTest } from '../bin/lib/http.js';
import { JSON_HEADERS, useMockRegistries } from './lib/mock-registries.js';
import { textPdf } from './lib/pdf-fixture.js';
import { verifySection } from './lib/verify-cli.js';

const mockAgent = useMockRegistries('pensmith-pass3-identity-');

// A public address written as an IP literal, so the SSRF guard needs no DNS.
const OA = 'https://93.184.215.14';

const PESAPANE_BIB =
  '@incollection{pesapane2020,\n  title = {Regulatory issues for artificial intelligence in radiology},\n' +
  '  author = {Pesapane, Filippo and Suter, Matteo B. and Codari, Marina and Patella, Francesca and Sardanelli, Francesco},\n' +
  '  booktitle = {Precision Medicine for Investigators, Practitioners and Providers},\n  year = {2020},\n' +
  '  doi = {10.1016/B978-0-12-819178-1.00052-6}\n}\n';
const CALO_PDF = textPdf([
  '399',
  'Artificial Intelligence Policy:',
  'A Primer and Roadmap',
  'Ryan Calo',
  'TABLE OF CONTENTS',
  'Many have noted that ethics as a construct is notoriously malleable and contested, and the field has',
  'not settled on a set of principles.',
]);
// The chapter's own PDF, as its publisher prints it.
const PESAPANE_PDF = textPdf([
  'CHAPTER 52',
  'Regulatory issues for artificial intelligence in radiology',
  'Filippo Pesapane, Matteo B. Suter, Marina Codari, Francesca Patella, Francesco Sardanelli',
  'Abstract',
  'We provide basic definitions of terms such as machine- and deep-learning, analyze the integration of AI into',
  'medicine and discuss the regulatory issues it raises.',
]);

const JEFFREYS_BIB =
  '@article{jeffreys1921,\n  title = {The Age of the Earth},\n  author = {Jeffreys, Harold},\n  journal = {Nature},\n' +
  '  volume = {108},\n  pages = {370},\n  year = {1921},\n  doi = {10.1038/108370e0}\n}\n';
// Nature's page 370 of 17 November 1921: Annandale's letter, then Jeffreys's.
const NATURE_PAGE_PDF = textPdf([
  '370 NATURE [NOVEMBER 17, 1921',
  'Applied Anthropology.',
  'I WAS, unfortunately, unable to take part in the discussion on a possible Anthropological Service at',
  'Edinburgh. Anthropology is fundamentally a branch of biology, not of literature or',
  'philosophy, except in so far as the latter is biological.',
  'N. ANNANDALE.',
  'The Age of the Earth.',
  'WITH regard to Lord Rayleigh s letter, I think my use of the word suggestion, instead of statement,',
  'sufficiently indicated that I appreciated the fact that he did not definitely assert that the earth was',
  'becoming hotter.',
  'HAROLD JEFFREYS.',
]);

const ARAGON_BIB =
  '@article{aragon2022,\n  title = {Are small farms really more productive than large farms?},\n' +
  '  author = {Arag{\\\'o}n, Fernando M. and Restuccia, Diego and Rud, Juan Pablo},\n  journal = {Food Policy},\n' +
  '  volume = {106},\n  pages = {102168},\n  year = {2022},\n  doi = {10.1016/j.foodpol.2021.102168}\n}\n';
const APPENDIX_PDF = textPdf([
  'ONLINE APPENDIX - Not for publication',
  'A Additional figures and tables',
  'Figure A.1: Sample coverage',
  'Notes: Figure depicts the number of observations per county.',
]);

/** Run Pass 3 on `draft` against `bib`, OpenAlex listing `links` (path to PDF) for every DOI, in order. */
async function pass3(draft: string, bib: string, links: Record<string, Buffer>): Promise<Pass3Result[]> {
  _resetWarnedForTest();
  const agent = mockAgent();
  const urls = Object.keys(links).map((p) => `${OA}${p}`);
  agent.get('https://api.openalex.org').intercept({ path: (p) => p.startsWith('/works/doi:'), method: 'GET' }).reply(200,
    JSON.stringify({
      id: 'https://openalex.org/W1',
      best_oa_location: { is_oa: true, pdf_url: urls[0] },
      locations: urls.slice(1).map((u) => ({ is_oa: true, pdf_url: u })),
    }),
    { headers: JSON_HEADERS }).persist();
  for (const [path, body] of Object.entries(links)) {
    agent.get(OA).intercept({ path, method: 'GET' }).reply(200, body, { headers: { 'content-type': 'application/pdf' } }).persist();
  }
  const parsed = await parseBibForPass1(bib);
  return runPass3(draft, parsed.entries, parsed.fields);
}

const show = (r: Pass3Result[]): string => r.map((x) => `${x.verdict}: ${x.reason}`).join('\n');

test('pass 3: another work\'s PDF listed for the DOI is not the cited work, so a sentence from it is not verified OK', async () => {
  const draft = 'As Pesapane and colleagues put it, "ethics as a construct is notoriously malleable and contested" [@pesapane2020, p. 536].\n';
  const results = await pass3(draft, PESAPANE_BIB, { '/51-2_Calo.pdf': CALO_PDF });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], show(results));
  assert.match(results[0]!.reason, /51-2_Calo\.pdf: not the cited work/);
  assert.match(results[0]!.reason, /Regulatory issues for artificial intelligence in radiology/);
});

test('pass 3: a page a letter shares with its neighbours is not the letter, so a neighbour\'s sentence is not verified as it', async () => {
  const draft = 'Jeffreys insisted that "anthropology is fundamentally a branch of biology, not of literature or philosophy" [@jeffreys1921, p. 370].\n';
  const results = await pass3(draft, JEFFREYS_BIB, { '/108370e0.pdf': NATURE_PAGE_PDF });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], show(results));
  assert.match(results[0]!.reason, /not the cited work/);
});

test('pass 3: an online appendix is not the article, so a real quotation of the article is not refused as NOT_FOUND', async () => {
  const draft = 'Aragón and colleagues note that "yields pick up size-dependent market distortions and decreasing returns to scale" [@aragon2022, p. 1].\n';
  const results = await pass3(draft, ARAGON_BIB, { '/supp-data-foraragon_farmsize.pdf': APPENDIX_PDF });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], show(results));
  assert.match(results[0]!.reason, /not the cited work/);
});

test('pass 3: when the first link is another work\'s PDF, the cited work\'s own copy is read', async () => {
  const draft = [
    '# Results',
    '',
    'They set out to "provide basic definitions of terms such as machine- and deep-learning" [@pesapane2020, p. 533].',
    '',
    'They also write that "ethics as a construct is notoriously malleable and contested" [@pesapane2020, p. 536].',
    '',
  ].join('\n');
  const results = await pass3(draft, PESAPANE_BIB, { '/51-2_Calo.pdf': CALO_PDF, '/pesapane.pdf': PESAPANE_PDF });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], show(results));
  assert.match(results[0]!.reason, /pesapane\.pdf$/);
  assert.match(results[1]!.reason, /pesapane\.pdf$/, 'checked against the chapter, not the essay that holds the sentence');
});

test('pass 3: an entry with no title cannot have its PDF confirmed, so its quotation is not checked against one', async () => {
  const bib = '@article{notitle2020,\n  author = {Leuchtner, Sophie},\n  year = {2022},\n  doi = {10.1556/012.2022.01524}\n}\n';
  const draft = 'They write that "In this paper, we study a relaxed version of this question by replacing holes with visible islands" [@notitle2020, p. 1].\n';
  const islands = readFileSync(fileURLToPath(new URL('./fixtures/cassettes/oa-pdf/arxiv-2109.00022.pdf', import.meta.url)));
  const results = await pass3(draft, bib, { '/islands.pdf': islands });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], show(results));
  assert.match(results[0]!.reason, /no title/);
});

// The recorded registries answer for a made-up work under the 10.0000 test
// prefix whose only open-access PDF OpenAlex lists is another paper's: the
// arXiv PDF of "A Note on Visible Islands". Its sentence cited to the made-up
// work was verified OK.
test('pensmith verify does not verify a quotation against another work\'s PDF a registry lists for the DOI', () => {
  const bib = '@article{roe2021,\n  title = {Regulatory Issues for Imaginary Islands},\n  author = {Roe, Jane},\n' +
    '  journal = {Journal of Fixtures},\n  year = {2021},\n  doi = {10.0000/pensmith-oa-other-work}\n}\n';
  const draft = '# Introduction\n\nRoe writes that "In this paper, we study a relaxed version of this question by replacing holes with visible islands" [@roe2021, p. 2].\n';
  const v = verifySection(draft, bib);
  assert.deepEqual(v.record.citations.map((c) => [c.citekey, c.verdict]), [['roe2021', 'OK']], v.out);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), ['PDF_UNAVAILABLE'], v.out);
  assert.match(v.record.quotes[0]!.reason, /arxiv\.org\/pdf\/2109\.00022: not the cited work/, v.out);
  assert.notEqual(v.record.status, 'verified', 'a quotation no source confirms leaves the section unverifiable');
});
