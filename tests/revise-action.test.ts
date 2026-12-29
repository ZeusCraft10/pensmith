// tests/revise-action.test.ts — the repair of a flagged citation on the action stream.
//
// A repair is a model's work like a plan or a draft: `next --json` hands it to
// the worker, `submit` checks the proposal and keeps it for the user, and the
// change is made only once they approve it. Everything here is the real CLI,
// run as the skill runs it inside Claude Code, and the plugin's built guard.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promptSha256, readBrief } from '../bin/lib/actions/brief.js';
import { readActionRecord } from '../bin/lib/actions/store.js';
import { EnvelopeSchema, type Action, type AgentAction, type GateAction, type RunAction, type StopAction } from '../bin/lib/actions/types.js';
import { readGate } from '../bin/lib/gates.js';
import { fileSha256 } from '../bin/lib/verify/verification-record.js';
import { claudeCodeClis, scriptedCli, type CliStreams } from './lib/cli-env.js';
import { approvalTuples } from './lib/approvals-log.js';
import { actionLines } from './lib/files.js';
import { runToolHook, toolDecision, workerGuardDecision } from './lib/hook.js';
import { hookPayload } from './lib/hook-payload.js';
import { PLUGIN_ROOT_VARIABLE, SKILL_COMMAND } from './lib/skill.js';
import { sessionWithHooks } from './lib/hooks-session.js';
import { sectionFolder } from './lib/paper-stages.js';
import { flaggedPaper as flagged, PLANTED, swapAnswer } from './lib/repair-script.js';
import { answer, howToAnswer, printed } from './lib/worker-answer.js';

const GENERATOR = fileURLToPath(new URL('./lib/redo-generator.ts', import.meta.url));

const draftOf = (root: string): string => readFileSync(join(sectionFolder(root, 1), 'DRAFT.md'), 'utf8');

const PLUGIN_ROOT = fileURLToPath(new URL('../plugin', import.meta.url)).replace(/[\\/]+$/, '');

/** What the built guard answers the recorded Bash call, with the engine command for `words`. */
function bashDecision(project: string, words: readonly string[]): string {
  const recorded = hookPayload('pretooluse-bash-next.json', { project, pluginRoot: PLUGIN_ROOT });
  const command = `${SKILL_COMMAND.replace(PLUGIN_ROOT_VARIABLE, () => PLUGIN_ROOT)} ${words.join(' ')}`;
  const payload = { ...recorded, tool_input: { ...recorded.tool_input, command } };
  return toolDecision(runToolHook({ built: 'dist/guard.mjs' }, JSON.stringify(payload), { pluginRoot: PLUGIN_ROOT })).decision;
}

type Run = (...args: string[]) => CliStreams;

/** The paper's engine as the skill runs it, in a session of its own when `env` names one. */
function claude(root: string, env: Record<string, string> = {}): Run {
  const clis = claudeCodeClis(env);
  return (...args) => clis.source(root, args);
}

function next(run: Run, ...args: string[]): Action {
  const r = run('next', '--json', ...args);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
}

/** The worker's part: the guard lets it write the answer the brief names, and it is handed in. */
function handIn(root: string, run: Run, action: Action, result: unknown): { r: CliStreams; out: Record<string, unknown> } {
  assert.equal(action.type, 'agent', JSON.stringify(action));
  const agent = action as AgentAction;
  assert.equal(workerGuardDecision(root, 'write', howToAnswer(agent).output), 'allow', 'the worker may write its answer');
  answer(agent, result);
  const r = run('submit', agent.id);
  // An answer that is not judged at all (superseded) is refused on stderr, with nothing on stdout.
  return { r, out: r.stdout === '' ? {} : printed(r) };
}

const userCan = (stop: Action): string[] => {
  assert.equal(stop.type, 'stop', JSON.stringify(stop));
  return (stop as StopAction).user_can.map((c) => [c.verb, ...c.args].join(' '));
};

test('a failed section with a repairable citation gives a revise-swap action, then the revise-1 gate bound to the draft and verification hashes', () => {
  const root = flagged();
  const run = claude(root);
  const before = draftOf(root);

  const work = next(run);
  assert.equal(work.type, 'agent', JSON.stringify(work));
  const agent = work as AgentAction;
  assert.equal(agent.role, 'revise-swap');
  assert.equal(agent.section?.n, 1);
  assert.equal(agent.max_attempts, 1, 'one proposal is asked for');
  const record = readActionRecord(root, agent.id);
  assert.ok(record);
  // The verifier's reason and the citing sentence reach the worker in the brief only.
  const brief = readBrief(readFileSync(agent.brief, 'utf8'), record.prompt);
  assert.ok(brief && brief.prompt.user.includes(PLANTED) && promptSha256(brief.prompt) === record.prompt_sha256);
  assert.ok(!JSON.stringify(work).includes(PLANTED));

  const { r, out } = handIn(root, run, work, swapAnswer('b2021'));
  assert.deepEqual(out, { accepted: true, changes: 1 }, r.stdout + r.stderr);
  assert.equal(draftOf(root), before, 'nothing of the section changes before the user approves');
  const sdir = sectionFolder(root, 1);
  const kept = readGate(root, 'revise', 1);
  assert.ok(kept && !kept.answer);
  assert.deepEqual(kept.binding, {
    draft_sha256: fileSha256(join(sdir, 'DRAFT.md')),
    verification_sha256: fileSha256(join(sdir, 'VERIFICATION.md')),
  });

  const gate = next(run) as GateAction;
  assert.equal(gate.type, 'gate', JSON.stringify(gate));
  assert.equal(gate.id, 'revise-1');
  const asked = gate.show.map((f) => readFileSync(f, 'utf8')).join('\n');
  assert.match(asked, /Section 1 rests on prior work \[@a2020\]/, 'the text before, from the draft');
  assert.match(asked, /Section 1 rests on prior work \[@b2021\]/, 'the text after');
  assert.match(asked, /FABRICATED/, 'the verdict');
  assert.match(asked, /no record found/, 'and what the verifier found');
  assert.equal(gate.capture, 'model_attested');

  // Typed words answer nothing; the label relayed where no hook records the dialog counts, as relayed.
  const answered = run('gate', 'answer', gate.ref, 'Apply');
  assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  assert.equal(draftOf(root), 'Section 1 rests on prior work [@b2021].\n');
  assert.deepEqual(approvalTuples(root), [['revise', ['approve'], 'model_attested']]);
  assert.equal(readGate(root, 'revise', 1), null);
});

test('a RETRACTED citation gives the swap first; after a swap that could not repair it, or was rejected, the stop offers the acknowledgement', () => {
  const ackFor = (offers: string[]): boolean => offers.includes('next --json --ack 1 a2020');

  // Refused: a replacement the section was not assigned.
  const refusedRoot = flagged('RETRACTED');
  const run = claude(refusedRoot);
  const before = draftOf(refusedRoot);
  const work = next(run);
  assert.equal(work.type === 'agent' && work.role, 'revise-swap', JSON.stringify(work));
  const { r, out } = handIn(refusedRoot, run, work, swapAnswer('other1999'));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(out['next'], 'stop', JSON.stringify(out));
  assert.ok(!(r.stdout + r.stderr).includes(PLANTED), 'what submit prints holds no text of the verdict or the answer');
  assert.equal(draftOf(refusedRoot), before);
  assert.equal(readGate(refusedRoot, 'revise', 1), null, 'a refused answer opens no question');
  assert.doesNotMatch(readFileSync(join(sectionFolder(refusedRoot, 1), 'VERIFICATION.md'), 'utf8'), /RETRY_EXHAUSTED/);
  const stop = next(run);
  assert.ok(ackFor(userCan(stop)), JSON.stringify(stop));
  assert.equal(next(run).type, 'stop', 'the repair is not asked for again unasked');
  // It is asked for again when the user asks.
  const again = next(run, '--retry');
  assert.equal(again.type === 'agent' && again.role, 'revise-swap', JSON.stringify(again));

  // Rejected by the user.
  const rejectedRoot = flagged('RETRACTED');
  const other = claude(rejectedRoot);
  handIn(rejectedRoot, other, next(other), swapAnswer('b2021'));
  const gate = next(other) as GateAction;
  assert.equal(gate.type, 'gate', JSON.stringify(gate));
  const no = other('gate', 'answer', gate.ref, 'Reject');
  assert.notEqual(no.status, 1, no.stdout + no.stderr);
  assert.equal(draftOf(rejectedRoot), 'Section 1 rests on prior work [@a2020].\n');
  assert.ok(ackFor(userCan(next(other))));
});

test('an answer for a draft or a report that changed after it was asked for is superseded and opens no question', () => {
  for (const file of ['DRAFT.md', 'VERIFICATION.md', 'PLAN.md'] as const) {
    const root = flagged();
    const run = claude(root);
    const work = next(run);
    const target = join(sectionFolder(root, 1), file);
    const text = readFileSync(target, 'utf8');
    writeFileSync(target, file === 'PLAN.md' ? text.replace('[a2020, b2021]', '[a2020, b2021, c2022]') : `${text}\nMore.\n`);
    const { r, out } = handIn(root, run, work, swapAnswer('b2021'));
    assert.equal(r.status, 2, `${file}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /no longer current/, `${file} ${JSON.stringify(out)}`);
    assert.equal(readGate(root, 'revise', 1), null, file);
  }
});

test('attempts are 1, or 3 under an established --yolo', () => {
  // A --yolo nothing shows the user typed is refused, and one proposal is asked for without it.
  const plain = sessionWithHooks();
  const root = flagged();
  assert.equal(claude(root, plain.env)('next', '--json', '--yolo').status, 2);
  const unasked = next(claude(root, plain.env));
  assert.equal(unasked.type === 'agent' && unasked.max_attempts, 1, JSON.stringify(unasked));

  const typed = sessionWithHooks({ record: { dialog_capture: true, yolo: true } });
  const yoloRoot = flagged();
  const run = claude(yoloRoot, typed.env);
  let action = next(run) as AgentAction;
  assert.equal(action.max_attempts, 3, JSON.stringify(action));
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.equal(action.attempt, attempt);
    const { out } = handIn(yoloRoot, run, action, swapAnswer('other1999'));
    assert.equal(out['next'], attempt < 3 ? 'repair' : 'stop', JSON.stringify(out));
    if (attempt < 3) action = next(run) as AgentAction;
  }
  assert.doesNotMatch(readFileSync(join(sectionFolder(yoloRoot, 1), 'VERIFICATION.md'), 'utf8'), /RETRY_EXHAUSTED/, 'submit writes no verdict');
});

test('with a kept swap proposal, --yolo applies it with no further model call, in both tiers', () => {
  // A terminal: the generator would fail on any request after the first run.
  const root = flagged();
  const terminal = scriptedCli(GENERATOR, { PENSMITH_TEST_REVISE: 'swap:b2021' });
  const kept = terminal(root, ['plan', '1', '--revise']);
  assert.equal(kept.status, 3, kept.stdout + kept.stderr);
  const costs = readFileSync(join(root, '.paper', 'COSTS.jsonl'), 'utf8');
  const lines = actionLines(root).length;
  const applied = terminal(root, ['plan', '1', '--revise', '--yolo'], { PENSMITH_TEST_REVISE: 'nothing' });
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);
  assert.equal(draftOf(root), 'Section 1 rests on prior work [@b2021].\n');
  assert.equal(readFileSync(join(root, '.paper', 'COSTS.jsonl'), 'utf8'), costs, 'no model was asked');
  assert.equal(actionLines(root).length, lines, 'and no work was issued');
  assert.deepEqual(approvalTuples(root), [['revise', ['approve'], 'yolo']]);

  // Inside Claude Code, with the user's own --yolo: the step the stream hands out applies it, unasked.
  const session = sessionWithHooks({ record: { dialog_capture: true, yolo: true } });
  const inside = flagged();
  const run = claude(inside, session.env);
  handIn(inside, run, next(run), swapAnswer('b2021'));
  const step = next(run) as RunAction;
  assert.equal(step.type, 'run', JSON.stringify(step));
  assert.equal(step.verb, 'gate');
  assert.equal(bashDecision(inside, [step.verb, ...step.args]), 'allow', 'the plugin approves the step the engine just issued');
  const r = run(step.verb, ...step.args);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(draftOf(inside), 'Section 1 rests on prior work [@b2021].\n');
  assert.deepEqual(approvalTuples(inside), [['revise', ['approve'], 'yolo']]);
});

test('an applied swap leaves the section needing verification, and the next step is verify', () => {
  const root = flagged();
  const run = claude(root);
  handIn(root, run, next(run), swapAnswer(null));
  const gate = next(run) as GateAction;
  assert.equal(run('gate', 'answer', gate.ref, 'Apply').status, 0);
  assert.equal(draftOf(root), 'Section 1 rests on prior work.\n');
  assert.match(readFileSync(join(sectionFolder(root, 1), 'PLAN.md'), 'utf8'), /^verified_against_draft_hash: null$/m);
  const step = next(run) as RunAction;
  assert.equal(step.type, 'run', JSON.stringify(step));
  assert.deepEqual([step.verb, step.args], ['verify', ['1']]);
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')));
});
