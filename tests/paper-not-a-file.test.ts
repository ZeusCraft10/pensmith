// tests/paper-not-a-file.test.ts — a pipe where a paper file belongs hangs nothing.
//
// A paper folder someone shares (a zip, a tarball) can hold a named pipe where
// pensmith keeps a file. Opening a pipe for writing blocks until something
// reads it, and opening one for reading blocks until something writes, so a
// pipe at SESSION.log, STATE.json or EGRESS.log hung every command, and one at
// STATE.json ignored SIGTERM as well. Inside .paper/ a path that is not a
// regular file is now refused the way a link is: exit 2 and one line. Outside
// it (the user's own files, a standard input named /dev/stdin) nothing changes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs, { closeSync, constants as fsConstants, existsSync, mkdirSync, mkdtempSync, openSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  atomicAppendFile, PaperLinkError, PaperNotAFileError, readFileGuarded, readFileGuardedSync, readFileOrNullSync,
} from '../bin/lib/atomic-write.js';
import { readAssignment } from '../bin/lib/intake-record.js';
import { runCli, type CliRun } from './lib/export-fixture.js';
import { hookInput, runHook } from './lib/hook.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { makePipe, POSIX } from './lib/named-pipe.js';
import { outlineWaiting, paper } from './lib/paper-stages.js';
import { newPaper, sectionDir } from './lib/planned-paper.js';
import { citingDraft, VISIBLE_ISLANDS_BIB, writtenSection } from './lib/verify-cli.js';

// A run that outlives this was stuck in a blocking open. mkfifo is part of the
// base system on Linux and macOS; Windows has no such pipe in a folder.
const LIMIT_MS = 15_000;

/** Replace `.paper/<name>` of the paper at `root` with a named pipe nobody reads or writes. */
function pipeAt(root: string, name: string): string {
  const file = join(root, '.paper', name);
  rmSync(file, { force: true });
  makePipe(file);
  return file;
}

/** The run ended by itself, not by the time limit. */
function endedByItself(r: CliRun, what: string): void {
  assert.equal(r.signal, null, `${what} outlived ${LIMIT_MS} ms and was killed; it printed:\n${r.stdout}${r.stderr}`);
}

function run(args: string[], root: string, env: Record<string, string> = {}): CliRun {
  return runCli(args, root, env, { timeoutMs: LIMIT_MS });
}

/** The error is the refusal of a read or write (`op`) of `file`, which is not a regular file. */
const refusedAs = (file: string, op: 'read' | 'write') => (e: unknown): boolean =>
  e instanceof PaperNotAFileError && e.message.includes(file) && e.message.includes(`refused to ${op} `) && /not a regular file/.test(e.message);

/** A refusal in plain words: exit 2, the file named, and no stack trace. */
function assertRefusedNotAFile(r: CliRun, name: string): void {
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.ok(r.stderr.includes(name), `the refusal names ${name}:\n${out}`);
  assert.match(r.stderr, /not a regular file/, out);
  assert.doesNotMatch(r.stderr, /\n\s+at /, `a refusal, not a stack trace:\n${r.stderr}`);
}

test('a pipe at SESSION.log: status and next --json finish and print what they always print', POSIX, () => {
  const root = paper();
  const control = run(['status'], root);
  assert.equal(control.status, 0, control.stdout + control.stderr);

  pipeAt(root, 'SESSION.log');
  const status = run(['status'], root);
  endedByItself(status, 'status');
  assert.equal(status.status, 0, status.stdout + status.stderr);
  assert.equal(status.stdout, control.stdout);

  const next = run(['next', '--json'], root);
  endedByItself(next, 'next --json');
  assert.equal(next.status, 0, next.stdout + next.stderr);
  const action = JSON.parse(next.stdout) as { action: { type: string } };
  assert.equal(action.action.type, 'run', next.stdout);
});

test('a pipe at SESSION.log: the SessionStart hook finishes and gives its context', POSIX, () => {
  const root = paper();
  pipeAt(root, 'SESSION.log');
  const r = runHook({ processCwd: root, stdin: hookInput(root), projectDir: root, timeoutMs: LIMIT_MS });
  assert.equal(r.status, 0, `the hook ended by itself with exit 0; it printed:\n${r.stdout}${r.stderr}`);
  const frame = JSON.parse(r.stdout) as { hookSpecificOutput: { additionalContext: string } };
  assert.match(frame.hookSpecificOutput.additionalContext, /pensmith academic-paper workspace/);
});

test('a pipe at STATE.json is refused by name with exit 2, and the run ends by itself', POSIX, () => {
  const root = paper();
  pipeAt(root, 'STATE.json');
  const r = run(['status'], root);
  endedByItself(r, 'status');
  assertRefusedNotAFile(r, 'STATE.json');
});

test('a pipe at the root STATE.json of the older layout: status and the SessionStart hook end by themselves', POSIX, () => {
  // The older layout kept STATE.json beside .paper/, outside what is guarded, and
  // a paper with no STATE.json in .paper/ is looked for there. It was read with
  // a plain open, which waits for a writer of a pipe and never returns.
  const root = mkdtempSync(join(tmpdir(), 'pensmith-not-a-file-root-state-'));
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, '.paper', 'LIBRARY.json'), '{"$schemaVersion":1,"entries":[]}\n');
  makePipe(join(root, 'STATE.json'));

  const status = run(['status'], root);
  endedByItself(status, 'status');
  assert.doesNotMatch(status.stderr, /\n\s+at /, `no stack trace:\n${status.stderr}`);

  const hook = runHook({ processCwd: root, stdin: hookInput(root), projectDir: root, timeoutMs: LIMIT_MS });
  assert.equal(hook.status, 0, `the hook ended by itself with exit 0; it printed:\n${hook.stdout}${hook.stderr}`);
});

test('a pipe at the root STATE.json does not stop the paper that has its own STATE.json in .paper/', POSIX, () => {
  const root = paper();
  makePipe(join(root, 'STATE.json'));
  const r = run(['status'], root);
  endedByItself(r, 'status');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

/**
 * A project folder that holds `.paper/` (with a library, as a paper's folder does), kept below
 * another folder named `.paper` or not: `<base>/.paper/essay` and `<base>/essay`. The path of the
 * project's root STATE.json has a `.paper` part in the first, so it is not by the path that the
 * file is told from the paper's own `.paper/STATE.json`.
 */
function projectWithLibrary(below: boolean): string {
  const base = mkdtempSync(join(tmpdir(), 'pensmith-not-a-file-below-'));
  const root = below ? join(base, '.paper', 'essay') : join(base, 'essay');
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'LIBRARY.json'), '{"$schemaVersion":1,"entries":[]}\n');
  return root;
}

for (const [what, put] of [
  ['a pipe', (file: string) => makePipe(file)],
  ['a link leading out of the project', (file: string) => {
    const outside = join(mkdtempSync(join(tmpdir(), 'pensmith-not-a-file-outside-')), 'STATE.json');
    writeFileSync(outside, '{}\n');
    symlinkSync(outside, file);
  }],
] as const) {
  test(`${what} at the root STATE.json of a paper kept below another .paper folder is no state, as in any other folder: not refused`, POSIX, () => {
    const elsewhere = projectWithLibrary(false);
    const below = projectWithLibrary(true);
    put(join(elsewhere, 'STATE.json'));
    put(join(below, 'STATE.json'));
    for (const args of [['next', '--json'], ['outline', '--dry-run'], ['status']]) {
      const control = run(args, elsewhere);
      const r = run(args, below);
      endedByItself(r, args.join(' '));
      assert.doesNotMatch(r.stdout + r.stderr, /not a regular file|symbolic link|WARN|REFUSED|\n\s+at /, `pensmith ${args.join(' ')} refuses the root file:\n${r.stdout}${r.stderr}`);
      assert.equal(r.status, control.status, `pensmith ${args.join(' ')} ends as it does in a folder with no .paper above it:\n${r.stdout}${r.stderr}`);
    }
    // What the control shows is that the file is no state, not that the command is refused.
    assert.equal(run(['next', '--json'], below).status, 0);
    assert.equal(run(['outline', '--dry-run'], below).status, 0);
  });
}

test('a pipe at the .paper/STATE.json of a paper kept below another .paper folder is still refused by name', POSIX, () => {
  // The paper's own STATE.json is the file that is guarded, wherever the paper is kept.
  const root = projectWithLibrary(true);
  makePipe(join(root, '.paper', 'STATE.json'));
  for (const args of [['next', '--json'], ['outline', '--dry-run']]) {
    const r = run(args, root);
    endedByItself(r, args.join(' '));
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /not a regular file/, r.stderr);
  }
});

test('a pipe at LIBRARY.json: the drafter is not issued, and the refusal names the pipe (a damaged library is another stop)', POSIX, async () => {
  const root = await newPaper();
  const library = join(root, '.paper', 'LIBRARY.json');
  rmSync(library);
  makePipe(library);
  const r = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  endedByItself(r, 'next --json');
  assertRefusedNotAFile(r, 'LIBRARY.json');
  assert.equal(r.stdout, '', 'no action is handed out');
  assert.ok(!existsSync(join(root, '.paper', 'work')) && !existsSync(join(root, '.paper', 'actions')), 'nothing was issued');
});

test('a LIBRARY.json that is damaged, not a pipe, is still the stop that asks for a repair', async () => {
  const root = await newPaper();
  writeFileSync(join(root, '.paper', 'LIBRARY.json'), '{ not json');
  const r = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const stop = (JSON.parse(r.stdout) as { action: { type: string; code: string } }).action;
  assert.deepEqual([stop.type, stop.code], ['stop', 'library_unreadable']);
});

/** The action `next --json` hands out inside Claude Code for the planned paper at `root`. */
function issued(root: string): { id: string; brief: string; output: string; folder: string } {
  const r = run(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const a = (JSON.parse(r.stdout) as { action: { type: string; id: string; brief: string; output: string; section: { folder: string } } }).action;
  assert.equal(a.type, 'agent', r.stdout);
  return { id: a.id, brief: a.brief, output: a.output, folder: a.section.folder };
}

// What the action store, the work folder and the draft hold is read by `submit`
// and by the next step; a pipe in any of them must end in a refusal, not a wait.
for (const [what, plant] of [
  ['the action record', (root: string, a: ReturnType<typeof issued>) => join(root, '.paper', 'actions', 'sections', a.folder, `${a.id}.json`)],
  ['the brief', (_root: string, a: ReturnType<typeof issued>) => a.brief],
  ['the section DRAFT.md', (root: string) => join(sectionDir(root, 1, 'arrays'), 'DRAFT.md')],
] as const) {
  test(`a pipe at ${what} of an issued action: submit is refused by name and ends by itself`, POSIX, async () => {
    const root = await newPaper();
    const a = issued(root);
    const file = plant(root, a);
    rmSync(file, { force: true });
    makePipe(file);
    const r = run(['submit', a.id], root, INSIDE_CLAUDE_CODE);
    endedByItself(r, 'submit');
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.ok(r.stderr.includes(file), `the refusal names ${file}:\n${r.stderr}`);
    assert.match(r.stderr, /not a regular file/, r.stderr);
    assert.doesNotMatch(r.stderr, /\n\s+at /, 'a refusal, not a stack trace');
  });
}

test('a pipe where the decision waiting for the user is kept: gate answer and next --json are refused by name and end by themselves', POSIX, async () => {
  const { root, record } = await outlineWaiting();
  const file = join(root, '.paper', 'gates', 'outline.json');
  rmSync(file);
  makePipe(file);
  for (const args of [['gate', 'answer', record.ref, 'Approve'], ['next', '--json']]) {
    const r = run(args, root, INSIDE_CLAUDE_CODE);
    endedByItself(r, args.join(' '));
    assertRefusedNotAFile(r, 'outline.json');
  }
});

test('a pipe at ACTIONS.log: next --json, which must record the step it hands out, refuses by name and ends', POSIX, () => {
  const root = paper();
  pipeAt(root, 'ACTIONS.log');
  const r = run(['next', '--json'], root);
  endedByItself(r, 'next --json');
  assertRefusedNotAFile(r, 'ACTIONS.log');
});

test('a link inside .paper/ that leads to a pipe is refused the same way', POSIX, () => {
  const root = paper();
  const pipe = pipeAt(root, 'state.pipe');
  rmSync(join(root, '.paper', 'STATE.json'));
  symlinkSync(pipe, join(root, '.paper', 'STATE.json'));
  const r = run(['status'], root);
  endedByItself(r, 'status');
  assertRefusedNotAFile(r, 'STATE.json');
});

test('a pipe at EGRESS.log: the request that cannot be logged is not sent, the refusal is one line, and the run ends', POSIX, () => {
  const { root } = writtenSection(citingDraft(['islands']), VISIBLE_ISLANDS_BIB('islands'));
  pipeAt(root, 'EGRESS.log');
  const r = run(['verify', '1'], root);
  endedByItself(r, 'verify');
  const out = r.stdout + r.stderr;
  assert.notEqual(r.status, 0, out);
  const said = out.split('\n').filter((l) => l.includes('EGRESS.log'));
  assert.equal(said.length, 1, `one line names EGRESS.log:\n${out}`);
  assert.match(said[0]!, /was not sent: its line could not be written to \S*EGRESS\.log/, said[0]);
  assert.doesNotMatch(out, /\n\s+at /, 'no stack trace');
});

test('a pipe is still read where the user names one outside .paper/: --from takes an assignment from a named pipe', POSIX, () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-not-a-file-from-'));
  const fifo = join(root, 'assignment.fifo');
  makePipe(fifo);
  // The writer waits for the CLI to open the pipe for reading, in a process of its own.
  const writer = spawn('sh', ['-c', 'printf "%s\\n" "$ASSIGNMENT" > "$FIFO"'], {
    env: { ...process.env, FIFO: fifo, ASSIGNMENT: 'Write a 2000-word essay on the migration of lapwings.' },
    stdio: 'ignore',
  });
  try {
    const r = run(['new', '--from', fifo, '--answers', INTAKE_ANSWERS_JSON], root);
    endedByItself(r, 'new --from a pipe');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(readAssignment(root) ?? '', /migration of lapwings/);
  } finally {
    writer.kill('SIGKILL');
  }
});

test('a pipe that something reads is refused when it is opened for an append, by what it is', POSIX, async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-not-a-file-append-'));
  mkdirSync(join(root, '.paper'));
  const pipe = pipeAt(root, 'SESSION.log');
  // With a reader the open succeeds at once, so only a check of the opened file can tell.
  const reader = openSync(pipe, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  try {
    await assert.rejects(atomicAppendFile(pipe, 'a line\n'), (e: unknown) => refusedAs(pipe, 'write')(e) && e instanceof PaperLinkError);
  } finally {
    closeSync(reader);
  }
});

test('every guarded reader still reads a file in .paper/, says what a folder is and says what a missing file is', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-not-a-file-readers-'));
  const dotPaper = join(root, '.paper');
  mkdirSync(join(dotPaper, 'inside'), { recursive: true });
  writeFileSync(join(dotPaper, 'ok.md'), 'ok\n');
  assert.equal(readFileGuardedSync(join(dotPaper, 'ok.md'), 'utf8'), 'ok\n');
  assert.equal(await readFileGuarded(join(dotPaper, 'ok.md'), 'utf8'), 'ok\n');
  // A folder keeps the error it always gave, and a missing file its own.
  assert.throws(() => readFileGuardedSync(join(dotPaper, 'inside')), { code: 'EISDIR' });
  await assert.rejects(readFileGuarded(join(dotPaper, 'inside')), { code: 'EISDIR' });
  assert.throws(() => readFileGuardedSync(join(dotPaper, 'nothing.md')), { code: 'ENOENT' });
  assert.equal(readFileOrNullSync(join(dotPaper, 'nothing.md')), null);
});

test('every guarded reader refuses a socket in .paper/ as not a regular file', POSIX, async () => {
  // A unix socket's path holds 103 bytes on macOS: a short folder name keeps
  // the whole path under it, as the runner's own temp folder is already long.
  const root = mkdtempSync(join(tmpdir(), 'pn-'));
  const socket = join(root, '.paper', 's');
  assert.ok(Buffer.byteLength(socket) < 104, `the socket's path is ${Buffer.byteLength(socket)} bytes, too long for a unix socket: ${socket}`);
  mkdirSync(join(root, '.paper'));
  const server = net.createServer();
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(socket, resolve));
  try {
    const refused = refusedAs(socket, 'read');
    assert.throws(() => readFileGuardedSync(socket), refused);
    assert.throws(() => readFileGuardedSync(socket, 'utf8'), refused);
    await assert.rejects(readFileGuarded(socket), refused);
    // A best-effort reader still refuses it, as it refuses a link out of .paper/.
    assert.throws(() => readFileOrNullSync(socket, 'utf8'), refused);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

/** Run `fn` while every open of one of `files` fails with `code`, as the system's own answer to a file it will not open. */
async function whileOpeningFails(files: string[], code: string, fn: () => Promise<void>): Promise<void> {
  const open = fs.openSync;
  const openAsync = fs.promises.open;
  const fail = (file: string): Error => Object.assign(new Error(`${code}: cannot open '${file}'`), { code, syscall: 'open', path: file });
  Object.assign(fs, {
    openSync: (f: fs.PathLike, ...rest: unknown[]) => {
      if (files.includes(String(f))) throw fail(String(f));
      return (open as (...a: unknown[]) => number)(f, ...rest);
    },
  });
  Object.assign(fs.promises, {
    open: async (f: fs.PathLike, ...rest: unknown[]) => {
      if (files.includes(String(f))) throw fail(String(f));
      return (openAsync as (...a: unknown[]) => Promise<unknown>)(f, ...rest);
    },
  });
  syncBuiltinESMExports();
  try {
    await fn();
  } finally {
    Object.assign(fs, { openSync: open });
    Object.assign(fs.promises, { open: openAsync });
    syncBuiltinESMExports();
  }
}

test('a file in .paper/ that is not a regular file is refused whatever the system calls the failure of its open, and never read as missing', POSIX, async () => {
  // Linux answers the open of a socket with ENXIO. macOS and the BSDs answer
  // with another error, under a name Node may not carry at all, and no run
  // here can make the operating system say it. The reader asks the file.
  const root = mkdtempSync(join(tmpdir(), 'pn-'));
  mkdirSync(join(root, '.paper'));
  const state = pipeAt(root, 'STATE.json');
  const log = pipeAt(root, 'SESSION.log');
  for (const code of ['EOPNOTSUPP', 'ENOTSUP', 'EWHATEVER']) {
    await whileOpeningFails([state, log], code, async () => {
      assert.throws(() => readFileGuardedSync(state), refusedAs(state, 'read'), code);
      assert.throws(() => readFileGuardedSync(state, 'utf8'), refusedAs(state, 'read'), code);
      await assert.rejects(readFileGuarded(state), refusedAs(state, 'read'), code);
      // The best-effort reader must not turn it into "nothing there".
      assert.throws(() => readFileOrNullSync(state, 'utf8'), refusedAs(state, 'read'), code);
      await assert.rejects(atomicAppendFile(log, 'a line\n'), refusedAs(log, 'write'), code);
    });
  }
});

test('an ENXIO from the open of a file in .paper/ is the refusal as not a regular file, even when the path stats as a regular file or is gone by then', POSIX, async () => {
  // ENXIO is what Linux answers to the open of a pipe nobody reads, a socket or
  // a device that is not there. A pipe can be swapped for something else, or
  // taken away, between that failed open and the next look at the path, and
  // the open's answer then must not become a raw ENXIO (exit 1) or, through
  // the best-effort reader, "nothing there": the answer of the open is trusted.
  const root = mkdtempSync(join(tmpdir(), 'pn-'));
  const dotPaper = join(root, '.paper');
  mkdirSync(dotPaper);
  const state = join(dotPaper, 'STATE.json');
  const log = join(dotPaper, 'SESSION.log');
  const gone = join(dotPaper, 'gone.json');
  const goneLog = join(dotPaper, 'gone.log');
  writeFileSync(state, '{}\n');
  writeFileSync(log, '');
  await whileOpeningFails([state, log, gone, goneLog], 'ENXIO', async () => {
    for (const [file, what] of [[state, 'a regular file'], [gone, 'a file that is gone']] as const) {
      const refused = refusedAs(file, 'read');
      assert.throws(() => readFileGuardedSync(file), refused, what);
      assert.throws(() => readFileGuardedSync(file, 'utf8'), refused, what);
      await assert.rejects(readFileGuarded(file), refused, what);
      // The best-effort reader must not turn it into "nothing there".
      assert.throws(() => readFileOrNullSync(file, 'utf8'), refused, what);
    }
    await assert.rejects(atomicAppendFile(log, 'a line\n'), refusedAs(log, 'write'), 'an append to a regular file');
    await assert.rejects(atomicAppendFile(goneLog, 'a line\n'), refusedAs(goneLog, 'write'), 'an append to a file that is gone');
  });
});

test('an open of a file in .paper/ that fails for a reason of its own is still that error, and a file that cannot be opened is read as missing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'pn-'));
  const dotPaper = join(root, '.paper');
  mkdirSync(dotPaper);
  const state = join(dotPaper, 'STATE.json');
  const log = join(dotPaper, 'SESSION.log');
  writeFileSync(state, '{}\n');
  writeFileSync(log, '');
  await whileOpeningFails([state, log], 'EACCES', async () => {
    assert.throws(() => readFileGuardedSync(state), { code: 'EACCES' });
    await assert.rejects(readFileGuarded(state), { code: 'EACCES' });
    assert.equal(readFileOrNullSync(state), null);
    await assert.rejects(atomicAppendFile(log, 'a line\n'), { code: 'EACCES' });
  });
});
