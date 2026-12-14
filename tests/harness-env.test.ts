// tests/harness-env.test.ts — no test sees the Claude Code session it is run from.
//
// Inside Claude Code the CLI calls no model (bin/lib/host.ts), and `npm run
// check` is mostly run from Claude Code's Bash tool, where the variables that
// say so are set. Passed on, they would make every test that drafts through
// the CLI or a test generator fail there and pass in CI. So the runner
// (scripts/run-tests.mjs) removes them from what a test file sees, and the
// helper that builds a spawned CLI's environment (tests/lib/cli-env.ts)
// removes them again for a test file run without the runner. A test that
// means "inside Claude Code" sets them itself.
//
// The first case runs a copy of the runner on one fixture test file, with
// every host variable set in the parent, and reads what the fixture saw.
//
// runCli (tests/lib/export-fixture.ts) once built its own environment from a
// copy of the process's, so a file that uses it, run without the runner from
// Claude Code's Bash tool, started every CLI as inside Claude Code: its steps
// refused with exit 2 where the test expected a terminal's answer. The second
// case gives this process the variables and reads what runCli's CLI was given.
//
// A child that reports what it was given is asked about the host variables by
// name, and answers with those of them that are set. It never lists its whole
// environment: the names of a machine's variables are not a test's to write
// down, into a file or into a failure message.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HOST_ENV_VARS } from '../bin/lib/host.js';
import { withEnv } from './lib/env.js';
import { runCli } from './lib/export-fixture.js';
import { fixtureRepo, REPO, runRunner, tempDir } from './lib/runner-repo.js';

/** A module of this repository, as the import specifier a file outside it uses. */
const specifier = (rel: string): string => JSON.stringify(pathToFileURL(path.join(REPO, rel)).href);

const FIXTURE = [
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  "import { spawnSync } from 'node:child_process';",
  "import { writeFileSync } from 'node:fs';",
  `import { HOST_ENV_VARS } from ${specifier('bin/lib/host.ts')};`,
  `import { isolatedCliEnv } from ${specifier('tests/lib/cli-env.ts')};`,
  "test('sees no host variable, and neither does a process started with the CLI helper\\'s environment', () => {",
  '  const inFile = HOST_ENV_VARS.filter((k) => process.env[k] !== undefined);',
  '  // The helper is given a process that has them, as a test file run without the runner does.',
  "  for (const k of HOST_ENV_VARS) process.env[k] = '1';",
  '  // The child is asked about the host variables by name, and prints those of them it was given.',
  "  const asked = 'process.stdout.write(JSON.stringify(process.argv.slice(1).filter((k) => process.env[k] !== undefined)))';",
  "  const child = spawnSync(process.execPath, ['-e', asked, ...HOST_ENV_VARS], { env: isolatedCliEnv({}), encoding: 'utf8' });",
  '  const names = JSON.parse(child.stdout);',
  '  const inChild = HOST_ENV_VARS.filter((k) => names.includes(k));',
  "  const setByTheTest = isolatedCliEnv({ CLAUDECODE: '1' })['CLAUDECODE'];",
  '  writeFileSync(process.env.REPORT_TO, JSON.stringify({ names: HOST_ENV_VARS, inFile, inChild, setByTheTest, control: process.env.PENSMITH_HARNESS_CONTROL }));',
  '  assert.deepEqual([inFile, inChild], [[], []]);',
  '});',
  '',
].join('\n');

test('the runner and the CLI helper pass on none of the host variables', async (t) => {
  // What Claude Code sets for the commands it runs, and pensmith reads.
  for (const k of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION', 'CLAUDE_CODE_SESSION_ID']) {
    assert.ok((HOST_ENV_VARS as readonly string[]).includes(k), `${k} is a host variable`);
  }
  const report = path.join(tempDir(t, 'pensmith-harness-env-'), 'seen.json');
  const repo = fixtureRepo(t, { 'host-env.test.ts': FIXTURE });
  // The fixture imports this repository's modules, which are ES modules.
  writeFileSync(path.join(repo, 'package.json'), '{ "type": "module" }\n');
  const r = runRunner(repo, {
    ...Object.fromEntries(HOST_ENV_VARS.map((k) => [k, '1'])),
    PENSMITH_HARNESS_CONTROL: 'kept',
    REPORT_TO: report,
  });

  assert.ok(existsSync(report), `the fixture test file ran and reported:\n${r.out}`);
  const seen = JSON.parse(readFileSync(report, 'utf8')) as {
    names: string[]; inFile: string[]; inChild: string[]; setByTheTest?: string; control?: string;
  };
  assert.deepEqual(seen.names, [...HOST_ENV_VARS], 'the fixture checked every host variable');
  assert.deepEqual(seen.inFile, [], `the runner passed host variables on to a test file:\n${r.out}`);
  assert.deepEqual(seen.inChild, [], 'isolatedCliEnv passed host variables on to the process it is for');
  assert.equal(seen.setByTheTest, '1', 'a test that means "inside Claude Code" sets the variable itself');
  assert.equal(seen.control, 'kept', 'nothing else is removed from the environment');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /# pensmith tests: 1 file, 1 test: 1 passed, 0 failed/);

  // The runner is a plain script and cannot import the TypeScript list, so it
  // keeps its own: the two must name the same variables.
  const { HOST_ENV_VARS: removedByRunner } = await import(new URL('../scripts/test-env.mjs', import.meta.url).href) as { HOST_ENV_VARS: string[] };
  assert.deepEqual([...removedByRunner].sort(), [...HOST_ENV_VARS].sort(), 'the runner removes exactly the variables bin/lib/host.ts names');
});

test('runCli starts the CLI with none of the host variables, unless the test names one', async (t) => {
  const dir = tempDir(t, 'pensmith-harness-runcli-');
  // A module the CLI's process loads before anything else: of the names it is asked about (REPORT_NAMES), it writes
  // down those it was given.
  const preload = path.join(dir, 'report-env.mjs');
  writeFileSync(preload, [
    "import { writeFileSync } from 'node:fs';",
    "const asked = JSON.parse(process.env.REPORT_NAMES ?? '[]');",
    'writeFileSync(process.env.REPORT_TO, JSON.stringify(asked.filter((k) => process.env[k] !== undefined)));',
    '',
  ].join('\n'));
  const nodeOptions = [process.env['NODE_OPTIONS'], `--import ${pathToFileURL(preload).href}`].filter(Boolean).join(' ');
  let runs = 0;
  /** The host variables that the CLI runCli starts was given, when runCli is passed `extraEnv`. */
  const givenTo = (extraEnv: Record<string, string>): string[] => {
    const report = path.join(dir, `given-${(runs += 1)}.json`);
    const r = runCli(['--version'], dir, { NODE_OPTIONS: nodeOptions, REPORT_TO: report, REPORT_NAMES: JSON.stringify(HOST_ENV_VARS), ...extraEnv });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const names = JSON.parse(readFileSync(report, 'utf8')) as string[];
    return HOST_ENV_VARS.filter((k) => names.includes(k));
  };

  // This process has them all, as a test file run without the runner from Claude Code's Bash tool does.
  await withEnv(Object.fromEntries(HOST_ENV_VARS.map((k) => [k, '1'])), async () => {
    assert.deepEqual(givenTo({}), [], 'runCli passed host variables on to the CLI it started');
    assert.deepEqual(givenTo({ CLAUDECODE: '1' }), ['CLAUDECODE'], 'a test that means "inside Claude Code" names the variable itself');

    // So the CLI answers as in a terminal: its loop looks for the next step, where inside Claude Code it refuses.
    const folder = tempDir(t, 'pensmith-harness-runcli-paper-');
    const terminal = runCli(['next'], folder);
    assert.doesNotMatch(terminal.stderr, /inside Claude Code/, terminal.stdout + terminal.stderr);
    assert.match(terminal.stderr, /^pensmith next: → pensmith new\b/m, terminal.stdout + terminal.stderr);
    const inside = runCli(['next'], folder, { CLAUDECODE: '1' });
    assert.equal(inside.status, 2, inside.stdout + inside.stderr);
    assert.match(inside.stderr, /^pensmith next: inside Claude Code pensmith does not call a model/m, inside.stdout + inside.stderr);
  });
});
