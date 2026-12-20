// tests/write-draft-links.test.ts — a DRAFT.md that links out of .paper/ stops a
// write before anything is asked of a model, whatever its section's status.
//
// Git keeps symbolic links, so a paper someone shares can carry
// `.paper/sections/01-x/DRAFT.md -> ../../../../notes.md`. No read follows it
// (tests/paper-read-links.test.ts). A write reads each section's DRAFT.md to
// tell a draft someone wrote from text no one wrote, and that read refuses the
// link up front, in every section, before the first model call. A read made
// only where the draft changes the section's verb (planned and writing)
// skipped a drafted section's link instead: a wave write drafted the other
// sections around it, and `write N --force` on it sent a billed request, and
// wrote a cost line, before the refusal came at the read of its .bak.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _setGeneratorForTest, type Generator } from '../bin/lib/anthropic.js';
import { PaperLinkError } from '../bin/lib/atomic-write.js';
import { drafterReads, drafterRequest } from '../bin/lib/drafter-request.js';
import { lastCheckedOutline } from '../bin/lib/outline-read.js';
import { writeOutline, type Outline } from '../bin/lib/outline-store.js';
import { renderPlan } from '../bin/lib/plan-store.js';
import { resolveNextAction } from '../bin/lib/router.js';
import { initState } from '../bin/lib/state.js';
import { scriptedCli } from './lib/cli-env.js';
import { runWrite, useWriteHarness } from './lib/write-harness.js';

const TRAP = fileURLToPath(new URL('./lib/trap-generator.ts', import.meta.url));
const SECRET = 'H7F-SECRET-NEVER-READ-5c1e';

const OUTLINE: Outline = {
  title: 'Social Media and Adolescent Anxiety',
  thesis: 'The association is real; the causal case is weak.',
  sections: [
    { n: 1, slug: 'evidence', title: 'What the Evidence Shows', purpose: 'Survey the cohort studies.', depends_on: [], word_target: 400, assigned_sources: ['hayes2020'], counterargument: false },
    { n: 2, slug: 'sleep', title: 'Sleep as a Mediator', purpose: 'Sleep carries part of the effect.', depends_on: [], word_target: 400, assigned_sources: ['hayes2020'], counterargument: false },
  ],
};

/** Every status a section's plan can hold, split by whether the draft changes what write does with it. */
const DRAFTED = ['stub', 'written', 'verifying', 'verified', 'failed', 'unverifiable'] as const;
const UNDRAFTED = ['planned', 'writing'] as const;

const sectionDir = (root: string, n: number): string => join(root, '.paper', 'sections', `0${n}-${OUTLINE.sections[n - 1]!.slug}`);
const planFile = (root: string, n: number): string => join(sectionDir(root, n), 'PLAN.md');
const draftFile = (root: string, n: number): string => join(sectionDir(root, n), 'DRAFT.md');
const costsFile = (root: string): string => join(root, '.paper', 'COSTS.jsonl');

interface LinkedPaper { root: string; outside: string }

/**
 * A two-section paper. Section 1 has a PLAN.md of status `status` and a
 * DRAFT.md that is a link to a file outside the paper; section 2 is planned
 * and has no draft, so a wave write has something it could draft.
 */
async function paper(status: string): Promise<LinkedPaper> {
  const base = mkdtempSync(join(tmpdir(), 'pensmith-draft-links-'));
  const root = join(base, 'paper');
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  writeFileSync(join(root, '.paper', 'LIBRARY.json'), JSON.stringify({
    $schemaVersion: 2, researched_at: '2026-11-01T00:00:00.000Z',
    entries: [{
      id: 'hayes2020', type: 'article-journal', title: 'Daily Social Media Use and Anxiety in a Cohort of Adolescents',
      author: [{ family: 'Hayes', given: 'A.' }], issued: { 'date-parts': [[2020]] }, 'container-title': 'Journal of Adolescent Health',
      DOI: '10.1000/hayes2020', abstract: 'Daily use predicted later anxiety symptoms.',
      custom: { identities: ['doi:10.1000/hayes2020'], added_at: '2026-11-01T00:00:00.000Z' },
    }],
  }));
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'),
    '@article{hayes2020,\n  title = {Daily Social Media Use and Anxiety in a Cohort of Adolescents},\n  author = {Hayes, A.},\n  year = {2020},\n  doi = {10.1000/hayes2020}\n}\n');
  await writeOutline(root, OUTLINE);
  for (const s of OUTLINE.sections) {
    const plan = renderPlan(
      { n: s.n, slug: s.slug, title: s.title, depends_on: [], purpose: s.purpose, word_target: s.word_target, assigned_sources: s.assigned_sources },
      { assigned_sources: ['hayes2020'], claims: [{ claim: 'Daily use predicts later anxiety.', sources: ['hayes2020'] }], brief: 'Set out what the cohort studies show.', voice: 'plain' },
    );
    writeFileSync(planFile(root, s.n), s.n === 1 ? plan.replace('status: planned', `status: ${status}`) : plan);
  }
  const outside = join(base, 'private-notes.md');
  writeFileSync(outside, `My private notes ${SECRET}.\n`);
  symlinkSync(relative(sectionDir(root, 1), outside), draftFile(root, 1));
  return { root, outside };
}

/** What a refused write must leave as it was: the plans, the absent drafts, the ledger, the linked file. */
function snapshot({ root, outside }: LinkedPaper): string {
  return JSON.stringify([
    readFileSync(planFile(root, 1), 'utf8'), readFileSync(planFile(root, 2), 'utf8'),
    existsSync(draftFile(root, 2)), existsSync(`${draftFile(root, 1)}.bak`), existsSync(costsFile(root)),
    readFileSync(outside, 'utf8'),
  ]);
}

function assertLinkRefusal(e: unknown): true {
  assert.ok(e instanceof PaperLinkError, `a refusal of the link, not ${String(e)}`);
  assert.match(e.message, /DRAFT\.md/);
  assert.match(e.message, /symbolic link/);
  assert.ok(!e.message.includes(SECRET), 'the refusal does not quote the linked file');
  return true;
}

interface Call { user: string }

/** A drafter that answers every request with a draft citing hayes2020, and counts them. */
function drafter(calls: Call[]): Generator {
  return {
    async generate(req) {
      calls.push({ user: req.messages.at(-1)!.content });
      return {
        text: JSON.stringify({ draft: 'Daily use predicted later anxiety in a large cohort [@hayes2020].', gaps: [] }),
        model: req.model, stop: 'complete', stopReason: 'end_turn',
        usage: [{ model: req.model, inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      };
    },
  };
}

const io = useWriteHarness();

for (const status of [...DRAFTED, ...UNDRAFTED]) {
  test(`the request for a ${status} section whose DRAFT.md links out of .paper/ is refused before it is made, with and without --force`, async () => {
    const p = await paper(status);
    const before = snapshot(p);
    for (const force of [false, true]) {
      await assert.rejects(
        drafterRequest(p.root, 1, 'evidence', force, drafterReads(p.root, lastCheckedOutline(p.root))),
        assertLinkRefusal,
        `force=${force}`,
      );
    }
    assert.equal(snapshot(p), before, 'nothing was changed');
  });

  for (const force of [false, true]) {
    test(`a wave write${force ? ' --force' : ''} stops on a ${status} section whose DRAFT.md links out of .paper/: nothing is drafted, no model is asked`, async () => {
      const p = await paper(status);
      const before = snapshot(p);
      const calls: Call[] = [];
      _setGeneratorForTest(drafter(calls));
      await assert.rejects(runWrite(p.root, { 'max-parallel': '1', force }), assertLinkRefusal);
      assert.equal(calls.length, 0, 'the drafter was never asked, for the section after the link or any other');
      assert.equal(snapshot(p), before, 'section 2 was not drafted, and no cost line was written');
      assert.equal(io.stderr.includes(SECRET), false);
    });
  }

  test(`write 1 --force on a ${status} section whose DRAFT.md links out of .paper/ is refused before its request is sent`, async () => {
    const p = await paper(status);
    const before = snapshot(p);
    const calls: Call[] = [];
    _setGeneratorForTest(drafter(calls));
    await assert.rejects(runWrite(p.root, { n: 1, force: true }), assertLinkRefusal);
    assert.equal(calls.length, 0, 'the plan and the sources were not sent');
    assert.equal(snapshot(p), before, 'no cost line, no backup, nothing written through the link');
  });
}

// What the write reads in every section, the router reads only where the draft
// decides the verb (planned and writing). Reading it everywhere would make
// bare `pensmith`, `next --json` and `--dry-run` refuse a paper whose drafted
// section carries a link, which they have never done: the next step they name
// for it is verify, and verify is what refuses the link.
for (const [status, verb] of [['stub', 'plan'], ['written', 'verify'], ['verifying', 'verify'], ['verified', 'verify'], ['failed', 'verify'], ['unverifiable', 'verify']] as const) {
  test(`the router routes a ${status} section whose DRAFT.md links out of .paper/ as any ${status} section: a link in a draft that decides nothing does not stop it`, async () => {
    const p = await paper(status);
    const decision = await resolveNextAction(p.root, { quiet: true });
    assert.equal(decision.verb, verb, JSON.stringify(decision));
    assert.equal((decision as { n?: number }).n, 1);
  });
}

for (const status of UNDRAFTED) {
  test(`the router refuses a ${status} section whose DRAFT.md links out of .paper/: there the draft decides between write and verify`, async () => {
    const p = await paper(status);
    await assert.rejects(resolveNextAction(p.root, { quiet: true }), assertLinkRefusal);
  });
}

// The words a person sees: through the real CLI, with a model that must never be asked.
for (const [status, args] of [['verified', ['write']], ['written', ['write', '1', '--force']]] as const) {
  test(`pensmith ${args.join(' ')} with a ${status} section whose DRAFT.md links out of .paper/ is refused (exit 2) and names the file`, async () => {
    const p = await paper(status);
    const before = snapshot(p);
    const trapLog = join(mkdtempSync(join(tmpdir(), 'pensmith-draft-links-trap-')), 'asked.log');
    const r = scriptedCli(TRAP, { PENSMITH_TRAP_LOG: trapLog })(p.root, args);
    const out = `${r.stdout}${r.stderr}`;
    assert.equal(r.status, 2, out);
    assert.match(r.stderr, /refused to read .*DRAFT\.md.*symbolic link/, out);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'a refusal, not a stack trace');
    assert.ok(!out.includes(SECRET), out);
    assert.equal(existsSync(trapLog), false, 'the model was never asked');
    assert.equal(snapshot(p), before);
  });
}
