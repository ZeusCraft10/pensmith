// tests/no-key-message.test.ts — with no model key, a step says what to set, and promises nothing else.
//
// Every step that asks the model told a person with no key to "Run inside
// Claude Code (Tier 1) for key-free operation". Inside Claude Code these
// steps run the same CLI and need the same key, so the advice sent people to
// a place that fails the same way. Each step now names the variable its
// provider reads. These cases run the real CLI with no key set.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { outlineTable } from './lib/outline-fixture.js';

/** No model and no placeholder: the run a person with no key gets. */
const NO_KEY = { PENSMITH_NO_LLM: '' };

/** An assignment and nothing else; a paper whose intake is done; and one with section 1 in its outline. */
type Setup = 'assignment' | 'started' | 'outlined';

function paper(setup: Setup): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-no-key-'));
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on tidal energy policy.\n');
  if (setup === 'assignment') return root;
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  if (setup === 'outlined') {
    writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'intro', title: 'Introduction' }]));
  }
  return root;
}

/** Each step that asks the model, with the arguments and paper that bring it to the key check. */
const STEPS: Array<{ name: string; args: string[]; setup: Setup }> = [
  { name: 'new', args: ['new'], setup: 'assignment' },
  { name: 'research', args: ['research', '--yolo'], setup: 'started' },
  { name: 'outline', args: ['outline', '--yolo'], setup: 'started' },
  { name: 'plan', args: ['plan', '1'], setup: 'outlined' },
  { name: 'write', args: ['write', '1'], setup: 'outlined' },
  { name: 'plan', args: ['plan', '1', '--revise'], setup: 'outlined' },
];

for (const step of STEPS) {
  test(`pensmith ${step.args.join(' ')} with no key names the variable to set and promises no key-free mode`, () => {
    const root = paper(step.setup);
    const r = runCli(step.args, root, NO_KEY);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 1, out);
    assert.match(r.stderr, new RegExp(`pensmith ${step.name}: ERROR — no LLM key configured`), out);
    assert.match(r.stderr, /ANTHROPIC_API_KEY is not set/, `the message names the variable the provider reads:\n${out}`);
    assert.doesNotMatch(out, /key-free|Tier 1|without a key/i, out);
  });
}
