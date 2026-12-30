// tests/paper-root.test.ts — every verb works on the paper it is run inside, as git does.
//
// Verbs used the current folder as the paper. Run from a subfolder of a paper
// (notes/, a section folder) they saw no paper, and bare `pensmith` routed to
// `new`, which started a second paper there. Run from inside .paper/ they
// took .paper/ for the paper's folder, and the old-layout move then carried
// the paper's own STATE.json and config.toml into .paper/.paper/. The paper is
// now the nearest folder at or above the current one whose .paper/ holds
// pensmith's STATE.json (or an intake still under way); the search never
// goes above the home folder. Paths
// typed on the command line still resolve against the current folder.
// `pensmith new` is the exception: run from a subfolder of a paper it names
// the paper and refuses, since it would otherwise change that paper's intake.
// A paper in the home folder, and one above whose .paper/ belongs to another
// user, are not the paper of the folders below them: a command run there
// names that paper and says why it is not used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConverseAction } from '../bin/lib/actions/types.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
import { runCli, startedPaper } from './lib/export-fixture.js';
import { fileHashes } from './lib/files.js';
import { hookInput, runHook } from './lib/hook.js';
import { INTAKE_ANSWERS, INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { asAnotherUser, STATE } from './lib/paper-layouts.js';
import { JOURNEY, paper } from './lib/paper-stages.js';
import { answerConverse } from './lib/worker-answer.js';

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-root-${prefix}-`));
}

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
function startedPaperWithNotes(): { root: string; notes: string } {
  const root = startedPaper('pensmith-root-started-');
  const notes = join(root, 'notes');
  mkdirSync(notes);
  return { root, notes };
}

test('status from a subfolder of a paper reports that paper', () => {
  const root = handPaper(join('notes', 'drafts'));
  const r = runCli(['status'], join(root, 'notes', 'drafts'));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^ {2}paper: p$/m);
});

test('a verb run from inside .paper/ works on the paper and moves none of its files', () => {
  const root = handPaper(join('.paper', 'sections', '01-intro'));
  for (const cwd of [join(root, '.paper'), join(root, '.paper', 'sections', '01-intro')]) {
    const r = runCli(['status'], cwd);
    assert.equal(r.status, 0, `${cwd}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^ {2}paper: p$/m);
    assert.equal(existsSync(join(root, '.paper', '.paper')), false, 'no .paper/.paper/ was made');
    assert.equal(readFileSync(join(root, '.paper', 'STATE.json'), 'utf8'), STATE, 'STATE.json stayed where it was');
    assert.equal(readFileSync(join(root, '.paper', 'config.toml'), 'utf8'), CONFIG, 'config.toml stayed where it was');
  }
});

test('bare pensmith from a subfolder never starts a second paper there', () => {
  const { notes } = startedPaperWithNotes();
  const r = runCli([], notes);
  assert.equal(existsSync(join(notes, '.paper')), false, `a nested paper was started\n${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stdout + r.stderr, /no paper has been started here/);
});

test('pensmith new from a subfolder of a paper refuses, names the paper folder, and changes nothing', () => {
  // `new` is the one verb that must not quietly take the paper above for the
  // one the user meant: it read the paper's assignment.txt instead of the one
  // in the subfolder and rewrote the paper's intake, and with other answers it
  // said a paper was "already started here" and advised --force, which would
  // have reset the paper above.
  const { root, notes } = startedPaperWithNotes();
  const deeper = join(notes, 'deeper');
  mkdirSync(deeper);
  writeFileSync(join(deeper, 'assignment.txt'), 'Write a 1500-word essay on why cats sleep so much.\n');
  const kept = ['INTAKE.json', 'PROJECT.md', 'config.toml'];
  const before = kept.map((f) => readFileSync(join(root, '.paper', f), 'utf8'));
  const other = JSON.stringify({ ...INTAKE_ANSWERS, topic: 'why cats sleep so much' });
  for (const args of [['new', '--answers', INTAKE_ANSWERS_JSON], ['new', '--answers', other], ['new', '--force', '--answers', other], ['new']]) {
    const label = `pensmith ${args.join(' ')}`;
    const r = runCli(args, deeper);
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes(realpathSync(root)), `${label}: the refusal names the paper's folder\n${r.stderr}`);
    assert.doesNotMatch(r.stderr, /already started here|new --force/, label);
    assert.deepEqual(kept.map((f) => readFileSync(join(root, '.paper', f), 'utf8')), before, `${label}: the paper's intake is unchanged`);
    assert.equal(existsSync(join(root, '.paper', 'intake-replaced')), false, `${label}: nothing was moved aside`);
    assert.equal(existsSync(join(deeper, '.paper')), false, `${label}: no paper was started in the subfolder`);
    assert.equal(existsSync(join(notes, '.paper')), false, label);
  }
});

test('add from a subfolder adds to the paper, and its path argument is read from the subfolder', () => {
  const { root, notes } = startedPaperWithNotes();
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
  // The folder as the CLI sees it (on macOS the temp folder is reached through a link).
  assert.ok(r.stdout.includes(`starting a new paper in ${realpathSync(dir)}`), r.stdout);
});

test('pensmith new says it starts a paper only on the run that starts one', () => {
  const dir = tmp('once');
  const NOTICE = /starting a new paper/;
  // No assignment: nothing is kept, so nothing is started.
  const none = runCli(['new'], dir);
  assert.equal(none.status, 3, none.stdout + none.stderr);
  assert.doesNotMatch(none.stdout, NOTICE);
  // An assignment that cannot be read is refused before anything starts.
  mkdirSync(join(dir, 'a-folder'));
  const unreadable = runCli(['new', '--from', 'a-folder'], dir);
  assert.equal(unreadable.status, 2, unreadable.stdout + unreadable.stderr);
  assert.doesNotMatch(unreadable.stdout, NOTICE);
  // The run that keeps the assignment starts the paper and says where.
  writeFileSync(join(dir, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const first = runCli(['new'], dir);
  assert.equal(first.status, 3, first.stdout + first.stderr);
  assert.ok(first.stdout.includes(`starting a new paper in ${realpathSync(dir)}`), first.stdout);
  // The runs that answer its questions go on with that paper.
  for (const answers of [{ topic: INTAKE_ANSWERS.topic }, INTAKE_ANSWERS]) {
    const r = runCli(['new', '--answers', JSON.stringify(answers)], dir);
    assert.ok(r.status === 3 || r.status === 0, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout, NOTICE, JSON.stringify(answers));
  }
  assert.ok(existsSync(join(dir, '.paper', 'INTAKE.json')), 'intake completed');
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

test('a paper whose intake is under way (no STATE.json yet) is found from a subfolder, and no second paper starts there', () => {
  // Until the intake's questions are answered the paper's .paper/ holds only
  // INTAKE.pending.json and PROJECT.md. The search took a .paper/ for a paper
  // only by its STATE.json, so from a subfolder `pensmith new` started a
  // second paper there and status said there was none.
  const root = tmp('pending');
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const asked = runCli(['new'], root);
  assert.equal(asked.status, 3, asked.stdout + asked.stderr);
  assert.ok(existsSync(join(root, '.paper', 'INTAKE.pending.json')), 'the intake is under way');
  assert.equal(existsSync(join(root, '.paper', 'STATE.json')), false, 'and has no STATE.json yet');
  const notes = join(root, 'notes');
  mkdirSync(notes);
  const pending = readFileSync(join(root, '.paper', 'INTAKE.pending.json'), 'utf8');

  const answered = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], notes);
  assert.equal(answered.status, 2, answered.stdout + answered.stderr);
  assert.ok(answered.stderr.includes(realpathSync(root)), `the refusal names the paper's folder\n${answered.stderr}`);
  assert.equal(existsSync(join(notes, '.paper')), false, 'no paper was started in the subfolder');
  assert.equal(readFileSync(join(root, '.paper', 'INTAKE.pending.json'), 'utf8'), pending, 'the intake is unchanged');

  const bare = runCli([], notes);
  assert.equal(existsSync(join(notes, '.paper')), false, `bare pensmith started a nested paper\n${bare.stdout}${bare.stderr}`);
  assert.doesNotMatch(bare.stdout + bare.stderr, /starting a new paper in/, bare.stdout + bare.stderr);

  const status = runCli(['status'], notes);
  assert.doesNotMatch(status.stdout + status.stderr, /no active paper/, status.stdout + status.stderr);
  assert.ok(status.stdout.includes(`the paper in ${realpathSync(root)} has its intake under way`), status.stdout + status.stderr);
});

test('a .paper link left in a folder above blocks nothing below it: status finds no paper and new starts one in the subfolder', () => {
  // On a shared folder (/tmp, a scratch disk) anyone can leave `.paper`
  // linked to one of the user's own folders. Its paper is never read through
  // the link, and it is not the paper of the folders below either.
  const shared = tmp('shared');
  const elsewhere = tmp('elsewhere');
  writeFileSync(join(elsewhere, 'STATE.json'), STATE);
  symlinkSync(elsewhere, join(shared, '.paper'), 'dir');
  const work = join(shared, 'mywork');
  mkdirSync(work);
  writeFileSync(join(work, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');

  const status = runCli(['status'], work);
  assert.match(status.stdout + status.stderr, /no active paper/, status.stdout + status.stderr);
  assert.doesNotMatch(status.stdout + status.stderr, /refused|symbolic link|WARN/, status.stdout + status.stderr);

  const made = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], work);
  assert.equal(made.status, 0, made.stdout + made.stderr);
  assert.doesNotMatch(made.stdout + made.stderr, /refused|symbolic link|WARN/, made.stdout + made.stderr);
  assert.ok(existsSync(join(work, '.paper', 'STATE.json')), 'the paper starts in the subfolder');
  assert.deepEqual(readdirSync(elsewhere), ['STATE.json'], 'nothing was written through the link');

  // Run in the folder that holds the link, it is still refused by name.
  const own = runCli(['status'], shared);
  assert.equal(own.status, 2, own.stdout + own.stderr);
  assert.match(own.stderr, /refused to read .*\.paper.*symbolic link/, own.stdout + own.stderr);
});

// ---- a paper the search passes over ----
//
// A paper in the home folder is the home folder's own, and a .paper/ above
// that belongs to another user is never taken. Run below either, a command
// names that paper and says why it is not used, rather than working on a
// second paper it would start in the folder it runs in. `new` goes on, and
// says which paper it does not use.

const ESSAY = 'Write a 1500-word essay on why cats sleep so much.\n';

/** A home folder whose own intake stopped for its questions, as a real `new` run there leaves it, and `essay2/` in it with an assignment of its own. */
function homeWithIntakeUnderWay(): { home: string; essay: string; env: Record<string, string> } {
  const home = tmp('home');
  const env = { HOME: home, USERPROFILE: home };
  writeFileSync(join(home, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const asked = runCli(['new'], home, env);
  assert.equal(asked.status, 3, asked.stdout + asked.stderr);
  assert.ok(existsSync(join(home, '.paper', 'INTAKE.pending.json')), 'the intake at home is under way');
  const essay = join(home, 'essay2');
  mkdirSync(essay);
  writeFileSync(join(essay, 'assignment.txt'), ESSAY);
  return { home, essay, env };
}

test('an intake under way in the home folder is not the paper of a folder below it', () => {
  const { home, essay, env } = homeWithIntakeUnderWay();
  const before = fileHashes(join(home, '.paper'));

  const status = runCli(['status'], essay, env);
  assert.equal(status.status, 2, status.stdout + status.stderr);
  assert.match(status.stdout, /no active paper/, status.stdout);
  assert.ok(status.stdout.includes(`the paper in ${realpathSync(home)} is not used from folders below it`), `status names the paper at home\n${status.stdout}`);
  assert.doesNotMatch(status.stdout, /intake under way/, status.stdout);

  // `next --json` starts the intake of the folder it runs in, from the assignment there, so it asks in a folder of its own: in essay2 the paper would then be under way and `new` would have no other paper to name.
  const other = join(home, 'essay3');
  mkdirSync(other);
  writeFileSync(join(other, 'assignment.txt'), ESSAY);
  const next = runCli(['next', '--json'], other, env);
  assert.equal(next.status, 0, next.stdout + next.stderr);
  const envelope = JSON.parse(next.stdout) as { paper: string };
  assert.notEqual(realpathSync(envelope.paper), realpathSync(home), `next --json took the home paper\n${next.stdout}`);
  assert.equal(realpathSync(envelope.paper), realpathSync(other), `next --json is about the folder it runs in\n${next.stdout}`);
  // What it leaves there: the folder's own intake has begun, with the assignment kept word for word, and nothing was taken from the paper above.
  assert.equal(readFileSync(join(other, '.paper', 'PROJECT.md'), 'utf8').includes(ESSAY.trim()), true, 'the assignment file is kept in the folder\'s own paper');
  assert.equal(existsSync(join(other, '.paper', 'STATE.json')), false, 'and the paper is not started until its answers are in');
  assert.deepEqual(fileHashes(join(home, '.paper')), before, 'nothing in the home paper changed');

  const made = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], essay, env);
  assert.equal(made.status, 0, made.stdout + made.stderr);
  assert.ok(existsSync(join(essay, '.paper', 'STATE.json')), 'the paper starts in essay2');
  assert.ok(made.stderr.includes(`the paper in ${realpathSync(home)} is not used`), `new says which paper it does not use\n${made.stderr}`);
  assert.doesNotMatch(made.stderr, /refused|WARN/, made.stderr);

  assert.deepEqual(fileHashes(join(home, '.paper')), before, 'nothing in the home paper changed');
  const own = runCli(['status'], home, env);
  assert.equal(own.status, 2, own.stdout + own.stderr);
  assert.ok(own.stdout.includes(`the paper in ${realpathSync(home)} has its intake under way`), own.stdout);
});

test('a verified paper in the home folder is not compiled from a folder below it', () => {
  // The paper of the journey's stage "every section verified": bare
  // `pensmith` in it runs compile.
  const home = paper({ 1: { status: 'verified' }, 2: { status: 'verified' } });
  const env = { HOME: home, USERPROFILE: home };
  const essay = join(home, 'essay2');
  mkdirSync(essay);
  const before = fileHashes(join(home, '.paper'));

  const bare = runCli([], essay, env);
  assert.equal(bare.status, 2, bare.stdout + bare.stderr);
  assert.ok(bare.stderr.includes(`the paper in ${realpathSync(home)} is not used`), `the refusal names the paper at home\n${bare.stderr}`);
  assert.deepEqual(fileHashes(join(home, '.paper')), before, 'nothing in the home paper changed');
  assert.equal(existsSync(join(home, '.paper', 'DRAFT.md')), false, 'nothing was compiled');
  assert.equal(existsSync(join(home, '.paper', 'COMPILE-REPORT.md')), false);
  assert.equal(existsSync(join(essay, '.paper')), false, 'no paper was started in essay2');

  const own = runCli(['status'], home, env);
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.match(own.stdout, /paper: Paper \(paper-stages\)/);
});

// `--version` is the version only as a flag that is on: after `--`, as an
// option's value, or turned off by a later `--version=false`, it is a word
// (or nothing), and a command below a paper the search passed over is refused
// as it is without it.
test('a --version that is not the flag does not excuse a command below a paper the search passed over', () => {
  const home = paper({ 1: { status: 'verified' }, 2: { status: 'verified' } });
  const env = { HOME: home, USERPROFILE: home };
  const essay = join(home, 'essay2');
  mkdirSync(essay);
  const before = fileHashes(join(home, '.paper'));
  for (const args of [
    ['compile', '--version', '--version=false'],
    ['--version', 'compile', '--version=false'],
    ['submit', 'section-drafter-01-intro-0123abcd', '--version', '--version=false'],
    ['add', '--', '--version'],
  ]) {
    const r = runCli(args, essay, env);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes(`the paper in ${realpathSync(home)} is not used`), `${label}: the refusal names the paper at home\n${r.stderr}`);
  }
  assert.deepEqual(fileHashes(join(home, '.paper')), before, 'nothing in the home paper changed');
  assert.equal(existsSync(join(essay, '.paper')), false, 'no paper was started in essay2');
  // The flag that is on still prints the version and runs nothing there.
  assert.match(runCli(['compile', '--version'], essay, env).stdout, /^\d+\.\d+\.\d+/);
});

test('a paper above that belongs to another user is named, and nothing but new starts a second paper below it', { skip: process.platform === 'win32' ? 'Windows has no user ids' : false }, () => {
  const thesis = paper();
  const notes = join(thesis, 'notes');
  mkdirSync(notes);
  writeFileSync(join(notes, 'assignment.txt'), ESSAY);
  writeFileSync(join(notes, 'refs.bib'), '@article{smith2020sleep,\n  title = {Why Cats Sleep},\n  author = {Smith, Jane},\n  year = {2020},\n  journal = {Feline Studies}\n}\n');
  const env = asAnotherUser();
  const before = fileHashes(join(thesis, '.paper'));

  const status = runCli(['status'], notes, env);
  assert.equal(status.status, 2, status.stdout + status.stderr);
  assert.match(status.stdout, /no active paper/, status.stdout);
  assert.ok(status.stdout.includes(`the paper in ${realpathSync(thesis)} is not used from folders below it (it belongs to another user)`), `status names the paper above\n${status.stdout}`);

  const add = runCli(['add', 'refs.bib', '--offline'], notes, env);
  assert.equal(add.status, 2, add.stdout + add.stderr);
  assert.ok(add.stderr.includes(`the paper in ${realpathSync(thesis)} is not used`), `add names the paper above\n${add.stderr}`);
  assert.equal(existsSync(join(notes, '.paper')), false, 'add started no paper in notes');

  const bare = runCli([], notes, env);
  assert.equal(bare.status, 2, bare.stdout + bare.stderr);
  assert.equal(existsSync(join(notes, '.paper')), false, 'bare pensmith started no paper in notes');
  assert.deepEqual(fileHashes(join(thesis, '.paper')), before, 'nothing in the paper above changed');

  const made = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], notes, env);
  assert.equal(made.status, 0, made.stdout + made.stderr);
  assert.ok(existsSync(join(notes, '.paper', 'STATE.json')), 'new starts a paper in notes');
  assert.ok(made.stderr.includes(`the paper in ${realpathSync(thesis)} is not used`), `new says which paper it does not use\n${made.stderr}`);
  assert.doesNotMatch(made.stderr, /refused|WARN/, made.stderr);

  // The current folder's own .paper/ is used whoever owns it.
  const own = runCli(['status'], thesis, env);
  assert.equal(own.status, 0, own.stdout + own.stderr);
  assert.match(own.stdout, /paper: Paper \(paper-stages\)/);
});

/** A paper as a first `new` leaves it when it stops at its model step (.gitignore, PROJECT.md, an empty SESSION.log), with `notes/` in it. */
function startedWithNoAnswers(): string {
  const p = tmp('no-answers');
  mkdirSync(join(p, '.paper'));
  writeFileSync(join(p, '.paper', '.gitignore'), '*.local\nsources/\n');
  writeFileSync(join(p, '.paper', 'PROJECT.md'), '# Attention\n\n## Assignment\n\nWrite a 2000-word essay on attention mechanisms.\n');
  writeFileSync(join(p, '.paper', 'SESSION.log'), '');
  mkdirSync(join(p, 'notes'));
  return p;
}

test('a paper whose first new stopped before its answers is found from a subfolder and from inside .paper/', () => {
  const p = startedWithNoAnswers();
  const notes = join(p, 'notes');

  const status = runCli(['status'], notes);
  assert.equal(status.status, 2, status.stdout + status.stderr);
  assert.ok(status.stdout.includes(`the paper in ${realpathSync(p)} was started and has no answers yet`), status.stdout);
  assert.ok(status.stdout.includes(`run \`pensmith new\` in ${realpathSync(p)}`), status.stdout);

  const bare = runCli([], notes);
  assert.equal(bare.status, 2, bare.stdout + bare.stderr);
  assert.equal(existsSync(join(notes, '.paper')), false, 'bare pensmith started no paper in notes');

  const hook = runHook({ processCwd: notes, stdin: hookInput(notes), env: { PENSMITH_NO_LLM: '1' } });
  assert.equal(hook.status, 0, hook.stderr);
  assert.match(hook.stdout, /pensmith academic-paper workspace/, 'a session opened in notes is told about the paper');

  const inside = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], join(p, '.paper'));
  assert.equal(inside.status, 0, inside.stdout + inside.stderr);
  assert.ok(existsSync(join(p, '.paper', 'STATE.json')), 'new run inside .paper/ works on the paper');
  assert.equal(existsSync(join(p, '.paper', '.paper')), false, 'no .paper/.paper/ was made');
});

test('a first new that stopped at its model step leaves a paper a subfolder finds', () => {
  // Where `new` stops without a key changes once intake runs through the
  // action stream; the paper built by hand above keeps the rule tested then.
  const p = tmp('stopped');
  writeFileSync(join(p, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const first = runCli(['new'], p, { PENSMITH_NO_LLM: '' });
  assert.equal(first.status, 1, first.stdout + first.stderr);
  mkdirSync(join(p, 'notes'));
  const status = runCli(['status'], join(p, 'notes'));
  assert.equal(status.status, 2, status.stdout + status.stderr);
  assert.ok(status.stdout.includes(`the paper in ${realpathSync(p)}`), `status names the paper\n${status.stdout}`);
  assert.doesNotMatch(status.stdout, /no active paper/, status.stdout);
});

// ---- a request for a particular step, and a submit, below a paper the search passed over ----
//
// `next --json` with no flag is the one command that goes on there: it hands
// out the next step of the folder it runs in, which asks the folder's own
// intake questions (and, where the folder holds an assignment file, keeps that
// assignment in a `.paper/` of its own, as `pensmith new` does), and takes
// nothing from the paper above. The
// flags that ask for a named step (`--redo`, `--retry`) and `submit`, which
// hands in an answer to an action of the paper above, are about that paper,
// and a run below it that answered them would answer about a folder that is
// no paper.

/**
 * The work a paper's open action is for, and the stage of the journey whose
 * paper hands it out: a section's draft or plan, and the outline, which is the
 * paper's own work and has no section. `submit` takes the action's id and
 * nothing of its role, so a refusal that looked at the role would pass for one
 * kind of work only.
 */
const OPEN_WORK = [
  { who: 'the drafter', stage: 'a section planned', role: 'section-drafter' },
  { who: 'the planner', stage: 'a section not planned', role: 'section-planner' },
  { who: 'the outline author', stage: 'researched, no outline yet', role: 'outline-author' },
] as const;

/** A paper at `work`'s stage, and the id of the action handed out for it from the paper's own folder, run with `envFor(root)`. */
async function paperWithAnOpenAction({ stage, role }: (typeof OPEN_WORK)[number], envFor: (root: string) => Record<string, string>): Promise<{ root: string; id: string }> {
  const at = JOURNEY.find((s) => s.name === stage);
  assert.ok(at, `the journey has the stage ${stage}`);
  const root = await at.build();
  const issued = runCli(['next', '--json'], root, { ...envFor(root), ...INSIDE_CLAUDE_CODE, PENSMITH_NO_LLM: '' });
  assert.equal(issued.status, 0, issued.stdout + issued.stderr);
  const action = (JSON.parse(issued.stdout) as { action: { type: string; id: string; role?: string } }).action;
  assert.equal(action.type, 'agent', issued.stdout);
  assert.equal(action.role, role, issued.stdout);
  return { root, id: action.id };
}

// The paper above is the home folder's own, or the CLI takes itself for someone else, which leaves the paper above not its user's.
for (const [owner, why, envOf] of [
  ['the home folder', 'it is the home folder’s own', (root: string) => ({ HOME: root, USERPROFILE: root })],
  ['another user', 'it belongs to another user', () => asAnotherUser()],
] as const) {
  for (const work of OPEN_WORK) {
    test(`a request for a named step and a submit are refused below a paper the search passed over (${owner}) that has ${work.who}'s work open, in both tiers, as every other verb is`, { skip: owner === 'another user' && process.platform === 'win32' ? 'Windows has no user ids' : false }, async () => {
      const { root, id } = await paperWithAnOpenAction(work, envOf);
      const env = envOf(root);
      const below = join(root, 'np', 'sub');
      mkdirSync(below, { recursive: true });
      const before = fileHashes(join(root, '.paper'));
      // Every request is run in both tiers: a branch that handled one flag or `submit --dry-run` ahead of the refusal, for one host only, would answer about a folder that is no paper.
      // Only the remedy the refusal ends with is the host's own.
      const dir = realpathSync(root);
      const requests = [['next', '--json', '--retry'], ['next', '--json', '--redo', '1'], ['next', '--json', '--replan', '1'], ['next', '--json', '--ack', '1', 'a2020'], ['submit', id], ['submit', id, '--dry-run']];
      for (const [tier, host, remedy] of [
        ['in a terminal', {}, `Run pensmith in ${dir} to work on it`],
        ['inside Claude Code', INSIDE_CLAUDE_CODE, `Open Claude Code in ${dir} to work on it`],
      ] as const) {
        for (const args of requests) {
          const label = `${tier}: pensmith ${args.join(' ')}`;
          const r = runCli([...args], below, { ...env, ...host, PENSMITH_NO_LLM: '' });
          assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
          assert.equal(r.stdout, '', `${label}: nothing on stdout\n${r.stdout}`);
          assert.ok(r.stderr.includes(`the paper in ${dir} is not used from folders below it (${why})`), `${label}: the refusal names the paper above and why\n${r.stderr}`);
          assert.ok(r.stderr.includes(remedy), `${label}: the remedy is the host's own\n${r.stderr}`);
          assert.equal(existsSync(join(below, '.paper')), false, `${label}: no paper was started below`);
        }
      }
      assert.deepEqual(fileHashes(join(root, '.paper')), before, 'nothing in the paper above changed');
      // The plain request goes on as before: it hands out this folder's own next step.
      const plain = runCli(['next', '--json'], below, { ...env, ...INSIDE_CLAUDE_CODE, PENSMITH_NO_LLM: '' });
      assert.equal(plain.status, 0, plain.stdout + plain.stderr);
      assert.notEqual(realpathSync((JSON.parse(plain.stdout) as { paper: string }).paper), realpathSync(root), `next --json took the paper above\n${plain.stdout}`);
    });
  }
}

// The one `submit` that is about the folder it is run in: the answers to the questions that start a paper there. The folder below
// a paper the search passed over is no paper yet, so its first question is the paper's own, and the answers to it are taken in.
for (const [owner, why, envOf] of [
  ['the home folder', 'it is the home folder’s own', (root: string) => ({ HOME: root, USERPROFILE: root })],
  ['another user', 'it belongs to another user', () => asAnotherUser()],
] as const) {
  test(`the answers to the questions that start a paper are taken in below a paper the search passed over (${owner}), and start a paper of their own there`, { skip: owner === 'another user' && process.platform === 'win32' ? 'Windows has no user ids' : false }, async () => {
    const above = await JOURNEY.find((s) => s.name === 'a section drafted')!.build();
    const env = { ...envOf(above), ...INSIDE_CLAUDE_CODE };
    const below = join(above, 'np', 'sub');
    mkdirSync(below, { recursive: true });
    const before = fileHashes(join(above, '.paper'));
    const asked = runCli(['next', '--json'], below, env);
    assert.equal(asked.status, 0, asked.stdout + asked.stderr);
    const action = (JSON.parse(asked.stdout) as { action: ConverseAction }).action;
    assert.equal(action.type, 'converse', asked.stdout);
    assert.ok(realpathSync(action.answers_file.replace(/\.paper.*$/, '')) === realpathSync(below), `the answers go to this folder's own work folder: ${action.answers_file}`);
    answerConverse(action, { assignment: 'Write about tidal energy.' });
    const taken = runCli(['submit', action.id], below, env);
    assert.equal(taken.status, 0, `${why}\n${taken.stdout}${taken.stderr}`);
    assert.deepEqual(JSON.parse(taken.stdout), { accepted: true, answered: 1, open: 6 }, 'the assignment is taken, and the six questions the paper is asked next are still open');
    assert.ok(existsSync(join(below, '.paper', 'PROJECT.md')), 'the assignment is kept in a paper of this folder');
    assert.deepEqual(fileHashes(join(above, '.paper')), before, 'nothing in the paper above changed');
  });
}

// A flag between `submit` and the id changes nothing about which action the id names: the dispatcher's own flags (`--offline`,
// `--yolo`) are read out of the words before the id is looked at.
test('the answers to the questions that start a paper are taken in below a paper the search passed over when a flag comes before the id', async () => {
  const above = await JOURNEY.find((s) => s.name === 'a section drafted')!.build();
  const env = { HOME: above, USERPROFILE: above, ...INSIDE_CLAUDE_CODE };
  const before = fileHashes(join(above, '.paper'));
  for (const [i, flags] of [['--offline'], ['--yolo'], ['--offline', '--yolo']].entries()) {
    const below = join(above, `np${i}`, 'sub');
    mkdirSync(below, { recursive: true });
    const asked = runCli(['next', '--json'], below, env);
    assert.equal(asked.status, 0, asked.stdout + asked.stderr);
    const action = (JSON.parse(asked.stdout) as { action: ConverseAction }).action;
    assert.equal(action.type, 'converse', asked.stdout);
    answerConverse(action, { assignment: 'Write about tidal energy.' });
    const taken = runCli(['submit', ...flags, action.id], below, env);
    assert.equal(taken.status, 0, `submit ${flags.join(' ')} <id>\n${taken.stdout}${taken.stderr}`);
    assert.deepEqual(JSON.parse(taken.stdout), { accepted: true, answered: 1, open: 6 }, `submit ${flags.join(' ')} <id>`);
    assert.ok(existsSync(join(below, '.paper', 'PROJECT.md')), `submit ${flags.join(' ')} <id>: the assignment is kept in a paper of this folder`);
  }
  assert.deepEqual(fileHashes(join(above, '.paper')), before, 'nothing in the paper above changed');
});

