// tests/research-registries-unreachable.test.ts — a registry that does not answer has found nothing.
//
// Every adapter's search() swallowed a transport error or an error status and
// returned [], so on a proxy outage, a DNS failure or 429/5xx from every
// registry, research printed "the searches found none", recorded the run as
// done and exited 0: the single-command flow went on to outline and write
// with an empty library. A search that gets no answer now says so, research
// with no registry answering refuses (exit 2) and is not recorded as done, and
// one that some registries answered names the others. Every case runs on
// recorded registry answers: synthetic 503 and 429 recordings, or none at all.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initState } from '../bin/lib/state.js';
import { resolveNextAction } from '../bin/lib/router.js';
import { cli } from './lib/export-fixture.js';
import * as crossref from '../bin/lib/sources/crossref.js';
import * as openalex from '../bin/lib/sources/openalex.js';
import * as arxiv from '../bin/lib/sources/arxiv.js';
import * as pubmed from '../bin/lib/sources/pubmed.js';
import * as semanticscholar from '../bin/lib/sources/semanticscholar.js';

// A query each registry answers with an error status (registry-errors/synthetic-search-outage.json).
const OUTAGE = 'pensmith registry outage probe';

for (const [name, adapter, status] of [
  ['Crossref', crossref, 503],
  ['OpenAlex', openalex, 503],
  ['arXiv', arxiv, 503],
  ['PubMed', pubmed, 429],
  ['Semantic Scholar', semanticscholar, 429],
] as const) {
  test(`${name}: a search answered with HTTP ${status} is no answer, not "found none"`, async () => {
    await assert.rejects(adapter.search(OUTAGE, { limit: 10 }), (err: Error) => {
      assert.match(err.message, new RegExp(`${name} could not be searched \\(HTTP ${status}\\)`));
      return true;
    });
  });
}

async function paperOn(topic: string): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-research-unreachable-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  writeFileSync(join(root, '.paper', 'INTAKE.md'), `# Intake\n\nTopic: ${topic}\nDiscipline: other\n`);
  return root;
}

for (const [what, topic] of [
  ['every registry answers 503 or 429', OUTAGE],
  ['no registry answers at all', 'a topic pensmith has no recording of'],
] as const) {
  test(`research when ${what} refuses, writes nothing and is not recorded as done`, async () => {
    const root = await paperOn(topic);
    const r = cli(root, ['research', '--yolo']);
    assert.equal(r.status, 2, r.out);
    assert.match(r.out, /none of the registries could be searched/, r.out);
    assert.match(r.out, /research is not marked done/, r.out);
    assert.doesNotMatch(r.out, /the searches found none/, r.out);
    assert.equal(existsSync(join(root, '.paper', 'LIBRARY.json')), false, 'nothing was written');
    assert.equal((await resolveNextAction(root)).verb, 'research', 'the router sends the paper back to research');
  });
}

test('research that some registries answered goes on, and names the ones that did not', async () => {
  // Crossref and OpenAlex answer this topic with no works; the others have no recording.
  const root = await paperOn('a topic no recorded registry answers');
  const r = cli(root, ['research', '--yolo']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /0 new/, r.out);
  for (const name of ['arXiv', 'PubMed', 'Semantic Scholar']) assert.match(r.out, new RegExp(`${name} could not be searched`), r.out);
  assert.doesNotMatch(r.out, /Crossref could not be searched|OpenAlex could not be searched/, r.out);
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(typeof lib['researched_at'], 'string', 'the registries that answered found nothing: research ran');
});

test('add <pdf> whose title search gets no answer says Crossref could not be searched, not that it has no such work', async () => {
  const { hydrateFromText } = await import('../bin/lib/source-hydrate.js');
  const r = await hydrateFromText(['A Title No Registry Has Been Asked About', 'Jane Roe and John Doe', 'Abstract We study nothing at all.'].join('\n'));
  assert.equal(r.kind, 'none');
  assert.match(r.kind === 'none' ? r.reason : '', /Crossref could not be searched \(PENSMITH_CASSETTE_MISS\) for the title "A Title No Registry Has Been Asked About"/);
  assert.doesNotMatch(r.kind === 'none' ? r.reason : '', /has no work titled/);
});
