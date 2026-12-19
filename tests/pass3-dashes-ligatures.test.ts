// tests/pass3-dashes-ligatures.test.ts — what Pass 3 gives a quotation of a PDF
// whose text has a minus sign typeset as an en dash, or a word split after a
// ligature, through the real fetch path (OpenAlex lists the arXiv PDF, which
// an undici MockAgent serves).
//
// A quotation that drops the sign of a number changes the number, so it must
// block; a faithful quotation of a word the PDF's font splits ("signifi cant")
// must not.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPass3, type Pass3Result } from '../bin/lib/verify/pass3.js';
import { _resetWarnedForTest } from '../bin/lib/http.js';
import { listOaPdfs, showPass3, useMockRegistries, withPublicDns } from './lib/mock-registries.js';
import { textPdf } from './lib/pdf-fixture.js';
import { VISIBLE_ISLANDS_CSL } from './lib/verify-cli.js';

const mockAgent = useMockRegistries('pensmith-pass3-dashes-');

const ARXIV_ID = '2109.00022';
const ARXIV_DOI = `10.48550/arXiv.${ARXIV_ID}`;
const ARXIV_PDF = `https://arxiv.org/pdf/${ARXIV_ID}`;
// The title and byline of the cited work: Pass 3 reads a PDF only as the work whose opening it prints.
const COPY_HEAD = ['A Note on Visible Islands', 'Sophie Leuchtner, Carlos M. Nicolas, Andrew Suk', 'Abstract'];

/** Run Pass 3 on `draft`, citing the islands work, whose open-access PDF holds `lines` under its title and byline. */
async function pass3Of(lines: readonly string[], draft: string): Promise<Pass3Result[]> {
  _resetWarnedForTest();
  const agent = mockAgent();
  listOaPdfs(agent, [ARXIV_PDF]);
  const pdf = textPdf([...COPY_HEAD, ...lines]);
  agent.get('https://arxiv.org').intercept({ path: `/pdf/${ARXIV_ID}`, method: 'GET' }).reply(
    () => ({ statusCode: 200, data: pdf, responseOptions: { headers: { 'content-type': 'application/pdf' } } }),
  ).persist();
  // arxiv.org is a host name, which the SSRF guard resolves.
  return withPublicDns(() => runPass3(draft, new Map([['k', { DOI: ARXIV_DOI, ...VISIBLE_ISLANDS_CSL }]])));
}

const section = (...quotes: string[]): string =>
  ['# Results', '', ...quotes.map((q) => `The authors report "${q}" [@k, p. 1].\n`)].join('\n');

test('pass 3: a quotation that drops the minus sign of a number the PDF prints with an en dash is NOT_FOUND', async () => {
  const results = await pass3Of(
    ['Mean change in loss was \u20130.42 units after tuning.'],
    section('mean change in loss was 0.42 units after tuning', 'mean change in loss was -0.42 units after tuning', 'mean change in loss was \u20130.42 units after tuning'),
  );
  assert.deepEqual(results.map((r) => r.verdict), ['NOT_FOUND', 'OK', 'OK'], showPass3(results));
  assert.match(results[0]!.reason, /checked against the OA PDF https:\/\/arxiv\.org\/pdf\/2109\.00022$/);
});

test('pass 3: a quotation of a word the PDF splits after a ligature is OK', async () => {
  const results = await pass3Of(
    [
      'greater fl exibility in designs, defi nitions, ',
      'outcomes, and analytical modes; when ',
      'Corollary 4: The greater the ',
      'fl exibility in designs, defi nitions, ',
      'outcomes, and analytical modes in ',
      'a scientifi c fi eld, the less likely the ',
      'research fi ndings are to be true. ',
      'Confl icts of interest and prejudice may ',
      'increase bias, u. Confl icts of interest ',
      'Commercially available \u201Cdata mining\u201D ',
      'packages actually are proud of their ',
      'ability to yield statistically signifi cant ',
      'results through data dredging. In the ',
    ],
    section(
      'The greater the flexibility in designs, definitions, outcomes, and analytical modes in a scientific field, the less likely the research findings are to be true',
      'ability to yield statistically significant results through data dredging',
      'ability to yield statistically insignificant results through data dredging',
    ),
  );
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'OK', 'NOT_FOUND'], showPass3(results));
});
