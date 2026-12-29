// tests/lib/next-action.ts — what the action tests (tests/outline-action.test.ts,
// tests/plan-action.test.ts, tests/write-action.test.ts) share: asking the real
// CLI for the next action, and reading what it hands out.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnvelopeSchema, type Action, type AgentAction, type ConverseAction, type GateAction, type StopAction } from '../../bin/lib/actions/types.js';
import { INSIDE_CLAUDE_CODE, type Cli } from './cli-env.js';
import { answer as writeAnswer, howToAnswer } from './worker-answer.js';

/**
 * `next --json` as `cli` runs it: the action it hands out in `cwd`, inside
 * Claude Code unless `env` says otherwise. It says nothing on stderr, but,
 * where `movedLine` allows it, the one line of the dispatcher's own that a
 * paper an older pensmith laid out gets (its files are moved into .paper/).
 */
export function nextAction(cli: Cli, { movedLine = false } = {}): (cwd: string, flags?: readonly string[], env?: Record<string, string>) => Action {
  return (cwd, flags = [], env = INSIDE_CLAUDE_CODE) => {
    const r = cli(cwd, ['next', '--json', ...flags], env);
    assert.equal(r.status, 0, `next --json ${flags.join(' ')}\n${r.stdout}${r.stderr}`);
    const stderr = movedLine ? r.stderr.replace(/^pensmith: moved .+ into \.paper\/, where pensmith now keeps (it|them)\.\n/m, '') : r.stderr;
    assert.equal(stderr, '', 'next --json says nothing on stderr');
    return EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
  };
}

export function asAgent(action: Action): AgentAction {
  assert.equal(action.type, 'agent', JSON.stringify(action));
  return action as AgentAction;
}

export function asGate(action: Action): GateAction {
  assert.equal(action.type, 'gate', JSON.stringify(action));
  return action as GateAction;
}

export function asConverse(action: Action): ConverseAction {
  assert.equal(action.type, 'converse', JSON.stringify(action));
  return action as ConverseAction;
}

export function asStop(action: Action): StopAction {
  assert.equal(action.type, 'stop', JSON.stringify(action));
  return action as StopAction;
}

/** The engine's record of the action `id`, under section `folder`. */
export function recordOf(root: string, folder: string, id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(root, '.paper', 'actions', 'sections', folder, `${id}.json`), 'utf8')) as Record<string, unknown>;
}

/** A new file for a scripted generator to log its requests to (`calls.jsonl`), in a folder named for `what`. */
export const callsFile = (what: string): string => join(mkdtempSync(join(tmpdir(), `pensmith-${what}-calls-`)), 'calls.jsonl');

/** Write the answer a worker would write for the current attempt of `action`, once its brief is seen to name the output the action names. */
export function answer(action: AgentAction, result: unknown): void {
  assert.equal(howToAnswer(action).output, action.output, 'the brief names the output the action names');
  writeAnswer(action, result);
}

/**
 * The words that end the step of `action`, worked out here from its other
 * fields and never by the engine's own function, so that a test holds the
 * `then` an action prints to what its fields say. Null for a stop.
 */
export function wordsFor(action: Action): string | null {
  if (action.type === 'stop') return null;
  if (action.type === 'run') return [action.verb, ...action.args].join(' ');
  if (action.type === 'agent' || action.type === 'converse') return `submit ${action.id}`;
  // Where no hook recorded the answer, the command keeps a place for the option the user chose.
  return action.type === 'gate' && action.capture === 'model_attested' ? `gate answer ${action.ref} 'THEIR ANSWER'` : `gate answer ${action.ref}`;
}
