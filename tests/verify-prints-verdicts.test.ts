// tests/verify-prints-verdicts.test.ts — a failed verify says which citations
// blocked the section.
//
// Inside Claude Code the session sees what verify printed and nothing else (the
// skill does not read VERIFICATION.md), so a failed section used to read as
// "failed" with no verdict and no key. Now one line per blocking verdict follows
// the line that names the report: the section, the user's own citation key and
// the verdict, and no title, source text, quotation, draft text or path. The
// lines are capped. The exit code and VERIFICATION.md are not changed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCli } from './lib/export-fixture.js';
import { citingDraft, corpusEntries, FABRICATED_BIB, FABRICATED_QUOTE, verifySection, VISIBLE_ISLANDS_BIB, writtenSection } from './lib/verify-cli.js';

const WAKEFIELD_BIB =
  '@article{wakefield1998,\n  title = {Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children},\n' +
  '  author = {Wakefield, A. J. and Murch, S. H. and Anthony, A. and Linnell, J. and Casson, D. M. and Malik, M. and ' +
  'Berelowitz, M. and Dhillon, A. P. and Thomson, M. A. and Harvey, P. and Valentine, A. and Davies, S. E. and Walker-Smith, J. A.},\n' +
  '  journal = {The Lancet},\n  volume = {351},\n  pages = {637--641},\n  year = {1998},\n  doi = {10.1016/S0140-6736(97)11096-0}\n}\n';

/** The lines verify printed on stdout after the one that names the report. */
function verdictLines(stdout: string): string[] {
  const lines = stdout.split('\n').filter((l) => l !== '');
  const wrote = lines.findIndex((l) => /^pensmith verify: wrote failed VERIFICATION\.md to /.test(l));
  assert.ok(wrote >= 0, stdout);
  return lines.slice(wrote + 1);
}

test('a failed verify prints one line per blocking verdict: the section, the key and the verdict, and no title, source text or path', () => {
  const written = writtenSection(citingDraft(['wakefield1998', 'smith2024attention']), WAKEFIELD_BIB + FABRICATED_BIB);
  const r = runCli(['verify', '1'], written.root, { PENSMITH_OFFLINE: '0' });
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const lines = verdictLines(r.stdout);
  assert.deepEqual(lines, [
    'pensmith verify: section 1: [@wakefield1998] is RETRACTED',
    'pensmith verify: section 1: [@smith2024attention] is FABRICATED',
  ]);
  for (const line of lines) {
    assert.doesNotMatch(line, /Ileal|Lancet|Wakefield,|10\.1016|10\.99999|Attention Mechanisms|\.paper|\/tmp/, `no title, journal, author, DOI or path in: ${line}`);
  }
  assert.match(readFileSync(join(written.section, 'VERIFICATION.md'), 'utf8'), /^Status: failed$/m, 'the report is the one verify always wrote');
});

test('a section that passes prints no verdict line', () => {
  const v = verifySection(citingDraft(['numpy-braced']), corpusEntries(['numpy-braced']));
  assert.equal(v.status, 0, v.out);
  assert.doesNotMatch(v.out, /pensmith verify: section 1: /);
});

test('a citation typed as text is counted and never repeated', () => {
  const text = verifySection('# Introduction\n\nTides rise (Smith, 2020), as does [1] a second marker.\n', '');
  assert.equal(text.status, 2, text.out);
  const lines = verdictLines(text.out);
  assert.ok(lines.length >= 1, text.out);
  assert.ok(lines.every((l) => /^pensmith verify: section 1: (a passage|\d+ passages) typed as a citation (is|are) (RAW_CITATION|UNPARSEABLE)$/.test(l)), lines.join('\n'));
  assert.doesNotMatch(text.out.split('\n').slice(1).join('\n'), /Smith|second marker/, 'what the draft says is not repeated');
});

test('a quotation that is not in its source says whose it is, and does not repeat it', () => {
  const v = verifySection(`The authors claim that "${FABRICATED_QUOTE}" [@islands, p. 3].\n`, VISIBLE_ISLANDS_BIB('islands'), { PENSMITH_OFFLINE: '0' });
  assert.equal(v.status, 2, v.out);
  const lines = verdictLines(v.out);
  assert.deepEqual(lines, ['pensmith verify: section 1: a quotation cited to [@islands] is NOT_FOUND']);
  assert.doesNotMatch(v.out.split('\n').slice(1).join('\n'), /Visible islands|collinear/, 'the quotation is not repeated');
});

test('more than twenty lines are cut at twenty, and the rest are counted', () => {
  const keys = Array.from({ length: 25 }, (_, i) => `ghost${String(i + 1).padStart(2, '0')}`);
  const v = verifySection(citingDraft(keys), '');
  assert.equal(v.status, 2, v.out);
  const lines = verdictLines(v.out.split('\n').filter((l) => l.startsWith('pensmith verify: ')).join('\n'));
  assert.equal(lines.length, 21, lines.join('\n'));
  assert.equal(lines[0], 'pensmith verify: section 1: [@ghost01] is FABRICATED');
  assert.equal(lines[19], 'pensmith verify: section 1: [@ghost20] is FABRICATED');
  assert.equal(lines[20], 'pensmith verify: section 1: and 5 more blocking verdicts');
});
