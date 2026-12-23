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
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _setGeneratorForTest, type Generator } from '../bin/lib/anthropic.js';
import { callCost, resolveCall } from '../bin/lib/llm-config.js';
import { writeOutline, type Outline } from '../bin/lib/outline-store.js';
import { renderPlan } from '../bin/lib/plan-store.js';
import { initState } from '../bin/lib/state.js';
import { costRows } from './lib/cost-ledger.js';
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

/** What a drafter's calls did: how many reached it, and how many were in it at once. */
interface Counter { started: number; inFlight: number; mostInFlight: number }

/** A drafter whose calls wait for `gate`. */
function waitingDrafter(gate: Promise<void>, counter: Counter): Generator {
  return {
    async generate(req) {
      counter.started += 1;
      counter.inFlight += 1;
      counter.mostInFlight = Math.max(counter.mostInFlight, counter.inFlight);
      try {
        await gate;
      } finally {
        counter.inFlight -= 1;
      }
      const user = req.messages[0]!.content;
      return {
        text: JSON.stringify({ draft: `A new draft for: ${user}`, gaps: [] }),
        model: req.model, stop: 'complete', stopReason: 'end_turn',
        // Far under the estimate: each call is charged almost nothing.
        usage: [{ model: req.model, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      };
    },
  };
}

const io = useWriteHarness();

test('a wave write whose sections could together pass the cap drafts them two at a time, and drafts every one', async (t) => {
  // The model's price comes from runtime.json in the data folder, which other test files running at the
  // same time write; a folder of this test's own keeps their prices out.
  const home = mkdtempSync(join(tmpdir(), 'pensmith-write-cap-home-'));
  const own = ['XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'LOCALAPPDATA', 'HOME', 'USERPROFILE', 'PENSMITH_COST_CAP_USD'];
  const saved = own.map((k) => [k, process.env[k]] as const);
  t.after(() => {
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  for (const k of own.slice(0, -1)) process.env[k] = home;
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

  let open!: () => void;
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const counter: Counter = { started: 0, inFlight: 0, mostInFlight: 0 };
  _setGeneratorForTest(waitingDrafter(gate, counter));
  // All four sections start at once (the default is five at a time).
  const run = runWrite(root, { 'max-parallel': '4' });
  // Wait for two sections to reach the drafter, then give the other two time to (wrongly) follow.
  for (let i = 0; i < 6000 && counter.started < 2; i++) await new Promise((r) => setTimeout(r, 5));
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(counter.started, 2, 'two sections reached the drafter, and the other two wait for them');
  open();
  const res = await run;

  assert.equal(res['exitCode'], 0, io.stderr);
  assert.equal(counter.started, 4, 'every section reached the drafter in the end');
  assert.equal(counter.mostInFlight, 2, 'never more than two at once');
  const drafted = SLUGS.filter((_, i) => existsSync(join(sectionDir(root, i + 1), 'DRAFT.md')));
  assert.equal(drafted.length, 4, `drafted: ${drafted.join(', ')}`);
  assert.doesNotMatch(io.stderr, /cost cap|still running/, 'no section was refused or skipped');
  const rows = costRows(root);
  assert.equal(rows.length, 4, 'every call is in the ledger');
  const total = rows.reduce((n, row) => n + Number(row['costUsd']), 0);
  assert.ok(total <= cap + (limit - estimate), `the ledger holds ${total}, more than the cap ${cap} and one call's limit less its estimate`);
});
