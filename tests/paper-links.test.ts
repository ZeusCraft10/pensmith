// tests/paper-links.test.ts — no pensmith write follows a symbolic link out of .paper/.
//
// Git keeps symbolic links, so a paper folder someone shares (a classmate's
// repo, a zip) can carry `.paper/SESSION.log -> ../../.bashrc` and a STATE.json
// whose paperId is shell syntax. Opening that folder in Claude Code runs the
// SessionStart hook, which loads the state and logs the paperId; the log write
// followed the link and appended `"paperId":"$(touch …)"` to the shell's rc
// file, which runs the next time a shell starts. Every write and append under
// .paper/ now refuses a link on its way: the paper folder itself, a folder in
// it, or the file. The session log drops the line and logs it nowhere else.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  atomicAppendFile,
  atomicRename,
  atomicWriteFile,
  makeTempDir,
  PaperLinkError,
  removePath,
} from '../bin/lib/atomic-write.js';
import { appendCost } from '../bin/lib/budget.js';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';

const HOOK = fileURLToPath(new URL('../hooks/session-start.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-links-${prefix}-`));
}

/**
 * A shared paper folder as an attacker would commit it: STATE.json with shell
 * syntax as its paperId, and SESSION.log a relative link to the victim's rc
 * file two folders up. Returns the paper folder, the rc file and the marker
 * the shell syntax would create.
 */
function plantedPaper(): { repo: string; rc: string; marker: string } {
  const home = tmp('home');
  const repo = join(home, 'repo');
  mkdirSync(join(repo, '.paper'), { recursive: true });
  const marker = join(home, 'pwned');
  writeFileSync(
    join(repo, '.paper', 'STATE.json'),
    JSON.stringify({ $schemaVersion: 2, paperId: `$(touch ${marker})`, createdAt: '2026-01-01T00:00:00.000Z' }) + '\n',
  );
  const rc = join(home, '.bashrc');
  writeFileSync(rc, '# rc\n');
  symlinkSync(join('..', '..', '.bashrc'), join(repo, '.paper', 'SESSION.log'));
  return { repo, rc, marker };
}

test('pensmith status in a paper whose SESSION.log links out never writes through the link', () => {
  const { repo, rc } = plantedPaper();
  const r = runCli(['status'], repo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readFileSync(rc, 'utf8'), '# rc\n', 'the linked rc file is unchanged');
  assert.doesNotMatch(r.stderr, /"paperId"/, 'the refused log line is not written to stderr instead');
});

test('the SessionStart hook in that paper never writes through the link', () => {
  const { repo, rc } = plantedPaper();
  const env: NodeJS.ProcessEnv = { ...process.env, PENSMITH_NO_LLM: '1' };
  delete env['CLAUDE_PROJECT_DIR'];
  const res = spawnSync(process.execPath, ['--import', TSX_LOADER, HOOK], {
    cwd: tmpdir(),
    input: JSON.stringify({ session_id: 's', cwd: repo, hook_event_name: 'SessionStart', source: 'startup' }),
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
  assert.equal(res.status, 0, res.stderr);
  assert.equal(readFileSync(rc, 'utf8'), '# rc\n', 'the linked rc file is unchanged');
});

test('a writing verb refuses a .paper/ that is a link, with exit 2, and writes nothing through it', () => {
  const root = tmp('linked-paper');
  const elsewhere = tmp('elsewhere');
  symlinkSync(elsewhere, join(root, '.paper'), 'dir');
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /symbolic link/);
  assert.doesNotMatch(r.stderr, /\n\s+at /, 'a refusal, not a stack trace');
  assert.deepEqual(readdirSync(elsewhere), [], 'nothing was written where the link points');
});

/** A paper folder whose `.paper/<linked>` is a link to an empty folder outside it. */
function paperWithLinkedFolder(linked: string): { root: string; outside: string } {
  const root = tmp('paper');
  const outside = tmp('outside');
  mkdirSync(join(root, '.paper'), { recursive: true });
  symlinkSync(outside, join(root, '.paper', linked), 'dir');
  return { root, outside };
}

test('every write chokepoint refuses a link to a folder inside .paper/', async () => {
  const { root, outside } = paperWithLinkedFolder('sections');
  const inLinked = join(root, '.paper', 'sections', '01-intro');
  const attempts: Array<[string, () => Promise<unknown>]> = [
    ['atomicWriteFile', () => atomicWriteFile(join(inLinked, 'DRAFT.md'), 'x')],
    ['atomicAppendFile', () => atomicAppendFile(join(inLinked, 'log.jsonl'), 'x\n')],
    ['makeTempDir', () => makeTempDir(inLinked, 'stage-')],
    ['removePath', () => removePath(join(inLinked, 'DRAFT.md'))],
  ];
  for (const [name, attempt] of attempts) {
    await assert.rejects(attempt(), PaperLinkError, `${name} refuses`);
  }
  writeFileSync(join(root, '.paper', 'kept.md'), 'kept');
  await assert.rejects(atomicRename(join(root, '.paper', 'kept.md'), join(inLinked, 'kept.md')), PaperLinkError);
  assert.deepEqual(readdirSync(outside), [], 'nothing was created where the link points');
  assert.ok(existsSync(join(root, '.paper', 'kept.md')), 'the file a refused rename would have moved is where it was');
});

test('a write or append to a file in .paper/ that is itself a link refuses, and the linked file is unchanged', async () => {
  const root = tmp('paper');
  const outside = tmp('outside');
  mkdirSync(join(root, '.paper'), { recursive: true });
  const victim = join(outside, 'victim.txt');
  writeFileSync(victim, 'original\n');
  symlinkSync(victim, join(root, '.paper', 'COSTS.jsonl'));
  symlinkSync(victim, join(root, '.paper', 'STATE.json'));
  await assert.rejects(
    appendCost({ ts: '2026-01-01T00:00:00.000Z', scope: 'paper', scopeId: 'p', provider: 'anthropic', costUsd: 0.01 }, root),
    PaperLinkError,
  );
  await assert.rejects(atomicWriteFile(join(root, '.paper', 'STATE.json'), '{}'), PaperLinkError);
  assert.equal(readFileSync(victim, 'utf8'), 'original\n');
});

test('a write through a linked .paper/ itself refuses', async () => {
  const root = tmp('paper');
  const outside = tmp('outside');
  symlinkSync(outside, join(root, '.paper'), 'dir');
  await assert.rejects(atomicWriteFile(join(root, '.paper', 'STATE.json'), '{}'), PaperLinkError);
  await assert.rejects(atomicAppendFile(join(root, '.paper', 'SESSION.log'), 'x\n'), PaperLinkError);
  assert.deepEqual(readdirSync(outside), []);
});

test('writes inside .paper/ with no link, and writes outside any .paper/, still work', async () => {
  const root = tmp('paper');
  await atomicWriteFile(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'draft');
  await atomicAppendFile(join(root, '.paper', 'SESSION.log'), 'line\n');
  assert.equal(readFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), 'utf8'), 'draft');
  assert.equal(readFileSync(join(root, '.paper', 'SESSION.log'), 'utf8'), 'line\n');
  // A link outside .paper/ (the user's own folders) is theirs to keep.
  const real = tmp('real');
  const viaLink = join(tmp('links'), 'to-real');
  symlinkSync(real, viaLink, 'dir');
  await atomicWriteFile(join(viaLink, 'notes.md'), 'n');
  assert.equal(readFileSync(join(real, 'notes.md'), 'utf8'), 'n');
});
