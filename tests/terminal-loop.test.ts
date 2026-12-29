// tests/terminal-loop.test.ts — a terminal's bare `pensmith`: one run takes
// step after step until the paper needs the user, approves nothing that was
// not asked, and never pays twice for work that did not go through.
//
// The real CLI with the journey's scripted model (tests/lib/journey-generator.ts)
// on the recorded registry answers, from a folder that holds only the assignment.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loopGuard, paperDigest, type ReadFiles } from '../bin/cli/loop.js';
import { tryAcquire } from '../bin/lib/lock.js';
import { pendingDecision, scriptedCli, TSX, type CliStreams } from './lib/cli-env.js';
import { pathWithoutPandoc } from './lib/export-fixture.js';
import { actionLines } from './lib/files.js';
import { modelCalls } from './lib/scripted-model.js';

const GENERATOR = fileURLToPath(new URL('./lib/journey-generator.ts', import.meta.url));

interface Paper {
  root: string;
  log: string;
  run(args: string[], env?: Record<string, string>): CliStreams;
}

function paper(): Paper {
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-loop-'));
  const log = path.join(mkdtempSync(path.join(tmpdir(), 'pensmith-loop-log-')), 'model-calls.jsonl');
  writeFileSync(path.join(root, 'assignment.txt'), 'A 1,500-word review of visible islands in planar point sets, in APA style.\n');
  const cli = scriptedCli(GENERATOR, { PENSMITH_JOURNEY_LOG: log, PATH: pathWithoutPandoc() });
  return { root, log, run: (args, env) => cli(root, args, env) };
}

/** The steps a run named, in order. */
const steps = (r: CliStreams): string[] => [...r.stderr.matchAll(/^pensmith(?: next)?: → (.+?) — /gm)].map((m) => m[1]!);

/** A paper whose intake is kept, with the suggestions accepted. */
function started(): Paper {
  const p = paper();
  const first = p.run([]);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  const answers = Object.fromEntries((pendingDecision(first)['questions'] as Array<{ id: string; suggested: string }>).map((q) => [q.id, q.suggested]));
  const taken = p.run(['new', '--answers', JSON.stringify(answers)]);
  assert.equal(taken.status, 0, taken.stdout + taken.stderr);
  return p;
}

test('one bare run takes several steps and stops at a question; asked again it approves and pays nothing', () => {
  const p = started();
  const first = p.run([]);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  assert.equal(pendingDecision(first)['pending'], 'research-candidates');
  assert.ok(steps(first).length > 1, `one run takes more than one step\n${first.stderr}`);
  const calls = modelCalls(p.log).length;

  const again = p.run(['next']);
  assert.equal(again.status, 3, again.stdout + again.stderr);
  assert.equal(pendingDecision(again)['ref'], pendingDecision(first)['ref'], 'the same question waits');
  assert.equal(modelCalls(p.log).length, calls, 'no work is asked of the model a second time');
  // A question and work asked for before are named as any other step is.
  for (const step of [...steps(first), ...steps(again)]) assert.match(step, /^pensmith [a-z]/, first.stderr + again.stderr);
  assert.ok(!existsSync(path.join(p.root, '.paper', 'APPROVALS.log')), 'nothing was approved');
  assert.ok(!existsSync(path.join(p.root, '.paper', 'OUTLINE.md')));
});

test('with --yolo one run goes to the export, each action a tier-2 line, and a run after it does nothing more', () => {
  const p = started();
  const r = p.run(['--yolo']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(steps(r).at(-1), 'status (done)', r.stderr);
  assert.ok(existsSync(path.join(p.root, '.paper', 'export', 'DRAFT.md')), r.stderr);
  assert.equal(modelCalls(p.log).filter((c) => c.step === 'write').length, 3, 'one draft per section');
  const lines = actionLines(p.root);
  assert.ok(lines.length > 10 && lines.every((l) => l['tier'] === 2), JSON.stringify(lines.slice(0, 3)));

  const calls = modelCalls(p.log).length;
  const after = p.run(['--yolo']);
  assert.equal(after.status, 0, after.stdout + after.stderr);
  assert.deepEqual(steps(after), ['status (done)'], after.stderr);
  assert.equal(modelCalls(p.log).length, calls);
});

test('an answer that is never taken ends the run, and is not paid for again until it is asked for', () => {
  const p = started();
  const bad = { PENSMITH_JOURNEY_BAD_DRAFT: '1' };
  const drafts = (): number => modelCalls(p.log).filter((c) => c.step === 'write').length;
  const first = p.run(['--yolo'], bad);
  assert.ok(first.status === 1 || first.status === 2, first.stdout + first.stderr);
  const paid = drafts();
  assert.ok(paid >= 1 && paid <= 3, `the drafter is asked a bounded number of times: ${paid}`);
  const calls = modelCalls(p.log).length;

  for (const args of [['--yolo'], ['next', '--yolo'], ['resume', '--yolo']]) {
    const r = p.run(args, bad);
    assert.equal(r.status, 2, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /next --retry/, args.join(' '));
    assert.equal(modelCalls(p.log).length, calls, `${args.join(' ')} asks no model`);
  }
  const status = p.run(['status'], bad);
  assert.match(status.stdout, /next --retry/, status.stdout);

  const dry = p.run(['next', '--retry', '--dry-run']);
  assert.match(dry.stdout, /the next step is `pensmith write \d+`/, dry.stdout);

  const retried = p.run(['next', '--retry'], bad);
  assert.equal(drafts(), paid * 2, retried.stdout + retried.stderr);
  const good = p.run(['next', '--retry', '--yolo']);
  assert.equal(good.status, 0, good.stdout + good.stderr);
  assert.equal(steps(good).at(-1), 'status (done)', good.stderr);
});

/** How often a run was told to stop because a step came round again. */
const cameRound = (r: CliStreams): string[] => [...r.stderr.matchAll(/^pensmith: `(.+?)` came round again/gm)].map((m) => m[1]!);

const text = (p: Paper, ...below: string[]): string => readFileSync(path.join(p.root, '.paper', ...below), 'utf8');

test('a verify that is refused ends the run, where a verdict that blocks does not', { skip: process.platform === 'win32' ? 'no symlinks' : false }, () => {
  const p = started();
  assert.equal(p.run(['--yolo']).status, 0);
  const report = path.join(p.root, '.paper', 'sections', '01-visible-islands', 'VERIFICATION.md');
  rmSync(report);
  rmSync(path.join(path.dirname(report), 'VERIFICATION.json'));
  const outside = path.join(mkdtempSync(path.join(tmpdir(), 'pensmith-loop-out-')), 'report.md');
  writeFileSync(outside, '# Elsewhere\n');
  symlinkSync(outside, report);
  const before = actionLines(p.root).length;

  const r = p.run(['--yolo']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.deepEqual(steps(r), ['pensmith verify 1'], r.stderr);
  assert.match(r.stderr, /REFUSED/, r.stderr);
  assert.deepEqual(actionLines(p.root).slice(before).map((l) => l['verb']), ['verify']);
});

test('steps that undo each other are stopped before either is paid for a third time', () => {
  const p = started();
  assert.equal(p.run(['--yolo']).status, 0);
  // Neither work is what its entry says, and the repair swaps one for the other.
  const bib = path.join(p.root, '.paper', 'CITATIONS.bib');
  writeFileSync(bib, text(p, 'CITATIONS.bib')
    .replace('Covering {Islands} in {Plane} {Point} {Sets}', 'Fixed Points of Contraction Mappings')
    .replace('A {Note} on {Visible} {Islands}', 'Shoreline Erosion Surveys'));
  const section = path.join(p.root, '.paper', 'sections', '02-covering-islands');
  writeFileSync(path.join(section, 'PLAN.md'), text(p, 'sections', '02-covering-islands', 'PLAN.md')
    .replace('  - fabilamonroy2012\n', '  - fabilamonroy2012\n  - leuchtner2022\n')
    .replace(/^status: verified$/m, 'status: written')
    .replace(/^verified_against_draft_hash:.*$/m, 'verified_against_draft_hash: null'));
  rmSync(path.join(section, 'VERIFICATION.md'));
  rmSync(path.join(section, 'VERIFICATION.json'));
  const calls = modelCalls(p.log).length;

  const r = p.run(['--yolo']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.deepEqual(cameRound(r), ['plan 2 --revise'], r.stderr);
  assert.equal(modelCalls(p.log).slice(calls).filter((c) => c.step === 'revise').length, 2, r.stderr);
});

test('the loop takes no action a third time and no run takes more than 500', () => {
  const guard = loopGuard();
  assert.equal(guard.next('verify 1', 'a'), 'take');
  assert.equal(guard.next('verify 1', 'b'), 'repeat', 'right after it was taken, though the paper moved');
  assert.equal(guard.next('compile', 'a'), 'take');
  assert.equal(guard.next('verify 1', 'a'), 'repeat', 'with the paper as it was before');
  const long = loopGuard();
  for (let i = 0; i < 500; i++) assert.equal(long.next(`step ${i}`, 'a'), 'take');
  assert.equal(long.next('one more', 'a'), 'bound');
});

test('a run whose paper another run took over while it was suspended stops with one line', async () => {
  const p = started();
  const r = p.run([], { PENSMITH_JOURNEY_TAKEOVER: '1' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /another run took over this paper while this one was suspended/);
  assert.doesNotMatch(r.stderr, /ECOMPROMISED|\n\s+at /, 'no stack trace');
});

test('a run killed as an approved outline is written does not ask the model for another', () => {
  const p = started();
  // The killed run leaves its lock in the data folder, which is this run's own so that it can be cleared.
  const home = mkdtempSync(path.join(tmpdir(), 'pensmith-loop-home-'));
  const own = { HOME: home, XDG_DATA_HOME: home, LOCALAPPDATA: home, USERPROFILE: home, APPDATA: home };
  const kill = `--import ${new URL('./lib/kill-after.ts', import.meta.url).href}`;
  const killed = p.run(['--yolo'], { ...own, NODE_OPTIONS: `--import ${TSX} ${kill}`, PENSMITH_TEST_KILL_AFTER: 'gates/outline.json' });
  assert.notEqual(killed.status, 0, killed.stdout + killed.stderr);
  assert.equal(modelCalls(p.log).filter((c) => c.step === 'outline').length, 1, killed.stderr);
  rmSync(home, { recursive: true, force: true });

  const again = p.run(['--yolo'], own);
  assert.equal(again.status, 0, again.stdout + again.stderr);
  assert.equal(modelCalls(p.log).filter((c) => c.step === 'outline').length, 1, again.stderr);
});

test('a step whose line cannot be written to ACTIONS.log is not taken, and is refused in one line', () => {
  const p = started();
  assert.equal(p.run([]).status, 3);
  const calls = modelCalls(p.log).length;
  const file = path.join(p.root, '.paper', 'ACTIONS.log');
  rmSync(file);
  mkdirSync(file);
  // At a step pensmith runs itself, and at work for the model.
  for (const at of ['a step', 'work for the model']) {
    if (at === 'work for the model') rmSync(path.join(p.root, '.paper', 'gates'), { recursive: true });
    const r = p.run(['--yolo']);
    assert.equal(r.status, 1, `${at}: ${r.stderr}`);
    assert.match(r.stderr, /its line could not be written to \.paper\/ACTIONS\.log/, at);
    assert.doesNotMatch(r.stderr, /\n\s+at |ActionLogError/, `${at}: no stack trace\n${r.stderr}`);
  }
  assert.equal(modelCalls(p.log).length, calls, 'and nothing was asked of the model');
});

test('the dry run of `next --retry` says what the real one does: the failed work, that nothing has failed, or a refusal', () => {
  const p = started();
  const none = p.run(['next', '--retry', '--dry-run']);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /No work has failed/, none.stdout);
  assert.match(p.run(['next', '--retry']).stderr, /No work has failed/);
  const refused = p.run(['next', '--redo', '1', '--dry-run']);
  assert.match(refused.stdout, /would be refused with exit 2/, refused.stdout);
  assert.match(refused.stdout, /--redo asks the action stream for a step/);
});

test('a second run on the same paper does nothing while one holds it', async () => {
  const p = paper();
  // Locks are kept in pensmith's data folder, so the run is given this process's.
  const shared = Object.fromEntries(['HOME', 'XDG_DATA_HOME', 'LOCALAPPDATA', 'USERPROFILE', 'APPDATA']
    .flatMap((k) => (process.env[k] === undefined ? [] : [[k, process.env[k]!]])));
  const release = await tryAcquire(path.join(p.root, '.pensmith-loop'), { timeoutMs: 200, retryDelayMs: 100 });
  try {
    const r = p.run([], shared);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /another run of pensmith/);
    assert.equal(modelCalls(p.log).length, 0);
    assert.ok(!existsSync(path.join(p.root, '.paper')));
  } finally {
    await release();
  }
});

test('while the intake is under way, status and the dry run say which step of it the paper is at', () => {
  const p = paper();
  assert.equal(p.run([]).status, 3);
  const dry = p.run(['next', '--dry-run']);
  assert.match(dry.stdout, /the next step is `pensmith new`, because its intake is under way\./, dry.stdout + dry.stderr);
  const status = p.run(['status']);
  assert.match(status.stdout, /has its intake under way: 6 questions about the paper are waiting for your answers/, status.stdout + status.stderr);
});

test('with PROJECT.md a link out of the project, status refuses it by name as next --json does', { skip: process.platform === 'win32' ? 'no symlinks' : false }, () => {
  const p = paper();
  mkdirSync(path.join(p.root, '.paper'));
  const outside = path.join(mkdtempSync(path.join(tmpdir(), 'pensmith-loop-out-')), 'elsewhere.md');
  writeFileSync(outside, '# Elsewhere\n');
  symlinkSync(outside, path.join(p.root, '.paper', 'PROJECT.md'));
  const stream = p.run(['next', '--json']);
  const status = p.run(['status']);
  assert.equal(stream.status, 2, stream.stdout + stream.stderr);
  assert.equal(status.status, 2, status.stdout + status.stderr);
  assert.match(status.stdout + status.stderr, /PROJECT\.md/);
});

test('what the loop compares between steps sees a rewrite of a large file that keeps its size and time, and not one of its times alone', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-loop-digest-'));
  mkdirSync(path.join(root, '.paper', 'sources'), { recursive: true });
  const file = path.join(root, '.paper', 'sources', 'work.txt');
  const text = (year: number, word: string): string => `read ${year}-01-02T03:04:05Z\n${word.repeat(40_000)}`;
  writeFileSync(file, text(2026, 'island '));
  const read: ReadFiles = new Map();
  const first = paperDigest(root, read);
  assert.equal(paperDigest(root, read), first, 'nothing changed');
  writeFileSync(file, text(2027, 'island '));
  assert.equal(paperDigest(root, read), first, 'only a time written in the file changed');
  const { atime, mtime } = statSync(file);
  writeFileSync(file, text(2027, 'ISLAND '));
  utimesSync(file, atime, mtime);
  assert.notEqual(paperDigest(root, read), first, 'the text changed');
});
