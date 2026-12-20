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
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFile, PaperLinkError } from '../bin/lib/atomic-write.js';
import { describeFailure } from '../bin/lib/failure.js';
import { sectionDraftIsAuthors } from '../bin/lib/router.js';
import { INSIDE_CLAUDE_CODE, scriptedCli, type CliStreams } from './lib/cli-env.js';
import { runCli, type CliRun } from './lib/export-fixture.js';
import { makePipe, POSIX } from './lib/named-pipe.js';
import { OUTLINE_HEAD } from './lib/paper-stages.js';
import { newPaper, researchedPaper, sectionDir } from './lib/planned-paper.js';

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

/** The refusal of a write below an entry that is not a folder: of the kind a link is refused as, exit 2, and naming `entry`. */
const rejectsAsNotAFolder = (entry: string) => (e: unknown): boolean => {
  assert.ok(e instanceof PaperLinkError, `a refusal of the same kind as a link: ${String(e)}`);
  assert.equal(e.exitCode, 2);
  assert.ok(e.message.includes(entry), `names the entry that is not a folder: ${e.message}`);
  assert.doesNotMatch(e.message, /symbolic link/, 'it is not a link');
  assert.equal(describeFailure(e)?.exitCode, 2);
  return true;
};

/** `pensmith <args>` in a terminal, with a model that records every ask: refused by name (exit 2, no stack trace), and the model never asked. */
function assertRefusedBeforeAModel(root: string, args: string[], entry: string): CliStreams {
  const asked = join(mkdtempSync(join(tmpdir(), 'pensmith-wrong-kind-trap-')), 'asked.log');
  const r = scriptedCli(TRAP, { PENSMITH_TRAP_LOG: asked, PENSMITH_DRY_RUN: undefined })(root, args);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.ok(r.stderr.includes(entry), r.stderr);
  assert.doesNotMatch(r.stderr, /\n\s+at |ENOTDIR|EISDIR/, 'a refusal, not a stack trace');
  assert.equal(existsSync(asked), false, 'the model was never asked');
  return r;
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
    await assert.rejects(atomicWriteFile(target, 'x'), rejectsAsNotAFolder(join(root, '.paper', name)), name);
  }
  // A path that is not there yet is still just a path to make.
  rmSync(join(root, '.paper', 'work'));
  await atomicWriteFile(join(root, '.paper', 'work', 'sections', 'a.md'), 'x');
  assert.ok(existsSync(join(root, '.paper', 'work', 'sections', 'a.md')));
});

/**
 * `run` with node:fs/promises' lstat answering "not there" for a path below a
 * plain file, as Windows does, where POSIX answers ENOTDIR. The refusal must
 * not rest on the errno of the system it runs on.
 */
async function onASystemThatSaysNotThere<T>(run: () => Promise<T>): Promise<T> {
  const { lstat } = fs.promises;
  Object.assign(fs.promises, {
    lstat: async (file: fs.PathLike) => {
      try {
        return await lstat(file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOTDIR') throw e;
        throw Object.assign(new Error(`ENOENT: no such file or directory, lstat '${String(file)}'`), { code: 'ENOENT' });
      }
    },
  });
  syncBuiltinESMExports();
  try {
    return await run();
  } finally {
    Object.assign(fs.promises, { lstat });
    syncBuiltinESMExports();
  }
}

test('pensmith write 1 in a terminal with a plain file at .paper/work is refused by name before a model is asked', async () => {
  const root = await newPaper();
  writeFileSync(join(root, '.paper', 'work'), 'not a folder\n');
  const r = assertRefusedBeforeAModel(root, ['write', '1'], join('.paper', 'work'));
  assert.match(r.stderr, /not a folder/, r.stderr);
  assert.ok(!existsSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md')), 'nothing was drafted');
});

test('a decision kept for the user below a plain file at .paper/gates is refused by name, and the table it was about is left as it was', async () => {
  const root = await researchedPaper();
  const table = `# My Paper\n\nMy thesis.\n\n${OUTLINE_HEAD}| 1 | arrays | Array Computing | | 300 | numpy-braced |\n`;
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), table);
  writeFileSync(join(root, '.paper', 'gates'), 'not a folder\n');
  const r = run(['outline'], root, INSIDE_CLAUDE_CODE);
  assertRefusedAt(r, join('.paper', 'gates'));
  assert.match(r.stderr, /not a folder/, r.stderr);
  assert.equal(readFileSync(join(root, '.paper', 'OUTLINE.md'), 'utf8'), table);
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')), 'the table was not taken in');
});

test('a system that answers "not there" below a file is refused by name too, for work, actions and gates and for a file deeper on the way', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-wrong-kind-win-'));
  mkdirSync(join(root, '.paper', 'work'), { recursive: true });
  writeFileSync(join(root, '.paper', 'work', 'sections'), 'a file\n');
  for (const name of ['actions', 'gates']) writeFileSync(join(root, '.paper', name), 'a file\n');
  for (const [notFolder, target] of [
    [join('.paper', 'actions'), join('.paper', 'actions', 'sections', '01-x', 'id.json')],
    [join('.paper', 'gates'), join('.paper', 'gates', 'outline.json')],
    [join('.paper', 'work', 'sections'), join('.paper', 'work', 'sections', '01-x', 'abc', 'BRIEF.md')],
  ] as const) {
    await onASystemThatSaysNotThere(() => assert.rejects(atomicWriteFile(join(root, target), 'x'), rejectsAsNotAFolder(join(root, notFolder)), target));
    assert.ok(!existsSync(join(root, target)), `${target}: nothing was written`);
  }
});

// ---- a folder where a file belongs ----

test('a folder at a section DRAFT.md: next --json is refused by name, and nothing is issued', async () => {
  const root = await newPaper();
  mkdirSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md'));
  const r = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  assertRefusedAt(r, 'DRAFT.md');
  assert.match(r.stderr, /it is a folder, not a file, so no draft can be kept there\. Move or remove it\./, r.stderr);
  assert.ok(!existsSync(join(root, '.paper', 'work')) && !existsSync(join(root, '.paper', 'actions')), 'nothing was issued');
});

test('a folder at a section DRAFT.md: the router\'s read refuses it as a link is refused, and says what the folder blocks', async () => {
  const root = await newPaper();
  const draft = join(sectionDir(root, 1, 'arrays'), 'DRAFT.md');
  mkdirSync(draft);
  assert.throws(() => sectionDraftIsAuthors(root, 1, 'arrays'), (e: unknown) => {
    assert.ok(e instanceof PaperLinkError, String(e));
    assert.equal(e.name, 'PaperLinkError');
    assert.equal(e.exitCode, 2);
    assert.equal(e.message, `refused to read ${draft}: it is a folder, not a file, so no draft can be kept there. Move or remove it.`);
    assert.equal(describeFailure(e)?.exitCode, 2);
    return true;
  });
});

for (const args of [['write', '1'], ['write', '1', '--force'], ['write']]) {
  test(`pensmith ${args.join(' ')} with a folder at the section's DRAFT.md is refused before a model is asked`, async () => {
    const root = await newPaper();
    mkdirSync(join(sectionDir(root, 1, 'arrays'), 'DRAFT.md'));
    const r = assertRefusedBeforeAModel(root, args, 'DRAFT.md');
    assert.match(r.stderr, /it is a folder, not a file, so no draft can be kept there\./, r.stderr);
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
