// tests/research-store.test.ts — what research keeps of what its searches found.
//
// A candidate's `raw` is the registry's own record. The candidate's schema
// says it is never stored (bin/lib/schemas/source-candidate.ts): it is many
// times the rest of the candidate, and for a Zotero item it is the user's own
// library entry, in a folder (.paper/research/, .paper/gates/) that git
// tracks. What the search learned from it, a retraction, is in `retracted`
// before the candidate is written.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readGate } from '../bin/lib/gates.js';
import { keepEvaluation, keptCandidates, KeptCandidatesSchema } from '../bin/lib/research-gate.js';
import { identified } from '../bin/lib/research-request.js';
import { readCandidates, writeCandidates } from '../bin/lib/research-store.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';

/** What a registry's own record might hold that the candidate does not need. */
const REGISTRY_RECORD = { pubtype: ['Retracted Publication'], note: 'the registry record, whole', reference: Array.from({ length: 20 }, (_, i) => ({ key: `ref-${i}` })) };

const retracted = {
  source: 'pubmed', id: '12345', title: 'A Retracted Study of Tides', authors: ['Doe, Jane'], year: 2017, doi: '10.0000/raw-1',
  retracted: true, last_verified: '2026-12-20T00:00:00.000Z', citekey: 'doe2017a', raw: REGISTRY_RECORD,
} as SourceCandidate;

/** A paper with an intake, and `candidates` written as a search writes them. */
async function foundPaper(candidates: SourceCandidate[]): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-research-store-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: tidal energy policy\nDiscipline: other\n');
  await writeCandidates(root, { scope: 'tides', searched: ['tides'], candidates: identified(candidates) });
  return root;
}

const read = (root: string, ...file: string[]): string => readFileSync(join(root, '.paper', ...file), 'utf8');

test('the registry\'s record of a candidate is not kept in CANDIDATES.json, and what it showed is', async () => {
  const root = await foundPaper([retracted]);
  const file = read(root, 'research', 'CANDIDATES.json');
  assert.ok(!file.includes('the registry record, whole') && !file.includes('Retracted Publication'), 'none of the record is on disk');
  const kept = (JSON.parse(file) as { candidates: Array<{ candidate: Record<string, unknown> }> }).candidates;
  assert.equal(kept.length, 1);
  assert.ok(!('raw' in kept[0]!.candidate), 'the candidate has no raw');
  // What a reader gets back is the candidate, still retracted, and without the record.
  const back = readCandidates(root)!.file.candidates[0]!.candidate;
  assert.equal(back.retracted, true);
  assert.equal(back.title, 'A Retracted Study of Tides');
  assert.equal(back.raw, undefined);
});

test('writing the candidates leaves the ones the search returned as they were', async () => {
  const found = identified([retracted]);
  const root = await foundPaper([retracted]);
  await writeCandidates(root, { scope: 'tides', searched: ['tides'], candidates: found });
  assert.deepEqual(found[0]!.candidate.raw, REGISTRY_RECORD);
});

test('the sources decision kept for the user holds the candidates without the registry\'s record', async () => {
  const root = await foundPaper([retracted]);
  const at = readCandidates(root)!;
  await keepEvaluation(root, at.file, at.sha256, 'kept', ['c1']);
  const record = readGate(root, 'research-candidates');
  assert.ok(record, 'the decision is kept');
  assert.ok(!JSON.stringify(record.payload).includes('the registry record, whole'), 'none of the record is in the payload');
  const offered = KeptCandidatesSchema.parse(record.payload).candidates;
  assert.equal(offered.length, 1);
  assert.equal(offered[0]!.retracted, true);
  assert.ok(!('raw' in offered[0]!), 'the offered candidate has no raw');
  assert.ok(!read(root, 'gates', 'research-candidates.json').includes('Retracted Publication'), 'none of the record is in the gate file');
  assert.deepEqual(keptCandidates(at.file, { $schemaVersion: 1, candidates_sha256: at.sha256, outcome: 'kept', kept: ['c1'] }).candidates, offered);
});
