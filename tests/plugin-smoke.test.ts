// tests/plugin-smoke.test.ts — the plugin smoke's check for files in bin/, run for real.
//
// claude.ai and Cowork do not install a plugin with files in its bin/ folder.
// scripts/plugin-smoke.mjs checks the tree a release publishes for one in two
// ways: it lists the tree's files itself, and it reads what
// `claude plugin validate` printed. What the validator prints depends on the
// installed CLI: Claude Code 2.1.331 lists a bin/ folder only in that letter
// case and does not say claude.ai refuses it; from 2.1.336, which CI pins, it
// says so for Bin/ and BIN/ as well. The smoke's own listing is the half that
// does not depend on it.
//
// The smoke needs the Claude Code CLI, which the tests do not have. Up to the
// install it only runs `claude plugin validate`, so these cases run the real
// script with a stand-in `claude` first on PATH: it validates anything, lists
// nothing, and installs nothing, which stops the smoke at its next step.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtPluginFile } from './lib/built-plugin.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const SMOKE = path.join(repoRoot, 'scripts', 'plugin-smoke.mjs');
const POSIX_ONLY = { skip: process.platform === 'win32' ? 'the stand-in claude is a POSIX shell script' : false };

/**
 * Run the smoke with the stand-in `claude`. `validating` is shell the
 * stand-in runs when it is asked to validate the release tree, with the
 * tree's directory in `$3`.
 */
function runSmoke(t: TestContext, validating = ':'): { status: number | null; stdout: string; stderr: string } {
  builtPluginFile(path.join(repoRoot, 'plugin'), 'dist/pensmith.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-smoke-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  // The smoke leaves its sandbox behind when a check fails; keep it in `dir`.
  const tmp = path.join(dir, 'tmp');
  mkdirSync(bin);
  mkdirSync(tmp);
  writeFileSync(
    path.join(bin, 'claude'),
    [
      '#!/bin/sh',
      '[ "$1 $2" = "plugin validate" ] || { echo "stand-in claude: only plugin validate is supported" >&2; exit 1; }',
      // The smoke writes the release tree out as its throwaway marketplace's plugin/.
      `case "$3" in */marketplace/plugin) ${validating} ;; esac`,
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
  const r = spawnSync(process.execPath, [SMOKE], { cwd: repoRoot, env, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('the smoke checks the release tree for bin/ files, and this build has none', POSIX_ONLY, (t) => {
  const r = runSmoke(t);
  assert.match(r.stdout, /^ok {3}no bin entries in the release tree$/m, r.stdout + r.stderr);
  // The stand-in installs nothing, so the smoke stops at its next step.
  assert.match(r.stderr, /^FAIL claude plugin marketplace add /m, r.stdout + r.stderr);
  assert.equal(r.status, 1);
});

test('the smoke fails on a file in the release tree\'s bin/ that the validator does not list', POSIX_ONLY, (t) => {
  // payloadTree() refuses a payload file in a top-level bin/, in any letter
  // case, so no build puts one in the tree. The stand-in adds the file to the
  // written-out tree itself and lists nothing, as a Claude Code older than
  // the pinned one lists nothing for Bin/: the smoke's own look at the tree
  // is what must find it.
  const r = runSmoke(t, 'mkdir "$3/Bin" && : > "$3/Bin/tool"');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^FAIL no bin entries in the release tree\nBin\/tool$/m, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok {3}the plugin directory would not refuse the release tree$/m, 'the smoke must get as far as the bin check');
  assert.doesNotMatch(r.stdout + r.stderr, /marketplace add/, 'the smoke must stop at the bin check');
});
