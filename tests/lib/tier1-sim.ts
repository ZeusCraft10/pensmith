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
//     gives for it ("Approve" unless a test says otherwise);
//
//   - questions for the user (`converse`) are answered as the session relays
//     the user's words: the recorded call of the main session's write of an
//     answers file, filled with the action's `answers_file`, goes to the
//     plugin's guard (it gives no decision, so the user's own permissions
//     decide), the file is written unless the answer is `deny`, and `submit
//     <id>` from the same bundle takes it in;
//
// A step the simulator cannot yet play is an error naming it, so a task that
// brings that step into the stream extends the simulator in the same change:
// an `ack` (the capture hook).
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { promptSha256, readBrief, type PromptParts } from '../../bin/lib/actions/brief.js';
import { readActionRecord } from '../../bin/lib/actions/store.js';
import { EnvelopeSchema, type Action, type AgentAction, type ConverseAction, type GateAction, type RunAction, type StopAction } from '../../bin/lib/actions/types.js';
import { claudeCodeClis, type CliStreams } from './cli-env.js';
import { mainWriteDecision, workerGuardDecision, type ToolDecision } from './hook.js';
import { answer, howToAnswer } from './worker-answer.js';

/** The model's part: the `result` the worker writes for `action`, given the prompt its brief holds (the two texts a terminal sends its provider). */
export type WorkerModel = (prompt: PromptParts, action: AgentAction) => unknown;

/** One step the simulator took, with what came of it. */
export type Tier1Step =
  | { action: RunAction; cli: CliStreams }
  | { action: AgentAction; guard: 'allow'; submit: CliStreams }
  | { action: GateAction; answered: CliStreams; label: string }
  | { action: ConverseAction; guard: ToolDecision['decision']; written: boolean; submitted: CliStreams | null }
  | { action: StopAction };

/** A command the simulator ran, and which form of the CLI ran it. */
export interface Tier1Call { entry: 'bundle' | 'source'; args: string[] }

export interface Tier1Run {
  steps: Tier1Step[];
  /** Every command run, in order: what the skill would have run, and from which CLI. */
  calls: Tier1Call[];
  /** `until` held, the stream gave a `stop`, or the guard denied the write of an answers file (the user could not save their answers). */
  end: 'until' | 'stop' | 'denied';
}

export interface Tier1Options {
  model: WorkerModel;
  /** The label the user picks for a question; the first option's by default (the approving one). */
  answer?: (action: GateAction) => string;
  /** What the user says to the questions of a `converse` action, as the answers file holds it: question id to answer. */
  say?: (action: ConverseAction) => Record<string, string | number>;
  /** Checked before each step: when it holds of the paper's folder, the run ends there. */
  until?: (root: string) => boolean;
  /** More than this many steps is a loop that does not end, and an error. */
  maxSteps?: number;
}

/** The action `next --json` prints in `root`, from `cli`. */
function nextAction(cli: (args: string[]) => CliStreams): Action {
  const r = cli(['next', '--json']);
  assert.equal(r.status, 0, `next --json\n${r.stdout}${r.stderr}`);
  const envelope = EnvelopeSchema.parse(JSON.parse(r.stdout));
  assert.equal(envelope.tier, 1, 'inside Claude Code the stream is handed to tier 1');
  return envelope.action;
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
  answer(action, model(brief.prompt, action));
}

/**
 * Follow the stream of the paper in `root` as the skill does, until `until`
 * holds, a `stop` comes, or `maxSteps` steps were taken (an error).
 */
export function playTier1(root: string, { model, answer: pick, say, until, maxSteps = 12 }: Tier1Options): Tier1Run {
  const clis = claudeCodeClis();
  const steps: Tier1Step[] = [];
  const calls: Tier1Call[] = [];
  const run = (entry: Tier1Call['entry'], args: string[]): CliStreams => {
    calls.push({ entry, args });
    return clis[entry](root, args);
  };
  for (let i = 0; i < maxSteps; i++) {
    if (until?.(root)) return { steps, calls, end: 'until' };
    const action = nextAction((args) => run('bundle', args));
    switch (action.type) {
      case 'run':
        steps.push({ action, cli: run('source', [action.verb, ...action.args]) });
        break;
      case 'agent':
        work(root, action, model);
        steps.push({ action, guard: 'allow', submit: run('bundle', ['submit', action.id]) });
        break;
      case 'gate': {
        const label = pick?.(action) ?? action.ask.options[0]!.label;
        steps.push({ action, label, answered: run('bundle', ['gate', 'answer', action.ref, label]) });
        break;
      }
      case 'converse': {
        assert.ok(say, `the stream asks the user questions (${action.questions.map((q) => q.id).join(', ')}) and the run has no \`say\` to answer them`);
        // The session writes the user's own words to the file the action names; the guard gives that write no decision, so it is the user's own permissions that allow or refuse it.
        const guard = mainWriteDecision(root, action.answers_file);
        assert.ok(guard === 'none' || guard === 'deny', `the plugin's guard answers the main session's write of ${action.answers_file} with ${guard}: it gives no decision or refuses, and approves nothing`);
        if (guard === 'deny') {
          steps.push({ action, guard, written: false, submitted: null });
          return { steps, calls, end: 'denied' };
        }
        mkdirSync(dirname(action.answers_file), { recursive: true });
        writeFileSync(action.answers_file, JSON.stringify(say(action)));
        steps.push({ action, guard, written: true, submitted: run('bundle', ['submit', action.id]) });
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
