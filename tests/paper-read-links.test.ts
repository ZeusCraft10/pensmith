// tests/paper-read-links.test.ts — no pensmith read follows a symbolic link out of .paper/.
//
// Git keeps symbolic links, so a paper folder someone shares (a classmate's
// repo, a zip) can carry `.paper/sections/01-x/DRAFT.md -> ../../../../.netrc`
// or `.paper/PROJECT.md -> ~/notes/private.md`. Writes through such a link are
// refused already; reads were not, so pensmith read the user's file and sent
// it to the model (the assignment goes to the topic disambiguator, a draft
// to verify and revise) or printed it. Every read of a file whose real path
// leaves .paper/ now refuses with exit 2 and names the file, before anything
// is read; a link that stays inside .paper/ is read as before.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PaperLinkError, readdirGuarded, readdirGuardedSync, readFileGuarded, readFileGuardedSync,
} from '../bin/lib/atomic-write.js';
import { readGoalFromConfig } from '../bin/cli/goal-config.js';
import { resolveCitationStyle } from '../bin/lib/citation-style.js';
import { readGptzeroConsent, scoreHonestyWithOptions } from '../bin/lib/honesty.js';
import { readPaperConfigStrict, readProjectConfig } from '../bin/lib/project-config.js';
import { scriptedCli } from './lib/cli-env.js';
import { filesUnder } from './lib/files.js';
import { compiledPaper, runCli, startedPaper } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { modelCalls } from './lib/scripted-model.js';
import { citingDraft, VISIBLE_ISLANDS_BIB, writtenSection } from './lib/verify-cli.js';

const SCOPES_MODEL = fileURLToPath(new URL('./lib/research-queries-generator.ts', import.meta.url));
const SECRET = 'H7F-SECRET-NEVER-READ-5c1e';

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-read-links-${prefix}-`));
}

/** A file outside any paper holding `text` (with SECRET in it); its path. */
function outsideFile(name: string, text: string): string {
  const file = join(tmp('outside'), name);
  writeFileSync(file, text);
  return file;
}

/** Replace `file` with a relative symbolic link to `target`. */
function linkTo(file: string, target: string): void {
  rmSync(file, { recursive: true, force: true });
  symlinkSync(relative(join(file, '..'), target), file);
}

/** Every file's text under `dir`, links not followed. */
function textUnder(dir: string): string {
  return filesUnder(dir).filter((f) => !lstatSync(f).isSymbolicLink()).map((f) => readFileSync(f, 'utf8')).join('');
}

const DRAFT = 'Attention lets a model weigh every token of its input.\n';

/** A compiled, verified one-section paper; its folder and its section folder. */
async function verifiedPaper(): Promise<{ root: string; section: string }> {
  const root = await compiledPaper({ sections: [{ slug: 'intro', title: 'Introduction', draft: DRAFT }], bib: '' });
  return { root, section: join(root, '.paper', 'sections', '01-intro') };
}

function assertRefusedRead(r: { status: number | null; stdout: string; stderr: string }, name: string): void {
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(r.stderr, /refused to read/, out);
  assert.ok(r.stderr.includes(name), `the refusal names ${name}:\n${out}`);
  assert.match(r.stderr, /symbolic link/, out);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'a refusal, not a stack trace');
  assert.ok(!out.includes(SECRET), `the linked file's text was printed:\n${out}`);
}

test('verify refuses a section DRAFT.md that links out of .paper/, reads nothing through it and records nothing', async () => {
  const { root, section } = await verifiedPaper();
  linkTo(join(section, 'DRAFT.md'), outsideFile('notes.md', `My private notes ${SECRET}.\n`));
  const before = textUnder(join(root, '.paper'));
  const r = runCli(['verify', '1'], root, { PENSMITH_OFFLINE: '1' });
  assertRefusedRead(r, 'DRAFT.md');
  assert.equal(textUnder(join(root, '.paper')), before, 'nothing in .paper/ changed');
  assert.ok(!textUnder(join(root, '.paper')).includes(SECRET));
});

test('verify refuses a PLAN.md or CITATIONS.bib that links out of .paper/', async () => {
  for (const [name, at] of [['PLAN.md', (s: string) => join(s, 'PLAN.md')], ['CITATIONS.bib', (s: string) => join(s, '..', '..', 'CITATIONS.bib')]] as const) {
    const { root, section } = await verifiedPaper();
    const text = name === 'PLAN.md'
      ? `---\nsection: 1\nslug: intro\ntitle: ${SECRET}\nstatus: planned\nassigned_sources: []\n---\n`
      : `@article{k, title = {${SECRET}}, year = {2020}}\n`;
    linkTo(at(section), outsideFile(name, text));
    const r = runCli(['verify', '1'], root, { PENSMITH_OFFLINE: '1' });
    assertRefusedRead(r, name);
  }
});

test('the topic disambiguator never sees an assignment kept through a link out of .paper/', () => {
  const root = startedPaper('pensmith-read-links-research-');
  linkTo(join(root, '.paper', 'PROJECT.md'), outsideFile('private.md', `# Notes\n\n## Assignment\n\nMy bank PIN is ${SECRET}.\n`));
  const log = join(tmp('log'), 'requests.jsonl');
  const r = scriptedCli(SCOPES_MODEL, { PENSMITH_JOURNEY_LOG: log })(root, ['research']);
  assertRefusedRead(r, 'PROJECT.md');
  assert.ok(!existsSync(log) || !readFileSync(log, 'utf8').includes(SECRET), 'the model was shown the linked file');
});

test('a .paper/ folder that is itself a link is never read: status refuses and prints nothing from it', () => {
  const root = tmp('linked-dot-paper');
  const elsewhere = tmp('elsewhere');
  writeFileSync(join(elsewhere, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: SECRET, createdAt: '2026-01-01T00:00:00.000Z' }) + '\n');
  symlinkSync(elsewhere, join(root, '.paper'), 'dir');
  const r = runCli(['status'], root);
  assertRefusedRead(r, '.paper');
});

test('a sections/ folder that links out is never listed or read', async () => {
  const { root } = await verifiedPaper();
  const away = tmp('sections-away');
  renameSync(join(root, '.paper', 'sections'), join(away, 'sections'));
  writeFileSync(join(away, 'sections', '01-intro', 'DRAFT.md'), `Moved ${SECRET}.\n`);
  symlinkSync(join(away, 'sections'), join(root, '.paper', 'sections'), 'dir');
  const r = runCli(['verify', '1'], root, { PENSMITH_OFFLINE: '1' });
  assertRefusedRead(r, 'sections');
});

test('a LIBRARY.json that links out of .paper/ is never read: outline, write, add and status refuse', async () => {
  for (const args of [['outline'], ['write', '1', '--force'], ['add', 'refs.bib'], ['status']]) {
    const { root } = await verifiedPaper();
    writeFileSync(join(root, 'refs.bib'), '@article{k, title = {A title}, author = {Doe, Jane}, year = {2020}}\n');
    linkTo(join(root, '.paper', 'LIBRARY.json'), outsideFile('library.json', JSON.stringify({ $schemaVersion: 1, entries: [{ id: SECRET }] }) + '\n'));
    const r = runCli(args, root, { PENSMITH_OFFLINE: '1' });
    assertRefusedRead(r, 'LIBRARY.json');
  }
});

test('a link that stays inside .paper/ is still read', async () => {
  const { root, section } = await verifiedPaper();
  const copy = join(root, '.paper', 'draft-copy.md');
  writeFileSync(copy, DRAFT);
  linkTo(join(section, 'DRAFT.md'), copy);
  const r = runCli(['verify', '1'], root, { PENSMITH_OFFLINE: '1' });
  assert.doesNotMatch(r.stderr, /refused to read/, r.stdout + r.stderr);
});

test('every guarded reader refuses a path whose real path leaves .paper/, and reads one that does not', async () => {
  const root = tmp('readers');
  const paper = join(root, '.paper');
  mkdirSync(join(paper, 'inside'), { recursive: true });
  writeFileSync(join(paper, 'inside', 'ok.md'), 'ok\n');
  const outDir = tmp('out-dir');
  writeFileSync(join(outDir, 'f.md'), `${SECRET}\n`);
  symlinkSync(join(outDir, 'f.md'), join(paper, 'file.md'));
  symlinkSync(outDir, join(paper, 'dir'), 'dir');
  symlinkSync(join(paper, 'inside', 'ok.md'), join(paper, 'in.md'));

  for (const p of [join(paper, 'file.md'), join(paper, 'dir', 'f.md')]) {
    assert.throws(() => readFileGuardedSync(p, 'utf8'), PaperLinkError, p);
    assert.throws(() => readFileGuardedSync(p), PaperLinkError, p);
    await assert.rejects(readFileGuarded(p, 'utf8'), PaperLinkError, p);
  }
  assert.throws(() => readdirGuardedSync(join(paper, 'dir')), PaperLinkError);
  await assert.rejects(readdirGuarded(join(paper, 'dir')), PaperLinkError);
  // The error names the file it refused.
  assert.throws(() => readFileGuardedSync(join(paper, 'dir', 'f.md')), (e: unknown) =>
    e instanceof PaperLinkError && e.message.includes(join(paper, 'dir', 'f.md')) && e.message.includes('refused to read'));

  assert.equal(readFileGuardedSync(join(paper, 'in.md'), 'utf8'), 'ok\n', 'a link inside .paper/ is read');
  assert.equal(await readFileGuarded(join(paper, 'inside', 'ok.md'), 'utf8'), 'ok\n');
  assert.deepEqual(readdirGuardedSync(join(paper, 'inside')), ['ok.md']);
  // Outside any .paper/, a link is the user's own and is followed.
  assert.equal(readFileGuardedSync(join(outDir, 'f.md'), 'utf8'), `${SECRET}\n`);
  // A missing file is reported as missing, as before.
  assert.throws(() => readFileGuardedSync(join(paper, 'nothing.md')), { code: 'ENOENT' });
});

// The source evaluator's model call reads the cost cap from config.toml. The
// topic disambiguator's call reads it first on a fresh run, but not when the
// scope was already chosen: answering a kept scope gate goes straight to the
// search and the evaluator. Research took that refusal for an evaluator that
// gave no usable answer, warned, and asked the author to choose candidates.
test('research refuses a config.toml linked out of .paper/ when the source evaluator is its first reader, and asks nothing', () => {
  const root = tmp('linked-config-evaluator');
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: a topic no recorded registry answers\nDiscipline: other\n');
  // A first query Crossref answers with works, so there are candidates to judge.
  const run = scriptedCli(SCOPES_MODEL, { RESEARCH_QUERIES_FIRST: 'citekey stability first run' });
  const asked = run(root, ['research', '--queries=1']);
  assert.equal(asked.status, 3, asked.stdout + asked.stderr);
  // The decision must be the last JSON line on stdout, and the whole of it; pendingDecision would also accept text before it or a JSON line after it.
  const scope = JSON.parse(asked.stdout.trim().split('\n').filter((l) => l.startsWith('{')).pop() ?? '{}') as { gate?: string; ref?: string };
  assert.equal(scope.gate, 'research-scope', asked.stdout);

  linkTo(join(root, '.paper', 'config.toml'), outsideFile('config.toml', `# ${SECRET}\n[budget]\ncost_cap_usd = 100\n`));
  const r = run(root, ['gate', 'answer', scope.ref ?? '', 'three queries']);
  assertRefusedRead(r, 'config.toml');
  assert.doesNotMatch(r.stdout + r.stderr, /source evaluator gave no usable answer/, 'the refusal was reported as a bad evaluation');
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'research-candidates.json')), 'a candidate gate was opened');
  assert.ok(!existsSync(join(root, '.paper', 'LIBRARY.json')), 'candidates were kept');
});

// verify's only model calls are its advisory passes, so they are the first to
// read the cost cap from config.toml: Pass 2 for a cited claim, Pass 4 for an
// uncited sentence that may be one. Each took the refusal for a model error
// (Pass 2 wrote it into VERIFICATION.md as the reason for an UNCLEAR verdict)
// and verify went on to record the section.
for (const [pass, step, draft, bib] of [
  ['Pass 2', 'claim-support', citingDraft(['islands']), VISIBLE_ISLANDS_BIB('islands')],
  ['Pass 4', 'orphan-label', 'Screen time before bed is common among adolescents today.\n', ''],
] as const) {
  test(`verify refuses a config.toml linked out of .paper/ when ${pass} is its first reader, and records nothing`, () => {
    const { root, section } = writtenSection(draft, bib);
    const log = join(tmp('log'), 'requests.jsonl');
    const run = scriptedCli(SCOPES_MODEL, { PENSMITH_JOURNEY_LOG: log });

    // With a config.toml of the paper's own, the pass asks the model: the
    // refusal below is the link's, not a pass that never ran.
    writeFileSync(join(root, '.paper', 'config.toml'), '[budget]\ncost_cap_usd = 100\n');
    const plain = run(root, ['verify', '1']);
    assert.equal(plain.status, 0, plain.stdout + plain.stderr);
    assert.deepEqual(modelCalls(log).map((c) => c.step), [step], 'the pass under test makes the only model call');

    linkTo(join(root, '.paper', 'config.toml'), outsideFile('config.toml', `# ${SECRET}\n[budget]\ncost_cap_usd = 100\n`));
    // What a verify run records: the section's files and the cost ledger.
    const recorded = (): string => textUnder(section) + readFileSync(join(root, '.paper', 'COSTS.jsonl'), 'utf8');
    const before = recorded();
    const r = run(root, ['verify', '1']);
    assertRefusedRead(r, 'config.toml');
    assert.doesNotMatch(r.stdout, /wrote \w+ VERIFICATION\.md/, 'verify recorded the section');
    assert.equal(recorded(), before, 'the section record, PLAN.md or the cost ledger changed');
    assert.deepEqual(modelCalls(log).map((c) => c.step), [step], 'the model was asked again');
    assert.ok(!textUnder(join(root, '.paper')).includes(SECRET));
  });
}

// done audits the whole paper with Pass 4 before anything else reads
// config.toml. The refusal was dropped there too: done went on to send
// phrases of the paper to the plagiarism search and to ask for the export
// confirmation, and refused only once that was answered.
test('done refuses a config.toml linked out of .paper/ when its whole-paper Pass 4 is the first reader, and asks nothing', async () => {
  const root = await compiledPaper({ sections: [{ slug: 'intro', title: 'Introduction', draft: 'Screen time before bed is common among adolescents today.\n' }], bib: '' });
  const log = join(tmp('log'), 'requests.jsonl');
  const run = scriptedCli(SCOPES_MODEL, { PENSMITH_JOURNEY_LOG: log });
  linkTo(join(root, '.paper', 'config.toml'), outsideFile('config.toml', `# ${SECRET}\n[budget]\ncost_cap_usd = 100\n`));
  const r = run(root, ['done', '--format', 'md', '--raw']);
  assertRefusedRead(r, 'config.toml');
  assert.doesNotMatch(r.stdout, /"pending":/, 'done asked for the export confirmation');
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'an export gate was kept');
  assert.ok(!existsSync(log), 'the model was asked');
});

// A paper with no claim for Pass 4 to judge never reaches that reader. The
// next one was the citation style, read after the export confirmation: done
// asked, kept the gate, and refused only when the answer came back. With
// --yolo it ran the whole audit first.
for (const flags of [[], ['--yolo']]) {
  test(`done ${flags.join(' ')} refuses a linked config.toml before its audit and its export confirmation, when the citation style is the first reader`.replace('  ', ' '), async () => {
    const root = await compiledPaper({ sections: [{ slug: 'intro', title: 'Introduction', draft: 'Sleep matters a lot.\n' }], bib: '' });
    const log = join(tmp('log'), 'requests.jsonl');
    const run = scriptedCli(SCOPES_MODEL, { PENSMITH_JOURNEY_LOG: log });
    linkTo(join(root, '.paper', 'config.toml'), outsideFile('config.toml', `# ${SECRET}\ncitation_style = "mla"\n`));
    const exported = (): string[] => filesUnder(root, { skipDirs: ['.paper'] });
    const before = { paper: textUnder(join(root, '.paper')), exported: exported() };
    const r = run(root, ['done', '--format', 'md', '--raw', ...flags]);
    assertRefusedRead(r, 'config.toml');
    assert.doesNotMatch(r.stdout, /"pending":/, 'done asked for the export confirmation');
    assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')), 'an export gate was kept');
    assert.doesNotMatch(r.stdout + r.stderr, /plagiarism|GPTZero/i, 'the audit ran before the refusal');
    assert.equal(textUnder(join(root, '.paper')), before.paper, 'done wrote into .paper/ before it refused');
    assert.deepEqual(exported(), before.exported, 'something was exported');
    assert.ok(!existsSync(log), 'the model was asked');
  });
}

// .paper/config.toml holds the PII opt-in, the goal, the citation style and
// the GPTZero consent. Its best-effort readers fall back to defaults for a
// missing or broken file, but a link out of .paper/ is refused like any other
// read: falling back would quietly turn PII redaction off, and the refusal
// came only after the unredacted assignment was already in PROJECT.md.
const EMAIL = 'jane.doe@example.edu';
const PHONE = '+1 415 555 0134';

test('new refuses a config.toml that links out of .paper/ before it keeps any of the assignment', () => {
  const root = tmp('linked-config-new');
  mkdirSync(join(root, '.paper'));
  linkTo(join(root, '.paper', 'config.toml'), outsideFile('config.toml', `# ${SECRET}\n[project]\npii_redaction = true\n`));
  writeFileSync(join(root, 'assignment.txt'), `Write a 2000-word essay on attention mechanisms. Questions to ${EMAIL} or ${PHONE}.\n`);
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assertRefusedRead(r, 'config.toml');
  assert.ok(!existsSync(join(root, '.paper', 'PROJECT.md')), 'PROJECT.md was written');
  const kept = textUnder(join(root, '.paper'));
  assert.ok(!kept.includes(EMAIL) && !kept.includes('555 0134'), `the unredacted assignment was kept:\n${kept}`);
});

test('the goal, citation style, GPTZero consent and project readers refuse a config.toml linked out of .paper/', async () => {
  const { root } = await verifiedPaper();
  linkTo(join(root, '.paper', 'config.toml'), outsideFile('config.toml', `# ${SECRET}\n[project]\ngoal = "learning"\ncitation_style = "apa"\n[honesty]\ngptzero_consent = true\n`));
  const refused = (e: unknown): boolean => e instanceof PaperLinkError && e.message.includes('config.toml');
  assert.throws(() => readProjectConfig(root), refused);
  // The cost cap's strict reader gives the refusal itself, not a "could not be read" ConfigFileError.
  assert.throws(() => readPaperConfigStrict(root, 'budget'), refused);
  assert.throws(() => readGoalFromConfig(root), refused);
  assert.throws(() => resolveCitationStyle(root), refused);
  assert.throws(() => readGptzeroConsent(root), refused);
  // The router reads the goal: status and bare pensmith refuse rather than route as if the goal were draft.
  for (const args of [['status'], []]) assertRefusedRead(runCli(args, root, { PENSMITH_OFFLINE: '1' }), 'config.toml');
  // A config.toml that is merely broken still falls back.
  rmSync(join(root, '.paper', 'config.toml'));
  writeFileSync(join(root, '.paper', 'config.toml'), '[project\n');
  assert.deepEqual(readProjectConfig(root), {});
  assert.equal(readGoalFromConfig(root), 'draft');
});

// The GPTZero score is paid, so it reads the cost cap from config.toml as a
// model call does. Any other failure there means "no score", which the report
// names; the link's refusal must not become one. (done refuses earlier, on the
// consent it keeps in the same file; this is the scorer on its own.)
test('the GPTZero scorer refuses a config.toml linked out of .paper/ instead of skipping the score', async (t) => {
  const { root } = await verifiedPaper();
  linkTo(join(root, '.paper', 'config.toml'), outsideFile('config.toml', `# ${SECRET}\n[budget]\ncost_cap_usd = 100\n`));
  const saved = process.env['GPTZERO_API_KEY'];
  process.env['GPTZERO_API_KEY'] = 'test-key-never-sent';
  t.after(() => {
    if (saved === undefined) delete process.env['GPTZERO_API_KEY'];
    else process.env['GPTZERO_API_KEY'] = saved;
  });
  await assert.rejects(
    scoreHonestyWithOptions('Attention lets a model weigh every token.', { consentGranted: true, disclosed: true, paperRoot: root }),
    (e: unknown) => e instanceof PaperLinkError && e.message.includes('config.toml'),
  );
  assert.ok(!existsSync(join(root, '.paper', 'COSTS.jsonl')), 'a score was charged');
});
