// bin/lib/verify/quote-match.ts — whether a direct quotation appears in the
// text of its source. Deterministic; no LLM.
//
// A quotation must appear word for word: every letter and digit of every
// quoted word, in order. The only differences accepted are the ones academic
// quoting and PDF text extraction make:
//
//   - case, punctuation, quote marks, accents, ligatures and soft hyphens;
//   - which dash prints a number's minus sign (a hyphen, a minus sign, or any
//     dash: an en dash, an em dash, a figure dash): the sign itself must be
//     kept, so "was 0.42" is not "was –0.42". A dash right after a letter or a
//     digit is a range's or a compound's ("12–15", "COVID-19", "3--20"), and so
//     is a typographic dash right after a percent or degree sign or a closing
//     bracket ("5%–10%", "(Table 1)—42 percent"), and an em dash that stands
//     right against a marker ("[12]—42 percent"): they sign nothing. After a
//     space or a line break a dash is a sign, a marker's included ("[12]
//     –0.42", a page number's line and then "–0.42"), and so is an en dash
//     against a marker ("women,³–0.42"). A range may end in a negative number
//     ("5–-20");
//   - a word hyphenated across a line break ("trans-\nformer");
//   - word spacing, a bounded number of times per quotation: pdf.js runs words
//     together ("isto findholesin"), and a scan or a font's kerning splits
//     them ("a ll", "Y ou", "de fi ne"). A source that runs nearly all its
//     words together (a PLOS ONE PDF: "Lossof insectdiversityandabundanceis")
//     has no spaces for a quotation to differ in, so the breaks the quotation
//     adds are not counted there (runsTogether): every letter must still match,
//     in order, from one word of the source to another. An ellipsis or a spaced
//     bracket is not read there at all, since a negation can be inside one of
//     the source's words ("wasnotfoundtobe") and what they stand for is judged
//     by those words. A spacing difference is refused where pensmith can
//     see that it may change a word: one that joins or splits a negation
//     ("not able" / "notable"), a listed word that makes another word with its
//     neighbour ("a typical" / "atypical", "use less" / "useless"), or, where
//     only the source spaces them, two parts that may both be words ("may be"
//     / "maybe"). With no dictionary, any other run-together or split word is
//     taken for PDF noise: "the rapist" matches a source that prints
//     "therapist", and "with in" one that prints "within". A word a font
//     splits after a ligature ("signifi cant", "defi nitions") is the
//     quotation's own word, though its parts may be words ("cant");
//   - a numeric reference marker ("[12]"), a superscript footnote marker, or a
//     footnote number pdf.js put on a line of its own, which the quotation may
//     leave out. A bracketed number or a superscript the quotation keeps must
//     stand at the same place in the source, so "[0, 2]" never matches
//     "[0, 1]", nor "m³" "m²"; a kept superscript may be a plain digit there,
//     as pdf.js extracts a raised one;
//   - an ellipsis, which leaves words out: the parts around it must appear in
//     order and close together, within one sentence unless both are long, and
//     it may not leave out a negation in the same clause as a quoted word
//     ("was ... safe" for "was not found to be safe"), only a whole clause set
//     off by punctuation that holds one, or a whole "not only ... but";
//   - a bracketed insertion or replacement ("[the authors]", "[T]he", "[sic]"),
//     which may stand for a few source words, never a number, and holds a
//     negation only where those source words do. A bracket at the start or end
//     of the quotation, or next to an ellipsis, stands for the source words
//     beside the quoted ones, so "[Not] all ..." needs a negation in the source
//     words before "all", and a bracket with none may not stand where those
//     words hold one.
//
// Both texts are folded to a key (the words' letters run together, a
// separator between anything else), so finding a quotation is an exact
// substring search on the source key followed by a check of word boundaries.
// That stays close to linear on a book-length source.

import { sentenceEnds, upperBound } from '../citation-grammar.js';

/**
 * A quotation of fewer quoted words than this is a term, not a quotation, and
 * is not checked. Words in a spaced bracket are the author's, not quoted.
 */
export const MIN_SHORT_WORDS = 3;
/** Each part around an ellipsis needs this many quoted words, or it is found almost anywhere. */
const MIN_PART_WORDS = 2;
/** The most source text an ellipsis may stand for within one sentence. */
const MAX_ELIDED_CHARS = 150;
/** The most source text an ellipsis between two long parts may stand for, across sentences. */
const MAX_ELIDED_PASSAGE_CHARS = 1000;
/** Parts of at least this many words may have an ellipsis between them that crosses sentences. */
const PASSAGE_PART_WORDS = 5;
/** The most source words a bracketed insertion may replace. */
const MAX_BRACKET_WORDS = 3;
/** How many places in a run of N quoted words may differ in word spacing only: ceil(N / this). */
const WORDS_PER_SPACING_SLIP = 3;
/** Candidate placements tried per quotation before giving up, against pathological sources. */
const MAX_CANDIDATES = 200_000;

/**
 * What tells a source whose words run together from prose, measured on its
 * stretches of letters between spaces: prose runs at 5 to 7 letters, with at
 * most about 1 in 100 of 18 letters or more; a PLOS ONE PDF at 20 to 30, and
 * half of them 18 or more. A source with fewer than `minWords` such stretches
 * is too short to judge, and is read as spaced text.
 */
export const RUN_TOGETHER = { mean: 12, longWord: 18, longShare: 0.2, minWords: 30 } as const;

/**
 * Words a spacing difference may never join or split, because the joined and
 * split forms say opposite things ("not able" / "notable", "now here" /
 * "nowhere").
 */
const NEGATIONS: ReadonlySet<string> = new Set([
  'no', 'not', 'nor', 'never', 'none', 'nothing', 'nobody', 'nowhere', 'neither', 'non', 'cannot', 'without',
  'dont', 'doesnt', 'didnt', 'isnt', 'arent', 'wasnt', 'werent', 'cant', 'couldnt', 'wont', 'wouldnt',
  'shouldnt', 'hasnt', 'havent', 'hadnt', 'neednt', 'mustnt',
]);

/**
 * Words that make another word with the word after them ("a typical" /
 * "atypical", "in correct" / "incorrect", "may be" / "maybe", "some time" /
 * "sometime"), and words that make another word with the word before them
 * ("use less" / "useless", "how ever" / "however"). A spacing difference
 * there is never accepted, in either direction: pensmith has no dictionary
 * to tell a word pdf.js ran together from a word the source prints.
 */
const JOINS_NEXT: ReadonlySet<string> = new Set(['a', 'an', 'in', 'may', 'any', 'every', 'some']);
const JOINS_PREVIOUS: ReadonlySet<string> = new Set(['less', 'ever']);
/** Words no word before them makes another word with ("in the" / "inthe"). */
const NEVER_JOINED: ReadonlySet<string> = new Set([
  'the', 'this', 'that', 'these', 'those', 'its', 'their', 'our', 'his', 'her', 'which', 'each',
]);
/**
 * A folded part of a word that is no word on its own: one with no vowel ("ll"
 * of "a ll", "T" of "T ransformer"), a lone "y" ("Y ou", "Y et", which a
 * font's kerning splits), or what is left of a ligature ("fi" of "de fi ne").
 */
const NOT_A_WORD = /^(?:[bcdfghjklmnpqrstvwxz]+|y|f?f[il])$/;

// ---------------------------------------------------------------------------
// Folding text into tokens
// ---------------------------------------------------------------------------

// A soft hyphen marks where a word may break; with the line break after it,
// it joins the two halves.
const SOFT_HYPHEN = /­\s*/g;
const INVISIBLE = /[​-‍⁠﻿]/g;
// pdf.js puts a space between a letter and the accent above it ("Recam ́an").
const SPACED_MARK = /(?<=\p{L})[ \t]+(?=\p{M})/gu;
// A superscript footnote marker after a word or its punctuation ("effective.¹²").
const SUPERSCRIPT_MARKER = /(?<=[\p{L}.,;:!?)\]'"’”])[¹²³⁰⁴-⁹]+/gu;
// A numeric reference marker: [3], [1, 4], [5–7].
const REFERENCE_MARKER = /\[\s*\d{1,3}(?:\s*[-–,;]\s*\d{1,3})*\s*\]/g;
// A line holding only a number or two: a footnote marker or page number pdf.js
// set apart from the running text.
const NUMBER_LINE = /^[ \t]*\d{1,3}(?:[ \t]*[,–-][ \t]*\d{1,3})*[ \t]*$/gm;

// Each marker becomes one token of its own in the cleaned text: its numbers
// spelled in private-use characters between two more, so that nothing that
// reads digits or punctuation (a word, a clause mark, a sentence end) sees
// them. The same characters in the text itself are read as spaces.
const MARK_OPEN = '\uE000';
const MARK_CLOSE = '\uE001';
const MARK_ALPHABET = '0123456789,-';
const MARK_BASE = 0xe010;
const PRIVATE_MARK_CHARS = /[\uE000-\uE01B]/g;

/** A marker's numbers as a token: "[1; 3–5]" and "[1,3-5]" are the same marker. */
function markToken(numbers: string): string {
  const canonical = numbers.normalize('NFKC').replace(/\s+/g, '').replace(/;/g, ',').replace(/–/g, '-');
  let out = MARK_OPEN;
  for (const c of canonical) {
    const i = MARK_ALPHABET.indexOf(c);
    if (i >= 0) out += String.fromCharCode(MARK_BASE + i);
  }
  return out + MARK_CLOSE;
}

const markKey = (token: string): string =>
  [...token.slice(1, -1)].map((c) => MARK_ALPHABET[c.charCodeAt(0) - MARK_BASE]).join('');

// The cleaning done before superscripts are read, and counted.
const unbreak = (text: string): string =>
  text.replace(PRIVATE_MARK_CHARS, ' ').replace(SOFT_HYPHEN, '').replace(INVISIBLE, '').replace(SPACED_MARK, '');

/** Whether a UTF-16 unit is a dash that sets a clause off (an em dash or a horizontal bar). */
const isSetOffDash = (unit: number): boolean => unit === 0x2014 || unit === 0x2015;

/**
 * A text with its reference and superscript markers as marker tokens. A
 * reference marker keeps no space on its right where an em dash stood right
 * against it, so that the tokenizer can tell that dash from one after a space.
 * Any other marker is padded on both sides, and the ellipsis limits (150 and
 * 1000 characters) count the cleaned text, so that padding is part of their
 * measure. For a quotation, bit i of `plainDigits` reads its i-th superscript as
 * the plain digit pdf.js extracts instead ("m²" as "m2"), and a number on a line
 * of its own is left out, as it always was; in a source it is a marker.
 */
function clean(text: string, role: 'source' | 'quote', plainDigits = 0): string {
  let n = 0;
  return unbreak(text)
    .replace(SUPERSCRIPT_MARKER, (m) => ((plainDigits >> n++) & 1 ? m : markToken(m)))
    .normalize('NFKC')
    .replace(/−/g, '-')
    .replace(REFERENCE_MARKER, (m, at: number, whole: string) =>
      ` ${markToken(m.slice(1, -1))}${isSetOffDash(whole.charCodeAt(at + m.length)) ? '' : ' '}`)
    .replace(NUMBER_LINE, (m) => (role === 'source' ? markToken(m) : ''));
}

// Chinese and Japanese are written without spaces, so each character is a word.
const CJK = String.raw`\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}`;
// What may print a minus sign: a hyphen, or a dash (U+2010 to U+2015, the
// figure, en and em dashes among them). `clean` leaves these dashes as they
// are, because a dash also sets a clause off (CLAUSE_MARK) and is read as that.
const DASH = String.raw`\-\u2010-\u2015`;
// A dash that follows a letter or a digit, or a run of hyphens that does, is
// the dash of a range or a compound ("12-15", "COVID-19", "3--20"), not a sign.
const AFTER_WORD = String.raw`[\p{L}\p{N}]-*`;
// A percent, degree or closing bracket ends what stands before it: a typographic
// dash after it joins or sets off ("5%–10%", "(Table 1)—42 percent"), it does
// not sign. A hyphen or a minus sign there stays a sign, as it always was:
// "(mmol/L)−0.42". A marker token closes what stands before it only for an em
// dash with nothing between ("[12]—42 percent", "improved.³—42 percent"): an
// en dash is how a minus sign is printed, so "women,³–0.42" is signed, and after
// a space or a line break nothing is closed: "[12] –0.42" and a page number's
// line and then "–0.42" are signed. `clean` pads a reference marker with a
// space, except before an em dash that stood against it, so that this
// lookbehind reads the original's adjacency and not the padding.
const AFTER_CLOSER = String.raw`[%‰°)\]]|\uE001(?=[\u2014\u2015])`;
// Where a sign can start: at a "+", at the first dash of a run, or at the dash
// after the first typographic dash of a run (the first dash is refused after a
// word, and so is each hyphen that follows it: "5–-20" signs "-20", "5--20"
// nothing). The lookbehinds below allow no other dash, so no other position is
// tried; otherwise a long run is read to its end from every position in it.
const SIGN_START = String.raw`(?:(?<![${DASH}])|(?<=(?<![${DASH}])-*[\u2010-\u2015])|(?=\+))`;
// A word (letters, with any combining marks), a number (with a sign when the
// dashes before it are not a range's, and with its decimal or thousands
// separators), or a symbol whose loss changes a statement (50% / 50, p < .05).
// A run of dashes typed before a number in running text is one sign (Pandoc
// prints "--" as an en dash), so a quotation that drops it or adds it is
// refused; "12-15", "COVID-19" and "3--20" hold none. A range that ends in a
// negative number ("5–-20", "−0.61–−0.23") keeps the sign after its dash.
const TOKEN = new RegExp(
  String.raw`\uE000[\uE010-\uE01B]*\uE001|` +
  String.raw`[${CJK}]|(?:(?![${CJK}])\p{L})(?:(?![${CJK}])[\p{L}\p{M}])*` +
  String.raw`|(?:(?=[${DASH}+])${SIGN_START}(?<!${AFTER_WORD})(?:(?<!${AFTER_CLOSER})|(?=[-+]))(?:[${DASH}]+|\+))?\p{N}+(?:[.,]\p{N}+)*` +
  '|[%‰<>=≤≥≠≈±×÷$€£¥°&]',
  'gu',
);
// A signed number's key spells its sign as one hyphen, whichever dashes print it.
const SIGN_RUN = new RegExp(`^[${DASH}]+`, 'u');
// What lies between two halves of a word hyphenated at a line break.
const LINE_BREAK_HYPHEN = /^[-‐][ \t]*\r?\n\s*$/;

interface Token {
  /** The folded form compared: lower case, accents removed. */
  key: string;
  word: boolean;
  /** Offsets in the cleaned text. */
  start: number;
  end: number;
  /** True when a hyphen at a line break joins this word to the one before. */
  soft: boolean;
}

/** A marker's numbers, and the index of the token it stands before (the token count: after the last). */
interface Mark {
  at: number;
  key: string;
}

const fold = (s: string): string => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** A cleaned text's tokens, and its markers apart from them. */
function tokenize(text: string): { tokens: Token[]; marks: Mark[] } {
  const tokens: Token[] = [];
  const marks: Mark[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const raw = m[0];
    if (raw.startsWith(MARK_OPEN)) {
      marks.push({ at: tokens.length, key: markKey(raw) });
      continue;
    }
    const word = /^\p{L}/u.test(raw);
    const prev = tokens[tokens.length - 1];
    const soft = word && prev !== undefined && prev.word &&
      LINE_BREAK_HYPHEN.test(text.slice(prev.end, m.index).replace(PRIVATE_MARK_CHARS, ''));
    tokens.push({ key: word ? fold(raw) : raw.replace(SIGN_RUN, '-'), word, start: m.index, end: m.index + raw.length, soft });
  }
  return { tokens, marks };
}

const APOSTROPHE = /^['’]$/;

/** Whether `tokens[i]` of `text` is a negation: "not", "never" ..., or the "t" of "didn't". */
function isNegation(tokens: readonly Token[], i: number, text: string): boolean {
  const t = tokens[i]!;
  if (NEGATIONS.has(t.key)) return true;
  const prev = tokens[i - 1];
  return t.key === 't' && prev !== undefined && prev.key.endsWith('n') && APOSTROPHE.test(text.slice(prev.end, t.start));
}

/** Whether any of `tokens[from..to)` of `text` is a negation. */
function hasNegation(tokens: readonly Token[], from: number, to: number, text: string): boolean {
  for (let i = from; i < to; i += 1) if (isNegation(tokens, i, text)) return true;
  return false;
}

const SEP = '\u0001';

/** A text as tokens, with their keys run together (words with nothing between them). */
interface Keyed {
  tokens: Token[];
  key: string;
  /** Where each token starts and ends in `key`. */
  kStart: Int32Array;
  kEnd: Int32Array;
  /** `key` offsets where two words meet with a space or punctuation between them, ascending. */
  wordBreaks: Int32Array;
  /** `key` offsets where two words meet at a line-break hyphen, ascending. */
  softBreaks: Int32Array;
}

function keyed(tokens: Token[]): Keyed {
  const n = tokens.length;
  const kStart = new Int32Array(n);
  const kEnd = new Int32Array(n);
  const parts: string[] = [];
  const wordBreaks: number[] = [];
  const softBreaks: number[] = [];
  let off = 0;
  for (let i = 0; i < n; i += 1) {
    const t = tokens[i]!;
    const prev = tokens[i - 1];
    if (prev && !(prev.word && t.word)) {
      parts.push(SEP);
      off += 1;
    } else if (prev) {
      (t.soft ? softBreaks : wordBreaks).push(off);
    }
    kStart[i] = off;
    parts.push(t.key);
    off += t.key.length;
    kEnd[i] = off;
  }
  return { tokens, key: parts.join(''), kStart, kEnd, wordBreaks: Int32Array.from(wordBreaks), softBreaks: Int32Array.from(softBreaks) };
}

/** The values of ascending `a` strictly between `lo` and `hi`. */
function between(a: Int32Array, lo: number, hi: number): Int32Array {
  return a.subarray(upperBound(a, lo), upperBound(a, hi - 1));
}

// ---------------------------------------------------------------------------
// The source
// ---------------------------------------------------------------------------

/** A source text prepared for matching; prepare it once and match every quotation of it. */
export interface QuoteSource {
  readonly text: string;
  readonly keyed: Keyed;
  /** Where each token starts in `text`, ascending. */
  readonly tokenStart: Int32Array;
  /** The token starting and ending at each key offset, or -1. */
  readonly startAt: Int32Array;
  readonly endAt: Int32Array;
  /**
   * The markers before each token, by token index (the token count: after the
   * last). They are not in `keyed`, so a quotation may leave any of them out.
   */
  readonly marks: ReadonlyMap<number, readonly string[]>;
  /** Whether the text prints nearly all its words run together (`runsTogether`). */
  readonly runsTogether: boolean;
  sentenceEnds?: number[];
}

// Chinese, Japanese, Thai, Tibetan and the like are written without spaces: a
// line of them is one stretch between spaces, which says nothing of a PDF's
// spacing.
const UNSPACED_SCRIPTS = String.raw`${CJK}\p{sc=Thai}\p{sc=Lao}\p{sc=Khmer}\p{sc=Myanmar}\p{sc=Tibetan}`;
const SPACED_LETTER = new RegExp(String.raw`^(?![${UNSPACED_SCRIPTS}])\p{L}$`, 'u');
const SPACE = /^\s$/;

/**
 * How many words `text` has, counting each stretch between spaces that holds a
 * letter as one, the mean number of letters in them, and the share of 18
 * letters or more. Only letters count, so a URL or a DOI in a list of
 * references is far shorter than it is long, and a few of them move nothing.
 * One pass over the text, with the regular expressions kept for the letters
 * and spaces that are not ASCII: `prepareSource` runs this on every source.
 */
export function wordLengths(text: string): { words: number; mean: number; longShare: number } {
  let words = 0;
  let letters = 0;
  let long = 0;
  // The letters of the stretch being read.
  let run = 0;
  const endStretch = (): void => {
    if (run === 0) return;
    words += 1;
    letters += run;
    if (run >= RUN_TOGETHER.longWord) long += 1;
    run = 0;
  };
  // What each non-ASCII code point is (0 neither, 1 a space, 2 a letter of a spaced script), found once per call.
  const kind = new Map<number, number>();
  for (let i = 0; i < text.length; ) {
    const c = text.codePointAt(i)!;
    i += c > 0xffff ? 2 : 1;
    if (c < 0x80) {
      if ((c >= 0x61 && c <= 0x7a) || (c >= 0x41 && c <= 0x5a)) run += 1;
      else if (c === 0x20 || (c >= 0x09 && c <= 0x0d)) endStretch();
    } else {
      let k = kind.get(c);
      if (k === undefined) {
        const ch = String.fromCodePoint(c);
        k = SPACE.test(ch) ? 1 : SPACED_LETTER.test(ch) ? 2 : 0;
        kind.set(c, k);
      }
      if (k === 1) endStretch();
      else if (k === 2) run += 1;
    }
  }
  endStretch();
  return words === 0 ? { words, mean: 0, longShare: 0 } : { words, mean: letters / words, longShare: long / words };
}

/**
 * Whether `text` has nearly all its words run together: an extractor that
 * drops spaces (pdf-parse on a PLOS ONE PDF) leaves stretches of 30 letters.
 * Such a text cannot say where its words end, so a quotation may add breaks
 * to it (see `placeAt`), and cannot say what an ellipsis or a bracket stands
 * for, so `matchQuote` reads neither there; one that spaces its words has no
 * such excuse.
 */
export function runsTogether(text: string): boolean {
  const { words, mean, longShare } = wordLengths(text);
  return words >= RUN_TOGETHER.minWords && (mean > RUN_TOGETHER.mean || longShare > RUN_TOGETHER.longShare);
}

export function prepareSource(rawText: string): QuoteSource {
  const text = clean(rawText, 'source');
  const { tokens, marks: found } = tokenize(text);
  const k = keyed(tokens);
  const tokenStart = new Int32Array(k.tokens.length);
  const startAt = new Int32Array(k.key.length + 1).fill(-1);
  const endAt = new Int32Array(k.key.length + 1).fill(-1);
  for (let i = 0; i < k.tokens.length; i += 1) {
    tokenStart[i] = k.tokens[i]!.start;
    startAt[k.kStart[i]!] = i;
    endAt[k.kEnd[i]!] = i;
  }
  const marks = new Map<number, string[]>();
  for (const m of found) {
    const here = marks.get(m.at);
    if (here) here.push(m.key);
    else marks.set(m.at, [m.key]);
  }
  return { text, keyed: k, tokenStart, startAt, endAt, marks, runsTogether: runsTogether(rawText) };
}

function sentenceEndBetween(src: QuoteSource, from: number, to: number): boolean {
  // A marker token is read as the spaces it replaced: "water.² It" ends a sentence.
  src.sentenceEnds ??= sentenceEnds(src.text.replace(PRIVATE_MARK_CHARS, ' '));
  const i = upperBound(src.sentenceEnds, from - 1);
  return i < src.sentenceEnds.length && src.sentenceEnds[i]! < to;
}

// ---------------------------------------------------------------------------
// The quotation
// ---------------------------------------------------------------------------

/** A run of quoted words with no ellipsis or bracket in it. */
interface Piece extends Keyed {
  /** The cleaned quotation text its tokens' offsets are in. */
  text: string;
  words: number;
  /** How many spacing differences it may have. */
  slips: number;
  /**
   * The markers it keeps, in order, each before its token `at`. A piece of
   * markers alone, after a bracket, has no tokens and an empty key.
   */
  marks: Mark[];
}

/**
 * `negation`: a bracket holds one, so the source words it stands for must
 * too. An ellipsis has one when a bracket next to it holds one.
 */
type Gap = { kind: 'bracket'; negation: boolean } | { kind: 'ellipsis'; passage: boolean; negation: boolean };

/** Brackets before the first quoted word or after the last: whether any holds a negation. */
interface Edge {
  negation: boolean;
}

interface Plan {
  pieces: Piece[];
  /** gaps[i] lies between pieces[i] and pieces[i + 1]. */
  gaps: Gap[];
  /** Brackets before the first piece and after the last. */
  lead?: Edge | undefined;
  trail?: Edge | undefined;
  ellipsis: boolean;
  bracket: boolean;
}

const ELLIPSIS = /\[\s*(?:\.\s*){3,}\]|(?:\.\s*){3,}/;
const BRACKET = /\[([^[\]]*)\]/g;
const EDITORIAL_NOTE = /^\s*(?:sic!?|original emphasis|(?:emphasis|italics)(?: (?:added|mine|in original|original))?)\s*$/i;
const WORDLIKE = /[\p{L}\p{N}]/u;

const countWords = (tokens: readonly Token[]): number => tokens.filter((t) => t.word || /\p{N}/u.test(t.key)).length;

interface Part {
  pieces: Piece[];
  /** gaps[j] is the bracket between pieces[j] and pieces[j + 1]. */
  gaps: Gap[];
  /** Brackets before its first piece and after its last. */
  lead?: Edge | undefined;
  trail?: Edge | undefined;
  words: number;
}

/** Brackets `a` and `b` side by side, as one. */
const joinEdges = (a: Edge | undefined, b: Edge | undefined): Edge | undefined =>
  a && b ? { negation: a.negation || b.negation } : a ?? b;

/**
 * A quotation's parts between ellipses, each split into pieces at its
 * bracketed insertions, whether it has a bracket that stands for source
 * words, and how many quoted words it has in all. An editorial note ([sic])
 * goes; a bracket inside a word ([T]he, help[s]) keeps its letters. A bracket
 * before a part's first piece or after its last is kept as its lead or trail;
 * one in a part with no quoted words joins the next part's lead, or the last
 * part's trail.
 */
function quoteParts(cleaned: string): { parts: Part[]; bracket: boolean; words: number } {
  const parts: Part[] = [];
  let bracket = false;
  let words = 0;
  // Brackets of parts with no quoted words since the last part kept.
  let carried: Edge | undefined;
  for (const text of cleaned.split(ELLIPSIS)) {
    const part: Part = { pieces: [], gaps: [], words: 0 };
    // What the brackets since the last piece hold.
    let held: string | undefined;
    const heldEdge = (): Edge | undefined => {
      if (held === undefined) return undefined;
      const { tokens: t } = tokenize(held);
      return { negation: hasNegation(t, 0, t.length, held) };
    };
    const addPiece = (segment: string): void => {
      const { tokens, marks } = tokenize(segment);
      // Markers alone are kept only after a piece: before the first, they lie
      // in the author's lead-in.
      if (tokens.length === 0 && (marks.length === 0 || part.pieces.length === 0)) return;
      const pieceWords = countWords(tokens);
      const edge = heldEdge();
      if (part.pieces.length > 0) part.gaps.push({ kind: 'bracket', negation: edge?.negation ?? false });
      else if (edge) part.lead = edge;
      held = undefined;
      part.pieces.push({ ...keyed(tokens), text: segment, words: pieceWords, slips: Math.ceil(pieceWords / WORDS_PER_SPACING_SLIP), marks });
      part.words += pieceWords;
    };
    let cur = '';
    let last = 0;
    for (const m of text.matchAll(BRACKET)) {
      cur += text.slice(last, m.index);
      last = m.index + m[0].length;
      const before = text[m.index - 1];
      const after = text[last];
      if (EDITORIAL_NOTE.test(m[1]!)) cur += ' ';
      else if ((before !== undefined && WORDLIKE.test(before)) || (after !== undefined && WORDLIKE.test(after))) cur += m[1];
      else {
        addPiece(cur);
        cur = '';
        held = `${held ?? ''} ${m[1]!}`;
        bracket = true;
      }
    }
    addPiece(cur + text.slice(last));
    if (part.pieces.length > 0) {
      part.lead = joinEdges(carried, part.lead);
      carried = undefined;
      part.trail = heldEdge();
      parts.push(part);
      words += part.words;
    } else {
      carried = joinEdges(carried, heldEdge());
    }
  }
  const lastPart = parts[parts.length - 1];
  if (lastPart && carried) lastPart.trail = joinEdges(lastPart.trail, carried);
  return { parts, bracket, words };
}

/**
 * How many quoted words of `quote` the matcher checks: those outside a spaced
 * bracket ("[the authors]") or an editorial note ("[sic]"). An ellipsis is
 * not a word.
 */
export function checkedWordCount(quote: string): number {
  return quoteParts(clean(quote, 'quote')).words;
}

/** A quotation's pieces and the gaps between them, or why it cannot be checked. */
function planQuote(cleaned: string): Plan | string {
  const { parts, bracket, words } = quoteParts(cleaned);
  const plan: Plan = { pieces: [], gaps: [], lead: parts[0]?.lead, trail: parts.at(-1)?.trail, ellipsis: parts.length > 1, bracket };
  if (words < MIN_SHORT_WORDS) {
    return `cannot be checked: fewer than ${MIN_SHORT_WORDS} quoted words outside brackets and ellipses`;
  }
  if (plan.ellipsis && parts.some((p) => p.words < MIN_PART_WORDS)) {
    return 'cannot be checked: a one-word part around an ellipsis is found almost anywhere — keep ' +
      'two or more quoted words on each side of the ellipsis, or paraphrase that part';
  }
  parts.forEach((part, i) => {
    if (i > 0) {
      const before = parts[i - 1]!;
      const passage = before.words >= PASSAGE_PART_WORDS && part.words >= PASSAGE_PART_WORDS;
      plan.gaps.push({ kind: 'ellipsis', passage, negation: !!(before.trail?.negation || part.lead?.negation) });
    }
    part.pieces.forEach((p, j) => {
      if (j > 0) plan.gaps.push(part.gaps[j - 1]!);
      plan.pieces.push(p);
    });
  });
  return plan;
}

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

/** Where the quotation's word spacing differs from the source's in a way that could change a word. */
interface SpacingChange {
  source: string;
  quote: string;
}

/** The tokens of `k` either side of `x`, one of its word breaks. */
function halvesAt(k: Keyed, x: number): [Token, Token] {
  const i = upperBound(k.kStart, x) - 1;
  return [k.tokens[i - 1]!, k.tokens[i]!];
}

/** The token of `k` that holds key offset `x`. */
function tokenHolding(k: Keyed, x: number): Token {
  return k.tokens[upperBound(k.kStart, x) - 1]!;
}

/** The text `text` holds from `from` to `to`, on one line. */
const shown = (text: string, from: Token, to: Token): string =>
  text.slice(from.start, to.end).replace(PRIVATE_MARK_CHARS, ' ').replace(/\s+/g, ' ').trim();

/**
 * Whether the words `left` and `right` (folded), which one text spaces where
 * the other runs them together, could make another word joined. One of them
 * makes a word with its neighbour ("a typical" / "atypical", "use less" /
 * "useless"), whichever text spaces them. Where only the source spaces them,
 * both may be words on their own ("may be", "over all"), unless one is
 * NOT_A_WORD: a split pdf.js, a scan or a font's kerning makes of one word
 * ("a ll", "T ransformer", "Y ou", "de fi ne") leaves a part that is no word.
 */
function mayChangeWord(left: string, right: string, sourceSpaces: boolean): boolean {
  const mayBeWord = (w: string): boolean => !NOT_A_WORD.test(w);
  if (JOINS_NEXT.has(left) && right.length >= 2 && mayBeWord(right) && !NEVER_JOINED.has(right)) return true;
  if (JOINS_PREVIOUS.has(right)) return true;
  return sourceSpaces && mayBeWord(left) && mayBeWord(right);
}

/**
 * Whether the source's `left` and `right`, which it spaces where the quotation
 * writes the one word `whole`, are that word with a gap after a ligature: a
 * PDF whose font has no glyph for it leaves "signifi cant", "defi nitions",
 * "fl exibility". A part of such a word can be a word itself ("cant", a
 * negation), so this is asked before the negation check. No negation has "fi"
 * or "fl" in it, so "not able" for "notable" stays refused. A bare "ff" is left
 * out: "off", "staff" and "cliff" end in it.
 */
function ligatureSplit(left: Token, right: Token, whole: Token): boolean {
  return /f[il]$/.test(left.key) && left.key + right.key === whole.key;
}

/**
 * The first and last source tokens of `piece` placed at key offset `h`, and
 * how many word spacing differences that takes, or null when it does not fit
 * there: it must start and end on whole source words, and its word spacing
 * may differ from the source's in at most `piece.slips` places, none of them
 * at a negation or where it could change a word (mayChangeWord), which
 * `onChange` is told of. A word the source splits after a ligature is no such
 * change (ligatureSplit). With `src.runsTogether` (a source that runs its
 * words together), the places where only the quotation breaks a word are not
 * counted against `piece.slips`: the source has no spaces to differ from.
 * Such a source is never given a quotation with an ellipsis or a bracket
 * (`matchQuote`): what they stand for is judged by the source's words, and a
 * negation is invisible inside a run-together one ("wasnotfoundtobe").
 */
function placeAt(
  src: QuoteSource,
  piece: Piece,
  h: number,
  onChange?: (c: SpacingChange) => void,
): [number, number, number] | null {
  const s = src.keyed;
  const first = src.startAt[h]!;
  if (first < 0 || s.tokens[first]!.soft) return null;
  const end = h + piece.key.length;
  const last = src.endAt[end]!;
  if (last < 0 || s.tokens[last + 1]?.soft) return null;

  const srcBreaks = between(s.wordBreaks, h, end);
  const srcSoft = between(s.softBreaks, h, end);
  const quoteBreaks = piece.wordBreaks;
  let slips = 0;
  let counted = 0;
  // A word break at source key offset `x` that only the source (`sourceSpaces`) or only the quotation has.
  const slip = (x: number, sourceSpaces: boolean): boolean => {
    slips += 1;
    if (sourceSpaces || !src.runsTogether) {
      counted += 1;
      if (counted > piece.slips) return false;
    }
    const [left, right] = sourceSpaces ? halvesAt(s, x) : halvesAt(piece, x - h);
    const whole = sourceSpaces ? tokenHolding(piece, x - h) : tokenHolding(s, x);
    if (sourceSpaces && ligatureSplit(left, right, whole)) return true;
    // The two halves are a negation together ("now here" / "nowhere"): `whole` shows it only when the word it
    // holds is no longer than they are, which a word of run-together text always is.
    const negation = [left.key, right.key, whole.key, left.key + right.key].some((k) => NEGATIONS.has(k));
    if (!negation && !mayChangeWord(left.key, right.key, sourceSpaces)) return true;
    onChange?.(sourceSpaces
      ? { source: shown(src.text, left, right), quote: shown(piece.text, whole, whole) }
      : { source: shown(src.text, whole, whole), quote: shown(piece.text, left, right) });
    return false;
  };
  // Walk both ascending lists of word breaks; a break in only one is a slip,
  // unless the source breaks there at a line-break hyphen.
  let i = 0;
  let j = 0;
  let k = 0;
  while (i < quoteBreaks.length || j < srcBreaks.length) {
    const q = i < quoteBreaks.length ? quoteBreaks[i]! + h : Infinity;
    const r = j < srcBreaks.length ? srcBreaks[j]! : Infinity;
    if (q === r) {
      i += 1;
      j += 1;
    } else if (q < r) {
      while (k < srcSoft.length && srcSoft[k]! < q) k += 1;
      if (!(k < srcSoft.length && srcSoft[k] === q) && !slip(q, false)) return null;
      i += 1;
    } else {
      if (!slip(r, true)) return null;
      j += 1;
    }
  }
  return [first, last, slips];
}

/**
 * Whether the source words between two pieces may be what a bracket stands
 * for: a few words, no number, and a negation exactly when the bracket holds
 * one ("did [not] reduce" for "did reduce" reverses the source).
 */
function bracketFits(src: QuoteSource, prevLast: number, first: number, gap: { negation: boolean }): boolean {
  if (first - prevLast - 1 > MAX_BRACKET_WORDS) return false;
  const tokens = src.keyed.tokens;
  for (let t = prevLast + 1; t < first; t += 1) if (/\p{N}/u.test(tokens[t]!.key)) return false;
  return hasNegation(tokens, prevLast + 1, first, src.text) === gap.negation;
}

// Punctuation that sets a clause off: a comma, a semicolon, a colon, a dash, a
// parenthesis or a sentence end.
const CLAUSE_MARK = /[,;:()–—.!?]/;

/**
 * Whether a bracket before the first quoted word (`dir` -1, the piece
 * starting at source token `at`) or after the last (`dir` 1, the piece ending
 * at `at`) may stand for the source words there: at most MAX_BRACKET_WORDS of
 * them, in the same clause. One that holds a negation needs one among those
 * words, with no number between it and the quoted words; one that holds none
 * may not stand where they hold one ("[All] lattice points" for "Not all
 * lattice points").
 */
function edgeFits(src: QuoteSource, at: number, dir: -1 | 1, edge: Edge): boolean {
  const tokens = src.keyed.tokens;
  let t = at;
  for (let k = 0; k < MAX_BRACKET_WORDS; k += 1) {
    const next = t + dir;
    if (next < 0 || next >= tokens.length) break;
    const [a, b] = dir < 0 ? [tokens[next]!, tokens[t]!] : [tokens[t]!, tokens[next]!];
    if (CLAUSE_MARK.test(src.text.slice(a.end, b.start))) break;
    t = next;
    if (isNegation(tokens, t, src.text)) return edge.negation;
    if (edge.negation && /\p{N}/u.test(tokens[t]!.key)) return false;
  }
  return !edge.negation;
}

// The words that make a "not" one half of "not only A but (also) B".
const NOT_ONLY = new Set(['only', 'just', 'merely', 'simply']);

/** Whether `tokens[t]` is the "not" of a "not only ... but" whose "but" lies before `first`. */
function notOnlyBut(tokens: readonly Token[], t: number, first: number): boolean {
  if (tokens[t]!.key !== 'not' || t + 1 >= first || !NOT_ONLY.has(tokens[t + 1]!.key)) return false;
  for (let u = t + 2; u < first; u += 1) if (tokens[u]!.key === 'but') return true;
  return false;
}

/**
 * The negation an ellipsis between two pieces would leave out wrongly, as a
 * token index, or -1 when it may stand for those words. A negation it leaves
 * out must be in a clause of its own, set off by punctuation from both quoted
 * parts: "The vaccine, which was not tested in children, proved safe" may lose
 * its middle clause, but "was ... safe" for "was not found to be safe"
 * reverses the source. A "not only" left out with its "but" negates nothing
 * the quotation keeps: "The intervention ... improved quality of life" for
 * "The intervention not only reduced pain but also improved quality of life".
 */
function elidedNegation(src: QuoteSource, prevLast: number, first: number): number {
  const tokens = src.keyed.tokens;
  for (let t = prevLast + 1; t < first; t += 1) {
    if (!isNegation(tokens, t, src.text) || notOnlyBut(tokens, t, first)) continue;
    const before = src.text.slice(tokens[prevLast]!.end, tokens[t]!.start);
    const after = src.text.slice(tokens[t]!.end, tokens[first]!.start);
    if (!CLAUSE_MARK.test(before) || !CLAUSE_MARK.test(after)) return t;
  }
  return -1;
}

/** How the negation `tokens[t]` reads in the source: "not", or "didn't" for the "t" of a contraction. */
function negationText(src: QuoteSource, t: number): string {
  const tokens = src.keyed.tokens;
  const tok = tokens[t]!;
  return src.text.slice(NEGATIONS.has(tok.key) ? tok.start : tokens[t - 1]!.start, tok.end);
}

/**
 * Whether each marker `piece` keeps stands at the same place in the source,
 * with the piece placed at key offset `h` and ending at source token `last`.
 * The source may have other markers there too: the quotation left them out.
 */
function marksFit(src: QuoteSource, piece: Piece, h: number, last: number): boolean {
  const marks = piece.marks;
  let i = 0;
  while (i < marks.length) {
    const at = marks[i]!.at;
    const b = at < piece.tokens.length ? src.startAt[h + piece.kStart[at]!]! : last + 1;
    const have = b < 0 ? undefined : src.marks.get(b);
    if (!have) return false;
    // The markers kept before one token must be among the source's there, in order.
    let k = 0;
    for (; i < marks.length && marks[i]!.at === at; i += 1) {
      while (k < have.length && have[k] !== marks[i]!.key) k += 1;
      if (k === have.length) return false;
      k += 1;
    }
  }
  return true;
}

interface PlanMatch {
  found: boolean;
  /** Whether the match took a word spacing difference. */
  spaced: boolean;
  /** The first negation an ellipsis was refused for leaving out. */
  leftOut?: string;
  /** The first spacing difference refused because it could change a word. */
  spacing?: SpacingChange;
}

/** Whether a plan matches, and what was refused on the way. */
function matchPlan(src: QuoteSource, plan: Plan): PlanMatch {
  const s = src.keyed;
  const n = s.tokens.length;
  let budget = MAX_CANDIDATES;
  let leftOut: string | undefined;
  let spacing: SpacingChange | undefined;
  const noteSpacing = (c: SpacingChange): void => {
    spacing ??= c;
  };
  // Whether the match found, once found, took a word spacing difference.
  let matched = false;
  // `spaced`: a piece placed before `i` took a word spacing difference.
  const place = (i: number, prevLast: number, spaced: boolean): boolean => {
    if (i === plan.pieces.length) {
      if (plan.trail && !edgeFits(src, prevLast, 1, plan.trail)) return false;
      matched = spaced;
      return true;
    }
    const piece = plan.pieces[i]!;
    const gap = i > 0 ? plan.gaps[i - 1]! : null;
    if (piece.tokens.length === 0) {
      // Markers alone follow a bracket: they stand right after the source
      // words the bracket stands for.
      if (gap?.kind !== 'bracket') return false;
      for (let b = prevLast + 1; b <= Math.min(n, prevLast + 1 + MAX_BRACKET_WORDS); b += 1) {
        if (bracketFits(src, prevLast, b, gap) && marksFit(src, piece, 0, b - 1) && place(i + 1, b - 1, spaced)) return true;
      }
      return false;
    }
    let from = 0;
    let lastStart = s.key.length;
    if (gap) {
      const next = prevLast + 1;
      if (next >= n) return false;
      from = s.kStart[next]!;
      if (gap.kind === 'bracket') {
        lastStart = s.kStart[Math.min(next + MAX_BRACKET_WORDS, n - 1)]!;
      } else {
        // The next part may start no further than the ellipsis allows.
        const limit = s.tokens[prevLast]!.end + (gap.passage ? MAX_ELIDED_PASSAGE_CHARS : MAX_ELIDED_CHARS);
        // The first token that starts past `limit`: at least `next`, since
        // every token up to prevLast starts before `limit`.
        const past = upperBound(src.tokenStart, limit);
        if (past === next) return false;
        lastStart = s.kStart[past - 1]!;
      }
    }
    // Search only as far as a placement can count. Searching on to the end of
    // the source for each placement of the piece before would cost a scan of
    // the whole source per candidate, when the piece before is common.
    const hay = gap ? s.key.slice(0, Math.min(s.key.length, lastStart + piece.key.length)) : s.key;
    for (let h = hay.indexOf(piece.key, from); h !== -1; h = hay.indexOf(piece.key, h + 1)) {
      if (--budget < 0) return false;
      const at = placeAt(src, piece, h, noteSpacing);
      if (!at) continue;
      const [first, last, slips] = at;
      if (!gap && plan.lead && !edgeFits(src, first, -1, plan.lead)) continue;
      if (gap?.kind === 'bracket' && !bracketFits(src, prevLast, first, gap)) continue;
      if (gap?.kind === 'ellipsis') {
        // A later placement lies further on, past the same sentence end.
        if (!gap.passage && sentenceEndBetween(src, s.tokens[prevLast]!.end, s.tokens[first]!.start)) break;
        if (gap.negation) {
          // A bracket by the ellipsis holds a negation: the words left out must hold one.
          if (!hasNegation(s.tokens, prevLast + 1, first, src.text)) continue;
        } else {
          const negation = elidedNegation(src, prevLast, first);
          if (negation >= 0) {
            leftOut ??= negationText(src, negation);
            continue;
          }
        }
      }
      if (!marksFit(src, piece, h, last)) continue;
      if (place(i + 1, last, spaced || slips > 0)) return true;
    }
    return false;
  };
  const found = place(0, -1, false);
  return {
    found,
    spaced: matched,
    ...(leftOut !== undefined ? { leftOut } : {}),
    ...(spacing ? { spacing } : {}),
  };
}

export interface QuoteMatch {
  found: boolean;
  /** Why, in a few words, for the verdict row. */
  reason: string;
}

/** At most this many superscripts of a quotation are each read both ways; beyond, all one way or all the other. */
const MAX_SUPERSCRIPT_READINGS = 4;

/**
 * The quotation cleaned each way its superscript markers may be read: as
 * markers first, then as the plain digits pdf.js extracts for a raised one.
 */
function quoteReadings(quote: string): string[] {
  const count = unbreak(quote).match(SUPERSCRIPT_MARKER)?.length ?? 0;
  const masks = count === 0 ? [0]
    : count <= MAX_SUPERSCRIPT_READINGS ? Array.from({ length: 2 ** count }, (_, m) => m)
    : [0, -1];
  return masks.map((m) => clean(quote, 'quote', m));
}

/** Whether `quote` appears in `source` (a prepared source, or its raw text). */
export function matchQuote(quote: string, source: QuoteSource | string): QuoteMatch {
  const plans = quoteReadings(quote).map((q) => planQuote(q));
  const plan = plans[0]!;
  if (typeof plan === 'string') return { found: false, reason: plan };
  const src = typeof source === 'string' ? prepareSource(source) : source;
  if (src.runsTogether && plans.some((p) => typeof p !== 'string' && (p.ellipsis || p.bracket))) {
    return {
      found: false,
      reason: 'not found word for word (the source text runs its words together, so what an ellipsis or a bracket stands for ' +
        'cannot be read there, a negation being invisible inside a run-together word: quote the passage whole, from one ' +
        'space or punctuation mark of the source to another)',
    };
  }
  let leftOut: string | undefined;
  let spacing: SpacingChange | undefined;
  for (const p of plans) {
    if (typeof p === 'string') continue;
    const r = matchPlan(src, p);
    if (r.found) {
      if (!r.spaced) return { found: true, reason: 'found word for word' };
      return {
        found: true,
        reason: src.runsTogether
          ? 'found word for word, word spacing aside (the source text runs its words together; matched letter for letter)'
          : 'found word for word, word spacing aside',
      };
    }
    leftOut ??= r.leftOut;
    spacing ??= r.spacing;
  }
  const rules: string[] = [];
  if (plan.ellipsis) {
    rules.push(
      `an ellipsis may leave out at most ${MAX_ELIDED_CHARS} characters of one sentence, or ${MAX_ELIDED_PASSAGE_CHARS} ` +
      `across sentences between parts of ${PASSAGE_PART_WORDS} or more words, and a negation only in a clause ` +
      'set off by punctuation',
    );
  }
  if (leftOut !== undefined) rules.push(`here the ellipsis would leave out "${leftOut}", in a clause it quotes`);
  if (spacing) {
    rules.push(
      `the source reads "${spacing.source}" where the quotation has "${spacing.quote}": a difference in word spacing ` +
      'that could make another word is not taken as the same words',
    );
  }
  if (plan.bracket) {
    rules.push(
      `a bracket may stand for at most ${MAX_BRACKET_WORDS} source words, never a number, and holds a negation only where ` +
      'they do; at the start or end of a quotation, or by an ellipsis, it stands for the source words of its clause next to the quoted ones',
    );
  }
  if (plan.pieces.some((p) => p.marks.length > 0)) {
    rules.push('a bracketed number or a superscript the quotation keeps must stand at the same place in the source');
  }
  if (src.runsTogether) {
    rules.push(
      'the source text runs its words together, so a quotation is found only from one space or punctuation mark of the ' +
      'source to another, and may not set a negation, or a word such as "a" or "in", apart from the word it runs into',
    );
  }
  return { found: false, reason: `not found word for word${rules.length > 0 ? ` (${rules.join('; ')})` : ''}` };
}
