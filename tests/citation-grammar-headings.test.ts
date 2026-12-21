// tests/citation-grammar-headings.test.ts — headingsOf reads the headings of a
// draft the way Pandoc does.
//
// compile moves a draft's headings under the section's title, and it found
// only the `#` ones. A heading may also be one line of text over a line of `=`
// or `-`, and that form is easy to take for a rule, a table or a paragraph's
// last line. Where Pandoc is installed, the reading is compared with Pandoc's
// own on a corpus of drafts; a line it reads as text is never moved.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { headingsOf } from '../bin/lib/citation-grammar.js';
import { PANDOC_READER } from '../bin/lib/pandoc.js';
import { needsTool } from './lib/export-fixture.js';

interface PandocNode { t: string; c?: unknown }

/** The plain text of Pandoc's inlines. */
function plainText(inlines: PandocNode[]): string {
  return inlines.map((n) => {
    if (n.t === 'Str') return n.c as string;
    if (n.t === 'Space' || n.t === 'SoftBreak') return ' ';
    if (n.t === 'Code') return (n.c as [unknown, string])[1];
    if (['Strong', 'Emph'].includes(n.t)) return plainText(n.c as PandocNode[]);
    return '';
  }).join('');
}

/** Level and text of the headings Pandoc reads in `md`, at its margin or in a div, which the grammar reads blocks of as it does at the margin. */
function pandocHeadings(md: string): Array<[number, string]> {
  const r = spawnSync('pandoc', [...PANDOC_READER, '-t', 'json'], { input: md, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const walk = (blocks: Array<{ t: string; c: unknown }>): Array<[number, string]> =>
    blocks.flatMap((b): Array<[number, string]> => {
      if (b.t === 'Div') return walk((b.c as [unknown, Array<{ t: string; c: unknown }>])[1]);
      if (b.t !== 'Header') return [];
      const [level, , inlines] = b.c as [number, unknown, PandocNode[]];
      return [[level, plainText(inlines)]];
    });
  return walk((JSON.parse(r.stdout) as { blocks: Array<{ t: string; c: unknown }> }).blocks);
}

const CORPUS: Array<[string, string]> = [
  ['atx', '# One\n\nText.\n\n## Two ##\n\n### Three\n'],
  ['setext', 'Background\n==========\n\nText.\n\nMethods\n-------\n\nMore.\n'],
  ['one-character underline', 'Head\n=\n\nHead two\n-\n\nText.\n'],
  ['no blank line after', 'Head\n====\ntext right after\n\nHead two\n---\nmore\n'],
  ['two lines of text', 'A paragraph\nof two lines\n=====\n\nText.\n'],
  ['indented text', '  Head\n====\n\nText\n  ----\n'],
  ['emphasis and code', '**Bold** and `code`\n---\n\nText.\n'],
  ['after a rule and a comment', 'Text.\n\n----\n\n<!-- c -->\nHead\n===\n'],
  ['after a fence', '```\ncode\n====\n```\nHead\n===\n'],
  ['after a definition', '[a]: http://x\nHead\n===\n'],
  ['in a fence', '```\nHead\n====\n```\n\n~~~\n# not\n~~~\n'],
  ['in a list item', '- item\n====\n\nText.\n\n- more\n\n  Head\n  ====\n\nEnd\n-\n'],
  ['in a quote', '> Head\n> ====\n\nText\n===\n'],
  ['a table', 'Col  Two\n---  ---\nx    y\n\n| a | b |\n|---|---|\n| c | d |\n'],
  ['a rule', 'Text\n\n----\n\nHead\n---\n'],
  ['numbered text', '1. Introduction\n===============\n\nText.\n\nA. Head\n---\n'],
  ['two underlines', 'Head\n===\n====\n\nText\n'],
  // Pandoc reads a line of `=` as text, so the lines round it are text too.
  ['a line of equals signs above', '=\nHead\n===\n\n# A heading\n'],
  // A line of dashes above a line of text opens a table, and under a paragraph of more lines it is text.
  ['headings one under another', 'Head\n---\nHead two\n---\n# Head three\nHead four\n===\nHead five\n===\n\nText\n'],
  ['dashes above a line of text', '---\nHead\n---\ntext\n'],
  ['dashes under a paragraph', 'a\nb\n---\nHead\n===\n\nc\nd\n---\n\n# A heading\n'],
  ['a mark under a div', '::: note\n# H\ntext\n:::\n\n::: note\n\n# One\n\nTwo\n===\n\n:::\n\n<div>\n## Three\n</div>\n'],
  ['a mark after a rule, a definition and a heading', '[a]: http://x\n# One\n## Two\n\n----\n# Three\n'],
];

for (const [name, md] of CORPUS) {
  test(`headingsOf reads ${name} as Pandoc does`, needsTool('pandoc'), () => {
    const found = headingsOf(md).map((h): [number, string] => [h.level, plainText([{ t: 'Str', c: h.text.replace(/\*\*|`/g, '') }])]);
    const expected = pandocHeadings(md).map(([level, text]): [number, string] => [level, text]);
    assert.deepEqual(found, expected, md);
  });
}

// Pandoc reads a `#` line under a line of paragraph text as text, and the
// offline writer, which reads each line alone, as a heading. compile moves it
// as one, so that no line but the paper's title is left at level 1.
test('headingsOf reads a "#" line that continues a paragraph, which Pandoc reads as text', () => {
  const md = 'Text.\n# Later\nMore.\n\n```\n# code\n```\n\n$$\n# math\n$$\n';
  assert.deepEqual(headingsOf(md).map((h) => [h.level, h.text]), [[1, 'Later']]);
});

test('headingsOf says where each heading stands and how it is written', () => {
  const md = 'Setext\n======\n\ntext\n\n## Atx ##\n\nLast\n--';
  assert.deepEqual(headingsOf(md), [
    { start: 0, end: 13, level: 1, text: 'Setext', setext: true },
    { start: 21, end: 30, level: 2, text: 'Atx', setext: false },
    { start: 32, end: md.length, level: 2, text: 'Last', setext: true },
  ]);
  assert.equal(md.slice(21, 30), '## Atx ##');
  assert.equal(md.slice(32), 'Last\n--');
});
