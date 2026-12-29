// tests/outline-action.test.ts — proposing an outline is an agent action, and approving it is a gate.
//
// A proposal for the paper's outline is asked for as an agent action
// (bin/lib/actions/), as a plan and a draft are: the engine writes a brief
// and a record, a model writes its answer to a file, and `submit` decides
// whether the answer is a proposal worth keeping. An accepted proposal is not
// the outline. Taking it in opens the outline gate with the proposal in it,
// and the outline is written when the user has approved it: by the question
// `next --json` hands out inside Claude Code, or at the prompt of
// `pensmith outline` in a terminal, or by a `--yolo` the user typed there.
//
// Inside Claude Code the table in OUTLINE.md, written by hand or edited, is
// not the paper's outline either until it is approved: the stream gives
// `run outline`, which opens the same gate on the table, and nothing is
// planned until it is answered. In a terminal the table is taken in as it
// always was, with no model and no question.
//
// Every test runs the real CLI in a temporary paper. In a terminal the model
// is the scripted one in tests/lib/draft-generator.ts; inside Claude Code no
// model is called, and the test writes the answer a worker would write.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasOpenAction, issueAgentAction } from '../bin/lib/actions/store.js';
import type { Action, AgentAction } from '../bin/lib/actions/types.js';
import { outlineBinding } from '../bin/lib/gate-binding.js';
import { readOutline } from '../bin/lib/outline-read.js';
import { numberOutline, renderOutlineMd } from '../bin/lib/outline-store.js';
import { readApprovals } from '../bin/lib/approvals.js';
import { INSIDE_CLAUDE_CODE, scriptedCli } from './lib/cli-env.js';
import { actionLines, fileHashes } from './lib/files.js';
import { asAgent, asGate, asStop, callsFile, nextAction } from './lib/next-action.js';
import { OUTLINE_HEAD, started, TABLE_MD } from './lib/paper-stages.js';
import { proposalFor } from './lib/outline-script.js';
import { PLAN_BRIEF } from './lib/plan-script.js';
import { newPaper, ONE, researchedPaper, researchedPaperIn, statusOf } from './lib/planned-paper.js';
import { loggedCalls } from './lib/scripted-model.js';
import { answer as writeAnswer } from './lib/worker-answer.js';
import { assertIssuedWhereGuardAllows, assertStoppedWhereGuardRefuses, type RoleWalk } from './lib/worker-layouts.js';

const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));

/** The real CLI in `cwd`, in a terminal unless `env` says otherwise, with the scripted outline author, planner and drafter. */
const cli = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });

/** The action `next --json` (with `flags`) hands out in `cwd`. */
const next = nextAction(cli);

/** The kept outline decision, as the gate's record holds it (the fields these cases read). */
interface KeptGate {
  gate: string;
  ref: string;
  options: string[];
  args: Record<string, unknown>;
  binding: Record<string, unknown>;
  payload: { proposal: { title: string; sections: Array<{ title: string }> } };
  shown: { extra: { outline: string } };
  answer?: unknown;
}

function gateOf(root: string): KeptGate {
  return JSON.parse(readFileSync(join(root, '.paper', 'gates', 'outline.json'), 'utf8')) as KeptGate;
}

const gateExists = (root: string): boolean => existsSync(join(root, '.paper', 'gates', 'outline.json'));

/** The proposal the scripted author gives a paper researched with the default two works. */
const PROPOSAL = proposalFor(['numpy-braced', 'encode-doi']);

/** The outline a proposal becomes once it is approved: what the engine renders and keeps. */
const RENDERED = renderOutlineMd(numberOutline(PROPOSAL));

/** The approvals the paper holds, as the log has them. */
const approvals = (root: string): Array<Record<string, unknown>> => readApprovals(root) as unknown as Array<Record<string, unknown>>;

/** The first agent action of a researched paper, answered with `result` and handed in. */
function proposed(root: string, result: unknown = PROPOSAL): { action: AgentAction; submit: ReturnType<typeof cli> } {
  const action = asAgent(next(root));
  assert.equal(action.role, 'outline-author');
  writeAnswer(action, result);
  return { action, submit: cli(root, ['submit', action.id], INSIDE_CLAUDE_CODE) };
}

// ---- inside Claude Code: the proposal ----

test('a researched paper with no outline is handed out as the outline author\'s work for the paper as a whole, and nothing is written for it but its brief and its record', async () => {
  const root = await researchedPaper();
  const before = fileHashes(join(root, '.paper'));
  const action = asAgent(next(root));
  assert.equal(action.role, 'outline-author');
  assert.equal(action.section, null);
  assert.equal(action.max_attempts, 2);
  assert.match(action.id, /^outline-author-paper-[0-9a-f]{8}$/);
  const brief = readFileSync(action.brief, 'utf8');
  assert.match(brief, /^# System\n/);
  assert.ok(brief.includes('numpy-braced') && brief.includes('encode-doi'), 'the brief shows the works of the library');

  const after = fileHashes(join(root, '.paper'));
  const added = [...after.keys()].filter((f) => !before.has(f)).sort();
  const changed = [...before.keys()].filter((f) => before.get(f) !== after.get(f));
  assert.deepEqual(changed.filter((f) => f !== '.gitignore'), [], 'nothing of the paper changed');
  assert.ok(added.every((f) => /^(work|actions)[\\/]paper[\\/]|^\.gitignore$|^ACTIONS\.log$|^EGRESS\.log$|^SESSION\.log$/.test(f)), added.join(', '));
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.md')) && !existsSync(join(root, '.paper', 'OUTLINE.json')));
});

test('an accepted outline proposal opens the outline gate and `next --json` prints it', async () => {
  const root = await researchedPaper();
  const { action, submit } = proposed(root);
  assert.equal(submit.status, 0, submit.stdout + submit.stderr);
  assert.deepEqual(JSON.parse(submit.stdout), { accepted: true, sections: 2 });

  // The outline is not written; what is kept is the decision, with the proposal in it, bound to the paper as it is now.
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.md')) && !existsSync(join(root, '.paper', 'OUTLINE.json')), 'a proposal is not the outline');
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.paper', 'STATE.json'), 'utf8')).sections, [], 'the paper has no sections yet');
  assert.deepEqual(approvals(root), [], 'no one has approved anything');
  const kept = gateOf(root);
  assert.equal(kept.gate, 'outline');
  assert.deepEqual(kept.payload, { proposal: PROPOSAL });
  assert.deepEqual(kept.args, { force: false, 'no-counter': false });
  assert.deepEqual(kept.binding, outlineBinding(root), 'the decision is about the paper as it is now');
  assert.deepEqual(kept.options, ['approve', 'reject']);
  assert.equal(kept.answer, undefined);
  assert.equal(kept.shown.extra.outline, RENDERED, 'what is shown is what an approval writes');

  // The action's record is closed, and the stream's next step is the question.
  const record = JSON.parse(readFileSync(join(root, '.paper', 'actions', 'paper', `${action.id}.json`), 'utf8')) as Record<string, unknown>;
  assert.equal(record['status'], 'accepted');
  const gate = asGate(next(root));
  assert.deepEqual([gate.id, gate.ref, gate.capture, gate.yolo], ['outline', kept.ref, 'model_attested', 'may_approve']);
  assert.deepEqual(gate.ask.options.map((o) => o.label), ['Approve', 'Revise']);
  assert.equal(gate.ask.options[0]!.description, PROPOSAL.sections.map((s, i) => `${i + 1}. ${s.title}`).join('; '));
  const lines = actionLines(root).map((l) => [l['event'], l['type'], l['role'] ?? l['id']]);
  assert.deepEqual(lines, [['issued', 'agent', 'outline-author'], ['accepted', 'agent', 'outline-author'], ['issued', 'gate', 'outline']]);
});

test('an answer applies the kept proposal: the outline is the one the user was shown, the approval is logged with the gate\'s ref, and the stream goes on to the first section', async () => {
  const root = await researchedPaper();
  proposed(root);
  const gate = asGate(next(root));

  const r = cli(root, ['gate', 'answer', gate.ref, 'Approve'], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), RENDERED);
  const read = readOutline(root);
  assert.ok(read.ok && read.source === 'json');
  assert.deepEqual(read.ok && read.outline.sections.map((s) => s.slug), ['arrays', 'genomes']);
  assert.equal(statusOf(root, 1, 'arrays'), 'stub', 'the sections have their stubs');
  assert.ok(!gateExists(root), 'the decision is closed');
  const lines = approvals(root);
  assert.deepEqual(lines.map(({ gate: g, id, ref, options, captured_by }) => ({ g, id, ref, options, captured_by })), [
    { g: 'outline', id: 'outline', ref: gate.ref, options: ['approve'], captured_by: 'model_attested' },
  ]);

  const planner = asAgent(next(root));
  assert.equal(planner.role, 'section-planner');
  assert.equal(planner.section?.n, 1);
});

test('"Revise" writes nothing: no outline, no approval, no section, and the stream asks the outline author again', async () => {
  const root = await researchedPaper();
  proposed(root);
  const gate = asGate(next(root));

  const r = cli(root, ['gate', 'answer', gate.ref, 'Revise'], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.md')) && !existsSync(join(root, '.paper', 'OUTLINE.json')));
  assert.ok(!existsSync(join(root, '.paper', 'sections')) || readdirSync(join(root, '.paper', 'sections')).length === 0);
  assert.deepEqual(approvals(root), []);
  assert.ok(!gateExists(root), 'the rejected proposal is dropped');
  assert.equal(asAgent(next(root)).role, 'outline-author');
});

test('a proposal that cannot be used is sent back once with its problems, and a second refusal writes no gate', async () => {
  const root = await researchedPaper();
  const ghost = { ...PROPOSAL, sections: PROPOSAL.sections.map((s, i) => (i === 1 ? { ...s, assigned_sources: ['ghost2020'] } : s)) };
  const first = proposed(root, ghost);
  assert.equal(first.submit.status, 0, first.submit.stdout + first.submit.stderr);
  assert.deepEqual(JSON.parse(first.submit.stdout), { accepted: false, problems: 1, next: 'repair' });
  assert.ok(!gateExists(root), 'nothing is kept for a proposal that was refused');
  const again = asAgent(next(root));
  assert.equal(again.id, first.action.id, 'the same action, for its second attempt');
  writeAnswer(again, ghost);
  const second = cli(root, ['submit', again.id], INSIDE_CLAUDE_CODE);
  assert.equal(second.status, 1, second.stdout + second.stderr);
  assert.equal(JSON.parse(second.stdout).next, 'stop');
  assert.ok(!gateExists(root));
  const stop = asStop(next(root));
  assert.equal(stop.code, 'action_failed');
});

test('submit of an outline proposal changes only the gate\'s record, the action\'s own record and work folder, and the trace: never the outline, the state, an approval, a section or the library', async () => {
  const root = await researchedPaper();
  const action = asAgent(next(root));
  const before = fileHashes(join(root, '.paper'));
  writeAnswer(action, PROPOSAL);
  const r = cli(root, ['submit', action.id], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const after = fileHashes(join(root, '.paper'));
  const touched = [...after.keys()].filter((f) => before.get(f) !== after.get(f)).map((f) => f.replace(/\\/g, '/')).sort();
  assert.ok(touched.includes('gates/outline.json'), touched.join(', '));
  const NEVER = /^OUTLINE|^APPROVALS|^STATE\.json|^LIBRARY|^CITATIONS|^sections\//;
  assert.deepEqual(touched.filter((f) => NEVER.test(f)), [], 'nothing the proposal is not allowed to be');
  assert.ok(touched.every((f) => /^(gates\/outline\.json|actions\/paper\/|work\/paper\/|ACTIONS\.log$|SESSION\.log$|EGRESS\.log$)/.test(f)), touched.join(', '));
});

// ---- in a terminal ----

test('`outline` in a terminal asks for the proposal as an action, keeps it for the user when there is no terminal to ask in, and a second run shows the same decision with no new call', async () => {
  const root = await researchedPaper();
  const calls = callsFile('outline');
  const r = cli(root, ['outline'], { PENSMITH_TEST_OUTLINE_CALLS: calls });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const pending = JSON.parse(r.stdout.trim().split('\n').pop()!) as Record<string, unknown>;
  assert.equal(pending['gate'], 'outline');
  assert.equal(pending['outline'], RENDERED);
  assert.equal(loggedCalls(calls).length, 1);
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['tier'], l['role']]), [['issued', 2, 'outline-author'], ['accepted', 2, 'outline-author']]);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));

  const again = cli(root, ['outline'], { PENSMITH_TEST_OUTLINE_CALLS: calls });
  assert.equal(again.status, 3);
  assert.equal(JSON.parse(again.stdout.trim().split('\n').pop()!).ref, pending['ref'], 'the same decision');
  assert.equal(loggedCalls(calls).length, 1, 'no new call');
});

test('`--yolo` in a terminal approves the kept proposal with one outline call, not two', async () => {
  const root = await researchedPaper();
  const calls = callsFile('outline');
  const env = { PENSMITH_TEST_OUTLINE_CALLS: calls };
  const kept = cli(root, ['outline'], env);
  assert.equal(kept.status, 3, kept.stdout + kept.stderr);
  const ref = gateOf(root).ref;

  const yolo = cli(root, ['outline', '--yolo'], env);
  assert.equal(yolo.status, 0, yolo.stdout + yolo.stderr);
  assert.equal(loggedCalls(calls).length, 1, 'the proposal that was kept is the one approved: the model is not asked again');
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), RENDERED);
  assert.ok(!gateExists(root));
  assert.deepEqual(approvals(root).map((l) => [l['ref'], l['captured_by']]), [[ref, 'yolo']]);
});

test('`--yolo` on a terminal that kept nothing asks for one proposal and approves it: one call, one approval, one outline', async () => {
  const root = await researchedPaper();
  const calls = callsFile('outline');
  const r = cli(root, ['outline', '--yolo'], { PENSMITH_TEST_OUTLINE_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(loggedCalls(calls).length, 1);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), RENDERED);
  assert.deepEqual(approvals(root).map((l) => l['captured_by']), ['yolo']);
  assert.ok(!gateExists(root), 'nothing is left waiting');
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['role']]), [['issued', 'outline-author'], ['accepted', 'outline-author']]);
});

test('`--force` on a waiting gate asks for a new proposal, and only that: the one kept is replaced, not approved', async () => {
  const root = await researchedPaper();
  const calls = callsFile('outline');
  const second = { ...PROPOSAL, title: 'A Second Proposal' };
  const env = { PENSMITH_TEST_OUTLINE_CALLS: calls, PENSMITH_TEST_OUTLINES: JSON.stringify([PROPOSAL, second]) };
  assert.equal(cli(root, ['outline'], env).status, 3);
  const first = gateOf(root).ref;
  const r = cli(root, ['outline', '--force'], env);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.equal(loggedCalls(calls).length, 2);
  assert.notEqual(gateOf(root).ref, first);
  assert.equal(gateOf(root).payload.proposal.title, 'A Second Proposal');
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')), 'nothing was approved');
  assert.deepEqual(approvals(root), []);
});

test('`--no-counter` is kept with the proposal and applied to the answer: a paper that requires a counterargument section needs none under it', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'required');
  // Without the waiver the scripted outline has no counterargument section, and is sent back and refused again.
  const refused = cli(root, ['outline'], { PENSMITH_TEST_OUTLINES: JSON.stringify([PROPOSAL]) });
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /needs a counterargument and rebuttal section/);
  assert.ok(!gateExists(root));

  const waived = cli(root, ['outline', '--no-counter']);
  assert.equal(waived.status, 3, waived.stdout + waived.stderr);
  assert.equal(gateOf(root).args['no-counter'], true);
  const answered = cli(root, ['gate', 'answer', gateOf(root).ref, 'approve']);
  assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), RENDERED);
});

test('`--no-counter` survives the action: the outline author asked for under it is handed out, and its answer judged, under it', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'required');
  const calls = callsFile('outline');
  // The terminal's loop asks the model under the waiver; inside Claude Code the same record is answered by a worker and handed in.
  const r = cli(root, ['outline', '--no-counter'], { PENSMITH_TEST_OUTLINE_CALLS: calls });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const [call] = loggedCalls(calls);
  assert.match(call!.system, /optional/i, 'the prompt says the counterargument section is optional');
  const record = JSON.parse(readFileSync(join(root, '.paper', 'actions', 'paper', readdirSync(join(root, '.paper', 'actions', 'paper'))[0]!), 'utf8')) as Record<string, unknown>;
  assert.equal(record['no_counter'], true);
});

// ---- a user who wants no counterargument section ----

const WITH_OBJECTIONS = { ...PROPOSAL, sections: PROPOSAL.sections.map((s, i) => (i === 1 ? { ...s, counterargument: true } : s)) };

test('a user who answered `none` is passed on as `none`, and a proposal that marks a counterargument section is sent back to the author', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'none');
  const first = asAgent(next(root));
  assert.match(readFileSync(first.brief, 'utf8'), /^- Counterargument and rebuttal section: none$/m);
  writeAnswer(first, WITH_OBJECTIONS);
  const refused = cli(root, ['submit', first.id], INSIDE_CLAUDE_CODE);
  assert.equal(refused.status, 0, refused.stdout + refused.stderr);
  assert.deepEqual(JSON.parse(refused.stdout), { accepted: false, problems: 1, next: 'repair' });
  assert.ok(!gateExists(root), 'nothing is kept for a proposal that was refused');
  const again = asAgent(next(root));
  assert.equal(again.id, first.id);
  assert.match(readFileSync(again.brief, 'utf8'), /section 2: .*asked for none/);
  writeAnswer(again, PROPOSAL);
  const second = cli(root, ['submit', again.id], INSIDE_CLAUDE_CODE);
  assert.deepEqual(JSON.parse(second.stdout), { accepted: true, sections: 2 });
});

test('`--no-counter` does not turn a `none` into `optional`', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'none');
  const calls = callsFile('outline');
  const r = cli(root, ['outline', '--no-counter'], { PENSMITH_TEST_OUTLINE_CALLS: calls });
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.match(loggedCalls(calls)[0]!.system, /^- Counterargument and rebuttal section: none$/m);
});

test('a table the user wrote is theirs: an objections section in it is taken in though they answered `none`', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'none');
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), TABLE_MD.replace('Comparing Genomes', 'Objections and Replies'));
  assert.match(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), /Objections and Replies/);
  const r = cli(root, ['outline']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /took in the 2 section\(s\)/);
});

// ---- the table in OUTLINE.md ----

/** A researched paper whose OUTLINE.md holds a two-section table (written by hand: there is no OUTLINE.json). */
async function tablePaper(): Promise<{ root: string; md: string }> {
  const root = await researchedPaper();
  const md = TABLE_MD;
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), md);
  return { root, md };
}

test('in a terminal a hand-written outline table is still adopted with no model and no gate', async () => {
  const { root, md } = await tablePaper();
  const calls = callsFile('outline');
  const r = cli(root, ['outline'], { PENSMITH_TEST_OUTLINE_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /took in the 2 section\(s\) of OUTLINE\.md/);
  assert.equal(loggedCalls(calls).length, 0, 'no model was asked');
  assert.ok(!gateExists(root), 'no decision was kept');
  assert.deepEqual(approvals(root), []);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), md, 'the user\'s own file is as they wrote it');
  const read = readOutline(root);
  assert.ok(read.ok && read.source === 'json');
});

test('an outline author\'s action left open inside Claude Code is picked up by `outline` in a terminal: the same action is run, no second one is asked for, and the stream goes on to the planner', async () => {
  const root = await researchedPaper();
  const open = asAgent(next(root));
  assert.equal(open.role, 'outline-author');
  const calls = callsFile('outline');
  const r = cli(root, ['outline', '--yolo'], { PENSMITH_TEST_OUTLINE_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(loggedCalls(calls).length, 1, 'the model was asked once, for the work that was open');
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), RENDERED);
  const lines = actionLines(root);
  assert.deepEqual([...new Set(lines.map((l) => l['id']).filter((id) => typeof id === 'string'))], [open.id], 'one action, from its issue to its end');
  assert.equal(lines.at(-1)?.['event'], 'accepted');
  const status = cli(root, ['status'], INSIDE_CLAUDE_CODE);
  assert.doesNotMatch(status.stdout, /open work/, 'nothing is left open');
  assert.equal(asAgent(next(root)).role, 'section-planner');
});

test('a table written while the outline author\'s action is open is taken in by `outline` in a terminal, and the open action is not handed out again', async () => {
  const root = await researchedPaper();
  const open = asAgent(next(root));
  assert.equal(open.role, 'outline-author');
  const md = TABLE_MD;
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), md);
  const taken = cli(root, ['outline']);
  assert.equal(taken.status, 0, taken.stdout + taken.stderr);
  assert.match(taken.stdout, /took in the 2 section\(s\) of OUTLINE\.md/);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), md);
  for (const env of [{}, INSIDE_CLAUDE_CODE]) {
    const after = next(root, [], env);
    assert.ok(after.type !== 'agent' || after.role !== 'outline-author', `the stale work is not handed out again (${env === INSIDE_CLAUDE_CODE ? 'inside Claude Code' : 'in a terminal'}): ${JSON.stringify(after)}`);
  }
  assert.doesNotMatch(cli(root, ['status'], INSIDE_CLAUDE_CODE).stdout, /outline-author/, 'and it is not listed as open work');
});

test('inside Claude Code a hand-written table gives `run outline`, which opens the outline gate on that table; nothing is planned until it is answered', async () => {
  const { root, md } = await tablePaper();
  const step = next(root);
  assert.deepEqual({ type: step.type, verb: (step as { verb?: string }).verb, args: (step as { args?: string[] }).args }, { type: 'run', verb: 'outline', args: [] });

  const ran = cli(root, ['outline'], INSIDE_CLAUDE_CODE);
  assert.equal(ran.status, 3, ran.stdout + ran.stderr);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')), 'the table is not taken in until it is approved');
  assert.deepEqual(JSON.parse(readFileSync(join(root, '.paper', 'STATE.json'), 'utf8')).sections, []);
  assert.ok(!existsSync(join(root, '.paper', 'sections')), 'no section is planned for');
  const kept = gateOf(root);
  assert.equal(kept.gate, 'outline');
  assert.equal(kept.args.table, true);
  assert.deepEqual(kept.binding, outlineBinding(root));
  assert.deepEqual(kept.payload.proposal.sections.map((s) => s.title), ['Array Computing', 'Comparing Genomes']);

  // The stream asks the question; it does not plan, whatever the table says.
  const gate = asGate(next(root));
  assert.equal(gate.id, 'outline');
  assert.equal(gate.ask.options[0]!.description, '1. Array Computing; 2. Comparing Genomes');
  assert.deepEqual(gate.ask.options.map((o) => o.label), ['Approve', 'Revise']);

  const answered = cli(root, ['gate', 'answer', gate.ref, 'Approve'], INSIDE_CLAUDE_CODE);
  assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), md, 'the user\'s own file is byte for byte what it was');
  const read = readOutline(root);
  assert.ok(read.ok && read.source === 'json');
  assert.deepEqual(approvals(root).map((l) => [l['id'], l['captured_by']]), [['outline', 'model_attested']]);
  assert.equal(asAgent(next(root)).role, 'section-planner');
});

test('"Revise" on a table adopts nothing, and the table stays what it was: still not the paper\'s outline, so the stream asks again', async () => {
  const { root, md } = await tablePaper();
  assert.equal(cli(root, ['outline'], INSIDE_CLAUDE_CODE).status, 3);
  const gate = asGate(next(root));
  const r = cli(root, ['gate', 'answer', gate.ref, 'Revise'], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), md);
  assert.deepEqual(approvals(root), []);
  const step = next(root);
  assert.equal(step.type, 'run', 'the table is still waiting for its approval');
  assert.equal((step as { verb?: string }).verb, 'outline');
});

test('an edited OUTLINE.md inside Claude Code gives `run outline` and opens the gate on the edited table; the list the paper had is kept until it is approved', async () => {
  const root = await newPaper();
  const jsonBefore = readFileSync(join(root, '.paper', 'OUTLINE.json'), 'utf8');
  const edited = `${readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8').trimEnd()}\n| 2 | genomes | Comparing Genomes | | 300 | numpy-braced |\n`;
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), edited);
  const step = next(root);
  assert.equal((step as { verb?: string }).verb, 'outline');
  assert.equal(cli(root, ['outline'], INSIDE_CLAUDE_CODE).status, 3);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.json'), 'utf8'), jsonBefore, 'the list is as it was');
  const gate = asGate(next(root));
  assert.match(gate.ask.options[0]!.description, /Array Computing/);
  assert.equal(cli(root, ['gate', 'answer', gate.ref, 'Approve'], INSIDE_CLAUDE_CODE).status, 0);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), edited);
  const read = readOutline(root);
  assert.ok(read.ok && read.source === 'json' && read.outline.sections.length === 2);
});

test('an edit of the table after the gate was opened leaves the old decision behind: a new one is opened for the table as it is', async () => {
  const { root, md } = await tablePaper();
  assert.equal(cli(root, ['outline'], INSIDE_CLAUDE_CODE).status, 3);
  const first = gateOf(root).ref;
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), md.replace('Comparing Genomes', 'Genomes Compared'));
  const r = cli(root, ['outline'], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.notEqual(gateOf(root).ref, first);
  assert.ok(gateOf(root).payload.proposal.sections.some((s) => s.title === 'Genomes Compared'));
});

test('a table the outline check refuses is a stop of its own, not a step to run again and again: it names what is wrong in the engine\'s words and nothing of the table', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'required');
  const secret = 'zebra-quagga';
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), `# ${secret}\n\n${OUTLINE_HEAD}| 1 | arrays | ${secret} | | 300 | numpy-braced |\n`);
  const stop = asStop(next(root));
  assert.equal(stop.code, 'outline_table_unusable');
  assert.equal(stop.reason, 'needs_user');
  assert.match(stop.message, /counterargument/);
  assert.ok(!JSON.stringify(stop).includes(secret), 'the table\'s own words are not repeated');
  assert.doesNotMatch(stop.message, /plugin does not edit/, 'a terminal user is not told what the plugin does');
  // What the terminal offers to "see everything wrong with it" is the verb that shows it and changes nothing; the waiver is another offer, in its own words.
  const seeAll = stop.user_can.find((c) => c.where === 'terminal' && /everything wrong/.test(c.say));
  assert.deepEqual([seeAll?.verb, seeAll?.args], ['outline', []]);
  const waiver = stop.user_can.filter((c) => c.args.includes('--no-counter'));
  assert.equal(waiver.length, 1, JSON.stringify(stop.user_can));
  assert.equal(waiver[0]!.where, 'terminal');
  assert.match(waiver[0]!.say, /waive/i);
  assert.match(waiver[0]!.say, /counterargument/i);
  const ran = cli(root, ['outline'], INSIDE_CLAUDE_CODE);
  assert.equal(ran.status, 2, ran.stdout + ran.stderr);
  assert.ok(!gateExists(root), 'no decision is kept for a table that cannot be approved');
});

test('a table with a section name longer than any the engine makes is refused where the outline could not hold it, in a terminal as inside Claude Code', async () => {
  const long = 'a'.repeat(80);
  const root = started({ 'RESEARCH.md': '# Research\n', 'OUTLINE.md': `${OUTLINE_HEAD}| 1 | ${long} | Intro | | 300 | |\n` });
  for (const env of [{}, INSIDE_CLAUDE_CODE]) {
    const r = cli(root, ['outline'], env);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /longer than/);
    assert.ok(!r.stderr.includes('at '), 'a refusal, not a stack trace');
    assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
  }
});

// ---- what a typed --yolo does not do inside Claude Code ----

test('a `--yolo` on the command line inside Claude Code does not approve the kept proposal: the decision still waits, and no approval is logged', async () => {
  const root = await researchedPaper();
  proposed(root);
  const ref = gateOf(root).ref;
  // With no record that the user typed it, the command is refused.
  const r = cli(root, ['outline', '--yolo'], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /could not confirm that you typed --yolo/);
  assert.ok(gateExists(root), 'the decision is still kept');
  assert.equal(gateOf(root).ref, ref);
  assert.equal(gateOf(root).answer, undefined);
  assert.deepEqual(approvals(root), []);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
});

// ---- work for a section, while the table it would be made from is not approved ----

/** What a `run` action is, as the loop reads it. */
const runOf = (a: Action): { type: string; verb: string | undefined; args: string[] | undefined } => ({ type: a.type, verb: (a as { verb?: string }).verb, args: (a as { args?: string[] }).args });

/** A planner's answer that assigns a work the library does not hold, so both attempts at it are refused. */
const GHOST_PLAN = { assigned_sources: ['ghost2020'], claims: [], brief: PLAN_BRIEF, voice: 'plain and exact' };

test('a planner action left open in a terminal is not handed out inside Claude Code while the table it plans from is not approved: the table is put to the user first', async () => {
  const { root } = await tablePaper();
  const open = asAgent(next(root, [], {}));
  assert.equal(open.role, 'section-planner', 'a terminal plans from the table it takes in');

  assert.deepEqual(runOf(next(root)), { type: 'run', verb: 'outline', args: [] });
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
  const ran = cli(root, ['outline'], INSIDE_CLAUDE_CODE);
  assert.equal(ran.status, 3, ran.stdout + ran.stderr);
  const gate = asGate(next(root));
  assert.equal(gate.id, 'outline');
  assert.equal(cli(root, ['gate', 'answer', gate.ref, 'Approve'], INSIDE_CLAUDE_CODE).status, 0);
  assert.equal(asAgent(next(root)).role, 'section-planner', 'once the table is the outline, planning goes on');
});

test('an answer to a section\'s planner that is written while the table is not approved is not handed in inside Claude Code either', async () => {
  const { root } = await tablePaper();
  const open = asAgent(next(root, [], {}));
  writeAnswer(open, GHOST_PLAN);
  assert.deepEqual(runOf(next(root, [], {})), { type: 'run', verb: 'submit', args: [open.id] }, 'a terminal hands it in');
  assert.deepEqual(runOf(next(root)), { type: 'run', verb: 'outline', args: [] }, 'inside Claude Code the plan is not handed in: the table comes first');
});

test('`--retry` of a section\'s failed planner does not hand it out again inside Claude Code while the table it plans from is not approved', async () => {
  const root = await newPaper([{ ...ONE[0]!, assigned: null }]);
  const first = asAgent(next(root));
  writeAnswer(first, GHOST_PLAN);
  assert.equal(cli(root, ['submit', first.id], INSIDE_CLAUDE_CODE).status, 0);
  writeAnswer(asAgent(next(root)), GHOST_PLAN);
  assert.equal(cli(root, ['submit', first.id], INSIDE_CLAUDE_CODE).status, 1, 'the planner failed');
  // The approved list goes, and the table the user is left with is not an outline until they say so.
  rmSync(join(root, '.paper', 'OUTLINE.json'));
  assert.deepEqual(runOf(next(root, ['--retry'])), { type: 'run', verb: 'outline', args: [] });
});

// ---- `--no-counter` ----

/** A researched paper whose intake requires a counterargument section and whose table has none. */
async function tableWithoutCounter(): Promise<string> {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'required');
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), TABLE_MD);
  return root;
}

test('`--no-counter` typed inside Claude Code is not the user\'s word, as `--yolo` is not: the table is refused as the stream refuses it, and says why', async () => {
  const root = await tableWithoutCounter();
  assert.equal(asStop(next(root)).code, 'outline_table_unusable');
  const r = cli(root, ['outline', '--no-counter'], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /counterargument/);
  assert.match(r.stderr, /--no-counter.*terminal/s, 'it says the flag is taken in a terminal only');
  assert.ok(!gateExists(root), 'no decision is kept for the user to approve without being told what was waived');
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));

  // In a terminal the flag is the user's own, and the table is taken in as it is.
  const taken = cli(root, ['outline', '--no-counter']);
  assert.equal(taken.status, 0, taken.stdout + taken.stderr);
  assert.ok(readOutline(root).ok);
});

test('a proposal kept in a terminal under `--no-counter` is applied under it when the answer is given inside Claude Code', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'required');
  assert.equal(cli(root, ['outline', '--no-counter']).status, 3);
  assert.equal(gateOf(root).args['no-counter'], true);
  const gate = asGate(next(root));
  const answered = cli(root, ['gate', 'answer', gate.ref, 'Approve'], INSIDE_CLAUDE_CODE);
  assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), RENDERED);
});

test('`--retry` of an outline author that failed under `--no-counter` and `--force` asks again under both, and an open action is told from another by its waiver', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'required');
  const ghost = { ...PROPOSAL, sections: PROPOSAL.sections.map((s, i) => (i === 1 ? { ...s, assigned_sources: ['ghost2020'] } : s)) };
  const failed = cli(root, ['outline', '--no-counter', '--force'], { PENSMITH_TEST_OUTLINES: JSON.stringify([ghost, ghost]) });
  assert.equal(failed.status, 2, failed.stdout + failed.stderr);

  const retried = asAgent(next(root, ['--retry']));
  assert.equal(retried.role, 'outline-author');
  assert.equal(retried.attempt, 1);
  const record = JSON.parse(readFileSync(join(root, '.paper', 'actions', 'paper', `${retried.id}.json`), 'utf8')) as Record<string, unknown>;
  assert.deepEqual([record['status'], record['no_counter'], record['force']], ['open', true, true]);
  assert.match(readFileSync(retried.brief, 'utf8'), /optional/i, 'the brief it was given says the counterargument section is optional');

  // The store tells that open action from one asked for without the waiver.
  assert.equal(hasOpenAction(root, 'outline-author', null, true, true), true);
  assert.equal(hasOpenAction(root, 'outline-author', null, true, false), false);
});

test('an open action is told from another by the waiver it was asked under', async () => {
  const root = await researchedPaper(['numpy-braced', 'encode-doi'], 'required');
  const issued = await issueAgentAction(root, { role: 'outline-author', section: null, force: false, noCounter: true });
  assert.ok(issued.ok, JSON.stringify(issued));
  assert.equal(hasOpenAction(root, 'outline-author', null, false, true), true);
  assert.equal(hasOpenAction(root, 'outline-author', null, false, false), false);
});

// ---- the verb and its dry run say one thing ----

test('an answer that no longer applies is refused with no model asked, and the dry run says it would run the verb, not that it is refused for needing a model', async () => {
  const root = await researchedPaper();
  proposed(root);
  const file = join(root, '.paper', 'gates', 'outline.json');
  const record = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  record['answer'] = { options: ['approve'], answered_at: new Date().toISOString() };
  writeFileSync(file, JSON.stringify(record, null, 2));
  // The intake changes, so the answer is for a proposal made before it.
  const intake = join(root, '.paper', 'INTAKE.json');
  writeFileSync(intake, readFileSync(intake, 'utf8').replace('array programming and genomes', 'array programming, and genomes'));

  const dry = cli(root, ['outline', '--dry-run'], INSIDE_CLAUDE_CODE);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.doesNotMatch(dry.stdout, /would be refused here/, dry.stdout);
  assert.match(dry.stdout, /would run `pensmith outline`/);

  const ran = cli(root, ['outline'], INSIDE_CLAUDE_CODE);
  assert.equal(ran.status, 2, ran.stdout + ran.stderr);
  assert.match(ran.stderr, /proposed for an earlier intake or outline/);
  assert.doesNotMatch(ran.stderr, /calls no model/);
});

/** The kept outline decision with its `gate` field changed to `gate`: the record of a hand edit, which the schema does not tie to the file's name. */
function regate(root: string, gate: string): void {
  const file = join(root, '.paper', 'gates', 'outline.json');
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>), gate }, null, 2));
}

for (const gate of ['research-scope', 'research-candidates', 'revise', 'export']) {
  test(`a proposal kept in outline.json is judged by the intake and outline it was made for, whatever its \`gate\` field says (${gate}): a table written since drops it, and it is never applied over the table`, async () => {
    const root = await researchedPaper();
    const calls = callsFile('outline');
    const env = { PENSMITH_TEST_OUTLINE_CALLS: calls };
    assert.equal(cli(root, ['outline'], env).status, 3);
    regate(root, gate);
    // The user writes their own table after the proposal was kept: the proposal is about an outline that is no longer there to approve.
    writeFileSync(join(root, '.paper', 'OUTLINE.md'), TABLE_MD);

    const r = cli(root, ['outline', '--yolo'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stderr, /proposed for an earlier intake or outline, so it was dropped/);
    assert.match(r.stdout, /took in the 2 section\(s\) of OUTLINE\.md/);
    assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), TABLE_MD, 'the user\'s own table is as they wrote it, not the stale proposal\'s rendering');
    assert.deepEqual(approvals(root), [], 'the stale proposal was approved by no one');
    assert.equal(loggedCalls(calls).length, 1, 'no second proposal was asked for');
    assert.ok(!gateExists(root));
  });
}

for (const gate of ['revise', 'export']) {
  test(`the outline step reads its own decision file by the outline's binding (${gate}): with the intake and outline as they were, \`--yolo\` approves the proposal that was shown and no second one is asked for`, async () => {
    const root = await researchedPaper();
    const calls = callsFile('outline');
    const env = { PENSMITH_TEST_OUTLINE_CALLS: calls };
    assert.equal(cli(root, ['outline'], env).status, 3);
    const ref = gateOf(root).ref;
    regate(root, gate);

    const r = cli(root, ['outline', '--yolo'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr, /so it was dropped/);
    assert.equal(loggedCalls(calls).length, 1, 'the proposal that was kept is the one approved');
    assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), RENDERED);
    assert.deepEqual(approvals(root).map((l) => [l['ref'], l['captured_by']]), [[ref, 'yolo']]);
  });
}

test('a table written after a proposal was kept makes a plain `outline` in a terminal take the table in, not show the stale proposal again, whatever the record\'s `gate` field says', async () => {
  const root = await researchedPaper();
  assert.equal(cli(root, ['outline']).status, 3);
  regate(root, 'research-scope');
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), TABLE_MD);
  const r = cli(root, ['outline']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /took in the 2 section\(s\) of OUTLINE\.md/);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), TABLE_MD);
  assert.ok(!gateExists(root));
});

// ---- what is said of a table that waits ----

test('a table that waits for approval is called one, by `status` and by the refusal of an answer that no longer applies', async () => {
  const { root, md } = await tablePaper();
  assert.equal(cli(root, ['outline'], INSIDE_CLAUDE_CODE).status, 3);
  const status = cli(root, ['status'], INSIDE_CLAUDE_CODE);
  assert.match(status.stdout, /a table of sections in OUTLINE\.md waits for your approval/);
  assert.doesNotMatch(status.stdout, /a proposed outline waits/);

  // An answer is given, and then the table is edited: it is for a table that has changed.
  const ref = gateOf(root).ref;
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), md.replace('Comparing Genomes', 'Genomes Compared'));
  const stale = cli(root, ['gate', 'answer', ref, 'Approve'], INSIDE_CLAUDE_CODE);
  assert.equal(stale.status, 2, stale.stdout + stale.stderr);
  assert.match(stale.stderr, /answer was for a table that has changed/);
  assert.doesNotMatch(stale.stderr, /for a new proposal/);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
});

// ---- where the worker may write ----

/** The outline author's work on the paper as a whole, whose work folder is the paper's own, not a section's: no refusal writes an outline. */
const OUTLINE_AUTHOR: RoleWalk = {
  role: 'outline-author',
  fill: (root) => researchedPaperIn(root),
  section: null,
  terminal: { verb: 'outline', args: [] },
  unchanged: (root) => {
    assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.md')) && !existsSync(join(root, '.paper', 'OUTLINE.json')), 'no outline');
    assert.ok(!gateExists(root), 'no decision kept');
  },
};

test('inside Claude Code a paper whose folder the guard will not let the worker write in gives the outline author a stop of its own, in the drafter\'s words: no agent action, no work folder, nothing changed', async () => {
  await assertStoppedWhereGuardRefuses(OUTLINE_AUTHOR, cli);
});

test('for every layout the paper search supports, the output of an issued outline author action is one the guard lets the worker write', async () => {
  await assertIssuedWhereGuardAllows(OUTLINE_AUTHOR, cli);
});
