// tests/quote-mark-styles.test.ts — a quotation in the marks other languages
// and keyboards use is checked like any other, and ordinary prose that holds
// the same characters is not read as one.
//
// Swedish and Finnish open and close with one mark (”…”, ’…’, »…»), and
// “…“, ‟…”, 〝…〞 and ＂…＂ are typed too. The grammar read none of them and
// Pandoc makes no quotation of them, so an invented quotation in them was
// exported. Most of these characters also close a quotation or stand for an
// apostrophe or an inch, so each is read only tight against the words it
// holds, and what no sign decides is left unread and listed here as a limit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findQuotes, findRawCitations } from '../bin/lib/citation-grammar.js';
import { compareReadings, readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { FAITHFUL_SENTENCE as FAITHFUL, INVENTED_SENTENCE as INVENTED, VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';
import { compiledPaper, inBothReadings, needsTool, nothingExported, refusedDone } from './lib/export-fixture.js';
import { cpuMs } from './lib/cpu-ms.js';
import { mapPool } from './lib/map-pool.js';

interface Row { form: string; want: 'read' | 'pass' | 'limit'; text: string; words?: string }

const ROWS = JSON.parse(readFileSync(new URL('./fixtures/quote-mark-forms.json', import.meta.url), 'utf8')) as Row[];
const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);
const rows = (want: Row['want']): Row[] => ROWS.filter((r) => r.want === want);
/** A row among ordinary sentences that cite a work, so that a quotation misread in it would be attributed and checked. */
const amid = (text: string): string =>
  `Earlier work set the question out [@${KEY}]. ${text} The later sections return to it [@${KEY}, p. 3]. We leave that aside here.\n`;

const MARKS: ReadonlyArray<readonly [string, string]> = [
  ['”', '”'], ['»', '»'], ['’', '’'], ['“', '“'], ['‟', '”'], ['〝', '〞'], ['〝', '〟'], ['＂', '＂'],
];

test('the corpus holds at least 200 rows of ordinary prose, half of them on the single mark and the inch mark', () => {
  const ordinary = rows('pass');
  assert.ok(ordinary.length >= 200, String(ordinary.length));
  assert.ok(ordinary.filter((r) => /’|\d[”″]/u.test(r.text)).length >= 100);
});

test('every typed form is read with its words and the work cited after it', () => {
  const wrong = rows('read').filter((r) => {
    const found = findQuotes(amid(r.text)).filter((q) => q.text === r.words);
    return found.length !== 1 || found[0]!.citation?.items[0]?.key !== KEY;
  });
  assert.deepEqual(wrong.map((r) => `${r.form}: ${r.text}`), []);
});

test('no ordinary row, and no row left unread, is read as a quotation', () => {
  const wrong = [...rows('pass'), ...rows('limit')].flatMap((r) => findQuotes(amid(r.text)).map((q) => `${r.form}: ${q.text}`));
  assert.deepEqual(wrong, []);
});

test('Pandoc’s reading blocks no row of the corpus', needsTool('pandoc'), async () => {
  const blocked: string[] = [];
  await mapPool(ROWS, 8, async (r) => {
    const md = amid(r.text);
    for (const row of compareReadings(md, await readWithPandoc(md)).rows) blocked.push(`${r.form}: ${r.text} -> ${row.citekey}`);
  });
  assert.deepEqual(blocked, []);
});

test('a mark opens and closes over a line break, and never over a blank line', () => {
  for (const [open, close] of MARKS) {
    const inside = `He wrote ${open}the model wins on\nevery benchmark${close} [@k].\n`;
    assert.deepEqual(findQuotes(inside).map((q) => q.text), ['the model wins on every benchmark'], open);
    const across = `He wrote ${open}the model wins on\n\nevery benchmark${close} [@k].\n`;
    assert.deepEqual(findQuotes(across).map((q) => q.text), [], open);
  }
});

test('a quotation keeps its words when another language’s marks stand inside it', () => {
  const cases: ReadonlyArray<readonly [string, string]> = [
    ['”He said “yes” twice to the whole room” [@k].', 'He said “yes” twice to the whole room'],
    ['»Er rief ›nein‹ und ging« [@k].', 'Er rief ›nein‹ und ging'],
    ['‘The ”only” way out of it all’ [@k].', 'The ”only” way out of it all'],
    ['“Ils disent «jamais de la vie» ici” [@k].', 'Ils disent «jamais de la vie» ici'],
  ];
  for (const [md, words] of cases) assert.equal(findQuotes(md)[0]!.text, words, md);
});

const sentence = ([open, close]: readonly [string, string], words: string): string =>
  `Its authors concluded that ${open}${words}${close} [@${KEY}, p. 2].`;
const bothReadings = inBothReadings(needsTool('pandoc'));

bothReadings('verify checks a quotation in these marks against its source: an invented one is NOT_FOUND, a faithful one OK', (env) => {
  const paragraphs = MARKS.flatMap((form) => [sentence(form, INVENTED), sentence(form, FAITHFUL)]);
  const v = verifySection(`# Introduction\n\n${paragraphs.join('\n\n')}\n`, BIB, env);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), MARKS.flatMap(() => ['NOT_FOUND', 'OK']), v.out);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${KEY}:OK`], v.out);
});

bothReadings('a name and a page right after any closing mark is a citation typed as text', (env) => {
  const closed: ReadonlyArray<readonly [string, string]> = [
    ...MARKS, ['“', '&#8221;'], ['‹', '›'], ['›', '‹'], ['»', '«'], ['„', '“'], ['‚', '‘'], ['「', '」'], ['『', '』'], ['«', '&#187;'],
  ];
  const paragraphs = closed.map(([open, close], k) => `Claim ${k}: ${open}${FAITHFUL}${close} (Smith ${40 + k}).`);
  const v = verifySection(`# Introduction\n\nIslands exist [@${KEY}].\n\n${paragraphs.join('\n\n')}\n`, BIB, env);
  const found = v.record.citations.filter((c) => c.verdict === 'RAW_CITATION').map((c) => c.citekey);
  assert.deepEqual(closed.filter((_, k) => !found.some((f) => f.includes(`Smith ${40 + k}`))), [], v.out);
  assert.equal(v.status, 2, v.out);
});

test('a name and a number after a guillemet that closes nothing is ordinary text', () => {
  for (const text of ['Press » (Room 12) to go on.', 'The path is Home › (Level 3) here.', 'Il a écrit « (Louis 14) sans plus.']) {
    assert.deepEqual(findRawCitations(text).map((r) => r.raw), [], text);
  }
});

test('done refuses to export invented words in these marks', async () => {
  const root = await compiledPaper({
    title: 'Visible Islands',
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: `${sentence(['”', '”'], INVENTED)}\n`, sources: [KEY] }],
  });
  assert.match(refusedDone(root, 'docx'), /NOT_FOUND/);
  nothingExported(root);
});

// Marks no pair of the grammar's holds: mismatched ones, which a reader of
// the page still takes for a quotation.
const MISMATCHED: ReadonlyArray<readonly [string, string]> = [
  ['”', '“'], ['“', '«'], ['»', '”'], ['‟', '‟'], ['〝', '＂'], ['＂', '”'], ['”', '"'], ['❝', '❞'], ['‚', '‛'], ['’', '‘'], ['‛', '’'],
];

test('with Pandoc, words between marks the grammar pairs no quotation in are blocked, and the reason says which marks to type', needsTool('pandoc'), async () => {
  for (const [open, close] of MISMATCHED) {
    const md = amid(`Its authors say ${open}${INVENTED}${close} [@${KEY}].`);
    const covered = findQuotes(md).some((q) => q.text.startsWith(INVENTED.slice(0, 40)));
    const [row, ...rest] = compareReadings(md, await readWithPandoc(md)).rows;
    if (covered) continue;
    assert.equal(rest.length, 0, `${open}${close}`);
    assert.equal(row?.verdict, 'UNPARSEABLE', `${open}${close}`);
    assert.match(row!.reason, /“…” or "…"|in double quotes/u, `${open}${close}`);
    // Typing the marks it names gets the quotation checked and the row gone.
    const fixed = amid(`Its authors say “${INVENTED}” [@${KEY}].`);
    assert.deepEqual(compareReadings(fixed, await readWithPandoc(fixed)).rows, [], `${open}${close}`);
    assert.ok(findQuotes(fixed).some((q) => q.text === INVENTED), `${open}${close}`);
  }
});

test('verify with Pandoc refuses a section whose quotation only Pandoc’s printed text shows', needsTool('pandoc'), () => {
  const v = verifySection(`# Introduction\n\n${sentence(['❝', '❞'], INVENTED)}\n`, BIB);
  assert.equal(v.status, 2, v.out);
  assert.match(v.out, /UNPARSEABLE/);
});

test('reading a long run of any one mark takes time in step with the text', () => {
  const marks = ['”', '“', '’', '»', '«', '‟', '〝', '〞', '＂', '‘', '&rdquo;'];
  const lone = marks.flatMap((m) => [m, `${m}a `, ` ${m}a`, `a${m} `]).concat('Aa’');
  for (const unit of lone) {
    const text = (kb: number): string => unit.repeat(Math.ceil((kb * 1000) / unit.length));
    const small = cpuMs(() => findQuotes(text(20)));
    const large = cpuMs(() => findQuotes(text(160)));
    assert.ok(large < Math.max(20 * small, 1_500), `${JSON.stringify(unit)}: ${small} ms for 20 KB, ${large} ms for 160 KB`);
  }
  // A paragraph of nothing but short quotations is slow in any marks, since
  // each is credited by reading its sentence. These cost what “…” costs.
  const full = (open: string, close: string): string => ` ${open}a b${close}`.repeat(5_000);
  const curly = cpuMs(() => findQuotes(full('“', '”')));
  for (const [open, close] of MARKS) {
    const ms = cpuMs(() => findQuotes(full(open, close)));
    assert.ok(ms < Math.max(3 * curly, 1_500), `${open}: ${ms} ms, “…” ${curly} ms`);
  }
});
