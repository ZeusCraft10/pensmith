// tests/citation-grammar-prose.test.ts — the grammar reads as prose all the
// text Pandoc prints as prose, and skips only what Pandoc skips.
//
// A span the grammar skips as code is never checked: no citation, quotation
// or typed citation in it reaches the verifier. These cases are the ways it
// used to skip prose (a code span across paragraphs, an unclosed fence, an
// escaped backtick), the quotation forms it missed, the text of a cluster it
// never read, the typed reference lists and numeric markers it let through,
// and the code and URLs it read as citations. The Pandoc parity test checks
// the same cases against `pandoc -t json` where Pandoc is installed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codeRanges, findCitations, findQuotes, findRawCitations, inSorted, nonProseRanges } from '../bin/lib/citation-grammar.js';
import { draftProblems } from '../bin/lib/drafter-input.js';
import {
  DISPLAY_MATH_IN_DEFINITION, DOLLAR_IN_ITEM_CODE, DOLLAR_IN_SPLIT_FENCE, DOLLAR_NOT_IN_ITEM_CODE, LAZY_ITEM_IN_NOTE, MATH_ENDS, MATH_RUNS_ON,
  quotationAfterMathInDefinition, TYPED_AFTER_ENDED_MATH, TYPED_AFTER_RUN_ON_MATH,
} from './lib/math-lines.js';

const keys = (md: string): string[] => findCitations(md).flatMap((c) => c.items.map((i) => i.key));
const code = (md: string): string[] => codeRanges(md).map(([a, b]) => md.slice(a, b));
const quotes = (md: string): Array<[string, string[]]> =>
  findQuotes(md).map((q) => [q.text, q.citation ? q.citation.items.map((i) => i.key) : []]);
const raws = (md: string): Array<[string, string]> => findRawCitations(md).map((r) => [r.kind, r.raw]);

const Q = 'every lattice point in the plane is visible from the origin';

test('code: an inline code span ends at a blank line, so a stray backtick or a TeX quote hides nothing after it', () => {
  assert.deepEqual(keys('Run the `--force flag [@a].\n\nLater "q" [@b] and `code [@x]` here.\n'), ['a', 'b']);
  assert.deepEqual(code('Run the `--force flag [@a].\n\nLater "q" [@b] and `code [@x]` here.\n'), ['`code [@x]`']);
  const tex = "A ``islands problem'' [@a] is a variant.\n\nThe \"made up quote here now\" [@b].\n\nThis is the ``visible'' variant [@c].";
  assert.deepEqual(keys(tex), ['a', 'b', 'c']);
  assert.deepEqual(code(tex), []);
  assert.deepEqual(code('a `x\r\n\r\ny` b [@k]\r\n'), [], 'a CRLF blank line ends it too');
  // Pandoc runs a span on past a single line break, but in a line block or
  // a table row it does not; the grammar cannot always tell, so it reads such
  // a span as prose rather than risk skipping prose.
  assert.deepEqual(keys('a `x [@k]\ny` b'), ['k']);
  assert.deepEqual(code('a `x` b\nc `y` d'), ['`x`', '`y`']);
});

test('code: a backslash-escaped backtick opens nothing; an escaped backslash does not escape the backtick', () => {
  assert.deepEqual(keys('Escaped \\` tick [@a] and \\`more [@b]` here.'), ['a', 'b']);
  assert.deepEqual(code('Double escape \\\\`code [@a]` here.'), ['`code [@a]`']);
});

test('code: a span closes only on a run of exactly as many backticks; a run that closes nothing gives up one backtick', () => {
  assert.deepEqual(code('``a`b`` [@k] ``c``'), ['``a`b``', '``c``']);
  assert.deepEqual(code('a ``x`` [@k] ` y'), ['``x``']);
  // As in Pandoc: the run of three closes nothing, so its first two
  // backticks are text and the third opens a span that the next one closes.
  assert.deepEqual(code('```x [@a] and `y` [@b]'), ['`x [@a] and `']);
  assert.deepEqual(keys('```x [@a] and `y` [@b]'), ['b']);
});

test('code: an unclosed fence is text, and an opening fence needs a valid info string', () => {
  assert.deepEqual(keys('```\nunclosed [@a]\n\nmore [@b]\n'), ['a', 'b']);
  assert.deepEqual(keys('~~~\nunclosed [@a]\n'), ['a']);
  assert.deepEqual(keys('```R``` is a language [@a] and more ```x [@b]```.\n'), ['a']);
  assert.deepEqual(keys('```R```\nfoo [@a]\n```\n\nafter [@b]\n'), ['a', 'b']);
  assert.deepEqual(keys('~~~ R`x\nfoo [@a]\n~~~\n'), ['a'], 'no backtick in the info string, even after tildes');
  // Not a fence, and one inline code span to Pandoc, across lines. It is code
  // where it surely opens a block and closes in it, and prose elsewhere.
  assert.deepEqual(keys('```{r, echo=FALSE}\nfoo [@a]\n```\n'), []);
  assert.deepEqual(keys('Some text.\n```{r, echo=FALSE}\nfoo [@a]\n```\n'), ['a']);
  assert.deepEqual(keys('```{r, echo=FALSE}\nfoo\n\nbar [@a]\n```\n'), ['a']);
  // Plain Pandoc reads a raw block, which the longer run closes, and the export's reader a code span up to the next run of three.
  assert.deepEqual(keys('```{=html}\nx\n````\nfoo [@a]\n```\n'), ['a']);
  for (const open of ['```', '``` python', '```python {.x}', '```{.python}', '``` {.python .num}', '~~~R~~~', '```{=latex}', '```\tpython']) {
    const close = open.startsWith('~') ? '~~~' : '```';
    assert.deepEqual(keys(`${open}\nfoo [@a]\n${close}\n`), [], open);
  }
});

test('code: a fence closes on a run at least as long with nothing after it, indented at most three spaces', () => {
  assert.deepEqual(keys('````\nfoo [@a]\n```\nstill [@b]\n````\n\nafter [@c]\n'), ['c']);
  assert.deepEqual(keys('```\nfoo [@a]\n``` trailing\nstill [@b]\n```\n\nafter [@c]\n'), ['c']);
  assert.deepEqual(keys('```\nfoo [@a]\n    ```\n\nafter [@b]\n'), ['a', 'b'], 'indented four spaces, the run is not a closing fence');
});

test('code: a backtick fence interrupts a paragraph and a tilde fence does not', () => {
  assert.deepEqual(keys('para line [@z]\n```\nfoo [@a]\n```\nafter [@b]\n'), ['z', 'b']);
  assert.deepEqual(keys('para line [@z]\n~~~\nfoo [@a]\n~~~\nafter [@b]\n'), ['z', 'a', 'b']);
  // A code span open at the line end takes the fence lines in (Pandoc reads
  // [@a] as code, the grammar as prose), and `y` closes it, so [@b] is prose.
  assert.deepEqual(keys('para `x\n```\ncode [@a]\n```\ny` z [@b] and `w`\n'), ['a', 'b']);
});

test('code: an indented block after a blank line or a heading is code, but not in a list, a footnote or a definition', () => {
  assert.deepEqual(keys('para\n\n    code [@k]\n'), []);
  assert.deepEqual(keys('# H\n    code [@k]\n'), []);
  assert.deepEqual(keys('para\n\n\tcode [@k]\n'), []);
  assert.deepEqual(keys('para\n    lazy [@k]\n'), ['k'], 'an indented line in a paragraph is prose');
  assert.deepEqual(keys('para\n\n    code [@k]\n\n    more code [@j]\n\nafter [@m]\n'), ['m']);
  assert.deepEqual(keys('para\n\n    code [@k]\n   not code [@m]\n'), ['m']);
  assert.deepEqual(keys('- a\n\n    para `x` [@k]\n'), ['k'], 'a list continuation is prose');
  assert.deepEqual(keys('1. item\n\n    cont [@k]\n\nafter\n\n    code [@j]\n'), ['k']);
  assert.deepEqual(keys('[^1]\n\n[^1]: note\n\n    cont [@k]\n'), ['k']);
  assert.deepEqual(keys('Term\n\n:   def\n\n    cont [@k]\n'), ['k']);
  assert.deepEqual(keys('Term\n:   def\n\n    cont [@k]\n'), ['k']);
});

test('code: list items, link destinations, math, raw HTML and autolinks change how backticks pair, as in Pandoc', () => {
  assert.deepEqual(keys('a `x\n- y` b [@k] `z` c [@m] `\n'), ['k', 'm'], 'a lazy list marker line in a paragraph');
  assert.deepEqual(keys('[t](http://x`y) more [@k] `z`\n'), ['k']);
  assert.deepEqual(keys('$x`$ [@k] `y`\n'), ['k']);
  assert.deepEqual(keys('<span title="`">t</span> [@k] `y`\n'), ['k']);
  assert.deepEqual(keys('<!-- `x --> [@k] `y`\n'), ['k']);
  assert.deepEqual(keys('<http://x/`y> [@k] `z`\n'), ['k']);
  assert.deepEqual(keys('**`x** [@k] `y`\n'), []);
});

test('citations: @ in an autolink, a link or image destination or title, a reference definition or an HTML tag is not a citation', () => {
  assert.deepEqual(keys('See <https://medium.com/@lab/dataset-release> now.'), []);
  assert.deepEqual(keys('See [notes](https://medium.com/@lab/1234) now.'), []);
  assert.deepEqual(keys('See [notes](https://medium.com/@lab/1234 "title @tt") now.'), []);
  assert.deepEqual(keys('See [notes](<https://medium.com/@lab/x y>) now.'), []);
  assert.deepEqual(keys('See [notes][r].\n\n[r]: https://medium.com/@lab/def "t @tt"\n'), []);
  assert.deepEqual(keys('![img](https://x.org/@lab/a.png) now.'), []);
  assert.deepEqual(keys('<a href="https://medium.com/@lab">x</a> and <img src="@lab.png"> now.'), []);
  assert.deepEqual(keys('[notes](https://medium.com/@lab/1234)[@k] and [t](u) [@m]'), ['k', 'm']);
  // A bare URL is prose to Pandoc, and so is the @ in it.
  assert.deepEqual(keys('See https://medium.com/@lab/bare now.'), ['lab/bare']);
});

test('code: a block the grammar may misread never hides prose', () => {
  // Pandoc reads the comment as a raw block and the first ~~~ as a fence
  // closed by the second; without the raw block, the second ~~~ would open a
  // fence that hides @tilde. Read either way, nothing between is hidden.
  const md = '<!-- @r -->\n~~~\n[see @a; @b]\n\n(\n\n~~~\n@tilde\n~~~\n\nafter [@d]';
  for (const k of ['a', 'b', 'tilde', 'd']) assert.ok(keys(md).includes(k), `${k} is read: ${JSON.stringify(keys(md))}`);
  // A fence opened in a list item and closed at the margin: Pandoc closes it
  // only inside the item, so neither reading hides what the other prints.
  assert.deepEqual(keys('- item one\n\n  ```\n  code [@a]\n```\nafter [@b]\n```\n'), ['a', 'b']);
});

test('citations: the character before a narrative @ decides it as in Pandoc', () => {
  assert.deepEqual(keys('x_@k y'), ['k']);
  assert.deepEqual(keys(' @@k y'), ['k']);
  assert.deepEqual(keys('x@@k y'), ['k']);
  assert.deepEqual(keys(' \\\\@k y'), ['k'], 'an escaped backslash does not escape the @');
  assert.deepEqual(keys('x\\@k y'), []);
  assert.deepEqual(keys(' .@k y'), []);
  assert.deepEqual(keys('e.g.@k'), []);
  assert.deepEqual(keys('x…@k'), ['k']);
  assert.deepEqual(keys('1@k y and é@k'), []);
  // After a citation's key or an @word that cites nothing, an @ cites again.
  assert.deepEqual(keys('@a@b and x@y@z and e.g.@dot@ahk and x@y.z@w'), ['a', 'b', 'z', 'ahk']);
  assert.deepEqual(keys('\\@esc@a@b'), ['b'], 'after an escaped @, the word is a word');
});

test('quotes: a quotation in emphasis, strikeout, after a colon or a dash is a quotation', () => {
  for (const md of [
    `They wrote *"${Q}"* [@k].`,
    `They wrote **"${Q}"** [@k].`,
    `They wrote _"${Q}"_ [@k].`,
    `They wrote ~~"${Q}"~~ [@k].`,
    `They wrote:"${Q}" [@k].`,
    `They wrote —"${Q}" [@k].`,
    `They wrote *'${Q}'* [@k].`,
  ]) {
    assert.deepEqual(quotes(md), [[Q, ['k']]], md);
  }
});

test('quotes: a single quotation that opens with a bracket, an ellipsis, a digit, emphasis or a link is a quotation', () => {
  // Pandoc opens a single quote mark before any character but a space when
  // it does not follow a word, and reads each of these as a quotation.
  const rest = Q.slice('every'.length);
  for (const [open, close] of [["'", "'"], ['‘', '’']] as const) {
    for (const inner of [
      `[e]very${rest}`,
      `[E]very${rest}`,
      `...${Q}`,
      `…${Q}`,
      `40 per cent of the time ${Q}`,
      `*every*${rest}`,
      `_every_${rest}`,
      `**every**${rest}`,
      `[every lattice](https://example.org)${Q.slice('every lattice'.length)}`,
      `(every)${rest}`,
      `—every${rest}`,
    ]) {
      const md = `The authors claim that ${open}${inner}${close} [@k].`;
      assert.deepEqual(quotes(md), [[inner, ['k']]], md);
    }
  }
  // A decade and the clipped words stay apostrophes.
  assert.deepEqual(quotes("In the '90s and the ‘80s the result was new, and the authors' proof is short [@k]."), []);
  assert.deepEqual(quotes("'Tis the season, and all of 'em came 'cause rock 'n' roll was on [@k]."), []);
});

test('quotes: guillemets, low-high quotes, single guillemets and corner brackets are quotation marks', () => {
  for (const md of [
    `Ils écrivent «${Q}» [@k].`,
    `Ils écrivent « ${Q} » [@k].`,
    `Ils écrivent « ${Q} » [@k].`,
    `Sie schreiben „${Q}“ [@k].`,
    `Oni piszą „${Q}” [@k].`,
    `Sie schreiben ‚${Q}‘ [@k].`,
    `Sie schreiben »${Q}« [@k].`,
    `They wrote ‹${Q}› [@k].`,
    `They wrote 「${Q}」 [@k].`,
    `They wrote \`\`${Q}'' [@k].`,
  ]) {
    assert.deepEqual(quotes(md), [[Q, ['k']]], md);
  }
});

test('quotes: quotation marks typed as character references are quotation marks, and the words between them are read decoded', () => {
  // Pandoc prints each reference as the mark itself, so the export shows a
  // quotation there whatever the draft typed.
  for (const [open, close] of [
    ['&ldquo;', '&rdquo;'],
    ['&#8220;', '&#8221;'],
    ['&#x201C;', '&#x201D;'],
    ['&#X201c;', '&#x201d;'],
    ['&quot;', '&quot;'],
    ['&laquo; ', ' &raquo;'],
    ['&bdquo;', '&ldquo;'],
    ['&lsquo;', '&rsquo;'],
    // A reference may stand for either mark of a pair whose other is typed.
    ['“', '&rdquo;'],
    ['&ldquo;', '”'],
  ] as const) {
    const md = `Its authors concluded that ${open}${Q}${close} [@islands, p. 2].`;
    assert.deepEqual(quotes(md), [[Q, ['islands']]], md);
    const [q] = findQuotes(md);
    assert.equal(md.slice(q!.start, q!.end), `${open}${Q}${close}`.trim(), `${md}: the quotation's span is its marks as typed`);
  }
  // A reference inside the words is decoded as well, and an apostrophe typed
  // as one before a letter closes nothing.
  assert.deepEqual(
    quotes('They wrote &ldquo;a famous construction due to Horton&rsquo;s method fails&rdquo; [@islands].'),
    [['a famous construction due to Horton’s method fails', ['islands']]],
  );
  // Two quotations in one paragraph, with marks of differing widths.
  assert.deepEqual(
    quotes(`First &#x201C;${Q}&rdquo; [@a], then &ldquo;${Q} again&#8221; [@b].`),
    [[Q, ['a']], [`${Q} again`, ['b']]],
  );
});

test('quotes: a reference to a quotation mark that Pandoc prints as typed, or that is an apostrophe, opens no quotation', () => {
  for (const md of [
    // Escaped, Pandoc prints `&ldquo;` as typed.
    `Its authors concluded that \\&ldquo;${Q}&rdquo; [@islands].`,
    // In a code span.
    `Its authors concluded that \`&ldquo;${Q}&rdquo;\` [@islands].`,
    // `&amp;` is the ampersand, and the rest is text.
    `Its authors concluded that &amp;ldquo;${Q}&amp;rdquo; [@islands].`,
    // Apostrophes.
    'They don&rsquo;t agree, and the authors&rsquo; data hold for every lattice point [@islands].',
    'The authors&rsquo; claim and the editors&#8217; view hold for every lattice point [@islands].',
    // A name HTML does not define is no mark.
    `Its authors concluded that &lquote;${Q}&rquote; [@islands].`,
  ]) {
    assert.deepEqual(quotes(md), [], md);
  }
});

test('quotes: a single mark typed as a character reference holds no quotation open after it, as Pandoc opens none there', () => {
  // Pandoc opens a quotation at a typed `‘` before a clipped word or a
  // decade, and may hold one open whose closer stands inside emphasis; then
  // a `'` after emphasis is read as opening a quotation. At a reference it
  // opens none, so that `'` is an apostrophe, as with no mark before it, and
  // the one quotation read is the one from the mark to its closer.
  const tail = "*Nature*'s editors said it helped all of the authors' work [@k].";
  const said = "em at the fair, and *Nature*'s editors said it helped all of the authors";
  assert.deepEqual(quotes(`We met &lsquo;${said}' work [@k].`).map(([text]) => text), [said]);
  assert.deepEqual(quotes(`In the 90s the ${tail}`), []);
  assert.deepEqual(
    quotes(`He wrote &lsquo;the *first&rsquo; step* was hard, and ${tail}`).map(([text]) => text),
    ['the *first'],
    'the quotation that closes inside emphasis is read, and nothing after it',
  );
  // Typed, the mark may open a quotation Pandoc holds open, so the `'` after
  // emphasis opens one the grammar checks.
  assert.deepEqual(quotes(`We met ‘em at the fair, and ${tail}`).map(([text]) => text), ['s editors said it helped all of the authors']);
});

test('quotes: an opening single mark typed as a reference is read before a clipped word, where a typed apostrophe is not', () => {
  // `&lsquo;` is the opening mark the author chose (`&rsquo;` is the
  // apostrophe), and the export prints it as one. The quotation from it to
  // its closer is read, so that words made up after a clipped word cannot
  // pass for prose; the same word after a typed `'` or a reference to the
  // straight one is an apostrophe.
  const words = 'n points in the plane contains either ℓ collinear points';
  for (const open of ['&lsquo;', '&#8216;', '&#x2018;']) {
    assert.deepEqual(quotes(`The authors write ${open}${words}' [@k].`), [[words, ['k']]], open);
  }
  for (const [md, text] of [
    [`&lsquo;Tis said in the U.S.'${Q}' [@k].`, `Tis said in the U.S.'${Q}`],
    [`He wrote &lsquo;em *first step*'${Q}' work [@k].`, `em *first step*'${Q}`],
    [`In the &#8216;90s the authors' work [@k] says ${Q}.`, '90s the authors'],
  ] as const) {
    assert.deepEqual(quotes(md).map(([found]) => found).slice(0, 1), [text], md);
  }
  for (const md of [
    `The authors write 'n points in the plane contains either' [@k].`,
    `Read &rsquo;em and &rsquo;Tis as written, and the &rsquo;90s ${Q} [@k].`,
    `Read &#39;em and &apos;Tis as written [@k].`,
  ]) {
    assert.deepEqual(quotes(md), [], md);
  }
});

test('quotes: a block quote in a list item, at any marker, is a block quotation', () => {
  assert.deepEqual(quotes(`- > ${Q} [@k]\n`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`1. > ${Q} [@k]\n`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`- item\n\n    > ${Q} [@k]\n`), [[Q, ['k']]]);
  // Two items are two quotations.
  assert.deepEqual(quotes(`- > ${Q} [@k]\n- > ${Q} too [@m]\n`), [[Q, ['k']], [`${Q} too`, ['m']]]);
});

test('quotes: a code span the grammar reads as prose does not pair its quote mark with a quotation after it', () => {
  // Pandoc reads `a\nb "c` as code. Read as prose, its quote mark would pair
  // with the one that opens the quotation after it, and the quotation would
  // go unchecked; it is found in either reading.
  const md = 'Use `a\nb "c` then ("every lattice point is visible from the origin") [@k].';
  assert.ok(quotes(md).some(([t, k]) => t === 'every lattice point is visible from the origin' && k.join() === 'k'), JSON.stringify(quotes(md)));
});

test("quotes: a ' after a word that ends in closing emphasis, an abbreviation's full stop or math is an apostrophe", () => {
  // Pandoc reads each of these as `’s` and `authors’`, with no quotation; read
  // as a quotation from `'s` to `authors'`, it would be a false NOT_FOUND.
  for (const md of [
    "*Nature*'s editors noted the result, and the authors' proof is short [@k].",
    "_Nature_'s editors noted the result, and the authors' proof is short [@k].",
    "**Table 1**'s rows hold the counts, and the authors' data agree [@k].",
    "***Nature***'s editors noted it, and the authors' proof is short [@k].",
    "The U.S.'s economy grew, and the authors' data show it [@k].",
    "A Ph.D.'s worth of work went into it, and the authors' proof is short [@k].",
    "The graph $G$'s vertices are coloured, and the authors' proof is short [@k].",
  ]) {
    assert.deepEqual(quotes(md), [], md);
  }
  // An opening delimiter before the mark still opens a quotation, after a
  // word too, and so does a closing one that ends no word.
  assert.deepEqual(quotes(`They wrote x*'${Q}'* [@k].`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`*a* *b* *'${Q}'* [@k].`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`See (UNESCO)'s ${Q}' [@k].`), [[`s ${Q}`, ['k']]]);
});

test("quotes: inside a single quotation Pandoc may still hold open, a ' after emphasis, an abbreviation or math opens one", () => {
  // Pandoc reads `As 'the *survey' put it*'…'` as one single quotation from
  // `'the` to the last mark: the ' inside the emphasis cannot close it, and
  // the one after `it*` is an apostrophe inside it. The grammar closes the
  // first at `survey'`, so the words after `it*` must still be read as
  // quoted. So too after a clipped word or a decade, which Pandoc may open.
  for (const md of [
    `As 'the *survey' put it*'${Q}' [@k].`,
    `As ‘the *survey’ put it*'${Q}' [@k].`,
    `As 'the **survey' put it**'${Q}' [@k].`,
    `As 'the _survey' put it_'${Q}' [@k].`,
    `'Tis said in the U.S.'${Q}' [@k].`,
    `'tis the graph $G$'${Q}' [@k].`,
    `In the '90s the *survey*'${Q}' [@k].`,
  ]) {
    assert.ok(quotes(md).some(([t, k]) => t.includes(Q) && k.join() === 'k'), `${JSON.stringify(md)}: ${JSON.stringify(quotes(md))}`);
  }
  // A single quotation that surely closed holds nothing open: Pandoc reads
  // the ' after `*Nature*` as an apostrophe.
  assert.deepEqual(quotes("'*the* survey' and *Nature*'s editors said the authors' data were fine [@k]."), [['*the* survey', ['k']]]);
  assert.deepEqual(quotes("‘the survey’ and the U.S.'s editors said the authors' data were fine [@k]."), [['the survey', ['k']]]);
  // A clipped word holds a quotation open only up to the first mark that may
  // close it: Pandoc closes `'n'` at once, and reads what follows as prose.
  assert.deepEqual(quotes("Rock 'n' roll was loud then, and the U.S.'s policy on point sets and the authors' data agree [@k]."), []);
  assert.deepEqual(quotes("Fish 'n' chips aside, *Nature*'s editors and the authors' data agree [@k]."), []);
  // Up to that mark, Pandoc may hold the quotation open, and a ' after an
  // abbreviation still opens one.
  assert.deepEqual(quotes("All of 'em came, and the U.S.'s policy and the authors' data agree [@k]."), [['s policy and the authors', ['k']]]);
});

test("quotes: a ' after a * or $ that Pandoc does not read as closing emphasis or inline math opens a quotation", () => {
  // Pandoc reads emphasis only inside one inline context. A `*` opened in a
  // link's text, an image's alt text, a note or a bracket does not close
  // after it; nor across list items, a heading's line, a definition, a
  // table's cells or a rule. There the `*` is literal, and so is a `$` in a
  // table cell or across list items; and display math `$$...$$` ends no
  // word. Pandoc reads each ' below as an opening quote mark.
  for (const md of [
    `See [the *survey](https://example.org) and the authors*'${Q}' [@k].`,
    `See ![the *survey](img.png) and the authors*'${Q}' [@k].`,
    `A note^[see *the survey] and the authors*'${Q}' [@k].`,
    `[see *a @j] b*'${Q}' [@k].`,
    `- *a\n- b*'${Q}' [@k].`,
    `# A *head\nb*'${Q}' [@k].`,
    `Term *a\n:   b*'${Q}' [@k].`,
    `*a\n***\nb*'${Q}' [@k].`,
    `*a\n\`\`\`\ncode\n\`\`\`\nb*'${Q}' [@k].`,
    `| h | i |\n|---|---|\n| *a | b*'${Q}' [@k] |\n`,
    `Head1    Head2\n-------- --------\n*a       b*'${Q}' [@k]\n`,
    `--- ---\n*ab b*'${Q}' [@k]\n--- ---\n`,
    `+-----+------+\n| h   | i    |\n+=====+======+\n| $a  | b$'${Q}' [@k] |\n+-----+------+\n`,
    `The bound $$n^2$$'${Q}' [@k].`,
    `- $x\n- y$'${Q}' [@k].`,
    `--- ---\n$ab b$'${Q}' [@k]\n--- ---\n`,
  ]) {
    assert.ok(quotes(md).some(([t]) => t === Q), `${JSON.stringify(md)}: ${JSON.stringify(quotes(md))}`);
  }
  // A multiline table's rows are blocks of their own, between blank lines.
  const multiline = `-------------------\nHead1    Head2\n-------- --------\n*a       b*'${Q}' [@k]\n\n*c       d*'${Q}' [@k]\n-------------------\n`;
  assert.deepEqual(quotes(multiline).map(([t]) => t), [Q, Q]);
  // In one inline context, emphasis around a citation or a bracket closes,
  // in a link's text too, and inline math ends a word.
  for (const md of [
    "*see [@j] here*'s editors noted it, and the authors' proof is short [@k].",
    "x *a [b] c*'s editors noted it, and the authors' proof is short [@k].",
    "[see *Nature*'s editors, and the authors' data](https://example.org) [@k].",
    "The norm $|x|$'s bound is tight, and the authors' proof is short [@k].",
  ]) {
    assert.deepEqual(quotes(md), [], md);
  }
});

test("quotes: a quotation in the prefix or suffix of a cluster inside a quotation is read too, and its words are not the outer quotation's", () => {
  // The outer quotation's checked text leaves out each cluster's own words,
  // so nothing else reads them: the quotation in a suffix is the cluster's.
  for (const [open, close, markOpen, markClose] of [
    ['“', '”', '"', '"'],
    ['"', '"', '"', '"'],
    ['"', '"', "'", "'"],
    ['‘', '’', '"', '"'],
    ['“', '”', '«', '»'],
    ['«', '»', '"', '"'],
    ['“', '”', '“', '”'],
    ['&ldquo;', '&rdquo;', '"', '"'],
    ['&lsquo;', "'", '"', '"'],
  ] as const) {
    const md = `The authors write ${open}Abel showed [@k, p. 2, ${markOpen}${Q}${markClose}] by the result${close} here.`;
    assert.deepEqual(quotes(md), [['Abel showed by the result', ['k']], [Q, ['k']]], md);
  }
  // A quotation in a prefix and one in a suffix, and a cluster whose own words quote nothing. The outer quotation goes to the last cluster in it.
  assert.deepEqual(
    quotes(`“See [see "${Q}" in @a, p. 2] and [@k] and [@b; @k, p. 4, 'x y z'] here”`),
    [['See and and here', ['b', 'k']], [Q, ['a']], ['x y z', ['b', 'k']]],
  );
  // A mark in a suffix that no mark in it closes reads nothing, and a quotation after the outer one is its own.
  assert.deepEqual(quotes(`“Abel showed [@k, p. 2, "unclosed] by the result” and "${Q}" [@k].`), [['Abel showed by the result', ['k']], [Q, ['k']]]);
  // What a suffix's clipped word holds open is not held after the quotation it is in.
  assert.deepEqual(quotes(`“Abel [@k, 'em words] more” and *Nature*'s editors said it helped all of the authors' work [@k].`), [['Abel more', ['k']]]);
  // The quotation in a block quote's citation is read as it is outside one.
  assert.deepEqual(quotes(`> Said “Abel showed [@k, p. 2, "${Q}"] by the result” here.\n`).map(([, k]) => k), [['k'], ['k']]);
});

test("quotes: a quotation inside a cluster's prefix or suffix is attributed to that cluster", () => {
  assert.deepEqual(quotes(`[@k, who write "${Q}"]`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`See @k [p. 4, "${Q}"] here.`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`[@a; @k, p. 4 "${Q}"]`), [[Q, ['a', 'k']]]);
  // A quotation outside a cluster does not close inside one.
  assert.deepEqual(quotes(`He said "${Q} [@k, see "x"] and more.`), [['x', ['k']]]);
});

test("raw citations: a DOI, an identifier or an author-year citation inside a cluster's prefix or suffix is typed as text", () => {
  assert.deepEqual(raws('[@islands2022, see also (Fabricated, 2019) and doi:10.9999/invented.2019]'), [
    ['author-year', '(Fabricated, 2019)'],
    ['doi', 'doi:10.9999/invented.2019'],
  ]);
  assert.deepEqual(raws('[@k, p. 3, Doe, 2019] and [@k Smith 2020]'), [['author-year', 'Doe, 2019'], ['author-year', 'Smith 2020']]);
  assert.deepEqual(raws('@k [see https://doi.org/10.1/x]'), [['doi', 'https://doi.org/10.1/x']]);
  // A work with initials and a year in a suffix is a second citation typed as text.
  assert.deepEqual(raws('[@k, see Smith, J. (2020)]'), [['author-year', 'Smith, J. (2020)']]);
  // The key, locator and ordinary suffixes are not, a volume and page included.
  assert.deepEqual(raws('[@10.1234/abc, pp. 33-35, emphasis added] and [@k, chap. 3] and [-@k, in press]'), []);
  assert.deepEqual(raws('[@kant1781, vol. 2, p. 45] and @kant1781 [vol. 2, pp. 4-5] and [@k, 3(2), pp. 1-10]'), []);
  assert.deepEqual(raws('As the editors show in vol. 2 of the series, p. 45, the claim holds [@k].'), []);
  // Nor is a volume and page in running prose, after a comma or opening a
  // sentence, with no other part of an entry beside it.
  assert.deepEqual(raws('Kant argues, vol. 2, p. 45, that the thing is so [@kant1781].'), []);
  assert.deepEqual(raws('The first volume is long. Vol. 2, p. 45 adds the proof [@k].'), []);
  assert.deepEqual(raws('In 1781 Kant argues, vol. 2, p. 45, that in 1787 he saw it otherwise [@kant1781].'), []);
  // A word that opens a sentence as an adverb or a conjunction is no title,
  // on the line before or after a blank line too.
  for (const opener of ['However', 'Moreover', 'Thus', 'Here', 'Hence', 'Indeed', 'Specifically', 'Finally']) {
    for (const before of [
      '', 'The claim is old.\n', 'The claim is old?\n', 'A paragraph\n\n',
      // A sentence also ends in a capitalised word, a number, a citation or
      // a bracket, or in a year after a word in lower case.
      'The claim was made by Kant.\n', 'The claim is old [@k].\n', 'The claim is old (see above).\n',
      'It was in the CPR.\n', 'As in Fig. 2.\n', 'The claim is old [@k, p. 3].\n', 'It was printed in the U.S.\n',
      'Kant published it in 1781.\n', 'Kant published the first edition (1781).\n', 'It was printed in the 1780s.\n',
      'It was published in March 1781.\n', 'The sample was n = 1500.\n', 'The Critique of Pure Reason (CPR).\n',
      // A square bracket ends one as a round one does: after a year in lower
      // case, a citation with a year, words in lower case or an acronym.
      'Kant published it [in 1781].\n', 'The claim is old [@k, 2020].\n', 'The claim is old [see above].\n',
      'The Critique of Pure Reason [CPR].\n',
    ]) {
      const md = `${before}${opener}, vol. 2, p. 45 says otherwise [@kant1781].`;
      assert.deepEqual(raws(md), [], md);
    }
    // The text after a colon opens one too, on one line or wrapped, but a
    // word in -ly there may be a journal's title (`In: Quarterly, vol. 3`).
    for (const before of ['Kant wrote: ', 'Kant wrote:\n']) {
      const md = `${before}${opener}, vol. 2, p. 45 says otherwise [@kant1781].`;
      assert.deepEqual(raws(md), /ly$/.test(opener) ? [['reference', 'vol. 2, p. 45']] : [], md);
    }
  }
  // In an entry it is: after a quoted title, with a year in or right after
  // it, or on a list item's line.
  assert.deepEqual(raws('Smith, John. "Ghost Title." Phantom Letters, vol. 3, no. 2, 2020, pp. 1-10.'), [['reference', 'vol. 3, no. 2, 2020, pp. 1-10']]);
  assert.deepEqual(raws('G. Ghost, Phantom Letters, vol. 3, pp. 1-10, Jan. 2021.'), [['reference', 'vol. 3, pp. 1-10']]);
  assert.deepEqual(raws('- G. Ghost, Phantom Letters, vol. 3, pp. 1-10.'), [['reference', 'vol. 3, pp. 1-10']]);
  // So it is after a title, in a bracket of its own, and in an entry with no year.
  for (const [md, raw] of [
    ['As Ghost shows (Phantom Letters, vol. 3, pp. 1-10), it holds.', 'vol. 3, pp. 1-10'],
    ['See Phantom Letters, vol. 3, pp. 1-10 for the proof.', 'vol. 3, pp. 1-10'],
    ['G. Ghost, Phantom Letters, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Phantom Letters. Vol. 3, pp. 1-10.', 'Vol. 3, pp. 1-10'],
    ['See Ghost, G., *Journal of Phantom Studies*, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['The bound is tight (vol. 3, pp. 1-10).', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Nature, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    // After a name, a byline or a bracket, a one-word title in -ly is a title.
    ['G. Ghost, Monthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['G. Ghost, Quarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['G. Ghost,\nWeekly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, Gerald.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G., et al.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, Gerald H.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost G, Phantom P.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Gerald Ghost.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['The bound is tight (Monthly, vol. 3, pp. 1-10).', 'vol. 3, pp. 1-10'],
    // Joined initials end a byline too.
    ['Ghost, G.H.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G.H., Phantom, P.Q.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, J.-P.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Smith, J.R.R.\nHowever, vol. 2, p. 45 says otherwise.', 'vol. 2, p. 45'],
    // A date after a byline or a title, bare or in brackets, is the
    // author-date shape: its stop ends no sentence.
    ['Ghost, G. 2020.\nQuarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost G, Phantom P. 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost GH, Phantom PQ (2020).\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost JP, Phantom P (2020).\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. (in press).\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. (March 2020).\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. March 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. n.d.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Phantom letters. 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Phantom letters, 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    // A date in square brackets is one too, and so is a bracket that says
    // the work is not out yet, whatever stands before it.
    ['Ghost, G. [2020].\nQuarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. [n.d.].\nQuarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. [2020, March 3].\nQuarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Phantom letters (in press).\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Phantom letters (forthcoming).\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Phantom letters [in press].\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    // An editor's marker before the date stands where a name would.
    ['Ghost, G. (ed.) 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. (Ed.) 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G., Phantom, P. (eds.) 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G., Phantom, P. (Eds.) 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. (ed.) (2020).\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. [ed.] 2020.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    // Initials and names joined by a no-break or a narrow no-break space.
    ['Ghost, G. H.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. H.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. H.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Gerald Ghost.\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    // So is a publisher in brackets, and a bracket of title words in either kind.
    ['Gerald Ghost, Phantom letters (Phantom Press).\nQuarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost G, Phantom P. Phantom letters [Internet].\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Phantom Letters [Review].\nQuarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    // After a colon a word in -ly is a title: `In:` or a place of
    // publication may stand before it.
    ['Ghost, G. Phantom letters. In: Quarterly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Ghost, G. Collected Works. London:\nMonthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
    ['Kant wrote: Monthly, vol. 3, pp. 1-10.', 'vol. 3, pp. 1-10'],
  ] as const) {
    assert.deepEqual(raws(md), [['reference', raw]], md);
  }
  // Where the entry's own pattern flags its byline and date, its volume and
  // pages stay flagged as well.
  for (const [md, entry] of [
    ['Ghost, G. (2020).\nMonthly, vol. 3, pp. 1-10.', 'Ghost, G. (2020)'],
    ['Ghost, G. (n.d.).\nMonthly, vol. 3, pp. 1-10.', 'Ghost, G. (n.d.)'],
    ['Ghost, G. (2020, March 3).\nMonthly, vol. 3, pp. 1-10.', 'Ghost, G. (2020, March 3)'],
  ] as const) {
    assert.deepEqual(raws(md), [['reference', entry], ['reference', 'vol. 3, pp. 1-10']], md);
  }
});

test('raw citations: a bracket that cites a key but is no cluster prints its other parts as text, so a work typed there is flagged', () => {
  // Pandoc reads `[@k; Doe, 2019]` as a narrative @k inside a bracket, and
  // prints `Doe, 2019` as words.
  assert.deepEqual(raws('Others agree [@k; Doe, 2019].'), [['author-year', 'Doe, 2019']]);
  assert.deepEqual(raws('Others agree [@k, p. 3; see Doe, 2019].'), [['author-year', 'Doe, 2019']]);
  assert.deepEqual(raws('Others agree [see Doe 2019; @k].'), [['author-year', 'Doe 2019']]);
  assert.deepEqual(raws('Others agree [@k; and more besides].'), []);
});

test('raw citations: an identifier or an author-year citation inside TeX math is still typed text; a numeric marker there is not', () => {
  // Pandoc prints the argument of \text{} as words in the export.
  assert.deepEqual(raws('$\\text{see doi:10.9999/fake and (Smith, 2020)}$'), [['doi', 'doi:10.9999/fake'], ['author-year', '(Smith, 2020)']]);
  assert.deepEqual(raws('$\\text{doi:10.9999/fake}$ and $\\mathrm{10.9999/other}$ and $x + \\textrm{(Doe, 2019)}$'), [
    ['doi', 'doi:10.9999/fake'], ['doi', '10.9999/other'], ['author-year', '(Doe, 2019)'],
  ]);
  assert.deepEqual(raws('The set $[1, 2]$ is closed.'), []);
  // A ratio in math is not a DOI.
  assert.deepEqual(raws('The ratio $x = 10.0001/n$ is small [@k], and $\\frac{n}{10.0001/2}$ too.'), []);
  // Nor is it in math whose every command the math reader converts.
  assert.deepEqual(raws('A rate $\\SI{3}{\\metre\\per\\second} = 10.0001/n$ and $\\begin{aligned} y &= 10.0002/m \\end{aligned}$ [@k].'), []);
  // An identifier typed right before math is still one, without the `$`.
  assert.deepEqual(raws('See doi:10.9999/fake$x$ here.'), [['doi', 'doi:10.9999/fake$x']]);
});

test('raw citations: in math, Pandoc prints an identifier, an author and year, and what texmath cannot convert, so each is typed text', () => {
  // texmath prints `$(Doe, 2019)$` as (Doe,2019), the argument of
  // \operatorname, \mathtt and \mathsf as letters, and a span with a command
  // it cannot convert (\textup, \textsc, \emph, \hbox ...) as the TeX itself.
  assert.deepEqual(raws('Inline $(Doe, 2019)$ and $\\frac{(Smith, 2020)}{2}$ here.'), [
    ['author-year', '(Doe, 2019)'], ['author-year', '(Smith, 2020)'],
  ]);
  for (const [md, raw] of [
    ['$\\operatorname{doi:10.9999/fake}$', 'doi:10.9999/fake'],
    ['$\\mathtt{doi:10.9999/fake}$', 'doi:10.9999/fake'],
    ['$\\mathsf{arXiv:2101.00001}$', 'arXiv:2101.00001'],
    ['$doi:10.9999/fake$', 'doi:10.9999/fake'],
    ['$PMID 12345678$', 'PMID 12345678'],
    ['$https://doi.org/10.9999/fake$', 'https://doi.org/10.9999/fake'],
    ['$\\operatorname{10.9999/fake}$', '10.9999/fake'],
    ['$\\textup{see 10.9999/fake}$', '10.9999/fake'],
    ['$\\textsc{see 10.9999/fake}$', '10.9999/fake'],
    ['$\\emph{see 10.9999/fake}$', '10.9999/fake'],
    ['$\\hbox{see 10.9999/fake}$', '10.9999/fake'],
    ['$x \\textcolor{red}{y} = 10.9999/fake$', '10.9999/fake'],
    // So does any command the math reader does not convert, read as TeX
    // reads it, wherever it stands, and an environment it does not know.
    ['$\\jobname 10.9999/fake$', '10.9999/fake'],
    ['$\\foo 10.9999/fake$', '10.9999/fake'],
    ['$\\alphax = 10.9999/fake$', '10.9999/fake'],
    ['$\\text{\\jobname} = 10.9999/fake$', '10.9999/fake'],
    ['$\\begin{foo} x \\end{foo} = 10.9999/fake$', '10.9999/fake'],
  ] as const) {
    assert.deepEqual(raws(`The value ${md} holds.`).map(([, r]) => r), [raw], md);
  }
});

test('raw citations: a `\\\\` line break anywhere but between the rows of an environment makes the math typed text', () => {
  // Pandoc's math reader breaks a line only between the rows of an
  // environment such as `aligned` or `pmatrix` (not `equation`), or of
  // \substack, and only at the environment's own level, not inside a group,
  // \left…\right or an option in brackets. Anywhere else it cannot convert
  // the formula ("unexpected control sequence \\") and Pandoc prints it as
  // typed, the DOI included: `$x \\ref 10.1234/abcd$`, where TeX reads a
  // line break and the letters r, e, f, as well as `$x \\ y 10.1234/abcd$`.
  for (const [md, raw] of [
    ['$x \\\\ref 10.1234/abcd$', '10.1234/abcd'],
    ['$x \\\\ y 10.1234/abcd$', '10.1234/abcd'],
    ['$\\mbox{\\\\ref} 10.1234/abcd$', '10.1234/abcd'],
    ['$x \\\\emph{y} 10.1234/abcd$', '10.1234/abcd'],
    ['$\\\\Bbb 10.5555/xy.z$', '10.5555/xy.z'],
    ['$x \\\\cite{k} 10.1234/abcd$', '10.1234/abcd'],
    ['$x \\\\[2pt] y = 10.1234/abcd$', '10.1234/abcd'],
    ['$\\begin{equation} a \\\\ b \\end{equation} = 10.1234/abcd$', '10.1234/abcd'],
    ['$\\begin{aligned} a \\end{aligned} \\\\ b = 10.1234/abcd$', '10.1234/abcd'],
    ['$\\begin{aligned} {a \\\\ b} \\end{aligned} = 10.1234/abcd$', '10.1234/abcd'],
    ['$\\begin{aligned} \\left( a \\\\ b \\right) \\end{aligned} = 10.1234/abcd$', '10.1234/abcd'],
    ['$\\begin{aligned} \\sqrt[a \\\\ b]{c} \\end{aligned} = 10.1234/abcd$', '10.1234/abcd'],
    ['$\\substack{{a \\\\ b}} = 10.1234/abcd$', '10.1234/abcd'],
  ] as const) {
    assert.deepEqual(raws(`A ratio ${md} holds.`).map(([, r]) => r), [raw], md);
  }
  // Between the rows a `\\` is a line break, and the formula one the reader
  // converts. That holds for `\\ref` too: in `aligned` the reader reads a new
  // row and the letters r, e, f, and Pandoc prints a formula, so the number
  // in it is part of the formula, not a citation typed as text.
  for (const md of [
    '$$\\begin{aligned} a &= 10.0001/n \\\\ref \\end{aligned}$$',
    '$\\begin{aligned} a &= 10.0001/n \\\\ b &= c \\end{aligned}$',
    '$\\begin{pmatrix} a \\\\ b \\end{pmatrix} = 10.0001/n$',
    '$\\sum_{\\substack{i \\\\ j}} x = 10.0001/n$',
    '$\\begin{aligned} \\sqrt[3]{x} \\\\ [a, b) \\\\ \\bigl( c \\\\ d \\bigr) \\end{aligned} = 10.0001/n$',
    '$\\begin{array}{c} a \\\\[2pt] b \\end{array} = 10.0001/n$',
  ]) {
    assert.deepEqual(raws(`A ratio ${md} holds.`), [], md);
  }
  // A formula with no `\\` stays a formula.
  assert.deepEqual(raws('A ratio $x = 10.1234/abcd$ holds.'), []);
});

test("raw citations: a siunitx unit is part of a formula only in a unit's argument, where the math reader converts it", () => {
  // The math reader converts \metre, \kilo or \per only where siunitx reads
  // a unit: the unit argument of \SI, \si, \qty, \unit, \SIrange or
  // \qtyrange. Anywhere else it cannot convert the formula, and Pandoc
  // prints it as typed, the DOI included. The grammar reads this itself, so
  // it holds without Pandoc.
  for (const md of [
    '$\\metre 10.9999/fake$',
    '$x \\per 10.9999/fake$',
    '$\\kilo\\gram = 10.9999/fake$',
    '$\\SI{3}{\\metre} \\kilo = 10.9999/fake$',
    '$\\num{\\metre} = 10.9999/fake$',
    '$\\SI{\\metre}{\\metre} = 10.9999/fake$',
    '$\\SI{1}{{\\metre}} = 10.9999/fake$',
    '$\\text{\\metre} = 10.9999/fake$',
  ]) {
    assert.deepEqual(raws(`The value ${md} holds.`).map(([, r]) => r), ['10.9999/fake'], md);
  }
  for (const md of [
    '$\\SI{3}{\\metre} = 10.0001/n$',
    '$\\si{\\metre\\per\\second} = 10.0001/n$',
    '$\\qty[x]{1}{\\cubic\\metre} = 10.0001/n$',
    '$\\SIrange{1}{2}{\\metre} = 10.0001/n$',
    '$\\qtyrange{1}{2}{\\metre\\tothe{3}} = 10.0001/n$',
    '$\\unit{\\kilo\\gram} = 10.0001/n$',
    '$\\SI {1} {\\metre} = 10.0001/n$',
    '$\\SI[per-mode=symbol]{1}{\\metre\\per\\second} = 10.0001/n$',
    '$\\SI{1}[\\pounds]{\\metre} = 10.0001/n$',
  ]) {
    assert.deepEqual(raws(`The value ${md} holds.`), [], md);
  }
});

test("raw citations: Pandoc's answer finds the draft's formula through a block quote's markers and before an escaped dollar", () => {
  // Each TeX is what Pandoc 3.1.3 reads for the formula. A block quote's
  // `> ` markers are the quote's, not the formula's, and only one `$` closes
  // inline math, so a `\$` before it stays in the formula. The draft's span
  // of math holds the markers and its `$` signs, so it is read as Pandoc
  // reads it before it is looked up in Pandoc's answer.
  for (const [md, tex, raw] of [
    ['> A bound $x \\big\n> 10.9999/quote$ holds.\n', 'x \\big 10.9999/quote', '10.9999/quote'],
    ['> $$\n> \\left 10.9999/left\n> $$\n', '\n\\left 10.9999/left\n', '10.9999/left'],
    ['A bound $x \\big 10.9999/gg \\$$ holds.\n', 'x \\big 10.9999/gg \\$', '10.9999/gg'],
    ['> > A bound $x \\big\n> > 10.9999/nested$ holds.\n', 'x \\big 10.9999/nested', '10.9999/nested'],
    ['- > A bound $x \\big\n  > 10.9999/item$ holds.\n', 'x \\big 10.9999/item', '10.9999/item'],
  ] as const) {
    assert.deepEqual(findRawCitations(md, undefined, { unconvertedMath: new Set([tex]) }).map((r) => r.raw), [raw], JSON.stringify(md));
    // Without Pandoc's answer each is a formula: \left and \big are on the list.
    assert.deepEqual(findRawCitations(md), [], JSON.stringify(md));
  }
  // A `\right` that closes no `\left` is typed without Pandoc's answer too.
  for (const [md, raw] of [
    ['> A bound $\\right\n> 10.9999/right$ holds.\n', '10.9999/right'],
    ['A bound $\\right 10.9999/gg \\$$ holds.\n', '10.9999/gg'],
  ] as const) assert.deepEqual(findRawCitations(md).map((r) => r.raw), [raw], JSON.stringify(md));
});

test("raw citations: math Pandoc's math reader says it cannot convert is typed text, whatever its commands", () => {
  // \right, \big and \middle are commands the math reader converts beside a
  // delimiter, not standing alone: Pandoc then prints each formula as typed.
  // Where Pandoc is installed, the checks ask it which formulas its math
  // reader cannot convert and pass their TeX here, as Pandoc's reading
  // holds it (inline math's line breaks read as spaces).
  const md = 'A model $\\right 10.9999/right$ holds, $x \\big\n10.9999/big$ too, and\n$$\n\\middle 10.9999/middle\n$$\nas well, but not $x = 10.0001/n$.\n';
  const unconvertedMath = new Set(['\\right 10.9999/right', 'x \\big 10.9999/big', '\n\\middle 10.9999/middle\n']);
  assert.deepEqual(findRawCitations(md, undefined, { unconvertedMath }).map((r) => r.raw), ['10.9999/right', '10.9999/big', '10.9999/middle']);
  // Math the reader converts stays a formula.
  assert.deepEqual(findRawCitations('A ratio $x = 10.0001/n$ holds.', undefined, { unconvertedMath }), []);
});

test('math does not run across list items, definitions, line blocks or table cells, as in Pandoc', () => {
  // Pandoc reads none of these `$...$` as math: each `$` is in another list
  // item, definition, line or cell, so the text between them is prose.
  const items = '- Tickets cost $5 in the US [@k].\n- Doe (2019) found prices of 10$ in Europe.\n';
  assert.deepEqual(keys(items), ['k']);
  assert.deepEqual(raws(items), [['author-year', 'Doe (2019)']]);
  for (const md of [
    '- A claim [@k].\n- A bound of $n\n- see doi:10.9999/fake$ holds [@k].',
    'Term $x\n:   doi:10.9999/fake$ holds [@k].',
    'Term $x\n~   doi:10.9999/fake$ holds [@k].',
    '| $x\n| doi:10.9999/fake$ holds [@k].',
    'a  b\n-------- --------\n$a       doi:10.9999/fake$\n',
    '+-----+-------------------+\n| $a  | doi:10.9999/fake$ |\n+-----+-------------------+\n',
    '| h | i |\n|---|---|\n| $a | doi:10.9999/fake$ |\n',
    '- $$n\n- see doi:10.9999/fake$$ holds [@k].',
  ]) {
    assert.deepEqual(raws(md).map(([, r]) => r), ['doi:10.9999/fake'], JSON.stringify(md));
  }
  assert.deepEqual(quotes(`- Tickets cost $5 [@k].\n- They wrote "${Q}" at 10$ each [@k].`), [[Q, ['k']]]);
  // In a definition list with no blank line after its term, math that opens
  // in one definition ends at the next, as it does in a list item.
  for (const mark of [':', '~']) {
    assert.deepEqual(keys(`Term\n${mark}   first $x\n${mark}   second [@k] y$ more`), ['k'], mark);
    assert.deepEqual(quotes(`Term\n${mark}   first $x\n${mark}   They wrote "${Q}" [@k] y$ more`), [[Q, ['k']]], mark);
    assert.deepEqual(keys(`Term\n${mark}   first $x\n    lazy\n${mark}   second [@k] y$ more`), ['k'], mark);
  }
  // Math on one line, or across lines of one paragraph, is still math.
  assert.deepEqual(raws('A bound $x = 10.0001/n$ and $y\n= 10.0002/m$ here [@k].'), []);
  // In a paragraph, Pandoc reads math across a line that looks like a list
  // item, a line of a line block, a definition, a rule or a fence: none of
  // them can interrupt a paragraph. Only the line that opens the next list
  // item, definition or line of a line block, or the end of a definition's
  // term, ends the math (the test below).
  for (const md of [
    '$$\nx = 10.0001/n\n+ y\n$$',
    '$$\nx = 10.0001/n\n- y\n$$',
    'Text $$\n|x| = 10.1234/5678\n$$',
    'A bound $x\n- y = 10.0001/n$ holds [@k].',
    'A bound $x\n1. y = 10.0001/n$ holds [@k].',
    '$f(a,\nb) = 10.0001/n$ holds [@k].',
    'A bound $x\n```\ny = 10.0001/n$ holds [@k].',
    'Some text\nTerm $x\n:   y = 10.0001/n$ holds [@k].',
    'Para line\n| $x\n| y = 10.0001/n$ holds [@k].',
  ]) {
    assert.deepEqual(raws(md), [], JSON.stringify(md));
  }
});

test('math in a list item, a definition, a line block or a note runs on as far as Pandoc reads it, and ends only where Pandoc splits the block', () => {
  // A closing `$` read as an opener would make math of the text up to the
  // next `$`, hiding the citation and the quotation Pandoc prints there.
  for (const md of quotationAfterMathInDefinition(Q)) {
    assert.deepEqual(keys(md), ['islands'], JSON.stringify(md));
    assert.deepEqual(quotes(md), [[Q, ['islands']]], JSON.stringify(md));
  }
  // Display math in a definition is one formula, with nothing typed in it.
  assert.deepEqual(raws(DISPLAY_MATH_IN_DEFINITION), []);
  assert.deepEqual(keys(DISPLAY_MATH_IN_DEFINITION), ['k']);
  for (const md of [...MATH_RUNS_ON, ...MATH_ENDS]) assert.deepEqual(keys(md), ['k'], JSON.stringify(md));
  // Pandoc reads a CRLF line break as a `\n` one, one a backslash takes too:
  // read as a backslash before a `\r`, it would end the math at a blank line,
  // and its closing `$` would open math that hides `[@k]`.
  for (const md of [...MATH_RUNS_ON, ...MATH_ENDS]) {
    const crlf = md.replace(/\n/g, '\r\n');
    assert.deepEqual(keys(crlf), ['k'], JSON.stringify(crlf));
  }
});

test('a `$` in an indented code block in a list item, a definition or a note opens no math, and one in a paragraph there does', () => {
  // After a blank line, a line four columns past an item's text is code to
  // Pandoc. Read as an opener, its `$` would make math up to the next `$`,
  // hiding the citation Pandoc prints on the line under the code.
  for (const md of DOLLAR_IN_ITEM_CODE) assert.deepEqual(keys(md), ['k'], JSON.stringify(md));
  for (const md of DOLLAR_NOT_IN_ITEM_CODE) assert.deepEqual(keys(md), [], JSON.stringify(md));
});

test('a list-marker line that continues a note or a definition lazily ends only the items above it, never the note or the definition', () => {
  // Pandoc keeps a lazy line in the note or the definition, so the paragraph
  // after the blank line, four columns in, is still its text. Read as out of
  // the note, that paragraph would be an indented code block at the margin,
  // and the citation and any typed citation in it would go unread.
  for (const md of LAZY_ITEM_IN_NOTE) assert.deepEqual(keys(md), ['k'], JSON.stringify(md));
  const typed = '[^1]: - first point\n10.  second point\n\n    More text, as Ghost Monthly 12(3), 45-67 shows [1] and 10.9999/n1.\n\nText[^1]';
  assert.deepEqual(raws(typed), [['reference', '12(3), 45-67'], ['numeric', '[1]'], ['doi', '10.9999/n1']]);
});

test('a `$` in a fenced code block in a block quote or a list item opens no math', () => {
  // Pandoc reads the fence there as a code block. Read as an opener, its `$`
  // would make math up to the next `$`, hiding the citation under the closer.
  for (const md of DOLLAR_IN_SPLIT_FENCE) assert.deepEqual(keys(md), ['k'], JSON.stringify(md));
});

test('typed citations after a `$` that opens no math Pandoc reads stand in prose, a numeric marker in a quotation too', () => {
  // A numeric marker in a block quote is not reported, as the source's own,
  // so the verify tests cannot see whether math hides it: this checks it is
  // prose, as the DOI and the volume and its pages are.
  for (const { shape, md, doi } of [...TYPED_AFTER_ENDED_MATH, ...TYPED_AFTER_RUN_ON_MATH]) {
    const skip = nonProseRanges(md);
    for (const typed of [doi, '12(3), 45-67', '[1]']) {
      const at = md.indexOf(typed);
      assert.ok(at >= 0 && !inSorted(skip, at) && !inSorted(skip, at + typed.length - 1), `${shape}: ${typed}`);
    }
  }
});

test('math in a long loose definition list is read in time that grows with its length, not its square', () => {
  // Whether a block that opens with `:` continues a definition list depends
  // on every block above it up to the term.
  const md = ['Term', '', ...Array.from({ length: 4000 }, (_, i) => `:   def ${i} $x$ and $y\n    + z$ [@k${i}]\n`)].join('\n');
  const t = performance.now();
  assert.equal(keys(md).length, 4000);
  assert.ok(performance.now() - t < 2000, `${Math.round(performance.now() - t)} ms`);
});

test('raw citations: numeric markers are typed citations, but not an interval, a reference link, a definition, math or an escape', () => {
  assert.deepEqual(raws('It holds [1]. Others agree [2-4], [5, 7] and [8–10; 12].'), [
    ['numeric', '[1]'], ['numeric', '[2-4]'], ['numeric', '[5, 7]'], ['numeric', '[8–10; 12]'],
  ]);
  assert.deepEqual(raws('An interval [0, 1], a link [text][1], an escaped \\[1], math $[1, 2]$ and `[3]`.\n\n[1]: https://example.org\n'), []);
  // A source quoted with its own reference marker is quoted, not cited.
  assert.deepEqual(raws(`They wrote "a famous construction due to Horton [2] shows this" [@k].`), []);
});

test('raw citations: a typed reference list is typed citations', () => {
  const md = [
    'Text [@k].',
    '',
    '### References',
    '',
    '[1] G. Ghost and P. Phantom, "Ghost reference never verified," Phantom Letters, vol. 3, pp. 1-10, 2021.',
    '',
    'Ghost, G., & Phantom, P. (2021). Ghost reference never verified. *Phantom Letters*, 3(2), 1-10.',
    '',
    'Phantom P, Ghost G. Another ghost reference. Phantom Lett. 2020;4(1):11-20.',
    '',
    'Ghost, Gerald, and Paul Phantom. 2019. "A Chicago entry." Phantom Letters 2 (1): 3–9.',
    '',
  ].join('\n');
  const kinds = raws(md);
  for (const typed of ['### References', '[1]', 'vol. 3, pp. 1-10', 'Ghost, G., & Phantom, P. (2021)', '3(2), 1-10', '2020;4(1):11-20', 'Ghost, Gerald, and Paul Phantom. 2019.']) {
    assert.ok(kinds.some(([, r]) => r.includes(typed)), `${typed} is reported: ${JSON.stringify(kinds)}`);
  }
  for (const heading of ['## Bibliography', '**Works Cited**', 'References:', 'Literature Cited']) {
    assert.deepEqual(raws(`Text.\n\n${heading}\n\nMore text.`), [['reference', heading]], heading);
  }
  assert.deepEqual(raws('## References to earlier work\n\nThe term references is common.'), []);
});

test('raw citations: a reference list under another heading, in another language, or with no heading is typed citations', () => {
  const cases: Array<[string, string[]]> = [
    ['## Sources\n\n1. Smith J. Ghost paper. Phantom Letters 2021.\n2. Doe A. Another ghost. Nature 2019.\n',
      ['## Sources', '1. Smith J. Ghost paper. Phantom Letters 2021.', '2. Doe A. Another ghost. Nature 2019.']],
    ['## Further Reading\n\n- Smith, John. "Ghost Title." *Phantom Letters*, no. 3, 2020.\n',
      ['## Further Reading', '- Smith, John. "Ghost Title." *Phantom Letters*, no. 3, 2020.']],
    ['## Références\n\n- Dupont, Jean. *Titre fantôme*. Paris : Gallimard, 2019.\n',
      ['## Références', '- Dupont, Jean. *Titre fantôme*. Paris : Gallimard, 2019.']],
    // With no heading, list items that each name their authors, then a
    // title, then a year.
    ['Text [@k].\n\n- Smith, John. Ghost Title. Phantom Press, 2020.\n- Doe, Jane. *Another Ghost*. Nature, 2019.\n',
      ['- Smith, John. Ghost Title. Phantom Press, 2020.', '- Doe, Jane. *Another Ghost*. Nature, 2019.']],
    ['Text [@k].\n\n1. Smith JA, Doe A. Ghost paper. Phantom Lett. 2021.\n', ['1. Smith JA, Doe A. Ghost paper. Phantom Lett. 2021.']],
  ];
  for (const [md, typed] of cases) {
    const got = raws(md).map(([, r]) => r);
    for (const t of typed) assert.ok(got.includes(t), `${t} is reported in ${JSON.stringify(md)}: ${JSON.stringify(raws(md))}`);
  }
  for (const heading of ['### Reference', '## Works Referenced', '## Bibliographie', '## Literaturverzeichnis', '## Referencias', '## Bibliografía', '## Bibliografia', '## Referências', '## Sources Cited']) {
    assert.deepEqual(raws(`Text.\n\n${heading}\n\nMore text.`), [['reference', heading]], heading);
  }
  // A heading that may also name a history paper's archival sources, or a
  // count of citations, is a reference list only when entries follow it: a
  // list item, or a line shaped like an entry. Prose with a year is not one.
  for (const heading of ['## Sources', '## Citations', '**Sources**', '## Literatur', '## Quellen']) {
    assert.deepEqual(raws(`Text.\n\n${heading}\n\nThe data come from the 2019 census and from interviews held in 2020.\n`), [], heading);
    assert.deepEqual(raws(`Text.\n\n${heading}\n\n- Archive of the Harbour Board, minutes 1851-1880.\n`),
      [['reference', heading], ['reference', '- Archive of the Harbour Board, minutes 1851-1880.']], heading);
    assert.deepEqual(raws(`Text.\n\n${heading}\n\nSmith, John. Ghost Title. Phantom Press, 2020.\n`),
      [['reference', heading], ['reference', 'Smith, John. Ghost Title. Phantom Press, 2020.']], heading);
  }
  assert.deepEqual(raws('## Sources\n\nGhost, G., & Phantom, P. (2021). Ghost reference. *Phantom Letters*.\n').map(([, r]) => r),
    ['## Sources', 'Ghost, G., & Phantom, P. (2021)']);
  // Author-date and note-style entries with no list marker are entries too,
  // and once one line is, every line with a year under the heading is.
  for (const entry of [
    'Ghost, G. 2021. Phantom title. Journal of Things 3: 1–10.',
    'Gerald Ghost. 2021. Phantom Title. Phantom Press.',
    'Gerald Ghost, *Phantom Title* (Phantom Press, 2021).',
    'Gerald Ghost and Paul Phantom, "Phantom Title," *Phantom Letters* 3 (2021): 1–10.',
  ]) {
    assert.deepEqual(raws(`Text.\n\n## Sources\n\n${entry}\n`).map(([, r]) => r), ['## Sources', entry], entry);
  }
  assert.deepEqual(raws('## Sources\n\nGerald Ghost. 2021. Phantom Title. Phantom Press.\nThe harbour minutes of 1851.\n').map(([, r]) => r),
    ['## Sources', 'Gerald Ghost. 2021. Phantom Title. Phantom Press.', 'The harbour minutes of 1851.']);
  for (const prose of [
    'John Smith, the archivist, collected the letters in 1850.',
    'Most letters date from 1850. They were collected later, in 1902.',
  ]) {
    assert.deepEqual(raws(`Text.\n\n## Sources\n\n${prose}\n`), [], prose);
  }
  // An author-date list item is reported (as its authors and year, which its
  // own pattern reads first).
  assert.deepEqual(raws('Text [@k].\n\n- Ghost, G. (2020). Title. *J*, 3, 1–10.\n'), [['reference', 'Ghost, G. (2020)']]);
  // A volume with its pages is an entry after a lead-in a source has, and is
  // none in a statistic (the cases of the false-block tests have more).
  for (const typed of ['As 12(3), 45-67 shows it.', 'See 12(3), 45-67 and the rest.', 'It is in 10.9999/n1, 12(3), 45-67 and more.']) {
    assert.ok(raws(typed).some(([k, r]) => k === 'reference' && r === '12(3), 45-67'), typed);
  }
  assert.deepEqual(raws('Doses were 10 (2), 5-15 mg, and age was 54 (12), 21-80 years.'), []);
  // A list of events, people or places is not a reference list.
  assert.deepEqual(raws('- 1998: the first survey ran.\n- 2004: the second survey ran.\n'), []);
  assert.deepEqual(raws('- Paris, France, 2019: the summit met.\n- Rome, Italy, 2021: it met again.\n'), []);
  assert.deepEqual(raws('- Smith argued in 2020 that it holds.\n- Doe, Jane. She agreed.\n'), []);
});

test('the drafter is sent back for a numeric marker or a reference list it typed', () => {
  const problems = draftProblems({ draft: 'It holds [@k] and more [1].\n\n## References\n\n[1] A. Ghost, "T," J., 2020.\n', gaps: [] }, ['k']).join('\n');
  assert.match(problems, /writes a citation as text, "\[1\]"/);
  assert.match(problems, /types a reference list, "## References"; leave it out/);
});
