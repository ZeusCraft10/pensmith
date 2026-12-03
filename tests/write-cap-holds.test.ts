// tests/write-cap-holds.test.ts — a wave write refused over the estimates of
// sections still running says so, and does not call the paper capped.
//
// Each call running holds its estimate against the paper's cost cap. A wave
// write stopped at the first refusal and skipped every section not yet
// started with "the paper is at its cost cap", even when only the holds of
// the sections running stood in the way and the paper had spent almost
// nothing. Now such a refusal says which calls it waited on, and a section
// not yet started checks the cap for itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _setGeneratorForTest, type Generator } from '../bin/lib/anthropic.js';
import { writeOutline, type Outline } from '../bin/lib/outline-store.js';
import { renderPlan } from '../bin/lib/plan-store.js';
import { initState } from '../bin/lib/state.js';
import { runWrite, useWriteHarness } from './lib/write-harness.js';

const SLUGS = ['one', 'two', 'three', 'four'] as const;

const OUTLINE: Outline = {
  title: 'A Paper',
  thesis: 'A thesis.',
  sections: SLUGS.map((slug, i) => ({
    n: i + 1, slug, title: `Section ${i + 1}`, purpose: 'A purpose.', depends_on: [], word_target: 300, assigned_sources: [], counterargument: false,
  })),
};

const BRIEF = 'This section frames the question the paper answers and sets out what the following sections will argue in turn.';

const sectionDir = (root: string, n: number): string => join(root, '.paper', 'sections', `0${n}-${SLUGS[n - 1]!}`);

/** Four planned sections with no dependencies: one wave. */
async function paper(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-write-cap-holds-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  await writeOutline(root, OUTLINE);
  for (const o of OUTLINE.sections) {
    writeFileSync(join(sectionDir(root, o.n), 'PLAN.md'), renderPlan(
      { n: o.n, slug: o.slug, title: o.title, depends_on: [], purpose: o.purpose, word_target: o.word_target, assigned_sources: [] },
      { assigned_sources: [], claims: [], brief: BRIEF, voice: 'plain' },
    ));
  }
  return root;
}

/** A drafter whose calls wait for `gate`; `started` counts the calls that reached it. */
function waitingDrafter(gate: Promise<void>, counter: { started: number }): Generator {
  return {
    async generate(req) {
      counter.started += 1;
      await gate;
      const user = req.messages[0]!.content;
      return {
        text: JSON.stringify({ draft: `A new draft for: ${user}`, gaps: [] }),
        model: req.model, stop: 'complete', stopReason: 'end_turn',
        // Far under the estimate: the paper spends almost nothing.
        usage: [{ model: req.model, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      };
    },
  };
}

const NOT_DRAFTED = /section (\d) \((\w+)\): (REFUSED|not drafted)[^\n]*/g;

const io = useWriteHarness();

test('a wave write refused over the estimates of sections still running says so, and never calls the paper capped', async (t) => {
  const savedCap = process.env['PENSMITH_COST_CAP_USD'];
  t.after(() => {
    if (savedCap === undefined) delete process.env['PENSMITH_COST_CAP_USD'];
    else process.env['PENSMITH_COST_CAP_USD'] = savedCap;
  });
  const root = await paper();

  // What one section's call is expected to cost: every call is refused under a tiny cap, naming its estimate.
  process.env['PENSMITH_COST_CAP_USD'] = '0.000001';
  _setGeneratorForTest(waitingDrafter(Promise.resolve(), { started: 0 }));
  await runWrite(root, { 'max-parallel': '3' });
  const estimates = [...io.stderr.matchAll(/plus about \$(\d+\.\d+) for this call/g)].map((m) => Number(m[1]));
  assert.ok(estimates.length > 0 && estimates.every((e) => e > 0), io.stderr);
  const estimate = Math.max(...estimates);

  // Room for two sections' estimates, not three. Three sections start at once:
  // two hold their estimates and wait, and the third is refused. The fourth
  // starts in the third's place while the two still run.
  process.env['PENSMITH_COST_CAP_USD'] = String(estimate * 2.5);
  io.stderr = '';
  process.exitCode = 0;
  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const counter = { started: 0 };
  _setGeneratorForTest(waitingDrafter(gate, counter));
  const run = runWrite(root, { 'max-parallel': '3' });
  for (let i = 0; i < 2000 && (counter.started < 2 || [...io.stderr.matchAll(NOT_DRAFTED)].length < 2); i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
  open();
  const res = await run;

  assert.equal(counter.started, 2, 'two sections reached the drafter');
  assert.equal(res['exitCode'], 2, io.stderr);
  const notDrafted = [...io.stderr.matchAll(NOT_DRAFTED)];
  assert.equal(notDrafted.length, 2, io.stderr);
  for (const [line, n] of notDrafted) {
    assert.match(line, /REFUSED — this step could take the paper past its cost cap: .*for calls still running/, line);
    assert.match(line, /Run the step again once the calls running now have finished\./, line);
    assert.ok(!existsSync(join(sectionDir(root, Number(n)), 'DRAFT.md')), `section ${n} was not drafted`);
  }
  assert.doesNotMatch(io.stderr, /the paper is at its cost cap/, 'the paper spent almost nothing: it is not at its cap');
  const drafted = SLUGS.filter((_, i) => existsSync(join(sectionDir(root, i + 1), 'DRAFT.md')));
  assert.equal(drafted.length, 2, `drafted: ${drafted.join(', ')}`);
});
