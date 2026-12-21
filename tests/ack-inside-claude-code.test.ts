// tests/ack-inside-claude-code.test.ts — keeping a retracted source is done in a
// terminal.
//
// An acknowledgement carries the user's own reason for citing a retracted work,
// and it is what lets compile and export pass that verdict. The skill's
// `allowed-tools` rule approves any arguments of the engine command, so `ack`
// refuses inside Claude Code itself: exit 2, nothing recorded, and the words
// name the terminal. In a terminal it records the acknowledgement as before.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { citingDraft, verifySection } from './lib/verify-cli.js';

const WAKEFIELD_BIB =
  '@article{wakefield1998,\n  title = {Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children},\n' +
  '  author = {Wakefield, A. J. and Murch, S. H. and Anthony, A. and Linnell, J. and Casson, D. M. and Malik, M. and ' +
  'Berelowitz, M. and Dhillon, A. P. and Thomson, M. A. and Harvey, P. and Valentine, A. and Davies, S. E. and Walker-Smith, J. A.},\n' +
  '  journal = {The Lancet},\n  volume = {351},\n  pages = {637--641},\n  year = {1998},\n  doi = {10.1016/S0140-6736(97)11096-0}\n}\n';

const REASON = 'This section is about the retraction itself.';
const ACK = ['ack', '1', 'wakefield1998', '--reason', REASON];

/** A section whose verify found one RETRACTED work, and the files an acknowledgement would add. */
function retractedSection(): { root: string; ackFile: string; approvals: string } {
  const verified = verifySection(citingDraft(['wakefield1998']), WAKEFIELD_BIB, { PENSMITH_OFFLINE: '0' });
  assert.equal(verified.status, 2, verified.out);
  assert.equal(verified.record.citations.find((c) => c.citekey === 'wakefield1998')?.verdict, 'RETRACTED');
  return {
    root: verified.root,
    ackFile: join(verified.root, '.paper', 'sections', '01-intro', 'ACKNOWLEDGEMENTS.json'),
    approvals: join(verified.root, '.paper', 'APPROVALS.log'),
  };
}

test('ack inside Claude Code refuses and names the terminal: exit 2, no acknowledgement, no approval', () => {
  const { root, ackFile, approvals } = retractedSection();
  for (const host of [{ CLAUDECODE: '1' }, { CLAUDE_CODE_CHILD_SESSION: '1' }]) {
    const r = runCli(ACK, root, host);
    const said = r.stdout + r.stderr;
    assert.equal(r.status, 2, said);
    assert.match(r.stderr, /^pensmith ack: .*terminal that Claude Code did not start/m, said);
    assert.match(r.stderr, /pensmith ack <section> <key> --reason/, said);
    assert.equal(r.stdout, '', said);
    assert.equal(existsSync(ackFile), false, `${JSON.stringify(host)}: an acknowledgement was recorded`);
    assert.equal(existsSync(approvals), false, `${JSON.stringify(host)}: an approval was recorded`);
  }
});

test('ack inside Claude Code refuses before it reads anything: a section never verified gets the same refusal', () => {
  const { root } = retractedSection();
  const r = runCli(['ack', '2', 'nothing', '--reason', 'x'], root, { CLAUDECODE: '1' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stderr, /terminal that Claude Code did not start/);
  assert.doesNotMatch(r.stderr, /has not been verified|not in the outline/);
});

test('ack in a terminal records the acknowledgement as before', () => {
  const { root, ackFile } = retractedSection();
  const r = runCli(ACK, root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /recorded that section 1 cites the retracted work \[@wakefield1998\]/);
  assert.ok(existsSync(ackFile));
});
