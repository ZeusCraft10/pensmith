// tests/tool-presence-cwd.test.ts — checking whether Pandoc is installed never runs a program from the paper folder.
//
// `doctor`, `done` and the capability facts ask `pandoc --version` (and
// `pdflatex --version`) whether the tool is there. The check ran the bare
// name from the current folder, which is the paper's: on Windows a program
// is looked for in the current folder before PATH, and an empty or relative
// PATH entry (`.`) does the same anywhere, so a `pandoc` shipped in a shared
// paper folder ran as the user. Only the absolute folders on PATH are
// searched now.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { isPandocPresent, isPdfEnginePresent } from '../bin/lib/ecosystem-presence.js';

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-tool-cwd-${prefix}-`));
}

/**
 * A program called `name` in `dir` that answers `--version`. On POSIX it is a
 * script that also leaves `marker` behind; on Windows it is a copy of node.exe,
 * which answers `--version` too.
 */
function plant(dir: string, name: string, marker: string): void {
  if (process.platform === 'win32') {
    const target = join(dir, `${name}.exe`);
    try {
      linkSync(process.execPath, target);
    } catch {
      copyFileSync(process.execPath, target);
    }
    return;
  }
  const target = join(dir, name);
  writeFileSync(target, `#!/bin/sh\necho ran > ${JSON.stringify(marker)}\necho "${name} 3.1"\n`);
  chmodSync(target, 0o755);
}

/** `fn` run with the current folder `cwd` and PATH `pathValue`. */
function within<T>(cwd: string, pathValue: string, fn: () => T): T {
  const before = { cwd: process.cwd(), path: process.env['PATH'] };
  process.chdir(cwd);
  process.env['PATH'] = pathValue;
  try {
    return fn();
  } finally {
    process.chdir(before.cwd);
    if (before.path === undefined) delete process.env['PATH'];
    else process.env['PATH'] = before.path;
  }
}

test('a pandoc or pdflatex in the paper folder is never run, whatever PATH holds', () => {
  const paper = tmp('paper');
  const marker = join(tmp('marker'), 'ran');
  plant(paper, 'pandoc', marker);
  plant(paper, 'pdflatex', marker);
  const nothing = tmp('empty-bin');
  // `.`, an empty entry and a relative one all name the current folder.
  for (const pathValue of [nothing, `.${delimiter}${nothing}`, `${delimiter}${nothing}`, `${nothing}${delimiter}`, `./${delimiter}${nothing}`]) {
    within(paper, pathValue, () => {
      assert.equal(isPandocPresent(), false, `PATH=${pathValue}: the paper folder's pandoc answered`);
      assert.equal(isPdfEnginePresent(), false, `PATH=${pathValue}: the paper folder's pdflatex answered`);
    });
    assert.equal(existsSync(marker), false, `PATH=${pathValue}: a program in the paper folder ran`);
  }
});

test('a pandoc and pdflatex in an absolute PATH folder are still found', () => {
  const paper = tmp('paper');
  const bin = tmp('bin');
  const marker = join(tmp('marker'), 'ran');
  plant(bin, 'pandoc', marker);
  plant(bin, 'pdflatex', marker);
  within(paper, `${tmp('empty-bin')}${delimiter}${bin}`, () => {
    assert.equal(isPandocPresent(), true);
    assert.equal(isPdfEnginePresent(), true);
  });
});
