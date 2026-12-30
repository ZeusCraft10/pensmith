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
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EnvelopeSchema } from '../bin/lib/actions/types.js';
import { readGate } from '../bin/lib/gates.js';
import { approvalLines } from './lib/approvals-log.js';
import { runCli, type CliRun } from './lib/export-fixture.js';
import { killAfterEachChange } from './lib/kill-sweep.js';
import { sectionFolder } from './lib/paper-stages.js';
import { flaggedPaper } from './lib/repair-script.js';
import { retractedSection } from './lib/retracted-section.js';

const REASON = 'This section is about the retraction itself.';
const PROSE = '# Introduction\n\nOne claim here rests on no work.\n';

const said = (r: CliRun): string => `${r.stdout}${r.stderr}`;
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
  assert.ok(changes >= 4, `the answer, the approval, the draft and the close are each a change (${changes})`);
});
