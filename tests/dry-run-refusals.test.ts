// tests/dry-run-refusals.test.ts — a dry run of words the real command refuses says so.
//
// Each case runs the real command on a paper (it exits 2 and prints one line)
// and holds the dry run of the same words to that line, in a terminal and
// inside Claude Code. tests/dry-run-account.test.ts holds the rest of a dry
// run's account (hosts, writes, asks) to what the step does.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
import { reportLine } from './lib/dry-run-report.js';
import { runCli } from './lib/export-fixture.js';
import { changedFiles, fileHashes } from './lib/files.js';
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

for (const [tier, env] of [['in a terminal', {}], ['inside Claude Code', INSIDE_CLAUDE_CODE]] as const) {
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
