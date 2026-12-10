// tests/skill-command-env.test.ts — the skill's commands are tested in the caller's environment.
//
// tests/plugin-package.test.ts runs the skill's command through a shell, as
// the Bash tool runs it: `node "<plugin>/dist/pensmith.mjs" ...`, with `node`
// found on PATH. The Bash tool gives a command the user's environment, HOME
// included, and the `node` a version manager (asdf, mise) puts on PATH is a
// shim that finds its install through HOME. So that test hands its own
// environment on. Under a throwaway HOME such a shim cannot run, and the test
// fails on a machine where the skill's command works.
//
// This runs that one test in a process of its own, with a `node` first on
// PATH that finds the real one through HOME.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const PACKAGE_TEST = fileURLToPath(new URL('./plugin-package.test.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');
// The start of that test's name; the run below fails if it no longer names exactly one test.
const SKILL_COMMAND_TEST = 'the skill\'s commands run the installed CLI once the install path is substituted';
const POSIX_ONLY = { skip: process.platform === 'win32' ? 'the stand-in node is a POSIX shell script' : false };

test('the skill-command test passes where the `node` on PATH finds its install through HOME', POSIX_ONLY, (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-node-shim-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [home, shims, tmp] = ['home', 'shims', 'tmp'].map((name) => path.join(dir, name)) as [string, string, string];
  for (const d of [home, shims, tmp]) mkdirSync(d);
  writeFileSync(path.join(home, '.node-install'), process.execPath);
  writeFileSync(
    path.join(shims, 'node'),
    [
      '#!/bin/sh',
      '[ -r "$HOME/.node-install" ] || { echo "node shim: no install under HOME ($HOME)" >&2; exit 126; }',
      'exec "$(cat "$HOME/.node-install")" "$@"',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: home,
    PATH: `${shims}${path.delimiter}${process.env['PATH'] ?? ''}`,
    // Whatever the run leaves in its temp folder goes with `dir`.
    TMPDIR: tmp,
  };
  // Set by `node --test` for the files it runs; with it the run below would not print TAP.
  delete env['NODE_TEST_CONTEXT'];
  const r = spawnSync(
    process.execPath,
    ['--import', TSX_LOADER, '--test-reporter=tap', `--test-name-pattern=${SKILL_COMMAND_TEST}`, PACKAGE_TEST],
    { cwd: repoRoot, env, encoding: 'utf8', timeout: 300_000 },
  );
  const output = `${r.stdout}${r.stderr}`;
  assert.match(r.stdout, /^# pass 1$/m, output);
  assert.match(r.stdout, /^# fail 0$/m, output);
  assert.equal(r.status, 0, output);
});
