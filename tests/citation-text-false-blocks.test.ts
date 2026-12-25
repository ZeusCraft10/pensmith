// tests/citation-text-false-blocks.test.ts — text that only looks like a
// citation is not one: an example list's label (`(@good) ...`, `as (@good)
// shows`) and the body of a fence Pandoc reads as a code span (```` ```{r} ````).
//
// Each is left out of what is checked only where it is certain. Pandoc reads
// a marker or a chunk as something else where a tag, a comment, a fence or a
// table above it may still be open, and a key it cites there is a citation
// that verify must report: most of these drafts hold one. Each is read by the
// grammar alone and by the real `pensmith verify`, without Pandoc, where the
// grammar is the only reader, and with it. The parity with Pandoc's own
// reading of the same drafts is in citation-grammar-pandoc-parity.test.ts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { citedKeys, findCitations, findRawCitations } from '../bin/lib/citation-grammar.js';
import { needsTool, pandocLegs } from './lib/export-fixture.js';
import { mapPool } from './lib/map-pool.js';
import { citationRow, citationVerdicts, rawKeys, verificationMd, verifySection, verifySectionAsync, VISIBLE_ISLANDS_BIB } from './lib/verify-cli.js';
import {
  ADDRESSES_AFTER_A_CARET, CLOSED_ATTRIBUTE_FENCES, EXAMPLE_LISTS, EXAMPLE_LISTS_READ_AS_CITATIONS, FAILED_FENCES, FAILED_FENCES_OF_TEXT, FAILED_FENCES_READ_AS_TEXT, KEYS_AFTER_A_NOTE, KEYS_CUT_SHORT,
  KEYS_THAT_ONLY_LOOK_DEFINED, MARKERS_UNDER_A_QUOTE_LINE, TYPED_AFTER_A_NOTE, UNCLOSED_ATTRIBUTE_FENCES, type Form,
} from './lib/citation-text-forms.js';

const BIB = VISIBLE_ISLANDS_BIB('islands');
const LEGS = pandocLegs(needsTool('pandoc'));
const keysOf = (md: string): string[] => citedKeys(findCitations(md));
const rawsOf = (md: string): string[] => findRawCitations(md).map((r) => r.raw);
const section = (md: string): string => `# Introduction\n\n${md}`;

/** `check` run on `verify`'s answer for the section each of `forms` makes, a few at a time. */
async function verifyEach(forms: readonly Form[], env: Record<string, string>, check: (v: Awaited<ReturnType<typeof verifySectionAsync>>, name: string) => void): Promise<void> {
  await mapPool(forms, 4, async ([name, draft]) => check(await verifySectionAsync(section(draft), BIB, env), name));
}

test('an example list and the references to its label are no citation where a list surely starts', () => {
  for (const [name, draft] of EXAMPLE_LISTS) assert.deepEqual(keysOf(draft), ['islands'], name);
});

test('an example list in a list item, a quote or a note, or one that something above may hold, is read as citations', () => {
  for (const [name, draft] of EXAMPLE_LISTS_READ_AS_CITATIONS) assert.deepEqual(keysOf(draft).filter((k) => k !== 'islands').at(-1), 'g', name);
});

test('a key Pandoc cites is read wherever an example list only seems to define its label', () => {
  for (const [name, draft] of KEYS_THAT_ONLY_LOOK_DEFINED) assert.ok(keysOf(draft).some((k) => /^g(?:_|:h)?$/.test(k)), `${name}: ${keysOf(draft).join()}`);
  for (const [name, draft, , typed] of KEYS_CUT_SHORT) assert.ok(keysOf(draft).includes(typed), name);
});

test('a bracketed citation of a label a list defines stays a citation, and so does a key no list defines', () => {
  assert.deepEqual(keysOf('(@g) The cat sat.\n\nSee [@g], [@h; @g] and (@ghost).\n'), ['g', 'h', 'ghost']);
  // A label is the whole word: a longer key is another.
  assert.deepEqual(keysOf('(@g) The cat sat.\n\nSee @g2, @g:1, @{g} and @G.\n'), ['g2', 'g:1', 'g', 'G']);
});

/** A defined label typed inside square brackets that hold another key, with that key. */
const LABELS_IN_BRACKETS: ReadonlyArray<readonly [string, string]> = [
  ['[see (@c1) and @islands]', 'islands'],
  ['[(@c1) see @islands]', 'islands'],
  ['[(@c1), @islands]', 'islands'],
  ['[see (@c1) and @ghost]', 'ghost'],
];
const labelled = (typed: string): string => `(@c1) The bound is linear.\n\n${typed}.\n`;

test('a label typed inside square brackets that hold another key is read as a citation', () => {
  for (const [typed, other] of LABELS_IN_BRACKETS) assert.deepEqual(keysOf(labelled(typed)).sort(), ['c1', other].sort(), typed);
  // Outside the bracket it is the list's label again.
  assert.deepEqual(keysOf(labelled('As (@c1) shows [@islands]')), ['islands']);
});

test('the body of a chunk Pandoc reads as a code span holds no citation', () => {
  for (const [name, draft] of FAILED_FENCES) {
    assert.deepEqual(keysOf(draft), ['islands'], name);
    assert.deepEqual(rawsOf(draft), [], name);
  }
});

test('the body of a fence that is no code, or may be none, is read as text', () => {
  for (const [name, draft] of [...FAILED_FENCES_OF_TEXT, ...FAILED_FENCES_READ_AS_TEXT]) assert.ok(keysOf(draft).includes('ghost'), name);
});

test('a numeric marker after a line that only looks like a block quote is a citation typed as text', () => {
  for (const [name, draft] of MARKERS_UNDER_A_QUOTE_LINE) assert.deepEqual(rawsOf(draft), ['[7]'], name);
  // One in a block quote is the quoted work's own.
  for (const draft of ['> quoted [7] text\n', 'Text\n\n> quoted\nThen [7] holds.\n', '# Heading\n> quoted [7]\n', '- > quoted [7]\n', '~~~ {=html}\n\n> quoted [7]\n~~~\n']) {
    assert.deepEqual(rawsOf(`See [@islands].\n\n${draft}`), [], draft);
  }
});

test('the body of a fence is code only where Pandoc closes its attributes', () => {
  for (const [name, draft] of UNCLOSED_ATTRIBUTE_FENCES) assert.deepEqual(keysOf(draft), ['islands', 'ghost'], name);
  for (const [name, draft] of CLOSED_ATTRIBUTE_FENCES) assert.deepEqual(keysOf(draft), ['islands'], name);
});

const typedAfter = (typed: string): string => `Text [@islands].\n\nMany.${typed}\n`;

test('parentheses after a note are read as text, and after a link as its address', () => {
  for (const [name, draft] of KEYS_AFTER_A_NOTE) assert.deepEqual(keysOf(draft), ['islands', 'ghost'], name);
  for (const [name, draft] of ADDRESSES_AFTER_A_CARET) {
    assert.deepEqual(keysOf(draft), ['islands'], name);
    assert.deepEqual(rawsOf(draft), [], name);
  }
  for (const [typed, row] of TYPED_AFTER_A_NOTE) assert.deepEqual(rawsOf(typedAfter(typed)), [row], typed);
});

for (const [leg, env, tool] of LEGS) {
  test(`verify ${leg}: a section with example lists and code chunks passes`, tool, async () => {
    const forms = [...EXAMPLE_LISTS, ...FAILED_FENCES, ...CLOSED_ATTRIBUTE_FENCES, ...ADDRESSES_AFTER_A_CARET];
    await verifyEach(forms, env(), (v, name) => {
      assert.equal(v.status, 0, `${name}: ${v.out}`);
      assert.deepEqual(citationVerdicts(v.record), { islands: 'OK' }, name);
    });
  });

  test(`verify ${leg}: a label inside brackets that hold another key has its own row`, tool, async () => {
    const forms = LABELS_IN_BRACKETS.map(([typed]): Form => [typed, labelled(typed)]);
    await verifyEach(forms, env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.equal(citationRow(v.record, 'c1').verdict, 'FABRICATED', name);
    });
  });

  test(`verify ${leg}: a label a list only seems to define is a citation with no entry`, tool, async () => {
    await verifyEach(KEYS_THAT_ONLY_LOOK_DEFINED, env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.ok(v.record.citations.some((c) => /^g(?:_|:h)?$/.test(c.citekey) && c.verdict === 'FABRICATED'), `${name}: ${JSON.stringify(citationVerdicts(v.record))}`);
    });
    await verifyEach(KEYS_CUT_SHORT.map(([name, draft]): Form => [name, draft]), env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.ok(v.record.citations.some((c) => /^ex1?$/.test(c.citekey) && c.verdict === 'FABRICATED'), name);
    });
  });

  test(`verify ${leg}: a key below a blank line in a fence whose attributes never close has no entry`, tool, async () => {
    await verifyEach(UNCLOSED_ATTRIBUTE_FENCES, env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.equal(citationRow(v.record, 'ghost').verdict, 'FABRICATED', name);
    });
  });

  test(`verify ${leg}: a key or a typed citation in parentheses after a note has its own row`, tool, async () => {
    await verifyEach(KEYS_AFTER_A_NOTE, env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.equal(citationRow(v.record, 'ghost').verdict, 'FABRICATED', name);
    });
    await verifyEach(TYPED_AFTER_A_NOTE.map(([typed]): Form => [typed, typedAfter(typed)]), env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.deepEqual(rawKeys(v), [TYPED_AFTER_A_NOTE.find(([typed]) => typed === name)![1]], name);
    });
  });

  test(`verify ${leg}: a fence that is no code hides no key, and a line that is no block quote no numeric marker`, tool, async () => {
    await verifyEach(FAILED_FENCES_OF_TEXT, env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.equal(citationRow(v.record, 'ghost').verdict, 'FABRICATED', name);
    });
    await verifyEach(MARKERS_UNDER_A_QUOTE_LINE, env(), (v, name) => {
      assert.equal(v.status, 2, `${name}: ${v.out}`);
      assert.deepEqual(rawKeys(v), ['[7]'], name);
    });
  });

  test(`verify ${leg}: the reason of a marker read as a citation says where an example list is read, and that advice clears it`, tool, () => {
    const nested = verifySection(section('- An item [@islands].\n\n  (@good) The cat sat.\n'), BIB, env());
    assert.equal(nested.status, 2, nested.out);
    const row = citationRow(nested.record, 'good');
    assert.equal(row.verdict, 'FABRICATED');
    assert.match(row.reason, /example list/);
    assert.match(row.reason, /at the margin/);
    assert.match(row.reason, /blank line/);
    assert.match(row.reason, /raw HTML/);
    assert.match(row.reason, /table/);
    assert.match(row.reason, /square brackets/);
    assert.match(row.reason, /a reference in a table, or with a \[ right after it, is read as a citation/);
    for (const [typed, fixed] of [
      ['| a | b |\n|---|---|\n| (@good) | x |\n', 'As (@good) shows.\n'],
      ['  a      b\n  -----  -----\n  @good  x\n', 'As (@good) shows.\n'],
      ['As @good [p. 4] shows.\n', 'As @good shows, p. 4.\n'],
      ['As (@good) shows | here.\n', 'As (@good) shows here.\n'],
    ] as const) {
      const list = `(@good) The cat sat [@islands].\n\n`;
      const read = verifySection(section(`${list}${typed}`), BIB, env());
      assert.equal(read.status, 2, `${typed}: ${read.out}`);
      assert.match(citationRow(read.record, 'good').reason, /right after it.*paragraph with a \| or a line that ends in dashes/, typed);
      const followed = verifySection(section(`${list}${fixed}`), BIB, env());
      assert.equal(followed.status, 0, `${fixed}: ${followed.out}`);
    }
    assert.ok(verificationMd(nested).includes('example list'));
    const moved = verifySection(section('- An item [@islands].\n\n(@good) The cat sat.\n\nAs (@good) shows.\n'), BIB, env());
    assert.equal(moved.status, 0, moved.out);
    assert.doesNotMatch(row.reason, /carriage return/);
    // A list that is where it should be, in a section with a carriage return that ends no line, is told of that.
    const list = '(@good) The cat sat [@islands].\n\nAs (@good) shows.\rMore.\n';
    const stray = verifySection(section(list), BIB, env());
    assert.equal(stray.status, 2, stray.out);
    assert.match(citationRow(stray.record, 'good').reason, /holds a carriage return that ends no line, and no example list is read until it is taken out/);
    const without = verifySection(section(list.replace('\r', ' ')), BIB, env());
    assert.equal(without.status, 0, without.out);
    // So is one below a code block that Pandoc could end at a line of its own.
    const code = (line: string): string => section(`See [@islands].\n\n\`\`\`text\n${line}\n\`\`\`\n\n(@good) The cat sat.\n`);
    const cut = verifySection(code('[^a]: x'), BIB, env());
    assert.equal(cut.status, 2, cut.out);
    assert.match(citationRow(cut.record, 'good').reason, /a line in it that starts with \[\^ or with backticks/);
    const uncut = verifySection(code('a: x'), BIB, env());
    assert.equal(uncut.status, 0, uncut.out);
    // A key in running text is told nothing of lists.
    const ghost = verifySection(section('As (@ghost) and [@islands] say.\n'), BIB, env());
    assert.equal(ghost.status, 2, ghost.out);
    assert.doesNotMatch(citationRow(ghost.record, 'ghost').reason, /example list/);
  });
}
