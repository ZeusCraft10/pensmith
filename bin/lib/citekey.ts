// bin/lib/citekey.ts — the citekey a new work is given.
//
// Citekey format: <word><year>, where:
//   - word = what names the work to the person writing, in ASCII lowercase
//            [a-z]+ (particles' spaces and hyphens disappear), at most 20
//            letters:
//              1. the first author's family name ("van den Berg" → vandenberg);
//                 Latin letters with accents lose them, ø æ ß ł and the like
//                 are spelled out, and Greek and Cyrillic are transliterated;
//              2. for an organisation (a CSL `literal`, or a display name that
//                 reads as one), the first word of its name that is not "The"
//                 ("The Matplotlib Development Team" → matplotlib);
//              3. when the author's name has no letters to spell it with (a
//                 Chinese or Japanese name) or there is none, the first
//                 content word of the title, then the first word of three or
//                 more letters in the DOI's suffix (10.20651/jslis.62.1_1 →
//                 jslis), then 'anon';
//   - year = 4-digit integer year, or the literal 'noyear' when there is none.
//
// Collision handling lives in bin/lib/bibtex-write.ts (suffix 'a','b','c',...).
// This module is the pure generator: the same candidate gives the same key.
// Every key matches CITEKEY_RE, so its first character is always a letter.

import { firstAuthorSurname, isCorporateName } from './author-normalize.js';
import { UNDECOMPOSED_LETTERS } from './normalize.js';
import type { SourceCandidate } from './schemas/source-candidate.js';

/** The citekey pattern: every citekey emitted by this module matches it. */
export const CITEKEY_RE = /^[a-z][a-z0-9_-]*$/;

/** Letters a key word keeps at most. */
const MAX_WORD = 20;

// Latin letters NFKD does not decompose, spelled as English text spells them.
// The ones every comparison reads the same way (a dotless i) are in
// normalize.ts, which this reads too.
const LATIN: Readonly<Record<string, string>> = {
  'ø': 'o', 'æ': 'ae', 'œ': 'oe', 'ß': 'ss', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'þ': 'th', 'ħ': 'h', 'ŋ': 'ng',
};
// Greek (after its accents are gone), with the vowel pairs read as one sound.
const GREEK_PAIRS: ReadonlyArray<[string, string]> = [['ου', 'ou'], ['αυ', 'av'], ['ευ', 'ev'], ['γγ', 'ng'], ['γκ', 'gk']];
const GREEK: Readonly<Record<string, string>> = {
  'α': 'a', 'β': 'v', 'γ': 'g', 'δ': 'd', 'ε': 'e', 'ζ': 'z', 'η': 'i', 'θ': 'th', 'ι': 'i', 'κ': 'k', 'λ': 'l', 'μ': 'm',
  'ν': 'n', 'ξ': 'x', 'ο': 'o', 'π': 'p', 'ρ': 'r', 'σ': 's', 'ς': 's', 'τ': 't', 'υ': 'y', 'φ': 'f', 'χ': 'ch', 'ψ': 'ps', 'ω': 'o',
};
// Cyrillic (Russian, Ukrainian, Belarusian, Serbian, Macedonian letters).
const CYRILLIC: Readonly<Record<string, string>> = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'ґ': 'g', 'д': 'd', 'ђ': 'dj', 'е': 'e', 'ё': 'e', 'є': 'ye', 'ж': 'zh', 'з': 'z',
  'ѕ': 'dz', 'и': 'i', 'і': 'i', 'ї': 'yi', 'й': 'y', 'ј': 'j', 'к': 'k', 'л': 'l', 'љ': 'lj', 'м': 'm', 'н': 'n', 'њ': 'nj',
  'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'ћ': 'c', 'у': 'u', 'ў': 'u', 'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch',
  'џ': 'dz', 'ш': 'sh', 'щ': 'shch', 'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya',
};

/**
 * `s` lowercased, with Cyrillic letters spelled in Latin ones. This comes
 * before accents are dropped: й and ї are letters of their own, not и and і
 * with a mark.
 */
function cyrillicSpelled(s: string): string {
  let t = '';
  for (const ch of s.toLowerCase()) t += CYRILLIC[ch] ?? ch;
  return t;
}

/** `s` in ASCII lowercase letters only: accents dropped, other scripts spelled where they can be, the rest left out. */
function asciiLetters(s: string): string {
  let t = cyrillicSpelled(s).normalize('NFKD').replace(/\p{M}/gu, '');
  for (const [pair, spelled] of GREEK_PAIRS) t = t.split(pair).join(spelled);
  let out = '';
  for (const ch of t) out += UNDECOMPOSED_LETTERS[ch] ?? LATIN[ch] ?? GREEK[ch] ?? ch;
  return out.replace(/[^a-z]/g, '');
}

// Words a title or an organisation's name starts with that name nothing.
const NOT_A_KEY_WORD = new Set(['the', 'a', 'an', 'on', 'of', 'in', 'to', 'and', 'for', 'with', 'from', 'at', 'by', 'la', 'le', 'les', 'el', 'los', 'die', 'der', 'das']);

/** The first word of `text` that spells something in ASCII letters and is not a word like "The", or ''. */
function firstWord(text: string, minLetters = 1): string {
  for (const w of text.split(/[\s\-–—:;,./()[\]"'“”‘’]+/)) {
    const letters = asciiLetters(w);
    if (letters.length >= minLetters && !NOT_A_KEY_WORD.has(letters)) return letters;
  }
  return '';
}

/** The word that names the first author: a person's family name, or an organisation's first word. */
function authorWord(c: Partial<SourceCandidate>): string {
  const name = c.names?.[0] ?? c.editors?.[0];
  if (name?.literal) return firstWord(name.literal);
  // A registry can file an organisation as a family name with no given name.
  if (name?.family && !name.given && isCorporateName(name.family)) return firstWord(name.family);
  if (name?.family) return asciiLetters([name['non-dropping-particle'], name.family].filter(Boolean).join(' '));
  const shown = c.authors?.[0] ?? '';
  if (!shown.includes(',') && isCorporateName(shown)) return firstWord(shown);
  return asciiLetters(firstAuthorSurname(cyrillicSpelled(shown)));
}

/**
 * The citekey for candidate `c`: see the header. Pure: the same input always
 * gives the same key. Two works can get the same key; bibtex-write.ts and the
 * library suffix it.
 *
 * @example
 *   generateCitekey({ authors: ['Vaswani, A.'], year: 2017 })                  // 'vaswani2017'
 *   generateCitekey({ authors: ['van den Berg, R.'], year: 2020 })             // 'vandenberg2020'
 *   generateCitekey({ names: [{ literal: 'The Matplotlib Development Team' }],
 *                     authors: ['The Matplotlib Development Team'], year: 2026 }) // 'matplotlib2026'
 *   generateCitekey({ authors: [], year: 2024 })                               // 'anon2024'
 */
export function generateCitekey(c: Partial<SourceCandidate>): string {
  const doiSuffix = (c.doi ?? '').slice((c.doi ?? '').indexOf('/') + 1);
  const word = (authorWord(c) || firstWord(c.title ?? '', 2) || /[a-z]{3,}/.exec(doiSuffix.toLowerCase())?.[0] || 'anon').slice(0, MAX_WORD);
  const key = `${word}${c.year ?? 'noyear'}`;
  if (!CITEKEY_RE.test(key)) {
    throw new Error(`generateCitekey: produced invalid citekey "${key}". Input authors=${JSON.stringify(c.authors)}, year=${JSON.stringify(c.year)}`);
  }
  return key;
}

/**
 * Candidate `c` with its provisional citekey, generated from its own fields,
 * as the library generates it again from the whole candidate.
 */
export function withCitekey(c: Omit<SourceCandidate, 'citekey'>): SourceCandidate {
  return { ...c, citekey: generateCitekey(c) };
}
