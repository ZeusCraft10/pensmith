// tests/lib/assert-tier-equivalent.test.ts
//
// Unit tests for the TIER-07 ±20% prose-length tolerance helper (six cases:
// success + 3 failure modes + custom tolerance + zero-length), and for the
// comparison of one journey run in both tiers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assertEquivalent, assertSamePaper, assertSameTrace, traceOf, type LeftOut, type TraceLine } from './assert-tier-equivalent.js';

test('assertEquivalent: agreement passes', () => {
  assertEquivalent({
    mcpText: 'a'.repeat(100),
    cliText: 'b'.repeat(95),
    mcpFacts: { x: true, y: false },
    cliFacts: { x: true, y: false },
  });
});

test('assertEquivalent: key-set mismatch fails', () => {
  assert.throws(() =>
    assertEquivalent({
      mcpText: 'a',
      cliText: 'b',
      mcpFacts: { x: true },
      cliFacts: { x: true, y: false },
    }),
    /key set mismatch/,
  );
});

test('assertEquivalent: per-key fact divergence fails', () => {
  assert.throws(() =>
    assertEquivalent({
      mcpText: 'a',
      cliText: 'b',
      mcpFacts: { x: true },
      cliFacts: { x: false },
    }),
    /fact divergence/,
  );
});

test('assertEquivalent: >20% length divergence fails', () => {
  assert.throws(() =>
    assertEquivalent({
      mcpText: 'a'.repeat(100),
      cliText: 'b'.repeat(50),  // 50% delta against max(100)
      mcpFacts: { x: true },
      cliFacts: { x: true },
    }),
    /tolerance exceeded/,
  );
});

test('assertEquivalent: custom tolerance is honored', () => {
  assertEquivalent(
    {
      mcpText: 'a'.repeat(100),
      cliText: 'b'.repeat(40),
      mcpFacts: { x: true },
      cliFacts: { x: true },
    },
    { tolerance: 0.65 },  // 60% delta within 65% tolerance
  );
});

test('assertEquivalent: zero-length inputs do not divide-by-zero', () => {
  assertEquivalent({
    mcpText: '',
    cliText: '',
    mcpFacts: { x: true },
    cliFacts: { x: true },
  });
});

// ---- the same journey in both tiers ----

const issued = (over: TraceLine = {}): TraceLine => ({
  time: '2026-12-19T00:00:00.000Z', event: 'issued', tier: 1, key_in_env: false,
  type: 'agent', id: 'section-drafter-01-a-1f9c2ab4', role: 'section-drafter', attempt: 1, section: '01-a', ...over,
});

test('assertSameTrace: lines that differ only in time, tier, key and an action id are the same trace', () => {
  assertSameTrace(
    [issued(), issued({ event: 'accepted', prompt_sha256: 'aa' })],
    [issued({ time: 'later', tier: 2, key_in_env: true, id: 'section-drafter-01-a-00000000' }), issued({ time: 'later', tier: 2, event: 'accepted', prompt_sha256: 'aa', id: 'x' })],
  );
});

test('assertSameTrace: a different prompt, attempt, role, section or order is a different trace', () => {
  const base = [issued(), issued({ event: 'accepted', prompt_sha256: 'aa' })];
  for (const other of [
    [issued(), issued({ event: 'accepted', prompt_sha256: 'bb' })],
    [issued({ attempt: 2 }), issued({ event: 'accepted', prompt_sha256: 'aa' })],
    [issued({ role: 'section-planner' }), issued({ event: 'accepted', prompt_sha256: 'aa' })],
    [issued({ section: '02-b' }), issued({ event: 'accepted', prompt_sha256: 'aa' })],
    [issued({ event: 'accepted', prompt_sha256: 'aa' }), issued()],
    [issued()],
  ]) assert.throws(() => assertSameTrace(base, other), /did not hand out and accept the same things/);
});

test('traceOf: a gate keeps its id, which is its name, and an agent action does not', () => {
  assert.deepEqual(traceOf([{ event: 'issued', type: 'gate', id: 'outline', tier: 1 }, issued()]), [
    { event: 'issued', type: 'gate', id: 'outline' },
    { event: 'issued', type: 'agent', role: 'section-drafter', attempt: 1, section: '01-a' },
  ]);
});

const LEFT: LeftOut = {
  files: { 'SESSION.log': 'a process\'s own diary' },
  fields: [{ name: 'time', why: 'when' }, { name: 'token', in: 'actions/', why: 'a random folder name' }],
  sections: [{ name: 'Pass-2', in: 'sections/', why: 'a model judges it, or none does' }],
  ids: 'an action record is named by its random id',
};

/** A paper folder holding `files` (path under .paper/ → text). */
function paperWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-equivalent-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(root, '.paper', ...name.split('/').slice(0, -1)), { recursive: true });
    writeFileSync(join(root, '.paper', ...name.split('/')), text);
  }
  return root;
}

/** The files of a paper after a draft; `over` replaces some, and `id` is the eight hex digits in the record's name. */
const files = (over: Record<string, string> = {}, id = '1f9c2ab4'): Record<string, string> => ({
  'sections/01-a/DRAFT.md': 'A claim [@a].\n',
  'sections/01-a/VERIFICATION.md': '# V\n\n## Pass-1\n\nok\n\n## Pass-2 (claim support)\n\nSUPPORTED\n',
  [`actions/sections/01-a/section-drafter-01-a-${id}.json`]: JSON.stringify({ role: 'section-drafter', token: 'aa', time: 't1' }),
  'EGRESS.log': `${JSON.stringify({ time: 't1', host: 'api.crossref.org' })}\n`,
  'SESSION.log': 'one\n',
  ...over,
});

test('assertSamePaper: papers that differ only in what is named are the same paper', () => {
  assertSamePaper(paperWith(files()), paperWith({
    ...files({
      'EGRESS.log': `${JSON.stringify({ time: 't2', host: 'api.crossref.org' })}\n`,
      'SESSION.log': 'two\n',
      'sections/01-a/VERIFICATION.md': '# V\n\n## Pass-1\n\nok\n\n## Pass-2 (claim support)\n\nUNCLEAR\n',
    }, '00000000'),
    'actions/sections/01-a/section-drafter-01-a-00000000.json': JSON.stringify({ role: 'section-drafter', token: 'bb', time: 't2' }),
  }), LEFT);
});

test('assertSamePaper: a difference nobody named fails, in a draft, in a record, in a section and in a file only one paper has', () => {
  const a = paperWith(files());
  assert.throws(() => assertSamePaper(a, paperWith(files({ 'sections/01-a/DRAFT.md': 'Another claim [@a].\n' })), LEFT), /DRAFT\.md differs/);
  const planner = files({}, '00000000');
  planner['actions/sections/01-a/section-drafter-01-a-00000000.json'] = JSON.stringify({ role: 'section-planner', token: 'bb' });
  assert.throws(() => assertSamePaper(a, paperWith(planner), LEFT), /section-drafter-01-a\.json differs/);
  assert.throws(() => assertSamePaper(a, paperWith(files({ 'COSTS.jsonl': '{}\n' })), LEFT), /do not hold the same files/);
  assert.throws(() => assertSamePaper(a, paperWith(files({ 'sections/01-a/VERIFICATION.md': '# V\n\n## Pass-1\n\nFABRICATED\n\n## Pass-2 (claim support)\n\nSUPPORTED\n' })), LEFT), /VERIFICATION\.md differs/);
});

test('assertSamePaper: a field left out of one folder is still compared in another', () => {
  const a = paperWith(files({ 'sections/01-a/META.json': JSON.stringify({ token: 'x' }) }));
  assert.throws(() => assertSamePaper(a, paperWith(files({ 'sections/01-a/META.json': JSON.stringify({ token: 'y' }) })), LEFT), /META\.json differs/);
});

test('assertSamePaper: a field left out as a top-level one is still compared where it is nested', () => {
  const record = (nested: string): string => JSON.stringify({ id: 'a-1f9c2ab4', role: 'section-drafter', token: 'aa', binding: { id: nested } });
  const top = { name: 'id', in: 'actions/', topLevel: true, why: 'the action\'s own random id' };
  const left: LeftOut = { ...LEFT, fields: [...LEFT.fields, top] };
  const path = 'actions/sections/01-a/section-drafter-01-a-1f9c2ab4.json';
  const a = paperWith(files({ [path]: record('outline') }));
  // The record's own id differs between the papers and is left out; the id inside `binding` is a name both must agree on.
  assert.doesNotThrow(() => assertSamePaper(a, paperWith(files({ [path]: record('outline').replace('a-1f9c2ab4', 'b-00000000') })), left));
  assert.throws(() => assertSamePaper(a, paperWith(files({ [path]: record('methods') })), left), /section-drafter-01-a\.json differs/);
  // Without the flag the nested one is dropped too, which is what the flag is for.
  assert.doesNotThrow(() => assertSamePaper(a, paperWith(files({ [path]: record('methods') })), { ...LEFT, fields: [...LEFT.fields, { ...top, topLevel: false }] }));
  // A name left out as a top-level field that only occurs nested is a name for something that did not differ.
  const nestedOnly = JSON.stringify({ role: 'section-drafter', token: 'aa', binding: { id: 'x' } });
  assert.throws(() => assertSamePaper(paperWith(files({ [path]: nestedOnly })), paperWith(files({ [path]: nestedOnly })), left), /the field id is left out of actions\/ and no file there holds it/);
});

test('assertSamePaper: a field left out without the top-level flag is left out wherever it occurs, in a nested object and in the elements of a top-level array', () => {
  const path = 'actions/sections/01-a/section-drafter-01-a-1f9c2ab4.json';
  const left: LeftOut = { ...LEFT, fields: [...LEFT.fields, { name: 'id', in: 'actions/', why: 'an id' }] };
  const record = (own: string, nested: string): string => JSON.stringify({ id: own, role: 'section-drafter', token: 'aa', binding: { id: nested } });
  // Nested or not, the name hides what it names.
  assert.doesNotThrow(() => assertSamePaper(paperWith(files({ [path]: record('a', 'x') })), paperWith(files({ [path]: record('b', 'y') })), left));
  // A name that occurs only nested is found there.
  const nestedOnly = (id: string): string => JSON.stringify({ role: 'section-drafter', token: 'aa', binding: { id } });
  assert.doesNotThrow(() => assertSamePaper(paperWith(files({ [path]: nestedOnly('x') })), paperWith(files({ [path]: nestedOnly('y') })), left));
  // So is one in the elements of a file that is an array.
  const array = (id: string): string => JSON.stringify([{ id, role: 'section-drafter', token: 'aa' }]);
  assert.doesNotThrow(() => assertSamePaper(paperWith(files({ [path]: array('a') })), paperWith(files({ [path]: array('b') })), left));
  // What is not named is still compared in all of them.
  assert.throws(() => assertSamePaper(paperWith(files({ [path]: array('a') })), paperWith(files({ [path]: JSON.stringify([{ id: 'a', role: 'section-planner', token: 'aa' }]) })), left), /section-drafter-01-a\.json differs/);
});

test('assertSamePaper: two files alike but for their ids cannot be paired', () => {
  const twice = files({ 'actions/sections/01-a/section-drafter-01-a-00000000.json': '{}' });
  assert.throws(() => assertSamePaper(paperWith(twice), paperWith(files()), LEFT), /named alike once their ids are taken off/);
});

test('assertSamePaper: a name for something that did not differ is itself a failure', () => {
  const a = paperWith(files());
  const b = paperWith(files());
  assert.throws(() => assertSamePaper(a, b, { ...LEFT, files: { ...LEFT.files, 'COSTS.jsonl': 'a ledger' } }), /COSTS\.jsonl is left out and neither paper has it/);
  assert.throws(() => assertSamePaper(a, b, { ...LEFT, fields: [...LEFT.fields, { name: 'nonce_sha256', why: 'a nonce' }] }), /nonce_sha256 is left out and no file there holds it/);
  assert.throws(() => assertSamePaper(a, b, { ...LEFT, sections: [...LEFT.sections, { name: 'Pass-4', why: 'orphans' }] }), /"Pass-4" is left out and no file there holds it/);
  // A field is left out of the folder it is named for and nowhere else.
  assert.throws(() => assertSamePaper(a, b, { ...LEFT, fields: [{ name: 'token', in: 'sections/', why: 'not where it is' }] }), /token is left out of sections\/ and no file there holds it/);
});
