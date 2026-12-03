// tests/paper-root.test.ts — every verb works on the paper it is run inside, as git does.
//
// Verbs used the current folder as the paper. Run from a subfolder of a paper
// (notes/, a section folder) they saw no paper, and bare `pensmith` routed to
// `new`, which started a second paper there. Run from inside .paper/ they
// took .paper/ for the paper's folder, and the old-layout move then carried
// the paper's own STATE.json and config.toml into .paper/.paper/. The paper is
// now the nearest folder at or above the current one whose .paper/ holds
// pensmith's STATE.json; the search never goes above the home folder. Paths
// typed on the command line still resolve against the current folder.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-root-${prefix}-`));
}

const STATE = JSON.stringify({ $schemaVersion: 2, paperId: 'the-root-paper', createdAt: '2026-01-01T00:00:00.000Z' }) + '\n';
const CONFIG = '[project]\ncitation_style = "apa"\n';

/** A paper folder with STATE.json and config.toml in .paper/, and the subfolders `subs` in it. */
function handPaper(...subs: string[]): string {
  const root = tmp('paper');
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'STATE.json'), STATE);
  writeFileSync(join(root, '.paper', 'config.toml'), CONFIG);
  for (const s of subs) mkdirSync(join(root, s), { recursive: true });
  return root;
}

/** A paper started by `pensmith new`, with an empty subfolder `notes/`. */
function startedPaper(): { root: string; notes: string } {
  const root = tmp('started');
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const notes = join(root, 'notes');
  mkdirSync(notes);
  return { root, notes };
}

test('status from a subfolder of a paper reports that paper', () => {
  const root = handPaper(join('notes', 'drafts'));
  const r = runCli(['status'], join(root, 'notes', 'drafts'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /paper: the-root-paper/);
});

test('a verb run from inside .paper/ works on the paper and moves none of its files', () => {
  const root = handPaper(join('.paper', 'sections', '01-intro'));
  for (const cwd of [join(root, '.paper'), join(root, '.paper', 'sections', '01-intro')]) {
    const r = runCli(['status'], cwd);
    assert.equal(r.status, 0, `${cwd}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /paper: the-root-paper/);
    assert.equal(existsSync(join(root, '.paper', '.paper')), false, 'no .paper/.paper/ was made');
    assert.equal(readFileSync(join(root, '.paper', 'STATE.json'), 'utf8'), STATE, 'STATE.json stayed where it was');
    assert.equal(readFileSync(join(root, '.paper', 'config.toml'), 'utf8'), CONFIG, 'config.toml stayed where it was');
  }
});

test('bare pensmith from a subfolder never starts a second paper there', () => {
  const { notes } = startedPaper();
  const r = runCli([], notes);
  assert.equal(existsSync(join(notes, '.paper')), false, `a nested paper was started\n${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stdout + r.stderr, /no paper has been started here/);
});

test('pensmith new from a subfolder of a paper starts no second paper', () => {
  const { notes } = startedPaper();
  runCli(['new', '--answers', INTAKE_ANSWERS_JSON], notes);
  assert.equal(existsSync(join(notes, '.paper')), false);
});

test('add from a subfolder adds to the paper, and its path argument is read from the subfolder', () => {
  const { root, notes } = startedPaper();
  writeFileSync(
    join(notes, 'refs.bib'),
    '@article{vaswani2017,\n  title = {Attention Is All You Need},\n  author = {Vaswani, Ashish},\n  year = {2017},\n  journal = {NeurIPS}\n}\n',
  );
  const r = runCli(['add', 'refs.bib'], notes);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(existsSync(join(notes, '.paper')), false);
  assert.match(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8'), /Attention Is All You Need/);
});

test('the search for a paper stops at the home folder', () => {
  // A paper in the folder that holds the home folder is not the paper of a
  // project inside home.
  const above = handPaper(join('home', 'project'));
  const home = join(above, 'home');
  const r = runCli(['status'], join(home, 'project'), { HOME: home, USERPROFILE: home });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /no active paper/);
});

test('pensmith new says where it starts a paper', () => {
  const dir = tmp('fresh');
  writeFileSync(join(dir, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], dir);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`starting a new paper in ${dir}`), r.stdout);
});

test('pensmith new in a folder inside another tool’s .paper folder starts the paper there, not in that folder', () => {
  const outer = tmp('other-tool');
  const proj = join(outer, '.paper', 'proj');
  mkdirSync(proj, { recursive: true });
  writeFileSync(join(outer, '.paper', 'settings.json'), '{"theme":"dark"}');
  writeFileSync(join(proj, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], proj);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(proj, '.paper', 'STATE.json')), 'the paper is in the folder new was run in');
  assert.equal(existsSync(join(outer, '.paper', 'STATE.json')), false, 'nothing of it went into the other tool’s folder');
  assert.equal(existsSync(join(outer, '.paper', 'INTAKE.json')), false);
});
