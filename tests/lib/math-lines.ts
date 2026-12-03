// tests/lib/math-lines.ts — drafts where `$...$` math meets a line break in a
// list, a definition list, a line block, a footnote or a block quote.
//
// Pandoc splits a list into its items, a definition list into its
// definitions, a line block into its lines and a footnote block into its
// notes before it reads any inline markup, and reads a block quote's text,
// its `>` marks taken off, as a draft of its own. Inside one of those, math
// runs on across any line that is not blank: a line that looks like a nested
// list item, a `|` line, a rule or a fence is text of the same paragraph
// there. Every draft below was read by Pandoc 3.1.3, which cites `k` in each
// one but those of DOLLAR_NOT_IN_ITEM_CODE. The prose test checks the grammar
// against these readings without Pandoc; the parity test checks them against
// Pandoc itself.

// Pandoc reads `$x ... y$` as one formula: the `$` after `y` closes it and
// opens nothing, so `[@k]` is a citation. Read as two `$` signs, the second
// would open math that hides `[@k]`.
const RUNS_ON = '$, and [@k] for n$ more';

/** Drafts whose math runs on to the next line, as Pandoc reads them. */
export const MATH_RUNS_ON = [
  `Glossary\n:   The bound is $x\n    + y${RUNS_ON}`,
  `Term\n\n:   The cost is $x\n    + y${RUNS_ON}`,
  `- The cost is $x\n  + y${RUNS_ON}`,
  `- a\n  more $x\n  + y${RUNS_ON}`,
  `-   a $x\n    + y${RUNS_ON}`,
  `1. a $x\n   2. y${RUNS_ON}`,
  `Term\n:   first $x\n   : y${RUNS_ON}`,
  `Term\n:   para\n    - item $x\n    - y${RUNS_ON}`,
  `Term\n:   first $x\n    | y${RUNS_ON}`,
  `| a $x\n  y${RUNS_ON}`,
  `- a $x\n  | y${RUNS_ON}`,
  `- a $x\n  - b\n  - y${RUNS_ON}`,
  `Term\n: - a $x\n  - y${RUNS_ON}`,
  `- Term\n  : def $x\n    - y${RUNS_ON}`,
  `[^1]: a $x\n    + y${RUNS_ON}\n\nText[^1]`,
  `A. Smith wrote $x\n+ y${RUNS_ON}`,
  `- a $x\nA. y${RUNS_ON}`,
  `-\ta $x\n\t+ y${RUNS_ON}`,
  `Term\n:   first\n    second $x\n    : y${RUNS_ON}`,
  `- a\n  b $x\n  : y${RUNS_ON}`,
  `- a\n\n  para $x\n  - y${RUNS_ON}`,
  `Term\n:   first $x\nTerm2 y${RUNS_ON}`,
  // A block that opens with `:` is a paragraph where no term or definition
  // stands one blank line above it.
  `:   a $x\n    : y${RUNS_ON}`,
  `# Head\n\n:   def $x\n    : y${RUNS_ON}`,
  `Term\n\n\n:   def $x\n    : y${RUNS_ON}`,
  // Nor where the block above is no definition list: a paragraph of two
  // lines or more, with a `:` line or not, a fenced code block, a list, a
  // block quote, a rule or a raw HTML block. A block at the margin is out of
  // any list above it, after any number of blank lines.
  `line1\nline2\n: x\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `line1\nline2\n~ x\n\n~   def $x\nmore\n~ y${RUNS_ON}`,
  `para\nTerm\n: d1\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `\`\`\`\n: x\n\`\`\`\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `~~~\n: x\n~~~\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `- a\n  : x\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `- a\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `+ c\n    indented\n\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `> quote\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `***\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `----\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `<div>\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  `<!-- note -->\n\n:   def $x\nmore\n: y${RUNS_ON}`,
  // A backslash takes the line break with it, past a blank line too, where
  // the next line is a definition's text.
  `- a $x\\\n  + y${RUNS_ON}`,
  `Term\n:   def $x \\\n\n    y${RUNS_ON}`,
  `a $x \\\n\ny${RUNS_ON}`,
  // A block quote is read as a draft of its own, as at top level: its lines,
  // a lazy line without `>` included, are one paragraph, an item's or a
  // definition's, up to a `>` line with nothing after it, and a later `>`
  // with text after it is text of that paragraph.
  `> - a $x\n>   y${RUNS_ON}`,
  `> a $x\nb y${RUNS_ON}`,
  `> a $x\n> >\n> y${RUNS_ON}`,
  `> a $x\n>> - y${RUNS_ON}`,
  `> > a $x\n> - y${RUNS_ON}`,
  `> a $x\n> | y${RUNS_ON}`,
  `> Term\n> : a $x\n>   - y${RUNS_ON}`,
  `> - a\n>\n> b $x\n> - y${RUNS_ON}`,
  `> - a\n>\n>   b $x\n>   - y${RUNS_ON}`,
  `> a\n>\nb $x\n> - y${RUNS_ON}`,
  `- > a $x\n  > - y${RUNS_ON}`,
  `> a $x \\\n>\n> y${RUNS_ON}`,
  // A fence under a line of a paragraph in a block quote is text of that
  // paragraph, so math runs on across it.
  `> a $x\n> ~~~\n> b\n> ~~~\n> y${RUNS_ON}`,
  `> a $x\n> \`\`\`\n> b\n> \`\`\`\n> y${RUNS_ON}`,
];

// Pandoc ends the math at the line break, so `[@k]` is a citation and the
// `$` after `y`, before a space, opens nothing. Read as one formula, the
// math would hide `[@k]`.
const ENDED = ' [@k] y$ more';

/**
 * Drafts whose math ends at the line break, as Pandoc reads them: the next
 * line opens a sibling list item, definition, line or note, or the line with
 * the `$` is a definition's term.
 */
export const MATH_ENDS = [
  `- a\n  + b $x\n  + c${ENDED}`,
  `- a $x\n + c${ENDED}`,
  `-   a $x\n   + c${ENDED}`,
  `Term\n:   - item $x\n    - c${ENDED}`,
  `Term\n:   first $x\n  : c${ENDED}`,
  `Term\n:   first $x\n    : c${ENDED}`,
  `- a $x\n  : c${ENDED}`,
  `- a\n  + b\n  more $x\n  + c${ENDED}`,
  `| a $x\nc${ENDED}`,
  `| a $x\n- c${ENDED}`,
  `- | a $x\n  c${ENDED}`,
  `Term\n:   | a $x\n    | c${ENDED}`,
  `- - a $x\n  - c${ENDED}`,
  `[^1]: a $x\n[^2] c${ENDED}\n\nText[^1]`,
  `- a $x\n(@) c${ENDED}`,
  `-\ta $x\n  + c${ENDED}`,
  `a) a $x\nb) c${ENDED}`,
  `- a\n\n  para one\n  - b $x\n  - c${ENDED}`,
  `- a\n\n  para $x\n- c${ENDED}`,
  `Term\n:   first $x\nTerm2\n:   c${ENDED}`,
  `Term\n\n:   def1\n\n    more\n\n:   def2 $x\n    : c${ENDED}`,
  `Term\n :   - a $x\n      a) c${ENDED}`,
  // A block that opens with `:` one blank line under a definition list, or
  // under a line Pandoc reads as a term, continues the list.
  `Term\n: d1\n\n:   def $x\nmore\n: c${ENDED}`,
  `Term\n: d1\nTerm2\n: d2\n\n:   def $x\nmore\n: c${ENDED}`,
  `:   a\n: b\n\n:   def $x\nmore\n: c${ENDED}`,
  `<span>Term</span>\n\n:   def $x\nmore\n: c${ENDED}`,
  `<div>Term</div>\n\n:   def $x\nmore\n: c${ENDED}`,
  `\`\`\`\n\n:   def $x\nmore\n: c${ENDED}`,
  `\`\`\`\n: x\n\n:   def $x\nmore\n: c${ENDED}`,
  `===\n\n:   def $x\nmore\n: c${ENDED}`,
  `- a\n\n  Term\n\n  :   def $x\n  more\n  : c${ENDED}`,
  // A note at the margin after a list is out of the list.
  `- a\n\n[^1]: a $x\n[^2] c${ENDED}\n\nText[^1]`,
  // But not into the next item, nor, past a blank line, into a line
  // indented less than an item's, a definition's or a line's text.
  `- a $x\\\n- c${ENDED}`,
  `- a $x \\\n\nc${ENDED}`,
  `Term\n:   def $x \\\n\n  c${ENDED}`,
  `| a $x \\\n\n  c${ENDED}`,
  // In a block quote, as at top level: its list items, definitions and
  // lines split it, a `>` line with nothing after it ends a paragraph, and
  // a line with fewer `>` than a nested quote's and nothing after them ends
  // that quote, past a backslash too.
  `> - a $x\n> - c${ENDED}`,
  `>- a $x\n>- c${ENDED}`,
  `   > 1. a $x\n   > 2. c${ENDED}`,
  `> - a $x\n- c${ENDED}`,
  `> - a $x\n>\n> - c${ENDED}`,
  `> Term\n> : a $x\n> : c${ENDED}`,
  `> Term\n>\n> : a $x\n> : c${ENDED}`,
  `Term\n\n> : a $x\n> : c${ENDED}`,
  `> | a $x\n> | c${ENDED}`,
  `> a $x\n>\n> c${ENDED}`,
  `> a $x\n>\nc${ENDED}`,
  `> > a $x\n>\n> > c${ENDED}`,
  `> > a $x \\\n>\n> > c${ENDED}`,
  `> - a\n>\n>   b $x\n> - c${ENDED}`,
  `- > - a $x\n  > - c${ENDED}`,
  // A lazy line loses the spaces before its text, so an indented item there
  // is a sibling, and one that then opens with `>` ends the quote.
  `> - a $x\n  - c${ENDED}`,
  `> a $x\n    > c\n${ENDED.trimStart()}`,
  `> a $x\n\t> c\n${ENDED.trimStart()}`,
  // In a block quote, a heading, a rule and a fenced code block are blocks
  // of their own, so the line under one opens a block: a term, or a list.
  `> # H\n> a $x\n> :${ENDED}`,
  `> ## H\n> Term $x\n> :${ENDED}`,
  `> ---\n> Term $x\n> :${ENDED}`,
  `> ***\n> - a $x\n> -${ENDED}`,
  `> ~~~\n> b\n> ~~~\n> Term $x\n> :${ENDED}`,
  // An item with no text after its marker takes its text from the next
  // line, a lazy one too, which opens a block there: a term ends the math.
  `> - \n:   $x\n:${ENDED}`,
  `> -\n:   $x\n:${ENDED}`,
  `> - \n> :   $x\n> :${ENDED}`,
  `> - \nTerm $x\n:${ENDED}`,
  `1. \n:   $x\n:${ENDED}`,
];

/**
 * Drafts whose `$` stands in an indented code block in a list item, a
 * definition or a note: after a blank line, a line indented four columns
 * past the item's text is code, so the `$` opens no math, and Pandoc cites
 * `k` in the paragraph under it.
 */
export const DOLLAR_IN_ITEM_CODE = [
  '- a\n\n      code $x\n  [@k] y$ more',
  '- a\n\n      code $x\n\n  [@k] y$ more',
  '- a\n\n  b\n\n      code $x\n  [@k] y$ more',
  '- a\nlazy\n\n      code $x\n  [@k] y$ more',
  '- a\n\n  > q\n\n      code $x\n  [@k] y$ more',
  '1. a\n\n       code $x\n   [@k] y$ more',
  '1. a\n\n       code $x\n\n       more code\n   [@k] y$ more',
  '-   a\n\n        code $x\n    [@k] y$ more',
  '-\ta\n\n\t\tcode $x\n    [@k] y$ more',
  '- a\n\n  - b\n\n        code $x\n    [@k] y$ more',
  '- a\n  - b\n\n        code $x\n    [@k] y$ more',
  'Term\n:   def\n\n        code $x\n    [@k] y$ more',
  '[^1]: note\n\n        code $x\n    [@k] y$ more\n\nText[^1]',
  // After a blank line, a block indented less than the text of every item,
  // definition and note of the list ends the list, so a line four columns
  // in under it is code at the margin.
  '-   a\n\n  Out of the list.\n\n      code $x\n  [@k] y$ more',
  '1.  a\n\n   Out of the list.\n\n      code $x\n   [@k] y$ more',
  '-   a\n\n  Out of the list.\n\n    code $x\n  [@k] y$ more',
  '- a\n  - b\n\n Out of the list.\n\n     code $x\n [@k] y$ more',
  'Term\n:   def\n\n  Out of the list.\n\n      code $x\n  [@k] y$ more',
  '[^1]: note\n\n  Out of the note.\n\n      code $x\n  [@k] y$ more\n\nText[^1]',
];

/**
 * Drafts whose `$` stands in a fenced code block in a block quote or a list
 * item: Pandoc reads a quote's or an item's text as a draft of its own, so
 * a fence that opens a block there opens a code block however far in the
 * item's text stands, and a lazy line in it is code too. The `$` opens no
 * math, and Pandoc cites `k` under the closer.
 */
export const DOLLAR_IN_SPLIT_FENCE = [
  '> ~~~\n> code $x\n> ~~~\n> [@k] y$ more',
  '> ```\n> code $x\n> ```\n> [@k] y$ more',
  '> ~~~ {.python}\n> code $x\n> ~~~\n> [@k] y$ more',
  '> ~~~~\n> code $x\n> ~~~\n> ~~~~\n> [@k] y$ more',
  '> text\n>\n> ~~~\n> code $x\n> ~~~\n> [@k] y$ more',
  '> > ~~~\n> > code $x\n> > ~~~\n> > [@k] y$ more',
  '> - a\n>\n>   ~~~\n>   code $x\n>   ~~~\n>   [@k] y$ more',
  '- > ~~~\n  > code $x\n  > ~~~\n  > [@k] y$ more',
  '> ~~~\ncode $x\n> ~~~\n> [@k] y$ more',
  '> ~~~\n> code $x\n~~~\n> [@k] y$ more',
  '-   ~~~\n    code $x\n    ~~~\n    [@k] y$ more',
  '1.  ~~~\n    code $x\n    ~~~\n    [@k] y$ more',
  '-   a\n\n    ~~~\n    code $x\n    ~~~\n    [@k] y$ more',
];

/**
 * Drafts whose indented line in a list item is no code block: it is
 * indented less than four columns past the item's text (a tab is four
 * columns), so Pandoc reads one formula from its `$` that hides `[@k]`. The
 * last is the plan's own draft, whose `y$` Pandoc reads as an opener.
 */
export const DOLLAR_NOT_IN_ITEM_CODE = [
  '- a\n\n     code $x\n  [@k] y$ more',
  '- a\n\n\tcode $x\n  [@k] y$ more',
  '- a\n  - b\n\n      code $x\n  [@k] y$ more',
  '- a\n\n      code $x\n  y$, and [@k] for n$ more',
];

/** Display math in a definition: one formula, with nothing typed in it, and `[@k]` before it. */
export const DISPLAY_MATH_IN_DEFINITION = 'Norm\n:   For every vector [@k],\n    $$\n    |x| \\le 10.0001/n\n    $$';

/**
 * Drafts with a quotation after math that runs on in a definition (`$a + b$`)
 * and a formula in brackets later (`($n$ ...)`): read as two `$` signs, the
 * second would open math up to the `$n`, hiding the quotation and `[@islands]`.
 */
export const quotationAfterMathInDefinition = (q: string): string[] => [
  `Glossary\n:   The bound is $a\n    + b$, and the authors write "${q}" [@islands], a bound ($n$ points) that holds.`,
  `Glossary\n:   The bound is $a\n    - b$. The authors write "${q}" [@islands] for sets ($n \\ge 3$).`,
];

// Typed citations a drafter might leave in the text: a bare DOI, a volume
// and its pages and a numeric marker, closed by a `y$` that opens nothing.
const typedAfter = (doi: string): string => `in ${doi}, 12(3), 45-67 and [1] it holds y$ here.`;

/**
 * Drafts in which a `$` opens no formula that Pandoc 3.1.3 reads: math in a
 * block quote ends at the next item of a list or the next definition there,
 * or at a `>` line with nothing else on it, and a `$` in a fenced code block
 * in a block quote, or in an indented code block in a list item or under
 * one, is code. Each prints `doi`, a volume and its pages and a numeric
 * marker as text after it; read as one formula, the `$` signs would hide all
 * three. In a block quote that text is a quotation (`quoted`), and a numeric
 * marker in a quotation is read as the source's own wherever the math ends,
 * so there only the DOI and the pages show where the math ended.
 */
export const TYPED_AFTER_ENDED_MATH: ReadonlyArray<{ shape: string; md: string; doi: string; quoted: boolean }> = [
  { shape: 'a list in a block quote', md: `> - A bound $x\n> - ${typedAfter('10.9999/q1')}`, doi: '10.9999/q1', quoted: true },
  { shape: 'a blank `>` line', md: `> A bound $x \\big\n>\n> ${typedAfter('10.9999/b8')}`, doi: '10.9999/b8', quoted: true },
  { shape: 'an indented code block in a list item', md: `- A list\n\n      code $x\n  ${typedAfter('10.9999/c1')}`, doi: '10.9999/c1', quoted: false },
  { shape: 'a definition list in a block quote', md: `> Term\n> : A bound $x\n> : ${typedAfter('10.9999/d1')}`, doi: '10.9999/d1', quoted: true },
  { shape: 'a fenced code block in a block quote', md: `> ~~~\n> code $x\n> ~~~\n> ${typedAfter('10.9999/f1')}`, doi: '10.9999/f1', quoted: true },
  {
    shape: 'an indented code block under a list a paragraph ended',
    md: `-   A list\n\n  A paragraph after it.\n\n      code $x\n  ${typedAfter('10.9999/c2')}`,
    doi: '10.9999/c2',
    quoted: false,
  },
];
