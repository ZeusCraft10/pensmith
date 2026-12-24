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

/** The notes of `md` as [label, text, where it is read], the text as it stands between its marks. */
function read(md: string): Array<[string | null, string, number]> {
  return noteBodies(md).map((n) => [n.label, md.slice(n.start, n.end), n.at]);
}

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
