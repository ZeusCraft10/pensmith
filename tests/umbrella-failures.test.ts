// tests/umbrella-failures.test.ts — a step's failure reads the same through bare pensmith.
//
// Bare `pensmith`, `next`, `resume` and `gate answer` run a step for the user.
// A step refused over the cost cap, or one whose model call failed, exits 2
// or 1 with a plain line when the verb is typed; run for the user, the same
// failure came out as "[pensmith] dispatch of '<verb>' failed: …" with exit
// 1, so a refusal looked like a crash and scripts could not tell the two
// apart. Each now exits as the verb does, with the verb's own line.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DryRunWriteError } from '../bin/lib/atomic-write.js';
import { describeFailure } from '../bin/lib/failure.js';
import { scriptedCli } from './lib/cli-env.js';
import { pendingDecision, runCli, startedPaper } from './lib/export-fixture.js';

const JOURNEY_MODEL = fileURLToPath(new URL('./lib/journey-generator.ts', import.meta.url));
const FAILING_MODEL = fileURLToPath(new URL('./lib/failing-generator.ts', import.meta.url));
// Proposes two search scopes, so research stops to ask which (tests/research-queries.test.ts).
const SCOPES_MODEL = fileURLToPath(new URL('./lib/research-queries-generator.ts', import.meta.url));

/** The line a failed step printed: its REFUSED or ERROR line on stderr. */
function failureLine(stderr: string): string {
  const line = stderr.split('\n').find((l) => /\b(REFUSED|ERROR) — /.test(l));
  assert.ok(line, `no REFUSED or ERROR line on stderr:\n${stderr}`);
  return line;
}

test('a step refused over the cost cap exits 2 with the verb’s own line through bare pensmith, next and resume', () => {
  const root = startedPaper('pensmith-umbrella-');
  // Live (no stub model), with a key that is never sent: the cap refuses
  // the first model call before anything goes out.
  const capped = { ANTHROPIC_API_KEY: 'sk-ant-not-sent', PENSMITH_NO_LLM: '0', PENSMITH_COST_CAP_USD: '0.000001' };
  const typed = runCli(['research'], root, capped);
  assert.equal(typed.status, 2, typed.stdout + typed.stderr);
  const expected = failureLine(typed.stderr);
  assert.match(expected, /REFUSED — .*cost cap/);
  for (const args of [[], ['next'], ['resume']]) {
    const r = runCli(args, root, capped);
    const label = `pensmith ${args.join(' ')}`.trim();
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.equal(failureLine(r.stderr), expected, label);
    assert.doesNotMatch(r.stderr, /dispatch of/, label);
    assert.doesNotMatch(r.stderr, /\n\s+at /, `${label}: no stack trace`);
  }
});

test('a model failure exits 1 with the verb’s own line through bare pensmith', () => {
  const root = startedPaper('pensmith-umbrella-');
  const cli = scriptedCli(FAILING_MODEL);
  const typed = cli(root, ['research']);
  assert.equal(typed.status, 1, typed.stdout + typed.stderr);
  const expected = failureLine(typed.stderr);
  assert.match(expected, /^pensmith: ERROR — the Anthropic request failed/);
  const r = cli(root, []);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(failureLine(r.stderr), expected);
  assert.doesNotMatch(r.stderr, /dispatch of/);
});

test('gate answer: the step it finishes fails the way the step does when typed', () => {
  const root = startedPaper('pensmith-umbrella-');
  writeFileSync(
    join(root, 'refs.bib'),
    '@article{visible2022,\n  title = {Visible islands in planar point sets},\n  author = {Leuchtner, Nicolas},\n  year = {2022},\n  journal = {Periodica Mathematica Hungarica}\n}\n' +
      '@incollection{covering2013,\n  title = {Covering islands in plane point sets},\n  author = {Fabila-Monroy, Ruy},\n  year = {2013},\n  booktitle = {Computational Geometry}\n}\n',
  );
  const added = runCli(['add', 'refs.bib'], root);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  const cli = scriptedCli(JOURNEY_MODEL);
  const asked = cli(root, ['outline']);
  assert.equal(asked.status, 3, asked.stdout + asked.stderr);
  const ref = String(pendingDecision(asked.stdout)['ref']);
  // The approved outline's section folders would go through a link, so the
  // step is refused when it first reads that folder.
  const outside = mkdtempSync(join(tmpdir(), 'pensmith-umbrella-outside-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  symlinkSync(outside, join(root, '.paper', 'sections'), 'dir');
  const r = cli(root, ['gate', 'answer', ref, 'approve']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(failureLine(r.stderr), /^pensmith: REFUSED — refused to read .*sections.*symbolic link/);
  assert.doesNotMatch(r.stderr, /dispatch of/);
});

// Research stops to ask which scope to search. The answer runs the search
// (recorded Crossref works), and the source evaluator's model call is the
// first one research makes after it.
const WORKS = { RESEARCH_QUERIES_FIRST: 'citekey stability first run' };

/**
 * A paper whose research waits on the scope question (`root`, with the gate's
 * ref), and a copy of it with the answer recorded, so `research` typed there
 * goes straight on to the search and the evaluator (`typedRoot`).
 */
function scopeAsked(): { root: string; ref: string; typedRoot: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-umbrella-scope-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: a topic no recorded registry answers\nDiscipline: other\n');
  const asked = scriptedCli(SCOPES_MODEL, WORKS)(root, ['research', '--queries=1']);
  assert.equal(asked.status, 3, asked.stdout + asked.stderr);
  const ref = String(pendingDecision(asked.stdout)['ref']);

  const typedRoot = mkdtempSync(join(tmpdir(), 'pensmith-umbrella-typed-'));
  cpSync(root, typedRoot, { recursive: true });
  const gateFile = join(typedRoot, '.paper', 'gates', 'research-scope.json');
  const record = JSON.parse(readFileSync(gateFile, 'utf8')) as Record<string, unknown>;
  writeFileSync(gateFile, JSON.stringify({ ...record, answer: { options: ['three queries'], answered_at: new Date().toISOString() } }));
  return { root, ref, typedRoot };
}

test('gate answer: a step it finishes that the cost cap refuses fails exactly as the typed step does', () => {
  const { root, ref, typedRoot } = scopeAsked();

  const capped = scriptedCli(SCOPES_MODEL, { ...WORKS, PENSMITH_COST_CAP_USD: '0.000001' });
  const typed = capped(typedRoot, ['research']);
  assert.equal(typed.status, 2, typed.stdout + typed.stderr);
  const expected = failureLine(typed.stderr);
  assert.match(expected, /^pensmith: REFUSED — .*cost cap/);

  const r = capped(root, ['gate', 'answer', ref, 'three queries']);
  assert.equal(r.status, typed.status, r.stdout + r.stderr);
  assert.equal(failureLine(r.stderr), expected);
  assert.doesNotMatch(r.stderr, /dispatch of/);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
});

// The evaluator's cap cannot be read: that is the cap's refusal, exit 2 with
// the config.toml line, not an evaluator that "gave no usable answer" and a
// list of unjudged candidates to choose from.
test('research over a config.toml it cannot parse is refused at the source evaluator with the parse error, not judged unevaluated', () => {
  const { typedRoot } = scopeAsked();
  writeFileSync(join(typedRoot, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 0.10\n\n[project]\ntitle = "Coastal wetlands\n');
  const r = scriptedCli(SCOPES_MODEL, WORKS)(typedRoot, ['research']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(failureLine(r.stderr), /^pensmith: REFUSED — \.paper\/config\.toml is not valid TOML \(line 5, column 26/);
  assert.doesNotMatch(r.stderr, /source evaluator|no candidate is kept/);
  assert.doesNotMatch(r.stdout, /research-candidates/, 'no list of candidates is kept for a choice');
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
});

// A write that gets to the chokepoint during a dry run is a bug of the step
// that tried it, and the dry run's promise holds: nothing was written. What
// the user reads is one line and the exit code of an error, not a stack.
test('a write refused during a dry run is reported as one line with exit 1, not as a stack trace', () => {
  const failure = describeFailure(new DryRunWriteError('/work/.paper/COMPILE-REFUSAL.json'));
  assert.ok(failure, 'a write refused during a dry run is a failure the CLI reports');
  assert.equal(failure.exitCode, 1);
  assert.equal(failure.text.split('\n').length, 1, failure.text);
  assert.match(failure.text, /^ERROR — dry run: refused to write \/work\/\.paper\/COMPILE-REFUSAL\.json/);
  assert.doesNotMatch(failure.text, /\n\s+at /);
});
