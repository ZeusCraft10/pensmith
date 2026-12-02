// tests/research-queries.test.ts — `pensmith research --queries=<n>` searches at most n queries.
//
// The help listed --queries, but research never read it: every query of the
// chosen scope was searched on every registry whatever the user passed, so
// it could not limit registry traffic (arXiv allows one request every three
// seconds). The real CLI runs with a scripted model whose scope has three
// queries; the first is answered by Crossref and OpenAlex, the others by no
// registry, so the warnings show which queries were searched.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptedCli } from './lib/cli-env.js';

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
