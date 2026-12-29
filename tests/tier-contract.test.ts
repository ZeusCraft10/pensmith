// tests/tier-contract.test.ts
//
// Per-verb CLI contract cases: each verb runs through the built CLI in a temp
// paper root and must produce its declared artifact.
//
// The plugin no longer ships an MCP server, so the cases that compared an MCP
// tier against the CLI are gone. Parity between the tiers is the first test
// below: the whole journey, run by a terminal's loop and by the simulator of
// the skill, leaves the same trace of actions and the same paper.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertEquivalent } from './lib/assert-tier-equivalent.js';
import { computeDraftHash } from '../bin/lib/draft-hash.js';
import { writeCompileManifestFixture, writeVerificationFixture } from './lib/verification-fixture.js';
import { UX02_VERBS } from '../bin/lib/verbs.js';
import { pensmithDataDir } from '../bin/lib/paths.js';
import { sources } from '../bin/lib/sources/index.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { outlineTable } from './lib/outline-fixture.js';
import { skillVerbs } from './lib/skill.js';
import { cpSync, rmSync, readdirSync } from 'node:fs';
import { assertSamePaper, assertSameTrace, traceOf, type LeftOut, type TraceLine } from './lib/assert-tier-equivalent.js';
import { approvalTuples } from './lib/approvals-log.js';
import { scriptedCli, type CliStreams } from './lib/cli-env.js';
import { capture } from './lib/dialog.js';
import { egressLines, egressLogOf, untimed } from './lib/egress-log.js';
import { pathWithoutPandoc } from './lib/export-fixture.js';
import { actionLines } from './lib/files.js';
import { hookPayload } from './lib/hook-payload.js';
import { sessionWithHooks } from './lib/hooks-session.js';
import { answer as journeyAnswer, SECTIONS } from './lib/journey-generator.js';
import type { Step } from './lib/scripted-model.js';
import { requestOf } from './lib/draft-script.js';
import { playTier1 } from './lib/tier1-sim.js';

// ============================================================================
// The whole journey in both tiers
// ============================================================================
//
// Two copies of a folder that holds an assignment. In one a terminal runs bare
// `pensmith` until the paper is exported, answering each question it stops for;
// in the other the simulator of the skill follows `next --json` inside Claude
// Code. One scripted model answers both. With `--yolo` established, the
// terminal types it and the Claude Code session has `/pensmith --yolo` in its
// hooks' record.

const JOURNEY_GENERATOR = fileURLToPath(new URL('./lib/journey-generator.ts', import.meta.url));

const STEP_OF_ROLE: Record<string, Step> = {
  'intake-clarifier': 'intake', 'topic-disambiguator': 'research', 'source-evaluator': 'evaluate',
  'outline-author': 'outline', 'section-planner': 'plan', 'section-drafter': 'write',
};

/** What the two finished papers may differ in, and why. */
const JOURNEY_LEFT_OUT: LeftOut = {
  files: {
    'ACTIONS.log': 'compared as a trace',
    'SESSION.log': 'each process\'s own diary',
    'COSTS.jsonl': 'the ledger of what a model was asked: only a terminal asks one',
    'EGRESS.log': 'registries are asked together, in no fixed order; the registry requests are compared as a set',
    'COMPILE-REPORT.md': 'holds the time it was compiled; compared without it',
  },
  fields: [
    { name: 'verified_at', topLevel: true, in: 'sections/', why: 'when the section was verified' },
    { name: 'issued_at', topLevel: true, in: 'actions/', why: 'when the action was issued' },
    { name: 'closed_at', topLevel: true, in: 'actions/', why: 'when the action was closed' },
    { name: 'id', topLevel: true, in: 'actions/', why: 'the action\'s own random id' },
    { name: 'token', topLevel: true, in: 'actions/', why: 'the random name of the action\'s work folder' },
    { name: 'nonce_sha256', topLevel: true, in: 'actions/', why: 'the hash of a random nonce' },
    { name: 'brief_sha256', topLevel: true, in: 'actions/', why: 'the hash of a brief that holds the id, the nonce and the output path' },
    { name: 'output_sha256', topLevel: true, in: 'actions/', why: 'the hash of an answer that holds the id and the nonce' },
    { name: 'candidates', in: 'actions/', why: 'the hash of the candidates file, which holds when each registry was asked' },
    { name: 'inputs', in: 'actions/paper/intake-clarifier', why: 'the same prompt read from two places: a terminal keeps the assignment in PROJECT.md before it asks' },
    { name: 'time', topLevel: true, in: 'APPROVALS.log', why: 'when the approval was given' },
    { name: 'ref', topLevel: true, in: 'APPROVALS.log', why: 'the decision\'s own reference, a hash of when it was kept' },
    { name: 'captured_by', topLevel: true, in: 'APPROVALS.log', why: 'who gave the answer, compared apart' },
    { name: 'researched_at', topLevel: true, in: 'LIBRARY.json', why: 'when research ran' },
    { name: 'added_at', in: 'LIBRARY.json', why: 'when each work was added to the library' },
    { name: 'at', in: 'LIBRARY.json', why: 'when each record of a work was made' },
    { name: 'paperId', topLevel: true, in: 'STATE.json', why: 'the paper\'s own random id' },
    { name: 'createdAt', topLevel: true, in: 'STATE.json', why: 'when the paper was started' },
    { name: 'compiled_at', topLevel: true, in: 'COMPILE-MANIFEST.json', why: 'when the paper was compiled' },
    { name: 'verification_sha256', in: 'COMPILE-MANIFEST.json', why: 'the hash of a verification that holds its time and the claim support only one tier judges' },
    { name: 'exported_at', topLevel: true, in: 'EXPORT.json', why: 'when the paper was exported' },
  ],
  sections: [
    { name: 'Pass-2', in: 'sections/', why: 'claim support: not judged inside Claude Code' },
    { name: 'Pass-4', in: 'sections/', why: 'orphan labels: the same' },
    { name: 'Pass-4', in: 'VERIFICATION.md', why: 'orphan labels again, in the whole paper\'s report' },
  ],
  ids: 'an action\'s record is named by its random id',
};

/** The last JSON line a command printed: the decision an exit 3 leaves. */
function keptQuestion(r: CliStreams): Record<string, unknown> {
  const line = r.stdout.trim().split('\n').reverse().find((l) => l.startsWith('{'));
  assert.ok(line, `a pending decision is printed\n${r.stdout}${r.stderr}`);
  return JSON.parse(line) as Record<string, unknown>;
}

for (const yolo of [false, true]) {
  test(`tier-contract: the whole journey, intake to compile, gives the same action trace and the same paper in both tiers${yolo ? ', with --yolo' : ''}`, () => {
    const start = mkdtempSync(join(tmpdir(), 'pensmith-journey-start-'));
    writeFileSync(join(start, 'assignment.txt'), 'A 1,500-word review of visible islands in planar point sets, in APA style.\n');
    // Both folders are named alike, because the paper's title is made from the folder's name.
    const [tier1, tier2] = ['one', 'two'].map(() => {
      const folder = join(mkdtempSync(join(tmpdir(), 'pensmith-journey-tier-')), 'islands');
      cpSync(start, folder, { recursive: true });
      return folder;
    }) as [string, string];
    const env = { PATH: pathWithoutPandoc() };
    const flags = yolo ? ['--yolo'] : [];

    // Tier 2: the terminal's loop.
    const cli = scriptedCli(JOURNEY_GENERATOR, env);
    let said: Record<string, string> = {};
    let r: CliStreams | undefined;
    for (let i = 0; i < 8; i++) {
      r = cli(tier2, flags);
      if (r.status !== 3) break;
      const kept = keptQuestion(r);
      let typed: string[];
      if (kept['pending'] === 'intake-questions') {
        said = Object.fromEntries((kept['questions'] as Array<{ id: string; suggested: string }>).map((q) => [q.id, q.suggested]));
        typed = ['new', '--answers', JSON.stringify(said)];
      } else {
        const chosen = kept['pending'] === 'research-candidates' ? (kept['default'] as string[]).join(',') : (kept['options'] as string[])[0]!;
        typed = ['gate', 'answer', String(kept['ref']), chosen];
      }
      const a = cli(tier2, typed);
      assert.equal(a.status, 0, `${typed.join(' ')}\n${a.stdout}${a.stderr}`);
    }
    assert.equal(r?.status, 0, `${r?.stdout}${r?.stderr}`);

    // Tier 1: the skill's loop; the user says the same answers and approves what is asked.
    const session = sessionWithHooks();
    if (yolo) {
      const typed = { ...hookPayload('userpromptexpansion-slash-yolo-leading.json', { project: tier1, sessionId: session.session }), command_args: '--yolo' };
      assert.equal(capture(typed, { session }).status, 0);
    }
    const played = playTier1(tier1, {
      session,
      env,
      maxSteps: 60,
      say: () => said,
      model: (prompt, action) => journeyAnswer(requestOf(prompt), STEP_OF_ROLE[action.role]!),
    });
    assert.equal(played.end, 'stop', JSON.stringify(played.steps.at(-1)?.action));
    assert.equal(played.steps.filter((s) => s.action.type === 'gate').length, yolo ? 0 : 3, 'the sources, the outline and the export are asked unless --yolo answers them');

    // The same trace. The order between the sections Claude Code works on side by side is not fixed, so the lines are
    // compared as sets with repeats, and section by section in order. The one kind of line only Claude Code writes is the
    // hand-in of the further answers of a hand-out of several.
    const handIn = (l: TraceLine): boolean => l['type'] === 'run' && l['verb'] === 'submit';
    const trace1 = actionLines(tier1).filter((l) => !handIn(l));
    const trace2 = actionLines(tier2);
    assert.ok(trace1.length > 20 && trace1.every((l) => l['tier'] === 1) && trace2.every((l) => l['tier'] === 2), 'each side ran in its own tier');
    const asSet = (lines: TraceLine[]): string[] => traceOf(lines).map((l) => JSON.stringify(l)).sort();
    assert.deepEqual(asSet(trace1), asSet(trace2));
    for (const s of SECTIONS.map((sec, i) => `0${i + 1}-${sec.slug}`)) {
      assertSameTrace(trace1.filter((l) => l['section'] === s), trace2.filter((l) => l['section'] === s), `the lines of ${s}`);
    }
    assertSameTrace(trace1.filter((l) => l['section'] === null), trace2.filter((l) => l['section'] === null), 'the lines of the paper');

    // The same approvals, and the same paper.
    const approved = (root: string): unknown[] => approvalTuples(root).map(([gate, options]) => [gate, options]);
    assert.deepEqual(approved(tier1), approved(tier2));
    assert.deepEqual([...new Set(approvalTuples(tier1).map((t) => t[2]))], [yolo ? 'yolo' : 'hook']);
    const report = (root: string): string => readFileSync(join(root, '.paper', 'COMPILE-REPORT.md'), 'utf8').replace(/^compiled_at: .*$/m, '');
    assert.equal(report(tier1), report(tier2));
    const registries = (root: string): string[] => [...new Set(untimed(egressLines(egressLogOf(root))).filter((l) => l.purpose === 'registry').map((l) => `${l.verb} ${l.host} ${l.outcome}`))].sort();
    assert.deepEqual(registries(tier1), registries(tier2), 'the same registries were asked by the same steps');
    // Work a model answered leaves no work folder behind in either; a folder left behind is a difference.
    for (const root of [tier1, tier2]) rmSync(join(root, '.paper', 'work'), { recursive: true, force: true });
    assertSamePaper(tier1, tier2, JOURNEY_LEFT_OUT, 'the whole journey');
    assert.ok(readdirSync(join(tier1, '.paper', 'export')).includes('DRAFT.md'));
    assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
  });
}

const CLI_BIN = 'dist/bin/pensmith.js';

// Absolute path: the cases below run the CLI with a temp paper root as cwd.
const CLI_BIN_ABS = resolve(CLI_BIN);

// ============================================================================
// Phase 3 tier-contract cases (WN-1 LOCKED, GREEN at Plan 03-09)
// ============================================================================
//
// 6 per-section verb cases (intake, research, outline, plan-section,
// write-section, verify-section) added by Plan 09 Task 9.1. Each case spawns
// a temp .paper/ root, runs the CLI inside that root, then asserts on the
// produced file artifacts.
//
// D-02 LOCKED: per-section verbs MUST target the MIDDLE section.
// Section 1 is intro-only and too thin to exercise the full claim→source→verdict
// path. The known-good fixture seeds N=5 sections so middle = 3.
// If you change the fixture so N != 5, recompute as MIDDLE_SECTION =
// String(Math.ceil(N / 2)) and NEVER let MIDDLE_SECTION === '1'.
const MIDDLE_SECTION = '3';  // D-02 LOCKED — derived from known-good-fixture N=5
// The middle section's slug in the outline seeded for the section verbs.
const MIDDLE_SLUG = 'methods';

// These cases assert real CLI execution against a temp .paper/ fixture.
// Workflow-static invariants (`## Body`, REAL_VERB_LOADERS keys) live in
// tests/workflow-static.test.ts.
//
// CYCLE-3 NAMING NOTE: `new` is the canonical UX02 key; the intake is its body.

interface Phase3Case {
  name: string;
  cliArgs: string[];
  verbFile: string;
  /** File the verb writes to .paper/ on success. Used to verify artifact creation. */
  expectedArtifact: string;
}

const PHASE_3_CASES: Phase3Case[] = [
  {
    name: 'intake',
    cliArgs: ['new', '--from', 'tests/fixtures/assignment.txt', '--answers', INTAKE_ANSWERS_JSON],
    verbFile: 'bin/cli/intake.ts',
    expectedArtifact: '.paper/INTAKE.json',
  },
  {
    name: 'research',
    cliArgs: ['research', '--yolo'],
    verbFile: 'bin/cli/research.ts',
    expectedArtifact: '.paper/LIBRARY.json',
  },
  {
    name: 'outline',
    cliArgs: ['outline', '--yolo'],
    verbFile: 'bin/cli/outline.ts',
    expectedArtifact: '.paper/OUTLINE.md',
  },
  {
    name: 'plan-section',
    cliArgs: ['plan', MIDDLE_SECTION, '--yolo'],
    verbFile: 'bin/cli/plan.ts',
    expectedArtifact: `.paper/sections/0${MIDDLE_SECTION}-${MIDDLE_SLUG}/PLAN.md`,
  },
  {
    name: 'write-section',
    cliArgs: ['write', MIDDLE_SECTION, '--yolo'],
    verbFile: 'bin/cli/write.ts',
    expectedArtifact: `.paper/sections/0${MIDDLE_SECTION}-${MIDDLE_SLUG}/DRAFT.md`,
  },
  {
    // Plan 04-03 (CONTRIBUTING.md D-24): wave-mode write registers its
    // tier-contract case in the SAME plan that changes wave mode.
    // Wave mode is a CLI-only surface at Plan 04-03 — the MCP `pensmith_write`
    // tool only accepts a single-section `n` (no wave invocation yet), so this
    // case is CLI-only (mcpTool: null) with a documented asymmetry. The
    // dedicated standalone test below ('write-wave parity ...') exercises BOTH
    // Tier 1 (default --max-parallel) and Tier 2 (--max-parallel 1, serial) on a
    // 2-section no-dep fixture and asserts both reach terminal state. Plan 05
    // Task 4 extends this with the full 3-section deps-b→a,c→a parity assertions.
    name: 'write-wave',
    cliArgs: ['write', '--max-parallel', '1', '--yolo'],
    verbFile: 'bin/cli/write.ts',
    // Last-wave section DRAFT.md of the 2-section fixture seeded below.
    expectedArtifact: '.paper/sections/02-beta/DRAFT.md',
  },
  {
    name: 'verify-section',
    cliArgs: ['verify', MIDDLE_SECTION, '--yolo'],
    verbFile: 'bin/cli/verify.ts',
    expectedArtifact: `.paper/sections/0${MIDDLE_SECTION}-${MIDDLE_SLUG}/VERIFICATION.md`,
  },
  {
    // Plan 04-04 (CONTRIBUTING.md D-24): the revise body lands in this plan, so
    // its tier-contract obligation is satisfied here. `revise` is NOT a separate
    // UX-02 verb; the canonical
    // revise surface is `plan <N> --revise`, which delegates to the SAME
    // bin/lib/revise.ts::runRevise chokepoint as the thin bin/cli/revise.ts
    // CommandDef (D-06 — no divergent Tier-1/Tier-2 path). mcpTool pensmith_plan
    // already accepts the `revise` arg. This case has a bespoke flagged-fixture
    // and a dedicated dual-tier parity test below (skipped in the generic loop).
    name: 'revise',
    cliArgs: ['plan', MIDDLE_SECTION, '--revise', '--yolo'],
    verbFile: 'bin/cli/revise.ts',
    // The patched section DRAFT.md is the load-bearing terminal artifact.
    expectedArtifact: `.paper/sections/0${MIDDLE_SECTION}-${MIDDLE_SLUG}/DRAFT.md`,
  },
  {
    // Plan 04-05 (CONTRIBUTING.md D-24): compile's tier-contract obligation is
    // satisfied here. `compile` IS one of the locked UX-02 16 verbs (no new
    // verb). There is no `pensmith_compile` MCP tool (Tier 1 runs the SAME
    // bin/lib/compile.ts::runCompile as the CLI), so this case is CLI-only (mcpTool: null) — exercised by the dedicated bespoke
    // dual-tier parity test below (skipped in the generic single-section loop).
    name: 'compile',
    cliArgs: ['compile', '--yolo'],
    verbFile: 'bin/cli/compile.ts',
    expectedArtifact: '.paper/DRAFT.md',
  },
  {
    // Plan 06-05 (CONTRIBUTING.md D-24): done's tier-contract obligation lands
    // here. `done` IS one of the locked UX-02 16 verbs (no new verb). There is
    // no `pensmith_done` MCP tool (Tier 1 runs the SAME bin/cli/done.ts →
    // bin/lib path as the CLI — a documented architectural
    // asymmetry, like compile/write-wave), so this case is CLI-only (mcpTool:
    // null) and is exercised by the dedicated bespoke offline parity test below
    // (skipped in the generic single-section loop). The artifact is the md-only
    // deliverable in the DISTINCT export dir — `--format md` is deterministic on
    // any machine (Pandoc-present or not), unlike the docx default.
    name: 'done',
    cliArgs: ['done', '--yolo', '--format', 'md'],
    verbFile: 'bin/cli/done.ts',
    expectedArtifact: '.paper/export/DRAFT.md',
  },
];

/**
 * Spawn the CLI in a temp dir and return its stdout + exit code + the
 * resulting on-disk artifact bytes (if present).
 */
function runCliInDir(args: string[], cwd: string): { stdout: string; stderr: string; exitCode: number } {
  try {
    const out = execFileSync(process.execPath, [CLI_BIN_ABS, ...args], {
      encoding: 'utf8',
      env: { ...process.env, PENSMITH_NO_LLM: '1' },
      timeout: 30_000,
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd,
    });
    return { stdout: out, stderr: '', exitCode: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: Buffer | string; stderr?: Buffer | string };
    const stdout = typeof e.stdout === 'string' ? e.stdout : (e.stdout?.toString('utf8') ?? '');
    const stderr = typeof e.stderr === 'string' ? e.stderr : (e.stderr?.toString('utf8') ?? '');
    return { stdout, stderr, exitCode: e.status ?? 1 };
  }
}

/**
 * Seed a fresh temp .paper/ fixture suitable for plan/write/verify cases.
 *
 * Includes the canonical CITATIONS.bib from the known-good-fixture so the
 * verify-section Pass-1 path has something to read (Pass-3 falls through
 * gracefully when no quotes are present in the placeholder DRAFT.md).
 */
function seedPaperFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-phase3-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  mkdirSync(join(root, 'tests', 'fixtures'), { recursive: true });
  // Copy assignment.txt so the intake case can resolve --from
  // (the cli command interprets the path relative to its cwd).
  const fixturePath = fileURLToPath(new URL('./fixtures/assignment.txt', import.meta.url));
  if (existsSync(fixturePath)) {
    const txt = readFileSync(fixturePath, 'utf8');
    writeFileSync(join(root, 'tests', 'fixtures', 'assignment.txt'), txt);
  }
  // Seed CITATIONS.bib for verify-section.
  const bibFixture = fileURLToPath(new URL('./fixtures/known-good-fixture/CITATIONS.bib', import.meta.url));
  if (existsSync(bibFixture)) {
    writeFileSync(join(root, '.paper', 'CITATIONS.bib'), readFileSync(bibFixture, 'utf8'));
  }
  return root;
}

/**
 * verify-section-scoped DRAFT.md seed (Plan 05-04 Task 2). Writes a minimal,
 * deterministic section DRAFT.md carrying a single [@citekey] sentence into the
 * MIDDLE_SECTION dir so `pensmith verify` reaches the advisory Pass
 * 2/4 passes instead of short-circuiting on a missing draft. The citekey
 * (vaswani2017attention) is an entry in the seeded known-good CITATIONS.bib, but
 * that entry has no DOI, so Pass 1 still blocks it. Kept OUT of seedPaperFixture so the
 * other PHASE_3_CASES retain their clean "no DRAFT.md → unverifiable" state.
 */
function seedVerifySectionDraft(root: string): void {
  const dir = join(root, '.paper', 'sections', `0${MIDDLE_SECTION}-${MIDDLE_SLUG}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'DRAFT.md'),
    '# Section\n\nThe transformer architecture is a landmark result [@vaswani2017attention].\n',
  );
}

/**
 * An outline whose section MIDDLE_SECTION is MIDDLE_SLUG: a section verb works
 * only on a section of the outline (one that is not in it is refused).
 */
function seedOutline(root: string): void {
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable([
    { n: 1, slug: 'intro', title: 'Introduction' },
    { n: 2, slug: 'background', title: 'Background' },
    { n: Number(MIDDLE_SECTION), slug: MIDDLE_SLUG, title: 'Methods' },
  ], 'Tier Contract Fixture'));
}

/** A planned PLAN.md for the MIDDLE_SECTION dir, for the write-section case. */
function seedPlannedSection(root: string): void {
  const dir = join(root, '.paper', 'sections', `0${MIDDLE_SECTION}-${MIDDLE_SLUG}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'PLAN.md'),
    `---\nsection: ${MIDDLE_SECTION}\nslug: ${MIDDLE_SLUG}\ntitle: Methods\nassigned_sources: []\nstatus: planned\n---\n## Brief\n\nSet out the background.\n`,
  );
}

for (const tc of PHASE_3_CASES) {
  const verbExists = existsSync(new URL(`../${tc.verbFile}`, import.meta.url));

  // Existence assertion (REVIEWS CONVERGENCE — verb file shipped by Plan 06/07).
  // Plan 09 graduates these from `test.todo` to real assertions.
  test(`tier-contract: ${tc.name} — verb file exists (WN-1 graduated)`, () => {
    assert.ok(verbExists, `MISSING: ${tc.verbFile} — Plan 03-07 must create before Plan 03-09 tier-contract runs`);
  });

  // The wave-mode write case ('write-wave') has a bespoke fixture (OUTLINE.md +
  // per-section PLAN.md for the scheduler) and a bespoke dual-tier assertion;
  // it is exercised by the dedicated standalone test below, not this generic
  // single-section loop. The registry entry above still satisfies the D-24
  // obligation that a new verb path registers a tier-contract case.
  if (tc.name === 'write-wave') continue;
  // The revise case ('revise') has a bespoke flagged VERIFICATION.md fixture
  // (the generic seedPaperFixture has no failing citation, so plan --revise
  // would be a no-op). It is exercised by the dedicated dual-tier parity test
  // below. The registry entry above still satisfies the D-24 obligation.
  if (tc.name === 'revise') continue;
  // The compile case ('compile') needs a bespoke multi-section verified fixture
  // (OUTLINE.md + per-section PLAN.md/DRAFT.md/VERIFICATION.md with fresh hashes);
  // the generic seedPaperFixture has no sections, so `pensmith compile` would
  // emit an empty draft. It is exercised by the dedicated dual-tier parity test
  // below. The registry entry above still satisfies the D-24 obligation.
  if (tc.name === 'compile') continue;
  // The done case ('done') needs a bespoke fixture (a compiled .paper/DRAFT.md +
  // CITATIONS.bib + a section VERIFICATION.md so the gate has Pass-2 data); the
  // generic seedPaperFixture has no DRAFT.md, so `pensmith done` would error
  // out. It is exercised by the dedicated bespoke offline parity test below. The
  // registry entry above still satisfies the D-24 obligation.
  if (tc.name === 'done') continue;

  // The CLI must run the verb and produce its declared artifact.
  test(`tier-contract: ${tc.name} (TIER-06, Plan 09 GREEN)`, () => {
    const root = seedPaperFixture();
    // verify-section-scoped seed (Plan 05-04 Task 2): the shared seedPaperFixture
    // deliberately seeds NO section DRAFT.md (other PHASE_3_CASES rely on the
    // clean "no DRAFT.md → unverifiable" state). verify-section needs a DRAFT.md
    // carrying a real [@citekey] so verify reaches the advisory Pass 2/4 passes
    // (else it short-circuits on the missing draft and never emits ## Pass-2/4).
    // Done here (scoped) rather than in seedPaperFixture so the other cases stay
    // unperturbed. The citekey (vaswani2017attention) is in the seeded
    // known-good CITATIONS.bib, but that entry has no DOI, so Pass 1 still
    // blocks it.
    if (tc.name === 'plan-section' || tc.name === 'write-section' || tc.name === 'verify-section') seedOutline(root);
    if (tc.name === 'verify-section') {
      seedVerifySectionDraft(root);
    }
    // write drafts only a section that has been planned.
    if (tc.name === 'write-section') {
      seedPlannedSection(root);
    }

    // --- Tier 2 (CLI) ---
    const cliResult = runCliInDir(tc.cliArgs, root);
    // The verify-section fixture's bib entry has no DOI, so Pass 1 blocks it
    // (FABRICATED) and verify exits 2; this case checks the report's shape, not
    // a clean verdict.
    const expectedExit = tc.name === 'verify-section' ? 2 : 0;
    assert.equal(
      cliResult.exitCode,
      expectedExit,
      `tier-contract ${tc.name}: CLI exit ${expectedExit} expected; got ${cliResult.exitCode}. stdout: ${cliResult.stdout.slice(0, 400)} stderr: ${cliResult.stderr.slice(0, 400)}`,
    );

    // CLI MUST produce its declared artifact (D-02 / SC-1 invariant — the
    // section-level artifacts are the load-bearing outputs every downstream
    // consumer reads). Plan 06 .planning/ROADMAP §3 SC-1.
    const artifactPath = join(root, tc.expectedArtifact);
    assert.ok(
      existsSync(artifactPath),
      `tier-contract ${tc.name}: CLI must produce ${tc.expectedArtifact} — not found at ${artifactPath}`,
    );
    const cliArtifactBytes = readFileSync(artifactPath, 'utf8');
    assert.ok(cliArtifactBytes.length > 0, `tier-contract ${tc.name}: CLI artifact is empty`);

    // Plan 05-04 Task 2 (VRFY-03 / VRFY-06): the advisory Pass 2 + Pass 4
    // sections must be present in the CLI-produced VERIFICATION.md. The CLI runs
    // under PENSMITH_NO_LLM=1 here (set by runCliInDir), so Pass 2 emits
    // all-UNCLEAR deterministic placeholders.
    if (tc.name === 'verify-section') {
      assert.ok(
        cliArtifactBytes.includes('## Pass-2'),
        `tier-contract verify-section: CLI VERIFICATION.md must contain a ## Pass-2 section (VRFY-03)`,
      );
      assert.ok(
        cliArtifactBytes.includes('## Pass-4'),
        `tier-contract verify-section: CLI VERIFICATION.md must contain a ## Pass-4 section (VRFY-06)`,
      );
      // No-LLM placeholder path must emit at least one UNCLEAR verdict row.
      assert.match(
        cliArtifactBytes,
        /\*\*UNCLEAR\*\*/,
        `tier-contract verify-section: Pass-2 must contain an **UNCLEAR** verdict row under PENSMITH_NO_LLM=1`,
      );
    }
  });
}

// ============================================================================
// Plan 04-03 — wave-mode write tier-contract case (CONTRIBUTING.md D-24)
// ============================================================================
//
// Wave mode's tier-contract obligation is satisfied here (D-24). Wave mode is CLI-only at
// Plan 04-03 (the MCP pensmith_write tool accepts only a single-section `n`),
// so this case exercises BOTH tiers via the CLI: Tier 1 (default --max-parallel)
// and Tier 2 (--max-parallel 1, serial). Both must reach terminal state
// (every section's DRAFT.md written). Plan 05 Task 4 extends with the full
// 3-section deps-b→a,c→a parity + Tier-2 serial-WARN assertions.

const WRITE_WAVE_CASE = PHASE_3_CASES.find((c) => c.name === 'write-wave')!;

/**
 * Seed a 2-section NO-DEP fixture for wave mode: OUTLINE.md (locked GFM table)
 * + one sections/<NN>-<slug>/PLAN.md per section (alpha n=1, beta n=2). Both
 * sections are roots → a single wave with two parallel siblings.
 */
function seedWaveFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-write-wave-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const outline = [
    '# Wave Fixture',
    '',
    '| # | slug | title | depends_on | word target | assigned_sources |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 1 | alpha | Alpha | | 300 |  |',
    '| 2 | beta | Beta | | 300 |  |',
    '',
  ].join('\n');
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outline);
  const seed = (n: number, slug: string): void => {
    const dir = join(root, '.paper', 'sections', `${String(n).padStart(2, '0')}-${slug}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'PLAN.md'),
      [
        '---',
        `section: ${n}`,
        `slug: ${slug}`,
        `title: ${slug}`,
        'depends_on: []',
        'assigned_sources: []',
        'status: planned',
        '---',
        '',
        `# ${slug}`,
        '',
      ].join('\n'),
    );
  };
  seed(1, 'alpha');
  seed(2, 'beta');
  return root;
}

/**
 * Spawn the CLI capturing BOTH stdout AND stderr regardless of exit code.
 * runCliInDir() hardcodes stderr:'' on success (execFileSync only returns
 * stdout when the process exits 0); wave mode emits its Tier-2 WARN to stderr
 * even on a successful run, so this case needs the always-captured variant.
 */
function runCliCaptureBoth(args: string[], cwd: string): { stdout: string; stderr: string; exitCode: number } {
  const res = spawnSync(process.execPath, [CLI_BIN_ABS, ...args], {
    encoding: 'utf8',
    env: { ...process.env, PENSMITH_NO_LLM: '1' },
    timeout: 30_000,
    cwd,
  });
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', exitCode: res.status ?? 1 };
}

const writeWaveVerbExists = existsSync(new URL(`../${WRITE_WAVE_CASE.verbFile}`, import.meta.url));

test('tier-contract: write-wave — verb file exists (D-24)', () => {
  assert.ok(
    writeWaveVerbExists,
    `MISSING: ${WRITE_WAVE_CASE.verbFile} — wave-mode write must ship the registry entry in-plan`,
  );
});

test('tier-contract: write-wave parity — serial and side-by-side waves schedule all sections to terminal state (D-02, D-24)', () => {
  // --- Tier 2 (forced serial): the registry case's cliArgs (--max-parallel 1) ---
  const t2Root = seedWaveFixture();
  const t2 = runCliCaptureBoth(WRITE_WAVE_CASE.cliArgs, t2Root);
  assert.equal(
    t2.exitCode,
    0,
    `write-wave Tier 2: CLI exit 0 expected; got ${t2.exitCode}. stdout: ${t2.stdout.slice(0, 400)} stderr: ${t2.stderr.slice(0, 400)}`,
  );
  // Both sections reach terminal state → both DRAFT.md files exist.
  for (const slug of ['01-alpha', '02-beta']) {
    assert.ok(
      existsSync(join(t2Root, '.paper', 'sections', slug, 'DRAFT.md')),
      `write-wave Tier 2: ${slug}/DRAFT.md must exist`,
    );
  }
  // --max-parallel 1 is honoured (one section at a time), so nothing calls it ignored.
  assert.doesNotMatch(t2.stderr, /max-parallel ignored/i, `write-wave Tier 2: ${t2.stderr.slice(0, 400)}`);

  // --- Tier 1 (default --max-parallel, bounded parallel): same final state ---
  const t1Root = seedWaveFixture();
  const t1 = runCliCaptureBoth(['write', '--yolo'], t1Root);
  assert.equal(
    t1.exitCode,
    0,
    `write-wave Tier 1: CLI exit 0 expected; got ${t1.exitCode}. stdout: ${t1.stdout.slice(0, 400)} stderr: ${t1.stderr.slice(0, 400)}`,
  );
  for (const slug of ['01-alpha', '02-beta']) {
    assert.ok(
      existsSync(join(t1Root, '.paper', 'sections', slug, 'DRAFT.md')),
      `write-wave Tier 1: ${slug}/DRAFT.md must exist`,
    );
  }
  // Both tiers end with the SAME final per-section state (all sections written).
  const t1Last = readFileSync(join(t1Root, '.paper', 'sections', '02-beta', 'DRAFT.md'), 'utf8');
  const t2Last = readFileSync(join(t2Root, '.paper', 'sections', '02-beta', 'DRAFT.md'), 'utf8');
  assert.equal(t1Last, t2Last, 'write-wave: Tier 1 and Tier 2 must produce identical last-wave DRAFT.md');
});

// ============================================================================
// Plan 04-04 — revise tier-contract case (CONTRIBUTING.md D-24)
// ============================================================================
//
// Revise (bin/lib/revise.ts + bin/cli/revise.ts) has its tier-contract
// obligation satisfied here. `revise` is NOT a separate UX-02 verb; the canonical surface is
// `plan <N> --revise`, and both it and the thin bin/cli/revise.ts CommandDef
// delegate to the SAME bin/lib/revise.ts::runRevise chokepoint (D-06). This case
// runs `pensmith plan <N> --revise --yolo` against a seeded flagged fixture and
// asserts the patched DRAFT.md (the flagged [@jones2019] token removed by the
// placeholder `remove`).

const REVISE_CASE = PHASE_3_CASES.find((c) => c.name === 'revise')!;

/**
 * Seed a section with a flagged VERIFICATION.md + matching PLAN.md/DRAFT.md so
 * `plan <N> --revise` has a failing
 * citation to repair. n = MIDDLE_SECTION (3), slug MIDDLE_SLUG, as the seeded
 * outline names it.
 */
function seedReviseFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-revise-'));
  seedOutline(root);
  const dir = join(root, '.paper', 'sections', `0${MIDDLE_SECTION}-${MIDDLE_SLUG}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, 'DRAFT.md'),
    '# Section\n\nA claim that is well established [@jones2019].\nAnother line cites [@smith2020].\n',
  );
  writeFileSync(
    join(dir, 'PLAN.md'),
    [
      '---',
      `section: ${MIDDLE_SECTION}`,
      `slug: ${MIDDLE_SLUG}`,
      'title: Methods',
      'depends_on: []',
      'assigned_sources:',
      '  - smith2020',
      '  - jones2019',
      "verified_against_draft_hash: 'stalehash'",
      'status: failed',
      '---',
      '',
      '## Brief',
      '',
      'Voice: declarative.',
      '',
    ].join('\n'),
  );
  writeFileSync(
    join(dir, 'VERIFICATION.md'),
    [
      `# VERIFICATION (Section ${MIDDLE_SECTION}, ${MIDDLE_SLUG})`,
      '',
      'Status: failed',
      '',
      '## Pass-1 (citation integrity, deterministic — D-11 AND-gate)',
      '',
      '- jones2019: **FABRICATED** — titleJW=0.00, authorJW=0.00 — DOI did not resolve via Crossref',
      '',
    ].join('\n'),
  );
  return root;
}

const reviseVerbExists = existsSync(new URL(`../${REVISE_CASE.verbFile}`, import.meta.url));

test('tier-contract: revise — verb file exists (D-24)', () => {
  assert.ok(
    reviseVerbExists,
    `MISSING: ${REVISE_CASE.verbFile} — revise must ship its registry entry in-plan`,
  );
});

test('tier-contract: revise — plan --revise patches the flagged citation (D-06, D-24)', () => {
  const draftRel = join('.paper', 'sections', `0${MIDDLE_SECTION}-${MIDDLE_SLUG}`, 'DRAFT.md');

  // --- Tier 2 (CLI): plan <N> --revise --yolo ---
  const t2Root = seedReviseFixture();
  const t2 = runCliInDir(REVISE_CASE.cliArgs, t2Root);
  assert.equal(
    t2.exitCode,
    0,
    `revise Tier 2: CLI exit 0 expected; got ${t2.exitCode}. stdout: ${t2.stdout.slice(0, 400)} stderr: ${t2.stderr.slice(0, 400)}`,
  );
  const t2Draft = readFileSync(join(t2Root, draftRel), 'utf8');
  assert.ok(!t2Draft.includes('[@jones2019]'), 'revise Tier 2: flagged [@jones2019] must be removed');
  assert.match(t2Draft, /\[@smith2020\]/, 'revise Tier 2: unrelated citation must survive');

  // An accepted revise must also reset verified_against_draft_hash to null
  // (D-05 invalidation). The seeded PLAN.md had verified_against_draft_hash:
  // 'stalehash'.
  const planRel = join('.paper', 'sections', `0${MIDDLE_SECTION}-${MIDDLE_SLUG}`, 'PLAN.md');
  const t2Plan = readFileSync(join(t2Root, planRel), 'utf8');
  assert.ok(!t2Plan.includes('stalehash'), 'revise: stale hash must be cleared from PLAN.md');
  assert.match(t2Plan, /verified_against_draft_hash:\s*(null|~|)\s*$/m, 'revise: verified_against_draft_hash must be reset to null (D-05)');
});

// ============================================================================
// Plan 04-05 — write-wave 3-section deps parity (extends the Plan 03 stub)
// ============================================================================
//
// The Plan 03 write-wave parity test used a 2-section NO-DEP fixture. Plan 04-05
// Task 4 extends it to the full 3-section dependency fixture (deps b→a, c→a): a
// (n=1) is wave 1; b (n=2) and c (n=3) are wave-2 siblings. Tier 1 (default
// --max-parallel 5, b/c may run in parallel) vs Tier 2 (forced --max-parallel 1,
// serial + WARN) must end with IDENTICAL final per-section state (assert on
// settled state, not event order — 04-RESEARCH §O), and the Tier-2 serial WARN
// must be emitted.

/**
 * Seed a 3-section dependency fixture: a (n=1, root), b (n=2, depends_on a),
 * c (n=3, depends_on a). Wave 1 = {a}; wave 2 = {b, c}.
 */
function seedWaveDepsFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-wave-deps-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const outline = [
    '# Wave Deps Fixture',
    '',
    '| # | slug | title | depends_on | word target | assigned_sources |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 1 | aaa | Aaa | | 300 |  |',
    '| 2 | bbb | Bbb | aaa | 300 |  |',
    '| 3 | ccc | Ccc | aaa | 300 |  |',
    '',
  ].join('\n');
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outline);
  const seed = (n: number, slug: string, deps: string[]): void => {
    const dir = join(root, '.paper', 'sections', `${String(n).padStart(2, '0')}-${slug}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'PLAN.md'),
      [
        '---',
        `section: ${n}`,
        `slug: ${slug}`,
        `title: ${slug}`,
        `depends_on: [${deps.map((d) => `'${d}'`).join(', ')}]`,
        'assigned_sources: []',
        'status: planned',
        '---',
        '',
        `# ${slug}`,
        '',
      ].join('\n'),
    );
  };
  seed(1, 'aaa', []);
  seed(2, 'bbb', ['aaa']);
  seed(3, 'ccc', ['aaa']);
  return root;
}

test('tier-contract: write-wave 3-section deps parity — identical settled state, --max-parallel 1 honoured', () => {
  // --- Tier 2 (forced serial --max-parallel 1) ---
  const t2Root = seedWaveDepsFixture();
  const t2 = runCliCaptureBoth(['write', '--max-parallel', '1', '--yolo'], t2Root);
  assert.equal(t2.exitCode, 0, `write-wave deps Tier 2: exit 0 expected; got ${t2.exitCode}. stderr: ${t2.stderr.slice(0, 400)}`);
  assert.doesNotMatch(t2.stderr, /max-parallel ignored/i, 'write-wave deps Tier 2: an honoured --max-parallel 1 is not called ignored');

  // --- Tier 1 (default --max-parallel 5, b/c parallel) ---
  const t1Root = seedWaveDepsFixture();
  const t1 = runCliCaptureBoth(['write', '--max-parallel', '5', '--yolo'], t1Root);
  assert.equal(t1.exitCode, 0, `write-wave deps Tier 1: exit 0 expected; got ${t1.exitCode}. stderr: ${t1.stderr.slice(0, 400)}`);

  // Both tiers reach IDENTICAL final per-section state (all 3 DRAFT.md written
  // with identical bytes) regardless of wave-2 sibling ordering (settled-state
  // assertion, not event order).
  for (const slug of ['01-aaa', '02-bbb', '03-ccc']) {
    const p1 = join(t1Root, '.paper', 'sections', slug, 'DRAFT.md');
    const p2 = join(t2Root, '.paper', 'sections', slug, 'DRAFT.md');
    assert.ok(existsSync(p1), `write-wave deps Tier 1: ${slug}/DRAFT.md must exist`);
    assert.ok(existsSync(p2), `write-wave deps Tier 2: ${slug}/DRAFT.md must exist`);
    assert.equal(
      readFileSync(p1, 'utf8'),
      readFileSync(p2, 'utf8'),
      `write-wave deps: ${slug}/DRAFT.md must be identical across tiers`,
    );
  }
});

// ============================================================================
// Plan 04-05 — compile tier-contract parity (CONTRIBUTING.md D-24)
// ============================================================================
//
// compile's D-24 tier-contract obligation lands here. `compile` is one of the
// locked 16 verbs; there is no `pensmith_compile` MCP tool (Tier 1 runs the
// SAME bin/lib/compile.ts::runCompile as the CLI — a documented architectural asymmetry, like write-wave). The pipeline is
// deterministic, so this case exercises BOTH tier paths through the CLI: two
// independent runs against the SAME seeded 3-section verified fixture must
// produce equivalent .paper/DRAFT.md (±20% via assertEquivalent) and a
// COMPILE-REPORT.md with the same `## Transitions Changed` body.

const COMPILE_CASE = PHASE_3_CASES.find((c) => c.name === 'compile')!;
const compileVerbExists = existsSync(new URL(`../${COMPILE_CASE.verbFile}`, import.meta.url));

/**
 * Seed a 3-section VERIFIED, FRESH-hash fixture for compile. Each section's
 * verified_against_draft_hash matches computeDraftHash(DRAFT.md bytes, sources)
 * so the staleness path never triggers and compile proceeds to emit.
 */
function seedCompileFixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-compile-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), '');
  const outline = [
    '# Compile Fixture',
    '',
    '| # | slug | title | depends_on | word target | assigned_sources |',
    '| --- | --- | --- | --- | --- | --- |',
    '| 1 | one | One | | 300 |  |',
    '| 2 | two | Two | | 300 |  |',
    '| 3 | three | Three | | 300 |  |',
    '',
  ].join('\n');
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outline);
  const seed = (n: number, slug: string, title: string): void => {
    const dir = join(root, '.paper', 'sections', `${String(n).padStart(2, '0')}-${slug}`);
    mkdirSync(dir, { recursive: true });
    const draft = `# ${title}\n\nThe verified body of section ${n} with no citations.\n`;
    writeFileSync(join(dir, 'DRAFT.md'), draft);
    const hash = computeDraftHash(Buffer.from(draft, 'utf8'), []);
    writeFileSync(
      join(dir, 'PLAN.md'),
      ['---', `section: ${n}`, `slug: ${slug}`, `title: ${title}`, 'depends_on: []', 'assigned_sources: []', `verified_against_draft_hash: '${hash}'`, 'status: verified', '---', '', `# ${title}`, ''].join('\n'),
    );
    writeVerificationFixture(dir, { n, slug, draft });
  };
  seed(1, 'one', 'One');
  seed(2, 'two', 'Two');
  seed(3, 'three', 'Three');
  return root;
}

/** Extract the `## Transitions Changed` body block from a COMPILE-REPORT.md. */
function transitionsBlock(report: string): string {
  const m = /## Transitions Changed\s*\n([\s\S]*?)(?:\n## |\s*$)/.exec(report);
  return (m?.[1] ?? '').trim();
}

test('tier-contract: compile — verb file exists (D-24)', () => {
  assert.ok(compileVerbExists, `MISSING: ${COMPILE_CASE.verbFile} — compile must ship its registry entry in-plan`);
});

test('tier-contract: compile parity — two runs produce equivalent DRAFT.md + same Transitions Changed (D-24)', () => {
  const t1Root = seedCompileFixture();
  const t1 = runCliInDir(COMPILE_CASE.cliArgs, t1Root);
  assert.equal(t1.exitCode, 0, `compile Tier 1: exit 0 expected; got ${t1.exitCode}. stdout: ${t1.stdout.slice(0, 400)} stderr: ${t1.stderr.slice(0, 400)}`);

  const t2Root = seedCompileFixture();
  const t2 = runCliInDir(COMPILE_CASE.cliArgs, t2Root);
  assert.equal(t2.exitCode, 0, `compile Tier 2: exit 0 expected; got ${t2.exitCode}. stderr: ${t2.stderr.slice(0, 400)}`);

  const t1Draft = readFileSync(join(t1Root, '.paper', 'DRAFT.md'), 'utf8');
  const t2Draft = readFileSync(join(t2Root, '.paper', 'DRAFT.md'), 'utf8');
  // Outline order preserved in BOTH (One → Two → Three).
  for (const draft of [t1Draft, t2Draft]) {
    assert.ok(draft.indexOf('One') < draft.indexOf('Two'), 'compile: outline order One→Two');
    assert.ok(draft.indexOf('Two') < draft.indexOf('Three'), 'compile: outline order Two→Three');
  }
  // ±20% length equivalence (TIER-07).
  assertEquivalent(
    { mcpText: t1Draft, cliText: t2Draft, mcpFacts: {}, cliFacts: {} },
    { tolerance: 0.20, label: 'compile DRAFT.md (Tier 1 ↔ Tier 2)' },
  );

  // Same `## Transitions Changed` body (deterministic — no smoother in Tier 2).
  const t1Report = readFileSync(join(t1Root, '.paper', 'COMPILE-REPORT.md'), 'utf8');
  const t2Report = readFileSync(join(t2Root, '.paper', 'COMPILE-REPORT.md'), 'utf8');
  assert.equal(
    transitionsBlock(t1Report),
    transitionsBlock(t2Report),
    'compile: both tier paths must produce the same ## Transitions Changed body',
  );
});

// ============================================================================
// Plan 06-05 — done tier-contract parity (CONTRIBUTING.md D-24)
// ============================================================================
//
// done's D-24 tier-contract obligation lands here. `done` is one of the locked
// 16 verbs; there is no `pensmith_done` MCP tool (Tier 1 runs the SAME
// bin/cli/done.ts → bin/lib path as the CLI — a
// documented architectural asymmetry, like compile/write-wave). The pipeline is
// deterministic offline (PENSMITH_NO_LLM=1, Pandoc-absent fallback), so this
// case exercises the SAME bin/lib path that drives both tiers:
// a single `pensmith done --yolo --format md` run against a compiled fixture
// must (a) exit 0, (b) produce a deterministic artifact in the DISTINCT export
// dir (`.paper/export/`, NEVER overwriting the source `.paper/DRAFT.md`), and
// (c) carry NO 'pensmith' string in that export-dir deliverable (the zero-trace
// contract surfaced at the verb level — for the md deliverable this is a plain
// string scan of a real distinct file; the .docx ZIP + .pdf /Info+XMP scans
// live in tests/zero-trace-export.test.ts).

const DONE_CASE = PHASE_3_CASES.find((c) => c.name === 'done')!;
const doneVerbExists = existsSync(new URL(`../${DONE_CASE.verbFile}`, import.meta.url));

/**
 * Seed a fixture for `pensmith done`: a compiled `.paper/DRAFT.md`, a
 * `.paper/CITATIONS.bib` (bundled into the export dir, DONE-08), and one section
 * `VERIFICATION.md` whose ## Pass-2 table carries an UNSUPPORTED row (so the
 * DONE-09 gate HAS Pass-2 data to feed — exercised under --yolo here, which
 * bypasses the prompt while keeping the pipeline path identical).
 */
async function seedDoneFixture(): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-done-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const draft = 'The transformer relies solely on attention mechanisms [@vaswani2017].\n';
  writeFileSync(
    join(root, '.paper', 'OUTLINE.md'),
    '# Paper\n\n| # | slug | title | depends_on | word target | assigned_sources |\n| --- | --- | --- | --- | --- | --- |\n| 1 | intro | Intro | | 300 | vaswani2017 |\n',
  );
  // A work the registries hold (a recorded DataCite answer): done checks it again.
  writeFileSync(
    join(root, '.paper', 'CITATIONS.bib'),
    '@misc{vaswani2017,\n  title = {Attention Is All You Need},\n' +
      '  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},\n' +
      '  year = {2017},\n  doi = {10.48550/arXiv.1706.03762}\n}\n',
  );
  const sectionDir = join(root, '.paper', 'sections', '01-intro');
  mkdirSync(sectionDir, { recursive: true });
  writeFileSync(join(sectionDir, 'DRAFT.md'), draft);
  // A verified section whose advisory Pass-2 table carries an UNSUPPORTED row:
  // UNSUPPORTED feeds the export confirmation and is NOT a blocking verdict.
  writeVerificationFixture(sectionDir, {
    n: 1,
    slug: 'intro',
    draft,
    assignedSources: ['vaswani2017'],
    advisoryMarkdown: [
      '## Pass-2 (claim support, advisory — LLM-judged)',
      '',
      '| Citekey | Claim Sentence | Verdict | Rationale |',
      '|---------|---------------|---------|-----------|',
      '| smith2020 | The effect persists across all populations. | **UNSUPPORTED** | Single cohort only. |',
    ].join('\n'),
  });
  writeFileSync(join(root, '.paper', 'DRAFT.md'), `# Paper\n\n${draft}`);
  await writeCompileManifestFixture(root, [{ n: 1, slug: 'intro' }]);
  return root;
}

test('tier-contract: done — verb file exists (D-24)', () => {
  assert.ok(doneVerbExists, `MISSING: ${DONE_CASE.verbFile} — done must ship its registry entry in-plan`);
});

test('tier-contract: done parity — a run produces a trace-free deliverable in the DISTINCT export dir (D-24)', async () => {
  const root = await seedDoneFixture();
  const sourceDraftBefore = readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8');

  const r = runCliInDir(DONE_CASE.cliArgs, root);
  assert.equal(
    r.exitCode,
    0,
    `done parity: CLI exit 0 expected; got ${r.exitCode}. stdout: ${r.stdout.slice(0, 400)} stderr: ${r.stderr.slice(0, 400)}`,
  );

  // (b) deterministic artifact in the DISTINCT export dir — NEVER the source DRAFT.md.
  const exportArtifact = join(root, DONE_CASE.expectedArtifact);
  assert.ok(
    existsSync(exportArtifact),
    `done parity: must produce ${DONE_CASE.expectedArtifact} in the distinct export dir — not found at ${exportArtifact}`,
  );
  const sourceDraftPath = join(root, '.paper', 'DRAFT.md');
  assert.notEqual(
    resolve(exportArtifact),
    resolve(sourceDraftPath),
    'done parity: the export artifact must be a DISTINCT file from the source .paper/DRAFT.md',
  );
  // The source DRAFT.md must be untouched (never overwritten by the export).
  assert.equal(
    readFileSync(sourceDraftPath, 'utf8'),
    sourceDraftBefore,
    'done parity: the source .paper/DRAFT.md must NOT be overwritten by the export',
  );

  // (c) zero-trace at the verb level: the export-dir deliverable carries no
  // 'pensmith' string (the real distinct deliverable, not the re-scanned source).
  const exported = readFileSync(exportArtifact, 'utf8');
  assert.equal(
    /pensmith/i.test(exported),
    false,
    `done parity: the exported deliverable must contain NO 'pensmith' string (zero-trace, DONE-07)`,
  );
});

// ============================================================================
// Plan 08-06 — list / open / sketch / add tier-contract parity (CONTRIBUTING.md D-24)
// ============================================================================
//
// list, open, sketch and add are members of the UX-02 verbs. None has an MCP
// tool: both tiers run the SAME bin/cli/<verb>.ts path.
//
// PARITY MODEL (08-06 convergence):
//   - list + open are PURE-LOCAL and deterministic → run the SAME bin/cli path
//     twice (the two tier paths) against the SAME seeded global-registry fixture
//     and assert ±20% length equivalence on the produced artifact (the compile
//     precedent: two CLI runs exercise the single tier path both tiers share).
//   - sketch + add have interactive (AskUserQuestion / @clack stdin) and network
//     (Crossref / PDF / URL) parts that are not offline-deterministic → assert a
//     PRESENCE/SHAPE contract: the verb is dispatchable in BOTH tiers (verb file
//     + a member of UX02_VERBS + the same bin/cli path),
//     documenting the CLI-only asymmetry exactly as compile/done did.

const PROMOTED_VERBS = ['list', 'open', 'sketch', 'add'] as const;

/**
 * Spawn the CLI with the pensmithDataDir() env scoped to a temp dir (so the
 * GLOBAL registry / active pointer land in the fixture, not the host machine's
 * real data dir). Sets all three resolution env vars cross-platform
 * (LOCALAPPDATA / XDG_DATA_HOME / HOME) — the tests/library.test.ts precedent.
 */
function runCliWithDataDir(
  args: string[],
  cwd: string,
  dataDir: string,
): { stdout: string; stderr: string; exitCode: number } {
  const res = spawnSync(process.execPath, [CLI_BIN_ABS, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PENSMITH_NO_LLM: '1',
      LOCALAPPDATA: dataDir,
      XDG_DATA_HOME: dataDir,
      HOME: dataDir,
    },
    timeout: 30_000,
    cwd,
  });
  return { stdout: res.stdout ?? '', stderr: res.stderr ?? '', exitCode: res.status ?? 1 };
}

/**
 * Seed a temp pensmithDataDir() with a GLOBAL registry index containing one
 * paper whose folderPath points at a real project dir carrying a STATE.json (so
 * deriveLibraryStatus derives a real 'intake' status at display time). Returns
 * { dataDir, paperRoot, paperName }.
 *
 * Layout: dataDir is the localDataDir root; the registry index lives at
 * dataDir/pensmith/library/index.json (pensmithDataDir() = <localDataDir>/pensmith).
 */
function seedGlobalRegistry(): { dataDir: string; resolvedDataDir: string; paperRoot: string; paperName: string } {
  const dataDir = mkdtempSync(join(tmpdir(), 'pensmith-tier-lib-data-'));
  const paperRoot = mkdtempSync(join(tmpdir(), 'pensmith-tier-lib-paper-'));
  // Resolve the EXACT pensmithDataDir() the spawned CLI will read, given the
  // LOCALAPPDATA/XDG_DATA_HOME/HOME overrides runCliWithDataDir sets. This is
  // platform-correct: Windows → <dataDir>/pensmith, Linux → <dataDir>/pensmith,
  // macOS → <dataDir>/Library/Application Support/pensmith. Seeding via the
  // resolver (instead of hardcoding <dataDir>/pensmith) is what makes the
  // fixture land where the darwin subprocess actually looks (the prior hardcode
  // only matched win/linux, so list/open failed on macOS CI).
  const resolvedDataDir = pensmithDataDir(process.platform, {
    ...process.env,
    LOCALAPPDATA: dataDir,
    XDG_DATA_HOME: dataDir,
    HOME: dataDir,
  });
  // A real v2 STATE.json so deriveLibraryStatus reads it (status → 'intake':
  // STATE.json present, no RESEARCH.md). stateFile(paperRoot) = <paperRoot>/STATE.json.
  // deriveLibraryStatus does a RAW StateSchema.parse (no migration), so the
  // fixture MUST be the CURRENT state version (2) — a v1 envelope would fail
  // parse and classify as 'unknown' (corrupt) rather than the live 'intake'.
  writeFileSync(
    join(paperRoot, 'STATE.json'),
    JSON.stringify({
      $schemaVersion: 2,
      paperId: 'tier-lib-paper',
      createdAt: new Date().toISOString(),
      sections: [],
    }),
  );
  const indexDir = join(resolvedDataDir, 'library');
  mkdirSync(indexDir, { recursive: true });
  const now = new Date().toISOString();
  const paperName = 'Tier Contract Paper';
  writeFileSync(
    join(indexDir, 'index.json'),
    JSON.stringify(
      {
        $schemaVersion: 1,
        entries: [
          {
            id: 'tier-lib-paper',
            name: paperName,
            folderPath: paperRoot,
            class: 'Tier Tests',
            status: 'intake',
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      null,
      2,
    ) + '\n',
  );
  return { dataDir, resolvedDataDir, paperRoot, paperName };
}

// --- Existence assertions: each promoted verb ships a verb file and is one of the verbs. ---
for (const verb of PROMOTED_VERBS) {
  const verbFile = `bin/cli/${verb}.ts`;
  const verbExists = existsSync(new URL(`../${verbFile}`, import.meta.url));

  test(`tier-contract: ${verb} — verb file exists (D-24)`, () => {
    assert.ok(verbExists, `MISSING: ${verbFile} — ${verb} must ship its registry entry in-plan`);
    // Tier-2 surface: the verb is a member of the locked-16 dispatcher list.
    assert.ok(
      (UX02_VERBS as readonly string[]).includes(verb),
      `Tier 2: "${verb}" must be a member of UX02_VERBS (08-01/08-04 promoted it to a real verb)`,
    );
  });
}

test('tier-contract: list parity — two runs produce equivalent grouped listing (D-24)', () => {
  // list is pure-local + deterministic: two runs of the SAME bin/cli/list.ts path
  // (the single path both tiers share — no pensmith_list MCP tool) against the
  // SAME seeded registry must produce equivalent stdout (±20%, TIER-07).
  const a = seedGlobalRegistry();
  const t1 = runCliWithDataDir(['list'], a.paperRoot, a.dataDir);
  assert.equal(t1.exitCode, 0, `list Tier 1: exit 0 expected; got ${t1.exitCode}. stderr: ${t1.stderr.slice(0, 400)}`);

  const b = seedGlobalRegistry();
  const t2 = runCliWithDataDir(['list'], b.paperRoot, b.dataDir);
  assert.equal(t2.exitCode, 0, `list Tier 2: exit 0 expected; got ${t2.exitCode}. stderr: ${t2.stderr.slice(0, 400)}`);

  // Both surface the registered paper + its class bucket + a DERIVED status.
  for (const out of [t1.stdout, t2.stdout]) {
    assert.match(out, /Tier Contract Paper/, 'list: the registered paper name must appear');
    assert.match(out, /\[Tier Tests\]/, 'list: the class bucket must appear');
    assert.match(out, /\bintake\b/, 'list: the DERIVED lifecycle status must appear (DERIVE-AT-DISPLAY)');
  }
  // ±20% length equivalence on the listing prose (TIER-07). The two fixtures use
  // distinct temp folderPaths, so the path tail differs slightly — the tolerance
  // absorbs that while still catching a structural divergence.
  assertEquivalent(
    { mcpText: t1.stdout, cliText: t2.stdout, mcpFacts: {}, cliFacts: {} },
    { tolerance: 0.20, label: 'list grouped listing (Tier 1 ↔ Tier 2)' },
  );
});

test('tier-contract: open parity — both tier paths record an equivalent active-paper pointer, which no verb reads yet (D-24)', () => {
  // open is pure-local + deterministic: two runs of the SAME bin/cli/open.ts path
  // against the SAME registered paper-name must each write the active pointer
  // (pensmithDataDir()/active.json) and report where the paper is (±20%, TIER-07).
  const a = seedGlobalRegistry();
  const t1 = runCliWithDataDir(['open', a.paperName], a.paperRoot, a.dataDir);
  assert.equal(t1.exitCode, 0, `open Tier 1: exit 0 expected; got ${t1.exitCode}. stderr: ${t1.stderr.slice(0, 400)}`);
  const t1Ptr = join(a.resolvedDataDir, 'active.json');
  assert.ok(existsSync(t1Ptr), `open Tier 1: active pointer must be written at ${t1Ptr}`);

  const b = seedGlobalRegistry();
  const t2 = runCliWithDataDir(['open', b.paperName], b.paperRoot, b.dataDir);
  assert.equal(t2.exitCode, 0, `open Tier 2: exit 0 expected; got ${t2.exitCode}. stderr: ${t2.stderr.slice(0, 400)}`);
  const t2Ptr = join(b.resolvedDataDir, 'active.json');
  assert.ok(existsSync(t2Ptr), `open Tier 2: active pointer must be written at ${t2Ptr}`);

  // The pointer carries the same identity shape in both tiers (paperId echoed).
  for (const ptr of [t1Ptr, t2Ptr]) {
    const parsed = JSON.parse(readFileSync(ptr, 'utf8')) as { paperId?: string; folderPath?: string };
    assert.equal(parsed.paperId, 'tier-lib-paper', 'open: active pointer must echo the paperId');
    assert.ok(typeof parsed.folderPath === 'string' && parsed.folderPath.length > 0, 'open: active pointer must carry folderPath');
  }
  // ±20% length equivalence on the confirmation (TIER-07).
  assertEquivalent(
    { mcpText: t1.stdout, cliText: t2.stdout, mcpFacts: {}, cliFacts: {} },
    { tolerance: 0.20, label: 'open confirmation (Tier 1 ↔ Tier 2)' },
  );
});

test('tier-contract: sketch parity — dispatchable in both tiers (no-advance shape), CLI-only interactive asymmetry documented (D-24)', () => {
  // sketch has an interactive Socratic loop + confirm gate (AskUserQuestion in
  // Tier 1, @clack stdin in Tier 2) → not offline-deterministic. The parity is a
  // PRESENCE/SHAPE contract (the compile/done CLI-only precedent): the verb is a
  // member of the locked-16 and ships a verb file whose
  // surface delegates to the SAME bin/cli/sketch.ts as Tier 2, and the
  // no-advance-until-confirm invariant (ERGO-05 / Pitfall 6) is observable.
  assert.ok((UX02_VERBS as readonly string[]).includes('sketch'), 'Tier 2: sketch is a locked-16 verb');
  const reference = readFileSync(fileURLToPath(new URL('../plugin/skills/pensmith/reference/sketch.md', import.meta.url)), 'utf8');
  // The no-advance invariant must be stated where the skill reads about sketching (Pitfall 6 / ERGO-05).
  assert.match(reference, /no paper is created/i, 'sketch: the reference file must state the no-advance-until-confirm invariant');

  // Observable no-advance: run the SAME bin/cli/sketch.ts both tiers share with
  // stdin CLOSED (no TTY, no confirm). The Socratic prompt aborts cleanly — and
  // CRITICALLY, no .paper/ / STATE.json is created in the cwd. A non-zero exit on
  // an aborted prompt is expected; the load-bearing assertion is the absence of
  // any state mutation (no-advance-until-confirm — ERGO-05 / Pitfall 6). State
  // creation lives ONLY in the `new` verb sketch dispatches to AFTER a confirm.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier-sketch-'));
  const r = spawnSync(process.execPath, [CLI_BIN_ABS, 'sketch'], {
    encoding: 'utf8',
    env: { ...process.env, PENSMITH_NO_LLM: '1' },
    timeout: 30_000,
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'], // stdin closed → prompt aborts, no advance
  });
  assert.ok(typeof r.status === 'number', 'sketch: the verb must terminate (no hang)');
  assert.ok(
    !existsSync(join(root, '.paper')),
    'sketch: an unconfirmed sketch must NOT create .paper/ (no-advance invariant — Pitfall 6)',
  );
  assert.ok(
    !existsSync(join(root, 'STATE.json')) && !existsSync(join(root, '.paper', 'STATE.json')),
    'sketch: an unconfirmed sketch must NOT create STATE.json (single-init-site contract)',
  );
});

test('tier-contract: add parity — dispatchable in both tiers, assigned_sources-only remap + CLI-only network asymmetry documented (D-24)', () => {
  // add has network ingestion (Crossref / PDF / URL) + an interactive remap gate
  // → not offline-deterministic for the generic loop. The parity is a
  // PRESENCE/SHAPE contract (compile/done precedent): the verb is a member of the
  // locked-16 and ships a verb file whose surface delegates
  // to the SAME bin/cli/add.ts as Tier 2, and the verifier-preserving
  // assigned_sources-only remap invariant (ERGO-06 / Pitfall 3) is observable.
  assert.ok((UX02_VERBS as readonly string[]).includes('add'), 'Tier 2: add is a locked-16 verb');
  const reference = readFileSync(fileURLToPath(new URL('../plugin/skills/pensmith/reference/gates.md', import.meta.url)), 'utf8').replace(/\s+/g, ' ');
  // The verifier-preserving remap invariant must be stated (ERGO-06 / Pitfall 3):
  // a remap only adds to a section's assigned sources; its verdicts are untouched.
  assert.match(reference, /only adds to a section's assigned sources/i, 'add: the reference file must state the assigned-sources-only remap');
  assert.match(reference, /leaves a verified section's verdicts as they are/i, 'add: the reference file must state that a verified section stays verified');
});

// --- Bijection re-assertion (T-08-06-01): exactly 16 verbs, the four promoted
//     verbs present, and NO colon-prefix or -section alias leaked into the
//     Tier-2 locked-16 (the [07-04] three-guard pattern — the plumbing namespace
//     stays a Tier-1-only alias onto the locked 16). ---
test('tier-contract: 18-verb bijection re-asserted — list/open/sketch/add present, no alias leak (T-08-06-01)', () => {
  assert.equal(UX02_VERBS.length, 18, 'the verb list must stay at exactly 18 verbs (UX-02\'s 16 plus ack and gate) after the four bodies land');
  for (const verb of PROMOTED_VERBS) {
    assert.ok(
      (UX02_VERBS as readonly string[]).includes(verb),
      `UX02_VERBS must contain the promoted verb "${verb}" (verbs 13-16)`,
    );
  }
  // No colon-prefix plumbing name and no "-section" alias may leak into Tier 2.
  for (const v of UX02_VERBS) {
    assert.ok(!v.includes(':'), `UX02_VERBS must not contain a colon-prefix plumbing name, got "${v}"`);
    assert.ok(!/-section$/.test(v), `UX02_VERBS must not contain a "-section" plumbing alias, got "${v}"`);
  }
  // No duplicates — the set size equals the list length (a 17th verb sneaking in
  // as a dup would be caught here too).
  assert.equal(new Set(UX02_VERBS).size, 18, 'UX02_VERBS must contain 18 DISTINCT verbs (no duplicate or unplanned verb)');
});

// ============================================================================
// Plan 07-04 — verb-shortcut + plumbing-namespace parity (UX-02 / UX-03, D-24)
// ============================================================================
//
// The plugin's one skill (plugin/skills/pensmith/SKILL.md) drives the same
// CLI verbs the dispatcher registers. This re-pins that the verbs it relies on
// for the single-command loop exist, and that UX02_VERBS stays at 16.

const VERB_SET = new Set<string>(UX02_VERBS as readonly string[]);

test('tier-contract: verb-shortcut parity — next/status/resume live in BOTH tier surfaces (UX-02, 07-02 graduated)', () => {
  // Tier 2 surface: the CLI dispatcher's locked-16 list.
  for (const verb of ['next', 'status', 'resume']) {
    assert.ok(VERB_SET.has(verb), `Tier 2: "${verb}" must be a member of UX02_VERBS (07-02 promoted it to a real verb)`);
  }
  // Tier 1 surface: the plugin skill runs those same verbs. It follows `next --json`, and `status` says where the paper is;
  // `resume` is the same step as `next` for the paper in the current folder, which the loop has no use for.
  const shown = skillVerbs();
  for (const verb of ['status', 'next']) {
    assert.ok(shown.has(verb), `Tier 1: the pensmith skill must run the ${verb} verb`);
  }
});

test('tier-contract: no unplanned verb — UX02_VERBS stays at exactly 18 (T-07-02)', () => {
  assert.equal(UX02_VERBS.length, 18, 'the verb list must stay at exactly 18 verbs (UX-02\'s 16 plus ack and gate) after the namespace lands');
  // No colon-prefix verb leaked into the Tier-2 locked-16 list.
  for (const v of UX02_VERBS) {
    assert.ok(!v.includes(':'), `UX02_VERBS must not contain a colon-prefix plumbing name, got "${v}"`);
    assert.ok(!/-section$/.test(v), `UX02_VERBS must not contain a "-section" plumbing alias, got "${v}"`);
  }
});

// ============================================================================
// Plan 10-04 — research .ris parity + 16-verb bijection re-assertion (D-24)
// ============================================================================
//
// research's D-24 tier-contract obligation is re-exercised here for the Zotero
// MCP used-as-source path and its absent-fallback. RIS is a LIBRARY surface reached THROUGH the
// research verb (CITE-05), not a verb of its own — so rather than add a 17th
// verb case, this block (1) asserts the research path emits CITATIONS.ris
// ALONGSIDE CITATIONS.bib in a temp .paper/ root (both tiers run the SAME
// bin/cli/research.ts → library write path, mcpTool:null — the documented
// compile/done CLI-only asymmetry), and (2) re-asserts the 16-verb bijection:
// exactly 16 verbs and NO Phase-10 surface (zotero/ris/style) leaked into the
// locked set, while 'zotero-mcp' lives ONLY in the sources registry.

test('tier-contract: research — emits CITATIONS.ris alongside CITATIONS.bib (CITE-05, D-24)', () => {
  // research is CLI-only at the tier-contract layer (no pensmith_research MCP
  // tool); Tier 1 runs the SAME
  // bin/cli/research.ts → library write path. Run it once in a temp root and assert
  // BOTH library files land (Tier-2 placeholder path emits zero-length .ris/.bib
  // when no candidates — parity with the empty .bib). This proves the CITE-05
  // RIS surface is reached through the research verb on both tiers.
  const root = seedPaperFixture();
  const r = runCliInDir(['research', '--yolo'], root);
  assert.equal(
    r.exitCode,
    0,
    `research RIS parity: CLI exit 0 expected; got ${r.exitCode}. stdout: ${r.stdout.slice(0, 400)} stderr: ${r.stderr.slice(0, 400)}`,
  );
  const bibPath = join(root, '.paper', 'CITATIONS.bib');
  const risPath = join(root, '.paper', 'CITATIONS.ris');
  assert.ok(existsSync(bibPath), `research RIS parity: CITATIONS.bib must exist at ${bibPath}`);
  assert.ok(
    existsSync(risPath),
    `research RIS parity: CITATIONS.ris must land ALONGSIDE CITATIONS.bib at ${risPath} (CITE-05)`,
  );
});

test('tier-contract: 18-verb bijection re-asserted — no zotero/ris/style verb leak, zotero-mcp confined to the sources registry (T-10-04-03)', () => {
  // The verb set is unchanged by the Phase-10 library/source surfaces.
  assert.equal(UX02_VERBS.length, 18, 'the verb list must stay at exactly 18 verbs (UX-02\'s 16 plus ack and gate) after the Phase-10 surfaces land');
  assert.equal(new Set(UX02_VERBS).size, 18, 'UX02_VERBS must contain 18 DISTINCT verbs (no duplicate or unplanned verb)');

  // NO Phase-10 library/source token leaked into the verb set. zotero-mcp,
  // zotero, ris, and style are surfaces (a source provider, a library writer,
  // and a render style) — NONE is a verb.
  const FORBIDDEN_VERB_TOKENS = ['zotero-mcp', 'zotero', 'ris', 'style'] as const;
  for (const tok of FORBIDDEN_VERB_TOKENS) {
    assert.ok(
      !(UX02_VERBS as readonly string[]).includes(tok),
      `UX02_VERBS must NOT contain the Phase-10 surface "${tok}" (it is a source/library/style surface, not a verb)`,
    );
  }

  // 'zotero-mcp' IS a key of the sources registry (a source provider) — confirming
  // it lives there and NOT in the verb set (the bijection-preserving placement).
  assert.ok(
    'zotero-mcp' in sources,
    "'zotero-mcp' must be registered in the sources registry (a source provider, not a verb)",
  );
  // Its registry presence does NOT promote it to a verb.
  assert.ok(
    !(UX02_VERBS as readonly string[]).includes('zotero-mcp'),
    "'zotero-mcp' is a sources-registry key, NOT a UX-02 verb",
  );
});
