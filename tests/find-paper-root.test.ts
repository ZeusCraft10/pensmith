// tests/find-paper-root.test.ts — which folder findPaperRoot takes for the paper.
//
// The CLI-level cases are in tests/paper-root.test.ts; these pin the search's
// edges: a .paper/ that is not pensmith's, one that belongs to someone else
// above the current folder, the old layout, and the SessionStart hook opened
// in a subfolder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findPaperRoot } from '../bin/lib/paths.js';

const HOOK = fileURLToPath(new URL('../hooks/session-start.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');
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
  const env: NodeJS.ProcessEnv = { ...process.env, PENSMITH_NO_LLM: '1' };
  delete env['CLAUDE_PROJECT_DIR'];
  const res = spawnSync(process.execPath, ['--import', TSX_LOADER, HOOK], {
    cwd: tmpdir(),
    input: JSON.stringify({ session_id: 's', cwd: deep, hook_event_name: 'SessionStart', source: 'startup' }),
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /pensmith academic-paper workspace/);
});
