// tests/lib/tier1-sim.ts — plays the skill: Tier 1 of a paper, in a test.
//
// Inside Claude Code the plugin's skill follows `pensmith next --json`: it
// runs what a `run` action names, has the worker agent answer an `agent`
// action, and runs `submit`. This does the same against the real CLI, started
// as Claude Code starts it (`CLAUDECODE=1`, no key, no model), so a paper made
// this way can be set beside the one a terminal makes (tests/tier-trace.test.ts).
//
// What is real and what is played:
//   - the CLI, and every action it prints, are the engine's own;
//   - `next --json` and `submit` run from the bundle the plugin ships
//     (plugin/dist/pensmith.mjs), the file the skill's command runs; so does
//     the guard. A `run` step runs from source under tsx, as in every CLI
//     test: the bundle holds no recorded registry answers, so `verify` cannot
//     run from it in a test (its requests are refused, as no cassette is
//     found from the plugin's folder);
//   - the worker reads its brief and writes its answer through the plugin's
//     own guard first, as the recorded calls of a worker's Read and Write
//     (tests/fixtures/hook-payloads/), filled with the brief's and the
//     action's own paths: the answer is written only when the guard lets
//     the worker through, as Claude Code writes it only then;
//   - the model's part is `model`, which a test gives the same scripted
//     answers it gives a terminal's generator.
//
//   - a question (`gate`) is answered as the session relays the user's answer:
//     `gate answer <ref> <label>` from the same bundle, with the label `answer`
//     gives for it ("Approve" unless a test says otherwise). The command is
//     written as text the way SKILL.md says to write the label (one argument, in
//     single quotes) and split by a real shell, so a label of two words stays
//     one argument. In a session whose hooks record the dialog (`session`),
//     the question is put through the plugin's capture hook first, as the
//     dialog is, the user's choice is the label, and the command names none;
//
//   - questions for the user (`converse`) are answered as the session relays
//     the user's words: the recorded call of the main session's write of an
//     answers file, filled with the action's `answers_file`, goes to the
//     plugin's guard (it approves the write, or refuses it in a paper whose
//     layout it protects), the file is written unless the answer is `deny`,
//     and `submit <id>` from the same bundle takes it in;
//
// What the skill runs after each action is FOLLOW_UP, and the simulator builds
// its commands from it. SKILL.md holds the same table, and
// tests/skill-loop.test.ts holds the two equal, so the simulator cannot drift
// from the text Claude is given.
//
// Where the stream lists further actions beside one (`parallel`), a worker
// answers each of them before anything is handed in, as the skill starts them
// together; only `action` is submitted at once, and the stream then says how
// the others are handed in.
//
// The skill's bounds are played too: a question the stream hands out again
// right after it was answered (a table the user declined) ends the turn, and
// an action whose command failed twice running is not tried a third time.
//
// A step the simulator cannot yet play is an error naming it, so a task that
// brings that step into the stream extends the simulator in the same change:
// an `ack`.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { promptSha256, readBrief, type PromptParts } from '../../bin/lib/actions/brief.js';
import { readActionRecord } from '../../bin/lib/actions/store.js';
import { EnvelopeSchema, type Action, type AgentAction, type ConverseAction, type GateAction, type RunAction, type StopAction } from '../../bin/lib/actions/types.js';
import { claudeCodeClis, type CliStreams } from './cli-env.js';
import { chooseInDialog } from './dialog.js';
import type { HooksSession } from './hooks-session.js';
import { mainWriteDecision, workerGuardDecision, type ToolDecision } from './hook.js';
import { throughTheShell } from './skill.js';
import { answer, answerConverse, howToAnswer } from './worker-answer.js';

/**
 * What the skill runs after each type of action, as SKILL.md's table has it:
 * the engine command's arguments, with a field of the action in angle brackets
 * (`<id>`), `<args>` for the several arguments of a `run`, and `[<label>]` for
 * the option the user chose, which goes only where the answer is the session's
 * word for the user's (`capture` is `model_attested`). Null: nothing is run.
 */
export const FOLLOW_UP: Readonly<Record<Action['type'], string | null>> = {
  run: '<verb> <args>',
  agent: 'submit <id>',
  converse: 'submit <id>',
  gate: 'gate answer <ref> [<label>]',
  ack: 'gate answer <ref> [<label>]',
  stop: null,
};

/** The arguments the skill runs after `action`, from its row of FOLLOW_UP; `label` is the user's answer to a question. */
export function followUp(action: Action, label?: string): string[] | null {
  const template = FOLLOW_UP[action.type];
  if (template === null) return null;
  const values: Record<string, string[]> = {
    verb: action.type === 'run' ? [action.verb] : [],
    args: action.type === 'run' ? action.args : [],
    id: 'id' in action ? [action.id] : [],
    ref: 'ref' in action ? [action.ref] : [],
    label: 'capture' in action && action.capture === 'model_attested' && label !== undefined ? [label] : [],
  };
  return template.split(/\s+/).flatMap((word) => {
    // `[<name>]` may come to nothing, `<name>` must not (but `<args>` may); any other word is the command's own.
    const field = /^(?:\[<(\w+)>\]|<(\w+)>)$/.exec(word);
    if (!field) return [word];
    const name = (field[1] ?? field[2])!;
    const found = values[name];
    assert.ok(found, `the follow-up of a ${action.type} action names <${name}>, which the simulator does not know`);
    assert.ok(field[1] !== undefined || found.length > 0 || name === 'args', `the ${action.type} action has no ${name} to put in its follow-up`);
    return found;
  });
}

/** The model's part: the `result` the worker writes for `action`, given the prompt its brief holds (the two texts a terminal sends its provider). */
export type WorkerModel = (prompt: PromptParts, action: AgentAction) => unknown;

/** What a model returns when the worker leaves no answer file at all (it was stopped, or its write was refused). */
export const NO_ANSWER = Symbol('the worker wrote no file');

/** One step the simulator took, with what came of it. */
export type Tier1Step =
  | { action: RunAction; cli: CliStreams }
  | { action: AgentAction; guard: 'allow'; submit: CliStreams }
  | { action: GateAction; answered: CliStreams; label: string }
  | { action: ConverseAction; guard: ToolDecision['decision']; written: boolean; submitted: CliStreams | null }
  | { action: StopAction };

/** What a step is called in a test's list of them: `run <verb>` for a run, and the type of the action otherwise. */
export const stepName = (step: Tier1Step): string => (step.action.type === 'run' ? `run ${step.action.verb}` : step.action.type);

/** What a step printed, or null when it ran no command the simulator could read (a stop, or a conversation whose answers were never submitted). */
export function stepStreams(step: Tier1Step): CliStreams | null {
  if ('cli' in step) return step.cli;
  if ('submit' in step) return step.submit;
  if ('answered' in step) return step.answered;
  if ('submitted' in step) return step.submitted;
  return null;
}

/** A command the simulator ran, and which form of the CLI ran it. */
export interface Tier1Call { entry: 'bundle' | 'source'; args: string[] }

export interface Tier1Run {
  steps: Tier1Step[];
  /** Every command run, in order: what the skill would have run, and from which CLI. */
  calls: Tier1Call[];
  /**
   * `until` held, the stream gave a `stop`, the guard denied the write of an
   * answers file (the user could not save their answers), the same action's
   * command failed twice running (`stuck`: the skill tells the user and does
   * not start it a third time), or the stream asked a question again right
   * after it was answered (`repeated`: the skill tells the user and ends the
   * turn).
   */
  end: 'until' | 'stop' | 'denied' | 'stuck' | 'repeated';
}

export interface Tier1Options {
  model: WorkerModel;
  /** The label the user picks for a question; the first option's by default (the approving one). */
  answer?: (action: GateAction) => string;
  /** What the user says to the questions of a `converse` action, as the answers file holds it: question id to answer. */
  say?: (action: ConverseAction) => Record<string, string | number>;
  /** Checked before each step: when it holds of the paper's folder, the run ends there. */
  until?: (root: string) => boolean;
  /** The Claude Code session the steps run in, with hooks that record the dialog; none by default. */
  session?: HooksSession;
  /** More than this many steps is a loop that does not end, and an error. */
  maxSteps?: number;
}

/** A command's exit status the skill counts as a failure of the action: 0 is done, and 3 is a decision now waiting, which the next action puts to the user. */
const failed = (r: CliStreams): boolean => r.status !== 0 && r.status !== 3;

/** The action `next --json` prints in `root`, from `cli`, and the actions it lists beside it. */
function nextStep(cli: (args: string[]) => CliStreams): { action: Action; parallel: AgentAction[] } {
  const r = cli(['next', '--json']);
  assert.equal(r.status, 0, `next --json\n${r.stdout}${r.stderr}`);
  const envelope = EnvelopeSchema.parse(JSON.parse(r.stdout));
  assert.equal(envelope.tier, 1, 'inside Claude Code the stream is handed to tier 1');
  return envelope;
}

/**
 * The worker's part of an agent action: read its brief, answer it, write the
 * answer where the guard lets it. Both calls go through the guard first.
 */
function work(root: string, action: AgentAction, model: WorkerModel): void {
  // The guard gives a worker's Read of its own brief no decision (the user's own permissions apply), and nothing pre-approves it.
  const read = workerGuardDecision(root, 'read', action.brief);
  assert.equal(read, 'none', `the plugin's guard answers the worker's read of its brief ${action.brief} with ${read}, not with no decision`);
  const { output, brief: text } = howToAnswer(action);
  assert.equal(output, action.output, 'the brief asks for the file the action names');
  const record = readActionRecord(root, action.id);
  assert.ok(record, `the action ${action.id} has a record`);
  const brief = readBrief(text, record.prompt);
  assert.ok(brief, 'the brief is one the engine wrote');
  assert.equal(promptSha256(brief.prompt), record.prompt_sha256, 'the prompt in the brief is the one the engine recorded');
  const decision = workerGuardDecision(root, 'write', action.output);
  assert.equal(decision, 'allow', `the plugin's guard does not let the worker write ${action.output}: ${decision}`);
  const result = model(brief.prompt, action);
  if (result !== NO_ANSWER) answer(action, result);
}

/**
 * Follow the stream of the paper in `root` as the skill does, until `until`
 * holds, a `stop` comes, or `maxSteps` steps were taken (an error).
 */
export function playTier1(root: string, { model, answer: pick, say, until, session, maxSteps = 12 }: Tier1Options): Tier1Run {
  const clis = claudeCodeClis(session?.env);
  const steps: Tier1Step[] = [];
  const calls: Tier1Call[] = [];
  const run = (entry: Tier1Call['entry'], args: string[]): CliStreams => {
    calls.push({ entry, args });
    return clis[entry](root, args);
  };
  /** What the skill runs after `action`: the command of its row of FOLLOW_UP, from the CLI the simulator runs that command from. */
  const after = (entry: Tier1Call['entry'], action: Action, label?: string): CliStreams => {
    const args = followUp(action, label);
    assert.ok(args, `a ${action.type} action is followed by no command`);
    // The answer to a question is written as the skill says to write it, as a line of text, and split by a shell, which is how the engine receives it.
    assert.deepEqual(throughTheShell(args), args, `the line the skill writes for ${args.join(' ')} reaches the engine as other arguments`);
    return run(entry, args);
  };
  // The ids of the questions put to the user since the last model step: one asked again with no step between settled nothing.
  const asked = new Set<string>();
  // The action whose command failed last, and was handed out again since.
  let failedBefore: string | null = null;
  const stuck = (action: Action, r: CliStreams): boolean => {
    if (!failed(r)) {
      failedBefore = null;
      return false;
    }
    const key = JSON.stringify(action.type === 'run' ? [action.verb, action.args] : [action.type, 'id' in action ? action.id : null]);
    const again = failedBefore === key;
    failedBefore = key;
    return again;
  };
  for (let i = 0; i < maxSteps; i++) {
    if (until?.(root)) return { steps, calls, end: 'until' };
    const { action, parallel } = nextStep((args) => run('bundle', args));
    switch (action.type) {
      case 'run': {
        const cli = after('source', action);
        steps.push({ action, cli });
        if (stuck(action, cli)) return { steps, calls, end: 'stuck' };
        break;
      }
      case 'agent': {
        for (const one of [action, ...parallel]) work(root, one, model);
        asked.clear();
        const submit = after('bundle', action);
        steps.push({ action, guard: 'allow', submit });
        if (stuck(action, submit)) return { steps, calls, end: 'stuck' };
        break;
      }
      case 'gate': {
        if (asked.has(action.id)) return { steps, calls, end: 'repeated' };
        asked.add(action.id);
        const label = pick?.(action) ?? action.ask.options[0]!.label;
        if (action.capture === 'hook') {
          assert.ok(session, 'the stream holds a question for the dialog, and the run has no `session` whose hooks could record the answer');
          chooseInDialog(action.ask, label, { project: root, session });
        }
        steps.push({ action, label, answered: after('bundle', action, label) });
        break;
      }
      case 'converse': {
        assert.ok(say, `the stream asks the user questions (${action.questions.map((q) => q.id).join(', ')}) and the run has no \`say\` to answer them`);
        // The session writes the user's own words to the file the action names; the guard approves that write, or refuses it in a paper whose layout it protects more widely than the engine.
        const guard = mainWriteDecision(root, action.answers_file);
        assert.ok(guard === 'allow' || guard === 'deny', `the plugin's guard answers the main session's write of ${action.answers_file} with ${guard}: it approves the write or refuses it`);
        if (guard === 'deny') {
          steps.push({ action, guard, written: false, submitted: null });
          return { steps, calls, end: 'denied' };
        }
        answerConverse(action, say(action));
        const submitted = after('bundle', action);
        steps.push({ action, guard, written: true, submitted });
        if (stuck(action, submitted)) return { steps, calls, end: 'stuck' };
        break;
      }
      case 'stop':
        steps.push({ action });
        return { steps, calls, end: 'stop' };
      default:
        throw new Error(`the Tier-1 simulator cannot play a ${action.type} action yet; the task that hands it out also plays it here`);
    }
  }
  throw new Error(`the stream gave no stop and the run did not end within ${maxSteps} steps:\n${JSON.stringify(steps.map((s) => s.action))}`);
}
