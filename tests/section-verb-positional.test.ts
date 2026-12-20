// tests/section-verb-positional.test.ts — audit #10 regression.
//
// A section-scoped verb (plan/verify) typed WITHOUT its section number fell
// through to the bare router path and ran whatever DIFFERENT verb the router
// picked (bin/pensmith.ts:313-352) — so `pensmith verify` could silently run
// `outline`/`research`/etc. Now an explicitly-named section verb only runs THAT
// verb (its next pending section); otherwise it reports the real next step and
// exits non-zero, never running a command the user did not ask for.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { outlineForStateFixture } from './lib/outline-fixture.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
import { runCli as isolatedCli } from './lib/export-fixture.js';
import { fileHashes } from './lib/files.js';
import { paper } from './lib/paper-stages.js';

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

interface RunResult { status: number | null; stdout: string; stderr: string }

function runCli(args: string[], cwd: string, extraEnv: Record<string, string> = {}): RunResult {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...process.env, ...extraEnv })) {
    if (v !== undefined) env[k] = String(v);
  }
  try {
    const stdout = execFileSync(
      process.execPath,
      ['--import', TSX_LOADER, PENSMITH_TS, ...args],
      { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    return { status: 0, stdout, stderr: '' };
  } catch (e) {
    const err = e as { status?: number | null; stdout?: Buffer | string; stderr?: Buffer | string };
    return {
      status: err.status ?? 1,
      stdout: err.stdout ? err.stdout.toString() : '',
      stderr: err.stderr ? err.stderr.toString() : '',
    };
  }
}

function freshRoot(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-secverb-'));
}

function writeState(root: string, sections: Array<{ n: number; slug: string }>): void {
  writeFileSync(
    join(root, 'STATE.json'),
    JSON.stringify({ $schemaVersion: 2, paperId: 'secverb-test', createdAt: new Date().toISOString(), sections }),
  );
}

function writePaperFile(root: string, name: string): void {
  const pDir = join(root, '.paper');
  mkdirSync(pDir, { recursive: true });
  // The outline is the section list: a table of the STATE.json fixture's sections.
  writeFileSync(join(pDir, name), name === 'OUTLINE.md' ? outlineForStateFixture(root) : `# ${name}\n`);
}

/** A LIBRARY.json a research run wrote (one that found nothing). */
function writeResearchedLibrary(root: string): void {
  const pDir = join(root, '.paper');
  mkdirSync(pDir, { recursive: true });
  writeFileSync(
    join(pDir, 'LIBRARY.json'),
    JSON.stringify({ $schemaVersion: 2, entries: [], bibtex_preamble: [], researched_at: new Date().toISOString() }),
  );
}

test('audit #10: `verify` (no N) does NOT silently run a different verb when none is ready', () => {
  const root = freshRoot();
  writeState(root, []);               // no sections
  writeResearchedLibrary(root);       // research done; next action = outline
  // No OUTLINE.md → the router's next action is `outline`, NOT `verify`.

  const res = runCli(['verify'], root, { PENSMITH_NO_LLM: '1' });

  // A refusal exits 2 (blocked or refused); 1 is kept for unexpected errors.
  assert.equal(res.status, 2, `verify-with-no-ready-section must exit 2; stderr=${res.stderr}`);
  assert.match(res.stderr, /no section is ready to verify/i);
  assert.match(res.stderr, /pensmith outline/, 'must point the user at the real next step');
  // The crucial assertion: it must NOT have run `outline` (no OUTLINE.md written).
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.md')), '`verify` must NOT silently run `outline`');
});

test('audit #10: `plan` (no N) runs plan for the next pending section', () => {
  const root = freshRoot();
  writeState(root, [{ n: 1, slug: 'intro' }]); // one registered section, no PLAN.md yet
  writeResearchedLibrary(root);                 // research done
  writePaperFile(root, 'OUTLINE.md');           // outline present → next action = plan(1)

  const res = runCli(['plan', '--yolo'], root, { PENSMITH_NO_LLM: '1' });

  assert.equal(res.status, 0, `plan must run for the next pending section; stderr=${res.stderr}`);
  assert.ok(
    existsSync(join(root, '.paper', 'sections', '01-intro', 'PLAN.md')),
    '`plan` with no N must plan the next pending section (01-intro)',
  );
});

/** A paper whose next step is `verify 1`: section 1 (intro) is drafted and not verified yet. */
function verifyReady(): string {
  const root = freshRoot();
  writeState(root, [{ n: 1, slug: 'intro' }]);
  writeResearchedLibrary(root);
  writePaperFile(root, 'OUTLINE.md');
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), '');
  const dir = join(root, '.paper', 'sections', '01-intro');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'PLAN.md'), [
    '---', 'section: 1', 'slug: intro', 'title: Intro', 'depends_on: []', 'assigned_sources: []', 'status: written', '---', '', '## Brief', '',
  ].join('\n'));
  writeFileSync(join(dir, 'DRAFT.md'), 'Arrays hold numbers in a grid.\n');
  return root;
}

test('`verify --research foo` and `verify --research=foo`: verify has no --research, so it refuses the option (exit 2), running nothing', () => {
  const root = verifyReady();
  const next = runCli(['--dry-run', 'next'], root, { PENSMITH_NO_LLM: '1' });
  assert.match(next.stdout + next.stderr, /pensmith verify 1/, 'the fixture is ready to verify');

  // Never the router's `verify 1` with the typed option and its value
  // dropped, whether the value follows the option or is joined to it by `=`.
  for (const args of [['verify', '--research', 'foo'], ['verify', '--research=foo'], ['verify', '1', '--research=foo']]) {
    const res = runCli(args, root, { PENSMITH_NO_LLM: '1' });
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(res.status, 2, `${label}\nstdout=${res.stdout}\nstderr=${res.stderr}`);
    assert.match(res.stderr, /pensmith verify: unknown option '--research'/, label);
    const dir = join(root, '.paper', 'sections', '01-intro');
    assert.ok(!existsSync(join(dir, 'VERIFICATION.json')), `${label}: no verification ran`);
    assert.ok(!existsSync(join(dir, 'VERIFICATION.md')), `${label}: no verification ran`);
    assert.match(readFileSync(join(dir, 'PLAN.md'), 'utf8'), /^status: written$/m, `${label}: the plan status is untouched`);
  }
});

// ---- options typed with a section verb that has no section number ----
//
// `plan --slug body` planned section 1: the router's next step took the verb
// and none of the words typed with it. --slug checks the section a number
// names; it does not choose one. The options the router's step would drop are
// refused before anything runs or is described.

/** A paper whose two sections are not planned yet, so the router's next step is `plan 1`. */
const unplanned = (): string => paper({ 1: { status: 'stub', draft: null, record: null }, 2: { status: 'stub', draft: null, record: null } });

/** A paper whose first section is drafted and not verified, so the router's next step is `verify 1`. */
const unverified = (): string => paper({ 1: { status: 'written', record: null }, 2: { status: 'written', record: null } });

test('plan without a section number refuses --slug, --revise, --force and --research, and plans nothing', () => {
  const root = unplanned();
  // The control: the step the router takes when no option is typed plans section 1.
  const control = isolatedCli(['--dry-run', 'next'], root);
  assert.match(control.stdout + control.stderr, /pensmith plan 1/, 'the router plans section 1 next');
  const before = fileHashes(join(root, '.paper'));
  const slug = isolatedCli(['plan', '--slug', 'body'], root);
  assert.equal(slug.status, 2, slug.stdout + slug.stderr);
  assert.equal(slug.stdout, '');
  assert.match(slug.stderr, /--slug checks the section that a number names/);
  assert.match(slug.stderr, /pensmith plan 2 --slug body/, 'it names the section the slug is in the outline for');
  for (const args of [['plan', '--revise'], ['plan', '--force'], ['plan', '--research', 'x'], ['plan', '--research=x'], ['plan', '--slug=body'], ['plan', '--slug', 'body', '--dry-run']]) {
    const r = isolatedCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', label);
    assert.match(r.stderr, /^pensmith plan: /, label);
  }
  assert.deepEqual(fileHashes(join(root, '.paper')), before, 'a refused plan changed the paper');
});

test('a --slug that is not in the outline is refused without a number to suggest', () => {
  const root = unplanned();
  const r = isolatedCli(['plan', '--slug', 'nowhere'], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /--slug checks the section that a number names/);
  assert.doesNotMatch(r.stderr, /pensmith plan \d+ --slug/);
});

test('verify and write without a section number refuse --slug, and the dry run no longer describes a wave write', () => {
  const root = unverified();
  const before = fileHashes(join(root, '.paper'));
  for (const args of [['verify', '--slug', 'body'], ['verify', '--slug=body', '--dry-run'], ['write', '--slug', 'body'], ['write', '--slug', 'body', '--dry-run']]) {
    const r = isolatedCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', `${label}: no account of a run`);
    assert.match(r.stderr, new RegExp(`^pensmith ${args[0]}: .*--slug checks the section that a number names`), label);
  }
  assert.deepEqual(fileHashes(join(root, '.paper')), before, 'a refused step changed the paper');
});

test('what a section verb without a number still takes: --yolo, --dry-run, --max-parallel and --force of write', () => {
  const planned = unplanned();
  const plan = isolatedCli(['plan', '--yolo', '--dry-run'], planned);
  assert.equal(plan.status, 0, plan.stdout + plan.stderr);
  assert.match(plan.stdout, /the next step is `pensmith plan 1`/);
  const verify = isolatedCli(['verify', '--dry-run'], unverified());
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);
  assert.match(verify.stdout, /the next step is `pensmith verify 1`/);
  // `write` with no number drafts every section in waves: --force and --max-parallel belong to that.
  for (const args of [['write', '--max-parallel', '2', '--dry-run'], ['write', '--force', '--dry-run'], ['write', '--max-parallel=2', '--force=false', '--dry-run']]) {
    const r = isolatedCli(args, planned);
    assert.equal(r.status, 0, `pensmith ${args.join(' ')}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /would run `pensmith write`/, args.join(' '));
  }
});

// A word that starts with a dash is an argument all the same: a lone `-`, or a
// word after `--`, is what the verb is given as its number (and refuses as
// one). It is not "no number", which the router fills in with the next
// section while the options typed with it are dropped.
test('a lone - or a dash word after -- is the section verb\'s argument: refused as a number, with nothing run or written, in a terminal and inside Claude Code', () => {
  for (const [make, argsList] of [
    [unplanned, [['plan', '-'], ['plan', '--', '-'], ['plan', '--force', '--', '-2'], ['plan', '--slug', 'body', '--', '-2']]],
    [unverified, [['verify', '-'], ['verify', '--', '-1'], ['write', '--', '-2']]],
  ] as const) {
    const root = make();
    const before = fileHashes(join(root, '.paper'));
    for (const host of [{}, INSIDE_CLAUDE_CODE]) {
      for (const args of argsList) {
        const r = isolatedCli([...args], root, host);
        const label = `pensmith ${args.join(' ')} (${'CLAUDECODE' in host ? 'inside Claude Code' : 'terminal'})`;
        assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
        assert.equal(r.stdout, '', label);
        assert.match(r.stderr, new RegExp(`^pensmith ${args[0]}: <n> must be a positive integer`), label);
        assert.equal(r.stderr.trimEnd().split('\n').length, 1, `${label}: one line`);
      }
    }
    assert.deepEqual(fileHashes(join(root, '.paper')), before, 'a refused step changed the paper');
  }
});
