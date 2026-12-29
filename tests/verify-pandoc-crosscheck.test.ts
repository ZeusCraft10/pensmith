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
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  citationVerdicts, citingDraft, INVENTED_SENTENCE, QUOTATION_IN_QUOTATION, quotationInQuotationDraft, rawKeys, VISIBLE_ISLANDS_BIB, verifyClippedWordMarks, verifyMarkerInReferenceMarks, verifyQuotationInCitationInQuotation, verifySection, type VerifiedSection,
} from './lib/verify-cli.js';
import { compiledPaper, fakePandocPath, needsTool, nothingExported, pathWithoutPandoc, refusedDone, runCli } from './lib/export-fixture.js';
import { FAR_DEFINITIONS } from './lib/far-definitions.js';
import { IDENTIFIER_LINKS } from './lib/identifier-links.js';
import { BLOCK_QUOTE, LIST_ITEM, QUOTE, type Container } from './lib/link-containers.js';
import { mapPool } from './lib/map-pool.js';
import {
  ESCAPED_DOI_IN_MISREAD_BLOCK, TYPED_AFTER_ENDED_MATH, TYPED_AFTER_RUN_ON_MATH, TYPED_AS_ONLY_PANDOC_READS, TYPED_IN_LAZY_NOTE, TYPED_IN_MISREAD_BLOCK,
  typedRows, type TypedCitations, type TypedInMisreadBlock,
} from './lib/math-lines.js';
import { CITATION_COUNTS, PLACES_DRAFT, PROSE_LISTS_DRAFT, SOURCES_ROWS, SOURCES_THEN_FINDINGS, STATISTICS_DRAFT } from './lib/typed-reference-forms.js';
import { compareReadings, lineList, readWithPandoc, type PandocMath, type PandocQuote, type PandocReading } from '../bin/lib/verify/pandoc-reading.js';
import { findCitations, findQuotes, findRawCitations, linkDestinations, OBJECT_MARK, rawCitationsInProse, type PrintedProse } from '../bin/lib/citation-grammar.js';
import { parseBibForPass1, runPass1, type Pass1Options, type Pass1Result } from '../bin/lib/verify/pass1.js';
import { cpuMs } from './lib/cpu-ms.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);
const MADE = 'every point set in general position contains a visible island of every size';
const POSIX = process.platform !== 'win32';

// The single-quote, apostrophe and math forms the grammar used to miss, each
// hiding a made-up quotation beside a citation.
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

/** Pandoc's prose that is `text` alone: no citation, quotation or inline element in it. */
const printedAs = (text: string): PrintedProse => ({ text, citationTexts: [], quotations: [], plainQuotations: [], elements: [], superscripts: [], tables: [], numberedItems: [], notes: [], emphases: [] });

/** The rows Pass 1 gives `md`, with `opts` and no bibliography, for citations typed as text. */
const rawRows = async (md: string, opts: Pass1Options): Promise<Pass1Result[]> =>
  (await runPass1(md, await parseBibForPass1(''), opts)).filter((r) => r.verdict === 'RAW_CITATION');

/** The keys of those rows for `md` read with Pandoc's prose `prose`, or with a prose that is the text `prose` alone. */
const rawKeysWith = async (md: string, prose: string | PrintedProse): Promise<string[]> =>
  (await rawRows(md, { pandocProse: typeof prose === 'string' ? printedAs(prose) : prose })).map((r) => r.citekey);

/**
 * What `done --yolo --raw --format docx` prints, run with `env` on a paper of
 * one section holding `draft`, once it is checked that done refused it and
 * exported nothing.
 */
async function refusedExport(draft: string, env: Record<string, string> = {}): Promise<string> {
  const root = await compiledPaper({ title: 'Visible Islands', bib: BIB, sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [KEY] }] });
  const out = refusedDone(root, 'docx', env);
  nothingExported(root);
  return out;
}

test('cross-check: each form the grammar used to miss is a quotation Pandoc prints, so a grammar that missed it would block', needsTool('pandoc'), async () => {
  for (const [form, md] of PARKED) {
    const reading = await readWithPandoc(md);
    assert.equal(reading.status, 'read', form);
    // Against a reading with no grammar quotation at all.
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

test('cross-check: through the real verify, every form the grammar used to miss blocks with its made-up quotation reported', needsTool('pandoc'), () => {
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
  assert.match(decade.reason, /type each as ’/, 'the reason says how to write an apostrophe');
  // A backslash is no way out: Pandoc prints `\'` as a plain mark, which a
  // reader sees, and the verifier reads two of them as a quotation's marks.
  assert.doesNotMatch(decade.reason, /\\'/, 'the reason advises no backslash');
  const typed = verifySection(`# Introduction\n\nIn the ’90s and the ’80s the authors’ proof was short [@${KEY}].\n`, BIB);
  assert.equal(typed.status, 0, typed.out);
  const block = rows.find((r) => r.citekey.includes('every point set in general position'));
  assert.ok(block, JSON.stringify(v.record.citations, null, 1));
  assert.match(block.reason, /block quotation on line 6 /);
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK');
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

// A faithful quotation of the paper's acknowledgement, and a misquotation of
// it in a block quote inside a definition, which the grammar does not read.
// The misquotation's words all stand in the faithful one, in order, but with
// words left out between them and no ellipsis.
const FAITHFUL = 'The first author would like to thank her sponsors for their generous support during the 2021 Undergraduate Summer Research Program at UCSD.';
const ELIDED = 'The first author would thank her sponsors for support during the Summer Program';
const elidedDraft = (before: string): string =>
  `# Introduction\n\n${before}Acknowledgement\n:   > ${ELIDED} [@${KEY}]\n`;

// Pandoc reads no quotation between marks typed as character references, nor
// between guillemets: it prints the marks as text. A quotation there that the
// grammar missed is still one the export shows, so it blocks.
test('cross-check: a quotation Pandoc prints between plain marks blocks where the grammar missed it, and not where the grammar reads it', needsTool('pandoc'), async () => {
  const drafts = [
    `Its authors concluded that &ldquo;${MADE}&rdquo; [@${KEY}, p. 2].`,
    `Its authors concluded that &quot;${MADE}&quot; [@${KEY}, p. 2].`,
    `Ils concluent que « ${MADE} » [@${KEY}, p. 2].`,
  ];
  const readings = await Promise.all(drafts.map((md) => readWithPandoc(md)));
  drafts.forEach((md, k) => {
    const reading = readings[k]!;
    assert.equal(reading.status, 'read', md);
    const cites = findCitations(md);
    const missed = compareReadings(md, reading, { cites, quotes: [] });
    assert.equal(missed.rows.length, 1, `${md}\n${JSON.stringify(missed.rows)}`);
    assert.equal(missed.rows[0]!.verdict, 'UNPARSEABLE');
    assert.equal(missed.rows[0]!.citekey, `“${MADE}”`, md);
    assert.match(missed.rows[0]!.reason, /quotation on line 1 that the verifier did not read as one/, md);
    assert.deepEqual(compareReadings(md, reading).rows, [], `${md}: the grammar reads it`);
  });
});

test('cross-check: a quotation Pandoc reads inside one it prints between plain marks is covered with it by the quotation the grammar reads', needsTool('pandoc'), async () => {
  // Pandoc reads the inner quotation and not the outer one, so it does not
  // know the inner one is nested: the outer one's places must not keep it
  // from the grammar's quotation that holds both.
  const drafts = [
    `Its authors concluded that &ldquo;as they put it, 'every point set holds a visible island' in the end&rdquo; [@${KEY}, p. 2].`,
    `Ils concluent que « comme ils l'écrivent, “every point set holds a visible island” à la fin » [@${KEY}, p. 2].`,
  ];
  const readings = await Promise.all(drafts.map((md) => readWithPandoc(md)));
  drafts.forEach((md, k) => {
    const reading = readings[k]!;
    assert.equal(reading.status, 'read', md);
    if (reading.status !== 'read') return;
    assert.ok(reading.quotes.some((q) => !q.plain && q.text === 'every point set holds a visible island'), JSON.stringify(reading.quotes));
    assert.ok(reading.quotes.some((q) => q.plain), JSON.stringify(reading.quotes));
    assert.deepEqual(compareReadings(md, reading).rows, [], md);
  });
});

// Text escaped for HTML often types the mark beside a word through another
// reference: a dash, a no-break or thin space. The draft's words there are
// each its own characters, not the whole run of letters and references, so
// the quotation the grammar reads holds them.
const TOUCHING_REFERENCES = [
  `Its authors concluded&mdash;&ldquo;${MADE}&rdquo; [@${KEY}, p. 2].`,
  `Its authors concluded that &ldquo;${MADE}&rdquo;&nbsp;[@${KEY}, p. 2].`,
  `They wrote &ldquo;${MADE}&rdquo;&mdash;and so on [@${KEY}].`,
  `They wrote &ldquo;${MADE}&rdquo;&thinsp;[@${KEY}].`,
  `Ils disent&nbsp;&laquo;${MADE}&raquo; [@${KEY}].`,
  // Pandoc reads this one, closed by a reference, as a quotation of its own.
  `They wrote "${MADE}&rdquo;&nbsp;[@${KEY}].`,
];

test('cross-check: a quotation whose marks typed as references touch a word through another reference is covered by the quotation the grammar reads', needsTool('pandoc'), async () => {
  // A reference to a character that folds to letters (`™` to `TM`) is part
  // of its word, as Pandoc's printed word holds it, whatever touches it.
  const branded = `They wrote &ldquo;every point set fails for the method of Brand&trade;&rdquo;&nbsp;[@${KEY}].`;
  const readings = await Promise.all([...TOUCHING_REFERENCES, branded].map((md) => readWithPandoc(md)));
  TOUCHING_REFERENCES.forEach((md, k) => {
    const reading = readings[k]!;
    assert.equal(reading.status, 'read', md);
    assert.deepEqual(compareReadings(md, reading).rows, [], `${md}: the grammar reads it`);
    const missed = compareReadings(md, reading, { cites: findCitations(md), quotes: [] });
    assert.equal(missed.rows.length, 1, `${md}\n${JSON.stringify(missed.rows)}`);
    assert.equal(missed.rows[0]!.verdict, 'UNPARSEABLE');
    assert.equal(missed.rows[0]!.citekey, `“${MADE}”`, md);
    assert.match(missed.rows[0]!.reason, /quotation on line 1 that the verifier did not read as one/, md);
  });
  assert.deepEqual(compareReadings(branded, readings.at(-1)!).rows, [], branded);
});

test('cross-check: through the real verify, a faithful quotation whose marks typed as references touch a word through another reference verifies', needsTool('pandoc'), () => {
  // Page 1 of the work, word for word.
  const said = 'In this paper, we study a relaxed version of this question by replacing holes with visible islands';
  const draft = [
    `Its authors concluded&mdash;&ldquo;${said}&rdquo; [@${KEY}, p. 2].`,
    `Its authors concluded that &ldquo;${said}&rdquo;&nbsp;[@${KEY}, p. 2].`,
    `Its authors wrote &ldquo;${said}&rdquo;&mdash;and so on [@${KEY}, p. 2].`,
    '',
  ].join('\n\n');
  const v = verifySection(`# Introduction\n\n${draft}`, BIB);
  assert.doesNotMatch(v.out, /Pandoc is not installed/);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), ['OK', 'OK', 'OK'], JSON.stringify(v.record.quotes, null, 1));
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

test('cross-check: a quotation Pandoc prints between plain marks that the grammar missed is not covered at the place of one Pandoc reads in the same words', needsTool('pandoc'), async () => {
  // The words before the plain one read differently in the draft (`™` is
  // no word character there, and folds to `TM` in what Pandoc prints), so
  // they do not locate it, and its words stand at two places. The quotation
  // Pandoc reads takes the first, which the grammar covers; the plain one
  // may not take it as well.
  const md = `As they write, “${MADE}” [@${KEY}].\n\nThe Brand™ said &ldquo;${MADE}&rdquo; [@${KEY}].\n`;
  const reading = await readWithPandoc(md);
  assert.equal(reading.status, 'read', md);
  if (reading.status !== 'read') return;
  assert.deepEqual(reading.quotes.map((q) => q.plain === true), [false, true], JSON.stringify(reading.quotes));
  const cites = findCitations(md);
  const typed = findQuotes(md, cites).filter((q) => md[q.start] === '“');
  assert.equal(typed.length, 1);
  const rows = compareReadings(md, reading, { cites, quotes: typed }).rows;
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!.citekey, `“${MADE}”`);
  assert.deepEqual(compareReadings(md, reading).rows, [], 'the grammar reads both');
});

test('cross-check: a quotation the grammar misses is not covered by another quotation elsewhere that holds its words', needsTool('pandoc'), async () => {
  // Its words in order, with gaps, in a faithful quotation elsewhere.
  const withFaithful = elidedDraft(`As they write, "${FAITHFUL}" [@${KEY}].\n\n`);
  const cross = compareReadings(withFaithful, await readWithPandoc(withFaithful));
  const row = cross.rows.find((r) => r.citekey.includes('would thank her sponsors'));
  assert.ok(row, `the elided block quote is reported: ${JSON.stringify(cross.rows)}`);
  assert.match(row.reason, /block quotation on line 6 /);
  assert.equal(cross.rows.length, 1, 'the faithful quotation, which the grammar reads, is not reported');

  // The same words, run together, in a quotation the grammar reads elsewhere:
  // each place Pandoc quotes them needs a quotation the grammar reads there.
  const twice = [
    '# Introduction',
    '',
    `They write, "it is clear that the bound holds in every case" [@${KEY}].`,
    '',
    'Term',
    `:   > it is clear that the bound holds [@${KEY}]`,
    '',
  ].join('\n');
  const again = compareReadings(twice, await readWithPandoc(twice));
  assert.deepEqual(again.rows.map((r) => r.citekey), ['“it is clear that the bound holds”'], JSON.stringify(again.rows));
  assert.match(again.rows[0]!.reason, /block quotation on line 6 /);
});

test('cross-check: the reason gives the line where Pandoc quotes the words, not an earlier line that opens with them', needsTool('pandoc'), async () => {
  const draft = elidedDraft('The first author would like to thank the referees, who read the proof closely.\n\n');
  const cross = compareReadings(draft, await readWithPandoc(draft));
  assert.equal(cross.rows.length, 1, JSON.stringify(cross.rows));
  assert.match(cross.rows[0]!.reason, /block quotation on line 6 /);
});

test("cross-check: a quotation Pandoc and the grammar both read is covered with its links, code, math, notes and citations, and its words in prose elsewhere", needsTool('pandoc'), async () => {
  for (const md of [
    `They write "every [point set](https://example.org/a-b) in general position holds" [@${KEY}].`,
    `They write "every [point set][ps] in general position holds" [@${KEY}].\n\n[ps]: https://example.org`,
    `They write "every point set \`P\` in general position holds" [@${KEY}].`,
    `They write "every point set $P_n$ in general position holds" [@${KEY}].`,
    `They write "every point set[^1] in general position holds" [@${KEY}].\n\n[^1]: As they define it.`,
    `They write "every point set^[as they define it] in general position holds" [@${KEY}].`,
    `They write "every point set [see @${KEY}, p. 2] in general position holds".`,
    `They write "every point set in [general]{.smallcaps} position holds" [@${KEY}].`,
    `They write "every point set in <span>general</span> position&nbsp;holds" [@${KEY}].`,
    `They write "every point set in **general** position holds" [@${KEY}].`,
    `> 1. every point set in general position\n> 2. holds an island [@${KEY}]`,
    `They write "every point set in general position holds" [@${KEY}]. Indeed every point set in general position holds one.`,
    `They write "every point set in general position holds" [@${KEY}], and "every point set in general position holds" [@${KEY}] again.`,
    // A word Pandoc does not print (a link's address, a citation's locator,
    // math) that is also the next word it prints is passed over, not taken.
    `They write "every [point](https://x.org/set) set in general position holds" [@${KEY}].`,
    `They write "every point set [@${KEY}, p. 3] 3 times in general position holds" [@${KEY}].`,
    `They write "for a set $S$ S holds in general position always" [@${KEY}].`,
    // Where Pandoc does print such a word (`{set}` is text here), the word
    // after it is the next one.
    `They write "every point {set} set holds in general position" [@${KEY}].`,
    // So it is in the words around it, which tell its place from the same
    // words in prose elsewhere.
    `They write every point set in general position holds as said.\n\nThey [write](https://x.org/write) "every point set in general position holds" as said [@${KEY}].`,
    `They write every point set in general position holds as said here.\n\nThey write "every point set in general position holds" [as](https://x.org/said) said here [@${KEY}].`,
  ]) {
    const cross = compareReadings(md, await readWithPandoc(md));
    assert.deepEqual(cross.rows, [], `${md}\n${JSON.stringify(cross.rows)}`);
  }
});

test('cross-check: through verify and done, a quotation the grammar misses blocks though another quotation holds its words', needsTool('pandoc'), async () => {
  const draft = elidedDraft(`As they write, "${FAITHFUL}" [@${KEY}].\n\n`);
  const v = verifySection(draft, BIB);
  const row = crossRows(v).find((r) => r.citekey.includes('would thank her sponsors'));
  assert.ok(row, JSON.stringify(v.record.citations, null, 1));
  assert.match(row.reason, /block quotation on line 6 /);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');

  const root = await compiledPaper({
    title: 'Visible Islands',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: draft.replace('# Introduction\n\n', ''), sources: [KEY] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'docx'], root);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /BLOCKED/);
  assert.match(out, /would thank her sponsors/);
  const exportDir = join(root, '.paper', 'export');
  assert.deepEqual(existsSync(exportDir) ? readdirSync(exportDir) : [], [], 'nothing is exported');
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

// Formulas whose every command is one Pandoc's math reader converts, but not
// where it stands: a siunitx unit outside a unit's argument, \right with no
// \left, \big with no delimiter. Pandoc warns that it cannot convert them and
// prints each as typed, the DOI included, while its reading still holds a
// Math node there.
const UNCONVERTED = [
  `A model $\\metre 10.9999/metre$ holds [@${KEY}].`,
  '',
  'A bound $\\right 10.9999/right$ holds, and so does $x \\big 10.9999/big$.',
  '',
  // Formulas the reader converts stay formulas.
  'A rate $\\SI{3}{\\metre} = 10.0001/n$, and $\\left( x \\right) = 10.0002/n$ and $\\big( x \\big) = 10.0003/n$.',
  '',
].join('\n');

test("cross-check: through the real verify, a bare DOI in math Pandoc's math reader cannot convert is RAW_CITATION, whatever its commands", needsTool('pandoc'), async () => {
  const reading = await readWithPandoc(UNCONVERTED);
  assert.equal(reading.status, 'read');
  assert.equal(reading.math.length, 6, 'Pandoc reads each formula as math');
  const v = verifySection(`# Introduction\n\n${UNCONVERTED}`, BIB);
  const raw = rawKeys(v);
  assert.deepEqual(raw.sort(), ['10.9999/big', '10.9999/metre', '10.9999/right'], JSON.stringify(v.record.citations));
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK');
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test("cross-check: done refuses a docx export of a bare DOI in math Pandoc prints as typed", needsTool('pandoc'), async () => {
  // The section's record is clean (the fixture writes it), so this is
  // done's own check of the exact text it exports.
  const out = await refusedExport(`A bound $x \\big 10.9999/big$ holds [@${KEY}].\n`);
  assert.match(out, /BLOCKED/);
  assert.match(out, /10\.9999\/big/);
});

// Formulas Pandoc prints as typed whose span in the draft is not the TeX
// Pandoc reads: one that wraps in a block quote keeps the quote's `> `
// markers in the draft, and inline math that ends in an escaped dollar keeps
// the `\$` in Pandoc's reading. Each docx prints its DOI.
const QUOTED_MATH = [
  `One claim rests on this work [@${KEY}].`,
  '',
  '> A bound $x \\big',
  '> 10.9999/quote$ holds.',
  '',
  '> $$',
  '> \\left 10.9999/left',
  '> $$',
  '',
  'And $x \\big 10.9999/gg \\$$ holds.',
  '',
].join('\n');

test("cross-check: through the real verify, a bare DOI in math Pandoc prints as typed is RAW_CITATION in a block quote and before an escaped dollar", needsTool('pandoc'), async () => {
  const reading = await readWithPandoc(QUOTED_MATH);
  assert.equal(reading.status, 'read');
  assert.deepEqual(reading.math.map((m) => m.tex), ['x \\big 10.9999/quote', '\n\\left 10.9999/left\n', 'x \\big 10.9999/gg \\$'], 'Pandoc reads each formula as math');
  const v = verifySection(`# Introduction\n\n${QUOTED_MATH}`, BIB);
  const rows = v.record.citations.filter((c) => c.verdict === 'RAW_CITATION');
  assert.deepEqual(rows.map((c) => c.citekey).sort(), ['10.9999/gg', '10.9999/left', '10.9999/quote'], JSON.stringify(v.record.citations));
  // The grammar found each formula in Pandoc's answer itself: no row is one
  // of the backstops behind it, which read Pandoc's own TeX or prose and say so.
  for (const c of rows) assert.doesNotMatch(c.reason, /stands in the formula|Pandoc prints it as text/, `${c.citekey}: ${c.reason}`);
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK');
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test('cross-check: done refuses a docx export of a bare DOI in math Pandoc prints as typed, in a block quote and before an escaped dollar', needsTool('pandoc'), async () => {
  const out = await refusedExport(QUOTED_MATH);
  assert.match(out, /BLOCKED/);
  for (const doi of ['10.9999/quote', '10.9999/left', '10.9999/gg']) assert.ok(out.includes(`"${doi}" is RAW_CITATION`), `${doi} is named: ${out}`);
  assert.doesNotMatch(out, /stands in the formula|Pandoc prints it as text/, 'the grammar found each formula itself');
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

test('cross-check: a Pandoc that refused --sandbox once is still asked with --sandbox on the next read', { skip: !POSIX }, async () => {
  // A refusal that comes once (a Pandoc upgraded mid-run, a wrapper that failed
  // once) says nothing about the next run: every read tries the sandbox first.
  const scratch = mkdtempSync(join(tmpdir(), 'pensmith-sandbox-once-'));
  const log = join(scratch, 'calls');
  const refused = join(scratch, 'refused');
  const PATH = fakePandocPath(
    `echo "$*" >> '${log}'\n` +
    `case " $* " in *" --sandbox "*) if [ ! -e '${refused}' ]; then : > '${refused}'; echo "Unknown option --sandbox." >&2; exit 6; fi;; esac\n` +
    `echo '{"pandoc-api-version":[1,23,1],"meta":{},"blocks":[]}'`,
    { readsJson: false },
  );
  const saved = process.env['PATH'];
  process.env['PATH'] = PATH;
  let first, second;
  try {
    first = await readWithPandoc('One claim.\n');
    second = await readWithPandoc('Another claim.\n');
  } finally {
    if (saved === undefined) delete process.env['PATH'];
    else process.env['PATH'] = saved;
  }
  assert.equal(first.status, 'read', JSON.stringify(first));
  assert.equal(second.status, 'read', JSON.stringify(second));
  const calls = readFileSync(log, 'utf8').trim().split('\n');
  assert.deepEqual(
    calls.map((c) => c.split(' ').includes('--sandbox')),
    [true, false, true],
    `the refused read is retried without --sandbox, and the next read asks for it again:\n${calls.join('\n')}`,
  );
});

/** A one-section paper verified and compiled for a clean draft, whose DRAFT.md is then `edited`. */
async function editedSinceVerify(edited: string): Promise<string> {
  const root = await compiledPaper({
    title: 'Visible Islands',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: `One claim rests on this work [@${KEY}].\n`, sources: [KEY] }],
  });
  writeFileSync(join(root, '.paper', 'sections', '01-intro', 'DRAFT.md'), edited);
  return root;
}

test("cross-check: compile's re-check refuses a section edited since verify that holds a quotation only Pandoc reads", needsTool('pandoc'), async () => {
  const root = await editedSinceVerify(`One claim rests on this work [@${KEY}].\n\nTerm\n:   > ${MADE} [@${KEY}]\n`);
  const r = runCli(['compile', '--yolo'], root);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /REFUSED/);
  assert.match(out, /UNPARSEABLE[\s\S]*every point set in general position/, 'the refusal names the quotation');
  assert.match(out, /No DRAFT\.md written/);
});

test("cross-check: compile's re-check refuses a section edited since verify that holds a bare DOI in math Pandoc prints as typed", needsTool('pandoc'), async () => {
  const root = await editedSinceVerify(`One claim rests on this work [@${KEY}], and a bound $x \\big 10.9999/big$ holds.\n`);
  const r = runCli(['compile', '--yolo'], root);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /REFUSED/);
  assert.match(out, /RAW_CITATION[\s\S]*10\.9999\/big/, 'the refusal names the DOI');
  assert.match(out, /No DRAFT\.md written/);
});

test("cross-check: compile's re-check checks the keys only Pandoc reads, and counts them as cited", { skip: !POSIX }, async () => {
  // A Pandoc whose reading cites `keys`; the grammar reads no citation in the draft.
  const pandocCiting = (keys: string[]): string => {
    const cite = { t: 'Cite', c: [keys.map((k) => ({ citationId: k, citationPrefix: [], citationSuffix: [], citationMode: { t: 'NormalCitation' }, citationNoteNum: 1, citationHash: 0 })), []] };
    return fakePandocPath(`echo '${JSON.stringify({ 'pandoc-api-version': [1, 23, 1], meta: {}, blocks: [{ t: 'Para', c: [cite] }] })}'`, { readsJson: false });
  };
  const draft = 'One claim rests on a work the grammar does not read as cited.\n';
  // Not in CITATIONS.bib: Pass 1 checks it, and the compile is refused.
  const unknown = runCli(['compile', '--yolo'], await editedSinceVerify(draft), { PATH: pandocCiting(['ghost2021']) });
  assert.equal(unknown.status, 2, unknown.stdout + unknown.stderr);
  assert.match(unknown.stdout + unknown.stderr, /ghost2021/);
  // The assigned work: Pass 1 checks it, and the section cites it, so it compiles.
  const assigned = runCli(['compile', '--yolo'], await editedSinceVerify(draft), { PATH: pandocCiting([KEY]) });
  assert.equal(assigned.status, 0, assigned.stdout + assigned.stderr);
});

test('Pass 1 checks a key only Pandoc reads, and says so', async () => {
  const bib = await parseBibForPass1(BIB);
  const rows = await runPass1('A draft that cites nothing the grammar reads.', bib, { extraKeys: [KEY] });
  const row = rows.find((r) => r.citekey === KEY);
  assert.equal(row?.verdict, 'OK', JSON.stringify(rows));
  assert.match(row.reason, /Pandoc/);
});

test("Pass 1 reads Pandoc's own TeX of a formula it prints as typed, so a DOI there blocks though the grammar did not find the formula", async () => {
  // The grammar reads `$x = 10.9999/hidden$` as a formula; Pandoc's reading
  // holds other TeX for it, as a future difference between the two would.
  const raw = async (md: string, unconverted: string[]): Promise<string[]> =>
    (await rawRows(md, { unconvertedMath: new Set(unconverted) })).map((r) => r.citekey);
  assert.deepEqual(await raw('A ratio $x = 10.9999/hidden$ holds.\n', []), [], 'a formula on its own');
  assert.deepEqual(await raw('A ratio $x = 10.9999/hidden$ holds.\n', ['x = 10.9999/hidden + \\right']), ['10.9999/hidden']);
  // A volume, its issue and its pages too.
  assert.deepEqual(await raw('A ratio $x$ holds.\n', ['\\right 12(3), 45-67']), ['12(3), 45-67']);
  // A DOI the grammar already reports is reported once.
  assert.deepEqual(await raw('As 10.9999/typed says, $x$ holds.\n', ['\\right 10.9999/typed']), ['10.9999/typed']);
  const rows = await rawRows('A ratio $x$ holds.\n', { unconvertedMath: new Set(['x \\big 10.9999/hidden']) });
  assert.match(rows.find((r) => r.citekey === '10.9999/hidden')?.reason ?? '', /x \\big 10\.9999\/hidden/, 'the reason shows the formula');
  // A cited key that looks like the DOI does not stand for it.
  assert.deepEqual(await raw('See [@10.9999/key], and $x$ holds.\n', ['\\right 10.9999/key']), ['10.9999/key']);
});

// A Pandoc whose reading of the draft is one paragraph of `inlines`, and
// whose math reader converts no formula.
const pandocReadingAs = (inlines: unknown[]): string => {
  const doc = { 'pandoc-api-version': [1, 23, 1], meta: {}, blocks: [{ t: 'Para', c: inlines }] };
  return fakePandocPath(
    `case " $* " in *" --from json "*) echo '<p>typed</p>'; exit 0;; *" --to json "*) printf '%s\\n' '${JSON.stringify(doc)}'; exit 0;; esac\nexit 3`,
    { readsJson: false },
  );
};

// A Pandoc whose reading holds `tex` for the draft's formula, which its math
// reader cannot convert: Pandoc then prints the TeX as typed.
const pandocPrintingTyped = (tex: string): string => pandocReadingAs([{ t: 'Math', c: [{ t: 'InlineMath' }, tex] }]);

test("cross-check: through the real verify, a DOI in a formula Pandoc prints as typed blocks though its TeX is not the draft's", { skip: !POSIX }, () => {
  const v = verifySection(`# Introduction\n\nA ratio $x = 10.9999/hidden$ holds [@${KEY}].\n`, BIB, { PATH: pandocPrintingTyped('x = 10.9999/hidden + y') });
  const raw = rawKeys(v);
  assert.deepEqual(raw, ['10.9999/hidden'], JSON.stringify(v.record.citations));
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test("cross-check: done refuses an export of a DOI in a formula Pandoc prints as typed though its TeX is not the draft's", { skip: !POSIX }, async () => {
  const out = await refusedExport(`A ratio $x = 10.9999/hidden$ holds [@${KEY}].\n`, { PATH: pandocPrintingTyped('x = 10.9999/hidden + y') });
  assert.match(out, /BLOCKED/);
  assert.match(out, /"10\.9999\/hidden" is RAW_CITATION/);
});

test("cross-check: through the real verify and done, a DOI Pandoc prints as text where the grammar reads a formula blocks", { skip: !POSIX }, async () => {
  // Pandoc's reading holds no math here: it prints the DOI as text, as a
  // future difference between the two readings would.
  const draft = `A ratio $x = 10.9999/hidden$ holds [@${KEY}].\n`;
  const PATH = pandocReadingAs([{ t: 'Str', c: 'A' }, { t: 'Space' }, { t: 'Str', c: 'ratio' }, { t: 'Space' }, { t: 'Str', c: '10.9999/hidden' }]);
  const v = verifySection(`# Introduction\n\n${draft}`, BIB, { PATH });
  const raw = v.record.citations.filter((c) => c.verdict === 'RAW_CITATION');
  assert.deepEqual(raw.map((c) => c.citekey), ['10.9999/hidden'], JSON.stringify(v.record.citations));
  assert.match(raw[0]!.reason, /Pandoc prints it as text/);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
  assert.match(await refusedExport(draft, { PATH }), /"10\.9999\/hidden" is RAW_CITATION/);
});

test("cross-check: through the real verify and done, a volume and its pages, a numeric marker and an entry Pandoc prints as text where the grammar reads a formula block", { skip: !POSIX }, async () => {
  // As above, Pandoc's reading holds no math: it prints each kind as text.
  const draft = `A ratio $x = 12(3), 45-67 + [1] + 2020;4(1):11-20$ holds [@${KEY}].\n`;
  const words = ['A', 'ratio', '12(3),', '45-67', '+', '[1]', '+', '2020;4(1):11-20'];
  const PATH = pandocReadingAs(words.flatMap((w, i) => [...(i > 0 ? [{ t: 'Space' }] : []), { t: 'Str', c: w }]));
  const rows = ['12(3), 45-67', '[1]', '2020;4(1):11-20'];
  const v = verifySection(`# Introduction\n\n${draft}`, BIB, { PATH });
  const raw = v.record.citations.filter((c) => c.verdict === 'RAW_CITATION');
  assert.deepEqual(raw.map((c) => c.citekey), rows, JSON.stringify(v.record.citations));
  for (const c of raw) assert.match(c.reason, /Pandoc prints it as text: "A ratio 12\(3\), 45-67 \+ \[1\] \+ 2020;4\(1\):11-20"/, c.reason);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
  const out = await refusedExport(draft, { PATH });
  for (const key of rows) assert.ok(out.includes(`"${key}" is RAW_CITATION`), `${key}\n${out}`);
});

test("cross-check: through the real verify and done, a DOI in display math Pandoc ends at the first `$$` after a backslash blocks", needsTool('pandoc'), async () => {
  // Pandoc ends display math at the first `$$`, a `\$$` too, so it reads
  // `x \big 10.9999/dd \` and prints it as typed; the grammar's span runs on
  // to the third `$`, so Pandoc's TeX is not the draft's.
  const draft = `One claim rests on this work [@${KEY}].\n\nA bound $$x \\big 10.9999/dd \\$$$ holds.\n`;
  const reading = await readWithPandoc(draft);
  assert.equal(reading.status, 'read');
  assert.deepEqual(reading.math.map((m) => m.tex), ['x \\big 10.9999/dd \\']);
  const v = verifySection(`# Introduction\n\n${draft}`, BIB);
  assert.deepEqual(rawKeys(v), ['10.9999/dd'], JSON.stringify(v.record.citations));
  assert.equal(v.status, 2, v.out);
  assert.match(await refusedExport(draft), /"10\.9999\/dd" is RAW_CITATION/);
});

test("Pandoc's reading holds the text it prints as prose: no math, code, raw markup, link address or cited key", needsTool('pandoc'), async () => {
  const md = [
    'A *10.1111*/emph and `10.2222/code` and $x = 10.3333/math$ and [text 10.4444/link](https://doi.org/10.5555/target).',
    '',
    'See [see 10.6666/prefix @key, p. 3 and 10.7777/suffix] and [@10.8888/citekey].',
    '',
    'A note.^[In a note 10.9999/note.]',
    '',
    '```',
    '10.1010/fenced',
    '```',
    '',
    '<!-- 10.1212/comment -->',
    '',
    '> A quoted 10.1313/quote, and `"10.1414/smart"`, "10.1515/curly".',
    '',
  ].join('\n');
  const reading = await readWithPandoc(md);
  assert.equal(reading.status, 'read');
  if (reading.status !== 'read') return;
  assert.deepEqual(rawCitationsInProse(reading.prose).map((d) => d.raw), [
    '10.1111/emph', '10.4444/link', '10.6666/prefix', '10.7777/suffix', '10.9999/note', '10.1313/quote', '10.1515/curly',
  ], reading.prose.text);
});

test("Pandoc's reading keeps apart the words a citation, a note's mark or a cell's edge stands between, and a note's text out of the quotation its mark stands in", needsTool('pandoc'), async () => {
  const typedIn = async (md: string): Promise<string[]> => {
    const reading = await readWithPandoc(md);
    assert.equal(reading.status, 'read', md);
    return reading.status === 'read' ? rawCitationsInProse(reading.prose).map((r) => r.raw) : [];
  };
  // Pandoc prints the citation, the note's number or the cell's edge between
  // the name and the year, so they are no author and year.
  assert.deepEqual(await typedIn('As argued by Smith [@smith2020] (2020), and by Doe [see @doe, p. 3] (2019).'), []);
  assert.deepEqual(await typedIn('Ghost Monthly 12(3), [@k] 45-67 and (Roe, @k 2018).'), []);
  assert.deepEqual(await typedIn('Smith[^1] (2020) showed it, as did Doe^[See also Roe] (2019).\n\n[^1]: See also Jones'), []);
  assert.deepEqual(await typedIn('| Author | Year |\n|---|---|\n| Smith | (2020) |\n| Jones | (2019) |'), []);
  // Text that runs on in one cell, one note or one citation's text is read.
  assert.deepEqual(await typedIn('| Work | n |\n|---|---|\n| Smith (2020) | [3] |\n\nA note.^[See Doe (2019).] And [@k, and Roe (2018)].'), [
    'Smith (2020)', '[3]', 'Doe (2019)', 'Roe (2018)',
  ]);
  // A numeric marker in a quotation is the source's own; one in a note whose
  // mark stands in the quotation is the draft's.
  assert.deepEqual(await typedIn('> A quoted line with [2] in it.[^1]\n\n[^1]: See [1].\n\nThey wrote "as [3] shows^[See [4].] here" [@k].'), ['[1]', '[4]']);
});

// Pandoc reads no quotation between guillemets, low-high marks, corner
// brackets or TeX's quotes, so its prose holds a marker there as plain text.
// The grammar's quotation rule reads those marks in the draft, and the
// quotation is checked against its source there, so the marker passes where
// the grammar read it in a quotation, and only there.
test("Pass 1 takes a numeric marker Pandoc prints out of its own quotations for a quotation's own only where the grammar read it in one", needsTool('pandoc'), async () => {
  const typedIn = async (md: string): Promise<string[]> => {
    const reading = await readWithPandoc(md);
    assert.equal(reading.status, 'read', md);
    return reading.status === 'read' ? rawKeysWith(md, reading.prose) : [];
  };
  assert.deepEqual(await typedIn("They wrote « as [3] shows » [@k], „as [6] shows“, 「as [7] shows」 and ``as [8-9] shows''."), []);
  assert.deepEqual(await typedIn('A claim.^[They write « as [2] shows » [@k].]\n\n- « as [2] shows »\n- »as [2] shows«'), []);
  // A note written in the quotation is the draft's own text, as in a
  // quotation Pandoc reads; a marker before a mark that opens nothing, or in
  // the next paragraph, is in no quotation.
  assert.deepEqual(await typedIn('They wrote « as [3] shows^[See [4].] here » [@k].'), ['[4]']);
  assert.deepEqual(await typedIn('They wrote [5] « alone.\n\nA new paragraph with [6] » here.'), ['[5]', '[6]']);
  // Each marker the grammar read in a quotation passes one that Pandoc
  // prints. A copy typed where the grammar reads math and Pandoc a table
  // still blocks: between guillemets or not, and whether Pandoc reads the
  // draft's quotation as one (straight marks) or prints its marks as text.
  const hidden = (typed: string): string => `A bound $x\n---\nas shown in ${typed} y$ here.`;
  assert.deepEqual(await typedIn(hidden('«[3]»')), ['[3]']);
  assert.deepEqual(await typedIn(`They wrote « as [3] shows » [@k].\n\n${hidden('«[3]»')}`), ['[3]']);
  assert.deepEqual(await typedIn(`They wrote "as [3] shows" [@k].\n\n${hidden('«[3]»')}`), ['[3]']);
  assert.deepEqual(await typedIn(`They wrote « as [3] shows » [@k] and „as [3] shows“ [@k].\n\n${hidden('[3]')}`), ['[3]']);
});

test('cross-check: through the real verify, prose lists, statistics and counts of citations are no reference list, and a bold "Sources" blocks only its own entries', needsTool('pandoc'), () => {
  // Pandoc prints the bold heading as the plain word, and a list item with
  // its marker: its prose must end the heading's scope where the draft does.
  for (const draft of [PROSE_LISTS_DRAFT(KEY), STATISTICS_DRAFT(KEY), CITATION_COUNTS(KEY), PLACES_DRAFT(KEY)]) {
    const v = verifySection(draft, BIB);
    assert.deepEqual(rawKeys(v), [], `${draft}\n${v.out}`);
    assert.equal(v.status, 0, v.out);
    assert.equal(v.record.status, 'verified');
  }
  const v = verifySection(SOURCES_THEN_FINDINGS(KEY), BIB);
  assert.deepEqual(rawKeys(v), SOURCES_ROWS, JSON.stringify(v.record.citations));
  assert.equal(v.status, 2, v.out);
});

test("cross-check: through the real verify, a year after a citation, after a note's mark or in a table's next cell is no citation typed as text", needsTool('pandoc'), () => {
  const draft = [
    `As argued by Leuchtner [@${KEY}] (2022), every point set holds an island.[^1]`,
    '',
    'Leuchtner[^2] (2022) showed the same for larger sets.',
    '',
    '| Author | Year |',
    '|---|---|',
    '| Leuchtner | (2022) |',
    '',
    '[^1]: See also Leuchtner',
    '',
    '[^2]: With Nicolás',
    '',
  ].join('\n');
  const v = verifySection(`# Introduction\n\n${draft}`, BIB);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

// Pandoc prints a table's cells and caption each on a line of its own, where
// the draft holds them in a row. A column or a caption named as a reference
// list is no reference list's heading, and the years and the list after it
// are no entries.
test('cross-check: through the real verify, a table column or caption named as a reference list is no reference list typed as text', needsTool('pandoc'), () => {
  const draft = [
    `The methods compared are listed below [@${KEY}].`,
    '',
    '| Method | Accuracy | Reference |',
    '|---|---|---|',
    `| Islands | 0.9 | [@${KEY}] |`,
    '',
    '| Work | References | Sources |',
    '|---|---|---|',
    '| Islands | 2022 | 3 |',
    '| Hulls | 2019 | 4 |',
    '',
    ': Bibliography',
    '',
    '+-----------------+------+',
    '| Further reading | Year |',
    '+=================+======+',
    '| Islands         | 2022 |',
    '+-----------------+------+',
    '',
    'The study ran in 2021 and 2022.',
    '',
    '- A first point, made in 2020.',
    '- A second point.',
    '',
  ].join('\n');
  const v = verifySection(`# Introduction\n\n${draft}`, BIB);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

// A correct, cited quotation that keeps the source's own reference marker,
// in each kind of quotation mark Pandoc prints as it stands: Pandoc reads no
// quotation there, so its prose holds the marker as plain text, and the
// quotation rule is what says it is the source's own.
test("cross-check: through the real verify, a source's own marker in a quotation in guillemets, low-high marks, corner brackets or TeX quotes is no citation typed as text", needsTool('pandoc'), () => {
  const q = 'However, a famous construction due to Horton [2] shows that this is false';
  const draft = [
    `The authors write « ${q} » [@${KEY}].`,
    `The authors write »${q}« [@${KEY}].`,
    `The authors write „${q}“ [@${KEY}].`,
    `The authors write ‚${q}‘ [@${KEY}].`,
    `The authors write ‹${q}› [@${KEY}].`,
    `The authors write 「${q}」 [@${KEY}].`,
    `The authors write \`\`${q}'' [@${KEY}].`,
    `The authors write "${q}" [@${KEY}].`,
    '',
  ].join('\n\n');
  const v = verifySection(`# Introduction\n\n${draft}`, BIB);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
  assert.equal(v.record.quotes.length, 8, JSON.stringify(v.record.quotes));
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

// The same, in marks typed as character references: Pandoc prints the
// marks as text, so its prose holds the marker as plain text, and the
// quotation rule must know those marks too.
test("cross-check: through the real verify, a source's own marker in a quotation in marks typed as character references is no citation typed as text", needsTool('pandoc'), () => {
  const v = verifyMarkerInReferenceMarks(KEY);
  assert.doesNotMatch(v.out, /Pandoc is not installed/);
});

// A `‘` typed as a reference before a clipped word opens a quotation the
// grammar reads, as the quotations Pandoc prints between plain marks are
// read, so the two agree and the words after it are checked.
test('cross-check: through the real verify, a quotation that opens with a mark typed as a reference before a clipped word is read and checked', needsTool('pandoc'), () => {
  verifyClippedWordMarks(KEY);
});

// A quotation in the suffix of a citation inside a quotation: Pandoc prints a
// straight `"` typed there as a plain `”` when the quotation around it is a
// double one, and the words are no part of that quotation's checked text, so
// the grammar reads them as a quotation of the citation.
test('cross-check: through the real verify, a quotation in the suffix of a citation inside a quotation is read, checked, and blocks no faithful one', needsTool('pandoc'), () => {
  verifyQuotationInCitationInQuotation(KEY);
});

// The checked text of a quotation leaves out the prefix and suffix of a
// citation inside it, and Pandoc prints the words there apart from the
// quotation: a straight `"` typed in a double quotation it reads becomes a
// plain `”`, an opening one too, which no pair of marks it reads holds. A
// grammar that missed the quotation in the suffix would leave those words
// unread, so Pandoc's reading blocks it; the grammar's own reading is covered.
test('cross-check: a quotation Pandoc prints in the suffix of a citation inside a quotation blocks where the grammar did not read it', needsTool('pandoc'), async () => {
  const draft = (row: (typeof QUOTATION_IN_QUOTATION)[number]): string => quotationInQuotationDraft(row, KEY, INVENTED_SENTENCE);
  const straightInCurly = QUOTATION_IN_QUOTATION[0]!;
  const [, , lead, tail] = straightInCurly;
  for (const [where, md] of [
    ...QUOTATION_IN_QUOTATION.map((row) => [row[0], draft(row)] as const),
    ['curly marks around straight ones in a block quote', `> ${draft(straightInCurly)}`],
    ['curly marks around curly ones', draft(['curly marks around curly ones', '“', lead, tail, '”', '“', '”'])],
  ] as const) {
    const cites = findCitations(md);
    const read = findQuotes(md, cites);
    const withoutSuffix = read.filter((q) => !cites.some((c) => c.start <= q.start && q.end <= c.end));
    assert.equal(read.length, withoutSuffix.length + 1, `${where}: the grammar reads the suffix's quotation: ${JSON.stringify(read.map((q) => q.text))}`);
    const reading = await readWithPandoc(md);
    const missed = compareReadings(md, reading, { cites, quotes: withoutSuffix }).rows.filter((r) => r.verdict === 'UNPARSEABLE');
    assert.equal(missed.length, 1, `${where}: ${JSON.stringify(missed)}`);
    assert.match(missed[0]!.citekey, /visible islands of every size/, where);
    assert.deepEqual(compareReadings(md, reading, { cites, quotes: read }).rows, [], `${where}: the grammar's reading covers it`);
  }
});

// The reason of a typed citation only Pandoc prints says to write its
// bracket as `\(` or `\[` if it is no citation, so that must pass with
// Pandoc as well, in a spelling the grammar itself does not read.
test('cross-check: through the real verify, a bracket escaped in a spelling only Pandoc reads as a citation is no citation typed as text', needsTool('pandoc'), () => {
  const draft = `A period such as \\(USSR, 1922--1991) and a range such as \\[2--4] are text, as is Leuchtner *et al.* \\(2022) [@${KEY}].\n`;
  const v = verifySection(`# Introduction\n\n${draft}`, BIB);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

/** The draft of the typed citations' tests: a citation of KEY, then `md`. */
const typedDraft = (md: string): string => `One claim rests on this work [@${KEY}].\n\n${md}\n`;

/** Pandoc's reading of each draft of `cases`, read at once: each read is a process of its own. */
const readEach = (cases: ReadonlyArray<{ md: string }>): Promise<PandocReading[]> =>
  Promise.all(cases.map(({ md }) => readWithPandoc(typedDraft(md))));

/**
 * Check that verify `v` of `draft` passed its citation of KEY and failed, and
 * that `done --format docx` refuses the draft, naming each of `rows` as a
 * RAW_CITATION.
 */
async function blocksEachRow(v: VerifiedSection, draft: string, rows: readonly string[], shape: string): Promise<void> {
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', shape);
  assert.equal(v.status, 2, `${shape}\n${v.out}`);
  assert.equal(v.record.status, 'failed', shape);
  const out = await refusedExport(draft);
  assert.match(out, /BLOCKED/, shape);
  for (const key of rows) assert.ok(out.includes(`"${key}" is RAW_CITATION`), `${shape}: ${key}\n${out}`);
}

/**
 * Check, through the real verify and `done --format docx`, that the typed
 * citations of `typed` (a DOI, a volume and its pages and, out of a
 * quotation Pandoc prints, a numeric marker) are RAW_CITATION rows and
 * block, and that the grammar reads what Pandoc prints (`reading`). Gives
 * Pandoc's math.
 */
async function typedCitationsBlock(typed: TypedCitations, reading: PandocReading): Promise<PandocMath[]> {
  const { shape } = typed;
  assert.equal(reading.status, 'read', shape);
  if (reading.status !== 'read') return [];
  const draft = typedDraft(typed.md);
  const rows = typedRows(typed, true);
  const v = verifySection(`# Introduction\n\n${draft}`, BIB);
  assert.deepEqual(rawKeys(v), rows, `${shape}: ${JSON.stringify(v.record.citations)}`);
  assert.deepEqual(crossRows(v), [], `${shape}: the grammar reads what Pandoc prints`);
  await blocksEachRow(v, draft, rows, shape);
  return reading.math;
}

// Pandoc ends math in a block quote at the next item of a list or the next
// definition there or at a `>` line with nothing else on it, and reads a
// fenced code block in a block quote, and an indented line after a blank one
// in a list item or under one, as code, so the docx holds the DOI, the volume
// and its pages and the numeric marker after the `$`. Pandoc's own prose
// holds the DOI, but only the grammar reports the other two, so it must read
// the same.
test('cross-check: through the real verify and done, typed citations after a `$` that ends in a block quote or stands in code there or in a list item are RAW_CITATION and block', needsTool('pandoc'), async () => {
  const readings = await readEach(TYPED_AFTER_ENDED_MATH);
  for (const [k, typed] of TYPED_AFTER_ENDED_MATH.entries()) {
    assert.deepEqual(await typedCitationsBlock(typed, readings[k]!), [], `${typed.shape}: Pandoc reads no math here`);
  }
});

// Pandoc runs math on past a `#` line a column or more in, past a rule a
// setext underline makes a heading's text, and into an item with no text,
// so the `$` after the line break closes one formula and the docx holds the
// typed citations after it.
test('cross-check: through the real verify and done, typed citations after a `$` that closes math Pandoc runs on past a `#` line, a setext heading or an empty item are RAW_CITATION and block', needsTool('pandoc'), async () => {
  const readings = await readEach(TYPED_AFTER_RUN_ON_MATH);
  for (const [k, typed] of TYPED_AFTER_RUN_ON_MATH.entries()) {
    const { shape } = typed;
    const math = await typedCitationsBlock(typed, readings[k]!);
    assert.equal(math.length, 1, `${shape}: Pandoc reads one formula: ${JSON.stringify(math)}`);
    assert.match(math[0]!.tex, /^x\s+[-:] y$/, `${shape}: from \`$x\` to \`y$\`: ${JSON.stringify(math)}`);
  }
});

// Pandoc keeps a list-marker line that continues a note or a definition
// with no blank line before it in the note or the definition, so the
// paragraph after it, four columns in, is the note's text and the docx
// holds the typed citations there. Pandoc's own prose holds the DOI, but the
// grammar must read the other two as well.
test('cross-check: through the real verify and done, typed citations in a note or a definition after a lazy list-marker line are RAW_CITATION and block', needsTool('pandoc'), async () => {
  const readings = await readEach(TYPED_IN_LAZY_NOTE);
  for (const [k, typed] of TYPED_IN_LAZY_NOTE.entries()) {
    assert.deepEqual(await typedCitationsBlock(typed, readings[k]!), [], `${typed.shape}: Pandoc reads no math here`);
  }
});

/**
 * Check, through the real verify and `done --format docx`, that the typed
 * citations of each draft of `cases`, none of which the grammar alone
 * reports, are the RAW_CITATION rows Pandoc's own prose gives, and block.
 */
async function onlyPandocBlocks(cases: readonly TypedInMisreadBlock[]): Promise<void> {
  const readings = await readEach(cases);
  for (const [k, { shape, md, rows }] of cases.entries()) {
    const draft = typedDraft(md);
    assert.equal(readings[k]!.status, 'read', shape);
    assert.deepEqual(findRawCitations(draft), [], `${shape}: the grammar alone reports none of them`);
    const v = verifySection(`# Introduction\n\n${draft}`, BIB);
    const raw = v.record.citations.filter((c) => c.verdict === 'RAW_CITATION');
    assert.deepEqual(raw.map((c) => c.citekey).sort(), [...rows].sort(), `${shape}: ${JSON.stringify(v.record.citations)}`);
    for (const c of raw) assert.match(c.reason, /Pandoc prints it as text: "/, `${shape}: ${c.reason}`);
    await blocksEachRow(v, draft, rows, shape);
  }
}

// In the shapes the grammar still reads differently from Pandoc, a volume
// and its pages, a numeric marker and a typed entry are hidden from the
// grammar, which takes them for part of a formula; Pandoc prints them as
// text, so its own prose must block each kind.
test('cross-check: through the real verify and done, a volume and its pages, a numeric marker and a typed entry Pandoc prints where the grammar reads math are RAW_CITATION and block', needsTool('pandoc'), async () => {
  await onlyPandocBlocks(TYPED_IN_MISREAD_BLOCK);
});

// A typed citation spelled as the grammar does not read it (a range typed
// `--`, a no-break space before the year, a reference list in a block quote
// or numbered `#.`, a marker in emphasis) is one Pandoc prints all the same:
// the docx held each of them before Pandoc's prose was read for every kind.
test('cross-check: through the real verify and done, a typed citation spelled as the grammar does not read it is RAW_CITATION and blocks, as Pandoc prints it', needsTool('pandoc'), async () => {
  await onlyPandocBlocks(TYPED_AS_ONLY_PANDOC_READS);
});

// An escaped bracket says that an author and year, a numeric marker or a
// volume is text. A DOI is one whatever brackets it holds, escaped or not:
// the docx held each of these, as Pandoc prints the DOI where the grammar
// read a formula.
test('cross-check: through the real verify and done, a DOI with an escaped bracket that Pandoc prints where the grammar reads math is RAW_CITATION and blocks', needsTool('pandoc'), async () => {
  await onlyPandocBlocks(ESCAPED_DOI_IN_MISREAD_BLOCK);
});

// A DOI typed with Markdown in it, the grammar's row for it, and the text
// Pandoc 3.1.3 prints for it: the quotes curled, the marks of emphasis,
// strong emphasis, superscript and subscript dropped, an entity decoded.
const MARKED_UP_DOIS: ReadonlyArray<readonly [md: string, row: string, prose: string]> = [
  ["As 10.9999/apos's record shows.\n", "10.9999/apos's", 'As 10.9999/apos’s record shows.'],
  ['As 10.9999/*em* shows.\n', '10.9999/*em*', 'As 10.9999/em shows.'],
  ['As 10.9999/sup^2^ shows.\n', '10.9999/sup^2^', 'As 10.9999/sup2 shows.'],
  ['As 10.9999/sub~2~ shows.\n', '10.9999/sub~2~', 'As 10.9999/sub2 shows.'],
  ['As 10.9999/**st**x shows.\n', '10.9999/**st**x', 'As 10.9999/stx shows.'],
  ['As 10.9999/q"x" shows.\n', '10.9999/q"x', 'As 10.9999/q”x” shows.'],
  ['As 10.9999/‘x’ shows.\n', '10.9999/‘x', 'As 10.9999/“x” shows.'],
  ['As 10.9999/a&amp;b shows.\n', '10.9999/a&amp;b', 'As 10.9999/a&b shows.'],
];

test('Pass 1 reports a DOI typed with Markdown in it once, as Pandoc reads the draft', needsTool('pandoc'), async () => {
  // The drafts are independent, so Pandoc reads them all at once.
  const readings = await Promise.all(MARKED_UP_DOIS.map(([md]) => readWithPandoc(md)));
  for (const [i, [md, row]] of MARKED_UP_DOIS.entries()) {
    const reading = readings[i]!;
    assert.equal(reading.status, 'read', md);
    if (reading.status !== 'read') continue;
    const rows = await rawRows(md, { pandocProse: reading.prose });
    assert.deepEqual(rows.map((r) => r.citekey), [row], md);
  }
});

test('Pass 1 reads the text Pandoc prints as prose, so a typed citation of any kind there blocks though the grammar read it as part of a formula', async () => {
  // A formula Pandoc prints as one holds a number, not a citation.
  assert.deepEqual(await rawKeysWith('A ratio $x = 10.9999/hidden$ holds.\n', `A ratio ${OBJECT_MARK} holds.`), []);
  // Pandoc prints the DOI as text, where the grammar read a formula.
  const [row] = await rawRows('A ratio $x = 10.9999/hidden$ holds.\n', { pandocProse: printedAs('A ratio\n10.9999/hidden$ holds.') });
  assert.equal(row?.citekey, '10.9999/hidden');
  assert.match(row.reason, /a DOI typed as text/);
  assert.match(row.reason, /Pandoc prints it as text: "10\.9999\/hidden\$ holds\."/, 'the reason shows where');
  // A DOI the grammar already reports is reported once, its escapes, dashes
  // and ellipsis as Pandoc prints them.
  assert.deepEqual(await rawKeysWith('As 10.9999/a\\_b--c says, and 10.9999/e... too.\n', 'As 10.9999/a_b–c says, and 10.9999/e… too.'), ['10.9999/a\\_b--c', '10.9999/e']);
  // ... and its quotes, emphasis, super- and subscript and entities as well.
  for (const [md, row, prose] of MARKED_UP_DOIS) assert.deepEqual(await rawKeysWith(md, prose), [row], md);
  // Every kind is read: a volume and its pages, a numeric marker and an
  // entry's volume and pages that Pandoc prints where the grammar read a
  // formula block as well.
  assert.deepEqual(await rawKeysWith('A ratio $x$ holds.\n', 'See 12(3), 45-67 and [1], or Ghost, vol. 3, pp. 1-10.'), ['12(3), 45-67', '[1]', 'vol. 3, pp. 1-10']);
  // So do an author and year, and a reference list's heading and entries.
  assert.deepEqual(
    await rawKeysWith('A ratio $x$ holds.\n', 'As Smith (2020) and (Doe, 2019) show.\n\n# References\n\n- Ghost, John. Ghost Title. Phantom Press, 2020.'),
    ['Smith (2020)', '(Doe, 2019)', '# References', '- Ghost, John. Ghost Title. Phantom Press, 2020.'],
  );
});

test('Pass 1 reads every kind of typed citation but a numeric marker in the TeX of a formula Pandoc prints as typed', async () => {
  // Pandoc's TeX of a formula its math reader cannot convert, which the
  // grammar read as other text: an author and year and a volume and its
  // pages there are typed citations; a numeric marker in math is an interval
  // as often, and an escaped bracket is no citation, as in a draft.
  const tex = '\\jobname (Smith, 2020) and 12(3), 45-67 and [1] and \\(Doe, 2019)';
  const rows = await rawRows('A ratio $x$ holds.\n', { unconvertedMath: new Set([tex]) });
  assert.deepEqual(rows.map((r) => r.citekey), ['(Smith, 2020)', '12(3), 45-67']);
  for (const r of rows) assert.match(r.reason, /stands in the formula `\\jobname/, r.reason);
});

test("Pass 1 reads no typed citation in Pandoc's prose that the draft escapes, quotes, cites or splits with markup", async () => {
  /** Pandoc's prose `text`, its citation texts and quotations the spans that `spans` holds, and an inline element around each of `elements`. */
  const proseWith = (text: string, spans: Partial<Record<'citationTexts' | 'quotations', string[]>>, elements: string[] = []): PrintedProse => {
    const at = (s: string): [number, number] => {
      const i = text.indexOf(s);
      assert.ok(i >= 0, s);
      return [i, i + s.length];
    };
    return {
      text,
      citationTexts: (spans.citationTexts ?? []).map(at),
      quotations: (spans.quotations ?? []).map(at),
      elements: elements.map(at),
      plainQuotations: [],
      superscripts: [],
      tables: [], numberedItems: [], notes: [], emphases: [],
    };
  };
  // A bracket the draft escapes is no citation, and Pandoc prints it bare.
  assert.deepEqual(await rawKeysWith('See \\[1], Smith \\(2020), \\(Doe, 2019) and 3\\(2), 1-10.\n', 'See [1], Smith (2020), (Doe, 2019) and 3(2), 1-10.'), []);
  // Each escape passes one token: a second `[1]` that only Pandoc prints blocks.
  assert.deepEqual(await rawKeysWith('See \\[1] and $x$.\n', 'See [1] and\n[1].'), ['[1]']);
  // A backslash before a bracket in code escapes nothing: Pandoc prints the
  // code as typed, backslash and all, so it passes no token elsewhere.
  assert.deepEqual(await rawKeysWith('The regex `\\[1]` matches, and $x$.\n', `The regex ${OBJECT_MARK} matches, and\n[1].`), ['[1]']);
  assert.deepEqual(await rawKeysWith('~~~\nre.match(r"\\[1]")\n~~~\n\nA bound $x$.\n', '\n\n\nA bound\n[1].\n'), ['[1]']);
  // An escaped token that wraps in a block quote is found in the draft past
  // the `>` that opens its second line.
  assert.deepEqual(await rawKeysWith('> As Smith\n> \\(2020) shows, and\n> > Doe\n> > \\(2019) too.\n', '\nAs Smith\n(2020) shows, and\n\nDoe\n(2019) too.\n'), []);
  // So is a bracket escaped in a spelling the grammar does not read, which
  // only Pandoc prints as a citation: a range typed `--`, a no-break space
  // typed `\ `, a marker or a volume in emphasis.
  assert.deepEqual(await rawKeysWith('See \\[2--4] and \\(USSR, 1922--1991).\n', 'See [2–4] and (USSR, 1922–1991).'), []);
  assert.deepEqual(await rawKeysWith('As Smith\\ \\(2020) and (Doe,\\ 2019\\) show.\n', 'As Smith\u00A0(2020) and (Doe,\u00A02019) show.'), []);
  assert.deepEqual(
    await rawKeysWith('See \\[*1*] and *12*\\(3), 45-67 and Smith *et al.* \\(2020).\n', proseWith('See [1] and 12(3), 45-67 and Smith et al. (2020).', {}, ['1', '12', 'et al.'])),
    [],
  );
  // An identifier is one whatever bracket the draft escapes in it: only
  // code says a DOI, an arXiv ID or a PubMed link is text.
  assert.deepEqual(await rawKeysWith('    code 10.9999/ab\\(1\\)c and 10.9999/cd\\[2\\]e\n', 'code 10.9999/ab(1)c and 10.9999/cd[2]e'), ['10.9999/ab(1)c', '10.9999/cd[2]e']);
  assert.deepEqual(
    await rawKeysWith('    code https://arxiv.org/abs/2101.00001\\(v2\\) and https://pubmed.ncbi.nlm.nih.gov/12345/\\[x\\]\n', 'code https://arxiv.org/abs/2101.00001(v2) and https://pubmed.ncbi.nlm.nih.gov/12345/[x]'),
    ['https://arxiv.org/abs/2101.00001(v2)', 'https://pubmed.ncbi.nlm.nih.gov/12345/[x]'],
  );
  // An entry read as its whole line is one whatever bracket it holds, escaped or not.
  assert.deepEqual(
    await rawKeysWith('#. Smith, John. Ghost \\(Title\\). Phantom Press, 2020.\n', '\n\n- Smith, John. Ghost (Title). Phantom Press, 2020.\n\n'),
    ['- Smith, John. Ghost (Title). Phantom Press, 2020.'],
  );
  // A numeric marker in a quotation Pandoc reads is the source's own; the
  // volume and its pages there are typed all the same.
  assert.deepEqual(
    await rawKeysWith('A ratio $x$ holds.\n', proseWith('They wrote “as [1] shows” and\nas [2] and 12(3), 45-67 show\n', { quotations: ['“as [1] shows”', 'as [2] and 12(3), 45-67 show'] })),
    ['12(3), 45-67'],
  );
  // In a citation's own text a locator is no entry; an author and year with
  // no bracket there is a second work, as in the draft.
  assert.deepEqual(await rawKeysWith('A ratio $x$ holds.\n', proseWith('As\n\n, vol. 2, pp. 4-5, 12(3), 45-67\n shows.', { citationTexts: [', vol. 2, pp. 4-5, 12(3), 45-67'] })), []);
  assert.deepEqual(await rawKeysWith('A ratio $x$ holds.\n', proseWith('As\n\n, Doe, 2019\n shows.', { citationTexts: [', Doe, 2019'] })), ['Doe, 2019']);
  // A name or a title in an inline element of its own and the year out of
  // it are no author and year: a title in emphasis and its year, though
  // Pandoc prints the words run together.
  assert.deepEqual(
    await rawKeysWith('*On the Origin of Species* (1859), (*Leviathan*, 1651) and **Doe** (2019).\n', proseWith(
      'On the Origin of Species (1859), (Leviathan, 1651) and Doe (2019).',
      {},
      ['On the Origin of Species', 'Leviathan', 'Doe'],
    )),
    [],
  );
  // With a part of the name out of the element it is an author and year
  // all the same: `et al.` in italics, or the year in emphasis.
  assert.deepEqual(
    await rawKeysWith('Smith *et al.* (2020) found it.\n', proseWith('Smith et al. (2020) found it.', {}, ['et al.'])),
    ['Smith *et al.* (2020)'],
  );
  assert.deepEqual(
    await rawKeysWith('It holds (Doe *et al.*, 2019) and for Roe *(2018)*.\n', proseWith('It holds (Doe et al., 2019) and for Roe (2018).', {}, ['et al.', '(2018)'])),
    ['(Doe *et al.*, 2019)', 'Roe (2018)'],
  );
  // A numeric marker or a volume and its pages is one in emphasis too (a
  // volume in italics, as APA sets it): Pandoc prints it whole, so it blocks.
  assert.deepEqual(
    await rawKeysWith('See [*1*] and *Ghost Monthly*, *12*(3), 45-67.\n', proseWith('See [1] and Ghost Monthly, 12(3), 45-67.', {}, ['1', 'Ghost Monthly', '12'])),
    ['[1]', '12(3), 45-67'],
  );
  // Where Pandoc prints something else between two words (a formula, a
  // code span, a citation, a note's mark), an object mark stands, and
  // nothing but a whole entry is read across it.
  assert.deepEqual(await rawKeysWith('As Smith $x$ (2020) shows.\n', `As Smith ${OBJECT_MARK} (2020) shows.`), []);
  assert.deepEqual(await rawKeysWith('Ghost, Phantom Letters, vol. 3, `c` pp. 1-10.\n', `Ghost, Phantom Letters, vol. 3, ${OBJECT_MARK} pp. 1-10.`), []);
});

test("Pass 1 reports a typed citation the grammar found once, though Pandoc prints its heading marks, list marker, formula or code otherwise", async () => {
  const entry = '- Smith, John. Ghost Title. Phantom Press, 2020.';
  // A setext heading is printed as a heading like any other, and a numbered item as an item.
  assert.deepEqual(await rawKeysWith(`References\n==========\n\n${entry}\n`, `\n# References\n\n\n${entry}\n\n`), ['References', entry]);
  assert.deepEqual(await rawKeysWith('## Works Cited ##\n\n1. Smith, John. Ghost Title. Phantom Press, 2020.\n', `\n## Works Cited\n\n\n${entry}\n\n`), [
    '## Works Cited ##', '1. Smith, John. Ghost Title. Phantom Press, 2020.',
  ]);
  // An entry that holds a formula is printed around an object mark.
  const withMath = '- Smith, John. On $x$ bounds. Phantom Press, 2020.';
  assert.deepEqual(await rawKeysWith(`${withMath}\n`, `\n\n- Smith, John. On  ${OBJECT_MARK} bounds. Phantom Press, 2020.\n\n`), [withMath]);
  // One the grammar did not find is reported with `…` where the formula or the code stands.
  const [row] = await rawRows('A ratio $x$ holds.\n', { pandocProse: printedAs(`\n\n- Smith, John. Analysis of  ${OBJECT_MARK}. Phantom Press, 2020.\n\n`) });
  assert.equal(row?.citekey, '- Smith, John. Analysis of …. Phantom Press, 2020.');
  assert.match(row.reason, /Pandoc prints it as text: "- Smith, John\. Analysis of …\. Phantom Press, 2020\."/, row.reason);
});

// Pandoc 3.1.3 reads `Claim N: the authors write "<q>" [@kN].` as a quotation
// of `q` with these words before it and none after it.
const quotedAsPandocReadsIt = (q: string): PandocQuote => ({ block: false, text: q, nested: false, before: ['the', 'authors', 'write'], after: [] });

test('cross-check: quotations are placed fast beside a long code block of their own words', () => {
  // Pandoc prints no word of a code block, so a quotation's words may stand
  // anywhere in one: each word of the block that starts the quotation is a
  // place to try. That search must not grow with the cube of the block.
  const q = 'every lattice point in the plane is visible from the origin';
  const vocabulary = q.split(' ').filter((w) => w !== 'origin');
  let seed = 7;
  const words: string[] = [];
  for (let i = 0; i < 4000; i += 1) {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    words.push(vocabulary[Math.floor((seed / 2147483648) * vocabulary.length)]!);
  }
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 10) lines.push(words.slice(i, i + 10).join(' '));
  const keys = [1, 2, 3, 4, 5].map((n) => `k${n}`);
  const md = ['# Introduction', '', ...keys.map((k, i) => `Claim ${i + 1}: the authors write "${q}" [@${k}].\n`), '```text', ...lines, '```', ''].join('\n');
  const reading: PandocReading = { status: 'read', keys, citedWithin: [], quotes: keys.map(() => quotedAsPandocReadsIt(q)), images: [], links: [], math: [], prose: printedAs(''), refsContainers: 0, apiVersion: [1, 23, 1] };
  let ms = cpuMs(() => assert.deepEqual(compareReadings(md, reading).rows, [], 'the grammar reads each quotation'));
  assert.ok(ms < 1000, `covered: ${Math.round(ms)} ms`);
  // Read by a grammar that found none of them, no place covers any of them:
  // every start is searched to its end.
  let missed!: ReturnType<typeof compareReadings>;
  ms = cpuMs(() => { missed = compareReadings(md, reading, { cites: [], quotes: [] }); });
  assert.ok(ms < 1000, `uncovered: ${Math.round(ms)} ms`);
  assert.deepEqual(missed.rows.map((r) => r.citekey), [`“${q}”`]);
  assert.match(missed.rows[0]!.reason, /on lines 3, 5, 7, 9 and 11/);
});

test('cross-check: a block quote of a line block, a quoted poem, is the quotation the grammar reads, its lines apart', needsTool('pandoc'), async () => {
  // Pandoc breaks each line of a line block, so its last word and the next
  // line's first are two words, in its quotations and in its prose.
  const md = 'As the poet wrote [@k]:\n\n> | Two roads diverged in a yellow wood\n> | And sorry I could not travel both\n';
  const reading = await readWithPandoc(md);
  assert.equal(reading.status, 'read');
  if (reading.status !== 'read') return;
  assert.deepEqual(reading.quotes.map((q) => q.text), ['Two roads diverged in a yellow wood And sorry I could not travel both']);
  assert.match(reading.prose.text, /yellow wood\nAnd sorry/);
  assert.deepEqual(compareReadings(md, reading).rows, []);
});

test('cross-check: a quotation whose words hold named HTML entities is covered by the grammar quotation Pandoc decodes them in', () => {
  // Pandoc prints every HTML5 named entity as its characters (`&eacute;` as
  // é, `&NotNestedLessLess;` as two code points), and an unknown name as
  // typed. The draft's words must be read the same way, or the quotation the
  // grammar found is reported as one it did not.
  const md = 'They wrote "the caf&eacute; and its na&iuml;ve &OElig;uvre are &frac12; visible &ndash; from here &bogus; on" [@k].';
  const reading: PandocReading = {
    status: 'read', keys: ['k'], citedWithin: [], images: [], links: [], math: [], prose: printedAs(''), refsContainers: 0, apiVersion: [1, 23, 1],
    quotes: [{ block: false, text: 'the café and its naïve Œuvre are ½ visible – from here &bogus; on', nested: false, before: ['they', 'wrote'], after: [] }],
  };
  assert.deepEqual(compareReadings(md, reading).rows, []);
});

test('lineList: one line and several read as people say them', () => {
  assert.equal(lineList([3]), 'line 3');
  assert.equal(lineList([0]), 'line 0');
  assert.equal(lineList([3, 5]), 'lines 3 and 5');
  assert.equal(lineList([3, 5, 9]), 'lines 3, 5 and 9');
});

test('cross-check: a quotation Pandoc prints whose words are nowhere in the draft is reported with no line', () => {
  // A row names the lines a quotation stands on. With none to name, the
  // reason leaves the lines out: it never asks lineList to word an empty list.
  const md = 'The survey covers point sets in general position [@k].';
  const reading: PandocReading = {
    status: 'read', keys: ['k'], citedWithin: [], images: [], links: [], math: [], prose: printedAs(''), refsContainers: 0, apiVersion: [1, 23, 1],
    quotes: [{ block: false, text: 'words that stand nowhere in this draft at all', nested: false, before: [], after: [] }],
  };
  const { rows } = compareReadings(md, reading, { cites: [], quotes: [] });
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.match(rows[0]!.reason, /^Pandoc prints a quotation that the verifier did not read as one, /);
  assert.doesNotMatch(rows[0]!.reason, /\blines? |undefined/);
});

// A link to an identifier is read from the draft and from the text Pandoc
// prints; one row names it, not one for each reading.
test('cross-check: through the real verify, a link to an identifier on any host is one RAW_CITATION row, read from the draft and from the text Pandoc prints', needsTool('pandoc'), () => {
  // One paragraph for each link, each with the real citation before it: a link
  // beside a citation must be read as one that stands alone is.
  const links = IDENTIFIER_LINKS.map(({ form }) => `One claim rests on this work [@${KEY}]. A survey found 87% of teams use them (${form}).`).join('\n\n');
  const v = verifySection(`# Introduction\n\n${links}\n`, BIB);
  assert.deepEqual(rawKeys(v), IDENTIFIER_LINKS.map(({ row }) => row), JSON.stringify(v.record.citations));
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
  // Two in one paragraph, one row each.
  const both = verifySection(
    `# Introduction\n\nOne claim rests on this work [@${KEY}] (https://www.doi.org/10.1234/fake.5678), and another on a book (link.springer.com/article/10.1234/fake.5678).\n`, BIB,
  );
  assert.deepEqual(rawKeys(both), ['https://www.doi.org/10.1234/fake.5678', 'link.springer.com/article/10.1234/fake.5678'], JSON.stringify(both.record.citations));
});

test("Pass 1 reads a link to an identifier from Pandoc's prose too, so the grammar and Pandoc give one row between them", async () => {
  const md = `One claim rests on this work [@${KEY}] (https://www.doi.org/10.1234/fake.5678).\n`;
  const prose = printedAs(`One claim rests on this work (https://www.doi.org/10.1234/fake.5678).\n`);
  assert.deepEqual(rawCitationsInProse(prose).map((r) => r.raw), ['https://www.doi.org/10.1234/fake.5678']);
  assert.deepEqual(await rawKeysWith(md, prose), ['https://www.doi.org/10.1234/fake.5678']);
});

// A link's address stands in no text Pandoc prints, so Pass 1 reads the
// target of every link and image Pandoc reads (PandocReading's `links` and
// `images`), as a backstop for an address the grammar's own reading of the
// draft does not find.
const ENCODED_DOI_DRAFT =
  `One claim rests on this work [@${KEY}] ([the survey](https://doi.org/10&#46;1234/fake.5678)), ` +
  `and another on a book ([the book](https&#58;//www.doi.org/10.1234/fake.9999)).\n`;

test("cross-check: Pandoc's reading holds the decoded address of each link and image it reads", needsTool('pandoc'), async () => {
  const reading = await readWithPandoc(`${ENCODED_DOI_DRAFT}\nSee ![the rig](figures/rig.png) and <mailto:a@b.org> and [m](#methods).\n`);
  assert.equal(reading.status, 'read');
  if (reading.status !== 'read') return;
  assert.deepEqual(reading.links, ['https://doi.org/10.1234/fake.5678', 'https://www.doi.org/10.1234/fake.9999', 'mailto:a@b.org', '#methods']);
  assert.deepEqual(reading.images, ['figures/rig.png']);
});

test('Pass 1 reads the address of every link Pandoc reads: a link the grammar missed is one RAW_CITATION row, and one the grammar read is not two', needsTool('pandoc'), async () => {
  const reading = await readWithPandoc(ENCODED_DOI_DRAFT);
  assert.equal(reading.status, 'read');
  if (reading.status !== 'read') return;
  // A grammar reading that found no link: only Pandoc's targets name them.
  const missed = await rawRows('One claim rests on a work.\n', { pandocLinks: reading.links });
  assert.deepEqual(missed.map((r) => r.citekey), ['https://doi.org/10.1234/fake.5678', 'https://www.doi.org/10.1234/fake.9999']);
  // The grammar reads them too, as typed: each is one row between them.
  const both = await rawRows(ENCODED_DOI_DRAFT, { pandocProse: reading.prose, pandocLinks: reading.links });
  assert.deepEqual(both.map((r) => r.citekey), ['https://doi.org/10&#46;1234/fake.5678', 'https&#58;//www.doi.org/10.1234/fake.9999'], JSON.stringify(both));
  // An address that holds no identifier is no row, and an image's address is read like a link's.
  assert.deepEqual(await rawRows('A claim.\n', { pandocLinks: ['#methods', 'mailto:a@b.org', 'https://example.org/report', 'fig.png'] }), []);
  // A character reference in an address may decode to a control character, which no row prints.
  const control = await rawRows('A claim.\n', { pandocLinks: ['https://doi.org/10.1234/a\u001b[2Jb\u202Ec'] });
  assert.equal(control.length, 1);
  assert.doesNotMatch(control[0]!.citekey, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u, JSON.stringify(control));
  const image = await rawRows('A claim.\n', { pandocLinks: ['https://arxiv.org/html/2401.00001'] });
  assert.deepEqual(image.map((r) => r.citekey), ['https://arxiv.org/html/2401.00001']);
});

test('cross-check: through the real verify, an encoded identifier link is one RAW_CITATION row for each link, with and without the second reading', needsTool('pandoc'), () => {
  const v = verifySection(`# Introduction\n\n${ENCODED_DOI_DRAFT}`, BIB);
  assert.deepEqual(rawKeys(v), ['https://doi.org/10&#46;1234/fake.5678', 'https&#58;//www.doi.org/10.1234/fake.9999'], JSON.stringify(v.record.citations));
  assert.equal(v.status, 2, v.out);
});

// Every address Pandoc reads is one the draft check (draftProblems, which
// runs with no Pandoc) sees: the reading of addresses over-reads Pandoc's,
// never under-reads it.
test('link destinations: every link and image address Pandoc reads is read by the grammar, over drafts of every shape of link', needsTool('pandoc'), async () => {
  const drafts = [
    '[s](//visionsurvey.example/report)', '[d](https&#58;//dashboards.example/vision)', '[w](visionwiki.example)',
    '<mailto:someone@example.com>', '<someone@example.com>', '<http://a.example/x>', '<ftp://a.example/x>', '<doi:10.1234/x>',
    '[x][vs]\n\n[vs]: //example.com/vs', '[x][vs]\n\n[vs]: //example.com/vs "T"', '[x][vs]\n\n[vs]: <//example.com/a b>',
    '[x][vs]\n\n[vs]:\n    //example.com/vs', '[x][vs]\n\n[vs]:\n//example.com/vs', '[x][vs]\n\n[vs]: //example.com/vs\n    "Title"',
    '[x][vs]\n\n> [vs]: //example.com/vs', '[x][vs]\n\n- [vs]: //example.com/vs', '[x]\n\n[x]: //example.com/short', '[x][]\n\n[x]: //example.com/coll',
    '  [x][vs]\n\n   [vs]: //example.com/vs', '[x](foo bar baz)', '[x](foo bar "t")', '[x](<foo bar>)', '[x](https://doi.org/10&#46;1234/fake.5678)',
    '[x](https://doi.org/10\\.1234/fake.5678)', '![i](fig.png)', '![i](fig.png "t"){width=50%}', '[x](#methods)', '[x](a.example/b\\)c)', '[x](https://example.com/a(b)c)',
    '[x]( //a.example/b )', '[x](\n  //a.example/b\n)', '[x](//a.example/b){.cls}', '[a [b](c.example)](d.example)',
    '> A [q](//q.example/a) here.', '- A [l](//l.example/a) here.', '| h |\n| - |\n| [t](//t.example/a) |', '1. [n](//n.example/a)\n2. [m](//m.example/a)',
    'A claim [@islands, p. 4] and [x](//x.example/y).', '[x](//a.example/b "with ) paren")', '[x](//a.example/b \'t\')',
    '*[x](//e.example/a)* and **[y](//s.example/b)** and `code` [z](//z.example/c)', '[x](//a.example/b)[y](//c.example/d)',
    // A line break in an address, a definition with attributes or words, one after a heading or another definition.
    '[x](//visionsurvey.example/\nreport)', '[x](<//a.example/\nb>)', '[d](https&#58;//dashboards.example/\nvision)', '[x](a\nb\nc)',
    '[x][vs]\n\n[vs]: //example.com/vs {.external}', '[x][vs]\n\n[vs]: //example.com/vs more words', '[x][vs]\n\n[vs]: foo "t" {.c}',
    '[x][vs]\n\n[vs]: foo bar "t"', '[x][vs]\n\n[vs]: <foo bar> "t"', '[x][vs]\n\n[vs]: foo\n"t"', '[x][vs]\n\n# H\n[vs]: //foo.example/x more',
    '[x][a]\n\n[b]: //e.example/y\n[a]: This is a note, not an address.', '[x][vs]\n\n[vs]: //example.com/vs\n',
    // An autolink with a scheme of its own, a definition after a closing fence or a rule, and the shapes of a link's end.
    '<sftp://h.example/x>', '<irc://h.example/x>', '<tel:+4912345>', '<news:comp.x>', '<data:text/html,hi>', '<javascript:alert(1)>', '<urn:isbn:123>',
    '[x][vs]\n\n```\ncode\n```\n[vs]: //example.com/vs more words', '[x][vs]\n\nIntro.\n\n---\n[vs]: //example.com/vs more words',
    '[x](\nurl\n)', '[x](\n<u v>\n)', '[x](url\n"t"\n)', '[x](url\n"t")', '[x](<u>\n"t")', '[x](\n "t")',
    // The lines of a link in a list item or a block quote, which Pandoc reads with their indentation and `>` marks off, and a title that runs over a line break.
    '- A survey ([Teen Survey](//evil.example/a\n  "t"\n  )).', '- ... ([Teen Survey](evil.example\n  "Teen Survey"\n  )).',
    '1. A survey ([Teen Survey](//evil.example/a\n   "t"\n   )).', '> A survey ([Teen Survey](//evil.example/a\n> "t"\n> )).',
    '> - A survey ([Teen Survey](//evil.example/a\n>   "t"\n>   )).', '- See [the survey](https&#58;//link.springer.com/article/10&#46;1234/fake.5678\n  "t"\n  ).',
    '- A survey ([Teen Survey](//evil.example/a\n  "t"\n)).', '- A survey ([Teen Survey](//evil.example/a\n"t"\n  )).',
    'See [x](//evil.example/a "t\nmore") here.', '- See [x](//evil.example/a "t\n  more") here.', '> See [x](<//evil.example/a> "t\n> more") here.',
    'See [x](//evil.example/a "t\\\nmore") here.',
  ];
  // Pandoc percent-encodes a space, a quote mark and the brackets of an address.
  const normal = (url: string): string => {
    try { return decodeURIComponent(url); } catch { return url.replaceAll('%20', ' '); }
  };
  const failures: string[] = [];
  await mapPool(drafts, 8, async (md) => {
    const reading = await readWithPandoc(`${md}\n`);
    if (reading.status !== 'read') { failures.push(`${JSON.stringify(md)}: not read`); return; }
    const mine = new Set(linkDestinations(`${md}\n`).map((d) => d.url));
    // An empty address (`[x]()`, a title and nothing else) is none.
    for (const url of [...reading.links, ...reading.images].filter((u) => u !== '')) {
      if (!mine.has(normal(url))) failures.push(`Pandoc reads ${JSON.stringify(url)} in ${JSON.stringify(md)}; the grammar reads ${JSON.stringify([...mine])}`);
    }
  });
  assert.deepEqual(failures, []);
});

// A reference definition's words may stand far from its label: after a CRLF,
// under 70 columns of indentation or `>` marks, after 80 spaces, or after
// spaces inside angle brackets. Pandoc reads each as a definition, which it
// drops from what it prints and makes a link of each use of the label, so the
// draft check names the line a definition the export drops, and the
// destination carries the line of its label, wherever its words stand.
test('link destinations: a definition Pandoc reads whose words stand far from its label is returned with the line of its label', needsTool('pandoc'), async () => {
  const failures: string[] = [];
  await mapPool(FAR_DEFINITIONS, 8, async ([form, def]) => {
    const md = `See [Note] here.\n\n${def}\n`;
    const reading = await readWithPandoc(md);
    if (reading.status !== 'read') { failures.push(`${form}: not read`); return; }
    // The line is dropped from the text, and the one use of the label is a link.
    if (reading.prose.text.trim() !== 'See Note here.') failures.push(`${form}: Pandoc prints ${JSON.stringify(reading.prose.text)}`);
    if (reading.links.length !== 1) failures.push(`${form}: Pandoc reads ${reading.links.length} links, not 1`);
    const found = linkDestinations(md);
    const label = md.indexOf('[Note]:');
    if (found.length !== 1 || found[0]!.definition !== label) failures.push(`${form}: the grammar returns ${JSON.stringify(found.map((d) => d.definition))}, not the label at ${label}`);
  });
  assert.deepEqual(failures.sort(), []);
});

// What Pandoc reads is one half of the pair; what it does not is the other.
// A title that a line break follows, an address in angle brackets that one
// follows, and a blank line after the opening parenthesis are no link to
// Pandoc: it prints the quotation and the citation inside. The grammar's
// reading of a destination may be wider than Pandoc's, but never so wide that
// it takes such text for a link's and skips it. Over every shape of the end
// of a link: each quotation and each citation Pandoc prints is read by the
// grammar, and each address Pandoc reads is one it returns.
//
// In a list item or a block quote Pandoc reads the paragraph with its
// indentation and its `>` marks taken off, so the same lines make a link
// there where a plain paragraph has none: the same shapes are put to it in a
// list item and a block quote too (an ordered list item is read as a list item
// is, and stands in the shapes above and in tests/link-destinations.test.ts).
const CONTAINERS: readonly Container[] = [['a plain paragraph', (md) => md], LIST_ITEM, BLOCK_QUOTE];
function linkEndShapes(container: string): string[] {
  const cells: string[] = [];
  const plain = container === 'a plain paragraph';
  for (const prefix of plain ? ['[x]', '![x]'] : ['[x]']) {
    for (const open of plain ? ['(', '(\n', '(\n\n', '(\n '] : ['(', '(\n', '(\n ']) {
      for (const address of plain ? ['url', '<u v>', `<"${QUOTE}">`, '<u [@fake2020]>', 'a b'] : ['url', '<u v>', 'a b']) {
        for (const title of ['', ` "${QUOTE}"`, `\n"${QUOTE}"`, ' "[@fake2020]"', `\n'${QUOTE}'`, ` "${QUOTE}\nmore"`]) {
          for (const close of plain ? [')', '\n)', ' \n)', '\n\n)', '\n  )'] : [')', '\n)', ' \n)', '\n )', ' )', '\n  )']) cells.push(`${prefix}${open}${address}${title}${close}`);
        }
      }
    }
  }
  return cells;
}
for (const [container, wrap] of CONTAINERS) {
  test(`link destinations: in ${container}, over every shape of a link, what Pandoc prints as a quotation or a citation is read, and what it reads as a link is returned`, needsTool('pandoc'), async () => {
    const cells = linkEndShapes(container);
    const failures: string[] = [];
    const normal = (url: string): string => decodeURIComponent(url).replace(/[\s<>]/g, '');
    await mapPool(cells, 8, async (shape) => {
      const md = wrap(`Intro ${shape} and then [@islands, p. 2].\n`);
      const reading = await readWithPandoc(md);
      if (reading.status !== 'read') { failures.push(`${JSON.stringify(shape)}: not read`); return; }
      const grammar = linkDestinations(md).map((d) => normal(d.url));
      if (reading.quotes.some((q) => q.text.includes(QUOTE)) && !findQuotes(md).some((q) => q.text.includes(QUOTE))) failures.push(`${JSON.stringify(shape)}: Pandoc prints the quotation, the grammar does not read it`);
      if (reading.keys.includes('fake2020') && !findCitations(md).some((c) => c.items.some((i) => i.key === 'fake2020'))) failures.push(`${JSON.stringify(shape)}: Pandoc cites fake2020, the grammar does not read it`);
      for (const url of [...reading.links, ...reading.images]) {
        // In a container Pandoc takes a quoted word that starts a line for the end of the address, where the grammar's reading of the lines as typed takes it for a title: the grammar's address is then the head of Pandoc's, up to that quote mark: the same link.
        const found = (address: string): boolean =>
          grammar.includes(address) || (container !== 'a plain paragraph' && grammar.some((g) => address.startsWith(g) && /^["']/.test(address.slice(g.length))));
        if (url !== '' && !found(normal(url))) failures.push(`${JSON.stringify(shape)}: Pandoc reads the link ${JSON.stringify(url)}, the grammar returns ${JSON.stringify(grammar)}`);
      }
    });
    assert.deepEqual(failures.sort(), [], `${failures.length} of ${cells.length} shapes`);
  });
}

// A title that a line break follows is read by Pandoc as text, so a made-up
// quotation or key in it is checked. Without Pandoc, the verifier's own reading
// must give the same rows.
const LINK_ENDS: ReadonlyArray<readonly [string, (inside: string) => string]> = [
  ['an address and a title, then a line break', (t) => `[the note](url "${t}"\n)`],
  ['an address on a line of its own and a title, then a line break', (t) => `[the note](\nurl "${t}"\n)`],
  ['an address with spaces on a line of its own and a title, then a line break', (t) => `[the note](\n<u v> "${t}"\n)`],
  ['an address in angle brackets and a title on the next line, then a line break', (t) => `[the note](<u>\n"${t}"\n)`],
  ['a single-quoted title, then a line break', (t) => `[the note](\nurl '${t}'\n)`],
  ['an image', (t) => `![the note](url "${t}"\n)`],
];

for (const [leg, env] of [['without Pandoc', () => ({ PATH: pathWithoutPandoc() })], ['with Pandoc', () => ({})]] as const) {
  const guard = leg === 'with Pandoc' ? needsTool('pandoc') : {};
  test(`verify ${leg}: a made-up quotation and a made-up key in the title of a link that a line break follows are NOT_FOUND and FABRICATED, and block`, guard, () => {
    for (const [form, link] of LINK_ENDS) {
      const draft = `# Introduction\n\nOne claim rests on this work, see ${link(INVENTED_SENTENCE)} [@${KEY}, p. 2].\n\nAnother rests on a work that is not there, see ${link('[@fake2020]')}.\n`;
      const v = verifySection(draft, BIB, env());
      assert.equal(v.status, 2, `${form}\n${v.out}`);
      assert.equal(v.record.status, 'failed', form);
      assert.deepEqual(v.record.quotes.map((q) => q.verdict), ['NOT_FOUND'], `${form}: ${JSON.stringify(v.record.quotes)}`);
      assert.equal(citationVerdicts(v.record)['fake2020'], 'FABRICATED', `${form}: ${JSON.stringify(v.record.citations)}`);
    }
  });
}

// A DOI spelled with character references in the address of a link in a list
// item or a block quote, whose title stands on an indented line before the
// `)`: Pandoc links the address, and the grammar reads the typed citation
// in it, with Pandoc's link backstop and without. Pandoc's address holds a
// space and quote marks, which it percent-encodes, so with Pandoc a second row
// may quote that address as Pandoc has it (the carried case of a space in an
// address): the row that quotes the draft as typed is there either way.
const CONTAINER_DOI: ReadonlyArray<readonly [string, string]> = [
  ['a list item', '- See [the survey](https&#58;//link.springer.com/article/10&#46;1234/fake.5678\n  "t"\n  ).'],
  ['an ordered list item', '1. See [the survey](https&#58;//link.springer.com/article/10&#46;1234/fake.5678\n   "t"\n   ).'],
  ['a block quote', '> See [the survey](https&#58;//link.springer.com/article/10&#46;1234/fake.5678\n> "t"\n> ).'],
];
for (const [leg, env, rowsAllowed] of [['without Pandoc', () => ({ PATH: pathWithoutPandoc() }), 1], ['with Pandoc', () => ({}), 2]] as const) {
  const guard = leg === 'with Pandoc' ? needsTool('pandoc') : {};
  test(`verify ${leg}: a DOI typed with character references in a link in a list item or a block quote, whose title is on an indented line, is a RAW_CITATION row quoting it as typed, and blocks`, guard, () => {
    for (const [form, link] of CONTAINER_DOI) {
      const v = verifySection(`# Introduction\n\nOne claim rests on this work [@${KEY}, p. 2].\n\n${link}\n`, BIB, env());
      assert.equal(v.status, 2, `${form}\n${v.out}`);
      const rows = v.record.citations.filter((c) => c.verdict === 'RAW_CITATION');
      assert.ok(rows.length >= 1 && rows.length <= rowsAllowed, `${form}: ${JSON.stringify(rows)}`);
      assert.ok(rows.every((r) => r.citekey.includes('link.springer.com/article/10') && r.citekey.includes('fake.5678')), `${form}: ${JSON.stringify(rows)}`);
      assert.ok(rows[0]!.citekey.startsWith('https&#58;//link.springer.com/article/10&#46;1234/fake.5678'), `${form}: ${rows[0]!.citekey}`);
    }
  });
}

test('verify: a title on the line of the closing parenthesis is a link title, no quotation and no citation', needsTool('pandoc'), () => {
  const draft = `# Introduction\n\nOne claim rests on this work, see [the note](url "${INVENTED_SENTENCE}") [@${KEY}, p. 2].\n`;
  for (const env of [{ PATH: pathWithoutPandoc() }, {}]) {
    const v = verifySection(draft, BIB, env);
    assert.deepEqual(v.record.quotes, [], JSON.stringify(v.record.quotes));
  }
});

test('cross-check: a quotation read without a footnote mark that Pandoc prints as typed is reported, each on its own', needsTool('pandoc'), async () => {
  const quoted = (words: string): string => `They write "${words}" [@${KEY}].`;
  const md = `${quoted('a point set holds an island[^1] of every size')}\n\n${quoted('no other point[^2] set holds one of its own')}\n\n[^1]: A note.\n`;
  const reading = await readWithPandoc(md);
  const cites = findCitations(md);
  const quotes = findQuotes(md, cites);
  assert.deepEqual(quotes.map((q) => q.notes), [['1'], undefined]);
  assert.deepEqual(compareReadings(md, reading, { cites, quotes }).rows, [], 'the mark Pandoc prints is in the words the grammar reads');
  // Were the second mark left out as well, only that quotation would be reported.
  const wrong = quotes.map((q) => (q.notes ? q : { ...q, text: q.text.replace('[^2]', ''), notes: ['2'] }));
  const { rows } = compareReadings(md, reading, { cites, quotes: wrong });
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!.verdict, 'UNPARSEABLE');
  assert.match(rows[0]!.citekey, /no other point/);
  assert.match(rows[0]!.reason, /footnote mark in this quotation on line 3 as typed/);
});

test('cross-check: a footnote mark right after an opening quotation mark does not hide the quotation Pandoc prints there', needsTool('pandoc'), async () => {
  for (const [open, close] of [['&ldquo;', '&rdquo;'], ['„', '“'], ['«', '»'], ['“', '”']] as const) {
    const md = `They write ${open}[^1]${MADE}${close} [@${KEY}].\n\n[^1]: A note.\n`;
    const reading = await readWithPandoc(md);
    assert.ok(reading.status === 'read');
    assert.equal(reading.quotes.length, 1, open);
    // A grammar that reads none there is told of it.
    const { rows } = compareReadings(md, reading, { cites: findCitations(md), quotes: [] });
    assert.deepEqual(rows.map((r) => r.verdict), ['UNPARSEABLE'], open);
    assert.deepEqual(compareReadings(md, reading).rows, [], open);
  }
});
