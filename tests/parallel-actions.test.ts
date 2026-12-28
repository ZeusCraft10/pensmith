// tests/parallel-actions.test.ts — the sections of one wave are drafted, or
// planned, at the same time.
//
// `next --json` hands out one action and lists beside it, in `parallel`, the
// other sections of the same wave that are ready for the same step. Each is
// issued as the action itself is: a brief, a record, a line in ACTIONS.log.
// Workers answer them side by side and `submit` takes each answer by its own
// id, so nothing one section's worker or hand-in does can reach another's.
//
// Every test runs the real CLI in a temporary paper. Inside Claude Code no
// model is called: the test writes the answers the workers would write.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { actionRecordFile } from '../bin/lib/paths.js';
import { withLock } from '../bin/lib/lock.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { EnvelopeSchema, type AgentAction, type Envelope } from '../bin/lib/actions/types.js';
import { claudeCodeClis, INSIDE_CLAUDE_CODE, PENSMITH_TS, scriptedCli, TSX } from './lib/cli-env.js';
import { actionLines, changedFiles, fileHashes } from './lib/files.js';
import { hookPayload } from './lib/hook-payload.js';
import { runToolHook, toolDecision, workerGuardDecision } from './lib/hook.js';
import { asAgent, callsFile } from './lib/next-action.js';
import { paperIn, planOf, sectionDir, statusOf, THREE, type SectionSpec } from './lib/planned-paper.js';
import { planFor } from './lib/plan-script.js';
import { loggedCalls } from './lib/scripted-model.js';
import { corpusEntries } from './lib/verify-cli.js';
import { answer, howToAnswer, printed } from './lib/worker-answer.js';
import { emptyFolder } from './lib/paper-stages.js';
import { PLUGIN_DIR } from './lib/built-plugin.js';

const cli = claudeCodeClis().source;
const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));
const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });

/** THREE's sections planned, in one wave: nothing depends on anything. */
const threePlanned = (over: (s: SectionSpec, i: number) => SectionSpec = (s) => s): Promise<string> =>
  paperIn(emptyFolder(), THREE.map(over), ['numpy-braced', 'encode-doi', 'salmonella']);
/** The same three sections, none of them planned yet. */
const threeToPlan = (): Promise<string> => threePlanned((s) => ({ ...s, assigned: null }));

const SLUGS = THREE.map((s) => s.slug);
const folder = (n: number, slug = SLUGS[n - 1]!): string => `0${n}-${slug}`;

/** `next --json`: the whole envelope. */
function nextEnvelope(root: string, flags: readonly string[] = []): Envelope {
  const r = cli(root, ['next', '--json', ...flags]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return EnvelopeSchema.parse(JSON.parse(r.stdout));
}

/** `action` and `parallel` of an envelope that hands out work for a model, in order. */
const handedOut = (e: Envelope): AgentAction[] => [asAgent(e.action), ...e.parallel];

const sectionsOf = (actions: readonly AgentAction[]): number[] => actions.map((a) => a.section!.n);

/** The draft a worker gives section `n`: it cites the one work that section is assigned. */
const draftOf = (n: number): { draft: string; gaps: never[] } =>
  ({ draft: `Section ${n} rests on its own work [@${THREE[n - 1]!.keys[0]}].\n`, gaps: [] });

const draftFile = (root: string, n: number): string => join(sectionDir(root, n, SLUGS[n - 1]!), 'DRAFT.md');

/**
 * `submit <id>` as a process of its own, so that two run at the same time. It
 * runs on this process's environment, not cliAsync's: that gives each process a
 * home of its own, and the locks are files under the home, so two hand-ins (or
 * one and the lock this test holds) would not see each other.
 */
function submitAsync(root: string, id: string): Promise<{ status: number | null; line: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const env: NodeJS.ProcessEnv = { ...process.env, ...INSIDE_CLAUDE_CODE, PENSMITH_TEST_CASSETTES: '1' };
    delete env['ANTHROPIC_API_KEY'];
    const child = spawn(process.execPath, ['--import', TSX, PENSMITH_TS, 'submit', id], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], timeout: 120_000 });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (status) => {
      try {
        resolve({ status, line: printed({ status, stdout, stderr }) });
      } catch (e) {
        reject(e as Error);
      }
    });
  });
}

const submit = (root: string, id: string): Record<string, unknown> => printed(cli(root, ['submit', id]));

// ---- what is listed ----

test('with two planned sections in one wave, `parallel` lists the second, issued as the first is', async () => {
  const root = await threePlanned((s, i) => (i === 2 ? { ...s, assigned: null } : s));
  const envelope = nextEnvelope(root);
  const [first, second] = handedOut(envelope);
  assert.deepEqual(sectionsOf(handedOut(envelope)), [1, 2], 'section 3 has no plan: it needs another step');
  assert.deepEqual([first!.role, second!.role], ['section-drafter', 'section-drafter']);
  assert.notEqual(first!.id, second!.id);
  assert.notEqual(first!.output, second!.output);
  for (const a of [first!, second!]) {
    assert.ok(existsSync(a.brief), 'its brief is on disk');
    assert.ok(existsSync(actionRecordFile(a.id, folder(a.section!.n), root)), 'and its record');
    assert.match(a.task, new RegExp(a.brief.replace(/[.\\]/g, '.')));
  }
  assert.equal(statusOf(root, 2, 'encyclopedia'), 'writing');
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['type'], l['id'], l['section']]), [
    ['issued', 'agent', first!.id, folder(1)],
    ['issued', 'agent', second!.id, folder(2)],
  ]);
  // Asked again while both are open: the same two actions, under the same ids.
  assert.deepEqual(handedOut(nextEnvelope(root)).map((a) => a.id), [first!.id, second!.id]);
});

test('sections with no plan are planned side by side, and a plan is never listed beside a draft', async () => {
  const root = await threeToPlan();
  const actions = handedOut(nextEnvelope(root));
  assert.deepEqual(sectionsOf(actions), [1, 2, 3]);
  assert.deepEqual([...new Set(actions.map((a) => a.role))], ['section-planner']);
  for (const a of actions) answer(a, planFor([THREE[a.section!.n - 1]!.keys[0]!]));
  for (const a of actions) assert.equal(submit(root, a.id)['accepted'], true);
  assert.deepEqual(handedOut(nextEnvelope(root)).map((a) => a.role), Array(3).fill('section-drafter'));
});

test('a section of a later wave is not listed, nor one that waits for it', async () => {
  const root = await threePlanned();
  writeFileSync(planOf(root, 2, 'encyclopedia'), readFileSync(planOf(root, 2, 'encyclopedia'), 'utf8').replace('\nstatus: planned', '\nwave: 2\nstatus: planned'));
  assert.deepEqual(sectionsOf(handedOut(nextEnvelope(root))), [1, 3]);

});

/** THREE's planned paper with its outline's dependencies as `dependsOn` gives them, by slug. */
const threeDepending = (dependsOn: Record<string, string[]>): Promise<string> =>
  threePlanned((s) => ({ ...s, depends_on: dependsOn[s.slug] ?? [] }));

test('what a section depends on is through before it is listed, and waves that cannot be told list nothing', async () => {
  const waiting = await threeDepending({ encyclopedia: ['arrays'], genomes: ['arrays'] });
  assert.deepEqual(sectionsOf(handedOut(nextEnvelope(waiting))), [1], 'sections 2 and 3 are of the next wave');

  // Sections 2 and 3 are of one wave, and section 3 waits for section 2, which is not through: it is not listed
  // beside section 1 either, which is of the first wave.
  const chain = await threeDepending({ genomes: ['encyclopedia'] });
  assert.deepEqual(sectionsOf(handedOut(nextEnvelope(chain))), [1, 2]);

  // A `wave:` the dependencies rule out: one action at a time.
  const bad = await threeDepending({ genomes: ['arrays'] });
  writeFileSync(planOf(bad, 3, 'genomes'), readFileSync(planOf(bad, 3, 'genomes'), 'utf8').replace('\nstatus: planned', '\nwave: 1\nstatus: planned'));
  assert.deepEqual(sectionsOf(handedOut(nextEnvelope(bad))), [1]);
});

test('once what they depend on is verified, the sections of the next wave are listed together, and the step to run is still the one the guard approves', async () => {
  const root = await threeDepending({ encyclopedia: ['arrays'], genomes: ['arrays'] });
  const first = asAgent(nextEnvelope(root).action);
  answer(first, draftOf(1));
  submit(root, first.id);
  const verify = nextEnvelope(root);
  assert.deepEqual([verify.action.type === 'run' && verify.action.verb, verify.parallel], ['verify', []]);
  const approves = (command: string): string => {
    const payload = hookPayload('pretooluse-bash-next.json', { project: root, pluginRoot: PLUGIN_DIR });
    return toolDecision(runToolHook({ built: 'dist/guard.mjs' }, JSON.stringify({ ...payload, tool_input: { command } }), { pluginRoot: PLUGIN_DIR })).decision;
  };
  assert.equal(approves(`node "${PLUGIN_DIR}/dist/pensmith.mjs" verify 1`), 'allow');
  assert.equal(cli(root, ['verify', '1']).status, 0);
  const wave = handedOut(nextEnvelope(root));
  assert.deepEqual(sectionsOf(wave), [2, 3]);
  // The lines the wave left are of agent actions only; the next step to run is written after them.
  for (const a of wave) {
    answer(a, draftOf(a.section!.n));
    submit(root, a.id);
  }
  const after = nextEnvelope(root);
  assert.deepEqual([after.action.type === 'run' && after.action.args, after.parallel], [['2'], []]);
  assert.equal(approves(`node "${PLUGIN_DIR}/dist/pensmith.mjs" verify 2`), 'allow');
});

test('a section whose files cannot be read or written is left out, and the others are handed out', async () => {
  // A folder where section 2's DRAFT.md belongs, and a file where section 3's work folder belongs.
  const root = await threePlanned();
  mkdirSync(draftFile(root, 2));
  mkdirSync(join(root, '.paper', 'work', 'sections'), { recursive: true });
  writeFileSync(join(root, '.paper', 'work', 'sections', folder(3)), 'in the way\n');
  assert.deepEqual(sectionsOf(handedOut(nextEnvelope(root))), [1]);
  assert.equal(statusOf(root, 3, 'genomes'), 'planned', 'and nothing of them is changed');
});

test('a step of the engine\'s own has an empty `parallel`, and so has a request by name', async () => {
  const root = await threePlanned();
  const actions = handedOut(nextEnvelope(root));
  for (const a of actions) {
    answer(a, draftOf(a.section!.n));
    assert.equal(submit(root, a.id)['accepted'], true);
  }
  const verify = nextEnvelope(root);
  assert.deepEqual([verify.action.type, verify.parallel], ['run', []]);
  const redo = nextEnvelope(root, ['--redo', '2']);
  assert.deepEqual([asAgent(redo.action).section!.n, redo.parallel], [2, []]);
  // The open redo is handed out again alone: a new draft was asked for, of that section only.
  assert.equal(nextEnvelope(root).parallel.length, 0);
});

test('no more than five sections are worked on at once, in the order of their numbers', async () => {
  const slugs = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const root = await paperIn(emptyFolder(), slugs.map((slug) => ({ slug, title: `Part ${slug}`, keys: ['numpy-braced'] })), ['numpy-braced']);
  const actions = handedOut(nextEnvelope(root));
  assert.deepEqual(sectionsOf(actions), [1, 2, 3, 4, 5]);
  assert.equal(statusOf(root, 6, 'f'), 'planned', 'what is not listed is not issued');
  // When one is taken, the next section takes its place: the four still open are handed out again, not issued anew.
  answer(actions[0]!, { draft: 'One [@numpy-braced].\n', gaps: [] });
  submit(root, actions[0]!.id);
  const after = handedOut(nextEnvelope(root));
  assert.deepEqual(sectionsOf(after), [2, 3, 4, 5, 6]);
  assert.deepEqual(after.slice(0, 4).map((a) => a.id), actions.slice(1).map((a) => a.id));
});

test('a dry run lists the sections that would be worked on beside the next one, and issues nothing', async () => {
  const root = await threePlanned();
  const before = fileHashes(root);
  const r = cli(root, ['next', '--dry-run']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /section-drafter, section 1\b[\s\S]*sections 2 and 3\b/);
  assert.deepEqual(changedFiles(before, fileHashes(root)).filter((f) => !/\.log$/.test(f)), []);
  assert.equal(actionLines(root).length, 0);
});

// ---- the answers come in ----

test('two `submit` processes started together for two sections both succeed, and each section\'s files hold only its own draft', async () => {
  const root = await threePlanned();
  const actions = handedOut(nextEnvelope(root));
  for (const a of actions) answer(a, draftOf(a.section!.n));
  const results = await Promise.all(actions.map((a) => submitAsync(root, a.id)));
  assert.deepEqual(results.map((r) => [r.status, r.line['accepted']]), actions.map(() => [0, true]));
  for (const n of [1, 2, 3]) {
    assert.equal(readFileSync(draftFile(root, n), 'utf8'), draftOf(n).draft);
    assert.equal(statusOf(root, n, SLUGS[n - 1]!), 'written');
  }
});

test('two hand-ins of one action started together keep one draft, and the other is told it is already taken', async () => {
  const root = await threePlanned();
  const first = asAgent(nextEnvelope(root).action);
  answer(first, draftOf(1));
  const results = await Promise.all([submitAsync(root, first.id), submitAsync(root, first.id)]);
  assert.deepEqual(results.map((r) => r.status), [0, 0]);
  assert.deepEqual(results.map((r) => r.line['already'] === true).sort(), [false, true]);
  assert.equal(readFileSync(draftFile(root, 1), 'utf8'), draftOf(1).draft);
  assert.equal(actionLines(root).filter((l) => l['event'] === 'accepted').length, 1);
});

test('a second worker on an action whose answer is already taken is denied its write by the guard', async () => {
  const root = await threePlanned();
  const first = asAgent(nextEnvelope(root).action);
  const output = answer(first, draftOf(1));
  const write = (): string => workerGuardDecision(root, 'write', output);
  assert.equal(write(), 'allow', 'while the action is open');
  submit(root, first.id);
  assert.equal(write(), 'deny', 'once it is closed, its work folder holds no brief');
});

test('a hand-in does not wait for another section\'s: nothing locks the paper as a whole', async () => {
  const root = await threePlanned();
  const [first, second] = handedOut(nextEnvelope(root));
  answer(second!, draftOf(2));
  // Section 1's record is held, as a hand-in of section 1 holds it for as long as it runs.
  await withLock(actionRecordFile(first!.id, folder(1), root), async () => {
    assert.equal((await submitAsync(root, second!.id)).line['accepted'], true);
  });
});

test('an agent\'s output written into the other section\'s work folder is refused', async () => {
  const root = await threePlanned();
  const [first, second] = handedOut(nextEnvelope(root));
  // Section 1's worker writes its answer, with its own id and nonce, where section 2's answer goes.
  answer(first!, draftOf(1));
  copyFileSync(first!.output, second!.output);
  const refused = submit(root, second!.id);
  assert.equal(refused['accepted'], false, JSON.stringify(refused));
  assert.equal(existsSync(draftFile(root, 2)), false);
  assert.equal(statusOf(root, 2, 'encyclopedia'), 'writing');
  // Section 1's own answer is still taken, and section 2's repair is asked of a worker.
  assert.equal(submit(root, first!.id)['accepted'], true);
  const again = nextEnvelope(root);
  assert.deepEqual([asAgent(again.action).id, asAgent(again.action).attempt], [second!.id, 2]);
});

test('an answer written while another worker still runs is handed in before that work is asked again', async () => {
  const root = await threePlanned();
  const actions = handedOut(nextEnvelope(root));
  answer(actions[1]!, draftOf(2));
  const e = nextEnvelope(root);
  assert.deepEqual([e.action.type, e.action.type === 'run' && e.action.args, e.parallel], ['run', [actions[1]!.id], []]);
});

test('a refused answer or a failed section hides none of the other sections\' open work', async () => {
  const root = await threePlanned();
  const [first, second, third] = handedOut(nextEnvelope(root));
  const bad = { draft: 'x', gaps: 'none' };
  answer(first!, bad);
  assert.equal(submit(root, first!.id)['next'], 'repair');
  const repair = handedOut(nextEnvelope(root));
  assert.deepEqual(repair.map((a) => [a.id, a.attempt]), [[first!.id, 2], [second!.id, 1], [third!.id, 1]]);
  answer(repair[0]!, bad);
  assert.equal(cli(root, ['submit', first!.id]).status, 1, 'the second refusal stops the action');
  // The other two are still handed out; section 1's stop comes once no work is open.
  const rest = handedOut(nextEnvelope(root));
  assert.deepEqual(rest.map((a) => a.id), [second!.id, third!.id]);
  for (const a of rest) {
    answer(a, draftOf(a.section!.n));
    assert.equal(submit(root, a.id)['accepted'], true);
  }
  const stop = nextEnvelope(root);
  assert.deepEqual([stop.action.type, stop.action.type === 'stop' && stop.action.code, stop.parallel], ['stop', 'action_failed', []]);
});

// ---- an answer that cannot be taken ----

/** Three drafts are open, section 2's answer is written and `spoil` then makes it one `submit` can only refuse. */
async function secondSpoiled(spoil: (root: string, second: AgentAction) => void): Promise<{ root: string; second: AgentAction }> {
  const root = await threePlanned();
  const second = handedOut(nextEnvelope(root))[1]!;
  answer(second, draftOf(2));
  spoil(root, second);
  return { root, second };
}

const recordStatus = (root: string, n: number, id: string): unknown =>
  (JSON.parse(readFileSync(actionRecordFile(id, folder(n), root), 'utf8')) as { status: unknown }).status;

/** Sections 1 and 3 are handed out beside each other and accepted, with section 2's action left as it is. */
function othersGoOn(root: string, second: AgentAction): void {
  const others = handedOut(nextEnvelope(root));
  assert.deepEqual(sectionsOf(others), [1, 3], 'the answer that cannot be taken is neither first nor listed');
  for (const a of others) {
    answer(a, draftOf(a.section!.n));
    assert.equal(submit(root, a.id)['accepted'], true);
  }
  assert.equal(recordStatus(root, 2, second.id), 'open');
}

/** Then section 2's hand-in comes, and is refused as it is. */
function refusedAtTheEnd(root: string, second: AgentAction, why: RegExp): void {
  const last = nextEnvelope(root);
  assert.deepEqual([last.action.type === 'run' && last.action.args, last.parallel], [[second.id], []]);
  const r = cli(root, ['submit', second.id]);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, why);
  assert.equal(recordStatus(root, 2, second.id), 'open');
}

test('an answer over the size cap comes after the rest of the wave', async () => {
  const { root, second } = await secondSpoiled((_, a) => writeFileSync(a.output, 'x'.repeat(2 * 1024 * 1024 + 1)));
  othersGoOn(root, second);
  refusedAtTheEnd(root, second, /larger than 2 MiB/);
});

test('an answer whose brief was changed after the issue comes after the rest of the wave', async () => {
  const { root, second } = await secondSpoiled((_, a) => appendFileSync(a.brief, 'changed\n'));
  othersGoOn(root, second);
  assert.equal(existsSync(second.output), true, 'the answer is left where it is');
  refusedAtTheEnd(root, second, /brief of this action was changed/);
});

test('a folder where a section\'s draft belongs stops only that section, and only once the others are done', async () => {
  const { root, second } = await secondSpoiled((at) => mkdirSync(draftFile(at, 2)));
  othersGoOn(root, second);
  const last = cli(root, ['next', '--json']);
  assert.equal(last.status, 2, last.stdout + last.stderr);
  assert.match(last.stderr, /DRAFT\.md: it is a folder/);
});

test('with no answer written, work whose answer could not be taken is not handed to a worker while the others are open', async () => {
  // A folder where section 1's draft belongs, and one where section 2's answer belongs.
  const root = await threePlanned();
  const [, second] = handedOut(nextEnvelope(root));
  mkdirSync(draftFile(root, 1));
  assert.deepEqual(sectionsOf(handedOut(nextEnvelope(root))), [2, 3]);
  mkdirSync(second!.output);
  assert.deepEqual(sectionsOf(handedOut(nextEnvelope(root))), [3]);
});

test('sections of the wave not issued yet are handed out before an answer that cannot be taken', async () => {
  const slugs = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
  const root = await paperIn(emptyFolder(), slugs.map((slug) => ({ slug, title: `Part ${slug}`, keys: ['numpy-braced'] })), ['numpy-braced']);
  const issued = handedOut(nextEnvelope(root));
  const work = { draft: 'One [@numpy-braced].\n', gaps: [] };
  for (const a of issued) answer(a, work);
  writeFileSync(issued[1]!.output, 'x'.repeat(2 * 1024 * 1024 + 1));
  for (const a of issued.filter((_, i) => i !== 1)) assert.equal(submit(root, a.id)['accepted'], true);
  const rest = handedOut(nextEnvelope(root));
  assert.deepEqual(sectionsOf(rest), [6, 7]);
  for (const a of rest) {
    answer(a, work);
    assert.equal(submit(root, a.id)['accepted'], true);
  }
  const last = nextEnvelope(root);
  assert.deepEqual(last.action.type === 'run' && last.action.args, [issued[1]!.id]);
});

// ---- what closes an open action ----

test('adding a source for section 5 while section 3\'s draft is open does not supersede it', async () => {
  const root = await threePlanned();
  const before = handedOut(nextEnvelope(root));
  await updateLibrary(root, (lib, at) => importBibliography(lib, corpusEntries(['higgs-mass']), at, 'more.bib'));
  const after = handedOut(nextEnvelope(root));
  assert.deepEqual(after.map((a) => a.id), before.map((a) => a.id));
  answer(before[2]!, draftOf(3));
  assert.equal(submit(root, before[2]!.id)['accepted'], true);
});

test('a source added while plans are open asks each of them again: a planner is shown the whole library', async () => {
  const root = await threeToPlan();
  const before = handedOut(nextEnvelope(root));
  await updateLibrary(root, (lib, at) => importBibliography(lib, corpusEntries(['higgs-mass']), at, 'more.bib'));
  const after = handedOut(nextEnvelope(root));
  assert.deepEqual(sectionsOf(after), [1, 2, 3]);
  for (const [i, a] of after.entries()) {
    assert.notEqual(a.id, before[i]!.id);
    assert.match(howToAnswer(a).brief, /higgs-mass/);
  }
});

// ---- a terminal ----

test('`write` with no section in a terminal drafts a wave with the configured concurrency, through issue and submit', async () => {
  const root = await threePlanned();
  const calls = callsFile('parallel');
  const r = terminal(root, ['write', '--max-parallel', '2'], { PENSMITH_TEST_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(loggedCalls(calls).length, 3);
  const lines = actionLines(root).filter((l) => l['role'] === 'section-drafter');
  for (const n of [1, 2, 3]) {
    assert.deepEqual(lines.filter((l) => l['section'] === folder(n)).map((l) => [l['event'], l['tier']]), [['issued', 2], ['accepted', 2]]);
    assert.equal(statusOf(root, n, SLUGS[n - 1]!), 'written');
  }
  const waves = r.stdout.split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as { event: string });
  assert.equal(waves.filter((w) => w.event === 'section_done').length, 3);
});
