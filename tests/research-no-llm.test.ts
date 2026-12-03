// tests/research-no-llm.test.ts — with PENSMITH_NO_LLM, research says no model ran.
//
// Research asks the model to propose search scopes. Under PENSMITH_NO_LLM no
// model runs and the answer is a placeholder, which research then tried to
// read as JSON and reported as "topic-disambiguator response is not valid
// JSON": a model fault that never happened. This runs the real CLI.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';

test('research under PENSMITH_NO_LLM says no model ran, not that its answer was bad', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-research-no-llm-'));
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const started = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(started.status, 0, started.stdout + started.stderr);

  const r = runCli(['research'], root);
  const out = r.stdout + r.stderr;
  assert.doesNotMatch(out, /not valid JSON|failed schema validation/, out);
  assert.match(r.stderr, /no model ran \(PENSMITH_NO_LLM\)/, out);
  assert.match(r.stderr, /searching the topic as one query/, out);
});
