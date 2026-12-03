// tests/global-flags.test.ts — the global flags work in every form the parser takes.
//
// --dry-run, --offline, --estimate, --yolo and --show-prompts were applied
// only when typed exactly as `--dry-run`. citty also reads `--dry-run=true`
// and `--dryRun`, so those reached the verb as a no-op: `research
// --dry-run=true` ran research, and `add <doi> --offline=true` went to the
// network. Typed before the verb, `--yolo` never reached the verb either. And
// an explicit verb took any flag it did not know (`--dryrun`) without a word.
// These cases drive the real CLI in a temp paper and check what it wrote.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REAL_VERB_LOADERS } from '../bin/pensmith.js';
import { scriptedCli } from './lib/cli-env.js';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';

const JOURNEY_MODEL = fileURLToPath(new URL('./lib/journey-generator.ts', import.meta.url));

/** A paper whose intake is done, so its next step is research. */
function startedPaper(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-global-flags-'));
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return root;
}

/** Every file under `dir` with a hash of its content, to see whether a run wrote anything. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[p.slice(dir.length)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

/** A paper with the two-source library the journey model outlines from. */
function paperWithLibrary(): string {
  const root = startedPaper();
  writeFileSync(
    join(root, 'refs.bib'),
    '@article{visible2022,\n  title = {Visible islands in planar point sets},\n  author = {Leuchtner, Nicolas},\n  year = {2022},\n  journal = {Periodica Mathematica Hungarica}\n}\n' +
      '@incollection{covering2013,\n  title = {Covering islands in plane point sets},\n  author = {Fabila-Monroy, Ruy},\n  year = {2013},\n  booktitle = {Computational Geometry}\n}\n',
  );
  const added = runCli(['add', 'refs.bib'], root);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  return root;
}

test('--dry-run in each form the parser takes runs nothing and writes nothing', () => {
  const root = startedPaper();
  const before = snapshot(root);
  for (const args of [
    ['research', '--dry-run=true'],
    ['research', '--dryRun'],
    ['research', '--dryRun=true'],
    ['--dry-run', 'research'],
    ['--dryRun', 'research'],
    ['--dry-run=true', 'research'],
  ]) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 0, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /pensmith --dry-run: would run `pensmith research/, label);
    assert.deepEqual(snapshot(root), before, `${label} wrote to the paper`);
  }
});

test('--offline in each form the parser takes refuses the lookup', () => {
  const root = startedPaper();
  for (const args of [
    ['add', '10.1234/never-looked-up', '--offline=true'],
    ['--offline', 'add', '10.1234/never-looked-up'],
    ['--offline=true', 'add', '10.1234/never-looked-up'],
  ]) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /DOI lookup requires network access and is disabled in offline/, label);
  }
});

test('--yolo typed before the verb reaches the verb', () => {
  const root = paperWithLibrary();
  const cli = scriptedCli(JOURNEY_MODEL);
  // Without --yolo, outline stops for the person to approve it (exit 3).
  const r = cli(root, ['--yolo', 'outline']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /"pending":/, 'outline asked for approval though --yolo was typed');
  assert.ok(readdirSync(join(root, '.paper', 'sections')).length > 0, 'the approved outline made no section folders');
});

test('--no-yolo and --yolo=false leave the approval gate on', () => {
  const root = paperWithLibrary();
  const cli = scriptedCli(JOURNEY_MODEL);
  for (const args of [['outline', '--no-yolo'], ['outline', '--yolo=false'], ['--yolo=false', 'outline']]) {
    const r = cli(root, args);
    assert.equal(r.status, 3, `pensmith ${args.join(' ')}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /"pending":/);
  }
});

test('outline --no-counter reaches outline (it was read as a switch named "counter")', () => {
  const root = paperWithLibrary();
  const cli = scriptedCli(JOURNEY_MODEL);
  const r = cli(root, ['outline', '--no-counter']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const gates = join(root, '.paper', 'gates');
  const records = readdirSync(gates).map((f) => JSON.parse(readFileSync(join(gates, f), 'utf8')) as { args: Record<string, unknown> });
  assert.equal(records.length, 1);
  assert.equal(records[0]?.args['no-counter'], true, 'the outline was proposed without the waiver');
});

test('a global flag given a value other than true or false is refused, not guessed', () => {
  const root = startedPaper();
  const before = snapshot(root);
  for (const args of [
    ['research', '--dry-run=maybe'],
    ['--offline=1', 'research'],
    ['outline', '--yolo=0'],
    ['--no-yolo=true'],
  ]) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /takes no value|true or false/, label);
    assert.deepEqual(snapshot(root), before, `${label} wrote to the paper`);
  }
});

test('an explicit verb refuses a flag it does not take, and runs nothing', () => {
  const root = startedPaper();
  const before = snapshot(root);
  for (const [args, suggestion] of [
    [['research', '--dryrun'], /--dry-run/],
    [['status', '--josn'], null],
    [['write', '1', '--froce'], /--force/],
    [['write', '-1'], null],
  ] as Array<[string[], RegExp | null]>) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /unknown option/, label);
    assert.match(r.stderr, new RegExp(`pensmith ${args[0]}\\b`), `${label}: the message names the command`);
    if (suggestion) assert.match(r.stderr, suggestion, label);
    assert.deepEqual(snapshot(root), before, `${label} wrote to the paper`);
  }
});

test('an explicit verb still takes its own flags, in kebab and camel case, and a value that looks like a flag', () => {
  const root = startedPaper();
  // Each runs as a dry run; the point is that the flags parse.
  for (const args of [
    ['write', '1', '--maxParallel', '2', '--dry-run'],
    ['write', '--max-parallel=2', '--force=false', '--dry-run'],
    ['outline', '--no-counter', '--no-force', '--dry-run'],
    ['research', '--dry-run', '--show-prompts'],
    ['write', '1', '--dry-run', '--force'],
    ['research', '--queries', '--not-a-flag', '--dry-run'],
  ]) {
    const r = runCli(args, root);
    assert.doesNotMatch(r.stderr, /unknown option|takes no value/, `pensmith ${args.join(' ')}\n${r.stderr}`);
    assert.match(r.stdout, /pensmith --dry-run:/, `pensmith ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }
});

test('no command declares an option whose name starts with "no", which the parser could never set', async () => {
  // citty reads every typed --no-<name> as <name> turned off, so an option
  // declared as `no-counter` is never set by typing it.
  for (const [verb, load] of Object.entries(REAL_VERB_LOADERS)) {
    const cmd = await load();
    const def = typeof cmd.args === 'function' ? await cmd.args() : (cmd.args ?? {});
    for (const name of Object.keys(def)) {
      assert.doesNotMatch(name, /^no(-|[A-Z])/, `pensmith ${verb} declares ${name}`);
    }
  }
});
