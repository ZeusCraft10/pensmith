// tests/find-paper-root.test.ts — which folder findPaperRoot takes for the paper.
//
// The CLI-level cases are in tests/paper-root.test.ts; these pin the search's
// edges: a .paper/ that is not pensmith's, one that belongs to someone else
// above the current folder, the old layout, a folder inside another tool's
// .paper/, a .Paper spelling on systems that ignore case, one root per
// command, and the SessionStart hook opened in a subfolder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicAppendFile, PaperLinkError } from '../bin/lib/atomic-write.js';
import { _resetProjectRootForTest, findPaperRoot, projectRoot } from '../bin/lib/paths.js';
import { hookInput, runHook } from './lib/hook.js';
import { PAPER_LAYOUTS } from './lib/paper-layouts.js';
const STATE = JSON.stringify({ $schemaVersion: 2, paperId: 'p', createdAt: '2026-01-01T00:00:00.000Z' });

function paperAt(stateIn: '.paper' | 'root' = '.paper'): { root: string; deep: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(stateIn === '.paper' ? join(root, '.paper', 'STATE.json') : join(root, 'STATE.json'), STATE);
  const deep = join(root, 'a', 'b', 'c');
  mkdirSync(deep, { recursive: true });
  return { root, deep };
}

const NO_HOMES = { homes: [] as string[] };

test('every layout the shared list holds is found from the folder a command runs in', async () => {
  // The list is shared with the tests of the worker's work folder, which the
  // plugin's guard judges by the path alone: a layout the search supports is
  // added there, so both are held to it.
  for (const layout of PAPER_LAYOUTS) {
    const { root, cwd } = await layout.build();
    const found = findPaperRoot(cwd, NO_HOMES);
    assert.ok(found !== null, layout.name);
    assert.equal(realpathSync(found), realpathSync(root), layout.name);
  }
});

test('the paper is found from a folder several levels down', () => {
  const { root, deep } = paperAt();
  assert.equal(findPaperRoot(deep, NO_HOMES), root);
  assert.equal(findPaperRoot(root, NO_HOMES), root);
});

test('from inside .paper/, the paper is the folder that holds it', () => {
  const { root } = paperAt();
  mkdirSync(join(root, '.paper', 'sections', '01-intro'), { recursive: true });
  assert.equal(findPaperRoot(join(root, '.paper'), NO_HOMES), root);
  assert.equal(findPaperRoot(join(root, '.paper', 'sections', '01-intro'), NO_HOMES), root);
});

test('a .paper/ whose STATE.json is not pensmith’s is not a paper', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, '.paper', 'STATE.json'), '{"theme":"dark"}');
  mkdirSync(join(root, 'sub'));
  assert.equal(findPaperRoot(join(root, 'sub'), NO_HOMES), null);
});

test('a paper laid out the old way (STATE.json beside .paper/) is found too', () => {
  const { root, deep } = paperAt('root');
  assert.equal(findPaperRoot(deep, NO_HOMES), root);
});

test('a .paper/ above the current folder that belongs to another user is passed over', () => {
  const { root, deep } = paperAt();
  const owner = statSync(join(root, '.paper')).uid;
  assert.equal(findPaperRoot(deep, { homes: [], uid: owner }), root);
  assert.equal(findPaperRoot(deep, { homes: [], uid: owner + 1 }), null, 'someone else’s .paper/ in a shared folder');
  assert.equal(findPaperRoot(root, { homes: [], uid: owner + 1 }), root, 'the current folder’s own .paper/ is used whoever owns it');
});

test('the search does not go above a home folder', () => {
  const { root } = paperAt();
  const home = join(root, 'home');
  mkdirSync(join(home, 'project'), { recursive: true });
  assert.equal(findPaperRoot(join(home, 'project'), { homes: [home] }), null);
  assert.equal(findPaperRoot(join(home, 'project'), NO_HOMES), root);
});

test('the SessionStart hook opened in a subfolder of a paper gives that paper’s context', () => {
  const { deep } = paperAt();
  const res = runHook({ processCwd: tmpdir(), stdin: hookInput(deep), env: { PENSMITH_NO_LLM: '1' } });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /pensmith academic-paper workspace/);
});

/** Whether two paths name the same folder, however each is spelled (links, short names). */
const sameFolder = (actual: string, expected: string, message?: string): void =>
  assert.equal(realpathSync(actual), realpathSync(expected), message);

/** `fn` run with the current folder `cwd` (and, when given, process.platform reading `platform`). */
async function within<T>(cwd: string, fn: () => T | Promise<T>, platform?: NodeJS.Platform): Promise<T> {
  const before = process.cwd();
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
  process.chdir(cwd);
  if (platform) Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });
  _resetProjectRootForTest();
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', realPlatform);
    process.chdir(before);
    _resetProjectRootForTest();
  }
}

test('a folder inside another tool’s .paper folder is a project of its own, not that folder’s paper', async () => {
  const outer = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  const proj = join(outer, '.paper', 'proj');
  mkdirSync(join(proj, 'notes'), { recursive: true });
  writeFileSync(join(outer, '.paper', 'settings.json'), '{"theme":"dark"}');
  for (const cwd of [proj, join(proj, 'notes')]) {
    sameFolder(await within(cwd, () => projectRoot()), cwd, `from ${cwd}`);
  }
});

test('from inside a .paper/ whose intake is under way, the paper is still the folder that holds it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, '.paper', 'INTAKE.pending.json'), '{}');
  sameFolder(await within(join(root, '.paper'), () => projectRoot()), root);
});

for (const platform of ['darwin', 'win32'] as const) {
  test(`on ${platform}, which ignores case, a paper folder spelled .Paper is the paper folder`, async () => {
    // On a filesystem that ignores case, .Paper and .paper are one folder.
    // Here (case-sensitive) the folder is made as .Paper, and the platform is
    // what decides whether the spelling counts.
    const root = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
    mkdirSync(join(root, '.Paper', 'sections'), { recursive: true });
    writeFileSync(join(root, '.Paper', 'STATE.json'), STATE);
    const outside = join(mkdtempSync(join(tmpdir(), 'pensmith-find-root-outside-')), 'target.txt');
    writeFileSync(outside, 'untouched\n');
    symlinkSync(outside, join(root, '.Paper', 'SESSION.log'));
    await within(join(root, '.Paper', 'sections'), async () => {
      sameFolder(projectRoot(), root, 'the paper is the folder that holds .Paper');
      await assert.rejects(atomicAppendFile(join(root, '.Paper', 'SESSION.log'), 'a line\n'), PaperLinkError);
    }, platform);
    assert.equal(readFileSync(outside, 'utf8'), 'untouched\n', 'nothing was written through the link');
  });
}

test('one command keeps the paper root it found, even if the paper changes under it', async () => {
  const { root, deep } = paperAt();
  await within(deep, () => {
    sameFolder(projectRoot(), root);
    rmSync(join(root, '.paper', 'STATE.json'));
    sameFolder(projectRoot(), root, 'the same root for the rest of the command');
    _resetProjectRootForTest();
    sameFolder(projectRoot(), deep, 'a new command searches again');
  });
  assert.equal(existsSync(join(root, '.paper', 'STATE.json')), false);
});

test('a .paper/ whose intake is under way (INTAKE.pending.json, no STATE.json yet) is found from a subfolder', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, '.paper', 'INTAKE.pending.json'), '{}');
  const deep = join(root, 'a', 'b');
  mkdirSync(deep, { recursive: true });
  assert.equal(findPaperRoot(deep, NO_HOMES), root);
  assert.equal(findPaperRoot(root, NO_HOMES), root);
  const owner = statSync(join(root, '.paper')).uid;
  assert.equal(findPaperRoot(deep, { homes: [], uid: owner + 1 }), null, 'someone else’s .paper/ in a shared folder is still passed over');
});

test('a .paper/ above the current folder that is a symbolic link is passed over; the current folder’s own is still refused', () => {
  // A link anyone can leave in a shared folder (/tmp, a scratch disk), to a
  // folder of the user's own, so that it passes the owner check.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  const elsewhere = mkdtempSync(join(tmpdir(), 'pensmith-find-root-elsewhere-'));
  writeFileSync(join(elsewhere, 'STATE.json'), STATE);
  symlinkSync(elsewhere, join(root, '.paper'), 'dir');
  const work = join(root, 'mywork', 'notes');
  mkdirSync(work, { recursive: true });
  const owner = statSync(elsewhere).uid;
  for (const uid of [owner, null]) {
    assert.equal(findPaperRoot(work, { homes: [], uid }), null, `uid ${String(uid)}`);
    assert.equal(findPaperRoot(join(root, 'mywork'), { homes: [], uid }), null);
  }
  // A real paper further up is still found past the link.
  const outer = mkdtempSync(join(tmpdir(), 'pensmith-find-root-outer-'));
  mkdirSync(join(outer, '.paper'));
  writeFileSync(join(outer, '.paper', 'STATE.json'), STATE);
  const inner = join(outer, 'shared');
  mkdirSync(join(inner, 'mywork'), { recursive: true });
  symlinkSync(elsewhere, join(inner, '.paper'), 'dir');
  assert.equal(findPaperRoot(join(inner, 'mywork'), NO_HOMES), outer);
  // Run in the folder that holds the link, the paper is that folder's, and its first read refuses the link.
  assert.throws(() => findPaperRoot(root, NO_HOMES), PaperLinkError);
});
