// tests/typed-citation-text.test.ts — which names and years in a citation's
// own text are typed citations, which bracketed numbers are citation markers,
// and how a section title that only looks like a citation is written.
//
// Each rule is read by the grammar alone and by the real `pensmith` CLI, with
// Pandoc off PATH and, where it is installed, on it: the two readings agree.
// Every escape a reason advises is followed and clears the row.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { findRawCitations } from '../bin/lib/citation-grammar.js';
import { citationIn } from '../bin/lib/outline-read.js';
import { resolveSectionSlug, sectionSlugOrWhy } from '../bin/lib/section-slug.js';
import {
  CHEMISTRY_NAMES, CITING_TITLES, ENDED_LEADS, ESCAPED_TOPICS, ESCAPED_WORKS, MARKERS, NAMED_WORK_NOTES, PART_WORKS,
  TOPIC_NOTES, WORK_NOTES, WORK_WORD_NOTES,
} from './lib/typed-citation-forms.js';
import { compiledPaper, inBothReadings, needsTool, projectWith, runCli } from './lib/export-fixture.js';
import { outlineTable } from './lib/outline-fixture.js';
import { rawKeys, verifySection, VISIBLE_ISLANDS_BIB, type VerifiedSection } from './lib/verify-cli.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);
const raws = (md: string): string[] => findRawCitations(md).map((r) => r.raw);

const bothReadings = inBothReadings(needsTool('pandoc'));

/** Each note cites the fixture's work, in a claim of its own paragraph. */
const draftOf = (notes: readonly string[]): string =>
  `# Introduction\n\n${notes.map((n) => `A claim ${n.replaceAll('@k', `@${KEY}`)}.`).join('\n\n')}\n`;

const run = (notes: readonly string[], env: Record<string, string>): VerifiedSection => verifySection(draftOf(notes), BIB, env);

const reasons = (v: VerifiedSection): Array<[string, string]> =>
  v.record.citations.filter((c) => c.verdict === 'RAW_CITATION').map((c) => [c.citekey, c.reason ?? '']);

test('a name and year after a topic or place word in a citation’s own text is no typed citation', () => {
  for (const note of TOPIC_NOTES) assert.deepEqual(raws(`A claim ${note}.`), [], note);
});

test('a name and year that is plainly a work, or behind a lead, is a typed citation after any word', () => {
  for (const [note, raw] of WORK_NOTES) assert.ok(raws(`A claim ${note}.`).includes(raw), `${note}: ${JSON.stringify(raws(`A claim ${note}.`))}`);
});

const escaped = (note: string): string => note.replace(/,? (?=(?:19|20)\d\d)/g, '\\, ');

test('a name and year after a word that takes a work, or named before one, is a typed citation', () => {
  for (const [note, raw] of [...WORK_WORD_NOTES, ...NAMED_WORK_NOTES]) {
    const rows = raws(`A claim ${note}.`).map((r) => r.replaceAll('*', ''));
    assert.ok(rows.includes(raw), `${note}: ${JSON.stringify(rows)}`);
  }
});

test('an escaped comma still clears a name that only the word before it marks', () => {
  for (const [note] of WORK_WORD_NOTES) {
    const all = escaped(note);
    assert.deepEqual(raws(`A claim ${all}.`), [], all);
  }
});

bothReadings('a name after a work word blocks, and the advice clears it', (env) => {
  const notes = [
    '[@k, the findings of Smith 2019]', '[@k, a study of Jones 2019]', '[@k, the model of Krugman 1991]',
    '[@k, building on the framework of Ostrom 1990]', '[@k, replicated for Doe 2019]', '[@k, the Roe 2019 study]',
    '[@k, comments on Rawls 1971]', '[@k, a study of Japan, 2018]',
  ];
  const v = run(notes, env);
  assert.equal(v.status, 2, v.out);
  assert.equal(rawKeys(v).length, notes.length, v.out);
  const fixed = run(notes.map((n) => n.replace(/(Smith|Jones|Krugman|Ostrom|Doe|Roe|Rawls|Japan)(,?) (?=\d)/, '$1 in ')), env);
  assert.deepEqual(rawKeys(fixed), [], fixed.out);
  assert.equal(fixed.status, 0, fixed.out);
  const commas = run(['[@k, a study of Japan\\, 2018]', '[@k, the findings of Smith\\, 2019]'], env);
  assert.deepEqual(rawKeys(commas), [], commas.out);
  assert.equal(commas.status, 0, commas.out);
});

test('a lead in an earlier clause opens nothing', () => {
  for (const note of ENDED_LEADS) assert.deepEqual(raws(`A claim ${note}.`), [], note);
});

test('an escaped comma clears a name and year that nothing marks as a work, and no other', () => {
  for (const note of ESCAPED_TOPICS) assert.deepEqual(raws(`A claim ${note}.`), [], note);
  for (const note of ESCAPED_WORKS) assert.ok(raws(`A claim ${note}.`).length > 0, note);
  // Two backslashes are a backslash and a plain comma: the grammar reads them as that.
  assert.deepEqual(raws('A claim [@k, see Smith\\\\, 2019].'), []);
});

test('a part before `of` or after the year marks a work however it is written', () => {
  for (const [note, raw] of PART_WORKS) {
    const rows = raws(`A claim ${note}.`);
    // The row holds the draft's own spelling, so only the name and year are looked for.
    assert.ok(rows.some((r) => r.startsWith(raw.slice(0, raw.indexOf(' ')))), `${note}: ${JSON.stringify(rows)}`);
  }
});

bothReadings('each such work blocks', (env) => {
  const v = run(PART_WORKS.map(([note]) => note), env);
  assert.equal(v.status, 2, v.out);
  // One claim each, and a row for each: a name and year typed twice is one token.
  for (const [note, raw] of PART_WORKS) {
    const one = run([note], env);
    assert.ok(rawKeys(one).some((k) => k.includes(raw.slice(0, raw.indexOf(' ')))), `${note}: ${one.out}`);
  }
});

bothReadings('topics pass verify', (env) => {
  const v = run([...TOPIC_NOTES, ...ENDED_LEADS, ...ESCAPED_TOPICS], env);
  assert.deepEqual(rawKeys(v), [], v.out);
  assert.equal(v.status, 0, v.out);
});

bothReadings('a work of each rule blocks, and the advice it prints clears it', (env) => {
  const notes = [
    '[@k, on Smith, 2019, ch. 2]', '[@k, on Smith 2019, Table 1]', '[@k, on Smith 2019, 2020]', '[@k, a critique of Doe 2019]',
    '[@k, fig. 2 of Roe 2019]', '[@k, see on Moe, 2019]', '[@k, see Poe\\, 2019]', '[@k, CPI 2022]', '[@k, Zed, 2001]',
  ];
  const v = run(notes, env);
  assert.equal(v.status, 2, v.out);
  const rows = reasons(v);
  assert.equal(rows.length, notes.length, JSON.stringify(rows));
  for (const [key, reason] of rows) {
    assert.match(reason, /cite the work as \[@key\]/, key);
    assert.match(reason, /a word between the name and the year/, key);
    assert.doesNotMatch(reason, /bracket/, key);
    // Only a name nothing marks as a work is told of the escape.
    assert.equal(/\\,/.test(reason), key === 'CPI 2022' || key === 'Zed, 2001', `${key}: ${reason}`);
  }
  // A word between the name and the year, in each; the escape where it is advised.
  const fixed = run(notes.map((n) => n.replace(/(Smith|Doe|Roe|Moe|Poe\\?)(,?) (?=\d)/, '$1 in ').replace('CPI ', 'CPI\\, ').replace('Zed, ', 'Zed\\, ')), env);
  assert.deepEqual(rawKeys(fixed), [], fixed.out);
  assert.equal(fixed.status, 0, fixed.out);
});

bothReadings('an abbreviation, an entity, an organisation, a named part or a lead outside the bracket hides no work', (env) => {
  const notes = [
    '[@k, see Thm. 2 of Smith 2019]', '[@k, see pp. 3&ndash;5 for Doe 2019]', '[@k, see p.&nbsp;4 for the Roe 2019]',
    '[@k; Bank of England, 2019]', '[@k; The Guardian, 2019]', '[@k, Theorem 2 of Moe 2019]', 'See [@k, on Poe 2019]',
  ];
  const v = run(notes, env);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rawKeys(v).length, notes.length, v.out);
  // The advice printed: a word between the name and the year.
  const fixed = run(notes.map((n) => n.replace(/(Smith|Doe|Roe|Moe|Poe|England|Guardian)(,?) (?=\d)/, '$1 in ')), env);
  assert.deepEqual(rawKeys(fixed), [], fixed.out);
  assert.equal(fixed.status, 0, fixed.out);
});

bothReadings('a value before `of`, a value later in the clause or a hidden mark keeps a work, and the advice clears it', (env) => {
  const notes = [
    '[@k, appendix B of Card 1995]', '[@k, on Sen 1999, especially pp. 87-110]', '[@k, on Smith 2019; p. 4]',
    '[@k, on Doe 2019 at 45]', '[@k, on Roe 2019, ^p. 4^]', '[@k, a <i>critique</i> of Moe 2019]',
    '[@k, p. 4. Department for Education, 2019]',
  ];
  const v = run(notes, env);
  assert.equal(v.status, 2, v.out);
  // Pandoc's printed text may spell a row's locator otherwise, as a second row.
  for (const name of ['Card', 'Sen', 'Smith', 'Doe', 'Roe', 'Moe', 'Education']) {
    assert.ok(rawKeys(v).some((k) => k.startsWith(name)), `${name}: ${v.out}`);
  }
  // The advice printed: a word between the name and the year.
  const fixed = run(notes.map((n) => n.replace(/(Card|Sen|Smith|Doe|Roe|Moe|Education)(,?) (?=\d)/, '$1 in ')), env);
  assert.deepEqual(rawKeys(fixed), [], fixed.out);
  assert.equal(fixed.status, 0, fixed.out);
});

bothReadings('a lead before a citation in a footnote leads the names inside it', (env) => {
  const v = verifySection(`# Introduction\n\nA claim.[^n]\n\n[^n]: See [@${KEY}, on Smith 2019].\n`, BIB, env);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rawKeys(v), ['Smith 2019'], v.out);
});

bothReadings('an escaped comma clears no work', (env) => {
  const v = run(['[@k, as cited in Smith et al.\\, 2019, p. 4]', '[see on Doe\\, 2019; @k]', '[@k, Tversky & Kahneman\\, 1974]'], env);
  assert.equal(v.status, 2, v.out);
  assert.equal(rawKeys(v).length, 3, v.out);
});

bothReadings('a bracketed name and year is told the bracket it has', (env) => {
  const v = run(['[Smith, 2019] [@k]', '(Jones, 2019) [@k]'], env);
  assert.equal(v.status, 2, v.out);
  const rows = new Map(reasons(v));
  assert.match(rows.get('[Smith, 2019]') ?? '', /write its bracket as \\\[/, JSON.stringify([...rows]));
  assert.match(rows.get('(Jones, 2019)') ?? '', /write its bracket as \\\(/, JSON.stringify([...rows]));
  const fixed = run(['\\[Smith, 2019] [@k]', '\\(Jones, 2019) [@k]'], env);
  assert.deepEqual(rawKeys(fixed), [], fixed.out);
});

test('a bracketed number that is part of a chemistry name is no citation marker', () => {
  for (const s of CHEMISTRY_NAMES) assert.deepEqual(raws(s), [], s);
  assert.equal(citationIn('The [3,3]-Sigmatropic Rearrangement'), null);
});

test('a citation marker counts before a space, punctuation, a lone dash, an unspaced script and a function word', () => {
  for (const [s, markers] of MARKERS) assert.deepEqual(raws(s), [...markers], s);
});

bothReadings('chemistry names pass verify and a marker glued to a word blocks', (env) => {
  const ok = verifySection(`# Introduction\n\n${CHEMISTRY_NAMES.join(' ')} A claim [@${KEY}].\n`, BIB, env);
  assert.deepEqual(rawKeys(ok), [], ok.out);
  assert.equal(ok.status, 0, ok.out);
  const bad = verifySection(`# Introduction\n\nShown before[1]and after [@${KEY}].\n`, BIB, env);
  assert.deepEqual(rawKeys(bad), ['[1]'], bad.out);
});

test('a pasted marker adds a row and takes none from the reference list around it', () => {
  const md = '## Sources\n\n1. Müller, J. (in press). A title. MIT Press. Then [1]Smith 2019.\n';
  assert.deepEqual(findRawCitations(md).map((r) => r.kind), ['reference', 'reference'], JSON.stringify(raws(md)));
  assert.deepEqual(raws('## Notes\n\n1. See [1]Smith 2019.\n'), ['[1]']);
});

test('an outline title that holds a pasted entry reads as a citation, and the escape clears it', () => {
  assert.match(citationIn('Results [1]Smith 2019') ?? '', /write its bracket as `\\\[`/);
  assert.equal(citationIn('Results \\[1]Smith 2019'), null);
});

test('a section title that reads as a citation is told how to write it, and the advice clears it', () => {
  for (const [title, escaped, escape] of CITING_TITLES) {
    const why = citationIn(title);
    assert.ok(why?.includes(`write its bracket as \`${escape}\``), `${title}: ${why}`);
    assert.equal(citationIn(escaped), null, escaped);
  }
  // No escape is advised where one would not clear the title.
  assert.doesNotMatch(citationIn('The work of [@smith]') ?? '', /bracket as/);
  assert.doesNotMatch(citationIn('See doi:10.1234/abc here') ?? '', /bracket as/);
});

function titledPaper(title: string): string {
  const root = projectWith('pensmith-typed-title-');
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'intro', title }]));
  return root;
}

test('an outline that cannot be used says so for a section, naming the title and its problem', () => {
  const root = titledPaper('The Paris Commune (1871)');
  const r = sectionSlugOrWhy(root, 1);
  assert.equal(r.slug, null);
  assert.ok(r.slug === null && /the outline cannot be used: .*"The Paris Commune \(1871\)".*write its bracket as `\\\(`/.test(r.why), JSON.stringify(r));
  assert.doesNotMatch((r as { why: string }).why, /is not in the outline/);
  assert.equal(resolveSectionSlug(root, 1), null);
  // --slug still names the folder where the outline cannot be used.
  assert.equal(resolveSectionSlug(root, 1, 'mine'), 'mine');
  const ok = titledPaper('The Paris Commune \\(1871)');
  assert.equal(resolveSectionSlug(ok, 1), 'intro');
});

test('outline, verify, write and plan on an unusable outline name the title, and the escaped title is accepted', () => {
  const root = titledPaper('The Paris Commune (1871)');
  const outline = runCli(['outline'], root);
  assert.match(outline.stdout + outline.stderr, /write its bracket as `\\\(`/);
  for (const args of [['verify', '1'], ['write', '1'], ['plan', '1'], ['plan', '1', '--revise'], ['verify', '1', '--dry-run'], ['write', '1', '--dry-run'], ['plan', '1', '--dry-run'], ['plan', '1', '--revise', '--dry-run']]) {
    const r = runCli(args, root);
    const out = r.stdout + r.stderr;
    assert.match(out, /the outline cannot be used: .*The Paris Commune \(1871\)/, `${args.join(' ')}: ${out}`);
    assert.doesNotMatch(out, /is not in the outline/, args.join(' '));
    assert.equal(r.status, args.includes('--dry-run') ? 0 : 2, `${args.join(' ')}: ${out}`);
  }
  const ok = titledPaper('The Paris Commune \\(1871)');
  const v = runCli(['verify', '1'], ok);
  assert.doesNotMatch(v.stdout + v.stderr, /outline cannot be used|not in the outline/);
});

bothReadings('a title written with an escaped bracket exports as the bracket', (env) => {
  return exportedTitle(env);
});

async function exportedTitle(env: Record<string, string>): Promise<void> {
  const root = await compiledPaper({
    title: 'Cities after \\(1871)',
    bib: '',
    sections: [{ slug: 'intro', title: 'The Paris Commune \\(1871)', draft: 'The commune held the city for two months.' }],
  });
  const r = runCli(['done', '--yolo', '--raw', '--format', 'latex'], root, env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const dir = join(root, '.paper', 'export');
  const tex = readFileSync(join(dir, readdirSync(dir).find((f) => f.endsWith('.tex'))!), 'utf8');
  assert.match(tex, /The Paris Commune \(1871\)/);
  assert.match(tex, /Cities after \(1871\)/);
  assert.doesNotMatch(tex, /textbackslash/);
}

/** The 200 KB notes that grew fastest: each is read in under a second. */
const LONG_NOTES: ReadonlyArray<readonly [string, (n: number) => string]> = [
  ['leads, a stop, then works', (n) => `${'see '.repeat(n / 8)}; ${'on Smith 2019 '.repeat(n / 28)}`],
  ['leads, then clause after clause', (n) => `${'see '.repeat(n / 8)}${'; on Smith 2019 '.repeat(n / 32)}`],
  ['lead and topic, repeated', (n) => 'see on Smith 2019 '.repeat(n / 18)],
  ['work noun, repeated', (n) => 'a critique of Doe 2019 '.repeat(n / 23)],
  ['topics, repeated', (n) => 'on Smith 2019 '.repeat(n / 14)],
  ['topics joined by and', (n) => 'on Smith 2019 and Jones 2020 and '.repeat(n / 33)],
  ['escaped works', (n) => 'WHO\\, 2021 and '.repeat(n / 15)],
  ['one page list', (n) => `p. ${'3, '.repeat(n / 3)}of Doe 2019`],
  ['one run of spaces', (n) => `on${' '.repeat(n)}Smith 2019`],
  ['a list of names with no year', (n) => `${'Smith, '.repeat(n / 7)}x`],
  ['names joined by and', (n) => `${'Smith and '.repeat(n / 10)}x`],
  ['sentences', (n) => 'See it. On Smith 2019 '.repeat(n / 22)],
  ['bracketed numbers in names', (n) => '[3,3]-shift '.repeat(n / 12)],
  ['organisations, repeated', (n) => 'Bank of England 2019 '.repeat(n / 21)],
  ['a work carried on by and of', (n) => `a critique of Doe 2019${' and of Doe 2019'.repeat(n / 16)}`],
  ['character references', (n) => 'see&nbsp;on&nbsp;Smith&nbsp;2019&amp;'.repeat(n / 36)],
  ['stops before numbers', (n) => `see ${'Thm. 2 on Smith 2019 '.repeat(n / 21)}`],
  ['one part list', (n) => `Theorem ${'3.1(a), '.repeat(n / 8)}of Doe 2019`],
  ['one run of closers', (n) => `see.${')'.repeat(n)} Smith 2019`],
  ['parts in brackets', (n) => `Eq. (3) ${'to (4) '.repeat(n / 7)}of Doe 2019`],
  ['parts in brackets, repeated', (n) => 'p. 3 (p. 4) of Doe 2019 '.repeat(n / 24)],
  ['dashes and emphasis', (n) => 'on Smith 2019, *p. 3--5* '.repeat(n / 25)],
  ['one run of marks', (n) => `on ${'*'.repeat(n)}Smith 2019`],
  ['capitalised parts after years', (n) => 'on Smith 2019, Theorem II '.repeat(n / 26)],
  ['markers before names', (n) => '[1]Jane Smith Ann Lee Bo Cy Di\n'.repeat(n / 31)],
  ['topics and dashes', (n) => 'on Smith 2019 – '.repeat(n / 16)],
  ['topics, then a value', (n) => `${'on Smith 2019 '.repeat(n / 14)}p. 4`],
  ['topics, then numbers', (n) => `${'on Smith 2019 '.repeat(n / 28)}${'x 4 '.repeat(n / 8)}`],
  ['semicolons before parts', (n) => `on Smith 2019${'; p. 4'.repeat(n / 6)}`],
  ['semicolons before spaces', (n) => `on Smith 2019;${' '.repeat(n)}x`],
  ['marks and tags', (n) => 'on Smith 2019 <i>x</i> ^y^ '.repeat(n / 27)],
  ['unclosed tags', (n) => `on Smith 2019 ${'<a '.repeat(n / 3)}`],
  ['a tag with a run of spaces', (n) => `on Smith 2019 <a${' '.repeat(n)}`],
  ['values before of', (n) => `${'1, '.repeat(60)}of Doe 2019 `.repeat(n / 192)],
];

test('a long note is read in time that grows with its length, not its square', () => {
  findRawCitations('warm [@k, on Smith 2019].');
  // The process's own CPU time: a busy machine makes a read wait, and waiting is not counted.
  const timed = (md: string): number => {
    const start = process.cpuUsage();
    findRawCitations(md);
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1000;
  };
  for (const [name, note] of LONG_NOTES) {
    const read = (n: number): number => timed(`A claim [@k, ${note(n)}].`);
    // A read under a second needs no comparison; the fastest of three.
    let large = read(200_000);
    for (let again = 0; again < 2 && large >= 1000; again += 1) large = Math.min(large, read(200_000));
    if (large < 1000) continue;
    // Eight times the text: a reading that grows with its square takes 64 times as long.
    const small = Math.min(read(25_000), read(25_000), read(25_000));
    assert.ok(large < small * 24, `${name}: ${Math.round(small)} ms of CPU, then ${Math.round(large)} ms`);
  }
});

test('a list of more names than are read at once is still a typed citation', () => {
  const names = 'Ada, Bea, Cal, Dee, Eve, Fay, Gil, Hal, '.repeat(10);
  for (const md of [`A claim [@k, ${names}Ivy, 2019].`, `As ${names}Ivy (2019) says.`]) {
    assert.ok(findRawCitations(md).some((r) => r.raw.includes('Ivy') && r.raw.includes('2019')), md);
  }
});

test('a volume and its pages in an entry are still read where the reader skips ahead to them', () => {
  assert.deepEqual(raws('Ghost. "A Title." Journal, vol. 3, pp. 1-10, 2021.'), ['vol. 3, pp. 1-10']);
});
