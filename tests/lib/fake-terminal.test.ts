// tests/lib/fake-terminal.test.ts
//
// runAtTerminal changes only the variables it names (the provider keys, the
// two switches, the cassettes and the prompt mode). Whatever else the shell
// that runs the tests has set reaches the spawned CLI, as it does through
// runCli: here, the contact address a registry request carries and the cost
// cap a paid call is held to. A run that dropped them would behave unlike
// the other terminal tests' runner and hide a CLI that reads them.

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runAtTerminal } from './fake-terminal.js';

const SHELL_VARIABLES = ['PENSMITH_CONTACT_EMAIL', 'PENSMITH_COST_CAP_USD'] as const;
const kept: Record<string, string | undefined> = {};
let cwd = '';

before(() => {
  for (const k of SHELL_VARIABLES) kept[k] = process.env[k];
  cwd = mkdtempSync(join(tmpdir(), 'pensmith-fake-terminal-'));
});

after(() => {
  for (const k of SHELL_VARIABLES) {
    if (kept[k] === undefined) delete process.env[k];
    else process.env[k] = kept[k];
  }
});

test('a contact address set in the shell reaches the CLI run at the terminal', () => {
  process.env['PENSMITH_CONTACT_EMAIL'] = 'tester@example.org';
  delete process.env['PENSMITH_COST_CAP_USD'];
  const r = runAtTerminal(cwd, ['doctor'], '');
  const out = `${r.stdout}${r.stderr}`;
  // doctor's exit status says whether some probe failed on this machine (Pandoc, TeX): it is not asserted.
  assert.match(out, /\[PASS\] contact-email-presence: PENSMITH_CONTACT_EMAIL set/, out);
});

test('a cost cap set in the shell reaches the CLI run at the terminal', () => {
  // A cap that is not a number is the cap the CLI can be seen to read: it refuses before any step.
  delete process.env['PENSMITH_CONTACT_EMAIL'];
  process.env['PENSMITH_COST_CAP_USD'] = 'not-a-number';
  const r = runAtTerminal(cwd, ['--estimate'], '');
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /PENSMITH_COST_CAP_USD is "not-a-number", not a plain number of dollars/, r.stderr);
});
