// tests/citation-grammar-detect.test.ts — what the citation grammar finds
// beyond Pandoc citations: raw identifiers and author-year prose written as
// text, bracketed citations that do not parse, and direct quotations with the
// citation each one is attributed to.
//
// The verifier used to see only `[@key]` clusters, so a DOI pasted into the
// text, an `(Author, 2020)` citation, a broken `[@ key]` and every quotation
// not followed by a bare lowercase `[@key]` reached the export unchecked.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  findCitations,
  findFailedFences,
  findQuotes,
  findRawCitations,
  findUnparseableCitations,
  noteBodies,
  sentenceSpan,
  type Quote,
} from '../bin/lib/citation-grammar.js';
import { extractQuotes } from '../bin/lib/quote-extractor.js';
import { cpuMs } from './lib/cpu-ms.js';
import { IDENTIFIER_LINKS, type IdentifierKind } from './lib/identifier-links.js';

const raws = (md: string): Array<[string, string]> => findRawCitations(md).map((r) => [r.kind, r.raw]);

test('raw identifiers: DOIs, doi.org URLs, arXiv IDs and PMIDs written as text', () => {
  const md = [
    'A bare DOI 10.1038/nature05678 and doi:10.1000/xyz123.',
    'A link (https://doi.org/10.1016/S0140-6736(97)11096-0).',
    'Preprints arXiv:1706.03762v5 and https://arxiv.org/abs/2103.00020 and arXiv: hep-th/9901001.',
    'PubMed PMID: 12345678, PMCID PMC7654321 and https://pubmed.ncbi.nlm.nih.gov/31234567/.',
  ].join('\n');
  assert.deepEqual(raws(md), [
    ['doi', '10.1038/nature05678'],
    ['doi', 'doi:10.1000/xyz123'],
    ['doi', 'https://doi.org/10.1016/S0140-6736(97)11096-0'],
    ['arxiv', 'arXiv:1706.03762v5'],
    ['arxiv', 'https://arxiv.org/abs/2103.00020'],
    ['arxiv', 'arXiv: hep-th/9901001'],
    ['pmid', 'PMID: 12345678'],
    ['pmid', 'PMCID PMC7654321'],
    ['pmid', 'https://pubmed.ncbi.nlm.nih.gov/31234567/'],
  ]);
});

test('raw author-year citations: parenthetical and narrative forms', () => {
  const md = [
    'Coherence is long lived (Engel et al., 2007, p. 4).',
    'Two groups agree (Smith & Lee, 2021; see also Doe 2019).',
    'Smith and Lee (2021) disagree, as does van der Berg (2018).',
    'Engel et al. (2007) were first; Smith’s (2020) review followed.',
    'Agencies report it too (WHO, 2020).',
  ].join('\n');
  assert.deepEqual(raws(md), [
    ['author-year', '(Engel et al., 2007, p. 4)'],
    ['author-year', '(Smith & Lee, 2021; see also Doe 2019)'],
    ['author-year', 'Smith and Lee (2021)'],
    ['author-year', 'van der Berg (2018)'],
    ['author-year', 'Engel et al. (2007)'],
    ['author-year', 'Smith’s (2020)'],
    ['author-year', '(WHO, 2020)'],
  ]);
});

test('raw citations: code, Pandoc citations, escapes and dates are not raw citations', () => {
  const md = [
    'Inline `10.1038/nature05678` and a key [@10.1234/abc] are fine.',
    '```',
    'doi:10.1000/fenced (Smith, 2020)',
    '```',
    'It happened in June (2020) and in (Summer 2019); also Brexit \\(2016).',
    'Figure 3 (2021 data) and a year range (2019-2020) are not citations.',
    'The Clean Air Act (1970), the Kyoto Protocol (1997) and the Framingham Heart Study (1948) are not either.',
  ].join('\n');
  assert.deepEqual(raws(md), []);
});

test('unparseable citations: an @ where a citation key should be, but no key parses', () => {
  const md = 'Broken [@ smith2020] and [@] and [-@] and [@-x]. Fine: [contact a@b.com], [text; @b], [@ok].';
  assert.deepEqual(findUnparseableCitations(md).map((u) => u.raw), ['[@ smith2020]', '[@]', '[-@]', '[@-x]']);
});

// A second key inside one citation's brackets is, to Pandoc, a citation
// within the citation. Nothing renders or checks it there, so the bracket is
// reported with that key.
test("unparseable citations: a second key inside a citation's brackets, with the key", () => {
  const inner = (md: string): Array<[string, string | undefined]> => findUnparseableCitations(md).map((u) => [u.raw, u.inner]);
  for (const [md, key] of [
    ['[@a, @b]', 'b'], ['[@a,@b]', 'b'], ['[@a and @b]', 'b'], ['[@a, see @b]', 'b'], ['[@a/@b]', 'b'], ['[@a&@b]', 'b'], ['[@a(@b)]', 'b'],
    ['[@a@b]', 'b'], ['[@a @b]', 'b'], ['[@a, -@b]', 'b'], ['[-@a, @b]', 'b'], ['[@a,\n@b]', 'b'], ['[@a, "@b"]', 'b'], ['[@a, *@b*]', 'b'],
    ['[see @b and @a]', 'a'], ['[see @b, and also @a, p. 3]', 'a'], ['[@a, p. 3 @b]', 'b'], ['[@a, p. 3 and @b, p. 4]', 'b'],
    ['[@a; see @b and @c]', 'c'], ['[@a, @a]', 'a'],
  ] as const) {
    assert.deepEqual(inner(`Text ${md} more.`), [[md, key]], md);
  }
  // One key to each part between semicolons, an `@` inside a word, an escaped
  // one, and one in code or math are no second key.
  for (const md of [
    '[@a; @b]', '[@a, p. 3; see @b, ch. 2]', '[@a, x@b]', '[@a, cf. foo@b.org]', '[@a, e.g.@b]', '[@a, 10@b]', '[@a, \\@b]',
    '[@a, `@b`]', '[@a, $@b$]', '[foo@b @a]', '@a [p. 3]', '@a and @b', '[@a] [@b]',
  ]) {
    assert.deepEqual(inner(`Text ${md} more.`), [], md);
  }
  // A bracket with no key that parses carries no key.
  assert.deepEqual(inner('Broken [@ smith2020].'), [['[@ smith2020]', undefined]]);
});

// A citation's brackets may hold other brackets (`[emphasis added]`, a link,
// a note). Pandoc reads the whole as one citation all the same, and a second
// key in it, after the inner bracket or inside it, as a citation within the
// citation.
test("unparseable citations: a second key inside a citation's brackets that hold other brackets", () => {
  const inner = (md: string): Array<[string, string | undefined]> => findUnparseableCitations(md).map((u) => [u.raw, u.inner]);
  for (const [md, key] of [
    ['[@a, p. 3 [emphasis added], and @b]', 'b'], ['[@a, see [the note] and @b]', 'b'], ['[see [x] @a, @b]', 'b'], ['[[x] @a and @b]', 'b'],
    ['[@a, [@b]]', 'b'], ['[see [x @b] and @a]', 'b'], ['[@a [x] [y @b]]', 'b'], ['[@a, [x @b] y]', 'b'], ['[@a, [[x] @b]]', 'b'],
    ['[@a, ^[a note on @b]]', 'b'], ['[@a, [x](https://y.example) @b]', 'b'], ['[@a, p. 3 [sic]; @b, and @c]', 'c'], ['[-@a, [x] -@b]', 'b'],
    ['[*see [x]* @a, @b]', 'b'], ['[@a, p. 3 [emphasis added],\nand @b]', 'b'],
  ] as const) {
    assert.deepEqual(inner(`Text ${md} more.`), [[md, key]], md);
  }
  // The citation is the inner bracket when the outer one is none.
  assert.deepEqual(inner('Text [note: [@a [x] @b] here] more.'), [['[@a [x] @b]', 'b']]);
  // One key to each part, an inner bracket with no key, a key in a link's
  // address or in code, a bracket that is a link's text or cites nothing in
  // one of its parts, and an escaped bracket are no second key.
  for (const md of [
    '[@a, p. 3 [emphasis added]]', '[see [x] and @a]', '[@a [x]; @b]', '[@a, [x]; [y] @b]', '[@a, [x](http://y/@b)]', '[@a, [x] `@b`]',
    '[@a, [x] b@c.org]', '[@a, [x] \\@b]', '[x [y] z; @a, @b]', '[@a [x]; see below]', '[@a, [x]](http://y) and @b', '@a [p. 3 [x] @b]',
    '[@a, \\[x] @b]', '[see [x]@a, [y]@b]',
  ]) {
    assert.deepEqual(inner(`Text ${md} more.`), [], md);
  }
  // A bracket left open is text; the brackets inside it are read as they stand.
  assert.deepEqual(inner('An open [bracket and [@a, [x] @b] here.\n\nAnother [@c, [y] and\n\n@d] paragraph.'), [['[@a, [x] @b]', 'b']]);
});

// An inline note (`^[...]`) and a span (`[...]{.class}`) hold running text.
// Pandoc reads the keys in one as citations side by side, so each is a
// citation of its own, checked with or without Pandoc, and none is a second
// key of the brackets.
test("citations: the keys in an inline note's or a span's brackets are citations of their own, and none is a second key", () => {
  const read = (md: string): string[] => findCitations(md).map((c) => `${c.narrative ? 'narrative' : 'bracketed'} ${c.items.map((i) => i.key).join(' ')}`);
  const inner = (md: string): Array<[string, string | undefined]> => findUnparseableCitations(md).map((u) => [u.raw, u.inner]);
  for (const [md, cites] of [
    ['^[Compare @a [p. 5] with @b [p. 12].]', ['narrative a', 'narrative b']],
    ['^[See @a and @b for reviews.]', ['narrative a', 'narrative b']],
    ['^[As @a argues [and see @b].]', ['narrative a', 'bracketed b']],
    ['^[See [@a] and @b.]', ['bracketed a', 'narrative b']],
    ['^[@a and @b]', ['narrative a', 'narrative b']],
    ['^[@a, @b]', ['narrative a', 'narrative b']],
    ['^[@a and\n@b]', ['narrative a', 'narrative b']],
    ['^[see [@a; @b]]', ['bracketed a b']],
    ['[see @a and @b]{.smallcaps}', ['narrative a', 'narrative b']],
    ['[@a [x] @b]{.y}', ['narrative a', 'narrative b']],
    ['^[x [see @a and @b]{.y} z]', ['narrative a', 'narrative b']],
    ['^[@a and @b]{.x}', ['narrative a', 'narrative b']],
    // A superscript closed before the note, and an escaped `^` before it.
    ['10^6^.^[See @a and @b.]', ['narrative a', 'narrative b']],
    ['a\\^b^[See @a and @b.]', ['narrative a', 'narrative b']],
    ['claim.^[See @a and @b.], and x^2^', ['narrative a', 'narrative b']],
  ] as const) {
    assert.deepEqual(read(`Text ${md} more.`), cites, md);
    assert.deepEqual(inner(`Text ${md} more.`), [], md);
  }
  // A citation's own brackets inside a note are read as anywhere else.
  assert.deepEqual(inner('Text ^[A note [@a, and @b] here.] more.'), [['[@a, and @b]', 'b']]);
  assert.deepEqual(inner('Text ^[[@a, @b]] more.'), [['[@a, @b]', 'b']]);
  assert.deepEqual(inner('Text [@a, ^[a note on @b]] more.'), [['[@a, ^[a note on @b]]', 'b']]);
  // No note and no span: the `^` closes a superscript or opens one around the
  // brackets, or is escaped, and a `{` after a space or a backslash opens no
  // attributes. Pandoc reads a citation there, with the second key inside it.
  for (const md of ['x^2^[@a and @b]', '^[x]^[@a and @b]', '^[x y]^[@a and @b]', '^[@a and @b]^', '\\^[@a and @b]', '[@a and @b] {.x}', '[@a and @b]\\{.x}']) {
    assert.deepEqual(inner(`Text ${md} more.`), [['[@a and @b]', 'b']], md);
  }
  // A bracket with no key that parses is reported in a note as anywhere else.
  assert.deepEqual(inner('Broken ^[@ smith2020].'), [['[@ smith2020]', undefined]]);
});

/** Each quotation as [quoted text, attributed keys]. */
function quotes(md: string): Array<[string, string[]]> {
  return findQuotes(md).map((q) => [q.text, q.citation ? q.citation.items.map((i) => i.key) : []]);
}

const Q = 'attention mechanisms alone suffice for sequence transduction';

test('quotes: the citation after the quote, in any Pandoc form, is the attribution', () => {
  assert.deepEqual(quotes(`They wrote "${Q}" [@vaswani2017, p. 2].`), [[Q, ['vaswani2017']]]);
  assert.deepEqual(quotes(`They wrote "${Q}" [@Vaswani2017].`), [[Q, ['Vaswani2017']]]);
  assert.deepEqual(quotes(`They wrote "${Q}" [@a; @b, ch. 3].`), [[Q, ['a', 'b']]]);
  assert.deepEqual(quotes(`They wrote "${Q}" (p. 2) [@k].`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`They wrote “${Q},” the authors argue [see -@k, p. 9].`), [[Q, ['k']]]);
});

test('quotes: a citation before the quote in the same sentence attributes it', () => {
  assert.deepEqual(quotes(`As [@k] put it, "${Q}".`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`@smith04 [p. 33] wrote that "${Q}".`), [[Q, ['smith04']]]);
  // A citation in an earlier sentence does not.
  assert.deepEqual(quotes(`Earlier work exists [@old]. Then someone wrote "${Q}".`), [[Q, []]]);
});

test('quotes: a work the sentence credits before the quotation (@key or [-@key]) keeps it over a citation later in the sentence', () => {
  assert.deepEqual(quotes(`@a [p. 1] wrote that "${Q}", which [@b] later disputed.`), [[Q, ['a']]]);
  assert.deepEqual(quotes(`[-@a, p. 1] wrote that "${Q}", as [@b] notes.`), [[Q, ['a']]]);
  assert.deepEqual(quotes(`Leuchtner and colleagues [-@a, p. 1] close by announcing that "${Q}", a remark built on in [@b].`), [[Q, ['a']]]);
  // A plain bracket before the quotation, or one right after it, is as before.
  assert.deepEqual(quotes(`Prior work [@a] differs, "${Q}", as stated in [@b].`), [[Q, ['b']]]);
  assert.deepEqual(quotes(`Building on [@a], they wrote "${Q}" [@b].`), [[Q, ['b']]]);
  assert.deepEqual(quotes(`Later work [@a] cites it. @b wrote "${Q}".`), [[Q, ['b']]]);
  // Only this sentence's citations count.
  assert.deepEqual(quotes(`@a [p. 1] wrote much. Then "${Q}", as [@b] notes.`), [[Q, ['b']]]);
});

/**
 * Each quotation as [quoted text, keys of the citation it is attributed to,
 * keys of the citation it is ambiguous with]. A quotation whose sentence
 * credits one work before it and cites another after it, with a sign between
 * where the credit may have ended, is attributed to the credited work and
 * ambiguous with the later one: it is the source of neither.
 */
function readings(md: string): Array<[string, string[], string[]]> {
  const keys = (c: { items: Array<{ key: string }> } | null | undefined): string[] => (c ? c.items.map((i) => i.key) : []);
  return findQuotes(md).map((q) => [q.text, keys(q.citation), keys(q.rival)]);
}

test('quotes: with no sign between the credited work and the quotation, the credited work alone keeps it', () => {
  // A comma right before the opening mark, a colon, a comma in the locator or
  // in a number, an apostrophe, a short parenthesis, a character reference, a
  // short quoted term and a citation right after the closing mark are no sign.
  assert.deepEqual(readings(`As @a put it, "${Q}", a point [@b] repeats.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a wrote, "${Q}", as [@b] notes.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1] wrote: "${Q}", as [@b] notes.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1, 2] wrote that "${Q}", as [@b] notes.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1] counts 1,000 islands in "${Q}", as [@b] notes.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1] gives the author's claim as "${Q}", noted in [@b].`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1] (see the note) wrote that "${Q}", as [@b] notes.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1]&nbsp;wrote that "${Q}", as [@b] notes.`), [[Q, ['a'], []]]);
  for (const reference of ['&amp;', '&rsquo;', '&#8209;', '&#x2011;', '&#X41;']) {
    assert.deepEqual(readings(`@a [p. 1] wrote about Q${reference}A as "${Q}", as [@b] notes.`), [[Q, ['a'], []]], reference);
  }
  assert.deepEqual(readings(`@a [p. 1] wrote that "${Q}", and [@b] agrees.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1] calls the points "visible islands" in the sense that "${Q}", as [@b] notes.`), [['visible islands', ['a'], []], [Q, ['a'], []]]);
  assert.deepEqual(readings(`@a wrote “${Q} one”, “${Q}”, says [@b].`), [[`${Q} one`, ['a'], []], [Q, ['a'], []]]);
  // The citation right after the closing mark is read first, whatever stands before.
  assert.deepEqual(readings(`As @a showed, Wrochna later wrote "${Q}" [@b].`), [[Q, ['b'], []]]);
  assert.deepEqual(readings(`@a [p. 1] states the aim; "${Q}" [@b].`), [[Q, ['b'], []]]);
});

test('quotes: a sign between the credited work and the quotation leaves it ambiguous with the citation after it', () => {
  // A `;`, a joining word anywhere between, a comma that opens a clause: the
  // sentences whose subject changes before the quotation, and the shapes that
  // used to take the later citation.
  const ambiguous = [
    `@a [p. 1] grants the point but "${Q}", a remark later built on in [@b].`,
    `@a [p. 1] studies a relaxed version and "${Q}", a remark later built on in [@b].`,
    `@a [p. 1] concedes this while "${Q}", as [@b] later notes.`,
    `@a [p. 1] states the aim; "${Q}", a remark later built on in [@b].`,
    `@a [p. 1] studies a variant; Wrochna instead writes that "${Q}", in [@b].`,
    `@a [p. 1] studies a variant, and "${Q}" is the claim made in [@b].`,
    `@a [p. 1] studies a variant: Wrochna instead writes that "${Q}", in [@b].`,
    `Leuchtner [-@a] studies a variant, whereas Wrochna holds that "${Q}", in [@b, p. 1].`,
    `Leuchtner and colleagues [-@a, p. 1] revisit the question and close by announcing that "${Q}", a remark built on in [@b].`,
    `@a [p. 1] studies it and the authors conclude that "${Q}", as [@b] notes.`,
    `As @a showed, Wrochna later wrote "${Q}", in [@b].`,
    `According to @a [p. 1], the authors conclude that "${Q}", a remark built on in [@b].`,
    `Leuchtner [-@a] and colleagues, in their opening, announce that "${Q}", as [@b] notes.`,
    `@a [p. 1] studies it \u2014 "${Q}" is how [@b] puts it.`,
    `@a [p. 1] studies it -- "${Q}" is how [@b] puts it.`,
    `@a [p. 1] calls them "islands" and writes that "${Q}", as [@b] notes.`,
  ];
  for (const sentence of ambiguous) assert.deepEqual(readings(sentence).filter(([text]) => text === Q), [[Q, ['a'], ['b']]], sentence);
  // The credited work still attributes it, so a repair that removes the work removes the quotation.
  assert.deepEqual(quotes(`@a [p. 1] states the aim; "${Q}", a remark later built on in [@b].`), [[Q, ['a']]]);
});

test('quotes: the ";" of text that is only shaped like a character reference is a sign', () => {
  // `1&2;`, `&#12ab;`, `&#x;`, `&_x;` and `&1;` are no references: Pandoc
  // prints each as typed, so the `;` stands between the credit and the quotation.
  for (const typed of ['cases 1&2;', '&#12ab;', '&#x;', '&_x;', '&1;', '&#xZZ;', '&;']) {
    assert.deepEqual(readings(`@a [p. 1] wrote ${typed} "${Q}", as [@b] notes.`), [[Q, ['a'], ['b']]], typed);
  }
});

test('quotes: only another quotation of ten words or more is a sign, and only with a citation after to tell it from', () => {
  const long = `${Q} one two three`;
  assert.deepEqual(readings(`@a wrote "${long}", "${Q}", says [@b].`), [[long, ['a'], []], [Q, ['a'], ['b']]]);
  assert.deepEqual(readings(`@a wrote "${long}" and "${Q}", says [@b].`), [[long, ['a'], []], [Q, ['a'], ['b']]]);
  assert.deepEqual(readings(`@a wrote “${long}”, “${Q}”, says [@b].`), [[long, ['a'], []], [Q, ['a'], ['b']]]);
  // With no citation after the quotation, or only the credited work's, there is no other work to tell it from.
  assert.deepEqual(readings(`@a [p. 1] studies a variant, and "${Q}" is the claim made.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1] states the aim; "${Q}", as [@a, p. 3] notes.`), [[Q, ['a'], []]]);
  assert.deepEqual(readings(`@a [p. 1] states the aim; "${Q}", as [@a; @b] notes.`), [[Q, ['a'], ['a', 'b']]]);
  // A bracket with no author before the quotation takes nothing from a later citation, as before.
  assert.deepEqual(readings(`@a [p. 1] wrote on this [@c], and "${Q}" is noted in [@b].`), [[Q, ['b'], []]]);
  assert.deepEqual(readings(`Prior work [@a] differs; "${Q}", as stated in [@b].`), [[Q, ['b'], []]]);
});

// How a stop is spelled inside a quotation's words, with the space before it where it is usual.
const ELLIPSES = [' \u2026', ' ...', ' &hellip;', ' &#8230;'];
const STOPS = [...ELLIPSES, '.', '!', '?', '&period;'];

test('quotes: a stop inside the words of another quotation ends no sentence, before the quotation or after it', () => {
  // The credit before the quotation stays within reach, so the sentence is as
  // ambiguous as it is without the stop, whichever way the stop is spelled.
  for (const stop of STOPS) {
    for (const words of [`short${stop} Then more words here`, `short${stop} [T]hen more words here`, `one two three four five six seven eight nine ten${stop} Then more words here`]) {
      assert.deepEqual(readings(`@a [p. 1] wrote "${words}" and that "${Q}", as [@b] notes.`).filter(([text]) => text === Q), [[Q, ['a'], ['b']]], words);
    }
    // A quotation after the one in question holds the stop.
    assert.deepEqual(readings(`@a [p. 1] grants the point but "${Q}" and "a${stop} Then" as [@b] notes.`).filter(([text]) => text === Q), [[Q, ['a'], ['b']]], stop);
    // With no sign between, the credit runs on into the quotation.
    assert.deepEqual(readings(`@a [p. 1] said "a${stop} Then" in that "${Q}", as [@b] notes.`).filter(([text]) => text === Q), [[Q, ['a'], []]], stop);
  }
  // A stop that closes the quotation ends the sentence, with its closing marks.
  for (const stop of [' \u2026', ' &hellip;', '.', '!']) {
    assert.deepEqual(readings(`@a [p. 1] calls it "a point${stop}" "${Q}" is what [@b] wrote.`).filter(([text]) => text === Q), [[Q, ['b'], []]], stop);
    assert.deepEqual(readings(`@a [p. 1] wrote "short${stop} Then more words here." "${Q}" is what [@b] wrote.`).filter(([text]) => text === Q), [[Q, ['b'], []]], stop);
  }
  // An ellipsis outside any quotation ends the sentence, as a full stop does.
  for (const stop of [...ELLIPSES, '.']) {
    assert.deepEqual(readings(`@a [p. 1] said${stop} And then "${Q}", as [@b] notes.`).filter(([text]) => text === Q), [[Q, ['b'], []]], stop);
  }
});

test('sentenceSpan: a stop inside the words of the quotations it is given ends no sentence', () => {
  const md = 'First point. @a [p. 1] wrote "short \u2026 Then more words here" and that "x y z" as [@b] notes. Last one.';
  const start = md.indexOf('"x y z"');
  const end = start + '"x y z"'.length;
  const cites = findCitations(md);
  // Read without the quotations, the ellipsis ends a sentence at the quotation's start.
  const [alone] = sentenceSpan(md, start, end, cites);
  assert.equal(md.slice(alone).trimStart().startsWith('Then more words here'), true);
  // Given them, only the full stop before the credit does.
  const [s, e] = sentenceSpan(md, start, end, cites, undefined, findQuotes(md, cites));
  assert.equal(md.slice(s, e).trim(), '@a [p. 1] wrote "short \u2026 Then more words here" and that "x y z" as [@b] notes.');
});

test('sentenceSpan: telling whether a stop is inside a quotation does not read every quotation for every stop', () => {
  // findQuotes asks sentenceSpan once for each quotation of a draft, with the
  // one list of the draft's quotations. The check for a stop must cost a
  // search of that list, not a scan of it, or a long paragraph of quotations
  // costs the product of its stops and every quotation of the draft.
  const md = Array.from({ length: 150 }, (_, i) => `@a [p. 1] wrote "short \u2026 Then more words here" and that "word${i} extra" as [@b] notes.`).join(' ');
  const cites = findCitations(md);
  const found = findQuotes(md, cites);
  assert.equal(found.length, 300);
  let reads = 0;
  const counted = found.map((q): Quote => {
    const copy = { ...q };
    for (const key of ['kind', 'start', 'end'] as const) {
      const value = q[key];
      Object.defineProperty(copy, key, { get: () => { reads += 1; return value; }, enumerable: true });
    }
    return copy;
  });
  // The answer is the same as with the plain quotations.
  for (const q of found) {
    assert.deepEqual(sentenceSpan(md, q.start, q.end, cites, undefined, counted), sentenceSpan(md, q.start, q.end, cites, undefined, found));
  }
  // Counted over the whole run: a few reads of each quotation, not one for each stop of its paragraph.
  assert.ok(reads <= 20 * found.length, `${reads} reads of ${found.length} quotations`);
});

test('quotes: single quotes, curly or straight; apostrophes are not quotes', () => {
  assert.deepEqual(quotes(`UK style: ‘${Q}’ [@k].`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`Straight: '${Q}' [@k].`), [[Q, ['k']]]);
  assert.deepEqual(quotes("The authors' view isn't new, and the model's claim stands [@k]."), []);
});

test('quotes: block quotes take the citation inside the block, or a citation line right after it', () => {
  assert.deepEqual(quotes(`Intro.\n\n> ${Q}\n> and more words here [@k, p. 4]\n\nAfter.`), [[`${Q} and more words here`, ['k']]]);
  assert.deepEqual(quotes(`Intro.\n\n>${Q}\n\n[@k, p. 4]\n`), [[Q, ['k']]]);
  assert.deepEqual(quotes(`As @k argues:\n\n> ${Q}\n\nNext paragraph.`), [[Q, ['k']]]);
  // A block quote with no citation of its own is not given to a citation in
  // an unrelated later paragraph.
  assert.deepEqual(quotes(`Intro.\n\n> ${Q}\n\nLater prose cites [@other] in passing.`), [[Q, []]]);
});

test('quotes: quotes inside code are not quotes', () => {
  assert.deepEqual(quotes(`Code \`"${Q}" [@k]\` only.`), []);
});

test('the smoother placeholders {{cite_K_M}} are never read as citations or citation text', () => {
  const md = 'A transition {{cite_0_1}} and {{cite_1_2}}.';
  assert.deepEqual(findCitations(md), []);
  assert.deepEqual(findRawCitations(md), []);
  assert.deepEqual(findUnparseableCitations(md), []);
});

test('raw author-year citations: Harvard page forms, bare pages, year ranges and square brackets', () => {
  const md = [
    'Coherence is long lived (Smith 2020: 45).',
    'It was shown twice (Smith, 2019-2021) and (Doe, 2018–19).',
    'The figure is on one page (Smith, 2020, 45) or a range (Lee, 2017, 12-14).',
    'Some write it in square brackets [Smith, 2020] or [see Doe & Lee, 2019].',
    'Narrative forms too: Smith (2020: 45) and Doe (2019, 7).',
  ].join('\n');
  assert.deepEqual(raws(md), [
    ['author-year', '(Smith 2020: 45)'],
    ['author-year', '(Smith, 2019-2021)'],
    ['author-year', '(Doe, 2018–19)'],
    ['author-year', '(Smith, 2020, 45)'],
    ['author-year', '(Lee, 2017, 12-14)'],
    ['author-year', '[Smith, 2020]'],
    ['author-year', '[see Doe & Lee, 2019]'],
    ['author-year', 'Smith (2020: 45)'],
    ['author-year', 'Doe (2019, 7)'],
  ]);
});

test('raw citations: named storms, recessions and outbreaks with their year are not citations', () => {
  const md = [
    'After Hurricane Katrina (2005) and Typhoon Haiyan (2013), the Great Recession (2008)',
    'and the Ebola Outbreak (2014) changed the field; so did the Great Depression (1929).',
    'A link [Smith, 2020](https://example.org) and an interval [0, 1] are not citations either.',
  ].join('\n');
  assert.deepEqual(raws(md), []);
});

test('quotes: a link or image title is not a quotation', () => {
  const title = 'a long link title of well over ten words that nobody would call a quotation';
  assert.deepEqual(quotes(`See [the source](https://example.org/a "${title}") and ![fig](f.png "${title}").`), []);
  assert.deepEqual(quotes(`See [the source][ref].\n\n[ref]: https://example.org/a "${title}"\n`), []);
});

test('quotes: a word clipped with a leading apostrophe does not open a quotation', () => {
  const md = "Critics dismissed 'em as fads, and 'tis said the field moved on, rock 'n' roll aside, as the authors' retrospective shows [@k].";
  assert.deepEqual(quotes(md), []);
  assert.deepEqual(quotes(`'Twas noted that '${Q}' [@k].`), [[Q, ['k']]]);
});

test('quotes and sentences: a CRLF blank line ends a paragraph, as an LF one does', () => {
  const lf = `An unclosed "quote starts here and runs on.\n\nNext paragraph closes it" with a citation [@k] and more words after.`;
  const crlf = lf.replace(/\n/g, '\r\n');
  assert.deepEqual(quotes(lf), []);
  assert.deepEqual(quotes(crlf), []);
  const md = `Intro.\r\n\r\nThen someone wrote "${Q}".\r\n\r\nLater prose cites [@other].`;
  assert.deepEqual(quotes(md), [[Q, []]]);
  assert.deepEqual(quotes(`As @k argues:\r\n\r\n> ${Q}\r\n\r\nNext paragraph.`), [[Q, ['k']]]);
});

test('raw citations: a lifespan or a period after a name is not a citation', () => {
  const md = [
    'Charles Darwin (1809–1882) and Immanuel Kant (1724-1804) wrote before Max Weber (1864–1920).',
    'Ada Lovelace (1815–52) saw it first; the Weimar Republic (1919–1933) and President Obama (2009–2017) came later.',
  ].join('\n');
  assert.deepEqual(raws(md), []);
  // A range in a bracketed author-year citation is still one.
  assert.deepEqual(raws('It held (Smith, 2019–2021) and [Doe, 2018-19].'), [
    ['author-year', '(Smith, 2019–2021)'],
    ['author-year', '[Doe, 2018-19]'],
  ]);
});

test('quotes: a quotation that opens with a capitalised clipped word is still a quotation', () => {
  const cause = 'Cause and effect cannot be separated in any of the systems we studied here';
  assert.deepEqual(quotes(`'${cause}' [@smith2020].`), [[cause, ['smith2020']]]);
  const til = 'Til the end of the trial the effect held in every cohort we studied';
  assert.deepEqual(quotes(`As they put it, '${til}' [@smith2020].`), [[til, ['smith2020']]]);
  // `'Tis` and `'Twas` are clipped words whatever their case.
  assert.deepEqual(quotes(`'Tis noted that '${Q}' [@k].`), [[Q, ['k']]]);
});

test('quotes: a line that only looks like a link reference definition is still read', () => {
  const q = 'the effect of the treatment is robust to every baseline we tried here';
  assert.deepEqual(quotes(`[Translation]: "${q}" [@smith2020].`), [[q, ['smith2020']]]);
  assert.deepEqual(quotes(`[Note]: see https://example.org/a "${q}" [@smith2020].`), [[q, ['smith2020']]]);
  // A real definition's title, in any of its three forms, is not a quotation.
  const title = 'a long link title of well over ten words that nobody would call a quotation';
  for (const t of [`"${title}"`, `'${title}'`, `(${title})`]) {
    assert.deepEqual(quotes(`See [the source][ref].\n\n[ref]: <https://example.org/a> ${t}\n`), [], t);
    assert.deepEqual(quotes(`See [the source][ref].\r\n\r\n  [ref]:https://example.org/a ${t}\r\n`), [], t);
  }
});

test('quotes: a braced key that wraps a cluster leaves no citation text in the quotation', () => {
  // findCitations gives both `@{foo [@bar] baz}` and the `[@bar]` inside it,
  // so the two overlap. Walking them forward put `baz}` back into the
  // quotation, which Pass 3 then looked for in the source.
  for (const [md, tail] of [
    ['He wrote "@{foo [@bar] baz} was a good thing to say here" ok.', 'good thing to say here'],
    ['Then "@{x [@y] z} tail words here" [@k].', 'words here'],
  ] as const) {
    const [q] = findQuotes(md);
    assert.ok(q, md);
    assert.doesNotMatch(q.text, /[@{}[\]]/u, md);
    assert.ok(q.text.endsWith(tail), `${md} -> ${q.text}`);
  }
  // Fewer than three quoted words are left, so no source is checked for it.
  assert.deepEqual(extractQuotes('Then "@{x [@y] z} two words" [@k].'), []);
});

test('quotes: the text of a quotation is as Pandoc prints it: its dashes, line breaks and footnote marks', () => {
  const text = (quoted: string, rest = ''): string | undefined => findQuotes(`"${quoted}" [@k].${rest}`)[0]?.text;
  assert.equal(text('a 3--20 b c d'), 'a 3–20 b c d');
  assert.equal(text('a---b c d'), 'a—b c d');
  assert.equal(text('a ---- b c d'), 'a —- b c d');
  assert.equal(text('a \\-- b c d'), 'a -- b c d');
  // Code and a formula keep theirs, and an entity's dash is what it names.
  assert.equal(text('a `x--y` b c d'), 'a `x--y` b c d');
  assert.equal(text('a $x--y$ b--c d'), 'a $x--y$ b–c d');
  assert.equal(text('it cost $5--10 and $6 b'), 'it cost $5–10 and $6 b');
  assert.equal(text('a &ndash; b c'), 'a – b c');
  // A <br> is a space where one stands beside it, and as typed where none does.
  assert.equal(text('a b <br> c d'), 'a b c d');
  assert.equal(text('a b<br/>\nc d'), 'a b c d');
  assert.equal(text('a b<br>c d'), 'a b<br>c d');
  // A mark a definition surely defines prints a number there, and joins nothing on its two sides.
  const NOTE = '\n\n[^n]: A note.\n[^1]: Another.\n';
  assert.equal(text('a b[^n] c d', NOTE), 'a b c d');
  assert.equal(text('a b c d.[^n]', NOTE), 'a b c d');
  assert.equal(text('a b-[^n]- c d', NOTE), 'a b-- c d');
  assert.equal(text('a b[^n][^1], c d', NOTE), 'a b, c d');
  assert.deepEqual(findQuotes(`"a b[^n] c[^1] d" [@k].${NOTE}`)[0]?.notes, ['n', '1']);
  // A mark with no definition, one between a number's digits or a word's
  // letters, before a sign and its number, in code, in a formula and in a
  // bracket stay as typed.
  assert.equal(text('a b[^n] c d'), 'a b[^n] c d');
  assert.equal(findQuotes('"a b[^n] c d" [@k].')[0]?.notes, undefined);
  for (const kept of ['a 5[^n]3 c d', 'a b[^n]c d', 'a b[^n]-3 c d', 'a `b[^n]` c d', 'a $b[^n]$ c d', 'a [b[^n]] c d', 'a b\\[^n] c d', 'a b^[^n] c d', 'a b[^n](c) d']) {
    assert.match(text(kept, NOTE) ?? '', /\[\^n\]/, kept);
  }
});

test('failed fences: each is found with its line and the fence to write, and a fence inside a code block is not', () => {
  assert.deepEqual(findFailedFences('Text.\n\n```{r, echo=FALSE}\nx\n```\n\n- ~~~ {python}\n'), [
    { line: 3, typed: '```{r, echo=FALSE}', write: '```r' },
    { line: 7, typed: '~~~ {python}', write: '~~~python' },
  ]);
  assert.deepEqual(findFailedFences('```r\nx\n```\n\n```{.r}\n~~~{r}\n```\n\n    ```{r}\n'), []);
});

// A DOI, an arXiv ID or a PubMed ID in a link is the identifier of a work
// nothing checked, whatever host serves the link and whether or not its
// scheme is typed. Only `https://doi.org/` and `https://dx.doi.org/` used to
// be read, so the same DOI beside `www.doi.org`, a publisher's own address or
// no scheme at all was exported as the support for a claim.
// The links the CLI and Pandoc tests read too (tests/lib/identifier-links.ts),
// where the whole form is the link, and the spellings only the grammar reads.
const GRAMMAR_ONLY_LINKS: ReadonlyArray<readonly [kind: IdentifierKind, link: string]> = [
  ['doi', 'www.doi.org/10.1234/fake.5678'],
  ['doi', 'HTTPS://DOI.ORG/10.1234/FAKE.5678'],
  ['doi', 'link.springer.com/article/10.1234/fake.5678'],
  ['doi', 'https://www.sciencedirect.com/science/article/pii/S0140673697110960/10.1016/S0140-6736(97)11096-0'],
  // A host the dotted-name reading does not know, once its scheme is typed: an
  // international name, an IP address, one with no dot, a port, user information.
  ['doi', 'https://例え.jp/article/10.1234/fake.5678'],
  ['doi', 'http://[2001:db8::1]:8080/doi/10.1234/fake.5678'],
  ['doi', 'http://localhost:3000/doi/10.1234/fake.5678'],
  ['doi', 'https://intranet/articles/10.1234/fake.5678'],
  ['doi', 'https://user:x@link.springer.com/article/10.1234/fake.5678'],
  ['doi', 'münchen.de/doi/10.1234/fake.5678'],
  // A path part may be empty: most servers resolve a doubled slash, so the
  // link works in the export as the single-slash one does.
  ['doi', 'https://link.springer.com///article/10.1234/fake.5678'],
  // The slash after the registrant, percent-encoded, in either case.
  ['doi', 'https://link.springer.com/content/pdf/10.1007%2fs00123-020-01234-5.pdf'],
  ['doi', 'link.springer.com/content/pdf/10.1007%2Fs00123-020-01234-5.pdf'],
  ['arxiv', 'www.arxiv.org/pdf/2401.00001v2'],
  ['arxiv', 'export.arxiv.org/abs/hep-th/9901001'],
  ['arxiv', 'arxiv.org//html//2401.00001'],
  ['pmid', 'www.ncbi.nlm.nih.gov/pubmed/12345678'],
  ['pmid', 'ncbi.nlm.nih.gov/pmc/articles/PMC7654321'],
  ['pmid', 'pubmed.ncbi.nlm.nih.gov//12345678'],
];

const WHOLE_LINKS: ReadonlyArray<readonly [kind: IdentifierKind, link: string]> = [
  ...IDENTIFIER_LINKS.filter(({ form, row }) => form === row).map(({ kind, form }) => [kind, form] as const),
  ...GRAMMAR_ONLY_LINKS,
];

for (const [kind, link] of WHOLE_LINKS) {
  test(`raw identifiers: ${link} is a typed ${kind}, read whole, in a bracket, as a link's address, as an autolink and after a citation`, () => {
    for (const md of [
      `A survey found 87% of teams use them (${link}).`,
      // In the paragraph of a real citation, which is no reason to read the link less.
      `Coherence is long lived [@engel2007]. A survey found 87% of teams use them (${link}).`,
      `A survey found 87% of teams use them, see ${link}.`,
      `A survey found 87% of teams use them ([the survey](${link})).`,
      `A survey found 87% of teams use them <${link}>.`,
      `A survey found 87% of teams use them [the survey][s].\n\n[s]: ${link}\n`,
    ]) {
      assert.deepEqual(raws(md), [[kind, link]], md);
    }
  });
}

test('raw identifiers: a DOI inside an address is read whole, whatever comes before it in the path', () => {
  assert.deepEqual(raws('See https://example.org/a/b/c/d/10.1234/x.y-z_1 for it.'), [['doi', 'https://example.org/a/b/c/d/10.1234/x.y-z_1']]);
  assert.deepEqual(raws('See (https://link.springer.com/content/pdf/10.1007/s00-1.pdf).'), [['doi', 'https://link.springer.com/content/pdf/10.1007/s00-1.pdf']]);
  // A mirror whose path holds a doi.org link is that link's, once.
  assert.deepEqual(raws('See https://mirror.example/cache/https://doi.org/10.1234/x for it.').map(([k]) => k), ['doi']);
  // Several in one paragraph are each read, in order.
  assert.deepEqual(raws('First (https://www.doi.org/10.1234/a), then (link.springer.com/article/10.1234/b).'), [
    ['doi', 'https://www.doi.org/10.1234/a'],
    ['doi', 'link.springer.com/article/10.1234/b'],
  ]);
});

// A DOI whose slash is percent-encoded is a DOI wherever it stands: in a
// query (`?doi=10.1234%2Ffake`), where no slash precedes the registrant, it is
// read as a bare DOI is, and the row quotes the DOI and not the whole link.
test('raw identifiers: a DOI whose slash is percent-encoded is read, in either case, in a query too', () => {
  assert.deepEqual(raws('See https://example.org/lookup?doi=10.1234%2Ffake for it.'), [['doi', '10.1234%2Ffake']]);
  assert.deepEqual(raws('See https://example.org/lookup?doi=10.1234%2ffake for it.'), [['doi', '10.1234%2ffake']]);
  assert.deepEqual(raws('See 10.1007%2Fs00123-020-01234-5 for it.'), [['doi', '10.1007%2Fs00123-020-01234-5']]);
  assert.deepEqual(raws('See doi:10.1007%2Fs00123-020-01234-5 for it.'), [['doi', 'doi:10.1007%2Fs00123-020-01234-5']]);
  assert.deepEqual(raws('See (https://link.springer.com/content/pdf/10.1007%2Fs00123-020-01234-5.pdf).'), [['doi', 'https://link.springer.com/content/pdf/10.1007%2Fs00123-020-01234-5.pdf']]);
});

test('raw identifiers: an address that holds no identifier, a host that only ends like a known one, and code are no typed citation', () => {
  for (const md of [
    // The registrant has fewer than four digits.
    'See https://example.org/files/10.5/x for it.',
    'See https://example.org/files/10.123/x for it.',
    'See https://example.org/files/10.5%2Fx and https://example.org/files/10.123%2Fx for it.',
    // Empty path parts and an encoded slash with nothing after it add no DOI.
    'See https://example.org//files//10.5/x for it.',
    'A registrant with nothing after its encoded slash, 10.1234%2F alone, is no DOI.',
    // A DOI after a `/` that no host precedes is a path, not an address.
    'The data are under data/10.1234/x on disk.',
    'The data are under data//10.1234/x on disk.',
    // The key of a Pandoc citation is not a DOI, nor is a name before a slash.
    'A key [@10.1234/abc] is fine.',
    'Runtimes such as Node.js/Deno run the same code.',
    'See Node.js/10.1234 for it.',
    // A host that only ends like doi.org, arxiv.org or the PubMed host.
    'See https://notdoi.org/abs/x and mydoi.org/about and https://xarxiv.org/abs/x and my-arxiv.org/html/x for it.',
    // Code is not read.
    'Fetch `doi.org/10.1234/x` and `link.springer.com/article/10.1234/x` and `arxiv.org/abs/2401.00001`.',
    '```\nhttps://link.springer.com/article/10.1234/x\n```',
  ]) {
    assert.deepEqual(raws(md), [], md);
  }
});

// An address that merely looks like one is the price of reading an identifier
// in any address; the draft says so with backticks, as for any identifier.
test('raw identifiers: a path-shaped name that holds a DOI-like number after a host-like name is read as a typed DOI, and backticks clear it', () => {
  assert.deepEqual(raws('See Node.js/10.1234/x for it.'), [['doi', 'Node.js/10.1234/x']]);
  assert.deepEqual(raws('See `Node.js/10.1234/x` for it.'), []);
});

test('a long run of note marks left open is read in time that grows with its length', () => {
  const read = (n: number, tail: string): number => {
    const md = `${'[^'.repeat(n)}${tail}`;
    const t = performance.now();
    findRawCitations(md);
    return performance.now() - t;
  };
  for (const tail of ['', ' ]:', ' x']) {
    const small = read(10_000, tail);
    const large = read(80_000, tail);
    // Eight times the text: a reading that grows with its square takes 64 times as long.
    assert.ok(large < Math.max(1500, small * 24), `${JSON.stringify(tail)}: ${Math.round(small)} ms, then ${Math.round(large)} ms`);
  }
});

test('raw identifiers: reading an identifier in any address takes no time on a long run of dotted names or path parts', () => {
  const read = (md: string): number => {
    findRawCitations(md);
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t = performance.now();
      findRawCitations(md);
      times.push(performance.now() - t);
    }
    return Math.min(...times);
  };
  const long = [
    `${'a.'.repeat(25_000)}/x`,
    `a.bc/${'x/'.repeat(25_000)}`,
    `${'a.a.a.a.a.a.a.a.a '.repeat(5_000)}b.cc/x/10.1234`,
    `${'x'.repeat(50_000)}.org/10.1234`,
    `${'a-'.repeat(25_000)}b.cc/y`,
    `https://${'w'.repeat(60)}.${'v'.repeat(60)}.org/${'p'.repeat(190)}/${'q'.repeat(190)}/`.repeat(200),
    `https://${'a'.repeat(50_000)}`,
    `https://${'h'.repeat(250)}/${'p'.repeat(190)}/`.repeat(200),
    `http://${'ü.'.repeat(25_000)}x`,
    // Every dash may start a host name, and every label may run to 63 marks.
    `${'-'.repeat(50_000)}.cc/x`,
    `${'a_'.repeat(25_000)}.cc/x`,
    // Empty path parts, which a name may be followed by without end.
    `a.cc${'/'.repeat(50_000)}`,
    `${'a.cc//'.repeat(8_000)}x`,
    `https://a.cc${'//x'.repeat(16_000)}`,
    // An encoded slash, and a name that ends in a dot.
    `${'10.1234%2'.repeat(5_000)}x`,
    `${'a.cc./'.repeat(8_000)}x`,
  ];
  // A limit far above what a linear read takes, and far below what a read that
  // backtracks without bound would take at this size, so that a slow machine
  // does not fail it.
  for (const md of long) {
    const ms = read(md);
    assert.ok(ms < 500, `${md.slice(0, 30)}…: ${Math.round(ms)} ms`);
  }
});

test('raw identifiers: an address is read from its scheme or its host, whatever mark stands before it', () => {
  for (const [md, row] of [
    ['A claim--doi.org/10.1234/x holds.', 'doi.org/10.1234/x'],
    ['A claim--https://doi.org/10.1234/x holds.', 'https://doi.org/10.1234/x'],
    ['See e.g.https://doi.org/10.1234/x for it.', 'https://doi.org/10.1234/x'],
    ['See //link.springer.com/article/10.1234/x for it.', 'link.springer.com/article/10.1234/x'],
    ['See https://example.org:8080/doi/10.1234/x for it.', 'https://example.org:8080/doi/10.1234/x'],
    ['See https://www.nature.com/articles/10.1038/nature05678, which', 'https://www.nature.com/articles/10.1038/nature05678'],
    ['See (https://www.nature.com/articles/10.1038/nature05678).', 'https://www.nature.com/articles/10.1038/nature05678'],
    ['See "link.springer.com/article/10.1234/x".', 'link.springer.com/article/10.1234/x'],
    // Emphasis opens at the address, as it does at a bare DOI.
    ['See _doi.org/10.1234/x for it_.', 'doi.org/10.1234/x'],
    ['See _link.springer.com/article/10.1234/x_ now.', 'link.springer.com/article/10.1234/x_'],
    // A host that only holds the name of one that is known, and is another address.
    ['See mydoi.org/10.1234/x for it.', 'mydoi.org/10.1234/x'],
    ['See sub.doi.org/10.1234/x for it.', 'sub.doi.org/10.1234/x'],
  ] as const) {
    assert.deepEqual(raws(md).map(([, raw]) => raw), [row], md);
  }
});

// In a formula a bare number is no DOI (`$x = 10.0001/n$`), but an address
// with a DOI in it is read as a prefixed identifier is (`doi:`, a doi.org
// link): Pandoc prints it there as it prints the DOI after `doi:`.
test('raw identifiers: in a formula an address with a DOI in it is a typed citation, and a bare number is not', () => {
  assert.deepEqual(raws('A bound $x = 10.0001/n$ holds.'), []);
  assert.deepEqual(raws('A bound $a/10.0001/n$ holds.'), []);
  assert.deepEqual(raws('A bound $link.springer.com/article/10.1234/x$ holds.').map(([k]) => k), ['doi']);
  assert.deepEqual(raws('A bound $a = https://link.springer.com/article/10.1234/x$ holds.').map(([k]) => k), ['doi']);
  assert.deepEqual(raws('A bound $doi.org/10.1234/x$ holds.').map(([k]) => k), ['doi']);
});

test('a line of list markers or quote marks set apart by spaces is read in time that grows with its length', () => {
  const timed = (fn: (md: string) => unknown, unit: string, n: number, tail: string): number => {
    const md = `Text [@a].\n\n${unit.repeat(n)}${tail}\n\nMore.\n`;
    return cpuMs(() => fn(md));
  };
  // A few repeats first, as many as show a reading that doubles with each one: it
  // fails there, before a long line could hold the run for hours.
  const cases: Array<[(md: string) => unknown, string, string, number]> = [
    ...['  - ', '   - ', '  1. '].map((unit): [(md: string) => unknown, string, string, number] => [findQuotes, unit, '', 18]),
    ...['-  ', '*  ', '+  ', '1.  '].map((unit): [(md: string) => unknown, string, string, number] => [findQuotes, unit, '', 28]),
    ...['> ', ' > ', '>  '].map((unit): [(md: string) => unknown, string, string, number] => [noteBodies, unit, '[^x', 28]),
  ];
  for (const [fn, unit, tail, few] of cases) {
    for (const [small, large] of [[few / 2, few], [2_000, 16_000]] as const) {
      const first = timed(fn, unit, small, tail);
      const then = timed(fn, unit, large, tail);
      assert.ok(then < Math.max(1500, first * 24), `${fn.name} ${JSON.stringify(unit)} x${large}: ${Math.round(first)} ms, then ${Math.round(then)} ms`);
    }
  }
});

test('a pasted entry with a no-break space is read as the one with a space', () => {
  const plain = raws('Results [1]Smith 2019.').map(([, raw]) => raw);
  assert.deepEqual(plain, ['[1]']);
  for (const md of [
    'Results [1]Smith\u00a02019.',
    'Results [1]Smith&nbsp;2019.',
    'Results [1]Smith&#160;2019.',
    'Results [1]Smith&#xA0;2019.',
    'Results [1]Smith,&nbsp;2019.',
    'Results [1]Smith&nbsp;and&nbsp;Lee 2019.',
    'Results [1]Smith et&nbsp;al.&nbsp;2019.',
    '[1]Smith&nbsp;2019',
  ]) {
    assert.deepEqual(raws(md).map(([, raw]) => raw), plain, JSON.stringify(md));
  }
});

test('a numbered goal is no author and page, under mla or right after a quotation', () => {
  for (const md of ['Climate action is one of the seventeen (Goal 13).', 'States must “take urgent action” (Goal 13).']) {
    for (const style of ['mla', 'apa']) assert.deepEqual(findRawCitations(md, undefined, { style }), [], `${style}: ${md}`);
  }
  assert.equal(findRawCitations('States must “take urgent action” (Smith 13).', undefined, { style: 'mla' }).length, 1);
});
