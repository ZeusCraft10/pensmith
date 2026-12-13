// tests/dry-run.test.ts — `--dry-run` shows the next step and changes nothing.
//
// --dry-run used to set PENSMITH_NO_LLM and run the verb, so write/plan/intake/
// outline saved placeholder text over the user's real drafts and plans, moved a
// verified section back to "written" and registered papers globally. Now a dry
// run resolves what would run, prints the files it would read and write and the
// model and network calls it would make, and exits before any verb runs.
//
// Each case snapshots every file under the paper folder (STATE.json and .paper/)
// and the isolated global state, runs the real CLI with every proxy pointed at
// a counting listener, and requires the snapshot to be byte-identical and the
// listener to have seen no connection.
//
// Which step a dry run names is not its own to decide. `next --json` hands the
// next step out as an action, and a dry run that worked the step out a second
// way could name another: it used to, for a section whose registry did not
// answer, because the dry run turns the network off for itself and the router
// took that for the run's own setting. The cases at the end hold the two to
// each other for a paper at every stage, in a terminal and inside Claude Code,
// where the dry run speaks in the action's words and never in the router's.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as net from 'node:net';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Resolved } from '../bin/lib/actions/resolve.js';
import { EnvelopeSchema, type Action } from '../bin/lib/actions/types.js';
import { atomicAppendFile, atomicRename, atomicWriteFile, DryRunWriteError } from '../bin/lib/atomic-write.js';
import { computeDraftHash } from '../bin/lib/draft-hash.js';
import { describeNext } from '../bin/lib/dry-run.js';
import { HOST_ENV_VARS } from '../bin/lib/host.js';
import { JOURNEY, paper, PLANTED } from './lib/paper-stages.js';
import { writeCompileManifestFixture, writeVerificationFixture } from './lib/verification-fixture.js';

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

interface Listener { url: string; connections: () => number; close: () => Promise<void> }

async function countingListener(): Promise<Listener> {
  let count = 0;
  const server = net.createServer((sock) => {
    count++;
    sock.on('error', () => { /* ignore */ });
    sock.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    connections: () => count,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

interface RunResult { status: number | null; stdout: string; stderr: string }

function runCli(
  args: string[],
  cwd: string,
  home: string,
  proxyUrl: string,
  extraEnv: Record<string, string> = {},
): Promise<RunResult> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  // A terminal, whatever shell the tests are started from; a case inside Claude Code says so in `extraEnv`.
  for (const k of [...HOST_ENV_VARS, 'PENSMITH_TEST_CASSETTES', 'PENSMITH_OFFLINE', 'PENSMITH_NO_LLM', 'PENSMITH_DRY_RUN']) delete env[k];
  for (const k of ['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy']) env[k] = proxyUrl;
  env['NO_PROXY'] = '';
  env['no_proxy'] = '';
  // Keys present, so a verb that did run would try to call out.
  env['ANTHROPIC_API_KEY'] = 'sk-ant-fake-dry-run-test';
  env['GPTZERO_API_KEY'] = 'fake-gptzero-dry-run-test';
  for (const k of ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA']) env[k] = home;
  Object.assign(env, extraEnv);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', TSX_LOADER, PENSMITH_TS, ...args], { cwd, env });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

/** path -> sha256 for every file under `dir` (lock stubs in the global lock folder excluded). */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string): void => {
    for (const name of readdirSync(d)) {
      const full = join(d, name);
      const rel = relative(dir, full);
      // Reading STATE.json takes a lock, which touches an empty stub file in
      // the global lock folder. It is not paper state.
      if (rel.split(sep).includes('locks')) continue;
      if (statSync(full).isDirectory()) walk(full);
      else out.set(rel, createHash('sha256').update(readFileSync(full)).digest('hex'));
    }
  };
  walk(dir);
  return out;
}

const PLAN_VERIFIED_DRAFT = 'Tidal barrages change estuary sediment over decades [@real2020].\n';

/** A paper mid-pipeline: section 1 verified, section 2 an outline stub, nothing compiled yet. */
function paperMidway(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-'));
  const pdir = join(root, '.paper');
  mkdirSync(join(pdir, 'sections', '01-intro'), { recursive: true });
  mkdirSync(join(pdir, 'sections', '02-methods'), { recursive: true });
  writeFileSync(
    join(pdir, 'STATE.json'),
    JSON.stringify({
      $schemaVersion: 2,
      paperId: 'dry-run',
      createdAt: '2026-11-01T00:00:00.000Z',
      sections: [{ n: 1, slug: 'intro' }, { n: 2, slug: 'methods' }],
    }),
  );
  writeFileSync(join(pdir, 'INTAKE.md'), '# Intake\n\nTidal energy policy, 2000 words, APA.\n');
  writeFileSync(join(pdir, 'LIBRARY.json'), '{"$schemaVersion":1,"entries":[]}\n');
  writeFileSync(join(pdir, 'CITATIONS.bib'), '@article{real2020, title={Real}, author={Doe, Jane}, year={2020}, doi={10.1000/real}}\n');
  writeFileSync(
    join(pdir, 'OUTLINE.md'),
    [
      '# Tidal Energy',
      '',
      '| # | slug | title | depends_on | word target | assigned_sources |',
      '| --- | --- | --- | --- | --- | --- |',
      '| 1 | intro | Introduction | | 300 | real2020 |',
      '| 2 | methods | Methods | intro | 500 | |',
      '',
    ].join('\n'),
  );
  const hash = computeDraftHash(Buffer.from(PLAN_VERIFIED_DRAFT), ['real2020']);
  writeFileSync(
    join(pdir, 'sections', '01-intro', 'PLAN.md'),
    `---\nsection: 1\nslug: intro\ntitle: Introduction\nstatus: verified\nassigned_sources: [real2020]\nverified_against_draft_hash: ${hash}\n---\n## Brief\n\nHand-edited plan.\n`,
  );
  writeFileSync(join(pdir, 'sections', '01-intro', 'DRAFT.md'), PLAN_VERIFIED_DRAFT);
  writeVerificationFixture(join(pdir, 'sections', '01-intro'), { n: 1, slug: 'intro', draft: PLAN_VERIFIED_DRAFT, assignedSources: ['real2020'] });
  writeFileSync(
    join(pdir, 'sections', '02-methods', 'PLAN.md'),
    '---\nsection: 2\nslug: methods\ntitle: Methods\nstatus: stub\nassigned_sources: []\n---\n## Brief\n\nDescribe the methods.\n',
  );
  return root;
}

const METHODS_DRAFT = 'We compare sediment cores from three estuaries.\n';

/** paperMidway with section 2 drafted and verified too: ready to compile. */
function paperReadyToCompile(): string {
  const root = paperMidway();
  const sdir = join(root, '.paper', 'sections', '02-methods');
  writeFileSync(join(sdir, 'DRAFT.md'), METHODS_DRAFT);
  writeFileSync(
    join(sdir, 'PLAN.md'),
    `---\nsection: 2\nslug: methods\ntitle: Methods\nstatus: verified\nassigned_sources: []\nverified_against_draft_hash: ${computeDraftHash(Buffer.from(METHODS_DRAFT), [])}\n---\n## Brief\n\nDescribe the methods.\n`,
  );
  writeVerificationFixture(sdir, { n: 2, slug: 'methods', draft: METHODS_DRAFT });
  return root;
}

/** paperReadyToCompile with a compiled .paper/DRAFT.md: ready for done. */
async function paperCompiled(): Promise<string> {
  const root = paperReadyToCompile();
  writeFileSync(join(root, '.paper', 'DRAFT.md'), `# Tidal Energy\n\n${PLAN_VERIFIED_DRAFT}\n${METHODS_DRAFT}`);
  await writeCompileManifestFixture(root, [{ n: 1, slug: 'intro' }, { n: 2, slug: 'methods' }]);
  return root;
}

/**
 * The same command without --dry-run must change the fixture, or the dry-run
 * case proves nothing: a step that would have written nothing anyway leaves
 * the snapshot unchanged whether or not the dry run ran it. Recorded
 * cassettes and placeholder generation keep this run off the network.
 */
async function assertRealRunWrites(args: string[], root: string): Promise<void> {
  const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
  const before = snapshot(root);
  const listener = await countingListener();
  try {
    const r = await runCli(args, root, home, listener.url, { PENSMITH_TEST_CASSETTES: '1', PENSMITH_NO_LLM: '1' });
    assert.equal(r.status, 0, `pensmith ${args.join(' ')} (no --dry-run): stdout=${r.stdout} stderr=${r.stderr}`);
    assert.notDeepEqual(
      snapshot(root),
      before,
      `pensmith ${args.join(' ')} (no --dry-run) wrote nothing, so its dry-run case is vacuous: stdout=${r.stdout} stderr=${r.stderr}`,
    );
  } finally {
    await listener.close();
  }
}

async function assertDryRunChangesNothing(
  args: string[],
  root: string,
  expect: RegExp[],
  extraEnv: Record<string, string> = {},
): Promise<RunResult> {
  const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
  const before = snapshot(root);
  const homeBefore = snapshot(home);
  const listener = await countingListener();
  try {
    const r = await runCli(args, root, home, listener.url, extraEnv);
    assert.equal(r.status, 0, `pensmith ${args.join(' ')}: stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(r.stdout, /dry run/i, `pensmith ${args.join(' ')} must say it is a dry run: ${r.stdout}`);
    for (const re of expect) assert.match(r.stdout, re, `pensmith ${args.join(' ')}: ${r.stdout}`);
    assert.deepEqual(snapshot(root), before, `pensmith ${args.join(' ')} changed the paper folder`);
    assert.deepEqual(snapshot(home), homeBefore, `pensmith ${args.join(' ')} changed global state`);
    assert.equal(listener.connections(), 0, `pensmith ${args.join(' ')} made a network request`);
    return r;
  } finally {
    await listener.close();
  }
}

test('dry run: `write 1` on a verified section names the draft it would replace and leaves it alone', async () => {
  const root = paperMidway();
  await assertDryRunChangesNothing(['write', '1', '--dry-run'], root, [
    /would run `pensmith write 1`/,
    /\.paper\/sections\/01-intro\/DRAFT\.md/,
    /model/i,
  ]);
});

test('dry run: `write` (all sections), `plan 2` and `verify 1` change nothing', async () => {
  const root = paperMidway();
  await assertDryRunChangesNothing(['write', '--dry-run'], root, [/would run `pensmith write`/]);
  await assertDryRunChangesNothing(['plan', '2', '--dry-run'], root, [/\.paper\/sections\/02-methods\/PLAN\.md/]);
  await assertDryRunChangesNothing(['verify', '1', '--dry-run'], root, [/\.paper\/sections\/01-intro\/VERIFICATION\.md/]);
});

test('dry run: research, outline, compile and done change nothing where the real step would write', async () => {
  // Each fixture is one the real step writes to; assertRealRunWrites shows it.
  await assertRealRunWrites(['research', '--yolo'], paperMidway());
  await assertDryRunChangesNothing(['research', '--dry-run', '--yolo'], paperMidway(), [/LIBRARY\.json/]);
  await assertRealRunWrites(['outline', '--yolo', '--force'], paperMidway());
  await assertDryRunChangesNothing(['outline', '--dry-run', '--yolo', '--force'], paperMidway(), [/OUTLINE\.md/]);
  await assertRealRunWrites(['compile'], paperReadyToCompile());
  await assertDryRunChangesNothing(['compile', '--dry-run'], paperReadyToCompile(), [/\.paper\/DRAFT\.md/]);
  await assertRealRunWrites(['done', '--yolo', '--format', 'md'], await paperCompiled());
  await assertDryRunChangesNothing(['done', '--dry-run', '--yolo', '--format', 'md'], await paperCompiled(), [/export/]);
});

test('dry run: bare `pensmith`, `next` and `resume` name the step the router would take', async () => {
  const root = paperMidway();
  // Section 1 is verified; section 2 is an outline stub, which the router
  // sends to plan. The dry run must name that step and change nothing.
  for (const args of [['--dry-run'], ['next', '--dry-run'], ['resume', '--dry-run']]) {
    await assertDryRunChangesNothing(args, root, [/the next step is `pensmith plan 2`/, /\.paper\/sections\/02-methods\/PLAN\.md/]);
  }
});

test('dry run: an old-format STATE.json is read as upgraded but not rewritten', async () => {
  const root = paperMidway();
  // A v1 STATE.json: reading it runs a migration, which normally saves the
  // upgraded file. A dry run must use the upgrade in memory only.
  writeFileSync(
    join(root, '.paper', 'STATE.json'),
    JSON.stringify({
      $schemaVersion: 1,
      paperId: '22222222-2222-2222-2222-222222222222',
      createdAt: '2026-11-01T00:00:00.000Z',
      sections: [{ n: 1, slug: 'intro', state: 'verified' }, { n: 2, slug: 'methods', state: 'planned' }],
    }),
  );
  await assertDryRunChangesNothing(['--dry-run'], root, [/the next step is `pensmith plan 2`/]);
});

test('dry run: a paper an older pensmith laid out is read where it is and not moved', async () => {
  const root = paperMidway();
  // STATE.json in the project root, where pensmith kept it up to v0.2.
  renameSync(join(root, '.paper', 'STATE.json'), join(root, 'STATE.json'));
  await assertDryRunChangesNothing(['--dry-run'], root, [/the next step is `pensmith plan 2`/]);
  assert.ok(existsSync(join(root, 'STATE.json')));
});

test('dry run: PENSMITH_DRY_RUN=1 in the environment is a dry run too', async () => {
  // Otherwise the verb would run, call the model, and only then fail to save.
  const root = paperMidway();
  await assertDryRunChangesNothing(['write', '1'], root, [/would run `pensmith write 1`/], { PENSMITH_DRY_RUN: '1' });
});

test('dry run: `new --from` in an empty folder creates no paper', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-new-'));
  writeFileSync(join(dir, 'assignment.txt'), 'Write about tidal energy.\n');
  await assertDryRunChangesNothing(['new', '--from', 'assignment.txt', '--dry-run'], dir, [/would run `pensmith new`/, /INTAKE\.md/]);
  assert.deepEqual(readdirSync(dir), ['assignment.txt']);
});

test('dry run: a dry run still refuses an unknown command', async () => {
  const root = paperMidway();
  const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
  const listener = await countingListener();
  try {
    const r = await runCli(['wrtie', '1', '--dry-run'], root, home, listener.url);
    assert.equal(r.status, 2, r.stderr);
  } finally {
    await listener.close();
  }
});

test('dry run: atomic writes refuse outside a .dry-run folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-write-'));
  const prev = process.env['PENSMITH_DRY_RUN'];
  process.env['PENSMITH_DRY_RUN'] = '1';
  try {
    await assert.rejects(atomicWriteFile(join(dir, '.paper', 'DRAFT.md'), 'x'), DryRunWriteError);
    await assert.rejects(atomicAppendFile(join(dir, '.paper', 'SESSION.log'), 'x\n'), DryRunWriteError);
    writeFileSync(join(dir, 'a.md'), 'a');
    await assert.rejects(atomicRename(join(dir, 'a.md'), join(dir, 'b.md')), DryRunWriteError);
    assert.deepEqual(readdirSync(dir), ['a.md'], 'nothing may be created, appended or renamed');
    // The scratch overlay is the one place a dry run may write.
    await atomicWriteFile(join(dir, '.paper', '.dry-run', 'PLAN.md'), 'scratch');
    assert.equal(readFileSync(join(dir, '.paper', '.dry-run', 'PLAN.md'), 'utf8'), 'scratch');
  } finally {
    if (prev === undefined) delete process.env['PENSMITH_DRY_RUN'];
    else process.env['PENSMITH_DRY_RUN'] = prev;
  }
});

// ---- the step a dry run names is the one the action stream hands out ----

const INSIDE_CLAUDE_CODE = { CLAUDECODE: '1' };

/** The command a step is typed as: its verb and arguments after the program's name, in backticks. */
const typed = (step: { verb: string; args: readonly string[] }): string => `\`pensmith ${[step.verb, ...step.args].join(' ')}\``;

/** The action `next --json` hands out in `root`, with `flags` and `env` as the run was started. */
async function nextAction(root: string, flags: string[], env: Record<string, string>): Promise<Action> {
  const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
  const listener = await countingListener();
  try {
    const r = await runCli(['next', '--json', ...flags], root, home, listener.url, env);
    assert.equal(r.status, 0, `next --json ${flags.join(' ')}: ${r.stdout}${r.stderr}`);
    return EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
  } finally {
    await listener.close();
  }
}

/**
 * Hold what a dry run printed to the action `next --json` handed out for the
 * same paper. `tier` is 1 inside Claude Code, where nothing a model step needs
 * can run and the words are the action's own, and 2 in a terminal.
 */
function assertNamesTheStep(said: string, action: Action, tier: 1 | 2, label: string): void {
  switch (action.type) {
    case 'run':
      assert.ok(said.includes(`the next step is ${typed(action)}`), `${label}: names ${typed(action)}\n${said}`);
      if (tier === 1) assert.ok(said.includes(action.why), `${label}: gives the action's reason\n${said}`);
      return;
    case 'stop': {
      // A stop that sends a step to a terminal: in a terminal that step is the next one.
      const elsewhere = action.reason === 'needs_terminal' ? action.user_can.find((c) => c.where === 'terminal') : undefined;
      if (tier === 1) {
        assert.ok(said.includes(action.message), `${label}: gives the stop's own message\n${said}`);
        assert.match(said, elsewhere ? /nothing to run here/ : /nothing to run/, label);
        assert.doesNotMatch(said, /the next step is/, `${label}: names no step as next\n${said}`);
        if (elsewhere) assert.ok(said.includes(`In a terminal it is ${typed(elsewhere)}`), `${label}: says which step a terminal runs\n${said}`);
        return;
      }
      if (elsewhere) {
        assert.ok(said.includes(`the next step is ${typed(elsewhere)}`), `${label}: names ${typed(elsewhere)}\n${said}`);
        return;
      }
      assert.match(said, action.reason === 'done' ? /nothing to run — the paper is finished/ : /nothing to run — the paper needs attention/, label);
      return;
    }
    default:
      // The stream hands out none of these yet. Whoever makes it hand one out says here how a dry run names it.
      assert.fail(`${label}: no rule for how a dry run names a ${action.type} action`);
  }
}

test('dry run: for every journey fixture the dry run names the step `next --json` resolves', async () => {
  const cases = JOURNEY.flatMap((stage) => ([[2, {}], [1, INSIDE_CLAUDE_CODE]] as const).map(([tier, host]) => ({ stage, tier, host })));
  const check = async ({ stage, tier, host }: (typeof cases)[number]): Promise<void> => {
    const flags = stage.flags ?? [];
    const root = await stage.build();
    const env = { ...stage.env, ...host };
    const label = `${stage.name} (${tier === 1 ? 'inside Claude Code' : 'in a terminal'})`;
    const action = await nextAction(root, flags, env);
    const dry = await assertDryRunChangesNothing(['--dry-run', ...flags], root, [], env);
    assertNamesTheStep(dry.stdout, action, tier, label);
    if (tier === 1) {
      // Inside Claude Code the session that reads this holds a shell: nothing a file, a model or a registry wrote is passed on.
      assert.ok(!(dry.stdout + dry.stderr).includes(PLANTED), `${label}: repeats text planted in the paper's files\n${dry.stdout}${dry.stderr}`);
      assert.doesNotMatch(dry.stdout, /the model provider/, `${label}: pensmith calls no model there\n${dry.stdout}`);
    }
  };
  // Each case has a paper of its own, so a few run at a time.
  for (let i = 0; i < cases.length; i += 4) await Promise.all(cases.slice(i, i + 4).map(check));
});

test('dry run: `next`, `resume` and a section verb typed without its number read the same resolver', async () => {
  // A registry did not answer for section 1: the action stream hands out verify again.
  const stage = JOURNEY.find((s) => s.name === 'a registry did not answer');
  assert.ok(stage);
  const root = await stage.build();
  const action = await nextAction(root, [], {});
  assert.deepEqual([action.type, typed(action as Extract<Action, { type: 'run' }>)], ['run', '`pensmith verify 1`']);
  for (const args of [['next', '--dry-run'], ['resume', '--dry-run'], ['verify', '--dry-run']]) {
    const dry = await assertDryRunChangesNothing(args, root, []);
    assertNamesTheStep(dry.stdout, action, 2, args.join(' '));
    assert.match(dry.stdout, /\.paper\/sections\/01-intro\/VERIFICATION\.md/, args.join(' '));
  }
  // The step that is next is not plan, so `plan` without a number is refused, as it is without --dry-run.
  const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
  const listener = await countingListener();
  try {
    const refused = await runCli(['plan', '--dry-run'], root, home, listener.url);
    assert.equal(refused.status, 2, refused.stdout + refused.stderr);
    assert.match(refused.stderr, /no section is ready to plan right now — the next step is `pensmith verify 1`/);
  } finally {
    await listener.close();
  }
});

test('dry run: in a terminal the next step keeps the router\'s reason and the step\'s own account', async () => {
  // What a terminal printed before the dry run read the action stream, line for line.
  const drafted = await assertDryRunChangesNothing(['--dry-run'], paper({ 1: { status: 'written' } }), []);
  assert.equal(
    drafted.stdout,
    [
      'pensmith --dry-run: the next step is `pensmith verify 1`, because section 1 (intro) is drafted and not verified yet.',
      '  Check every citation and quote in this section against its source.',
      '  Reads:   .paper/sections/01-intro/DRAFT.md, .paper/CITATIONS.bib, .paper/sections/01-intro/PLAN.md, .paper/sections/01-intro/ACKNOWLEDGEMENTS.json',
      '  Writes:  .paper/sections/01-intro/VERIFICATION.json, .paper/sections/01-intro/VERIFICATION.md, .paper/sections/01-intro/PLAN.md (status)',
      '  Model:   claim-support and orphan-claim checks (advisory)',
      '  Network: the model provider; Crossref and doi.org; open-access PDFs for quotes',
      'Dry run: nothing was written and no network request was made.',
      '',
    ].join('\n'),
  );
  const planned = await assertDryRunChangesNothing(['--dry-run'], paper({ 1: { status: 'planned', draft: null, record: null } }), []);
  assert.equal(
    planned.stdout,
    [
      'pensmith --dry-run: the next step is `pensmith write 1`, because section 1 (intro) is planned and not drafted yet.',
      '  Draft this section from its plan and the sources it assigns (a section already drafted needs --force).',
      '  Reads:   .paper/sections/01-intro/PLAN.md, .paper/OUTLINE.json, .paper/LIBRARY.json',
      '  Writes:  .paper/sections/01-intro/DRAFT.md, .paper/sections/01-intro/PLAN.md (status)',
      '  Model:   1 call (section drafter)',
      '  Network: the model provider',
      'Dry run: nothing was written and no network request was made.',
      '',
    ].join('\n'),
  );
  const blocked = await assertDryRunChangesNothing(
    ['--dry-run'],
    paper({ 1: { status: 'failed', draft: 'Section 1 makes a claim with no citation.\n', record: { status: 'failed', citations: [], reason: 'the draft cites none of its assigned sources (a2020)' } } }),
    [],
  );
  assert.match(blocked.stdout, /^pensmith --dry-run: nothing to run — the paper needs attention \(run `pensmith status`\): section 1 \(intro\) failed verification: .*`pensmith write 1 --force`.*\.\nDry run: nothing was written and no network request was made\.\n$/);
});

test('dry run: inside Claude Code a step says pensmith calls no model there, for a named command too', async () => {
  const root = paper({ 1: { status: 'written' } });
  const verify = await assertDryRunChangesNothing(['verify', '1', '--dry-run'], root, [/would run `pensmith verify 1`/], INSIDE_CLAUDE_CODE);
  assert.match(verify.stdout, /^ {2}Model: {3}none inside Claude Code, where pensmith calls no model \(in a terminal: claim-support and orphan-claim checks \(advisory\)\)$/m);
  assert.match(verify.stdout, /^ {2}Network: Crossref and doi\.org; open-access PDFs for quotes$/m);
  const write = await assertDryRunChangesNothing(['write', '1', '--dry-run'], root, [/would run `pensmith write 1`/], INSIDE_CLAUDE_CODE);
  assert.match(write.stdout, /^ {2}Model: {3}none inside Claude Code, where pensmith calls no model \(in a terminal: 1 call \(section drafter\)\)$/m);
  assert.match(write.stdout, /^ {2}Network: none$/m);
  // A step that calls no model anywhere says so the same way in both places.
  const compile = await assertDryRunChangesNothing(['compile', '--dry-run'], root, [/^ {2}Model: {3}none$/m], INSIDE_CLAUDE_CODE);
  assert.doesNotMatch(compile.stdout, /inside Claude Code/);
});

test('dry run: an action the stream does not hand out yet is named in the engine\'s own words, with no step to run', () => {
  const ask = { question: `Approve the outline? ${PLANTED} [ref: outline-1a2b3c4d5e6f]`, header: 'Outline', options: [{ label: 'Approve', description: PLANTED }, { label: 'Revise', description: '' }], multiSelect: false as const };
  const gate = { type: 'gate' as const, id: 'outline', ref: 'outline-1a2b3c4d5e6f', capture: 'hook' as const, ask, show: [], yolo: 'may_approve' as const };
  const actions: Action[] = [
    {
      type: 'agent', id: 'section-drafter-01-intro-1f9c2ab4', role: 'section-drafter', agent: 'pensmith:worker', section: { n: 1, folder: '01-intro' },
      brief: '/abs/project/.paper/work/sections/01-intro/t/BRIEF.md', output: '/abs/project/.paper/work/sections/01-intro/t/OUTPUT.json',
      inputs: ['sections/01-intro/PLAN.md'], attempt: 1, max_attempts: 2, task: 'Read the brief and write the output.',
    },
    gate,
    { ...gate, type: 'ack', id: 'ack-1', yolo: 'never', kind: 'retracted', subject: { section: 1, key: 'a2020' } },
    { type: 'converse', id: 'intake-1', topic: 'intake', questions: [{ id: 'assignment', text: `What is the assignment? ${PLANTED}`, kind: 'text' }], answers_file: '/abs/project/.paper/work/paper/t/ANSWERS.json' },
  ];
  for (const action of actions) {
    for (const tier of [1, 2] as const) {
      const resolved: Resolved = { action, section: null, decision: { verb: 'outline', why: `there is no outline yet ${PLANTED}` } };
      const next = describeNext(resolved, tier);
      assert.equal(next.step, null, `${action.type}: the engine has no step of its own to run`);
      assert.match(next.lead, /^pensmith --dry-run: nothing to run: the next step is /, action.type);
      // Neither the question's text nor the router's reason for another step is passed on.
      assert.ok(!next.lead.includes(PLANTED) && !next.lead.includes('/abs/project'), `${action.type}: ${next.lead}`);
    }
  }
});

// ---- what a step is said to read and call ----

test('dry run: `plan` lists the plans of the sections it depends on among what it reads', async () => {
  // Section 2 (methods) depends on section 1 (intro), whose brief the planner is given.
  const r = await assertDryRunChangesNothing(['plan', '2', '--dry-run'], paperMidway(), []);
  assert.match(r.stdout, /^ {2}Reads: {3}.*\.paper\/sections\/02-methods\/PLAN\.md, \.paper\/sections\/01-intro\/PLAN\.md \(a section it depends on\)$/m);
  // A section that depends on none reads no other section's plan.
  const alone = await assertDryRunChangesNothing(['plan', '1', '--force', '--dry-run'], paperMidway(), []);
  assert.doesNotMatch(alone.stdout, /02-methods|depends on/);
});

test('dry run: `plan --revise` and `sketch` name the model calls they make, and no others', async () => {
  // One proposal is asked for; only --yolo asks again when it cannot be used.
  const revise = await assertDryRunChangesNothing(['plan', '1', '--revise', '--dry-run'], paperMidway(), [/would run `pensmith plan 1 --revise`/]);
  assert.match(revise.stdout, /^ {2}Model: {3}1 call \(citation swap\); up to 3 with --yolo; none to settle a change already proposed$/m);
  // sketch asks its questions itself; the one model call is the intake's, once the thesis is confirmed.
  const sketch = await assertDryRunChangesNothing(['sketch', '--dry-run'], mkdtempSync(join(tmpdir(), 'pensmith-dry-run-sketch-')), [/would run `pensmith sketch`/]);
  assert.match(sketch.stdout, /^ {2}Model: {3}none for the sketch; once you confirm, the 1 call `pensmith new` makes \(intake clarifier\), unless every answer is given$/m);
  assert.doesNotMatch(sketch.stdout, /thesis sketch calls/);
});
