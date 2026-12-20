// tests/lib/arxiv-pass3.ts — Pass 3 on a work cited by arXiv's DOI, whose
// open-access PDF is arXiv's, served by an undici MockAgent. Not a test file
// (the runner collects only *.test.ts).

import { runPass3, type Pass3Result } from '../../bin/lib/verify/pass3.js';
import { _resetWarnedForTest } from '../../bin/lib/http.js';
import { listOaPdfs, withPublicDns } from './mock-registries.js';
import { VISIBLE_ISLANDS_CSL } from './verify-cli.js';

export const ARXIV_ID = '2109.00022';
export const ARXIV_DOI = `10.48550/arXiv.${ARXIV_ID}`;
export const ARXIV_PDF = `https://arxiv.org/pdf/${ARXIV_ID}`;
// The title and byline of the cited work: Pass 3 reads a PDF only as the work whose opening it prints.
export const COPY_HEAD = ['A Note on Visible Islands', 'Sophie Leuchtner, Carlos M. Nicolas, Andrew Suk', 'Abstract'];

/** The test's mock registry agent (`useMockRegistries`; undici is imported only there). */
type Agent = Parameters<typeof listOaPdfs>[0];

/** The response of the n-th request for arXiv's PDF. */
export type PdfAnswer = (hits: number) => { statusCode: number; data: Buffer | string; headers: Record<string, string> };

/**
 * Run Pass 3 on `draft` citing arXiv's DOI of a work, with OpenAlex listing its
 * arXiv PDF and `answer` serving that PDF from `agent` (the test's
 * `useMockRegistries` agent). Returns the verdicts and how often the PDF was asked for.
 */
export async function arxivDoiPass3(agent: Agent, draft: string, answer: PdfAnswer): Promise<{ results: Pass3Result[]; hits: number }> {
  _resetWarnedForTest();
  listOaPdfs(agent, [ARXIV_PDF]);
  let hits = 0;
  agent.get('https://arxiv.org').intercept({ path: `/pdf/${ARXIV_ID}`, method: 'GET' }).reply(() => {
    hits += 1;
    const a = answer(hits);
    return { statusCode: a.statusCode, data: a.data, responseOptions: { headers: a.headers } };
  }).persist();
  // arxiv.org is a host name, which the SSRF guard resolves.
  const results = await withPublicDns(() => runPass3(draft, new Map([['k', { DOI: ARXIV_DOI, ...VISIBLE_ISLANDS_CSL }]])));
  return { results, hits };
}
