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
import { findCitations, findQuotes, findRawCitations } from '../bin/lib/citation-grammar.js';
import { compareReadings, readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { FAITHFUL_SENTENCE as FAITHFUL, INVENTED_SENTENCE as INVENTED, JSLIS_BIB, VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';
import { compiledPaper, inBothReadings, needsTool, nothingExported, refusedDone } from './lib/export-fixture.js';
import { cpuMs } from './lib/cpu-ms.js';
import { mapPool } from './lib/map-pool.js';

// `limit`: a quotation left unread because no sign decides. `cost`: ordinary
// prose read as a quotation all the same, because it is shaped as one.
interface Row { form: string; want: 'read' | 'pass' | 'limit' | 'cost'; text: string; words?: string }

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

test('a row shaped like a quotation is read as one', () => {
  assert.deepEqual(rows('cost').filter((r) => findQuotes(amid(r.text)).length === 0).map((r) => r.text), []);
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
  // A single mark closed by a double one, or the other way: a nested
  // quotation's closing mark taken for the outer one.
  ['“', '’'], ['‘', '”'], ["'", '”'], ['‚', '”'], ['„', '’'], ['“', "'"],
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

// Characters that only a second reading closes with, set stray after a stop or
// a closing mark. They close nothing there, so each quotation and the work it
// is credited with are what they are with a character no reader knows (`¤`) in
// their place.
const STRAY = ['＂', '〞', '〟', '&#x301E;', '&#xFF02;'];
const credited = (md: string): string[] =>
  findQuotes(md).map((q) => JSON.stringify([q.text.replaceAll(/[＂〞〟¤]/gu, ''), q.citation?.items[0]?.key, q.rival?.items[0]?.key]));

test('a stray closing mark after a stop takes no quotation’s credit', () => {
  for (const stray of STRAY) {
    for (const md of [
      `Its authors wrote “visible islands of every size”.${stray} @islands said so.`,
      `«n»?${stray} @islands`,
      `@islands?${stray} "s"`,
      `@a argued that “visible islands of every size”.${stray} Others agree [@islands].`,
    ]) {
      assert.deepEqual(credited(md), credited(md.replace(stray, '¤')), md);
    }
  }
});

test('stray closing marks in random paragraphs change no quotation’s words or credit', () => {
  const parts = ['“', '”', '"', '‘', '’', '«', '»', 'the model', ' wins', ' every', ' benchmark', ' ', ' ', '. ', '? ', ', ', '; ', ' [@a]', ' @b ', ' [-@c]', '\n', '(p. 4)'];
  let seed = 7;
  const pick = <T>(list: readonly T[]): T => {
    seed = (seed * 48_271) % 2_147_483_647;
    return list[seed % list.length]!;
  };
  for (let n = 0; n < 4_000; n += 1) {
    const plain = Array.from({ length: 6 + (n % 30) }, () => pick(parts)).join('');
    // One stray mark after each stop that a space follows.
    const strayed = plain.replaceAll(/[.?]”?(?= )/gu, (m) => `${m}${pick(STRAY.slice(0, 3))}`);
    const found = credited(strayed);
    assert.deepEqual(credited(strayed.replaceAll(/[＂〞〟]/gu, '¤')).filter((q) => !found.includes(q)), [], JSON.stringify(strayed));
  }
});

bothReadings('a stray closing mark after a stop leaves the quotation checked against its work', (env) => {
  const v = verifySection(`# Introduction\n\nIts authors wrote “${INVENTED}”.＂ @${KEY} said so.\n`, BIB, env);
  assert.equal(v.status, 2, v.out);
  assert.match(v.out, /NOT_FOUND/);
});

bothReadings('verify passes ordinary prose with a leading apostrophe and a later one that ends a word', (env) => {
  const prose = rows('pass').filter((r) => r.form.startsWith('right single, ')).map((r) => r.text);
  const v = verifySection(`# Introduction\n\nIslands exist [@${KEY}].\n\n${prose.map((t) => t.replace(/\.$/, ` [@${KEY}].`)).join('\n\n')}\n`, BIB, env);
  assert.equal(v.status, 0, v.out);
});

bothReadings('verify passes two words each set off in right single marks', (env) => {
  const prose = rows('pass').filter((r) => r.form === 'right single, two scare-quoted words').map((r) => r.text);
  const v = verifySection(`# Introduction\n\nIslands exist [@${KEY}].\n\n${prose.join('\n\n')}\n`, BIB, env);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(v.record.quotes, [], v.out);
});

// A marker inside a quotation is the source's own only while the quotation is
// checked against a source. These marks were read by nothing before, so in a
// quotation that nothing checks the marker still has to be reported.
bothReadings('a numbered marker in an unchecked quotation in these marks is a citation typed as text', (env) => {
  const unchecked = MARKS.flatMap(([open, close], k) => [
    `It is known that ${open}deep nets generalize well [${2 * k + 2}] and scale${close} in practice.`,
    `It is known that ${open}see [${2 * k + 3}]${close} [@${KEY}] holds.`,
  ]);
  const v = verifySection(`# Introduction\n\nIslands exist [@${KEY}].\n\n${unchecked.join('\n\n')}\n`, BIB, env);
  const found = v.record.citations.filter((c) => c.verdict === 'RAW_CITATION').map((c) => c.citekey);
  assert.deepEqual(unchecked.map((_, k) => `[${k + 2}]`).filter((n) => !found.includes(n)), [], v.out);
  assert.equal(v.status, 2, v.out);
});

test('a numbered marker in a checked quotation in these marks is the source’s own', () => {
  for (const [open, close] of MARKS) {
    const md = `They wrote ${open}deep nets generalize well [2] in practice${close} [@k].\n`;
    assert.deepEqual(findRawCitations(md, findCitations(md), { style: 'ieee' }).map((r) => r.raw), [], md);
  }
});

bothReadings('verify with Pandoc blocks words between double primes and halfwidth corner brackets', (env) => {
  for (const [open, close] of [['″', '″'], ['｢', '｣']] as const) {
    const md = `# Introduction\n\nIts authors concluded that ${open}${INVENTED}${close} [@${KEY}, p. 2].\n`;
    const v = verifySection(md, BIB, env);
    assert.equal(v.status, env.PATH === undefined ? 2 : 0, v.out);
  }
});

bothReadings('a numbered marker inside a quotation is left to the work it cites, though that work has no readable text', (env) => {
  const found = [['“', '”'], ['”', '”'], ['’', '’']].map(([open, close]) => {
    const v = verifySection(`# Introduction\n\nIt is known that ${open}deep nets generalize well [7] and scale linearly in practice${close} [@jslis].\n`, JSLIS_BIB, env);
    return [v.status, v.record.quotes.map((q) => q.verdict), v.record.citations.filter((c) => c.verdict === 'RAW_CITATION').map((c) => c.citekey)];
  });
  assert.deepEqual(found, found.map(() => [0, ['PDF_UNAVAILABLE'], []]));
});

test('with Pandoc, an apostrophe pairs with the lone double mark of a quotation that runs over paragraphs', needsTool('pandoc'), async () => {
  const blockedIn = async (text: string): Promise<number> => {
    const md = amid(text);
    return compareReadings(md, await readWithPandoc(md)).rows.length;
  };
  for (const [typed, whole] of [
    ['’Twould be wrong to stop here,” she went on.', '“’Twould be wrong to stop here,” she went on.'],
    ['“It was the workers’. It was not ours.', '“It was the workers’. It was not ours.”'],
  ] as const) {
    assert.equal(await blockedIn(typed), 1, typed);
    assert.equal(await blockedIn(whole), 0, whole);
  }
});
