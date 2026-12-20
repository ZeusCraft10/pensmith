// tests/paper-wrong-kind.test.ts — a file where a folder belongs, and a folder where a file belongs.
//
// A paper folder someone shares can hold a plain file (or a pipe) at `.paper/work`,
// `.paper/actions` or `.paper/gates`, where pensmith keeps a folder, and a folder
// at a section's DRAFT.md. The write of an action's brief walked the path with
// lstat, which answers a path below a file with ENOTDIR, and that error reached
// the person as a stack trace with exit 1. A DRAFT.md that is a folder read as
// "no draft", so a draft was asked of a model that could then not be saved.
// Both are refused now in one line with exit 2, naming the entry, before any
// model is asked and before anything is written.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile, PaperLinkError } from '../bin/lib/atomic-write.js';
import { describeFailure } from '../bin/lib/failure.js';
import { INSIDE_CLAUDE_CODE, scriptedCli } from './lib/cli-env.js';
import { runCli, type CliRun } from './lib/export-fixture.js';
import { makePipe, POSIX } from './lib/named-pipe.js';
import { newPaper, sectionDir } from './lib/planned-paper.js';

const TRAP = fileURLToPath(new URL('./lib/trap-generator.ts', import.meta.url));
const LIMIT_MS = 15_000;

const run = (args: string[], root: string, env: Record<string, string> = {}): CliRun => runCli(args, root, env, { timeoutMs: LIMIT_MS });

/** A refusal in plain words: exit 2, the entry named, one line on stderr, nothing on stdout, no stack trace. */
function assertRefusedAt(r: CliRun, entry: string): void {
  const out = r.stdout + r.stderr;
  assert.equal(r.signal, null, `the run ended by itself; it printed:\n${out}`);
  assert.equal(r.status, 2, out);
  assert.equal(r.stdout, '', out);
  assert.ok(r.stderr.includes(entry), `the refusal names ${entry}:\n${r.stderr}`);
  assert.equal(r.stderr.trimEnd().split('\n').length, 1, `one line:\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /\n\s+at |ENOTDIR|EISDIR/, `a refusal, not a stack trace:\n${r.stderr}`);
}

// ---- a file where a folder belongs ----

for (const name of ['work', 'actions']) {
  test(`a plain file at .paper/${name}: next --json is refused by name, and nothing is issued`, async () => {
    const root = await newPaper();
    writeFileSync(join(root, '.paper', name), 'not a folder\n');
    const r = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
    assertRefusedAt(r, join('.paper', name));
    assert.match(r.stderr, /is a file|not a folder/, r.stderr);
  });
}

test('a named pipe at .paper/work is refused by name too, and the run ends by itself', POSIX, async () => {
  const root = await newPaper();
  makePipe(join(root, '.paper', 'work'));
  assertRefusedAt(run(['next', '--json'], root, INSIDE_CLAUDE_CODE), join('.paper', 'work'));
});

test('every write under .paper/ says which entry on its way is not a folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-wrong-kind-'));
  mkdirSync(join(root, '.paper'));
  for (const name of ['work', 'actions', 'gates']) writeFileSync(join(root, '.paper', name), 'a file\n');
  for (const [name, below] of [['work', 'sections/01-x/abc/BRIEF.md'], ['actions', 'sections/01-x/id.json'], ['gates', 'outline.json']] as const) {
    const target = join(root, '.paper', name, ...below.split('/'));
    await assert.rejects(atomicWriteFile(target, 'x'), (e: unknown) => {
      assert.ok(e instanceof PaperLinkError, `a refusal of the same kind as a link: ${String(e)}`);
      assert.equal(e.exitCode, 2);
      assert.ok(e.message.includes(join(root, '.paper', name)), `names the entry that is not a folder: ${e.message}`);
      assert.doesNotMatch(e.message, /symbolic link/, 'it is not a link');
      assert.equal(describeFailure(e)?.exitCode, 2);
      return true;
    }, name);
  }
  // A path that is not there yet is still just a path to make.
  rmSync(join(root, '.paper', 'work'));
  await atomicWriteFile(join(root, '.paper', 'work', 'sections', 'a.md'), 'x');
  assert.ok(existsSync(join(root, '.paper', 'work', 'sections', 'a.md')));
});

// ---- a folder where a file belongs ----

test('a folder at a section DRAFT.md: next --json is refused by name, and nothing is issued', async () => {
  const root = await newPaper();
  mkdirSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md'));
  const r = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  assertRefusedAt(r, 'DRAFT.md');
  assert.match(r.stderr, /folder/, r.stderr);
  assert.ok(!existsSync(join(root, '.paper', 'work')) && !existsSync(join(root, '.paper', 'actions')), 'nothing was issued');
});

for (const args of [['write', '1'], ['write', '1', '--force'], ['write']]) {
  test(`pensmith ${args.join(' ')} with a folder at the section's DRAFT.md is refused before a model is asked`, async () => {
    const root = await newPaper();
    mkdirSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md'));
    const asked = join(mkdtempSync(join(tmpdir(), 'pensmith-wrong-kind-trap-')), 'asked.log');
    const r = scriptedCli(TRAP, { PENSMITH_TRAP_LOG: asked, PENSMITH_DRY_RUN: undefined })(root, args);
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.ok(r.stderr.includes('DRAFT.md'), r.stderr);
    assert.match(r.stderr, /folder/, r.stderr);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'a refusal, not a stack trace');
    assert.equal(existsSync(asked), false, 'the model was never asked');
    assert.ok(!existsSync(join(root, '.paper', 'work')) && !existsSync(join(root, '.paper', 'actions')), 'nothing was issued');
  });
}

test('a section with no DRAFT.md, or an empty one, is drafted as before', async () => {
  const root = await newPaper();
  const first = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  assert.equal(first.status, 0, first.stdout + first.stderr);
  assert.equal((JSON.parse(first.stdout) as { action: { type: string } }).action.type, 'agent');
  writeFileSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md'), '');
  const second = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  assert.equal(second.status, 0, second.stdout + second.stderr);
});
