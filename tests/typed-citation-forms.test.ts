// tests/typed-citation-forms.test.ts — which forms of a citation typed as text
// block, and which ordinary prose passes.
//
// The corpus is tests/fixtures/typed-citation-forms.json: each row is a
// sentence, the verdict wanted and, where the style decides, the paper's
// citation style. Every row is read by the drafter's check (draftProblems,
// which `write` and `submit` use), and the whole corpus by the real `pensmith
// verify`, with Pandoc off PATH and, where it is installed, on it: one reader,
// one verdict. Every escape a reason names is typed and clears its row.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findQuotes, findRawCitations, rawCitationsInProse, typedEscape } from '../bin/lib/citation-grammar.js';
import { draftProblems } from '../bin/lib/drafter-input.js';
import { readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { INSIDE_CLAUDE_CODE, scriptedCli } from './lib/cli-env.js';
import { cpuMs } from './lib/cpu-ms.js';
import { inBothReadings, needsTool, projectWith, runCli } from './lib/export-fixture.js';
import { mapPool } from './lib/map-pool.js';
import { asAgent, nextAction } from './lib/next-action.js';
import { outlineTable } from './lib/outline-fixture.js';
import { newPaper } from './lib/planned-paper.js';
import { rawKeys, verificationMd, verifyWritten, VISIBLE_ISLANDS_BIB, writtenSection, type VerifiedSection } from './lib/verify-cli.js';
import { answer, printed } from './lib/worker-answer.js';

interface Row {
  text: string;
  want: 'block' | 'pass';
  form: string;
  /** The paper's citation style; `apa` where the row names none. */
  style?: string;
}

const ROWS = JSON.parse(readFileSync(new URL('./fixtures/typed-citation-forms.json', import.meta.url), 'utf8')) as Row[];
const KEY = 'islands';
const styleOf = (r: Row): string => r.style ?? 'apa';
const draftOf = (texts: readonly string[]): string =>
  `# Introduction\n\nVisible islands exist [@${KEY}].\n\n${texts.join('\n\n# Next\n\n')}\n`;
const typedProblems = (text: string, style: string): string[] =>
  draftProblems({ draft: draftOf([text]), gaps: [] }, [KEY], style).filter((p) => /citation as text|reference list/.test(p));

test('the corpus holds at least 300 rows of ordinary prose beside the typed forms', () => {
  assert.ok(ROWS.filter((r) => r.want === 'pass').length >= 300);
  assert.ok(ROWS.filter((r) => r.want === 'block').length >= 100);
});

test('every row of the corpus reads as wanted in the drafter’s check', () => {
  const wrong = ROWS.filter((r) => (typedProblems(r.text, styleOf(r)).length > 0) !== (r.want === 'block'));
  assert.deepEqual(wrong.map((r) => `${r.want} (${styleOf(r)}) ${r.text}`), []);
});

test('every row reads the same from the draft and from the text Pandoc prints', needsTool('pandoc'), async () => {
  const differ: string[] = [];
  await mapPool(ROWS, 8, async (r) => {
    const reading = await readWithPandoc(r.text);
    assert.equal(reading.status, 'read');
    const style = { style: styleOf(r) };
    const inProse = reading.status === 'read' && rawCitationsInProse(reading.prose, undefined, undefined, style).length > 0;
    const inDraft = findRawCitations(r.text, undefined, style).length > 0;
    // Pandoc prints an escaped bracket bare, and a key inside a bracket as a
    // block of its own; `verify` reads the draft too, which finds both. A
    // number alone in a table's cell is read by its column, which only the
    // draft has: Pandoc's text holds each cell on a line of its own.
    const cellMarker = inDraft && r.want === 'block' && r.text.startsWith('|');
    if (inProse !== inDraft && !cellMarker && !r.text.includes('\\') && !r.text.includes('[@')) differ.push(`draft ${inDraft}: ${r.text}`);
  });
  assert.deepEqual(differ, []);
});

/** `pensmith verify 1` on a section holding `texts`, in a paper with the citation style `style`. */
function verifyRows(texts: readonly string[], style: string, env: Record<string, string>): VerifiedSection {
  const section = writtenSection(draftOf(texts), VISIBLE_ISLANDS_BIB(KEY));
  writeFileSync(join(section.root, '.paper', 'config.toml'), `[project]\ncitation_style = "${style}"\n`);
  return verifyWritten(section, env);
}

const STYLES = [...new Set(ROWS.map(styleOf))];
const bothReadings = inBothReadings(needsTool('pandoc'));

bothReadings('verify blocks every row the corpus says blocks, under its style', (env) => {
  for (const style of STYLES) {
    const rows = ROWS.filter((r) => r.want === 'block' && styleOf(r) === style);
    if (rows.length === 0) continue;
    const v = verifyRows(rows.map((r) => r.text), style, env);
    assert.equal(v.status, 2, v.out);
    const found = rawKeys(v);
    assert.deepEqual(rows.filter((r) => !found.some((key) => r.text.replace(/\s+/g, ' ').includes(key))).map((r) => r.text), [], style);
  }
});

bothReadings('verify passes every row the corpus says passes, under its style', (env) => {
  for (const style of STYLES) {
    const rows = ROWS.filter((r) => r.want === 'pass' && styleOf(r) === style);
    if (rows.length === 0) continue;
    const v = verifyRows(rows.map((r) => r.text), style, env);
    assert.deepEqual(rawKeys(v), [], `${style}: ${v.out}`);
  }
});

/** `text` with the escape its reason names typed for each citation read as text in it. */
function escaped(text: string, style: string): string {
  let out = text;
  for (let round = 0; round < 6; round += 1) {
    const [row] = findRawCitations(out, undefined, { style });
    if (row === undefined) return out;
    const escape = typedEscape(row);
    if (escape === null) return out;
    const at = escape === '`' ? row.start : out.indexOf(escape.slice(1), row.start);
    out = escape === '`'
      // A command's reason asks for one line: code over a line break is not read as code.
      ? `${out.slice(0, row.start)}\`${out.slice(row.start, row.end).replace(/\n/g, ' ')}\`${out.slice(row.end)}`
      : `${out.slice(0, at)}\\${out.slice(at)}`;
  }
  return out;
}

/** The rows whose reason names a bracket or backticks: a reference list and a name with no bracket have escapes of their own. */
const ESCAPABLE = ROWS.filter((r) => r.want === 'block' && findRawCitations(r.text, undefined, { style: styleOf(r) })
  .every((row) => typedEscape(row) !== null));

test('the drafter’s reason names an escape, and typing it clears the row', () => {
  assert.ok(ESCAPABLE.length >= 100, String(ESCAPABLE.length));
  for (const r of ESCAPABLE) {
    const reason = typedProblems(r.text, styleOf(r)).join('\n');
    assert.match(reason, /write its bracket as \\[([]|write its first caret as \\\^|put it in backticks/, r.text);
    const fixed = escaped(r.text, styleOf(r));
    assert.deepEqual(typedProblems(fixed, styleOf(r)), [], fixed);
  }
});

bothReadings('verify passes each row once the escape its reason names is typed', (env) => {
  for (const style of STYLES) {
    const texts = ESCAPABLE.filter((r) => styleOf(r) === style).map((r) => escaped(r.text, style));
    if (texts.length === 0) continue;
    const v = verifyRows(texts, style, env);
    assert.deepEqual(rawKeys(v), [], `${style}: ${v.out}`);
  }
});

bothReadings('a citation typed with a character reference is reported once', (env) => {
  const typed = ['Such islands are rare (Smith&nbsp;45).', 'They stay rare as &#92;cite{a} shows.', 'So does \\citet&#123;a&#125; here.'];
  const v = verifyRows(typed, 'mla', env);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rawKeys(v), ['(Smith&nbsp;45)', '&#92;cite{a}', '\\citet&#123;a&#125;']);
});

bothReadings('a typed work beside a key names a word to put before the year or the page, and typing it clears the row', (env) => {
  const beside = [
    { text: `Such islands are rare (see [@${KEY}]; Smith, 2019, Table 3).`, style: 'apa', what: 'year', fixed: `Such islands are rare (see [@${KEY}]; Smith in 2019, Table 3).` },
    { text: `Such islands are rare (see [@${KEY}]; Smith and Jones 45–46).`, style: 'mla', what: 'page', fixed: `Such islands are rare (see [@${KEY}]; Smith and Jones on 45–46).` },
  ];
  for (const r of beside) {
    const advice = new RegExp(`put a word between the name and the ${r.what}`);
    assert.match(typedProblems(r.text, r.style).join('\n'), advice, r.text);
    const v = verifyRows([r.text], r.style, env);
    assert.match(verificationMd(v), advice, r.text);
    assert.deepEqual(typedProblems(r.fixed, r.style), [], r.fixed);
    assert.deepEqual(rawKeys(verifyRows([r.fixed], r.style, env)), [], r.fixed);
  }
});

// The mark that stands for a list item's number while enumerations are read is
// a control character, which a draft may hold and Pandoc prints: it numbers no
// item there. Each draft is verified alone, as another row's marker would do.
bothReadings('verify blocks a marker that follows a typed control character', (env) => {
  for (const r of ROWS.filter((row) => row.text.includes('\u0001'))) {
    const v = verifyRows([r.text], styleOf(r), env);
    assert.equal(v.status, 2, v.out);
    assert.ok(rawKeys(v).includes('(2)'), v.out);
  }
});

// The readers put a few characters into a text as marks of their own: a list
// item's number, an element Pandoc does not print, a footnote's mark left out.
// A draft may type each, and it must hide nothing beside it.
const STAND_INS = ['\u0001', '\uFFFC', '\uFFFE', '\uFFFF'];
const WORDS = 'the islands are rare and warm in every sea that we sailed';

test('a character the readers use as a mark of their own, typed in a draft, hides nothing', async () => {
  for (const c of STAND_INS) {
    const name = `U+${c.charCodeAt(0).toString(16)}`;
    const read = (text: string): string[] => findRawCitations(text, undefined, { style: 'vancouver' }).map((r) => r.raw);
    assert.deepEqual(read(`Rare islands.\n${c}\n(3) Rare islands.`), ['(3)'], name);
    assert.deepEqual(read(`Such islands are rare.\n${c}\nSmith, J. (2020). Ghost title.`), ['Smith, J. (2020)'], name);
    for (const text of [`${c}\n\nHe said "${WORDS}" today.`, `He said "the islands[^1] are rare and warm in every sea that we sailed" ${c} today.\n\n[^1]: A remark.`]) {
      assert.deepEqual(findQuotes(text).map((q) => q.text), [WORDS], `${name}: ${text}`);
    }
  }
});

test('the same characters hide nothing in the text Pandoc prints', needsTool('pandoc'), async () => {
  for (const c of STAND_INS) {
    // Typed, and written as a character reference, which Pandoc prints as the character.
    for (const typed of [c, `&#${c.charCodeAt(0)};`]) {
      for (const [text, raw] of [[`Rare islands.\n${typed}\n(3) Rare islands.`, '(3)'], [`Such islands are rare.\n${typed}\nSmith, J. (2020). Ghost title.`, 'Smith, J. (2020)']] as const) {
        const reading = await readWithPandoc(text);
        assert.equal(reading.status, 'read');
        if (reading.status !== 'read') continue;
        assert.deepEqual(rawCitationsInProse(reading.prose, undefined, undefined, { style: 'vancouver' }).map((r) => r.raw), [raw], JSON.stringify(text));
      }
    }
  }
});

test('the same characters hide no raised marker and no quotation in the text Pandoc prints', needsTool('pandoc'), async () => {
  for (const c of STAND_INS) {
    for (const typed of [c, `&#${c.charCodeAt(0)};`]) {
      for (const [text, raw] of [[`Rare islands are warm.^${typed}3^`, '3'], [`Rare islands are warm.<sup>${typed}4</sup>.`, '4']] as const) {
        const reading = await readWithPandoc(text);
        assert.equal(reading.status, 'read');
        if (reading.status !== 'read') continue;
        assert.deepEqual(rawCitationsInProse(reading.prose, undefined, undefined, { style: 'vancouver' }).map((r) => r.raw), [raw], JSON.stringify(text));
      }
      const quoted = await readWithPandoc(`${typed}\n\nHe said "${WORDS}" ${typed} today.`);
      assert.equal(quoted.status, 'read');
      if (quoted.status === 'read') assert.deepEqual(quoted.quotes.map((q) => q.text), [WORDS], JSON.stringify(typed));
    }
  }
});

// A heading typed as a bold or italic label ends at the end of its own line, so
// the line right under it stays in its list in the text Pandoc prints, where a
// name in small capitals or a year typed as a character reference is read only.
const UNDER_A_LABEL = [
  { text: '**Sources**\n[Okafor, Jane.]{.smallcaps} Ghost Title. Phantom Press, 2021.', entry: 'Okafor, Jane. Ghost Title. Phantom Press, 2021.' },
  { text: '*Sources*\\\n[Okafor]{.smallcaps}, Jane. Ghost Title. Phantom Press, 2021.', entry: 'Okafor, Jane. Ghost Title. Phantom Press, 2021.' },
  { text: '__Citations__\n~~Okafor, Jane.~~ Ghost Title. Phantom Press, 2021.', entry: 'Okafor, Jane. Ghost Title. Phantom Press, 2021.' },
  { text: '*Literatur*\nOkafor, Jane. Ghost Title. Phantom Press, &#50;021.', entry: 'Okafor, Jane. Ghost Title. Phantom Press, 2021.' },
  { text: '**Sources**\nOkafor, Jane. Ghost Title. Phantom Press, 2021.', entry: 'Okafor, Jane. Ghost Title. Phantom Press, 2021.' },
];

test('the line right under a bold or italic heading label is read in the text Pandoc prints', needsTool('pandoc'), async () => {
  for (const r of UNDER_A_LABEL) {
    const reading = await readWithPandoc(r.text);
    assert.equal(reading.status, 'read');
    if (reading.status !== 'read') continue;
    const rows = rawCitationsInProse(reading.prose, undefined, undefined, { style: 'apa' });
    assert.ok(rows.some((row) => row.raw === r.entry), `${JSON.stringify(r.text)} ${JSON.stringify(rows.map((row) => row.raw))}`);
    assert.ok(rows.every((row) => !row.raw.includes('\n')), JSON.stringify(rows.map((row) => row.raw)));
  }
});

test('verify with Pandoc blocks an entry only Pandoc reads under a bold label', needsTool('pandoc'), () => {
  const v = verifyRows([UNDER_A_LABEL[0]!.text], 'apa', {});
  assert.equal(v.status, 2, v.out);
});

// ---- write and submit read the paper's style ----

const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));
const cli = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
const PAGE_FORM = 'Array programming is common ground [@{key}]. It is widely taught (Smith 45).\n';
const mlaPaper = async (): Promise<string> => {
  const root = await newPaper();
  writeFileSync(join(root, '.paper', 'config.toml'), '[project]\ncitation_style = "mla"\n');
  return root;
};

test('`write 1` in a terminal refuses an author-page citation in an MLA paper', async () => {
  const root = await mlaPaper();
  const drafts = [{ draft: PAGE_FORM, gaps: [] }, { draft: PAGE_FORM, gaps: [] }];
  const r = cli(root, ['write', '1'], { PENSMITH_TEST_DRAFTS: JSON.stringify(drafts) });
  assert.notEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /Smith 45/);
});

test('`submit` refuses an author-page citation in an MLA paper, and takes it under APA', async () => {
  const next = nextAction(cli, { movedLine: true });
  const submitted = async (root: string): Promise<Record<string, unknown>> => {
    const action = asAgent(next(root, [], INSIDE_CLAUDE_CODE));
    answer(action, { draft: PAGE_FORM.replace('{key}', 'numpy-braced'), gaps: [] });
    return printed(cli(root, ['submit', action.id], INSIDE_CLAUDE_CODE));
  };
  const refused = await submitted(await mlaPaper());
  assert.deepEqual([refused['accepted'], refused['problems']], [false, 1], JSON.stringify(refused));
  const apa = await submitted(await newPaper());
  assert.equal(apa['accepted'], true, JSON.stringify(apa));
});

test('`compile` and `done` read a section by the paper’s style as verify does', () => {
  const config = (root: string, style: string): void =>
    writeFileSync(join(root, '.paper', 'config.toml'), `[project]\ncitation_style = "${style}"\n`);
  const verifiedUnderApa = (): { root: string; section: string } => {
    const paper = writtenSection(draftOf(['Visible islands are rare (Smith 45).']), VISIBLE_ISLANDS_BIB(KEY));
    config(paper.root, 'apa');
    assert.equal(verifyWritten(paper).status, 0);
    return paper;
  };
  // The style changed after compile: done reads the compiled text again.
  const compiled = verifiedUnderApa();
  assert.equal(runCli(['compile'], compiled.root).status, 0);
  config(compiled.root, 'mla');
  const done = runCli(['done'], compiled.root);
  assert.equal(done.status, 2, done.stdout + done.stderr);
  assert.match(done.stdout + done.stderr, /Smith 45/);
  // The section changed after verify: compile verifies it again.
  const changed = verifiedUnderApa();
  config(changed.root, 'mla');
  writeFileSync(join(changed.section, 'DRAFT.md'), draftOf(['Visible islands are rare (Smith 45). They stay rare.']));
  const compile = runCli(['compile'], changed.root);
  assert.equal(compile.status, 2, compile.stdout + compile.stderr);
});

// ---- speed ----

test('a long draft full of brackets, and long runs of one character, are read in linear time', () => {
  const long = 'A sentence about (the harbour in Lyon, rebuilt after 1850) and [a note on Table 3] here.\n\n'.repeat(2300);
  for (const draft of [long, `a ${'('.repeat(100_000)}`, `a ${'['.repeat(100_000)}`, `(${'Aa '.repeat(60_000)})`, `(${'Aa, '.repeat(60_000)}2019)`, `\\cite${'['.repeat(100_000)}`, `[1${`, p. 1${'&1'.repeat(13)}`.repeat(7)}xk x]`]) {
    const ms = cpuMs(() => findRawCitations(draft, undefined, { style: 'mla' }));
    assert.ok(ms < 6000, `${draft.slice(0, 20)}: ${ms}ms`);
  }
});

// The same text cut into brackets of 490 and of 4,900 characters: a pattern
// that rescans a run from every place in it costs ten times as much on the long
// ones, whatever the machine's load does to both. The text is long enough that
// reading it takes tens of milliseconds, so a fixed allowance for a clock's
// jitter cannot hide that factor on a fast machine.
test('a long run of one character inside a bracket costs no more than the same text in short brackets', () => {
  const read = (draft: string): number => cpuMs(() => findRawCitations(draft, undefined, { style: 'mla' }));
  // The better of three readings, taken again only where one looks slow.
  const best = (draft: string, first: number): number => Math.min(first, read(draft), read(draft));
  const slow: string[] = [];
  // The last units are a name's own characters, or a space, between capitals: a
  // name may start at each, and a bracket of them must not be read again from every one.
  for (const unit of ['*', '_', '*_', ' ', '\t', '\u00a0', '-', '–', '.', ',', ';', '(', '[', '’', '&', '1', 'A', 'a', 'é', 'Aa’', 'Aa-', 'Aa\t', 'Aa\u00a0']) {
    for (const bracket of [(run: string) => `(${run}2019 A)`, (run: string) => `“x” (${run}A)`, (run: string) => `[A${run}]`]) {
      const draft = (length: number, count: number): string => Array(count).fill(bracket(unit.repeat(Math.floor(length / unit.length)))).join('\n\n');
      const [shortDraft, longDraft] = [draft(490, 400), draft(4900, 40)];
      let short = read(shortDraft);
      let long = read(longDraft);
      if (long > 2.5 * short + 25) [short, long] = [best(shortDraft, short), best(longDraft, long)];
      if (long > 2.5 * short + 25) slow.push(`${JSON.stringify(unit)} ${bracket('')}: ${short.toFixed(0)} then ${long.toFixed(0)} ms`);
    }
  }
  assert.deepEqual(slow, []);
});

// The same markers on one line and cut into short lines: a reader that walks
// its line from every marker costs many times as much on the one.
test('a line made of numbers in parentheses costs no more than the same text in short lines', () => {
  const read = (draft: string): number => cpuMs(() => findRawCitations(draft, undefined, { style: 'ieee' }));
  const short = read('see (1) '.repeat(40).concat('\n').repeat(2500));
  const long = read('see (1) '.repeat(100_000));
  assert.ok(long < 3 * short + 500, `${short.toFixed(0)} then ${long.toFixed(0)} ms`);
});

// Headings, tables and note marks by the thousand. Each text is read at one
// size and at eight times that size: a reader that walks what it has read again
// from each of them costs far more than eight times as much on the second.
for (const [what, part] of [
  ['headings of notes', '## Notes\n\nx 2021\n\n'],
  ['headings that may head a list, each with lines under it', '## Sources\n\nx 2021\n\n'],
  ['lines under one heading that may head a list', 'see (Ghost, 2021) here\n'],
  ['rows of one table, each with a marker', '| Islands are rare | 40 | (3) |\n'],
  ['tables, each with a marker', '| Claim | Ref |\n|-|-|\n| Islands are rare | (3) |\n\n'],
  ['note marks left open', '[^'],
  ['inline notes left open', '^[a\n'],
  ['reference headings, each with a line under it', '## References\n\nx 2021\n\n'],
  ['numbered reference headings with attributes', '## 6. References {-}\n\nx 2021\n\n'],
  ['reference headings in emphasis', '*References*\n\nx 2021\n\n'],
  ['brackets beside citations', '(Ghost 2021) [@islands] '],
] as const) {
  test(`a long run of ${what} is read in time that grows with its length`, () => {
    const head = what.startsWith('lines under') ? '## Sources\n\n' : what.startsWith('rows of') ? '| a | b | c |\n|-|-|-|\n' : '';
    const read = (n: number): number => cpuMs(() => findRawCitations(head + part.repeat(n), undefined, { style: 'ieee' }));
    const size = 12_000;
    const small = read(size);
    const large = read(8 * size);
    assert.ok(large < 10 * small + 400, `${small.toFixed(0)} then ${large.toFixed(0)} ms`);
  });
}

// ---- titles under a numeric style ----

/** A paper in `style` whose hand-written outline gives its one section the title `title`. */
function titled(title: string, style: string): string {
  const root = projectWith('pensmith-numbered-title-');
  writeFileSync(join(root, '.paper', 'config.toml'), `[project]\ncitation_style = "${style}"\n`);
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'intro', title }]));
  return root;
}
const outlined = (title: string, style: string): { status: number | null; out: string } => {
  const r = runCli(['outline', '--yolo'], titled(title, style));
  return { status: r.status, out: r.stdout + r.stderr };
};

test('`outline` in a numeric style refuses a title that reads as a marker, with an escape that clears it', () => {
  const refused = outlined('Phase 2 (1)', 'ieee');
  assert.equal(refused.status, 2, refused.out);
  assert.match(refused.out, /"Phase 2 \(1\)" reads as a citation .*write its bracket as `\\\(`/);
  for (const [title, style] of [['Phase 2 \\(1)', 'ieee'], ['Phase 2 (1)', 'apa'], ['CO² uptake', 'ieee'], ['CO² uptake', 'vancouver']] as const) {
    const r = outlined(title, style);
    assert.equal(r.status, 0, `${style} ${title}: ${r.out}`);
  }
});

test('`outline` names the way out of a raised number in a title, and it works', () => {
  const caret = outlined('Early trials^2^', 'ama');
  assert.equal(caret.status, 2, caret.out);
  assert.match(caret.out, /write its first caret as `\\\^`/);
  assert.equal(outlined('Early trials\\^2^', 'ama').status, 0);
  const raised = outlined('Early trials²', 'ama');
  assert.equal(raised.status, 2, raised.out);
  assert.match(raised.out, /write the number as an exponent in a formula/);
  assert.equal(outlined('Early trials $x^{2}$', 'ama').status, 0);
});

// ---- the way out of a raised number ----

const RAISED = ['Such islands are rare.²', 'They stay rare.<sup>4</sup>', 'So it is said^3^ here.'];
const UNRAISED = ['Such islands are rare $x^{2}$.', 'They stay rare $x^{4}$.', 'So it is said\\^3^ here.'];

bothReadings('verify passes a raised number once it is written as its reason says', (env) => {
  const before = verifyRows(RAISED, 'ieee', env);
  assert.equal(before.status, 2, before.out);
  assert.equal(rawKeys(before).length, RAISED.length, before.out);
  const verification = verificationMd(before);
  assert.match(verification, /write the number as an exponent in a formula/);
  assert.match(verification, /write its first caret as \\\^/);
  const after = verifyRows(UNRAISED, 'ieee', env);
  assert.deepEqual(rawKeys(after), [], after.out);
});

// A superscript whose digits are typed as character references holds no digit
// in the draft: only what Pandoc prints shows the number raised.
test('a number only Pandoc prints raised is read from its text', needsTool('pandoc'), () => {
  const rows = ['Visible islands are rare.^&#51;^', 'They stay rare.<sup>&#52;</sup>'];
  const numbered = verifyRows(rows, 'ieee', {});
  assert.equal(numbered.status, 2, numbered.out);
  assert.equal(rawKeys(numbered).length, rows.length, numbered.out);
  const other = verifyRows(rows, 'apa', {});
  assert.deepEqual(rawKeys(other), [], other.out);
});

// A title with two kinds of marker: each is named by its own escape, and a
// raised number that has none by the formula it is written as.
test('`outline` names every way out of a title with two kinds of marker', () => {
  const both = outlined('Results (2) and trials^3^', 'ieee');
  assert.equal(both.status, 2, both.out);
  assert.match(both.out, /write its bracket as `\\\(` and its first caret as `\\\^`/);
  assert.equal(outlined('Results \\(2) and trials\\^3^', 'ieee').status, 0);
  const raised = outlined('Results (2) and trials²', 'ieee');
  assert.equal(raised.status, 2, raised.out);
  assert.match(raised.out, /write its bracket as `\\\(` and write the number as an exponent in a formula/);
  assert.equal(outlined('Results \\(2) and trials $x^{2}$', 'ieee').status, 0);
});

// ---- the way out of a note that has the shape of a reference ----

const NOTE = (body: string): string => `Such islands are rare.^[${body}]`;
/** Ordinary notes with the shape of a reference, each with the escape typed. */
const SHAPED_NOTES: ReadonlyArray<readonly [string, string]> = [
  [NOTE('Charles Darwin, *The Voyage of the Beagle* (1839), disagrees.'), NOTE('Charles Darwin\\, *The Voyage of the Beagle* (1839), disagrees.')],
  [NOTE('Gary Ghost, *The Book of Ghosts* (New York: Phantom Press, 2021), 45.'), NOTE('Gary Ghost, *The Book of Ghosts* \\(New York: Phantom Press, 2021), 45.')],
  [NOTE('Paul Phantom, "Islands," *Phantom Letters* 3, no. 2 (2021): 1–10.'), NOTE('Paul Phantom, "Islands," *Phantom Letters* 3, no. 2 \\(2021): 1–10.')],
  ['Such islands are rare.[^1]\n\n[^1]: Ghost, Gary. *The Book of Ghosts*. New York: Phantom Press, 2021.',
    'Such islands are rare.[^1]\n\n[^1]: Ghost, Gary\\. *The Book of Ghosts*. New York: Phantom Press, 2021.'],
  ['## Notes\n\n- Gary Ghost, *The Book of Ghosts* (Phantom Press, 2021).', '## Notes\n\n- Gary Ghost\\, *The Book of Ghosts* (Phantom Press, 2021).'],
];

test('the drafter’s reason for a reference in a note names an escape, and typing it clears it', () => {
  for (const [typed, fixed] of SHAPED_NOTES) {
    const reason = typedProblems(typed, 'chicago-notes-bib').join('\n');
    assert.match(reason, /in a note.*write a backslash before the bracket that holds its year, `\\\(`, or before the comma or full stop/, typed);
    assert.deepEqual(typedProblems(fixed, 'chicago-notes-bib'), [], fixed);
  }
});

bothReadings('verify names the same escapes for a reference in a note, and passes each once typed', (env) => {
  const notes = SHAPED_NOTES;
  const before = verifyRows(notes.map(([typed]) => typed.replace('[^1]', '[^7]').replace('[^1]:', '[^7]:')), 'chicago-notes-bib', env);
  assert.equal(before.status, 2, before.out);
  assert.match(verificationMd(before), /a reference typed in a note or under a heading of notes.*write a backslash before the bracket/);
  const after = verifyRows(notes.map(([, fixed]) => fixed.replace('[^1]', '[^7]').replace('[^1]:', '[^7]:')), 'chicago-notes-bib', env);
  assert.deepEqual(rawKeys(after), [], after.out);
});

/** Rows whose reason names a comma or a full stop, in each place they stand. */
const STOPPED: ReadonlyArray<readonly [string, string]> = [
  // An entry with no bracket to escape: in a note, a paragraph and a list.
  ...['', 'Such islands are rare.^[', '## Notes\n\n- ', '## Notes\n\n1. '].flatMap((lead): Array<readonly [string, string]> => {
    const row = (body: string): string => `${lead}${body}${lead.endsWith('[') ? ']' : ''}`;
    return [
      [row('Smith, John. 1920. A remark.'), row('Smith, John\\. 1920. A remark.')],
      [row('Smith, John. 1920. A remark.'), row('Smith\\, John. 1920. A remark.')],
    ];
  }),
  // A journal's tail, the comma after the first words and after the title.
  [NOTE('The figures are in "Islands," *Letters* 3, no. 2 (2021): 1-10.'), NOTE('The figures are in "Islands,"\\, *Letters* 3, no. 2 (2021): 1-10.')],
  [NOTE('The figures, as printed in "Islands," *Letters* 3, no. 2 (2021): 1-10.'), NOTE('The figures\\, as printed in "Islands," *Letters* 3, no. 2 (2021): 1-10.')],
];

test('the drafter’s check passes each row once a comma or a full stop is escaped as its reason says', () => {
  for (const [typed, fixed] of STOPPED) {
    assert.match(typedProblems(typed, 'chicago-notes-bib').join('\n'), /backslash before/, typed);
    assert.deepEqual(typedProblems(fixed, 'chicago-notes-bib'), [], fixed);
  }
});

bothReadings('verify passes each row once a comma or a full stop is escaped as its reason says', (env) => {
  for (const [typed, fixed] of STOPPED) {
    assert.equal(verifyRows([typed], 'chicago-notes-bib', env).status, 2, typed);
    const after = verifyRows([fixed], 'chicago-notes-bib', env);
    assert.deepEqual(rawKeys(after), [], `${fixed}: ${after.out}`);
  }
});

test('a block holding tens of thousands of tags is read, and not by a call that passes each as an argument', () => {
  const draft = `Rare (Ghost, 2021).[^1]\n\n[^1]: ${'<span>'.repeat(20_000)}Gary Ghost, *T* (London: Mist, 2021).\n`;
  assert.ok(findRawCitations(draft, undefined, { style: 'chicago-notes-bib' }).length > 0);
  const inline = `Rare ${'`a` '.repeat(200_000)}(Ghost, 2021).\n`;
  assert.ok(findRawCitations(inline, undefined, { style: 'apa' }).length > 0);
});
