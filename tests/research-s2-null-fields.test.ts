// tests/research-s2-null-fields.test.ts — research keeps a Semantic Scholar work that has no abstract.
//
// Semantic Scholar answers `"abstract": null` for a work it holds no abstract
// for (and null for a year or a DOI it lacks). The adapter passed the null on,
// the candidate schema refused it, and research dropped the work with a WARN:
// a work that was found was missing from the results. Here the real search
// answer's works go through research's own fan-out, merge and validation.

import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCassetteFile } from '../bin/lib/http-mock.js';
import { runResearchOrchestrator } from '../bin/lib/research-orchestrator.js';
import * as semanticscholar from '../bin/lib/sources/semanticscholar.js';
import { JSON_HEADERS, useMockRegistries } from './lib/mock-registries.js';

const agent = useMockRegistries('pensmith-s2-null-fields-');

/** The works Semantic Scholar's recorded answers hold, in the shape its search answers. */
function recordedWorks(): unknown[] {
  return ['null-abstract', 'synthetic-null-year-and-doi'].map((name) => {
    const [only] = loadCassetteFile('semanticscholar', name) ?? [];
    assert.ok(only, `semanticscholar/${name} is recorded`);
    return only.response;
  });
}

let stderr = '';
let realWrite: typeof process.stderr.write;
let savedNoLlm: string | undefined;
beforeEach(() => {
  savedNoLlm = process.env['PENSMITH_NO_LLM'];
  process.env['PENSMITH_NO_LLM'] = '1';
  stderr = '';
  realWrite = process.stderr.write.bind(process.stderr);
  (process.stderr as unknown as { write: (s: string | Uint8Array) => boolean }).write = (s) => {
    stderr += typeof s === 'string' ? s : Buffer.from(s).toString('utf8');
    return true;
  };
});
afterEach(() => {
  process.stderr.write = realWrite;
  if (savedNoLlm === undefined) delete process.env['PENSMITH_NO_LLM'];
  else process.env['PENSMITH_NO_LLM'] = savedNoLlm;
});

test('research keeps the works Semantic Scholar answers with a null abstract, year or DOI, and warns of none', async () => {
  const works = recordedWorks();
  agent().get('https://api.semanticscholar.org')
    .intercept({ path: (p) => p.startsWith('/graph/v1/paper/search?'), method: 'GET' })
    .reply(200, JSON.stringify({ total: works.length, data: works }), { headers: JSON_HEADERS });
  const kept = await runResearchOrchestrator(['neural machine translation attention'], {
    topic: 'attention in neural machine translation',
    discipline: 'other',
    paperRoot: mkdtempSync(join(tmpdir(), 'pensmith-s2-null-paper-')),
    __adapterRegistry: { semanticscholar },
  });
  assert.doesNotMatch(stderr, /SourceCandidateSchema|dropped/, stderr);
  assert.deepEqual(kept.map((c) => c.title).sort(), [
    'Adaptive neural machine translation with attention mechanisms for English texts',
    'Tidal heating in icy moons',
  ]);
  assert.ok(kept.every((c) => !('abstract' in c) || typeof c.abstract === 'string'));
});
