// tests/add-arxiv.test.ts — `pensmith add` finds a preprint as verify does.
//
// add looked arXiv IDs up with the adapter's fetchById, which returns null
// for any failure, so a 429, a 5xx or a timeout read "arXiv has no record of
// <id>": a real preprint was refused as if it did not exist. It now asks
// verify's resolver (resolveId), which tells "no such paper" from "no
// answer". A PDF's own old-style arXiv ID (an `arXiv:math/0211159v1` stamp, a
// bare `math.DG/0211159`) was not read at all, so the PDF went to a title
// search instead. Each case runs on recorded answers: arXiv's real feeds for
// old-style IDs, and a synthetic 503 and empty feed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cli } from './lib/export-fixture.js';
import { hydrateFromText } from '../bin/lib/source-hydrate.js';

function project(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-add-arxiv-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  return root;
}

test('add arXiv:<id> that arXiv answers with a 503 says arXiv could not be reached, not that it has no record', () => {
  const root = project();
  const r = cli(root, ['add', 'arXiv:2301.99999', '--yolo']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /arXiv could not be reached for arXiv:2301\.99999 \(HTTP 503\)/, r.out);
  assert.doesNotMatch(r.out, /has no record/, r.out);
  assert.equal(existsSync(join(root, '.paper', 'CITATIONS.bib')), false);
});

test('add arXiv:<id> that arXiv has no paper for says so', () => {
  const root = project();
  const r = cli(root, ['add', 'arXiv:2301.99998', '--yolo']);
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /arXiv has no record of 2301\.99998/, r.out);
});

test('add <old-style arXiv ID> adds the preprint from arXiv\'s record', () => {
  const root = project();
  const r = cli(root, ['add', 'math/0211159', '--yolo']);
  assert.equal(r.status, 0, r.out);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.match(bib, /eprint = \{math\/0211159\}/, bib);
  assert.match(bib, /The entropy formula for the \{?Ricci\}? flow/, bib);
});

const PERELMAN = ['The entropy formula for the Ricci flow and its geometric applications', 'Grisha Perelman'];
const ABSTRACT = 'Abstract We present a monotonic expression for the Ricci flow, valid in all dimensions and without curvature assumptions.';

for (const [what, stamp] of [
  ['arXiv\'s stamp', 'arXiv:math/0211159v1 [math.DG] 11 Nov 2002'],
  ['its archive and class alone', 'math.DG/0211159'],
] as const) {
  test(`add <pdf> reads the old-style arXiv ID the PDF prints (${what})`, async () => {
    const r = await hydrateFromText([...PERELMAN, stamp, ABSTRACT].join('\n'));
    assert.equal(r.kind, 'found', JSON.stringify(r));
    assert.equal(r.kind === 'found' ? r.candidate.arxiv : '', 'math/0211159');
    assert.match(r.kind === 'found' ? r.via : '', /arXiv ID printed in the PDF \(math\/0211159\)/);
  });
}

test('an old-style ID in a URL path or with an archive arXiv never had is not read as the PDF\'s own', async () => {
  const r = await hydrateFromText([...PERELMAN, 'See https://example.org/math/0211159 and foo/0211159.', ABSTRACT].join('\n'));
  assert.doesNotMatch(r.kind === 'found' ? r.via : JSON.stringify(r), /arXiv ID printed in the PDF/);
});
