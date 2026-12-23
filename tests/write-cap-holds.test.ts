// tests/write-cap-holds.test.ts — a wave write whose sections could together
// pass the paper's cost cap drafts them in turns, and drafts every one.
//
// Each call running holds its output limit against the cap. The sections of a
// wave used to hold only what a write is expected to use (a sixth of its
// limit), so every section of the wave started, each could use up to its
// limit, and the paper ended well past the cap. A section whose call would
// pass the cap beside the calls running now waits for them, and is drafted
// when they have finished; it is refused, and the sections after it are
// skipped, only when the paper itself has no room.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _setGeneratorForTest } from '../bin/lib/anthropic.js';
import { callCost, resolveCall } from '../bin/lib/llm-config.js';
import { writeOutline, type Outline } from '../bin/lib/outline-store.js';
import { renderPlan } from '../bin/lib/plan-store.js';
import { initState } from '../bin/lib/state.js';
import { costRows, costTotal } from './lib/cost-ledger.js';
import { withEnv } from './lib/env.js';
import { gatedGenerator, untilStarted } from './lib/gated-generator.js';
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

const io = useWriteHarness();

test('a wave write whose sections could together pass the cap drafts them two at a time, and drafts every one', async (t) => {
  // The model's price comes from runtime.json in the data folder, which other test files running at the
  // same time write; a folder of this test's own keeps their prices out.
  const home = mkdtempSync(join(tmpdir(), 'pensmith-write-cap-home-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  await withEnv({
    XDG_DATA_HOME: home, XDG_CACHE_HOME: home, XDG_CONFIG_HOME: home, LOCALAPPDATA: home, HOME: home, USERPROFILE: home,
    PENSMITH_COST_CAP_USD: undefined,
  }, async () => {
    const root = await paper();

    // Room for two writes at their output limits, and not for a third: the
    // check on a second call counts the first at its limit and itself at its
    // estimate, which is well under a limit.
    const call = await resolveCall({ role: 'write' });
    const limit = callCost(call, { inputTokens: 0, outputTokens: call.maxTokens });
    const estimate = callCost(call, { inputTokens: 0, outputTokens: call.expectedOutputTokens });
    assert.ok(estimate > 0 && limit > 2 * estimate, 'a write may use much more than it is expected to');
    const cap = limit * 2;
    process.env['PENSMITH_COST_CAP_USD'] = String(cap);

    // Far under the estimate: each call is charged almost nothing.
    const { generator, open, count } = gatedGenerator(
      (model) => ({ model, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }),
      (req) => JSON.stringify({ draft: `A new draft for: ${req.messages[0]!.content}`, gaps: [] }),
    );
    _setGeneratorForTest(generator);
    // All four sections start at once (the default is five at a time).
    const run = runWrite(root, { 'max-parallel': '4' });
    // Wait for two sections to reach the drafter, then give the other two time to (wrongly) follow.
    await untilStarted(count, 2);
    assert.equal(count.started, 2, 'two sections reached the drafter, and the other two wait for them');
    open();
    const res = await run;

    assert.equal(res['exitCode'], 0, io.stderr);
    assert.equal(count.started, 4, 'every section reached the drafter in the end');
    assert.equal(count.mostInFlight, 2, 'never more than two at once');
    const drafted = SLUGS.filter((_, i) => existsSync(join(sectionDir(root, i + 1), 'DRAFT.md')));
    assert.equal(drafted.length, 4, `drafted: ${drafted.join(', ')}`);
    assert.doesNotMatch(io.stderr, /cost cap|still running/, 'no section was refused or skipped');
    assert.equal(costRows(root).length, 4, 'every call is in the ledger');
    const total = costTotal(root);
    assert.ok(total <= cap + (limit - estimate), `the ledger holds ${total}, more than the cap ${cap} and one call's limit less its estimate`);
  });
});
