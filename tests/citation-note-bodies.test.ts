// tests/citation-note-bodies.test.ts — where the notes of a draft stand.
//
// A citation that stands in a note the author wrote is read at the note, and
// the export writes its text into the note (tests/export-citation-render.test.ts).
// noteBodies gives the spans of a footnote's definition and of an inline note,
// and where each is read: at the first mark that refers to a footnote, at the
// `^` of an inline note.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCitations, noteBodies } from '../bin/lib/citation-grammar.js';
import { needsTool } from './lib/export-fixture.js';
import { pandocAst } from './lib/pandoc-ast.js';

/** The notes of `md` as [label, text, where it is read], the text as it stands between its marks. */
function read(md: string): Array<[string | null, string, number]> {
  return noteBodies(md).map((n) => [n.label, md.slice(n.start, n.end), n.at]);
}

/** Pandoc's reading of `md` as JSON text, a plain word standing for each citation. */
const pandocJson = (md: string): string => JSON.stringify(pandocAst(md.replace('[@k]', 'k').replace('[@j]', 'j')));
/** How many notes Pandoc reads in `md`. */
const pandocNotes = (md: string): number => (pandocJson(md).match(/"t":"Note"/g) ?? []).length;

test('noteBodies: a definition runs over its indented lines, blank lines inside it and lines that run on, and no further', () => {
  const md = [
    'Text.[^a]',
    '',
    '[^a]: First line [@k].',
    '    Continued.',
    '',
    '    Second paragraph.',
    'Runs on with no indent.',
    '',
    'Not part of the note.',
    '',
  ].join('\n');
  assert.deepEqual(read(md), [['a', ' First line [@k].\n    Continued.\n\n    Second paragraph.\nRuns on with no indent.', md.indexOf('[^a]')]]);
});

test('noteBodies: a definition right under another is a note of its own, and one with its text on the lines under its label holds them', () => {
  const md = '[^a]: x\n[^b]:\n    y [@k].\n\nTail.[^b][^a]\n';
  assert.deepEqual(read(md), [
    ['a', ' x', md.lastIndexOf('[^a]')],
    ['b', '\n    y [@k].', md.lastIndexOf('[^b]')],
  ]);
});

test('noteBodies: a definition in a block quote runs over the quoted lines that continue it, and over a line of the paragraph that has lost its mark', () => {
  const md = [
    '> A quoted.[^a]',
    '>',
    '> [^a]: In a quote [@k].',
    '>     Continued, indented.',
    '>',
    '>     A second paragraph.',
    'Runs on without a mark.',
    '',
    'Outside.',
    '',
  ].join('\n');
  assert.deepEqual(read(md), [[
    'a',
    ' In a quote [@k].\n>     Continued, indented.\n>\n>     A second paragraph.\nRuns on without a mark.',
    md.indexOf('[^a]'),
  ]]);
  // A line outside the quote that starts after a blank line is no part of it, nor is a quoted line of a shallower quote's paragraph.
  assert.deepEqual(read('> [^a]: One.\n\nOutside [@k].\n'), [['a', ' One.', -1]]);
  assert.deepEqual(read('>> [^a]: Deep.\n> Shallower.\n'), [['a', ' Deep.\n> Shallower.', -1]]);
});

test('noteBodies: a note is read at its first mark, and a note no mark refers to at none', () => {
  const md = 'A.[^x] B.[^x] C.[^y]\n\n[^x]: one.\n\n[^y]: two.\n\n[^z]: three.\n';
  assert.deepEqual(noteBodies(md).map((n) => [n.label, n.at]), [['x', 2], ['y', md.indexOf('[^y]')], ['z', -1]]);
});

test('noteBodies: the mark of a note may stand after its definition', () => {
  const md = '[^a]: Defined first.\n\nThen the text.[^a]\n';
  assert.deepEqual(noteBodies(md).map((n) => [n.label, n.at]), [['a', md.lastIndexOf('[^a]')]]);
});

test('noteBodies: an inline note runs to its own closing bracket, over brackets inside it, and is read at its `^`', () => {
  const md = 'Barrages change estuaries.^[The review is by Alpha [@alpha2019, p. 3].] After.\n';
  assert.deepEqual(read(md), [[null, 'The review is by Alpha [@alpha2019, p. 3].', md.indexOf('^[')]]);
  const [cite] = findCitations(md);
  const [note] = noteBodies(md);
  assert.ok(note!.start <= cite!.start && cite!.end <= note!.end);
});

test('noteBodies: a superscript, an escaped caret and what stands in code or math are no note', () => {
  for (const md of [
    'Mass x^2^[@k] is cited.\n',
    'A superscript ^[@k]^ around brackets.\n',
    'An escaped \\^[note] is text.\n',
    'In code `^[note]` and `[^a]: not` too.\n',
    'In math $a^[b]$ stays.\n',
    '```\n[^a]: in a fence\n```\n\nAfter [@k].\n',
    '    [^a]: in an indented code block\n',
  ]) {
    assert.deepEqual(noteBodies(md), [], md);
  }
});

test('noteBodies: an inline note whose bracket never closes in its paragraph is no note', () => {
  assert.deepEqual(noteBodies('Open ^[never closed [@k].\n\nNext paragraph ] here.\n'), []);
});

test('noteBodies: a mark in code refers to nothing, and a draft with no notes has none', () => {
  assert.deepEqual(noteBodies('A `[^a]` here.\n\n[^a]: Defined.\n').map((n) => [n.label, n.at]), [['a', -1]]);
  assert.deepEqual(noteBodies('Plain text with a [@k] citation.\n'), []);
  assert.deepEqual(noteBodies(''), []);
});

test('noteBodies: the notes of a draft come in the order they stand, inline notes among the definitions', () => {
  const md = 'One.^[Inline.] Two.[^a]\n\n[^a]: Defined.\n\nThree.^[Later inline.]\n';
  assert.deepEqual(noteBodies(md).map((n) => [n.label, md.slice(n.start, n.end)]), [
    [null, 'Inline.'],
    ['a', ' Defined.'],
    [null, 'Later inline.'],
  ]);
});

// Where a line that looks like a definition is one, and where it is a line of the paragraph above it.
// Each draft refers to `[^a]` (the mark stands before the text that is read) and says whether Pandoc reads
// the `[^a]:` line as that note's text.
const DEFINITION_LINES: ReadonlyArray<readonly [string, string, boolean]> = [
  ['on the first line', '[^a]: x [@k].\n\nA.[^a]\n', true],
  ['under a blank line', 'A.[^a] B.\n\n[^a]: x [@k].\n', true],
  ['under a paragraph\'s text', 'A.[^a] B [@j].\n[^a]: x [@k].\n', false],
  ['under the second line of a paragraph', 'A.[^a] B.\nMore text.\n[^a]: x [@k].\n', false],
  ['under a heading', 'A.[^a]\n\n## Notes\n[^a]: x [@k].\n', true],
  ['under a line that is text where no blank line stands before it', 'A.[^a]\n## Not a heading\n[^a]: x [@k].\n', false],
  ['under a setext heading', 'A.[^a]\n\nNotes\n-----\n[^a]: x [@k].\n', true],
  ['under a fence', 'A.[^a]\n\n```\ncode\n```\n[^a]: x [@k].\n', true],
  ['under a rule', 'A.[^a]\n\n---\n[^a]: x [@k].\n', true],
  ['under a table', 'A.[^a]\n\n| a | b |\n|---|---|\n| 1 | 2 |\n[^a]: x [@k].\n', true],
  ['under a link reference definition', 'A.[^a]\n\n[k]: http://example.org\n[^a]: x [@k].\n', true],
  ['under a bracketed line that runs on from a paragraph', 'A.[^a]\n[j]: http://example.org\n[^a]: x [@k].\n', false],
  ['under another definition\'s last line', 'A.[^a][^b]\n\n[^b]: y\nruns on\n[^a]: x [@k].\n', true],
  ['under a list item', 'A.[^a]\n\n- item\n[^a]: x [@k].\n', false],
  ['under a list item that a plus sign opens', 'A.[^a]\n\n+ item\n[^a]: x [@k].\n', false],
  ['under a grid table', 'A.[^a]\n\n+---+---+\n| a | b |\n+---+---+\n[^a]: x [@k].\n', true],
  ['under the text of a block quote', 'A.[^a]\n\n> Quoted words.\n[^a]: x [@k].\n', false],
  ['in a block quote under its text', 'A.[^a]\n\n> Quoted words.\n> [^a]: x [@k].\n', false],
  ['in a block quote under a blank line of it', 'A.[^a]\n\n> Quoted words.\n>\n> [^a]: x [@k].\n', true],
  ['in a block quote under a heading of it', 'A.[^a]\n\n> # Heading\n> [^a]: x [@k].\n', true],
  // A block that ends with its last line, with no blank line after it.
  ['under a pipe table with no bar at the start of its rows', 'A.[^a]\n\na | b\n--|--\n1 | 2\n[^a]: x [@k].\n', true],
  ['under the header and delimiter row of a pipe table with no bar', 'A.[^a]\n\na | b\n:-|-:\n[^a]: x [@k].\n', true],
  ['under a pipe table row that holds a bar itself', 'A.[^a]\n\na | b\n--|--\n1 | 2\n[^a]: x | y [@k].\n', false],
  ['under a pipe table row with no bar', 'A.[^a]\n\na | b\n--|--\n1 | 2\n3\n[^a]: x [@k].\n', false],
  ['under a line of dashes whose line above has no bar', 'A.[^a]\n\na\n--|--\n[^a]: x [@k].\n', false],
  ['under a pipe table that a paragraph\'s text opens', 'A.[^a]\n\ntext\na | b\n--|--\n[^a]: x [@k].\n', false],
  ['under the closing fence of a div', 'A.[^a]\n\n::: note\nx\n:::\n[^a]: x [@k].\n', true],
  ['under the closing fence of a div that has attributes', 'A.[^a]\n\n::: {.note #n}\nx\n\n:::\n[^a]: x [@k].\n', true],
  ['under the closing fence of nested divs', 'A.[^a]\n\n:::: a\n::: b\nx\n:::\n::::\n[^a]: x [@k].\n', true],
  ['under the opening fence of a div', 'A.[^a]\n\n::: note\n[^a]: x [@k].\n:::\n', false],
  ['under three colons that close no div', 'A.[^a]\n\nx\n:::\n[^a]: x [@k].\n', false],
  ['under three colons of a div that never closes', 'A.[^a]\n\n::: note\nx\n[^a]: x [@k].\n', false],
  ['under an HTML block that opens and closes on its line', 'A.[^a]\n\n<p>x</p>\n[^a]: x [@k].\n', true],
  ['under an HTML element with elements inside it on one line', 'A.[^a]\n\n<ul><li>x</li></ul>\n[^a]: x [@k].\n', true],
  ['under an HTML block that follows a paragraph\'s text', 'A.[^a]\n\ntext\n<div>x</div>\n[^a]: x [@k].\n', true],
  ['under an HTML element with text after it', 'A.[^a]\n\n<p>x</p> and text\n[^a]: x [@k].\n', false],
  ['under an inline HTML element', 'A.[^a]\n\n<span>x</span>\n[^a]: x [@k].\n', false],
  ['under an HTML comment that runs over lines', 'A.[^a]\n\n<!--\nx\n-->\n[^a]: x [@k].\n', true],
  ['inside an HTML comment', 'A.[^a]\n\n<!--\n[^a]: x [@k].\n-->\n', false],
  ['under an HTML comment with text after its end', 'A.[^a]\n\n<!--\nx\n--> and text\n[^a]: x [@k].\n', false],
  ['under a link reference definition whose title is on the next line', 'A.[^a]\n\n[j]: http://example.org\n  "A title"\n[^a]: x [@k].\n', true],
  ['under a link reference definition whose title is in single quotes on the next line', 'A.[^a]\n\n[j]: http://example.org\n\'A title\'\n[^a]: x [@k].\n', true],
  ['under a link reference definition whose title has more text after it', 'A.[^a]\n\n[j]: http://example.org\n"A title" and more\n[^a]: x [@k].\n', false],
  ['under a link reference definition whose address is on the next line', 'A.[^a]\n\n[j]:\nhttp://example.org\n[^a]: x [@k].\n', true],
  ['under an empty bullet', 'A.[^a]\n\n-\n[^a]: x [@k].\n', true],
  ['under an empty plus sign', 'A.[^a]\n\n+\n[^a]: x [@k].\n', true],
  ['under an empty numbered item', 'A.[^a]\n\n1.\n[^a]: x [@k].\n', true],
  ['under an empty lettered item in brackets', 'A.[^a]\n\n(a)\n[^a]: x [@k].\n', true],
  ['under an empty numbered item that follows a paragraph\'s text', 'A.[^a]\n\ntext\n1.\n[^a]: x [@k].\n', false],
  // The export reads a draft with raw TeX off, so a command is text, and a `[^a]:` line under it is read as under text.
  ['under a TeX command', 'A.[^a]\n\n\\vspace{1cm}\n[^a]: x [@k].\n', false],
  ['under a TeX command, in front of a quoted definition', 'A.[^a]\n\n\\newpage\n> [^a]: x [@k].\n', false],
  // An empty list marker whose text stands on the line under it: the definition runs on from that text.
  ['under a bullet whose text is indented on the next line', 'A.[^a]\n\n-\n    text\n[^a]: x [@k].\n', false],
  ['under a numbered marker whose text is indented on the next line', 'A.[^a]\n\n1.\n    text\n[^a]: x [@k].\n', false],
  ['under a lettered marker whose text is indented on the next line', 'A.[^a]\n\n(a)\n    text\n[^a]: x [@k].\n', false],
  ['under a bullet whose text a tab indents on the next line', 'A.[^a]\n\n-\n\ttext\n[^a]: x [@k].\n', false],
  ['under an indented bullet text that runs over two lines', 'A.[^a]\n\n-\n    text\nmore\n[^a]: x [@k].\n', false],
  ['under an indented bullet text, with another definition under it', 'A.[^a]\n\n-\n    text\n[^b]: y\n[^a]: x [@k].\n', false],
  // A reference definition prints nothing, so an item that holds only one is empty.
  ['under a bullet that holds a reference label over two lines', 'A.[^a]\n\n-\n    [x\n    y]: u\n[^a]: x [@k].\n', true],
  ['under a number that holds a reference label over two lines, its address on a third',
    'A.[^a]\n\n1.\n    [x\n    y]:\n    u\n[^a]: x [@k].\n', true],
  ['under a bullet that holds a reference label with a line separator', 'A.[^a]\n\n-\n    [x\u2028y]: u\n[^a]: x [@k].\n', true],
  ['under a marker that holds a reference label with a paragraph separator', 'A.[^a]\n\n(@)\n\t[x\u2029y]: u\n[^a]: x [@k].\n', true],
  ['under a bullet\'s text that opens with a bracket', 'A.[^a]\n\n-\n    [x] y\n[^a]: x [@k].\n', false],
  // An ordinal marker over a line of equals signs is a heading.
  ['under a number over equals signs', 'A.[^a]\n\n1.\n===\n[^a]: x [@k].\n', true],
  ['under a number and parenthesis over equals signs', 'A.[^a]\n\n1)\n===\n[^a]: x [@k].\n', true],
  ['under a bracketed letter over equals signs', 'A.[^a]\n\n(a)\n===\n[^a]: x [@k].\n', true],
  ['under a capital letter over equals signs', 'A.[^a]\n\nA.\n===\n[^a]: x [@k].\n', true],
  ['under a roman numeral over equals signs', 'A.[^a]\n\ni.\n===\n[^a]: x [@k].\n', true],
  ['under a hash marker over equals signs', 'A.[^a]\n\n#.\n===\n[^a]: x [@k].\n', true],
  ['under a bullet over equals signs', 'A.[^a]\n\n-\n===\n[^a]: x [@k].\n', false],
  // A div's fence that stands in from the margin.
  ['under a div whose closing fence is indented', 'A.[^a]\n\n::: note\nx\n  :::\n[^a]: x [@k].\n', false],
  ['under a div whose opening fence is indented', 'A.[^a]\n\n ::: note\nx\n:::\n[^a]: x [@k].\n', false],
  // A tag under a bare label is no address of the label.
  ['under a label and a line that opens with a tag', 'A.[^a]\n\n[j]:\n<b>x</b>\n[^a]: x [@k].\n', false],
  ['under a label and a line that opens with an ins tag', 'A.[^a]\n\n[j]:\n<ins>x</ins>\n[^a]: x [@k].\n', false],
  ['under a label and its address on the next line', 'A.[^a]\n\n[j]:\nhttp://x.org\n[^a]: x [@k].\n', true],
  ['under a label and a bracketed address on the next line', 'A.[^a]\n\n[j]:\n<http://x.org>\n[^a]: x [@k].\n', true],
  ['under a label and a word on the next line', 'A.[^a]\n\n[j]:\nsome\n[^a]: x [@k].\n', true],
  // A multiline table that lines of dashes hold open takes these layouts into a cell.
  ['in a table that a line of dashes and a tab opens, under a number over equals signs',
    'A.[^a]\n\n-----\t\ncell\n\nplain\n\n1.\n===\n[^a]: x [@k].\n\n-----\n', false],
  ['under a bullet\'s text, after a line of dashes and a tab', 'A.[^a]\n\n-----\t\ncell\n\n# H\n\n-\n    text\n[^a]: x [@k].\n', true],
  ['in a table that lines of dashes hold in a draft with carriage returns',
    'A.[^a]\r\n\r\n-----\r\ncell\r\n\r\nplain\r\n\r\n1.\r\n===\r\n[^a]: x [@k].\r\n\r\n-----\r\n', false],
  // A number longer than a marker is known by is a list item to Pandoc all the same, so it is no plain text.
  ['under a number over equals signs, after an item numbered with ten digits',
    'A.[^a]\n\n1234567890. item\n\n2.\n===\n[^a]: x [@k].\n', false],
  ['under a number over equals signs, after an item with a long roman numeral',
    'A.[^a]\n\nmdccclxxxviii. item\n\nii.\n===\n[^a]: x [@k].\n', false],
  ['under a bullet\'s text and a long number under it', 'A.[^a]\n\n-\n    text\n    1234567890.\n[^a]: x [@k].\n', true],
  ['under a bullet\'s long roman numeral', 'A.[^a]\n\n-\n    clxxxviii.\n[^a]: x [@k].\n', true],
  // Pandoc drops a stray carriage return, which leaves an empty marker here.
  ['under a bullet\'s text and a number split by a carriage return', 'A.[^a]\n\n-\n    text\n    1\r.\n[^a]: x [@k].\n', true],
  ['under a bullet\'s number split by a carriage return', 'A.[^a]\n\n-\n    1\r.\n[^a]: x [@k].\n', true],
  // List items around an empty marker.
  ['under a marker after an indented number and its text', 'A.[^a]\n\n   2.\n  text\n    *\n[^a]: x [@k].\n', false],
  ['under an indented marker after a numbered item', 'A.[^a]\n\n   -\n2. b\n    -\n[^a]: x [@k].\n', false],
  ['under two numbers and two markers', 'A.[^a]\n\n1.\n2. b\n   2.\n    -\n[^a]: x [@k].\n', false],
  ['under an indented marker after bullets', 'A.[^a]\n\n1.\n- b\n- b\n   -\n[^a]: x [@k].\n', false],
  ['under markers after a quoted line', 'A.[^a]\n\n-\n> q\n  1.\n  -\n[^a]: x [@k].\n', false],
  ['under indented code after a bullet', 'A.[^a]\n\n-\n2. b\n-\n    code\n[^a]: x [@k].\n', true],
  ['under text after a marker under an item\'s text', 'A.[^a]\n\n-\n  text\n    *\n    text\n[^a]: x [@k].\n', false],
  ['under two markers after an item\'s text', 'A.[^a]\n\n-\n  text\n  1.\n  -\n[^a]: x [@k].\n', false],
  ['under a number after a nested item\'s text', 'A.[^a]\n\n1.\n  -\n  text\n1.\n[^a]: x [@k].\n', false],
  ['under a plus after a nested item\'s text', 'A.[^a]\n\n1.\n  -\n  text\n  +\n[^a]: x [@k].\n', false],
  ['under a second number over equals signs, past a blank line', 'A.[^a]\n\n1. a\n\n2.\n===\n[^a]: x [@k].\n', false],
  ['under a third number over equals signs', 'A.[^a]\n\n1. a\n2. b\n\n3.\n===\n[^a]: x [@k].\n', false],
  ['under a number over equals signs after an item with indented text', 'A.[^a]\n\n1.\n    text\n\n2.\n===\n[^a]: x [@k].\n', false],
  ['under a number over equals signs right after a number', 'A.[^a]\n\n1.\n1.\n===\n[^a]: x [@k].\n', false],
  ['under a number over equals signs a blank line after a number', 'A.[^a]\n\n1.\n\n1.\n===\n[^a]: x [@k].\n', false],
  ['under a roman numeral over equals signs right after one', 'A.[^a]\n\ni.\ni.\n===\n[^a]: x [@k].\n', false],
];

// Drafts noteBodies is known to read otherwise than Pandoc: each states Pandoc's reading. A form the reader
// learns moves to the table above.
const READ_OTHERWISE: ReadonlyArray<readonly [string, string, boolean]> = [
  // Outside the listed layouts' exact shapes.
  ['under an indented bullet and its indented text', 'A.[^a]\n\n -\n    text\n[^a]: x [@k].\n', false],
  ['under a marker\'s text that holds an angle bracket', 'A.[^a]\n\n1.\n    x < y\n[^a]: x [@k].\n', false],
  ['under an indented number over equals signs', 'A.[^a]\n\n 1.\n===\n[^a]: x [@k].\n', true],
  ['under a marker whose first text line is a quote', 'A.[^a]\n\n-\n    > q\n[^a]: x [@k].\n', false],
  ['under a marker whose first text line is a list item', 'A.[^a]\n\n-\n    - x\n[^a]: x [@k].\n', false],
  ['under a marker whose first text line is a heading', 'A.[^a]\n\n1.\n    # h\n[^a]: x [@k].\n', false],
  ['under a quoted div with an indented closing fence', 'A.[^a]\n\n> ::: note\n> x\n>   :::\n[^a]: x [@k].\n', false],
  ['under a div that holds a blank line, with an indented closing fence', 'A.[^a]\n\n::: {.note}\nx\n\ny\n  :::\n[^a]: x [@k].\n', false],
  ['under a tag and a title under a bare label', 'A.[^a]\n\n[j]:\n<b>x</b> "t"\n[^a]: x [@k].\n', false],
  // Under something that may stay open, or a block that is not plain text.
  ['under a marker\'s text, after a comment', 'A.[^a]\n\n<!-- c -->\n\n-\n    text\n[^a]: x [@k].\n', false],
  ['under a marker\'s text, after a rule', 'A.[^a]\n\n---\n\n-\n    text\n[^a]: x [@k].\n', false],
  ['under a marker\'s text, after an HTML block', 'A.[^a]\n\n<p>x</p>\n\n-\n    text\n[^a]: x [@k].\n', false],
  ['under a marker\'s text, after a list item', 'A.[^a]\n\n- item\n\n-\n    text\n[^a]: x [@k].\n', false],
  ['under a number over equals signs, after a list item', 'A.[^a]\n\n- a\n\n1.\n===\n[^a]: x [@k].\n', true],
  ['under a number over equals signs, after a fence', 'A.[^a]\n\n```\nc\n```\n\n1.\n===\n[^a]: x [@k].\n', true],
  // Forms with no layout of their own.
  ['under a lone greater-than sign after text', 'A.[^a]\n\ntext\n>\n[^a]: x [@k].\n', false],
  ['under a comment on the line after text', 'A.[^a]\n\ntext\n<!-- c -->\n[^a]: x [@k].\n', false],
  ['under a tilde fence on the line after text', 'A.[^a]\n\ntext\n~~~\n~~~\n[^a]: x [@k].\n', false],
  ['under a raw attribute block after text', 'A.[^a]\n\ntext\n```{=html}\n<b>\n```\n[^a]: x [@k].\n', false],
  ['under a simple table\'s end rule', 'A.[^a]\n\n  a    b\n----- -----\n1     2\n----- -----\n[^a]: x [@k].\n', true],
  ['under an HTML open tag at the end of a line of text', 'A.[^a]\n\ntext <div>\n[^a]: x [@k].\n', true],
  ['under four capital ones and a full stop', 'A.[^a]\n\nIIII.\n[^a]: x [@k].\n', true],
  ['under a label and a line of words', 'A.[^a]\n\n[k]:\nsome words\n[^a]: x [@k].\n', true],
];

for (const [where, md, isNote] of DEFINITION_LINES) {
  test(`noteBodies: a definition ${where} is ${isNote ? 'a note' : 'a line of the paragraph above it'}`, () => {
    assert.equal(noteBodies(md).some((n) => n.label === 'a'), isNote, md);
  });
}

// Under a listed layout an indented definition of the same label makes the `[^a]:` line that label's mark, so
// the label keeps its note.
const DEFINED_AFTER: ReadonlyArray<readonly [string, string]> = [
  ['a bullet\'s text', 'A.[^a]\n\n-\n    text\n[^a]: x [@k].\n\n    [^a]: real\n'],
  ['a number\'s text, a tab in', 'A.[^a]\n\n1.\n    text\n[^a]: x [@k].\n\n\t[^a]: real\n'],
];

for (const [where, md] of DEFINED_AFTER) {
  test(`noteBodies: a label defined again, indented, after ${where} keeps its note`, () => {
    assert.ok(noteBodies(md).some((n) => n.label === 'a'), md);
  });
  test(`Pandoc prints the indented definition after ${where} as that label's note`, needsTool('pandoc'), () => {
    assert.match(pandocJson(md), /"t":"Note".*"c":"real"/, md);
  });
}

test('noteBodies: a definition line that is text puts nothing in the notes and leaves the definitions around it alone', () => {
  const md = 'A.[^a] B.[^b]\n\nText.\n[^a]: runs on [@k].\n\n[^b]: a note [@j].\n';
  assert.deepEqual(read(md), [['b', ' a note [@j].', md.indexOf('[^b]')]]);
});

// Pandoc, read as the export reads a draft, prints one note for each note the draft refers to that has a
// definition, so the notes noteBodies reads and refers to must be as many.
for (const [where, md] of DEFINITION_LINES) {
  test(`noteBodies reads a definition ${where} as Pandoc does`, needsTool('pandoc'), () => {
    const notes = pandocNotes(md);
    assert.equal(notes, noteBodies(md).filter((n) => n.at >= 0).length, md);
  });
}

for (const [where, md, isNote] of READ_OTHERWISE) {
  test(`noteBodies reads a definition ${where} otherwise than Pandoc`, needsTool('pandoc'), () => {
    assert.equal(pandocNotes(md) > 0, isNote, md);
    assert.equal(noteBodies(md).some((n) => n.label === 'a'), !isNote, md);
  });
}
