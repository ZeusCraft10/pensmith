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
// A step the simulator cannot yet play is an error naming it, so a task that
// brings that step into the stream extends the simulator in the same change:
// a `gate` or an `ack` (the capture hook), a `converse`.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { promptSha256, readBrief } from '../../bin/lib/actions/brief.js';
import { readActionRecord } from '../../bin/lib/actions/store.js';
import { EnvelopeSchema, type Action, type AgentAction, type RunAction, type StopAction } from '../../bin/lib/actions/types.js';
import { claudeCodeClis, type CliStreams } from './cli-env.js';
import { workerGuardDecision } from './hook.js';
import { howToAnswer } from './worker-answer.js';

/** What the worker is asked: the two texts of the brief, as a terminal sends them to its provider. */
export interface WorkerPrompt { system: string | null; user: string }

/** The model's part: the `result` the worker writes for `action`, given the prompt its brief holds. */
export type WorkerModel = (prompt: WorkerPrompt, action: AgentAction) => unknown;

/** One step the simulator took, with what came of it. */
export type Tier1Step =
  | { action: RunAction; cli: CliStreams }
  | { action: AgentAction; guard: 'allow'; submit: CliStreams }
  | { action: StopAction };

/** A command the simulator ran, and which form of the CLI ran it. */
export interface Tier1Call { entry: 'bundle' | 'source'; args: string[] }

export interface Tier1Run {
  steps: Tier1Step[];
  /** Every command run, in order: what the skill would have run, and from which CLI. */
  calls: Tier1Call[];
  /** `until` held, or the stream gave a `stop`. */
  end: 'until' | 'stop';
}

export interface Tier1Options {
  model: WorkerModel;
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
  const { nonce, output } = howToAnswer(action);
  assert.equal(output, action.output, 'the brief asks for the file the action names');
  const record = readActionRecord(root, action.id);
  assert.ok(record, `the action ${action.id} has a record`);
  const brief = readBrief(readFileSync(action.brief, 'utf8'), record.prompt);
  assert.ok(brief, 'the brief is one the engine wrote');
  assert.equal(promptSha256(brief.prompt), record.prompt_sha256, 'the prompt in the brief is the one the engine recorded');
  const decision = workerGuardDecision(root, 'write', action.output);
  assert.equal(decision, 'allow', `the plugin's guard does not let the worker write ${action.output}: ${decision}`);
  writeFileSync(action.output, JSON.stringify({ action: action.id, nonce, result: model(brief.prompt, action) }));
}

/**
 * Follow the stream of the paper in `root` as the skill does, until `until`
 * holds, a `stop` comes, or `maxSteps` steps were taken (an error).
 */
export function playTier1(root: string, { model, until, maxSteps = 12 }: Tier1Options): Tier1Run {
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
      case 'stop':
        steps.push({ action });
        return { steps, calls, end: 'stop' };
      default:
        throw new Error(`the Tier-1 simulator cannot play a ${action.type} action yet; the task that hands it out also plays it here`);
    }
  }
  throw new Error(`the stream gave no stop and the run did not end within ${maxSteps} steps:\n${JSON.stringify(steps.map((s) => s.action))}`);
}
