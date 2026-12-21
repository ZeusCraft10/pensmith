// tests/intake-pii-egress.test.ts — what the clarifier is shown of an assignment with PII
// redaction on: egress BY CONTENT.
//
// Redaction that runs first is necessary and not enough: a run could redact
// early and still hand the model the raw text. So this reads what actually
// leaves for the model, in both tiers, and asserts that no raw sentinel is in it
// while the redaction tag is, which a payload that was emptied would not show.
//
//   a terminal   the request the verb sends the (scripted) model, as the scripted model logs it
//   Claude Code  the brief of the action `next --json` hands out for the clarifier, which is
//                all the worker agent that does the work reads
//
// Every run is the real CLI in a temporary folder.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PII_EGRESS_SENTINELS } from './fixtures/pii-polish-corpus.js';
import { INSIDE_CLAUDE_CODE, scriptedCli } from './lib/cli-env.js';
import { asAgent, callsFile, nextAction } from './lib/next-action.js';
import { emptyFolder } from './lib/paper-stages.js';

const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));
const cli = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });

/** An assignment that holds every sentinel. */
const ASSIGNMENT = [
  `Contact: ${PII_EGRESS_SENTINELS.email}`,
  `SSN: ${PII_EGRESS_SENTINELS.ssn}`,
  `Name: ${PII_EGRESS_SENTINELS.name}`,
].join('\n');

/** No sentinel is in `payload`, and a redaction tag is: the redacted text flowed, not an empty payload that would pass the first check alone. */
function assertRedacted(payload: string, where: string): void {
  for (const [kind, raw] of Object.entries(PII_EGRESS_SENTINELS)) {
    assert.ok(!payload.includes(raw), `PII LEAK: the raw ${kind} sentinel "${raw}" reached ${where}:\n${payload}`);
  }
  assert.match(payload, /\[REDACTED:(EMAIL|SSN|NAME)\]/, `${where} holds the redaction tag, so it is the redacted text that flowed:\n${payload}`);
}

test('EGRESS-BY-CONTENT: in a terminal no raw PII sentinel is in the request the clarifier is sent', () => {
  const root = emptyFolder();
  writeFileSync(join(root, 'assignment.txt'), ASSIGNMENT);
  const calls = callsFile('intake-egress');
  // With no answers given, intake keeps its questions and exits 3: the request is what this test is about.
  const run = cli(root, ['new', '--from', 'assignment.txt', '--pii-redact'], { PENSMITH_TEST_INTAKE_CALLS: calls });
  assert.equal(run.status, 3, run.stdout + run.stderr);
  assert.ok(existsSync(calls), 'the clarifier was sent a request');
  assertRedacted(readFileSync(calls, 'utf8'), 'the model');
});

test('EGRESS-BY-CONTENT: inside Claude Code no raw PII sentinel is in the clarifier\'s brief', () => {
  const root = emptyFolder();
  writeFileSync(join(root, 'assignment.txt'), ASSIGNMENT);
  // The way to turn redaction on for a paper started there is the entry in config.toml.
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'config.toml'), '[project]\npii_redaction = true\n');
  const clarifier = asAgent(nextAction(cli)(root, [], INSIDE_CLAUDE_CODE));
  assert.equal(clarifier.role, 'intake-clarifier');
  assertRedacted(readFileSync(clarifier.brief, 'utf8'), 'the brief');
  assert.ok(!readFileSync(join(root, '.paper', 'PROJECT.md'), 'utf8').includes(PII_EGRESS_SENTINELS.email), 'and the paper keeps the redacted assignment');
});
