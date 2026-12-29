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
import { blockingVerdictLines } from '../bin/lib/verify/verdict-rows.js';
import { citingDraft, corpusEntries, FABRICATED_BIB, FABRICATED_QUOTE, verifySection, VISIBLE_ISLANDS_BIB, WAKEFIELD_BIB, writtenSection } from './lib/verify-cli.js';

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

test('a quotation beside a citation that no rule credits is counted as a quotation, not as a typed citation', () => {
  const v = verifySection(`# Introduction\n\nReefs decline [@islands]. "${FABRICATED_QUOTE}."\n`, VISIBLE_ISLANDS_BIB('islands'));
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(verdictLines(v.out), ['pensmith verify: section 1: a quotation that was checked against no source is UNPARSEABLE']);
  assert.deepEqual(
    blockingVerdictLines(1, [{ citekey: '“one”', verdict: 'UNPARSEABLE' }, { citekey: '[@]', verdict: 'UNPARSEABLE' }, { citekey: '“two”', verdict: 'UNPARSEABLE' }], []),
    ['section 1: 2 quotations that were checked against no source are UNPARSEABLE', 'section 1: a passage typed as a citation is UNPARSEABLE'],
  );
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

// The key a line prints is the wider rule (a key Pandoc takes: a leading
// underscore and # $ % & ? < > ~ too), not the narrow one that decides which
// keys a stop offers as an argument. Inside Claude Code the session reads only
// these lines, so a blocked citation under such a key must still be named.
const PANDOC_KEYS = ['doe#1$x', 'a-b_c&d%e', 'w~x<y>z?q', '_smith2020'];

test('a blocking verdict names its citation under any key Pandoc takes, and counts a key that is not one', () => {
  for (const k of PANDOC_KEYS) {
    assert.deepEqual(
      blockingVerdictLines(1, [{ citekey: k, verdict: 'FABRICATED' }], [{ citekey: k, verdict: 'NOT_FOUND' }, { citekey: k, verdict: 'NOT_FOUND' }]),
      [`section 1: [@${k}] is FABRICATED`, `section 1: 2 quotations cited to [@${k}] are NOT_FOUND`],
      k,
    );
  }
  // Not a key Pandoc takes (a sentence, a line break, a bracket, 81 characters, nothing): counted, never repeated.
  for (const k of ['Engel and Fleming (2007)', 'two\nlines', '[@smith2020]', 'a'.repeat(81), '']) {
    assert.deepEqual(blockingVerdictLines(1, [{ citekey: k, verdict: 'FABRICATED' }], []), ['section 1: a citation whose key is not shown is FABRICATED'], JSON.stringify(k));
  }
});

test('a failed verify prints the key of a FABRICATED citation whose key holds # $ % & ? < > ~ or begins with an underscore', () => {
  const v = verifySection(citingDraft(PANDOC_KEYS), '');
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(
    verdictLines(v.out),
    PANDOC_KEYS.map((k) => `pensmith verify: section 1: [@${k}] is FABRICATED`),
  );
});

