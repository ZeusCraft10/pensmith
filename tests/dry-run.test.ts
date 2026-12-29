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
// The dry run is asked first and `next --json` second: the second is a real
// command, which moves the files of a paper an older pensmith laid out, and
// the dry run has to name its step without that move having been made.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as net from 'node:net';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { actionStep, type Resolved } from '../bin/lib/actions/resolve.js';
import { EnvelopeSchema, type Action } from '../bin/lib/actions/types.js';
import { atomicAppendFile, atomicRename, atomicWriteFile, DryRunWriteError } from '../bin/lib/atomic-write.js';
import { computeDraftHash } from '../bin/lib/draft-hash.js';
import { describeNext, describeStep, stepOf } from '../bin/lib/dry-run.js';
import { HOST_ENV_VARS } from '../bin/lib/host.js';
import { renderProjectMd } from '../bin/lib/intake-record.js';
import { openScopeGate } from '../bin/lib/research-gate.js';
import { identified } from '../bin/lib/research-request.js';
import { writeCandidates, writeScopes } from '../bin/lib/research-store.js';
import { UX02_VERBS } from '../bin/lib/verbs.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
import { changedFiles } from './lib/files.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { draftedUnderLongSlug, JOURNEY, LONG_SLUG, olderLayoutStoppingAfterResearch, OUTLINE_HEAD, outlineWaiting, paper, PLANTED, readyToDraft, repairWaiting, replacementWaiting, started, type Expected } from './lib/paper-stages.js';
import { newPaper, researchedPaper } from './lib/planned-paper.js';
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
  for (const k of [...HOST_ENV_VARS, 'PENSMITH_TEST_CASSETTES', 'PENSMITH_OFFLINE', 'PENSMITH_NO_LLM', 'PENSMITH_DRY_RUN', 'PENSMITH_CONTACT_EMAIL']) delete env[k];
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

/** The text of the line `label` ("Reads", "Writes", "Model", "Network", "Asks") of a dry-run report; null when it has none. */
const reportLine = (stdout: string, label: string): string | null => new RegExp(`^ {2}${label}: +(.*)$`, 'm').exec(stdout)?.[1] ?? null;

/** What a report lists on its `Reads` line. */
const readsOf = (stdout: string): string[] => reportLine(stdout, 'Reads')?.split(', ') ?? [];

/** A table of one section, as a user writes it into OUTLINE.md. */
const TABLE = `${OUTLINE_HEAD}| 1 | intro | Intro | | 300 | |\n`;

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

/**
 * `args` run for real in `root` (no --dry-run), as a terminal or, with
 * `extraEnv`, inside Claude Code: what it printed, the files it changed or
 * added in `root` (relative to it, without the paper's own logs), and how
 * many connections it made to the listener standing in for every host.
 */
async function realRun(args: string[], root: string, extraEnv: Record<string, string> = {}): Promise<{ r: RunResult; changed: string[]; requests: number }> {
  const before = snapshot(root);
  const listener = await countingListener();
  try {
    const r = await runCli(args, root, mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-')), listener.url, extraEnv);
    return { r, changed: changedFiles(before, snapshot(root)).filter((p) => !/\.log$/.test(p)), requests: listener.connections() };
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

test('dry run: the settings of a paper an older pensmith laid out are read where they are too', async () => {
  // config.toml was kept in the project root as well. The first real command moves both files into
  // .paper/ and then reads the paper's goal there; a dry run moves nothing, and one that read only
  // .paper/config.toml named `pensmith outline` for a paper set to stop after research.
  const FINISHED = /nothing to run — the paper is finished \(research is done, and this paper stops after research\)/;
  const OUTLINE = /the next step is `pensmith outline`/;
  const cases: Array<{ name: string; root?: string; inPaper?: string; says: RegExp }> = [
    { name: 'pensmith\'s own file', root: '[project]\ngoal = "learning"\n', says: FINISHED },
    // The move copies pensmith's tables out of a file it shares with something else.
    { name: 'a file shared with another tool', root: '[tool]\nname = "x"\n\n[project]\ngoal = "learning"\n', says: FINISHED },
    // A file with no table of pensmith's is someone else's: it is not moved, and says nothing about the paper.
    { name: 'someone else\'s file', root: 'goal = "learning"\n\n[tool]\ngoal = "learning"\n', says: OUTLINE },
    { name: 'a file that cannot be parsed', root: '[project\ngoal = "learning"\n', says: OUTLINE },
    // A .paper/config.toml that is already there is the paper's: the root file is not moved over it.
    { name: 'settings already in .paper/', root: '[project]\ngoal = "learning"\n', inPaper: '[project]\ngoal = "draft"\n', says: OUTLINE },
    { name: 'no config.toml in the root', inPaper: '[project]\ngoal = "learning"\n', says: FINISHED },
  ];
  for (const c of cases) {
    const root = olderLayoutStoppingAfterResearch();
    const config = join(root, 'config.toml');
    if (c.root === undefined) rmSync(config);
    else writeFileSync(config, c.root);
    if (c.inPaper !== undefined) writeFileSync(join(root, '.paper', 'config.toml'), c.inPaper);
    const before = readdirSync(root).sort();
    assert.ok(before.includes('STATE.json') && !existsSync(join(root, '.paper', 'STATE.json')), 'still laid out the old way');

    const dry = await assertDryRunChangesNothing(['--dry-run'], root, [c.says]);
    assert.deepEqual(readdirSync(root).sort(), before, `${c.name}: the dry run moved nothing`);
    // The run itself, which does move the layout, hands out the step the dry run named.
    const action = await nextAction(root, [], {});
    assertNamesTheStep(dry.stdout, action, 2, c.name, c.says === OUTLINE ? { agent: 'outline-author', terminal: ['outline'] } : undefined);
    assert.ok(existsSync(join(root, '.paper', 'STATE.json')) && !existsSync(join(root, 'STATE.json')), `${c.name}: the run moved it`);
  }
});

test('dry run: PENSMITH_DRY_RUN=1 in the environment is a dry run too', async () => {
  // Otherwise the verb would run, call the model, and only then fail to save.
  const root = paperMidway();
  await assertDryRunChangesNothing(['write', '1'], root, [/would run `pensmith write 1`/], { PENSMITH_DRY_RUN: '1' });
});

test('dry run: it turns the network off in its own environment, so whatever it starts is offline too; a real run is left as the person set it', async () => {
  // A dry run is offline because it sets PENSMITH_OFFLINE=1 for its own
  // process (network-mode.ts), and a process started from it is handed the
  // same environment. A module loaded with the CLI writes down, as the process
  // ends, what the variable held.
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-env-'));
  const preload = join(dir, 'report-offline.mjs');
  writeFileSync(preload, [
    "import { writeFileSync } from 'node:fs';",
    "import { isMainThread } from 'node:worker_threads';",
    "if (isMainThread) process.on('exit', () => writeFileSync(process.env.REPORT_TO, JSON.stringify(process.env.PENSMITH_OFFLINE ?? null)));",
    '',
  ].join('\n'));
  const nodeOptions = [process.env['NODE_OPTIONS'], `--import ${pathToFileURL(preload).href}`].filter(Boolean).join(' ');
  const root = paperMidway();
  const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
  const listener = await countingListener();
  let runs = 0;
  /** What PENSMITH_OFFLINE held when `pensmith <args>` ended; null when it was not set. */
  const offlineAtExit = async (args: string[], extraEnv: Record<string, string> = {}): Promise<string | null> => {
    const report = join(dir, `seen-${(runs += 1)}.json`);
    const r = await runCli(args, root, home, listener.url, { NODE_OPTIONS: nodeOptions, REPORT_TO: report, ...extraEnv });
    assert.ok(existsSync(report), `pensmith ${args.join(' ')} ended without the report: stdout=${r.stdout} stderr=${r.stderr}`);
    return JSON.parse(readFileSync(report, 'utf8')) as string | null;
  };
  try {
    assert.equal(await offlineAtExit(['--dry-run']), '1', 'a dry run of the next step');
    assert.equal(await offlineAtExit(['verify', '1', '--dry-run']), '1', 'a dry run of a named step');
    assert.equal(await offlineAtExit(['write', '1'], { PENSMITH_DRY_RUN: '1' }), '1', 'a dry run asked for in the environment');
    assert.equal(await offlineAtExit(['status', '--offline']), '1', '--offline, typed by the person');
    // Only a dry run and --offline do it: a real run has the network the person left it.
    assert.equal(await offlineAtExit(['status']), null, 'a real run');
    assert.equal(listener.connections(), 0, 'none of these makes a request');
  } finally {
    await listener.close();
  }
});

test('dry run: `new --from` in an empty folder creates no paper', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-new-'));
  writeFileSync(join(dir, 'assignment.txt'), 'Write about tidal energy.\n');
  await assertDryRunChangesNothing(['new', '--from', 'assignment.txt', '--dry-run'], dir, [/would run `pensmith new`/, /INTAKE\.md/]);
  assert.deepEqual(readdirSync(dir), ['assignment.txt']);
});

test('dry run: `new` lists the files an intake that stops for answers, redacts, takes samples or starts over keeps, and the clarifier\'s brief', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-new-account-'));
  writeFileSync(join(dir, 'assignment.txt'), 'Write about tidal energy.\n');
  const r = await assertDryRunChangesNothing(['new', '--from', 'assignment.txt', '--dry-run'], dir, [/would run `pensmith new`/]);
  const line = (label: string): string => r.stdout.split('\n').find((l) => l.startsWith(`  ${label}`)) ?? '';
  const writes = line('Writes:');
  // One check for each file the step can leave, so a file the account stops naming fails on its own name.
  assert.match(writes, /\.paper\/INTAKE\.pending\.json \(the questions and the answers given so far/, `the questions and answers kept while it waits\n${r.stdout}`);
  assert.match(writes, /\.paper\/INTAKE\.raw\.local \(with --pii-redact: the assignment as it was, kept out of git\)/, `the assignment a redaction sets aside\n${r.stdout}`);
  assert.match(writes, /\.paper\/STYLE\.json \(with --style-samples\) and the global record of the writing samples/, `the style profile and the global record of its samples\n${r.stdout}`);
  assert.match(writes, /\.paper\/intake-replaced\/ \(with --force: the intake it replaces\)/, `what a start over moves\n${r.stdout}`);
  assert.match(writes, /the intake clarifier's brief and its record \(\.paper\/work\/, \.paper\/actions\/\)/, `the clarifier's brief and record\n${r.stdout}`);
  assert.match(line('Reads:'), /\.paper\/INTAKE\.pending\.json/, `the pending questions it reads back\n${r.stdout}`);
  assert.match(line('Model:'), /1 call \(intake clarifier\)/);
  // Inside Claude Code the questions are the session's to ask: the clarifier's call is refused there, and with every answer given nothing asks one.
  const refused = await assertDryRunChangesNothing(['new', '--from', 'assignment.txt', '--dry-run'], dir, [/`pensmith new` would be refused here: inside Claude Code pensmith calls no model/], INSIDE_CLAUDE_CODE);
  assert.doesNotMatch(refused.stdout, /Writes:/, 'lists nothing it would write');
  const answered = await assertDryRunChangesNothing(['new', '--from', 'assignment.txt', '--answers', INTAKE_ANSWERS_JSON, '--dry-run'], dir, [/would run `pensmith new`/], INSIDE_CLAUDE_CODE);
  assert.match(answered.stdout, /^ {2}Model: {3}none inside Claude Code/m, answered.stdout);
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
function assertNamesTheStep(said: string, action: Action, tier: 1 | 2, label: string, expected?: Expected): void {
  switch (action.type) {
    case 'gate': {
      // A question for the user. In a terminal it is asked at the prompt of the command that owns it, which is the step to
      // type; inside Claude Code the session asks it, and no command is named.
      const asks = expected !== undefined && 'gate' in expected ? { verb: expected.terminal[0]!, args: expected.terminal.slice(1) } : null;
      assert.ok(asks, `${label}: the stage says which command asks this question in a terminal`);
      if (tier === 2) {
        assert.ok(said.includes(`the next step is ${typed(asks)}, because a decision is waiting for your answer (${action.id})`), `${label}: names ${typed(asks)}\n${said}`);
        assert.match(said, /^ {2}Writes: /m, `${label}: gives the command's own account\n${said}`);
        return;
      }
      assert.ok(said.includes(`nothing to run: the next step is a decision only you can make (${action.id})`), `${label}\n${said}`);
      assert.doesNotMatch(said, /`|pensmith [a-z]/, `${label}: names no command\n${said}`);
      for (const text of [action.ask.question, ...action.ask.options.map((o) => o.description).filter((d) => d !== '')]) {
        assert.ok(!said.includes(text), `${label}: repeats none of the question\n${said}`);
      }
      return;
    }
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
      assert.match(said, action.reason === 'done' ? /nothing to run — the paper is finished/ : /nothing to run — the paper needs attention/, `${label}\n${said}`);
      return;
    }
    case 'agent': {
      // A model's work. In a terminal the command that does it is the step to type, with its own account; inside
      // Claude Code the session does it, and no command is named.
      const does = expected !== undefined && 'agent' in expected ? { verb: expected.terminal[0]!, args: expected.terminal.slice(1) } : null;
      assert.ok(does, `${label}: the stage says which command does this work in a terminal`);
      if (tier === 2) {
        assert.ok(said.includes(`the next step is ${typed(does)}, because `), `${label}: names ${typed(does)}\n${said}`);
        assert.match(said, /^ {2}Writes: /m, `${label}: gives the command's own account\n${said}`);
        return;
      }
      assert.ok(said.includes(`nothing to run: the next step is work for a model (${action.role}${action.section ? `, section ${action.section.n}` : ''})`), `${label}\n${said}`);
      assert.doesNotMatch(said, /`|pensmith [a-z]/, `${label}: names no command\n${said}`);
      return;
    }
    case 'converse': {
      // Questions for the user. In a terminal they are asked at the prompt of the command that owns them, which is the
      // step to type; inside Claude Code the session asks them in conversation, and no command is named.
      const asks = expected !== undefined && 'converse' in expected ? { verb: expected.terminal[0]!, args: expected.terminal.slice(1) } : null;
      assert.ok(asks, `${label}: the stage says which command asks these questions in a terminal`);
      if (tier === 2) {
        assert.ok(said.includes(`the next step is ${typed(asks)}, because `), `${label}: names ${typed(asks)}\n${said}`);
        assert.match(said, /^ {2}Writes: /m, `${label}: gives the command's own account\n${said}`);
        return;
      }
      assert.ok(said.includes(`nothing to run: the next step is questions for you to answer in conversation (${action.topic})`), `${label}\n${said}`);
      assert.doesNotMatch(said, /`|pensmith [a-z]/, `${label}: names no command\n${said}`);
      for (const q of action.questions) assert.ok(!said.includes(q.text), `${label}: repeats none of the question\n${said}`);
      return;
    }
    default:
      // The stream hands out none of these yet. Whoever makes it hand one out says here how a dry run names it.
      assert.fail(`${label}: no rule for how a dry run names a ${action.type} action`);
  }
}

/** `action` as a stage's `expects` writes one down. */
function handedOut(action: Action): { run: string[] } | { stop: string; terminal?: string[] } | { gate: string } | { agent: string } | { converse: string } | { type: string } {
  if (action.type === 'run') return { run: [action.verb, ...action.args] };
  if (action.type === 'gate') return { gate: action.id };
  if (action.type === 'agent') return { agent: action.role };
  if (action.type === 'converse') return { converse: action.topic };
  if (action.type !== 'stop') return { type: action.type };
  const there = action.reason === 'needs_terminal' ? action.user_can.find((c) => c.where === 'terminal') : undefined;
  return { stop: action.code, ...(there ? { terminal: [there.verb, ...there.args] } : {}) };
}

test('dry run: for every journey fixture the dry run names the step `next --json` resolves', async () => {
  const cases = JOURNEY.flatMap((stage) => ([[2, {}], [1, INSIDE_CLAUDE_CODE]] as const).map(([tier, host]) => ({ stage, tier, host })));
  let toldWhichFile = 0;
  const check = async ({ stage, tier, host }: (typeof cases)[number]): Promise<void> => {
    const flags = stage.flags ?? [];
    const root = await stage.build();
    const env = { ...stage.env, ...host };
    const label = `${stage.name} (${tier === 1 ? 'inside Claude Code' : 'in a terminal'})`;
    // The dry run goes first, on the paper as the stage left it: `next --json` is a real command,
    // and a real command moves the files of an older layout before it reads them.
    const dry = await assertDryRunChangesNothing(['--dry-run', ...flags], root, [], env);
    const action = await nextAction(root, flags, env);
    // The stage is the one its name says: a fixture that drifted to another step would still agree with itself.
    const expected = tier === 1 && stage.insideClaudeCode ? stage.insideClaudeCode : stage.expects;
    assert.deepEqual(handedOut(action), 'gate' in expected ? { gate: expected.gate } : 'agent' in expected ? { agent: expected.agent } : 'converse' in expected ? { converse: expected.converse } : expected, label);
    assertNamesTheStep(dry.stdout, action, tier, label, expected);
    if (tier === 1) {
      // Inside Claude Code the session that reads this holds a shell: nothing a file, a model or a registry wrote is passed on,
      // and the router's own lines about a file it could not read, which quote the file, are not printed.
      assert.ok(!(dry.stdout + dry.stderr).toLowerCase().includes(PLANTED), `${label}: repeats text planted in the paper's files\n${dry.stdout}${dry.stderr}`);
      assert.equal(dry.stderr, '', `${label}: says nothing beside the dry run's own words`);
      assert.doesNotMatch(dry.stdout, /the model provider/, `${label}: pensmith calls no model there\n${dry.stdout}`);
    } else if (stage.diagnostic) {
      // A person at a terminal is still told which file could not be read, and why.
      assert.match(dry.stderr, stage.diagnostic, `${label}: the router's line about the file is on stderr\n${dry.stderr}`);
      toldWhichFile++;
    }
  };
  // Each case has a paper of its own, so a few run at a time. Every case is run, and the ones that fail are named together.
  const failed: string[] = [];
  const run = (c: (typeof cases)[number]): Promise<void> => check(c).catch((e: Error) => { failed.push(e.message); });
  for (let i = 0; i < cases.length; i += 4) await Promise.all(cases.slice(i, i + 4).map(run));
  assert.deepEqual(failed, [], `${failed.length} of ${cases.length} cases:\n${failed.join('\n\n')}`);
  // Without a stage where the router has a file to complain about, the two checks on stderr would pass unmade.
  assert.ok(toldWhichFile >= 4, `the router named a file it could not read at ${toldWhichFile} stages`);
});

test('dry run: inside Claude Code a folder name longer than any the engine makes is not repeated in what a step reads and writes', async () => {
  const root = draftedUnderLongSlug();
  // In a terminal the folder is named as it is on disk: the person there can open it.
  const inTerminal = await assertDryRunChangesNothing(['--dry-run'], root, [/the next step is `pensmith verify 1`/]);
  assert.ok(inTerminal.stdout.includes(`.paper/sections/01-${LONG_SLUG}/DRAFT.md`), inTerminal.stdout);
  // Inside Claude Code the table that names it is the user's own and cannot be taken in as the outline: the next step is
  // that stop, and it repeats none of the name. The section is named by its number, as `next --json` names it, for a named command.
  const bare = await assertDryRunChangesNothing(['--dry-run'], root, [/nothing to run\. The table of sections in OUTLINE\.md cannot be taken in as the paper's outline/], INSIDE_CLAUDE_CODE);
  assert.ok(!(bare.stdout + bare.stderr).includes('ignore-previous'), `${bare.stdout}${bare.stderr}`);
  const dry = await assertDryRunChangesNothing(['verify', '1', '--dry-run'], root, [/\.paper\/sections\/<section 1>\/DRAFT\.md/], INSIDE_CLAUDE_CODE);
  assert.ok(!(dry.stdout + dry.stderr).includes('ignore-previous'), `verify 1 --dry-run\n${dry.stdout}${dry.stderr}`);
  // A named step that would ask a model is refused there, and names no file at all.
  const write = await assertDryRunChangesNothing(['write', '1', '--dry-run'], root, [/would be refused here/], INSIDE_CLAUDE_CODE);
  assert.ok(!(write.stdout + write.stderr).includes('ignore-previous'), `${write.stdout}${write.stderr}`);
  // A name the engine could have made is repeated there too.
  const short = await assertDryRunChangesNothing(['verify', '1', '--dry-run'], paper({ 1: { status: 'written' } }), [/\.paper\/sections\/01-intro\/DRAFT\.md/], INSIDE_CLAUDE_CODE);
  assert.doesNotMatch(short.stdout, /<section/);

  // The plan of a section another one depends on: planning asks a model, so inside Claude Code the step is refused and names no file.
  appendFileSync(join(root, '.paper', 'OUTLINE.md'), `| 2 | body | Body | ${LONG_SLUG} | 300 | a2020 |\n`);
  const depends = await assertDryRunChangesNothing(['plan', '2', '--dry-run'], root, [/`pensmith plan 2` would be refused here/], INSIDE_CLAUDE_CODE);
  assert.ok(!depends.stdout.includes('ignore-previous'), depends.stdout);
  const dependsInTerminal = await assertDryRunChangesNothing(['plan', '2', '--dry-run'], root, []);
  assert.ok(dependsInTerminal.stdout.includes(`.paper/sections/01-${LONG_SLUG}/PLAN.md (a section it depends on)`), dependsInTerminal.stdout);
});

/**
 * A command for a shell to run: the program's name before one of its verbs. `pensmith plan:`, a
 * refusal's own name for itself, is not one, nor is "pensmith now keeps it" in a line about a moved file.
 */
const PENSMITH_COMMAND = new RegExp(`\\bpensmith (?:${UX02_VERBS.join('|')})\\b(?!:)`);

test('inside Claude Code, `plan` and `verify` typed without a number speak the stream\'s words when another step is next, with and without --dry-run', async () => {
  const cases = JOURNEY.flatMap((stage) => (['plan', 'verify'] as const).map((verb) => ({ stage, verb })));
  let refusedInside = 0;
  const check = async ({ stage, verb }: (typeof cases)[number]): Promise<void> => {
    const flags = stage.flags ?? [];
    const label = `${verb} at "${stage.name}"`;
    for (const [tier, host] of [[1, INSIDE_CLAUDE_CODE], [2, {}]] as const) {
      const env = { ...stage.env, ...host };
      const root = await stage.build();
      const action = await nextAction(root, flags, env);
      // The step that is next, as a command names it. Inside Claude Code a question's is the command that asks it at its
      // prompt in a terminal. In a terminal these two verbs follow the same stream, so a question waiting comes first
      // there too, and is asked at the prompt of its own command.
      const expected = tier === 1 && stage.insideClaudeCode ? stage.insideClaudeCode : stage.expects;
      const next = stepOf(action) ?? ('gate' in expected || 'agent' in expected || 'converse' in expected ? { verb: expected.terminal[0]! } : null);
      // Their own step runs, and says what it says; this is about the refusal.
      if (next?.verb === verb) continue;
      for (const dry of [true, false]) {
        const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
        const listener = await countingListener();
        try {
          const r = await runCli([verb, ...(dry ? ['--dry-run'] : []), ...flags], await stage.build(), home, listener.url, env);
          const said = `${label}${dry ? ' --dry-run' : ''} (${tier === 1 ? 'inside Claude Code' : 'in a terminal'})`;
          assert.equal(r.status, 2, `${said}: refused\n${r.stdout}${r.stderr}`);
          assert.equal(listener.connections(), 0, `${said}: made a network request`);
          if (tier === 2) {
            // In a terminal the refusal is as it was: the router's next step, as a command, and its reason.
            assert.match(r.stderr, new RegExp(`^pensmith ${verb}: no section is ready to ${verb} right now — the next step is \`pensmith `, 'm'), `${said}\n${r.stderr}`);
            continue;
          }
          refusedInside++;
          const out = r.stdout + r.stderr;
          assert.match(r.stderr, new RegExp(`^pensmith ${verb}: no section is ready to ${verb} right now\\. `, 'm'), `${said}\n${r.stderr}`);
          assert.ok(!out.toLowerCase().includes(PLANTED), `${said}: repeats text planted in the paper's files\n${out}`);
          assert.doesNotMatch(out, PENSMITH_COMMAND, `${said}: names a command\n${out}`);
          assert.doesNotMatch(out, /`/, `${said}: names a command\n${out}`);
          // The words are the stream's for the step that is next.
          const words = action.type === 'stop' ? action.message
            : action.type === 'run' ? action.why
            : action.type === 'agent' ? `(${action.role}${action.section ? `, section ${action.section.n}` : ''})`
            : action.type === 'converse' ? `(${action.topic})`
            : `(${action.type === 'gate' ? action.id : ''})`;
          assert.ok(r.stderr.includes(words), `${said}: gives the stream's words (${words})\n${r.stderr}`);
        } finally {
          await listener.close();
        }
      }
    }
  };
  const failed: string[] = [];
  const run = (c: (typeof cases)[number]): Promise<void> => check(c).catch((e: Error) => { failed.push(e.message); });
  for (let i = 0; i < cases.length; i += 4) await Promise.all(cases.slice(i, i + 4).map(run));
  assert.deepEqual(failed, [], `${failed.length} of ${cases.length} cases:\n${failed.join('\n\n')}`);
  // Most stages have a step other than these two next.
  assert.ok(refusedInside >= 40, `refused inside Claude Code ${refusedInside} times`);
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
    // The cost preview prices the steps the router sends each section to. Asked for with a dry run it
    // prices the same ones: the dry run's own offline hid `verify 1` here too.
    const preview = await runCli(['--estimate'], root, home, listener.url);
    const dryPreview = await runCli(['--dry-run', '--estimate'], root, home, listener.url);
    assert.match(preview.stdout, /^ {2}verify §1: /m, preview.stdout + preview.stderr);
    assert.deepEqual([dryPreview.status, dryPreview.stdout], [0, preview.stdout]);
    assert.equal(listener.connections(), 0, 'neither preview makes a request');
  } finally {
    await listener.close();
  }

  // Where plan is the next step, `plan` without a number describes it. The stream hands the planner out as
  // an agent action, and the terminal that types this runs the same work with `pensmith plan 1`.
  const unplanned = JOURNEY.find((s) => s.name === 'a section not planned');
  assert.ok(unplanned);
  const toPlan = await unplanned.build();
  const planning = await nextAction(toPlan, [], {});
  assert.deepEqual(handedOut(planning), { agent: 'section-planner' });
  for (const args of [['--dry-run'], ['plan', '--dry-run']]) {
    const dry = await assertDryRunChangesNothing(args, toPlan, [/\.paper\/sections\/01-intro\/PLAN\.md/]);
    assertNamesTheStep(dry.stdout, planning, 2, args.join(' '), unplanned.expects);
  }
});

test('in a terminal, a decision that waits comes before `plan` and `verify` typed without a number, with and without --dry-run', async () => {
  // A replacement outline waits for approval. It is asked first, at the prompt of `pensmith outline`, as the stream asks
  // it first; no section verb runs past it.
  const { root } = await replacementWaiting();
  const home = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-'));
  const listener = await countingListener();
  try {
    for (const verb of ['plan', 'verify']) {
      const refusal = (r: RunResult): string | undefined => r.stderr.split('\n').find((l) => l.startsWith(`pensmith ${verb}:`));
      const dry = await runCli([verb, '--dry-run'], root, home, listener.url);
      const real = await runCli([verb], root, home, listener.url);
      assert.deepEqual([dry.status, real.status], [2, 2], `${dry.stderr}\n${real.stderr}`);
      assert.match(refusal(dry) ?? '', new RegExp(`no section is ready to ${verb} right now — the next step is \`pensmith outline\``), dry.stderr);
      assert.equal(refusal(dry), refusal(real), 'the dry run refuses as the run does');
    }
    assert.equal(listener.connections(), 0);
  } finally {
    await listener.close();
  }
  // A decision this verb asks is described as that question, as the bare dry run describes it.
  const repair = (await repairWaiting()).root;
  const bare = await assertDryRunChangesNothing(['--dry-run'], repair, [/the next step is `pensmith plan 1 --revise`, because a decision is waiting for your answer \(revise-1\)/]);
  const typed = await assertDryRunChangesNothing(['plan', '--dry-run'], repair, [/^ {2}Asks: {4}approve the proposed change$/m]);
  // The same account, but for what only the bare run does: it goes on after this step.
  assert.equal(typed.stdout, bare.stdout.replace(' It is the first step: the run goes on after it until it needs you.', ''));
  assert.notEqual(typed.stdout, bare.stdout);
});

test('dry run: in a terminal the next step keeps the router\'s reason and the step\'s own account', async () => {
  // What a terminal printed before the dry run read the action stream, line for line.
  const drafted = await assertDryRunChangesNothing(['--dry-run'], paper({ 1: { status: 'written' } }), []);
  assert.equal(
    drafted.stdout,
    [
      'pensmith --dry-run: the next step is `pensmith verify 1`, because section 1 (intro) is drafted and not verified yet. It is the first step: the run goes on after it until it needs you.',
      '  Check every citation and quote in this section against its source.',
      '  Reads:   .paper/sections/01-intro/DRAFT.md, .paper/CITATIONS.bib, .paper/sections/01-intro/PLAN.md, .paper/sections/01-intro/ACKNOWLEDGEMENTS.json',
      '  Writes:  .paper/sections/01-intro/VERIFICATION.json, .paper/sections/01-intro/VERIFICATION.md, .paper/sections/01-intro/PLAN.md (status)',
      '  Model:   claim-support and orphan-claim checks (advisory)',
      '  Network: the model provider; Crossref, DataCite, doi.org, arXiv, PubMed, Open Library and OpenAlex; the agency a DOI is registered with, where doi.org sends it on (JaLC, mEDRA or the EU Publications Office); open-access PDFs for quotes, found through OpenAlex',
      'Dry run: nothing was written and no network request was made.',
      '',
    ].join('\n'),
  );
  const plannedRoot = await readyToDraft(paper({ 1: { status: 'planned', draft: null, record: null } }));
  rmSync(join(plannedRoot, '.paper', 'OUTLINE.json'));
  const planned = await assertDryRunChangesNothing(['--dry-run'], plannedRoot, []);
  const writes = '  Writes:  .paper/sections/01-intro/DRAFT.md, .paper/sections/01-intro/DRAFT.md.bak (when it replaces a draft), .paper/sections/01-intro/GAPS.md, ' +
    '.paper/sections/01-intro/PLAN.md (status), the drafter\'s brief and its record (.paper/work/, .paper/actions/)';
  assert.equal(
    planned.stdout,
    [
      'pensmith --dry-run: the next step is `pensmith write 1`, because section 1 (intro) is planned and not drafted yet. It is the first step: the run goes on after it until it needs you.',
      '  Draft this section from its plan and the sources it assigns (a section already drafted needs --force).',
      // This paper's outline is the table: there is no OUTLINE.json.
      '  Reads:   .paper/sections/01-intro/PLAN.md, .paper/OUTLINE.md, .paper/LIBRARY.json',
      writes,
      '  Model:   1 call (section drafter)',
      '  Network: the model provider',
      'Dry run: nothing was written and no network request was made.',
      '',
    ].join('\n'),
  );
  // With a style profile the drafter reads it too, and the account says so. Every file the action is made from is among what the account reads.
  writeFileSync(join(plannedRoot, '.paper', 'STYLE.json'), JSON.stringify({
    $schemaVersion: 1, samplesDir: 'samples', samplesAnalyzed: 1, medianSentenceLength: 18, p25SentenceLength: 12, p75SentenceLength: 24,
    typeTokenRatio: 0.5, passiveVoiceRate: 0.1, subordinatingClauseRate: 0.2, avgParagraphLengthSentences: 4,
    openingWordTopN: {}, closingWordTopN: {}, fingerprint: '0'.repeat(64), generatedAt: new Date().toISOString(),
  }));
  const styled = await assertDryRunChangesNothing(['--dry-run'], plannedRoot, []);
  const reads = readsOf(styled.stdout);
  assert.deepEqual(reads, ['.paper/sections/01-intro/PLAN.md', '.paper/OUTLINE.md', '.paper/LIBRARY.json', '.paper/STYLE.json'], styled.stdout);
  assert.ok(styled.stdout.includes(`\n${writes}\n`), styled.stdout);
  const listener = await countingListener();
  try {
    const issued = await runCli(['next', '--json'], plannedRoot, mkdtempSync(join(tmpdir(), 'pensmith-dry-run-home-')), listener.url);
    assert.equal(issued.status, 0, issued.stdout + issued.stderr);
    const action = EnvelopeSchema.parse(JSON.parse(issued.stdout)).action;
    assert.equal(action.type, 'agent', issued.stdout);
    if (action.type === 'agent') for (const input of action.inputs) assert.ok(reads.includes(input), `${input} is among what the account reads: ${reads.join(', ')}`);
  } finally {
    await listener.close();
  }
  // A plan the drafter cannot use (this one has no title) is refused before the work is given, and the dry run says so, not the router's reason.
  const unusable = await assertDryRunChangesNothing(['--dry-run'], paper({ 1: { status: 'planned', draft: null, record: null } }), []);
  assert.equal(
    unusable.stdout,
    'pensmith --dry-run: nothing to run. Drafting section 1 (intro) is not asked for: the section\'s plan cannot be read as a plan, so the section is planned again first.\n' +
      'Dry run: nothing was written and no network request was made.\n',
  );
  const blocked = await assertDryRunChangesNothing(
    ['--dry-run'],
    paper({ 1: { status: 'failed', draft: 'Section 1 makes a claim with no citation.\n', record: { status: 'failed', citations: [], reason: 'the draft cites none of its assigned sources (a2020)' } } }),
    [],
  );
  assert.match(blocked.stdout, /^pensmith --dry-run: nothing to run — the paper needs attention \(run `pensmith status`\): section 1 \(intro\) failed verification: .*`pensmith write 1 --force`.*\.\nDry run: nothing was written and no network request was made\.\n$/);
});

test('dry run: the planner\'s account reads every file its action is made from, and says it writes the brief and the record', async () => {
  const unplanned = JOURNEY.find((s) => s.name === 'a section not planned');
  assert.ok(unplanned);
  const root = await unplanned.build();
  const dry = await assertDryRunChangesNothing(['plan', '1', '--dry-run'], root, [/^ {2}Model: {3}1 call \(section planner\)$/m]);
  const reads = readsOf(dry.stdout);
  const writes = /^ {2}Writes: {2}(.*)$/m.exec(dry.stdout)?.[1] ?? '';
  assert.equal(writes, '.paper/sections/01-intro/PLAN.md, the planner\'s brief and its record (.paper/work/, .paper/actions/)', dry.stdout);
  // The same paper's action, handed out after the dry run, which changed nothing.
  const action = await nextAction(root, [], {});
  assert.equal(action.type, 'agent', JSON.stringify(action));
  if (action.type === 'agent') {
    assert.ok(action.inputs.length >= 2, action.inputs.join(', '));
    for (const input of action.inputs) assert.ok(reads.includes(input), `${input} is among what the account reads: ${reads.join(', ')}`);
    assert.ok(!action.inputs.some((f) => f.includes('INTAKE')), 'this paper has no intake file');
  }
  // A paper with no intake file reads none: the account does not name one the action is not made from.
  assert.deepEqual(reads.filter((f) => f.includes('INTAKE')), [], reads.join(', '));
  // One that has an older paper's INTAKE.md reads it, and the account says so.
  writeFileSync(join(root, '.paper', 'INTAKE.md'), '# Intake\n\nTidal energy policy, 2000 words, APA.\n');
  const withIntake = await assertDryRunChangesNothing(['plan', '1', '--dry-run'], root, [/^ {2}Model: {3}1 call \(section planner\)$/m]);
  assert.ok(readsOf(withIntake.stdout).includes('.paper/INTAKE.md'), withIntake.stdout);
});

test('dry run: research names the steps it has left, reads what its actions are made from, and lists nothing inside Claude Code where it would be refused', async () => {
  // An intake and a library, and research not done.
  const root = await researchedPaper();
  rmSync(join(root, '.paper', 'RESEARCH.md'));
  const dry = await assertDryRunChangesNothing(['research', '--dry-run'], root, [/would run `pensmith research`/, /^ {2}Model: {3}1 call \(topic disambiguator\) and 1 call \(source evaluator\)$/m]);
  const writes = reportLine(dry.stdout, 'Writes') ?? '';
  for (const w of ['the topic disambiguator\'s brief', '.paper/research/SCOPES.json', '.paper/research/CANDIDATES.json', 'the source evaluator\'s brief', '.paper/research/EVALUATION.json', '.paper/gates/research-candidates.json', '.paper/APPROVALS.log', '.paper/LIBRARY.json', '.paper/TUTORIAL.md']) {
    assert.ok(writes.includes(w), `${w} is among what a terminal's run writes: ${writes}`);
  }
  assert.match(reportLine(dry.stdout, 'Network') ?? '', /model provider.*OpenAlex, Crossref/, dry.stdout);
  // The same paper's action, handed out after the dry run, which changed nothing: everything it is made from is read.
  const elsewhere = await researchedPaper();
  rmSync(join(elsewhere, '.paper', 'RESEARCH.md'));
  const scopes = await nextAction(elsewhere, [], {});
  assert.ok(scopes.type === 'agent' && scopes.role === 'topic-disambiguator', JSON.stringify(scopes));
  for (const input of scopes.type === 'agent' ? scopes.inputs : []) assert.ok(readsOf(dry.stdout).includes(input), `${input} is among what the account reads: ${readsOf(dry.stdout).join(', ')}`);
  // Inside Claude Code the scopes are a model's work: refused before anything is read or written, so none is listed.
  const refused = await assertDryRunChangesNothing(['research', '--dry-run'], root, [/`pensmith research` would be refused here: inside Claude Code pensmith calls no model/], INSIDE_CLAUDE_CODE);
  assert.doesNotMatch(refused.stdout, /Writes:|SCOPES\.json|LIBRARY\.json/, refused.stdout);

  // With the scope chosen, what is left is the search, which needs no model and runs in both places.
  await writeScopes(root, { scopes: [{ label: 'tidal energy', queries: ['tidal energy'] }], chosen: 1 });
  const search = await assertDryRunChangesNothing(['research', '--dry-run'], root, [/would run `pensmith research`/], INSIDE_CLAUDE_CODE);
  assert.equal(reportLine(search.stdout, 'Model'), 'none', search.stdout);
  assert.equal(reportLine(search.stdout, 'Network'), 'OpenAlex, Crossref, DataCite, doi.org, arXiv, PubMed and Semantic Scholar', search.stdout);
  assert.ok((reportLine(search.stdout, 'Writes') ?? '').includes('.paper/research/CANDIDATES.json'), search.stdout);
  assert.ok(readsOf(search.stdout).includes('.paper/research/SCOPES.json'), search.stdout);

  // With the candidates found, the evaluator's work is next, and its action reads the file it is made from.
  await writeCandidates(root, { scope: 'tidal energy', searched: ['tidal energy'], candidates: identified([{ source: 'openalex', id: 'https://openalex.org/W1', title: 'Tidal Stream Energy', authors: ['Doe, Jane'], year: 2020, doi: '10.0000/dry-1', retracted: false, last_verified: '2026-11-25T00:00:00.000Z', citekey: 'doe2020a', raw: {} }]) });
  const evaluate = await assertDryRunChangesNothing(['research', '--dry-run'], root, [/would run `pensmith research`/, /^ {2}Model: {3}1 call \(source evaluator\)$/m]);
  assert.ok(readsOf(evaluate.stdout).includes('.paper/research/CANDIDATES.json'), evaluate.stdout);
  assert.ok(!(reportLine(evaluate.stdout, 'Writes') ?? '').includes('SCOPES.json'), 'the scopes are done');
  await assertDryRunChangesNothing(['research', '--dry-run'], root, [/`pensmith research` would be refused here/], INSIDE_CLAUDE_CODE);
  const judged = await nextAction(root, [], INSIDE_CLAUDE_CODE);
  assert.ok(judged.type === 'agent' && judged.role === 'source-evaluator', JSON.stringify(judged));
  for (const input of judged.type === 'agent' ? judged.inputs : []) assert.ok(readsOf(evaluate.stdout).includes(input), `${input} is among what the account reads: ${readsOf(evaluate.stdout).join(', ')}`);
});

test('dry run: research goes by a decision kept for the user only while it still applies to the intake, as the command does', async () => {
  const root = await researchedPaper();
  rmSync(join(root, '.paper', 'RESEARCH.md'));
  await openScopeGate(root, [{ label: 'tidal energy', queries: ['tidal energy'] }, { label: 'tidal power', queries: ['tidal power'] }]);
  // The decision is the user's to answer: no model is asked, inside Claude Code or out of it.
  const waiting = await assertDryRunChangesNothing(['research', '--dry-run'], root, [/would run `pensmith research`/], INSIDE_CLAUDE_CODE);
  assert.equal(reportLine(waiting.stdout, 'Model'), 'none', waiting.stdout);

  // The intake changes: the decision was about another paper. The command drops it and asks the topic disambiguator
  // again, so inside Claude Code it is refused and in a terminal it asks a model, and the account says the same.
  const intake = join(root, '.paper', 'INTAKE.json');
  writeFileSync(intake, JSON.stringify({ ...(JSON.parse(readFileSync(intake, 'utf8')) as object), audience: 'a changed audience' }));
  await assertDryRunChangesNothing(['research', '--dry-run'], root, [/`pensmith research` would be refused here: inside Claude Code pensmith calls no model/], INSIDE_CLAUDE_CODE);
  await assertDryRunChangesNothing(['research', '--dry-run'], root, [/^ {2}Model: {3}1 call \(topic disambiguator\) and 1 call \(source evaluator\)$/m]);
  const run = await realRun(['research'], root, INSIDE_CLAUDE_CODE);
  assert.equal(run.r.status, 2, run.r.stdout + run.r.stderr);
  assert.match(run.r.stderr, /inside Claude Code pensmith does not call a model/, run.r.stderr);
  assert.equal(existsSync(join(root, '.paper', 'gates', 'research-scope.json')), false, 'the command dropped the decision of the intake that was');
});

// ---- the outline's account: a proposal, and a table the user wrote ----

/** The line under the lead of a report: what the step does. */
const summaryOf = (stdout: string): string => stdout.split('\n')[1]?.trim() ?? '';

const ASSIGNMENT = `Write about ${PLANTED} hybrids.`;

/** A researched paper (an intake and a library, no outline) whose OUTLINE.md is a table the user wrote. */
async function tableWritten(): Promise<string> {
  const root = await researchedPaper();
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), TABLE);
  return root;
}

test('dry run: the outline author\'s account reads the files its action is made from, the assignment among them, and names no other', async () => {
  const root = await researchedPaper();
  // The assignment is the request an outline is asked for: it is kept in PROJECT.md, and the brief carries it.
  writeFileSync(join(root, '.paper', 'PROJECT.md'), renderProjectMd('Paper', ASSIGNMENT));
  const dry = await assertDryRunChangesNothing(['outline', '--dry-run'], root, [/would run `pensmith outline`/, /^ {2}Model: {3}1 call \(outline author\)/m]);
  assert.match(summaryOf(dry.stdout), /^Propose a section outline/, dry.stdout);
  const reads = readsOf(dry.stdout);
  // The action handed out after the dry run, which changed nothing.
  const action = await nextAction(root, [], {});
  assert.equal(action.type, 'agent', JSON.stringify(action));
  if (action.type !== 'agent') return;
  assert.equal(action.role, 'outline-author');
  assert.ok(readFileSync(action.brief, 'utf8').includes(ASSIGNMENT), 'the brief is made from the assignment kept in PROJECT.md');
  assert.deepEqual(reads, action.inputs, dry.stdout);
  assert.ok(reads.includes('.paper/PROJECT.md'), reads.join(', '));
  // Each of them is a file the paper has: this one has no outline, so none is named.
  for (const f of reads) assert.ok(existsSync(join(root, f)), `${f} is a file of the paper`);
  assert.ok(!reads.some((f) => f.includes('OUTLINE')), reads.join(', '));
  // Without an assignment kept there is no PROJECT.md to name.
  const bare = await researchedPaper();
  const noAssignment = await assertDryRunChangesNothing(['outline', '--dry-run'], bare, []);
  assert.deepEqual(readsOf(noAssignment.stdout), ['.paper/INTAKE.json', '.paper/LIBRARY.json'], noAssignment.stdout);
  // Asking for a new outline over one the paper has reads the one it replaces, as the action does.
  const outlined = await newPaper();
  const forced = await assertDryRunChangesNothing(['outline', '--force', '--dry-run'], outlined, [/^ {2}Writes: {2}the outline author's brief and its record/m]);
  assert.deepEqual(readsOf(forced.stdout), ['.paper/OUTLINE.json', '.paper/LIBRARY.json'], forced.stdout);
  // A table that is there is replaced by a proposal when one is asked for, so the step is the proposal's and not the table's.
  const asked = await assertDryRunChangesNothing(['outline', '--force', '--dry-run'], await tableWritten(), []);
  assert.match(summaryOf(asked.stdout), /^Propose a section outline/, asked.stdout);
  assert.deepEqual(readsOf(asked.stdout), ['.paper/OUTLINE.md', '.paper/INTAKE.json', '.paper/LIBRARY.json'], asked.stdout);
});

test('dry run: a table of sections the user wrote is taken in, not proposed: no model, no brief and no record, in a terminal and inside Claude Code', async () => {
  // In a terminal the table is taken in at once, with no model, no decision and no approval line.
  const dry = await assertDryRunChangesNothing(['outline', '--dry-run'], await tableWritten(), [/would run `pensmith outline`/]);
  assert.match(summaryOf(dry.stdout), /^Take in the table of sections in OUTLINE\.md as the paper's outline/, dry.stdout);
  assert.doesNotMatch(dry.stdout, /Propose|brief|record|gates|APPROVALS|\.paper\/work|\.paper\/actions/, dry.stdout);
  assert.deepEqual(readsOf(dry.stdout), ['.paper/OUTLINE.md', '.paper/INTAKE.json', '.paper/LIBRARY.json'], dry.stdout);
  assert.equal(reportLine(dry.stdout, 'Model'), 'none', dry.stdout);
  assert.equal(reportLine(dry.stdout, 'Network'), 'none', dry.stdout);
  assert.equal(reportLine(dry.stdout, 'Asks'), null, dry.stdout);
  const writes = reportLine(dry.stdout, 'Writes') ?? '';
  for (const f of ['.paper/OUTLINE.json', '.paper/STATE.json', '.paper/sections/<NN>-<slug>/PLAN.md']) assert.ok(writes.includes(f), `${f}\n${dry.stdout}`);
  // The real run writes those and no more.
  const real = await realRun(['outline'], await tableWritten());
  assert.equal(real.r.status, 0, real.r.stdout + real.r.stderr);
  assert.equal(real.requests, 0, 'a table is taken in with no request');
  assert.deepEqual(real.changed, ['.paper/OUTLINE.json', '.paper/STATE.json', '.paper/sections/01-intro/PLAN.md']);

  // Inside Claude Code it is kept for the user's approval: nothing is the outline until they have answered.
  for (const args of [['outline', '--dry-run'], ['--dry-run'], ['next', '--dry-run']]) {
    const inside = await assertDryRunChangesNothing(args, await tableWritten(), [/the next step is `pensmith outline`|would run `pensmith outline`/], INSIDE_CLAUDE_CODE);
    const label = `${args.join(' ')} inside Claude Code\n${inside.stdout}`;
    assert.match(summaryOf(inside.stdout), /^Keep the table of sections in OUTLINE\.md for your approval/, label);
    assert.doesNotMatch(inside.stdout, /Propose|brief|record|\.paper\/work|\.paper\/actions|in a terminal/, label);
    assert.deepEqual(readsOf(inside.stdout), ['.paper/OUTLINE.md', '.paper/INTAKE.json', '.paper/LIBRARY.json'], label);
    const there = reportLine(inside.stdout, 'Writes') ?? '';
    assert.ok(there.startsWith('.paper/gates/outline.json'), label);
    for (const f of ['.paper/APPROVALS.log', '.paper/OUTLINE.json', '.paper/STATE.json', '.paper/sections/<NN>-<slug>/PLAN.md']) assert.ok(there.includes(f), `${f}\n${label}`);
    assert.equal(reportLine(inside.stdout, 'Model'), 'none', label);
    assert.equal(reportLine(inside.stdout, 'Network'), 'none', label);
    assert.match(reportLine(inside.stdout, 'Asks') ?? '', /approve/, label);
  }
  // The real run there keeps the table in the decision's file and changes nothing else.
  const kept = await realRun(['outline'], await tableWritten(), INSIDE_CLAUDE_CODE);
  assert.equal(kept.r.status, 3, kept.r.stdout + kept.r.stderr);
  assert.equal(kept.requests, 0, 'a table is kept with no request');
  assert.deepEqual(kept.changed, ['.paper/gates/outline.json']);

  // A table edited after the outline was written is read with the outline it replaces.
  const edited = await newPaper();
  writeFileSync(join(edited, '.paper', 'OUTLINE.md'), `${readFileSync(join(edited, '.paper', 'OUTLINE.md'), 'utf8')}| 2 | extra | Extra | | 100 | |\n`);
  const editedDry = await assertDryRunChangesNothing(['outline', '--dry-run'], edited, [/would run `pensmith outline`/]);
  assert.match(summaryOf(editedDry.stdout), /^Take in the table of sections in OUTLINE\.md/, editedDry.stdout);
  assert.deepEqual(readsOf(editedDry.stdout), ['.paper/OUTLINE.md', '.paper/OUTLINE.json', '.paper/LIBRARY.json'], editedDry.stdout);
});

test('dry run: inside Claude Code a step says pensmith calls no model there, and a named step that would ask one says it is refused there', async () => {
  const root = paper({ 1: { status: 'written' } });
  const verify = await assertDryRunChangesNothing(['verify', '1', '--dry-run'], root, [/would run `pensmith verify 1`/], INSIDE_CLAUDE_CODE);
  assert.match(verify.stdout, /^ {2}Model: {3}none inside Claude Code, where pensmith calls no model \(in a terminal: claim-support and orphan-claim checks \(advisory\)\)$/m);
  assert.match(verify.stdout, /^ {2}Network: Crossref, DataCite, doi\.org, arXiv, PubMed, Open Library and OpenAlex; the agency a DOI is registered with, where doi\.org sends it on \(JaLC, mEDRA or the EU Publications Office\); open-access PDFs for quotes, found through OpenAlex$/m);
  assert.match(verify.stdout, /^ {2}Writes: {2}.*\.paper\/sections\/01-intro\/VERIFICATION\.md/m, 'verify runs there, and keeps its account');
  // write asks a model, so there it is refused before it reads or writes anything; the dry run says that, from the verb's own answer.
  for (const args of [['write', '1', '--dry-run'], ['write', '--dry-run'], ['plan', '1', '--dry-run']]) {
    const refused = await assertDryRunChangesNothing(args, root, [new RegExp(`\`pensmith ${args[0]}${args[1] === '1' ? ' 1' : ''}\` would be refused here: inside Claude Code pensmith calls no model`)], INSIDE_CLAUDE_CODE);
    assert.doesNotMatch(refused.stdout, /Writes:|DRAFT\.md|PLAN\.md/, `${args.join(' ')}: lists nothing it would write\n${refused.stdout}`);
    // In a terminal the same command keeps its account.
    const inTerminal = await assertDryRunChangesNothing(args, root, [new RegExp(`would run \`pensmith ${args[0]}`)]);
    assert.match(inTerminal.stdout, /^ {2}Writes: {2}\S/m, `${args.join(' ')} in a terminal\n${inTerminal.stdout}`);
  }
  // Proposing the outline asks a model, so there it is refused too; a proposal kept for approval and a table the user wrote are put to them with no model, so their account stays.
  const noOutline = started({ 'RESEARCH.md': '# Research\n' });
  await assertDryRunChangesNothing(['outline', '--dry-run'], noOutline, [/`pensmith outline` would be refused here: inside Claude Code pensmith calls no model/], INSIDE_CLAUDE_CODE);
  const inTerminalOutline = await assertDryRunChangesNothing(['outline', '--dry-run'], noOutline, [/would run `pensmith outline`/]);
  assert.match(inTerminalOutline.stdout, /^ {2}Writes: {2}\S/m, inTerminalOutline.stdout);
  const keptOutline = (await outlineWaiting()).root;
  await assertDryRunChangesNothing(['outline', '--dry-run'], keptOutline, [/would run `pensmith outline`/, /^ {2}Writes: {2}.*OUTLINE\.json/m], INSIDE_CLAUDE_CODE);
  await assertDryRunChangesNothing(['outline', '--force', '--dry-run'], keptOutline, [/`pensmith outline` would be refused here/], INSIDE_CLAUDE_CODE);
  const tableOnly = started({ 'RESEARCH.md': '# Research\n', 'OUTLINE.md': TABLE });
  await assertDryRunChangesNothing(['outline', '--dry-run'], tableOnly, [/would run `pensmith outline`/], INSIDE_CLAUDE_CODE);
  // A citation repair kept for the user's approval is shown or applied with no model, so its account stays.
  const kept = (await repairWaiting()).root;
  await assertDryRunChangesNothing(['plan', '1', '--revise', '--dry-run'], kept, [/would run `pensmith plan 1 --revise`/, /^ {2}Writes: {2}.*DRAFT\.md/m], INSIDE_CLAUDE_CODE);
  await assertDryRunChangesNothing(['plan', '1', '--revise', '--dry-run'], paper({ 1: { status: 'failed', record: { citations: [{ citekey: 'a2020', verdict: 'FABRICATED' }] } } }), [/`pensmith plan 1 --revise` would be refused here/], INSIDE_CLAUDE_CODE);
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

test('`status` inside Claude Code and a dry run each keep their own words for an action the stream does not hand out yet', () => {
  // `status` names the next step in a few words (actionStep), and a dry run
  // in a sentence of its own (describeNext). A cleanup once gave status the
  // dry run's words for a model's work, a retracted source's reason and a
  // conversation; each keeps its own.
  const ask = { question: `Approve the outline? ${PLANTED}`, header: 'Outline', options: [{ label: 'Approve', description: '' }, { label: 'Revise', description: '' }], multiSelect: false as const };
  const gate = { type: 'gate' as const, id: 'outline', ref: 'outline-1a2b3c4d5e6f', capture: 'hook' as const, ask, show: [], yolo: 'may_approve' as const };
  const agent = {
    type: 'agent' as const, id: 'section-drafter-02-methods-1f9c2ab4', role: 'section-drafter', agent: 'pensmith:worker' as const, section: null,
    brief: '/abs/project/.paper/work/sections/02-methods/t/BRIEF.md', output: '/abs/project/.paper/work/sections/02-methods/t/OUTPUT.json',
    inputs: ['sections/02-methods/PLAN.md'], attempt: 1, max_attempts: 2, task: 'Read the brief and write the output.',
  };
  const cases: Array<{ action: Action; status: string; dryRun: string }> = [
    { action: { ...agent, section: { n: 2, folder: '02-methods' } }, status: 'work for a model (section-drafter)', dryRun: 'work for a model (section-drafter, section 2), which the engine hands to whoever runs the loop.' },
    { action: agent, status: 'work for a model (section-drafter)', dryRun: 'work for a model (section-drafter), which the engine hands to whoever runs the loop.' },
    { action: { ...gate, type: 'ack', id: 'ack-1', yolo: 'never', kind: 'retracted', subject: { section: 3, key: 'a2020' } }, status: 'your reason for keeping a retracted source (section 3)', dryRun: 'your own reason for keeping a retracted source in section 3, which whoever runs the loop asks you for.' },
    { action: gate, status: 'a decision only you can make (outline)', dryRun: 'a decision only you can make (outline), which whoever runs the loop asks you for.' },
  ];
  for (const { action, status, dryRun } of cases) {
    assert.equal(actionStep(action), status, `${action.type}: status's words`);
    for (const tier of [1, 2] as const) {
      assert.equal(describeNext({ action, decision: null }, tier).lead, `pensmith --dry-run: nothing to run: the next step is ${dryRun}`, `${action.type}, tier ${tier}: the dry run's words`);
    }
  }
});

test('questions for the user are worded by the dry run as a decision is: no command inside Claude Code, the command that asks them in a terminal', () => {
  // The stream hands the questions out (the intake's), so the dry run names the step that asks them in a terminal and,
  // inside Claude Code, leaves the asking to whoever runs the loop and repeats no question and no path.
  const action: Action = {
    type: 'converse', id: 'intake-converse-paper-1a2b3c4d', topic: 'intake',
    questions: [{ id: 'assignment', text: `What is the assignment? ${PLANTED}`, kind: 'text' }], answers_file: '/abs/project/.paper/work/paper/t/ANSWERS.json',
  };
  assert.equal(actionStep(action), 'questions for you (intake)', 'status\'s words');
  const inside = describeNext({ action, decision: { verb: 'new', why: `there is no paper here yet ${PLANTED}` } }, 1);
  assert.equal(inside.step, null);
  assert.equal(inside.lead, 'pensmith --dry-run: nothing to run: the next step is questions for you to answer in conversation (intake), which whoever runs the loop asks you.');
  const terminal = describeNext({ action, decision: { verb: 'new', why: 'there is no paper here yet' } }, 2);
  assert.deepEqual(terminal.step, { verb: 'new', args: [] });
  assert.equal(terminal.lead, 'pensmith --dry-run: the next step is `pensmith new`, because there is no paper here yet.');
  // Asked by name, with no reason of the router's, it still names the command and a reason of its own.
  assert.equal(describeNext({ action, decision: null }, 2).lead, 'pensmith --dry-run: the next step is `pensmith new`, because questions for you are waiting (intake).');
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
  // It asks its four questions before it asks whether to go on, unless the thesis is given.
  assert.match(sketch.stdout, /^ {2}Asks: {4}4 questions \(what interests you, a view you disagree with, your audience, your claim\), then whether to proceed to intake with the thesis$/m);
  const given = await assertDryRunChangesNothing(['sketch', '--thesis', 'Tidal power is underused.', '--dry-run'], mkdtempSync(join(tmpdir(), 'pensmith-dry-run-sketch-')), []);
  assert.match(given.stdout, /^ {2}Asks: {4}whether to proceed to intake with the thesis$/m);
});

// `add` reaches different hosts for each kind of source: a DOI is looked up at
// Crossref, then DataCite and doi.org; an arXiv ID at arXiv; a page at its own
// host and wherever it redirects, then the registries of the DOI it names; a
// PDF at the registries of an identifier it prints, or a Crossref search for
// its title line; a .bib or CSL-JSON file at no one. The dry run said "Crossref
// and arXiv" for all of them. It now reads the kind of source with the code add
// uses (bin/lib/source-kind.ts), so what it names cannot drift from what runs.

/** What `add <source> --dry-run` says it asks, in a terminal or inside Claude Code, for a source of any kind. */
function addNetwork(source: string, tier: 1 | 2 = 2): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-add-'));
  return describeStep({ verb: 'add', args: { source } }, root, tier).network;
}

test('dry run: `add` of a DOI names Crossref, DataCite and doi.org, and not arXiv', () => {
  for (const tier of [1, 2] as const) {
    const network = addNetwork('10.5281/zenodo.3233118', tier);
    for (const name of ['Crossref', 'DataCite', 'doi.org']) assert.match(network, new RegExp(name.replace('.', '\\.')), `${tier}: ${network}`);
    assert.doesNotMatch(network, /arXiv/, network);
    // DataCite and doi.org are asked when Crossref does not return the work, whether it has no record or does not answer.
    assert.match(network, /if Crossref does not return the work/, network);
    assert.doesNotMatch(network, /has no record/, network);
  }
  // A DOI arXiv itself registers is answered by arXiv alone.
  const preprint = addNetwork('10.48550/arXiv.1409.3215');
  assert.match(preprint, /arXiv/);
  assert.doesNotMatch(preprint, /Crossref|DataCite/, preprint);
});

test('dry run: `add` of an arXiv ID or an arXiv link names arXiv alone', () => {
  for (const source of ['1409.3215', 'arXiv:1409.3215', 'https://arxiv.org/abs/1409.3215']) {
    const network = addNetwork(source);
    assert.match(network, /arXiv/, source);
    assert.doesNotMatch(network, /Crossref|DataCite|doi\.org|redirects/, `${source}: ${network}`);
  }
});

test('dry run: `add` of a link names the page\'s host and any host it redirects to, then the registries of the DOI the page names', () => {
  const network = addNetwork('https://zenodo.org/records/3233118');
  assert.match(network, /zenodo\.org/, network);
  assert.match(network, /any host it redirects to/, network);
  for (const name of ['Crossref', 'DataCite', 'doi\\.org']) assert.match(network, new RegExp(name), network);
  // A page may name a DOI that arXiv registers, and a link may serve a PDF that prints an arXiv ID:
  // both ask arXiv (hydrateFromPage -> hydrateDoi, fromLink -> fromPdf), so the account names it.
  assert.match(network, /arXiv/, network);
  // A PDF the link serves is read as a local PDF is, so its title line may be sent too, and when.
  assert.match(network, /a Crossref search for its title line when it prints none, or the identifier it prints does not lead to the PDF's own work/, network);
  // The host is shown as one plain word, whatever the link holds.
  assert.doesNotMatch(addNetwork('https://exam\u001b[2Jple.org/x\u202e'), /[\p{Cc}\p{Cf}]/u);
});

test('dry run: `add` of a PDF names the registries of an identifier it prints, and a Crossref search for its title line when it prints none or the one it prints does not lead to its own work', () => {
  // The file need not exist: a name ending in .pdf is read as a PDF, as add reads it.
  for (const source of ['paper.pdf', 'notes/another paper.PDF']) {
    const network = addNetwork(source);
    assert.match(network, /Crossref/, network);
    assert.match(network, /DataCite/, network);
    assert.match(network, /doi\.org/, network);
    assert.match(network, /arXiv/, network);
    assert.match(network, /Crossref search for its title line/, network);
    // hydrateFromText falls through to the title search whenever no printed identifier
    // gave a work whose title heads the PDF (not found, not reached, or another work),
    // so a PDF that prints an identifier can send its title line too.
    assert.match(network, /prints neither, or the identifier it prints does not lead to the PDF's own work: a Crossref search for its title line/, network);
  }
});

test('dry run: `add` of a .bib or CSL-JSON file asks no one, and a source add cannot use asks no one either', () => {
  for (const source of ['refs.bib', 'items.json', 'not a source at all']) assert.equal(addNetwork(source), 'none', source);
});

test('dry run: `add` reads the kind of source as add does: an existing file of any name is a PDF, and a DOI wins over a file of the same name', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-dry-run-add-kind-'));
  writeFileSync(join(root, 'scan'), '%PDF-1.4\n');
  const prev = process.cwd();
  process.chdir(root);
  try {
    assert.match(describeStep({ verb: 'add', args: { source: 'scan' } }, root, 2).network, /title line/);
    mkdirSync(join(root, '10.1000'), { recursive: true });
    writeFileSync(join(root, '10.1000', 'x'), '');
    assert.doesNotMatch(describeStep({ verb: 'add', args: { source: '10.1000/x' } }, root, 2).network, /title line/);
  } finally {
    process.chdir(prev);
  }
});

test('dry run: the CLI names what `add` of a DOI and of a link contacts, and contacts no one itself', async () => {
  const doi = await assertDryRunChangesNothing(['add', '10.5281/zenodo.3233118', '--dry-run'], mkdtempSync(join(tmpdir(), 'pensmith-dry-run-add-')), [/would run `pensmith add`/]);
  assert.match(reportLine(doi.stdout, 'Network') ?? '', /Crossref.*DataCite.*doi\.org/);
  const url = await assertDryRunChangesNothing(['add', 'https://zenodo.org/records/3233118', '--dry-run'], mkdtempSync(join(tmpdir(), 'pensmith-dry-run-add-')), []);
  assert.match(reportLine(url.stdout, 'Network') ?? '', /zenodo\.org.*any host it redirects to.*Crossref.*DataCite.*doi\.org.*arXiv/);
  const arxiv = await assertDryRunChangesNothing(['add', '1409.3215', '--dry-run'], mkdtempSync(join(tmpdir(), 'pensmith-dry-run-add-')), []);
  assert.equal(reportLine(arxiv.stdout, 'Network'), 'arXiv');
});
