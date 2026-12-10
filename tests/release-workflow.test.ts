// tests/release-workflow.test.ts
//
// A tag push publishes the plugin users install: the built plugin/ payload on
// the release branch. The workflow must refuse a tag that does not match the
// versions or whose commit is not on main, and before it publishes it must
// pass the full check, the Export workflow's tests with Pandoc and TeX
// required (the main check skips them where a tool is missing, and they are
// what guards the trace-free export) and the plugin smoke with the Claude
// Code CLI that ci.yml pins. It never rewrites the branch. The publish logic
// itself is scripts/release.mjs, which tests/release.test.ts drives.
//
// GitHub Actions cannot run here, so the workflows are read as YAML.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

interface Step { name?: string; run?: string; uses?: string; with?: Record<string, unknown>; env?: Record<string, string> }
interface Job { 'runs-on'?: string; permissions?: Record<string, string>; steps: Step[] }
interface Workflow {
  on: { push?: { tags?: string[]; branches?: string[] } } & Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: unknown;
  jobs: Record<string, Job>;
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const read = (rel: string): string => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
const wf = parseYaml(read('.github/workflows/release.yml')) as Workflow;
const jobs = Object.values(wf.jobs);
const steps = jobs.flatMap((j) => j.steps);
const runs = steps.map((s) => s.run ?? '').join('\n');
const at = (re: RegExp): number => steps.findIndex((s) => re.test(s.run ?? ''));
const PUBLISH = /node scripts\/release\.mjs publish "\$GITHUB_REF_NAME"/;

// The Export workflow, which this file never copies from: its job, the step
// that installs Pandoc and TeX, and the step that runs its test files with
// the tools required.
const REQUIRE_TOOLS = 'PENSMITH_REQUIRE_EXPORT_TOOLS';
const exportJob = Object.values((parseYaml(read('.github/workflows/export.yml')) as Workflow).jobs)[0]!;
const exportInstall = exportJob.steps.find((s) => /apt-get install[^\n]*\bpandoc=/.test(s.run ?? ''));
const exportTests = exportJob.steps.find((s) => s.env?.[REQUIRE_TOOLS] === '1');
/** The test files a `run` names, in order. */
const testFiles = (run: string): string[] => run.match(/tests\/[\w./-]+\.test\.ts/g) ?? [];
const exportFiles = testFiles(exportTests?.run ?? '');

test('the release workflow runs only for v* tags, with write access to contents and nothing else', () => {
  assert.deepEqual(Object.keys(wf.on), ['push']);
  assert.deepEqual(wf.on.push, { tags: ['v*'] });
  assert.deepEqual(wf.permissions, { contents: 'write' });
  for (const j of jobs) assert.equal(j.permissions, undefined, 'no job widens the workflow permissions');
  assert.ok(wf.concurrency, 'two tag pushes must not publish at the same time');
});

test('it refuses a mismatched tag, then runs the full check, the export tests and the plugin smoke before it publishes', () => {
  const order = [
    at(/node scripts\/release\.mjs check "\$GITHUB_REF_NAME"/),
    at(/^npm ci\s*$/),
    at(/npm run check\b/),
    at(/node scripts\/export-lane\.mjs/),
    at(/npm install -g @anthropic-ai\/claude-code@/),
    at(/node scripts\/plugin-smoke\.mjs/),
    at(PUBLISH),
  ];
  assert.ok(order.every((i) => i >= 0), `every step must be present: ${order.join(', ')}`);
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'tag check, npm ci, check, export tests, CLI install, smoke, then publish');
});

test('publishing is the last thing it does but for announcing the release', () => {
  const after = steps.slice(at(PUBLISH) + 1);
  assert.deepEqual(after.map((s) => s.name), ['GitHub Release for the tag'], 'nothing that could fail a release runs after the branch is pushed');
  assert.match(after[0]!.run ?? '', /gh release create "\$GITHUB_REF_NAME"/);
});

test('it installs the Pandoc and TeX the Export workflow pins, on the same runner image, before anything is tested', () => {
  assert.ok(exportInstall?.run, 'export.yml installs a pinned Pandoc');
  const install = steps.findIndex((s) => s.run === exportInstall.run);
  assert.ok(install >= 0, `release.yml must install Pandoc and TeX exactly as export.yml does:\n${exportInstall.run}`);
  assert.ok(install < at(/npm run check\b/), 'the tools are installed before the full check');
  // The apt package version exists on that image only, and the math-command
  // list the export allows was generated from that Pandoc.
  for (const j of jobs) assert.equal(j['runs-on'], exportJob['runs-on'], 'the same runner image as export.yml');
});

test('it runs every test file the Export workflow runs, with Pandoc and TeX required', () => {
  assert.ok(exportFiles.length >= 10, `export.yml lists its test files: ${exportFiles.join(', ')}`);
  for (const f of exportFiles) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), `${f} exists`);

  // The release step runs scripts/export-lane.mjs with the tools required...
  const step = steps[at(/node scripts\/export-lane\.mjs/)];
  assert.ok(step, 'release.yml runs scripts/export-lane.mjs');
  assert.equal(step.env?.[REQUIRE_TOOLS], '1', 'a missing tool fails the release instead of skipping');
  assert.match(step.run ?? '', /^node scripts\/export-lane\.mjs\s*$/, 'with no arguments: the whole list');

  // ...and that script runs exactly the files export.yml lists, read from export.yml.
  const listed = spawnSync(process.execPath, ['scripts/export-lane.mjs', '--list'], { cwd: repoRoot, encoding: 'utf8' });
  assert.equal(listed.status, 0, listed.stderr);
  assert.deepEqual(listed.stdout.trim().split('\n'), exportFiles);
});

test('the export-lane script fails when it finds no list to run, and sets the flag itself', async () => {
  // A plain script with no type declarations, so it is imported by URL.
  const { exportLaneFiles, EXPORT_LANE_ENV } = await import(new URL('../scripts/export-lane.mjs', import.meta.url).href) as {
    exportLaneFiles: (workflowYaml: string) => string[]; EXPORT_LANE_ENV: Record<string, string>;
  };
  assert.deepEqual(exportLaneFiles(read('.github/workflows/export.yml')), exportFiles);
  assert.deepEqual(EXPORT_LANE_ENV, { [REQUIRE_TOOLS]: '1' }, 'the script requires the tools whoever runs it');
  const workflow = (step: string): string => `name: Export\non: push\njobs:\n  export:\n    runs-on: ubuntu-24.04\n    steps:\n${step}`;
  const cases: Array<[string, string]> = [
    ['no step requires the tools', workflow('      - run: node scripts/run-tests.mjs tests/exporter.test.ts\n')],
    ['the step names no test file', workflow(`      - env:\n          ${REQUIRE_TOOLS}: '1'\n        run: node scripts/run-tests.mjs\n`)],
    ['a listed file does not exist', workflow(`      - env:\n          ${REQUIRE_TOOLS}: '1'\n        run: node scripts/run-tests.mjs tests/no-such-file.test.ts\n`)],
    ['two steps require the tools', workflow(`      - env:\n          ${REQUIRE_TOOLS}: '1'\n        run: node scripts/run-tests.mjs tests/exporter.test.ts\n`.repeat(2))],
    ['not a workflow', 'just text\n'],
  ];
  for (const [what, yaml] of cases) assert.throws(() => exportLaneFiles(yaml), /export\.yml/, what);
});

test('its header does not claim more than it runs', () => {
  // The coverage floor and the OS and Node matrix run in ci.yml only, so the
  // release cannot say it runs all of CI's gates.
  const header = read('.github/workflows/release.yml').split(/^name:/m)[0]!;
  assert.doesNotMatch(header, /every gate/i);
  assert.match(header, /coverage floor run in ci\.yml/);
});

test('it installs the same Claude Code CLI version that ci.yml pins', () => {
  const pin = (yml: string): string | undefined => /npm install -g @anthropic-ai\/claude-code@(\d+\.\d+\.\d+)(\s|$)/.exec(yml)?.[1];
  const ciPin = pin(read('.github/workflows/ci.yml'));
  assert.ok(ciPin, 'ci.yml pins an exact Claude Code version');
  assert.equal(pin(runs), ciPin);
});

test('it never force-pushes or rewrites the release branch', () => {
  assert.ok(!/--force|push\s+-f\b|\+refs\/|push[^\n]*\s\+/.test(runs), 'the release branch keeps its history');
  const script = read('scripts/release.mjs');
  const pushes = script.split('\n').filter((l) => /'push'/.test(l));
  assert.equal(pushes.length, 1, 'release.mjs pushes in one place');
  assert.ok(!/force|\+/.test(pushes[0]!.replace(/\$\{[^}]*\}/g, '')), `that push is a plain fast-forward: ${pushes[0]}`);
});
