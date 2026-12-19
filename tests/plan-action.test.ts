// tests/plan-action.test.ts — planning a section is an agent action, in both tiers.
//
// A plan is asked for as an agent action (bin/lib/actions/), as a draft is:
// the engine writes a brief and a record, a model writes its answer to a
// file, and `submit` decides whether the answer becomes PLAN.md. Inside
// Claude Code the user's own session does the model's part, through
// `next --json`, the worker agent and `submit`. In a terminal
// `pensmith plan <n>` issues the same action, sends its prompt to the
// provider, writes the answer and hands it in through the same `submit`. A
// section can be planned again on request (`next --json --replan <n>`), and
// an action whose answers were all refused stops the paper until the user
// asks to try again (`--retry`), whichever role it was.
//
// Every test runs the real CLI in a temporary paper. In a terminal the model
// is the scripted one in tests/lib/draft-generator.ts; inside Claude Code no
// model is called, and the test writes the answer a worker would write.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { EnvelopeSchema, type Action, type AgentAction, type StopAction } from '../bin/lib/actions/types.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { lastCheckedOutline } from '../bin/lib/outline-read.js';
import { renderPlan, sectionEntry } from '../bin/lib/plan-store.js';
import { scriptedCli } from './lib/cli-env.js';
import { actionLines } from './lib/files.js';
import { OUTLINE_HEAD, started } from './lib/paper-stages.js';
import { newPaper, ONE, planOf, sectionDir, statusOf, THREE } from './lib/planned-paper.js';
import { PLAN_BRIEF } from './lib/plan-script.js';
import { corpusEntries } from './lib/verify-cli.js';
import { answer as writeAnswer, howToAnswer, printed } from './lib/worker-answer.js';

const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));

// ---- the CLI ----

/** Inside Claude Code: pensmith calls no model, and the session does the model's part. */
const INSIDE = { CLAUDECODE: '1' };
const TERMINAL: Record<string, string> = {};

/** The real CLI in `cwd`, in a terminal unless `env` says otherwise, with the scripted planner and drafter. */
const cli = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });

/** The action `next --json` hands out in `cwd`. */
function next(cwd: string, flags: readonly string[] = [], env: Record<string, string> = INSIDE): Action {
  const r = cli(cwd, ['next', '--json', ...flags], env);
  assert.equal(r.status, 0, `next --json ${flags.join(' ')}\n${r.stdout}${r.stderr}`);
  assert.equal(r.stderr, '', 'next --json says nothing on stderr');
  return EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
}

function asAgent(action: Action): AgentAction {
  assert.equal(action.type, 'agent', JSON.stringify(action));
  return action as AgentAction;
}

function asStop(action: Action): StopAction {
  assert.equal(action.type, 'stop', JSON.stringify(action));
  return action as StopAction;
}

/** The engine's record of the action `id`, under section `folder`. */
function recordOf(root: string, folder: string, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, '.paper', 'actions', 'sections', folder, `${id}.json`), 'utf8')) as Record<string, unknown>;
}

/** Write the answer a worker would write for the current attempt of `action`, once its brief is seen to name the output the action names. */
function answer(action: AgentAction, result: unknown): void {
  assert.equal(howToAnswer(action).output, action.output, 'the brief names the output the action names');
  writeAnswer(action, result);
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

// ---- the paper, and the plans ----

/** A paper whose sections are outlined and not planned: each PLAN.md is the stub the outline wrote. */
const unplanned = (sections: typeof THREE = ONE, library: readonly string[] = ['numpy-braced']): Promise<string> =>
  newPaper(sections.map((s) => ({ ...s, assigned: null })), library);

/** The plan the scripted model gives section 1 of the paper above: the first work it is shown, one claim about it. */
const SCRIPTED = {
  assigned_sources: ['numpy-braced'],
  claims: [{ claim: 'What the cited work reports.', sources: ['numpy-braced'] }],
  brief: PLAN_BRIEF,
  voice: 'plain and exact',
};

/** PLAN.md as the planner's renderer writes it for `plan`, in section `n` of `root`. */
const rendered = (root: string, n: number, slug: string, plan: typeof SCRIPTED): string => renderPlan(sectionEntry(lastCheckedOutline(root), n, slug), plan);

/** A plan that assigns a work the library does not hold. */
const GHOST = { ...SCRIPTED, assigned_sources: ['ghost2020'], claims: [] };

/** The planner requests the scripted generator logged to `calls`; none when it was never asked. */
function plannerCalls(calls: string): Array<{ system: string; messages: Array<{ role: string; content: string }> }> {
  return existsSync(calls) ? readFileSync(calls, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { system: string; messages: Array<{ role: string; content: string }> }) : [];
}

const callsFile = (): string => join(mkdtempSync(join(tmpdir(), 'pensmith-plan-calls-')), 'calls.jsonl');

// ---- in a terminal: plan <n> ----

test('`plan 1` in a terminal leaves one issued and one accepted line in ACTIONS.log, and the PLAN.md the scripted model\'s plan renders to', async () => {
  const root = await unplanned();
  assert.equal(statusOf(root, 1, 'arrays'), 'stub');
  const r = cli(root, ['plan', '1']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^pensmith plan: wrote PLAN\.md to .*01-arrays[\\/]PLAN\.md$/m);

  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), rendered(root, 1, 'arrays', SCRIPTED));
  assert.equal(statusOf(root, 1, 'arrays'), 'planned');
  const lines = actionLines(root);
  assert.deepEqual(lines.map((l) => [l['event'], l['tier'], l['type'], l['role'], l['attempt'], l['section']]), [
    ['issued', 2, 'agent', 'section-planner', 1, '01-arrays'],
    ['accepted', 2, 'agent', 'section-planner', 1, '01-arrays'],
  ]);
  assert.equal(lines[0]!['id'], lines[1]!['id'], 'the line of the answer names the action that was issued');
  // The work folder goes once its answer is taken.
  assert.deepEqual(readdirSync(join(root, '.paper', 'work', 'sections', '01-arrays')), []);
});

test('the record\'s prompt_sha256 equals the hash of the system and user text the scripted generator received, and the brief prints those two texts under its two headings', async () => {
  const root = await unplanned();
  const calls = callsFile();
  // The action the terminal's loop would hand out, issued before the run, so its brief can be read.
  const action = asAgent(next(root, [], {}));
  assert.equal(action.role, 'section-planner');
  const brief = readFileSync(action.brief, 'utf8');

  const r = cli(root, ['plan', '1'], { PENSMITH_TEST_PLAN_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const sent = plannerCalls(calls);
  assert.equal(sent.length, 1, 'one call');
  const [{ system, messages }] = sent as [typeof sent[number]];
  assert.deepEqual(messages.map((m) => m.role), ['user'], 'one user turn and nothing else');
  const user = messages[0]!.content;
  // What the planner has always been asked: the section, the paper's topic and the works it may assign.
  assert.equal(user, 'Plan section 1, "Array Computing".');
  assert.ok(system.includes('"slug":"arrays"') && system.includes('numpy-braced'), system.slice(0, 600));

  // plan ran the action that was open: the same id, its prompt hashed as the model was sent it.
  const record = recordOf(root, '01-arrays', action.id);
  assert.equal(record['status'], 'accepted');
  assert.equal(record['prompt_sha256'], sha256(JSON.stringify([system, user])));
  assert.equal(actionLines(root).at(-1)!['prompt_sha256'], record['prompt_sha256']);
  // The brief the worker would have read holds the same two texts, under its two headings.
  assert.ok(brief.startsWith(`# System\n${system}\n\n# Request\n${user}\n\n# How to answer\n`), brief.slice(0, 400));
});

test('in a terminal a refused plan is sent back once as a request of its own, and a second refusal writes nothing: exit 2 with the problems on stderr and the stub as it was', async () => {
  const root = await unplanned();
  const stub = readFileSync(planOf(root, 1, 'arrays'), 'utf8');
  const calls = callsFile();
  const r = cli(root, ['plan', '1'], { PENSMITH_TEST_PLAN_CALLS: calls, PENSMITH_TEST_PLANS: JSON.stringify([GHOST]) });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /^pensmith plan: the plan for section 1 \(arrays\) cannot be used; nothing was written:\n {2}- assigned_sources names ghost2020, which LIBRARY\.json does not hold\n$/m);
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), stub, 'the stub is byte for byte what it was');
  assert.equal(statusOf(root, 1, 'arrays'), 'stub');

  const sent = plannerCalls(calls);
  assert.equal(sent.length, 2, 'sent back once');
  // The second request is a fresh one: the first prompt, the refused answer as data, and the repair sentence.
  assert.deepEqual(sent[1]!.messages.map((m) => m.role), ['user']);
  assert.equal(sent[1]!.system, sent[0]!.system);
  assert.ok(sent[1]!.messages[0]!.content.startsWith(sent[0]!.messages[0]!.content), 'the first request opens the second');
  assert.match(sent[1]!.messages[0]!.content, /This plan cannot be used:\n- assigned_sources names ghost2020[\s\S]*Return the corrected plan\.$/);
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['attempt']]), [['issued', 1], ['refused', 1], ['issued', 2], ['failed', 2]]);
  assert.ok(!existsSync(join(root, '.paper', 'work', 'sections', '01-arrays')) || readdirSync(join(root, '.paper', 'work', 'sections', '01-arrays')).length === 0, 'no work folder is left');
});

test('`plan 1` in a terminal hands in the answer a worker already wrote for the open action, and asks the model nothing', async () => {
  const root = await unplanned();
  const calls = callsFile();
  // Issued inside Claude Code, answered by the worker, and not handed in there.
  const action = asAgent(next(root));
  const theirs = { ...SCRIPTED, voice: 'the voice the worker chose' };
  answer(action, theirs);

  const r = cli(root, ['plan', '1'], { PENSMITH_TEST_PLAN_CALLS: calls });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(plannerCalls(calls), [], 'the model was not asked');
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), rendered(root, 1, 'arrays', theirs));
  // Handed out once, inside Claude Code, and its first attempt accepted from the terminal.
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['tier'], l['id'], l['attempt']]), [
    ['issued', 1, action.id, 1],
    ['accepted', 2, action.id, 1],
  ]);
});

test('`plan 1` asks for nothing it is not asked for: a finished plan, a plan that cannot be read and a library that cannot be read are refused in the words the command has always used, with no action issued', async () => {
  // A finished plan is the author's: planning it again needs --force.
  const planned = await newPaper();
  const before = readFileSync(planOf(planned, 1, 'arrays'), 'utf8');
  const finished = cli(planned, ['plan', '1']);
  assert.equal(finished.status, 2, finished.stdout + finished.stderr);
  assert.equal(
    finished.stderr,
    'pensmith plan: section 1 (arrays) already has a plan (status planned); nothing was changed. ' +
      'Run `pensmith plan 1 --force` to plan it again, or `pensmith plan 1 --revise` to repair a flagged citation.\n',
  );
  assert.equal(readFileSync(planOf(planned, 1, 'arrays'), 'utf8'), before);
  assert.ok(!existsSync(join(planned, '.paper', 'work')) && !existsSync(join(planned, '.paper', 'actions')), 'no work folder and no record');

  // A PLAN.md the author broke is replaced only when asked for.
  const broken = await unplanned();
  writeFileSync(planOf(broken, 1, 'arrays'), '---\nstatus: *oops\n---\nbody text\n');
  const unreadable = cli(broken, ['plan', '1']);
  assert.equal(unreadable.status, 2, unreadable.stdout + unreadable.stderr);
  assert.match(unreadable.stderr, /^pensmith plan: section 1 \(arrays\) has a PLAN\.md whose frontmatter cannot be read \(.+\); nothing was changed\. Fix it, or run `pensmith plan 1 --force` to replace it with a new plan\.\n$/m);
  assert.ok(!existsSync(join(broken, '.paper', 'work')) && !existsSync(join(broken, '.paper', 'actions')));

  // Without a readable library no plan's sources could be checked: nothing is asked.
  const noLibrary = await unplanned();
  writeFileSync(join(noLibrary, '.paper', 'LIBRARY.json'), '{ not json');
  const lost = cli(noLibrary, ['plan', '1', '--force']);
  assert.equal(lost.status, 2, lost.stdout + lost.stderr);
  assert.equal(
    lost.stderr,
    'pensmith plan: .paper/LIBRARY.json cannot be read, so a plan\'s sources cannot be checked; nothing was asked or written. ' +
      'Run `pensmith research`, or repair .paper/LIBRARY.json.\n',
  );
  assert.ok(!existsSync(join(noLibrary, '.paper', 'work')) && !existsSync(join(noLibrary, '.paper', 'actions')));
});

test('`plan 1 --force` plans a finished section again through the same action, with force on its record, and the old plan stands until the new one is accepted', async () => {
  const root = await newPaper();
  const old = readFileSync(planOf(root, 1, 'arrays'), 'utf8');
  const r = cli(root, ['plan', '1', '--force']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), rendered(root, 1, 'arrays', SCRIPTED));
  assert.notEqual(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), old);
  const issued = actionLines(root).find((l) => l['event'] === 'issued')!;
  assert.equal(recordOf(root, '01-arrays', String(issued['id']))['force'], true);

  // A plan that is refused leaves the finished one exactly as it was.
  const kept = await newPaper();
  const before = readFileSync(planOf(kept, 1, 'arrays'), 'utf8');
  const refused = cli(kept, ['plan', '1', '--force'], { PENSMITH_TEST_PLANS: JSON.stringify([GHOST]) });
  assert.equal(refused.status, 2, refused.stdout + refused.stderr);
  assert.equal(readFileSync(planOf(kept, 1, 'arrays'), 'utf8'), before);
});

test('under PENSMITH_NO_LLM `plan 1` writes the flagged placeholder with no action issued, and with a model the router plans that section again', async () => {
  const root = await unplanned();
  const r = cli(root, ['plan', '1'], { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^pensmith plan: wrote placeholder PLAN\.md to .*01-arrays[\\/]PLAN\.md$/m);
  const text = readFileSync(planOf(root, 1, 'arrays'), 'utf8');
  assert.match(text, /^placeholder: true$/m);
  assert.match(text, /PENSMITH_NO_LLM/);
  assert.ok(!existsSync(join(root, '.paper', 'work')) && !existsSync(join(root, '.paper', 'actions')), 'no model ran, so no work was issued');
  assert.deepEqual(actionLines(root), []);

  // With a model the placeholder is no plan: the section is planned again, forced.
  const again = asAgent(next(root, [], {}));
  assert.equal(again.role, 'section-planner');
  assert.equal(recordOf(root, '01-arrays', again.id)['force'], true);
  const r2 = cli(root, ['plan', '1', '--force']);
  assert.equal(r2.status, 0, r2.stdout + r2.stderr);
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), rendered(root, 1, 'arrays', SCRIPTED));
});

// ---- the action stream: the planner ----

test('a section with no plan gives the planner action from `next --json`, and the same action again while it is open, in both tiers', async () => {
  for (const env of [INSIDE, {}]) {
    const root = await unplanned();
    const stub = readFileSync(planOf(root, 1, 'arrays'), 'utf8');
    const first = asAgent(next(root, [], env));
    assert.deepEqual(
      [first.role, first.agent, first.section, first.attempt, first.max_attempts],
      ['section-planner', 'pensmith:worker', { n: 1, folder: '01-arrays' }, 1, 2],
    );
    assert.ok(existsSync(first.brief) && !existsSync(first.output), 'the brief is on disk and there is no answer yet');
    assert.ok(first.inputs.includes('.paper/sections/01-arrays/PLAN.md') && first.inputs.includes('.paper/LIBRARY.json'), first.inputs.join(', '));
    assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), stub, 'asking for a plan changes no file of the section');
    assert.deepEqual(next(root, [], env), first, 'the same action: same id, same paths');

    // Once the answer is written, the next step is to hand it in.
    answer(first, SCRIPTED);
    const handIn = next(root, [], env);
    assert.deepEqual(handIn.type === 'run' ? [handIn.verb, handIn.args] : handIn, ['submit', [first.id]]);
    const r = cli(root, ['submit', first.id], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(printed(r), { accepted: true, claims: 1 });
    // And then the router's next step: the section is drafted.
    const after = asAgent(next(root, [], env));
    assert.deepEqual([after.role, after.section], ['section-drafter', { n: 1, folder: '01-arrays' }]);
  }
});

test('`status` names the open planner action, its section and its attempt, in both tiers, and none once its answer is accepted', async () => {
  const root = await unplanned();
  const action = asAgent(next(root));
  for (const env of [INSIDE, {}]) {
    const r = cli(root, ['status'], env);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /^ {2}open work:\n {4}section-planner for section 1 \(arrays\), attempt 1 of 2$/m, r.stdout);
  }
  answer(action, SCRIPTED);
  assert.equal(cli(root, ['submit', action.id], INSIDE).status, 0);
  for (const env of [INSIDE, {}]) {
    const r = cli(root, ['status'], env);
    assert.doesNotMatch(r.stdout, /open work|section-planner/, r.stdout);
  }
});

test('an open planner action whose work is refused once the paper changed is closed by `next --json`, and the plan the author wrote stands', async () => {
  // The author plans the section by hand while the model is asked to.
  const root = await unplanned();
  const action = asAgent(next(root));
  const mine = rendered(root, 1, 'arrays', { ...SCRIPTED, voice: 'my own voice' });
  writeFileSync(planOf(root, 1, 'arrays'), mine);

  const stop = asStop(next(root));
  assert.deepEqual([stop.reason, stop.code], ['blocked', 'already_planned']);
  assert.doesNotMatch(stop.message, /pensmith|`/, 'names no command');
  assert.ok(stop.user_can.some((c) => c.verb === 'next' && c.args.join(' ') === '--json --replan 1' && c.where === 'here'), JSON.stringify(stop.user_can));
  assert.equal(recordOf(root, '01-arrays', action.id)['status'], 'superseded');
  assert.ok(!existsSync(action.brief), 'its work folder went with it');
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), mine, 'the author\'s plan stands');
  // Then the router's own next step: the section is drafted.
  assert.equal(asAgent(next(root)).role, 'section-drafter');
});

// ---- the targeted request: --replan ----

test('`next --json --replan 2` issues the planner for section 2 with force, names its folder in the trace, and the accepted plan replaces only that section\'s PLAN.md', async () => {
  const root = await newPaper(THREE, ['numpy-braced', 'encode-doi', 'salmonella']);
  const plans = [1, 2, 3].map((n) => readFileSync(planOf(root, n, THREE[n - 1]!.slug), 'utf8'));
  for (const env of [INSIDE, {}]) {
    const action = asAgent(next(root, ['--replan', '2'], env));
    assert.deepEqual([action.role, action.section, action.attempt], ['section-planner', { n: 2, folder: '02-encyclopedia' }, 1]);
    assert.equal(recordOf(root, '02-encyclopedia', action.id)['force'], true, 'issued with force');
    const line = actionLines(root).at(-1)!;
    assert.deepEqual([line['type'], line['id'], line['section']], ['agent', action.id, '02-encyclopedia'], 'the trace names the section\'s folder');
    // The plan stands until a new one is accepted, and asking again gives the same action.
    assert.equal(readFileSync(planOf(root, 2, 'encyclopedia'), 'utf8'), plans[1]);
    assert.deepEqual(next(root, ['--replan', '2'], env), action);
  }

  const action = asAgent(next(root, ['--replan', '2']));
  const fresh = { assigned_sources: ['encode-doi'], claims: [{ claim: 'What the encyclopedia records.', sources: ['encode-doi'] }], brief: PLAN_BRIEF, voice: 'plain and exact' };
  answer(action, fresh);
  const r = cli(root, ['submit', action.id], INSIDE);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(printed(r), { accepted: true, claims: 1 });
  assert.equal(readFileSync(planOf(root, 2, 'encyclopedia'), 'utf8'), rendered(root, 2, 'encyclopedia', fresh));
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), plans[0], 'section 1 is as it was');
  assert.equal(readFileSync(planOf(root, 3, 'genomes'), 'utf8'), plans[2], 'and so is section 3');
});

test('`--replan` of a plan the author broke is issued, and of a library that cannot be read is a stop with no step to run', async () => {
  const broken = await newPaper();
  writeFileSync(planOf(broken, 1, 'arrays'), '---\nstatus: *oops\n---\nbody text\n');
  const action = asAgent(next(broken, ['--replan', '1']));
  assert.equal(action.role, 'section-planner');
  answer(action, SCRIPTED);
  assert.equal(cli(broken, ['submit', action.id], INSIDE).status, 0);
  assert.equal(readFileSync(planOf(broken, 1, 'arrays'), 'utf8'), rendered(broken, 1, 'arrays', SCRIPTED));

  const lost = await unplanned();
  writeFileSync(join(lost, '.paper', 'LIBRARY.json'), '{ not json');
  const stop = asStop(next(lost, ['--replan', '1']));
  assert.deepEqual([stop.reason, stop.code], ['needs_user', 'library_unreadable']);
  assert.doesNotMatch(stop.message, /pensmith|`|LIBRARY\.json/, 'names no command and no file');
  assert.ok(!existsSync(join(lost, '.paper', 'work')) && !existsSync(join(lost, '.paper', 'actions')), 'nothing was issued');
});

test('`--replan` with a number the outline does not have gives a stop that names no terminal step, and nothing is issued', async () => {
  const root = await newPaper();
  const missing = asStop(next(root, ['--replan', '9']));
  assert.equal(missing.code, 'section_not_in_outline');
  assert.ok(missing.user_can.every((c) => c.where === 'here'), JSON.stringify(missing.user_can));
  assert.doesNotMatch(missing.message, /pensmith|`/);
  assert.equal(actionLines(root).at(-1)!['section'], null, 'a section the outline lacks has no folder to name');
  assert.ok(!existsSync(join(root, '.paper', 'work')) && !existsSync(join(root, '.paper', 'actions')), 'nothing was issued');
});

test('`--replan` while the drafter is working: whichever answer is handed in second is refused as no longer current, its work is put back, and the section is never left `writing`', async () => {
  const draft = { draft: 'Array programming underlies scientific Python [@numpy-braced].', gaps: [] };
  const fresh = { ...SCRIPTED, voice: 'a new voice' };
  /** A planned section, a drafter asked to write it, and a planner asked to plan it again. Both have written their answers. */
  const twoAtOnce = async (): Promise<{ root: string; drafter: AgentAction; planner: AgentAction }> => {
    const root = await newPaper();
    const drafter = asAgent(next(root));
    assert.equal(drafter.role, 'section-drafter');
    assert.equal(statusOf(root, 1, 'arrays'), 'writing', 'the drafter marks the section it works on');
    const planner = asAgent(next(root, ['--replan', '1']));
    assert.equal(planner.role, 'section-planner');
    answer(drafter, draft);
    answer(planner, fresh);
    return { root, drafter, planner };
  };
  const refused = (root: string, id: string): void => {
    const r = cli(root, ['submit', id], INSIDE);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /no longer current/);
    assert.equal(r.stdout, '', 'nothing is printed as an answer');
    assert.equal(recordOf(root, '01-arrays', id)['status'], 'superseded');
  };

  // The new plan is accepted first: the draft was written for the old one and is not used.
  const planFirst = await twoAtOnce();
  assert.deepEqual(printed(cli(planFirst.root, ['submit', planFirst.planner.id], INSIDE)), { accepted: true, claims: 1 });
  assert.equal(readFileSync(planOf(planFirst.root, 1, 'arrays'), 'utf8'), rendered(planFirst.root, 1, 'arrays', fresh));
  refused(planFirst.root, planFirst.drafter.id);
  assert.equal(statusOf(planFirst.root, 1, 'arrays'), 'planned');
  assert.ok(!existsSync(join(sectionDir(planFirst.root, 1, 'arrays'), 'DRAFT.md')), 'no draft was written');
  assert.equal(readFileSync(planOf(planFirst.root, 1, 'arrays'), 'utf8'), rendered(planFirst.root, 1, 'arrays', fresh), 'and the new plan stands');

  // The draft is accepted first: the plan was made before the section was drafted, and is not used.
  const draftFirst = await twoAtOnce();
  assert.deepEqual(printed(cli(draftFirst.root, ['submit', draftFirst.drafter.id], INSIDE)), { accepted: true, gaps: 0 });
  assert.equal(statusOf(draftFirst.root, 1, 'arrays'), 'written');
  const written = readFileSync(join(sectionDir(draftFirst.root, 1, 'arrays'), 'DRAFT.md'), 'utf8');
  refused(draftFirst.root, draftFirst.planner.id);
  assert.equal(statusOf(draftFirst.root, 1, 'arrays'), 'written');
  assert.equal(readFileSync(join(sectionDir(draftFirst.root, 1, 'arrays'), 'DRAFT.md'), 'utf8'), written, 'the draft stands');
});

test('a section whose folder name is too long for a record\'s file name is planned and drafted like any other in a terminal, and inside Claude Code its table is put to the user first: the id is short, the records stay under the folder, and `submit` finds the work', async () => {
  // A hand-written outline holds whatever slug was typed; the engine makes none over 64 characters. Two sections
  // whose names run alike for most of their length are asked for, so that one's work is never taken for the other's.
  const stem = `a-section-named-by-hand-${'and-given-a-very-long-name-'.repeat(8)}`;
  const [one, two] = [`${stem}one`, `${stem}two`];
  const folders = [`01-${one}`, `02-${two}`];
  assert.ok(folders.every((f) => f.length > 220 && f.length < 255), `folder names that fit, with ids that would not: ${folders.map((f) => f.length).join(', ')}`);
  const longPaper = async (): Promise<string> => {
    const root = started({
      'RESEARCH.md': '# Research\n',
      'OUTLINE.md': `${OUTLINE_HEAD}| 1 | ${one} | Array Computing | | 300 | numpy-braced |\n| 2 | ${two} | More Arrays | | 300 | numpy-braced |\n`,
    });
    await updateLibrary(root, (lib, at) => importBibliography(lib, corpusEntries(['numpy-braced']), at, 'refs.bib'));
    return root;
  };
  const dirOf = (root: string, n: 1 | 2): string => join(root, '.paper', 'sections', folders[n - 1]!);
  const shortId = (id: string): void => assert.ok(id.length < 100 && !id.includes('named-by-hand'), `a short id that does not hold the slug: ${id}`);

  // Inside Claude Code a table with a slug that long is the user's own and cannot be taken in as the outline, so
  // that is put to them and nothing is planned from it. A terminal takes the table as it stands, and the stream
  // there hands out the planner, the worker's answer is handed in, and then the drafter's.
  const root = await longPaper();
  assert.equal(asStop(next(root)).code, 'outline_table_unusable');
  assert.ok(!existsSync(join(root, '.paper', 'sections', folders[0]!)), 'nothing was planned');
  const planner = asAgent(next(root, [], TERMINAL));
  assert.deepEqual([planner.role, planner.section], ['section-planner', { n: 1, folder: folders[0] }]);
  shortId(planner.id);
  assert.deepEqual(next(root, [], TERMINAL), planner, 'asked again, the same action');
  assert.equal(recordOf(root, folders[0]!, planner.id)['id'], planner.id, 'its record is in the section\'s own folder of records');
  // The second section's planner, while the first is open.
  const second = asAgent(next(root, ['--replan', '2'], TERMINAL));
  assert.deepEqual([second.role, second.section], ['section-planner', { n: 2, folder: folders[1] }]);
  shortId(second.id);
  assert.notEqual(second.id, planner.id);
  const open = cli(root, ['status']);
  assert.equal(open.status, 0, open.stdout + open.stderr);
  assert.match(open.stdout, /^ {2}open work:\n {4}section-planner for section 1, attempt 1 of 2\n {4}section-planner for section 2, attempt 1 of 2$/m, open.stdout);

  answer(planner, SCRIPTED);
  const handIn = next(root, [], TERMINAL);
  assert.deepEqual(handIn.type === 'run' ? [handIn.verb, handIn.args] : handIn, ['submit', [planner.id]]);
  assert.deepEqual(printed(cli(root, ['submit', planner.id])), { accepted: true, claims: 1 });
  assert.equal(readFileSync(join(dirOf(root, 1), 'PLAN.md'), 'utf8'), rendered(root, 1, one, SCRIPTED));
  answer(second, SCRIPTED);
  assert.deepEqual(printed(cli(root, ['submit', second.id])), { accepted: true, claims: 1 });
  assert.equal(readFileSync(join(dirOf(root, 2), 'PLAN.md'), 'utf8'), rendered(root, 2, two, SCRIPTED), 'each answer went to its own section');

  const drafter = asAgent(next(root, [], TERMINAL));
  assert.deepEqual([drafter.role, drafter.section], ['section-drafter', { n: 1, folder: folders[0] }]);
  shortId(drafter.id);
  assert.equal(recordOf(root, folders[0]!, drafter.id)['id'], drafter.id);
  answer(drafter, { draft: 'Array programming underlies scientific Python [@numpy-braced].', gaps: [] });
  assert.deepEqual(printed(cli(root, ['submit', drafter.id])), { accepted: true, gaps: 0 });
  assert.equal(readFileSync(join(dirOf(root, 1), 'DRAFT.md'), 'utf8'), 'Array programming underlies scientific Python [@numpy-braced].\n');
  assert.deepEqual(actionLines(root).map((l) => [l['event'], l['type'], l['role'] ?? null, l['section']]), [
    ['issued', 'stop', null, null], // inside Claude Code, the table that cannot be taken in
    ['issued', 'agent', 'section-planner', folders[0]],
    ['issued', 'agent', 'section-planner', folders[0]], // asked again
    ['issued', 'agent', 'section-planner', folders[1]],
    ['issued', 'run', null, folders[0]], // hand it in
    ['accepted', 'agent', 'section-planner', folders[0]],
    ['accepted', 'agent', 'section-planner', folders[1]],
    ['issued', 'agent', 'section-drafter', folders[0]],
    ['accepted', 'agent', 'section-drafter', folders[0]],
  ]);

  // In a terminal: `plan 1` goes through the same issue and submit.
  const terminal = await longPaper();
  const r = cli(terminal, ['plan', '1']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^pensmith plan: wrote PLAN\.md to /m);
  assert.equal(readFileSync(join(dirOf(terminal, 1), 'PLAN.md'), 'utf8'), rendered(terminal, 1, one, SCRIPTED));
  assert.deepEqual(actionLines(terminal).map((l) => [l['event'], l['tier'], l['section']]), [['issued', 2, folders[0]], ['accepted', 2, folders[0]]]);
});

// ---- a planner action that failed ----

/** Refuse the planner's answer at both of its attempts, from Claude Code, and return the action. */
function failPlanner(root: string): AgentAction {
  const action = asAgent(next(root));
  answer(action, GHOST);
  assert.deepEqual(printed(cli(root, ['submit', action.id], INSIDE)), { accepted: false, problems: 1, next: 'repair' });
  answer(asAgent(next(root)), GHOST);
  const last = cli(root, ['submit', action.id], INSIDE);
  assert.equal(last.status, 1, last.stdout + last.stderr);
  return action;
}

test('a planner action that used up its attempts gives `stop` `failed` until `--retry`, in both tiers, and a new action starts from attempt 1', async () => {
  const root = await unplanned();
  const stub = readFileSync(planOf(root, 1, 'arrays'), 'utf8');
  const action = failPlanner(root);
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), stub, 'nothing was saved');

  for (const env of [INSIDE, {}, INSIDE]) {
    const stop = asStop(next(root, [], env));
    assert.deepEqual([stop.reason, stop.code], ['failed', 'action_failed']);
    assert.match(stop.message, /^Planning section 1 \(arrays\) failed: every answer the model gave was refused, and nothing was saved\./);
    assert.doesNotMatch(stop.message, /pensmith|`/, 'names no command');
    assert.ok(stop.user_can.some((c) => c.verb === 'next' && c.where === 'here' && c.args.join(' ') === '--json --retry'), JSON.stringify(stop.user_can));
  }
  // A dry run says the same, in the stop's own words: the router's reason (a section not planned yet) is not why nothing runs.
  const dry = cli(root, ['--dry-run'], {});
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /^pensmith --dry-run: nothing to run\. Planning section 1 \(arrays\) failed: every answer the model gave was refused/, dry.stdout);

  // Asked to try again: a new action, from attempt 1, handed out again while it is open.
  const retried = asAgent(next(root, ['--retry']));
  assert.notEqual(retried.id, action.id);
  assert.deepEqual([retried.role, retried.section, retried.attempt], ['section-planner', { n: 1, folder: '01-arrays' }, 1]);
  assert.deepEqual(next(root), retried);
});

test('`--retry` asks again for the step the router is on, not for whichever action failed last', async () => {
  // Section 1 is not planned, and its planner failed. Later, section 2's drafter was asked for again and failed too.
  const root = await newPaper([{ ...THREE[0]!, assigned: null }, THREE[1]!], ['numpy-braced', 'encode-doi']);
  failPlanner(root);
  const redo = asAgent(next(root, ['--redo', '2']));
  const bad = { draft: 'Nothing here cites a source.', gaps: [] };
  answer(redo, bad);
  assert.equal(cli(root, ['submit', redo.id], INSIDE).status, 0);
  answer(asAgent(next(root, ['--redo', '2'])), bad);
  assert.equal(cli(root, ['submit', redo.id], INSIDE).status, 1);

  const retried = asAgent(next(root, ['--retry']));
  assert.deepEqual([retried.role, retried.section], ['section-planner', { n: 1, folder: '01-arrays' }]);
  assert.equal(statusOf(root, 1, 'arrays'), 'stub');
});

// ---- where the plan is written ----

test('issuing the planner changes only the section\'s work and action folders, the paper\'s logs, and .gitignore once: no PLAN.md, no other section', async () => {
  const root = await unplanned(THREE, ['numpy-braced', 'encode-doi', 'salmonella']);
  const dir = (n: number): string => sectionDir(root, n, THREE[n - 1]!.slug);
  const before = THREE.map((_, i) => readdirSync(dir(i + 1)).sort());
  const plan = readFileSync(planOf(root, 1, 'arrays'), 'utf8');
  const action = asAgent(next(root));
  assert.equal(readFileSync(planOf(root, 1, 'arrays'), 'utf8'), plan);
  assert.deepEqual(THREE.map((_, i) => readdirSync(dir(i + 1)).sort()), before, 'no file of any section was added or removed');
  assert.match(action.brief, /\.paper[\\/]work[\\/]sections[\\/]01-arrays[\\/][0-9a-f]{32}[\\/]BRIEF\.md$/);
});
