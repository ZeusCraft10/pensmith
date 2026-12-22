// tests/global-flags.test.ts — the global flags work in every form the parser takes.
//
// --dry-run, --offline, --estimate, --yolo and --show-prompts were applied
// only when typed exactly as `--dry-run`. citty also reads `--dry-run=true`
// and `--dryRun`, so those reached the verb as a no-op: `research
// --dry-run=true` ran research, and `add <doi> --offline=true` went to the
// network. Typed before the verb, `--yolo` never reached the verb either. And
// an explicit verb took any flag it did not know (`--dryrun`) without a word.
// These cases drive the real CLI in a temp paper and check what it wrote.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REAL_VERB_LOADERS } from '../bin/pensmith.js';
import { scriptedCli } from './lib/cli-env.js';
import { runCli, startedPaper } from './lib/export-fixture.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { fileHashes } from './lib/files.js';
import { paper, scopesWaiting } from './lib/paper-stages.js';

const JOURNEY_MODEL = fileURLToPath(new URL('./lib/journey-generator.ts', import.meta.url));

/** A paper with the two-source library the journey model outlines from. */
function paperWithLibrary(): string {
  const root = startedPaper('pensmith-global-flags-');
  writeFileSync(
    join(root, 'refs.bib'),
    '@article{visible2022,\n  title = {Visible islands in planar point sets},\n  author = {Leuchtner, Nicolas},\n  year = {2022},\n  journal = {Periodica Mathematica Hungarica}\n}\n' +
      '@incollection{covering2013,\n  title = {Covering islands in plane point sets},\n  author = {Fabila-Monroy, Ruy},\n  year = {2013},\n  booktitle = {Computational Geometry}\n}\n',
  );
  const added = runCli(['add', 'refs.bib'], root);
  assert.equal(added.status, 0, added.stdout + added.stderr);
  return root;
}

test('--dry-run in each form the parser takes runs nothing and writes nothing', () => {
  const root = startedPaper('pensmith-global-flags-');
  const before = fileHashes(root);
  for (const args of [
    ['research', '--dry-run=true'],
    ['research', '--dryRun'],
    ['research', '--dryRun=true'],
    ['--dry-run', 'research'],
    ['--dryRun', 'research'],
    ['--dry-run=true', 'research'],
  ]) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 0, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /pensmith --dry-run: would run `pensmith research/, label);
    assert.deepEqual(fileHashes(root), before, `${label} wrote to the paper`);
  }
});

test('--offline in each form the parser takes refuses the lookup', () => {
  const root = startedPaper('pensmith-global-flags-');
  for (const args of [
    ['add', '10.1234/never-looked-up', '--offline=true'],
    ['--offline', 'add', '10.1234/never-looked-up'],
    ['--offline=true', 'add', '10.1234/never-looked-up'],
  ]) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /DOI lookup requires network access and is disabled in offline/, label);
  }
});

test('--yolo typed before the verb reaches the verb', () => {
  const root = paperWithLibrary();
  const cli = scriptedCli(JOURNEY_MODEL);
  // Without --yolo, outline stops for the person to approve it (exit 3).
  const r = cli(root, ['--yolo', 'outline']);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.doesNotMatch(r.stdout, /"pending":/, 'outline asked for approval though --yolo was typed');
  assert.ok(readdirSync(join(root, '.paper', 'sections')).length > 0, 'the approved outline made no section folders');
});

test('--no-yolo and --yolo=false leave the approval gate on', () => {
  const root = paperWithLibrary();
  const cli = scriptedCli(JOURNEY_MODEL);
  for (const args of [['outline', '--no-yolo'], ['outline', '--yolo=false'], ['--yolo=false', 'outline']]) {
    const r = cli(root, args);
    assert.equal(r.status, 3, `pensmith ${args.join(' ')}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /"pending":/);
  }
});

test('outline --no-counter reaches outline (it was read as a switch named "counter")', () => {
  const root = paperWithLibrary();
  const cli = scriptedCli(JOURNEY_MODEL);
  const r = cli(root, ['outline', '--no-counter']);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  const gates = join(root, '.paper', 'gates');
  const records = readdirSync(gates).map((f) => JSON.parse(readFileSync(join(gates, f), 'utf8')) as { args: Record<string, unknown> });
  assert.equal(records.length, 1);
  assert.equal(records[0]?.args['no-counter'], true, 'the outline was proposed without the waiver');
});

test('a global flag given a value other than true or false is refused, not guessed', () => {
  const root = startedPaper('pensmith-global-flags-');
  const before = fileHashes(root);
  for (const args of [
    ['research', '--dry-run=maybe'],
    ['--offline=1', 'research'],
    ['outline', '--yolo=0'],
    ['--no-yolo=true'],
    ['verify', '--no-research=1'],
  ]) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /takes no value|true or false/, label);
    assert.deepEqual(fileHashes(root), before, `${label} wrote to the paper`);
  }
});

test('an explicit verb refuses a flag it does not take, and runs nothing', () => {
  const root = startedPaper('pensmith-global-flags-');
  const before = fileHashes(root);
  for (const [args, suggestion] of [
    [['research', '--dryrun'], /--dry-run/],
    [['status', '--josn'], null],
    [['write', '1', '--froce'], /--force/],
    [['write', '-1'], null],
    // The same flags written with `=`, which citty would otherwise read as
    // an option it does not check, and with a value given to a flag the verb
    // lacks: each is refused just the same.
    [['research', '--dryrun=1'], /--dry-run/],
    [['status', '--josn='], null],
    [['write', '1', '--froce=true'], /--force/],
    [['verify', '--research=foo'], null],
    [['verify', '1', '--research=foo'], null],
    [['verify', '--research='], null],
    [['verify', '--Research=foo'], null],
    [['verify', '--no-research'], null],
    [['verify', '--=foo'], null],
  ] as Array<[string[], RegExp | null]>) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /unknown option/, label);
    assert.match(r.stderr, new RegExp(`pensmith ${args[0]}\\b`), `${label}: the message names the command`);
    if (suggestion) assert.match(r.stderr, suggestion, label);
    assert.deepEqual(fileHashes(root), before, `${label} wrote to the paper`);
  }
});

test('an explicit verb still takes its own flags, in kebab and camel case, and a value that looks like a flag', () => {
  const root = startedPaper('pensmith-global-flags-');
  // Each runs as a dry run; the point is that the flags parse.
  for (const args of [
    ['write', '1', '--maxParallel', '2', '--dry-run'],
    ['write', '--max-parallel=2', '--force=false', '--dry-run'],
    ['outline', '--no-counter', '--no-force', '--dry-run'],
    ['research', '--dry-run', '--show-prompts'],
    ['write', '1', '--dry-run', '--force'],
    ['research', '--queries', '--not-a-flag', '--dry-run'],
  ]) {
    const r = runCli(args, root);
    assert.doesNotMatch(r.stderr, /unknown option|takes no value/, `pensmith ${args.join(' ')}\n${r.stderr}`);
    assert.match(r.stdout, /pensmith --dry-run:/, `pensmith ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }
});

test('no command declares an option whose name starts with "no", which the parser could never set', async () => {
  // citty reads every typed --no-<name> as <name> turned off, so an option
  // declared as `no-counter` is never set by typing it.
  for (const [verb, load] of Object.entries(REAL_VERB_LOADERS)) {
    const cmd = await load();
    const def = typeof cmd.args === 'function' ? await cmd.args() : (cmd.args ?? {});
    for (const name of Object.keys(def)) {
      assert.doesNotMatch(name, /^no(-|[A-Z])/, `pensmith ${verb} declares ${name}`);
    }
  }
});

// ---- a flag typed with a look-alike dash, and a word a command does not take ----
//
// A flag typed with an en or em dash, a minus sign or a full-width hyphen
// (a word processor's, or a phone's) is no flag: it is a word. It used to be
// passed on with every other word a command had no use for, and the step ran
// as if the flag had not been typed, so `compile —dry-run` compiled and
// `research –offline` went to the registries.

const DASH_LOOKALIKES: Array<{ typed: string; says: string; named: string }> = [
  { typed: '\u2014dry-run', says: '--dry-run', named: 'an em dash' },
  { typed: '\u2013dry-run', says: '--dry-run', named: 'an en dash' },
  { typed: '\u2212\u2212dry-run', says: '--dry-run', named: 'two minus signs' },
  { typed: '\uFF0D\uFF0Ddry-run', says: '--dry-run', named: 'two full-width hyphens' },
  { typed: '\u2010\u2010dry-run', says: '--dry-run', named: 'two hyphens (U+2010)' },
  { typed: '\u2015dry-run=true', says: '--dry-run=true', named: 'a horizontal bar and a value' },
];

test('a flag typed with a dash that only looks like `--` is refused and names the flag it looks like: nothing is compiled', () => {
  const root = paper();
  // The step the typo would otherwise have run: it writes the compiled draft.
  const copy = join(mkdtempSync(join(tmpdir(), 'pensmith-global-flags-copy-')), 'paper');
  cpSync(root, copy, { recursive: true });
  const control = runCli(['compile'], copy, { PENSMITH_OFFLINE: '1' });
  assert.equal(control.status, 0, control.stdout + control.stderr);
  assert.ok(existsSync(join(copy, '.paper', 'DRAFT.md')), 'compile, typed without the flag, writes the compiled draft');

  const before = fileHashes(join(root, '.paper'));
  for (const { typed, says, named } of DASH_LOOKALIKES) {
    const r = runCli(['compile', typed], root, { PENSMITH_OFFLINE: '1' });
    const label = `compile ${typed} (${named})`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', label);
    assert.ok(r.stderr.includes(typed), `${label}: names the word typed\n${r.stderr}`);
    assert.ok(r.stderr.includes(`\`${says}\``), `${label}: says which flag it looks like (${says})\n${r.stderr}`);
    assert.deepEqual(fileHashes(join(root, '.paper')), before, `${label} wrote to the paper`);
    assert.ok(!existsSync(join(root, '.paper', 'DRAFT.md')), `${label}: compiled nothing`);
  }
});

test('a look-alike dash before the command is refused too, with the flag it looks like', () => {
  const root = paper();
  const before = fileHashes(join(root, '.paper'));
  for (const args of [['\u2014dry-run', 'compile'], ['\u2013offline', 'research']]) {
    const r = runCli(args, root, { PENSMITH_OFFLINE: '1' });
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.equal(r.stdout, '', label);
    assert.ok(r.stderr.includes(`\`--${args[0]!.slice(1)}\``), `${label}: says which flag it looks like\n${r.stderr}`);
    assert.deepEqual(fileHashes(join(root, '.paper')), before, `${label} wrote to the paper`);
  }
});

test('research with a look-alike for --offline is refused before any registry is asked', () => {
  const root = startedPaper('pensmith-global-flags-');
  // The control: the same research with the plain flag asks no registry either,
  // and without it the run does ask, and the log says so.
  const asked = runCli(['research'], root);
  assert.ok(egressLines(egressLogOf(root)).length > 0, `research asks the registries, and logs each request\n${asked.stdout}${asked.stderr}`);
  const fresh = startedPaper('pensmith-global-flags-');
  for (const typed of ['\u2013offline', '\u2212\u2212offline', '\uFF0D\uFF0Doffline']) {
    const r = runCli(['research', typed], fresh);
    assert.equal(r.status, 2, `research ${typed}\n${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes('`--offline`'), `research ${typed}: ${r.stderr}`);
    assert.deepEqual(egressLines(egressLogOf(fresh)), [], `research ${typed} asked a registry`);
  }
});

test('a word after -- is a word, whatever dash it starts with, and a flag value is read as it was always read', () => {
  const root = startedPaper('pensmith-global-flags-');
  // `--` ends the flags: this is the one positional of `add`, which then says it cannot find the file.
  const literal = runCli(['add', '--', '\u2013notes.bib'], root);
  assert.doesNotMatch(literal.stderr, /look-alike|is not a flag|does not take/i, literal.stderr);
  // The value of an option is whatever was typed after it.
  const valued = runCli(['ack', '1', 'smith2020', '--reason', '\u2014 the author cites it knowingly'], root);
  assert.doesNotMatch(valued.stderr, /look-alike|is not a flag|does not take/i, valued.stderr);
});

/** The refusal of a word a command does not take: one line on stderr, nothing on stdout. */
function assertSurplus(r: { status: number | null; stdout: string; stderr: string }, verb: string, word: string, label: string): void {
  assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
  assert.equal(r.stdout, '', label);
  assert.match(r.stderr, new RegExp(`^pensmith ${verb}: '${word}' is not a word ${verb} takes`), `${label}\n${r.stderr}`);
  assert.equal(r.stderr.trimEnd().split('\n').length, 1, `${label}: one line\n${r.stderr}`);
}

test('a command that takes no word refuses one: status junk runs nothing and prints nothing', () => {
  const root = paper();
  const before = fileHashes(join(root, '.paper'));
  for (const verb of ['status', 'list', 'doctor', 'resume', 'compile', 'done', 'research', 'outline', 'sketch', 'new']) {
    const r = runCli([verb, 'junk'], root);
    assertSurplus(r, verb, 'junk', `pensmith ${verb} junk`);
    assert.deepEqual(fileHashes(join(root, '.paper')), before, `${verb} junk wrote to the paper`);
  }
  // An alias is the verb it names.
  assertSurplus(runCli(['export', 'junk'], root), 'done', 'junk', 'pensmith export junk');
  assertSurplus(runCli(['intake', 'junk'], root), 'new', 'junk', 'pensmith intake junk');
});

test('a word too many for a section verb is refused, and the section is not verified', () => {
  const root = paper();
  const copy = join(mkdtempSync(join(tmpdir(), 'pensmith-global-flags-copy-')), 'paper');
  cpSync(root, copy, { recursive: true });
  // The control: without the extra word, verify rewrites the record.
  const control = runCli(['verify', '1', '--offline'], copy);
  assert.notDeepEqual(fileHashes(join(copy, '.paper')), fileHashes(join(root, '.paper')), `verify 1 --offline writes its record\n${control.stdout}${control.stderr}`);

  const before = fileHashes(join(root, '.paper'));
  for (const args of [['verify', '1', 'junk', '--offline'], ['verify', '1', '2'], ['plan', '1', 'junk'], ['write', '1', '2', '--dry-run'], ['write', 'x', 'y']]) {
    const r = runCli(args, root);
    const label = `pensmith ${args.join(' ')}`;
    assert.equal(r.status, 2, `${label}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /^pensmith (verify|plan|write): '[a-z0-9]+' is not a word \1 takes/, `${label}\n${r.stderr}`);
    assert.deepEqual(fileHashes(join(root, '.paper')), before, `${label} wrote to the paper`);
  }
});

test('add takes one source: a second word is refused and nothing is added', () => {
  const root = startedPaper('pensmith-global-flags-');
  const bib = (key: string): string => `@article{${key},\n  title = {Visible islands in planar point sets},\n  author = {Leuchtner, Nicolas},\n  year = {2022},\n  journal = {Periodica Mathematica Hungarica}\n}\n`;
  writeFileSync(join(root, 'a.bib'), bib('first2022'));
  writeFileSync(join(root, 'b.bib'), bib('second2022'));
  const before = fileHashes(join(root, '.paper'));
  const r = runCli(['add', 'a.bib', 'b.bib'], root);
  assertSurplus(r, 'add', 'b.bib', 'pensmith add a.bib b.bib');
  assert.deepEqual(fileHashes(join(root, '.paper')), before, 'add a.bib b.bib added the first');
  // The control: the first alone is added.
  const one = runCli(['add', 'a.bib'], root);
  assert.equal(one.status, 0, one.stdout + one.stderr);
  assert.notDeepEqual(fileHashes(join(root, '.paper')), before, 'add a.bib adds the work');
});

test('a gate label typed without quotes is refused with the way to type it: the option is one word to the command', async () => {
  const { root, record } = await scopesWaiting(['Tidal flows', 'Barrage policy']);
  const gate = join(root, '.paper', 'gates', 'research-scope.json');
  const kept = readFileSync(gate, 'utf8');
  const r = runCli(['gate', 'answer', record.ref, 'Tidal', 'flows'], root);
  assertSurplus(r, 'gate', 'flows', 'pensmith gate answer <ref> Tidal flows');
  assert.ok(r.stderr.includes('it takes [action] [ref] [option] besides its flags'), `it still says what gate takes\n${r.stderr}`);
  assert.match(r.stderr, /The option is one word to the command, so a label with spaces has to be quoted: `pensmith gate answer <ref> 'Keep recommended'`\./, r.stderr);
  assert.ok(r.stderr.includes('Run `pensmith gate --help` for its usage.'), r.stderr);
  assert.equal(readFileSync(gate, 'utf8'), kept, 'no answer was recorded');

  // Quoted, the label is the one word the command takes: it passes the count and is the gate's to match, which names the options.
  const quoted = runCli(['gate', 'answer', record.ref, 'Not a scope'], root);
  assert.equal(quoted.status, 2, quoted.stdout + quoted.stderr);
  assert.doesNotMatch(quoted.stderr, /is not a word/, quoted.stderr);
  assert.match(quoted.stderr, /not an option here: Not a scope\. The options are: Tidal flows, Barrage policy/, quoted.stderr);

  // The hint is for the option of `gate answer`, not for every surplus word of the command.
  const listed = runCli(['gate', 'list', 'a', 'b', 'c'], root);
  assertSurplus(listed, 'gate', 'c', 'pensmith gate list a b c');
  assert.doesNotMatch(listed.stderr, /quoted|one word/, listed.stderr);
});

test('the words the commands take are still taken: two for ack, three for gate, one after --, and the key of next --json --ack', () => {
  const root = paper();
  const surplus = /is not a word \w+ takes/;
  // These are refused, or fail, for reasons of their own (no such citation, no such decision): none of them for a surplus word.
  for (const args of [
    ['ack', '1', 'smith2020', '--reason', 'x'],
    ['gate', 'answer', 'no-such-decision', 'approve'],
    ['gate', 'list'],
    ['add', '--', '-odd.bib'],
    ['next', '--json', '--ack', '1', 'a2020'],
    ['write', '1', '--dry-run'],
    ['write', '--dry-run'],
    ['plan', '--dry-run'],
  ]) {
    const r = runCli(args, root);
    assert.doesNotMatch(r.stderr, surplus, `pensmith ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }
  // `next` takes no word besides the key that --ack asks for.
  assertSurplus(runCli(['next', 'junk'], root), 'next', 'junk', 'pensmith next junk');
  assertSurplus(runCli(['next', '--json', 'junk'], root), 'next', 'junk', 'pensmith next --json junk');
  assertSurplus(runCli(['next', '--json', '--redo', '1', 'junk'], root), 'next', 'junk', 'pensmith next --json --redo 1 junk');
});

test('bare pensmith takes no word either: a word left after -- is refused, and the next step is not run', () => {
  const root = paper();
  const before = fileHashes(join(root, '.paper'));
  const r = runCli(['--', '-x'], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /^pensmith: '-x' is not a word pensmith takes/, r.stderr);
  assert.equal(r.stderr.trimEnd().split('\n').length, 1, r.stderr);
  assert.deepEqual(fileHashes(join(root, '.paper')), before, 'the next step (a compile) was not run');
});
