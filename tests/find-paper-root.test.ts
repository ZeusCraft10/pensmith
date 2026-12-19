// tests/find-paper-root.test.ts — which folder findPaperRoot takes for the paper.
//
// The CLI-level cases are in tests/paper-root.test.ts; these pin the search's
// edges: a .paper/ that is not pensmith's, one that belongs to someone else
// above the current folder, the old layout, a folder inside another tool's
// .paper/, a .Paper spelling on systems that ignore case, one root per
// command, and the SessionStart hook opened in a subfolder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chownSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicAppendFile, PaperLinkError } from '../bin/lib/atomic-write.js';
import { _resetProjectRootForTest, findPaperRoot, paperPassedOver, projectRoot, searchPaperRoot } from '../bin/lib/paths.js';
import { hookInput, runHook } from './lib/hook.js';
import { PAPER_LAYOUTS, STATE, statePaper } from './lib/paper-layouts.js';

function paperAt(stateIn: '.paper' | 'root' = '.paper'): { root: string; deep: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  if (stateIn === '.paper') {
    statePaper(root);
  } else {
    mkdirSync(join(root, '.paper'));
    writeFileSync(join(root, 'STATE.json'), STATE);
  }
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
    const found = findPaperRoot(cwd, layout.search?.(root) ?? NO_HOMES);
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

test('a paper in a home folder is that folder’s own: the search takes it only from the home folder itself', () => {
  // Anything a user ever ran in the home folder left a .paper/ there, and the
  // search took it for the paper of every folder below home: an intake
  // stopped for its questions claimed every project, and with a verified
  // paper at home a bare `pensmith` in a project compiled the home paper.
  const home = mkdtempSync(join(tmpdir(), 'pensmith-find-root-home-'));
  mkdirSync(join(home, '.paper'));
  writeFileSync(join(home, '.paper', 'INTAKE.pending.json'), '{}');
  mkdirSync(join(home, 'project', 'notes'), { recursive: true });
  for (const below of [join(home, 'project'), join(home, 'project', 'notes')]) {
    assert.equal(findPaperRoot(below, { homes: [home] }), null, below);
  }
  assert.equal(findPaperRoot(home, { homes: [home] }), home, 'run in the home folder itself, its paper is the paper');
  assert.equal(findPaperRoot(join(home, '.paper'), { homes: [home] }), home, 'and so it is from inside its .paper/');
  // The search says which paper it passed over, so that a command can name it.
  for (const below of [join(home, 'project'), join(home, 'project', 'notes')]) {
    assert.deepEqual(searchPaperRoot(below, { homes: [home] }), { root: null, passedOver: { dir: home, why: 'home' } }, below);
  }
  assert.deepEqual(searchPaperRoot(home, { homes: [home] }), { root: home, passedOver: null });
  // A .paper/ at home that is not pensmith's is not a paper passed over.
  rmSync(join(home, '.paper', 'INTAKE.pending.json'));
  writeFileSync(join(home, '.paper', 'settings.json'), '{}');
  assert.deepEqual(searchPaperRoot(join(home, 'project'), { homes: [home] }), { root: null, passedOver: null });
});

test('the search reports a paper above that it passed over for its owner, and says nothing of a link', () => {
  const { root, deep } = paperAt();
  const owner = statSync(join(root, '.paper')).uid;
  assert.deepEqual(searchPaperRoot(deep, { homes: [], uid: owner + 1 }), { root: null, passedOver: { dir: root, why: 'owner' } });
  assert.deepEqual(searchPaperRoot(deep, { homes: [], uid: owner }), { root, passedOver: null });
  // Another tool's .paper/ that someone else owns is neither a paper nor passed over.
  const other = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(other, '.paper'));
  writeFileSync(join(other, '.paper', 'settings.json'), '{"tool":"other"}');
  mkdirSync(join(other, 'sub'));
  assert.deepEqual(searchPaperRoot(join(other, 'sub'), { homes: [], uid: owner + 1 }), { root: null, passedOver: null });
  // A .paper link anyone can leave in a shared folder is passed over without a word.
  const shared = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  const elsewhere = mkdtempSync(join(tmpdir(), 'pensmith-find-root-elsewhere-'));
  writeFileSync(join(elsewhere, 'STATE.json'), STATE);
  symlinkSync(elsewhere, join(shared, '.paper'), 'dir');
  mkdirSync(join(shared, 'mywork'));
  for (const uid of [owner, owner + 1]) {
    assert.deepEqual(searchPaperRoot(join(shared, 'mywork'), { homes: [], uid }), { root: null, passedOver: null }, `uid ${uid}`);
  }
  // Someone else's .paper/ is read without following a link in it: a planted
  // STATE.json link neither stops the search, as it would stop a read of
  // the paper, nor makes the folder a paper passed over.
  const planted = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(planted, '.paper'));
  symlinkSync(join(elsewhere, 'STATE.json'), join(planted, '.paper', 'STATE.json'));
  symlinkSync(join(elsewhere, 'STATE.json'), join(planted, '.paper', 'INTAKE.json'));
  mkdirSync(join(planted, 'mywork'));
  assert.deepEqual(searchPaperRoot(join(planted, 'mywork'), { homes: [], uid: owner + 1 }), { root: null, passedOver: null });
});

test('a named pipe in a .paper/ the search passes over does not hold it up', { skip: process.platform === 'win32' ? 'no named pipes' : false }, () => {
  // Someone else's .paper/ in a shared folder is read to tell whether it is a
  // paper; a pipe there with no writer would block that read for good.
  const shared = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(shared, '.paper'));
  for (const name of ['STATE.json', 'LIBRARY.json']) {
    const made = spawnSync('mkfifo', [join(shared, '.paper', name)]);
    assert.equal(made.status, 0, String(made.stderr));
  }
  mkdirSync(join(shared, 'mywork'));
  const owner = statSync(join(shared, '.paper')).uid;
  // In a child process, so that a blocked read fails the test and does not hang the run.
  const probe = `import { searchPaperRoot } from ${JSON.stringify(new URL('../bin/lib/paths.ts', import.meta.url).href)};\n` +
    `process.stdout.write(JSON.stringify(searchPaperRoot(${JSON.stringify(join(shared, 'mywork'))}, { homes: [], uid: ${owner + 1} })));\n`;
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 20_000 });
  assert.equal(r.signal, null, 'the search ended by itself');
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { root: null, passedOver: null });
});

test('the root STATE.json beside a .paper/ the search passes over is not opened', () => {
  // The root STATE.json of the layout before v0.3 sits in the folder that
  // holds .paper/, which its owner and anyone who can write there may swap
  // for a pipe between the check and the read. A passed-over paper is told by
  // the files inside its own .paper/, so that file is never read.
  const shared = mkdtempSync(join(tmpdir(), 'pensmith-find-root-'));
  mkdirSync(join(shared, '.paper'));
  writeFileSync(join(shared, 'STATE.json'), STATE);
  mkdirSync(join(shared, 'mywork'));
  const owner = statSync(join(shared, '.paper')).uid;
  assert.deepEqual(searchPaperRoot(join(shared, 'mywork'), { homes: [], uid: owner + 1 }), { root: null, passedOver: null });
  // The .paper/STATE.json inside it still counts.
  writeFileSync(join(shared, '.paper', 'STATE.json'), STATE);
  assert.deepEqual(searchPaperRoot(join(shared, 'mywork'), { homes: [], uid: owner + 1 }), {
    root: null,
    passedOver: { dir: shared, why: 'owner' },
  });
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

test('a paper passed over for its owner is still reported when the search finds the user’s own paper further up', {
  skip: typeof process.getuid !== 'function' ? 'no user ids here' : process.getuid() !== 0 ? 'only root can give a .paper/ another owner' : false,
}, async () => {
  // Someone else's paper lower down is passed over, and the user's own paper
  // above it is the root. The search returns both, so a caller can still say
  // which paper it did not take on the way. A command keeps the root and, as
  // it found one, names no paper passed over.
  const { root, deep } = paperAt();
  const lower = join(root, 'a');
  mkdirSync(join(lower, '.paper'));
  writeFileSync(join(lower, '.paper', 'PROJECT.md'), '# p\n');
  const me = process.getuid!();
  chownSync(join(lower, '.paper'), me + 1234, me + 1234);
  assert.deepEqual(searchPaperRoot(deep, { homes: [], uid: me }), { root, passedOver: { dir: lower, why: 'owner' } });
  assert.equal(findPaperRoot(deep, { homes: [], uid: me }), root);
  await within(deep, () => {
    sameFolder(projectRoot(), root);
    assert.equal(paperPassedOver(), null, 'a command that found a paper names none passed over');
  });
});
