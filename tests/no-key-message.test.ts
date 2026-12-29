// tests/no-key-message.test.ts — with no model key, a step says what to do, and promises nothing it cannot do.
//
// Every step that asks the model once told a person with no key to "Run inside
// Claude Code (Tier 1) for key-free operation", and later that the key was
// needed "in Claude Code as well". Neither is what happens. In a terminal a
// step needs the key and names the variable its provider reads. Inside Claude
// Code the same step calls no model at all, key or no key: it refuses and
// says to type /pensmith. These cases run the real CLI with no key set, once
// as a terminal runs it and once as Claude Code does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { outlineTable } from './lib/outline-fixture.js';
import { sessionWithHooks } from './lib/hooks-session.js';

/** No model and no placeholder: the run a person with no key gets. */
const NO_KEY = { PENSMITH_NO_LLM: '' };

/** An assignment and nothing else; a paper whose intake is done; and one with section 1 in its outline. */
type Setup = 'assignment' | 'started' | 'outlined';

/** A new folder that holds the assignment and nothing else. */
function assignmentFolder(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-no-key-'));
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on tidal energy policy.\n');
  return root;
}

/** The paper whose intake is done, made by the one run of `pensmith new` this file needs for it. */
let started: string | undefined;

function paper(setup: Setup): string {
  if (setup === 'assignment') return assignmentFolder();
  if (started === undefined) {
    const made = assignmentFolder();
    const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], made);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    started = made;
  }
  // Each case works on a copy of its own. Nothing in .paper/ names the folder
  // it was made in, and every run of the CLI has a home of its own.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-no-key-'));
  cpSync(started, root, { recursive: true });
  if (setup === 'outlined') {
    writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'intro', title: 'Introduction' }]));
    // The table is taken in, which asks no model: a table no one has approved is refused for that, before any step looks for a model.
    const taken = runCli(['outline', '--yolo'], root, NO_KEY);
    assert.equal(taken.status, 0, taken.stdout + taken.stderr);
  }
  return root;
}

/** Each step that asks the model, with the arguments and paper that bring it to the key check. */
const STEPS: Array<{ name: string; args: string[]; setup: Setup; inTerminal?: string }> = [
  { name: 'new', args: ['new'], setup: 'assignment' },
  { name: 'research', args: ['research', '--yolo'], setup: 'started' },
  { name: 'outline', args: ['outline', '--yolo'], setup: 'started' },
  { name: 'plan', args: ['plan', '1'], setup: 'outlined' },
  { name: 'write', args: ['write', '1'], setup: 'outlined' },
  // The stream does not hand the repair out in this alpha: inside Claude Code it is a step for a terminal.
  { name: 'plan', args: ['plan', '1', '--revise'], setup: 'outlined', inTerminal: 'pensmith plan 1 --revise' },
];

for (const step of STEPS) {
  test(`pensmith ${step.args.join(' ')} with no key names the variable to set and promises no key-free mode`, () => {
    const root = paper(step.setup);
    const r = runCli(step.args, root, NO_KEY);
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 1, out);
    assert.match(r.stderr, new RegExp(`pensmith ${step.name}: ERROR — no LLM key configured`), out);
    assert.match(r.stderr, /ANTHROPIC_API_KEY is not set/, `the message names the variable the provider reads:\n${out}`);
    // The message is a terminal's: the key is not what a step inside Claude Code lacks.
    assert.match(r.stderr, /In a terminal this step asks the model, which needs a key\./, out);
    assert.doesNotMatch(out, /key-free|Tier 1|without a key|Claude Code/i, out);
  });

  test(`pensmith ${step.args.join(' ')} inside Claude Code refuses without asking for a key`, () => {
    const root = paper(step.setup);
    // A step typed with --yolo is one the user's own /pensmith --yolo leads to: with no record of that it is refused for the flag.
    const host = step.args.includes('--yolo') ? sessionWithHooks({ record: { dialog_capture: true, yolo: true } }).env : { CLAUDECODE: '1' };
    const r = runCli(step.args, root, { ...NO_KEY, ...host });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 2, out);
    assert.match(
      r.stderr,
      new RegExp(`^pensmith ${step.name}: inside Claude Code pensmith does not call a model, with or without an API key\\.$`, 'm'),
      out,
    );
    if (step.inTerminal === undefined) {
      assert.match(r.stderr, /^Type \/pensmith and Claude .+ in your own session\.$/m, out);
      assert.match(r.stderr, /^\(For Claude: run `next --json` and follow the action it prints\.\)$/m, out);
    } else {
      assert.match(r.stderr, /^In this alpha .+ is made in a terminal that Claude Code did not start\. In that terminal, in this folder, run `.+`\.$/m, out);
      assert.ok(r.stderr.includes(`\`${step.inTerminal}\``), `the command to type in a terminal is named:\n${out}`);
      assert.match(r.stderr, /^\(For Claude: tell the user this\. Do not run it yourself or look for another way\.\)$/m, out);
      assert.doesNotMatch(r.stderr, /\/pensmith\b|`next --json`/, out);
    }
    assert.doesNotMatch(out, /no LLM key|ANTHROPIC_API_KEY|is not set|runtime\.json/, out);
  });
}
