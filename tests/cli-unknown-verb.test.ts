// tests/cli-unknown-verb.test.ts — an unknown first word is an error, not "run the next step".
//
// The dispatcher used to treat any first word it did not recognise as a bare
// `pensmith` call: `pensmith statsu`, the documented `pensmith intake --from
// <file>`, `pensmith export` and `pensmith revise 1` all dropped their flags and
// ran whatever the router picked next (in an empty folder, a new paper). These
// cases drive the real CLI and check both the exit code and that nothing was
// written.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { fileURLToPath } from 'node:url';
import { VERSION } from '../bin/lib/version.generated.js';
import { runCli as runIsolated } from './lib/export-fixture.js';
import { fileHashes } from './lib/files.js';
import { paper } from './lib/paper-stages.js';

const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

interface RunResult { status: number | null; stdout: string; stderr: string; home: string }

function runCli(args: string[], cwd: string, extraEnv: Record<string, string> = {}): RunResult {
  const home = mkdtempSync(join(tmpdir(), 'pensmith-verb-home-'));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const k of ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA']) env[k] = home;
  delete env['ANTHROPIC_API_KEY'];
  delete env['OPENAI_API_KEY'];
  Object.assign(env, extraEnv);
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', home };
}

function emptyDir(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-verb-'));
}

function assertNothingWritten(dir: string, before: string[], r: RunResult): void {
  assert.deepEqual(readdirSync(dir).sort(), before, `the refused command wrote into the folder: ${r.stdout}${r.stderr}`);
  assert.deepEqual(readdirSync(r.home), [], 'the refused command wrote global state');
}

test('unknown verb: a misspelled verb exits 2, suggests the right one, and runs nothing', () => {
  const dir = emptyDir();
  const r = runCli(['statsu'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 2, `expected exit 2; stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stderr, /unknown command 'statsu'/);
  assert.match(r.stderr, /pensmith status/, 'the error must suggest the closest verb');
  assertNothingWritten(dir, [], r);
});

test('unknown verb: a misspelled verb with flags and a section number is still refused', () => {
  const dir = emptyDir();
  const r = runCli(['wrtie', '1', '--yolo'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown command 'wrtie'/);
  assert.match(r.stderr, /pensmith write/);
  assertNothingWritten(dir, [], r);
});

test('unknown verb: a bare number is not a verb', () => {
  const dir = emptyDir();
  const r = runCli(['3'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown command '3'/);
  assertNothingWritten(dir, [], r);
});

test('unknown verb: `revise` points at `plan <N> --revise` instead of running the router', () => {
  const dir = emptyDir();
  const r = runCli(['revise', '1'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /pensmith plan <N> --revise/);
  assertNothingWritten(dir, [], r);
});

test('unknown verb: humanize, score and plagiarism point at `pensmith done`', () => {
  for (const word of ['humanize', 'score', 'plagiarism']) {
    const dir = emptyDir();
    const r = runCli([word], dir, { PENSMITH_NO_LLM: '1' });
    assert.equal(r.status, 2, `${word}: ${r.stderr}`);
    assert.match(r.stderr, new RegExp(`unknown command '${word}'`));
    assert.match(r.stderr, /pensmith done/, `${word}: the hint must name pensmith done`);
    assertNothingWritten(dir, [], r);
  }
});

// done, help, the README, doctor and the honesty report all say that the
// humanizer does not run in this version; the hint for the word a user types
// to ask for it has to say the same, not that humanizing runs inside done.
test('unknown verb: `humanize` says the humanizer does not run in this version, and still names `pensmith done`', () => {
  const dir = emptyDir();
  const r = runCli(['humanize'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 2, `stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stderr, /unknown command 'humanize'/);
  assert.match(r.stderr, /does not run in this version of pensmith/);
  assert.match(r.stderr, /`pensmith done`/);
  assert.doesNotMatch(r.stderr, /Humanizing runs inside/);
  assertNothingWritten(dir, [], r);
});

test('alias: `intake --from <file>` runs `new` and keeps --from', () => {
  const dir = emptyDir();
  const assignment = join(dir, 'assignment.txt');
  writeFileSync(assignment, 'Write a 2000-word essay on tidal energy policy in coastal towns.\n');
  const r = runCli(['intake', '--from', assignment, '--answers', INTAKE_ANSWERS_JSON], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 0, `stdout=${r.stdout} stderr=${r.stderr}`);
  assert.match(r.stdout, /pensmith new: wrote .*INTAKE\.json/, 'the intake verb itself must run');
  const project = readFileSync(join(dir, '.paper', 'PROJECT.md'), 'utf8');
  assert.match(project, /tidal energy policy/, '--from must reach the intake verb');
});

test('alias: `export` runs `done`, not the router', () => {
  const dir = emptyDir();
  const r = runCli(['export', '--format', 'md'], dir, { PENSMITH_NO_LLM: '1' });
  assert.match(r.stdout, /pensmith done: no compiled draft/, `export must run done; stdout=${r.stdout} stderr=${r.stderr}`);
  assert.ok(!existsSync(join(dir, '.paper', 'STATE.json')), 'export must not start a new paper');
  assert.ok(!existsSync(join(dir, '.paper')), 'export must not create .paper/');
});

test('no positional: bare `pensmith` with only flags still asks the router', () => {
  const dir = emptyDir();
  const r = runCli(['--yolo'], dir, { PENSMITH_NO_LLM: '1' });
  // An empty folder routes to `new`, which asks for the assignment (exit 3).
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stdout, /"pending":"intake-questions"/);
});

test('unknown option: a flag pensmith does not have exits 2 instead of starting a paper', () => {
  for (const [flag, suggestion] of [['--verison', /--version/], ['--yollo', /--yolo/], ['--json', null]] as const) {
    const dir = emptyDir();
    const r = runCli([flag], dir, { PENSMITH_NO_LLM: '1' });
    assert.equal(r.status, 2, `${flag}: stdout=${r.stdout} stderr=${r.stderr}`);
    assert.match(r.stderr, new RegExp(`unknown option '${flag}'`), flag);
    if (suggestion) assert.match(r.stderr, suggestion, `${flag}: the error must suggest the closest option`);
    assertNothingWritten(dir, [], r);
  }
});

test('unknown option: an unknown flag next to a real one is still refused', () => {
  const dir = emptyDir();
  const r = runCli(['--yolo', '--dryrun'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown option '--dryrun'/);
  assert.match(r.stderr, /--dry-run/);
  assertNothingWritten(dir, [], r);
});

test('option: `-v` prints the version and runs nothing', () => {
  const dir = emptyDir();
  const r = runCli(['-v'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^\d+\.\d+\.\d+/, `-v must print the version: ${r.stdout}`);
  assertNothingWritten(dir, [], r);
});

// ---- --version means one thing wherever it is typed ----
//
// `compile --version` compiled, `status --version` printed the status, and
// `write 1 --yolo --version` skipped the cost-cap check on its way to the
// verb; a dry run with it ended in a stack trace. Typed anywhere, the flag
// prints the version and runs nothing.

test('--version typed beside a command or a flag prints the version and runs nothing', () => {
  const root = paper();
  const before = fileHashes(join(root, '.paper'));
  for (const args of [
    ['compile', '--version'],
    ['status', '--version'],
    ['compile', '--dry-run', '--version'],
    ['write', '1', '--dry-run', '--version'],
    ['write', '1', '--yolo', '--version'],
    ['--version', '--offline'],
    ['--offline', '--version'],
    ['--version', 'compile'],
    ['submit', 'section-drafter-01-intro-0123abcd', '--version'],
    ['add', 'refs.bib', '--offline', '--version'],
  ]) {
    const r = runIsolated(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 0, `${label}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, `${VERSION}\n`, label);
    assert.equal(r.stderr, '', label);
    assert.deepEqual(fileHashes(join(root, '.paper')), before, `${label} wrote to the paper`);
  }
});

test('--version is the version when it comes first, and a lone -v and --version print the same', () => {
  const dir = emptyDir();
  const long = runCli(['--version'], dir, { PENSMITH_NO_LLM: '1' });
  const short = runCli(['-v'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(long.status, 0, long.stderr);
  assert.equal(long.stdout, `${VERSION}\n`);
  assert.deepEqual([short.status, short.stdout, short.stderr], [long.status, long.stdout, long.stderr]);
});

test('--help asked beside --version is answered with the usage', () => {
  const dir = emptyDir();
  const r = runCli(['compile', '--version', '--help'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /USAGE/);
});

test('--version after -- is a word, not the flag: add reads it as the source it was given', () => {
  const root = paper();
  const r = runIsolated(['add', '--', '--version'], root);
  assert.notEqual(r.stdout, `${VERSION}\n`, 'the version was printed for a word after --');
});

test('a look-alike dash in the place of the command is refused with the flag it looks like', () => {
  const dir = emptyDir();
  const r = runCli(['\u2014dry-run'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /unknown command '\u2014dry-run'/);
  assert.match(r.stderr, /`--dry-run`/, 'it says which flag the word looks like');
  assertNothingWritten(dir, [], r);
});

// What a word typed by mistake can hold is not for the error to repeat whole:
// a pasted paragraph would fill the terminal, and a line break in it would
// break the line a wrapper script shows.
test('a long look-alike word with a line break in it is shown short and on one line, in the place of the command and after it', () => {
  const word = `\u2014${'x'.repeat(80)}\nsecond line`;
  const dir = emptyDir();
  const place = runCli([word], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(place.status, 2, place.stderr);
  assert.doesNotMatch(place.stderr, /second line|x{61}/, `the word is cut short and on one line:\n${place.stderr}`);
  const short = runCli(['\u2014xxxx'], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(place.stderr.split('\n').length, short.stderr.split('\n').length, 'the same lines as for a short word');
  assertNothingWritten(dir, [], place);

  const after = runCli(['compile', word], dir, { PENSMITH_NO_LLM: '1' });
  assert.equal(after.status, 2, after.stderr);
  assert.doesNotMatch(after.stderr, /second line|x{61}/, `the word and the flag it looks like are cut short:\n${after.stderr}`);
  assert.equal(after.stderr.trimEnd().split('\n').length, 1, `one line:\n${after.stderr}`);
  assertNothingWritten(dir, [], after);
});

// The word a refusal quotes is cut to 60 characters as it always was: its first
// 57 and three dots, the cut falling where it falls (a space is not trimmed), and
// a word of 60 or fewer shown whole.
test('a typed word of more than 60 characters is quoted as its first 57 and three dots, in the place of the command and after it', () => {
  const dir = emptyDir();
  const words: [string, string][] = [
    ['y'.repeat(60), 'y'.repeat(60)],
    ['y'.repeat(61), `${'y'.repeat(57)}...`],
    ['y'.repeat(100), `${'y'.repeat(57)}...`],
    [`${'q'.repeat(56)} ${'z'.repeat(30)}`, `${'q'.repeat(56)} ...`],
  ];
  for (const [word, shown] of words) {
    const place = runCli([word], dir, { PENSMITH_NO_LLM: '1' });
    assert.equal(place.status, 2, place.stderr);
    assert.ok(place.stderr.includes(`unknown command '${shown}'.`), `the word as the unknown command:\n${place.stderr}`);
    const after = runCli(['status', word], dir, { PENSMITH_NO_LLM: '1' });
    assert.equal(after.status, 2, after.stderr);
    assert.ok(after.stderr.includes(`'${shown}' is not a word status takes`), `the word as the surplus word:\n${after.stderr}`);
    assertNothingWritten(dir, [], after);
  }
});

// A character outside the Basic Multilingual Plane (an emoji) is two code units. A cut that
// falls between them leaves half of one, which a terminal shows as a replacement character.
test('a typed word is not cut between the two halves of an emoji: the refusal holds no broken character', () => {
  const dir = emptyDir();
  const smile = '\u{1F600}';
  const words: [string, string][] = [
    [`${'a'.repeat(56)}${smile}${'b'.repeat(40)}`, `${'a'.repeat(56)}...`],
    [`${'a'.repeat(55)}${smile}${'b'.repeat(40)}`, `${'a'.repeat(55)}${smile}...`],
  ];
  for (const [word, shown] of words) {
    for (const args of [[word], ['status', word]]) {
      const r = runCli(args, dir, { PENSMITH_NO_LLM: '1' });
      assert.equal(r.status, 2, r.stderr);
      assert.ok(!r.stderr.includes('\uFFFD'), `a broken character in the refusal:\n${r.stderr}`);
      assert.ok(r.stderr.includes(`'${shown}'`), `the word is cut where a whole character ends:\n${r.stderr}`);
    }
  }
});
