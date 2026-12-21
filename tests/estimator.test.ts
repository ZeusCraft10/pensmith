// tests/estimator.test.ts — the cost estimate (`pensmith --estimate`, the
// done pre-flight). The estimator module must exist: a missing one fails
// these tests, it is never skipped.
//
// The contract:
//   export function projectEstimate(args: { paperRoot: string; sessionCapUsd?: number })
//     : Promise<{ rows: EstimateRow[]; totalUsd: number; exceedsHalfCap: boolean }>
//   - totalUsd === sum of row.usd
//   - exceedsHalfCap === (totalUsd > sessionCapUsd * 0.5)
//   - C2-H1: paper-less dir → empty projection, never throws
//   - C4-HIGH: present-but-corrupt / schema-invalid STATE.json → empty projection,
//     never throws (same disposition as the fresh-dir case)
//   - T-07-03: NO COSTS.jsonl is written during projection (projection never bills)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PaperLinkError, PaperNotAFileError } from '../bin/lib/atomic-write.js';
import { actionRecordFile, pensmithDataDir, sectionDraft, sectionFolderName, sectionPlan } from '../bin/lib/paths.js';
import { noLlmPlaceholderText } from '../bin/lib/placeholder.js';
import { estimateCost } from '../bin/lib/pricing.js';
import { isolatedCliEnv } from './lib/cli-env.js';
import { runCli, type CliRun } from './lib/export-fixture.js';
import { actionLines } from './lib/files.js';
import { makePipe, POSIX } from './lib/named-pipe.js';
import { callsFile } from './lib/next-action.js';
import { newPaper, THREE } from './lib/planned-paper.js';
import { loggedCalls } from './lib/scripted-model.js';
import { writeVerificationFixture } from './lib/verification-fixture.js';
import { outlineTable } from './lib/outline-fixture.js';

const ESTIMATOR_MOD = new URL('../bin/lib/estimator.js', import.meta.url).href;

interface EstimateRow { step: string; inputTokens: number; outputTokens: number; usd: number; }
interface EstimateResult { rows: EstimateRow[]; totalUsd: number; exceedsHalfCap: boolean; }
type ProjectEstimate = (args: { paperRoot: string; sessionCapUsd?: number }) => Promise<EstimateResult>;

async function loadProject(): Promise<ProjectEstimate> {
  const mod = (await import(ESTIMATOR_MOD)) as { projectEstimate: ProjectEstimate };
  return mod.projectEstimate;
}

function freshRoot(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-estimator-'));
}

function writeState(root: string, sections: Array<{ n: number; slug: string }>): void {
  writeFileSync(
    join(root, 'STATE.json'),
    JSON.stringify({
      $schemaVersion: 2,
      paperId: 'estimator-test',
      createdAt: new Date().toISOString(),
      sections,
    }),
  );
}

// === Shape + totalUsd arithmetic ===
test('ERGO-02: projectEstimate returns { rows, totalUsd, exceedsHalfCap } with totalUsd === sum(row.usd)', async () => {
    const projectEstimate = await loadProject();
    const root = freshRoot();
    writeState(root, [{ n: 1, slug: 'intro' }, { n: 2, slug: 'methods' }]);
    const res = await projectEstimate({ paperRoot: root, sessionCapUsd: 100 });
    assert.ok(Array.isArray(res.rows), 'ERGO-02: rows must be an array');
    assert.equal(typeof res.totalUsd, 'number', 'ERGO-02: totalUsd must be a number');
    assert.equal(typeof res.exceedsHalfCap, 'boolean', 'ERGO-02: exceedsHalfCap must be a boolean');
    const sum = res.rows.reduce((acc, r) => acc + r.usd, 0);
    assert.ok(Math.abs(res.totalUsd - sum) < 1e-9,
      `ERGO-02: totalUsd (${res.totalUsd}) must equal the sum of row.usd (${sum})`);
    for (const r of res.rows) {
      for (const k of ['step', 'inputTokens', 'outputTokens', 'usd']) {
        assert.ok(k in r, `ERGO-02: each EstimateRow must carry "${k}" (got ${Object.keys(r).join(', ')})`);
      }
    }
  });

// === ERGO-03: exceedsHalfCap predicate arithmetic — over the 50% cap ===
test('ERGO-03: exceedsHalfCap === true when totalUsd > sessionCapUsd * 0.5', async () => {
    const projectEstimate = await loadProject();
    const root = freshRoot();
    // Many sections drive the projection up; a tiny cap forces over-50%.
    writeState(root, Array.from({ length: 20 }, (_, i) => ({ n: i + 1, slug: `s${i + 1}` })));
    const res = await projectEstimate({ paperRoot: root, sessionCapUsd: 0.0001 });
    assert.equal(res.exceedsHalfCap, res.totalUsd > 0.0001 * 0.5,
      'ERGO-03: exceedsHalfCap must equal (totalUsd > sessionCapUsd * 0.5)');
    assert.equal(res.exceedsHalfCap, true,
      'ERGO-03: a tiny cap against a real projection must trip exceedsHalfCap');
  });

// === ERGO-03: exceedsHalfCap predicate arithmetic — under the 50% cap ===
test('ERGO-03: exceedsHalfCap === false when totalUsd <= sessionCapUsd * 0.5', async () => {
    const projectEstimate = await loadProject();
    const root = freshRoot();
    writeState(root, [{ n: 1, slug: 'intro' }]);
    const res = await projectEstimate({ paperRoot: root, sessionCapUsd: 1_000_000 });
    assert.equal(res.exceedsHalfCap, res.totalUsd > 1_000_000 * 0.5,
      'ERGO-03: exceedsHalfCap must equal (totalUsd > sessionCapUsd * 0.5)');
    assert.equal(res.exceedsHalfCap, false,
      'ERGO-03: a huge cap must NOT trip exceedsHalfCap (no false refusal)');
  });

// === T-07-03: projection must not bill — no COSTS.jsonl written ===
test('T-07-03 / ERGO-02: projectEstimate does NOT write .paper/COSTS.jsonl (no real LLM/network)', async () => {
    const projectEstimate = await loadProject();
    const root = freshRoot();
    writeState(root, [{ n: 1, slug: 'intro' }, { n: 2, slug: 'methods' }]);
    process.env['PENSMITH_DRY_RUN'] = '1';
    try {
      await projectEstimate({ paperRoot: root, sessionCapUsd: 100 });
    } finally {
      delete process.env['PENSMITH_DRY_RUN'];
    }
    assert.ok(
      !existsSync(join(root, '.paper', 'COSTS.jsonl')),
      'T-07-03: projection is a pure cost forecast — it must NEVER append to COSTS.jsonl',
    );
  });

// === C2-H1: paper-less dir → empty projection, never throws ===
test('ERGO-02 / C2-H1: projectEstimate on a paper-less dir → empty projection, no throw', async () => {
    const projectEstimate = await loadProject();
    const root = freshRoot(); // no STATE.json
    let res: EstimateResult | undefined;
    await assert.doesNotReject(
      async () => { res = await projectEstimate({ paperRoot: root, sessionCapUsd: 100 }); },
      'C2-H1: a paper-less dir must NOT crash projectEstimate (StateNotFoundError caught)',
    );
    assert.notEqual(res, undefined, 'C2-H1: result must be defined');
    assert.deepEqual(res!.rows, [], 'C2-H1: paper-less dir yields an empty rows projection');
    assert.equal(res!.totalUsd, 0, 'C2-H1: paper-less dir yields totalUsd 0');
    assert.equal(res!.exceedsHalfCap, false, 'C2-H1: paper-less dir is under-cap (no refusal)');
  });

// === C4-HIGH: invalid-JSON STATE.json → empty projection, never throws ===
test('ERGO-02 / C4-HIGH: invalid-JSON STATE.json → empty projection, no throw (same as fresh dir)', async () => {
    const projectEstimate = await loadProject();
    const root = freshRoot();
    mkdirSync(join(root, '.paper'), { recursive: true });
    writeFileSync(join(root, '.paper', 'STATE.json'), '{ not json');
    let res: EstimateResult | undefined;
    await assert.doesNotReject(
      async () => { res = await projectEstimate({ paperRoot: root, sessionCapUsd: 100 }); },
      'C4-HIGH: a present-but-corrupt STATE.json must behave like a missing one (no throw)',
    );
    assert.notEqual(res, undefined, 'C4-HIGH: result must be defined');
    assert.deepEqual(res!.rows, [], 'C4-HIGH: corrupt STATE.json yields an empty rows projection');
    assert.equal(res!.totalUsd, 0, 'C4-HIGH: corrupt STATE.json yields totalUsd 0');
    assert.equal(res!.exceedsHalfCap, false,
      'C4-HIGH: corrupt STATE.json is under-cap so --yolo/--estimate does not crash');
  });

// === C4-HIGH: schema-invalid STATE.json → empty projection, never throws ===
test('ERGO-02 / C4-HIGH: schema-invalid STATE.json (section missing slug) → empty projection, no throw', async () => {
    const projectEstimate = await loadProject();
    const root = freshRoot();
    writeFileSync(
      join(root, 'STATE.json'),
      JSON.stringify({
        $schemaVersion: 2,
        paperId: 'p',
        createdAt: new Date().toISOString(),
        sections: [{ n: 1 }],
      }),
    );
    let res: EstimateResult | undefined;
    await assert.doesNotReject(
      async () => { res = await projectEstimate({ paperRoot: root, sessionCapUsd: 100 }); },
      'C4-HIGH: a schema-invalid STATE.json must NOT crash projectEstimate (no throw)',
    );
    assert.notEqual(res, undefined, 'C4-HIGH: result must be defined');
    assert.deepEqual(res!.rows, [], 'C4-HIGH: schema-invalid STATE.json yields an empty rows projection');
    assert.equal(res!.exceedsHalfCap, false, 'C4-HIGH: schema-invalid STATE.json is under-cap');
  });

// === Only the work still to do, priced with the configured model ===
//
// The projection used to add research, outline, plan/write/verify for every
// section and compile and done, whatever was already finished and whatever
// verb was asked for, priced at a retired model. `pensmith done --yolo` on any
// seven-section paper was refused before it ran, though done makes one
// advisory pass.

/** A paper whose section i+1 has a PLAN.md of status `statuses[i]`; the outline lists `outlined` sections. */
function paperWith(statuses: string[], outlined = statuses.length): string {
  const root = freshRoot();
  writeState(root, statuses.map((_, i) => ({ n: i + 1, slug: `s${i + 1}` })));
  mkdirSync(join(root, '.paper'), { recursive: true });
  // The outline is the section list the estimator walks.
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable(Array.from({ length: outlined }, (_, i) => ({ n: i + 1, slug: `s${i + 1}`, title: `S${i + 1}` })), 'Outline'));
  writeFileSync(join(root, '.paper', 'LIBRARY.json'), JSON.stringify({ $schemaVersion: 2, researched_at: '2026-11-01T00:00:00Z', items: [] }));
  statuses.forEach((status, i) => {
    const plan = sectionPlan(i + 1, `s${i + 1}`, root);
    mkdirSync(dirname(plan), { recursive: true });
    writeFileSync(plan, `---\nsection: ${i + 1}\nslug: s${i + 1}\nstatus: ${status}\n---\n`);
  });
  return root;
}

/** Section `n`'s PLAN.md as PENSMITH_NO_LLM writes it: planned, and a placeholder. */
function placeholderPlan(root: string, n: number): void {
  writeFileSync(sectionPlan(n, `s${n}`, root), `---\nsection: ${n}\nslug: s${n}\nstatus: planned\nplaceholder: true\n---\n[PENSMITH_NO_LLM placeholder — plan]\n`);
}

/** Run `fn` with a model configured (PENSMITH_NO_LLM unset), as a placeholder PLAN.md is refused only then. */
async function withModelConfigured<T>(fn: () => Promise<T>): Promise<T> {
  const saved = process.env['PENSMITH_NO_LLM'];
  delete process.env['PENSMITH_NO_LLM'];
  try {
    return await fn();
  } finally {
    if (saved !== undefined) process.env['PENSMITH_NO_LLM'] = saved;
  }
}

test('estimate: `done` on a finished seven-section paper costs only its own pass and is under half the cap', async () => {
    const projectEstimate = await loadProject();
    const root = paperWith(Array.from({ length: 7 }, () => 'verified'));
    const res = await projectEstimate({ paperRoot: root, sessionCapUsd: 5, verb: 'done' } as never);
    assert.deepEqual(res.rows.map((r) => r.step), ['done']);
    assert.equal(res.exceedsHalfCap, false);
  });

test('estimate: a bare run counts only the sections still to finish', async () => {
  const projectEstimate = await loadProject();
  const root = paperWith(['verified', 'verified', 'written', 'writing']);
  const res = await projectEstimate({ paperRoot: root, sessionCapUsd: 5 });
  assert.deepEqual(res.rows.map((r) => r.step), ['verify §3', 'write §4', 'verify §4', 'done']);
});

test('estimate: a failed or unverifiable section is priced as the step the router sends it to', async () => {
  // A failed section was priced as verify, but the router sends it to
  // plan --revise (a citation revise can repair), write --force (a draft
  // with nothing to check), verify (a registry did not answer) or to the
  // person; an unverifiable one it compiles with a warning.
  const projectEstimate = await loadProject();
  const root = paperWith(['failed', 'failed', 'failed', 'failed', 'unverifiable']);
  const record = (n: number, draft: string, spec: Record<string, unknown>): void => {
    const dir = dirname(sectionPlan(n, `s${n}`, root));
    writeFileSync(join(dir, 'DRAFT.md'), draft);
    writeVerificationFixture(dir, { n, slug: `s${n}`, draft, ...spec });
  };
  record(1, 'A claim [@ghost2020].\n', { citations: [{ citekey: 'ghost2020', verdict: 'FABRICATED' }] });
  record(2, '[PENSMITH_NO_LLM placeholder]\n', { status: 'failed', checked: false, reason: 'the draft is placeholder text' });
  record(3, 'A claim [@slow2020].\n', { citations: [{ citekey: 'slow2020', verdict: 'UNRESOLVED', retryable: true }] });
  record(4, 'A claim (Smith, 2020).\n', { citations: [{ citekey: 'Smith, 2020', verdict: 'RAW_CITATION' }] });
  record(5, 'He wrote "a long quotation of more than ten words that no source can confirm for us".\n', {
    status: 'unverifiable', citations: [], quotes: [{ citekey: '', quote: 'a long quotation of more than ten words that no source can confirm for us', verdict: 'UNATTRIBUTED' }],
  });
  const res = await projectEstimate({ paperRoot: root, sessionCapUsd: 5 });
  assert.deepEqual(res.rows.map((r) => r.step), ['revise §1', 'verify §1', 'write §2', 'verify §2', 'verify §3', 'done']);
});

test('estimate: a planned section whose PLAN.md is a placeholder is priced from planning, as the router sends it to plan --force', async () => {
  const projectEstimate = await loadProject();
  const root = paperWith(['planned', 'planned']);
  placeholderPlan(root, 1);
  const res = await withModelConfigured(() => projectEstimate({ paperRoot: root, sessionCapUsd: 5 }));
  assert.deepEqual(res.rows.map((r) => r.step), ['plan §1', 'write §1', 'verify §1', 'write §2', 'verify §2', 'done']);
});

test('estimate: a wave write counts only the sections that still need drafting; compile costs nothing', async () => {
    const projectEstimate = await loadProject();
    const root = paperWith(['verified', 'writing', 'planned']);
    const write = await projectEstimate({ paperRoot: root, sessionCapUsd: 5, verb: 'write' } as never);
    assert.deepEqual(write.rows.map((r) => r.step), ['write §2', 'write §3']);
    const compile = await projectEstimate({ paperRoot: root, sessionCapUsd: 5, verb: 'compile' } as never);
    assert.deepEqual(compile.rows, []);
  });

test('estimate: a wave write prices only the sections it will draft, not stubs or placeholder plans', async () => {
  // A wave write drafts planned and half-drafted sections; it refuses a stub,
  // a section with no PLAN.md, and a placeholder PLAN.md when a model is
  // configured. The projection priced a draft for each of them.
  const projectEstimate = await loadProject();
  const root = paperWith(['stub', 'planned', 'writing', 'planned', 'written'], 6);
  placeholderPlan(root, 4);
  assert.equal(existsSync(sectionPlan(6, 's6', root)), false, 'section 6 has no PLAN.md');
  const write = await withModelConfigured(() => projectEstimate({ paperRoot: root, sessionCapUsd: 5, verb: 'write' } as never));
  assert.deepEqual(write.rows.map((r) => r.step), ['write §2', 'write §3']);
});

test('estimate: a planned or writing section that already has a draft is priced as verify, which is where the router sends it, and a wave write does not draft it', async () => {
  // `plan N --force` leaves a drafted section's DRAFT.md and sets its status
  // to planned. Bare `pensmith` verifies that draft, and `write` leaves it.
  const projectEstimate = await loadProject();
  const root = paperWith(['planned', 'writing', 'planned', 'planned', 'planned']);
  const draft = (n: number, text: string): void => writeFileSync(sectionDraft(n, `s${n}`, root), text);
  draft(1, 'My own words about the topic.\n');
  draft(2, 'My own words about the topic.\n');
  draft(4, '\n');
  draft(5, noLlmPlaceholderText('Write section 5.') + '\n');
  const bare = await projectEstimate({ paperRoot: root, sessionCapUsd: 5 });
  assert.deepEqual(bare.rows.map((r) => r.step), ['verify §1', 'verify §2', 'write §3', 'verify §3', 'write §4', 'verify §4', 'write §5', 'verify §5', 'done']);
  const write = await projectEstimate({ paperRoot: root, sessionCapUsd: 5, verb: 'write' } as never);
  assert.deepEqual(write.rows.map((r) => r.step), ['write §3', 'write §4', 'write §5']);
});

type Refused = 'pipe' | 'link';

/** The options of a test of a DRAFT.md that is `kind`: a named pipe needs a POSIX system. */
const optionsFor = (kind: Refused) => (kind === 'pipe' ? POSIX : {});

/** Put at `file` what the reader refuses there: a named pipe nobody reads or writes, or a link to a file outside .paper/. */
function refuseReadOf(file: string, kind: Refused): void {
  if (kind === 'pipe') {
    makePipe(file);
    return;
  }
  const outside = join(freshRoot(), 'private-notes.md');
  writeFileSync(outside, 'Private notes the estimate must not read.\n');
  symlinkSync(outside, file);
}

for (const kind of ['link', 'pipe'] as const) {
  test(`estimate: a ${kind} at a DRAFT.md in a section the draft decides nothing for is priced as an ordinary draft would be, not as the empty projection`, optionsFor(kind), async () => {
    // A read the estimate refuses, a link out of .paper/, returned the empty
    // projection, and the --yolo cost-cap pre-flight reads an empty projection
    // as nothing to spend. A link in a verified section's DRAFT.md, which the
    // estimate has no use for, switched the pre-flight off for the whole paper:
    // the draft is not read where it decides nothing, so a pipe there, which
    // would hang a read, changes nothing either.
    const projectEstimate = await loadProject();
    for (const status of ['stub', 'written', 'verifying', 'verified']) {
      const plain = paperWith([status, 'planned']);
      writeFileSync(sectionDraft(1, 's1', plain), 'My own words about the topic.\n');
      const faulted = paperWith([status, 'planned']);
      refuseReadOf(sectionDraft(1, 's1', faulted), kind);

      for (const verb of [null, 'write', 'next']) {
        const ask = (paperRoot: string): Promise<EstimateResult> => projectEstimate({ paperRoot, sessionCapUsd: 0.1, verb } as never);
        const expected = await ask(plain);
        assert.ok(expected.rows.length > 0, `${status}, ${verb}: a plain draft is priced`);
        assert.deepEqual(await ask(faulted), expected, `${status}, ${verb}: a ${kind} in a draft that decides nothing changes nothing`);
      }
      assert.equal((await projectEstimate({ paperRoot: faulted, sessionCapUsd: 0.1 })).exceedsHalfCap, true, `${status}: the --yolo pre-flight still sees what the paper costs`);
    }
  });
}

// A DRAFT.md the guarded reader refuses is not read as no draft where it decides
// the section's step. A planned or writing section's draft is read, as `write`
// reads it, and a pipe or a link out of .paper/ there was caught by the
// estimate and returned as the empty projection: `--estimate` printed $0, and
// the --yolo cost-cap pre-flight, which reads an empty projection as nothing
// to spend, let a paid run through that the same paper's cost refuses.

/** The refusal of a read of a DRAFT.md that is `kind`. */
const refusalOf = (kind: Refused) => (e: unknown): boolean => {
  assert.ok(e instanceof PaperLinkError, `a refusal of the read, not ${String(e)}`);
  assert.equal(e instanceof PaperNotAFileError, kind === 'pipe');
  assert.match(e.message, /DRAFT\.md/);
  return true;
};

for (const kind of ['pipe', 'link'] as const) {
  for (const status of ['planned', 'writing']) {
    test(`estimate: a ${kind} at a ${status} section's DRAFT.md is refused, in the first section and in a later one`, optionsFor(kind), async () => {
      const projectEstimate = await loadProject();
      for (const where of [1, 2]) {
        const statuses = ['planned', 'planned', 'planned'];
        statuses[where - 1] = status;
        const control = paperWith(statuses);
        const paper = paperWith(statuses);
        refuseReadOf(sectionDraft(where, `s${where}`, paper), kind);
        // A bare `pensmith` starts at section 1, a whole-paper `write` drafts every section and `write 1` drafts section 1 alone;
        // the estimate reads the draft of every planned or writing section, so each refuses a pipe or a link in any of them.
        for (const [verb, n] of [[null, null], ['next', null], ['write', null], ['write', 1]] as const) {
          const ask = (paperRoot: string): Promise<EstimateResult> => projectEstimate({ paperRoot, sessionCapUsd: 0.1, verb, n } as never);
          assert.equal((await ask(control)).exceedsHalfCap, true, `section ${where}, ${verb} ${n}: without it the paper costs more than half the cap`);
          await assert.rejects(ask(paper), refusalOf(kind), `section ${where}, ${verb} ${n}`);
        }
      }
    });
  }
}

test('estimate: a pipe at an action record beside a planned section\'s draft is refused, not priced as nothing', POSIX, async () => {
  // Whether the draft in the folder is the author's depends on the records of
  // the section's actions, which are read once there is a draft to decide on.
  const projectEstimate = await loadProject();
  const root = paperWith(['planned', 'planned']);
  writeFileSync(sectionDraft(1, 's1', root), 'My own words about the topic.\n');
  const folder = sectionFolderName(1, 's1', root);
  const record = actionRecordFile(`section-drafter-${folder}-0123abcd`, folder, root);
  mkdirSync(dirname(record), { recursive: true });
  makePipe(record);
  const ask = (verb: string | null): Promise<EstimateResult> => projectEstimate({ paperRoot: root, sessionCapUsd: 0.1, verb } as never);
  for (const verb of [null, 'write']) {
    await assert.rejects(ask(verb), (e: unknown) => e instanceof PaperNotAFileError && /not a regular file/.test(e.message), String(verb));
  }
});

// The same refusal through the CLI: `--estimate` and the --yolo pre-flight end
// by themselves with exit 2 and the file named, where the empty projection let
// a bare `pensmith --yolo` draft section 1 over a cap that the same paper
// without the pipe is refused at.
const CLI_LIMIT_MS = 30_000;
const TSX = import.meta.resolve('tsx');
const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const DRAFT_GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));
const HANG_IN_OPEN = fileURLToPath(new URL('./lib/hang-in-open.ts', import.meta.url));

/** A paper of three planned sections with no drafts (the sections `THREE` names). */
const threePlanned = (): Promise<string> => newPaper(THREE, THREE.flatMap((s) => s.keys));

/** What section 2 of `threePlanned` keeps as its DRAFT.md. */
const draftOfSecond = (root: string): string => sectionDraft(2, THREE[1]!.slug, root);

/**
 * `pensmith --yolo` in `root`, the real CLI with a scripted drafter (or the
 * `preload` that is given) and a cost cap of $1, half of which three planned
 * sections cost more than. Each run has an isolated home of its own, and its
 * model calls are logged in the file `calls`. A run that outlives `limitMs` is
 * killed with SIGKILL, and `signal` says so: a process stuck in a blocking open,
 * on a pipe where a file belongs, does not act on SIGTERM, and spawnSync waits
 * for such a process for ever.
 */
function runYolo(root: string, calls: string, opts: { preload?: string; limitMs?: number; args?: string[]; env?: Record<string, string | undefined> } = {}): CliRun {
  const env = isolatedCliEnv({
    PENSMITH_NO_LLM: undefined,
    PENSMITH_OFFLINE: undefined,
    PENSMITH_DRY_RUN: undefined,
    PENSMITH_COST_CAP_USD: '1',
    PENSMITH_TEST_CASSETTES: '1',
    PENSMITH_TEST_CALLS: calls,
    // complete() asks for a key before any model call; the scripted model never sends it.
    ANTHROPIC_API_KEY: 'sk-ant-scripted-not-sent',
    ...opts.env,
  });
  const r = spawnSync(process.execPath, ['--import', TSX, '--import', opts.preload ?? DRAFT_GENERATOR, PENSMITH_TS, '--yolo', ...(opts.args ?? [])], {
    cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: opts.limitMs ?? CLI_LIMIT_MS, killSignal: 'SIGKILL',
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', home: env['HOME']!, signal: r.signal };
}

/** The refusal in plain words: exit 2, the file named, and no stack trace. */
function assertRefusedRead(r: Pick<CliRun, 'status' | 'stdout' | 'stderr' | 'signal'>, kind: Refused): void {
  const out = `${r.stdout}${r.stderr}`;
  assert.equal(r.signal, null, `the run outlived ${CLI_LIMIT_MS} ms and was killed:\n${out}`);
  assert.equal(r.status, 2, out);
  assert.ok(r.stderr.includes('DRAFT.md'), `the refusal names the file:\n${out}`);
  assert.match(r.stderr, kind === 'pipe' ? /not a regular file/ : /symbolic link/, out);
  assert.doesNotMatch(r.stderr, /\n\s+at /, `a refusal, not a stack trace:\n${r.stderr}`);
  assert.doesNotMatch(r.stdout, /TOTAL/, 'no projection is printed');
}

// The refusal tests below end a run that hangs on a pipe with SIGKILL at the
// limit, and say so by `signal`. SIGTERM would not end it, and spawnSync would
// wait for ever, so this is what a regression of the refusal looks like as a
// failed test and not as a suite that never ends.
test('a --yolo run stuck in a blocking open is killed at its limit, in a home of its own', POSIX, () => {
  const calls = callsFile('estimate-hang');
  const root = freshRoot();
  const stuck = join(root, 'stuck');
  makePipe(stuck);
  const runs = [0, 1].map(() => runYolo(root, calls, { preload: HANG_IN_OPEN, limitMs: 3_000, env: { PENSMITH_TEST_HANG_PIPE: stuck } }));
  for (const r of runs) {
    assert.equal(r.signal, 'SIGKILL', `the run was ended by ${r.signal}, not killed:\n${r.stdout}${r.stderr}`);
    assert.equal(r.status, null);
  }
  assert.notEqual(runs[0]!.home, runs[1]!.home, 'each run has a home of its own');
});

// What the refusals below are measured against: the same paper, without the file.
test('`--estimate` and `write --estimate` price three planned sections', async () => {
  const root = await threePlanned();
  for (const args of [['--estimate'], ['write', '--estimate']]) {
    const r = runCli(args, root, {}, { timeoutMs: CLI_LIMIT_MS });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /TOTAL: \$\d+\.\d{4}/, r.stdout);
    assert.doesNotMatch(r.stdout, /TOTAL: \$0\.0000/, 'the paper is priced');
  }
});

test('a bare `pensmith --yolo` over the cap on three planned sections is refused by the cap before any model is asked', async () => {
  const calls = callsFile('estimate-cap');
  const r = runYolo(await threePlanned(), calls);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /--yolo estimate exceeds 50% of the session cap/, 'the cap refuses the run');
  assert.equal(loggedCalls(calls).length, 0);
});

// `--version` is the version only as a flag that is on. Turned off by the last
// spelling it is nothing, and the cap is checked as it is without it.
test('a `--version` that a later `--version=false` turned off does not skip the cap: a bare `pensmith --yolo` is refused by it before any model is asked', async () => {
  for (const args of [['--version', '--version=false'], ['--version=false', '--version', '--version=false']]) {
    const calls = callsFile('estimate-cap-version-off');
    const r = runYolo(await threePlanned(), calls, { args });
    assert.equal(r.status, 2, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /--yolo estimate exceeds 50% of the session cap/, 'the cap refuses the run');
    assert.equal(loggedCalls(calls).length, 0, 'no model was asked');
  }
});

for (const kind of ['pipe', 'link'] as const) {
  test(`\`--estimate\` and \`write --estimate\` refuse a ${kind} at a planned section's DRAFT.md with exit 2, naming it`, optionsFor(kind), async () => {
    const root = await threePlanned();
    refuseReadOf(draftOfSecond(root), kind);
    for (const args of [['--estimate'], ['write', '--estimate']]) {
      assertRefusedRead(runCli(args, root, {}, { timeoutMs: CLI_LIMIT_MS }), kind);
    }
  });

  test(`a bare \`pensmith --yolo\` over the cap refuses a ${kind} at a later planned section's DRAFT.md before any model is asked`, optionsFor(kind), async () => {
    const calls = callsFile('estimate-refused-read');
    const root = await threePlanned();
    refuseReadOf(draftOfSecond(root), kind);
    const r = runYolo(root, calls);
    assertRefusedRead(r, kind);
    assert.doesNotMatch(r.stdout + r.stderr, /wrote DRAFT\.md|→ pensmith write/, 'no step was run');
    assert.equal(loggedCalls(calls).length, 0, 'the model was not asked');
    assert.deepEqual(actionLines(root), [], 'no action was issued');
    assert.ok(!existsSync(join(root, '.paper', 'COSTS.jsonl')), 'nothing was billed');
  });
}

test('estimate: steps are priced with the model runtime.json configures', async () => {
  const projectEstimate = await loadProject();
  const root = paperWith(['planned']);
  const savedXdg = process.env['XDG_DATA_HOME'];
  const savedHome = process.env['HOME'];
  const savedLad = process.env['LOCALAPPDATA'];
  const data = mkdtempSync(join(tmpdir(), 'pensmith-estimator-data-'));
  process.env['XDG_DATA_HOME'] = data;
  process.env['HOME'] = data;
  process.env['LOCALAPPDATA'] = data;
  try {
    const byDefault = await projectEstimate({ paperRoot: root, sessionCapUsd: 5, verb: 'write', n: 1 } as never);
    const dir = pensmithDataDir();
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'runtime.json'), JSON.stringify({ $schemaVersion: 1, providers: { anthropic: { name: 'anthropic', apiKeyEnv: 'ANTHROPIC_API_KEY', defaultModel: 'claude-haiku-5-5' } } }));
    const configured = await projectEstimate({ paperRoot: root, sessionCapUsd: 5, verb: 'write', n: 1 } as never);
    const heur = configured.rows[0]!;
    assert.equal(heur.step, 'write §1');
    assert.ok(Math.abs(heur.usd - estimateCost({ provider: 'anthropic', modelId: 'claude-haiku-5-5', inputTokens: heur.inputTokens, outputTokens: heur.outputTokens })) < 1e-12);
    assert.ok(Math.abs(byDefault.rows[0]!.usd - estimateCost({ provider: 'anthropic', modelId: 'claude-opus-5-5', inputTokens: heur.inputTokens, outputTokens: heur.outputTokens })) < 1e-12);
  } finally {
    if (savedXdg === undefined) delete process.env['XDG_DATA_HOME']; else process.env['XDG_DATA_HOME'] = savedXdg;
    if (savedHome === undefined) delete process.env['HOME']; else process.env['HOME'] = savedHome;
    if (savedLad === undefined) delete process.env['LOCALAPPDATA']; else process.env['LOCALAPPDATA'] = savedLad;
  }
});

test('the --yolo pre-flight does not run when no model is called (stub mode or offline)', async () => {
  const { shouldRunYoloCapPreflight } = await import('../bin/pensmith.js');
  for (const [k, v] of [['PENSMITH_NO_LLM', '1'], ['PENSMITH_OFFLINE', '1']] as const) {
    const saved = process.env[k];
    process.env[k] = v;
    try {
      assert.equal(shouldRunYoloCapPreflight(['write', '--yolo']), false, `${k}=1 makes no paid call`);
    } finally {
      if (saved === undefined) delete process.env[k]; else process.env[k] = saved;
    }
  }
});

test('`pensmith done --yolo` on a finished seven-section paper is not refused by the pre-flight', () => {
  const root = paperWith(Array.from({ length: 7 }, () => 'verified'));
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url)), 'done', '--yolo'], {
    cwd: root,
    env: isolatedCliEnv({ PENSMITH_NO_LLM: undefined, PENSMITH_OFFLINE: undefined, PENSMITH_COST_CAP_USD: undefined }),
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.doesNotMatch(r.stderr, /--yolo estimate exceeds/, `stderr=${r.stderr}`);
});

// === Each planned row is priced from its own runtime.json read ===
//
// projectEstimate resolves the configured model once for every row it prices,
// so `--estimate` (and the --yolo pre-flight) leaves one runtime.load record in
// the paper's session log per row. A behaviour-preserving cleanup once cached
// the price per step, which cut a ten-section estimate's 33 records to 6.
test('`pensmith --estimate` reads runtime.json once for every row it prices', () => {
  const root = freshRoot();
  writeState(root, Array.from({ length: 10 }, (_, i) => ({ n: i + 1, slug: `sec-${i + 1}` })));
  mkdirSync(join(root, '.paper'), { recursive: true });
  // The sections are the outline's: ten of them, none planned yet.
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable(Array.from({ length: 10 }, (_, i) => ({ n: i + 1, slug: `sec-${i + 1}`, title: `Section ${i + 1}` })), 'Outline'));
  try {
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url)), '--estimate'], {
      cwd: root,
      env: isolatedCliEnv({
        ANTHROPIC_API_KEY: undefined,
        PENSMITH_COST_CAP_USD: undefined,
        PENSMITH_DRY_RUN: undefined,
        PENSMITH_TEST_CASSETTES: undefined,
      }),
      encoding: 'utf8',
      timeout: 60_000,
    });
    assert.equal(r.status, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
    const rows = r.stdout.split('\n').filter((l) => / in=\d+ out=\d+ → \$/.test(l));
    // research, plan/write/verify for each of the ten sections, done.
    assert.equal(rows.length, 32, r.stdout);
    const log = readFileSync(join(root, '.paper', 'SESSION.log'), 'utf8');
    const loads = log.split('\n').filter((l) => l.includes('"event":"runtime.load"'));
    assert.equal(loads.length, rows.length, `one runtime.load per priced row\n${log}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
