// tests/revise-action.test.ts — the repair of a flagged citation on the action stream.
//
// A repair is a model's work like a plan or a draft: `next --json` hands it to
// the worker, `submit` checks the proposal and keeps it for the user, and the
// change is made only once they approve it. Everything here is the real CLI,
// run as the skill runs it inside Claude Code, and the plugin's built guard.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promptSha256, readBrief } from '../bin/lib/actions/brief.js';
import { readActionRecord } from '../bin/lib/actions/store.js';
import type { Action, RunAction } from '../bin/lib/actions/types.js';
import { readGate } from '../bin/lib/gates.js';
import { fileSha256 } from '../bin/lib/verify/verification-record.js';
import { claudeCodeClis, scriptedCli, type CliStreams } from './lib/cli-env.js';
import { approvalTuples } from './lib/approvals-log.js';
import { actionLines } from './lib/files.js';
import { parseContext, runToolHook, toolDecision, workerGuardDecision } from './lib/hook.js';
import { hookPayload } from './lib/hook-payload.js';
import { asAgent, asGate, asStop, nextAction } from './lib/next-action.js';
import { PLUGIN_ROOT_VARIABLE, SKILL_COMMAND } from './lib/skill.js';
import { sessionWithHooks, type HooksSession } from './lib/hooks-session.js';
import { chooseInDialog } from './lib/dialog.js';
import { runCli } from './lib/export-fixture.js';
import { sectionFolder, writeApprovedOutline } from './lib/paper-stages.js';
import { retractedSection } from './lib/retracted-section.js';
import { writeVerificationFixture } from './lib/verification-fixture.js';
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

/** What the built session-start hook tells Claude after a compaction. */
function contextOf(project: string, s: HooksSession): string {
  const input = hookPayload('sessionstart-compact.json', { project, sessionId: s.session });
  const r = runToolHook({ built: 'dist/hook.mjs' }, JSON.stringify(input), { env: s.env });
  assert.equal(r.status, 0, r.stderr);
  return parseContext(r.stdout);
}

/** A paper past its outline whose one section cites a retracted work, as the real verify recorded it. */
function retractedPaper(): string {
  const { root } = retractedSection();
  const paper = join(root, '.paper');
  writeFileSync(join(paper, 'RESEARCH.md'), '# Research\n');
  writeApprovedOutline(paper, readFileSync(join(paper, 'OUTLINE.md'), 'utf8'));
  return root;
}

/** A worker's proposal to take the citation out. */
const REMOVED = { ...swapAnswer(null), flagged_citekey: 'wakefield1998', patch: { before_excerpt: '[@wakefield1998]', after_excerpt: '' } };

/** How many repairs the paper's log says were approved. */
const readApprovedRepairs = (root: string): number => approvalTuples(root).filter(([gate]) => gate === 'revise').length;

type Run = ((...args: string[]) => CliStreams) & { next: (...flags: string[]) => Action };


/** The paper's engine as the skill runs it, in a session of its own when `env` names one. */
function claude(root: string, env: Record<string, string> = {}): Run {
  const cli = claudeCodeClis(env).source;
  const ask = nextAction(cli);
  return Object.assign((...args: string[]) => cli(root, args), { next: (...flags: string[]) => ask(root, flags, env) });
}

/** The worker's part: the guard lets it write the answer the brief names, and it is handed in. */
function handIn(root: string, run: Run, action: Action, result: unknown): { r: CliStreams; out: Record<string, unknown> } {
  const agent = asAgent(action);
  assert.equal(workerGuardDecision(root, 'write', howToAnswer(agent).output), 'allow', 'the worker may write its answer');
  answer(agent, result);
  const r = run('submit', agent.id);
  // An answer that is not judged at all (superseded) is refused on stderr, with nothing on stdout.
  return { r, out: r.stdout === '' ? {} : printed(r) };
}

const userCan = (stop: Action): string[] => asStop(stop).user_can.map((c) => [c.verb, ...c.args].join(' '));

test('a failed section with a repairable citation gives a revise-swap action, then the revise-1 gate bound to the draft and verification hashes', () => {
  const root = flagged();
  const run = claude(root);
  const before = draftOf(root);

  const work = run.next();
  const agent = asAgent(work);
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

  const gate = asGate(run.next());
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
  const work = run.next();
  assert.equal(work.type === 'agent' && work.role, 'revise-swap', JSON.stringify(work));
  const { r, out } = handIn(refusedRoot, run, work, swapAnswer('other1999'));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(out['next'], 'stop', JSON.stringify(out));
  assert.ok(!(r.stdout + r.stderr).includes(PLANTED), 'what submit prints holds no text of the verdict or the answer');
  assert.equal(draftOf(refusedRoot), before);
  assert.equal(readGate(refusedRoot, 'revise', 1), null, 'a refused answer opens no question');
  assert.doesNotMatch(readFileSync(join(sectionFolder(refusedRoot, 1), 'VERIFICATION.md'), 'utf8'), /RETRY_EXHAUSTED/);
  const stop = run.next();
  assert.ok(ackFor(userCan(stop)), JSON.stringify(stop));
  assert.equal(run.next().type, 'stop', 'the repair is not asked for again unasked');
  // It is asked for again when the user asks.
  const again = run.next('--retry');
  assert.equal(again.type === 'agent' && again.role, 'revise-swap', JSON.stringify(again));

  // Rejected by the user.
  const rejectedRoot = flagged('RETRACTED');
  const other = claude(rejectedRoot);
  handIn(rejectedRoot, other, other.next(), swapAnswer('b2021'));
  const gate = asGate(other.next());
  assert.equal(gate.type, 'gate', JSON.stringify(gate));
  const no = other('gate', 'answer', gate.ref, 'Reject');
  assert.notEqual(no.status, 1, no.stdout + no.stderr);
  assert.equal(draftOf(rejectedRoot), 'Section 1 rests on prior work [@a2020].\n');
  assert.ok(ackFor(userCan(other.next())));
});

for (const waiting of [false, true]) {
  test(`a retracted source the user keeps is not offered for repair any more: the repair ${waiting ? 'waits for approval' : 'is with a worker'}`, () => {
    const root = retractedPaper();
    const session = sessionWithHooks();
    const run = claude(root, session.env);
    const work = asAgent(run.next());
    assert.equal(work.role, 'revise-swap');
    if (waiting) {
      handIn(root, run, work, REMOVED);
      assert.equal(asGate(run.next()).id, 'revise-1');
    }
    const before = draftOf(root);
    const asked = run.next('--ack', '1', 'wakefield1998');
    assert.ok(asked.type === 'ack', JSON.stringify(asked));
    chooseInDialog(asked.ask, 'keep because the section discusses the retraction', { project: root, session });
    const kept = run('gate', 'answer', asked.ref);
    assert.equal(kept.status, 0, kept.stdout + kept.stderr);

    // The section is checked again with the user's reason on record; the repair would have taken the citation out.
    const next = run.next();
    assert.deepEqual(next.type === 'run' && [next.verb, ...next.args], ['verify', '1'], JSON.stringify(next));
    if (!waiting) {
      // The worker's answer, had it come after that, is not taken.
      const late = run('submit', work.id);
      assert.equal(late.status, 2, late.stdout + late.stderr);
      assert.match(late.stderr, /changed after it was issued/);
    }
    assert.equal(readApprovedRepairs(root), 0);
    assert.equal(draftOf(root), before);
  });
}

test('an open repair is not asked for again once the section no longer calls for it: a draft the user mended, a section verified since', () => {
  const mended = (root: string): void => writeFileSync(join(sectionFolder(root, 1), 'DRAFT.md'), '# Introduction\n\nNothing here rests on that work now.\n');
  const verified = (root: string): void => {
    for (const args of [['ack', '1', 'wakefield1998', '--reason', 'It is about the retraction.'], ['verify', '1']]) {
      const r = runCli(args, root, { PENSMITH_OFFLINE: '0' });
      assert.equal(r.status, 0, r.stdout + r.stderr);
    }
  };
  for (const [change, step] of [[mended, 'verify 1'], [verified, 'compile']] as const) {
    for (const answeredFirst of [false, true]) {
      const root = retractedPaper();
      const run = claude(root, sessionWithHooks().env);
      const work = asAgent(run.next());
      if (answeredFirst) answer(work, REMOVED);
      change(root);
      const next = run.next();
      assert.equal(next.type === 'run' && [next.verb, ...next.args].join(' '), step, JSON.stringify(next));
      assert.equal(readActionRecord(root, work.id)?.status, 'superseded', 'the work is closed, so nothing lists it as open');
      assert.doesNotMatch(run('status').stdout, /open work/);
    }
  }
});

test('an open repair the section no longer calls for is not listed as open work, and a terminal closes it whichever way the step is typed', () => {
  for (const typed of [['next'], ['verify']]) {
    const root = retractedPaper();
    const session = sessionWithHooks();
    const inside = claude(root, session.env);
    const work = asAgent(inside.next());
    assert.match(inside('status').stdout, /open work:\n\s+revise-swap/);
    assert.match(contextOf(root, session), /Work for a model is open/);
    const typedIn = (...args: string[]): ReturnType<typeof runCli> => runCli(args, root, { PENSMITH_OFFLINE: '0' });
    const kept = typedIn('ack', '1', 'wakefield1998', '--reason', 'It is about the retraction.');
    assert.equal(kept.status, 0, kept.stdout + kept.stderr);

    // What only reads the paper names the router's step and no work, before anything closes the action.
    assert.doesNotMatch(inside('status').stdout, /open work/);
    assert.doesNotMatch(contextOf(root, session), /Work for a model is open/);
    const dry = typedIn('next', '--dry-run');
    assert.match(dry.stdout + dry.stderr, /verify 1/);
    assert.equal(readActionRecord(root, work.id)?.status, 'open', 'reading the paper closes nothing');

    typedIn(...typed);
    assert.equal(readActionRecord(root, work.id)?.status, 'superseded', typed.join(' '));
  }
});

test('a source kept since the section was verified is not taken out by a repair typed by name, with --yolo or without', () => {
  for (const flags of [[], ['--yolo']]) {
    const root = retractedPaper();
    const before = draftOf(root);
    const typedIn = (...args: string[]): ReturnType<typeof runCli> => runCli(args, root, { PENSMITH_OFFLINE: '0', PENSMITH_NO_LLM: '1' });
    assert.equal(typedIn('ack', '1', 'wakefield1998', '--reason', 'It is about the retraction.').status, 0);
    const r = typedIn('plan', '1', '--revise', ...flags);
    // Said as `plan --revise` says any section with no repair to make.
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /ACKNOWLEDGEMENTS\.json changed since it was verified, so no repair is made.*pensmith verify 1/s);
    assert.equal(draftOf(root), before);
    assert.ok(!existsSync(join(root, '.paper', 'APPROVALS.log')), 'no approval is recorded');
  }
});

test('a link out of the paper where the kept sources stand is refused by name while a repair is open; a folder there is read as none', () => {
  const linked = retractedPaper();
  const run = claude(linked, sessionWithHooks().env);
  const work = asAgent(run.next());
  const kept = join(sectionFolder(linked, 1), 'ACKNOWLEDGEMENTS.json');
  mkdirSync(kept);
  assert.equal(asAgent(run.next()).id, work.id);
  rmSync(kept, { recursive: true });
  const outside = join(mkdtempSync(join(tmpdir(), 'pensmith-outside-')), 'kept.json');
  writeFileSync(outside, '{}');
  symlinkSync(outside, kept);
  for (const args of [['next', '--json'], ['status']]) {
    const r = run(...args);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /ACKNOWLEDGEMENTS\.json.*symbolic link that leads out of \.paper\//s);
  }
});

test('an answer for a draft or a report that changed after it was asked for is superseded and opens no question', () => {
  for (const file of ['DRAFT.md', 'VERIFICATION.md', 'PLAN.md'] as const) {
    const root = flagged();
    const run = claude(root);
    const work = run.next();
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
  const unasked = claude(root, plain.env).next();
  assert.equal(unasked.type === 'agent' && unasked.max_attempts, 1, JSON.stringify(unasked));

  const typed = sessionWithHooks({ record: { dialog_capture: true, yolo: true } });
  const yoloRoot = flagged();
  const run = claude(yoloRoot, typed.env);
  let action = asAgent(run.next());
  assert.equal(action.max_attempts, 3, JSON.stringify(action));
  for (let attempt = 1; attempt <= 3; attempt++) {
    assert.equal(action.attempt, attempt);
    const { out } = handIn(yoloRoot, run, action, swapAnswer('other1999'));
    assert.equal(out['next'], attempt < 3 ? 'repair' : 'stop', JSON.stringify(out));
    if (attempt < 3) action = asAgent(run.next());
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
  handIn(inside, run, run.next(), swapAnswer('b2021'));
  const step = run.next() as RunAction;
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
  handIn(root, run, run.next(), swapAnswer(null));
  const gate = asGate(run.next());
  assert.equal(run('gate', 'answer', gate.ref, 'Apply').status, 0);
  assert.equal(draftOf(root), 'Section 1 rests on prior work.\n');
  assert.match(readFileSync(join(sectionFolder(root, 1), 'PLAN.md'), 'utf8'), /^verified_against_draft_hash: null$/m);
  const step = run.next() as RunAction;
  assert.equal(step.type, 'run', JSON.stringify(step));
  assert.deepEqual([step.verb, step.args], ['verify', ['1']]);
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')));
});

test('an answer a late worker writes under an earlier attempt\'s name does not use up the attempt that takes the name over', () => {
  const session = sessionWithHooks({ record: { dialog_capture: true, yolo: true } });
  const root = flagged();
  const run = claude(root, session.env);
  const first = asAgent(run.next());
  const late = howToAnswer(first);
  handIn(root, run, first, swapAnswer('other1999'));
  // A second worker of attempt 1 finishes after its answer was refused and removed.
  writeFileSync(late.output, JSON.stringify({ action: first.id, nonce: late.nonce, result: swapAnswer('b2021') }));
  handIn(root, run, run.next(), swapAnswer('other1999'));
  const third = asAgent(run.next());
  assert.equal(third.attempt, 3, JSON.stringify(third));
  assert.equal(third.output, late.output, 'the third attempt is written under the first one\'s name');
  assert.ok(!existsSync(third.output), 'and nothing stands there when it is handed out');
  assert.deepEqual(handIn(root, run, third, swapAnswer('b2021')).out, { accepted: true, changes: 1 });
});

test('an approved change that can no longer be used says why, and does not blame files that are as they were', () => {
  const root = flagged();
  const run = claude(root);
  handIn(root, run, run.next(), swapAnswer('b2021'));
  const gate = asGate(run.next());
  const before = draftOf(root);
  const plan = join(sectionFolder(root, 1), 'PLAN.md');
  writeFileSync(plan, readFileSync(plan, 'utf8').replace('[a2020, b2021]', '[a2020]'));
  const r = run('gate', 'answer', gate.ref, 'Apply');
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /not in assigned_sources/);
  assert.doesNotMatch(r.stdout, /earlier DRAFT\.md or VERIFICATION\.md/);
  assert.equal(draftOf(root), before);
  assert.equal(readGate(root, 'revise', 1), null);
});

test('a folder where the section keeps its report or its plan is refused by name, and no repair is handed out', () => {
  // The stream reads the plan before it thinks of a repair, and has a stop of its own for one it cannot read.
  for (const [file, kept, args] of [
    ['VERIFICATION.md', 'report', ['next', '--json']],
    ['VERIFICATION.md', 'report', ['plan', '1', '--revise']],
    ['PLAN.md', 'plan', ['plan', '1', '--revise']],
  ] as const) {
    const root = flagged();
    const at = join(sectionFolder(root, 1), file);
    rmSync(at);
    mkdirSync(at);
    const r = args[0] === 'next' ? claude(root)(...args) : scriptedCli(GENERATOR)(root, [...args]);
    const what = `${args.join(' ')}, a folder at ${file}`;
    assert.deepEqual([r.status, r.stdout], [2, ''], `${what}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`refused to read .*${file.replace('.', '\\.')}: it is a folder, not a file, so no ${kept} can be kept there\\. Move or remove it\\.`), what);
    assert.doesNotMatch(r.stderr, /EISDIR|\n\s+at /, `${what}: one line, no stack trace`);
    assert.ok(!existsSync(join(root, '.paper', 'actions')), `${what}: nothing was issued`);
  }
});

test('a removal that would break what is around it: the stop and status name the passage by form and line, never by its words', () => {
  const root = flagged();
  const sdir = sectionFolder(root, 1);
  // The flagged citation in the heading row of a table.
  const draft = '# Intro\n\n| “zebra quagga okapi tapir lemur” [@a2020] | Kind |\n| --- | --- |\n| Other | none |\n';
  writeFileSync(join(sdir, 'DRAFT.md'), draft);
  writeVerificationFixture(sdir, { n: 1, slug: 'intro', draft, assignedSources: ['a2020', 'b2021'], citations: [{ citekey: 'a2020', verdict: 'FABRICATED', reason: 'no record found' }] });
  const run = claude(root);
  const work = run.next();
  const { r, out } = handIn(root, run, work, swapAnswer(null));
  assert.equal(out['next'], 'stop', r.stdout + r.stderr);
  const stop = asStop(run.next());
  assert.equal(stop.code, 'revise_left_draft_unchanged');
  const named = /line 3 of the draft stands in the heading row of a table/;
  assert.match(stop.message, named);
  const status = run('status');
  assert.match(status.stdout + status.stderr, named);
  for (const said of [JSON.stringify(stop), status.stdout + status.stderr]) assert.doesNotMatch(said, /zebra/);
});
