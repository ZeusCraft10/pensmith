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
import type { Pass3Result } from '../bin/lib/verify/pass3.js';
import { showPass3, useMockRegistries } from './lib/mock-registries.js';
import { COPY_HEAD, arxivDoiPass3 } from './lib/arxiv-pass3.js';
import { textPdf } from './lib/pdf-fixture.js';
import { LIGATURE_SPLIT_LINES } from './lib/ligature-split-lines.js';

const mockAgent = useMockRegistries('pensmith-pass3-dashes-');

/** Run Pass 3 on `draft`, citing the islands work, whose open-access PDF holds `lines` under its title and byline. */
async function pass3Of(lines: readonly string[], draft: string): Promise<Pass3Result[]> {
  const pdf = textPdf([...COPY_HEAD, ...lines]);
  const served = await arxivDoiPass3(mockAgent(), draft, () => ({ statusCode: 200, data: pdf, headers: { 'content-type': 'application/pdf' } }));
  return served.results;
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
    LIGATURE_SPLIT_LINES,
    section(
      'The greater the flexibility in designs, definitions, outcomes, and analytical modes in a scientific field, the less likely the research findings are to be true',
      'ability to yield statistically significant results through data dredging',
      'ability to yield statistically insignificant results through data dredging',
    ),
  );
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'OK', 'NOT_FOUND'], showPass3(results));
});
