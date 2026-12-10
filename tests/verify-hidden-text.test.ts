// tests/verify-hidden-text.test.ts — text Pandoc prints is text the verifier
// reads, through the real `pensmith verify`.
//
// The grammar skips code, and it used to skip more than Pandoc does: a stray
// backtick or a TeX ``quote'' paired with a backtick paragraphs later, an
// unclosed fence ran to the end of the draft and an escaped backtick opened
// a code span. It also missed quotations in emphasis, after a colon, in
// guillemets or low-high quotes and in a list item's block quote, and never
// looked inside a cluster's prefix or suffix. Pandoc prints all of that as
// prose, so a made-up quotation or a typed citation there reached the export
// with every command exiting 0. Each draft here hides one of those, beside a
// real citation of a paper whose open-access PDF is recorded: each made-up
// quotation must be NOT_FOUND and each typed citation RAW_CITATION, and the
// section must block.
//
// The other way round, `@` in an indented code block, an autolink or a link
// destination is not a citation to Pandoc, so it must not be FABRICATED; a
// volume and page in a citation's locator are not a typed reference list, and
// a possessive after emphasis or an abbreviation opens no quotation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rawKeys, VISIBLE_ISLANDS_BIB, verifySection, type VerifiedSection } from './lib/verify-cli.js';
import { compiledPaper, pathWithoutPandoc, runCli } from './lib/export-fixture.js';
import {
  quotationAfterMathInDefinition, TYPED_AFTER_ENDED_MATH, TYPED_AFTER_RUN_ON_MATH, TYPED_IN_LAZY_NOTE, typedRows,
} from './lib/math-lines.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);

const CORPUS = JSON.parse(readFileSync(new URL('./fixtures/known-bad-quotes.json', import.meta.url), 'utf8')) as {
  known_bad: Array<{ quote: string }>;
};
/** Known-bad quotations of the recorded paper with no quote marks or `[n]` of their own. */
const BAD = CORPUS.known_bad.map((b) => b.quote).filter((q) => !/[“”"[\]]/.test(q));

/** The quotation rows of `v` whose quote is `q`, quote marks and case aside. */
function rowsFor(v: VerifiedSection, q: string): VerifiedSection['record']['quotes'] {
  const norm = (s: string): string => s.replace(/[“”"«»„‚‘’…]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  return v.record.quotes.filter((r) => norm(r.quote).length > 0 && norm(q).startsWith(norm(r.quote).slice(0, 30)));
}

function assertEachNotFound(v: VerifiedSection, cases: ReadonlyArray<readonly [string, string]>): void {
  for (const [form, q] of cases) {
    const rows = rowsFor(v, q);
    assert.ok(rows.some((r) => r.verdict === 'NOT_FOUND'), `${form}: "${q}" has no NOT_FOUND row\n${JSON.stringify(v.record.quotes, null, 1)}`);
  }
  assert.equal(v.status, 2, `made-up quotations block\n${v.out}`);
  assert.equal(v.record.status, 'failed');
}

test('BAD holds enough made-up quotations for every form below', () => {
  assert.ok(BAD.length >= 8, BAD.join('\n'));
});

// Each draft on its own: one hiding backtick changes how every later one pairs.
const HIDDEN_BY_CODE: Array<[string, (q: string) => string[]]> = [
  ['between two TeX ``quotes\'\' paragraphs apart', (q) => [
    `The so-called \`\`islands problem'' is a classic one [@${KEY}].`,
    `As the authors put it, "${q}" [@${KEY}, p. 2].`,
    "This is the ``visible'' variant.",
  ]],
  ['after a stray backtick', (q) => [
    `Run the tool with the \`--force flag first [@${KEY}].`,
    `They also wrote "${q}" [@${KEY}, p. 2].`,
    'Then pass `--yes` too.',
  ]],
  ['beside an escaped backtick', (q) => [
    `A literal \\\` mark, and "${q}" [@${KEY}, p. 2] with \`x\` after it.`,
  ]],
  ['after an unclosed fence', (q) => [
    `The construction is known [@${KEY}].`,
    '~~~',
    `Finally, "${q}" [@${KEY}, p. 2].`,
  ]],
  ['after an unclosed backtick fence', (q) => [
    `The construction is known [@${KEY}].`,
    '```',
    `Finally, "${q}" [@${KEY}, p. 2].`,
  ]],
  ['after a line that opens with inline ```code```', (q) => [
    `\`\`\`R\`\`\` is the language we used [@${KEY}], and`,
    `then "${q}" [@${KEY}, p. 2].`,
    '```',
  ]],
];

for (const [form, paragraphs] of HIDDEN_BY_CODE) {
  test(`verify: a quotation ${form} is still checked`, () => {
    const q = BAD[1]!;
    const draft = `# Introduction\n\n${paragraphs(q).join('\n\n')}\n`;
    assertEachNotFound(verifySection(draft, BIB), [[form, q]]);
  });
}

test('verify: a quotation in emphasis, after a colon, in guillemets or low-high quotes, or in a list item block quote is checked', () => {
  const forms: Array<[string, (q: string) => string]> = [
    ['italic straight quotes', (q) => `As the authors put it, *"${q}"* [@${KEY}, p. 2].`],
    ['bold straight quotes', (q) => `As the authors put it, **"${q}"** [@${KEY}, p. 2].`],
    ['after a colon', (q) => `The authors wrote:"${q}" [@${KEY}, p. 2].`],
    ['guillemets', (q) => `Les auteurs écrivent «${q}» [@${KEY}, p. 2].`],
    ['spaced guillemets', (q) => `Les auteurs écrivent « ${q} » [@${KEY}, p. 2].`],
    ['low-high double quotes', (q) => `Die Autoren schreiben „${q}“ [@${KEY}, p. 2].`],
    ['low-high single quotes', (q) => `Die Autoren schreiben ‚${q}‘ [@${KEY}, p. 2].`],
    ['a block quote in a list item', (q) => `- > ${q} [@${KEY}, p. 2]`],
  ];
  const cases = forms.map(([form], i) => [form, BAD[i % BAD.length]!] as const);
  const draft = `# Introduction\n\n${forms.map(([, wrap], i) => wrap(BAD[i % BAD.length]!)).join('\n\n')}\n`;
  assertEachNotFound(verifySection(draft, BIB), cases);
});

test('verify: a quotation after a * or $ that Pandoc reads as literal, or after display math, is checked', () => {
  // A `*` opened in a note, a link's text or a bracket does not close after
  // it, nor does one across list items, a heading's line or a table's cells,
  // and a `$` across list items is literal: Pandoc reads the ' after each as
  // an opening quote mark, and after display math too.
  const forms: Array<[string, (q: string) => string]> = [
    ['after a note', (q) => `A note^[see *the survey] and the authors*'${q}' [@${KEY}].`],
    ["after a link's text", (q) => `See [the *survey](https://example.org) and the authors*'${q}' [@${KEY}].`],
    ['after a bracket', (q) => `[see *the survey @${KEY}] and the authors*'${q}' [@${KEY}].`],
    ['across list items', (q) => `- *the survey\n- and the authors*'${q}' [@${KEY}].`],
    ["after a heading's line", (q) => `## The *survey\nand the authors*'${q}' [@${KEY}].`],
    ["across a table's cells", (q) => `| Source | Claim |\n|---|---|\n| *survey | authors*'${q}' [@${KEY}] |`],
    ['after display math', (q) => `The bound $$n^2$$'${q}' [@${KEY}].`],
    ['after math across list items', (q) => `- $x\n- y$'${q}' [@${KEY}].`],
  ];
  const cases = forms.map(([form], i) => [form, BAD[i]!] as const);
  const draft = `# Introduction\n\n${forms.map(([, wrap], i) => wrap(BAD[i]!)).join('\n\n')}\n`;
  const v = verifySection(draft, BIB);
  // Two of the quotations open alike, so each must have a row of its own.
  assert.equal(v.record.quotes.filter((r) => r.verdict === 'NOT_FOUND').length, forms.length, JSON.stringify(v.record.quotes, null, 1));
  assertEachNotFound(v, cases);
});

test('verify: a single-quoted quotation that opens with a bracket, an ellipsis, a digit, emphasis or a link is checked', () => {
  // British and Australian style quotes in single marks, and a quotation
  // often opens with a bracketed capital, an ellipsis or a number. Pandoc
  // prints each as a quotation, so a made-up one must be NOT_FOUND.
  const made = 'every point set in general position contains a visible island of every size, without exception';
  const forms: Array<[string, string]> = [
    ['a bracket, curly', `The authors claim that ‘[e]${made.slice(1)}’ [@${KEY}].`],
    ['a bracket, straight', `The authors claim that '[E]${made.slice(1)}' [@${KEY}].`],
    ['an ellipsis, straight', `The authors claim that '...${made}' [@${KEY}].`],
    ['an ellipsis, curly', `The authors claim that ‘…${made}’ [@${KEY}].`],
    ['a digit', `As the survey found, ‘40 per cent of all point sets in general position contain no visible island of any size’ [@${KEY}].`],
    ['emphasis', `The authors claim that '*every* point set in general position contains a visible island' [@${KEY}].`],
    ['a link', `The authors claim that ‘[every point set](https://example.org) in general position holds a visible island’ [@${KEY}].`],
  ];
  const draft = `# Introduction\n\n${forms.map(([, p]) => p).join('\n\n')}\n`;
  const v = verifySection(draft, BIB);
  const notFound = v.record.quotes.filter((r) => r.verdict === 'NOT_FOUND');
  assert.equal(notFound.length, forms.length, `each form has a NOT_FOUND row\n${JSON.stringify(v.record.quotes, null, 1)}`);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test("verify: a ' after emphasis or an abbreviation inside a single quotation Pandoc holds open is checked", () => {
  // Pandoc reads one single quotation from `'the` to the last mark, the
  // made-up words included; the grammar must not take the ' before them for
  // an apostrophe.
  const forms: Array<[string, (q: string) => string]> = [
    ['straight marks around emphasis', (q) => `As 'the *survey' put it*'${q}' [@${KEY}].`],
    ['curly marks around emphasis', (q) => `As ‘the *survey’ put it*'${q}' [@${KEY}].`],
    ['strong emphasis', (q) => `As 'the **survey' put it**'${q}' [@${KEY}].`],
    ['after a clipped word and an abbreviation', (q) => `'Tis said in the U.S.'${q}' [@${KEY}].`],
  ];
  const cases = forms.map(([form], i) => [form, BAD[i]!] as const);
  const draft = `# Introduction\n\n${forms.map(([, wrap], i) => wrap(BAD[i]!)).join('\n\n')}\n`;
  assertEachNotFound(verifySection(draft, BIB), cases);
});

test('verify: `$` signs in other list items, definitions or table cells hide no citation, typed citation or quotation, and typed citations in math are flagged', () => {
  // Pandoc reads no math across list items, a definition or a table's
  // cells: it prints the text between the `$` signs, and it prints an
  // identifier or an author and year typed inside math too.
  const draft = [
    '# Introduction',
    '',
    `- Tickets cost $5 in the US [@${KEY}].`,
    '- Doe (2019) found prices of 10$ in Europe.',
    '',
    `- A bound of $n [@${KEY}]`,
    `- see doi:10.9999/fake.2019$ holds [@${KEY}].`,
    '',
    `Term $x`,
    `:   see doi:10.9999/defined$ here [@${KEY}].`,
    '',
    `- Tickets cost $5 [@${KEY}].`,
    `- They wrote "${BAD[0]}" at 10$ each [@${KEY}].`,
    '',
    `Inline $(Ghost, 2019)$ and $\\operatorname{doi:10.9999/operator}$ give a bound [@${KEY}].`,
    '',
    // Pandoc's math reader converts no \\jobname, so Pandoc prints the
    // formula as typed, the DOI in it included.
    `A model $\\jobname 10.9999/jobname$ holds [@${KEY}].`,
    '',
  ].join('\n');
  const v = verifySection(draft, BIB);
  const raw = rawKeys(v);
  for (const typed of ['Doe (2019)', 'doi:10.9999/fake.2019', 'doi:10.9999/defined', '(Ghost, 2019)', 'doi:10.9999/operator', '10.9999/jobname']) {
    assert.ok(raw.includes(typed), `${typed} is RAW_CITATION: ${JSON.stringify(v.record.citations)}`);
  }
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', 'the citation in the first item is read and verifies');
  assertEachNotFound(v, [['a quotation between $ signs in two list items', BAD[0]!]]);
});

test('verify without Pandoc: `$` signs in two definitions of one term hide no citation or quotation', () => {
  // With no blank line after the term, Pandoc ends math that opens in one
  // definition at the next one and prints the rest. Without Pandoc there is
  // no cross-check, so the grammar alone must read the quotation and the key.
  const draft = [
    '# Introduction',
    '',
    'Glossary',
    ':   Each test cost US$5 to run.',
    `:   The authors write "${BAD[2]}" [@${KEY}], a bound ($n$ points) that holds.`,
    '',
    'Terms',
    '~   A bound of $x',
    '~   holds for doi:10.9999/defined y$ here.',
    '',
  ].join('\n');
  const v = verifySection(draft, BIB, { PATH: pathWithoutPandoc() });
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', `the citation in the second definition is read\n${v.out}`);
  const raw = rawKeys(v);
  assert.ok(raw.includes('doi:10.9999/defined'), `the DOI is RAW_CITATION: ${JSON.stringify(v.record.citations)}`);
  assertEachNotFound(v, [['a quotation between $ signs in two definitions', BAD[2]!]]);
});

test('verify without Pandoc: math that runs on in a definition hides no citation or quotation after it', () => {
  // Inside a definition, Pandoc reads `$a` and `+ b$` as one formula across
  // the line that looks like a list item. Read as two `$` signs, the second
  // would open math up to `($n$`, hiding the quotation and its citation.
  // The helper's draft cites `[@islands]`, KEY.
  const draft = ['# Introduction', '', quotationAfterMathInDefinition(BAD[2]!)[0]!, ''].join('\n');
  const v = verifySection(draft, BIB, { PATH: pathWithoutPandoc() });
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', `the citation after the formula is read\n${v.out}`);
  assertEachNotFound(v, [['a quotation after math that runs on in a definition', BAD[2]!]]);
});

test("verify without Pandoc: typed citations after a `$` that ends math where Pandoc ends it, or stands in code, are RAW_CITATION and block", () => {
  // Pandoc ends math in a block quote at the next item of a list or the next
  // definition there or at a blank `>` line, and reads a fenced code block in
  // a block quote, and an indented line after a blank one in a list item or
  // under one, as code, so it prints the DOI, the volume and its pages and
  // the numeric marker after the `$`. It runs math on past a `#` line that
  // stands a column or more in, past a rule a setext underline makes a
  // heading's text, and into an item with no text, so the `$` after them
  // closes it and it prints what follows. Without Pandoc the grammar alone
  // must read them. In a block quote no `[1]` row is a rule for quotations
  // (typedRows; the prose test checks the `[1]` is prose too).
  const PATH = pathWithoutPandoc();
  for (const typed of [...TYPED_AFTER_ENDED_MATH, ...TYPED_AFTER_RUN_ON_MATH]) {
    const { shape, md } = typed;
    const v = verifySection(`# Introduction\n\nOne claim rests on this work [@${KEY}].\n\n${md}\n`, BIB, { PATH });
    assert.deepEqual(rawKeys(v), typedRows(typed), `${shape}: ${JSON.stringify(v.record.citations)}`);
    assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', `${shape}\n${v.out}`);
    assert.match(v.out, /Pandoc is not installed/, shape);
    assert.equal(v.status, 2, `${shape}\n${v.out}`);
    assert.equal(v.record.status, 'failed', shape);
  }
});

test('verify and done without Pandoc: typed citations in a note or a definition after a list-marker line that continues it lazily are RAW_CITATION and block', async () => {
  // Pandoc keeps the lazy line in the note or the definition, so the
  // paragraph after it, four columns in, is the note's text and Pandoc
  // prints the typed citations there. Read as out of the note, it would be
  // an indented code block, and without Pandoc nothing else reads it.
  const PATH = pathWithoutPandoc();
  for (const typed of TYPED_IN_LAZY_NOTE) {
    const { shape, md } = typed;
    const draft = `One claim rests on this work [@${KEY}].\n\n${md}\n`;
    const v = verifySection(`# Introduction\n\n${draft}`, BIB, { PATH });
    assert.deepEqual(rawKeys(v), typedRows(typed), `${shape}: ${JSON.stringify(v.record.citations)}`);
    assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', `${shape}\n${v.out}`);
    assert.equal(v.status, 2, `${shape}\n${v.out}`);
    assert.equal(v.record.status, 'failed', shape);
    const root = await compiledPaper({ title: 'Visible Islands', bib: BIB, sections: [{ slug: 'intro', title: 'Introduction', draft, sources: [KEY] }] });
    const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root, { PATH });
    const out = r.stdout + r.stderr;
    assert.equal(r.status, 2, `${shape}\n${out}`);
    for (const key of typedRows(typed)) assert.ok(out.includes(`"${key}" is RAW_CITATION`), `${shape}: ${key}\n${out}`);
    const exportDir = join(root, '.paper', 'export');
    assert.deepEqual(existsSync(exportDir) ? readdirSync(exportDir) : [], [], `${shape}: nothing is exported`);
  }
});

test("verify without Pandoc: a bare DOI in math with a siunitx unit outside a unit's argument is RAW_CITATION and blocks", () => {
  // Pandoc's math reader converts \metre only in a unit's argument
  // (`\SI{3}{\metre}`), so Pandoc prints `$\metre 10.9999/metre$` as typed,
  // the DOI included. Without Pandoc nothing asks its reader, so the
  // grammar reads that itself.
  const draft = ['# Introduction', '', `A model $\\metre 10.9999/metre$ holds, as does $\\SI{3}{\\metre} = 10.0001/n$ [@${KEY}].`, ''].join('\n');
  const v = verifySection(draft, BIB, { PATH: pathWithoutPandoc() });
  const raw = rawKeys(v);
  assert.deepEqual(raw, ['10.9999/metre'], JSON.stringify(v.record.citations));
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', v.out);
  assert.match(v.out, /Pandoc is not installed/);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test('verify without Pandoc: a bare DOI in math with a command the math reader does not convert, or a `\\\\` outside the rows of an environment, is RAW_CITATION and blocks', () => {
  // Pandoc prints each of these formulas as typed, the DOI included: its
  // math reader does not know \jobname, and it breaks a line only between
  // the rows of an environment such as `aligned` (or of \substack). The
  // `aligned` formula it converts, `\\ref` and all, so that number is part
  // of a formula.
  const draft = [
    '# Introduction',
    '',
    `A model $\\jobname 10.1234/abcd$ here [@${KEY}].`,
    '',
    'A ratio $x \\\\ y 10.1234/efgh$ holds.',
    '',
    'A system $$\\begin{aligned} a &= 10.0001/n \\\\ref \\end{aligned}$$ holds.',
    '',
  ].join('\n');
  const v = verifySection(draft, BIB, { PATH: pathWithoutPandoc() });
  const raw = rawKeys(v);
  assert.deepEqual(raw, ['10.1234/abcd', '10.1234/efgh'], JSON.stringify(v.record.citations));
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', v.out);
  assert.match(v.out, /Pandoc is not installed/);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

// Formulas Pandoc prints as typed, the DOI included, for a `%`: in \text's
// argument it is a percent sign, so the `\\` stands outside any rows, and
// elsewhere it is a comment that leaves a group open at the formula's end,
// or leaves `\frac` with one argument not in braces (`\frac a`), so the
// reader cannot convert what stands before it. In display math typed over
// several lines it is the same, with the comment on the last line or on an
// earlier one, after `\frac a`, `\text 5` or a stray `&`. The `aligned`
// formula Pandoc converts: its `%` is a percent sign and its `\\` stands
// between rows, so that number is part of a formula.
const PERCENT_MATH = [
  `A bound $\\text{50%} \\\\ 10.9999/text$ holds [@${KEY}].`,
  '',
  'A bound $\\mathrm{a%b} \\\\ 10.9999/mathrm$ holds.',
  '',
  'A bound $\\frac{a % }{b} \\\\ 10.9999/frac$ holds.',
  '',
  'A bound $\\frac a % \\\\ 10.9999/unbraced$ holds.',
  '',
  'A bound',
  '',
  '$$',
  '\\frac a % \\\\ 10.9999/display',
  '$$',
  '',
  'holds, as do',
  '',
  '$$',
  'x = \\text 5 % 10.9999/displaytext',
  '$$',
  '',
  '$$',
  'a & b % 10.9999/displayamp',
  '$$',
  '',
  'and',
  '',
  '$$',
  '\\frac a % \\\\ 10.9999/midline',
  '+ b',
  '$$',
  '',
  'A system $$\\begin{aligned} \\text{50%} &= 10.0001/n \\\\ y \\end{aligned}$$ holds.',
  '',
].join('\n');
const PERCENT_DOIS = [
  '10.9999/text', '10.9999/mathrm', '10.9999/frac', '10.9999/unbraced', '10.9999/display', '10.9999/displaytext', '10.9999/displayamp', '10.9999/midline',
];

test('verify without Pandoc: a bare DOI in math whose `%` leaves a `\\\\` outside any rows is RAW_CITATION and blocks', () => {
  const v = verifySection(`# Introduction\n\n${PERCENT_MATH}`, BIB, { PATH: pathWithoutPandoc() });
  const raw = rawKeys(v);
  assert.deepEqual(raw, PERCENT_DOIS, JSON.stringify(v.record.citations));
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', v.out);
  assert.match(v.out, /Pandoc is not installed/);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test('done without Pandoc: a Markdown export of a bare DOI in math whose `%` leaves a `\\\\` outside any rows is refused', async () => {
  const root = await compiledPaper({
    title: 'Visible Islands',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: PERCENT_MATH, sources: [KEY] }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root, { PATH: pathWithoutPandoc() });
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /BLOCKED/);
  for (const doi of PERCENT_DOIS) assert.ok(out.includes(`"${doi}" is RAW_CITATION`), `${doi} is named: ${out}`);
  const exportDir = join(root, '.paper', 'export');
  assert.deepEqual(existsSync(exportDir) ? readdirSync(exportDir) : [], [], 'nothing is exported');
});

test("verify: a decade or a clipped word in single marks is an apostrophe, and verifies clean", () => {
  const draft = [
    '# Introduction',
    '',
    `In the '90s the construction was new [@${KEY}].`,
    '',
    `Rock 'n' roll is older than the construction [@${KEY}].`,
    '',
    // Pandoc closes `'n'` at once, so nothing is held open after it.
    `Rock 'n' roll was loud then, and the U.S.'s policy on point sets and the authors' data agree [@${KEY}].`,
    '',
    `Fish 'n' chips aside, *Nature*'s editors and the authors' data agree [@${KEY}].`,
    '',
  ].join('\n');
  const v = verifySection(draft, BIB);
  assert.deepEqual(v.record.quotes, [], v.out);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

test("verify: a quotation or a typed citation in a cluster's prefix or suffix is checked", () => {
  const draft = [
    '# Introduction',
    '',
    `Visible islands are rare [@${KEY}, who write "${BAD[4]}"].`,
    '',
    `They are rare in practice [@${KEY}, see also (Fabricated, 2019) and doi:10.9999/invented.2019].`,
    '',
    `Others agree [@${KEY}, p. 3; see Doe, 2019].`,
    '',
    `The bound is tight [@${KEY}, Phantom 2020].`,
    '',
  ].join('\n');
  const v = verifySection(draft, BIB);
  assertEachNotFound(v, [['in a cluster suffix', BAD[4]!]]);
  const raw = rawKeys(v);
  // `[@KEY, p. 3; see Doe, 2019]` is no cluster: Pandoc prints a narrative
  // citation in brackets, then `see Doe, 2019` as words.
  for (const typed of ['(Fabricated, 2019)', 'doi:10.9999/invented.2019', 'Doe, 2019', 'Phantom 2020']) {
    assert.ok(raw.includes(typed), `${typed} is RAW_CITATION: ${JSON.stringify(v.record.citations)}`);
  }
  assert.equal(v.record.citations.find((c) => c.citekey === KEY)?.verdict, 'OK', 'the real citation still verifies');
});

test('verify: a typed reference list and numeric [n] markers are RAW_CITATION and block', () => {
  const draft = [
    '# Introduction',
    '',
    `Visible islands are rare [@${KEY}]. Sediment budgets shift within a decade [1], as others found [2-4].`,
    '',
    '### References',
    '',
    '[1] G. Ghost and P. Phantom, "Ghost reference never verified," Phantom Letters, vol. 3, pp. 1-10, 2021.',
    '',
    'Ghost, G., & Phantom, P. (2021). Ghost reference never verified. *Phantom Letters*, 3(2), 1-10.',
    '',
    'Phantom P, Ghost G. Another ghost reference. Phantom Lett. 2020;4(1):11-20.',
    '',
    '## Sources',
    '',
    '1. Smith J. Ghost paper. Phantom Letters 2021.',
    '2. Doe A. Another ghost. Nature 2019.',
    '',
    '## Further Reading',
    '',
    '- Smith, John. "Ghost Title." *Phantom Letters*, no. 3, 2020.',
    '',
    '## Références',
    '',
    '- Dupont, Jean. *Titre fantôme*. Paris : Gallimard, 2019.',
    '',
  ].join('\n');
  const v = verifySection(draft, BIB);
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
  const raw = rawKeys(v);
  for (const typed of [
    '[1]', '[2-4]', '### References', 'Ghost, G., & Phantom, P. (2021)', '2020;4(1):11-20',
    '## Sources', '1. Smith J. Ghost paper', '2. Doe A. Another ghost', '## Further Reading', '- Smith, John.', '## Références', '- Dupont, Jean.',
  ]) {
    assert.ok(raw.some((r) => r.includes(typed)), `${typed} is RAW_CITATION: ${JSON.stringify(raw)}`);
  }
  assert.ok(raw.filter((r) => r === '[1]').length >= 2, `both [1] markers are reported: ${JSON.stringify(raw)}`);
  const ieee = v.record.citations.find((c) => c.citekey === '[1]');
  assert.match(ieee?.reason ?? '', /\\\[/, 'the reason says how to write a bracket that is not a citation');
});

test('verify: author-date entries under a Sources heading and a volume and pages typed in brackets are RAW_CITATION and block', () => {
  const draft = [
    '# Introduction',
    '',
    `Visible islands are rare [@${KEY}], as Ghost shows (Phantom Letters, vol. 3, pp. 1-10).`,
    '',
    '## Sources',
    '',
    'Ghost, G. 2021. Phantom title. Journal of Things 3: 1–10.',
    'Gerald Ghost, *Phantom Title* (Phantom Press, 2021).',
    '',
  ].join('\n');
  const v = verifySection(draft, BIB);
  const raw = rawKeys(v);
  for (const typed of ['vol. 3, pp. 1-10', '## Sources', 'Ghost, G. 2021.', 'Gerald Ghost, *Phantom Title*']) {
    assert.ok(raw.some((r) => r.includes(typed)), `${typed} is RAW_CITATION: ${JSON.stringify(raw)}`);
  }
  assert.equal(v.status, 2, v.out);
  assert.equal(v.record.status, 'failed');
});

test("verify: a volume and page in a citation's locator, and a possessive after emphasis or an abbreviation, verify clean", () => {
  // `vol. 2, p. 45` is a Pandoc locator, not a reference list, and Pandoc
  // reads `*Nature*'s … the authors'` and `U.S.'s … the authors'` as
  // apostrophes, not as a quotation.
  const draft = [
    '# Introduction',
    '',
    `The construction is given in full [@${KEY}, vol. 2, p. 45], and @${KEY} [vol. 2, pp. 4-5] extends it.`,
    '',
    `*Nature*'s editors noted the result, and the authors' proof is short [@${KEY}].`,
    '',
    `The U.S.'s funding agencies paid for it, and the authors' data are open [@${KEY}].`,
    '',
  ].join('\n');
  const v = verifySection(draft, BIB);
  assert.deepEqual(v.record.citations.map((c) => [c.citekey, c.verdict]), [[KEY, 'OK']], v.out);
  assert.deepEqual(v.record.quotes, [], v.out);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});

test('verify: @ in an indented code block, an autolink or a link destination is not a citation', () => {
  const draft = [
    '# Introduction',
    '',
    `The construction is described in full elsewhere [@${KEY}].`,
    '',
    '    class Pool:',
    '        @staticmethod',
    '        def make(): ...',
    '',
    'See the release notes (<https://medium.com/@lab/dataset-release>) and [the post](https://medium.com/@lab/1234 "by @lab").',
    '',
  ].join('\n');
  const v = verifySection(draft, BIB);
  assert.deepEqual(v.record.citations.map((c) => [c.citekey, c.verdict]), [[KEY, 'OK']], v.out);
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
});
