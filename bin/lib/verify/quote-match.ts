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
//     order and close together, within one sentence unless both are long. A
//     negation or a word that turns a claim (REVERSERS: "failed", "rarely",
//     "few" ...; not "few" or "little" right after "a") may be left out only
//     with a whole sentence, with a whole "not only ... but" (never from
//     before a "not only" whose "but" the quotation goes on with), or in a
//     set-off clause that ends the left-out words, opens with a linking word
//     or a participle, and is not followed by what may be its own list
//     (`listGoesOn`) ("which failed to replicate,"): never the quoted
//     clause's own predicate or an adverbial of it ("has failed," "in few
//     cases,"), nor where more stands between it and the quoted words ("which
//     do not, on their evidence, reduce"). The participle or relative word
//     stands before the watched word (`opensClause`): an aside the watched
//     word itself opens (", unable to raise capital,", ", few of which
//     replied,") is refused, unless a participle or "as" follows at once. A
//     "not" may also go with its aside ("not surprisingly", "not yet tested in
//     children", "small, not large, and");
//   - a bracketed insertion or replacement ("[the authors]", "[T]he", "[sic]"),
//     which may stand for a few source words, never a number. It holds as many
//     negations and reversing words as those source words do, "much" or "many"
//     only where they hold one of the two, and no un-, in-, non- or dis- form
//     of a word it replaces, nor the word such a form replaces, nor "un",
//     "non" or "dis" alone where the source has none. A bracket at
//     the start or end of the quotation, or next to an ellipsis, stands for the
//     source words beside the quoted ones, so "[Not] all ..." needs a negation
//     in the source words before "all", and a bracket with none may not stand
//     where those words hold one. "rarely", "few" and the like (SOFTENERS) may
//     not stand for a plain negation, which they would soften, nor a plain
//     negation for one of them ("[No]" for "Few"). "[not only]", "[not just]"
//     and "[not merely]" are no negation, and stand only for words that hold
//     one of them;
//   - no quotation starts, or goes on after an ellipsis, right after the
//     hyphen or en dash of "non-", "un-", "dis-" or a negation
//     ("non-significant"), nor after "non", "un" or "dis" where the PDF text
//     spaces the hyphen ("non - significant"). A watched word a PDF breaks over two lines
//     ("fai-\nled") is read whole.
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
 * Words that turn or empty a claim without being a plain negation. With the
 * negations, an ellipsis or a bracket may not take them out of a clause it
 * quotes, nor a bracket put one in.
 */
const REVERSERS: ReadonlySet<string> = new Set([
  'fail', 'fails', 'failed', 'failing', 'unable', 'lack', 'lacks', 'lacked', 'lacking',
  'rarely', 'seldom', 'hardly', 'barely', 'scarcely', 'few', 'little', 'unlikely',
]);
/** The reversing words that only weaken a claim: in a bracket they may not stand for a plain negation. */
const SOFTENERS: ReadonlySet<string> = new Set(['rarely', 'seldom', 'hardly', 'barely', 'scarcely', 'few', 'little']);
/** The reversing words that take a "to" complement, which an aside may part from them. */
const TAKES_TO: ReadonlySet<string> = new Set(['fail', 'fails', 'failed', 'failing', 'unable', 'unlikely']);
/** Degree words, watched in brackets only: "[much]" for "little", or for nothing. */
const DEGREES: ReadonlySet<string> = new Set(['much', 'many']);
/** The prefixes that turn a word round ("un"/"intuitive"), "in" in each spelling it takes. */
const OPPOSING_PREFIXES: readonly string[] = ['un', 'in', 'im', 'il', 'ir', 'non', 'dis'];
/** The prefixes that are no word of their own: "[un] successful" turns the next word round. "in" is a word. */
const LOOSE_PREFIXES: ReadonlySet<string> = new Set(OPPOSING_PREFIXES.filter((p) => p !== 'in'));
/** A shorter word after a prefix is another word: "to" and "into", "on" and "non". */
const MIN_PREFIXED_STEM = 3;
/** The adverbs that, last in an aside, still bear on the words after it ("in practice hardly ever,"). */
const GOVERNING_ADVERBS: ReadonlySet<string> = new Set(['rarely', 'seldom', 'hardly', 'barely', 'scarcely']);
/** What may follow a set-off reversing word and still say nothing of its own ("failed to,", "rarely if ever,"). */
const SAYS_NOTHING: ReadonlySet<string> = new Set(['to', 'ever', 'if', 'and', 'or', 'but', 'yet', 'very', 'so', 'quite', 'at', 'though', 'although', 'albeit']);
/** The hyphen or en dash that joins a prefix to the word it turns round ("non-significant"). */
const PREFIX_HYPHEN = /^[-\u2010\u2011\u2013]$/;
/** That hyphen with the spaces a PDF's text puts beside it ("non - significant"). */
const SPACED_HYPHEN = /^\s*[-\u2010\u2011\u2013]\s*$/;
/**
 * The prefixes cut off by a spaced hyphen too. A negation is left out: a
 * spaced dash after "none" or "not" is punctuation between two words.
 */
const SPACED_PREFIXES: ReadonlySet<string> = new Set(['non', 'un', 'dis']);

// What opens a set-off clause of its own (`opensClause`). "as", "if", "after"
// and "before" are left out: each as often opens an adverbial of the clause
// around it ("if only in few cases").
const RELATIVES: ReadonlySet<string> = new Set(['which', 'who', 'whom', 'whose', 'where']);
const SUBORDINATORS: ReadonlySet<string> = new Set(['although', 'though', 'while', 'whilst', 'whereas', 'because', 'since', 'when', 'unless', 'despite']);
/** A subordinator before one of these opens no clause ("though only in few cases"). */
const ADVERBIAL_AFTER: ReadonlySet<string> = new Set(['in', 'on', 'at', 'for', 'by', 'with', 'only', 'to', 'of']);
const COORDINATORS: ReadonlySet<string> = new Set(['and', 'but', 'or', 'yet']);
const AUXILIARIES: ReadonlySet<string> = new Set([
  'is', 'are', 'was', 'were', 'has', 'have', 'had', 'do', 'does', 'did', 'will', 'would', 'can', 'cannot', 'could',
  'may', 'might', 'should', 'must',
]);
/** The adverbs with which "not" comments on a claim instead of negating it. */
const COMMENT_ADVERBS: ReadonlySet<string> = new Set(['surprisingly', 'unexpectedly', 'coincidentally', 'incidentally']);
// What `listGoesOn` reads a word's form from.
/** The auxiliaries and contraction stems after which "not" governs a bare verb ("did not raise", "won't"). */
const BARE_AFTER: ReadonlySet<string> = new Set([
  'do', 'does', 'did', 'will', 'would', 'can', 'could', 'may', 'might', 'should', 'must',
  'don', 'doesn', 'didn', 'won', 'wouldn', 'couldn', 'shouldn', 'mustn', 'needn',
]);
/** Words between a watched word and the word it governs ("not yet been tested"). */
const BEFORE_GOVERNED: ReadonlySet<string> = new Set(['to', 'be', 'been', 'being', 'even', 'ever', 'yet', 'then', 'also', 'not', 'thus']);
/** Verbs in "-ly", which are no adverb. */
const VERBS_IN_LY: ReadonlySet<string> = new Set(['rely', 'apply', 'supply', 'reply', 'comply', 'imply', 'multiply', 'ally']);
/** Past forms no bare verb shares: "laid" is past, "cut" may be either. */
const IRREGULAR_PAST: ReadonlySet<string> = new Set([
  'laid', 'sold', 'made', 'took', 'gave', 'found', 'won', 'went', 'got', 'held', 'paid', 'said', 'told', 'brought',
  'bought', 'sought', 'thought', 'caught', 'taught', 'kept', 'built', 'sent', 'spent', 'lent', 'meant', 'met', 'led',
  'fed', 'fled', 'sat', 'stood', 'understood', 'began', 'became', 'came', 'ran', 'saw', 'knew', 'grew', 'drew',
  'threw', 'flew', 'wrote', 'rose', 'chose', 'spoke', 'broke', 'drove', 'rode', 'ate', 'fell', 'dealt',
]);
/** Words in "-ed" or "-ing" that are bare verbs. */
const BARE_VERBS: ReadonlySet<string> = new Set([
  'embed', 'shred', 'bring', 'string', 'spring', 'swing', 'cling', 'fling', 'sting', 'sling', 'wring',
]);
/** After one of these "not" denies what the subject is, so the words listed after it may be adjectives. */
const FORMS_OF_BE: ReadonlySet<string> = new Set(['is', 'are', 'was', 'were', 'be', 'been']);
/** Pronouns that only start a clause: after "and" no item of a list. */
const SUBJECTS: ReadonlySet<string> = new Set(['it', 'they', 'he', 'she', 'we', 'there']);
/** Determiners, pronouns and prepositions: no verb, and after "and" no second verb of a list. */
const DETERMINERS: ReadonlySet<string> = new Set([
  'a', 'an', 'the', 'this', 'that', 'these', 'those', 'its', 'their', 'our', 'his', 'her', 'my', 'your',
  'it', 'they', 'he', 'she', 'we',
]);
const PREPOSITIONS: ReadonlySet<string> = new Set([
  'in', 'on', 'at', 'for', 'by', 'with', 'from', 'to', 'of', 'into', 'over', 'under', 'through', 'as',
]);
/** The most source words `listGoesOn` reads, so a long run-on sentence costs no more than a short one. */
const LIST_REACH = 100;

/** Words in "-ing" that are no participle. */
const NOT_PARTICIPLES: ReadonlySet<string> = new Set([
  'during', 'nothing', 'anything', 'something', 'everything', 'according', 'regarding', 'concerning', 'following', 'including',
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

/** What a bracket holds, or the source words it may stand for, that must not differ. */
interface Watched {
  /** Negations and reversing words, as printed. */
  reversers: string[];
  /** Degree words, as printed. */
  degrees: string[];
  /** Phrases that hold a watched word and do not say what it says (`phraseAt`), as printed. */
  phrases: Phrase[];
  /** Every word, folded, a hyphenated pair also as one ("un-biased" as "unbiased"). */
  forms: Array<{ key: string; shown: string }>;
}

const noWatched = (): Watched => ({ reversers: [], degrees: [], phrases: [], forms: [] });

const addWatched = (a: Watched, b: Watched): Watched => ({
  reversers: [...a.reversers, ...b.reversers],
  degrees: [...a.degrees, ...b.degrees],
  phrases: [...a.phrases, ...b.phrases],
  forms: [...a.forms, ...b.forms],
});

const isWatchedKey = (key: string): boolean => NEGATIONS.has(key) || REVERSERS.has(key) || DEGREES.has(key);

/**
 * The key of the word at `tokens[i]`: a watched word that a line-break hyphen
 * cut in two ("fai-\nled") is its first half's word, and its second half is
 * no word ('').
 */
function wordKey(tokens: readonly Token[], i: number): string {
  const t = tokens[i]!;
  const prev = tokens[i - 1];
  const next = tokens[i + 1];
  if (t.soft && prev && isWatchedKey(prev.key + t.key)) return '';
  return next?.soft && isWatchedKey(t.key + next.key) ? t.key + next.key : t.key;
}

/** Whether `tokens[i]` of `text` is a negation or a word that turns a claim. */
function isReverser(tokens: readonly Token[], i: number, text: string): boolean {
  const key = wordKey(tokens, i);
  return REVERSERS.has(key) || NEGATIONS.has(key) || (key !== '' && isNegation(tokens, i, text));
}

/** How a negation or reversing word reads in `text`: "rarely", or "didn't" for the "t" of a contraction. */
function reverserText(tokens: readonly Token[], i: number, text: string): string {
  const tok = tokens[i]!;
  const key = wordKey(tokens, i);
  if (key !== tok.key) return text.slice(tok.start, tok.end) + text.slice(tokens[i + 1]!.start, tokens[i + 1]!.end);
  return text.slice(NEGATIONS.has(key) || REVERSERS.has(key) ? tok.start : tokens[i - 1]!.start, tok.end);
}

// The words that make a "not" one half of "not only A but (also) B".
const NOT_ONLY = new Set(['only', 'just', 'merely', 'simply']);

/** Whether `tokens[i]` is the "not" of "not only", "not just" and the like. */
const isNotOnly = (tokens: readonly Token[], i: number): boolean =>
  tokens[i]!.key === 'not' && NOT_ONLY.has(tokens[i + 1]?.key ?? '');

interface Phrase {
  kind: 'not only' | 'a few';
  shown: string;
}

/**
 * The phrase whose watched word is at `tokens[i]`: the "not" of "not only",
 * which is half of a pair and no negation, or the "few" or "little" of "a few"
 * and "a little", which say there is some and so the opposite of the word
 * alone. A bracket holds such a phrase only where the source words it stands
 * for do, and the word it holds does not count as that word.
 */
function phraseAt(tokens: readonly Token[], i: number, text: string): Phrase | null {
  const t = tokens[i]!;
  if (isNotOnly(tokens, i)) return { kind: 'not only', shown: text.slice(t.start, tokens[i + 1]!.end) };
  const prev = tokens[i - 1];
  if ((t.key === 'few' || t.key === 'little') && prev?.key === 'a' && /^\s+$/.test(text.slice(prev.end, t.start))) {
    return { kind: 'a few', shown: text.slice(prev.start, t.end) };
  }
  return null;
}

/** The first phrase of `a` of a kind `b` has none of. */
const unmatched = (a: readonly Phrase[], b: readonly Phrase[]): Phrase | undefined =>
  a.find((p) => !b.some((q) => q.kind === p.kind));

/** The watched words of `tokens[from..to)` of `text`. */
function watched(tokens: readonly Token[], from: number, to: number, text: string): Watched {
  const out = noWatched();
  for (let i = from; i < to; i += 1) {
    const t = tokens[i]!;
    const phrase = phraseAt(tokens, i, text);
    if (phrase) out.phrases.push(phrase);
    else if (isReverser(tokens, i, text)) out.reversers.push(reverserText(tokens, i, text));
    if (DEGREES.has(wordKey(tokens, i))) out.degrees.push(text.slice(t.start, t.end));
    if (!t.word) continue;
    out.forms.push({ key: t.key, shown: text.slice(t.start, t.end) });
    const next = tokens[i + 1];
    if (i + 1 < to && next!.word && (next!.soft || PREFIX_HYPHEN.test(text.slice(t.end, next!.start)))) {
      out.forms.push({ key: t.key + next!.key, shown: text.slice(t.start, next!.end) });
    }
  }
  return out;
}

/**
 * Why a bracket's "rarely" may not stand for the source's "never", nor its
 * "no" for the source's "few": one side holds more plain negations than the
 * other, which puts a weaker or a stronger word in its place.
 */
function reweighted(bracket: readonly string[], source: readonly string[]): string | null {
  const plain = (words: readonly string[]): string[] => words.filter((w) => !REVERSERS.has(fold(w)));
  const softener = (words: readonly string[]): string | undefined => words.find((w) => SOFTENERS.has(fold(w)));
  const [held, stood] = [plain(bracket), plain(source)];
  const soft = softener(bracket);
  if (soft !== undefined && stood.length > held.length) return `the bracket's "${soft}" would soften the source's "${stood[0]}"`;
  const weak = softener(source);
  if (weak !== undefined && held.length > stood.length) return `the bracket's "${held[0]}" would overstate the source's "${weak}"`;
  return null;
}

/**
 * Why a bracket may turn the source round: a word of it is a source word with
 * a prefix that does, or what such a form was made of, or it holds a prefix on
 * its own that the source does not print there.
 */
function turnedRound(bracket: Watched, source: Watched): string | null {
  const prefixed = (long: string, stem: string): boolean =>
    stem.length >= MIN_PREFIXED_STEM && long.endsWith(stem) && OPPOSING_PREFIXES.includes(long.slice(0, -stem.length));
  for (const b of bracket.forms) {
    if (LOOSE_PREFIXES.has(b.key) && !source.forms.some((s) => s.key === b.key)) {
      return `the bracket's "${b.shown}" may turn the word after it round`;
    }
    for (const s of source.forms) {
      if (prefixed(b.key, s.key) || prefixed(s.key, b.key)) {
        return `the bracket's "${b.shown}" may say the opposite of the source's "${s.shown}"`;
      }
    }
  }
  return null;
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
 * `held`: the watched words of the bracket, so the source words it stands for
 * must answer to them. For an ellipsis, those of the brackets next to it.
 */
type Gap = { kind: 'bracket'; held: Watched } | { kind: 'ellipsis'; passage: boolean; held: Watched };

interface Plan {
  pieces: Piece[];
  /** gaps[i] lies between pieces[i] and pieces[i + 1]. */
  gaps: Gap[];
  /** Brackets before the first piece and after the last. */
  lead?: Watched | undefined;
  trail?: Watched | undefined;
  ellipsis: boolean;
  bracket: boolean;
}

const ELLIPSIS = /\[\s*(?:\.\s*){3,}\]|(?:\.\s*){3,}/;
const BRACKET = /\[([^[\]]*)\]/g;
/** A bracket that holds words, not a reference marker's numbers. */
const LETTERED_BRACKET = /\[[^[\]]*\p{L}[^[\]]*\]/u;
const EDITORIAL_NOTE = /^\s*(?:sic!?|original emphasis|(?:emphasis|italics)(?: (?:added|mine|in original|original))?)\s*$/i;
const WORDLIKE = /[\p{L}\p{N}]/u;

const countWords = (tokens: readonly Token[]): number => tokens.filter((t) => t.word || /\p{N}/u.test(t.key)).length;

interface Part {
  pieces: Piece[];
  /** gaps[j] is the bracket between pieces[j] and pieces[j + 1]. */
  gaps: Gap[];
  /** Brackets before its first piece and after its last. */
  lead?: Watched | undefined;
  trail?: Watched | undefined;
  words: number;
}

/** Brackets `a` and `b` side by side, as one. */
const joinEdges = (a: Watched | undefined, b: Watched | undefined): Watched | undefined =>
  a && b ? addWatched(a, b) : a ?? b;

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
  let carried: Watched | undefined;
  for (const text of cleaned.split(ELLIPSIS)) {
    const part: Part = { pieces: [], gaps: [], words: 0 };
    // What the brackets since the last piece hold.
    let held: string | undefined;
    const heldEdge = (): Watched | undefined => {
      if (held === undefined) return undefined;
      const { tokens: t } = tokenize(held);
      return watched(t, 0, t.length, held);
    };
    const addPiece = (segment: string): void => {
      const { tokens, marks } = tokenize(segment);
      // Markers alone are kept only after a piece: before the first, they lie
      // in the author's lead-in.
      if (tokens.length === 0 && (marks.length === 0 || part.pieces.length === 0)) return;
      const pieceWords = countWords(tokens);
      const edge = heldEdge();
      if (part.pieces.length > 0) part.gaps.push({ kind: 'bracket', held: edge ?? noWatched() });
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
      plan.gaps.push({ kind: 'ellipsis', passage, held: joinEdges(before.trail, part.lead) ?? noWatched() });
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
 * for: a few words, no number, as many negations and reversing words as the
 * bracket holds ("did [not] reduce" for "did reduce" reverses the source), a
 * degree word exactly when it holds one, and no word it turns round with a
 * prefix. `refuse` is told why, when the words are what stops it.
 */
function bracketFits(src: QuoteSource, prevLast: number, first: number, held: Watched, refuse: (why: string) => void): boolean {
  if (first - prevLast - 1 > MAX_BRACKET_WORDS) return false;
  const tokens = src.keyed.tokens;
  for (let t = prevLast + 1; t < first; t += 1) if (/\p{N}/u.test(tokens[t]!.key)) return false;
  const source = watched(tokens, prevLast + 1, first, src.text);
  const why = turnedRound(held, source) ?? reweighted(held.reversers, source.reversers);
  if (why !== null) {
    refuse(why);
    return false;
  }
  for (const [inBracket, inSource, same] of [
    [held.reversers, source.reversers, held.reversers.length === source.reversers.length],
    [held.degrees, source.degrees, held.degrees.length > 0 === source.degrees.length > 0],
  ] as const) {
    if (same) continue;
    refuse(inSource.length > inBracket.length
      ? `the bracket would stand in for "${inSource[0]}"`
      : `the bracket holds "${inBracket[0]}", which the source words it stands for do not`);
    return false;
  }
  const dropped = unmatched(source.phrases, held.phrases);
  const added = unmatched(held.phrases, source.phrases);
  if (dropped) refuse(`the bracket would stand in for "${dropped.shown}"`);
  else if (added) refuse(`the bracket holds "${added.shown}", which the source words it stands for do not`);
  return !dropped && !added;
}

// Punctuation that sets a clause off: a comma, a semicolon, a colon, a dash, a
// parenthesis or a sentence end.
const CLAUSE_MARK = /[,;:()–—.!?]/;

/**
 * Whether a bracket before the first quoted word (`dir` -1, the piece
 * starting at source token `at`) or after the last (`dir` 1, the piece ending
 * at `at`) may stand for the source words there: at most MAX_BRACKET_WORDS of
 * them, in the same clause. One that holds a negation or a reversing word
 * needs one among those words, with no number between it and the quoted words;
 * one that holds none may not stand where they hold one ("[All] lattice
 * points" for "Not all lattice points"). A degree word it holds needs one
 * there too.
 */
function edgeFits(src: QuoteSource, at: number, dir: -1 | 1, held: Watched, refuse: (why: string) => void): boolean {
  const tokens = src.keyed.tokens;
  let t = at;
  // Whether a number lies between the quoted words and the token reached.
  let numberBetween = false;
  // The nearest negation or reversing word there, and whether a number lies before it.
  let reverser: string | undefined;
  let pastNumber = false;
  let degree = false;
  for (let k = 0; k < MAX_BRACKET_WORDS; k += 1) {
    const next = t + dir;
    if (next < 0 || next >= tokens.length) break;
    const [a, b] = dir < 0 ? [tokens[next]!, tokens[t]!] : [tokens[t]!, tokens[next]!];
    if (CLAUSE_MARK.test(src.text.slice(a.end, b.start))) break;
    t = next;
    const phrase = phraseAt(tokens, t, src.text);
    if (reverser === undefined && isReverser(tokens, t, src.text) && !held.phrases.some((p) => p.kind === phrase?.kind)) {
      reverser = reverserText(tokens, t, src.text);
      pastNumber = numberBetween;
    }
    if (/\p{N}/u.test(tokens[t]!.key)) numberBetween = true;
    if (DEGREES.has(wordKey(tokens, t))) degree = true;
  }
  const [from, to] = dir < 0 ? [t, at] : [at + 1, t + 1];
  const near = watched(tokens, from, to, src.text);
  // The word a comma parts from them counts for its opposite alone ("[Fortunately]," for "Unfortunately,").
  const beyond = dir < 0 ? from - 1 : to;
  const parted = beyond >= 0 && beyond < tokens.length &&
    src.text.slice(tokens[Math.min(beyond, t)]!.end, tokens[Math.max(beyond, t)]!.start).includes(',');
  const turned = turnedRound(held, parted ? addWatched(near, watched(tokens, beyond, beyond + 1, src.text)) : near);
  const added = unmatched(held.phrases, near.phrases);
  const why = turned ?? reweighted(held.reversers, near.reversers) ?? (
    held.reversers.length === 0 && reverser !== undefined ? `the bracket would stand in for "${reverser}"`
    : held.reversers.length > 0 && (reverser === undefined || pastNumber)
      ? `the bracket holds "${held.reversers[0]}", which the source words beside the quotation do not`
    : added
      ? `the bracket holds "${added.shown}", which the source words beside the quotation do not`
    : held.degrees.length > 0 && !degree
      ? `the bracket holds "${held.degrees[0]}", which the source words beside the quotation do not`
    : null);
  if (why !== null) refuse(why);
  return why === null;
}

/** Whether `tokens[t]` is the "not" of a "not only ... but" whose "but" lies before `first`. */
function notOnlyBut(tokens: readonly Token[], t: number, first: number): boolean {
  if (t + 1 >= first || !isNotOnly(tokens, t)) return false;
  for (let u = t + 2; u < first; u += 1) if (tokens[u]!.key === 'but') return true;
  return false;
}

/**
 * Whether the set-off words `tokens[from..to)`, holding the watched word
 * `tokens[t]`, read as a clause of their own: a relative word among the first
 * three, a subordinator first, "having" or "being", or a participle, each
 * before the watched word. A participle in "-ed" may also be a past tense, so
 * it counts only where the quotation goes on (at `resume`) with an auxiliary
 * verb, which it then cannot be the main verb before. A "not" that opens the
 * stretch is its own aside before a comment ("not surprisingly"), a participle
 * ("not yet tested in children") or the one word of a contrast ("small, not
 * large, and").
 */
function opensClause(tokens: readonly Token[], from: number, to: number, t: number, resume: number): boolean {
  const words: Array<{ key: string; at: number }> = [];
  for (let i = from; i < to && words.length < 4; i += 1) {
    const key = wordKey(tokens, i);
    if (key !== '') words.push({ key, at: i });
  }
  // "and although", "but which", "if not all".
  if (words.length > 1 && COORDINATORS.has(words[0]!.key)) words.shift();
  const [a, b] = words;
  if (!a) return false;
  if (words.slice(0, 3).some((w) => w.at <= t && (RELATIVES.has(w.key) || w.key === 'having' || w.key === 'being'))) return true;
  if (SUBORDINATORS.has(a.key) && !(b && ADVERBIAL_AFTER.has(b.key))) return true;
  if (a.key === 'if' && b?.key === 'not') return true;
  if (a.key === 'not' && a.at === t && b) {
    const said = b.key === 'yet' ? words[2]?.key ?? '' : b.key;
    if (COMMENT_ADVERBS.has(b.key) || (said.length >= 5 && /(?:ed|ing)$/.test(said) && !NOT_PARTICIPLES.has(said))) return true;
    if (words.length === 2 && COORDINATORS.has(tokens[resume]!.key)) return true;
  }
  // "unlikely as it seemed".
  const watchedFirst = REVERSERS.has(a.key) || NEGATIONS.has(a.key);
  if (watchedFirst && (b?.key === 'as' || b?.key === 'though')) return true;
  // "scarcely noticed at the time", "without waiting for the report".
  const verb = b && (watchedFirst || a.key.endsWith('ly')) ? b : a;
  if (verb.key.length < 5 || NOT_PARTICIPLES.has(verb.key)) return false;
  if (verb.key.endsWith('ing')) return true;
  return verb.key.endsWith('ed') && AUXILIARIES.has(tokens[resume]!.key);
}

type Form = 'aux' | 'ed' | 's' | 'ing' | 'det' | 'prep' | 'other';

/** What a word's ending, or a closed list, says it is. "other" may be a bare verb, a noun or an adjective. */
function formOf(key: string): Form {
  if (AUXILIARIES.has(key)) return 'aux';
  if (IRREGULAR_PAST.has(key)) return 'ed';
  if (DETERMINERS.has(key)) return 'det';
  if (PREPOSITIONS.has(key)) return 'prep';
  if (BARE_VERBS.has(key) || key.length < 4) return 'other';
  if (key.length > 4 && key.endsWith('ing') && !NOT_PARTICIPLES.has(key)) return 'ing';
  if (key.endsWith('ed') && !key.endsWith('eed')) return 'ed';
  return key.endsWith('s') && !/(?:ss|us|is)$/.test(key) ? 's' : 'other';
}

const isAdverb = (key: string): boolean => key.length >= 5 && key.endsWith('ly') && !VERBS_IN_LY.has(key);

/**
 * Whether the words the quotation goes on with, from `first` to the next
 * sentence end or semicolon, may be the rest of a list the watched word
 * `tokens[t]` governs: "which fail to create jobs, raise wages or reduce
 * poverty" may not be quoted from "raise". An "or" or "nor" there is such a
 * list's. An "and" is too, unless form says otherwise: an ordinary sentence
 * also goes on with "and". The signs, each needing the first quoted word not
 * to be a listed noun itself (followed at once by "and" or a comma):
 *
 *   - after a bare verb ("did not raise", "failed to cut"), a first quoted
 *     word that is a finite form ("proved", "relied") starts the main clause,
 *     and an "and" joins the list only before a word that may be a bare verb or
 *     a listed object;
 *   - after "not" or "rarely" with another word, a finite form unlike that
 *     word starts the main clause ("hardly representative, points"), and an
 *     "and" joins only words of the governed verb's form, or bare ones;
 *   - after a word that governs a noun ("no", "lack", "few"), any "and" may
 *     be the list's, unless the first quoted word is a past form before a
 *     preposition or a determiner ("pressed for the inquiry and won").
 *
 * Where no sign decides, the answer is yes.
 */
function listGoesOn(src: QuoteSource, t: number, first: number): boolean {
  const tokens = src.keyed.tokens;
  const key = (i: number): string => (i < tokens.length ? wordKey(tokens, i) : '');
  const gap = (i: number): string => src.text.slice(tokens[i - 1]!.end, tokens[i]!.start);
  // "not surprisingly" comments on the claim and governs nothing.
  if (COMMENT_ADVERBS.has(key(t + 1))) return false;
  let end = first + 1;
  while (end < tokens.length && end < first + LIST_REACH && !gap(end).includes(';') &&
    !sentenceEndBetween(src, tokens[end - 1]!.end, tokens[end]!.start)) end += 1;
  for (let i = first; i < end; i += 1) if (key(i) === 'or' || key(i) === 'nor') return true;
  // ", not large," alone is one half of a contrast, which the quotation goes on from.
  if (first === t + 2 && key(t) === 'not' && CLAUSE_MARK.test(gap(t))) return false;

  let h = first;
  while (h < end - 1 && (COORDINATORS.has(key(h)) || BEFORE_GOVERNED.has(key(h)) || isAdverb(key(h)) || key(h) === 'nevertheless')) h += 1;
  const head = formOf(key(h));
  if (head === 'aux') return false;

  let g = t + 1;
  while (g < first - 1 && (BEFORE_GOVERNED.has(key(g)) || isAdverb(key(g)))) g += 1;
  const governed = formOf(key(g));
  let to = t + 1;
  while (isAdverb(key(to))) to += 1;
  const negator = isNegation(tokens, t, src.text) || key(t) === 'never';
  const bare = (TAKES_TO.has(key(t)) && key(to) === 'to') ||
    (negator && key(t) !== 'never' && governed === 'other' && (key(t) === 'cannot' || BARE_AFTER.has(key(t - 1))));
  const adverbial = !bare && (negator || GOVERNING_ADVERBS.has(key(t)));

  const listed = h + 1 < end && (key(h + 1) === 'and' || gap(h + 1).includes(','));
  if (!listed && (head === 'ed' || head === 's')) {
    if (bare) return false;
    // "is not fast, complicated and brittle": a word in "-ed" there may be a listed adjective.
    const adjective = head === 'ed' && FORMS_OF_BE.has(key(t - 1));
    if (adverbial && governed !== head && !adjective) return false;
    if (!adverbial && head === 'ed' && (formOf(key(h + 1)) === 'det' || formOf(key(h + 1)) === 'prep')) return false;
  }
  const verbForm = governed === 'ed' || governed === 's' || governed === 'ing';
  // From `first`: the "and" that closes a list may itself be the first quoted word.
  for (let u = first; u < end - 1; u += 1) {
    if (key(u) !== 'and') continue;
    // An aside after "and" hides the word that would tell.
    if (gap(u + 1).includes(',')) return true;
    let v = u + 1;
    while (v < end - 1 && (BEFORE_GOVERNED.has(key(v)) || isAdverb(key(v)))) v += 1;
    if (SUBJECTS.has(key(v))) continue;
    const next = formOf(key(v));
    // After a bare verb, a second one, or one more of its objects ("and pensions").
    const joins = adverbial && verbForm ? next === governed : next === 'other' || (bare && next === 's');
    if (listed || (!bare && !adverbial) || joins) return true;
  }
  return false;
}

/**
 * Whether the negation or reversing word `tokens[t]`, left out between the
 * quoted words `prevLast` and `first`, went with a whole sentence or clause of
 * its own. A sentence left out whole (or a stretch between semicolons) is one.
 * Otherwise punctuation sets its stretch off from both quoted parts, and the
 * stretch is the last thing left out: where more stands between it and the
 * words the quotation goes on with, those are its predicate or complement
 * ("which do not, on their evidence, reduce poverty"). The stretch also says
 * more than the word itself, opens as a clause or a "not" aside
 * (`opensClause`), and does not end in what waits for the words after it: a
 * negation, an auxiliary, "being", "to" or an adverb such as "rarely". Nor may
 * the quotation go on with what may be the clause's own list (`listGoesOn`).
 * "which failed to replicate," is such a clause; "has failed," before "to",
 * "in few cases," and ", rarely," are not.
 */
function setOff(src: QuoteSource, prevLast: number, t: number, first: number): boolean {
  const tokens = src.keyed.tokens;
  const gapBefore = (i: number): string => src.text.slice(tokens[i - 1]!.end, tokens[i]!.start);
  const marked = (i: number): boolean => CLAUSE_MARK.test(gapBefore(i));
  const closed = (i: number): boolean => gapBefore(i).includes(';') || sentenceEndBetween(src, tokens[i - 1]!.end, tokens[i]!.start);
  const saysMore = (from: number, to: number): boolean => {
    for (let i = from; i < to; i += 1) {
      const key = wordKey(tokens, i);
      if (i !== t && key !== '' && !SAYS_NOTHING.has(key) && !isReverser(tokens, i, src.text)) return true;
    }
    return false;
  };
  let start = t;
  while (start > prevLast + 1 && !closed(start)) start -= 1;
  let stop = t + 1;
  while (stop < first && !closed(stop)) stop += 1;
  if (closed(start) && closed(stop) && saysMore(start, stop)) return true;

  let from = t;
  while (from > prevLast + 1 && !marked(from)) from -= 1;
  let to = t + 1;
  while (to < first && !marked(to)) to += 1;
  if (to !== first || !marked(from) || !marked(first)) return false;
  if (tokens[first - 1]!.key === 'to') return false;
  let end = first - 1;
  while (end > from && tokens[end]!.key === 'ever') end -= 1;
  const last = wordKey(tokens, end) || wordKey(tokens, end - 1);
  // The words before an aside that the quotation keeps: "which do not, on their evidence, reduce".
  if (GOVERNING_ADVERBS.has(last) || AUXILIARIES.has(last) || last === 'being' || NEGATIONS.has(last) || isNegation(tokens, end, src.text)) {
    return false;
  }
  if (!saysMore(from, first) || !opensClause(tokens, from, first, t, first)) return false;
  if (!closed(first) && listGoesOn(src, t, first)) return false;
  // "having failed, to reproduce": the "to" is the word's, and the quotation keeps what it governs.
  return !TAKES_TO.has(wordKey(tokens, t)) || closed(first) || tokens[first]!.key !== 'to' ||
    tokens.slice(t + 1, first).some((tok) => tok.key === 'to');
}

/**
 * Whether the quotation goes on with the "but" of a "not only ... but" that
 * the watched word `tokens[t]` stands before, and so governs both halves of:
 * "fail not only to converge, but also to generalise".
 */
function governsBoth(tokens: readonly Token[], t: number, first: number): boolean {
  if (tokens[first]!.key !== 'but') return false;
  for (let u = t + 1; u < first - 1; u += 1) if (isNotOnly(tokens, u)) return true;
  return false;
}

/**
 * The negations and reversing words an ellipsis between two pieces would take
 * out of a clause it quotes, as printed. "The vaccine, which was not tested in
 * children, proved safe" may lose its middle clause, but "was ... safe" for
 * "was not found to be safe" reverses the source. A "not only" left out with
 * its "but" negates nothing the quotation keeps: "The intervention ...
 * improved quality of life" for "The intervention not only reduced pain but
 * also improved quality of life".
 */
function elidedReversers(src: QuoteSource, prevLast: number, first: number, enough: number): string[] {
  const tokens = src.keyed.tokens;
  const out: string[] = [];
  for (let t = prevLast + 1; t < first && out.length < enough; t += 1) {
    if (!isReverser(tokens, t, src.text) || notOnlyBut(tokens, t, first)) continue;
    if (governsBoth(tokens, t, first) || !setOff(src, prevLast, t, first)) out.push(reverserText(tokens, t, src.text));
  }
  return out;
}

/**
 * Why an ellipsis between two pieces may not stand for the source words there,
 * or null. It takes out of a quoted clause exactly as many negations and
 * reversing words as the brackets beside it put back, and they and the words
 * it leaves out answer to each other as a bracket's do.
 */
function ellipsisRefused(src: QuoteSource, prevLast: number, first: number, held: Watched): string | null {
  // One more than the brackets put back settles it.
  const taken = elidedReversers(src, prevLast, first, held.reversers.length + 1);
  if (held.reversers.length === 0 && taken.length > 0) return `here the ellipsis would leave out "${taken[0]}", in a clause it quotes`;
  // Without a bracket that holds a watched word or another word, there is nothing more to compare.
  if (held.forms.length === 0) return null;
  const left = watched(src.keyed.tokens, prevLast + 1, first, src.text);
  const turned = turnedRound(held, left) ?? reweighted(held.reversers, taken);
  if (turned !== null) return turned;
  if (taken.length !== held.reversers.length) {
    return taken.length > held.reversers.length
      ? `here the ellipsis would leave out "${taken[held.reversers.length]}", in a clause it quotes`
      : `the bracket holds "${held.reversers[taken.length]}", which the words the ellipsis leaves out do not`;
  }
  const added = unmatched(held.phrases, left.phrases);
  if (added) return `the bracket holds "${added.shown}", which the words the ellipsis leaves out do not`;
  if (held.degrees.length > 0 && left.degrees.length === 0) {
    return `the bracket holds "${held.degrees[0]}", which the words the ellipsis leaves out do not`;
  }
  return null;
}

/**
 * The word a placement at source token `first` would cut from its prefix
 * ("significant" of "non-significant"), or null. The hyphen ends a source
 * word, so without this a quotation could start there and say the opposite. A
 * bracket before it that holds the prefix ("[Non]-significant") cuts nothing.
 */
function cutFromPrefix(src: QuoteSource, first: number, before: Watched | undefined): string | null {
  const prev = src.keyed.tokens[first - 1];
  const t = src.keyed.tokens[first]!;
  if (!prev || !(NEGATIONS.has(prev.key) || SPACED_PREFIXES.has(prev.key))) return null;
  if (before?.forms.some((f) => f.key === prev.key)) return null;
  const joint = src.text.slice(prev.end, t.start);
  if (!PREFIX_HYPHEN.test(joint) && !(SPACED_PREFIXES.has(prev.key) && SPACED_HYPHEN.test(joint))) return null;
  return shown(src.text, prev, t);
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
  /** The first refusal of an ellipsis, a bracket or a start for a watched word. */
  reversal?: string;
  /** The first spacing difference refused because it could change a word. */
  spacing?: SpacingChange;
}

/** Whether a plan matches, and what was refused on the way. */
function matchPlan(src: QuoteSource, plan: Plan): PlanMatch {
  const s = src.keyed;
  const n = s.tokens.length;
  let budget = MAX_CANDIDATES;
  let reversal: string | undefined;
  let spacing: SpacingChange | undefined;
  const refuse = (why: string): void => {
    reversal ??= why;
  };
  const noteSpacing = (c: SpacingChange): void => {
    spacing ??= c;
  };
  // Whether the match found, once found, took a word spacing difference.
  let matched = false;
  // `spaced`: a piece placed before `i` took a word spacing difference.
  const place = (i: number, prevLast: number, spaced: boolean): boolean => {
    if (i === plan.pieces.length) {
      if (plan.trail && !edgeFits(src, prevLast, 1, plan.trail, refuse)) return false;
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
        if (bracketFits(src, prevLast, b, gap.held, refuse) && marksFit(src, piece, 0, b - 1) && place(i + 1, b - 1, spaced)) return true;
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
      if (!gap && plan.lead && !edgeFits(src, first, -1, plan.lead, refuse)) continue;
      if (gap?.kind === 'bracket' && !bracketFits(src, prevLast, first, gap.held, refuse)) continue;
      const cut = cutFromPrefix(src, first, gap ? (gap.kind === 'bracket' ? gap.held : undefined) : plan.lead);
      if (cut !== null) {
        refuse(
          `the source reads "${cut}" where the quotation has only "${shown(src.text, s.tokens[first]!, s.tokens[first]!)}": ` +
          `type "${cut}" whole, or paraphrase`,
        );
        continue;
      }
      if (gap?.kind === 'ellipsis') {
        // A later placement lies further on, past the same sentence end.
        if (!gap.passage && sentenceEndBetween(src, s.tokens[prevLast]!.end, s.tokens[first]!.start)) break;
        const why = ellipsisRefused(src, prevLast, first, gap.held);
        if (why !== null) {
          refuse(why);
          continue;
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
    ...(reversal !== undefined ? { reversal } : {}),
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
  let reversal: string | undefined;
  let spacing: SpacingChange | undefined;
  for (const p of plans) {
    if (typeof p === 'string') continue;
    const r = matchPlan(src, p);
    if (r.found) {
      // "word for word" would claim more than a quotation with a gap was held to.
      const bridged = [p.ellipsis ? 'an elided passage' : '', p.bracket ? 'a bracketed insertion' : ''].filter(Boolean).join(' and ');
      const how = bridged === '' ? 'found word for word' : `found, with ${bridged}`;
      if (!r.spaced) return { found: true, reason: how };
      return {
        found: true,
        reason: src.runsTogether
          ? `${how}, word spacing aside (the source text runs its words together; matched letter for letter)`
          : `${how}, word spacing aside`,
      };
    }
    reversal ??= r.reversal;
    spacing ??= r.spacing;
  }
  const rules: string[] = [];
  if (plan.ellipsis) {
    rules.push(
      `an ellipsis may leave out at most ${MAX_ELIDED_CHARS} characters of one sentence, or ${MAX_ELIDED_PASSAGE_CHARS} ` +
      `across sentences between parts of ${PASSAGE_PART_WORDS} or more words, and a negation or a word such as ` +
      '"failed", "rarely" or "few" only with a whole sentence, or as part of a clause of its own that is set off, such as ' +
      '", which failed to replicate,", and not where the quotation goes on with what may be that clause\'s list',
    );
  }
  if (reversal !== undefined) rules.push(reversal);
  if (spacing) {
    rules.push(
      `the source reads "${spacing.source}" where the quotation has "${spacing.quote}": a difference in word spacing ` +
      'that could make another word is not taken as the same words',
    );
  }
  if (plan.bracket) {
    rules.push(
      `a bracket may stand for at most ${MAX_BRACKET_WORDS} source words, never a number, and may not add, drop or turn ` +
      'round a negation, a word such as "rarely" or "few", or "much" or "many"; at the start or end of a quotation, or by an ' +
      'ellipsis, it stands for the source words of its clause next to the quoted ones',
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
  // A bracket inside a word ("recommend[ed]") keeps its letters, so it is not in the plan.
  if (plan.ellipsis || LETTERED_BRACKET.test(quote)) {
    rules.push('to quote it, type the passage whole, without the ellipsis or the bracket, or paraphrase it');
  }
  return { found: false, reason: `not found word for word${rules.length > 0 ? ` (${rules.join('; ')})` : ''}` };
}
