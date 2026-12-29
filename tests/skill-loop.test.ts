// tests/skill-loop.test.ts — the skill's loop, held to the engine it runs.
//
// The skill (plugin/skills/pensmith/SKILL.md) follows `pensmith next --json`:
// it does what each action says and then runs `pensmith` with the words of the
// action's `then`. The simulator that plays the skill in tests
// (tests/lib/tier1-sim.ts) runs the same words, and this file holds that the
// text tells Claude to, so every journey test that plays the skill is a test
// of what the text says.
//
// What the skill does when the loop does not move on is played here too:
// an action whose command is refused twice running is told to the user and not
// tried a third time, and a question the stream asks again right after it was
// answered ends the turn. The wording of the skill (that each type has its
// section, that no key is asked for) is checked in tests/docs.test.ts, and the
// one spelling of its command, and the verbs it names, in
// tests/plugin-package.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionSchema, type PrintedAction } from '../bin/lib/actions/types.js';
import { claudeCodeClis } from './lib/cli-env.js';
import { draftAnswer, requestOf } from './lib/draft-script.js';
import { asAgent, nextAction } from './lib/next-action.js';
import { TABLE_MD } from './lib/paper-stages.js';
import { newPaper, researchedPaper, sectionDir, statusOf } from './lib/planned-paper.js';
import { actionTable, gateAnswerText, LABEL_HEADING, readGates, readSkill, section, shellSplit, skillCommands, throughTheShell } from './lib/skill.js';
import { followUp, NO_ANSWER, playTier1, stepName } from './lib/tier1-sim.js';
import { flaggedPaper, swapAnswer } from './lib/repair-script.js';
import { printed } from './lib/worker-answer.js';

const noModel = (): never => {
  throw new Error('no model step is expected here');
};

test('SKILL.md gives the engine\'s Bash calls the longest timeout: a step that asks the registries outlasts the default two minutes', () => {
  assert.match(section(readSkill().body, 'Engine command'), /`timeout`[^.]*\b600000\b/);
});

test('SKILL.md has a row for each type of action, runs the words of its `then` as they are, and spells no command with a label', () => {
  const { body } = readSkill();
  const types = ActionSchema.options.map((o) => o.shape.type.value);
  assert.ok(types.length >= 6, `the stream's types of action: ${types.join(', ')}`);
  assert.deepEqual(Object.keys(actionTable()).sort(), [...types].sort(), 'a row for each type of action the stream hands out, and for no other');
  const loop = section(body, 'The loop').replace(/\s+/g, ' ');
  assert.match(loop, /run `pensmith` with the words of the action's `then`, copied exactly: no quotes (a)?round them, nothing added/, 'the words are copied, not composed');
  assert.match(loop, /A `--yolo` the user typed after `\/pensmith` is known to pensmith already: add it to no command, not even the first `next --json`\./, 'the typed flag is not typed again');
  // No command in the skill carries the option the user chose: where one is needed, the action's `then` keeps its place.
  assert.deepEqual(skillCommands().filter((c) => /^gate answer \S+ \S/.test(c)), []);
  assert.doesNotMatch(body, /<label>|Keep recommended/);
  assert.match(section(readGates(), LABEL_HEADING).replace(/\s+/g, ' '), /^## [^`]*Only where `capture` is `model_attested`/, 'and the label is for that capture only');
});

test('SKILL.md tells Claude to write out the material of a question before the dialog opens: the user does not see what a tool returns', () => {
  const loop = section(readSkill().body, 'The loop').replace(/\s+/g, ' ');
  const gate = loop.slice(loop.indexOf('### For a `gate` action'), loop.indexOf('### For an `ack` action'));
  assert.match(gate, /The user does not see what a tool returns/);
  assert.match(gate, /write the whole text of each file in a message of your own, word for word, before you open the dialog/);
  assert.ok(gate.indexOf('before you open the dialog') < gate.indexOf('ask with AskUserQuestion'), 'and says it before it says to ask');
});

test('SKILL.md names what the user types when a session cannot ask a question: `/pensmith` does nothing in a terminal', () => {
  const loop = section(readSkill().body, 'The loop').replace(/\s+/g, ' ');
  const gate = loop.slice(loop.indexOf('### For a `gate` action'), loop.indexOf('### For an `ack` action'));
  const noDialog = gate.slice(gate.indexOf('2. If this session has no AskUserQuestion tool'), gate.indexOf('3. Otherwise ask with AskUserQuestion'));
  assert.match(noDialog, /they type `\/pensmith` in an interactive Claude Code session in this folder, or run `pensmith` \(no slash\) in a terminal that Claude Code did not start\. End the turn\./);
  const denied = gate.slice(gate.indexOf('3. Otherwise ask with AskUserQuestion'), gate.indexOf('4. Run the words of `then`'));
  assert.match(denied, /answer it by running `pensmith` \(no slash\) in a terminal that Claude Code did not start, and end the turn/);
});

test('SKILL.md says where the user\'s answer goes in a `then` that keeps a place for it, and nothing else of a `then` is changed', () => {
  const loop = section(readSkill().body, 'The loop').replace(/\s+/g, ' ');
  const intro = loop.slice(0, loop.indexOf('| Action |'));
  assert.match(intro, /copied exactly: no quotes round them, nothing added and nothing changed but a `gate`'s `'THEIR ANSWER'`\./, 'every `then` is copied, but for the one place');
  const gate = loop.slice(loop.indexOf('### For a `gate` action'), loop.indexOf('### For an `ack` action'));
  const step = gate.slice(gate.indexOf('4. Run the words of `then`'), gate.indexOf('5. If the command exited 2'));
  assert.match(step, /a `then` that ends in `'THEIR ANSWER'` \(the action's `capture` is `model_attested`: no `hook` recorded it\)/);
  assert.match(step, /put the option they chose there, inside the single quotes, as its label words it\. Claude Code then asks the user to allow the command\./);
  // A session whose Read of the reference file is refused must still run the right command at the first try.
  assert.doesNotMatch(gate.slice(0, gate.indexOf('5. If the command exited 2')), /gates\.md/);
});

test('the words run after an action are its `then`, and the option the user chose stands in its place there only where the session\'s word is all there is to go on', () => {
  const gate = (capture: 'hook' | 'model_attested' | 'command_line'): PrintedAction => ({
    type: 'gate', then: capture === 'model_attested' ? "gate answer gate-1 'THEIR ANSWER'" : 'gate answer gate-1', id: 'outline', ref: 'gate-1', ask: { question: 'Approve it?', header: 'Outline', options: [{ label: 'Approve', description: '' }, { label: 'Revise', description: '' }], multiSelect: false },
    show: [], capture, yolo: 'never',
  });
  assert.deepEqual(followUp(gate('model_attested'), 'Revise'), ['gate', 'answer', 'gate-1', 'Revise']);
  assert.deepEqual(followUp(gate('hook'), 'Revise'), ['gate', 'answer', 'gate-1'], 'a question the dialog answers is finished with no option');
  assert.deepEqual(followUp({ type: 'run', then: 'verify 1', verb: 'verify', args: ['1'], why: 'x' }), ['verify', '1']);
  assert.equal(followUp({ type: 'stop', reason: 'done', code: 'done', message: 'x', report: null, user_can: [] }), null);
});

test('the command line the skill writes to answer a question keeps the option the user chose as one argument, whatever it holds', () => {
  const ref = 'outline-a1ebe941afa5';
  // The labels the engine's questions offer have spaces ("Keep recommended", "Scope 1"), and the user's own words may hold anything a shell reads.
  for (const label of ['Keep recommended', 'Scope 2', 'Not yet', "Don't keep", 'say "no" $HOME `id` ; echo *', '']) {
    const line = gateAnswerText(ref, label);
    assert.ok(line.startsWith('pensmith gate answer '), line);
    assert.deepEqual(shellSplit(line.slice('pensmith '.length)), ['gate', 'answer', ref, label], `the line as the skill writes it: ${line}`);
  }
  // The simulator runs every answer it plays as that line split by a shell, and an answer that is not one is as it was.
  assert.deepEqual(throughTheShell(['gate', 'answer', ref, "Don't keep"]), ['gate', 'answer', ref, "Don't keep"]);
  assert.deepEqual(throughTheShell(['gate', 'answer', ref]), ['gate', 'answer', ref]);
  assert.deepEqual(throughTheShell(['verify', '1']), ['verify', '1']);
  // Written without the quotes a label of two words is two arguments, and the command takes the first word only: the failure the quotes are for.
  assert.deepEqual(shellSplit(`gate answer ${ref} Keep recommended`), ['gate', 'answer', ref, 'Keep', 'recommended']);
});

test('a submit the engine refuses twice running for one action ends the loop: the agent is not started a third time', async () => {
  const root = await newPaper();
  const played = playTier1(root, { model: () => NO_ANSWER, maxSteps: 8 });
  assert.equal(played.end, 'stuck');
  const agents = played.steps.filter((s) => s.action.type === 'agent');
  assert.equal(agents.length, 2, 'the drafter was started twice and not a third time');
  assert.equal(new Set(agents.map((s) => s.action.type === 'agent' && s.action.id)).size, 1, 'both were the one action, handed out again after the first refusal');
  for (const s of agents) {
    assert.ok('submit' in s);
    assert.equal(s.submit.status, 2, `submit refuses a worker that left no answer file: ${s.submit.stdout}${s.submit.stderr}`);
    assert.match(s.submit.stderr.trim(), /\S/, 'and says in one sentence what it found, which the skill passes on');
  }
  assert.equal(played.calls.filter((c) => c.args[0] === 'submit').length, 2);
  assert.ok(!existsSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md')), 'a refused answer writes no draft');
});

test('a `run submit` the engine refuses twice running ends the loop too: an answer file that is there but is not text is not handed in a third time', async () => {
  const root = await newPaper();
  // The worker saves a file, so the stream stops handing out the agent and hands out `run submit <id>`; the file is not valid UTF-8, which `submit` refuses without judging it (and without using up an attempt).
  const played = playTier1(root, { model: (_prompt, action) => (writeFileSync(action.output, Buffer.from([0xff, 0xfe, 0xfd])), NO_ANSWER), maxSteps: 8 });
  assert.equal(played.end, 'stuck');
  assert.deepEqual(played.steps.map(stepName), ['agent', 'run submit', 'run submit'], 'the agent once, and then the engine\'s own `run submit` twice: no third time');
  for (const s of played.steps) {
    const streams = 'submit' in s ? s.submit : 'cli' in s ? s.cli : null;
    assert.equal(streams?.status, 2, `an answer file that is not text is refused and judged by no one: ${streams?.stdout}${streams?.stderr}`);
  }
  assert.ok(!existsSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md')), 'and no draft is written');
});

test('an answer refused with no attempt left exits 1 with a line of JSON, and the next action is the stop the skill goes on to: it is not the unexpected error of an exit 1', async () => {
  const root = await newPaper();
  // A draft the engine cannot take (an empty one), twice: the second refusal is the last attempt.
  const played = playTier1(root, { model: () => ({ draft: '', gaps: [] }), maxSteps: 8 });
  assert.equal(played.end, 'stop', 'the skill asks for the next action after the final refusal, and that is a stop');
  const agents = played.steps.filter((s) => s.action.type === 'agent');
  assert.equal(agents.length, 2, 'the drafter was started for the first attempt and the second');
  const [first, last] = agents.map((s) => ('submit' in s ? s.submit : null));
  assert.equal(first?.status, 0, `the first refusal issues a second attempt and is no failure: ${first?.stdout}${first?.stderr}`);
  assert.equal(printed(first!)['next'], 'repair');
  assert.equal(last?.status, 1, `the last refusal exits 1: ${last?.stdout}${last?.stderr}`);
  const line = printed(last!);
  assert.equal(line['accepted'], false);
  assert.equal(line['next'], 'stop', 'and says on stdout that the stream goes on to a stop, which is what tells it from an unexpected error (that one prints nothing on stdout)');
  assert.equal(typeof line['report'], 'string', 'with the path of the record the skill tells the user');
  assert.match(line['report'] as string, /\S/, 'and the path is not empty');
  const stop = played.steps.at(-1)!.action;
  assert.equal(stop.type, 'stop', 'the next action is the stop');
  assert.ok(stop.type === 'stop' && stop.user_can.length > 0, 'and it carries what the user can ask for, which the skill offers');
});

test('one refusal is tried again: the drafter is started once more and its answer taken', async () => {
  const root = await newPaper();
  let asked = 0;
  const played = playTier1(root, {
    model: (prompt) => (asked++ === 0 ? NO_ANSWER : draftAnswer(requestOf(prompt), 0)),
    until: (r) => statusOf(r, 1, 'arrays') === 'verified',
  });
  assert.equal(played.end, 'until');
  const [first, second] = played.steps;
  assert.ok(first && 'submit' in first && first.submit.status === 2, 'the first submit was refused');
  assert.ok(second && 'submit' in second && second.submit.status === 0, 'the second was taken');
  assert.equal(first.action.type === 'agent' && second.action.type === 'agent' && first.action.id === second.action.id, true, 'for the same action');
});

test('a flagged citation is repaired inside Claude Code: the worker proposes, the user approves, and verify is the next step', () => {
  const root = flaggedPaper();
  const draft = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  const played = playTier1(root, {
    model: () => swapAnswer('b2021'),
    answer: () => 'Apply',
    until: () => readFileSync(draft, 'utf8').includes('[@b2021]'),
  });
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map(stepName), ['agent', 'gate']);
  assert.equal(asAgent(played.steps[0]!.action).role, 'revise-swap');
  const after = nextAction(claudeCodeClis().source)(root);
  assert.deepEqual(after.type === 'run' && [after.verb, after.args], ['verify', ['1']], JSON.stringify(after));
});

test('"Revise" on a table the user wrote ends the turn: the question is not asked again at once, and a new turn asks it again', async () => {
  const root = await researchedPaper();
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), TABLE_MD);
  const outlineJson = join(root, '.paper', 'OUTLINE.json');

  // The user declines: the engine adopts nothing and hands the table out for a decision again.
  const declined = playTier1(root, { model: noModel, answer: () => 'Revise' });
  assert.equal(declined.end, 'repeated');
  assert.deepEqual(declined.steps.map(stepName), ['run outline', 'gate', 'run outline']);
  const [, asked] = declined.steps;
  assert.ok(asked && 'answered' in asked);
  assert.equal(asked.answered.status, 2, `"Revise" on a table is refused: ${asked.answered.stdout}${asked.answered.stderr}`);
  assert.ok(!existsSync(outlineJson), 'the table is not taken in');
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), TABLE_MD, 'and the user\'s file is as it was');

  // The user's next message starts the loop again: the decision is still open, so it is put to them again, and this time they approve.
  const approved = playTier1(root, { model: noModel, until: () => existsSync(outlineJson) });
  assert.equal(approved.end, 'until');
  assert.deepEqual(approved.steps.map(stepName), ['gate']);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), TABLE_MD, 'approving takes the user\'s own table in as it is');
});

test('the options pensmith new takes as flags are given by the user in a terminal, with no key, and the paper they start is the one /pensmith goes on with', () => {
  // The skill never runs `new` and cannot write config.toml (the guard refuses a write under .paper/), so a user who wants
  // redaction, a goal, a thesis or style samples starts the paper in a terminal and then types /pensmith.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-new-options-'));
  writeFileSync(join(root, 'assignment.txt'), 'Write a 1500-word essay on the visible lattice points. Questions to jane.doe@example.edu.\n');
  const terminal = claudeCodeClis({ CLAUDECODE: undefined, ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: undefined });
  const answers = JSON.stringify({
    topic: 'visible lattice points', discipline: 'mathematics', length_words: 1500, citation_style: 'apa', audience: 'a course', counterargument: 'no',
  });
  const started = terminal.source(root, ['new', '--pii-redact', '--goal', 'learning', '--answers', answers]);
  assert.equal(started.status, 0, `${started.stdout}${started.stderr}`);
  const config = readFileSync(join(root, '.paper', 'config.toml'), 'utf8');
  assert.match(config, /^pii_redaction\s*=\s*true$/m, config);
  assert.match(config, /^goal\s*=\s*"learning"$/m, config);
  assert.ok(existsSync(join(root, '.paper', 'INTAKE.raw.local')), 'the unredacted assignment is kept apart, where git does not take it');

  // Inside Claude Code the stream goes on from that paper: its intake is done, so the next step is research.
  const inside = claudeCodeClis();
  assert.equal(asAgent(nextAction(inside.bundle)(root)).role, 'topic-disambiguator');
});
