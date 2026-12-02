// tests/prompts-never-name-the-tool.test.ts — no prompt a model reads names the tool.
//
// The export refuses a document that names pensmith (the zero-trace rule), and
// the drafter is sent back a draft that does. A model echoes what its prompt
// says, so a prompt that tells it "pensmith deletes it" or "pensmith numbers
// the sections" invites the name into the paper. Only the data marker the
// prompts must quote, to say where data starts and ends, carries it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FENCE_CLOSE, FENCE_OPEN } from '../bin/lib/untrusted-fence.js';
import { draftProblems } from '../bin/lib/drafter-input.js';
import { headingProblems } from '../bin/lib/outline-read.js';

const PROMPTS = fileURLToPath(new URL('../templates/prompts/', import.meta.url));

test('no prompt template names the tool, outside the data marker it quotes', () => {
  const files = readdirSync(PROMPTS).filter((f) => f.endsWith('.md'));
  assert.ok(files.length >= 10, `found the prompt templates (${files.length})`);
  const named: string[] = [];
  for (const f of files) {
    const text = readFileSync(join(PROMPTS, f), 'utf8').split(FENCE_OPEN).join('').split(FENCE_CLOSE).join('');
    text.split('\n').forEach((line, i) => {
      if (/pensmith/i.test(line)) named.push(`${f}:${i + 1}: ${line.trim()}`);
    });
  }
  assert.deepEqual(named, [], `prompt lines that name the tool:\n${named.join('\n')}`);
});

test('the repair messages a drafter is sent back never name the tool either', () => {
  const problems = draftProblems({
    draft: 'It holds [@k] and more [1].\n\nIt is [@ k] too.\n\n## References\n\n[1] A. Ghost, "T," J., 2020.\n',
    gaps: [],
  }, ['k']);
  assert.ok(problems.length >= 2, problems.join('\n'));
  for (const p of problems) assert.doesNotMatch(p, /pensmith/i, p);
  // So with the outline author's.
  const outline = headingProblems('A Paper', [{ n: 1, slug: 'references', title: 'References', depends_on: [] }]);
  assert.ok(outline.length > 0);
  for (const p of outline) assert.doesNotMatch(p, /pensmith/i, p);
});
