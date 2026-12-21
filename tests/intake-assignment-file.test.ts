// tests/intake-assignment-file.test.ts — `pensmith new` reads only the assignment meant, and only as text.
//
// Without --from, intake takes an assignment.txt / .md / .pdf from the
// project folder. That file can be a symbolic link in a folder someone else
// shared, and the link was followed out of the project: assignment.md ->
// ~/.aws/credentials put the secret in .paper/PROJECT.md,
// INTAKE.pending.json and stdout, and inside Claude Code the model read it.
// Now a link that leaves the project folder, and anything that is not a
// regular file once resolved, is refused (exit 2) before anything is read or
// written; `--from` names a file on purpose and is read as it is.
//
// Every assignment that is not a PDF is read as bytes and must be text: a
// Word file's zip bytes were kept as the assignment and the six questions
// asked as if it had one. And an empty text file is called empty, never "a
// scanned or image-only file".

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertAssignmentFileIsMeant } from '../bin/lib/intake-request.js';
import { readAssignment } from '../bin/lib/intake-record.js';
import { isolatedCliEnv, type CliStreams } from './lib/cli-env.js';
import { runCli } from './lib/export-fixture.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');
const SECRET = 'PROBE-SECRET-VALUE';

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `pensmith-assignment-file-${prefix}-`));
}

/** A folder outside any project holding a `credentials` file with a secret in it; the file's path. */
function outsideCredentials(): string {
  const file = join(tmp('outside'), 'credentials');
  writeFileSync(file, `[default]\naws_secret_access_key = ${SECRET}\n`);
  return file;
}

/** The real CLI in `cwd` as a child with no model, for a run `runCli` cannot make: `opts` hold the standard input or the timeout and the signal that ends it. */
function spawnCli(args: string[], cwd: string, opts: { input?: string | Buffer; stdio?: ['ignore', 'pipe', 'pipe']; timeout: number; killSignal?: NodeJS.Signals }): SpawnSyncReturns<string> {
  return spawnSync(process.execPath, ['--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd,
    env: isolatedCliEnv({ ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: undefined, PENSMITH_NO_LLM: '1', PENSMITH_TEST_CASSETTES: '1' }),
    encoding: 'utf8',
    ...opts,
  });
}

/** What a run printed. */
const printed = (r: CliStreams): string => r.stdout + r.stderr;

/** The run was refused (exit 2) with one clean message, not a stack trace, and printed no secret. */
function assertRefused(r: CliStreams): void {
  assert.equal(r.status, 2, printed(r));
  assert.doesNotMatch(printed(r), /\n\s+at /, `a refusal, not a stack trace:\n${printed(r)}`);
  assert.ok(!printed(r).includes(SECRET), `the linked file's text was printed:\n${printed(r)}`);
}

// ── a link out of the project folder ──

const LINK_NAMES = ['assignment.md', 'assignment.pdf'];
const MODES: Array<[string, string[], Record<string, string>]> = [
  ['plain new', ['new'], {}],
  ['new --answers', ['new', '--answers', INTAKE_ANSWERS_JSON], {}],
  ['new inside Claude Code', ['new'], { CLAUDECODE: '1' }],
  ['new --answers inside Claude Code', ['new', '--answers', INTAKE_ANSWERS_JSON], { CLAUDECODE: '1' }],
];

for (const name of LINK_NAMES) {
  for (const [mode, args, env] of MODES) {
    test(`${name} linked out of the project is refused before it is read: ${mode}`, () => {
      const root = tmp('link-out');
      symlinkSync(outsideCredentials(), join(root, name));
      const r = runCli(args, root, env);
      assertRefused(r);
      assert.match(r.stderr, new RegExp(`${name.replace('.', '\\.')} is a symbolic link that leads out of the project folder`), printed(r));
      assert.match(r.stderr, /--from/, 'it says how to name the file on purpose');
      assert.equal(existsSync(join(root, '.paper')), false, 'nothing is written under .paper/');
    });
  }
}

test('a link that stays inside the project folder is read', () => {
  const root = tmp('link-in');
  mkdirSync(join(root, 'course'));
  writeFileSync(join(root, 'course', 'prompt.md'), 'Write about the islands of Konigsberg. INSIDE-LINK-TEXT\n');
  symlinkSync(join('course', 'prompt.md'), join(root, 'assignment.md'));
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, printed(r));
  assert.match(readAssignment(root) ?? '', /INSIDE-LINK-TEXT/);
});

test('an explicit --from naming a link out is read, because the user named it', () => {
  const root = tmp('from-link');
  symlinkSync(outsideCredentials(), join(root, 'assignment.md'));
  const r = runCli(['new', '--from', 'assignment.md', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, printed(r));
  assert.match(readAssignment(root) ?? '', new RegExp(SECRET));
});

test('--from another file is not stopped by a planted link beside it', () => {
  const root = tmp('from-beside');
  symlinkSync(outsideCredentials(), join(root, 'assignment.md'));
  writeFileSync(join(root, 'real.txt'), 'Write about the real prompt. REAL-PROMPT-TEXT\n');
  const r = runCli(['new', '--from', 'real.txt', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, printed(r));
  assert.match(readAssignment(root) ?? '', /REAL-PROMPT-TEXT/);
  assert.doesNotMatch(readAssignment(root) ?? '', new RegExp(SECRET));
});

test('a link that leads nowhere is refused cleanly', () => {
  const root = tmp('dangling');
  symlinkSync(join(tmp('gone'), 'missing.md'), join(root, 'assignment.md'));
  const r = runCli(['new'], root);
  assertRefused(r);
  assert.match(r.stderr, /assignment\.md/, printed(r));
  assert.match(r.stderr, /--from/, printed(r));
  assert.equal(existsSync(join(root, '.paper')), false);
});

test('a folder named assignment.md is refused cleanly, naming --from', () => {
  const root = tmp('folder');
  mkdirSync(join(root, 'assignment.md'));
  const r = runCli(['new'], root);
  assertRefused(r);
  assert.match(r.stderr, /assignment\.md is not a regular file \(it is a folder\)/, printed(r));
  assert.match(r.stderr, /--from/, printed(r));
  assert.equal(existsSync(join(root, '.paper')), false);
});

test('a named pipe called assignment.txt is refused, not waited on', { skip: process.platform === 'win32' }, () => {
  const root = tmp('fifo');
  const made = spawnSync('mkfifo', [join(root, 'assignment.txt')]);
  assert.equal(made.status, 0, String(made.stderr));
  // Opening a pipe nobody writes to blocks the process where it stands, and a
  // blocked process ignores SIGTERM: runCli's timeout could not end it.
  const r = spawnCli(['new'], root, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20_000, killSignal: 'SIGKILL' });
  assert.equal(r.signal, null, `the read of a pipe nobody writes to waited until it was killed:\n${r.stdout}${r.stderr}`);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /assignment\.txt is not a regular file/, r.stderr);
  assert.match(r.stderr, /--from/, r.stderr);
  assert.equal(existsSync(join(root, '.paper')), false);
});

// A link whose real path cannot be resolved must not pass as a link that
// stays inside: where the resolver fails but stat succeeds (some Windows
// volumes and network drives), the file would be read from wherever it
// leads. No link on a POSIX disk does both, so the resolver is a parameter
// here and the test gives it one that fails.
test('a link whose real path cannot be resolved is refused as one that cannot be read, never read', () => {
  const root = tmp('unresolvable');
  mkdirSync(join(root, 'course'));
  writeFileSync(join(root, 'course', 'prompt.md'), 'Write about the islands of Konigsberg.\n');
  const link = join(root, 'assignment.md');
  symlinkSync(join('course', 'prompt.md'), link);
  const failing = (): string => { throw Object.assign(new Error('no such file or directory'), { code: 'EIO' }); };
  assert.throws(() => assertAssignmentFileIsMeant(root, link, failing), /assignment\.md cannot be read \(EIO\), so it was not used\. Pass the file you mean with --from/);
  // The same link resolves and stays inside with the real resolver.
  assert.doesNotThrow(() => assertAssignmentFileIsMeant(root, link));
  // A link that leads out is still refused for that.
  const out = join(root, 'assignment.txt');
  symlinkSync(outsideCredentials(), out);
  assert.throws(() => assertAssignmentFileIsMeant(root, out), /assignment\.txt is a symbolic link that leads out of the project folder/);
});

// The check must look at the file lstat and stat looked at. A `..` after a
// link goes, through the OS, to the link target's parent; collapsing it as
// text first resolved a different file (root/a/assignment.md, inside the
// project) from the one examined (root/assignment.md, a link out), and the
// leads-out guard passed. findAssignmentFile normalizes with path.join,
// so the CLI cannot reach this; the exported function can be called with a
// file as typed.
test('a `..` after a link in the file path does not hide a link that leads out', () => {
  const root = tmp('dotdot-after-link');
  mkdirSync(join(root, 'a'));
  mkdirSync(join(root, 'b'));
  symlinkSync(join(root, 'b'), join(root, 'a', 'lnk'));
  // root/a/lnk/../assignment.md is root/assignment.md to the OS: a link out.
  symlinkSync(outsideCredentials(), join(root, 'assignment.md'));
  // The file a textual reading of the same path names: a regular file inside.
  writeFileSync(join(root, 'a', 'assignment.md'), 'Write about the plain prompt.\n');
  const typed = `${root}/a/lnk/../assignment.md`;
  assert.throws(() => assertAssignmentFileIsMeant(root, typed), /assignment\.md is a symbolic link that leads out of the project folder/);
  // The same file spelled without the link is refused for the same reason,
  assert.throws(() => assertAssignmentFileIsMeant(root, join(root, 'assignment.md')), /leads out of the project folder/);
  // and the plain file inside is still accepted.
  assert.doesNotThrow(() => assertAssignmentFileIsMeant(root, join(root, 'a', 'assignment.md')));
});

test('a link that leads out is refused even beside a plain assignment.txt, which would sort after it', () => {
  const root = tmp('beside-plain');
  symlinkSync(outsideCredentials(), join(root, 'assignment.md'));
  writeFileSync(join(root, 'assignment.txt'), 'Write about the plain prompt.\n');
  const r = runCli(['new'], root);
  assertRefused(r);
  assert.match(r.stderr, /assignment\.md is a symbolic link that leads out/, printed(r));
  assert.equal(existsSync(join(root, '.paper')), false);
});

// ── the assignment is text ──

/** Written as `name` in a new project folder: `new --from name` is refused, and nothing is written. */
function assertNotText(name: string, bytes: Buffer): void {
  const root = tmp('not-text');
  writeFileSync(join(root, name), bytes);
  const r = runCli(['new', '--from', name, '--answers', INTAKE_ANSWERS_JSON], root);
  assertRefused(r);
  assert.match(r.stderr, /not a text file/, printed(r));
  assert.match(r.stderr, /\.txt, \.md or \.pdf/, 'it says what to save the assignment as');
  assert.equal(existsSync(join(root, '.paper')), false, 'nothing is written under .paper/');
}

const NOT_TEXT: Array<[string, string, Buffer]> = [
  ['a Word file (a zip)', 'assignment.docx', Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from([0x14, 0x00, 0x06, 0x00, 0x08, 0x00])])],
  ['an old Word file (OLE)', 'assignment.doc', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])],
  ['a Rich Text file', 'assignment.rtf', Buffer.from('{\\rtf1\\ansi\\deff0 Write about the islands.}')],
  ['text with a NUL byte', 'assignment.txt', Buffer.from('Write about\0the islands.')],
  ['UTF-16 text', 'assignment.txt', Buffer.from([0xff, 0xfe, 0x00])],
  ['bytes that are not UTF-8', 'assignment.txt', Buffer.from([0x57, 0xff, 0x72, 0xfe])],
];
for (const [what, name, bytes] of NOT_TEXT) {
  test(`new --from ${what} is refused as not text, and nothing is written`, () => assertNotText(name, bytes));
}

test('an assignment.txt found in the folder is read as text too', () => {
  const root = tmp('found-binary');
  writeFileSync(join(root, 'assignment.txt'), Buffer.from([0x57, 0xff, 0x72, 0xfe]));
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assertRefused(r);
  assert.match(r.stderr, /not a text file/, printed(r));
  assert.equal(existsSync(join(root, '.paper')), false);
});

/** `new` with `args` in `cwd` and `input` on its standard input (a closed one is not read the same way on every system). */
function runWithStdin(args: string[], cwd: string, input: string | Buffer): CliStreams {
  const r = spawnCli(args, cwd, { input, timeout: 120_000 });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

test('the standard input is read as text too', () => {
  const root = tmp('stdin');
  const r = runWithStdin(['new', '--from', '-', '--answers', INTAKE_ANSWERS_JSON], root, Buffer.from('PK\x03\x04\0\0 a zip on the standard input'));
  assert.equal(r.status, 2, printed(r));
  assert.match(r.stderr, /the standard input/, r.stderr);
  assert.match(r.stderr, /not a text file/, r.stderr);
  assert.equal(existsSync(join(root, '.paper')), false);
});

test('a text file with a byte order mark and non-ASCII text is still read', () => {
  const root = tmp('utf8');
  writeFileSync(join(root, 'assignment.txt'), Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('Écrire sur les îles — naïve café.\n', 'utf8')]));
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, printed(r));
  assert.match(readAssignment(root) ?? '', /Écrire sur les îles — naïve café\./);
});

/** The `pending` line `new` printed (exit 3), parsed. */
function pendingSummary(r: CliStreams): string {
  assert.equal(r.status, 3, printed(r));
  return (JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { summary: string }).summary;
}

test('an assignment.txt holding only whitespace is called empty, not a scanned file', () => {
  const root = tmp('blank');
  writeFileSync(join(root, 'assignment.txt'), '  \n\t\n');
  const r = runCli(['new'], root);
  const summary = pendingSummary(r);
  assert.match(summary, /assignment\.txt is empty/, summary);
  assert.doesNotMatch(printed(r), /scanned|image-only/, printed(r));
});

test('an empty standard input is called empty, not a scanned file', () => {
  const root = tmp('empty-stdin');
  const r = runWithStdin(['new', '--from', '-'], root, '');
  const summary = pendingSummary(r);
  assert.match(summary, /the standard input is empty/, summary);
  assert.doesNotMatch(printed(r), /scanned|image-only/, printed(r));
});
