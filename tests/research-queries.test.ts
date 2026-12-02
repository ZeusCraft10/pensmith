// tests/research-queries.test.ts — `pensmith research --queries=<n>` searches at most n queries.
//
// The help listed --queries, but research never read it: every query of the
// chosen scope was searched on every registry whatever the user passed, so
// it could not limit registry traffic (arXiv allows one request every three
// seconds). The real CLI runs with a scripted model whose first scope has
// three queries; the first is answered by Crossref and OpenAlex, the others
// by no registry, so the warnings show which queries were searched.
//
// Without a terminal (Claude Code's Bash tool among them) research stops to
// ask which scope to search, and `pensmith gate answer` runs it again with
// the arguments the decision was kept with, so --queries must be kept too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptedCli, type CliStreams } from './lib/cli-env.js';

const GENERATOR = fileURLToPath(new URL('./lib/research-queries-generator.ts', import.meta.url));
const run = scriptedCli(GENERATOR);

function paper(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-research-queries-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: a topic no recorded registry answers\nDiscipline: other\n');
  return root;
}

test('research --queries=1 searches only the first query of the scope', () => {
  const r = run(paper(), ['research', '--yolo', '--queries=1']);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  // Only the first query was searched: Crossref and OpenAlex answered it.
  assert.doesNotMatch(out, /Crossref could not be searched|OpenAlex could not be searched/, out);
  assert.match(out, /arXiv could not be searched \([^)]*\) for 1 of 1 query;/, out);
});

test('research without --queries searches every query of the scope', () => {
  const r = run(paper(), ['research', '--yolo']);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.match(out, /Crossref could not be searched \([^)]*\) for 2 of 3 queries;/, out);
});

for (const bad of ['0', '-1', '1.5', 'abc', '']) {
  test(`research --queries=${JSON.stringify(bad)} is refused before anything is searched or written`, () => {
    const root = paper();
    const r = run(root, ['research', '--yolo', `--queries=${bad}`]);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 2, out);
    assert.match(out, /--queries takes a whole number of queries, 1 or more/, out);
    assert.doesNotMatch(out, /could not be searched/, out);
    assert.equal(existsSync(join(root, '.paper', 'LIBRARY.json')), false);
  });
}

/** The decision a run stopped for (exit 3): its JSON line on stdout. */
function decision(r: CliStreams, gate: string): { ref: string; options: string[] } {
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const line = r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop();
  assert.ok(line, `no decision line on stdout:\n${r.stdout}\n${r.stderr}`);
  const d = JSON.parse(line) as { gate: string; ref: string; options: string[] };
  assert.equal(d.gate, gate, line);
  return d;
}

test('research --queries=1 with no terminal: the scope the author chooses through `gate answer` is searched under --queries', () => {
  const root = paper();
  const scope = decision(run(root, ['research', '--queries=1']), 'research-scope');
  assert.deepEqual(scope.options, ['three queries', 'another reading']);
  const r = run(root, ['gate', 'answer', scope.ref, 'three queries']);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.doesNotMatch(out, /Crossref could not be searched|OpenAlex could not be searched/, out);
  assert.match(out, /arXiv could not be searched \([^)]*\) for 1 of 1 query;/, out);
});

test('research asked again with another --queries while the scope waits: the answer searches under the one asked last', () => {
  const root = paper();
  decision(run(root, ['research']), 'research-scope');
  const scope = decision(run(root, ['research', '--queries=1']), 'research-scope');
  const r = run(root, ['gate', 'answer', scope.ref, 'three queries']);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.match(out, /arXiv could not be searched \([^)]*\) for 1 of 1 query;/, out);
});

// A query Crossref answers with works (tests/fixtures/cassettes/crossref/synthetic-research-rerun.json).
const runWithWorks = scriptedCli(GENERATOR, { RESEARCH_QUERIES_FIRST: 'citekey stability first run' });

test('research --queries=1: a kept candidate list that no longer applies is searched for again under --queries', () => {
  const root = paper();
  const scope = decision(runWithWorks(root, ['research', '--queries=1']), 'research-scope');
  const first = runWithWorks(root, ['gate', 'answer', scope.ref, 'three queries']);
  assert.match(first.stdout + first.stderr, /OpenAlex could not be searched \([^)]*\) for 1 of 1 query;/, first.stdout + first.stderr);
  const cands = decision(first, 'research-candidates');

  // The intake changes while the candidates wait, so the kept list is dropped and research searches again.
  appendFileSync(join(root, '.paper', 'INTAKE.md'), 'Audience: a changed audience\n');
  const again = decision(runWithWorks(root, ['gate', 'answer', cands.ref, 'all']), 'research-scope');
  const r = runWithWorks(root, ['gate', 'answer', again.ref, 'three queries']);
  const out = r.stdout + r.stderr;
  decision(r, 'research-candidates');
  assert.match(out, /OpenAlex could not be searched \([^)]*\) for 1 of 1 query;/, out);
});

test('research run again after `gate answer` stopped short searches the answered scope under the --queries it was asked under', () => {
  const root = paper();
  const scope = decision(run(root, ['research', '--queries=1']), 'research-scope');
  // The answer is recorded, but with no model key the step it finishes stops before searching.
  const stopped = scriptedCli(GENERATOR, { ANTHROPIC_API_KEY: undefined })(root, ['gate', 'answer', scope.ref, 'three queries']);
  assert.equal(stopped.status, 1, stopped.stdout + stopped.stderr);
  assert.match(stopped.stderr, /no LLM key configured/);

  const r = run(root, ['research']);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.match(out, /arXiv could not be searched \([^)]*\) for 1 of 1 query;/, out);
});

test('research refuses a scope choice kept with a --queries that names no number, and keeps the choice', () => {
  const root = paper();
  const scope = decision(run(root, ['research', '--queries=1']), 'research-scope');
  const file = join(root, '.paper', 'gates', 'research-scope.json');
  const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...record, args: { queries: 'abc' }, answer: { options: ['three queries'], answered_at: new Date().toISOString() } }));

  const r = run(root, ['research']);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /--queries takes a whole number of queries, 1 or more \(got "abc", kept with the scope choice\)/, out);
  assert.doesNotMatch(out, /could not be searched/, out);
  assert.equal(existsSync(join(root, '.paper', 'LIBRARY.json')), false);
  assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { ref: string }).ref, scope.ref, 'the choice is kept');
});
