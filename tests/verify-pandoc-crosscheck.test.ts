// tests/verify-pandoc-crosscheck.test.ts — Pandoc's reading of a draft is a
// second source of truth for the citation grammar.
//
// Every gap the grammar had was a place where it read markdown differently
// from Pandoc, which renders the export, so a citation or a quotation Pandoc
// prints went unchecked. Wherever Pandoc is installed, verify, compile's
// re-check and done also read the text with `pandoc -t json`: a key Pandoc
// cites that the grammar missed is checked by Pass 1, and a quotation Pandoc
// prints that no quotation the grammar found holds blocks as UNPARSEABLE.
// Without Pandoc the verbs say the cross-check did not run; a Pandoc that
// cannot read the text blocks.
//
// The tests that read with the real Pandoc run in the export CI lane
// (PENSMITH_REQUIRE_EXPORT_TOOLS=1). The others fake Pandoc or leave it out.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { citingDraft, VISIBLE_ISLANDS_BIB, verifySection, type VerifiedSection } from './lib/verify-cli.js';
import { compiledPaper, fakePandocPath, needsTool, pathWithoutPandoc, runCli } from './lib/export-fixture.js';
import { compareReadings, readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { findQuotes } from '../bin/lib/citation-grammar.js';
import { parseBibForPass1, runPass1 } from '../bin/lib/verify/pass1.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);
const MADE = 'every point set in general position contains a visible island of every size';
const POSIX = process.platform !== 'win32';

// The forms the grammar used to miss (H1's parked findings), each hiding a
// made-up quotation beside a citation.
const PARKED: ReadonlyArray<readonly [string, string]> = [
  ['a bracket', `The authors claim that ‘[e]${MADE.slice(1)}’ [@${KEY}].`],
  ['an ellipsis', `The authors claim that '...${MADE}' [@${KEY}].`],
  ['a digit', `As the survey found, ‘40 per cent of all point sets contain no visible island of any size’ [@${KEY}].`],
  ['emphasis', `The authors claim that '*every* point set in general position contains a visible island' [@${KEY}].`],
  ['a link', `The authors claim that ‘[every point set](https://example.org) in general position holds a visible island’ [@${KEY}].`],
  ['an apostrophe inside a quotation Pandoc holds open', `As 'the *survey' put it*'${MADE}' [@${KEY}].`],
  ['after a clipped word and an abbreviation', `'Tis said in the U.S.'${MADE}' [@${KEY}].`],
  ['between $ signs in two list items', `- Tickets cost $5 [@${KEY}].\n- They wrote "${MADE}" at 10$ each [@${KEY}].`],
];

/** The rows of `v` the cross-check added: quotations only Pandoc reads, or its failure. */
const crossRows = (v: VerifiedSection): VerifiedSection['record']['citations'] =>
  v.record.citations.filter((c) => c.verdict === 'UNPARSEABLE');

test('cross-check: each form the grammar used to miss is a quotation Pandoc prints, so a grammar that missed it would block', needsTool('pandoc'), async () => {
  for (const [form, md] of PARKED) {
    const reading = await readWithPandoc(md);
    assert.equal(reading.status, 'read', form);
    // As the grammar read these before H1F: no quotation at all.
    const missed = compareReadings(md, reading, { cites: [], quotes: [] });
    const row = missed.rows.find((r) => r.verdict === 'UNPARSEABLE');
    assert.ok(row, `${form}: a quotation only Pandoc reads blocks: ${JSON.stringify(missed)}`);
    assert.match(row.reason, new RegExp(`on line ${md.includes('\n') ? 2 : 1} `), `${form}: the reason gives its line: ${row.reason}`);
  }
  // A citation only Pandoc reads, between `$` signs in two list items, is checked by Pass 1.
  const items = `- Tickets cost $5 in the US [@${KEY}].\n- Doe (2019) found prices of 10$ in Europe.\n`;
  assert.deepEqual(compareReadings(items, await readWithPandoc(items), { cites: [], quotes: [] }).pandocOnlyKeys, [KEY]);
  assert.deepEqual(compareReadings(items, await readWithPandoc(items)).pandocOnlyKeys, [], 'the grammar reads it now');
});

test('cross-check: through the real verify, every parked form blocks with its made-up quotation reported', needsTool('pandoc'), () => {
  for (const [form, md] of PARKED) {
    const v = verifySection(`# Introduction\n\n${md}\n`, BIB);
    assert.equal(v.status, 2, `${form}\n${v.out}`);
    assert.equal(v.record.status, 'failed', form);
    assert.ok(v.record.quotes.some((q) => q.verdict === 'NOT_FOUND'), `${form}: NOT_FOUND\n${JSON.stringify(v.record, null, 1)}`);
    assert.doesNotMatch(v.out, /Pandoc is not installed/, form);
  }
});

test('cross-check: through the real verify, a quotation Pandoc prints that the grammar does not read blocks as UNPARSEABLE', needsTool('pandoc'), () => {
  // Pandoc reads `'90s … authors'` as one single quotation, and a block
  // quote in a definition as a block quotation; the grammar reads neither.
  const draft = [
    '# Introduction',
    '',
    `In the '90s and the ’80s the authors' proof was short [@${KEY}].`,
    '',
    'Term',
    `:   > ${MADE} [@${KEY}]`,
    '',
  ].join('\n');
  assert.deepEqual(findQuotes(draft).map((q) => q.text), [], 'the grammar reads no quotation here');
  const v = verifySection(draft, BIB);
  const rows = crossRows(v);
  const decade = rows.find((r) => r.citekey.includes('90s and the ’80s the authors'));
  assert.ok(decade, JSON.stringify(v.record.citations, null, 1));
  assert.match(decade.reason, /quotation on line 3 /);
  assert.match(decade.reason, /type them as ’/, 'the reason says how to write an apostrophe');
  const block = rows.find((r) => r.citekey.includes('every point set in general position'));
  assert.ok(block, JSON.stringify(v.record.citations, null, 1));
  assert.match(block.reason, /block quotation on line 6 /);
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK');
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test('cross-check: done refuses a docx export of text Pandoc reads a quotation in that the grammar does not', needsTool('pandoc'), async () => {
  const draft = `In the '90s and the ’80s the authors' proof was short [@${KEY}].\n`;
  const root = await compiledPaper({
    title: 'Visible Islands',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [KEY] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /BLOCKED/);
  assert.match(out, /UNPARSEABLE "“90s and the ’80s the authors”"|Pandoc prints a quotation on line \d+/);
  const exportDir = join(root, '.paper', 'export');
  assert.deepEqual(existsSync(exportDir) ? readdirSync(exportDir) : [], [], 'nothing is exported');
  assert.ok(!existsSync(join(root, '.paper', 'FINAL.md')), 'the paper is not marked done');
});

test('cross-check: done exports a docx of text Pandoc and the grammar read alike', needsTool('pandoc'), async () => {
  const root = await compiledPaper({
    title: 'Visible Islands',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'Visible islands are rare, and *Nature*\'s editors agree [@islands].\n', sources: [KEY] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(readdirSync(join(root, '.paper', 'export')).some((f) => f.endsWith('.docx')));
});

test('cross-check: without Pandoc, verify says once that it did not run, and verifies as before', () => {
  const v = verifySection(citingDraft([KEY]), BIB, { PATH: pathWithoutPandoc() });
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
  assert.equal(v.out.split('Pandoc is not installed').length - 1, 1, v.out);
  assert.match(v.out, /the full check needs Pandoc/);
});

test('cross-check: without Pandoc, done says once that it did not run', async () => {
  const root = await compiledPaper({
    title: 'Visible Islands',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: citingDraft([KEY]), sources: [KEY] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root, { PATH: pathWithoutPandoc() });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  assert.equal(out.split('Pandoc is not installed, so the verifier').length - 1, 1, out);
});

test('cross-check: a Pandoc that cannot read the text blocks the section', { skip: !POSIX }, () => {
  const PATH = fakePandocPath('echo "pandoc: something went wrong" >&2; exit 3', { readsJson: false });
  const v = verifySection(citingDraft([KEY]), BIB, { PATH });
  const row = crossRows(v).find((r) => r.citekey === 'Pandoc could not read the text');
  assert.ok(row, JSON.stringify(v.record.citations, null, 1));
  assert.match(row.reason, /something went wrong/);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test('cross-check: a Pandoc too old for --sandbox reads the text without it', { skip: !POSIX }, () => {
  // Its reading holds a quotation the grammar does not see, so the row
  // proves the second read ran and was compared.
  const ast = JSON.stringify({
    'pandoc-api-version': [1, 20],
    meta: {},
    blocks: [{ t: 'Para', c: [{ t: 'Quoted', c: [{ t: 'SingleQuote' }, [{ t: 'Str', c: 'only' }, { t: 'Space' }, { t: 'Str', c: 'Pandoc' }, { t: 'Space' }, { t: 'Str', c: 'quotes' }]] }] }],
  });
  const PATH = fakePandocPath(
    `case " $* " in *" --sandbox "*) echo "Unknown option --sandbox." >&2; echo "Try pandoc --help for more information." >&2; exit 6;; esac\n` +
    `echo '${ast}'`,
    { readsJson: false },
  );
  const v = verifySection(citingDraft([KEY]), BIB, { PATH });
  assert.ok(crossRows(v).some((r) => r.citekey === '“only Pandoc quotes”'), JSON.stringify(v.record.citations, null, 1));
  assert.ok(!crossRows(v).some((r) => r.citekey === 'Pandoc could not read the text'), 'the read without --sandbox succeeded');
});

test('Pass 1 checks a key only Pandoc reads, and says so', async () => {
  const bib = await parseBibForPass1(BIB);
  const rows = await runPass1('A draft that cites nothing the grammar reads.', bib, { extraKeys: [KEY] });
  const row = rows.find((r) => r.citekey === KEY);
  assert.equal(row?.verdict, 'OK', JSON.stringify(rows));
  assert.match(row.reason, /Pandoc/);
});
