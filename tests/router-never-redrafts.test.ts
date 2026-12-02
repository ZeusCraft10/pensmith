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
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveNextAction, type RouterDecision } from '../bin/lib/router.js';
import { computeDraftHash } from '../bin/lib/draft-hash.js';
import { writeVerificationFixture, type VerificationSpec } from './lib/verification-fixture.js';
import { isolatedCliEnv } from './lib/cli-env.js';

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

/** Run `fn` with `vars` set (undefined unsets), then restore them. */
async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const saved = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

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

function cli(root: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd: root,
    env: isolatedCliEnv({ PENSMITH_NO_LLM: '1', ANTHROPIC_API_KEY: undefined, PENSMITH_TEST_CASSETTES: '1' }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

test('bare pensmith, run again and again on a hand-written uncited draft, never replaces it', () => {
  // The user wrote the section themselves; the real verify fails it as uncited.
  const root = paper(USER_DRAFT, 'written', null);
  const draftPath = join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');
  const verify = cli(root, ['verify', '1']);
  assert.equal(verify.status, 2, verify.stdout + verify.stderr);
  assert.match(readFileSync(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'), 'utf8'), /cites none of its assigned sources/);

  for (let lap = 0; lap < 3; lap++) {
    const r = cli(root, []);
    assert.equal(readFileSync(draftPath, 'utf8'), USER_DRAFT, `lap ${lap}: the user's draft is still DRAFT.md\n${r.stdout}${r.stderr}`);
    assert.equal(existsSync(`${draftPath}.bak`), false, `lap ${lap}: nothing moved it aside`);
    assert.match(r.stdout + r.stderr, /attention/, `lap ${lap}: bare pensmith stops and says the section needs attention`);
  }
});
