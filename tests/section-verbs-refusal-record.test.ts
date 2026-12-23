// tests/section-verbs-refusal-record.test.ts — what plan, write and verify return when they refuse
// the words they were typed with.
//
// Each command prints one line and exits 2, and returns a record that names what it refused:
// a number that is not a section number or a --max-parallel that is not a whole number is
// 'invalid-input', `plan --research` is 'research-unavailable', and a section or a --slug the
// outline does not have is 'not-in-outline'. The commands now share one function for what they
// refuse (argumentChecks, which a dry run reports too), and the record has to go on saying which
// of the three it was.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planCommand } from '../bin/cli/plan.js';
import { verifyCommand } from '../bin/cli/verify.js';
import { writeCommand } from '../bin/cli/write.js';
import { HOST_ENV_VARS } from '../bin/lib/host.js';

type Run = (ctx: { args: Record<string, unknown> }) => Promise<Record<string, unknown> | undefined>;

/** A paper whose outline names two sections. */
function seedPaper(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-refusal-record-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(
    join(root, '.paper', 'OUTLINE.md'),
    ['# Tides', '', '| # | slug | title | depends_on | word target | assigned_sources |', '| --- | --- | --- | --- | --- | --- |',
      '| 1 | intro | Intro | | 300 | |', '| 2 | methods | Methods | intro | 300 | |', ''].join('\n'),
  );
  return root;
}

/** What `run` returned for `args` in a paper, and the exit code it set. */
async function refused(run: Run, args: Record<string, unknown>): Promise<{ result: Record<string, unknown>; exitCode: number }> {
  const root = seedPaper();
  const saved = new Map<string, string | undefined>();
  for (const k of [...HOST_ENV_VARS, 'PENSMITH_NO_LLM']) saved.set(k, process.env[k]);
  for (const k of HOST_ENV_VARS) delete process.env[k];
  process.env['PENSMITH_NO_LLM'] = '1';
  const cwd = process.cwd();
  const exitCode = process.exitCode;
  const stderrWrite = process.stderr.write;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  process.chdir(root);
  process.exitCode = 0;
  try {
    const result = (await run({ args })) ?? {};
    return { result, exitCode: Number(process.exitCode ?? 0) };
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

// [what is typed, the key the command's record names it under, the word it names it with]
const CASES: ReadonlyArray<readonly [string, Run, Record<string, unknown>, 'mode' | 'status', string]> = [
  ['plan abc', planCommand.run as Run, { n: 'abc' }, 'mode', 'invalid-input'],
  ['plan 1 --research x', planCommand.run as Run, { n: '1', research: 'x' }, 'mode', 'research-unavailable'],
  ['plan abc --research x', planCommand.run as Run, { n: 'abc', research: 'x' }, 'mode', 'invalid-input'],
  ['plan 9', planCommand.run as Run, { n: '9' }, 'mode', 'not-in-outline'],
  ['plan 2 --slug x!!', planCommand.run as Run, { n: '2', slug: 'x!!' }, 'mode', 'not-in-outline'],
  ['plan 2 --slug intro', planCommand.run as Run, { n: '2', slug: 'intro' }, 'mode', 'not-in-outline'],
  ['write abc', writeCommand.run as Run, { n: 'abc' }, 'mode', 'invalid-input'],
  ['write 1 --max-parallel 0', writeCommand.run as Run, { n: '1', 'max-parallel': '0' }, 'mode', 'invalid-input'],
  ['write --max-parallel 1e2', writeCommand.run as Run, { 'max-parallel': '1e2' }, 'mode', 'invalid-input'],
  ['write abc --max-parallel 0', writeCommand.run as Run, { n: 'abc', 'max-parallel': '0' }, 'mode', 'invalid-input'],
  ['write 9', writeCommand.run as Run, { n: '9' }, 'mode', 'not-in-outline'],
  ['write 1 --slug body', writeCommand.run as Run, { n: '1', slug: 'body' }, 'mode', 'not-in-outline'],
  ['verify abc', verifyCommand.run as Run, { n: 'abc' }, 'status', 'invalid-input'],
  ['verify 9', verifyCommand.run as Run, { n: '9' }, 'status', 'not-in-outline'],
  ['verify 1 --slug x!!', verifyCommand.run as Run, { n: '1', slug: 'x!!' }, 'status', 'not-in-outline'],
];

for (const [typed, run, args, key, word] of CASES) {
  test(`\`${typed}\` is refused with exit 2 and its record says ${word}`, async () => {
    const { result, exitCode } = await refused(run, args);
    assert.equal(exitCode, 2, JSON.stringify(result));
    assert.equal(result['ok'], false);
    assert.equal(result[key], word, JSON.stringify(result));
  });
}
