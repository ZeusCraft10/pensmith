// tests/section-labels.test.ts — a section's footnote and link labels are its
// own in the compiled paper.
//
// Sections are written and verified one at a time, so each numbers its notes
// from [^1]. Pandoc keeps the last definition of a label for the whole
// document, so two sections joined as they stood exported one section's claim
// under the other section's note and source. compile writes each label a
// section defines in that section's own form before it joins the drafts.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withOwnLabels } from '../bin/lib/section-labels.js';

/** One section's text, numbered `n`, with its own labels. */
const own = (text: string, n = 2): string => withOwnLabels([{ n, text }])[0]!;

test('each section\'s note labels take its number, in marks and definitions alike', () => {
  const [one, two] = withOwnLabels([
    { n: 1, text: 'A claim.[^1] Another.[^b]\n\n[^1]: First note [@k, p. 2].\n\n[^b]: Second note.\n' },
    { n: 2, text: 'A third.[^1]\n\n[^1]: A note of section two.\n' },
  ]);
  assert.equal(one, 'A claim.[^1-1] Another.[^1-b]\n\n[^1-1]: First note [@k, p. 2].\n\n[^1-b]: Second note.\n');
  assert.equal(two, 'A third.[^2-1]\n\n[^2-1]: A note of section two.\n');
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
  // An inline link, a span, an inline note, code and an escape are not links to the label.
  for (const line of ['[src](https://x.example)', '[src]{.mark}', 'A note^[src] here', '`[src]` in code', '\\[src] escaped']) {
    assert.equal(out(line), line, line);
  }
  // A link to a label defined in no section, or only in another, stays as typed.
  assert.equal(own('See [the data][other] and [other].\n'), 'See [the data][other] and [other].\n');
  // Nor is a definition in a code block one.
  assert.equal(own('See [src].\n\n```\n[src]: https://one.example\n```\n'), 'See [src].\n\n```\n[src]: https://one.example\n```\n');
});

test('no label a section types can be one written for another section: the dash is doubled until none can', () => {
  // Section 1 types the text [^2-1], which has no note there.
  const [one, two] = withOwnLabels([
    { n: 1, text: 'A stray mark [^2-1] and an interval [2-4].\n' },
    { n: 2, text: 'A claim.[^1] See [4].\n\n[^1]: The note.\n\n[4]: https://two.example\n' },
  ]);
  assert.equal(one, 'A stray mark [^2-1] and an interval [2-4].\n');
  assert.equal(two, 'A claim.[^2--1] See [4][2--4].\n\n[^2--1]: The note.\n\n[2--4]: https://two.example\n');
});
