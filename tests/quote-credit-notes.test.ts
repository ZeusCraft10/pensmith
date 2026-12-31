// tests/quote-credit-notes.test.ts — a quotation credited through a note is
// checked against the note's work.
//
// A note-style paper (Chicago notes) cites a quotation in a footnote. Such a
// quotation used to be credited to nobody: a warning at ten words or more, and
// nothing at all below, so an invented quotation read `verified` and was kept
// by compile. The note's first citation is now the quotation's work, as if it
// were typed where the mark stands.
//
// The recordings are arXiv's PDF of "A Note on Visible Islands"
// (arXiv:2109.00022) and DataCite's record of arXiv:1706.03762.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifySection, VISIBLE_ISLANDS_BIB, WROCHNA_NOTE_BIB, type VerifiedSection } from './lib/verify-cli.js';
import { findQuotes } from '../bin/lib/citation-grammar.js';
import { extractQuotes } from '../bin/lib/quote-extractor.js';
import { draftProblems } from '../bin/lib/drafter-input.js';
import { cpuMs } from './lib/cpu-ms.js';

const BIB = VISIBLE_ISLANDS_BIB('islands') + WROCHNA_NOTE_BIB;

const VASWANI = '@misc{vaswani2017,\n  title = {Attention Is All You Need},\n' +
  '  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and Uszkoreit, Jakob and Jones, Llion and Gomez, Aidan N. and Kaiser, Lukasz and Polosukhin, Illia},\n' +
  '  year = {2017},\n  doi = {10.48550/arXiv.1706.03762}\n}\n';

// Page 1 of the islands paper, word for word.
const ISLANDS_SAYS = 'we study a relaxed version of this question by replacing holes with visible islands';
// Words the paper does not hold.
const INVENTED = 'visible islands of every size exist in every large point set we tried';

const verify = (body: string, bib = BIB): VerifiedSection => verifySection(`# Introduction\n\n${body}\n`, bib);
const rows = (v: VerifiedSection): Array<[string, string]> => v.record.quotes.map((q) => [q.citekey, q.verdict]);
// A quotation two works could be the source of names both: `a|b`.
const credited = (md: string): Array<[string, string]> => extractQuotes(md).map((q) => [[q.citekey, ...q.ambiguousWith ?? []].join('|'), q.text]);

test('an invented quotation credited through a footnote is checked, and the section is not verified', () => {
  const v = verify(
    'Vaswani and colleagues claim that "attention always beats every other architecture on every benchmark"[^1].\n\n' +
    '[^1]: @vaswani2017, p. 1.',
    VASWANI,
  );
  assert.notEqual(v.record.status, 'verified', v.out);
  assert.deepEqual(rows(v).map(([k]) => k), ['vaswani2017'], v.out);
  assert.notEqual(v.record.quotes[0]!.verdict, 'OK', v.out);
});

test('an invented quotation is blocked wherever the note mark stands', () => {
  // One invented quotation for each position, told apart by its first word.
  const positions: Array<[string, (q: string, label: string) => string]> = [
    ['Before', (q, n) => `The authors say "${q}"[^${n}].`],
    ['After', (q, n) => `The authors say "${q}."[^${n}]`],
    ['Comma', (q, n) => `They found "${q}",[^${n}] and moved on.`],
    ['Stop', (q, n) => `They found "${q}".[^${n}] More follows.`],
    ['Emphasis', (q, n) => `The authors say *"${q}"*[^${n}].`],
    ['Later', (q, n) => `The claim "${q}" is made early on.[^${n}]`],
    ['Listed', (q, n) => `- The authors say "${q}"[^${n}].`],
    ['Celled', (q, n) => `| Claim | Source |\n|---|---|\n| "${q}"[^${n}] | islands |`],
    ['Blocked', (q, n) => `> ${q}[^${n}]`],
    ['Headed', (q, n) => `## "${q}"[^${n}]`],
    ['Parted', (q, n) => `The authors say "${q}" (p. 1).[^${n}]`],
  ];
  const texts = positions.map(([word]) => `${word} ${INVENTED}`);
  const body = positions.map(([, form], i) => form(texts[i]!, `n${i}`)).join('\n\n');
  const notes = positions.map((_, i) => `[^n${i}]: @islands, p. 1.`).join('\n\n');
  const v = verify(`${body}\n\nTwice "First ${INVENTED}"[^a] and "Second ${INVENTED}"[^b] in one sentence.\n\n${notes}\n\n[^a]: @islands, p. 1.\n\n[^b]: @islands, p. 2.`);
  const got = v.record.quotes.map((q) => [q.quote.split(' ')[0], q.citekey, q.verdict]);
  const want = [...positions.map(([word]) => word), 'First', 'Second'].map((word) => [word, 'islands', 'NOT_FOUND']);
  assert.deepEqual(got.sort(), want.sort(), v.out);
  assert.equal(v.status, 2, v.out);
});

test('a definition above, far below, indented over two paragraphs or given twice is followed', () => {
  const quoted = (label: string): string => `They say "${INVENTED}"[^${label}].`;
  const filler = 'Nothing else is claimed here.\n\n'.repeat(30);
  for (const [what, md] of [
    ['above', `[^1]: @islands, p. 1.\n\n${quoted('1')}`],
    ['far below', `${quoted('1')}\n\n${filler}[^1]: @islands, p. 1.`],
    ['second paragraph', `${quoted('1')}\n\n[^1]: A remark on method.\n\n    The words are from @islands, p. 1.`],
    // Pandoc prints the last of two definitions.
    ['twice', `${quoted('1')}\n\n[^1]: @wrochna2022.\n\n[^1]: @islands, p. 1.`],
  ] as const) {
    assert.deepEqual(credited(md), [['islands', INVENTED]], what);
  }
});

test('a real quotation credited through a footnote or an inline note is found', () => {
  const v = verify(
    `In their words, "${ISLANDS_SAYS}"[^1].\n\nThey repeat that "${ISLANDS_SAYS}".^[See [@islands, p. 1].]\n\n` +
    '[^1]: See [@islands, p. 1].',
  );
  assert.deepEqual(rows(v), [['islands', 'OK'], ['islands', 'OK']], v.out);
  assert.equal(v.record.status, 'verified', v.out);
});

test('a short quotation with an inline note whose text has a full stop is checked', () => {
  const v = verify(`They say "${INVENTED}"^[See Smith. @islands, p. 1.].`);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], v.out);
});

test('a citation right after the quotation wins over its note, and one after the mark of a note that only remarks', () => {
  for (const md of [
    `"${INVENTED}" [@islands, p. 1][^1].\n\n[^1]: Compare @wrochna2022.`,
    `"${INVENTED}" [@islands, p. 1][^1] and more.\n\n[^1]: @wrochna2022, p. 2.`,
    `"${INVENTED}"[^1] [@islands, p. 1].\n\n[^1]: The same point is made by @wrochna2022.`,
    `"${INVENTED}"[^1] [@islands, p. 1].\n\n[^1]: Compare @wrochna2022.`,
    `"${INVENTED}"^[Compare @wrochna2022.] [@islands, p. 1].`,
    `"${INVENTED}".[^1] [@islands, p. 1]\n\n[^1]: Compare @wrochna2022.`,
    `"${INVENTED}"^[Compare @wrochna2022, p. 1.] @islands, p. 1.`,
    `"${INVENTED}"[^1] (@islands, p. 1).\n\n[^1]: Compare @wrochna2022.`,
    `"${INVENTED}" (p. 1)[^1] [@islands].\n\n[^1]: Compare @wrochna2022.`,
    `| Claim | Source |\n|---|---|\n| "${INVENTED}"[^1] [@islands] | x |\n\n[^1]: Compare @wrochna2022.`,
  ]) {
    assert.deepEqual(credited(md), [['islands', INVENTED]], md);
  }
});

// `@b` that opens the next clause, sentence or paragraph is that one's subject.
// It took the quotation from its note: invented words were then "checked"
// against a work nobody can read, and the note's words against another work.
const NEXT_SUBJECT: ReadonlyArray<readonly [string, (q: string, note: string, next: string) => string]> = [
  ['a new sentence', (q, note, next) => `The authors say "${q}".${note} ${next} take another view.`],
  ['the mark before the stop', (q, note, next) => `The authors say "${q}"${note}. ${next} take another view.`],
  ['a stop inside the marks', (q, note, next) => `The authors say "${q}."${note} ${next} take another view.`],
  ['the mark inside the marks', (q, note, next) => `The authors say "${q}.${note}" ${next} take another view.`],
  ['a question', (q, note, next) => `Do the authors say "${q}?"${note} ${next} take another view.`],
  ['a semicolon', (q, note, next) => `The authors say "${q}"${note}; ${next} disagree with them.`],
  ['a comma', (q, note, next) => `Although the authors say "${q}",${note} ${next} take another view.`],
  ['no sign', (q, note, next) => `Where the authors say "${q}"${note} ${next} take another view.`],
  ['words set off after the key', (q, note, next) => `The authors say "${q}".${note} ${next} --- in reply --- take another view.`],
  ['a page after the key', (q, note, next) => `The authors say "${q}".${note} ${next} [p. 3] take another view.`],
  ...[
    ['a list of keys', ', @wrochna2022 and their readers'],
    ['words between dashes', ' --- writing earlier --- also'],
    ['words between typed dashes', ' — in another field — also'],
    ['a year', ' (2017) and their readers'],
    ['words in parentheses', ' (in another field) also'],
    ['a colon', ': the reverse holds, and their readers'],
    ['a note of its own', '^[Writing earlier.] and their readers'],
    ['a page and words', ', p. 3, and their readers'],
    ['an ellipsis', ' … and their readers'],
    ['a number', ' 3 times'],
    ['code', ' `x` and their readers'],
  ].flatMap(([what, more]): Array<readonly [string, (q: string, note: string, next: string) => string]> => [
    [`${what} after the key, past a comma`, (q, note, next) => `Although the authors say "${q}",${note} ${next}${more} take another view.`],
    [`${what} after the key, with no sign`, (q, note, next) => `Where the authors say "${q}"${note} ${next}${more} take another view.`],
    [`${what} after the key, on the next line`, (q, note, next) => `Where the authors say "${q}"${note}\n${next}${more} take another view.`],
  ]),
  ['a key in italics after a comma', (q, note, next) => `Although the authors say "${q}",${note} *${next}* take another view.`],
  ['a new paragraph', (q, note, next) => `The authors say "${q}".${note}\n\n${next} take another view.`],
  ['a bracket that opens a new paragraph', (q, note, next) => `The authors say "${q}".${note}\n\n[${next}, p. 2] is another view.`],
  ['a bracket after the stop', (q, note, next) => `The authors say "${q}"${note}. [${next}, p. 2] is another view.`],
];

test('a work that opens the next clause, sentence or paragraph does not take a quotation from its note', () => {
  const read = (words: string, own: string, next: string): VerifiedSection => {
    const typed = NEXT_SUBJECT.flatMap(([, form], i) => [form(words, `[^n${i}]`, next), form(words, `^[See @${own}, p. 1.]`, next)]);
    const notes = NEXT_SUBJECT.map((_, i) => `[^n${i}]: @${own}, p. 1.`);
    return verify([...typed, ...notes].join('\n\n'), BIB + VASWANI);
  };
  const all = NEXT_SUBJECT.flatMap(([what]) => [`${what}, footnote`, `${what}, inline note`]);
  const told = (v: VerifiedSection): string[] => rows(v).map(([key, verdict], i) => `${all[i]}: ${key} ${verdict}`);
  const want = (key: string, verdict: string): string[] => all.map((what) => `${what}: ${key} ${verdict}`);

  const invented = read(INVENTED, 'islands', '@vaswani2017');
  assert.deepEqual(told(invented), want('islands', 'NOT_FOUND'), invented.out);
  assert.equal(invented.status, 2, invented.out);

  const anothers = read(ISLANDS_SAYS, 'wrochna2022', '@islands');
  assert.deepEqual(told(anothers), want('wrochna2022', 'NOT_FOUND'), anothers.out);

  const real = read(ISLANDS_SAYS, 'islands', '@wrochna2022');
  assert.deepEqual(told(real), want('islands', 'OK'), real.out);
  assert.equal(real.status, 0, real.out);
});

test('a note that gives one source and a citation after its mark another leave the quotation to neither', () => {
  for (const md of [
    `They say "${ISLANDS_SAYS}".^[@islands, p. 1.] [@wrochna2022] is another view.`,
    `They say "${ISLANDS_SAYS}"^[@islands, p. 1.] [@wrochna2022, p. 3] and move on.`,
    `They say "${ISLANDS_SAYS}"^[@islands, p. 1.] [@wrochna2022, p. 3].`,
    `They say "${ISLANDS_SAYS}"^[See @islands, p. 1.] @wrochna2022, p. 3.`,
    `They say "${ISLANDS_SAYS}"[^1] [@wrochna2022].\n\n[^1]: Quoted in [@islands, p. 1].`,
    `They say "${ISLANDS_SAYS}",[^1] (@wrochna2022; @vaswani2017) and move on.\n\n[^1]: @islands, p. 1.`,
  ]) {
    const v = verify(md, BIB + VASWANI);
    assert.equal(v.status, 2, v.out);
    assert.match(v.record.quotes[0]!.reason, /wrochna2022.*note cites islands,.*neither.*right after the closing quote mark, before any note mark/, v.out);
  }
  const both = [['wrochna2022|islands', INVENTED]];
  for (const lead of ['', '-', '[see ', 'See especially ', 'Qtd. in ', 'As quoted in ', 'Zitiert nach ', 'Zit. n. ', 'Emphasis added. ', 'Emphasis in the original. ', 'My translation; see ', 'Ibid., ',
    'Emphasis added, ', '(Emphasis added.) ', 'Emphasis added --- ', 'Trans. mine. ', 'Emphasis added. Ibid., ', 'Übersetzung d. Verf.; ', 'Hervorhebung im Original. Siehe ', 'Source: ', 'Zit. nach ',
    // A few words and a stop before it, in any language, leave it the source.
    'Fuente: ', 'Fonte: ', 'Bron: ', 'Ref.: ', 'S. ', 'Author’s translation. ', 'Original emphasis. ', 'Nous soulignons. ', 'C’est nous qui soulignons. ', 'El énfasis es mío. ', 'Il corsivo è mio. ', 'Mijn vertaling. ', 'Sic. ', 'Not everyone agrees. See ',
    'Abridged, but verbatim. ', 'Shortened but unchanged: ', 'Nothing but this. See ', 'Con buona pace: ', 'Last but not least: ',
    // A compare word that ends the writer's own clause compares nothing.
    'Hard to compare: ', 'To compare. ', 'Pro and contra: ', 'Abridged; hard to compare: ']) {
    const note = `${lead}@islands, p. 1${lead.startsWith('[') ? ']' : ''}.`;
    assert.deepEqual(credited(`"${INVENTED}"^[${note}] [@wrochna2022].`), both, note);
    assert.deepEqual(credited(`"${INVENTED}"[^1] [@wrochna2022] and more.\n\n[^1]: ${note}`), both, note);
  }
  // Of two notes the one that gives a source counts, wherever it stands.
  assert.deepEqual(credited(`"${INVENTED}"[^2]^[@islands, p. 1.] [@wrochna2022].\n\n[^2]: Compare @vaswani2017.`), both);
  assert.deepEqual(credited(`"${INVENTED}"[^2]^[@islands, p. 1.]\n\n[^2]: Compare @vaswani2017.`), [['islands', INVENTED]]);
  // So does a bracket that may open the next sentence, whatever the note says.
  assert.deepEqual(credited(`"${INVENTED}".^[Compare @islands.] [@wrochna2022] is another view.`), [['wrochna2022|islands', INVENTED]]);
  // A parenthesis is read to its own end, past one that a page holds.
  for (const page of ['p. 4', 'p. 4 (a); there']) {
    assert.deepEqual(credited(`"${INVENTED}."[^1] (@islands; @vaswani2017 [${page}]) which disagrees.\n\n[^1]: Compare @wrochna2022.`), [['islands|wrochna2022', INVENTED]], page);
    assert.deepEqual(credited(`"${INVENTED}"[^1] (@islands; @vaswani2017 [${page}]).\n\n[^1]: Compare @wrochna2022.`), [['islands', INVENTED]], page);
  }
  // The same work twice is one work, and a bracket right after the marks is the quotation's.
  assert.deepEqual(credited(`"${INVENTED}"^[@islands, p. 1.] [@islands] and more.`), [['islands', INVENTED]]);
  assert.deepEqual(credited(`"${INVENTED}" [@islands][^1] and more.\n\n[^1]: Compare @wrochna2022.`), [['islands', INVENTED]]);
  // A note that only names a work to compare is not the quotation's source.
  for (const note of ['Compare @wrochna2022.', 'See also @wrochna2022, p. 4.', '[cf. @wrochna2022].', '(But see @wrochna2022.)', 'But cf. @wrochna2022.', 'Vgl. @wrochna2022.',
    'Cfr. @wrochna2022.', 'Z. B. @wrochna2022.', 'S. a. @wrochna2022.', 'Contra: @wrochna2022.', 'Compare: @wrochna2022.', 'But contra: @wrochna2022.', 'Emphasis added. (Cf. @wrochna2022.)', 'Emphasis added. Cf. Smith. @wrochna2022.', 'See also: @wrochna2022.', 'Siehe auch: @wrochna2022.', 'But see: @wrochna2022.', 'The emphasis on size is disputed. See @wrochna2022.',
    'Hervorhebung im Original. Vgl. @wrochna2022.', 'Emphasis added. Cf. @wrochna2022.', 'Emphasis added. See also: @wrochna2022.',
    'Emphasis added; compare @wrochna2022.', 'Emphasis added. But compare: @wrochna2022.', 'Emphasis added, contra @wrochna2022.', 'Abridged — compare: @wrochna2022.', '(Emphasis added.) (Compare @wrochna2022.)', '*Compare*: @wrochna2022.',
    'The emphasis on size, @wrochna2022 notes, is new.', 'Translation, @wrochna2022 notes, is always a compromise.',
    'The same point is made by @wrochna2022.', 'This was long thought impossible. See @wrochna2022.']) {
    const v = verify(`They say "${ISLANDS_SAYS}"^[${note}] [@islands, p. 1], which is a modest aim.`);
    assert.deepEqual(rows(v), [['islands', 'OK']], v.out);
  }
  assert.deepEqual(credited(`- "${INVENTED}"^[Compare @wrochna2022.] [@islands]\n- Another item.`), [['islands', INVENTED]]);
  // However long a note after the citation is, the clause ends after it.
  const long = `^[${'A remark on the method that says nothing of a source. '.repeat(10)}]`;
  for (const cite of [`[@islands, p. 1]${long}`, `@islands${long}.`, `@islands, S. 1.${long}`]) {
    assert.deepEqual(credited(`They say "${INVENTED}"^[Compare @wrochna2022.] ${cite}\n\nNext.`), [['islands', INVENTED]], cite.slice(0, 40));
    assert.deepEqual(credited(`They say "${INVENTED}"^[Compare @wrochna2022.] ${cite} More follows.`), [['islands', INVENTED]], cite.slice(0, 40));
  }
});

test('a page typed after a key in italics is the quotation\'s, as after a plain one', () => {
  for (const key of ['@islands', '*@islands*']) {
    assert.deepEqual(credited(`As @wrochna2022 says, "${INVENTED}." ${key}, p. 3.`), [['islands', INVENTED]], key);
    // So are more of its pages, words about them, and pages under a name the locators do not list.
    for (const more of ['pp. 1 and 2', 'vol. 1, p. 2', 'p. 1, n. 2', 'p. 1, and p. 9', 'p. 1, emphasis added',
      'S. 4', 'S. 4 f', 'S. 4 ff.; and more', 'S. 4–6', 'S. 4, 6', 'pp. 4ff', 'pp. 4 ff', 'p. 4 f', 'xii', 'passim', 'xl', 'ibid', 'ebd', 'loc. 233', 'Seite 4', 'pág. 4', 'blz. 4', 'l. 4', 'sig. A2', 'str. 12', 'esp. p. 4', 'here p. 4', 'bes. S. 4']) {
      assert.deepEqual(credited(`As @wrochna2022 says, "${INVENTED}." ${key}, ${more}.`), [['islands', INVENTED]], `${key}, ${more}`);
    }
    // Words that a number opens or ends are the sentence's own, with a comma before them or without.
    for (const goes of [', in 1999, disagrees', ', in 1999', ', since 1999', ', March 2019', ', born 1950', ', about 12', ', Smith 2019', ', c. 1999', ', d. 1999', ', a mix', ', mix', ', mi', ', di', `, S. 4${' '.repeat(90)}disagrees`, ', at 45', ', at 4 they disagree',
      ', S. 4 disagrees', ', S. 4 f. disagrees', ', mild as ever, disagrees', ', he did', ', as is valid', ', c. 1999, disagrees', ', v. Smith, disagrees', ', two years later, disagrees', ', here as elsewhere, disagrees',
      ' found 12', ' used 8', ' has 3', ' is 4th', ' tested H1', ' cites Li', ' follows Xi', ' covers 1990–2010', ' at 45 changed his mind', ' here 4 times disagrees', ' xii']) {
      assert.deepEqual(credited(`As @wrochna2022 says, "${INVENTED}." ${key}${goes}.`), [['wrochna2022', INVENTED]], `${key}${goes}`);
    }
  }
});

test('a source line under a block quotation may hold several pages, and words after them', () => {
  for (const more of ['p. 1', 'pp. 1 and 2', 'vol. 1, p. 2', 'p. 1, n. 2', 'p. 1, emphasis added']) {
    assert.deepEqual(credited(`Unlike @wrochna2022, they are blunt:\n\n> ${INVENTED}.\n\n@islands, ${more}.`).map(([key]) => key), ['islands'], more);
    assert.deepEqual(credited(`Unlike @wrochna2022, they are blunt:\n\n> ${INVENTED}.\n\n*@islands*, ${more}.`).map(([key]) => key), ['islands'], `in italics, ${more}`);
  }
  // One that goes on in italics is the subject of the next paragraph, as a plain one is.
  for (const goes of ['*@islands* disagrees', '@islands [p. 3] disagrees', '*@islands* [p. 3] disagrees', '*@islands* [p. 3], however, disagrees', '@islands used 8']) {
    assert.deepEqual(credited(`Unlike @wrochna2022, they are blunt:\n\n> ${INVENTED}.\n\n${goes}.`).map(([key]) => key), ['wrochna2022'], goes);
  }
  assert.deepEqual(credited(`Unlike @wrochna2022, they are blunt:\n\n> ${INVENTED}.\n\n*@islands* [p. 3].`).map(([key]) => key), ['islands']);
});

test('words about a quotation after its source are no sentence that goes on', () => {
  for (const said of [', emphasis added', ' (emphasis added)', ' [p. 1], emphasis added', ' [p. 1], my translation', ' [p. 1], italics in the original', ' [p. 1] (translation mine)']) {
    assert.deepEqual(credited(`Unlike @wrochna2022, they are blunt:\n\n> ${INVENTED}.\n\n@islands${said}.`).map(([key]) => key), ['islands'], said);
    assert.deepEqual(credited(`As @wrochna2022 says, "${INVENTED}." @islands${said}.`), [['islands', INVENTED]], said);
  }
  // Its own sentence is.
  for (const goes of [', emphasis on size aside, disagrees', ' [p. 1], my translation of whom differs, disagrees']) {
    assert.deepEqual(credited(`As @wrochna2022 says, "${INVENTED}." @islands${goes}.`), [['wrochna2022', INVENTED]], goes);
  }
});

test('a note that cites several works is read by its first citation', () => {
  const md = `"${INVENTED}"[^1]\n\n[^1]: @islands, p. 1; compare @wrochna2022.`;
  assert.deepEqual(credited(md), [['islands', INVENTED]]);
});

test('a note that holds no citation leaves the quotation unattributed, and lists it at any length', () => {
  const short = 'every set of points';
  const v = verify(`They say "${short}"[^1], which @islands disputes elsewhere.\n\n[^1]: A remark on method.\n\n` +
    `Prior work [@islands] exists.\n\nOthers say "${short} again"^[A remark on method.].\n\nA label "${short} once more"[^nowhere] with no note.`);
  assert.deepEqual(credited(`"${short}"[^1]\n\n[^1]: A remark.`), [['', short]]);
  assert.deepEqual(credited(`"${short}"^[A remark.]`), [['', short]]);
  // A label with no definition is no note.
  assert.deepEqual(credited(`"${short}"[^nowhere]`), []);
  assert.ok(rows(v).some(([k, verdict]) => k === '(no citation)' && verdict === 'UNATTRIBUTED'), v.out);
  // A term of a word or two is left alone, as with a typed citation.
  assert.deepEqual(credited('"deep learning"[^1]\n\n[^1]: A remark.'), []);
});

test('the note\'s work and a work the sentence names are two works: the quotation is checked against neither', () => {
  const v = verify(`@wrochna2022 writes that "${ISLANDS_SAYS}"[^1].\n\n[^1]: @islands, p. 1.`);
  assert.equal(rows(v).length, 1, v.out);
  assert.equal(v.status, 2, v.out);
  assert.match(v.record.quotes[0]!.reason, /checked it against neither/);
});

test('a footnote on a heading, a row or an item gives no work to another one', () => {
  for (const md of [
    `## The "so called visible islands" question\nA sentence.[^1]\n\n[^1]: @islands.`,
    `| a | b |\n|---|---|\n| "so called visible islands" | x |\n| y | z[^1] |\n\n[^1]: @islands.`,
    `- The "so called visible islands" question\n- Another point.[^1]\n\n[^1]: @islands.`,
    `A "so called visible islands" question. Another point.[^1]\n\n[^1]: @islands.`,
  ]) {
    assert.deepEqual(credited(md), [], md);
  }
});

test('an inline note on another line of a heading or a table still checks the quotation there', () => {
  const says = 'so called visible islands';
  for (const md of [
    `Text.\n\n## "${says}"\nIn the report^[@islands, p. 1.] they said this.`,
    `"${says}"\n=====\nIn the report^[@islands, p. 1.] they said this.`,
    `| "${says}" | b |\n|---|---|\n| y | z^[@islands.] |`,
    `| a | b |\n|---|---|\n| y | z^[@islands.] |\n| "${says}" | x |`,
  ]) {
    assert.deepEqual(credited(md), [['islands', says]], md);
  }
  const v = verify(`Some text here.\n\n## "${INVENTED}"\nIn the report^[@islands, p. 1.] they said this.`);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], v.out);
});

test('a note inside a note is no note, and a quotation in a note is read as before', () => {
  const md = 'See the remark.[^1]\n\n[^1]: He writes "so called visible islands"[^2] there.\n\n[^2]: @islands.';
  assert.deepEqual(credited(md), []);
  const cited = 'See the remark.[^1]\n\n[^1]: He writes "so called visible islands" [@islands].';
  assert.deepEqual(credited(cited), [['islands', 'so called visible islands']]);
  // The sentence of the draft still credits a quotation in an inline note.
  assert.deepEqual(credited('@islands argues^[He calls it "so called visible islands".] so.'), [['islands', 'so called visible islands']]);
});

test('the citation a note-credited quotation holds stands where the mark stands', () => {
  const md = `They say "${INVENTED}"[^1].\n\n[^1]: @islands, p. 1.`;
  const [q] = findQuotes(md);
  assert.equal(md.slice(q!.citation!.start, q!.citation!.end), '[^1]');
  assert.equal(md.slice(q!.noteCitation!.start, q!.noteCitation!.end), '@islands');
});

const block = `> ${INVENTED}`;

test('a block quotation takes the work of the dash line under it', () => {
  for (const line of [
    '--- [@islands, p. 3]', '-- [@islands]', '— [@islands]', '– Ada Lovelace [@islands]', '&mdash; [@islands]', '--- Lovelace[^1]',
    '*— @islands*', '**--- Ada Lovelace [@islands]**', '_– [@islands, p. 3]_',
  ]) {
    assert.deepEqual(credited(`${block}\n\n${line}\n\n[^1]: @islands.`), [['islands', INVENTED]], line);
  }
  // A rule is no dash line, and a dash line with no citation credits nothing.
  for (const md of [`${block}\n\n---\n\nSee the rest [@islands].`, `${block}\n\n— Ada Lovelace`]) {
    assert.deepEqual(credited(md), [['', INVENTED]], md);
  }
});

test('a dash line inside a block quotation credits it, and a bare dash is no quoted word', () => {
  for (const line of ['--- [@islands, p. 3]', '— [@islands]', '— [^1]']) {
    assert.deepEqual(credited(`> ${ISLANDS_SAYS}\n> ${line}\n\n[^1]: @islands.`), [['islands', ISLANDS_SAYS]], line);
  }
});

test('an introduction that ends in a comma and holds a citation credits the quotation', () => {
  for (const md of [
    `In their words [@islands, p. 3],\n\n${block}`,
    `In their words,[^1]\n\n${block}\n\n[^1]: @islands.`,
    `As @islands puts it,\n\n${block}`,
    `In their words [@islands, p. 3],\n\n"${INVENTED}."`,
    `In their words [@islands, p. 3]:\n\n"${INVENTED}."`,
    `The authors write:[^1]\n\n[^1]: @islands.\n\n"${INVENTED}"`,
  ]) {
    assert.deepEqual(credited(md), [['islands', INVENTED]], md);
  }
  // With no citation in it, an introduction credits nothing.
  assert.deepEqual(credited(`Put simply,\n\n${block}\n\n`), [['', INVENTED]]);
});

test('an invented quotation under a dash line or a comma introduction is blocked by verify', () => {
  const v = verify(`In their words [@islands, p. 3],\n\n> First ${INVENTED}\n\nMore follows.\n\n> Second ${INVENTED}\n\n--- [@islands, p. 3]`);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND'], ['islands', 'NOT_FOUND']], v.out);
  assert.equal(v.status, 2, v.out);
});

// Where a citation stands beside a quotation that no rule credits, the
// quotation blocks. Each draft with the position it shows, then the same draft
// with the escape the reason names.
const BESIDE: Array<[string, string, string]> = [
  ['the sentence before a block quotation',
    `@islands is blunt about it.\n\n${block}`,
    `@islands is blunt about it.\n\n${block} [@islands, p. 1]`],
  ['a source line under a block quotation',
    `The point is put plainly.\n\n${block}\n\nSee [@islands, p. 1].`,
    `The point is put plainly.\n\n${block}\n\nThe next section weighs it.\n\nSee [@islands, p. 1].`],
  ['the sentence before a quotation that is a sentence',
    `The claim is strong [@islands]. "${INVENTED}."`,
    `The claim is strong [@islands]. One participant put it plainly. "${INVENTED}."`],
  ['the sentence before a quotation whose stop is inside its marks',
    `The claim is strong [@islands]. "${INVENTED}." Nothing more is said.`,
    `The claim is strong [@islands]. One participant put it plainly. "${INVENTED}." Nothing more is said.`],
  ['the paragraph before a quotation that is a paragraph',
    `The claim is strong [@islands].\n\n"${INVENTED}."`,
    `The claim is strong [@islands].\n\n"${INVENTED}" [@islands, p. 1].`],
  ['the sentence after a quotation',
    `They say "${INVENTED}". See [@islands, p. 1].`,
    `They say "${INVENTED}" [@islands, p. 1].`],
  ['a dash line under a quotation that is a paragraph',
    `"${INVENTED}"\n\n— [@islands]`,
    `"${INVENTED}" [@islands]`],
];

test('a quotation with a citation beside it that no rule credits blocks, and says where to put it', () => {
  for (const [what, draft, escaped] of BESIDE) {
    const v = verify(draft);
    assert.equal(v.status, 2, `${what}: ${v.out}`);
    const row = v.record.citations.find((c) => c.verdict === 'UNPARSEABLE');
    assert.ok(row, `${what}: ${v.out}`);
    assert.match(row.reason, /\[@key, p\. N\]/, what);
    assert.equal(draftProblems({ draft, gaps: [] } as never, ['islands']).filter((p) => p.includes('[@key, p. N]')).length, 1, what);
    assert.ok(!findQuotes(escaped).some((q) => q.beside), `${what}: the escape`);
    assert.deepEqual(draftProblems({ draft: escaped, gaps: [] } as never, ['islands']), [], `${what}: the escape`);
  }
});

test('a note whose definition the reader does not read blocks a quotation it marks', () => {
  const draft = `They say "${INVENTED}"[^1] [@islands].\n\nThey add "Second ${INVENTED}"[^2].\n\n- An item.\n\n    [^2]: @islands.`;
  const v = verify(draft);
  assert.equal(v.status, 2, v.out);
  assert.ok(v.record.citations.some((c) => c.verdict === 'UNPARSEABLE' && /note/.test(c.reason)), v.out);
});

test('a citation that does not stand beside a quotation blocks nothing', () => {
  for (const md of [
    // A citation in an earlier sentence, and one in a later one.
    `The claim is strong [@islands]. They then write that "${INVENTED}" in passing.`,
    `They write that "${INVENTED}" in passing. The claim is strong [@islands].`,
    `"${INVENTED}." Later work extends it [@islands].`,
    // A block quotation after a citation in parentheses, which supports its claim.
    `The claim is strong [@islands].\n\n${block}`,
    // A block quotation after a sentence that cites nothing.
    `The claim is strong [@islands]. One participant put it plainly.\n\n${block}\n\nSimilar findings appear elsewhere [@islands].`,
    // A heading between.
    `The claim is strong [@islands].\n\n## Interviews\n\n${block}`,
    // A list set off as a block.
    'The claim is strong [@islands].\n\n> - Group A was recruited in spring.\n> - Group B was recruited later.',
    // A paragraph that only begins like a source line.
    `Put simply.\n\n${block}\n\nFrom [@islands] we know that much.`,
  ]) {
    assert.deepEqual(findQuotes(md).filter((q) => q.beside), [], md);
  }
});

test('marks typed with a backslash still quote, as the export prints them', () => {
  // Pandoc prints `\'…\'` and `\"…\"` as plain marks, which a reader takes for
  // a quotation, so the words between them are checked like any other.
  for (const mark of ['\\\'', '\\"']) {
    const real = verify(`They write ${mark}${ISLANDS_SAYS}${mark} [@islands, p. 1].`);
    assert.deepEqual(rows(real), [['islands', 'OK']], real.out);
    const invented = verify(`They write ${mark}${INVENTED}${mark} [@islands, p. 1].`);
    assert.deepEqual(rows(invented), [['islands', 'NOT_FOUND']], invented.out);
    assert.equal(invented.status, 2, invented.out);
  }
});

test('a draft of thousands of notes, or of thousands of quotations in one paragraph, is read in step with its length', () => {
  const quote = (i: number): string => `"alpha beta gamma delta ${i}"`;
  const drafts: Array<[string, (n: number) => string]> = [
    ['notes in paragraphs of their own', (n) =>
      `${Array.from({ length: n }, (_, i) => `They say ${quote(i)}[^${i}].`).join('\n\n')}\n\n${Array.from({ length: n }, (_, i) => `[^${i}]: @k, p. 1.`).join('\n\n')}`],
    ['notes in one paragraph', (n) =>
      `${Array.from({ length: n }, (_, i) => `They say ${quote(i)}[^${i}].`).join(' ')}\n\n${Array.from({ length: n }, (_, i) => `[^${i}]: @k.`).join('\n')}`],
    ['a note that opens with a long run of marks', (n) =>
      `${Array.from({ length: n }, (_, i) => `They say ${quote(i)}[^a] [@b].`).join('\n\n')}\n\n[^a]: ${'('.repeat(10 * n)} x y @k, p. 1.`],
    ['quotations in one paragraph', (n) => Array.from({ length: n }, (_, i) => `"alpha beta gamma delta ${i}."`).join(' ')],
  ];
  for (const [what, draft] of drafts) {
    const md = draft(4000);
    let found = 0;
    const took = cpuMs(() => { found = findQuotes(md).length; });
    assert.equal(found, 4000, what);
    // Read again from its paragraph's start for each quotation, the two
    // paragraphs took from about 1 s to 25 s and four times that at twice the
    // length.
    assert.ok(took < 8000, `${what}: ${Math.round(took)} ms`);
  }
});

test('an abbreviation "no." before a word does not part a quotation from its citation', () => {
  const words = 'visible islands of every size exist in every set';
  for (const md of [
    `"${words}," wrote the authors of report no. Seven [@islands, p. 1].`,
    `@islands (vol. 3, no. Suppl 2) wrote that "${words}".`,
    `@islands, writing from no. Ten Downing Street, held that "${words}".`,
  ]) {
    const v = verify(md);
    assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], v.out);
    assert.equal(v.status, 2, v.out);
  }
});

test('an introduction and a dash line that cite two works leave the quotation to neither', () => {
  for (const intro of ['The claim [@wrochna2022, p. 2] is this:', '@wrochna2022 is blunt:', 'In their words [@wrochna2022],']) {
    const v = verify(`${intro}\n\n> ${ISLANDS_SAYS}\n\n-- @islands`);
    assert.deepEqual(rows(v).map(([, verdict]) => verdict), ['NOT_FOUND'], v.out);
    assert.match(v.record.quotes[0]!.reason, /wrochna2022 is cited where this quotation is introduced and islands on the source line.*checked it against neither/s);
    assert.equal(v.status, 2, v.out);
  }
  // The same work in both is one work, and a citation in an earlier sentence
  // of the paragraph introduces nothing.
  for (const intro of ['The claim [@islands, p. 1] is this:', 'The point is old [@wrochna2022]. One of them put it plainly:']) {
    assert.deepEqual(findQuotes(`${intro}\n\n> ${ISLANDS_SAYS}\n\n— [@islands]`).map((q) => [q.citation?.items[0]?.key, q.rival]),
      [['islands', undefined]], intro);
  }
});

test('a quotation credited through a note that is not found says how to keep the words as the writer\'s own', () => {
  const v = verify(`She asked, "${INVENTED}"[^1]\n\n[^1]: The guide follows @islands.`);
  assert.deepEqual(rows(v), [['islands', 'NOT_FOUND']], v.out);
  assert.match(v.record.quotes[0]!.reason, /credited through a note.*move the note's mark to the sentence that work supports/);
  const typed = verify(`They write "${INVENTED}" [@islands].`);
  assert.doesNotMatch(typed.record.quotes[0]!.reason, /credited through a note/);
});
