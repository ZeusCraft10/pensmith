// tests/section-verbs-outline-once.test.ts — plan, write and verify work from the one list of
// sections they checked their words against.
//
// A section verb checks its words (the number, a --slug) against the outline and then works on
// the section the outline names. An outline changed between two reads, by a `pensmith outline`
// run or a hand edit that is then checked, once let a command pass its check against one list
// and then find no such section in the next: it returned without a word and exited 0, where
// the same command on the same paper read once refuses with a line and exits 2. Here the
// outline is taken away right after it is first opened, and each command must end as it does
// when nothing changes.

import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { planCommand } from '../bin/cli/plan.js';
import { verifyCommand } from '../bin/cli/verify.js';
import { writeCommand } from '../bin/cli/write.js';
import { HOST_ENV_VARS } from '../bin/lib/host.js';

type Run = (ctx: { args: Record<string, unknown> }) => Promise<Record<string, unknown> | undefined>;

const COMMANDS: ReadonlyArray<readonly [string, Run, Record<string, unknown>]> = [
  ['plan', planCommand.run as Run, { n: '2', yolo: false }],
  ['verify', verifyCommand.run as Run, { n: '2', yolo: false }],
  ['write', writeCommand.run as Run, { n: '2', yolo: false }],
];

/** A paper whose outline names two sections, with nothing drafted yet. */
function seedPaper(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-outline-once-'));
  mkdirSync(join(root, '.paper', 'sections', '02-methods'), { recursive: true });
  writeFileSync(
    join(root, '.paper', 'OUTLINE.md'),
    ['# Tides', '', '| # | slug | title | depends_on | word target | assigned_sources |', '| --- | --- | --- | --- | --- | --- |',
      '| 1 | intro | Intro | | 300 | |', '| 2 | methods | Methods | intro | 300 | |', ''].join('\n'),
  );
  return root;
}

const restore: Array<() => void> = [];
afterEach(() => {
  for (const undo of restore.splice(0).reverse()) undo();
  syncBuiltinESMExports();
});

/**
 * Take the outline away right after the first time the process opens OUTLINE.md: the read that
 * opened it still gets its text, and every later read finds no outline.
 */
function removeOutlineAfterFirstOpen(root: string): { opened: () => number } {
  const outlineFiles = [join(root, '.paper', 'OUTLINE.md'), join(root, '.paper', 'OUTLINE.json')];
  const real = fs.openSync;
  let opened = 0;
  fs.openSync = ((file: unknown, ...rest: unknown[]) => {
    const fd = (real as (...a: unknown[]) => number)(file, ...rest);
    if (typeof file === 'string' && resolve(file) === outlineFiles[0]) {
      opened += 1;
      if (opened === 1) for (const f of outlineFiles) if (existsSync(f)) fs.unlinkSync(f);
    }
    return fd;
  }) as typeof fs.openSync;
  syncBuiltinESMExports();
  restore.push(() => { fs.openSync = real; });
  return { opened: () => opened };
}

/** What a command did: its returned record, exit code and stderr, with the paper's folder named `<root>`. */
async function ranIn(root: string, run: Run, args: Record<string, unknown>): Promise<{ result: string; exitCode: number; stderr: string }> {
  const saved = new Map<string, string | undefined>();
  for (const k of [...HOST_ENV_VARS, 'PENSMITH_NO_LLM']) saved.set(k, process.env[k]);
  for (const k of HOST_ENV_VARS) delete process.env[k];
  process.env['PENSMITH_NO_LLM'] = '1';
  const cwd = process.cwd();
  const exitCode = process.exitCode;
  const stderrWrite = process.stderr.write;
  let stderr = '';
  process.stderr.write = ((chunk: string | Uint8Array): boolean => { stderr += String(chunk); return true; }) as typeof process.stderr.write;
  process.chdir(root);
  process.exitCode = 0;
  try {
    const result = (await run({ args })) ?? {};
    return {
      result: JSON.stringify(result).replaceAll(root, '<root>'),
      exitCode: Number(process.exitCode ?? 0),
      stderr: stderr.replaceAll(root, '<root>'),
    };
  } finally {
    process.stderr.write = stderrWrite;
    process.chdir(cwd);
    process.exitCode = exitCode;
    for (const [k, v] of saved) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

for (const [verb, run, args] of COMMANDS) {
  test(`\`${verb} 2\` ends as it does on an unchanged paper when the outline is taken away after it is read`, async () => {
    const unchanged = await ranIn(seedPaper(), run, args);
    // The control must itself be an answer: a result, or a refusal with its line. Silence with exit 0 is not one.
    assert.ok(unchanged.exitCode !== 0 || unchanged.stderr !== '' || unchanged.result !== '{}', `the control says something: ${JSON.stringify(unchanged)}`);
    assert.doesNotMatch(unchanged.result, /not-in-outline/);

    const root = seedPaper();
    const outline = removeOutlineAfterFirstOpen(root);
    const changed = await ranIn(root, run, args);
    assert.ok(outline.opened() >= 1, 'the command read the outline');
    assert.equal(existsSync(join(root, '.paper', 'OUTLINE.md')), false, 'precondition: the outline was taken away during the run');
    assert.doesNotMatch(changed.result, /not-in-outline/, 'the command does not return with no word for a section it checked');
    assert.deepEqual(changed, unchanged, `${verb} reads one list, so the outline changing after it is read changes nothing`);
  });
}
