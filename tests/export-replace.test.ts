// tests/export-replace.test.ts — a re-export replaces the previous one whole
// or not at all, and keeps what the user changed.
//
// done used to remove every DRAFT.*, FINAL.* and CITATIONS.* in .paper/export
// at once and only then write the new files. One file it could not remove (a
// DRAFT.docx open in Word on Windows) failed the removal after the others were
// already gone: nothing new was written, the previous export was half
// deleted, done crashed with exit 1 after the user had confirmed, and the
// confirmation and its audit were thrown away. It also deleted a file the user
// had edited after an export (their name, acknowledgements) without a word.
//
// Now the old files are moved aside and put back if any cannot be (exit 2,
// naming the file, the confirmation kept for a retry), and a file pensmith did
// not write, or that changed since it wrote it, is kept in
// .paper/export-replaced/<time>/ and named.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileHashes } from './lib/files.js';
import { compiledPaper, runCli } from './lib/export-fixture.js';

const BIB = '@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {J}, year = {2020}, doi = {10.1000/zeta}}\n';
const POSIX = process.platform !== 'win32';

async function paper(): Promise<string> {
  return compiledPaper({
    title: 'Tidal Barrages',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'Barrages trap sediment [@zeta2020].\n', sources: ['zeta2020'] }],
  });
}

const exportDir = (root: string): string => join(root, '.paper', 'export');
const listed = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** The folders under .paper/export-replaced/, each with its files. */
function replaced(root: string): Array<{ dir: string; files: string[] }> {
  const base = join(root, '.paper', 'export-replaced');
  return listed(base).map((d) => ({ dir: join(base, d), files: listed(join(base, d)) }));
}

/** The decision line done prints when it needs an answer. */
function pendingRef(stdout: string): string {
  const line = stdout.split('\n').filter((l) => l.includes('{"pending":')).pop();
  assert.ok(line, stdout);
  return String((JSON.parse(line.slice(line.indexOf('{"pending":'))) as Record<string, unknown>)['ref']);
}

/**
 * Make `file` impossible to replace, as a file open in another program is on
 * Windows: immutable where chattr +i works (root on Linux), else its folder
 * read-only. Returns the undo, and the files the refusal may name: with the
 * whole folder read-only, the first deliverable done tries to move is refused.
 */
function lock(file: string): { undo: () => void; named: RegExp } {
  const r = spawnSync('chattr', ['+i', file], { encoding: 'utf8' });
  if (r.status === 0) return { undo: () => { spawnSync('chattr', ['-i', file]); }, named: /DRAFT\.md/ };
  const dir = join(file, '..');
  chmodSync(dir, 0o555);
  return { undo: () => chmodSync(dir, 0o755), named: /CITATIONS\.(?:bib|ris)|DRAFT\.md/ };
}

test('re-export: a file that cannot be replaced leaves the previous export as it was, exits 2 naming it, and keeps the confirmation', { skip: !POSIX }, async () => {
  const root = await paper();
  const first = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const before = fileHashes(exportDir(root));
  assert.deepEqual([...before.keys()].sort(), ['CITATIONS.bib', 'CITATIONS.ris', 'DRAFT.md']);

  // Ask again with no terminal: the audit is kept for the user's answer.
  const asked = runCli(['done', '--raw', '--format', 'md'], root);
  assert.equal(asked.status, 3, `${asked.stdout}\n${asked.stderr}`);
  const ref = pendingRef(asked.stdout);

  const locked = lock(join(exportDir(root), 'DRAFT.md'));
  let answered;
  try {
    answered = runCli(['gate', 'answer', ref, 'export'], root);
    assert.deepEqual(fileHashes(exportDir(root)), before, 'the previous export is byte for byte as it was');
  } finally {
    locked.undo();
  }
  assert.equal(answered.status, 2, `${answered.stdout}\n${answered.stderr}`);
  assert.match(
    answered.stdout + answered.stderr,
    new RegExp(String.raw`\.paper[\\/]export[\\/](?:${locked.named.source}) could not be replaced`),
  );
  assert.match(answered.stdout + answered.stderr, /[Cc]lose it/);
  assert.doesNotMatch(answered.stdout + answered.stderr, /dispatch of 'done' failed|ENOTDIR|\n\s+at /, 'a refusal, not a crash');
  assert.ok(existsSync(join(root, '.paper', 'gates', 'export.json')), 'the confirmation and its audit are kept');
  assert.deepEqual(listed(join(root, '.paper')).filter((n) => n.startsWith('.export')), [], 'no staging or holding folder is left');

  // Closed again: the kept answer exports, with no new question.
  const retry = runCli(['done', '--raw', '--format', 'md'], root);
  assert.equal(retry.status, 0, `${retry.stdout}\n${retry.stderr}`);
  assert.match(retry.stdout, /pensmith done: exported /);
  assert.ok(!existsSync(join(root, '.paper', 'gates', 'export.json')));
});

test('re-export: a file the user edited after the export is kept, not deleted, and named', async () => {
  const root = await paper();
  assert.equal(runCli(['done', '--yolo', '--raw', '--format', 'md'], root).status, 0);
  appendFileSync(join(exportDir(root), 'DRAFT.md'), '\nAcknowledgements: my own edit.\n');
  writeFileSync(join(exportDir(root), 'notes.txt'), 'my notes\n');

  const again = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
  assert.doesNotMatch(readFileSync(join(exportDir(root), 'DRAFT.md'), 'utf8'), /my own edit/, 'the new export is written');
  const kept = replaced(root);
  assert.equal(kept.length, 1, JSON.stringify(kept));
  assert.deepEqual(kept[0]!.files, ['DRAFT.md'], 'only the edited file is kept: the others were what pensmith wrote');
  assert.match(readFileSync(join(kept[0]!.dir, 'DRAFT.md'), 'utf8'), /my own edit/);
  assert.match(again.stdout, /export-replaced/, 'done says where it kept the file');
  assert.equal(readFileSync(join(exportDir(root), 'notes.txt'), 'utf8'), 'my notes\n', 'a file of another name is never touched');
});

test('re-export: in another format, the earlier files pensmith wrote go and nothing is kept; a file it did not write is kept', async () => {
  const root = await paper();
  assert.equal(runCli(['done', '--yolo', '--raw', '--format', 'md'], root).status, 0);
  writeFileSync(join(exportDir(root), 'DRAFT.pdf'), 'a pdf pensmith never wrote');

  const tex = runCli(['done', '--yolo', '--raw', '--format', 'latex'], root, { PATH: '/nonexistent' });
  assert.equal(tex.status, 0, `${tex.stdout}\n${tex.stderr}`);
  assert.deepEqual(listed(exportDir(root)), ['CITATIONS.bib', 'CITATIONS.ris', 'DRAFT.tex']);
  const kept = replaced(root);
  assert.equal(kept.length, 1, JSON.stringify(kept));
  assert.deepEqual(kept[0]!.files, ['DRAFT.pdf']);
});

test('re-export: files a stopped export left in its holding folder are moved where done says, and a running one is left alone', async () => {
  const root = await paper();
  assert.equal(runCli(['done', '--yolo', '--raw', '--format', 'md'], root).status, 0);
  // A run killed after moving the previous DRAFT.md aside: the file sits in a
  // hidden holding folder, and the export folder has none. Its process is gone
  // (no such process ID can be running).
  const pdir = join(root, '.paper');
  const stopped = join(pdir, '.export-old-999999999-AbC123');
  mkdirSync(stopped);
  renameSync(join(exportDir(root), 'DRAFT.md'), join(stopped, 'DRAFT.md'));
  appendFileSync(join(stopped, 'DRAFT.md'), '\nAcknowledgements: my own edit.\n');
  // One whose process is still running (this test's) is another export at work.
  const running = join(pdir, `.export-old-${process.pid}-XyZ789`);
  mkdirSync(running);
  writeFileSync(join(running, 'DRAFT.md'), 'in use');

  const again = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
  assert.ok(!existsSync(stopped), 'the stopped run\'s holding folder is gone');
  const kept = replaced(root);
  assert.equal(kept.length, 1, JSON.stringify(kept));
  assert.deepEqual(kept[0]!.files, ['DRAFT.md']);
  assert.match(readFileSync(join(kept[0]!.dir, 'DRAFT.md'), 'utf8'), /my own edit/);
  assert.match(again.stdout, new RegExp(`stopped[^\\n]*DRAFT\\.md[^\\n]*${kept[0]!.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'done says where they are');
  assert.equal(readFileSync(join(running, 'DRAFT.md'), 'utf8'), 'in use', 'a running export\'s folder is not touched');
  assert.deepEqual(listed(exportDir(root)), ['CITATIONS.bib', 'CITATIONS.ris', 'DRAFT.md']);
});

test('re-export: an export refused for a locked file leaves a stopped export\'s files where they were, and the next one moves them and says so', { skip: !POSIX }, async () => {
  const root = await paper();
  assert.equal(runCli(['done', '--yolo', '--raw', '--format', 'md'], root).status, 0);
  const stopped = join(root, '.paper', '.export-old-999999999-AbC123');
  mkdirSync(stopped);
  writeFileSync(join(stopped, 'DRAFT.docx'), 'the user\'s earlier docx');

  const locked = lock(join(exportDir(root), 'DRAFT.md'));
  let refused;
  try {
    refused = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  } finally {
    locked.undo();
  }
  assert.equal(refused.status, 2, `${refused.stdout}\n${refused.stderr}`);
  assert.match(refused.stdout + refused.stderr, /could not be replaced/);
  // Nothing is moved that done does not name: the refusal says nothing of
  // them, so they stay where the stopped export left them.
  assert.equal(readFileSync(join(stopped, 'DRAFT.docx'), 'utf8'), 'the user\'s earlier docx');
  assert.deepEqual(replaced(root), []);

  const again = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
  assert.ok(!existsSync(stopped));
  const moved = replaced(root);
  assert.equal(moved.length, 1, JSON.stringify(moved));
  assert.deepEqual(moved[0]!.files, ['DRAFT.docx']);
  assert.match(again.stdout, /stopped part way[^\n]*DRAFT\.docx/, 'done says where they are');
});
