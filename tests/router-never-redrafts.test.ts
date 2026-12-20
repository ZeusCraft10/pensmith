// tests/router-never-redrafts.test.ts — bare `pensmith` never replaces a draft it did not write.
//
// The router sent every failed section with no blocking verdict to
// `write N --force`. That failure is a draft citing none of the sources its
// plan assigns, which the drafter is never allowed to save, so it is a
// draft the user wrote or a revise left without citations. Bare `pensmith`
// replaced the user's own draft with a new one (the single DRAFT.md.bak was
// overwritten on the next lap), and with a section whose only source was
// FABRICATED it looped forever: write, verify FABRICATED, revise removes the
// citation, verify uncited, write again. Under PENSMITH_NO_LLM a placeholder
// draft looped the same way, since write --force writes another placeholder.
//
// Now each of these stops with attention and says what the user can do.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveNextAction, type RouterDecision } from '../bin/lib/router.js';
import { computeDraftHash } from '../bin/lib/draft-hash.js';
import { writeVerificationFixture, type VerificationSpec } from './lib/verification-fixture.js';
import { withEnv } from './lib/env.js';
import { runCli } from './lib/export-fixture.js';
import { paper as stagedPaper, PLACEHOLDER_DRAFT } from './lib/paper-stages.js';
import { withoutWhy } from './lib/router-decision.js';

/** A researched, outlined one-section paper whose section 1 holds `draft`, with `record` as its verdicts (null: none). */
function paper(draft: string, status: string, record: Omit<VerificationSpec, 'n' | 'slug' | 'draft'> | null): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-router-redraft-'));
  const pdir = join(root, '.paper');
  mkdirSync(join(pdir, 'sections', '01-intro'), { recursive: true });
  writeFileSync(join(pdir, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'router-redraft', createdAt: new Date().toISOString(), sections: [{ n: 1, slug: 'intro' }] }));
  writeFileSync(join(pdir, 'RESEARCH.md'), '# Research\n');
  writeFileSync(join(pdir, 'OUTLINE.md'), '| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n| 1 | intro | Intro | | 300 | a2020 |\n');
  writeFileSync(join(pdir, 'CITATIONS.bib'), '@article{a2020, title={A}, author={Doe, Jane}, year={2020}, doi={10.1000/a}}\n');
  writeFileSync(join(pdir, 'LIBRARY.json'), JSON.stringify({
    $schemaVersion: 2,
    researched_at: '2026-11-01T00:00:00.000Z',
    entries: [{
      id: 'a2020', type: 'article-journal', title: 'A', author: [{ family: 'Doe', given: 'Jane' }], issued: { 'date-parts': [[2020]] },
      DOI: '10.1000/a', custom: { identities: ['doi:10.1000/a'], added_at: '2026-11-01T00:00:00.000Z' },
    }],
  }));
  const sdir = join(pdir, 'sections', '01-intro');
  writeFileSync(join(sdir, 'DRAFT.md'), draft);
  writeFileSync(join(sdir, 'PLAN.md'), `---\nsection: 1\nslug: intro\ntitle: Intro\ndepends_on: []\nstatus: ${status}\nassigned_sources: [a2020]\nverified_against_draft_hash: ${computeDraftHash(Buffer.from(draft), ['a2020'])}\n---\n\n## Brief\n\nIntro.\n`);
  if (record) writeVerificationFixture(sdir, { n: 1, slug: 'intro', draft, assignedSources: ['a2020'], ...record });
  return root;
}

function attention(d: RouterDecision): string {
  assert.equal(d.verb, 'status', `expected attention, got ${JSON.stringify(d)}`);
  assert.equal((d as { reason?: string }).reason, 'attention');
  assert.deepEqual((d as { section?: unknown }).section, { n: 1, slug: 'intro' });
  return (d as { why: string }).why;
}

const USER_DRAFT = 'MY OWN WORDS: the effect is well established and replicated many times.\n';
const UNCITED = 'the draft cites none of its assigned sources (a2020), so none of its claims was checked against what the section rests on';

test('a failed section whose draft cites none of its sources needs attention: the router never redrafts it', async () => {
  const root = paper(USER_DRAFT, 'failed', { status: 'failed', citations: [], reason: UNCITED });
  const why = attention(await resolveNextAction(root));
  assert.match(why, /cites none of its assigned sources/, 'it says why');
  assert.match(why, /\[@a2020\]|a2020/, 'it names the sources the section rests on');
  assert.match(why, /pensmith write 1 --force/, 'redrafting is the user\'s choice, named as such');
  assert.match(why, /pensmith verify 1/);
});

test('a placeholder draft under PENSMITH_NO_LLM needs attention: write --force would only write another placeholder', async () => {
  const placeholder = '---\nplaceholder: true\n---\n[PENSMITH_NO_LLM placeholder — Write section 1, "Intro".]\n';
  const reason = 'DRAFT.md is placeholder text from PENSMITH_NO_LLM, not a draft';
  const root = paper(placeholder, 'failed', { status: 'failed', checked: false, citations: [], reason });
  await withEnv({ PENSMITH_NO_LLM: '1' }, async () => {
    const why = attention(await resolveNextAction(root));
    assert.match(why, /placeholder/);
    assert.match(why, /model/i, 'it says a model is needed');
  });
  await withEnv({ PENSMITH_NO_LLM: undefined }, async () => {
    const d = await resolveNextAction(root);
    assert.equal(d.verb, 'write', 'with a model configured the placeholder is redrafted, which loses nothing');
    assert.equal((d as { force?: boolean }).force, true);
  });
});

test('bare pensmith, run again and again on a hand-written uncited draft, never replaces it', () => {
  // The user wrote the section themselves; the real verify fails it as uncited.
  const root = paper(USER_DRAFT, 'written', null);
  const draftPath = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  const verify = runCli(['verify', '1'], root);
  assert.equal(verify.status, 2, verify.stdout + verify.stderr);
  assert.match(readFileSync(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'), 'utf8'), /cites none of its assigned sources/);

  for (let lap = 0; lap < 3; lap++) {
    const r = runCli([], root);
    assert.equal(readFileSync(draftPath, 'utf8'), USER_DRAFT, `lap ${lap}: the user's draft is still DRAFT.md\n${r.stdout}${r.stderr}`);
    assert.equal(existsSync(`${draftPath}.bak`), false, `lap ${lap}: nothing moved it aside`);
    assert.match(r.stdout + r.stderr, /attention/, `lap ${lap}: bare pensmith stops and says the section needs attention`);
  }
});

test('bare pensmith, run again and again on a hand-written uncited draft whose plan was just made again, verifies it once and then stops at attention', () => {
  // The state the router's own advice leaves: `plan 1 --force` after the
  // draft failed as uncited. The draft is the user's, and nothing may take it.
  const root = paper(USER_DRAFT, 'planned', null);
  const draftPath = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  const planPath = join(root, '.paper', 'sections', '01-intro', 'PLAN.md');
  const laps = [0, 1, 2].map(() => runCli([], root));
  assert.match(laps[0]!.stderr, /→ pensmith verify 1 — .*has a draft that was written before its current plan/, `lap 0 verifies it\n${laps[0]!.stdout}${laps[0]!.stderr}`);
  assert.match(readFileSync(planPath, 'utf8'), /^status: failed$/m, 'verify recorded its verdict, so the section is no longer planned');
  assert.match(readFileSync(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'), 'utf8'), /cites none of its assigned sources/);
  for (const [lap, r] of laps.slice(1).entries()) {
    assert.match(r.stdout + r.stderr, /attention/, `lap ${lap + 1}: bare pensmith stops and says the section needs attention`);
  }
  for (const [lap, r] of laps.entries()) {
    assert.equal(readFileSync(draftPath, 'utf8'), USER_DRAFT, `lap ${lap}: the user's draft is still DRAFT.md\n${r.stdout}${r.stderr}`);
    assert.equal(existsSync(`${draftPath}.bak`), false, `lap ${lap}: nothing moved it aside`);
  }
});

// `plan N --force` writes status `planned` and leaves DRAFT.md where it is,
// and the router's own advice for a draft that cites none of its sources is
// to run it. Routed on the status alone, the next bare `pensmith` then wrote
// the section again, over the draft the user had just been told was safe.

const HAND_WRITTEN = 'MY OWN WORDS: the effect is well established [@a2020] and replicated many times.\n';

/** Section 2 as `plan 2 --force` leaves it: a planned status, a draft of the user's, no verdicts about it. */
function plannedOverDraft(status: string, draft: string | null = HAND_WRITTEN): string {
  return stagedPaper({ 2: { status, draft, record: null } });
}

for (const status of ['planned', 'writing']) {
  test(`a ${status} section that already has a draft goes to verify, and says that write --force is how to draft it again`, async () => {
    const root = plannedOverDraft(status);
    const d = await resolveNextAction(root);
    assert.deepEqual(withoutWhy(d), { verb: 'verify', n: 2, slug: 'body' });
    const why = (d as { why: string }).why;
    assert.match(why, /section 2 \(body\)/);
    assert.match(why, /pensmith write 2 --force/);
  });

  test(`bare pensmith on a ${status} section with a draft leaves DRAFT.md as it is and writes no backup`, () => {
    // The one-section paper above has a PLAN.md that write can draft from, so
    // a write that is wrongly chosen replaces the draft rather than refusing.
    const root = paper(HAND_WRITTEN, status, null);
    const draftPath = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
    const r = runCli([], root);
    assert.equal(readFileSync(draftPath, 'utf8'), HAND_WRITTEN, `${r.stdout}${r.stderr}`);
    assert.equal(existsSync(`${draftPath}.bak`), false, 'nothing moved it aside');
    assert.match(r.stdout + r.stderr, /verify/, 'the step it ran was verify');
  });

  test(`next --json on a ${status} section with a draft hands out run verify 2`, () => {
    const root = plannedOverDraft(status);
    const r = runCli(['next', '--json'], root, { CLAUDECODE: '1' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const { action } = JSON.parse(r.stdout) as { action: { type: string; verb?: string; args?: string[] } };
    assert.deepEqual([action.type, action.verb, action.args], ['run', 'verify', ['2']]);
  });

  // The cases the draft rule must not touch: nothing is there to lose, or
  // what is there is text no one wrote.
  for (const [what, draft] of [['no DRAFT.md', null], ['an empty DRAFT.md', ''], ['a blank DRAFT.md', '\n  \n'], ['a placeholder DRAFT.md', PLACEHOLDER_DRAFT]] as const) {
    test(`a ${status} section with ${what} still goes to write`, async () => {
      const d = await resolveNextAction(plannedOverDraft(status, draft));
      assert.equal(d.verb, 'write', JSON.stringify(d));
      assert.equal((d as { n?: number }).n, 2);
      assert.equal((d as { force?: boolean }).force, undefined, 'a plain write: nothing is replaced');
    });
  }
}
