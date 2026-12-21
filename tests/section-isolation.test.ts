// tests/section-isolation.test.ts — re-doing one section never touches another.
//
// Section-as-phase is the load-bearing design choice: each section has its own
// folder, and re-doing section 3 (plan --revise, write, verify) must leave
// every file of sections 1, 2, 4 and 5, and every paper-wide file but the
// paper's own logs, exactly as they were. This used to be checked by running
// `plan 3` in a folder with no outline, where the CLI wrote a new
// 03-placeholder folder, so the other sections stayed untouched trivially.
// Now a real five-section paper is planned, drafted and verified by the CLI,
// the middle section is re-done through the real verbs, and every file is
// hashed before and after each step. A section verb whose section is not in
// the outline is refused instead of inventing a folder.
//
// The strict section path helpers also reject a slug that is not kebab-case.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { issueAgentAction } from '../bin/lib/actions/store.js';
import { numberOutline, writeOutline } from '../bin/lib/outline-store.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { lastCheckedOutline } from '../bin/lib/outline-read.js';
import { renderPlan, sectionEntry } from '../bin/lib/plan-store.js';
import { scriptedCli } from './lib/cli-env.js';
import type { CliOutput } from './lib/export-fixture.js';
import { fileHashes } from './lib/files.js';
import { bibEntry, corpusEntries, FABRICATED_BIB, VISIBLE_ISLANDS_BIB } from './lib/verify-cli.js';

test('section-isolation: slug regex ^[a-z0-9-]+$ is enforced by strict path helpers (T-3-12, ARCH-02)',
  async () => {
    // The strict section/* helpers (sectionPlan / sectionDraft /
    // sectionVerification / sectionResearch) feed into strictSectionDir,
    // which calls validateSlug — this is the T-3-12 chokepoint for
    // post-plan callers that hold a kebab-case slug from PlanFrontmatter.
    const { sectionPlan, sectionDraft, sectionVerification, sectionResearch } =
      await import('../bin/lib/paths.js');
    const strict = [sectionPlan, sectionDraft, sectionVerification, sectionResearch];
    for (const fn of strict) {
      assert.throws(
        () => fn(1, '../etc/passwd'),
        /invalid.*slug/i,
        `${fn.name} must throw on path-traversal slug`,
      );
      assert.throws(
        () => fn(1, 'UPPERCASE'),
        /invalid.*slug/i,
        `${fn.name} must throw on uppercase slug`,
      );
      assert.throws(
        () => fn(1, 'has spaces'),
        /invalid.*slug/i,
        `${fn.name} must throw on whitespace-containing slug`,
      );
      // Valid bare slug must not throw:
      assert.doesNotThrow(
        () => fn(1, 'introduction'),
        `${fn.name} must accept valid kebab-case slug`,
      );
    }
  },
);

const GENERATOR = fileURLToPath(new URL('./lib/redo-generator.ts', import.meta.url));

/**
 * The real CLI, on the recorded registry answers, with the scripted model
 * (tests/lib/redo-generator.ts); every run of one test shares a home.
 */
function redoCli(): (root: string, ...args: string[]) => CliOutput {
  const run = scriptedCli(GENERATOR);
  return (root, ...args) => {
    const r = run(root, args);
    return { status: r.status, out: r.stdout + r.stderr };
  };
}

test('a section verb names a section of the outline, or is refused; it never makes up a folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-no-outline-'));
  const cli = redoCli();
  mkdirSync(join(root, '.paper', 'sections', '03-methods'), { recursive: true });
  writeFileSync(join(root, '.paper', 'sections', '03-methods', 'PLAN.md'), '# Methods\n');
  for (const args of [['plan', '3', '--yolo'], ['write', '3'], ['verify', '3'], ['plan', '3', '--revise', '--yolo'], ['ack', '3', 'smith2020', '--reason', 'discussed']]) {
    const r = cli(root, ...args);
    assert.equal(r.status, 2, `${args.join(' ')} with no outline is refused\n${r.out}`);
    assert.match(r.out, /section 3 is not in the outline/, r.out);
    assert.deepEqual(readdirSync(join(root, '.paper', 'sections')), ['03-methods'], `${args.join(' ')} made no folder`);
  }
});

test('with an outline, --slug cannot name a folder the outline does not register', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-slug-outline-'));
  const cli = redoCli();
  await writeOutline(root, numberOutline({
    title: 'Three Sections',
    thesis: 'A section is a phase of the outline.',
    sections: ['intro', 'background', 'methods'].map((slug, i) => ({
      slug, title: slug, purpose: `Section ${i + 1}.`, depends_on: [], word_target: 300,
      assigned_sources: [], counterargument: false,
    })),
  }));
  const sections = join(root, '.paper', 'sections');
  const before = existsSync(sections) ? readdirSync(sections).sort() : [];
  const cases: Array<[string[], RegExp]> = [
    [['plan', '3', '--slug', 'foo', '--yolo'], /--slug foo is not section 3's folder: the outline names it 'methods'/],
    [['write', '3', '--slug', 'foo'], /--slug foo is not section 3's folder/],
    [['verify', '3', '--slug', 'foo'], /--slug foo is not section 3's folder/],
    [['ack', '3', 'smith2020', '--slug', 'foo', '--reason', 'discussed'], /--slug foo is not section 3's folder/],
    // A section the outline does not have is refused even with --slug.
    [['plan', '7', '--slug', 'appendix', '--yolo'], /section 7 is not in the outline \(its sections are 1, 2, 3\)/],
  ];
  for (const [args, reason] of cases) {
    const r = cli(root, ...args);
    assert.equal(r.status, 2, `${args.join(' ')} is refused\n${r.out}`);
    assert.match(r.out, reason, r.out);
    const after = existsSync(sections) ? readdirSync(sections).sort() : [];
    assert.deepEqual(after, before, `${args.join(' ')} made no section folder`);
  }
});

// Five sections, each drawing on one recorded work; the middle one also on a
// DOI no registry holds.
const SECTIONS = [
  { slug: 'arrays', title: 'Array Computing', keys: ['numpy-braced'] },
  { slug: 'encyclopedia', title: 'The DNA Encyclopedia', keys: ['encode-doi'] },
  { slug: 'genomes', title: 'Comparing Genomes', keys: ['salmonella', 'smith2024attention'] },
  { slug: 'mass', title: 'The Higgs Boson Mass', keys: ['higgs-mass'] },
  { slug: 'islands', title: 'Visible Islands', keys: ['leuchtner2022'] },
];

test('re-doing section 3 of 5 (verify, plan --revise, write --force, verify) changes nothing outside section 3', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-section-isolation-'));
  const cli = redoCli();
  const paper = join(root, '.paper');
  // The outline and the library, written by the stores the outline and add verbs use.
  await writeOutline(root, numberOutline({
    title: 'Five Recorded Works',
    thesis: 'Each section draws on its own sources.',
    sections: SECTIONS.map((s, i) => ({
      slug: s.slug, title: s.title, purpose: `Section ${i + 1}.`, depends_on: [], word_target: 300,
      assigned_sources: s.keys, counterargument: false,
    })),
  }));
  const bib = corpusEntries(['numpy-braced', 'encode-doi', 'salmonella', 'higgs-mass']) + '\n' + VISIBLE_ISLANDS_BIB('leuchtner2022') + '\n' + FABRICATED_BIB;
  await updateLibrary(root, (lib, at) => {
    // Research has run, as it has for any paper with sections: the next step asked for is a section's, not research's.
    lib.researched_at = at;
    return importBibliography(lib, bib, at, 'refs.bib');
  });

  // Each section planned, drafted and verified by the real CLI.
  for (const [i] of SECTIONS.entries()) {
    const n = String(i + 1);
    for (const args of [['plan', n, '--yolo'], ['write', n], ['verify', n]]) {
      const r = cli(root, ...args);
      assert.equal(r.status, 0, `${args.join(' ')}\n${r.out}`);
    }
  }

  // The author cites the fabricated work in section 3 by hand.
  const draft3 = join(paper, 'sections', '03-genomes', 'DRAFT.md');
  writeFileSync(draft3, `${readFileSync(draft3, 'utf8').trimEnd()} A later study agrees [@smith2024attention].\n`);

  // The paper's own logs grow with every step. Section 3 has three folders of
  // its own: its files, the work folders of the drafts asked for it, and the
  // engine's records of those requests. Nothing else may change.
  const LOGS = new Set(['COSTS.jsonl', 'SESSION.log', 'EGRESS.log', 'ACTIONS.log', 'APPROVALS.log']);
  const SECTION_3 = [join('sections', '03-genomes'), join('work', 'sections', '03-genomes'), join('actions', 'sections', '03-genomes')];
  const outside = (): Map<string, string> =>
    new Map([...fileHashes(paper)].filter(([p]) => !SECTION_3.some((dir) => p.startsWith(dir + sep)) && !LOGS.has(p)));
  const before = outside();
  assert.ok([...before.keys()].some((p) => p.startsWith(join('sections', '04-mass'))), 'the other sections are part of the snapshot');

  const redo: Array<[string[], number]> = [
    [['verify', '3'], 2],                    // FABRICATED: the section is refused
    [['next', '--json'], 0],                 // asking for the next action writes its line in the trace, and nothing else
    [['plan', '3', '--revise', '--yolo'], 0], // the citation is removed
    [['write', '3', '--force'], 0],           // the section is drafted again
    [['verify', '3'], 0],                    // and verified
  ];
  for (const [args, status] of redo) {
    const r = cli(root, ...args);
    assert.equal(r.status, status, `${args.join(' ')}\n${r.out}`);
    const after = outside();
    for (const [p, h] of before) assert.equal(after.get(p), h, `${args.join(' ')} changed ${p}`);
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort(), `${args.join(' ')} added or removed a file outside section 3`);
  }
  const record = JSON.parse(readFileSync(join(paper, 'sections', '03-genomes', 'VERIFICATION.json'), 'utf8')) as { status: string };
  assert.equal(record.status, 'verified');
  assert.ok(existsSync(join(paper, 'sections', '03-genomes', 'DRAFT.md.bak')), 'write --force kept the earlier draft');
  // The draft was asked for as an action of section 3's own, and its record is kept under section 3's name.
  const records = readdirSync(join(paper, 'actions', 'sections', '03-genomes'));
  assert.equal(records.filter((f) => /^section-drafter-03-genomes-[0-9a-f]{8}\.json$/.test(f)).length, 2, `drafted twice: ${records.join(', ')}`);
});

test('the scripted CLI does not inherit the shell\'s cost cap, contact email or OpenAI key', async () => {
  // A developer's shell used to reach this file's CLI runs: a small
  // PENSMITH_COST_CAP_USD refused every `plan N --yolo` above, and a contact
  // email changed the User-Agent. Set them while the CLI is built and run.
  const shell = { PENSMITH_COST_CAP_USD: '0.000001', PENSMITH_CONTACT_EMAIL: 'dev@example.org', OPENAI_API_KEY: 'sk-dev-shell-not-sent' };
  const saved = Object.fromEntries(Object.keys(shell).map((k) => [k, process.env[k]]));
  Object.assign(process.env, shell);
  try {
    const root = mkdtempSync(join(tmpdir(), 'pensmith-shell-env-'));
    await writeOutline(root, numberOutline({
      title: 'One Section',
      thesis: 'The shell is not the test.',
      sections: [{
        slug: 'arrays', title: 'Array Computing', purpose: 'Section 1.', depends_on: [], word_target: 300,
        assigned_sources: ['numpy-braced'], counterargument: false,
      }],
    }));
    await updateLibrary(root, (lib, at) => importBibliography(lib, corpusEntries(['numpy-braced']), at, 'refs.bib'));
    const cli = redoCli();
    const plan = cli(root, 'plan', '1', '--yolo');
    assert.equal(plan.status, 0, `plan 1 --yolo runs on the default cap, not the shell's $0.000001\n${plan.out}`);
    assert.doesNotMatch(plan.out, /exceeds 50% of the session cap/, plan.out);
    const doctor = cli(root, 'doctor');
    assert.match(doctor.out, /PENSMITH_CONTACT_EMAIL is not set/, doctor.out);
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test('the brief for section 2 holds none of section 1\'s or 3\'s text and only section 2\'s assigned sources', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-brief-isolation-'));
  const paper = join(root, '.paper');
  // A marker string in everything a section owns: its title, its purpose, its
  // plan, its draft, and the title of each work in the library.
  const three = [
    { slug: 'first', keys: ['one2020'] },
    { slug: 'second', keys: ['two2020', 'shared2020'] },
    { slug: 'third', keys: ['three2020', 'shared2020'] },
  ];
  await writeOutline(root, numberOutline({
    title: 'Three Sections',
    thesis: 'Each section is drafted from its own sources.',
    sections: three.map((s, i) => ({
      slug: s.slug, title: `titlemarker${i + 1}`, purpose: `purposemarker${i + 1}`, depends_on: [], word_target: 300,
      assigned_sources: s.keys, counterargument: false,
    })),
  }));
  const works = ['one2020', 'two2020', 'three2020', 'shared2020', 'unassigned2020'];
  const bib = works.map((k) => bibEntry({ citekey: k, title: `A study of sourcemarker${k}`, authors: [`Author${k}, A.`], year: 2020, journal: `Journal of venuemarker${k}` })).join('\n');
  await updateLibrary(root, (lib, at) => importBibliography(lib, bib, at, 'refs.bib'));
  for (const [i, s] of three.entries()) {
    const dir = join(paper, 'sections', `0${i + 1}-${s.slug}`);
    writeFileSync(join(dir, 'PLAN.md'), renderPlan(sectionEntry(lastCheckedOutline(root), i + 1, s.slug), {
      assigned_sources: s.keys,
      claims: [{ claim: `claimmarker${i + 1}`, sources: [s.keys[0]!] }],
      brief: `planmarker${i + 1}: what this section sets out to show, and in what order.`,
      voice: `voicemarker${i + 1}`,
    }));
    if (i !== 1) writeFileSync(join(dir, 'DRAFT.md'), `draftmarker${i + 1} [@${s.keys[0]}].\n`);
  }

  const others = (): Map<string, string> => new Map([...fileHashes(paper)].filter(([p]) => p.startsWith(join('sections', '01-first')) || p.startsWith(join('sections', '03-third'))));
  const before = others();
  const issued = await issueAgentAction(root, { role: 'section-drafter', section: { n: 2, slug: 'second' } });
  assert.ok(issued.ok, JSON.stringify(issued));
  const { action } = issued;
  const brief = readFileSync(action.brief, 'utf8').toLowerCase();

  // Section 2's own text and sources are in the brief.
  for (const own of ['titlemarker2', 'purposemarker2', 'planmarker2', 'claimmarker2', 'voicemarker2', 'sourcemarkertwo2020', 'sourcemarkershared2020']) {
    assert.ok(brief.includes(own), `the brief holds ${own}`);
  }
  // Nothing of sections 1 and 3, and no work section 2 is not assigned.
  for (const n of [1, 3]) {
    for (const kind of ['titlemarker', 'purposemarker', 'planmarker', 'claimmarker', 'voicemarker', 'draftmarker']) {
      assert.ok(!brief.includes(`${kind}${n}`), `the brief holds ${kind}${n}, which is section ${n}'s`);
    }
  }
  for (const key of ['one2020', 'three2020', 'unassigned2020']) {
    assert.ok(!brief.includes(key), `the brief names ${key}, which section 2 is not assigned`);
  }
  assert.deepEqual([...brief.matchAll(/"citekey": "([^"]+)"/g)].map((m) => m[1]), ['two2020', 'shared2020'], 'the sources shown are section 2\'s, in the order its plan assigns them');

  // The action says what it was made from, and all of it is section 2's or the paper's own.
  assert.deepEqual(action.section, { n: 2, folder: '02-second' });
  assert.ok(action.inputs.includes('.paper/sections/02-second/PLAN.md'), action.inputs.join(', '));
  for (const f of action.inputs) {
    assert.ok(!f.startsWith('.paper/sections/') || f.startsWith('.paper/sections/02-second/'), `${f} is another section's file`);
  }
  // Its record and its work folder sit under section 2's own name.
  assert.equal(dirname(dirname(action.output)), join(paper, 'work', 'sections', '02-second'));
  assert.ok(existsSync(join(paper, 'actions', 'sections', '02-second', `${action.id}.json`)), 'the record is under section 2');
  assert.deepEqual(readdirSync(join(paper, 'actions', 'sections')), ['02-second']);
  assert.deepEqual(readdirSync(join(paper, 'work', 'sections')), ['02-second']);
  assert.deepEqual(others(), before, 'issuing section 2\'s drafter changed no file of sections 1 and 3');
});
