// tests/link-destinations.test.ts — the addresses a draft links to, read once.
//
// A draft's links were found only by matching `https://` and a few other
// shapes on the characters as typed, so an address that Pandoc reads and the
// export prints as a live hyperlink passed: `//host`, `https&#58;//host`, a
// bare host as a link's target, `mailto:`, a reference definition, an
// `href`. linkDestinations reads every address the way Pandoc does, with
// backslash escapes and character references decoded, and
// identifiersInAddress reads what an address holds that is a typed citation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findCitations, findQuotes, findRawCitations, identifiersInAddress, linkDestinations } from '../bin/lib/citation-grammar.js';

/** The addresses of `md`, decoded, in order. */
const urls = (md: string): string[] => linkDestinations(md).map((d) => d.url);

test('link destinations: an inline link, an image and an autolink, with a title or not', () => {
  assert.deepEqual(urls('A [survey](https://a.example/s "Title") and ![fig](fig.png) and <https://b.example/d>.'), [
    'https://a.example/s', 'fig.png', 'https://b.example/d',
  ]);
  // An address with balanced parentheses, and a title in single quotes.
  assert.deepEqual(urls("See [x](https://a.example/f(b)c 'T') for it."), ['https://a.example/f(b)c']);
});

test('link destinations: each range is the address as typed, so a row can quote it', () => {
  const md = 'A [survey](https&#58;//a.example/s "Title") and <https://b.example/d>.';
  const found = linkDestinations(md);
  assert.deepEqual(found.map((d) => md.slice(d.start, d.end)), ['https&#58;//a.example/s', 'https://b.example/d']);
  assert.deepEqual(found.map((d) => d.url), ['https://a.example/s', 'https://b.example/d']);
});

test('link destinations: character references and backslash escapes are decoded', () => {
  assert.deepEqual(urls('[d](https&#58;//dashboards.example/vision)'), ['https://dashboards.example/vision']);
  assert.deepEqual(urls('[d](https&colon;//dashboards.example/vision)'), ['https://dashboards.example/vision']);
  assert.deepEqual(urls('[d](https&#x3A;//dashboards.example/vision)'), ['https://dashboards.example/vision']);
  assert.deepEqual(urls('[d](https://doi.org/10\\.1234/fake.5678)'), ['https://doi.org/10.1234/fake.5678']);
  assert.deepEqual(urls('<https://a.example/x&#46;y>'), ['https://a.example/x.y']);
});

test('link destinations: a destination with spaces or in angle brackets, as Pandoc reads one', () => {
  assert.deepEqual(urls('[x](foo bar baz)'), ['foo bar baz']);
  assert.deepEqual(urls('[x](foo bar "t")'), ['foo bar']);
  assert.deepEqual(urls('[x](<foo bar>)'), ['foo bar']);
  assert.deepEqual(urls('[x]( //a.example/b )'), ['//a.example/b']);
  assert.deepEqual(urls('[x](\n  //a.example/b\n)'), ['//a.example/b']);
});

test('link destinations: a protocol-relative address, a bare host, a same-document anchor and a relative path are each an address', () => {
  assert.deepEqual(urls('[s](//visionsurvey.example/report) [w](visionwiki.example) [m](#methods) [p](a/b.md)'), [
    '//visionsurvey.example/report', 'visionwiki.example', '#methods', 'a/b.md',
  ]);
});

test('link destinations: an empty address is no address', () => {
  assert.deepEqual(urls('[x]() and [y](<>) and [z]( )'), []);
});

test('link destinations: mailto and an e-mail autolink, which Pandoc makes a mailto link of', () => {
  assert.deepEqual(urls('<mailto:someone@example.com> and <someone@example.com> and [m](mailto:a@b.org)'), [
    'mailto:someone@example.com', 'mailto:someone@example.com', 'mailto:a@b.org',
  ]);
  // An address typed as prose is no link.
  assert.deepEqual(urls('Write to a@b.org for the data.'), []);
});

test('link destinations: a reference definition, however it is written', () => {
  const md = (def: string): string => `A survey [Vision Survey][vs] says so.\n\n${def}\n`;
  for (const [def, url] of [
    ['[vs]: //example.com/vs', '//example.com/vs'],
    ['[vs]: //example.com/vs "Title"', '//example.com/vs'],
    ['[vs]: <//example.com/a b>', '//example.com/a b'],
    ['   [vs]: //example.com/vs', '//example.com/vs'],
    // The address on the line under its label, and inside a block quote or a list item.
    ['[vs]:\n    //example.com/vs', '//example.com/vs'],
    ['[vs]:\n//example.com/vs "Title"', '//example.com/vs'],
    ['> [vs]: //example.com/vs', '//example.com/vs'],
    ['- [vs]: //example.com/vs', '//example.com/vs'],
    ['[vs]: https&#58;//example.com/vs', 'https://example.com/vs'],
  ] as const) {
    assert.deepEqual(urls(md(def)), [url], def);
  }
  // A footnote's label and a label in the middle of a line are none.
  assert.deepEqual(urls('A claim.[^1]\n\n[^1]: //example.com/note is text.\n'), []);
  assert.deepEqual(urls('Text [x]: //example.com/z in a sentence.\n'), []);
});

// What follows a label is the address to Pandoc, as many words as there are,
// up to a title and attributes (`[vs]: //host/a b {.c}`), so a line that reads
// like a note is a definition too, and an address with words is read only where
// a block starts, as Pandoc has it.
test('link destinations: a definition with attributes, with words in its address, or with its title on the next line', () => {
  const md = (def: string): string => `A survey [Vision Survey][vs] says so.\n\n${def}\n`;
  for (const [def, url] of [
    ['[vs]: //example.com/vs {.external}', '//example.com/vs'],
    ['[vs]: //example.com/vs "T" {.external}', '//example.com/vs'],
    ['[vs]: //example.com/vs more words', '//example.com/vs more words'],
    ['[vs]: <//example.com/a b> "T"', '//example.com/a b'],
    ['[vs]: //example.com/vs\n"Title"', '//example.com/vs'],
    ['# Heading\n[vs]: //example.com/vs more words', '//example.com/vs more words'],
    ['[a]: //e.example/y\n[vs]: //example.com/vs more words', '//e.example/y,//example.com/vs more words'],
    ['[Note]: This is a note, not an address.', 'This is a note, not an address.'],
  ] as const) {
    assert.equal(urls(md(def)).join(','), url, def);
  }
  // A title alone, a title with more after it, and words in the middle of a paragraph are no address.
  for (const def of ['[vs]: "a title"', '[vs]: (a title)', '[vs]: //example.com/vs "T" extra', 'Some text.\n[vs]: more words here']) {
    assert.deepEqual(urls(md(def)), [], def);
  }
});

// A line break in an address is a space to Pandoc, and a blank line ends the paragraph.
test('link destinations: an address may hold a line break, and a blank line is the end of it', () => {
  assert.deepEqual(urls('[x](//visionsurvey.example/\nreport)'), ['//visionsurvey.example/ report']);
  assert.deepEqual(urls('[x](<//a.example/\nb>)'), ['//a.example/ b']);
  assert.deepEqual(urls('[d](https&#58;//dashboards.example/\n  vision)'), ['https://dashboards.example/ vision']);
  assert.deepEqual(urls('[x](a\nb\nc)'), ['a b c']);
  assert.deepEqual(urls('[x](//a.example/\n\nreport)'), []);
  assert.deepEqual(urls('[x](<//a.example/\n\nb>)'), []);
});

test('link destinations: raw HTML holds an address in href, src and the like', () => {
  assert.deepEqual(urls('<a href="//example.com/x">t</a> <img src=\'//e.example/i.png\'> <a HREF = //f.example/z>z</a>'), [
    '//example.com/x', '//e.example/i.png', '//f.example/z',
  ]);
  assert.deepEqual(urls('<a href="https&#58;//example.com/x">t</a>'), ['https://example.com/x']);
  // A tag with no address, and an attribute only named like one.
  assert.deepEqual(urls('<span class="a" data-href="//x.example">t</span> <em>e</em>'), []);
});

test('link destinations: code, math and an HTML comment hold no address', () => {
  assert.deepEqual(urls('Run `[x](//a.example/c)` and see $[y](//b.example/m)$ and <!-- [z](//c.example/h) -->.'), []);
  assert.deepEqual(urls('```\n[x](//a.example/c)\n[vs]: //b.example/d\n```\n'), []);
  assert.deepEqual(urls('Text.\n\n    [x](//a.example/c)\n\n    [vs]: //b.example/d\n'), []);
});

test('link destinations: a citation is no address, and a key that holds an @ stays a key', () => {
  assert.deepEqual(urls('A claim [@smith2020, p. 4] and [@a; @b] and @c.'), []);
});

test('link destinations: a link inside a block quote, a list item and a table cell is read', () => {
  assert.deepEqual(urls('> A [q](//q.example/a) here.\n\n- A [l](//l.example/a) here.\n\n| h |\n| - |\n| [t](//t.example/a) |\n'), [
    '//q.example/a', '//l.example/a', '//t.example/a',
  ]);
});

test('link destinations: a long text with no address is read in linear time', () => {
  const long = `${'[a'.repeat(20_000)}](`.repeat(2) + 'x)';
  const t = performance.now();
  linkDestinations(long);
  assert.ok(performance.now() - t < 2000, `${Math.round(performance.now() - t)} ms`);
  const lines = '[a](x\n'.repeat(20_000);
  const t3 = performance.now();
  linkDestinations(lines);
  assert.ok(performance.now() - t3 < 2000, `${Math.round(performance.now() - t3)} ms`);
  // A title that opens and runs over a line break, and the lines of a link in a container, are read for a few lines each.
  for (const run of ['[a](x "t\n', '[a](x\n  "t\n', '> [a](x\n> "t\n', '- [a](<x> "t\n  ']) {
    const t5 = performance.now();
    linkDestinations(run.repeat(20_000));
    assert.ok(performance.now() - t5 < 2000, `${JSON.stringify(run)}: ${Math.round(performance.now() - t5)} ms`);
  }
  const angles = '[a](<x\n'.repeat(20_000) + '>';
  const t4 = performance.now();
  linkDestinations(angles);
  assert.ok(performance.now() - t4 < 2000, `${Math.round(performance.now() - t4)} ms`);
  const defs = `${'[a]:\n'.repeat(20_000)}x\n`;
  const t2 = performance.now();
  linkDestinations(defs);
  assert.ok(performance.now() - t2 < 2000, `${Math.round(performance.now() - t2)} ms`);
});

// What an address holds that is a typed citation, for the readings that have
// an address and no text round it: Pandoc's, which holds a link's target.
test('identifiersInAddress: a DOI, an arXiv ID or a PubMed ID in an address, on any host', () => {
  assert.deepEqual(identifiersInAddress('https://link.springer.com/article/10.1234/fake.5678'), [['doi', 'https://link.springer.com/article/10.1234/fake.5678']]);
  assert.deepEqual(identifiersInAddress('https://www.doi.org/10.1234/fake.5678'), [['doi', 'https://www.doi.org/10.1234/fake.5678']]);
  assert.deepEqual(identifiersInAddress('arxiv.org/abs/2401.00001'), [['arxiv', 'arxiv.org/abs/2401.00001']]);
  assert.deepEqual(identifiersInAddress('https://pubmed.ncbi.nlm.nih.gov/12345678'), [['pmid', 'https://pubmed.ncbi.nlm.nih.gov/12345678']]);
  assert.deepEqual(identifiersInAddress('https://example.org/lookup?doi=10.1234%2Ffake'), [['doi', '10.1234%2Ffake']]);
});

test('identifiersInAddress: an address with no identifier, and a path that is no address', () => {
  for (const url of ['#methods', '//example.com/report', 'mailto:a@b.org', 'https://example.org/files/10.5/x', 'data/10.1234/x', 'fig.png']) {
    assert.deepEqual(identifiersInAddress(url), [], url);
  }
});

// An address spelled with character references hides its host or its DOI from
// a reader of the typed characters. The row quotes the address as typed, whole.
test('raw identifiers: a link whose address spells its identifier with character references is read, and quoted as typed', () => {
  for (const [kind, typed] of [
    ['doi', 'https://link.springer.com/article/10&#46;1234/fake.5678'],
    ['doi', 'https&#58;//link.springer.com/article/10.1234/fake.5678'],
    ['doi', 'https&#58;//www.doi.org/10.1234/fake.5678'],
    ['doi', 'https://doi&#46;org/10.1234/fake.5678'],
    ['doi', 'https://&#100;oi.org/10.1234/fake.5678'],
    ['doi', 'https://link.springer.com/article/10&#x2E;1234/fake&#46;5678'],
    ['arxiv', 'https://arxiv.org/&#97;bs/2401.00001'],
    ['arxiv', 'https://arxiv&#46;org/abs/2401.00001'],
    ['pmid', 'https://pubmed&#46;ncbi.nlm.nih.gov/12345678'],
  ] as const) {
    for (const md of [
      `A survey found 87% of teams use them ([the survey](${typed})).`,
      `A survey found 87% of teams use them ([the survey](${typed} "title")).`,
      `Coherence is long lived [@engel2007]. A survey found 87% of teams use them ([the survey](${typed})).`,
      // An autolink opens with a scheme as typed: `<https&#58;//…>` is no autolink.
      ...(typed.startsWith('https&#58;') ? [] : [`A survey found 87% of teams use them (<${typed}>).`]),
      `A survey found 87% of teams use them [the survey][s].\n\n[s]: ${typed}\n`,
      `A survey found 87% of teams use them (<a href="${typed}">the survey</a>).`,
    ]) {
      assert.deepEqual(findRawCitations(md).map((r) => [r.kind, r.raw]), [[kind, typed]], md);
    }
  }
});

test('raw identifiers: a link that holds no identifier once decoded is no typed citation', () => {
  for (const md of [
    'A survey ([the survey](https&#58;//example.org/report)).',
    'A survey ([the survey](https://example.org/files/10&#46;5/x)).',
    'A survey ([the survey](https://example.org/&#97;bs/2401)).',
    'A survey (<https&#58;//example.org/10&#46;12/x>).',
  ]) {
    assert.deepEqual(findRawCitations(md), [], md);
  }
});

test('raw identifiers: an identifier spelled with character references in code is code', () => {
  assert.deepEqual(findRawCitations('Fetch `[x](https://link.springer.com/article/10&#46;1234/x)` now.'), []);
});

// A DOI whose dot or slash is percent-encoded in an address is not read: that
// reach is the owner's to decide, and the readings agree on it (the
// percent-encoded slash after a registrant is the one spelling read).
test('raw identifiers: a percent-encoded dot in a publisher address is not read', () => {
  assert.deepEqual(findRawCitations('See ([x](https://link.springer.com/article/10%2E1234/fake.5678)).'), []);
  assert.deepEqual(identifiersInAddress('https://link.springer.com/article/10%2E1234/fake.5678'), []);
});

// A quoted attribute may hold spaces round its address (an HTML page's `href=" https://..."`),
// which a browser trims: the range and the row are the address, not the spaces.
test('link destinations: a space round an address is no part of it, in its range or its row', () => {
  const md = 'See <a href=" https://link.springer.com/article/10&#46;1234/fake.5678 ">the survey</a>.';
  const [d] = linkDestinations(md);
  assert.equal(md.slice(d!.start, d!.end), 'https://link.springer.com/article/10&#46;1234/fake.5678');
  assert.deepEqual(findRawCitations(md).map((r) => [r.kind, r.raw]), [['doi', 'https://link.springer.com/article/10&#46;1234/fake.5678']]);
});

// An autolink with any scheme is a link to Pandoc when the scheme is one it
// knows, and the export prints each as a live hyperlink.
test('link destinations: an autolink with any scheme is an address', () => {
  for (const autolink of [
    'sftp://h.example/x', 'irc://h.example/x', 'tel:+4912345', 'news:comp.x', 'data:text/html,hi', 'javascript:alert(1)', 'urn:isbn:123',
  ]) {
    assert.deepEqual(urls(`See <${autolink}> for it.`), [autolink], autolink);
    assert.deepEqual(urls(`See \`<${autolink}>\` for it.`), [], `${autolink} in code`);
  }
});

// Pandoc reads `<foo:[@k]>` and `<note:"q">` as text (it knows no such scheme),
// so what stands inside is a citation and a quotation: an autolink of any
// scheme is an address to refuse and never a span the readers skip.
test('link destinations: a citation or a quotation inside an autolink of a scheme Pandoc does not know is still read', () => {
  const cited = 'The authors write "a made-up finding about islands" <note:[@fake2020]> [@islands, p. 2].';
  assert.deepEqual(urls(cited), ['note:[@fake2020]']);
  assert.deepEqual(findCitations(cited).flatMap((c) => c.items.map((i) => i.key)), ['fake2020', 'islands']);
  const quoted = 'The authors write <note:"a made-up finding about islands"> [@islands, p. 2].';
  assert.deepEqual(findQuotes(quoted).map((q) => q.text), ['a made-up finding about islands']);
});

// A link's title that a line break follows is no link to Pandoc: it reads the
// text, quotation and citation included. A grammar that read a link there
// would skip them, and a made-up quotation or key would pass verify.
const QUOTE = 'a made-up finding about islands';
const KEY = 'fake2020';
for (const [form, link] of [
  ['an address and a title, then a line break', `[the note](url "${QUOTE}"\n)`],
  ['an address and a single-quoted title, then a line break', `[the note](url '${QUOTE}'\n)`],
  ['an address and a title, then spaces and a line break', `[the note](url "${QUOTE}"  \n)`],
  ['an address and a title, then a line break and spaces', `[the note](url "${QUOTE}"\n  )`],
  ['an address on a line of its own and a title, then a line break', `[the note](\nurl "${QUOTE}"\n)`],
  ['an address with spaces on a line of its own and a title, then a line break', `[the note](\n<u v> "${QUOTE}"\n)`],
  ['an address in angle brackets and a title on the next line, then a line break', `[the note](<u>\n"${QUOTE}"\n)`],
  ['an address in angle brackets and a title, then a line break', `[the note](<u> "${QUOTE}"\n)`],
  ['an address in angle brackets, then a line break', `[the note](<"${QUOTE}">\n)`],
  ['an address in angle brackets that holds a key, then a line break', `[the note](<u [@${KEY}]>\n)`],
  ['an image', `![the note](url "${QUOTE}"\n)`],
] as const) {
  test(`link destinations: ${form} is no link, and the quotation and the key in it are read`, () => {
    const md = `One claim rests on this work, see ${link} [@islands, p. 2]. And ${link.replace(QUOTE, `[@${KEY}]`).replace(`<"[@${KEY}]">`, `<u [@${KEY}]>`)} too.\n`;
    assert.deepEqual(urls(md), [], md);
    if (link.includes(QUOTE)) assert.ok(findQuotes(md).some((q) => q.text === QUOTE), `the quotation is read in ${JSON.stringify(md)}`);
    assert.ok(findCitations(md).some((c) => c.items.some((i) => i.key === KEY)), `the key is read in ${JSON.stringify(md)}`);
  });
}

// Pandoc takes a line break inside an address for a space, and reads a link
// whose title is on the same line as the `)` or where no title was read.
for (const [form, link, address] of [
  ['an address on a line of its own', '[the note](\nurl\n)', 'url'],
  ['an address in angle brackets on a line of its own', '[the note](\n<u v>\n)', '<u v>'],
  ['an address and a line break before the closing parenthesis', '[the note](url\n)', 'url'],
  ['a title on the line the closing parenthesis ends', '[the note](url "t"\n)'.replace('"t"\n)', '"t")'), 'url'],
  ['a quoted word on the line after the address, which is part of the address', `[the note](url\n"${QUOTE}"\n)`, `url "${QUOTE}"`],
  ['an address in angle brackets and a title on the next line', '[the note](<u>\n"t")', 'u'],
] as const) {
  test(`link destinations: ${form} is a link`, () => {
    const md = `One claim rests on this work, see ${link} [@islands, p. 2].\n`;
    assert.deepEqual(urls(md), [address], md);
    assert.deepEqual(findQuotes(md), [], 'what the link holds is no quotation');
  });
}

// A line break right after an angle-bracketed address ends nothing: Pandoc
// reads the address and finds no `)`.
test('link destinations: an address in angle brackets, a line break and the closing parenthesis is no link', () => {
  assert.deepEqual(urls('See [x](<u>\n) and [y](<u> \n) here.'), []);
});

test('link destinations: a blank line right after the opening parenthesis ends the paragraph, so it is no link', () => {
  assert.deepEqual(urls('See [x](\n\nurl "t") here.'), []);
  assert.deepEqual(urls('See [x](\n\nurl) here.'), []);
});

// Pandoc reads the paragraph of a list item, a block quote, a definition or a
// note with its indentation and its `>` marks taken off, so a quote mark that
// starts a line is part of the address (not a title after a space) and a `)`
// on a line of its own closes the link. The same lines in a plain paragraph
// are text, so the grammar cannot tell the two apart for sure, and it reads
// the address both ways: an address only, never markup, so a quotation or a
// key in the lines is read as any other (an over-read).
const CONTAINERS: ReadonlyArray<readonly [string, (md: string) => string]> = [
  ['a list item', (md) => `- ${md.replaceAll('\n', '\n  ')}`],
  ['an ordered list item', (md) => `1. ${md.replaceAll('\n', '\n   ')}`],
  ['a block quote', (md) => `> ${md.replaceAll('\n', '\n> ')}`],
  ['a list item in a block quote', (md) => `> - ${md.replaceAll('\n', '\n>   ')}`],
  ['a block quote in a block quote', (md) => `> > ${md.replaceAll('\n', '\n> > ')}`],
  ['a definition', (md) => `Term\n\n:   ${md.replaceAll('\n', '\n    ')}`],
];
/** The paragraph a link stands in. */
const around = (link: string): string => `One claim rests on this work, see ${link} here.\n`;
for (const [form, link, address] of [
  ['a quoted word on a line of its own, then the closing parenthesis on another', '[the note](//evil.example/a\n"t"\n)', '//evil.example/a "t"'],
  ['a bare host, a quoted word and the closing parenthesis, each on a line', '[the note](evil.example\n"Teen Survey"\n)', 'evil.example "Teen Survey"'],
  ['a quoted word right after the opening parenthesis', '[the note](\n"t"\n)', '"t"'],
  ['a quoted word and more words on a line', '[the note](//evil.example/a\n"t" and more\n)', '//evil.example/a "t" and more'],
  ['an encoded address', '[the note](https&#58;//link.springer.com/article/10&#46;1234/fake.5678\n"t"\n)', 'https://link.springer.com/article/10.1234/fake.5678 "t"'],
  ['a title that runs over a line break', '[the note](//evil.example/a "t\nmore")', '//evil.example/a'],
  ['an address in angle brackets and a title that runs over a line break', '[the note](<//evil.example/a> "t\nmore")', '//evil.example/a'],
  ['an image', '![the note](//evil.example/a\n"t"\n)', '//evil.example/a "t"'],
] as const) {
  for (const [where, wrap] of [['a plain paragraph', (md: string) => md] as const, ...CONTAINERS]) {
    // In a plain paragraph the quote after the indentation is a title; only the title that runs on is a link there.
    if (where === 'a plain paragraph' && !link.includes('"t\nmore"')) continue;
    test(`link destinations: ${form} in ${where} is an address`, () => {
      const md = wrap(around(link));
      assert.deepEqual(urls(md), [address], JSON.stringify(md));
    });
  }
}

// What is read as an address in the lines of a container is read as text too:
// a made-up quotation or key there is still checked.
test('link destinations: the lines of a link in a container are an address and no markup, so a quotation and a key in them are still read', () => {
  for (const [form, wrap] of CONTAINERS) {
    const quoted = wrap(around(`[the note](//evil.example/a\n"${QUOTE}"\n)`));
    assert.deepEqual(urls(quoted), [`//evil.example/a "${QUOTE}"`], form);
    // (A block quote is itself a quotation, so what it holds is read inside the whole of it.)
    assert.ok(findQuotes(quoted).some((q) => q.text.includes(QUOTE)), `the quotation is read in ${form}`);
    const cited = wrap(around(`[the note](//evil.example/a\n"[@${KEY}]"\n)`));
    assert.ok(findCitations(cited).some((c) => c.items.some((i) => i.key === KEY)), `the key is read in ${form}`);
  }
  // The same in a paragraph: the title on a line after the opening
  // parenthesis is text to Pandoc, and its address is read as well.
  const paragraph = `One claim rests on this work, see [the note](\n "${QUOTE}"\n) [@islands, p. 2]. And [the note](\n "[@${KEY}]"\n) too.\n`;
  assert.deepEqual(urls(paragraph), [`"${QUOTE}"`, `"[@${KEY}]"`]);
  assert.ok(findQuotes(paragraph).some((q) => q.text === QUOTE));
  assert.ok(findCitations(paragraph).some((c) => c.items.some((i) => i.key === KEY)));
});

// Where the lines still end no link in a container: a title and then a line
// break before the `)`, a blank line, a title that never closes.
test('link destinations: a container ends a link where Pandoc does', () => {
  for (const [form, wrap] of CONTAINERS) {
    for (const link of [
      '[the note](//evil.example/a "t"\n)',
      '[the note](<//evil.example/a>\n"t"\n)',
      '[the note](//evil.example/a "t\n\nmore")',
      '[the note](//evil.example/a "t\nmore)',
      // The grammar's reading of an address stops at a blank line, but a line that holds only a `>` is not blank to it: it reads this one as a link, as it did.
      ...form.includes('block quote') ? [] : ['[the note](//evil.example/a\n\n"t")'],
    ]) {
      assert.deepEqual(urls(wrap(around(link))), [], `${form}: ${JSON.stringify(link)}`);
    }
  }
});

// The same address typed with character references, in the lines of a link in a container.
test('raw identifiers: a DOI spelled with character references in the lines of a link in a container is a row, quoted as typed', () => {
  const typed = 'https&#58;//link.springer.com/article/10&#46;1234/fake.5678';
  for (const [form, wrap] of CONTAINERS) {
    const md = wrap(`A survey found 87% of teams use them ([the survey](${typed}\n"t"\n)).\n`);
    const rows = findRawCitations(md);
    assert.equal(rows.length, 1, `${form}: ${JSON.stringify(rows)}`);
    assert.equal(rows[0]!.kind, 'doi', form);
    assert.ok(rows[0]!.raw.startsWith(typed), `${form}: ${rows[0]!.raw}`);
  }
});

// The reading of a definition and of a tag.
test('link destinations: a definition with words after a closing fence, a rule or a setext underline is read', () => {
  for (const before of ['```\ncode\n```', '~~~\ncode\n~~~', 'Intro.\n\n---', 'Intro.\n\n***', 'A heading\n=========']) {
    assert.deepEqual(urls(`[x][vs]\n\n${before}\n[vs]: //example.com/vs more words\n`), ['//example.com/vs more words'], before);
  }
  // The line of a paragraph that precedes it makes it text.
  assert.deepEqual(urls('[x][vs]\n\nSome words.\n[vs]: //example.com/vs more words\n'), []);
});

test('link destinations: a tag HTML readers take for one gives its addresses, with srcset and cite among them', () => {
  assert.deepEqual(urls('Intro <a href="//h.example/a"class=x>t</a> end.'), ['//h.example/a']);
  assert.deepEqual(urls('Intro <a/href="//h.example/a">t</a> end.'), ['//h.example/a']);
  assert.deepEqual(urls('Intro <img srcset="//h.example/a.png 1x, //h.example/b.png 2x"> end.'), ['//h.example/a.png 1x, //h.example/b.png 2x']);
  assert.deepEqual(urls('Intro <q cite="//h.example/q">text</q> end.'), ['//h.example/q']);
  // What opens like a tag in prose and holds no such attribute gives none.
  assert.deepEqual(urls('If x <y and z> w holds, data-src="x" is not one.'), []);
});

// What is known not to be read, so a change that reads it is a decision:
// each is a link or an `href` Pandoc makes, and the draft check does not see it.
test('link destinations: the known limits', () => {
  // A label that runs over a line break.
  assert.deepEqual(urls('[x][Vision Survey]\n\n[Vision\nSurvey]: //example.com/vs\n'), []);
  // A tag whose attribute holds a blank line: it spans two paragraphs.
  assert.deepEqual(urls('Intro <a href="//h.example/a" title="a\n\nb">t</a> end.'), []);
  // An address with more than eight line breaks.
  assert.deepEqual(urls(`See [x](//h.example/${'a\n'.repeat(10)}b) here.`), []);
  // A title with more than eight line breaks.
  assert.deepEqual(urls(`See [x](//h.example/a "${'t\n'.repeat(10)}t") here.`), []);
});
