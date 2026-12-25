// tests/citation-grammar-pandoc-parity.test.ts — the grammar reads citations
// the way Pandoc does.
//
// The export renders citations with Pandoc, and the verifier checks the keys
// the grammar reads. If the two disagreed, a citation Pandoc renders could go
// unchecked. For a corpus of drafts, the keys of every `Cite` node in
// `pandoc -t json` must match the grammar's keys in order, and every
// quotation Pandoc reads (a `Quoted` or `BlockQuote` node) must be one the
// grammar finds where Pandoc reads it (the verifier's own cross-check). The corpus covers what used to hide prose from the grammar:
// code spans across paragraphs, unclosed and invalid fences, escaped
// backticks, indented code, list items, link destinations, autolinks, raw
// HTML and math. Where the grammar cannot tell what Pandoc does with a line
// break (a span that runs on past one), it reads more than Pandoc, never
// less: those drafts check only that every key Pandoc reads is read. Pandoc's
// own prose is read for citations typed as text too (Pass 1): on a corpus
// of every kind, and of text that only looks like one, it finds none the
// grammar does not report, and where the grammar still reads a draft
// differently it finds the ones the grammar misses.
//
// Needs Pandoc. It skips where Pandoc is missing, and the export CI lane sets
// PENSMITH_REQUIRE_EXPORT_TOOLS=1, which turns a missing Pandoc into a failure.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import { findCitations, findQuotes, findRawCitations, findUnparseableCitations } from '../bin/lib/citation-grammar.js';
import { compareReadings, readWithPandoc } from '../bin/lib/verify/pandoc-reading.js';
import { citedWithinRows } from '../bin/lib/verify/check-text.js';
import { parseBibForPass1, runPass1, type Pass1Options } from '../bin/lib/verify/pass1.js';
import { withOwnLabels } from '../bin/lib/section-labels.js';
import { decodeEntities } from '../bin/lib/csl-html.js';
import { namedEntities } from '../bin/lib/html-entities.js';
import { needsTool } from './lib/export-fixture.js';
import {
  ADDRESSES_AFTER_A_CARET, CLOSED_ATTRIBUTE_FENCES, EXAMPLE_LISTS, EXAMPLE_LISTS_READ_AS_CITATIONS, FAILED_FENCES, FAILED_FENCES_OF_TEXT, FAILED_FENCES_READ_AS_TEXT, KEYS_AFTER_A_NOTE, KEYS_CUT_SHORT, KEYS_THAT_ONLY_LOOK_DEFINED,
  MARKERS_UNDER_A_QUOTE_LINE, NOTE_MARKS_KEPT, NOTE_MARKS_LEFT_OUT, NOTE_MARKS_PRINTED, UNCLOSED_ATTRIBUTE_FENCES,
} from './lib/citation-text-forms.js';
import { mapPool } from './lib/map-pool.js';
import {
  AFTER_A_RULE, CITATION_COUNTS, PLACE_AUTHOR_ENTRIES, PLACES, PLACES_DRAFT, PROSE_LIST_ITEMS, PROSE_LISTS_DRAFT, REFERENCE_LIST_ITEMS, SOURCES_THEN_FINDINGS, SOURCES_THEN_FINDINGS_SETEXT, STATISTICS,
  STATISTICS_DRAFT, VOLUME_ENTRIES,
} from './lib/typed-reference-forms.js';
import { pandocAst, pandocRead } from './lib/pandoc-ast.js';
import {
  DISPLAY_MATH_IN_DEFINITION, DOLLAR_IN_ITEM_CODE, DOLLAR_IN_SPLIT_FENCE, DOLLAR_NOT_IN_ITEM_CODE, LAZY_ITEM_IN_NOTE, MATH_ENDS, MATH_RUNS_ON,
  ESCAPED_DOI_IN_MISREAD_BLOCK, quotationAfterMathInDefinition, TYPED_AS_ONLY_PANDOC_READS, TYPED_IN_MISREAD_BLOCK, type TypedInMisreadBlock,
} from './lib/math-lines.js';

/** The words of an AST node's text, with citations and code left out. */
function astWords(n: unknown): string[] {
  if (Array.isArray(n)) return n.flatMap(astWords);
  if (n === null || typeof n !== 'object') return [];
  const node = n as { t?: string; c?: unknown };
  if (node.t === 'Str') return [String(node.c)];
  if (node.t === 'Cite' || node.t === 'Code' || node.t === 'CodeBlock' || node.t === 'Math' || node.t === 'RawInline') return [];
  return Object.values(node).flatMap(astWords);
}

const wordsOf = (s: string): string => s.split(/[^\p{L}\p{N}]+/u).filter(Boolean).join(' ').toLowerCase();

/** The words of every quotation Pandoc reads in `md`: each `Quoted` and `BlockQuote` node. */
function pandocQuotes(md: string): string[] {
  const out: string[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { for (const x of n) walk(x); return; }
    if (n === null || typeof n !== 'object') return;
    const node = n as { t?: string; c?: unknown };
    if (node.t === 'Quoted') out.push(wordsOf(astWords((node.c as unknown[])[1]).join(' ')));
    if (node.t === 'BlockQuote') out.push(wordsOf(astWords(node.c).join(' ')));
    for (const v of Object.values(node)) walk(v);
  };
  walk(pandocAst(md));
  return out.filter(Boolean);
}

/**
 * The quotations Pandoc reads in `md` that the grammar does not find where
 * Pandoc reads them, as the verifier's cross-check compares the two readings
 * (one or two quoted words are a term, which Pass 3 does not check).
 */
async function quotesMissed(md: string): Promise<string[]> {
  return compareReadings(md, await readWithPandoc(md)).rows.map((r) => r.citekey);
}

/** The key of every citation in every Pandoc `Cite` node of `md`, in document order. */
function pandocKeys(md: string): string[] {
  const keys: string[] = [];
  const walk = (n: unknown): void => {
    if (Array.isArray(n)) { for (const x of n) walk(x); return; }
    if (n === null || typeof n !== 'object') return;
    const node = n as { t?: string; c?: unknown };
    if (node.t === 'Cite') {
      const [citations, inlines] = node.c as [Array<{ citationId: string }>, unknown];
      keys.push(...citations.map((c) => c.citationId));
      walk(inlines);
      return;
    }
    for (const v of Object.values(node)) walk(v);
  };
  walk(pandocAst(md));
  return keys;
}

/** Whether `sub` is `all` with some entries left out, in order. */
function isSubsequence(sub: readonly string[], all: readonly string[]): boolean {
  let i = 0;
  for (const x of all) if (x === sub[i]) i += 1;
  return i === sub.length;
}

const grammarKeys = (md: string): string[] => findCitations(md).flatMap((c) => c.items.map((i) => i.key));

const CORPUS = [
  // A bracket left open at a blank line is text.
  '[@a and @b\n\ntext ] c, [see @d; @e\n\n@f ].',
  'A [@zeta2020, p. 5] B [see @alpha2019; -@zeta2020, chap. 3] C [@doe99, pp. 33-35, 38-39 and *passim*].',
  'As @smith04 [p. 33] says, and @doe99 agrees. [-@solo] and [@a;@b] and [@a ;@b] and [ @a].',
  'Mail me@example.com. \\@escaped [@link](http://x) [text; @b] [@Vaswani2017:attn.v2] and @doe99.',
  'Keys: @a.b. @a_ @a- @a:b @ä2020 @a+b @a? @a/b @a%b @a&b @1234 @_under.',
  '`[@code]` and\n\n```\n[@fenced]\n```\n\nafter [@real].',
  'x [@doe99]. "quoted [@inner]" y. **[@bold]** and *@emph*.',
  '> block [@b1]\n> more @b2\n\n- item @li\n- item [@li2, ch. 2]',
  '| a | b |\n|---|---|\n| [@tab] | @tab2 |',
  'See @doe99 [p. 4; also @smith].',
  '[@a] [@b] and [@a, p. 3; @b, ch. 2] and [@a p. 3] and see [@a]: def.',
  'Not citations: foo@bar, [x@y], [see@y], [@] and [@ smith].',
  'Old style @Doe-99, @DOE_1999 and [@{weirdkey}] and @{braced.key}.',
  // Code spans end at a blank line; a stray backtick or a TeX quote is text.
  "A ``islands problem'' [@a] is a variant.\n\nThe \"made up quote\" [@b].\n\nThe ``visible'' variant [@c].",
  'Run the `--force flag [@a].\n\nLater [@b] and `code [@x]` here.',
  'a `x\r\n\r\ny` b [@k]\r\n',
  // Escapes, and runs of exactly as many backticks.
  'Escaped \\` tick [@a] and \\`more [@b]` here. Double \\\\`code [@c]` here.',
  '``a`b`` [@k] ``c`` and a ``x`` [@m] ` y and ```x [@n] and `y` [@o]',
  // Unclosed fences are text; a fence needs a valid info string.
  '```\nunclosed [@a]\n\nmore [@b]\n',
  '~~~\nunclosed [@a]\n',
  '```R``` is a language [@a] and more ```x [@b]```.\n',
  '~~~ R`x\nfoo [@a]\n~~~\n',
  '``` python\nfoo [@a]\n```\n\n```python {.x}\nfoo [@b]\n```\n\n~~~R~~~\nfoo [@c]\n~~~\n\n```{=latex}\nfoo [@d]\n```\n\nafter [@e]',
  '````\nfoo [@a]\n```\nstill [@b]\n````\n\n```\nfoo [@c]\n``` trailing\nstill [@d]\n```\n\nafter [@e]\n',
  // An info string Pandoc does not read opens a code span, which ends at the
  // next run as long in the paragraph; past a blank line there is none.
  '```{r, echo=FALSE}\nfoo [@a]\n```\n',
  ...['{r}', '{r setup, include=FALSE}', '{python}', 'python title="islands.py"', 'python linenums="1"', 'js filename']
    .map((info) => `Text [@z].\n\n\`\`\`${info}\nfoo [@a] and @lru_cache\n\`\`\`\n\nafter [@b]\n`),
  '```{r}\nfoo [@a]\n\nbar [@b]\n```\n',
  // An example list's label is no citation, before the list and after it,
  // unless a bracket holds it; a label no list defines is one.
  'Our examples follow [@islands].\n\n(@good) The cat sat on the mat.\n\nAs (@good) shows, the cat sat.\n',
  'As (@later) shows, and [@islands] says.\n\n(@later) The cat sat on the mat.\n',
  '(@good) The cat sat.\n\nSee [@good] and [see @good, p. 2] and (@ghost).\n',
  '@ex1. The cat sat.\n\n@ex2) The dog lay.\n\nAs @ex1 and (@ex2) show [@islands].\n',
  ...EXAMPLE_LISTS.map(([, draft]) => draft),
  // A backtick fence interrupts a paragraph; a tilde fence does not.
  'para line [@z]\n```\nfoo [@a]\n```\nafter [@b]\n',
  'para line [@z]\n~~~\nfoo [@a]\n~~~\nafter [@b]\n',
  // Indented code: after a blank line or a heading, not in a list, a footnote or a definition.
  'para\n\n    code [@k]\n\n    more code [@j]\n\nafter [@m]\n\n# H\n    code [@n]\n\npara\n\n\tcode [@o]\n',
  'para\n    lazy [@k]\n\npara\n\n    code [@j]\n   not code [@m]\n',
  '- a\n\n    para `x` [@k]\n\n1. item\n\n    cont [@j]\n\nafter\n\n    code [@m]\n',
  '[^1]\n\n[^1]: note\n\n    cont [@k]\n\nTerm\n\n:   def\n\n    cont [@j]\n',
  // Links, math, raw HTML and autolinks hold backticks that open nothing.
  '[t](http://x`y) more [@k] `z`\n\n$x`$ [@j] `y`\n\n<span title="`">t</span> [@m] `y`\n\n<!-- `x --> [@n] `y`\n\n<http://x/`y> [@o] `z`\n',
  '**`x** [@k] `y`\n\n[@a$a; @a] [@a$z; @a] and @b$c here',
  // @ in a URL that is not prose is not a citation; in a bare URL it is.
  'See <https://medium.com/@lab/dataset-release> and [notes](https://medium.com/@lab/1234 "title @tt") and ![i](https://x.org/@lab/a.png) now.',
  'See [n](<https://medium.com/@lab/x y>) and <a href="https://medium.com/@lab">x</a> and <img src="@lab.png">.\n\n[r]: https://medium.com/@lab/def "t @tt"\n',
  'See https://medium.com/@lab/bare now, and [notes](https://medium.com/@lab/1234)[@k] and [t](u) [@m].',
  // After a citation's key, or an @word that cites nothing (an example
  // reference), an @ opens a citation again; after an escaped @ it does not.
  'x@y@z w and .@a@b and 1@a@b and e.g.@dot@ahk y and x@y.z@w v and \\@esc@a@b@k [p. 4] and @a@b',
  // An @ in an autolink frees no @ after it; a comment block at the margin ends a list.
  '<https://x.org/@lab/x>x@y.z and - [@item] `z\n\n<!-- @r -->\n\n    [@indented] `y\n',
  // What stands before a narrative @.
  'x_@k y and @@j and x@@m and \\\\@n and x\\@o and .@p and e.g.@q and x…@r and 1@s and é@t.',
  // In a list a span stops at the next item; in a paragraph a marker line is text.
  '- a `x\n- y` b [@k] `z` c [@m] `\n',
  'a `x\n- y` b [@k] `z` c [@m] `\n',
  // A line block's lines are read one by one, so a span cannot cross them.
  '| `a | b |\n| c` [@k] | d |\n',
  // A run that closes nothing gives up one backtick, and the rest may open a span.
  '```x [@n] and `y` [@o] and two `` ticks\nand `@r` z and a `` b ` c [@k] ` d',
  // Citations whose prefix or suffix holds a quotation or typed text.
  '[@k, who write "every point is visible"] and @j [p. 4, "quoted words"] and [see "q" p. 4; @m].',
  // A locator naming a volume; a bracket with a part that cites no key is no
  // cluster, only the narrative @k inside it.
  '[@kant1781, vol. 2, p. 45] and @kant1781 [vol. 2, pp. 4-5] and [@k; Doe, 2019] and [@k, p. 3; see Doe, 2019].',
  // `$` signs in two list items, a definition or a line block are no math.
  '- Tickets cost $5 in the US [@k].\n- Doe (2019) found prices of 10$ in Europe [@m].\n',
  'Term $x [@k]\n:   see the bound$ here [@m].\n',
  '| $x [@k]\n| y$ [@m]\n',
  // Nor in two definitions of one term, with no blank line after the term.
  'Term\n:   first $x\n:   second [@k] y$ more\n',
  'Term\n~   first $x\n~   second [@k] y$ more\n',
  'Term\n:   first $x\n    lazy\n:   second [@k] y$ more\n',
  // Math runs on in an item or a definition across a line that only looks
  // like a nested item, a `|` line or a deeper `:` line, and ends where the
  // next sibling opens.
  ...MATH_RUNS_ON,
  ...MATH_ENDS,
  // A `$` in an indented code block in a list item, or in a fenced one in a
  // block quote or a list item, opens no math; one in a line indented less
  // is a paragraph's.
  ...DOLLAR_IN_ITEM_CODE,
  ...DOLLAR_IN_SPLIT_FENCE,
  ...DOLLAR_NOT_IN_ITEM_CODE,
  // A lazy list-marker line in a note or a definition ends only the items
  // above it, so the paragraph after it, four columns in, is the note's.
  ...LAZY_ITEM_IN_NOTE,
  `${DISPLAY_MATH_IN_DEFINITION}\n`,
  // A list marker or a note's label in a paragraph opens nothing, but in a
  // list item's (or a note's label in a note's), so the item, definition or
  // note above is the one a line after a blank stands in.
  '  [^1]: b\n  1.   a $u\n code [@k3]\n\n    [@k1] y$ more\n\nText[^1]',
  '[^1]: b\n\n    More.\n  -    b\n\n    [@k1] y$ more\n\n    code [@k3]\n\nText[^1]',
  '  10. [@k0]\n\n More.\n\n[^1]: [@k0]\n  10. [@k0]\n    code [@k3]\n         b y$\n\n     [@k1] y$ more\n\nText[^1]',
  '  [^1]: b\n  * a $u\n  -   a $u\n\n    [@k1] y$ more\n\n          code $x\n\nText[^1]',
  ' * a $u\n [^1]: [@k0]\n\n   [@k2]\n\n         d\n\n      code [@k3]\n\n   [@k2]\n\nText[^1]',
  '  1. a $u\n\n [^1]: a $u\n  1.   a\n\n     Para $v\n\n    code [@k3]\n   More.\n\n   More.\n\nText[^1]',
  // Nor at one four columns in or more that stands short of the item's text,
  // and a line that may only seem to be in a paragraph keeps what it may
  // open, so a line under it is not taken for code too soon.
  '1.   [@k0]\n  [@k2]\n    1. c\n\n         b y$\n\n       code [@k3]',
  ':    [@k0]\n\n    : d\n   1. c\n\n         [@k1] y$ more',
  ' :    [@k0]\n\n    More.\n - b\n\n    Para $v\n\n   code $x\n    d\n\n     [@k2]\n       b y$',
  // A definition under a term in a list item stays in the item, wherever its
  // marker stands.
  '  * b\n\n * a $u\n\n    b\n:    a\n         d\n\n   [@k2]\n  More.\n\n      code [@k3]',
];

// Drafts with a fenced code block in a block quote, under a paragraph of
// it, or an indented one under a heading of it. The grammar reads the
// code's text into the quote's quotation, which Pandoc's leaves out, so the
// cross-check reports Pandoc's quotation as one the grammar does not read,
// and verify blocks. A case the grammar comes to read as Pandoc does fails
// below; drop it from this list then.
const QUOTE_WITH_FENCE = [
  '> text\n>\n> ~~~\n> code $x\n> ~~~\n> [@k] y$ more',
  '> - a\n>\n>   ~~~\n>   code $x\n>   ~~~\n>   [@k] y$ more',
  '> # H\n>     code $x\n> [@k] y$ more',
  '> # H\n>     code $x\n>\n>     more $z\n> [@k] y$ more',
];

// Drafts where a code span runs on past a line break. Pandoc reads it as
// code; the grammar, which cannot always tell a paragraph from a table row
// or a line block, reads it as prose. It may read more keys, never fewer. A
// case the grammar comes to read exactly as Pandoc does still passes here;
// move it to CORPUS then.
const READS_MORE = [
  'a `x [@k]\ny` b',
  '```\nfoo [@a]\n    ```\n\nafter [@b]\n',
  'para `x\n```\ncode [@a]\n```\ny` z [@b] and `w`\n',
  '| a | b |\n|---|---|\n| ``Yes\'\' | [@k] |\n| ``No\'\' | [@m] |\n',
  // An HTML comment block, then a tilde fence: which ~~~ closes which?
  '<\n\n<!-- @r -->\n~~~\n[see @a; @b]\n\n@c,\n\n(\n\n~~~\n@tilde\n~~~\n\nafter [@d]',
  // A tilde fence right after a list item, which Pandoc pairs before the last one.
  "'s t u'\n\nT\n\n:   d `e\n\n<!-- `@r -->\n    [l]\n- }\n~~~\n@W,\n> [l]\n\n> quoted [@bq] `w\n\n[-@q4, chap. 3]\n```\n*\"emph\"*\n```\n@P7,\n# [@k, who write \"quoted words\"]\n\n~~~\n@tilde\n~~~",
  // A fence opened in a list item and closed outside it.
  '- item one\n\n  ```\n  code [@a]\n```\nafter [@b]\n```\n',
  // After emphasis closes, Pandoc reads an @ as part of a word.
  '*x*@k y and **x**@m z',
];

// Quotations Pandoc reads, in every form a draft writes one.
const QUOTE_CORPUS = [
  'Use `a\nb "c` then ("every lattice point is visible from the origin") [@k].',
  'They wrote *"every point is visible here"* [@k].',
  'They wrote **"every point is visible here"** [@k].',
  'They wrote _"every point is visible here"_ [@k] and ~~"struck words here"~~.',
  'They wrote:"every point is visible here" [@k] and —"after a dash" too.',
  'They wrote “every point is visible here” [@k] and \'single words here\' too.',
  '- > every point is visible here [@k]\n',
  '1. > every point is visible here [@k]\n',
  '- item\n\n    > every point is visible here [@k]\n',
  '[@k, who write "every point is visible here"]',
  '@k [p. 4, "quoted words in the suffix"] and [@a; @m, p. 4 "quoted"].',
  '> A block quote of its own.\n> On two lines [@k].\n\nThen prose.',
  // After strikeout, raw HTML, a bracket, a superscript or code, a ' opens a
  // quotation, even before `s`.
  "~~old~~'s editors noted it, and the authors' data [@k].",
  "<i>Nature</i>'s editors noted it, and the authors' data [@k].",
  "(UNESCO)'s editors noted it, and the authors' data [@k].",
  "x^2^'s value is known, and the authors' data [@k].",
  "`code`'s output is known, and the authors' data [@k].",
  // A `*` opened in a link's text, alt text, a note or a bracket does not
  // close after it, nor across list items, a heading, a definition, a rule, a
  // fence or a table's cells; a `$` does not across list items or cells, and
  // display math ends no word. Each ' here opens a quotation.
  "See [the *survey](https://example.org) and the authors*'every point is visible here' [@k].",
  "See ![the *survey](img.png) and the authors*'every point is visible here' [@k].",
  "A note^[see *the survey] and the authors*'every point is visible here' [@k].",
  "[see *a @j] b*'every point is visible here' [@k].",
  "- *a\n- b*'every point is visible here' [@k].",
  "# A *head\nb*'every point is visible here' [@k].",
  "Term *a\n:   b*'every point is visible here' [@k].",
  "*a\n***\nb*'every point is visible here' [@k].",
  "*a\n```\ncode\n```\nb*'every point is visible here' [@k].",
  "| h | i |\n|---|---|\n| *a | b*'every point is visible here' [@k] |\n",
  "Head1    Head2\n-------- --------\n*a       b*'every point is visible here' [@k]\n",
  "--- ---\n*ab b*'every point is visible here' [@k]\n--- ---\n",
  "-------------------\nHead1    Head2\n-------- --------\n*a       b*'every point is visible here' [@k]\n\n*c       d*'every other point is visible' [@k]\n-------------------\n",
  "+-----+------------------------------------------+\n| h   | i                                        |\n+=====+==========================================+\n| $a  | b$'every point is visible here' [@k]     |\n+-----+------------------------------------------+\n",
  "The bound $$n^2$$'every point is visible here' [@k].",
  "- $x\n- y$'every point is visible here' [@k].",
  "--- ---\n$ab b$'every point is visible here' [@k]\n--- ---\n",
  // A single quote mark opens before a bracket, an ellipsis, a digit,
  // emphasis, a link or other punctuation, straight or curly.
  "They claim '[e]very point is visible here' [@k].",
  'They claim ‘[e]very point is visible here’ [@k].',
  "They claim '...every point is visible here' [@k].",
  'They claim ‘…every point is visible here’ [@k].',
  "They found '40 per cent of points are visible' [@k].",
  'They found ‘40 per cent of points are visible’ [@k].',
  "They claim '*every* point is visible here' [@k].",
  'They claim ‘_every_ point is visible here’ [@k].',
  "They claim '[every point](https://example.org) is visible here' [@k].",
  "They claim '(every) point is visible here' and '—every point is visible' [@k].",
  // `$` signs in two list items, or in two definitions of one term, are no math.
  '- Tickets cost $5 [@k].\n- They wrote "every point is visible here" at 10$ each [@k].',
  'Term\n:   first $x\n:   They wrote "every point is visible here" [@k] y$ more',
  'Term\n~   first $x\n~   They wrote "every point is visible here" [@k] y$ more',
  // Math that runs on in a definition, with a formula in brackets later.
  ...quotationAfterMathInDefinition('every point is visible here'),
  // Named entities, which Pandoc prints as their characters.
  'They wrote "the caf&eacute; and its na&iuml;ve &OElig;uvre are &frac12; visible &ndash; from &NotNestedLessLess; here &bogus; on" [@k].',
];

// Drafts with no quotation to Pandoc: a ' after a word that ends in closing
// emphasis, an abbreviation's full stop or math is an apostrophe, and so is
// the one in `authors'`. Read as a quotation from one to the other, either
// would be a false NOT_FOUND.
const NO_QUOTE_CORPUS = [
  "*Nature*'s editors noted the result, and the authors' proof is short [@k].",
  "_Nature_'s editors noted the result, and the authors' proof is short [@k].",
  "**Table 1**'s rows hold the counts, and the authors' data agree [@k].",
  "***Nature***'s editors noted it, and the authors' proof is short [@k].",
  "The U.S.'s economy grew, and the authors' data show it [@k].",
  "A Ph.D.'s worth of work went into it, and the authors' proof is short [@k].",
  "The graph $G$'s vertices are coloured, and the authors' proof is short [@k].",
  // Emphasis closes around a citation or a bracket in one inline context,
  // inside a link's text too, and math with a `|` in it ends a word.
  "*see [@j] here*'s editors noted it, and the authors' proof is short [@k].",
  "x *a [b] c*'s editors noted it, and the authors' proof is short [@k].",
  "[see *Nature*'s editors, and the authors' data](https://example.org) [@k].",
  "The norm $|x|$'s bound is tight, and the authors' proof is short [@k].",
];

// Drafts where Pandoc reads one single quotation the grammar reads as two:
// the ' inside the emphasis cannot close Pandoc's, and the ' after it is an
// apostrophe inside it. Pandoc's whole quotation is not one the grammar
// finds, but the words after the emphasis (the second string) must be
// inside a quotation the grammar finds, or a made-up quotation there would
// go unchecked.
const SPLIT_QUOTE_CORPUS: ReadonlyArray<readonly [string, string]> = [
  ["As 'the *survey' put it*'every point is visible here' [@k].", 'every point is visible here'],
  ["As ‘the *survey’ put it*'every point is visible here' [@k].", 'every point is visible here'],
  ["As 'the **survey' put it**'every point is visible here' [@k].", 'every point is visible here'],
  ["As 'the _survey' put it_'every point is visible here' [@k].", 'every point is visible here'],
  ["'Tis said in the U.S.'every point is visible here' [@k].", 'every point is visible here'],
  ["'tis the graph $G$'every point is visible here' [@k].", 'every point is visible here'],
  ["‘*In* the U.S.'every point is visible here' [@k].", 'every point is visible here'],
];

test('pandoc parity: the grammar reads the same keys as Pandoc on a fixed corpus', needsTool('pandoc'), () => {
  for (const md of CORPUS) assert.deepEqual(grammarKeys(md), pandocKeys(md), md);
});

// Brackets with a second `@` after a citation's key. Where Pandoc reads a
// citation within the citation there, a Pandoc export prints the inner one in
// place of the outer, or neither, and the grammar renders and lists only the
// first: each such bracket must be one the grammar reports, and no bracket
// Pandoc reads as citations side by side.
const SECOND_AT_IN_BRACKETS: readonly string[] = [
  '[@a, @b]', '[@a,@b]', '[@a and @b]', '[@a, see @b]', '[@a/@b]', '[@a&@b]', '[@a(@b)]', '[@a@b]', '[@a @b]', '[@a, -@b]', '[-@a, @b]',
  '[@a,\n@b]', '[@a, "@b"]', '[@a, ‘@b’]', '[@a, (@b)]', '[@a, {@b}]', '[@a, *@b*]', '[@a, _@b_]', '[@a, <@b>]', '[@a, <span>@b</span>]',
  '[@a, @{b}]', '[@a, &@b]', '[@a, x:@b]', '[@a, x-@b]', '[@a, x_@b]', '[@a, p. 3-@b]', '[@a, )@b]', '[@a, https://x.org/@b]', '[@a, \\\\@b]',
  '[see @b and @a]', '[see @b, and also @a, p. 3]', '[foo @b bar @a baz]', '[*@a*, @b]', '[@a, p. 3 @b]', '[@a, p. 3 and @b, p. 4]',
  '[@a; see @b and @c]', '[@a, @b@c]', '[@a, @a]', '[see @a, @a]',
  // The citation's brackets hold other brackets: the second key stands after one, or inside it.
  '[@a, p. 3 [emphasis added], and @b]', '[@a, see [the note] and @b]', '[see [x] @a, @b]', '[[x] @a and @b]', '[*see [x]* @a, @b]',
  '[@a, [@b]]', '[see [x @b] and @a]', '[@a [x] [y @b]]', '[@a, [x @b] y]', '[@a, [[x] @b]]', '[@a, ^[a note on @b]]',
  '[@a, [x](https://y.example) @b]', '[@a, [x]{.y}@b]', '[@a, p. 3 [sic]; @b, and @c]', '[-@a, [x] -@b]', '[note: [@a [x] @b] here]',
  '[@a, p. 3 [emphasis added],\nand @b]', '[@a, "[x]" @b]', '[@a, [x][y] @b]',
  // Read side by side: one key to each part, or an `@` that opens no citation.
  '[@a; @b]', '[@a, p. 3; @b]', '[@a,;@b]', '@a [p. 3, @b]', '@a [see @b]', '[@a]{.x @b}', '(@b) [@a]',
  '[@a, x@b]', '[@a, 10@b]', '[@a, x.@b]', '[@a, 1.@b]', '[@a, e.g.@b]', '[@a, é@b]', '[@a, cf. foo@b.org]', '[foo@b @a]', '[@a, \\@b]', '[@a, see\\@b]',
  '[@a, `@b`]', '[@a, $@b$]', '[@a, <b@c.org>]', '[@a, <https://x.org/@b>]', '[@a, [x](http://y/@b)]', '[@a, <!-- @b -->]', '[@a, @]', '[@a, @ b]',
  // The same with other brackets inside: an inner bracket with no key, a key
  // to each part, a bracket that cites nothing in one of its parts or is a
  // link's text, an escaped bracket, and a key right after an inner bracket,
  // where Pandoc reads no citation in the outer one.
  '[@a, p. 3 [emphasis added]]', '[see [x] and @a]', '[@a [x]; @b]', '[@a, [x]; [y] @b]', '[@a, [x] `@b`]', '[@a, [x] b@c.org]', '[@a, [x] \\@b]',
  '[x [y] z; @a, @b]', '[@a [x]; see below]', '[@a, [x]](http://y) and @b', '@a [p. 3 [x] @b]', '[@a, \\[x] @b]', '[see [x]@a, [y]@b]',
  '[@a, [sic]@b]', '[@a; [y]@b]', '[@a, [y]-@b]', '[[x]@a, @b]',
  // An inline note's brackets and a span's hold running text: the keys in
  // them are citations side by side, whatever other brackets stand there.
  '^[Compare @a [p. 5] with @b [p. 12].]', '^[See @a and @b for reviews.]', '^[As @a argues [and see @b].]', '^[See [@a] and @b.]', '^[@a and @b]',
  '^[@a, @b]', '^[@a and\n@b]', '^[see [@a; @b]]', '^[a ^[@a and @b] c]', '*^[@a and @b]*', '^[@a and @b]{.x}', '^[@a and @b](http://x.example)',
  '[see @a and @b]{.smallcaps}', '[@a and @b]{#id}', '[@a and @b]{}', '[@a and @b]{x', '[@a [x] @b]{.y}', '[see @a [x] and @b]{.y}', '^[x [see @a and @b]{.y} z]',
  '10^6^.^[See @a and @b.]', 'a^b^c^[@a and @b]', 'a\\^b^[@a and @b]', 'H~2~O^[@a and @b]', 'claim.^[See @a and @b.], and x^2^', '[x]^[@a and @b]',
  // A citation's own brackets inside a note, and brackets that are no note's
  // and no span's: the `^` closes a superscript or opens one around the
  // brackets, or is escaped, and a `{` after a space or a backslash opens no
  // attributes.
  '^[A note [@a, and @b] here.]', '^[[@a, @b]]', 'x^2^[@a and @b]', 'a^b^[@a and @b]', '^[x]^[@a and @b]', '^[x y]^[@a and @b]', '^[note].^[@a and @b]',
  '^[@a and @b]^', '^[See @a and @b.],^x^', '\\^[@a and @b]', '`a^`[@a and @b]', '[@a and @b] {.x}', '[@a and @b]\\{.x}',
];

// Brackets the grammar reads as citations side by side in which Pandoc reads
// a citation within a citation, by rules the grammar does not follow (a
// bracket that closes a citation's prefix, as in `[sic]@b]`). The verifier's
// row from Pandoc's own reading is what blocks these.
const WITHIN_ONLY_TO_PANDOC: readonly string[] = ['[@a, [sic]@b] here]', '[@a, [x]@b]]', '[[x]@a, \\[x] @b]'];

test('pandoc parity: a bracket in which Pandoc reads a citation within a citation is one the grammar reports, and no other is', needsTool('pandoc'), async () => {
  let within = 0;
  for (const cluster of SECOND_AT_IN_BRACKETS) {
    const md = `Text ${cluster} more.\n`;
    const grammar = grammarKeys(md);
    // The verifier's own reading of Pandoc, which holds the keys cited in a
    // citation's prefix and suffix too, and says which those are.
    const reading = await readWithPandoc(md);
    assert.equal(reading.status, 'read', cluster);
    if (reading.status !== 'read') continue;
    const reported = findUnparseableCitations(md).some((u) => u.inner !== undefined);
    // Pandoc reads a citation within a citation, or more citations than the
    // grammar renders (`[@a, _@b_]`, which it reads as two side by side).
    const differs = reading.citedWithin.length > 0 || reading.keys.length > grammar.length;
    assert.equal(reported, differs, `${cluster}\npandoc ${JSON.stringify(reading.keys)} within ${JSON.stringify(reading.citedWithin)}\ngrammar ${JSON.stringify(grammar)}`);
    // And the verifier adds no row of Pandoc's for a bracket the grammar reported.
    assert.deepEqual(citedWithinRows(md, reading), [], cluster);
    if (reported) within += 1;
  }
  assert.equal(within, 71, 'the corpus holds both kinds');
});

test("pandoc parity: a citation within a citation that only Pandoc reads is a blocking row of the verifier's", needsTool('pandoc'), async () => {
  for (const cluster of WITHIN_ONLY_TO_PANDOC) {
    const md = `Text ${cluster} more.\n`;
    assert.deepEqual(findUnparseableCitations(md).filter((u) => u.inner !== undefined), [], cluster);
    const rows = citedWithinRows(md, await readWithPandoc(md));
    assert.equal(rows.length, 1, cluster);
    assert.equal(rows[0]!.verdict, 'UNPARSEABLE', cluster);
    assert.match(rows[0]!.citekey, /^@[ab] inside the citation of @[ab]$/, cluster);
    assert.match(rows[0]!.reason, /\[@a; @b\]/, cluster);
  }
});

// Sections joined into one paper. Pandoc keeps one definition of a footnote
// or link label for a whole document, so compile writes the labels two
// sections share in each section's own form before it joins them
// (withOwnLabels). Each text here is a section; its twin holds the same labels
// with other notes and addresses, as a second section that numbers its notes
// from [^1] does.
const LABELLED_SECTIONS = [
  'A claim.[^1] Another.[^b]\n\n[^1]: First note [@k, p. 2].\n\n[^b]: First other note.\n',
  'A.[^q]\n\n> [^q]: First note in a quote.\n',
  'A.[^i] B.[^j]\n\n- [^i]: First note in an item.\n\n  [^j]: First note under it.\n',
  '[^1]: First note, defined above its mark.\n\nA mark after.[^1] And again.[^1]\n',
  'A.[^1]\n\n[^1]:\n    First note, its text on the next line.\n',
  'A.[^1]\n\n[^1]: First note.\n\n    Its second paragraph.\n\nB.[^2]\n\n[^2]: First note, the second.\n',
  'A[^1].\n\n[^1]: First note.\n[^2]: First note right under it.\n\nB[^2].\n',
  '   [^1]: First note, indented.\n\nA.[^1]\n',
  'Term\n:   A definition.[^1]\n\n    [^1]: First note in a definition.\n',
  '| a | b |\n|---|---|\n| x[^1] | [src] |\n\n[^1]: First note of a table.\n\n[src]: https://one.example/table\n',
  'Marks [^A] and [^a] differ by case.\n\n[^a]: First note.\n',
  'Code `[^1]` and math $x[^1]$ stay.[^1]\n\n```\n[^1]: not a note\n```\n\n    [^1]: indented code\n\n[^1]: First note.\n',
  'An escaped \\[^1] and a real one.[^1] A class [^a-z], and a mark with no note.[^9]\n\n[^1]: First note.\n',
  'See [the data][src], ![a chart][src], [src][], [SRC] and ![src]. Also [My  Label] and [x][my label].\n\n[src]: https://one.example/data "First"\n[My Label]: <https://one.example/label>\n',
  '[a][b][src] and x[^1][src]\n\n[src]: https://one.example\n[b]: https://one.example/b\n',
  'A link and then a note: fine [src][^1] and [SRC][^nowhere].\n\n[^1]: First note after a link.\n\n[src]: https://one.example\n',
  '[src](https://x.example) [src]{.mark} A note^[src] here, `[src]` in code, \\[src] escaped, [src]: text.\n\n[src]: https://one.example\n',
  'Link [text] [src] with a space, and [text]\n[src] over a line.\n\n[src]: https://one.example\n',
  'See [src] (paren), [src]\'s and [SRC][].\n\n[Src]: https://one.example \'First\'\n',
  'See [one][src].\n\n [src]: https://one.example\n  "First, on the next line"\n',
  'An image ![alt][img] and [![inner][img]][src].\n\n[img]: one.png\n[src]: https://one.example\n',
  'See [*emph* label] and [x][*emph* label].\n\n[*emph* label]: https://one.example\n',
  '- An item with [src].\n\n  [src]: https://one.example/item\n',
  '[src]: https://one.example/top\n\nSee [src], defined above.\n',
  // A link's text holds no link: a label inside it is printed as typed.
  '[see [src] here](https://x.example), [a [t][src] b](<https://y.example> "T") and [see [src] there][b]; but [see [src] yet][nowhere].\n\n[src]: https://one.example\n[b]: https://one.example/b\n',
  'A note^[with [src] in it], a span [with [src] in it]{.x}, an image ![with [src] in it](pic.png) and [![chart][src] in a link](https://x.example).\n\n[src]: https://one.example\n',
  // An image's label before a brace is still its label.
  'An image ![src]{width=50%}, a span [src]{.mark} and an escaped \\![src]{.mark}.\n\n[src]: one.png\n',
  // A definition right under a heading, a rule or a closed code block.
  'See [src] and [two].\n\n### First links\n[src]: https://one.example/heading\n\n* * *\n[two]: https://one.example/rule\n',
  'See [src].\n\n```\ncode\n```\n[src]: https://one.example/fence\n',
  // Tables whose cells Pandoc splits by position: the longer label takes the cell's spaces.
  'Site       Depth\n---------  -----\nfine[^1]   12\ncoarse     7\n\n[^1]: First note of a simple table.\n',
  'Site      Depth\n--------  -----\nfine[^1]  12\n\n[^1]: First note, flush against the next column.\n',
  'Site            Depth  Source\n--------------  -----  ----------\nfine            12     [src]\n[src]           7      [the data][src]\n\n[src]: https://one.example/table\n',
  'Site           Depth\n-------------  -----\na[^1] b[^1]       12\nEbb’s—[^1]      7\n\n[^1]: First note, twice in a cell and after a curly quote.\n',
  '-------   ------\nfine      12\nsilt[^1]  7\n-------   ------\n\n[^1]: First note of a table with no header.\n',
  '----------------------\nSite[^1]     Depth\n(name)       (m)\n------------ ---------\nfine         12\n\ncoarse[^1]   7\nsand\n----------------------\n\n[^1]: First note of a multiline table.\n',
  '+---------------+---------+\n| Site          | Depth   |\n+===============+=========+\n| fine[^1]      | 12      |\n+---------------+---------+\n| [src][]       | 7[^1]   |\n+---------------+---------+\n\n[^1]: First note of a grid table.\n\n[src]: https://one.example/grid\n',
  '> Site          Depth\n> ------------  -----\n> fine[^1]      12\n\n[^1]: First note of a quoted table.\n',
  '### First results\nSite       Depth\n---------  -----\n# 3        12\nfine[^1]   12\n\n[^1]: First note of a table right under a heading.\n',
  '### First sites   here\n----------------  -----\nfine[^1]          12\n----------------  -----\n\n[^1]: First note of a table with no header right under a heading.\n',
  '- An item.\n\n  Site       Depth\n  ---------  -----\n  fine[^1]   12\n\n[^1]: First note of a table in a list.\n',
  'Site     Depth\n-------- -----\nfine     12\n\nA paragraph after the table, long enough to cross its columns.[^1] More.\n\n---\n\n[^1]: First note under a table.\n',
  // A table typed as a code block, its rule indented too, is code to Pandoc: nothing in it is rewritten.
  'A table is typed so.[^1]\n\n    Site       Depth\n    ---------  -----\n    fine[^1]   12\n\n[^1]: First note beside a code block.\n',
  'A link to a label defined nowhere: [the data][other] and [other].\n',
];

// Tables with no room for the longer label: nothing compile could write
// would read as the section did, so it refuses (noRoom) and joins nothing.
const TABLES_WITH_NO_ROOM = [
  'Site     Depth\n-------- -----\nfine[^1] 12\n\n[^1]: First note.\n',
  'Site[^1]    Depth\n---------   -----\nfine        12\n\n[^1]: First note.\n',
  '+----------+-------+\n| fine[^1] | 12    |\n+----------+-------+\n\n[^1]: First note.\n',
];

// Table rows and headers that open with four or more spaces. Pandoc reads
// each as a line of its table, with the note or the link in it; read line by
// line it is an indented code block, where compile writes no label. Compile
// refuses these (noRoom): the mark would keep its typed form while its
// definition took the section's own.
const INDENTED_TABLE_ROWS: ReadonlyArray<[section: string, label: string, read: RegExp]> = [
  ['Site          Depth\n------------- -----\n      x[^1]   y\n\n[^1]: First note.\n', '[^1]', /"t":"Note"/],
  ['          Site[^1]  Depth\n------------------  -----\n              fine  12\n\n[^1]: First note in a header.\n', '[^1]', /"t":"Note"/],
  [
    '-------------------------\n     Site       Depth\n-------------- ---------\n     fine       12\n\n     coarse[^1] 7\n-------------------------\n\n[^1]: First note in a multiline table.\n',
    '[^1]', /"t":"Note"/,
  ],
  ['Site          Source\n------------- -----------\n      x       [src]\n\n[src]: https://one.example/table\n', '[src]', /"t":"Link"/],
];

// Definitions compile leaves as typed: Pandoc reads each as a definition, in
// a form withOwnLabels does not. Two sections that share such a label reach
// Pandoc with it defined twice, which Pandoc warns of and the export refuses.
const DEFINITIONS_LEFT_AS_TYPED = [
  'See [src].\n\n[src]:\n    https://one.example/next-line\n',
  'See [src].\n\n<div>\nx\n</div>\n[src]: https://one.example/under-html\n',
  'See [src].\n\nA heading\n---------\n[src]: https://one.example/under-setext\n',
  'See [src].\n\n    indented code\n[src]: https://one.example/under-code\n',
  'See [a\\]b].\n\n[a\\]b]: https://one.example/escaped\n',
  'See [Foo Bar].\n\n[foo\nbar]: https://one.example/two-lines\n',
  '> See [src].\n>\n> [src]: https://one.example/quoted\n',
];

/** The same section with other notes and addresses under the same labels. */
const twinOf = (section: string): string => section.replace(/First/g, 'Second').replace(/one\./g, 'two.');

/** Pandoc's blocks for `md` and what it warned of. A citation's number in the document is left out: it counts across sections. */
function pandocBlocks(md: string): { blocks: string; warnings: string } {
  const { blocks, warnings } = pandocRead(md);
  return { blocks: JSON.stringify(blocks).replace(/"citationNoteNum":\d+/g, '"citationNoteNum":0').slice(1, -1), warnings };
}

/** A section under its heading, as compile writes it. */
const under = (title: string, section: string): string => `## ${title}\n\n${section}\n`;

test('pandoc parity: joined with their own labels, two sections that share every label read as each reads alone', needsTool('pandoc'), () => {
  for (const section of LABELLED_SECTIONS) {
    const twin = twinOf(section);
    const { texts: [first, second], noRoom } = withOwnLabels([{ n: 1, text: section }, { n: 2, text: twin }]);
    assert.deepEqual(noRoom, [], section);
    const joined = pandocBlocks(under('One', first!) + under('Two', second!));
    assert.equal(joined.warnings, '', section);
    const alone = [pandocBlocks(under('One', section)).blocks, pandocBlocks(under('Two', twin)).blocks].filter(Boolean).join(',');
    assert.equal(joined.blocks, alone, `${section}\nwritten as\n${first}`);
  }
});

test('pandoc parity: the corpus of labelled sections fails when the sections are joined as typed', needsTool('pandoc'), () => {
  // Joined as typed, nearly every pair reads differently: the check above can tell.
  const differing = LABELLED_SECTIONS.filter((section) => {
    const twin = twinOf(section);
    const joined = pandocBlocks(under('One', section) + under('Two', twin));
    return joined.blocks !== [pandocBlocks(under('One', section)).blocks, pandocBlocks(under('Two', twin)).blocks].join(',');
  });
  assert.equal(differing.length, LABELLED_SECTIONS.length - 1, 'every section but the one that defines no label');
});

test('pandoc parity: a table with no room for a longer label reads otherwise once the label is longer, and compile is told so', needsTool('pandoc'), () => {
  for (const section of TABLES_WITH_NO_ROOM) {
    const twin = twinOf(section);
    const { noRoom } = withOwnLabels([{ n: 1, text: section }, { n: 2, text: twin }]);
    assert.deepEqual(noRoom.map((r) => `${r.n}:${r.label}`), ['1:[^1]', '2:[^1]'], section);
    // The same label two characters longer, with nothing else changed, is not the table the section held.
    const longer = (text: string, n: number): string => text.replaceAll('[^1]', `[^${n}-1]`);
    const typed = [pandocBlocks(under('One', section)).blocks, pandocBlocks(under('Two', twin)).blocks].join(',');
    const read = pandocBlocks(under('One', longer(section, 1)) + under('Two', longer(twin, 2))).blocks;
    assert.notEqual(read.replaceAll(/"[12]-1"/g, '"1"'), typed, section);
  }
});

test('pandoc parity: a label on a table row indented as a code block is one Pandoc reads in the table, and compile is told so', needsTool('pandoc'), () => {
  for (const [section, label, read] of INDENTED_TABLE_ROWS) {
    const twin = twinOf(section);
    // Pandoc reads the row as the table's, with the note or the link in it.
    const alone = [pandocBlocks(under('One', section)), pandocBlocks(under('Two', twin))];
    for (const a of alone) {
      assert.match(a.blocks, /"t":"Table"/, section);
      assert.match(a.blocks, read, section);
      assert.equal(a.warnings, '', section);
    }
    const { texts: [first, second], noRoom } = withOwnLabels([{ n: 1, text: section }, { n: 2, text: twin }]);
    assert.deepEqual(noRoom.map((r) => `${r.n}:${r.label}:${r.indented === true}`), [`1:${label}:true`, `2:${label}:true`], section);
    // The texts, with the definition's label written and the row's left, are not the sections compile was given.
    const joined = pandocBlocks(under('One', first!) + under('Two', second!));
    assert.notEqual(joined.blocks, alone.map((a) => a.blocks).join(','), section);
  }
});

test('pandoc parity: a definition compile leaves as typed is one Pandoc warns of when two sections share its label', needsTool('pandoc'), () => {
  for (const section of DEFINITIONS_LEFT_AS_TYPED) {
    const twin = twinOf(section);
    const { texts: [first, second] } = withOwnLabels([{ n: 1, text: section }, { n: 2, text: twin }]);
    assert.deepEqual([first, second], [section, twin], 'left as typed');
    assert.match(pandocBlocks(under('One', first!) + under('Two', second!)).warnings, /Duplicate link reference/, section);
  }
});

test('pandoc parity: where a code span runs on past a line break, the grammar reads every key Pandoc reads, and more', needsTool('pandoc'), () => {
  for (const md of READS_MORE) {
    const g = grammarKeys(md);
    const p = pandocKeys(md);
    assert.ok(isSubsequence(p, g), `${md}\npandoc ${JSON.stringify(p)}\ngrammar ${JSON.stringify(g)}`);
  }
});

test('pandoc parity: every quotation Pandoc reads is one the grammar finds', needsTool('pandoc'), async () => {
  // Pandoc reads a few drafts at a time: each read is a process of its own.
  const drafts = [...QUOTE_CORPUS, ...CORPUS, ...READS_MORE, ...NO_QUOTE_CORPUS].filter((md) => !QUOTE_WITH_FENCE.includes(md));
  for (let i = 0; i < drafts.length; i += 8) {
    const batch = drafts.slice(i, i + 8);
    const missed = await Promise.all(batch.map(quotesMissed));
    batch.forEach((md, k) => assert.deepEqual(missed[k], [], md));
  }
});

test('pandoc parity: a quotation in a block quote that holds a fenced code block is one the cross-check reports', needsTool('pandoc'), async () => {
  for (const md of QUOTE_WITH_FENCE) assert.ok(CORPUS.includes(md), md);
  const missed = await Promise.all(QUOTE_WITH_FENCE.map(quotesMissed));
  QUOTE_WITH_FENCE.forEach((md, k) => assert.notDeepEqual(missed[k], [], md));
});

/**
 * The RAW_CITATION rows Pandoc's own prose adds to the grammar's for `md`:
 * the typed citations Pandoc prints that the grammar does not report.
 */
async function typedOnlyPandocPrints(md: string): Promise<string[]> {
  const reading = await readWithPandoc(md);
  assert.equal(reading.status, 'read', md);
  if (reading.status !== 'read') return [];
  const bib = await parseBibForPass1('');
  const raw = async (opts: Pass1Options): Promise<string[]> =>
    (await runPass1(md, bib, opts)).filter((r) => r.verdict === 'RAW_CITATION').map((r) => r.citekey);
  const grammar = await raw({});
  return (await raw({ pandocProse: reading.prose })).slice(grammar.length);
}

// Typed citations of every kind where a draft writes them, and text that
// only looks like one: escaped, quoted, in a citation's locator, a title in
// emphasis or a link and the year after it, anything split by math or code,
// or a year that names no work.
const TYPED_CORPUS = [
  'As Smith (2020) and (Doe, 2019; Roe, 2018) show, with [1] and [2-4], and [Smith, 2020].',
  'Ghost Monthly 12(3), 45-67, and Ghost, *Phantom Letters*, vol. 3, pp. 1-10, and Ghost G. Title. J Things. 2020;4(1):11-20.',
  '- Smith, John. Ghost Title. Phantom Press, 2020.\n- Doe, J. A. *Another Title*. Press, 2019.',
  '1. Smith, John. Ghost Title. Phantom Press, 2020.\n2. Doe, Jane. Another Title. Press, 2019.',
  '## References\n\nGhost, G. (2021). *Phantom title*. Press.\n\nDoe, Jane, and Paul Roe. 2019. Another. Press.\n\n## Next\n\nIn 2020 we found more.',
  '## Sources\n\n* Smith, John. Ghost Title. Phantom Press, 2020.\n\nIn 2020 more.',
  'See [@k, vol. 2, pp. 4-5] and [@k, Doe, 2019] and [see @k, 12(3), 45-67] and @k [vol. 3, pp. 1-10].',
  'As [@k; Doe, 2019] and [@k, p. 3; Roe, 2018].',
  'They wrote "as shown in [1] here" [@k].\n\n> as shown in [2] here and there [@k]',
  'See \\[1], \\(Smith, 2020), 3\\(2), 1-10 and Smith \\(2020) and \\[Smith, 2020].',
  '*On the Origin of Species* (1859) and (*Smith*, 2020) and *Nature* 12(3), 45-67.',
  '*Smith* (2020) found it, as did **Doe** (2019), and *[1]*, **Smith (2020)** and ~~[2]~~.',
  'A set $[1, 2]$ and $x = 10.0001/n$ and $x = 12(3), 45-67$ and `[1]` here.',
  '<sup>[1]</sup> and Smith $x$ (2020) and Smith `x` (2020).',
  '[Smith (2020)](https://x.org) and [see [1]](https://y.org), x [1]{.c} and [Smith (2020)]{.c}.',
  '# Smith (2020)\n\nText [1].\n\n| a | b |\n|---|---|\n| [3] | Smith (2020) |',
  'The Treaty (1648) and World War II (1939) and Darwin (1809–1882).',
  'A note.^[See Smith (2020) and [3].]\n\nTerm\n:   Smith (2020) and [4].\n\n[^1]: A note [6] and Smith (2020).\n\nText[^1]',
  '> - a list in a quote [5]\n> - Smith (2020)',
  'Text with a line  \nbreak [7] here, prices of $5 and [8] and 10$ each, and Smith\\ (2020) and Smith (2020).',
  "Smith (2020)'s view and 'Smith (2020)' and \"[1]\".",
  'See https://doi.org/10.1234/abc and doi:10.1234/def and arXiv:2101.00001 and PMID: 12345.',
  'Line one\nSmith\n(2020) wraps.',
  // What Pandoc prints with a citation, a note's mark, code or a cell's edge
  // between its parts is no typed citation, as in the draft.
  'As argued by Smith [@smith2020] (2020), the Peace of Westphalia [@k] (1648), Ghost Monthly 12(3), [@k] 45-67 and (Doe, @k 2019).',
  'Smith[^1] (2020) showed it, as did Doe^[See also Roe] (2019).\n\n[^1]: See also Jones',
  '| Author | Year |\n|---|---|\n| Smith | (2020) |\n| Jones | (2019) |',
  'Ghost, Phantom Letters, vol. 3, `c` pp. 1-10.',
  // A bracket escaped in a spelling only Pandoc reads as a citation is no citation either.
  'See \\[2--4] here and \\(USSR, 1922--1991) there, as Smith\\ \\(2020) and Doe *et al.* \\(2019) show, with \\[*1*] and *12*\\(3), 45-67.',
  // So is one that wraps in a block quote, whose second line opens with `>`.
  '> As Smith\n> \\(2020) shows, with\n> 12\n> \\(3), 45-67 and\n>\n> > as Doe\n> > \\(2019) says.',
  // A table's cell or caption, or a figure's caption, that is a word a
  // reference list is headed with is no heading: the draft holds it in a
  // row, not on a line of its own, though Pandoc prints it on one. A year in
  // a later cell, a later line with a year and a later list are no entries.
  '| Method | Accuracy | Reference |\n|---|---|---|\n| Islands | 0.9 | [@k] |',
  '| Work | References |\n|---|---|\n| Islands | 2022 |\n| Hulls | 2019 |\n\nThe study ran in 2021 and 2022.',
  '| Sources | n |\n|---|---|\n| Archive | 3 |\n\nLater text.\n\n- A first point, made in 2020.\n- A second point.',
  '| Quellen | Citations |\n|---|---|\n| Archiv | 3 |\n\n1. A first point, made in 2020.',
  '| a | b |\n|---|---|\n| 1 | 2 |\n\n: References\n\nIn 2020 we found more.',
  '+-----------+------+\n| Reference | Year |\n+===========+======+\n| Islands   | 2022 |\n+-----------+------+\n\nIn 2021 more.',
  'Method     Bibliography\n---------  ------------\nIslands    2022\n\nIn 2021 more.',
  '| Further reading | Notes and references |\n|---|---|\n| Islands (2022) is cited as [@k] | none |',
  '![References](fig.png)\n\nIn 2021 more.',
  // A source's own marker in a quotation between marks Pandoc prints as they
  // stand, reading no quotation in them: guillemets either way round, single
  // ones, low-high marks, corner brackets and TeX's quotes. A citation or a
  // note's mark in the quotation does not end it.
  'They write « However, a famous construction due to Horton [2] shows that this is false » [@k].',
  'They write »However, a famous construction due to Horton [2] shows that this is false« [@k].',
  'They write ‹as shown in [2] here› and ‚as shown in [3–5] here‘ [@k].',
  'They write „However, a famous construction due to Horton [2] shows that this is false“ [@k].',
  'They write 「as shown in [2] here」 and 『as shown in [3] here』 [@k].',
  "They write ``However, a famous construction due to Horton [2] shows that this is false'' [@k].",
  '« As shown by Horton [@k] in [2], this is false.[^1] See also [3] »\n\n[^1]: A note.',
  '- « as shown in [2] here »\n\n> „as shown in [3] here“ and « as in [4] »',
  // A heading or an entry the grammar reports is reported once, however the draft spells it.
  'References\n==========\n\n- Smith, John. Ghost Title. Phantom Press, 2020.',
  '- Smith, John. On $x$ bounds. Phantom Press, 2020.',
];

test('pandoc parity: every typed citation Pandoc prints is one the grammar reports', needsTool('pandoc'), async () => {
  const extra = await Promise.all(TYPED_CORPUS.map(typedOnlyPandocPrints));
  TYPED_CORPUS.forEach((md, k) => assert.deepEqual(extra[k], [], md));
});

test("pandoc parity: text that only looks like a reference list gets no row from Pandoc's prose that the draft's own reading lacks", needsTool('pandoc'), async () => {
  const drafts = [
    PROSE_LISTS_DRAFT('k'), STATISTICS_DRAFT('k'), PLACES_DRAFT('k'), SOURCES_THEN_FINDINGS('k'), SOURCES_THEN_FINDINGS_SETEXT('k'), CITATION_COUNTS('k'),
    ...PROSE_LIST_ITEMS, ...STATISTICS, ...PLACES, ...REFERENCE_LIST_ITEMS, ...VOLUME_ENTRIES.map((v) => v.md),
    // The escapes the reason of a typed reference list names.
    '- Smith, John\\. Ghost Title. Phantom Press, 2020.', '- Group A\\. Participants were recruited. Phantom Press, 2021.',
    '- Smith, John\\. Ghost Title. Phantom Press, 2020.\n- Doe, Jane. A study of ghosts. Technical report, MIT, 2020.',
    '## Sources\n\nGerald Ghost. 2021. Phantom Title. Phantom Press.\n\nParish Registers of Hull\n\nPaul Phantom. 2020. Ghost Title. Ghost Press.',
    '## Sources\n\nThe following were consulted.\n\nGerald Ghost. 2021. Phantom Title. Phantom Press.\nThe harbour minutes of 1851.',
    // The escape of an entry under a heading that may name something else clears the heading Pandoc's prose reads for it.
    '## Sources\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.', '**Sources**\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.',
    'Sources\n-------\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.', '## Sources\n\nGhost, G., & Phantom, P. \\(2021). Ghost paper.',
    ...PLACE_AUTHOR_ENTRIES.map((p) => p.md), ...AFTER_A_RULE.map((a) => a.md),
  ].map((d) => `Text [@k].\n\n${d}\n`);
  const extra = await Promise.all(drafts.map(typedOnlyPandocPrints));
  drafts.forEach((md, k) => assert.deepEqual(extra[k], [], md));
});

// Drafts the grammar still reads differently from Pandoc: typed citations
// Pandoc prints that the grammar alone does not report, as it takes them for
// part of a formula or does not know their spelling, so Pandoc's own prose
// is what blocks them. A case the grammar comes to read as Pandoc does fails
// here; move it to TYPED_CORPUS then.
const TYPED_PANDOC_ONLY: readonly TypedInMisreadBlock[] = [...TYPED_IN_MISREAD_BLOCK, ...ESCAPED_DOI_IN_MISREAD_BLOCK, ...TYPED_AS_ONLY_PANDOC_READS];

test("pandoc parity: where the grammar still reads a draft differently, Pandoc's prose gives the typed citations it misses", needsTool('pandoc'), async () => {
  const extra = await Promise.all(TYPED_PANDOC_ONLY.map(({ md }) => typedOnlyPandocPrints(md)));
  TYPED_PANDOC_ONLY.forEach(({ shape, md, rows }, k) => {
    assert.deepEqual(findRawCitations(md), [], `${shape}: the grammar alone reports none`);
    assert.deepEqual([...extra[k]!].sort(), [...rows].sort(), shape);
  });
});

/**
 * The paragraphs the entity test types, one entity each: every HTML5 name
 * with its `;`, then a name Pandoc does not know, a known name in the wrong
 * case and a known name without its `;` (those three stay as typed).
 */
function entityDrafts(): string[] {
  return [...[...namedEntities().keys(), 'bogus', 'Amp'].map((n) => `a&${n};b`), 'a&eacuteb'];
}

let printedEntities: string[] | undefined;

/** The characters Pandoc prints for each of entityDrafts(), read once. */
function entitiesAsPandocPrints(): string[] {
  const printed = (n: unknown): string => {
    if (Array.isArray(n)) return n.map(printed).join('');
    if (n === null || typeof n !== 'object') return '';
    const node = n as { t?: string; c?: unknown };
    if (node.t === 'Str') return String(node.c);
    if (node.t === 'Space') return ' ';
    if (node.t === 'SoftBreak' || node.t === 'LineBreak') return '\n';
    return printed(node.c);
  };
  if (printedEntities === undefined) {
    const typed = entityDrafts();
    const blocks = pandocAst(typed.join('\n\n')) as Array<{ c?: unknown }>;
    assert.equal(blocks.length, typed.length);
    printedEntities = blocks.map((b) => printed(b.c));
  }
  return printedEntities;
}

/** The entity drafts that `decode` reads as other characters than Pandoc prints. */
function entitiesDecodedOtherwise(decode: (s: string) => string): string[] {
  const printed = entitiesAsPandocPrints();
  return entityDrafts().filter((t, i) => printed[i] !== decode(t));
}

test('pandoc parity: every named HTML entity decodes to the characters Pandoc prints for it', needsTool('pandoc'), () => {
  // The cross-check reads a draft's words with entities decoded, as Pandoc
  // prints them; a name decoded otherwise would make a quotation the grammar
  // found look like one it missed.
  assert.deepEqual(entitiesDecodedOtherwise(decodeEntities), []);
});

test('pandoc parity: the entity test types every HTML5 name with its `;`, each once, and a name without its `;`', () => {
  // A special case for the name typed without its `;` once also caught the
  // HTML5 name of the same spelling, so `&eacute;` was never compared.
  const typed = entityDrafts();
  assert.equal(new Set(typed).size, typed.length, 'no paragraph is typed twice');
  const missing = [...namedEntities().keys()].filter((n) => !typed.includes(`a&${n};b`));
  assert.deepEqual(missing, []);
  assert.ok(typed.includes('a&eacuteb'));
});

test('pandoc parity: the entity test catches a decoding of `&eacute;` that differs from Pandoc', needsTool('pandoc'), () => {
  const wrong = (s: string): string => decodeEntities(s.replaceAll('&eacute;', 'e'));
  assert.deepEqual(entitiesDecodedOtherwise(wrong), ['a&eacute;b']);
});

test('pandoc parity: words Pandoc quotes past an apostrophe inside its own quotation are inside a quotation the grammar finds', needsTool('pandoc'), () => {
  for (const [md, words] of SPLIT_QUOTE_CORPUS) {
    const w = wordsOf(words).split(' ');
    assert.ok(pandocQuotes(md).some((q) => isSubsequence(w, q.split(' '))), `Pandoc quotes "${words}": ${md}`);
    assert.ok(findQuotes(md).some((q) => isSubsequence(w, wordsOf(q.text).split(' '))), `the grammar quotes "${words}": ${md}`);
  }
});

test('pandoc parity: where Pandoc reads an apostrophe after emphasis, an abbreviation or math, the grammar finds no quotation', needsTool('pandoc'), () => {
  for (const md of NO_QUOTE_CORPUS) {
    assert.deepEqual(pandocQuotes(md), [], `Pandoc reads no quotation: ${md}`);
    assert.deepEqual(findQuotes(md).map((q) => q.text), [], md);
  }
});

// Generated drafts: keys with the punctuation Pandoc allows inside a key
// (`$`, `~` and `<>` are left out: Markdown reads them as math, subscript
// and HTML), every citation form, and prose that is not a citation.
const ALNUM = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_', 'é'];
const alnumRun = fc.array(fc.constantFrom(...ALNUM), { minLength: 1, maxLength: 4 }).map((a) => a.join(''));
const keyArb = fc
  .tuple(alnumRun, fc.array(fc.tuple(fc.constantFrom('', ...':.#%&-+?/'), alnumRun), { maxLength: 2 }))
  .map(([h, rest]) => h + rest.map(([p, r]) => p + r).join(''));
const itemArb = fc
  .tuple(fc.constantFrom('', 'see ', 'cf. '), fc.boolean(), keyArb, fc.constantFrom('', ', p. 4', ', chap. 3', ', pp. 1-2'))
  .map(([pre, sup, key, loc]) => `${pre}${sup ? '-' : ''}@${key}${loc}`);
const citeArb = fc.oneof(
  fc.array(itemArb, { minLength: 1, maxLength: 3 }).map((items) => `[${items.join('; ')}]`),
  fc.tuple(keyArb, fc.constantFrom('', ' [p. 7]')).map(([k, loc]) => `@${k}${loc},`),
  fc.constantFrom('[@k, who write "quoted words"]', '@k [p. 4, "quoted words"]', '@a@b', 'e.g.@x@y'),
);
// Prose that holds backticks, `@`, quote marks or markup, which Pandoc may or
// may not read as code, a link, math or HTML.
const PROSE = [
  'the effect holds', 'mail me@example.com', 'code `@x`', 'Smith agreed', 'w', '`', '``', '```', '\\`', '\\\\`',
  "TeX ``quoted'' words", 'span ``a`b`` here', '$5 and $6', 'math $x^2$ here', 'a [link](https://x.org/@lab/a "t @tt")',
  '<https://x.org/@lab/x>', '<span title="@q">t</span>', '<!-- @r -->', 'and \\@esc', 'x_@under', 'e.g.@dot',
  '«guillemet quoted words»', 'wrote:"colon quoted words"', '"a b c"', "'s t u'",
  '~~s~~', '^sup^', 'H~2~O', '<', '>', '&amp;', '[', ']', '(', ')', 'x@y.z', '@', '{', '}', '[l]',
];
// Prose where a construct holds a backtick, a link's destination holds a
// space, or emphasis closes right before an `@` (which Pandoc then reads as
// part of a word): the grammar reads it as prose where Pandoc may not, so it
// may read more than Pandoc there.
const UNCERTAIN = [
  'math $x`y$ here', '$`x$', '$$`$$', 'a [link](https://x.org/@lab/a`b "t @tt")', '<https://x.org/@lab/`x>',
  '<span title="`@q">t</span>', '<!-- `@r -->', '<b>`</b>', '](x`y)', '[l](a b @lb)', ':',
  '*x*', '**', '*"emphasised quoted words"*',
];
// What may stand between pieces: a space, a paragraph break, a fenced or
// indented code block, a list item, a footnote, a definition.
const BLOCK_SEPARATORS = [
  ' ', ' ', ' ', '', '\n\n', '\n\n```\n[@fenced] `x\n```\n\n', '\n\n~~~\n@tilde\n~~~\n\n', '\n\n    [@indented] `y\n\n',
  '\n\n- [@item] `z\n\n', '\n\n> quoted [@bq] `w\n\n', '\n\n# Heading `v\n\n', '\n\n1. o `\n\n', '\n\n[^n]: fn `a\n\n', '\n\nT\n\n:   d `e\n\n',
];
// And line breaks inside a paragraph, where a span may run on.
const LINE_SEPARATORS = [' ', '', '\n', '\n- ', '\n> ', '\n| ', '\n\n', '\n    ', '\n```\n', '\n~~~\n', '\n# '];

const doc = (pieces: fc.Arbitrary<string>, seps: readonly string[]): fc.Arbitrary<string> =>
  fc.array(fc.tuple(pieces, fc.constantFrom(...seps)), { minLength: 1, maxLength: 12 }).map((ps) => ps.map(([p, sep]) => p + sep).join('').trim());
const certainDocArb = doc(fc.oneof(citeArb, fc.constantFrom(...PROSE), fc.constantFrom(...PROSE)), BLOCK_SEPARATORS);
const anyDocArb = doc(fc.oneof(citeArb, fc.constantFrom(...PROSE, ...UNCERTAIN), fc.constantFrom(...PROSE, ...UNCERTAIN)), [...BLOCK_SEPARATORS, ...LINE_SEPARATORS]);

test('pandoc parity: the grammar reads the same keys and quotations as Pandoc on generated drafts', needsTool('pandoc'), async () => {
  const docs = fc.sample(certainDocArb, { numRuns: 200, seed: 20261127 });
  // One Pandoc run for all of them; on a mismatch, find the draft that differs.
  const all = docs.join('\n\n* * *\n\n');
  if (JSON.stringify(grammarKeys(all)) !== JSON.stringify(pandocKeys(all))) {
    for (const md of docs) assert.deepEqual(grammarKeys(md), pandocKeys(md), md);
  }
  if ((await quotesMissed(all)).length > 0) for (const md of docs) assert.deepEqual(await quotesMissed(md), [], md);
});

test('pandoc parity: on any generated draft, the grammar reads every key and quotation Pandoc reads', needsTool('pandoc'), async () => {
  for (const md of fc.sample(anyDocArb, { numRuns: 300, seed: 20261127 })) {
    const p = pandocKeys(md);
    const g = grammarKeys(md);
    assert.ok(isSubsequence(p, g), `${md}\npandoc ${JSON.stringify(p)}\ngrammar ${JSON.stringify(g)}`);
    assert.deepEqual(await quotesMissed(md), [], md);
  }
});

// Text that only looks like a citation (tests/lib/citation-text-forms.ts): the
// grammar takes a label, a footnote's mark and a chunk's body out of what it
// checks only where Pandoc surely reads them as such.

test('pandoc parity: each form of an example list, a chunk and a marker under a quote line is what its table says it is', needsTool('pandoc'), () => {
  const cites = (md: string): string[] => [...new Set(pandocKeys(md))].filter((k) => k !== 'islands');
  for (const [name, draft] of [...EXAMPLE_LISTS, ...EXAMPLE_LISTS_READ_AS_CITATIONS, ...FAILED_FENCES, ...FAILED_FENCES_READ_AS_TEXT, ...MARKERS_UNDER_A_QUOTE_LINE]) {
    assert.deepEqual(cites(draft), [], name);
  }
  for (const [name, draft] of [...KEYS_THAT_ONLY_LOOK_DEFINED, ...FAILED_FENCES_OF_TEXT]) {
    const p = pandocKeys(draft);
    // A row may stand for a reading plain Pandoc has and the export's has not.
    assert.ok(p.every((k) => grammarKeys(draft).includes(k)), `${name}: ${p.join()}`);
  }
  for (const [name, draft, cut] of KEYS_CUT_SHORT) assert.deepEqual(cites(draft), [cut], name);
  // Code to both readers, or a citation to both.
  for (const [name, draft] of CLOSED_ATTRIBUTE_FENCES) assert.deepEqual([pandocKeys(draft), grammarKeys(draft)], [['islands'], ['islands']], name);
  for (const [name, draft] of UNCLOSED_ATTRIBUTE_FENCES) assert.deepEqual([pandocKeys(draft), grammarKeys(draft)], [['islands', 'ghost'], ['islands', 'ghost']], name);
  for (const [name, draft] of ADDRESSES_AFTER_A_CARET) assert.deepEqual([pandocKeys(draft), grammarKeys(draft)], [['islands'], ['islands']], name);
  for (const [name, draft] of KEYS_AFTER_A_NOTE) assert.deepEqual([pandocKeys(draft), grammarKeys(draft)], [['islands', 'ghost'], ['islands', 'ghost']], name);
});

/** How many notes Pandoc reads in `md`, and whether it prints the mark `[^not]` as typed anywhere. */
function notesIn(md: string): { notes: number; typed: boolean } {
  const json = JSON.stringify(pandocAst(md));
  return { notes: json.split('"t":"Note"').length - 1, typed: json.includes('[^not]') };
}

test('pandoc parity: a footnote mark left out of a quotation is a note Pandoc prints, and one it prints as typed is kept', needsTool('pandoc'), async () => {
  for (const [name, draft] of NOTE_MARKS_LEFT_OUT) {
    const { notes, typed } = notesIn(draft);
    assert.ok(notes > 0 && !typed, name);
    assert.ok(findQuotes(draft).every((q) => q.notes !== undefined && !q.text.includes('[^')), name);
    assert.deepEqual(await quotesMissed(draft), [], name);
  }
  for (const [name, draft] of NOTE_MARKS_PRINTED) assert.ok(notesIn(draft).typed, name);
  for (const [name, draft] of NOTE_MARKS_KEPT) assert.ok(!notesIn(draft).typed, name);
  for (const [name, draft] of [...NOTE_MARKS_PRINTED, ...NOTE_MARKS_KEPT]) {
    assert.ok(findQuotes(draft).some((q) => q.notes === undefined && q.text.includes('[^not]')), name);
  }
});

// Generated drafts of example lists, notes and chunks beside what may hold
// them open, a line at a time: a tag, a comment, a fence, a rule, a table, a
// heading, an item, a quote, a carriage return, a bracket a key follows. Some
// have a carriage return at each line's end.
const lineArb = fc.constantFrom(
  '(@g) The cat sat.', '(@g) The cat sat.', '@h. The dog lay.', '@h) As (@g) says', '(@g) `code', '(@g) <b>x</b>',
  'As (@g) shows, and @h.', 'See @g [p. 3] here.', '[see @h]', '[a @g] b', '@g', 'text [ @h b', '[p. 4] is', "@g's and @h-x",
  '[^n]: Emphasis added.', '[^n]: Emphasis added.', '[^n]:', '  [^n]: Indented.', 'text [^n]: here',
  '"we show[^n] that islands do so" [@k].', '&ldquo;[^n]we show that islands do so&rdquo; [@k].', '„we show[^n] that islands do so“ [@k].',
  '> we show[^n] that islands do so [@k]', '"we show 5[^n]3 islands do so" [@k].', '"we [show[^n]] that islands do so" [@k].', '"we show that --- islands do 3--4" [@k].',
  '```{r}', '```{r}', '```', '```', '```r', '```{=latex}', '```}', '~~~', '````', 'x <- lru_cache(@g)', '# comment @h', 'z [@k] y',
  'Some text.', '# Title', '# T `c`', '- item', '> quoted', '  indented', '    four', '---', '----- -----', '===', '| a | b |', '|---|---|', 'a | b',
  '<div>', '</div>', '<!-- c -->', '<!-- open', '-->', '<pre>', '</pre>', '<div>```', '<!-- c -->-----', '\\foo{', '$x', ': def', ':::', '`code', 'end \\', '[', ']', 'a\rb',
  '--\r-', '\r===', '[x]@g, p. 3] holds', 'As [see]-@g and [more] text]', '[x]@k; see @g]', '```{=html}',
);
const listDocArb = fc.tuple(
  fc.constantFrom('', '(@g) One.\n\n', '[^n]: Emphasis added.\n\n'),
  fc.array(fc.tuple(fc.constantFrom('', '', '', '', '', '', '  ', '- ', '> '), lineArb, fc.constantFrom('\n', '\n\n', '\n\n', '\n \n')), { minLength: 2, maxLength: 8 }),
  fc.constantFrom('\n', '\n', '\r\n'),
).map(([first, ls, eol]) => (first + ls.flat().join('')).replaceAll('\n', eol));

test('pandoc parity: no key Pandoc cites is taken for an example label or code, and no footnote mark it prints as typed is left out, on generated drafts', needsTool('pandoc'), async () => {
  const docs = fc.sample(listDocArb, { numRuns: 1000, seed: 20261224 });
  let labels = 0;
  let marks = 0;
  await mapPool(docs, 4, async (md) => {
    const reading = await readWithPandoc(md);
    assert.ok(reading.status === 'read', md);
    const cross = compareReadings(md, reading);
    assert.deepEqual(cross.pandocOnlyKeys, [], JSON.stringify(md));
    assert.deepEqual(cross.rows.filter((r) => /footnote mark/.test(r.reason)), [], JSON.stringify(md));
    if (/\(@g\)/.test(md) && !grammarKeys(md).includes('g')) labels += 1;
    if (findQuotes(md).some((q) => q.notes)) marks += 1;
  });
  // The drafts hold what the test is about.
  assert.ok(labels > 100 && marks > 15, `${labels} drafts with a label left out, ${marks} with a mark left out`);
});

// What stands after a fence's run decides whether Pandoc reads a code block, a
// code span or a line of text: generated language names and attributes, most
// of them no plain ones, over a comment that a list's marker stands in and
// over a longer run with a citation after it.
const infoArb = fc.tuple(
  fc.constantFrom('', '', ' ', 'r', 'r ', '\u00a0'),
  fc.constantFrom('{', '{', '{', '{ ', ''),
  fc.array(fc.constantFrom(
    'r', '.r', '.r', '#a', '#1', '#_x', '.1', 'k=v', 'k=1', 'k=', 'k="v"', 'k=" v"', "k='v'", "k=' v'", "k=v's", 'k=a"b', 'k=v\\', 'k=\\ ', 'k="a\\"b"', 'k="a', 'b"',
    ',', ' ', ' ', ' ', '\n', '=', '-', '{', 'é', '`', '\\', 'x=TRUE',
  ), { maxLength: 5 }),
  fc.constantFrom('}', '}', '}', '}', '}}', '', '} x', '\\}'),
).map(([language, open, attributes, close]) => `${language}${open}${attributes.join('')}${close}`);

test('pandoc parity: a fence with generated attributes hides no key Pandoc cites below it or after it', needsTool('pandoc'), async () => {
  const docs = fc.sample(infoArb, { numRuns: 150, seed: 20261225 }).flatMap((info) => ['```', '~~~'].flatMap((fence) => [
    `${fence}${info}\nx <!--\n${fence}\n\n(@g) The cat sat.\n\n-->\n\nAs @g shows.\n`,
    `${fence}${info}\nx\n${fence}${fence[0]}\nAs @ghost shows.\n${fence}\n`,
  ]));
  let cited = 0;
  await mapPool([...new Set(docs)], 4, async (md) => {
    const reading = await readWithPandoc(md);
    assert.ok(reading.status === 'read', md);
    if (reading.keys.length > 0) cited += 1;
    assert.deepEqual(compareReadings(md, reading).pandocOnlyKeys, [], JSON.stringify(md));
  });
  assert.ok(cited > 150, `${cited} drafts Pandoc cites a key in`);
});
