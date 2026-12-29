// tests/approval-gates.test.ts — approval gates work without a terminal.
//
// Claude Code's Bash tool, CI and pipes have no terminal. The outline,
// research and revise gates then failed after the paid work, discarded what
// they had made, never showed it, and told the caller to "Use --yolo"; `plan N
// --revise` crashed with a stack trace (exit 1); and done's export
// confirmation could only be answered at a terminal. Now each gate keeps what
// it proposed, prints one JSON line {pending, gate, ref, summary, options,
// default, how_to_answer} and exits 3; running the step again shows the same
// decision without redoing the work; `pensmith gate answer <ref> <option>`
// records the person's answer and finishes the step with exactly what was
// shown; a rejection writes nothing and exits 2; nothing suggests --yolo.

import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _setGeneratorForTest, type Generator } from '../bin/lib/anthropic.js';
import { initState } from '../bin/lib/state.js';
import { GATE_LABELS, GATE_NAMES, openGate, questionSha256, recordIssuedQuestion, type GateName } from '../bin/lib/gates.js';
import { EXPORT_CONFIRM_QUESTION } from '../bin/cli/done.js';
import { writeVerificationFixture } from './lib/verification-fixture.js';
import { approvalLines } from './lib/approvals-log.js';
import { isolatedCliEnv } from './lib/cli-env.js';
import { FAKE_TERMINAL, FAKE_TERMINAL_ALL } from './lib/fake-terminal.js';
import { compiledUncitedPaper } from './lib/paper-stages.js';
import { sessionWithHooks } from './lib/hooks-session.js';

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

// ---------------------------------------------------------------------------
// Harness: in-process verbs with a scripted model; stdout and stderr captured.
// ---------------------------------------------------------------------------

let out = '';
let err = '';
let realOut: typeof process.stdout.write;
let realErr: typeof process.stderr.write;
let prevCwd = '';
const ENV = ['PENSMITH_NO_LLM', 'ANTHROPIC_API_KEY', 'PENSMITH_OFFLINE'];
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  prevCwd = process.cwd();
  for (const k of ENV) saved[k] = process.env[k];
  delete process.env['PENSMITH_NO_LLM'];
  delete process.env['PENSMITH_OFFLINE'];
  process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-not-sent';
  out = '';
  err = '';
  realOut = process.stdout.write.bind(process.stdout);
  realErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = ((c: string | Uint8Array, ...rest: unknown[]): boolean => {
    out += typeof c === 'string' ? c : Buffer.from(c).toString('utf8');
    return (realOut as (c: string | Uint8Array, ...r: unknown[]) => boolean)(c, ...rest);
  }) as typeof process.stdout.write;
  process.stderr.write = ((c: string | Uint8Array): boolean => {
    err += typeof c === 'string' ? c : Buffer.from(c).toString('utf8');
    return true;
  }) as typeof process.stderr.write;
  process.exitCode = 0;
});

afterEach(() => {
  process.stdout.write = realOut;
  process.stderr.write = realErr;
  _setGeneratorForTest(null);
  process.chdir(prevCwd);
  process.exitCode = 0;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

interface Call { system: string }

function model(calls: Call[], answer: (c: Call) => unknown): Generator {
  return {
    async generate(req) {
      const call = { system: req.system };
      calls.push(call);
      const a = answer(call);
      return {
        text: typeof a === 'string' ? a : JSON.stringify(a),
        model: req.model, stop: 'complete', stopReason: 'end_turn',
        usage: [{ model: req.model, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      };
    },
  };
}

type Run = (c: { args: Record<string, unknown> }) => Promise<Record<string, unknown> | undefined>;

async function verb(name: 'outline' | 'research' | 'gate' | 'plan', root: string, args: Record<string, unknown>): Promise<{ exit: number; res: Record<string, unknown> }> {
  const mod = await import(`../bin/cli/${name}.js`) as Record<string, { run: Run }>;
  const cmd = mod[`${name}Command`]!;
  process.chdir(root);
  out = '';
  err = '';
  process.exitCode = 0;
  const res = (await cmd.run({ args })) ?? {};
  return { exit: Number(process.exitCode ?? 0), res };
}

/**
 * The last decision line printed. The test runner's own reports reach the
 * captured stdout too, sometimes with no newline before the verb's line, so
 * the line is found by its opening key rather than by where it starts.
 */
function pending(): Record<string, unknown> {
  const line = out.trim().split('\n')
    .map((l) => (l.includes('{"pending":') ? l.slice(l.lastIndexOf('{"pending":')) : ''))
    .filter((l) => l.length > 0)
    .pop();
  assert.ok(line, `no JSON line on stdout:\n${out}\n${err}`);
  return JSON.parse(line) as Record<string, unknown>;
}

function gateFiles(root: string): string[] {
  const dir = join(root, '.paper', 'gates');
  return existsSync(dir) ? readdirSync(dir) : [];
}

// ---------------------------------------------------------------------------
// The outline approval
// ---------------------------------------------------------------------------

const OUTLINE = {
  title: 'Tidal Power and Estuaries',
  thesis: 'Tidal barrages trade clean power for estuary change.',
  sections: [
    { slug: 'introduction', title: 'Introduction', purpose: 'Frame it.', depends_on: [], word_target: 300, assigned_sources: [], counterargument: false },
    { slug: 'evidence', title: 'Evidence', purpose: 'Survey it.', depends_on: ['introduction'], word_target: 900, assigned_sources: ['smith2020'], counterargument: false },
  ],
};

async function outlinePaper(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-gates-outline-'));
  const pdir = join(root, '.paper');
  mkdirSync(pdir, { recursive: true });
  await initState(root);
  writeFileSync(join(pdir, 'PROJECT.md'), '# p\n\n## Assignment\n\nArgue whether tidal power is worth it.\n');
  writeFileSync(join(pdir, 'INTAKE.json'), JSON.stringify({
    $schemaVersion: 1, topic: 'tidal power', discipline: 'other', length_words: 1500,
    citation_style: 'apa', audience: 'a course', counterargument: 'optional',
  }));
  writeFileSync(join(pdir, 'LIBRARY.json'), JSON.stringify({
    $schemaVersion: 2, researched_at: '2026-11-01T00:00:00.000Z',
    entries: [{ id: 'smith2020', type: 'article-journal', title: 'Tidal barrages', author: [{ family: 'Smith', given: 'J' }], issued: { 'date-parts': [[2020]] },
      DOI: '10.1000/smith2020', custom: { identities: ['doi:10.1000/smith2020'], added_at: '2026-11-01T00:00:00.000Z' } }],
  }));
  return root;
}

test('outline without a terminal keeps the checked proposal, shows it with a ref, exits 3 and writes no outline', async () => {
  const root = await outlinePaper();
  const calls: Call[] = [];
  _setGeneratorForTest(model(calls, () => OUTLINE));
  const r = await verb('outline', root, { yolo: false, force: false });
  assert.equal(r.exit, 3, `${out}\n${err}`);
  const p = pending();
  assert.equal(p['gate'], 'outline');
  assert.match(String(p['ref']), /^outline-[0-9a-f]{12}$/);
  assert.deepEqual(p['options'], ['approve', 'reject']);
  assert.match(String(p['outline']), /Evidence/, 'the proposal itself is shown');
  assert.match(String(p['how_to_answer']), new RegExp(`pensmith gate answer ${String(p['ref'])}`));
  assert.doesNotMatch(out + err, /--yolo/, 'never suggests --yolo');
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')), 'no outline is written before approval');
  assert.equal(calls.length, 1);

  // Asked again before the answer: the same decision, and no new model call.
  const again = await verb('outline', root, { yolo: false, force: false });
  assert.equal(again.exit, 3);
  assert.equal(pending()['ref'], p['ref']);
  assert.equal(calls.length, 1, 'the kept proposal is shown again, not paid for again');

  // Approved: exactly that outline is written, still with no model call.
  const a = await verb('gate', root, { action: 'answer', ref: p['ref'], option: 'approve' });
  assert.equal(a.exit, 0, `${out}\n${err}`);
  assert.equal(calls.length, 1);
  const stored = JSON.parse(readFileSync(join(root, '.paper', 'OUTLINE.json'), 'utf8')) as { sections: Array<{ slug: string }> };
  assert.deepEqual(stored.sections.map((s) => s.slug), ['introduction', 'evidence']);
  assert.deepEqual(gateFiles(root), [], 'an answered decision is removed');
});

test('outline: a rejected proposal writes nothing and exits 2', async () => {
  const root = await outlinePaper();
  _setGeneratorForTest(model([], () => OUTLINE));
  await verb('outline', root, { yolo: false, force: false });
  const ref = pending()['ref'];
  const r = await verb('gate', root, { action: 'answer', ref, option: 'reject' });
  assert.equal(r.exit, 2, `${out}\n${err}`);
  assert.match(out, /outline rejected/);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
  assert.deepEqual(gateFiles(root), []);
});

test('gate answer refuses an option the decision does not offer, and a ref that is not waiting (exit 2)', async () => {
  const root = await outlinePaper();
  _setGeneratorForTest(model([], () => OUTLINE));
  await verb('outline', root, { yolo: false, force: false });
  const shown = pending();
  const ref = String(shown['ref']);
  const bad = await verb('gate', root, { action: 'answer', ref, option: 'yes' });
  assert.equal(bad.exit, 2);
  assert.match(err, /not an option here: yes/);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
  const gone = await verb('gate', root, { action: 'answer', ref: 'outline-000000000000', option: 'approve' });
  assert.equal(gone.exit, 2);
  assert.match(err, /no decision with ref/);
  const list = await verb('gate', root, { action: 'list' });
  assert.equal(list.exit, 0);
  assert.equal(pending()['ref'], ref, '`gate list` shows the decision still waiting');
  assert.deepEqual(pending(), shown, '`gate list` prints the line the step printed, proposal included');
});

test('outline: a proposal kept for an intake that changed since is not applied', async () => {
  const root = await outlinePaper();
  const calls: Call[] = [];
  _setGeneratorForTest(model(calls, () => OUTLINE));
  await verb('outline', root, { yolo: false, force: false });
  writeFileSync(join(root, '.paper', 'INTAKE.json'), JSON.stringify({
    $schemaVersion: 1, topic: 'wave power', discipline: 'other', length_words: 1500,
    citation_style: 'apa', audience: 'a course', counterargument: 'optional',
  }));
  const r = await verb('outline', root, { yolo: false, force: false });
  assert.equal(r.exit, 3);
  assert.equal(calls.length, 2, 'a new proposal is made for the new intake');
});

const REDONE = {
  ...OUTLINE,
  sections: [
    { slug: 'background', title: 'Background', purpose: 'Set it up.', depends_on: [], word_target: 400, assigned_sources: [], counterargument: false },
    { slug: 'evidence', title: 'Evidence', purpose: 'Survey it.', depends_on: ['background'], word_target: 900, assigned_sources: ['smith2020'], counterargument: false },
    { slug: 'objections', title: 'Objections', purpose: 'Answer them.', depends_on: ['evidence'], word_target: 300, assigned_sources: [], counterargument: true },
  ],
};

function storedSlugs(root: string): string[] {
  const stored = JSON.parse(readFileSync(join(root, '.paper', 'OUTLINE.json'), 'utf8')) as { sections: Array<{ slug: string }> };
  return stored.sections.map((s) => s.slug);
}

test('outline --force without a terminal: approving the new proposal replaces the outline', async () => {
  const root = await outlinePaper();
  let answer: unknown = OUTLINE;
  const calls: Call[] = [];
  _setGeneratorForTest(model(calls, () => answer));
  assert.equal((await verb('outline', root, { yolo: true, force: false })).exit, 0, `${out}\n${err}`);
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence']);

  answer = REDONE;
  const r = await verb('outline', root, { yolo: false, force: true });
  assert.equal(r.exit, 3, `${out}\n${err}`);
  const ref = pending()['ref'];
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence'], 'nothing is replaced before approval');

  const a = await verb('gate', root, { action: 'answer', ref, option: 'approve' });
  assert.equal(a.exit, 0, `${out}\n${err}`);
  assert.doesNotMatch(out, /not regenerating/, 'the approved proposal is not discarded for the old outline');
  assert.deepEqual(storedSlugs(root), ['background', 'evidence', 'objections'], 'the approved outline replaces the old one');
  assert.equal(calls.length, 2, 'approving calls no model');
  assert.deepEqual(gateFiles(root), []);
});

test('outline --force: rejecting the new proposal keeps the existing outline (exit 2)', async () => {
  const root = await outlinePaper();
  let answer: unknown = OUTLINE;
  _setGeneratorForTest(model([], () => answer));
  await verb('outline', root, { yolo: true, force: false });
  answer = REDONE;
  await verb('outline', root, { yolo: false, force: true });
  const a = await verb('gate', root, { action: 'answer', ref: pending()['ref'], option: 'reject' });
  assert.equal(a.exit, 2, `${out}\n${err}`);
  assert.match(out, /existing outline is kept/);
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence']);
});

test('outline --force: a proposal kept for an outline edited since is not applied', async () => {
  const root = await outlinePaper();
  let answer: unknown = OUTLINE;
  _setGeneratorForTest(model([], () => answer));
  await verb('outline', root, { yolo: true, force: false });
  answer = REDONE;
  await verb('outline', root, { yolo: false, force: true });
  const ref = pending()['ref'];
  const md = join(root, '.paper', 'OUTLINE.md');
  writeFileSync(md, readFileSync(md, 'utf8').replace('| Introduction |', '| Opening |'));
  const a = await verb('gate', root, { action: 'answer', ref, option: 'approve' });
  assert.match(err, /proposed for an earlier intake or outline/);
  assert.equal(a.exit, 2, 'the answer is refused, and no new proposal is paid for');
  assert.ok(!storedSlugs(root).includes('background'), 'a replacement shown for another outline is never applied');
});

test('outline --no-counter without a terminal: approving applies the waiver the proposal was made under', async () => {
  const root = await outlinePaper();
  writeFileSync(join(root, '.paper', 'INTAKE.json'), JSON.stringify({
    $schemaVersion: 1, topic: 'tidal power', discipline: 'other', length_words: 1500,
    citation_style: 'apa', audience: 'a course', counterargument: 'required',
  }));
  _setGeneratorForTest(model([], () => OUTLINE));
  const r = await verb('outline', root, { yolo: false, force: false, counter: false });
  assert.equal(r.exit, 3, `${out}\n${err}`);
  const a = await verb('gate', root, { action: 'answer', ref: pending()['ref'], option: 'approve' });
  assert.equal(a.exit, 0, `${out}\n${err}`);
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence']);
});

test('outline --yolo with a proposal still kept: it is not shown again (no exit 3)', async () => {
  const root = await outlinePaper();
  const calls: Call[] = [];
  _setGeneratorForTest(model(calls, () => OUTLINE));
  assert.equal((await verb('outline', root, { yolo: false, force: false })).exit, 3);
  const r = await verb('outline', root, { yolo: true, force: false });
  assert.equal(r.exit, 0, `${out}\n${err}`);
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence']);
  assert.deepEqual(gateFiles(root), [], 'the kept proposal is dropped');
});

/**
 * Record `option` as the answer to the kept decision `id` ('outline',
 * 'revise-1'), as `gate answer` does before it runs the step again.
 */
function answerKept(root: string, id: string, option: string): void {
  const file = join(root, '.paper', 'gates', `${id}.json`);
  const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  record['answer'] = { options: [option], answered_at: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(record, null, 2));
}

test('outline --yolo with a kept --force proposal the user approved: the approved replacement is applied, not lost', async () => {
  // The answer was recorded, but the outline run that applies it did not
  // finish. A later `outline --yolo` closed the kept proposal and kept the
  // old outline ("not regenerating"), so the replacement the user approved
  // was lost without a word.
  const root = await outlinePaper();
  let answer: unknown = OUTLINE;
  const calls: Call[] = [];
  _setGeneratorForTest(model(calls, () => answer));
  assert.equal((await verb('outline', root, { yolo: true, force: false })).exit, 0, `${out}\n${err}`);
  answer = REDONE;
  assert.equal((await verb('outline', root, { yolo: false, force: true })).exit, 3, `${out}\n${err}`);
  answerKept(root, 'outline', 'approve');

  const r = await verb('outline', root, { yolo: true, force: false });
  assert.equal(r.exit, 0, `${out}\n${err}`);
  assert.deepEqual(storedSlugs(root), ['background', 'evidence', 'objections'], 'the approved replacement is the outline');
  assert.equal(calls.length, 2, 'applying it calls no model');
  assert.deepEqual(gateFiles(root), []);
});

test('outline --yolo with a kept proposal the user rejected: nothing is written, and the rejection stands', async () => {
  const root = await outlinePaper();
  const calls: Call[] = [];
  _setGeneratorForTest(model(calls, () => OUTLINE));
  assert.equal((await verb('outline', root, { yolo: false, force: false })).exit, 3);
  answerKept(root, 'outline', 'reject');
  const r = await verb('outline', root, { yolo: true, force: false });
  assert.equal(r.exit, 2, `${out}\n${err}`);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
  assert.equal(calls.length, 1, 'no new proposal is paid for');
});

test('outline: a stale answered proposal advises --force only when it was proposed with --force', async () => {
  // Proposed with no outline present: a plain `pensmith outline` proposes again.
  const plain = await outlinePaper();
  _setGeneratorForTest(model([], () => OUTLINE));
  await verb('outline', plain, { yolo: false, force: false });
  const ref = pending()['ref'];
  writeFileSync(join(plain, '.paper', 'INTAKE.json'), JSON.stringify({
    $schemaVersion: 1, topic: 'wave power', discipline: 'other', length_words: 1500,
    citation_style: 'apa', audience: 'a course', counterargument: 'optional',
  }));
  const a = await verb('gate', plain, { action: 'answer', ref, option: 'approve' });
  assert.equal(a.exit, 2, `${out}\n${err}`);
  assert.match(out + err, /Run `pensmith outline` for a new proposal/);
  assert.doesNotMatch(out + err, /pensmith outline --force/);

  // Proposed with --force to replace an outline: --force is what proposes again.
  const forced = await outlinePaper();
  let answer: unknown = OUTLINE;
  _setGeneratorForTest(model([], () => answer));
  await verb('outline', forced, { yolo: true, force: false });
  answer = REDONE;
  await verb('outline', forced, { yolo: false, force: true });
  const fref = pending()['ref'];
  const md = join(forced, '.paper', 'OUTLINE.md');
  writeFileSync(md, readFileSync(md, 'utf8').replace('| Introduction |', '| Opening |'));
  const b = await verb('gate', forced, { action: 'answer', ref: fref, option: 'approve' });
  assert.equal(b.exit, 2, `${out}\n${err}`);
  assert.match(out + err, /Run `pensmith outline --force` for a new proposal/);
});

/** The kept outline decision's file, as JSON. */
function keptOutline(root: string): { file: string; record: Record<string, unknown> & { shown?: { pending: string; extra: Record<string, unknown> } } } {
  const file = join(root, '.paper', 'gates', 'outline.json');
  return { file, record: JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> };
}

test('outline: a proposal kept by an earlier build, whose record says nothing of what was shown, is still listed, shown again and answered', async () => {
  const root = await outlinePaper();
  const calls: Call[] = [];
  _setGeneratorForTest(model(calls, () => OUTLINE));
  assert.equal((await verb('outline', root, { yolo: false, force: false })).exit, 3);
  const shown = pending();
  // Gate records written before the line's `shown` was kept have none.
  const { file, record } = keptOutline(root);
  delete record.shown;
  writeFileSync(file, JSON.stringify(record, null, 2));

  assert.equal((await verb('gate', root, { action: 'list' })).exit, 0);
  const listed = pending();
  assert.equal(listed['ref'], shown['ref'], '`gate list` still lists it');
  assert.equal(listed['pending'], 'outline', 'named by its gate, with nothing kept of what it showed');

  const again = await verb('outline', root, { yolo: false, force: false });
  assert.equal(again.exit, 3, `${out}\n${err}`);
  assert.deepEqual(pending(), shown, 'the step shows the kept proposal again, as it showed it the first time');
  assert.equal(calls.length, 1, 'the kept proposal is not paid for again');

  const a = await verb('gate', root, { action: 'answer', ref: shown['ref'], option: 'approve' });
  assert.equal(a.exit, 0, `${out}\n${err}`);
  assert.equal(calls.length, 1);
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence'], 'the approved proposal is written');
  assert.deepEqual(gateFiles(root), []);
});

test('outline: a kept proposal is shown again as an approval would write it, not as its record says it was shown', async () => {
  const root = await outlinePaper();
  _setGeneratorForTest(model([], () => OUTLINE));
  await verb('outline', root, { yolo: false, force: false });
  const shown = pending();
  const { file, record } = keptOutline(root);
  record.shown!.extra['outline'] = '# Not the outline an approval writes\n';
  writeFileSync(file, JSON.stringify(record, null, 2));

  assert.equal((await verb('outline', root, { yolo: false, force: false })).exit, 3);
  assert.equal(pending()['outline'], shown['outline'], 'the outline shown is the kept proposal');
  assert.doesNotMatch(out, /Not the outline an approval writes/);
});

// The spawned CLI sees a terminal: stdin and stdout report a TTY (stdin stays
// the pipe the test types into, so raw mode is a no-op), and outline asks
// with its confirm prompt, as it does a person at a terminal.
/** Run the CLI at a fake terminal; when `prompt` is on stdout or stderr, run `meanwhile`, then type `answer`. */
function cliAtTerminal(root: string, args: string[], prompt: string, meanwhile: () => void, answer: string, fake = FAKE_TERMINAL): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ['--import', fake, '--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd: root,
    env: isolatedCliEnv({ PENSMITH_NO_LLM: undefined, PENSMITH_OFFLINE: '1', ANTHROPIC_API_KEY: undefined, GPTZERO_API_KEY: undefined }),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let asked = false;
  const answerOnce = (): void => {
    if (asked || !(stdout + stderr).includes(prompt)) return;
    asked = true;
    meanwhile();
    child.stdin.end(answer);
  };
  child.stderr.on('data', (c: Buffer) => { stderr += c.toString('utf8'); answerOnce(); });
  child.stdout.on('data', (c: Buffer) => { stdout += c.toString('utf8'); answerOnce(); });
  const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  return new Promise((resolve) => child.on('close', (status) => {
    clearTimeout(timer);
    resolve({ status, stdout, stderr });
  }));
}

test('outline at a terminal: a kept proposal is checked against LIBRARY.json as it is when the user approves, not as it was when asked', async () => {
  const root = await outlinePaper();
  _setGeneratorForTest(model([], () => OUTLINE));
  assert.equal((await verb('outline', root, { yolo: false, force: false })).exit, 3);
  const library = join(root, '.paper', 'LIBRARY.json');
  const held = JSON.parse(readFileSync(library, 'utf8')) as { entries: unknown[] };

  // While the question waits, smith2020 (which section 2 is assigned) leaves the library.
  const r = await cliAtTerminal(root, ['outline'], 'Accept this outline', () => {
    writeFileSync(library, JSON.stringify({ ...held, entries: [] }));
  }, 'y');
  assert.ok(r.stdout.includes('Accept this outline'), `the user is asked at the terminal:\n${r.stdout}\n${r.stderr}`);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /section 2 \(evidence\) assigns smith2020, which LIBRARY\.json does not hold/);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')), 'no outline assigning a source the library no longer holds is written');
});

// ---------------------------------------------------------------------------
// Research: the scope and the candidates
// ---------------------------------------------------------------------------

function researchProject(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-gates-research-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  // Recorded registry answers for this query (tests/fixtures/cassettes/crossref/synthetic-research-rerun.json).
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: citekey stability first run\nDiscipline: other\n');
  return root;
}

const SCOPES = { scopes: [
  { label: 'stability', queries: ['citekey stability first run'] },
  { label: 'history', queries: ['citekey stability first run'] },
] };

function researchModel(calls: Call[]): Generator {
  return model(calls, (c) => {
    if (/disambiguat|scopes/i.test(c.system) && !c.system.includes('"id"')) return SCOPES;
    const block = /"id"/.test(c.system) ? c.system : '';
    const ids = [...block.matchAll(/"id":\s*"([^"]+)"/g)].map((m) => m[1]);
    return { verdicts: ids.map((id) => ({ id, keep: true, reason: 'in scope' })) };
  });
}

test('research without a terminal asks for the scope, then the candidates, each kept until answered, and merges what the user chose', async () => {
  const root = researchProject();
  const calls: Call[] = [];
  _setGeneratorForTest(researchModel(calls));
  const first = await verb('research', root, { yolo: false });
  assert.equal(first.exit, 3, `${out}\n${err}`);
  const scope = pending();
  assert.equal(scope['gate'], 'research-scope');
  assert.deepEqual(scope['options'], ['stability', 'history']);
  assert.doesNotMatch(out + err, /--yolo/);
  const afterScope = calls.length;

  const second = await verb('gate', root, { action: 'answer', ref: scope['ref'], option: 'history' });
  assert.equal(second.exit, 3, `${out}\n${err}`);
  const cands = pending();
  assert.equal(cands['gate'], 'research-candidates');
  assert.equal(cands['multiple'], true);
  const options = cands['options'] as string[];
  assert.ok(options.length > 0, 'the candidates are offered');
  assert.ok(Array.isArray(cands['candidates']), 'each candidate is shown');
  assert.ok(calls.length > afterScope, 'the chosen scope was searched and screened');
  assert.ok(!existsSync(join(root, '.paper', 'LIBRARY.json')) || !(JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { researched_at?: string }).researched_at,
    'research is not done before the candidates are approved');

  const before = calls.length;
  const third = await verb('gate', root, { action: 'answer', ref: cands['ref'], option: options[0] });
  assert.equal(third.exit, 0, `${out}\n${err}`);
  assert.equal(calls.length, before, 'approving the candidates calls no model');
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string }>; researched_at?: string };
  assert.deepEqual(lib.entries.map((e) => e.id), [options[0]], 'exactly the chosen candidate is merged');
  assert.equal(typeof lib.researched_at, 'string');
  assert.deepEqual(gateFiles(root), []);
  // Each choice leaves its approval line; a scope is named by its place in the list, not by its label (a model's text).
  assert.deepEqual(approvalLines(root).map((l) => [l['gate'], l['id'], l['ref'], l['options'], l['captured_by']]), [
    ['research-scope', 'research-scope', scope['ref'], ['scope 2'], 'command_line'],
    ['research-candidates', 'research-candidates', cands['ref'], [options[0]], 'command_line'],
  ]);
  assert.doesNotMatch(readFileSync(join(root, '.paper', 'APPROVALS.log'), 'utf8'), /history|stability/);
  writeFileSync(join(root, '.paper', 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'gates-research', createdAt: new Date().toISOString(), sections: [] }));
  const status = cli(root, ['status']).stdout;
  assert.match(status, /^ {4}search scope: given on a command line\n {4}sources: given on a command line$/m, status);
});

test('research: answering a kept candidate list needs no model key and no network', async () => {
  const root = researchProject();
  const calls: Call[] = [];
  _setGeneratorForTest(researchModel(calls));
  await verb('research', root, { yolo: false });
  await verb('gate', root, { action: 'answer', ref: pending()['ref'], option: 'history' });
  const cands = pending();
  assert.equal(cands['gate'], 'research-candidates');
  const options = cands['options'] as string[];

  // The key is gone and the network is off: choosing from the kept list needs neither.
  delete process.env['ANTHROPIC_API_KEY'];
  process.env['PENSMITH_OFFLINE'] = '1';
  const r = await verb('gate', root, { action: 'answer', ref: cands['ref'], option: options[0] });
  assert.equal(r.exit, 0, `${out}\n${err}`);
  const lib = JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: Array<{ id: string }>; researched_at?: string };
  assert.deepEqual(lib.entries.map((e) => e.id), [options[0]]);
  assert.equal(typeof lib.researched_at, 'string');
});

/** Replace what the kept `gate` decision's record says it showed. */
function editShown(root: string, gate: string, edit: (extra: Record<string, unknown>) => void): void {
  const file = join(root, '.paper', 'gates', `${gate}.json`);
  const record = JSON.parse(readFileSync(file, 'utf8')) as { shown: { extra: Record<string, unknown> } };
  edit(record.shown.extra);
  writeFileSync(file, JSON.stringify(record, null, 2));
}

test('research: the kept scopes and candidates are shown again as an answer would choose from them, not as their record says they were shown', async () => {
  const root = researchProject();
  _setGeneratorForTest(researchModel([]));
  await verb('research', root, { yolo: false });
  const scope = pending();
  editShown(root, 'research-scope', (extra) => { extra['scopes'] = [{ label: 'edited-scope', queries: ['something else'] }]; });
  assert.equal((await verb('research', root, { yolo: false })).exit, 3);
  assert.deepEqual(pending()['scopes'], SCOPES.scopes, 'the scopes shown are the ones an answer picks from');

  await verb('gate', root, { action: 'answer', ref: scope['ref'], option: 'history' });
  const cands = pending();
  assert.equal(cands['gate'], 'research-candidates');
  editShown(root, 'research-candidates', (extra) => {
    extra['scope'] = 'edited-scope';
    (extra['candidates'] as Array<Record<string, unknown>>)[0]!['title'] = 'EDITED SHOWN TITLE';
  });
  assert.equal((await verb('research', root, { yolo: false })).exit, 3);
  const again = pending();
  assert.equal(again['scope'], 'history');
  assert.deepEqual(again['candidates'], cands['candidates'], 'the candidates shown are the ones an answer keeps');
  assert.doesNotMatch(out, /EDITED SHOWN TITLE|edited-scope/);
});

// ---------------------------------------------------------------------------
// plan N --revise, through the CLI (offline: the deterministic proposal)
// ---------------------------------------------------------------------------

function cli(root: string, args: string[], env: Record<string, string | undefined> = {}): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd: root,
    env: isolatedCliEnv({ PENSMITH_NO_LLM: '1', PENSMITH_OFFLINE: '1', ANTHROPIC_API_KEY: undefined, GPTZERO_API_KEY: undefined, ...env }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

function lastJson(stdout: string): Record<string, unknown> {
  const line = stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop();
  assert.ok(line, `no JSON line on stdout: ${stdout}`);
  return JSON.parse(line) as Record<string, unknown>;
}

const FLAGGED = 'Barrages change sediment [@ghost2020]. Tides are regular [@real2020].\n';

function revisePaper(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-gates-revise-'));
  const pdir = join(root, '.paper');
  const sdir = join(pdir, 'sections', '01-intro');
  mkdirSync(sdir, { recursive: true });
  writeFileSync(join(pdir, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'gates-revise', createdAt: new Date().toISOString(), sections: [{ n: 1, slug: 'intro' }] }));
  writeFileSync(join(pdir, 'OUTLINE.md'), '| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n| 1 | intro | Intro | | 300 | ghost2020, real2020 |\n');
  writeFileSync(join(pdir, 'CITATIONS.bib'), '@article{real2020, title={Real}, author={Doe, Jane}, year={2020}, doi={10.1000/real}}\n');
  // Research has run, so the router reaches the section.
  writeFileSync(join(pdir, 'RESEARCH.md'), '# Research\n');
  writeFileSync(join(sdir, 'DRAFT.md'), FLAGGED);
  writeFileSync(join(sdir, 'PLAN.md'), `---\nsection: 1\nslug: intro\nstatus: failed\nassigned_sources: [ghost2020, real2020]\nverified_against_draft_hash: null\n---\n## Brief\n\nVoice: plain.\n`);
  writeVerificationFixture(sdir, {
    n: 1, slug: 'intro', draft: FLAGGED, assignedSources: ['ghost2020', 'real2020'],
    citations: [{ citekey: 'ghost2020', verdict: 'FABRICATED' }, { citekey: 'real2020', verdict: 'OK' }],
  });
  return root;
}

test('plan --revise without a terminal keeps the proposed change (exit 3, no stack trace); approving it applies exactly that change', () => {
  const root = revisePaper();
  const r = cli(root, ['plan', '1', '--revise']);
  assert.equal(r.status, 3, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /at .*\.ts:\d+|ApprovalUnavailableError/, 'no stack trace');
  assert.doesNotMatch(r.stdout + r.stderr, /--yolo/);
  const p = lastJson(r.stdout);
  assert.equal(p['gate'], 'revise');
  assert.match(String(p['ref']), /^revise-1-[0-9a-f]{12}$/);
  assert.deepEqual(p['options'], ['approve', 'reject']);
  assert.match(String(p['change']), /ghost2020/);
  const draft = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  assert.equal(readFileSync(draft, 'utf8'), FLAGGED, 'nothing changes before approval');

  const a = cli(root, ['gate', 'answer', String(p['ref']), 'approve']);
  assert.equal(a.status, 0, `${a.stdout}\n${a.stderr}`);
  const after = readFileSync(draft, 'utf8');
  assert.doesNotMatch(after, /ghost2020/, 'the approved removal is applied');
  assert.match(after, /\[@real2020\]/);
  assert.deepEqual(gateFiles(root), []);
});

test('plan --revise --yolo: a model key removed between proposals stops the next proposal (exit 1)', async () => {
  const root = revisePaper();
  process.env['PENSMITH_OFFLINE'] = '1';
  const calls: Call[] = [];
  // Each proposal names a source outside the plan, so --yolo asks again; the key goes after the first.
  _setGeneratorForTest(model(calls, () => {
    delete process.env['ANTHROPIC_API_KEY'];
    return {
      action: 'swap', flagged_citekey: 'ghost2020', replacement_citekey: 'nobody2099', rationale: 'A source outside the plan.',
      patch: { before_excerpt: '[@ghost2020]', after_excerpt: '[@nobody2099]' },
    };
  }));
  const r = await verb('plan', root, { n: '1', revise: true, yolo: true, force: false });
  assert.equal(r.exit, 1, `${out}\n${err}`);
  assert.match(err, /no LLM key configured/);
  assert.equal(calls.length, 1, 'no proposal is asked for once the key is gone');
  assert.doesNotMatch(out, /retries exhausted/);
  assert.equal(readFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'utf8'), FLAGGED);
});

test('plan --revise --yolo with a kept change the user approved: exactly that change is applied, with no new proposal', async () => {
  // The answer was recorded, but the run that applies it did not finish. A
  // later `plan 1 --revise --yolo` dropped the approved change and asked the
  // model for a new one, which --yolo then applied unseen.
  const root = revisePaper();
  const calls: Call[] = [];
  const swap = {
    action: 'swap', flagged_citekey: 'ghost2020', replacement_citekey: 'real2020', rationale: 'The assigned source makes the claim.',
    patch: { before_excerpt: '[@ghost2020]', after_excerpt: '[@real2020]' },
  };
  let answer: unknown = swap;
  _setGeneratorForTest(model(calls, () => answer));
  assert.equal((await verb('plan', root, { n: '1', revise: true, yolo: false, force: false })).exit, 3, `${out}\n${err}`);
  answerKept(root, 'revise-1', 'approve');
  answer = { ...swap, replacement_citekey: 'nobody2099', patch: { before_excerpt: '[@ghost2020]', after_excerpt: '[@nobody2099]' } };

  const r = await verb('plan', root, { n: '1', revise: true, yolo: true, force: false });
  assert.equal(r.exit, 0, `${out}\n${err}`);
  assert.equal(readFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'utf8'), 'Barrages change sediment [@real2020]. Tides are regular [@real2020].\n');
  assert.equal(calls.length, 1, 'applying it calls no model');
  assert.deepEqual(gateFiles(root), []);
});

test('plan --revise --yolo with a kept change the user rejected: DRAFT.md is left as it was, and the rejection stands', () => {
  const root = revisePaper();
  assert.equal(cli(root, ['plan', '1', '--revise']).status, 3);
  answerKept(root, 'revise-1', 'reject');
  const r = cli(root, ['plan', '1', '--revise', '--yolo']);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.equal(readFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'utf8'), FLAGGED, 'no new change is applied');
  assert.deepEqual(gateFiles(root), []);
});

test('plan --revise: `gate list` shows the kept change as the step did', () => {
  const root = revisePaper();
  const p = lastJson(cli(root, ['plan', '1', '--revise']).stdout);
  const listed = lastJson(cli(root, ['gate', 'list']).stdout);
  assert.deepEqual(listed, p);
  assert.equal(listed['pending'], 'revise-approval');
  assert.match(String(listed['change']), /ghost2020/);
});

test('plan --revise: applying a kept change needs no model key', () => {
  const root = revisePaper();
  const p = lastJson(cli(root, ['plan', '1', '--revise']).stdout);
  // No model and no key now: the change was proposed already.
  const a = cli(root, ['gate', 'answer', String(p['ref']), 'approve'], { PENSMITH_NO_LLM: undefined });
  assert.equal(a.status, 0, `${a.stdout}\n${a.stderr}`);
  assert.doesNotMatch(a.stderr, /no LLM key configured/);
  assert.doesNotMatch(readFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'utf8'), /ghost2020/);
});

test('plan --revise: a rejected change leaves DRAFT.md as it was and exits 2', () => {
  const root = revisePaper();
  const p = lastJson(cli(root, ['plan', '1', '--revise']).stdout);
  const r = cli(root, ['gate', 'answer', String(p['ref']), 'reject']);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.equal(readFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'utf8'), FLAGGED);
});

test('plan --revise: a repair that cannot be applied exits 2, and the router stops there instead of sending the paper back to it', async () => {
  const root = revisePaper();
  const draft = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  const narrative = 'As @ghost2020 shows, barrages change sediment. Tides are regular [@real2020].\n';
  writeFileSync(draft, narrative);
  writeVerificationFixture(join(root, '.paper', 'sections', '01-intro'), {
    n: 1, slug: 'intro', draft: narrative, assignedSources: ['ghost2020', 'real2020'],
    citations: [{ citekey: 'ghost2020', verdict: 'FABRICATED' }, { citekey: 'real2020', verdict: 'OK' }],
  });
  const { resolveNextAction } = await import('../bin/lib/router.js');
  const before = await resolveNextAction(root);
  assert.equal(before.verb, 'plan', JSON.stringify(before));

  const r = cli(root, ['plan', '1', '--revise']);
  assert.equal(r.status, 2, `a refused repair is a refused step:\n${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /Not applied: @ghost2020 is a narrative citation/);
  assert.equal(readFileSync(draft, 'utf8'), narrative);

  const after = await resolveNextAction(root);
  assert.equal(after.verb, 'status', `not sent back to the same revise: ${JSON.stringify(after)}`);
  assert.equal((after as { reason?: string }).reason, 'attention');
  const why = String((after as { why?: string }).why);
  assert.match(why, /narrative citation/, 'the reason says why the repair was not applied');
  assert.match(why, /pensmith plan 1 --revise/, 'another proposal can still be asked for by hand');
  assert.match(why, /pensmith write 1 --force/);

  // Once the draft is edited, the section is verified again as usual.
  writeFileSync(draft, 'Barrages change sediment. Tides are regular [@real2020].\n');
  assert.equal((await resolveNextAction(root)).verb, 'verify');
});

test('plan --revise: a change the user rejected is not proposed again from bare pensmith', async () => {
  const root = revisePaper();
  const p = lastJson(cli(root, ['plan', '1', '--revise']).stdout);
  assert.equal(cli(root, ['gate', 'answer', String(p['ref']), 'reject']).status, 2);
  const { resolveNextAction } = await import('../bin/lib/router.js');
  const d = await resolveNextAction(root);
  assert.equal(d.verb, 'status', JSON.stringify(d));
  assert.match(String((d as { why?: string }).why), /the user rejected the change proposed for \[@ghost2020\]/);
});

test('plan --revise: a change kept for a draft edited since is not applied', () => {
  const root = revisePaper();
  const p = lastJson(cli(root, ['plan', '1', '--revise']).stdout);
  const draft = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  const edited = 'Barrages change sediment a great deal [@ghost2020]. Tides are regular [@real2020].\n';
  writeFileSync(draft, edited);
  const r = cli(root, ['gate', 'answer', String(p['ref']), 'approve']);
  assert.notEqual(r.status, 0);
  assert.equal(readFileSync(draft, 'utf8'), edited, 'a change shown for another draft is never applied');
});

// ---------------------------------------------------------------------------
// done: the export confirmation
// ---------------------------------------------------------------------------

test('done without a terminal keeps the audit with a ref; asked again it shows the same decision; `gate answer <ref> export` exports', async () => {
  const root = await compiledUncitedPaper();
  const first = cli(root, ['done', '--format', 'md']);
  assert.equal(first.status, 3, `${first.stdout}\n${first.stderr}`);
  const p = lastJson(first.stdout);
  assert.equal(p['gate'], 'export');
  assert.deepEqual(p['options'], ['export', 'cancel']);
  assert.equal(p['default'], 'cancel');
  assert.match(String(p['how_to_answer']), /pensmith gate answer export-[0-9a-f]{12} <option>/);
  assert.doesNotMatch(first.stdout + first.stderr, /--yolo/);
  assert.ok(!existsSync(join(root, '.paper', 'export')));

  const again = cli(root, ['done', '--format', 'md']);
  assert.equal(again.status, 3);
  assert.equal(lastJson(again.stdout)['ref'], p['ref'], 'the kept audit is shown again, not redone');

  const a = cli(root, ['gate', 'answer', String(p['ref']), 'export']);
  assert.equal(a.status, 0, `${a.stdout}\n${a.stderr}`);
  assert.match(a.stdout, /pensmith done: exported /);
  assert.ok(existsSync(join(root, '.paper', 'export', 'DRAFT.md')));
  assert.ok(existsSync(join(root, '.paper', 'FINAL.md')));
  assert.deepEqual(gateFiles(root), []);
});

test('done: `gate answer <ref> cancel` exports nothing and exits 2', async () => {
  const root = await compiledUncitedPaper();
  const p = lastJson(cli(root, ['done', '--format', 'md']).stdout);
  const r = cli(root, ['gate', 'answer', String(p['ref']), 'cancel']);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /export cancelled/);
  assert.ok(!existsSync(join(root, '.paper', 'export')));
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')));
});

test('done: an export confirmed for a draft that changed since is not exported', async () => {
  const root = await compiledUncitedPaper();
  const p = lastJson(cli(root, ['done', '--format', 'md']).stdout);
  writeFileSync(join(root, '.paper', 'DRAFT.md'), '# Intro\n\nEdited after the question was asked.\n');
  const r = cli(root, ['gate', 'answer', String(p['ref']), 'export']);
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'the edited draft is refused by the export gate');
});

const EDIT_ON_TOUCH = fileURLToPath(new URL('./lib/edit-on-touch.ts', import.meta.url));

test('done: a draft edited after the checks and before the confirmation is matched to its compile does not reuse the kept answer', async () => {
  const root = await compiledUncitedPaper();
  const p = lastJson(cli(root, ['done', '--format', 'md']).stdout);
  const draft = join(root, '.paper', 'DRAFT.md');
  const edit = '# Intro\n\nEdited by the user while done runs.\n';
  // done first looks at INTAKE.json for the citation style, after the blocking
  // gate and the re-check and before it asks which compile the kept answer is about.
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, '--import', EDIT_ON_TOUCH, PENSMITH_TS, 'gate', 'answer', String(p['ref']), 'export'], {
    cwd: root,
    env: isolatedCliEnv({
      PENSMITH_NO_LLM: '1', PENSMITH_OFFLINE: '1', ANTHROPIC_API_KEY: undefined, GPTZERO_API_KEY: undefined,
      PENSMITH_TEST_TOUCH: join(root, '.paper', 'INTAKE.json'), PENSMITH_TEST_EDIT_FILE: draft, PENSMITH_TEST_EDIT_TEXT: edit,
    }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  const said = `${r.stdout}\n${r.stderr}`;
  assert.equal(readFileSync(draft, 'utf8'), edit, `the edit landed during the run:\n${said}`);
  assert.match(r.stderr, /the export confirmation kept earlier was for another draft, bibliography or format; the audit runs again/, said);
  assert.equal(r.status, 3, said);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing is exported on the strength of the kept answer');
});

// ---------------------------------------------------------------------------
// How an answer was given, and what the paper keeps of it
// ---------------------------------------------------------------------------

/** The CLI with a terminal on stdin and stdout (FAKE_TERMINAL), nothing typed, and nothing it could ask in a pipe. */
function cliAtPrompt(root: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, ['--import', FAKE_TERMINAL, '--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd: root,
    env: isolatedCliEnv({ PENSMITH_NO_LLM: '1', PENSMITH_OFFLINE: '1', ANTHROPIC_API_KEY: undefined, GPTZERO_API_KEY: undefined }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

/** A paper with a proposed outline kept for the user's approval, and the decision's ref. */
async function outlineKept(): Promise<{ root: string; ref: string }> {
  const root = await outlinePaper();
  _setGeneratorForTest(model([], () => OUTLINE));
  assert.equal((await verb('outline', root, { yolo: false, force: false })).exit, 3, `${out}\n${err}`);
  return { root, ref: String(pending()['ref']) };
}

test('gate answer outside Claude Code: at a terminal\'s prompt the answer is recorded as `terminal`, through a pipe as `command_line`, and status says each in its own words', async () => {
  const atPrompt = await outlineKept();
  const piped = await outlineKept();
  const cases = [
    { ...atPrompt, run: cliAtPrompt, capturedBy: 'terminal', words: 'outline: approved by you in a terminal' },
    { ...piped, run: cli, capturedBy: 'command_line', words: 'outline: given on a command line' },
  ];
  for (const { root, ref, run, capturedBy, words } of cases) {
    // The label the question offers is an answer, as the option word is.
    const r = run(root, ['gate', 'answer', ref, 'Approve']);
    assert.equal(r.status, 0, `${capturedBy}: ${r.stdout}\n${r.stderr}`);
    assert.deepEqual(storedSlugs(root), ['introduction', 'evidence'], `${capturedBy}: the approved outline is written`);
    const [line, ...more] = approvalLines(root);
    assert.deepEqual(more, [], 'one approval, one line');
    const { readOutline } = await import('../bin/lib/outline-read.js');
    const { approvedOutline } = await import('../bin/lib/approvals.js');
    const read = readOutline(root);
    assert.ok(read.ok);
    // The line names what was approved too: the hash of the outline now written.
    assert.deepEqual({ ...line, time: null }, { time: null, gate: 'outline', id: 'outline', ref, options: ['approve'], captured_by: capturedBy, of: approvedOutline(read.outline.sections) });
    const status = cli(root, ['status']);
    assert.ok(status.stdout.includes(`  approvals (how each was given):\n    ${words}\n`), `${capturedBy}:\n${status.stdout}`);
  }
});

test('gate answer inside Claude Code with no session record: an outline approval is taken as relayed by Claude; an export confirmation is refused', async () => {
  const { root, ref } = await outlineKept();
  const r = cli(root, ['gate', 'answer', ref, 'Approve'], { CLAUDECODE: '1' });
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence']);
  assert.deepEqual(approvalLines(root).map((l) => l['captured_by']), ['model_attested']);
  const status = cli(root, ['status'], { CLAUDECODE: '1' });
  assert.match(status.stdout, /^ {4}outline: relayed by Claude, not confirmed$/m, status.stdout);

  const done = await compiledUncitedPaper();
  const p = lastJson(cli(done, ['done', '--format', 'md']).stdout);
  for (const answer of ['export', 'Export']) {
    const refused = cli(done, ['gate', 'answer', String(p['ref']), answer], { CLAUDECODE: '1' });
    assert.equal(refused.status, 2, `${refused.stdout}\n${refused.stderr}`);
    assert.match(refused.stderr, /only the user can confirm/);
    assert.doesNotMatch(refused.stderr, /`|\bpensmith [a-z]+\b(?!:)/, 'it names no command for Claude to run');
  }
  assert.ok(!existsSync(join(done, '.paper', 'export')), 'nothing is exported');
  const kept = JSON.parse(readFileSync(join(done, '.paper', 'gates', 'export.json'), 'utf8')) as Record<string, unknown>;
  assert.equal(kept['answer'], undefined, 'the confirmation is still waiting');
  assert.deepEqual(approvalLines(done), []);
  // A --yolo on that command line is not the user's either.
  const yolo = cli(root, ['gate', 'answer', ref, '--yolo'], { CLAUDECODE: '1' });
  assert.equal(yolo.status, 2, `${yolo.stdout}\n${yolo.stderr}`);
});

test('with --yolo in a terminal a waiting outline is approved by the step the stream hands out, and the approval line says `yolo`', async () => {
  const { root, ref } = await outlineKept();
  const next = cli(root, ['next', '--json', '--yolo']);
  assert.equal(next.status, 0, next.stderr);
  const action = (JSON.parse(next.stdout) as { action: { type: string; verb: string; args: string[] } }).action;
  assert.deepEqual([action.type, action.verb, action.args], ['run', 'gate', ['answer', ref]]);
  // Run as the action names it, with the --yolo the user typed for this run.
  const r = cli(root, [action.verb, ...action.args, '--yolo']);
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.deepEqual(storedSlugs(root), ['introduction', 'evidence'], 'the kept proposal is applied, with no new one asked for');
  assert.deepEqual(approvalLines(root).map((l) => [l['ref'], l['captured_by']]), [[ref, 'yolo']]);
  assert.match(cli(root, ['status']).stdout, /^ {4}outline: approved by --yolo$/m);
});

test('an approval whose line cannot be written to APPROVALS.log is not applied, and the decision stays waiting', async () => {
  const { root, ref } = await outlineKept();
  mkdirSync(join(root, '.paper', 'APPROVALS.log'));
  const r = cli(root, ['gate', 'answer', ref, 'approve']);
  assert.equal(r.status, 1, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /the approval was not applied: its line could not be written to \.paper\/APPROVALS\.log/);
  assert.doesNotMatch(r.stderr, /at .*\.ts:\d+/, 'no stack trace');
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')), 'no outline is written');
  assert.deepEqual(keptAnswer(root, 'outline'), ['approve'], 'the decision is kept, with its answer, to be applied again');

  // Research's two choices. Each kept list stays, with the answer, so nothing is searched or screened again for it.
  const research = researchProject();
  _setGeneratorForTest(researchModel([]));
  assert.equal((await verb('research', research, { yolo: false })).exit, 3, `${out}\n${err}`);
  const scope = pending();
  const log = join(research, '.paper', 'APPROVALS.log');
  mkdirSync(log);
  // Not offline: a chosen scope is searched under, and its line comes before any search.
  const s = cli(research, ['gate', 'answer', String(scope['ref']), 'history'], { PENSMITH_OFFLINE: undefined });
  assert.equal(s.status, 1, `${s.stdout}\n${s.stderr}`);
  assert.match(s.stderr, /the approval was not applied/);
  assert.deepEqual(keptAnswer(research, 'research-scope'), ['history'], 'the scope choice is kept, with its answer');
  // Once the line can be written, the answer recorded finishes the step.
  rmSync(log, { recursive: true });
  assert.equal((await verb('gate', research, { action: 'answer', ref: scope['ref'] })).exit, 3, `${out}\n${err}`);
  const cands = pending();
  assert.equal(cands['gate'], 'research-candidates');
  assert.deepEqual(approvalLines(research).map((l) => [l['gate'], l['ref'], l['options']]), [['research-scope', scope['ref'], ['scope 2']]]);

  const chosen = (cands['options'] as string[])[0]!;
  rmSync(log);
  mkdirSync(log);
  const c = cli(research, ['gate', 'answer', String(cands['ref']), chosen]);
  assert.equal(c.status, 1, `${c.stdout}\n${c.stderr}`);
  assert.match(c.stderr, /the approval was not applied/);
  assert.deepEqual(keptAnswer(research, 'research-candidates'), [chosen], 'the candidate list is kept, with its answer');
  assert.ok(!existsSync(join(research, '.paper', 'LIBRARY.json')), 'nothing is merged');
});

/** The options recorded as the answer to the kept decision `id`; undefined when it is kept unanswered, and the test fails when it is gone. */
function keptAnswer(root: string, id: string): unknown {
  const file = join(root, '.paper', 'gates', `${id}.json`);
  assert.ok(existsSync(file), `the decision ${id} is still kept`);
  return (JSON.parse(readFileSync(file, 'utf8')) as { answer?: { options: unknown } }).answer?.options;
}

test('a citation repair and an export each leave their approval line, with how it was given', async () => {
  const repair = revisePaper();
  const p = lastJson(cli(repair, ['plan', '1', '--revise']).stdout);
  assert.equal(cli(repair, ['gate', 'answer', String(p['ref']), 'Apply']).status, 0);
  assert.deepEqual(approvalLines(repair).map((l) => [l['gate'], l['id'], l['ref'], l['options'], l['captured_by']]), [['revise', 'revise-1', p['ref'], ['approve'], 'command_line']]);

  const done = await compiledUncitedPaper();
  const e = lastJson(cli(done, ['done', '--format', 'md']).stdout);
  assert.equal(cli(done, ['gate', 'answer', String(e['ref']), 'export']).status, 0);
  assert.deepEqual(approvalLines(done).map((l) => [l['gate'], l['ref'], l['captured_by']]), [['export', e['ref'], 'command_line']]);
  // An export confirmation kept earlier and confirmed at done's own prompt answers that kept decision: its line names it.
  const atPrompt = await compiledUncitedPaper();
  const k = lastJson(cli(atPrompt, ['done', '--format', 'md']).stdout);
  const confirmed = await cliAtTerminal(atPrompt, ['done', '--format', 'md'], EXPORT_CONFIRM_QUESTION.label, () => {}, 'y', FAKE_TERMINAL_ALL);
  assert.equal(confirmed.status, 0, `${confirmed.stdout}\n${confirmed.stderr}`);
  assert.deepEqual(approvalLines(atPrompt).map((l) => [l['gate'], l['ref'], l['captured_by']]), [['export', k['ref'], 'terminal']]);
  // A cancelled export is no approval.
  const cancelled = await compiledUncitedPaper();
  const c = lastJson(cli(cancelled, ['done', '--format', 'md']).stdout);
  assert.equal(cli(cancelled, ['gate', 'answer', String(c['ref']), 'Not yet']).status, 2);
  assert.deepEqual(approvalLines(cancelled), []);
});

test('status lists the decisions waiting, with how to answer each in a terminal and no command inside Claude Code, and the words of each origin', async () => {
  const { root, ref } = await outlineKept();
  const terminal = cli(root, ['status']);
  assert.ok(
    terminal.stdout.includes(`  decisions waiting:\n    outline: a proposed outline waits for your approval — answer at the prompt of \`pensmith outline\`, or with \`pensmith gate answer ${ref} <option>\`\n`),
    terminal.stdout,
  );
  const inside = cli(root, ['status'], { CLAUDECODE: '1' });
  assert.ok(inside.stdout.includes('  decisions waiting:\n    outline: a proposed outline waits for your approval\n'), inside.stdout);
  assert.match(inside.stdout, /^ {2}next: a decision only you can make \(outline\)$/m);
  assert.doesNotMatch(inside.stdout, /`|\bpensmith [a-z]+\b(?!:)/, 'no command inside Claude Code');

  // Answered, and not applied (the step that applies it stopped): nothing is asked at a prompt any more, the answer is finished.
  const answered = await outlineKept();
  const file = join(answered.root, '.paper', 'gates', 'outline.json');
  const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...record, answer: { options: ['approve'], answered_at: new Date().toISOString(), captured_by: 'command_line' } }, null, 2));
  const finish = cli(answered.root, ['status']);
  assert.ok(
    finish.stdout.includes(`    outline: answered (given on a command line), and the step it decides is not finished — finish it with \`pensmith gate answer ${answered.ref}\`\n`),
    finish.stdout,
  );
  assert.doesNotMatch(finish.stdout, /answer at the prompt/);
  assert.doesNotMatch(cli(answered.root, ['status'], { CLAUDECODE: '1' }).stdout, /`|\bpensmith [a-z]+\b(?!:)/, 'no command inside Claude Code');

  // Every origin, in the words status gives it: the last approval of each decision is the one shown.
  const { approvedResearch, recordApproval } = await import('../bin/lib/approvals.js');
  const { researchBinding } = await import('../bin/lib/gate-binding.js');
  const words = {
    hook: 'approved by you in the dialog',
    terminal: 'approved by you in a terminal',
    command_line: 'given on a command line',
    yolo: 'approved by --yolo',
    model_attested: 'relayed by Claude, not confirmed',
  } as const;
  for (const [capturedBy, said] of Object.entries(words) as Array<[keyof typeof words, string]>) {
    await recordApproval(root, { gate: 'research-scope', ref: null, options: ['scope 1'], capturedBy, of: approvedResearch(researchBinding(root)) });
    for (const env of [{}, { CLAUDECODE: '1' }]) {
      assert.match(cli(root, ['status'], env).stdout, new RegExp(`^ {4}search scope: ${said.replace(/[-.]/g, '\\$&')}$`, 'm'), capturedBy);
    }
  }
});

test('status refuses a compiled draft linked out of the paper where an export was approved, even with no record of an export', async () => {
  const root = await compiledUncitedPaper();
  const { recordApproval } = await import('../bin/lib/approvals.js');
  const draft = join(root, '.paper', 'DRAFT.md');
  await recordApproval(root, { gate: 'export', ref: null, options: ['export'], capturedBy: 'terminal', of: 'a'.repeat(64) });
  const outside = join(mkdtempSync(join(tmpdir(), 'pensmith-outside-')), 'DRAFT.md');
  writeFileSync(outside, readFileSync(draft));
  rmSync(draft);
  symlinkSync(outside, draft);
  const r = cli(root, ['status'], { CLAUDECODE: '1' });
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /symbolic link that leads out of \.paper/);
});

// What each decision offers on its command line; the sources' is the one that takes several.
const OFFERED: Readonly<Record<GateName, readonly string[]>> = {
  outline: ['approve', 'revise'],
  'research-scope': ['scope 1', 'scope 2'],
  'research-candidates': ['wu2017', 'roe2019'],
  revise: ['approve', 'reject'],
  export: ['export', 'cancel'],
  'gptzero-consent': ['skip', 'send'],
  ack: ['decline', 'later'],
};

test('the place for the user\'s answer in a command is never an answer: every decision refuses it with exit 2 and keeps waiting', async () => {
  const ways = [
    'in a terminal',
    'inside Claude Code with no record of the session',
    'in a session whose hooks record the dialog, before the user answered there',
    'in a session whose hooks record the dialog, after the user answered there',
  ] as const;
  for (const gate of GATE_NAMES) {
    for (const way of ways) {
      const what = `${gate}, ${way}`;
      const root = mkdtempSync(join(tmpdir(), 'pensmith-gate-placeholder-'));
      const record = await openGate(root, {
        gate, summary: 'Which?', options: [...OFFERED[gate]], multiple: gate === 'research-candidates', default: [], binding: {}, payload: {},
        shown: { pending: gate, extra: {} },
      });
      let env: Record<string, string> = way === ways[0] ? {} : { CLAUDECODE: '1' };
      if (way === ways[2] || way === ways[3]) {
        const session = sessionWithHooks();
        env = session.env;
        const issued = { question: `Which? [ref: ${record.ref}]`, header: 'Choice', options: GATE_LABELS[gate].map((label) => ({ label, description: '' })), show: [] };
        await recordIssuedQuestion(root, record, issued, { session_id: session.session, hooks: true }, null);
        if (way === ways[3]) {
          session.keep({
            dialog_capture: true,
            answers: [{ tool_use_id: 't1', ref: record.ref, question_sha256: questionSha256(issued), answer: GATE_LABELS[gate][0], answered_at: new Date().toISOString() }],
          });
        }
      }
      const r = cli(root, ['gate', 'answer', record.ref, 'THEIR ANSWER'], env);
      assert.equal(r.status, 2, `${what}\n${r.stdout}${r.stderr}`);
      // The words the skill goes by to ask again, or to write the command again with the label.
      assert.match(r.stderr, /The decision is still waiting|not an option here/, `${what}\n${r.stderr}`);
      const kept = JSON.parse(readFileSync(join(root, '.paper', 'gates', `${record.id}.json`), 'utf8')) as Record<string, unknown>;
      assert.equal(kept['answer'], undefined, `${what}: nothing is recorded`);
      assert.deepEqual(approvalLines(root), [], what);
    }
  }
});
