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
// The case runs a copy of the runner on one fixture test file, with every
// host variable set in the parent, and reads what the fixture saw.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { HOST_ENV_VARS } from '../bin/lib/host.js';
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
  "  const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(JSON.stringify(Object.keys(process.env)))'], { env: isolatedCliEnv({}), encoding: 'utf8' });",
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
