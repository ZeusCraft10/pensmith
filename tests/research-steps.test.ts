// tests/research-steps.test.ts — research is steps, each of which leaves a file the next one reads.
//
// Research proposes the search scopes (a model's work), asks which to search
// when there are several, searches the registries (no model), has the found
// candidates judged (a model's work), and asks which to keep. Each step keeps
// what it made under `.paper/research/` (SCOPES.json, CANDIDATES.json with
// the ids c1..cN, EVALUATION.json), so a paper that stops between two steps
// goes on from there, in a terminal or in Claude Code, and the evaluator's
// answer is checked against the candidates on disk, not against what some
// run held in memory.
//
// Every test runs the real CLI in a temporary paper, on recorded registry
// answers. A terminal's model is the scripted one in
// tests/lib/research-steps-generator.ts; inside Claude Code no model is
// called, and the test writes the answer a worker would write.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readApprovals } from '../bin/lib/approvals.js';
import type { Action } from '../bin/lib/actions/types.js';
import { writeScopes } from '../bin/lib/research-store.js';
import { fileSha256 } from '../bin/lib/verify/verification-record.js';
import { INSIDE_CLAUDE_CODE, scriptedCli, type Cli, type CliStreams } from './lib/cli-env.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { actionLines } from './lib/files.js';
import { answer, asAgent, asGate, asStop, callsFile, nextAction } from './lib/next-action.js';
import { started } from './lib/paper-stages.js';
import { RECORDED_QUERY } from './lib/research-script.js';
import { modelCalls } from './lib/scripted-model.js';

const GENERATOR = fileURLToPath(new URL('./lib/research-steps-generator.ts', import.meta.url));

const INTAKE = `# Intake\n\nTopic: ${RECORDED_QUERY}\nDiscipline: other\n`;

/** A started paper with an intake and no research (`files` are written into .paper/). */
const paper = (files: Record<string, string> = {}): string => started({ 'INTAKE.md': INTAKE, ...files });

/** A CLI with the scripted model, and the file it logs every request it was asked for to. */
function bench(env: Record<string, string | undefined> = {}): { run: Cli; next: ReturnType<typeof nextAction>; log: string; calls: () => number } {
  const log = callsFile('research-steps');
  const run = scriptedCli(GENERATOR, { PENSMITH_JOURNEY_LOG: log, PENSMITH_DRY_RUN: undefined, ...env });
  return { run, next: nextAction(run), log, calls: () => modelCalls(log).length };
}

const read = (root: string, ...file: string[]): string => readFileSync(join(root, '.paper', ...file), 'utf8');
const readJson = (root: string, ...file: string[]): Record<string, unknown> => JSON.parse(read(root, ...file)) as Record<string, unknown>;
const exists = (root: string, ...file: string[]): boolean => existsSync(join(root, '.paper', ...file));

/** The files the steps of research keep (SCOPES.json, CANDIDATES.json, EVALUATION.json). */
const keptByTheSteps = (root: string): string[] => (exists(root, 'research') ? readdirSync(join(root, '.paper', 'research')) : []);

/** The agent actions still open for the paper as a whole, by their record's file. */
function openActions(root: string): string[] {
  const dir = join(root, '.paper', 'actions', 'paper');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.json') && (JSON.parse(readFileSync(join(dir, f), 'utf8')) as { status: string }).status === 'open');
}

/** The library as research leaves it: the citekeys it holds, and when research ran. */
function libraryOf(root: string): { keys: string[]; researched_at: unknown } {
  const lib = readJson(root, 'LIBRARY.json') as { entries: Array<{ id: string }>; researched_at?: unknown };
  return { keys: lib.entries.map((e) => e.id), researched_at: lib.researched_at };
}

/** The approvals the paper holds: the gate, the options the answer named, and how it was captured. */
const approvals = (root: string): Array<[string, string[], string]> =>
  (readApprovals(root) as unknown as Array<{ gate: string; options: string[]; captured_by: string }>).map((a) => [a.gate, a.options, a.captured_by]);

/** The decision a terminal run stopped for (exit 3): its JSON line on stdout. */
function decision(r: CliStreams, gate: string): { ref: string; options: string[]; default: unknown } {
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const line = r.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop();
  assert.ok(line, `no decision line on stdout:\n${r.stdout}\n${r.stderr}`);
  const d = JSON.parse(line) as { gate: string; ref: string; options: string[]; default: unknown };
  assert.equal(d.gate, gate, line);
  return d;
}

/** The step the stream hands out as a `run` action, as the skill would run it inside Claude Code. */
function runStep(run: Cli, root: string, action: Action, status = 0): CliStreams {
  assert.equal(action.type, 'run', JSON.stringify(action));
  const { verb, args } = action as Extract<Action, { type: 'run' }>;
  const r = run(root, [verb, ...args], INSIDE_CLAUDE_CODE);
  assert.equal(r.status, status, `${verb} ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  return r;
}

const TWO_SCOPES = { scopes: [{ label: 'recorded works', queries: [RECORDED_QUERY] }, { label: 'another reading', queries: ['another reading nobody recorded'] }] };

/** A paper whose scopes were proposed by a worker and the first chosen, inside Claude Code: the search is next. */
function scoped(b: ReturnType<typeof bench>, root: string, proposal: unknown = TWO_SCOPES, choice = 'Scope 1'): void {
  const action = asAgent(b.next(root));
  assert.equal(action.role, 'topic-disambiguator');
  answer(action, proposal);
  const submitted = b.run(root, ['submit', action.id], INSIDE_CLAUDE_CODE);
  assert.equal(submitted.status, 0, submitted.stdout + submitted.stderr);
  const gate = asGate(b.next(root));
  const chosen = b.run(root, ['gate', 'answer', gate.ref, choice], INSIDE_CLAUDE_CODE);
  assert.equal(chosen.status, 0, chosen.stdout + chosen.stderr);
}

/** A paper whose search found the two recorded works, inside Claude Code: the evaluator is next. */
function searched(b: ReturnType<typeof bench>, root: string): void {
  scoped(b, root);
  runStep(b.run, root, b.next(root));
}

// ---- inside Claude Code: each step is the stream's, and none calls a model ----

test('inside Claude Code research goes from the scopes to the library step by step, and no step calls a model', () => {
  const b = bench();
  const root = paper();

  // The scopes are a model's work, handed out as an action. Accepted, they are kept, and several are put to the user.
  const proposing = asAgent(b.next(root));
  assert.equal(proposing.role, 'topic-disambiguator');
  assert.deepEqual(proposing.inputs, ['.paper/INTAKE.md']);
  answer(proposing, TWO_SCOPES);
  const submitted = b.run(root, ['submit', proposing.id], INSIDE_CLAUDE_CODE);
  assert.deepEqual(JSON.parse(submitted.stdout), { accepted: true, scopes: 2 });
  assert.deepEqual(readJson(root, 'research', 'SCOPES.json')['chosen'], null, 'no scope is chosen for the user');
  const scope = asGate(b.next(root));
  assert.equal(scope.id, 'research-scope');
  assert.equal(scope.capture, 'model_attested');

  // The answer chooses a scope, and nothing more is done by that step: the search is the next one.
  const chosen = b.run(root, ['gate', 'answer', scope.ref, 'Scope 1'], INSIDE_CLAUDE_CODE);
  assert.equal(chosen.status, 0, chosen.stdout + chosen.stderr);
  assert.equal(readJson(root, 'research', 'SCOPES.json')['chosen'], 1);
  assert.equal(exists(root, 'research', 'CANDIDATES.json'), false, 'the answer searched nothing');
  assert.deepEqual(approvals(root), [['research-scope', ['scope 1'], 'model_attested']], 'the choice is recorded before anything is searched');
  const search = b.next(root);
  assert.deepEqual([search.type, (search as { verb?: string }).verb, (search as { args?: string[] }).args], ['run', 'research', []]);

  // The search runs here, asks the registries and no model, writes the candidates under their ids, and stops.
  runStep(b.run, root, search);
  const found = readJson(root, 'research', 'CANDIDATES.json') as { scope: string; searched: string[]; candidates: Array<{ id: string; candidate: { title: string } }> };
  assert.deepEqual([found.scope, found.searched], ['recorded works', [RECORDED_QUERY]]);
  assert.deepEqual(found.candidates.map((c) => c.id), ['c1', 'c2']);
  assert.equal(exists(root, 'LIBRARY.json'), false, 'nothing is kept before the user has chosen');
  const asked = egressLines(egressLogOf(root));
  assert.ok(asked.some((l) => l.purpose === 'registry'), 'the registries were asked');
  assert.ok(asked.every((l) => l.purpose !== 'model' && l.host !== 'api.anthropic.com'), JSON.stringify(asked));

  // Judging them is the next work, from the file on disk.
  const judging = asAgent(b.next(root));
  assert.equal(judging.role, 'source-evaluator');
  assert.ok(judging.inputs.includes('.paper/research/CANDIDATES.json'), judging.inputs.join(', '));
  answer(judging, { verdicts: [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c2', keep: false, reason: 'retracted' }] });
  const judged = b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  assert.equal(judged.status, 0, judged.stdout + judged.stderr);
  assert.deepEqual(readJson(root, 'research', 'EVALUATION.json'), { $schemaVersion: 1, candidates_sha256: (readJson(root, 'research', 'EVALUATION.json') as { candidates_sha256: string }).candidates_sha256, outcome: 'kept', kept: ['c1'] });
  assert.equal(exists(root, 'LIBRARY.json'), false, 'the evaluator keeps nothing in the library');

  // The sources it kept are put to the user; the answer applies them to the library, and research is done.
  const sources = asGate(b.next(root));
  assert.equal(sources.id, 'research-candidates');
  assert.match(sources.ask.options[0]!.description, /Recommended: wu2017/);
  const kept = b.run(root, ['gate', 'answer', sources.ref, 'Keep recommended'], INSIDE_CLAUDE_CODE);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  const library = libraryOf(root);
  assert.deepEqual(library.keys, ['wu2017']);
  assert.equal(typeof library.researched_at, 'string', 'the run is recorded');
  assert.deepEqual(approvals(root), [['research-scope', ['scope 1'], 'model_attested'], ['research-candidates', ['wu2017'], 'model_attested']]);
  assert.deepEqual(keptByTheSteps(root), [], 'what the steps kept goes with the decision it served');
  assert.equal(asAgent(b.next(root)).role, 'outline-author', 'research is done');
  assert.equal(b.calls(), 0, 'no model was called');
});

// ---- the evaluator's answer is checked against the candidates on disk ----

test('an evaluator answer naming an id the candidates on disk do not hold is refused, and a corrected one is taken', () => {
  const b = bench();
  const root = paper();
  searched(b, root);
  const judging = asAgent(b.next(root));
  assert.equal(judging.role, 'source-evaluator');
  answer(judging, { verdicts: [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c2', keep: false, reason: 'retracted' }, { id: 'c9', keep: true, reason: 'not found' }] });
  const refused = b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  assert.equal(refused.status, 0, refused.stdout + refused.stderr);
  const said = JSON.parse(refused.stdout) as Record<string, unknown>;
  assert.deepEqual([said['accepted'], said['next']], [false, 'repair']);
  assert.equal(exists(root, 'research', 'EVALUATION.json'), false, 'a refused answer keeps nothing');
  assert.equal(exists(root, 'gates', 'research-candidates.json'), false);

  // The repair is handed out with the refusal in its brief, and a verdict for each candidate is taken.
  const again = asAgent(b.next(root));
  assert.equal(again.attempt, 2);
  assert.match(readFileSync(again.brief, 'utf8'), /c9/);
  answer(again, { verdicts: [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c2', keep: true, reason: 'in scope' }] });
  const taken = b.run(root, ['submit', again.id], INSIDE_CLAUDE_CODE);
  assert.equal(taken.status, 0, taken.stdout + taken.stderr);
  assert.deepEqual(readJson(root, 'research', 'EVALUATION.json')['kept'], ['c1', 'c2']);
  assert.equal(asGate(b.next(root)).id, 'research-candidates');
});

test('a verdict missing for a candidate, or given twice, is refused too', () => {
  const b = bench();
  const root = paper();
  searched(b, root);
  for (const [what, verdicts] of [
    ['one candidate is not judged', [{ id: 'c1', keep: true, reason: 'in scope' }]],
    ['one candidate is judged twice', [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c1', keep: false, reason: 'out' }, { id: 'c2', keep: true, reason: 'in scope' }]],
  ] as const) {
    const fresh = paper();
    searched(b, fresh);
    const judging = asAgent(b.next(fresh));
    answer(judging, { verdicts });
    const refused = JSON.parse(b.run(fresh, ['submit', judging.id], INSIDE_CLAUDE_CODE).stdout) as Record<string, unknown>;
    assert.equal(refused['accepted'], false, what);
    assert.equal(exists(fresh, 'research', 'EVALUATION.json'), false, what);
  }
});

// ---- the sources the evaluator kept are applied to the library, with researched_at ----

test('the answer to the sources applies the list the user chose to the library with researched_at', () => {
  const b = bench();
  const root = paper();
  searched(b, root);
  const judging = asAgent(b.next(root));
  answer(judging, { verdicts: [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c2', keep: true, reason: 'in scope' }] });
  b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  const sources = asGate(b.next(root));
  assert.equal(exists(root, 'LIBRARY.json'), false);
  // The user keeps one of the two the evaluator kept, by its id.
  const kept = b.run(root, ['gate', 'answer', sources.ref, 'roe2019'], INSIDE_CLAUDE_CODE);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.deepEqual(libraryOf(root).keys, ['roe2019']);
  assert.equal(typeof libraryOf(root).researched_at, 'string');
  assert.deepEqual(approvals(root).at(-1), ['research-candidates', ['roe2019'], 'model_attested']);
  assert.equal(b.calls(), 0);
});

test('keeping none of the sources writes an empty library and marks research done, with the choice on record', () => {
  const b = bench();
  const root = paper();
  searched(b, root);
  const judging = asAgent(b.next(root));
  answer(judging, { verdicts: [{ id: 'c1', keep: false, reason: 'off scope' }, { id: 'c2', keep: false, reason: 'off scope' }] });
  b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  const sources = asGate(b.next(root));
  const kept = b.run(root, ['gate', 'answer', sources.ref, 'Keep none'], INSIDE_CLAUDE_CODE);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.deepEqual(libraryOf(root).keys, []);
  assert.equal(typeof libraryOf(root).researched_at, 'string');
  // Keeping none is no approval of a source: the scope's is the one line on record.
  assert.deepEqual(approvals(root), [['research-scope', ['scope 1'], 'model_attested']]);
});

// ---- --yolo goes on from what is kept ----

test('with the scope list and the evaluation kept, a typed --yolo approves what the evaluator kept with no further model call', () => {
  const b = bench();
  const root = paper();
  // A terminal with no one to ask: the model proposes the scopes, and the question is kept.
  const scope = decision(b.run(root, ['research']), 'research-scope');
  assert.equal(b.calls(), 1, 'the scopes were proposed');
  // The answer searches, and the evaluator is asked once: the sources are kept for the user, and the paper is not done.
  const sources = decision(b.run(root, ['gate', 'answer', scope.ref, 'recorded works']), 'research-candidates');
  assert.equal(b.calls(), 2, 'the evaluator was asked');
  assert.deepEqual(sources.default, ['wu2017', 'roe2019']);
  assert.equal(exists(root, 'LIBRARY.json'), false);

  // --yolo, typed here, approves the kept lists as they stand. It starts nothing afresh, so no model is asked.
  const yolo = b.run(root, ['research', '--yolo']);
  assert.equal(yolo.status, 0, yolo.stdout + yolo.stderr);
  assert.equal(b.calls(), 2, 'no further model call');
  assert.deepEqual(libraryOf(root).keys.sort(), ['roe2019', 'wu2017']);
  assert.equal(typeof libraryOf(root).researched_at, 'string');
  assert.deepEqual(approvals(root).map(([gate, options]) => [gate, options]), [['research-scope', ['scope 1']], ['research-candidates', ['wu2017', 'roe2019']]]);
  assert.deepEqual(approvals(root).map(([, , by]) => by), ['command_line', 'yolo'], 'the scope was answered at the command line, the sources by the --yolo the user typed');
});

test('with the scope list kept and not chosen, a typed --yolo takes the first scope, and asks the evaluator once', () => {
  const b = bench();
  const root = paper();
  decision(b.run(root, ['research']), 'research-scope');
  assert.equal(b.calls(), 1);
  const yolo = b.run(root, ['research', '--yolo']);
  assert.equal(yolo.status, 0, yolo.stdout + yolo.stderr);
  assert.equal(b.calls(), 2, 'the scopes were not proposed again');
  assert.deepEqual(approvals(root).map(([gate, options]) => [gate, options]), [['research-scope', ['scope 1']], ['research-candidates', ['wu2017', 'roe2019']]]);
  assert.equal(typeof libraryOf(root).researched_at, 'string');
});

// ---- an evaluator that fails chooses nothing for the user ----

test('an evaluator action that fails opens the sources decision with nothing kept, and research under --yolo refuses and is not done', () => {
  const b = bench();
  const root = paper();
  searched(b, root);
  // Two answers that cannot be used: the action fails.
  for (const attempt of [1, 2]) {
    const judging = asAgent(b.next(root));
    assert.equal(judging.attempt, attempt);
    answer(judging, { verdicts: [{ id: 'c1', keep: 'yes please', reason: 'in scope' }] });
    const r = b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
    assert.equal(r.status, attempt === 1 ? 0 : 1, r.stdout + r.stderr);
  }
  // The stream does not stop on the failure: the candidates go to the user, with none chosen.
  const sources = asGate(b.next(root));
  assert.equal(sources.id, 'research-candidates');
  assert.doesNotMatch(sources.ask.options[0]!.description, /Recommended: \w/, 'nothing is recommended');
  assert.match(sources.ask.question, /Which of the sources found/);
  assert.equal(exists(root, 'LIBRARY.json'), false);

  // A --yolo the user types keeps what the evaluator kept, which is nothing: it refuses, and research is not done.
  const yolo = b.run(root, ['research', '--yolo']);
  assert.equal(yolo.status, 2, yolo.stdout + yolo.stderr);
  assert.match(yolo.stderr, /source evaluator/);
  assert.match(yolo.stderr, /nothing was added/);
  assert.equal(exists(root, 'LIBRARY.json'), false, 'nothing was added to the library');
  assert.equal(approvals(root).length, 1, 'only the scope choice is on record');
  assert.equal(b.calls(), 0);
  // The decision is still the user's.
  assert.equal(asGate(b.next(root)).id, 'research-candidates');
});

// ---- more than three scopes ----

test('more than three scopes are offered as three options and a typed number, and the number chooses the scope', () => {
  const b = bench();
  const root = paper();
  const five = { scopes: ['one', 'two', 'three', 'four', 'five'].map((label, i) => ({ label: `reading ${label}`, queries: i === 4 ? [RECORDED_QUERY] : [`reading ${label} nobody recorded`] })) };
  const action = asAgent(b.next(root));
  answer(action, five);
  b.run(root, ['submit', action.id], INSIDE_CLAUDE_CODE);
  const gate = asGate(b.next(root));
  assert.deepEqual(gate.ask.options.map((o) => o.label), ['Scope 1', 'Scope 2', 'Scope 3']);
  assert.match(gate.ask.options[0]!.description, /5\. reading five/, 'every scope is listed');
  assert.match(gate.ask.options[0]!.description, /type its number/, 'the way to choose one of the others is said');

  // The dialog gives a typed number back as it was typed.
  const chosen = b.run(root, ['gate', 'answer', gate.ref, '5'], INSIDE_CLAUDE_CODE);
  assert.equal(chosen.status, 0, chosen.stdout + chosen.stderr);
  assert.equal(readJson(root, 'research', 'SCOPES.json')['chosen'], 5);
  assert.deepEqual(approvals(root), [['research-scope', ['scope 5'], 'model_attested']]);
  runStep(b.run, root, b.next(root));
  assert.equal((readJson(root, 'research', 'CANDIDATES.json') as { scope: string }).scope, 'reading five', 'the fifth scope was searched');

  // A number that is not in the list is refused, and nothing is chosen.
  const other = paper();
  const again = asAgent(b.next(other));
  answer(again, five);
  b.run(other, ['submit', again.id], INSIDE_CLAUDE_CODE);
  const pending = asGate(b.next(other));
  const refused = b.run(other, ['gate', 'answer', pending.ref, '6'], INSIDE_CLAUDE_CODE);
  assert.notEqual(refused.status, 0, refused.stdout);
  assert.equal(readJson(other, 'research', 'SCOPES.json')['chosen'], null);
});

// ---- registries that cannot be reached ----

test('with no registry reachable the search refuses, writes nothing, and the stream hands out the same search again', () => {
  const b = bench();
  const root = paper({ 'INTAKE.md': '# Intake\n\nTopic: a topic pensmith has no recording of\nDiscipline: other\n' });
  const action = asAgent(b.next(root));
  answer(action, { scopes: [{ label: 'unrecorded', queries: ['a topic pensmith has no recording of'] }] });
  b.run(root, ['submit', action.id], INSIDE_CLAUDE_CODE);
  // One scope needs no choice: the search is next.
  const search = b.next(root);
  assert.deepEqual([search.type, (search as { verb?: string }).verb], ['run', 'research']);
  const r = runStep(b.run, root, search, 2);
  assert.match(r.stderr, /none of the registries could be searched/);
  assert.match(r.stderr, /research is not marked done/);
  assert.equal(exists(root, 'research', 'CANDIDATES.json'), false, 'nothing was found');
  assert.equal(exists(root, 'LIBRARY.json'), false, 'nothing was added');
  // As after a verify or a compile that failed: the same step is handed out again, to run again once the registries answer.
  const again = b.next(root);
  assert.deepEqual([again.type, (again as { verb?: string }).verb, (again as { args?: string[] }).args], ['run', 'research', []]);
  assert.equal(b.calls(), 0);
});

// ---- a paper whose goal is learning ----

const LEARNING = '[project]\ngoal = "learning"\n';

test('the step that applies the sources to the library of a paper whose goal is learning also writes TUTORIAL.md, and the next step is the stop after research', () => {
  const b = bench();
  const root = paper({ 'config.toml': LEARNING });
  searched(b, root);
  const judging = asAgent(b.next(root));
  answer(judging, { verdicts: [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c2', keep: false, reason: 'retracted' }] });
  b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  assert.equal(exists(root, 'TUTORIAL.md'), false, 'nothing is written before the sources are chosen');
  const sources = asGate(b.next(root));
  const kept = b.run(root, ['gate', 'answer', sources.ref, 'Keep recommended'], INSIDE_CLAUDE_CODE);
  assert.equal(kept.status, 0, kept.stdout + kept.stderr);
  assert.ok(exists(root, 'TUTORIAL.md'), 'the tutorial is written by the step that applies the sources');
  assert.match(read(root, 'TUTORIAL.md'), /\S/);
  const stop = asStop(b.next(root));
  assert.deepEqual([stop.reason, stop.code], ['done', 'stopped_after_research']);
  assert.equal(b.calls(), 0);
});

test('a paper whose goal is a draft gets no tutorial', () => {
  const b = bench();
  const root = paper({ 'config.toml': '[project]\ngoal = "draft"\n' });
  searched(b, root);
  const judging = asAgent(b.next(root));
  answer(judging, { verdicts: [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c2', keep: true, reason: 'in scope' }] });
  b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  const sources = asGate(b.next(root));
  b.run(root, ['gate', 'answer', sources.ref, 'Keep all'], INSIDE_CLAUDE_CODE);
  assert.equal(exists(root, 'TUTORIAL.md'), false);
  assert.equal(asAgent(b.next(root)).role, 'outline-author');
});

test('research that finds no source is done at once, and a paper whose goal is learning stops after it', () => {
  const b = bench();
  const root = paper({ 'config.toml': LEARNING, 'INTAKE.md': '# Intake\n\nTopic: a topic no recorded registry answers\nDiscipline: other\n' });
  const action = asAgent(b.next(root));
  answer(action, { scopes: [{ label: 'nothing recorded', queries: ['a topic no recorded registry answers'] }] });
  b.run(root, ['submit', action.id], INSIDE_CLAUDE_CODE);
  const searching = runStep(b.run, root, b.next(root));
  assert.deepEqual(libraryOf(root).keys, []);
  assert.equal(typeof libraryOf(root).researched_at, 'string');
  assert.deepEqual(keptByTheSteps(root), []);
  // No source was kept, so nothing is written for the tutorial, and the step does not say it wrote one.
  assert.equal(exists(root, 'TUTORIAL.md'), false);
  assert.doesNotMatch(searching.stdout, /wrote per-claim source provenance/);
  assert.match(searching.stdout, /no source was kept/);
  const stop = asStop(b.next(root));
  assert.equal(stop.code, 'stopped_after_research');
});

// ---- what the engine does, and does not, hold ----

test('the files research keeps belong to the intake they were made for: a changed intake starts the scopes again', async () => {
  const b = bench();
  const root = paper();
  scoped(b, root);
  assert.equal(readJson(root, 'research', 'SCOPES.json')['chosen'], 1);
  // The intake changes while the scope waits for its search: the scope was chosen for another paper.
  writeFileSync(join(root, '.paper', 'INTAKE.md'), `${INTAKE}Audience: a changed audience\n`);
  const again = asAgent(b.next(root));
  assert.equal(again.role, 'topic-disambiguator');
});

test('a scope chosen is searched under the queries the kept SCOPES.json holds, and a scope list kept by hand is read the same way', async () => {
  const b = bench();
  const root = paper();
  await writeScopes(root, { scopes: [{ label: 'by hand', queries: [RECORDED_QUERY] }], chosen: 1 });
  const search = b.next(root);
  assert.deepEqual([search.type, (search as { verb?: string }).verb], ['run', 'research']);
  runStep(b.run, root, search);
  assert.equal((readJson(root, 'research', 'CANDIDATES.json') as { scope: string }).scope, 'by hand');
  assert.equal(actionLines(root).filter((l) => l['kind'] === 'issued' && l['role'] === 'topic-disambiguator').length, 0, 'the scopes were not asked for again');
});

// ---- a scope answer that is no JSON ----

test('in a terminal, a scope answer that is not JSON falls back to the topic as the one scope, says so, and research goes on', () => {
  const b = bench({ RESEARCH_STEPS_SCOPES: 'prose' });
  const root = paper();
  // No one to ask: the topic is searched as the one scope, the evaluator judges what it found, and the sources are kept for the user.
  const first = b.run(root, ['research']);
  decision(first, 'research-candidates');
  assert.match(first.stderr, /falling back to single-scope with topic as query/);
  assert.equal(b.calls(), 2, 'the scopes were asked for once, and the evaluator once');
  assert.deepEqual(readJson(root, 'research', 'SCOPES.json')['scopes'], [{ label: 'auto', queries: [RECORDED_QUERY] }]);
  const found = readJson(root, 'research', 'CANDIDATES.json') as { scope: string; searched: string[] };
  assert.deepEqual([found.scope, found.searched], ['auto', [RECORDED_QUERY]], 'the topic was searched');
  assert.deepEqual(openActions(root), [], 'the action the unusable call left is closed');

  // --yolo, typed here, keeps what the evaluator kept, and research is done.
  const yolo = b.run(root, ['research', '--yolo']);
  assert.equal(yolo.status, 0, yolo.stdout + yolo.stderr);
  assert.deepEqual(libraryOf(root).keys.sort(), ['roe2019', 'wu2017']);
  assert.equal(b.calls(), 2, 'no further model call');
});

// ---- an answer that was made good, or never reached the model, is not a stop ----

/** Two answers to the scopes that cannot be used (a label given twice): the action fails, and the topic stands as the one scope. */
function failedScopes(b: ReturnType<typeof bench>, root: string): void {
  const twice = { scopes: [{ label: 'same', queries: ['a'] }, { label: 'same', queries: ['b'] }] };
  for (const attempt of [1, 2]) {
    const proposing = asAgent(b.next(root));
    assert.deepEqual([proposing.role, proposing.attempt], ['topic-disambiguator', attempt]);
    answer(proposing, twice);
    const r = b.run(root, ['submit', proposing.id], INSIDE_CLAUDE_CODE);
    assert.equal(r.status, attempt === 1 ? 0 : 1, r.stdout + r.stderr);
  }
}

test('a topic disambiguator action that failed stops nothing once the intake it failed for has changed', () => {
  const b = bench();
  const root = paper();
  failedScopes(b, root);
  // The failure was made good: the topic stands as the one scope, and the stream goes on to the search.
  assert.equal(readJson(root, 'research', 'SCOPES.json')['fallback'], true);
  const search = b.next(root);
  assert.deepEqual([search.type, (search as { verb?: string }).verb], ['run', 'research']);
  // The intake changes, so the scopes are proposed again: that is work to hand out, not a stop on the earlier failure.
  writeFileSync(join(root, '.paper', 'INTAKE.md'), `${INTAKE}Audience: a changed audience\n`);
  assert.equal(asAgent(b.next(root)).role, 'topic-disambiguator');
});

test('a source evaluator action that failed stops nothing once new candidates are kept', () => {
  const b = bench();
  const root = paper();
  searched(b, root);
  for (const attempt of [1, 2]) {
    const judging = asAgent(b.next(root));
    assert.equal(judging.attempt, attempt);
    answer(judging, { verdicts: [{ id: 'c1', keep: 'yes please', reason: 'in scope' }] });
    b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  }
  assert.equal(asGate(b.next(root)).id, 'research-candidates', 'the failure was made good: the candidates go to the user');
  // The registries are searched again: what was found, and what was made of it, is replaced.
  for (const file of [['gates', 'research-candidates.json'], ['research', 'EVALUATION.json'], ['research', 'CANDIDATES.json']]) rmSync(join(root, '.paper', ...file));
  runStep(b.run, root, b.next(root));
  assert.equal(asAgent(b.next(root)).role, 'source-evaluator', 'the new candidates are judged');
});

// ---- an evaluation the candidates do not bear out ----

test('an EVALUATION.json that says what its candidates do not bear out is not taken for a judgement, and the candidates are judged again', () => {
  const b = bench();
  const damaged = [
    ['kept, and none kept', { outcome: 'kept', kept: [] }],
    ['an id the candidates do not hold', { outcome: 'kept', kept: ['c9'] }],
    ['an id kept twice', { outcome: 'kept', kept: ['c1', 'c1'] }],
    ['kept none, and an id kept', { outcome: 'kept_none', kept: ['c1'] }],
    ['unusable, and an id kept', { outcome: 'unusable', kept: ['c1'] }],
    ['unjudged, and none kept', { outcome: 'unjudged', kept: [] }],
  ] as const;
  const root = paper();
  searched(b, root);
  const evaluation = join(root, '.paper', 'research', 'EVALUATION.json');
  const sha = fileSha256(join(root, '.paper', 'research', 'CANDIDATES.json'));
  for (const [what, body] of damaged) {
    writeFileSync(evaluation, JSON.stringify({ $schemaVersion: 1, candidates_sha256: sha, ...body }));
    // The decision it would open is not kept either, as when its record was lost.
    assert.equal(asAgent(b.next(root)).role, 'source-evaluator', what);
  }
  // One that holds together is taken, and only the decision is kept again.
  const whole = paper();
  searched(b, whole);
  writeFileSync(join(whole, '.paper', 'research', 'EVALUATION.json'), JSON.stringify({ $schemaVersion: 1, candidates_sha256: fileSha256(join(whole, '.paper', 'research', 'CANDIDATES.json')), outcome: 'kept', kept: ['c1'] }));
  const again = b.next(whole);
  assert.deepEqual([again.type, (again as { verb?: string }).verb], ['run', 'research']);
});

// ---- a decision whose record was lost ----

test('inside Claude Code a lost scope decision is kept again by the step the stream hands out, which prints nothing of the scopes and exits 0', () => {
  const b = bench();
  const root = paper();
  const proposing = asAgent(b.next(root));
  answer(proposing, TWO_SCOPES);
  b.run(root, ['submit', proposing.id], INSIDE_CLAUDE_CODE);
  rmSync(join(root, '.paper', 'gates', 'research-scope.json'));
  const kept = runStep(b.run, root, b.next(root));
  assert.doesNotMatch(kept.stdout, /another reading|how_to_answer|"gate"/, 'the scopes are the stream\'s question to ask, not this step\'s to print');
  assert.equal(asGate(b.next(root)).id, 'research-scope', 'the decision is asked next');
});

test('inside Claude Code a lost sources decision is kept again by the step the stream hands out, which prints nothing of the candidates and exits 0', () => {
  const b = bench();
  const root = paper();
  searched(b, root);
  const judging = asAgent(b.next(root));
  answer(judging, { verdicts: [{ id: 'c1', keep: true, reason: 'in scope' }, { id: 'c2', keep: true, reason: 'in scope' }] });
  b.run(root, ['submit', judging.id], INSIDE_CLAUDE_CODE);
  rmSync(join(root, '.paper', 'gates', 'research-candidates.json'));
  const kept = runStep(b.run, root, b.next(root));
  assert.doesNotMatch(kept.stdout, /how_to_answer|"gate"|\bwu2017\b/, 'the candidates are the stream\'s question to ask, not this step\'s to print');
  assert.equal(asGate(b.next(root)).id, 'research-candidates', 'the decision is asked next');
});
