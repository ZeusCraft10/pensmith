// tests/outline-stable-folders.test.ts — a new outline never orphans a section's work.
//
// `outline --force` numbered the new outline 1..N and derived each folder
// from the new number, so a section that kept its slug but moved (an
// introduction added before it) got a fresh stub folder, and its planned,
// written or verified folder was reported as "not a section of the outline
// any more ... nothing reads it". The paper lost the work from the pipeline
// and paid to plan and draft it again, against the stable-folder decision
// (PRD §17: add 03b-validity-threats/ rather than renumbering).
//
// Now a section whose slug the outline keeps keeps its folder, a section
// added after every kept one takes its plain number when that keeps the
// folders in order, one inserted among them takes the number of the section
// before it with the next letter (01b-…), and the approval of a new outline
// names any section with work in it that it drops.

import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _setGeneratorForTest, type Generator } from '../bin/lib/anthropic.js';
import { initState } from '../bin/lib/state.js';
import { parseFrontmatter } from '../bin/lib/frontmatter.js';
import { recordedSectionDecision, resolveNextAction } from '../bin/lib/router.js';
import { sectionDraft, sectionPlan } from '../bin/lib/paths.js';
import { assignFolders } from '../bin/lib/outline-store.js';
import { writeVerificationFixture } from './lib/verification-fixture.js';
import { runCli } from './lib/export-fixture.js';

type Section = { slug: string; title: string; purpose: string; depends_on: string[]; word_target: number; assigned_sources: string[]; counterargument: boolean };
const sec = (slug: string, title: string, depends_on: string[] = []): Section =>
  ({ slug, title, purpose: `${title}.`, depends_on, word_target: 400, assigned_sources: ['lecun2015'], counterargument: false });
const proposal = (...sections: Section[]): unknown => ({ title: 'Deep Learning in Vision', thesis: 'It works.', sections });

const BACKGROUND = sec('background', 'Background');
const RESIDUAL = sec('residual', 'Residual Networks', ['background']);

async function paper(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-outline-folders-'));
  const pdir = join(root, '.paper');
  mkdirSync(pdir, { recursive: true });
  await initState(root);
  writeFileSync(join(pdir, 'PROJECT.md'), '# p\n\n## Assignment\n\nWrite a literature review on deep learning in vision.\n');
  writeFileSync(join(pdir, 'INTAKE.json'), JSON.stringify({
    $schemaVersion: 1, topic: 'deep learning in vision', discipline: 'computer-science', length_words: 1500,
    citation_style: 'apa', audience: 'undergraduates', counterargument: 'optional',
  }));
  writeFileSync(join(pdir, 'LIBRARY.json'), JSON.stringify({
    $schemaVersion: 2, researched_at: '2026-11-01T00:00:00.000Z',
    entries: [{
      id: 'lecun2015', type: 'article-journal', title: 'Deep learning', author: [{ family: 'LeCun', given: 'Yann' }], issued: { 'date-parts': [[2015]] },
      DOI: '10.1038/nature14539', custom: { identities: ['doi:10.1038/nature14539'], added_at: '2026-11-01T00:00:00.000Z' },
    }],
  }));
  writeFileSync(join(pdir, 'CITATIONS.bib'), '@article{lecun2015, title={Deep learning}, author={LeCun, Yann}, year={2015}, doi={10.1038/nature14539}}\n');
  return root;
}

function answering(answers: unknown[]): Generator {
  return {
    async generate(req) {
      return {
        text: JSON.stringify(answers.shift()), model: req.model, stop: 'complete', stopReason: 'end_turn',
        usage: [{ model: req.model, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }],
      };
    },
  };
}

let prevCwd = '';
const ENV = ['PENSMITH_NO_LLM', 'ANTHROPIC_API_KEY', 'PENSMITH_OFFLINE'];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  prevCwd = process.cwd();
  for (const k of ENV) saved[k] = process.env[k];
  delete process.env['PENSMITH_NO_LLM'];
  delete process.env['PENSMITH_OFFLINE'];
  process.env['ANTHROPIC_API_KEY'] = 'sk-ant-test-not-sent';
});
afterEach(() => {
  _setGeneratorForTest(null);
  process.chdir(prevCwd);
  process.exitCode = 0;
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

/** Run `pensmith outline` with `args`, capturing stderr. */
async function runOutline(root: string, args: Record<string, unknown>): Promise<{ res: Record<string, unknown>; stderr: string }> {
  const { outlineCommand } = await import('../bin/cli/outline.js');
  process.chdir(root);
  const errors: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  const out = process.stdout.write.bind(process.stdout);
  process.stderr.write = ((s: string) => { errors.push(String(s)); return true; }) as typeof process.stderr.write;
  process.stdout.write = ((s: string) => { errors.push(String(s)); return true; }) as typeof process.stdout.write;
  try {
    const res = (await (outlineCommand.run as (c: { args: Record<string, unknown> }) => Promise<Record<string, unknown>>)({ args: { yolo: false, force: false, ...args } })) ?? {};
    return { res: { ...res, exitCode: process.exitCode ?? 0 }, stderr: errors.join('') };
  } finally {
    process.stderr.write = write;
    process.stdout.write = out;
  }
}

const sectionsOf = (root: string): string[] => readdirSync(join(root, '.paper', 'sections')).sort();
const statusIn = (root: string, folder: string): unknown =>
  parseFrontmatter(readFileSync(join(root, '.paper', 'sections', folder, 'PLAN.md'), 'utf8')).frontmatter['status'];

/** Section 1 'background' verified (PLAN, DRAFT, VERIFICATION) and section 2 'residual' planned, in their folders. */
async function verifiedBackground(root: string): Promise<string> {
  _setGeneratorForTest(answering([proposal(BACKGROUND, RESIDUAL)]));
  assert.equal((await runOutline(root, { yolo: true })).res['ok'], true);
  assert.deepEqual(sectionsOf(root), ['01-background', '02-residual']);
  const dir = join(root, '.paper', 'sections', '01-background');
  const draft = 'Deep networks learn layered features [@lecun2015].\n';
  writeFileSync(join(dir, 'DRAFT.md'), draft);
  writeFileSync(join(dir, 'PLAN.md'), readFileSync(join(dir, 'PLAN.md'), 'utf8').replace('status: stub', 'status: verified'));
  writeVerificationFixture(dir, { n: 1, slug: 'background', draft, assignedSources: ['lecun2015'] });
  const residual = join(root, '.paper', 'sections', '02-residual', 'PLAN.md');
  writeFileSync(residual, readFileSync(residual, 'utf8').replace('status: stub', 'status: planned'));
  return draft;
}

test('a section added before a verified one leaves the verified section in its folder, and the new one gets a letter-suffixed folder', async () => {
  const root = await paper();
  const draft = await verifiedBackground(root);
  _setGeneratorForTest(answering([proposal(sec('introduction', 'Introduction'), BACKGROUND, RESIDUAL)]));
  const { res, stderr } = await runOutline(root, { yolo: true, force: true });
  assert.equal(res['ok'], true, stderr);
  assert.doesNotMatch(stderr, /not a section of the outline any more/, 'nothing is orphaned');

  assert.deepEqual(sectionsOf(root), ['00b-introduction', '01-background', '02-residual']);
  assert.equal(statusIn(root, '01-background'), 'verified', 'the verified section keeps its folder and its status');
  assert.equal(statusIn(root, '02-residual'), 'planned');
  assert.equal(statusIn(root, '00b-introduction'), 'stub');
  // Every verb finds a section's folder by the outline: background is now §2.
  assert.equal(sectionDraft(2, 'background', root), join(root, '.paper', 'sections', '01-background', 'DRAFT.md'));
  assert.equal(readFileSync(sectionDraft(2, 'background', root), 'utf8'), draft);
  assert.equal(sectionPlan(1, 'introduction', root), join(root, '.paper', 'sections', '00b-introduction', 'PLAN.md'));
  const next = await resolveNextAction(root);
  assert.deepEqual({ verb: next.verb, n: (next as { n?: number }).n }, { verb: 'plan', n: 1 }, JSON.stringify(next));
  // Its verdicts still stand: the record is the section's (its slug and its
  // folder), so a new number does not send it back to verify.
  assert.equal(recordedSectionDecision(root, { n: 2, slug: 'background' }, 'verified', ['lecun2015']), null);
});

test('a section inserted between two takes the number of the one before it and the next letter; one added at the end takes its own number', async () => {
  const root = await paper();
  await verifiedBackground(root);
  _setGeneratorForTest(answering([proposal(BACKGROUND, sec('methods', 'Methods', ['background']), RESIDUAL, sec('outlook', 'Outlook'))]));
  const { res, stderr } = await runOutline(root, { yolo: true, force: true });
  assert.equal(res['ok'], true, stderr);
  assert.deepEqual(sectionsOf(root), ['01-background', '01b-methods', '02-residual', '04-outlook']);
  assert.equal(statusIn(root, '01-background'), 'verified');
  assert.equal(sectionPlan(3, 'residual', root), join(root, '.paper', 'sections', '02-residual', 'PLAN.md'));
  assert.equal(statusIn(root, '02-residual'), 'planned');
});

test('every section inserted before a kept one takes a letter, so the folders keep the reader\'s order', () => {
  const sorted = (dirs: string[]): string[] => [...dirs].sort();
  // Two in a row before a kept section: both letters, never a plain number that sorts after it.
  const two = assignFolders(
    [{ n: 1, slug: 'a' }, { n: 2, slug: 'x' }, { n: 3, slug: 'y' }, { n: 4, slug: 'b' }],
    new Map([['a', '01-a'], ['b', '02-b']]), [],
  );
  assert.deepEqual(two, ['01-a', '01b-x', '01c-y', '02-b']);
  assert.deepEqual(sorted(two), two);
  // Added at the end, but its number would sort before a kept folder's: a letter after that folder.
  const end = assignFolders([{ n: 1, slug: 'a' }, { n: 2, slug: 'b' }, { n: 3, slug: 'z' }], new Map([['a', '01-a'], ['b', '05-b']]), []);
  assert.deepEqual(end, ['01-a', '05-b', '05b-z']);
  // A fresh outline, and one added at the end after the kept folders, keep plain numbers.
  assert.deepEqual(assignFolders([{ n: 1, slug: 'a' }, { n: 2, slug: 'b' }], new Map(), []), ['01-a', '02-b']);
  assert.deepEqual(assignFolders([{ n: 1, slug: 'a' }, { n: 2, slug: 'b' }, { n: 3, slug: 'c' }], new Map([['a', '01-a'], ['b', '02-b']]), []),
    ['01-a', '02-b', '03-c']);
});

test('the approval of a new outline names a section with work in it that the outline drops', async () => {
  const root = await paper();
  await verifiedBackground(root);
  // No terminal: the proposal waits for the person's answer (exit 3).
  const residualOnly = { ...RESIDUAL, depends_on: [] };
  _setGeneratorForTest(answering([proposal(sec('introduction', 'Introduction'), residualOnly)]));
  const { res, stderr } = await runOutline(root, { force: true });
  assert.equal(res['exitCode'], 3, stderr);
  const pending = JSON.parse(readFileSync(join(root, '.paper', 'gates', readdirSync(join(root, '.paper', 'gates'))[0]!), 'utf8')) as { summary: string };
  assert.match(pending.summary, /background/, pending.summary);
  assert.match(pending.summary, /verified/);
  assert.ok(existsSync(join(root, '.paper', 'sections', '01-background', 'DRAFT.md')));
});

// A plain `pensmith outline` re-saves the stored OUTLINE.json. Each section
// keeps the folder it records, even where a list repeats a slug and the
// by-slug lookup holds only the last folder. (An OUTLINE.json that repeats a
// slug is refused when it is read, so this is the folder lookup on its own.)
test('a re-saved outline keeps each section\'s own recorded folder, even where OUTLINE.json repeats a slug', () => {
  assert.deepEqual(
    assignFolders([{ n: 1, slug: 'a', dir: '01-a' }, { n: 2, slug: 'a', dir: '02-a' }], new Map([['a', '02-a']]), ['01-a', '02-a']),
    ['01-a', '02-a'],
  );
  // A recorded folder of another slug is not the section's: it is looked up as usual.
  assert.deepEqual(assignFolders([{ n: 1, slug: 'a', dir: '01-b' }], new Map([['a', '03-a']]), []), ['03-a']);
});

test('`pensmith outline` refuses an OUTLINE.json that repeats a slug, saves nothing and orphans no folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-outline-dup-slug-'));
  const pdir = join(root, '.paper');
  mkdirSync(join(pdir, 'sections', '01-a'), { recursive: true });
  mkdirSync(join(pdir, 'sections', '02-a'), { recursive: true });
  const section = (n: number, dir: string): Record<string, unknown> =>
    ({ n, slug: 'a', title: 'A', purpose: 'A.', depends_on: [], word_target: 300, assigned_sources: [], counterargument: false, dir });
  writeFileSync(join(pdir, 'OUTLINE.json'), JSON.stringify({
    $schemaVersion: 1, title: 'T', thesis: '', sections: [section(1, '01-a'), section(2, '02-a')], outline_md_sha256: 'x',
  }));
  const before = readFileSync(join(pdir, 'OUTLINE.json'), 'utf8');
  const r = runCli(['outline'], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /OUTLINE\.json: .*the slug a is used twice/, r.stderr);
  assert.doesNotMatch(r.stderr, /not a section of the outline any more/, r.stderr);
  assert.equal(readFileSync(join(pdir, 'OUTLINE.json'), 'utf8'), before, 'OUTLINE.json is not saved again');
  assert.ok(!existsSync(join(pdir, 'OUTLINE.md')), 'no OUTLINE.md is rendered from it');
  assert.deepEqual(readdirSync(join(pdir, 'sections')).sort(), ['01-a', '02-a'], 'both folders stay');
});
