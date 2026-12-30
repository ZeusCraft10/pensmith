// tests/decision-leftovers.test.ts — a decision that was finished, interrupted
// or overtaken leaves nothing behind that says otherwise.
//
// A question pensmith kept for the user can stop being one: the draft it was
// about was mended, the source was kept instead, the command that was
// finishing it was killed. What is left must neither be listed as waiting nor
// asked again, and no approval may be recorded that was not given once. The
// CLI and the built hooks are the real ones.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnvelopeSchema, type AckAction, type Action, type AgentAction } from '../bin/lib/actions/types.js';
import { readGate } from '../bin/lib/gates.js';
import { tryAcquire } from '../bin/lib/lock.js';
import { readOutline } from '../bin/lib/outline-read.js';
import { sectionPlan } from '../bin/lib/paths.js';
import { approvalLines } from './lib/approvals-log.js';
import { chooseInDialog } from './lib/dialog.js';
import { hookInput, parseContext, runHook } from './lib/hook.js';
import { sessionWithHooks, type HooksSession } from './lib/hooks-session.js';
import { cliAsync, isolatedCliEnv } from './lib/cli-env.js';
import { CLI_ON_CASSETTES, runCli, type CliRun } from './lib/export-fixture.js';
import { killAfterEachChange } from './lib/kill-sweep.js';
import { candidatesWaiting, outlineWaiting, replacementWaiting, sectionFolder, started, writeApprovedOutline } from './lib/paper-stages.js';
import { flaggedPaper } from './lib/repair-script.js';
import { retractedSection } from './lib/retracted-section.js';
import { answer } from './lib/worker-answer.js';

const REASON = 'This section is about the retraction itself.';
const PROSE = '# Introduction\n\nOne claim here rests on no work.\n';

const said = (r: { stdout: string; stderr: string }): string => `${r.stdout}${r.stderr}`;
const sectionDir = (root: string): string => join(root, '.paper', 'sections', '01-intro');
const gatesKept = (root: string): string[] =>
  (existsSync(join(root, '.paper', 'gates')) ? readdirSync(join(root, '.paper', 'gates')).filter((f) => f.endsWith('.json')).sort() : []);

/** `pensmith <args>` in the paper at `root`, which must end with exit `status`. */
function cli(root: string, args: string[], status = 0, env: Record<string, string> = {}): CliRun {
  const r = runCli(args, root, env);
  assert.equal(r.status, status, `${args.join(' ')}: ${said(r)}`);
  return r;
}

/** A section that cites a retracted work, whose repair is proposed and waits for the user. */
function repairKept(): { root: string; ref: string } {
  const { root } = retractedSection();
  const r = cli(root, ['plan', '1', '--revise'], 3);
  assert.deepEqual(gatesKept(root), ['revise-1.json']);
  return { root, ref: (JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { ref: string }).ref };
}

const NOT_ASKED = /finish it with|answer at the prompt|waits for your approval/;

// ---- a repair question whose section no longer needs one ----

test('a repair question whose draft was mended is closed by the step that finds nothing to repair, and no approval is recorded', () => {
  const { root } = repairKept();
  writeFileSync(join(sectionDir(root), 'DRAFT.md'), PROSE);
  // The section is verified again, and fails for citing nothing: nothing a swap or a removal repairs.
  cli(root, ['verify', '1'], 2);
  const r = cli(root, ['plan', '1', '--revise']);
  assert.equal(r.stdout, 'pensmith plan --revise: No FABRICATED/MIS-CITED/NOT_FOUND/RETRACTED citation in section 1.\n');
  assert.deepEqual(gatesKept(root), []);
  assert.deepEqual(approvalLines(root), []);
});

test('status asks nobody to finish or answer a repair proposed for a draft that has changed since', () => {
  const { root, ref } = repairKept();
  writeFileSync(join(sectionDir(root), 'DRAFT.md'), PROSE);
  assert.doesNotMatch(cli(root, ['status']).stdout, NOT_ASKED);
  // Answered, and then overtaken: finishing it would apply nothing.
  const gate = join(root, '.paper', 'gates', 'revise-1.json');
  const record = JSON.parse(readFileSync(gate, 'utf8')) as Record<string, unknown>;
  writeFileSync(gate, JSON.stringify({ ...record, answer: { options: ['reject'], answered_at: new Date().toISOString(), captured_by: 'command_line' } }));
  const status = cli(root, ['status']).stdout;
  assert.doesNotMatch(status, NOT_ASKED);
  assert.ok(!status.includes(ref), status);
});

test('keeping the source closes the repair question about it, and records the reason only', () => {
  const { root } = repairKept();
  cli(root, ['ack', '1', 'wakefield1998', '--reason', REASON]);
  assert.deepEqual(gatesKept(root), []);
  assert.deepEqual(approvalLines(root), []);
  assert.doesNotMatch(cli(root, ['status']).stdout, /revise-1/);
});

// ---- a `gate answer` killed after its effect was written ----

/** What the stream gives next, and it run for as long as it is a kept decision's step to finish. */
function finishFromTheStream(root: string, label: string): void {
  for (let i = 0; i < 3; i += 1) {
    const r = runCli(['next', '--json'], root);
    assert.equal(r.status, 0, `${label}: ${said(r)}`);
    const { action } = EnvelopeSchema.parse(JSON.parse(r.stdout));
    if (action.type !== 'run' || action.verb !== 'gate') return;
    cli(root, [action.verb, ...action.args]);
  }
  assert.fail(`${label}: the same decision is handed out again and again`);
}

const approvalsOf = (root: string): Array<[unknown, unknown]> => approvalLines(root).map((l) => [l['gate'], l['captured_by']]);

test('an approved repair killed after any of its writes is finished from the stream: applied once, approved once, nothing left', async () => {
  const changes = await killAfterEachChange(
    () => {
      const root = flaggedPaper();
      writeFileSync(join(sectionFolder(root, 1), 'DRAFT.md'), 'Section 1 rests on prior work [@a2020].\n');
      const r = runCli(['plan', '1', '--revise'], root);
      assert.equal(r.status, 3, said(r));
      const { ref } = JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { ref: string };
      return { root, args: ['gate', 'answer', ref, 'Apply'] };
    },
    ({ root }, label) => {
      // A run killed before it kept the answer has nothing to finish: the user's answer is given again.
      const waiting = readGate(root, 'revise', 1);
      if (waiting !== null && waiting.answer === undefined) cli(root, ['gate', 'answer', waiting.ref, 'Apply']);
      finishFromTheStream(root, label);
      assert.deepEqual(gatesKept(root), [], label);
      assert.deepEqual(approvalsOf(root), [['revise', 'command_line']], label);
      assert.doesNotMatch(readFileSync(join(sectionFolder(root, 1), 'DRAFT.md'), 'utf8'), /a2020/, label);
      assert.match(readFileSync(join(sectionFolder(root, 1), 'PLAN.md'), 'utf8'), /verified_against_draft_hash: null/, label);
      assert.doesNotMatch(cli(root, ['status']).stdout, /decisions waiting/, label);
    },
  );
  assert.ok(changes >= 5, `the answer, the approval, the draft, the plan and the close are each a change (${changes})`);
});

// ---- a reason to keep a retracted source, given in the dialog and not taken in ----

/** A Claude Code session whose paper has a retracted source, a repair that waits, and the user's typed reason to keep the source. */
function reasonGiven(): { root: string; s: HooksSession; ack: string; repair: string; next: (args?: string[]) => Action; inside: (args: string[], status?: number) => CliRun } {
  const s = sessionWithHooks();
  const { root } = retractedSection();
  writeApprovedOutline(join(root, '.paper'), readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'));
  writeFileSync(join(root, '.paper', 'RESEARCH.md'), '# Research\n');
  const inside = (args: string[], status = 0): CliRun => cli(root, args, status, { ...s.env, PENSMITH_NO_LLM: '' });
  const next = (args: string[] = []): Action => EnvelopeSchema.parse(JSON.parse(inside(['next', '--json', ...args]).stdout)).action;
  const agent = next();
  assert.equal(agent.type, 'agent', JSON.stringify(agent));
  answer(agent as AgentAction, { action: 'remove', flagged_citekey: 'wakefield1998', replacement_citekey: null, rationale: 'The work was withdrawn.', patch: { before_excerpt: '[@wakefield1998]', after_excerpt: '' } });
  inside(['submit', (agent as AgentAction).id]);
  const repair = readGate(root, 'revise', 1)!.ref;
  const question = next(['--ack', '1', 'wakefield1998']);
  assert.equal(question.type, 'ack', JSON.stringify(question));
  chooseInDialog((question as AckAction).ask, `keep because ${REASON}`, { project: root, session: s });
  return { root, s, ack: (question as AckAction).ref, repair, next, inside };
}

/** The user types `/pensmith --yolo`, as the hook that hears it leaves the session's record. */
function typedYolo(s: HooksSession): void {
  writeFileSync(s.record, JSON.stringify({ ...(JSON.parse(readFileSync(s.record, 'utf8')) as Record<string, unknown>), yolo: true }));
}

const takesReason = (action: Action, ref: string): void => {
  assert.deepEqual(action.type === 'run' ? [action.verb, ...action.args] : action.type, ['gate', 'answer', ref], JSON.stringify(action));
};

/** What the SessionStart hook says after a compaction; it is given the session's id in its input only. */
function afterCompaction(root: string, s: HooksSession): string {
  const home = Object.fromEntries(Object.entries(s.env).filter(([k]) => k !== 'CLAUDECODE' && k !== 'CLAUDE_CODE_SESSION_ID'));
  const r = runHook({ processCwd: root, stdin: hookInput(root, 'compact', s.session), env: home });
  assert.equal(r.status, 0, r.stderr);
  return parseContext(r.stdout);
}

test('a reason to keep a source that was typed and not taken in comes before any other step, and after a compaction is named', () => {
  const { root, s, ack, next, inside } = reasonGiven();
  takesReason(next(), ack);
  assert.match(afterCompaction(root, s), /reason .*dialog.*not taken in yet.*\(ack-1\)/);
  inside(['gate', 'answer', ack]);
  assert.deepEqual(approvalsOf(root), [['ack', 'hook']]);
  assert.deepEqual(gatesKept(root), [], 'the repair the reason made needless is closed with it');
});

test('a --yolo typed after the reason does not take the source out before the reason is taken in', () => {
  const { root, s, ack, repair, next, inside } = reasonGiven();
  typedYolo(s);
  takesReason(next(['--yolo']), ack);
  inside(['gate', 'answer', repair], 2);
  inside(['plan', '1', '--revise'], 3);
  assert.match(readFileSync(join(sectionDir(root), 'DRAFT.md'), 'utf8'), /\[@wakefield1998\]/);
  assert.deepEqual(approvalLines(root), []);
  inside(['gate', 'answer', ack]);
  assert.deepEqual(approvalsOf(root), [['ack', 'hook']]);
});

// ---- a source the draft no longer cites ----

test('ack refuses a citation the section\'s draft no longer cites, records nothing and closes the question', () => {
  const { root, ack, inside } = reasonGiven();
  writeFileSync(join(sectionDir(root), 'DRAFT.md'), PROSE);
  const r = inside(['gate', 'answer', ack], 2);
  assert.match(r.stderr, /^pensmith ack: section 1's DRAFT\.md no longer cites \[@wakefield1998\][^\n]*$/m);
  assert.ok(!gatesKept(root).includes('ack-1.json'), gatesKept(root).join());
  // At a terminal, with the reason on the command line, the same.
  const typed = cli(root, ['ack', '1', 'wakefield1998', '--reason', REASON], 2);
  assert.match(typed.stderr, /no longer cites \[@wakefield1998\]/);
  assert.equal(existsSync(join(sectionDir(root), 'ACKNOWLEDGEMENTS.json')), false);
  assert.deepEqual(approvalLines(root), []);
});

// ---- an approved outline, killed between its files ----

const PROPOSED = ['Introduction', 'Methods'];

/** The paper has the approved outline and nothing left of the question: one approval, and no table to ask about. */
function outlineApplied(root: string, by: string, label: string): void {
  finishFromTheStream(root, label);
  assert.deepEqual(gatesKept(root), [], label);
  assert.deepEqual(approvalsOf(root), [['outline', by]], label);
  const read = readOutline(root);
  assert.ok(read.ok && read.source === 'json', `${label}: ${JSON.stringify(read)}`);
  assert.deepEqual(read.outline.sections.map((s) => s.title), PROPOSED, label);
  const state = JSON.parse(readFileSync(join(root, '.paper', 'STATE.json'), 'utf8')) as { sections: Array<{ slug: string }> };
  assert.deepEqual(state.sections.map((s) => s.slug), ['part-1', 'part-2'], label);
  for (const s of read.outline.sections) assert.ok(existsSync(sectionPlan(s.n, s.slug, root)), `${label}: ${s.slug} has its PLAN.md`);
}

for (const [what, waiting] of [['a first outline', outlineWaiting], ['a replacement outline', replacementWaiting]] as const) {
  test(`${what} approved with gate answer and killed after any of its writes is written from the kept answer, never asked about as a table`, async () => {
    const changes = await killAfterEachChange(
      async () => {
        const { root, record } = await waiting(PROPOSED);
        return { root, args: ['gate', 'answer', record.ref, 'approve'] };
      },
      ({ root }, label) => {
        const kept = readGate(root, 'outline');
        if (kept !== null && kept.answer === undefined) cli(root, ['gate', 'answer', kept.ref, 'approve']);
        outlineApplied(root, 'command_line', label);
      },
    );
    assert.ok(changes >= 5, `${changes} changes`);
  });
}

test('an outline approved by --yolo and killed after any of its writes is written once, and approved once', async () => {
  await killAfterEachChange(
    async () => ({ root: (await outlineWaiting(PROPOSED)).root, args: ['outline', '--yolo'] }),
    ({ root }, label) => {
      const kept = readGate(root, 'outline');
      if (kept !== null && kept.answer === undefined) cli(root, ['outline', '--yolo']);
      outlineApplied(root, 'yolo', label);
    },
  );
});

test('an approved outline whose OUTLINE.json title was edited by hand after the kill is still finished, not dropped', async () => {
  let edited = 0;
  await killAfterEachChange(
    async () => {
      const { root, record } = await outlineWaiting(PROPOSED);
      return { root, args: ['gate', 'answer', record.ref, 'approve'] };
    },
    ({ root }, label) => {
      const file = join(root, '.paper', 'OUTLINE.json');
      if (readGate(root, 'outline')?.answer === undefined || !existsSync(file)) return;
      edited += 1;
      // The list checks refuse this title and the schema does not: the sections and their hash are as approved.
      const stored = JSON.parse(readFileSync(file, 'utf8')) as { title: string };
      const approved = stored.title;
      writeFileSync(file, JSON.stringify({ ...stored, title: 'Islands [@doe2020] and Holes' }, null, 2));
      assert.match(cli(root, ['status']).stdout, /the step it decides is not finished/, label);
      outlineApplied(root, 'command_line', label);
      assert.equal((JSON.parse(readFileSync(file, 'utf8')) as { title: string }).title, approved, label);
    },
  );
  assert.ok(edited >= 3, `${edited} kills left the list written and the question kept`);
});

// ---- a command that waits for a lock ----

test('a command that waits for another process\'s lock says so once on stderr, and nothing of it on stdout', async () => {
  const home = mkdtempSync(join(tmpdir(), 'pensmith-lock-home-'));
  const env = isolatedCliEnv(CLI_ON_CASSETTES);
  for (const k of ['HOME', 'XDG_DATA_HOME', 'LOCALAPPDATA', 'USERPROFILE']) env[k] = home;
  const before = { ...process.env };
  Object.assign(process.env, env);
  try {
    const root = started();
    const release = await tryAcquire(join(root, '.paper', 'STATE.json'));
    // Held until the command says it is waiting (a command can take long to start on a busy machine), and for no
    // longer than half a minute, so that one that says nothing is let through too.
    let released: Promise<void> | undefined;
    const letGo = (): Promise<void> => (released ??= release());
    const held = setTimeout(() => void letGo(), 30_000);
    const r = await cliAsync(root, ['status'], env, (soFar) => {
      if (/waiting for another pensmith process/.test(soFar)) void letGo();
    });
    clearTimeout(held);
    await letGo();
    assert.equal(r.status, 0, said(r));
    assert.equal(r.stderr.split('\n').filter((l) => /waiting for another pensmith process/.test(l)).length, 1, r.stderr);
    assert.doesNotMatch(r.stdout, /waiting for another/);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in before)) delete process.env[k];
    Object.assign(process.env, before);
  }
});

// ---- the session-start text under a typed --yolo ----

const WAITS_FOR_USER = /only the user can make|never chosen for the user|the user must approve|confirmed by the user|answer .* in a terminal/;

test('after a compaction under a typed --yolo, a decision --yolo settles is not said to wait for the user', async () => {
  const s = sessionWithHooks();
  const { root, record } = await outlineWaiting(PROPOSED);
  assert.match(afterCompaction(root, s), WAITS_FOR_USER, 'without --yolo the outline waits for the user');
  typedYolo(s);
  const context = afterCompaction(root, s);
  assert.doesNotMatch(context, WAITS_FOR_USER);
  assert.match(context, /--yolo the user typed .*\(outline\)/);
  // What the text says is what the stream then does.
  const next = EnvelopeSchema.parse(JSON.parse(cli(root, ['next', '--json'], 0, { ...s.env, PENSMITH_NO_LLM: '' }).stdout));
  takesReason(next.action, record.ref);
});

test('a choice --yolo cannot make is still said to wait for the user', async () => {
  const s = sessionWithHooks();
  const { root } = await candidatesWaiting(['a2020', 'b2021'], 'A work', []);
  typedYolo(s);
  assert.match(afterCompaction(root, s), /only the user can make/);
});

test('the next step said under a typed --yolo asks the user for no approval', () => {
  const s = sessionWithHooks();
  const root = started({ 'RESEARCH.md': '# Research\n' });
  assert.match(afterCompaction(root, s), /draft the outline.*the user must approve it/);
  typedYolo(s);
  const context = afterCompaction(root, s);
  assert.match(context, /draft the outline/);
  assert.doesNotMatch(context, WAITS_FOR_USER);
});
