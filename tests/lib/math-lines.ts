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
  // An ATX heading is no definition's term: Pandoc reads headings first,
  // and math in one runs on into the line under it.
  `# The bound $x\n: y${RUNS_ON}`,
  `> # The bound $x\n> : y${RUNS_ON}`,
  `-\n# The bound $x\n: y${RUNS_ON}`,
  `> [^1]: * * *\n> > # The bound $x\n> > : y${RUNS_ON}\n\nText[^1]`,
  // A note's label ends the note above, and the line opens a block: with a
  // definition under it, it is a term, so a later line that opens with a
  // note's label is in the definition.
  `> [^1]: A note.\n> [^2]: Term\n> : A definition $x\n> [^3] y${RUNS_ON}\n\nText[^1]`,
  `> [^1]: a\n[^2]: b\n: c $x\n[^3]\ny${RUNS_ON}\n\nText[^1][^2]`,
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
  // A `#` line is an ATX heading only at its block's own column. One or
  // more columns in, at the margin or in a block quote, a definition's text
  // or a note's text (`[^1]:` takes four spaces after it, or none), it is
  // paragraph text, so a list marker under it is text of that paragraph.
  ` # H\n- a $x\n- y${RUNS_ON}`,
  `>  # H\n> - a $x\n> - y${RUNS_ON}`,
  `Term\n:    # H\n     - b $x\n     - y${RUNS_ON}`,
  `Term\n:     # H\n      - b $x\n      - y${RUNS_ON}`,
  `[^1]:  # H\n    - b $x\n    - y${RUNS_ON}\n\nText[^1]`,
  `[^1]:     # H\n    - b $x\n    - y${RUNS_ON}\n\nText[^1]`,
  // A rule with a setext underline under it is a heading's text, so the
  // line under the underline opens a paragraph, which a list marker under
  // it does not end.
  `>***\n    -\n$x\n- y${RUNS_ON}`,
  `> ***\n> -\n> $x\n> - y${RUNS_ON}`,
  // An item with nothing after its marker reads its later lines in from the
  // column right after the marker, so a `:` three columns past that is text
  // of the item's paragraph, not a definition.
  `>-\n$x\n>     : y${RUNS_ON}`,
  `-\n$x\n    : y${RUNS_ON}`,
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
  // A `#` line at its block's own column is a heading: `[^1]:` takes four
  // spaces after it, and a quote one space after its `>`.
  `[^1]:    # H\n    - b $x\n    - c${ENDED}\n\nText[^1]`,
  `> # H\n> - a $x\n> - c${ENDED}`,
  // A heading or a rule with a setext underline under it is a heading of
  // two lines, so the line under the underline opens a block.
  `> # H\n> -\n> - a $x\n> - c${ENDED}`,
  `> ***\n> ==\n> - a $x\n> - c${ENDED}`,
  `> ***\n> --\n> Term $x\n> :${ENDED}`,
  `- ***\n  -\n  - a $x\n  - c${ENDED}`,
  // Pandoc reads a heading and a definition list before a note, so a
  // `[^1]:` line with a setext underline or a definition under it is a
  // heading's text or a term.
  `> [^1]: a\n> -\n> - b $x\n> - c${ENDED}\n\nText[^1]`,
  `> [^1]: a\n> : b $x\n> : c${ENDED}\n\nText[^1]`,
  `[^1]: a\n: b $x\n: c${ENDED}\n\nText[^1]`,
  // A note in a block quote is split off as at the margin.
  `> [^1]: a $x\n> [^2] c${ENDED}\n\nText[^1]`,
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
  // A definition under a list item's one-line text is in the item: code is
  // four columns past the item's text, or eight past it in the definition.
  '- a\n:   b\n\n   p\n\n       code $x\n   [@k] y$ more',
  ' * a\n\n    b\n:    a\n\n           code $x\n   [@k] y$ more',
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
  // Only the items still open count: once a later item's text stands
  // further in than an earlier one's (`9.` then `10.`, `- a` then `-   b`),
  // a block indented less than the later item's text is out of the list.
  '1. a\n\n   b\n\n10. c\n\n   Out of the list.\n\n       code $x\n   [@k] y$ more',
  '- a\n-   b\n\n  Out of the list.\n\n      code $x\n  [@k] y$ more',
  '* a\n\n * b\n\n  Out of the list.\n\n      code $x\n  [@k] y$ more',
];

/**
 * Drafts whose `$` stands in a fenced code block in a block quote or a list
 * item: Pandoc reads a quote's or an item's text as a draft of its own, so
 * a fence that opens a block there opens a code block however far in the
 * item's text stands, and a lazy line in it is code too. The `$` opens no
 * math, and Pandoc cites `k` under the closer. The last few hold an
 * indented code block instead, which opens under a heading, a rule or a
 * code block as after a blank line.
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
  // A note in a block quote reads its text as a draft of its own too.
  '> [^1]: ~~~\n>     code $x\n>     ~~~\n>     [@k] y$ more\n\nText[^1]',
  '> [^1]:  ~~~\n>     code $x\n>     ~~~\n>     [@k] y$ more\n\nText[^1]',
  // Right under a heading, a rule or a code block's last line, there or
  // at the margin under a setext heading, a line four columns in is an
  // indented code block, a blank line in it and all.
  '> # H\n>     code $x\n> [@k] y$ more',
  '> ***\n>     code $x\n> [@k] y$ more',
  '> ***\n> -\n>     code $x\n> [@k] y$ more',
  '> # H\n>     code $x\n>\n>     more $z\n> [@k] y$ more',
  '- # H\n      code $x\n  [@k] y$ more',
  '> ~~~\n> a\n> ~~~\n>     code $x\n> [@k] y$ more',
  '[^1]: A heading\n-\n    code $x\n[@k] y$ more',
];

/**
 * Drafts whose indented line in a list item is no code block: it is
 * indented less than four columns past the item's text (a tab is four
 * columns), so Pandoc reads one formula from its `$` that hides `[@k]`. The
 * fourth is the plan's own draft, whose `y$` Pandoc reads as an opener.
 */
export const DOLLAR_NOT_IN_ITEM_CODE = [
  '- a\n\n     code $x\n  [@k] y$ more',
  '- a\n\n\tcode $x\n  [@k] y$ more',
  '- a\n  - b\n\n      code $x\n  [@k] y$ more',
  '- a\n\n      code $x\n  y$, and [@k] for n$ more',
  // A list item that opens a definition's or a note's text has its text two
  // columns past the definition's, so the line is four in from neither.
  'Term\n:   - a\n\n        code $x\n      [@k] y$ more',
  'Term\n: - a\n\n        code $x\n      [@k] y$ more',
  '[^1]: - a\n\n        code $x\n      [@k] y$ more\n\nText[^1]',
  // A note's label in an item's paragraph opens no note: the item is still
  // the one the lines after the blank stand in.
  ' * a\n [^1]: b\n\n   c\n\n      code $x\n   [@k] y$ more',
  // A definition under a term in a list item is in the item, wherever its
  // marker stands (Pandoc reads the line on lazily), and its text stands
  // four columns past the item's: a line after a blank one six columns in
  // is in the item, nine in is in the definition, and neither is code.
  ' * a\n\n    b\n:    a\n\n   p\n\n      code $x\n   [@k] y$ more',
  ' * a\n\n    b\n:    a\n:    c\n\n   p\n\n      code $x\n   [@k] y$ more',
  ' * a\n\n    b\n:    a\n\n         code $x\n   [@k] y$ more',
];

/**
 * Drafts where a list-marker line continues a note or a definition with no
 * blank line before it (a lazy line). Pandoc keeps every such line in the
 * note or the definition, so the line ends only the list items above it:
 * the paragraph after the blank line, four columns in, is the note's or
 * the definition's text, and Pandoc cites `k` there. The list the line opens
 * stands in the note's text, so its item's text is four columns further in
 * than the line's own (`  10. a` has its text at column 10), and a line
 * after a blank one is in the item, or code in it, from there; `[@c]` stands
 * where Pandoc reads code.
 */
export const LAZY_ITEM_IN_NOTE = [
  '[^1]: - b\n10.  a\n\n    More [@k] text.\n\nText[^1]',
  '[^1]: A note.\n\n    - a point\n10.  b\n\n    More text [@k].\n\nText[^1]',
  'Term\n:   - b\n10.  a\n\n    More [@k] text.',
  'Term\n:   A def.\n\n    - a point\n10.  b\n\n    More text [@k].',
  '[^1]: - b\n1.   x\n\n    More [@k] text.\n\nText[^1]',
  '[^1]: - b\n-    x\n\n    More [@k] text.\n\nText[^1]',
  '[^1]: - b\n 10. x\n\n    More [@k] text.\n\nText[^1]',
  '[^1]: - b\n  - c\n10.  a\n\n    More [@k] text.\n\nText[^1]',
  '[^1]: - b\n10.  a\n\n         item [@k] text.\n\nText[^1]',
  '[^1]: - b\n10.  a\n\n             code [@c] text.\n\n    More [@k].\n\nText[^1]',
  '[^1]: - b\n  10. a\n\n         x [@c]\n\n    y [@k]\n\nText[^1]',
  '[^1]: - b\n  10. a\n\n          x [@k]\n\nText[^1]',
  'Term\n:   - b\n10.  a\n\n         item [@k] text.',
  'Term\n:   - b\n10.  a\n\n             code [@c] text.\n\n    More [@k].',
  '- x\n\n  Term\n  :   - b\n  10.  a\n\n      More [@k] text.',
  // A list marker in a note's paragraph is text: it opens no list there.
  '[^1]: Note.\n10.  c\n\n         x [@c]\n\n    More [@k].\n\nText[^1]',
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

/** A draft whose typed citations (typedAfter) a `$` must not hide. */
export interface TypedCitations {
  shape: string;
  md: string;
  doi: string;
  /** The typed citations stand in a block quote, as a quotation. */
  quoted: boolean;
  /**
   * They stand in a note whose label is in a block quote: Pandoc prints the
   * note's text where the note is cited, out of any quotation.
   */
  printedUnquoted?: true;
}

/**
 * The keys of the RAW_CITATION rows verify gives typed citations: the DOI,
 * the volume and its pages and, out of a block quote, the numeric marker. In a block quote
 * the typed citations are a quotation, whose numeric markers are the
 * source's own: no `[1]` row there is that rule, not a sign of where the math
 * ended, which the DOI's and the pages' rows show. With Pandoc (`pandoc`),
 * a quotation is one Pandoc prints as one, so the numeric marker of a note
 * Pandoc prints out of the quote (`printedUnquoted`) gives a row too.
 */
export const typedRows = ({ doi, quoted, printedUnquoted }: TypedCitations, pandoc = false): string[] =>
  quoted && !(pandoc && printedUnquoted) ? [doi, '12(3), 45-67'] : [doi, '12(3), 45-67', '[1]'];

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
export const TYPED_AFTER_ENDED_MATH: readonly TypedCitations[] = [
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
  {
    shape: 'an indented code block under a list whose later item stands further in',
    md: `1. A list\n\n   b\n\n10. c\n\n   A paragraph after it.\n\n       code $x\n   ${typedAfter('10.9999/c3')}`,
    doi: '10.9999/c3',
    quoted: false,
  },
  {
    shape: 'a fenced code block in a note in a block quote',
    md: `> [^1]: ~~~\n>     code $x\n>     ~~~\n>     ${typedAfter('10.9999/f2')}\n\nText[^1]`,
    doi: '10.9999/f2',
    quoted: true,
    printedUnquoted: true,
  },
];

// The same typed citations right after a `$` that closes a formula Pandoc
// runs on across a line break: read as an opener, it would make math of
// them up to the `w$`.
const typedAfterClose = (doi: string): string => `z, in ${doi}, 12(3), 45-67 and [1] it holds, w$ here.`;

/**
 * Drafts in which Pandoc 3.1.3 reads one formula from `$x` across a line
 * break to `y$`: the `#` line above is no heading, as it stands one column
 * or more in (at the margin, in a block quote, a definition's text or a
 * note's text), a rule above is a setext heading's text, or an item with no
 * text reads its later lines from the column right after its marker. Each
 * prints `doi`, a volume and its pages and a numeric marker after the `y$`;
 * read as ending at the line break, the math would leave that `$` to open a
 * formula that hides all three. `quoted` is as in TYPED_AFTER_ENDED_MATH.
 */
export const TYPED_AFTER_RUN_ON_MATH: readonly TypedCitations[] = [
  { shape: 'a `#` line one column in at the margin', md: ` # H\n- a $x\n- y$${typedAfterClose('10.9999/h1')}`, doi: '10.9999/h1', quoted: false },
  { shape: 'a `#` line one column into a block quote', md: `>  # H\n> - a $x\n> - y$${typedAfterClose('10.9999/h2')}`, doi: '10.9999/h2', quoted: true },
  {
    shape: "a `#` line one column into a definition's text",
    md: `Term\n:    # H\n     - b $x\n     - y$${typedAfterClose('10.9999/h3')}`,
    doi: '10.9999/h3',
    quoted: false,
  },
  {
    shape: "a `#` line two columns into a note's text",
    md: `[^1]:  # H\n    - b $x\n    - y$${typedAfterClose('10.9999/h4')}\n\nText[^1]`,
    doi: '10.9999/h4',
    quoted: false,
  },
  { shape: 'a rule with a setext underline in a block quote', md: `> ***\n> -\n> $x\n> - y$${typedAfterClose('10.9999/h5')}`, doi: '10.9999/h5', quoted: true },
  { shape: 'an item with no text in a block quote', md: `>-\n$x\n>     : y$${typedAfterClose('10.9999/h6')}`, doi: '10.9999/h6', quoted: true },
];

/**
 * Drafts whose typed citations (typedAfter) stand in a note's or a
 * definition's paragraph after a list-marker line that continues it with no
 * blank line before it: Pandoc keeps that line in the note or the
 * definition, so it prints all three as text in the paragraph. Read as out
 * of the note, the paragraph would be an indented code block that hides them.
 */
export const TYPED_IN_LAZY_NOTE: readonly TypedCitations[] = [
  { shape: 'a note', md: `[^1]: - b\n10.  a\n\n    More text, ${typedAfter('10.9999/l1')}\n\nText[^1]`, doi: '10.9999/l1', quoted: false },
  { shape: 'a definition', md: `Term\n:   - b\n10.  a\n\n    More text, ${typedAfter('10.9999/l2')}`, doi: '10.9999/l2', quoted: false },
  {
    shape: 'a note whose list follows a blank line',
    md: `[^1]: A note.\n\n    - a point\n10.  b\n\n    More text, ${typedAfter('10.9999/l3')}\n\nText[^1]`,
    doi: '10.9999/l3',
    quoted: false,
  },
];

/** A draft whose typed citations Pandoc prints as text, and the keys of the RAW_CITATION rows they must give. */
export interface TypedInMisreadBlock {
  shape: string;
  md: string;
  rows: readonly string[];
}

// A volume and its pages, a numeric marker and a typed entry, closed by a
// `y$`, and with `entry` in place of a Vancouver entry.
const typedKinds = (entry = 'Ghost G. Title. J Things. 2020;4(1):11-20.'): string =>
  `in Ghost Monthly 12(3), 45-67 and [1], or ${entry} y$ here.`;

/**
 * Drafts in shapes the grammar still reads differently from Pandoc 3.1.3
 * (README "Known limits"): it takes the `$x` for math that runs on to the
 * `y$`, where Pandoc ends the block first (an indented code block in a block
 * quote after a blank line there, a table of one column, a fenced code block
 * after a blank line in a note, an indented code block under a setext
 * heading in a list item) and prints the typed citations after it as text.
 * The grammar alone reports none of them; Pandoc's own prose is what must
 * block them. In a block quote they are a quotation, whose numeric marker is
 * the source's own; a note's text is no part of the quotation its mark
 * stands in, so there the numeric marker blocks too. So does one typed
 * between guillemets there, which the grammar read in no quotation, though
 * the draft quotes a marker of the same text elsewhere, and one beside a
 * code span that holds the same marker after a backslash, which escapes
 * nothing in code.
 */
export const TYPED_IN_MISREAD_BLOCK: readonly TypedInMisreadBlock[] = [
  {
    shape: 'an indented code block in a block quote, after a blank line there',
    md: `> A quoted line.\n>\n>     code $x\n> ${typedKinds()}`,
    rows: ['12(3), 45-67', '2020;4(1):11-20'],
  },
  { shape: 'a table of one column', md: `A bound $x\n---\n${typedKinds()}`, rows: ['12(3), 45-67', '[1]', '2020;4(1):11-20'] },
  {
    shape: 'a numeric marker in a table of one column, beside a backslash and a bracket in a code span',
    md: 'The pattern `\\[1]` matches a marker.\n\nA bound $x\n---\nin [1] it holds y$ here.',
    rows: ['[1]'],
  },
  {
    shape: 'a numeric marker between guillemets in a table of one column, beside one the draft quotes',
    md: 'They write « as [1] shows » there.\n\nA bound $x\n---\nas shown in «[1]» y$ here.',
    rows: ['[1]'],
  },
  {
    shape: 'a fenced code block after a blank line in a note',
    md: `Text[^1].\n\n[^1]: A note.\n\n    ~~~\n    code $x\n    ~~~\n    ${typedKinds()}`,
    rows: ['12(3), 45-67', '[1]', '2020;4(1):11-20'],
  },
  {
    shape: 'a fenced code block after a blank line in a note whose mark stands in a block quote',
    md: `> A quoted line.[^1]\n\n[^1]: A note.\n\n    ~~~\n    code $x\n    ~~~\n    ${typedKinds()}`,
    rows: ['12(3), 45-67', '[1]', '2020;4(1):11-20'],
  },
  {
    shape: 'an indented code block under a setext heading in a list item',
    md: `- A heading\n  ---\n      code $x\n  ${typedKinds('Ghost, *Phantom Letters*, vol. 3, pp. 1-10.')}`,
    rows: ['12(3), 45-67', '[1]', 'vol. 3, pp. 1-10'],
  },
];

/**
 * Drafts whose DOI holds a bracket the draft escapes, in shapes of
 * TYPED_IN_MISREAD_BLOCK: the grammar takes the DOI for part of a formula,
 * and Pandoc prints it as text with the escapes dropped. An escaped bracket
 * says that an author and year, a numeric marker or a volume is text; an
 * identifier is one whatever its brackets, as in a draft, where only code
 * says it is text. Pandoc's own prose must block it.
 */
export const ESCAPED_DOI_IN_MISREAD_BLOCK: readonly TypedInMisreadBlock[] = [
  {
    shape: 'a DOI with escaped round brackets in a table of one column',
    md: 'A bound $x\n---\nin 10.1016/S0140-6736\\(15\\)60692-4 it holds y$ here.',
    rows: ['10.1016/S0140-6736(15)60692-4'],
  },
  {
    shape: 'a DOI with escaped round brackets in an indented code block in a block quote',
    md: '> A quoted line.\n>\n>     code $x\n> in 10.9999/ab\\(1\\)c it holds y$ here.',
    rows: ['10.9999/ab(1)c'],
  },
  {
    shape: 'a DOI with escaped square brackets in a fenced code block after a blank line in a note',
    md: 'Text[^1].\n\n[^1]: A note.\n\n    ~~~\n    code $x\n    ~~~\n    in 10.9999/ab\\[1\\]c it holds y$ here.',
    rows: ['10.9999/ab[1]c'],
  },
];

/**
 * Typed citations spelled so that the grammar alone reports none of them
 * (README "Known limits"), though Pandoc 3.1.3 prints each as the citation
 * it is: a page range or a marker's range typed with `--`, which Pandoc
 * prints as a dash; a no-break space typed as `\ `, `&nbsp;` or a backslash
 * line break between an author and the year; a bracket typed as a
 * character reference; an author and year with emphasis in the name (`et
 * al.` in italics); a reference list in a block quote; a reference heading
 * with attributes or in emphasis; entries numbered `#.`, `(1)`, `a.` or
 * `(@)`, or in a list that is nested, in a block quote or in a note; a
 * marker or a volume in emphasis, which Pandoc prints run together with the
 * rest; an entry that holds a code span, which stands in the row as `…`.
 * Pandoc's own prose is what must block them. A case the grammar
 * comes to read as Pandoc does is no limit any more: take it out of this
 * list and out of the README's.
 */
export const TYPED_AS_ONLY_PANDOC_READS: readonly TypedInMisreadBlock[] = [
  { shape: 'a page range and a range of markers typed with `--`', md: 'As 12(3), 45--67 shows, with [2--4].', rows: ['12(3), 45–67', '[2–4]'] },
  {
    shape: 'a no-break space typed as `\\ ` or `&nbsp;`, or a backslash line break, between an author and the year',
    md: 'As Smith\\ (2020) and Doe&nbsp;(2019) show, as does Roe\\\n(2018).',
    rows: ['Smith (2020)', 'Doe (2019)', 'Roe (2018)'],
  },
  { shape: 'a bracket typed as a character reference', md: 'See &#91;1&#93; and &lpar;Smith, 2020&rpar;.', rows: ['[1]', '(Smith, 2020)'] },
  {
    shape: 'an author and year with emphasis in the name',
    md: 'Smith *et al.* (2020) found it, as others did (Doe *et al.*, 2019).',
    rows: ['Smith et al. (2020)', '(Doe et al., 2019)'],
  },
  {
    shape: 'a reference list in a block quote',
    md: '> ## References\n>\n> - Smith, John. Ghost Title. Phantom Press, 2020.',
    rows: ['## References', '- Smith, John. Ghost Title. Phantom Press, 2020.'],
  },
  { shape: 'a reference heading with attributes', md: '## References {#refs}\n\nSee the list.', rows: ['## References'] },
  { shape: 'a reference heading in emphasis', md: '## *References*\n\nSee the list.', rows: ['## References'] },
  {
    shape: 'entries numbered `#.`, `(1)`, `a.` or `(@)`',
    md: [
      '#. Smith, John. Ghost Title. Phantom Press, 2020.',
      '(1) Doe, Jane. Other Title. Phantom Press, 2019.',
      'a. Roe, Paul. Third Title. Phantom Press, 2018.',
      '(@) Poe, Edgar. Fourth Title. Phantom Press, 2017.',
    ].join('\n\n'),
    rows: [
      '- Smith, John. Ghost Title. Phantom Press, 2020.',
      '- Doe, Jane. Other Title. Phantom Press, 2019.',
      '- Roe, Paul. Third Title. Phantom Press, 2018.',
      '- Poe, Edgar. Fourth Title. Phantom Press, 2017.',
    ],
  },
  {
    shape: 'an entry in a list that is nested, in a block quote or in a note',
    md: [
      '- Works on islands.',
      '    - Doe, Jane. Nested Title. Phantom Press, 2019.',
      '> - Roe, Paul. Quoted Title. Phantom Press, 2018.',
      'More text.[^1]',
      '[^1]: - Poe, Edgar. Noted Title. Phantom Press, 2017.',
    ].join('\n\n'),
    rows: ['- Doe, Jane. Nested Title. Phantom Press, 2019.', '- Roe, Paul. Quoted Title. Phantom Press, 2018.', '- Poe, Edgar. Noted Title. Phantom Press, 2017.'],
  },
  {
    shape: 'an entry numbered `#.` with an escaped bracket in it',
    md: '#. Smith, John. Ghost \\(Title\\). Phantom Press, 2020.',
    rows: ['- Smith, John. Ghost (Title). Phantom Press, 2020.'],
  },
  { shape: 'a marker and a volume in emphasis', md: 'See [*1*] and *Ghost Monthly*, *12*(3), 45-67.', rows: ['[1]', '12(3), 45-67'] },
  {
    shape: 'an entry that holds a code span',
    md: '- Smith, John. Analysis of `foo`. Phantom Press, 2020.',
    rows: ['- Smith, John. Analysis of …. Phantom Press, 2020.'],
  },
];
