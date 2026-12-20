// tests/usage-errors-exit2.test.ts — a usage mistake is a refusal (exit 2), never a crash.
//
// `plan 0` and `plan 1.5` threw a plain Error (a stack trace, exit 1, the
// code for an unexpected crash), `plan abc` dropped the argument and planned
// the router's next section, `new --answers <a folder>` crashed with EISDIR,
// an invalid --slug crashed in validateSlug, and one PLAN.md with a `wave:`
// below its dependency's aborted the whole wave write, independent sections
// included. `plan N --research` ran no search at all, said "--research
// applied: 0 hit(s)", and wrote a RESEARCH.md the router then read as
// research done. A --slug longer than an outline takes crashed plan and
// verify with ENAMETOOLONG, `write --max-parallel abc` (or 0, -3, 2.5) ran
// the default without a word and `1e2` ran a hundred sections at once, and
// `wave: 99999999999` in one PLAN.md ran write out of memory.
//
// Now each is one line on stderr and exit 2, a bad wave override fails only
// its own section (and those that depend on it), a huge one is just a late
// wave, and `plan --research` is refused, writing nothing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writeOutline, type Outline } from '../bin/lib/outline-store.js';
import { renderPlan } from '../bin/lib/plan-store.js';
import { initState } from '../bin/lib/state.js';
import { runCli } from './lib/export-fixture.js';

const OUTLINE: Outline = {
  title: 'Arrays and Mass',
  thesis: 'Both matter.',
  sections: [
    { n: 1, slug: 'arrays', title: 'Arrays', purpose: 'Arrays.', depends_on: [], word_target: 300, assigned_sources: ['a2020'], counterargument: false },
    { n: 2, slug: 'mass', title: 'Mass', purpose: 'Mass.', depends_on: ['arrays'], word_target: 300, assigned_sources: ['a2020'], counterargument: false },
  ],
};

async function paper(planned: boolean): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-usage-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  writeFileSync(join(root, '.paper', 'LIBRARY.json'), JSON.stringify({
    $schemaVersion: 2, researched_at: '2026-11-01T00:00:00.000Z',
    entries: [{
      id: 'a2020', type: 'article-journal', title: 'Arrays in Physics', author: [{ family: 'Doe', given: 'J.' }], issued: { 'date-parts': [[2020]] },
      DOI: '10.1000/a2020', custom: { identities: ['doi:10.1000/a2020'], added_at: '2026-11-01T00:00:00.000Z' },
    }],
  }));
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), '@article{a2020, title={Arrays in Physics}, author={Doe, J.}, year={2020}, doi={10.1000/a2020}}\n');
  await writeOutline(root, OUTLINE);
  if (planned) {
    for (const s of OUTLINE.sections) {
      writeFileSync(
        join(root, '.paper', 'sections', `0${s.n}-${s.slug}`, 'PLAN.md'),
        renderPlan(
          { n: s.n, slug: s.slug, title: s.title, depends_on: s.depends_on, purpose: s.purpose, word_target: s.word_target, assigned_sources: s.assigned_sources },
          { assigned_sources: ['a2020'], claims: [{ claim: `${s.title} matter.`, sources: ['a2020'] }], brief: `Write about ${s.slug}.`, voice: 'plain' },
        ),
      );
    }
  }
  return root;
}

function refused(r: { status: number | null; stdout: string; stderr: string }, why: RegExp): void {
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, why);
  assert.doesNotMatch(r.stderr, /\n\s+at .+:\d+:\d+/, `no stack trace:\n${r.stderr}`);
}

test('plan with a section number that is not a positive integer is refused with exit 2, never run for another section', async () => {
  const root = await paper(false);
  for (const bad of ['0', '1.5', 'abc']) {
    const r = runCli(['plan', bad, '--yolo'], root);
    refused(r, /<n> must be a positive integer/);
    assert.match(readFileSync(join(root, '.paper', 'sections', '01-arrays', 'PLAN.md'), 'utf8'), /status: stub/, `plan ${bad} planned nothing`);
  }
});

test('an invalid --slug is refused with exit 2, not a crash in the path helper', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-usage-nooutline-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  for (const args of [['write', '1', '--slug', '../../x'], ['plan', '1', '--slug', 'Intro'], ['verify', '1', '--slug', '../../x']]) {
    refused(runCli(args, root), /--slug/);
  }
  assert.equal(existsSync(join(root, '..', 'x')), false);

  // A slug longer than an outline may hold names a folder no outline could
  // register, and a long enough one crashed plan and verify in mkdir and
  // lstat with a stack trace (ENAMETOOLONG); verify did so inside Claude Code
  // too.
  for (const length of [65, 300]) {
    for (const verb of ['plan', 'write', 'verify']) {
      const r = runCli([verb, '1', '--slug', 'a'.repeat(length)], root);
      refused(r, /--slug is longer than 64 characters/);
      assert.equal(r.stderr.trim().split('\n').length, 1, `${verb} with a ${length}-letter slug refuses in one line:\n${r.stderr}`);
    }
  }
  refused(runCli(['verify', '1', '--slug', 'a'.repeat(300)], root, { CLAUDECODE: '1' }), /--slug is longer than 64 characters/);
  assert.equal(existsSync(join(root, '.paper', 'sections')), false, 'no section folder is made for a slug that is too long');

  // 64 letters is the longest slug the engine makes, and it is still taken.
  const longest = 'a'.repeat(64);
  const planned = runCli(['plan', '1', '--slug', longest], root);
  assert.equal(planned.status, 0, planned.stdout + planned.stderr);
  assert.ok(existsSync(join(root, '.paper', 'sections', `01-${longest}`, 'PLAN.md')), 'plan writes the 64-letter section folder');
  for (const verb of ['write', 'verify']) {
    const r = runCli([verb, '1', '--slug', longest], root);
    assert.doesNotMatch(r.stderr, /--slug/, `${verb} takes a 64-letter slug:\n${r.stdout}${r.stderr}`);
    assert.doesNotMatch(r.stderr, /\n\s+at .+:\d+:\d+/, `no stack trace:\n${r.stderr}`);
  }
});

test('a section number above 99 is refused with exit 2, also with --slug and no outline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-usage-over99-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  await initState(root);
  for (const verb of ['plan', 'write', 'verify']) {
    refused(runCli([verb, '100', '--slug', 'x'], root), /<n> must be a positive integer up to 99/);
  }
  assert.equal(existsSync(join(root, '.paper', 'sections')), false, 'no section folder is made');
});

test('new --answers naming a folder is refused with exit 2', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-usage-answers-'));
  mkdirSync(join(root, 'adir'));
  refused(runCli(['new', '--answers', 'adir'], root), /--answers/);
});

test('plan --research is refused (exit 2): no search runs, so nothing claims one did, and research is not marked done', async () => {
  const root = await paper(false);
  const r = runCli(['plan', '1', '--research', 'residual networks'], root);
  refused(r, /research/);
  assert.doesNotMatch(r.stdout + r.stderr, /--research applied/);
  assert.equal(existsSync(join(root, '.paper', 'RESEARCH.md')), false, 'no RESEARCH.md for a search that never ran');
  assert.equal(existsSync(join(root, '.paper', 'sections', '01-arrays', 'RESEARCH-LOG.md')), false);
});

test('a PLAN.md whose wave override is below its dependency fails only its own section; the independent one is drafted', async () => {
  const root = await paper(true);
  const mass = join(root, '.paper', 'sections', '02-mass', 'PLAN.md');
  writeFileSync(mass, readFileSync(mass, 'utf8').replace('status: planned', 'status: planned\nwave: 1'));
  const r = runCli(['write', '--yolo'], root);
  assert.equal(r.status, 2, `a refusal for that section, not a crash:\n${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stderr, /\n\s+at .+:\d+:\d+/, `no stack trace:\n${r.stderr}`);
  assert.ok(existsSync(join(root, '.paper', 'sections', '01-arrays', 'DRAFT.md')), `section 1 is drafted:\n${r.stdout}${r.stderr}`);
  assert.equal(existsSync(join(root, '.paper', 'sections', '02-mass', 'DRAFT.md')), false);
  assert.match(r.stdout + r.stderr, /mass[\s\S]*wave/);
});

test('a PLAN.md whose wave override is huge is drafted in that wave; write does not run out of memory', async () => {
  const root = await paper(true);
  const mass = join(root, '.paper', 'sections', '02-mass', 'PLAN.md');
  writeFileSync(mass, readFileSync(mass, 'utf8').replace('status: planned', 'status: planned\nwave: 99999999999'));
  const r = runCli(['write'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const slug of ['01-arrays', '02-mass']) {
    assert.ok(existsSync(join(root, '.paper', 'sections', slug, 'DRAFT.md')), `${slug} is drafted:\n${r.stdout}${r.stderr}`);
  }
  const events = r.stdout.trim().split('\n').map((line) => JSON.parse(line) as { event: string; wave: number; section?: string });
  const started = events.filter((e) => e.event === 'section_start').map((e) => [e.section, e.wave]);
  assert.deepEqual(started, [['arrays', 1], ['mass', 99999999999]]);
  const completed = events.filter((e) => e.event === 'wave_complete').map((e) => e.wave);
  assert.deepEqual(completed, [1, 99999999999]);
});

test('a PLAN.md whose wave override is no whole wave number fails its own section, and the one that depends on it is not drafted beside it', async () => {
  const withWave = async (slug: string, wave: string): Promise<{ root: string; r: ReturnType<typeof runCli> }> => {
    const root = await paper(true);
    const plan = join(root, '.paper', 'sections', slug, 'PLAN.md');
    writeFileSync(plan, readFileSync(plan, 'utf8').replace('status: planned', `status: planned\nwave: ${wave}`));
    return { root, r: runCli(['write', '--yolo'], root) };
  };
  const drafted = (root: string, slug: string): boolean => existsSync(join(root, '.paper', 'sections', slug, 'DRAFT.md'));

  // Nothing depends on it: only that section fails, and the other is drafted.
  const alone = await withWave('02-mass', '1000000000000000000000');
  assert.equal(alone.r.status, 2, `a refusal for that section, not a crash:\n${alone.r.stdout}${alone.r.stderr}`);
  assert.doesNotMatch(alone.r.stderr, /\n\s+at .+:\d+:\d+/, `no stack trace:\n${alone.r.stderr}`);
  assert.ok(drafted(alone.root, '01-arrays'), `section 1 is drafted:\n${alone.r.stdout}${alone.r.stderr}`);
  assert.equal(drafted(alone.root, '02-mass'), false);
  assert.match(alone.r.stdout + alone.r.stderr, /mass[\s\S]*not a wave a section can be written in/);

  // Another section depends on it: both are left undrafted, not drafted in one wave.
  for (const wave of ['9007199254740992', '9007199254740991']) {
    const first = await withWave('01-arrays', wave);
    assert.equal(first.r.status, 2, `${wave}:\n${first.r.stdout}${first.r.stderr}`);
    assert.equal(drafted(first.root, '01-arrays'), false, wave);
    assert.equal(drafted(first.root, '02-mass'), false, `${wave}: mass is blocked, not drafted in arrays' wave:\n${first.r.stdout}`);
    assert.doesNotMatch(first.r.stderr, /\n\s+at .+:\d+:\d+/, `no stack trace:\n${first.r.stderr}`);
    assert.match(first.r.stdout + first.r.stderr, /arrays[\s\S]*wave/);
  }
});

test('write --max-parallel that is not a whole number from 1 to 99 is refused with exit 2, in a terminal and inside Claude Code', async () => {
  const root = await paper(true);
  for (const env of [{}, { CLAUDECODE: '1' }]) {
    const spellings = [...['abc', '0', '-3', '2.5', '1e2', '100', ''].map((v) => ['--max-parallel', v]), ['--max-parallel=-3']];
    for (const spelling of spellings) {
      const label = `${JSON.stringify(spelling)} ${JSON.stringify(env)}`;
      const r = runCli(['write', ...spelling], root, env);
      refused(r, /--max-parallel takes a whole number from 1 to 99/);
      assert.equal(r.stderr.trim().split('\n').length, 1, `${label} refuses in one line:\n${r.stderr}`);
      assert.equal(r.stdout, '', `${label} starts no section:\n${r.stdout}`);
    }
  }
  for (const slug of ['01-arrays', '02-mass']) {
    assert.equal(existsSync(join(root, '.paper', 'sections', slug, 'DRAFT.md')), false, `${slug} is not drafted`);
  }

  for (const args of [['--max-parallel', '1'], ['--max-parallel=2'], ['--max-parallel', '99']]) {
    const ok = await paper(true);
    const r = runCli(['write', ...args], ok);
    assert.equal(r.status, 0, `${args.join(' ')} runs:\n${r.stdout}${r.stderr}`);
    assert.ok(existsSync(join(ok, '.paper', 'sections', '02-mass', 'DRAFT.md')), `${args.join(' ')} drafts the sections`);
  }
});
