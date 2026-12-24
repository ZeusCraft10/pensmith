// tests/dry-run-refusals.test.ts — a dry run of words the real command refuses says so.
//
// Each case runs the real command on a paper (it exits 2 and prints one line)
// and holds the dry run of the same words to that line, in a terminal and
// inside Claude Code. tests/dry-run-account.test.ts holds the rest of a dry
// run's account (hosts, writes, asks) to what the step does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TIERS } from './lib/cli-env.js';
import { reportLine } from './lib/dry-run-report.js';
import { runCli } from './lib/export-fixture.js';
import { changedBesidesSessionLog, changedFiles, fileHashes } from './lib/files.js';
import { notText, notTextInLine } from './lib/not-text.js';
import { paper } from './lib/paper-stages.js';

/** Words a section verb refuses (exit 2) before it does anything else, with a paper whose outline has two sections. */
const REFUSED_AS_TYPED: Array<{ name: string; args: string[] }> = [
  { name: 'write --max-parallel 0', args: ['write', '--max-parallel', '0'] },
  { name: 'write --max-parallel 1e2', args: ['write', '--max-parallel', '1e2'] },
  { name: 'write abc', args: ['write', 'abc'] },
  { name: 'write 0', args: ['write', '0'] },
  { name: "write 1 --slug 'x!!'", args: ['write', '1', '--slug', 'x!!'] },
  { name: 'write 1 --slug body (the outline names section 1 intro)', args: ['write', '1', '--slug', 'body'] },
  { name: 'write 9 (not in the outline)', args: ['write', '9'] },
  { name: 'plan abc', args: ['plan', 'abc'] },
  { name: 'plan 1 --research x', args: ['plan', '1', '--research', 'x'] },
  { name: "plan 1 --slug 'x!!'", args: ['plan', '1', '--slug', 'x!!'] },
  { name: 'verify abc', args: ['verify', 'abc'] },
  { name: "verify 1 --slug 'x!!'", args: ['verify', '1', '--slug', 'x!!'] },
  { name: 'verify 9 (not in the outline)', args: ['verify', '9'] },
];

for (const [tier, env] of TIERS) {
  for (const { name, args } of REFUSED_AS_TYPED) {
    test(`\`${name} --dry-run\` ${tier} says the real command refuses it, with the line the real command prints`, () => {
      const root = paper();
      const before = fileHashes(root);
      const real = runCli(args, root, env);
      assert.equal(real.status, 2, real.stdout + real.stderr);
      const line = real.stderr.trim();
      assert.ok(line.startsWith(`pensmith ${args[0]}:`) && !line.includes('\n'), `the real command prints one line: ${real.stderr}`);

      const dry = runCli([...args, '--dry-run'], root, env);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      const typed = ['pensmith', ...args].map((word) => (/^[\w@%+=:,./-]+$/.test(word) ? word : `'${word}'`)).join(' ');
      assert.ok(dry.stdout.startsWith(`pensmith --dry-run: \`${typed}\` would be refused with exit 2 as typed`), `the lead names the command as typed:\n${dry.stdout}`);
      assert.doesNotMatch(dry.stdout, /would run/);
      assert.ok(dry.stdout.includes(`  Refused: ${line}\n`), `the dry run gives the real command's line:\n${dry.stdout}`);
      assert.equal(reportLine(dry.stdout, 'Reads'), 'nothing');
      assert.equal(reportLine(dry.stdout, 'Writes'), 'nothing');
      assert.equal(reportLine(dry.stdout, 'Model'), 'none');
      assert.equal(reportLine(dry.stdout, 'Network'), 'none');
      assert.equal(reportLine(dry.stdout, 'Asks'), null);
      assert.deepEqual(changedFiles(before, fileHashes(root)), [], 'neither the refused command nor its dry run changes a file');
    });
  }
}

test('what is typed rightly is still described: write n, a wave with --max-parallel 3, plan n --revise, and a slug the outline has', () => {
  const root = paper({ 1: { status: 'planned', draft: null, record: null }, 2: { status: 'planned', draft: null, record: null } });
  for (const [args, would] of [
    [['write', '1'], 'pensmith write 1'],
    [['write', '--max-parallel', '3'], 'pensmith write'],
    [['plan', '1', '--revise'], 'pensmith plan 1 --revise'],
    [['plan', '2', '--slug', 'body'], 'pensmith plan 2'],
    [['verify', '2'], 'pensmith verify 2'],
  ] as const) {
    const dry = runCli([...args, '--dry-run'], root);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.ok(dry.stdout.includes(`would run \`${would}\``), dry.stdout);
  }
});

// ---- the command is printed as text ----

for (const [tier, env] of TIERS) {
  test(`\`write <a word with an escape sequence> --dry-run\` ${tier} prints the word as an escaped one, and no character that is not text`, () => {
    const root = paper();
    const escape = 'a\u001b[31mRED\u202e';
    const real = runCli(['write', escape], root, env);
    assert.equal(real.status, 2, real.stdout + real.stderr);
    assert.deepEqual(notTextInLine(real.stderr), [], `the real command's line is one line of text: ${JSON.stringify(real.stderr)}`);

    const dry = runCli(['write', escape, '--dry-run'], root, env);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    assert.deepEqual(notText(dry.stdout), [], `the report holds only text: ${JSON.stringify(dry.stdout)}`);
    assert.ok(!dry.stdout.includes('\t'), `the report holds no tab: ${JSON.stringify(dry.stdout)}`);
    assert.ok(dry.stdout.startsWith("pensmith --dry-run: `pensmith write $'a\\x1b[31mRED\\u202e'` would be refused with exit 2 as typed"), `the lead names the word as typed, escaped:\n${dry.stdout}`);
    assert.ok(dry.stdout.includes(`  Refused: ${real.stderr.trim()}\n`), dry.stdout);
  });

  test(`a refusal that repeats a word holding DEL or a C1 control prints it as an escape, ${tier}, as the dry run of the same words does`, () => {
    // JSON.stringify leaves both as they are, and U+009B is a terminal's escape introducer.
    const root = paper();
    for (const [words, printed] of [
      [['write', 'x\u009b'], 'got "x\\u009b"'],
      [['write', 'x\u007f'], 'got "x\\u007f"'],
      [['write', '--max-parallel', 'x\u009b'], 'got "x\\u009b"'],
      [['plan', '1', '--slug', 'a\u007fb'], '--slug "a\\u007fb"'],
      [['verify', '1', '--slug', 'a\u0085b'], '--slug "a\\u0085b"'],
    ] as const) {
      const real = runCli([...words], root, env);
      assert.equal(real.status, 2, `${JSON.stringify(words)}\n${real.stdout}${real.stderr}`);
      assert.ok(real.stderr.includes(printed), `${JSON.stringify(words)} says ${printed}:\n${JSON.stringify(real.stderr)}`);
      assert.deepEqual(notTextInLine(real.stderr), [], `the real command's line is one line of text: ${JSON.stringify(real.stderr)}`);

      const dry = runCli([...words, '--dry-run'], root, env);
      assert.equal(dry.status, 0, dry.stdout + dry.stderr);
      assert.deepEqual(notText(dry.stdout), [], `the report holds only text: ${JSON.stringify(dry.stdout)}`);
      assert.ok(dry.stdout.includes(`  Refused: ${real.stderr.trim()}\n`), dry.stdout);
    }
  });

  test(`\`plan 1 --slug <a word with a line break> --dry-run\` ${tier} keeps the lead on one line`, () => {
    const root = paper();
    const dry = runCli(['plan', '1', '--slug', 'x\ny', '--dry-run'], root, env);
    assert.equal(dry.status, 0, dry.stdout + dry.stderr);
    const [lead] = dry.stdout.split('\n');
    assert.ok(lead!.startsWith("pensmith --dry-run: `pensmith plan 1 --slug $'x\\ny'` would be refused with exit 2 as typed"), `one line:\n${dry.stdout}`);
    assert.ok(dry.stdout.includes('  Refused: pensmith plan: --slug "x\\ny" is not a section slug'), dry.stdout);
  });
}

test('a word spelled --dry-run that is an option\'s value is part of the command a dry run prints; only the flag is left out', () => {
  const root = paper();
  for (const [words, typed] of [
    [['plan', '1', '--slug', '--dry-run'], 'pensmith plan 1 --slug --dry-run'],
    [['--dry-run', 'plan', '1', '--slug', '--dry-run'], 'pensmith plan 1 --slug --dry-run'],
    [['plan', '1', '--dry-run', '--slug', '--dry-run'], 'pensmith plan 1 --slug --dry-run'],
    [['plan', '1', '--slug', 'x!!', '--dry-run'], "pensmith plan 1 --slug 'x!!'"],
  ] as const) {
    const dry = runCli([...words], root);
    assert.equal(dry.status, 0, `${words.join(' ')}\n${dry.stdout}${dry.stderr}`);
    assert.ok(dry.stdout.startsWith(`pensmith --dry-run: \`${typed}\` would be refused with exit 2 as typed`), `${words.join(' ')}:\n${dry.stdout}`);
  }
});

test('in a terminal with no model key, a section the outline does not have is refused for that, as with a key; a section it has is refused for the missing key', () => {
  // runCli turns PENSMITH_NO_LLM on, which skips the check for a key; "0" is not "1", so here the check is made.
  const noKey = { PENSMITH_NO_LLM: '0' };
  const root = paper();
  const before = fileHashes(root);
  for (const [args, line] of [
    [['write', '9'], /^pensmith write: section 9 is not in the outline \(its sections are 1, 2\)/],
    [['write', '1', '--slug', 'body'], /^pensmith write: --slug body is not section 1's folder: the outline names it 'intro'/],
  ] as const) {
    const r = runCli([...args], root, noKey);
    assert.equal(r.status, 2, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, line, args.join(' '));
  }
  // The check for a key is still made for a section that can be drafted.
  const keyless = runCli(['write', '1'], root, noKey);
  assert.equal(keyless.status, 1, keyless.stdout + keyless.stderr);
  assert.match(keyless.stderr, /no LLM key configured/);
  assert.deepEqual(changedBesidesSessionLog(before, fileHashes(root)), [], 'nothing was written');
});
