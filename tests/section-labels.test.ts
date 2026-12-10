// tests/section-labels.test.ts — a section's footnote and link labels are its
// own in the compiled paper.
//
// Sections are written and verified one at a time, so each numbers its notes
// from [^1]. Pandoc keeps the last definition of a label for the whole
// document, so two sections joined as they stood exported one section's claim
// under the other section's note and source. compile writes a label two
// sections share in each section's own form before it joins the drafts, and
// leaves every other label as typed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withOwnLabels } from '../bin/lib/section-labels.js';

/** Section `n` as it is joined to another section that holds every label it holds. */
const joined = (text: string, n = 2): ReturnType<typeof withOwnLabels> => withOwnLabels([{ n: 9, text }, { n, text }]);
/** That section's text, with its own labels. */
const own = (text: string, n = 2): string => joined(text, n).texts[1]!;
/** The labels of that section with no room for their own form, as `label@line`. */
const noRoom = (text: string, n = 2): string[] => joined(text, n).noRoom.filter((r) => r.n === n).map((r) => `${r.label}@${r.line}`);

test('a note label two sections define takes each section\'s number, in marks and definitions alike', () => {
  const { texts: [one, two], noRoom: none } = withOwnLabels([
    { n: 1, text: 'A claim.[^1] Another.[^b]\n\n[^1]: First note [@k, p. 2].\n\n[^b]: Second note.\n' },
    { n: 2, text: 'A third.[^1]\n\n[^1]: A note of section two.\n' },
  ]);
  // [^b] is section one's alone, and stays as typed.
  assert.equal(one, 'A claim.[^1-1] Another.[^b]\n\n[^1-1]: First note [@k, p. 2].\n\n[^b]: Second note.\n');
  assert.equal(two, 'A third.[^2-1]\n\n[^2-1]: A note of section two.\n');
  assert.deepEqual(none, []);
});

test('a label only one section holds is left as typed: a paper whose sections share none is joined as it was verified', () => {
  const sections = [
    { n: 1, text: 'A claim.[^1] See [src] and [the data][src].\n\n[^1]: The note.\n\n[src]: https://one.example\n' },
    { n: 2, text: 'Another.[^a] See [data].\n\nSite      Depth\n--------  -----\nfine[^a]  12\n\n[^a]: Its note.\n\n[data]: https://two.example\n' },
  ];
  assert.deepEqual(withOwnLabels(sections), { texts: sections.map((s) => s.text), noRoom: [] });
  assert.deepEqual(withOwnLabels([sections[0]!]), { texts: [sections[0]!.text], noRoom: [] });
});

test('a label another section only holds, with no definition of its own, is still set apart', () => {
  // Joined as typed, section two's mark and link would take section one's note and address.
  const two = 'A mark with no note.[^1] A link to nothing: [the data][src]. And `[^1]` in code.\n';
  const { texts } = withOwnLabels([{ n: 1, text: 'A claim.[^1] See [SRC].\n\n[^1]: The note.\n\n[src]: https://one.example\n' }, { n: 2, text: two }]);
  assert.deepEqual(texts, ['A claim.[^1-1] See [SRC][1-src].\n\n[^1-1]: The note.\n\n[1-src]: https://one.example\n', two]);
});

test('a note defined in a block quote, in a list item, or over several paragraphs is the section\'s own too', () => {
  assert.equal(own('A.[^q]\n\n> [^q]: In a quote.\n'), 'A.[^2-q]\n\n> [^2-q]: In a quote.\n');
  assert.equal(own('A.[^i] B.[^j]\n\n- [^i]: In an item.\n\n  [^j]: Under it.\n'), 'A.[^2-i] B.[^2-j]\n\n- [^2-i]: In an item.\n\n  [^2-j]: Under it.\n');
  assert.equal(own('A.[^1]\n\n[^1]: One.\n\n    Two, with a mark [^1] of its own.\n'), 'A.[^2-1]\n\n[^2-1]: One.\n\n    Two, with a mark [^2-1] of its own.\n');
  // Labels differ by case, as Pandoc reads them.
  assert.equal(own('A.[^A] B.[^a]\n\n[^a]: Lower.\n'), 'A.[^A] B.[^2-a]\n\n[^2-a]: Lower.\n');
});

test('only a label the section defines is rewritten, and nothing in code, math or an escape', () => {
  for (const text of [
    'The class [^a-z] matches no lowercase letter.\n',
    'A mark with no note.[^9]\n',
    'An escaped \\[^1] mark.\n',
    'A note with a space in its label [^a b] is no note.\n',
  ]) {
    assert.equal(own(text), text, text);
  }
  assert.equal(
    own('Code `[^1]` and math $x[^1]$ stay.[^1]\n\n```\n[^1]: not a note\n```\n\n    [^1]: indented code\n\n[^1]: The note.\n'),
    'Code `[^1]` and math $x[^1]$ stay.[^2-1]\n\n```\n[^1]: not a note\n```\n\n    [^1]: indented code\n\n[^2-1]: The note.\n',
  );
  assert.equal(own('An escaped \\[^1] and a real one.[^1]\n\n[^1]: The note.\n'), 'An escaped \\[^1] and a real one.[^2-1]\n\n[^2-1]: The note.\n');
});

test('a link label a section defines is its own in every form of link, whatever its case and spacing', () => {
  const text = [
    'See [the data][src], ![a chart][src], [src][], [SRC] and ![src]. Also [My  Label] and [x][my label].',
    '',
    '[src]: https://one.example/data "Data"',
    '[My Label]: <https://one.example/label>',
    '',
  ].join('\n');
  assert.equal(own(text, 3), [
    'See [the data][3-src], ![a chart][3-src], [src][3-src], [SRC][3-src] and ![src][3-src]. Also [My  Label][3-My Label] and [x][3-My Label].',
    '',
    '[3-src]: https://one.example/data "Data"',
    '[3-My Label]: <https://one.example/label>',
    '',
  ].join('\n'));
});

test('a link label is rewritten only where Pandoc reads a link to it', () => {
  const def = '\n\n[src]: https://one.example\n[b]: https://b.example\n';
  const out = (line: string): string => own(line + def, 3).split('\n')[0]!;
  // `[a][b][src]` is a link to b, then a link to src; a note's mark is no link text.
  assert.equal(out('[a][b][src] and x[^1][src]'), '[a][3-b][src][3-src] and x[^1][src][3-src]');
  // A note's mark right after a link is no label for it either: the link is to its own text.
  assert.equal(out('fine [src][^1] and [SRC][^a] here'), 'fine [src][3-src][^1] and [SRC][3-src][^a] here');
  // An inline link, a span, an inline note, code and an escape are not links to the label.
  for (const line of ['[src](https://x.example)', '[src]{.mark}', 'A note^[src] here', '`[src]` in code', '\\[src] escaped']) {
    assert.equal(out(line), line, line);
  }
  // A link to a label defined in no section, or only in another, stays as typed.
  assert.equal(own('See [the data][other] and [other].\n'), 'See [the data][other] and [other].\n');
  // Nor is a definition in a code block one.
  assert.equal(own('See [src].\n\n```\n[src]: https://one.example\n```\n'), 'See [src].\n\n```\n[src]: https://one.example\n```\n');
});

test('a link label inside another link\'s text is printed as typed, so it is left; an image\'s label is its own even before a brace', () => {
  const def = '\n\n[src]: https://one.example\n[b]: https://b.example\n';
  const out = (line: string): string => own(line + def, 3).split('\n')[0]!;
  // Pandoc reads no link inside a link's text.
  assert.equal(out('[see [src] here](https://x.example) and [a [t][src] b](<https://y.example> "T")'), '[see [src] here](https://x.example) and [a [t][src] b](<https://y.example> "T")');
  assert.equal(out('[see [src] here][b] and [src]'), '[see [src] here][3-b] and [src][3-src]');
  // Brackets that are no link's text, an image's text and an image inside a link's text read their labels.
  assert.equal(out('[see [src] here][nowhere], ^[a note with [src]] and [a span with [src]]{.x}'), '[see [src][3-src] here][nowhere], ^[a note with [src][3-src]] and [a span with [src][3-src]]{.x}');
  assert.equal(out('![alt [src] text](pic.png) and [![chart][src] in a link](https://x.example)'), '![alt [src][3-src] text](pic.png) and [![chart][3-src] in a link](https://x.example)');
  // `![src]{…}` is an image and then text in braces; `[src]{…}` is a span.
  assert.equal(out('![src]{width=50%} and [src]{.mark} and \\![src]{.mark}'), '![src][3-src]{width=50%} and [src]{.mark} and \\![src]{.mark}');
});

test('a link definition is read wherever a block may open: under a heading, a rule or a closed code block too', () => {
  const under = (line: string): string => own(`See [src].\n\n${line}\n[src]: https://one.example\n`).split('\n').at(-2)!;
  for (const line of ['### Links', '* * *', '```\ncode\n```', '~~~\ncode\n~~~', '[b]: https://b.example']) assert.equal(under(line), '[2-src]: https://one.example', line);
  // Under a line of a paragraph (a `#` line with no blank line above is one) it is that paragraph's text.
  for (const line of ['A paragraph.', 'A paragraph.\n### Not a heading', '    indented code', '`code` opening a line']) {
    assert.equal(under(line), '[src]: https://one.example', line);
  }
});

const NOTE = '\n[^1]: The note.\n';
const OWN_NOTE = '\n[^2-1]: The note.\n';

test('in a table whose columns are set by position, the added width comes out of the spaces that end the cell', () => {
  const cases: Array<[string, string]> = [
    // A simple table: the columns start where the dashes do.
    ['Site       Depth\n---------  -----\nfine[^1]   12\ncoarse     7\n', 'Site       Depth\n---------  -----\nfine[^2-1] 12\ncoarse     7\n'],
    // Every space of the cell may go: Pandoc splits by position, not at a space.
    ['Site      Depth\n--------  -----\nfine[^1]  12\n', 'Site      Depth\n--------  -----\nfine[^2-1]12\n'],
    // Two labels of one cell, and a right-aligned cell after it.
    ['Site           Depth\n-------------  -----\na[^1] b[^1]       12\n', 'Site           Depth\n-------------  -----\na[^2-1] b[^2-1]   12\n'],
    // The last cell runs to the end of its line, and a row that ends in the cell needs no space taken out.
    ['Site   Note\n-----  --------\nfine   deep[^1]\nx[^1]\n', 'Site   Note\n-----  --------\nfine   deep[^2-1]\nx[^2-1]\n'],
    // No header: the rule opens the table and a dashed line closes it.
    ['-------   ------\nfine      12\nsilt[^1]  7\n-------   ------\n', '-------   ------\nfine      12\nsilt[^2-1]7\n-------   ------\n'],
    // A multiline table, in its header and in a later row.
    [
      '----------------------\nSite[^1]     Depth\n(name)       (m)\n------------ ---------\nfine         12\n\ncoarse[^1]   7\nsand\n----------------------\n',
      '----------------------\nSite[^2-1]   Depth\n(name)       (m)\n------------ ---------\nfine         12\n\ncoarse[^2-1] 7\nsand\n----------------------\n',
    ],
    // A grid table: the cell ends at the border.
    [
      '+------------+-------+\n| Site       | Depth |\n+============+=======+\n| fine[^1]   | 12    |\n+------------+-------+\n',
      '+------------+-------+\n| Site       | Depth |\n+============+=======+\n| fine[^2-1] | 12    |\n+------------+-------+\n',
    ],
    // In a block quote, and with a curly quote and a dash before the label.
    ['> Site          Depth\n> ------------  -----\n> Ebb’s—[^1]     12\n', '> Site          Depth\n> ------------  -----\n> Ebb’s—[^2-1]   12\n'],
    // A table right under a heading; a row that opens with `#` is still a row.
    ['## Results\nSite       Depth\n---------  -----\nfine[^1]   12\n', '## Results\nSite       Depth\n---------  -----\nfine[^2-1] 12\n'],
    ['Site       Depth\n---------  -----\n# 3        12\nfine[^1]   12\n', 'Site       Depth\n---------  -----\n# 3        12\nfine[^2-1] 12\n'],
    // A pipe table is split at its pipes, wherever they stand.
    ['| a | b |\n|---|---|\n| x[^1] | y |\n', '| a | b |\n|---|---|\n| x[^2-1] | y |\n'],
  ];
  for (const [typed, written] of cases) {
    assert.equal(own(typed + NOTE), written + OWN_NOTE, typed);
    assert.deepEqual(noRoom(typed + NOTE), [], typed);
  }
});

test('a label with no room in its table cell is reported with its line, and so is one whose cell cannot be measured', () => {
  const cases: Array<[string, string[]]> = [
    // One space where two are needed.
    ['Site     Depth\n-------- -----\nfine[^1] 12\n', ['[^1]@3']],
    // The row ends in the cell, and the longer mark would run into the next column.
    ['Site     Depth\n-------- -----\nfine[^1]\n', ['[^1]@3']],
    // A tab or a wide character before the cell's end: its width is not told.
    ['Site        Depth\n----------  -----\nfine[^1]\t    12\n', ['[^1]@3']],
    ['Site          Depth\n------------  -----\n細砂[^1]      12\n', ['[^1]@3']],
    // A header whose text would reach the end of its dashes, which sets the column's alignment.
    ['Site[^1]    Depth\n---------   -----\nfine        12\n', ['[^1]@1']],
    ['---------   -----\nsilt[^1]    7\n---------   -----\n', ['[^1]@2']],
    // A grid table's cell with one space before its border, and a row whose border stands off the table's.
    ['+----------+-------+\n| fine[^1] | 12    |\n+----------+-------+\n', ['[^1]@2']],
    ['+------------+-------+\n| 細砂[^1]   | 12    |\n+------------+-------+\n', ['[^1]@2']],
    // Each label once, by its line.
    ['Site     Depth\n-------- -----\nfine[^1] 12\nsilt[^1] 7\n', ['[^1]@3', '[^1]@4']],
  ];
  for (const [typed, expected] of cases) assert.deepEqual(noRoom(typed + NOTE), expected, typed);
  assert.deepEqual(noRoom('Site     Source\n-------- ------\nsee [src] x\n\n[src]: https://one.example\n'), ['[src]@3']);
  // Twelve sections on, the label is a character longer.
  assert.deepEqual(noRoom('Site      Depth\n--------  -----\nfine[^1]  12\n' + NOTE, 12), ['[^1]@3']);
});

test('a label on a table row indented as a code block is reported with its line: no label is written there', () => {
  const cases: Array<[string, string[]]> = [
    // A row whose first cell is right-aligned or centred opens with four or more spaces.
    ['Site          Depth\n------------- -----\n      x[^1]   y\n', ['[^1]@3']],
    // A header set off the same way, over its rule.
    ['          Site[^1]  Depth\n------------------  -----\n              fine  12\n', ['[^1]@1']],
    // A multiline table: its header, and a row after a blank line.
    ['-------------------------\n     Site[^1]   Depth\n-------------- ---------\n     fine       12\n\n     coarse[^1] 7\n-------------------------\n', ['[^1]@2', '[^1]@6']],
    // Each label once for its line.
    ['Site          Depth\n------------- -----\n      x[^1]   y[^1]\n', ['[^1]@3']],
  ];
  for (const [typed, expected] of cases) assert.deepEqual(noRoom(typed + NOTE), expected, typed);
  const link = 'Site          Source\n------------- -----------\n      x       [src] [SRC][]\n\n[src]: https://one.example\n';
  assert.deepEqual(noRoom(link), ['[src]@3', '[SRC]@3']);
  assert.deepEqual(joined(cases[0]![0] + NOTE).noRoom, [{ n: 9, label: '[^1]', line: 3, indented: true }, { n: 2, label: '[^1]', line: 3, indented: true }]);
  // A label only this section holds needs no other form, there or anywhere.
  assert.deepEqual(withOwnLabels([{ n: 1, text: cases[0]![0] + NOTE }, { n: 2, text: 'Another.[^a]\n\n[^a]: Its note.\n' }]).noRoom, []);
  // A table typed as a code block, its rule indented too, is code: its text stays as typed.
  for (const code of [
    'A table is typed so.[^1]\n\n    Site       Depth\n    ---------  -----\n    fine[^1]   12\n',
    'A table is typed so.[^1]\n\n```\nSite          Depth\n\n------------- -----\n      x[^1]   y\n```\n',
    'A row is typed so.[^1]\n\n    fine[^1]   12\n',
  ]) {
    assert.deepEqual(noRoom(code + NOTE), [], code);
    assert.equal(own(code + NOTE), (code + NOTE).replace('so.[^1]', 'so.[^2-1]').replace('\n[^1]:', '\n[^2-1]:'), code);
  }
});

test('text that is no table line is never short of room, whatever dashed lines stand near it', () => {
  for (const typed of [
    // A paragraph after a table, with a rule further down.
    'Site     Depth\n-------- -----\nfine     12\n\nA paragraph long enough to cross the columns.[^1] More.\n\n---\n',
    // A rule made of spaced dashes, and a setext heading.
    '- - -\n\nA paragraph long enough.[^1] More.\n\n- - -\n',
    'A heading[^1] here\n------------------\n\nText.[^1]\n',
    // A rule of dashes in the middle of a paragraph is that paragraph's text.
    'Some text here.\nMore of it.[^1] And more.\n------- -----\nStill it.[^1] End.\n',
    // A heading over a rule of dashes is a heading, not a table's header.
    '## Sites[^1]   here\n-----------  -----\nfine         12\n-----------  -----\n',
    // A closed table, then a paragraph.
    '-------   ------\nfine      12\n-------   ------\n\nA paragraph long enough.[^1] More.\n\n-------\n',
  ]) {
    assert.deepEqual(noRoom(typed + NOTE), [], typed);
    assert.equal(own(typed + NOTE), (typed + NOTE).replaceAll('[^1]', '[^2-1]'), typed);
  }
});

test('no label a section types can be one written for another section: the dash is doubled until none can', () => {
  // Section 1 types the text [^2-1], which has no note there, and holds both of section 2's labels.
  const { texts: [one, two] } = withOwnLabels([
    { n: 1, text: 'A stray mark [^2-1], an interval [2-4], a mark with no note [^1] and a bracket [4].\n' },
    { n: 2, text: 'A claim.[^1] See [4].\n\n[^1]: The note.\n\n[4]: https://two.example\n' },
  ]);
  assert.equal(one, 'A stray mark [^2-1], an interval [2-4], a mark with no note [^1] and a bracket [4].\n');
  assert.equal(two, 'A claim.[^2--1] See [4][2--4].\n\n[^2--1]: The note.\n\n[2--4]: https://two.example\n');
});
