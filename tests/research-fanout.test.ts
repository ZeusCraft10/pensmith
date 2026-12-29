// tests/research-fanout.test.ts — each registry works through research's
// queries on its own.
//
// Research asked all registries one query at a time and waited for the slowest
// before the next, so one registry's pauses held every other. What it returns
// must not depend on who answers first: which records merge, and which one
// leads, follows the order of the queries and of the registries.
//
// The adapters are scripted: each search stays open until the test answers it.

import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { runResearchOrchestrator, type AdapterRegistry } from '../bin/lib/research-orchestrator.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';

const QUERIES = ['tides', 'dunes', 'kelp'];

interface Open { adapter: string; query: string; settle: () => void }

const candidate = (adapter: string, query: string): SourceCandidate => {
  const q = QUERIES.indexOf(query);
  return {
    source: 'pubmed', id: `${adapter}-${q}`, title: `A study of ${query} by ${adapter}`, authors: ['Jane Roe'], year: 2020,
    // One work that every registry returns for the first query, and one each of its own.
    pmid: q === 0 ? '100' : `${200 + q * 10 + adapter.length}`,
    citekey: `roe2020${adapter}${q}`, retracted: false, last_verified: '2026-01-01T00:00:00.000Z',
  } as SourceCandidate;
};

/** Three registries whose searches the test answers; `beta` fails its second and third query. */
function scripted(open: Open[]): AdapterRegistry {
  const adapter = (name: string) => ({
    search: (query: string) => new Promise<SourceCandidate[]>((resolve, reject) => {
      open.push({
        adapter: name,
        query,
        settle: () => {
          if (name !== 'alpha' && query !== 'tides') reject(new Error(`no answer to ${query}`));
          else resolve([candidate(name, query)]);
        },
      });
    }),
  });
  return { alpha: adapter('alpha'), beta: adapter('beta'), gamma: adapter('gamma') };
}

const settleDown = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await new Promise<void>((r) => setImmediate(r));
};

/** Run research, answering the open searches in the order `pick` chooses; what came out and what was warned. */
async function run(pick: (open: readonly Open[]) => number): Promise<{ works: string[]; warnings: string[] }> {
  const open: Open[] = [];
  const warnings: string[] = [];
  const stderr = mock.method(process.stderr, 'write', (chunk: unknown) => { warnings.push(String(chunk)); return true; });
  try {
    let done = false;
    const result = runResearchOrchestrator(QUERIES, { discipline: 'other', __adapterRegistry: scripted(open) });
    void result.finally(() => { done = true; });
    for (let i = 0; i < 100 && !done; i++) {
      await settleDown();
      if (open.length > 0) open.splice(pick(open), 1)[0]!.settle();
    }
    const works = await result;
    return { works: works.map((w) => `${w.id} ${w.citekey}`), warnings: warnings.filter((w) => w.startsWith('pensmith research:')) };
  } finally {
    stderr.mock.restore();
  }
}

test('one registry that does not answer holds none of the others', async () => {
  const open: Open[] = [];
  const stderr = mock.method(process.stderr, 'write', () => true);
  try {
    const result = runResearchOrchestrator(QUERIES, { discipline: 'other', __adapterRegistry: scripted(open) });
    const asked: string[] = [];
    for (let i = 0; i < 20; i++) {
      await settleDown();
      const k = open.findIndex((o) => o.adapter !== 'alpha');
      if (k >= 0) {
        const [o] = open.splice(k, 1);
        asked.push(`${o!.adapter} ${o!.query}`);
        o!.settle();
      }
    }
    assert.equal(asked.length, 6, `alpha's first search held: ${asked.join(', ')}`);
    assert.deepEqual(open.map((o) => `${o.adapter} ${o.query}`), ['alpha tides']);
    for (let i = 0; i < 3; i++) {
      open.shift()!.settle();
      await settleDown();
    }
    await result;
  } finally {
    stderr.mock.restore();
  }
});

test('the works and the warnings come out in the same order whichever search answers first', async () => {
  const first = await run(() => 0);
  assert.ok(first.works.length >= 3, first.works.join('\n'));
  assert.ok(first.warnings.length >= 2, first.warnings.join(''));
  assert.deepEqual(await run((open) => open.length - 1), first, 'last first');
  for (let seed = 1; seed <= 25; seed++) {
    let x = seed;
    assert.deepEqual(await run((open) => { x = (x * 48271) % 2147483647; return x % open.length; }), first, `order ${seed}`);
  }
});
