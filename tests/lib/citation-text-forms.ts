// tests/lib/citation-text-forms.ts — drafts whose text only looks like a
// citation, and drafts whose citation only looks like something else: example
// lists, footnote marks in quotations and fences Pandoc does not read. The
// grammar's tests, the parity tests against Pandoc and the tests of the real
// `pensmith verify` read the same tables.
//
// Not a test file (the runner collects only *.test.ts).

/** A draft, and what it shows. */
export type Form = readonly [name: string, draft: string];

/** A sentence that refers to the example `(@g)` and cites a work. */
const REFERS = 'As @g shows, and [@islands] says, the cat sat.\n';
const FENCE = '```';

// ---------------------------------------------------------------------------
// Example lists
// ---------------------------------------------------------------------------

/** Drafts whose only citation is `[@islands]`: each example's label is defined where a list surely starts. */
export const EXAMPLE_LISTS: readonly Form[] = [
  ['a marker and a reference to it', `(@g) The cat sat on the mat.\n\n${REFERS}`],
  ['a reference in brackets of its own', '(@g) The cat sat on the mat.\n\nAs (@g) shows, and [@islands] says, it sat.\n'],
  ['a reference before the marker', `${REFERS}\n(@g) The cat sat on the mat.\n`],
  ['a marker with a full stop', `@g. The cat sat on the mat.\n\n${REFERS}`],
  ['a marker with one bracket', `@g) The cat sat on the mat.\n\n${REFERS}`],
  ['a tight list', `(@f) The dog lay on the mat.\n(@g) The cat sat on the mat.\n(@h) \`x\` ran.\n\nAs (@f) and (@h) show. ${REFERS}`],
  ['an item on two lines', `(@g) The cat sat\n    on the mat.\n\n${REFERS}`],
  ['a list right under a heading', `# Two examples: first\n(@g) The cat sat on the mat.\n\n${REFERS}`],
  ['a label with a hyphen and an underscore', '(@my-long_label2) The cat sat.\n\nAs @my-long_label2 shows, and [@islands] says.\n'],
  ['a possessive, an emphasis and a full stop', "(@g) The cat sat.\n\nIn @g's case, *@g*, and in @g. So [@islands] says.\n"],
  ['closed brackets before the reference', '(@g) The cat sat.\n\nSee [the list] and [@islands, p. 4] and a note[^1] on @g.\n\n[^1]: A note.\n'],
  ['a list below a comment and a tag that end on their lines', `<!-- examples -->\n\n<div>\n\n(@g) The cat sat.\n\n</div>\n\nH<sub>2</sub>O well-known. ${REFERS}`],
  ['a list below a code block', `${FENCE}python\nx = "@g"\n\ny = "<div"\n${FENCE}\n\n(@g) The cat sat.\n\n${REFERS}`],
  ['a list below a chunk Pandoc reads as a code span', `${FENCE}{r}\nx <- y[@g] \\alpha\n${FENCE}\n\n(@g) The cat sat.\n\n${REFERS}`],
  ['a list below a formula', `We set $\\alpha_{1} = 2$ and $$\\beta = 3$$ here.\n\n(@g) The cat sat.\n\n${REFERS}`],
  ['a list below a rule and a pipe table', `* * *\n\n---\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n(@g) The cat sat.\n\n${REFERS}`],
  ['a line that ends in a dash above it', `The mat was red --\nand the cat was not.\n\n(@g) The cat sat.\n\n${REFERS}`],
];

/**
 * Example lists Pandoc reads and the grammar does not take for one: only a
 * reading of what each line stands in could tell, so the marker and the
 * reference are read as citations, which blocks.
 */
export const EXAMPLE_LISTS_READ_AS_CITATIONS: readonly Form[] = [
  ['in a list item', `- An item.\n\n  (@g) The cat sat.\n\n${REFERS}`],
  ['in a block quote', `> (@g) The cat sat.\n\n${REFERS}`],
  ['indented', `  (@g) The cat sat.\n\n${REFERS}`],
  ['in a note', `[^1]: (@g) The cat sat.\n\nA note[^1]. ${REFERS}`],
  ['right under an item of another list', `#. An item.\n(@g) The cat sat.\n\n${REFERS}`],
  ['under an item that runs on to a second line', `(@f) The dog\nlay.\n(@g) The cat sat.\n\n${REFERS}`],
  ['with no text on its line', `(@g)\n\n${REFERS}`],
  ['below a line of dashes with text right under it', `Heading\n-------\nText.\n\n(@g) The cat sat.\n\n${REFERS}`],
  ['below a tag that does not end on its line', `x <y and more\n\n(@g) The cat sat.\n\n${REFERS}`],
  ['below a TeX command', `\\begin{x}\n\n(@g) The cat sat.\n\n${REFERS}`],
  ['a reference in a link', '(@g) The cat sat.\n\nSee [the one in @g](https://x.example) and [@islands].\n'],
  ...['r"', "r'", 'a\\b', '"', '{.r k="a\'b"}', "{k='v'}"].map((info): Form => [`below a fence typed ${info}`, `${FENCE}${info}\nx\n${FENCE}\n\n(@g) The cat sat.\n\n${REFERS}`]),
  ...['[^a]: x', '  [^a] x', '    ```', '\t````', '``` x', '```r'].map((line): Form =>
    [`below a code block with the line ${JSON.stringify(line)}`, `${FENCE}r\nx\n${line}\n${FENCE}\n\n(@g) The cat sat.\n\n${REFERS}`]),
];

/** Example lists below a fence, a rule or a table that a tag or a comment stands before on its line: Pandoc reads the marker as code or a table's row. */
const BELOW_A_TAG_AND_MORE = [
  ...['<div>', '<p>', '<hr>', '<hr/>', '<table>', '<td>', '</div>', '<div class="a">', '<div><div>', '<!-- c -->', 'Text <div>', '<h1> '].flatMap((tag) =>
    [FENCE, '~~~'].map((fence): Form => [`${tag}${fence} above`, `${tag}${fence}\n\n(@g) The cat sat.\n\n${fence}\n\n${REFERS}`])),
  ...['<div>', '<!-- c -->', '</p>'].map((tag): Form => [`${tag}----- above`, `${tag}-----\n a b\n\n(@g) The cat sat.\n\n-----\n\n${REFERS}`]),
  ['a heading tag and dashes above', '<h1>--\n(\n\n@g) p\n\n-\n@g and [@islands].\n'] as Form,
];

/**
 * A reference after a bracket whose `]` a key stands right after: where a `]`
 * follows, Pandoc reads the whole of it as one citation, from the `[` on, and
 * the bracket's text as its first key's prefix.
 */
const AFTER_A_BRACKET_THAT_GOES_ON = [
  '[see]@g, p. 2]', '[e.g.]@g]', '[]@g]', '[x, 2]@g, 2]', '[x]-@g]', '[x]@g{.a}]', '[x]@g and [more] text]', '[@islands; see]@g, p. 2]', '[see [x]]@g]',
  '@islands [x]@g]', '@islands [p. 2; x]@g]', '@islands [p. 2;]@g]', '[x]@islands; @g]', '[x]@islands; see @g]', '[x]@islands, p. 2; (@g)]',
].map((cite): Form => [`a citation typed ${cite}`, `(@g) The cat sat.\n\nAs ${cite} shows, and [@islands] says.\n`]);

/** A carriage return that ends no line, which Pandoc drops: the line under the marker is an underline, and the marker's line a heading that cites. */
const OVER_A_STRAY_CARRIAGE_RETURN = ['\n--\r-\n', '\n==\r=\n', '\n\r---\n', '\r\n---\r\r\n'].map((under): Form =>
  [`a line over ${JSON.stringify(under)}`, `(@g) The cat sat.${under}\nAnd [@islands].\n`]);

/**
 * Attributes that look like ones Pandoc reads and are none: a backslash
 * escapes the brace that closes them, and a value in quotation marks starts
 * with no space. A tilde fence with them is a line of text, and a comment
 * opened under it is one.
 */
const NO_ATTRIBUTES = ['{k=v\\}', '{.r k=v\\}', '{k=" v"}', "{k=' v'}", 'r {k="a" l=" v"}'];
/** `block` in a comment that opens under a fence with such attributes, and one that opens in a fence a footnote's empty definition takes. */
const inAHiddenComment = (block: string): Form[] => [
  ...NO_ATTRIBUTES.map((info): Form => [`under ~~~ ${info} and a comment`, `~~~ ${info}\nx <!--\n~~~\n\n${block}\n\n-->\n\n`]),
  ...['[^zz]:', '   [^zz]: '].map((empty): Form =>
    [`under ${JSON.stringify(empty)}, a fence and a comment`, `${empty}\n\n${FENCE}\nx\n\n<!--\n${FENCE}\n\n${block}\n\n-->\n\n`]),
];

/** Drafts that cite `g`: Pandoc reads no example list there, and the grammar must report the key. */
export const KEYS_THAT_ONLY_LOOK_DEFINED: readonly Form[] = [
  ...inAHiddenComment('(@g) The cat sat.').map(([name, draft]): Form => [name, `${draft}${REFERS}`]),
  ...BELOW_A_TAG_AND_MORE,
  ...AFTER_A_BRACKET_THAT_GOES_ON,
  ...OVER_A_STRAY_CARRIAGE_RETURN,
  // Markup that runs on across blank lines, and code.
  ...([
    ['a <pre> element', '<pre>', '</pre>'], ['a <script> element', '<script>', '</script>'], ['a <style> element', '<style>', '</style>'],
    ['a <textarea> element', '<textarea>', '</textarea>'], ['a comment', '<!-- a', '-->'], ['an instruction', '<?php', '?>'],
    ["a tag's attribute", '<div class="', '">'], ["a link's title", 'Text <a title="', '">b</a>'],
    ['a carriage return in a comment', '<\r!-- a', '-->'], ['a carriage return in a fence', '``\r`', FENCE],
    ['a fence', FENCE, FENCE], ['a tilde fence', '~~~', '~~~'], ['a fence under text', `Text\n${FENCE}`, FENCE],
    ['the second fence of a failed one', `${FENCE}{r}\nx\n\ny\n${FENCE}`, FENCE],
    ['a table of dashes', '-----\na b', '-----'], ['a table of two columns', '--- ---\na b', '--- ---'], ['a metadata block', '---\na: b', '---'],
    ['a tag in code that is none', '`<b title="` <c d="', '">'],
  ] as const).map(([name, open, close]): Form => [name, `${open}\n\n(@g) The cat sat.\n\n${close}\n\n${REFERS}`]),
  // Lines that are no list: a heading, a table's header or row, a paragraph's line.
  ['an underlined heading', `(@g) The cat sat.\n---\n\n${REFERS}`],
  ['a heading of the first level', `(@g) The cat sat.\n===\n\n${REFERS}`],
  ["a simple table's header", `(@g) The   cat\n---- ----\na b\n\n${REFERS}`],
  ["a pipe table's header", `(@g) The | cat\n---|---\na | b\n\n${REFERS}`],
  ['a definition list whose later term it is', `Term\n:   text\n\n(@g) The cat\n:   sat.\n\n${REFERS}`],
  ["a paragraph's line", `Text\n(@g) The cat sat.\n\n${REFERS}`],
  ["a note's line", `[^1]: A note.\n(@g) The cat sat.\n\n${REFERS}`],
  ['a line in code', `x \`a\n# T\n(@g) y\` z\n\n${REFERS}`],
  ['a line below a fence whose closer is indented too far', `${FENCE}\nx\n    ${FENCE}\n\n(@g) The cat sat.\n\n${FENCE}\n\n${REFERS}`],
  ['a line below a fence that opens in code', `x \`a\n${FENCE}\nb\` c\n${FENCE}\n\n(@g) The cat sat.\n\n${FENCE}\n\n${REFERS}`],
  ['a line under a no-break space', `\u00a0\n(@g) The cat sat.\n\n${REFERS}`],
  ['a line under a form feed', `\f\n(@g) The cat sat.\n\n${REFERS}`],
  ['a line after a no-break space', `\u00a0(@g) The cat sat.\n\n${REFERS}`],
  ['a heading whose formula runs on', `# A $x\n(@g) The cat sat$ here.\n\n${REFERS}`],
  ["a reference definition's address", `[r]:\n(@g) x\n\n${REFERS}`],
  ["a reference definition's address with no text after it", `[r]:\n\n(@g)\n\n${REFERS}`],
  // Markers of no label.
  ['a marker with no space after it', `(@g)The cat sat.\n\n${REFERS}`],
  ['an escaped marker', `\\(@g) The cat sat.\n\n${REFERS}`],
  ['a key with no bracket after it', `@g The cat sat.\n\n${REFERS}`],
  ['a label that ends in an underscore', '(@g_) The cat sat.\n\nAs @g_ shows, and [@islands] says.\n'],
  ['a label with a colon', '(@g:h) The cat sat.\n\nAs @g:h shows, and [@islands] says.\n'],
  // The label is defined, and Pandoc cites the key all the same.
  ['a bracket before the marker is read', `See @g [p. 4] and [@islands].\n\n(@g) The cat sat.\n`],
  ['a bracket on the next line', `See @g\n[p. 4] and [@islands].\n\n(@g) The cat sat.\n`],
  ['a citation of its own', `(@g) The cat sat.\n\nSee [@g] and [@islands].\n`],
  ['a citation with a prefix', `(@g) The cat sat.\n\nSee [see @g, p. 2] and [@islands].\n`],
  ['a citation around a bracket', `(@g) The cat sat.\n\nSee [a [b] @g] and [@islands].\n`],
  ['a citation around a bracket in quotation marks', `(@g) The cat sat.\n\nSee ["a] b" @g] and [@islands].\n`],
  ['a citation around code', `(@g) The cat sat.\n\nSee [\`a]\` b @g] and [@islands].\n`],
  // A key passed over in what the grammar takes for code.
  ['a key in what looks like code above dashes', '(@g) The cat sat.\n\n    [@g]\n---\n\nAnd [@islands].\n'],
];

/**
 * Drafts in which Pandoc reads another key than the one typed, at a
 * reference to an example that is defined: the key Pandoc reads, and the draft.
 */
export const KEYS_CUT_SHORT: ReadonlyArray<readonly [name: string, draft: string, pandoc: string, typed: string]> = [
  ['a cell cut inside the key', '(@ex1) One.\n\n----- -----\n   @ex1 b c d\n----- -----\n', 'ex', 'ex1'],
  ["a header's cell", '(@ex1) One.\n\n   @ex1 b c d\n----- -----\n x y\n', 'ex', 'ex1'],
  ['a cell in a block quote', '(@ex1) One.\n\n> ----- -----\n>    @ex1 b c d\n> ----- -----\n', 'ex', 'ex1'],
  ['a cell in a list item', '(@ex1) One.\n\n- a\n\n    ----- -----\n       @ex1 b c d\n    ----- -----\n', 'ex', 'ex1'],
  ['a cell of a later row in a list item', '(@ex1) One.\n\n- a\n\n    ----- -----\n    a     b\n\n       @ex1 b c d\n\n    c     d\n    ----- -----\n', 'ex', 'ex1'],
  ['a carriage return in the key', '(@ex) One.\n\nSee @ex\r1 here.\n', 'ex1', 'ex'],
  ["a header's cell, with a carriage return at each line's end", '(@ex1) One.\r\n\r\n   @ex1 b c d\r\n----- -----\r\n x y\r\n', 'ex', 'ex1'],
  ["a multiline table's header, with a carriage return at each line's end", '(@ex1) One.\r\n\r\n   @ex1 b\r\n----- -----\r\n a     b\r\n\r\n-----\r\n', 'ex', 'ex1'],
  ["a header's cell over a rule with a carriage return in it", '(@ex1) One.\n---\r ---\n a b\n', 'ex', 'ex1'],
];

// ---------------------------------------------------------------------------
// Fences Pandoc does not read
// ---------------------------------------------------------------------------

/** A chunk of code whose body holds what looks like a key, a marker and an author and year. */
const CHUNK = 'x[1] (Doe, 2001) [7]\n@lru_cache [@ghost]';

/** A section whose fence has `info` after its run, and `[@ghost]` in its body after a blank line. */
const fenced = (info: string, run = FENCE): Form => [`${run}${JSON.stringify(info)}`, `Text [@islands].\n\n${run}${info}\nx\n\n[@ghost]\n${run}\n`];

/**
 * Fences whose attributes Pandoc never closes, so there is no code block and
 * it cites `ghost`. A backslash takes the next character with it (a closing
 * brace, a quotation mark, or the first space a tab stands for), a quoted
 * value does not open on white space, and a name is never cut in two.
 */
export const UNCLOSED_ATTRIBUTE_FENCES: readonly Form[] = [
  ...['{k=v\\}', '{.r k=v\\}', '{k=v\\\\\\}', '{k="a b\\"}', "{k='a b\\'}", '{#id k="a b\\"}', 'r {k=v\\}'].map((info) => fenced(info)),
  fenced('{k=v\\}', '~~~'),
  fenced('{k="a b\\"}', '~~~'),
  ...['{k=a\\\tb}', '{k=" v"}', "{k=' v'}", '{k=" \\" "}', '{.rk=x}', '{.rk=a\\ b}'].map((info) => fenced(info)),
];

/** Fences whose attributes Pandoc closes: the body is code, and nothing in it is a citation. */
export const CLOSED_ATTRIBUTE_FENCES: readonly Form[] = [
  ...['{.python k="a b"}', '{#id .r k=v}', '{.r k="C:\\\\dir\\\\x"}', '{k="C:\\dir\\x"}', '{k=v\\\\}', '{k="a\\\\"}', '{k=v\\}}', '{k="a\\"b"}', '{k=a\\ b}', '{k=\\ }', '{.a#b}'].map((info) => fenced(info)),
  fenced('{.python k="a b"}', '~~~'),
];

/** Drafts whose fence Pandoc reads as an inline code span: nothing in it is a citation. */
export const FAILED_FENCES: readonly Form[] = [
  ...['{r}', '{r setup, include=FALSE}', '{python}', 'python title="islands.py"', 'python linenums="1"', 'js filename', ' {r}'].map((info): Form =>
    [`${FENCE}${info}`, `Text [@islands].\n\n${FENCE}${info}\n${CHUNK}\n${FENCE}\n\nMore.\n`]),
  ['a chunk as the first block', `${FENCE}{r}\n${CHUNK}\n${FENCE}\n\nMore [@islands].\n`],
  ['a chunk right under a heading', `# Code\n${FENCE}{r}\n${CHUNK}\n${FENCE}\n\nMore [@islands].\n`],
  ['a longer fence around a shorter run', `Text [@islands].\n\n${FENCE}\`{r}\n${CHUNK}\n${FENCE}\nx [@ghost]\n${FENCE}\`\n\nMore.\n`],
  ['a chunk with a tag, a command and a list in it', `Text [@islands].\n\n${FENCE}{r}\n<div \\alpha\n- a\n> [@ghost]\n${FENCE}\n\nMore.\n`],
  ['a raw format', `Text [@islands].\n\n${FENCE}{=latex}\n${CHUNK}\n${FENCE}\n\nMore.\n`],
  ['a chunk closed at the end of a line', `Text [@islands].\n\n${FENCE}{r}\nx [@ghost] ${FENCE}\n\nMore.\n`],
];

/**
 * Drafts that print `line`, a citation or a quotation under a fence that only
 * looks like a failed one. Below a footnote's empty definition the fence is
 * in the note, which ends at the next line that defines one. And a fence with
 * attributes Pandoc reads (an identifier may start with a digit or a `_`, a
 * value may hold a quotation mark, a line may end inside the braces) is a
 * code block, which a longer run closes.
 */
export const bodiesOfText = (line: string): Form[] => [
  ...['[^zz]:', '   [^zz]: '].flatMap((empty) => [FENCE, `${FENCE}\``].map((fence): Form =>
    [`${fence}{r} under ${JSON.stringify(empty)}`, `See the note.[^a]\n\n${empty}\n\n${fence}{r}\n[^a]: ${line}\n${fence}\n`])),
  ["a chunk under an empty definition, with a carriage return at each line's end", `See the note.[^a]\r\n\r\n[^zz]:\r\n\r\n${FENCE}{r}\r\n[^a]: ${line}\r\n${FENCE}\r\n`],
  ...['{#1}', '{#_x}', "{k=v's}", '{k=a"b}', '{.r #1}', '{k="a\\"b"}', '{k={}', '{.r\n  .numberLines}', '{k="a\nb"}', '{\n#a}'].map((info): Form =>
    [`${JSON.stringify(info)} closed by a longer run`, `${FENCE}${info}\nfit <- lm(y ~ x)\n${FENCE}\`\n${line}\n${FENCE}\n`]),
];

/** Drafts with such a fence whose body is read as text: Pandoc cites `ghost`. */
export const FAILED_FENCES_OF_TEXT: readonly Form[] = [
  ['a blank line in the body', `${FENCE}{r}\nx [@ghost]\n\ny [7]\n${FENCE}\n`],
  ['no closing run', `${FENCE}{r}\nx [@ghost]\n`],
  ['a longer closing run', `${FENCE}{r}\nx [@ghost]\n${FENCE}\`\n`],
  ['a run on a line of the body', `${FENCE}{r}\nx ${FENCE} [@ghost]\n${FENCE}\n`],
  ['tildes', '~~~{r}\nx [@ghost]\n~~~\n'],
  ['a line of dashes under it', `${FENCE}{r}\n---\nx [@ghost]\n${FENCE}\n`],
  ['an indented line of dashes under it', ` ${FENCE}{r}\n ---\n x [@ghost] (Zed, 2001) [7]\n ${FENCE}\n`],
  ['a line block above it', `| verse line\n  ${FENCE}{r}\n  x [@ghost]\n${FENCE}\n`],
  ['a definition under it', `${FENCE}{r}\n: x [@ghost]\n${FENCE}\n`],
  ['a raw format with a blank line in the body', `${FENCE}{=latex}\nx\n\ny [@ghost]\n${FENCE}\n`],
  ['a raw HTML format with a blank line in the body', `${FENCE}{=html}\nx\n\ny [@ghost]\n${FENCE}\n`],
  // As text, its closer stands in the note and opens nothing.
  ['a raw format with a note in the body', `${FENCE}{=latex}\nx\n\n[^a]: A note.\n${FENCE}\n\ny [@ghost]\n\n${FENCE}\n`],
  ['a raw format under a bracket left open', `[@islands and @ghost\n\n${FENCE}{=latex}\nx\n\ny ] z\n${FENCE}\n`],
  ...bodiesOfText('As [@ghost] showed.'),
  // Each line of a table is a row, whatever it looks like.
  ['a fence in a table and in a bracket left open', `--\n[\n\n${FENCE}{.r}\n@ghost\n-\n${FENCE}\n]\n`],
  ['a fence in a table and in a bracket left open after a key', `--\n[@islands; see\n\n${FENCE}r\n@ghost\n-\n${FENCE}\n]\n`],
  // The chunk is code, and what looks like code below it is none: one key stands in both.
  ...NO_ATTRIBUTES.map((info): Form => [`~~~ ${info} below a chunk`, `${FENCE}{r}\nx [@ghost]\n${FENCE}\n\n~~~ ${info}\ny [@ghost]\n~~~\n`]),
  ['indented text above dashes, below a chunk', `${FENCE}{r}\nx [@ghost]\n${FENCE}\n\n    y [@ghost]\n---\n`],
];

/** Drafts with a chunk that Pandoc reads as code and the grammar as text, since something above may take its line. */
export const FAILED_FENCES_READ_AS_TEXT: readonly Form[] = [
  // Pandoc reads such a value bare, quotation marks and all, when the quotation never closes.
  ...['{k="a\\"}', "{k='a\\'}"].map((info) => fenced(info)),
  ['a chunk under a line of text', `Text\n${FENCE}{r}\nx [@ghost]\n${FENCE}\n`],
  ['a chunk in a list item', `- An item.\n\n  ${FENCE}{r}\n  x [@ghost]\n  ${FENCE}\n`],
  ["a chunk in a pipe table", `a | b\n---|---\n${FENCE}{r} |\n[@ghost] |\n${FENCE} |\n`],
  ['a chunk three columns in', `   ${FENCE}{r}\nx [@ghost]\n${FENCE}\n`],
  // What stands after the backticks, or in the lines under them, could open or close something else elsewhere.
  ...['{r, path="a\\\\b"}', '{r, x="a}', "{r, x='a}", '{r, x={a}}', '{r', '{r, x', 'r}', '{r}}', 'python title="a', 'python a\\b', 'python {r} x'].map((info): Form =>
    [`a chunk typed ${info}`, `${FENCE}${info}\nx [@ghost]\n${FENCE}\n`]),
  ...['[^a]: x [@ghost]', '[^a] x [@ghost]', '  [^a]: x [@ghost]', '[^a\nb]: x [@ghost]'].map((line): Form =>
    [`a chunk with the line ${JSON.stringify(line)}`, `${FENCE}{r}\nx\n${line}\n${FENCE}\n`]),
  ...['````', '   ````', 'x ````', '```` x'].map((line): Form => [`a chunk with the longer run ${JSON.stringify(line)}`, `${FENCE}{r}\n${line}\nx [@ghost]\n${FENCE}\n`]),
];

/** Drafts with a numeric marker typed after a line that only looks like a block quote's, or after a quotation mark that only code closes: Pandoc prints it as text of the paragraph. */
export const MARKERS_UNDER_A_QUOTE_LINE: readonly Form[] = [
  ['a quote line under text', 'See [@islands] first.\n\nText\n> quoted\nThen [7] holds.\n'],
  ...['```', '```{=latex}', '```}', '```r', '~~~'].flatMap((fence): Form[] => ['> quoted', '  > x = 1'].map((line) =>
    [`${fence} under text, and ${line} in it`, `See [@islands] first.\n\nCode follows:\n  ${fence}\n${line}\n  ${fence.slice(0, 3)}\nThen [7] holds.\n`])),
  ['a quote line under an item', 'See [@islands] first.\n\n- An item\n> quoted\nThen [7] holds.\n'],
  // The export's reader prints this one in a block quote, and plain Pandoc after a raw block.
  ...['~~~ {=html}', '```{=latex}'].map((fence): Form =>
    [`${fence} and a quote after a blank line in it`, `See [@islands] first.\n\n${fence}\n\n> quoted\n${fence.slice(0, 3)}\nThen [7] holds.\n`]),
  ['a quotation mark that one in a raw format closes', 'See [@islands] first.\n\nThey "say\n[7]\n```{=latex}\nso"\n```\n'],
  ['a quotation mark in a run of backticks that one in a raw format closes', 'See [@islands] first.\n\n```"}\n```[7]\n```{=html}\nr"\n```\n'],
];

// ---------------------------------------------------------------------------
// Footnote marks in quotations
// ---------------------------------------------------------------------------

/** A quotation of one work, in the paper's words but for the mark in it, which prints as the word "not" where Pandoc reads no note. */
const MARKED = 'The authors write "we study a relaxed version of this question by[^not] replacing holes with visible islands" [@islands].';
const NOTE = '[^not]: Emphasis added.';

/** Drafts whose quotation's mark is surely a note's: Pandoc prints a note's number there, and the quotation is read without it. */
export const NOTE_MARKS_LEFT_OUT: readonly Form[] = [
  ['a note under the paragraph', `${MARKED}\n\n${NOTE}\n`],
  ['a note above the paragraph', `${NOTE}\n\n${MARKED}\n`],
  ['a note right under a heading', `${MARKED}\n\n# Notes\n${NOTE}\n`],
  ['notes in a tight run', `${MARKED} More.[^b]\n\n[^b]: Another note.\n${NOTE}\n`],
  ['a note of two paragraphs', `${MARKED}\n\n${NOTE}\n\n    More of it.\n`],
  ['a mark before a comma', `${MARKED.replace('by[^not]', 'by[^not],')}\n\n${NOTE}\n`],
  ['two marks', `${MARKED.replace('[^not]', '[^b][^not]')}\n\n[^b]: Another note.\n${NOTE}\n`],
  ['a block quotation', `> we study a relaxed version of this question by[^not] replacing holes\n> with visible islands [@islands].\n\n${NOTE}\n`],
  ['another note mark before the quotation', `First.[^b] ${MARKED}\n\n[^b]: Another note.\n\n${NOTE}\n`],
];

/** Drafts whose quotation prints the mark as typed: Pandoc reads no note, and the quotation must be read with the mark in it. */
export const NOTE_MARKS_PRINTED: readonly Form[] = [
  ...inAHiddenComment(NOTE).map(([name, draft]): Form => [name, `${draft}${MARKED}\n`]),
  // No definition there.
  ['no definition', `${MARKED}\n`],
  ['a definition of another label', `${MARKED}\n\n[^Not]: Emphasis added.\n`],
  ['a definition after a no-break space', `${MARKED}\n\n\u00a0${NOTE}\n`],
  ['a definition after a form feed', `${MARKED}\n\n\f${NOTE}\n`],
  ['a definition after a byte-order mark', `${MARKED}\n\n\ufeff${NOTE}\n`],
  ["a definition in a paragraph's lazy quote", `${MARKED}\n\nSome text.\n> more\n>\n> ${NOTE}\n`],
  ["a definition in a note's lazy quote", `${MARKED}\n\n[^a]: First note.\n> ${NOTE}\n`],
  ["a definition on a paragraph's line", `${MARKED}\n\nSome text.\n${NOTE}\n`],
  ['a definition in a fence', `${MARKED}\n\n${FENCE}\n${NOTE}\n${FENCE}\n`],
  ['a definition in a fence with blank lines', `${MARKED}\n\n${FENCE}\n\n${NOTE}\n\n${FENCE}\n`],
  ['an indented definition', `${MARKED}\n\n    ${NOTE}\n`],
  ['a definition in a comment', `${MARKED}\n\n<!--\n\n${NOTE}\n\n-->\n`],
  ['a definition in a <pre> element', `${MARKED}\n\n<pre>\n\n${NOTE}\n\n</pre>\n`],
  ['a definition in a table', `${MARKED}\n\n-----\n a b\n\n${NOTE}\n\n-----\n`],
  ['a definition under a tag and a fence', `${MARKED}\n\n<div>${FENCE}\n\n${NOTE}\n\n${FENCE}\n`],
  ['a definition under a comment and a tilde fence', `${MARKED}\n\n<!-- c -->~~~\n\n${NOTE}\n\n~~~\n`],
  ['a definition under a tag and a rule', `${MARKED}\n\n<hr>-----\n a b\n\n${NOTE}\n\n-----\n`],
  ['a definition with a line of dashes under it', `${MARKED}\n\n${NOTE}\n---\n`],
  ['a definition with a line of = under it, a carriage return in it', `${MARKED}\n\n${NOTE}\n==\r=\n`],
  ['a definition with a line that defines it under it, after a carriage return', `${MARKED}\n\n${NOTE}\n\r: x\n`],
  ["a pipe table's header", `${MARKED}\n\n${NOTE} | b\n---|---\nc | d\n`],
  ['a definition list whose later term it is', `${MARKED}\n\nTerm\n:   text\n\n${NOTE}\n:   more\n`],
  // The mark stands in a note's own text, or is none.
  ['a mark in the text an empty definition takes', `A note.[^a]\n\n[^a]:\n\n${MARKED}\n\n${NOTE}\n`],
  ["a mark in its own note's text", `A note.[^not]\n\n[^not]:\n\n${MARKED}\n`],
  ["a mark in a note's text", `A note.[^a]\n\n[^a]: ${MARKED}\n\n${NOTE}\n`],
  ["a mark in a note's second paragraph", `A note.[^a]\n\n[^a]: Text.\n\n    ${MARKED}\n\n${NOTE}\n`],
  ['an escaped mark', `${MARKED.replace('[^not]', '\\[^not]')}\n\n${NOTE}\n`],
  ['a mark in code', `${MARKED.replace('[^not]', '`[^not]`')}\n\n${NOTE}\n`],
  ['a mark in a formula', `${MARKED.replace('[^not]', ' $x[^not]$')}\n\n${NOTE}\n`],
];

/** Drafts whose mark Pandoc reads as a note's and the grammar cannot be sure of, so the quotation is read with the mark in it, which blocks. */
export const NOTE_MARKS_KEPT: readonly Form[] = [
  ['an indented definition', `${MARKED}\n\n  ${NOTE}\n`],
  ['a definition in a block quote', `${MARKED}\n\n> ${NOTE}\n`],
  ['a definition in a list item', `${MARKED}\n\n- An item.\n\n  ${NOTE}\n`],
  ['an empty definition', `${MARKED}\n\n[^not]:\n    Emphasis added.\n`],
  ['a mark inside a word', `${MARKED.replace('by[^not]', 'b[^not]y')}\n\n${NOTE}\n`],
  ['a mark in a superscript', `${MARKED.replace('[^not]', '^[^not]^')}\n\n${NOTE}\n`],
  ['a mark in brackets', `${MARKED.replace('[^not]', '[[^not]]')}\n\n${NOTE}\n`],
  ['a mark with a bracket after it', `${MARKED.replace('[^not]', '[^not](a)')}\n\n${NOTE}\n`],
  ["a mark in a table's cell", `| a |\n|---|\n| ${MARKED} |\n\n${NOTE}\n`],
  ['a mark in an inline note', `A note.^[${MARKED}]\n\n${NOTE}\n`],
  ['a mark below a tag that does not end on its line', `x <y and more\n\n${MARKED}\n\n${NOTE}\n`],
];

// ---------------------------------------------------------------------------
// Parentheses after a note
// ---------------------------------------------------------------------------

const afterText = (typed: string): Form => [JSON.stringify(typed), `Text [@islands].\n\nMany.${typed}\n`];

/**
 * A bracket that opens with `^`, or that a `^` makes an inline note, is no
 * link's text: Pandoc prints what stands in the parentheses after it, and
 * cites `ghost`.
 */
export const KEYS_AFTER_A_NOTE: readonly Form[] = [
  ...[
    '[^1](@ghost)', '[^1](@ghost)\n\n[^1]: A note.', '[^a b](@ghost)', '^[note](@ghost)', '[^1](https://x.org/@ghost)', '![^a](@ghost)', '[^](@ghost)',
    '[^a^](@ghost)', '[^a](<@ghost>)', '[^a](@ghost "t")', '[^a](\n@ghost)', '[^1][@ghost]', '[a](https://x.org)[^1](@ghost)', ' x^[a](@ghost)',
    '^^[a](@ghost)', ' x^2^^[a](@ghost)', ' ^x^^[a](@ghost)', ' a^ b^[a](@ghost)', ' ^a^x^[a](@ghost)', ' [a^](u)^[b](@ghost)',
    ' \\\\^[a](@ghost)', '!^[a](@ghost)', '^[a [b] c](@ghost)',
  ].map(afterText),
];

/** A link all the same: what stands in the parentheses is its address, and Pandoc cites nothing there. */
export const ADDRESSES_AFTER_A_CARET: readonly Form[] = [
  ...[
    '[ ^a](@ghost)', '[\\^1](@ghost)', ' \\^[a](@ghost)', ' x^2^[a](@ghost)', ' 2^10^[a](@ghost)', ' ^[a](@ghost)^', ' x^[a](@ghost)^',
    ' x^ [a](@ghost)', ' `x^`[a](@ghost)', ' ^![a](@ghost)', ' ^[see [a](https://x.org/@ghost)]', ' ^[[a](@ghost)]', ' [[^1]](@ghost)', ' x^2^[7](u)', ' ^[1](https://x.org)^', ' word.^[1](u)^',
  ].map(afterText),
];

/** Text typed after a note that Pandoc prints, with the row `verify` gives it. */
export const TYPED_AFTER_A_NOTE: ReadonlyArray<readonly [typed: string, row: string]> = [
  ['[^1](10.1000/xyz123)', '10.1000/xyz123'],
  ['[^1](https://doi.org/10.1000/xyz123)', 'https://doi.org/10.1000/xyz123'],
  ['^[note](10.1000/xyz123)', '10.1000/xyz123'],
  ['^[Smith, 2020](u)', '[Smith, 2020]'],
  ['^[Smith, 2020][x]', '[Smith, 2020]'],
  ['^[Smith, 2020]: so', '[Smith, 2020]'],
  ['^[7](u)', '[7]'],
];
