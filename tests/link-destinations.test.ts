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
import { findRawCitations, identifiersInAddress, linkDestinations } from '../bin/lib/citation-grammar.js';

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
