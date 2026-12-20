// tests/lib/worker-answer.ts — what a worker reads at the end of an action's
// brief, the answer it writes, and the line `submit` prints.
//
// The brief's closing section ("How to answer") is read back by pattern here,
// once, for every test that plays the worker.
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AgentAction, ConverseAction } from '../../bin/lib/actions/types.js';
import type { CliStreams } from './cli-env.js';

/** What a worker reads at the end of the brief: the nonce to give back and the file to write. */
export function howToAnswer(action: AgentAction): { nonce: string; output: string; brief: string } {
  const brief = readFileSync(action.brief, 'utf8');
  const how = brief.slice(brief.lastIndexOf('\n# How to answer\n'));
  const nonce = /"nonce": "([0-9a-f]{32})"/.exec(how)?.[1];
  const output = /^Write one file: (.+)$/m.exec(how)?.[1];
  assert.ok(nonce && output, `the brief says how to answer:\n${how}`);
  return { nonce, output, brief };
}

/** Write the answer a worker would write for the current attempt of `action`, with `over` set on its envelope. Returns the file. */
export function answer(action: AgentAction, result: unknown, over: Record<string, unknown> = {}): string {
  const { nonce, output } = howToAnswer(action);
  writeFileSync(output, JSON.stringify({ action: action.id, nonce, result, ...over }));
  return output;
}

/** Write the user's answers where a `converse` action says they go: the session's own write, which makes the folder. */
export function answerConverse(action: Pick<ConverseAction, 'answers_file'>, answers: unknown): void {
  mkdirSync(dirname(action.answers_file), { recursive: true });
  writeFileSync(action.answers_file, JSON.stringify(answers));
}

/** The one JSON line `submit` printed. */
export function printed(r: CliStreams): Record<string, unknown> {
  const lines = r.stdout.split('\n').filter((l) => l.length > 0);
  assert.equal(lines.length, 1, `one line on stdout\nstdout=${r.stdout}\nstderr=${r.stderr}`);
  return JSON.parse(lines[0]!) as Record<string, unknown>;
}
