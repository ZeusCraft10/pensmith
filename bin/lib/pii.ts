// bin/lib/pii.ts — PII redaction primitives (ARCH-17 / D-49).
//
// This module is the redaction chokepoint that W9 session-log calls before
// every disk write. No log line escapes without going through redactPii
// (string body) and redactKeys (context object).
//
// Per D-49 the implementation is HAND-ROLLED regex over a small set of
// classes; we do not pull in a regex/PII library. The regex source must
// remain reviewable in diff form — see the inline comment block above each
// pattern.
//
// Threat model coverage (see 01-08-PLAN.md threat_model section):
//   T-01-06 (PII to disk)       — mitigated via redactPii on every msg
//   T-01-07 (secrets in headers) — mitigated via redactKeys SENSITIVE set
//   T-01-08 (proto pollution)    — mitigated via Object.create(null) clone
//                                   container + isPlainObject proto guard
//   T-01-REDOS-01 (regex DoS)    — bounded character classes, NAME token
//                                   length cap \p{Lu}[\p{Ll}\p{M}]{1,20}, every repetition
//                                   of a group bounded, no unbounded nesting
//
// Pure module: NO I/O, NO fs, NO fetch, NO logging. The imports are a
// statically-bundled JSON data file (name-suppression.json) resolved at
// module load — this is NOT runtime I/O (no fs.readFile / fetch / Date.now /
// Math.random anywhere) — and andList, a pure sentence-list joiner. diffPii is
// the new pure, deterministic export added in Phase 9.
//
// Phase 9 additions (09-01 / ERGO-07):
//   - IP   (dotted-quad IPv4) and IBAN-like classes, added BEFORE NAME in the
//     scan order so they win overlap resolution against the looser NAME regex.
//   - NAME_SUPPRESSION dictionary (~500 curated capitalized non-name tokens)
//     drops academic/section/month NAME false positives WITHOUT any NLP
//     dependency (Presidio/NLP deferred to v2 per PII-V2-01).
//   - diffPii(): pure positional reviewable diff derived from classifyPii.
//
// Shapes outside the United States (D-49 deviation notes sit above each
// pattern that changed):
//   - PHONE   also international (+) and national (leading 0) numbers, cut
//             back to 10 to 15 digits when digits follow that are not theirs.
//   - ID      new kind: a number after student, ID, passport or NHS.
//   - NAME    Unicode letters, middle initials, apostrophes, inner capitals,
//             capitals only, and a title with one name.
//   - DATE    also a day, a month name and a year, in either order.
// PII_KIND_LABELS names every kind in words: the --pii-redact help, PRIVACY.md
// and docs/guide/configuration.md list exactly those, and say that anything else is stored and
// sent as written.

import nameSuppression from './name-suppression.json' with { type: 'json' };
import { andList } from './verify/verdict-rows.js';

export type PiiKind = 'EMAIL' | 'PHONE' | 'SSN' | 'ID' | 'NAME' | 'DATE' | 'IP' | 'IBAN';

/**
 * What each kind is, in the words the help and the documents use for it. This
 * is the whole list of what `--pii-redact` recognises: nothing else is.
 */
export const PII_KIND_LABELS: Readonly<Record<PiiKind, string>> = {
  EMAIL: 'email addresses',
  PHONE: 'phone numbers',
  SSN: 'US social security numbers',
  ID: 'labelled ID numbers',
  NAME: 'personal names',
  DATE: 'full dates',
  IP: 'IP addresses',
  IBAN: 'IBAN bank account numbers',
};

/** The kinds in words, as one list for a sentence: "email addresses, phone numbers and IBAN bank account numbers". */
export function describeRecognisedPii(): string {
  return andList(Object.values(PII_KIND_LABELS));
}

export interface PiiMatch {
  kind: PiiKind;
  span: [number, number];
  raw: string;
}

// ---------------------------------------------------------------------------
// Regex specifications (D-49 — VERBATIM from 01-08-PLAN.md <action>).
// Any change to these patterns is a spec deviation and requires a SUMMARY note.
// ---------------------------------------------------------------------------

// EMAIL — standard local-part + dotted domain. Intentionally not RFC-strict.
// "Good enough for redaction; false positives acceptable, false negatives
// are the failure mode." (D-49)
const RE_EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

// PHONE_US (kind: PHONE) — optional country code, optional parens around
// area code, optional separators (dash/dot/space). D-49 deviation: the country
// code does not follow a digit, so the last digit of one number (...0951) and
// the next number (020 7946 0959) are not read as "1 020 7946 095" and the
// first number is not left half-redacted.
const RE_PHONE = /(?:(?<!\d)\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}/g;

// PHONE_INTL (kind: PHONE) — D-49 deviation: numbers outside North America.
// A `+` and a country code, an exit prefix (00, or 011 as a group of its own)
// and a country code, or a national number with a leading 0 and an optional
// bracketed area code, in groups split by a space or a dash. A `.` is not a
// separator, so a DOI or a decimal is not read as a number, and the start may
// not follow a word character, a `.`, a `+` or a `-`, so the tail of an ISBN or
// a hash is not read as one either. After a `+` or an exit prefix a group may be
// one digit (+33 1 23 45 67 89, 0033 1 23 45 67 89, +31 6 12345678), and a
// bracketed 0 may follow the country code (+44 (0)20 7946 0958, 0044 (0)20 ...); a national
// number has at least two digits in a group, so an ISBN-10 such as
// 0-306-40615-2 is not one. Every group has a fixed upper length and a fixed
// count, and a separator is required before each group after the first, so
// there is one way to split a run. The number of digits is counted in
// fitPhone, where a miscount costs nothing: a match is cut where a second
// number starts, and has its last groups dropped while it has too many digits
// (a year, a range of years or a count that follows a number is not part of it).
// The scan goes on from the cut, so a second number written right after the
// first is found too.
const PHONE_INTL_BODY =
  String.raw`(?:` +
  String.raw`\+\d{9,15}` +
  String.raw`|\+\d{1,3}[ -]?(?:\(0\)[ -]?)?\d{1,9}(?:[ -]\d{1,9}){1,5}` +
  String.raw`|(?:00(?:[1-9]\d{0,2})?|011)(?:[ -](?:\(0\))?\d{1,9}){2,6}` +
  String.raw`|\(?0\d{1,4}\)?(?:[ -]\d{2,9}){1,4}` +
  String.raw`|0\d{9,14}` +
  String.raw`)(?!\d)`;
// A whole US-style number, one that no digit follows and that stands on one line: a
// line break or a tab is not a separator here, so the end of one line and the start of
// the next are not read as one number. The scan reads these too, so that a number
// next to one is told apart from it. As in RE_PHONE, one may follow a letter, a dot or
// a dash (tel.212-555-0100).
const PHONE_US_WHOLE = String.raw`(?:${RE_PHONE.source.replaceAll(String.raw`\s`, ' ')})(?!\d)`;
const RE_PHONE_SCAN = new RegExp(String.raw`(?:(?<![\w.+-])${PHONE_INTL_BODY}|(?<!\d)${PHONE_US_WHOLE})`, 'g');
// The two patterns read at a seam, where the second number follows a space or a
// dash of the first match: the lookbehind above would refuse it after a dash.
const RE_PHONE_INTL_AT = new RegExp(PHONE_INTL_BODY, 'y');
const RE_PHONE_US_AT = new RegExp(PHONE_US_WHOLE, 'y');
const PHONE_PATTERNS_AT = [RE_PHONE_INTL_AT, RE_PHONE_US_AT] as const;
// A number has 10 to 15 digits (the 15 not counting an exit prefix): one with a
// `+` (E.164) or after an exit prefix may have all 15. One with a leading 0 and
// groups is cut at 13: the longest are Austrian, so a number is not cut short,
// while a year after an 11-digit number is not swallowed (unless the groups before
// it make a US-style number with it: see numberRunningPast). A run of digits with no
// groups is not cut at all.
// A number written after an exit prefix may be as short as nine digits after it
// (a three-digit country code and six more); one with eight or fewer is the start
// of a longer number (0044 20 7946, then its last group), not a number.
const PHONE_DIGITS = { min: 10, max: 15, nationalGrouped: 13, shortAfterExit: 9 } as const;
// The exit prefix of a number written after it: 00, or 011 when it is a group of
// its own with a country code after it (011 44 20 7946 0958; 0113 496 0000 is a
// national number of Leeds). A country code does not start with 0, so 000 or 0000
// is not one: a group of zeros inside a number is not the start of another.
const PHONE_EXIT_PREFIX = /^\(?(?:00(?=[1-9]|[ -][1-9])|011(?=[ -][1-9]\d{0,2}[ -]))/;

const isDigit = (char: string | undefined): boolean => char !== undefined && char >= '0' && char <= '9';

function digitCount(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) if (isDigit(text[i])) count++;
  return count;
}

/**
 * The digits of a number that count toward its length: all of them, less those
 * of an exit prefix and the bracketed 0 that is dropped when the number is
 * dialled from abroad (+44 (0)20 7946 0958).
 */
function numberDigits(part: string): number {
  const exit = PHONE_EXIT_PREFIX.exec(part);
  return digitCount(part.replace(/\(0\)/g, '')) - (exit === null ? 0 : digitCount(exit[0]));
}

/** Whether a match holds a number: one of its prefixes has 10 to 15 digits (05 350 058 46081288 has none). */
function holdsNumber(match: string): boolean {
  if (digitCount(match) < PHONE_DIGITS.min) return false;
  let part: string | null = match;
  while (part !== null && numberDigits(part) > PHONE_DIGITS.max) part = dropLastGroup(part);
  return part !== null;
}

/** The match of one phone pattern that starts exactly at `at` and holds a number, or null. */
function matchAt(re: RegExp, text: string, at: number): RegExpExecArray | null {
  re.lastIndex = at;
  const found = re.exec(text);
  return found !== null && holdsNumber(found[0]) ? found : null;
}

/** The phone number that starts exactly at `at`, in either pattern, or null. */
function numberAt(text: string, at: number): RegExpExecArray | null {
  for (const re of PHONE_PATTERNS_AT) {
    const found = matchAt(re, text, at);
    if (found !== null) return found;
  }
  return null;
}

/** Whether a number is written from abroad: with a `+` or an exit prefix. */
const isFromAbroad = (part: string): boolean => part.startsWith('+') || PHONE_EXIT_PREFIX.test(part);
/** The digits a grouped number may have: see PHONE_DIGITS. */
const maxDigits = (part: string): number => (isFromAbroad(part) ? PHONE_DIGITS.max : PHONE_DIGITS.nationalGrouped);
/** Whether a number is a national one with a leading 0. */
const isNational = (part: string): boolean => /^\(?0/.test(part) && !isFromAbroad(part);

/**
 * Where a second number starts, inside a match that holds two or right after
 * it: the index `cut` of the space or dash before the earliest group that
 * begins a phone number of its own, and that number's match `next` (read from
 * the text, so it counts whether or not the match reaches its end), after a
 * first part of 10 digits or more. null when there is none. Cutting there loses
 * nothing: the second number is read from the cut. After an exit prefix a first
 * part of 10 digits may be most of one number (0044 20 7946, and 0958 is its
 * last group), so it counts only with 10 digits after the prefix, or with 9 when
 * the number after it has a + or an exit prefix of its own or is a US-style one
 * (its ten digits make 19, more than one number has). Nine digits that a
 * national number follows are cut only when no other seam comes within the length
 * of one number and the match ends there or is longer (00298 123456 020 7946 0958).
 */
function secondNumberAt(text: string, start: number, raw: string): { cut: number; next: RegExpExecArray } | null {
  let fallback: { cut: number; next: RegExpExecArray } | null = null;
  let digits = 0;
  for (let i = 0; i <= raw.length; i++) {
    const char = text[start + i];
    if (isDigit(char)) digits++;
    if ((char !== ' ' && char !== '-') || digits < PHONE_DIGITS.min) continue;
    const first = raw.slice(0, i);
    const whole = numberDigits(first);
    if (whole < PHONE_DIGITS.shortAfterExit) continue;
    const next = numberAt(text, start + i + 1);
    if (next === null || ownsFirstGroupOf(text, start, raw, first, next)) continue;
    if (fallback !== null && whole > PHONE_DIGITS.max) break;
    if (whole >= PHONE_DIGITS.min || !isNational(next[0])) return { cut: i, next };
    fallback = { cut: i, next };
  }
  return fallback !== null && (fallback.cut === raw.length || numberDigits(raw) > PHONE_DIGITS.max) ? fallback : null;
}

/**
 * Whether the first group of `next` is the last group of `first`, the number
 * before it: a number starts at its second group (0664 123 456, then 789 020
 * 7946, but 020 7946 0958 is the number; 0361 892 006, then 044 0049 13). In a
 * national `next` that must be a number from abroad. Only while the match `raw`
 * holds the group and `first` is short enough to be kept whole with it.
 */
function ownsFirstGroupOf(text: string, start: number, raw: string, first: string, next: RegExpExecArray): boolean {
  const head = /^\d{2,4}(?=[ -][0+])/.exec(next[0])?.[0];
  if (head === undefined || isFromAbroad(next[0])) return false;
  const headEnd = next.index + head.length;
  if (headEnd > start + raw.length || numberDigits(first) + head.length > maxDigits(first)) return false;
  const inner = matchAt(RE_PHONE_INTL_AT, text, headEnd + 1);
  return inner !== null && (isFromAbroad(inner[0]) || !isNational(next[0]));
}

/** The part of a match before its last group, or null when that leaves fewer than ten digits. */
function dropLastGroup(part: string): string | null {
  const cut = Math.max(part.lastIndexOf(' '), part.lastIndexOf('-'));
  return cut < 0 || digitCount(part.slice(0, cut)) < PHONE_DIGITS.min ? null : part.slice(0, cut);
}

/**
 * Whether a group inside a grouped national match begins a number of its own
 * that runs to the end of the match: a stray group written in front of a
 * number (ext 0412 020 7946 0958). Its last groups are then the number's, not
 * a year or a count that follows one.
 */
function endsWithWholeNumber(part: string): boolean {
  for (let i = 1; i < part.length; i++) {
    if (part[i] === '0' && (part[i - 1] === ' ' || part[i - 1] === '-') && digitCount(part.slice(i)) >= PHONE_DIGITS.min) return true;
  }
  return false;
}

/**
 * The part of a RE_PHONE_SCAN match that is a phone number: the match cut where
 * a second number starts (`next` is that number's match, null when there is
 * none), then with its last groups dropped (at a space or a dash) while it is
 * too long. The match holds a number (holdsNumber), so 10 to 15 digits are left. A
 * cut-off part is read again by numberSpans.
 */
function fitPhone(text: string, start: number, raw: string): { raw: string; next: RegExpExecArray | null } {
  const second = secondNumberAt(text, start, raw);
  let out = second === null ? raw : raw.slice(0, second.cut);
  const trim = (limit: number, stop: (part: string) => boolean): void => {
    while (numberDigits(out) > limit && !stop(out)) {
      const shorter = dropLastGroup(out);
      if (shorter === null) return;
      out = shorter;
    }
  };
  trim(PHONE_DIGITS.max, () => false);
  if (!isFromAbroad(out)) trim(PHONE_DIGITS.nationalGrouped, endsWithWholeNumber);
  return { raw: out, next: second === null ? null : second.next };
}

/** A number read from a match: where it starts and ends in the text, and the match of the number after it, if any. */
type Reading = { start: number; end: number; next: RegExpExecArray | null };

function readNumber(text: string, match: RegExpExecArray): Reading {
  const { raw, next } = fitPhone(text, match.index, match[0]);
  return { start: match.index, end: match.index + raw.length, next };
}

// A stray group in front of a number, or two short ones, has at most this many
// digits: 0412, 012 345 (and 020 7946, of 020 7946 0958, has more).
const PHONE_STRAY_DIGITS = 6;

// Six digits in a row, a space and a year: a US-style match that the last group of a
// number and the year after it make too (123456 2024, of 07911 123456 2024).
const PHONE_TAIL_AND_YEAR = /^\d{6} (?:19|20)\d{2}$/;
const PHONE_TAIL_AND_FOUR = /^\d{6}\D\d{4}$/;

/**
 * Whether a US-style match is the last group of one number and what comes after it:
 * a year, or the first four digits of the next number (057922.0120, of 3152057922.0120-448-922).
 */
function isTailAndNext(text: string, start: number, end: number): boolean {
  const match = text.slice(start, end);
  return PHONE_TAIL_AND_YEAR.test(match) || (PHONE_TAIL_AND_FOUR.test(match) && numberAt(text, end - 4) !== null);
}

/**
 * The number that starts at an inner group of the number just read (`part`) and
 * runs past its end, or null: 020 7946 0958 for 555 020 7946, and 0044 20
 * 7946 0958 for 100 200 0044 or 0412 0044 20 7946. Two readings that overlap
 * cannot both be right, and which one is cannot always be told (212 555 0100 2024
 * 2025), so the caller covers both. Every inner group counts, with these limits,
 * without which the years after a number would go with it:
 *   - inside a US-style number, a number with a leading 0, a + or an exit prefix;
 *   - inside a national number, one from abroad, or any after a stray group, a
 *     US-style one too, but not a tail and a year (07911 123456 2024);
 *   - inside a number with an exit prefix, any after a stray group (002 823, which
 *     only look like a prefix and a group, before 0664 224 008 573);
 *   - inside a number with a +, none.
 * `doubtful` says that `part` was not read from the start of the scan's match, so it
 * may itself start inside another number: then every group is as good as one after a
 * stray group (0428 555 0800, read from the last group of 828 477 0428, before 0800
 * 263 1632).
 * Of several, the one that runs furthest.
 */
function numberRunningPast(text: string, { start, end }: Reading, doubtful: boolean): Reading | null {
  const part = text.slice(start, end);
  const national = isNational(part);
  const usStyle = !national && !isFromAbroad(part);
  let furthest: Reading | null = null;
  const consider = (found: RegExpExecArray | null): void => {
    // Only a speed guard: a match that ends inside the number cannot run past it, so readNumber is not called for it.
    if (found === null || found.index + found[0].length <= (furthest?.end ?? end)) return;
    const reading = readNumber(text, found);
    if (reading.end > (furthest?.end ?? end)) furthest = reading;
  };
  for (const group of part.matchAll(/(?<=[-.\s])[\d(]/g)) {
    const at = start + group.index;
    const afterStray = digitCount(part.slice(0, group.index)) <= PHONE_STRAY_DIGITS;
    const anyNumber = doubtful || (afterStray && !part.startsWith('+'));
    const intl = matchAt(RE_PHONE_INTL_AT, text, at);
    if (usStyle || anyNumber || (national && intl !== null && isFromAbroad(intl[0]))) consider(intl);
    const us = anyNumber ? matchAt(RE_PHONE_US_AT, text, at) : null;
    if (us !== null && !isTailAndNext(text, at, at + us[0].length)) consider(us);
  }
  return furthest;
}

// SSN — word-boundary anchored canonical dashed form ONLY. Per D-49 the
// spaceless 9-digit form has too high a false-positive rate to redact.
const RE_SSN = /\b\d{3}-\d{2}-\d{4}\b/g;

// IP (kind: IP) — Phase 9. Dotted-quad IPv4 literal. Fixed-shape: exactly
// four 1-3 digit groups separated by dots. Intentionally not range-validated
// (e.g. 999.999.999.999 still matches) — "false positives acceptable, false
// negatives are the failure mode" (D-49). No nested quantifiers, so the
// T-01-REDOS-01 bounded-backtracking guarantee holds.
const RE_IP = /\b(?:\d{1,3}\.){3}\d{1,3}\b/g;

// IBAN-like (kind: IBAN) — Phase 9. Country code (2 letters) + 2 check digits
// + BBAN (4-30 alphanumerics). The {4,30} upper cap preserves the
// T-01-REDOS-01 bounded-quantifier guarantee (real IBANs are ≤34 chars; the
// 4-char floor avoids matching bare 2-letter+2-digit codes). Check-digit/MOD-97
// validation is NOT performed — this is a redaction heuristic, not a validator.
const RE_IBAN_LIKE = /\b[A-Z]{2}\d{2}[A-Z0-9]{4,30}\b/g;

// NAME — two or three capitalised words (a middle name, a hyphenated
// surname). D-49 deviation: the word is no longer ASCII-only, and the match
// also takes
//   - letters of any script with capitals, and combining marks (José García,
//     Zoë Müller; written as a letter and a mark, too);
//   - a middle initial (Jane Q. Smith), and an initial after a title (Dr. J.
//     Smith); an initial and one word on their own are not a name, because
//     "vitamin D. Deficiency" and "hepatitis B. Vaccination" read like one;
//   - an apostrophe before a capital (O'Brien, D'Angelo; not I'm or don't) and
//     a prefixed capital (McDonald, MacArthur, FitzGerald, DiCaprio), the only
//     inner capitals read, so JavaScript and DeepMind are left alone;
//   - two or three words in capitals (JANE SMITH), with a hyphen only inside a
//     word, so a pair such as MIS-CITED is not two words;
//   - a title (Prof., Dr, Mr, Mrs, Ms, Mx, Miss) with one to three words; after
//     a title the name-suppression dictionary does not apply (Mrs Field).
// \b is ASCII-only in JavaScript, even with the u flag, so the ends are
// lookarounds on \p{L}, \p{M} and \p{N}. Every repetition is bounded and each
// word is at most 21 letters, so the T-01-REDOS-01 guarantee holds.
const NAME_LOWER = String.raw`[\p{Ll}\p{M}]`;
// An optional prefix, tried in this order before none; the letters after it have the one length bound.
const NAME_WORD = String.raw`(?:\p{Lu}['’]|Mc|Mac|Fitz|De|Di|La|Le)?\p{Lu}${NAME_LOWER}{1,20}`;
const NAME_INITIAL = String.raw`\p{Lu}\.[ ]`;
const NAME_UNIT = String.raw`(?:${NAME_INITIAL}){0,2}${NAME_WORD}`;
const NAME_CAPS = String.raw`\p{Lu}{2,20}(?:-\p{Lu}{2,20})?`;
const NAME_TITLE = String.raw`(?:Prof|Dr|Mr|Mrs|Ms|Mx|Miss)\.?`;
const NAME_PATTERN =
  String.raw`(?<![\p{L}\p{M}\p{N}_])(?:` +
  String.raw`${NAME_TITLE}[ ]${NAME_UNIT}(?:[ -]${NAME_UNIT}){0,2}` +
  String.raw`|${NAME_WORD}(?:[ -]${NAME_UNIT}){1,2}` +
  String.raw`|${NAME_CAPS}(?:[ ]${NAME_CAPS}){1,2}` +
  String.raw`)(?![\p{L}\p{M}\p{N}_])`;
const NAME_TITLE_ONLY = new RegExp(String.raw`^${NAME_TITLE}$`, 'u');
const NAME_INITIAL_ONLY = /^\p{Lu}\.$/u;

// ID (kind: ID) — D-49 deviation: a number that follows the word student, ID,
// passport or NHS, and optionally number, no. or num. Only the number is
// matched (the label is read in a lookbehind), so the sentence stays readable
// for the model: "student number [REDACTED:ID]". The number is 6 to 12 letters
// and digits holding at least one digit (a word such as "performance" is not
// one), or two to four groups of 3 to 4 digits split by a space or a dash (an
// NHS number is written 943 476 5919), but not a run of groups that are all
// years (student 2023 2024, passport 2019-2020). A hash or an identifier longer
// than 12 characters is not an ID number. Labelled only: an unlabelled number
// is not recognised.
// The label is read in any case: `ID`, `Id` and `id` (a header line on a pasted
// assignment sheet reads `Id: 20231234`), `student`, `passport` and `NHS`, and
// `student` may be followed by `id` (student id 12345678). Written `Id` or `id`
// it is not a label after run, section, action or session: those are the
// engine's own identifiers (run id abc12345, action id a1b2c3d4e5f6), which the
// session log writes in prose and which are not a person's number. `ID` in
// capitals is always a label. JavaScript has no case-insensitive group, so a
// word is written as classes.
const anyCase = (word: string): string =>
  [...word].map((c) => (c.toLowerCase() === c.toUpperCase() ? c : `[${c.toUpperCase()}${c.toLowerCase()}]`)).join('');
const ID_ENGINE_NOUN = String.raw`(?:${['run', 'section', 'action', 'session'].map(anyCase).join('|')})`;
const ID_LABEL =
  String.raw`(?:${anyCase('student')}(?:[ ][Ii][Dd])?|ID|(?<!(?<![\p{L}\p{N}_])${ID_ENGINE_NOUN}[ ])[Ii]d|${anyCase('passport')}|${anyCase('nhs')})`;
const ID_WORD = String.raw`(?:[ ](?:${anyCase('number')}|${anyCase('no')}\.?|${anyCase('num')}\.?))?`;
// (Also the year of a written date, below.)
const YEAR = String.raw`(?:19|20)\d{2}`;
const ID_PATTERN =
  String.raw`(?<=(?<![\p{L}\p{N}_])${ID_LABEL}${ID_WORD}(?:[ ]?[:#][ ]?|[ ]))` +
  String.raw`(?:(?=[A-Za-z\d]{0,11}\d)[A-Za-z\d]{6,12}(?![A-Za-z\d])` +
  String.raw`|(?!${YEAR}(?:[ -]${YEAR}){1,3}(?![ -]?\d))\d{3,4}(?:[ -]\d{3,4}){1,3}(?!\d))`;

// NAME suppression dictionary (Phase 9 / ERGO-07). ~500 curated capitalized
// tokens that the loose two-cap-token NAME regex over-matches (months,
// weekdays, section headings, sentence-leading function words, common
// academic terms). Bundled JSON, NOT a runtime dependency — read once at
// module load via a static import, which keeps this module pure. A NAME
// candidate is suppressed ONLY when EVERY token in the match is a member of
// this set (RESEARCH Pitfall 6: a multi-token name whose last token is a real
// surname — "In Smith" — survives because "Smith" is not in the set).
const NAME_SUPPRESSION: ReadonlySet<string> = new Set<string>(nameSuppression);

// DATE — union of numeric sub-patterns (ISO, US, EU) and, D-49 deviation, a
// day, a month name and a four-digit year written out, in either order (12
// March 2004, 3rd of May 2025, March 12, 2004). A month and a year with no day
// is not a date of birth and is left alone.
const RE_DATE_ISO = /\b\d{4}-\d{2}-\d{2}\b/g;
const RE_DATE_US = /\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\/(?:19|20)\d{2}\b/g;
const RE_DATE_EU = /\b(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])\.(?:19|20)\d{2}\b/g;
const DATE_MONTH = 'January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec';
const DATE_DAY = String.raw`(?:0?[1-9]|[12]\d|3[01])(?:st|nd|rd|th)?`;
// A gap is one to three spaces, so every repetition is bounded.
const DATE_GAP = String.raw`[ ]{1,3}`;
const DATE_DAY_FIRST_PATTERN = String.raw`(?<!\w)${DATE_DAY}${DATE_GAP}(?:of${DATE_GAP})?(?:${DATE_MONTH})\.?,?${DATE_GAP}${YEAR}(?!\d)`;
const DATE_MONTH_FIRST_PATTERN = String.raw`(?<!\w)(?:${DATE_MONTH})\.?${DATE_GAP}${DATE_DAY},?${DATE_GAP}${YEAR}(?!\d)`;

// ---------------------------------------------------------------------------
// NAME suppression helper (Phase 9 / RESEARCH Pitfall 6). The loose NAME regex
// greedily matches 2-3 capitalized tokens, so it over-grabs sentence-leading
// function words ("Author Jane Smith", "Results Section"). This helper applies
// the curated NAME_SUPPRESSION dictionary in two stages and returns the
// trimmed match — or null if the whole thing should be dropped:
//
//   1. DROP entirely if EVERY word token is suppressed ("Results Section",
//      "January March"). An initial ("Q.") is not a word: it never decides, so
//      "Appendix B. Methods" is dropped too. A match that starts with a title
//      ("Prof.", "Dr", "Mrs") is never dropped: the title is the cue, and many
//      surnames are words on the list (Field, Page, West, Long, Case, Sun).
//   2. Otherwise strip leading suppressed tokens, but ONLY while the remainder
//      still forms a valid NAME (≥2 tokens — the NAME regex never matches a
//      single token). So "Author Jane Smith" → "Jane Smith", while "In Smith"
//      keeps both tokens because stripping "In" would leave a lone "Smith".
//
// A word in capitals is looked up as it is written in title case (JANE → Jane,
// RESULTS → Results), so a heading in capitals is dropped like one in title
// case. The dictionary is bundled data, as before.
//
// Returns { raw, startDelta } where startDelta is the offset to add to the
// original span start (0 when nothing was trimmed). Pure — no I/O, no mutable
// closure state.
// ---------------------------------------------------------------------------
function suppressionKey(token: string): string {
  const capitals = token.length > 1 && token === token.toUpperCase() && token !== token.toLowerCase();
  return capitals ? (token[0] as string) + token.slice(1).toLowerCase() : token;
}

type NameToken = { text: string; at: number };

function resolveSuppressedName(raw: string): { raw: string; startDelta: number } | null {
  // Tokens are split on a single space or hyphen; keep each one's offset so the
  // kept span is a slice of the original (the separators inside it stay exact).
  const tokens: NameToken[] = [...raw.matchAll(/[^ -]+/g)].map((m) => ({ text: m[0], at: m.index ?? 0 }));
  const first = tokens[0];
  if (first === undefined) return { raw, startDelta: 0 };

  // A title is the strongest sign of a name the pattern has, so after one the
  // words are a name whatever they are (Mrs Field, Dr. West, Prof. Page): D-49
  // reads "the title and its name" as one match and the dictionary does not
  // apply to it.
  if (tokens.length > 1 && NAME_TITLE_ONLY.test(first.text)) return { raw, startDelta: 0 };

  const isWord = (t: NameToken): boolean => !NAME_INITIAL_ONLY.test(t.text);
  const suppressed = (t: NameToken): boolean => NAME_SUPPRESSION.has(suppressionKey(t.text));

  // Stage 1: every word suppressed → drop.
  if (tokens.every((t) => !isWord(t) || suppressed(t))) return null;

  // Stage 2: strip leading suppressed words while ≥2 tokens remain valid (the
  // last two tokens are never stripped).
  let start = 0;
  for (const t of tokens.slice(0, -2)) {
    if (!isWord(t) || !suppressed(t)) break;
    start++;
  }

  const kept = tokens[start];
  if (start === 0 || kept === undefined) return { raw, startDelta: 0 };
  return { raw: raw.slice(kept.at), startDelta: kept.at };
}

/** A stretch of the text that holds phone numbers. `merged`: more than one reading covers it. */
type PhoneSpan = { start: number; end: number; merged: boolean };

/**
 * The spans of the numbers read one after the other from a match: each number cut
 * from its neighbour at the seam between them, where the scan's lookbehind would
 * refuse it after a dash. When another number starts inside the one just read and
 * runs past its end, both are covered, by one span (numberRunningPast), or by two
 * when the other starts after the end of the first reading.
 */
function numberSpans(text: string, match: RegExpExecArray): PhoneSpan[] {
  const spans: PhoneSpan[] = [];
  let reading: Reading | null = readNumber(text, match);
  let spanStart = reading.start;
  // Where the first reading of the span ends, or null while there is only one.
  let firstEnd: number | null = null;
  while (reading !== null) {
    const { end, next }: Reading = reading;
    // A number that starts right at the end of this one says that this one is right.
    const inner: Reading | null = next?.index === end + 1 ? null : numberRunningPast(text, reading, reading.start !== match.index);
    if (inner !== null && (firstEnd === null || inner.start <= firstEnd)) {
      firstEnd ??= end;
      // The number that follows the first reading still follows the two together.
      reading = inner.next === null && next !== null && next.index > inner.end ? { ...inner, next } : inner;
      continue;
    }
    spans.push({ start: spanStart, end: inner === null ? end : inner.start - 1, merged: firstEnd !== null });
    reading = inner ?? (next === null ? null : readNumber(text, next));
    spanStart = reading?.start ?? end;
    firstEnd = null;
  }
  return spans;
}

/** The first number that starts at an inner group of a match that holds none (0613 0044, then 20 7946 0958), or null. */
function numberInside(text: string, match: RegExpExecArray): RegExpExecArray | null {
  for (const group of match[0].matchAll(/(?<=[ -])[\d(]/g)) {
    const found = numberAt(text, match.index + group.index);
    if (found !== null) return found;
  }
  return null;
}

/**
 * The spans of the numbers written in groups: any run with a leading 0 or +, and any
 * whole US-style number. The scan goes on where the last number of a match ends. The
 * patterns are shared, which is safe because the scan is synchronous and sets each
 * one's lastIndex before it reads.
 */
function groupedPhoneSpans(text: string): PhoneSpan[] {
  const found: PhoneSpan[] = [];
  RE_PHONE_SCAN.lastIndex = 0;
  for (let m = RE_PHONE_SCAN.exec(text); m !== null; m = RE_PHONE_SCAN.exec(text)) {
    const first = holdsNumber(m[0]) ? m : numberInside(text, m);
    const spans = first === null ? [] : numberSpans(text, first);
    for (const span of spans) found.push(span);
    RE_PHONE_SCAN.lastIndex = spans.at(-1)?.end ?? m.index + m[0].length;
  }
  return found;
}

/** Every match of the US-style pattern, wherever it stands. */
function plainPhoneSpans(text: string): PhoneSpan[] {
  // Matched with a copy: matchAll would start at the shared pattern's lastIndex.
  return [...text.matchAll(new RegExp(RE_PHONE))].map((m) => ({ start: m.index, end: m.index + m[0].length, merged: false }));
}

/** The matches of the US-style pattern that a search from the end of each span finds before the next. */
function* phoneSpansBetween(text: string, spans: readonly PhoneSpan[]): Generator<PhoneSpan> {
  // The next match is kept from one gap to the next: a search that finds nothing near
  // reads on to the end of the text, and is made once.
  let match: RegExpExecArray | null | undefined;
  for (let i = -1; i < spans.length; i++) {
    let from = spans[i]?.end ?? 0;
    const to = spans[i + 1]?.start ?? text.length;
    while (from < to) {
      if (match === undefined || (match !== null && match.index < from)) {
        RE_PHONE.lastIndex = from;
        match = RE_PHONE.exec(text);
      }
      if (match === null || match.index >= to) break;
      from = match.index + match[0].length;
      yield { start: match.index, end: from, merged: false };
    }
  }
}

/** The spans of the numbers that a dash or a dot joins to the end of a span, where the scan does not start one. */
function* spansJoined(text: string, spans: readonly PhoneSpan[]): Generator<PhoneSpan> {
  for (const [i, span] of spans.entries()) {
    let { end } = span;
    while ((text[end] === '-' || text[end] === '.') && spans[i + 1]?.start !== end + 1) {
      const found = numberAt(text, end + 1);
      if (found === null) break;
      for (const joined of numberSpans(text, found)) {
        yield joined;
        end = joined.end;
      }
    }
  }
}

/**
 * The union of the spans and more spans, both in order (the matches of the US-style
 * pattern, the numbers a dash or a dot joins to a span, the matches between spans): a
 * span in `more` that overlaps a span lends it the digits that no span covers, so none
 * that a pattern matched comes back into the text, and the rest of a run of digits
 * that it starts or ends in. Two readings are left out, because what they add is not
 * part of a number:
 *   - six digits at the end of a number and the year or the number after it (isTailAndNext);
 *   - three digits on the line before a number with a leading 0 or +, when that number
 *     is the longer match (Room 101, a line break and 020 7946 0958), unless a number starts right after the US-style match, which is then right.
 * The spans are extended in place, so the matches are all read first.
 */
function withSpans(text: string, spans: PhoneSpan[], more: Iterable<PhoneSpan>): PhoneSpan[] {
  const apart: PhoneSpan[] = [];
  let i = 0;
  for (const match of [...more]) {
    while ((spans[i]?.end ?? Infinity) <= match.start) i++;
    const first = spans[i];
    if (first === undefined || first.start >= match.end) {
      apart.push(match);
      continue;
    }
    if (match.start < first.start) {
      const before = text.slice(match.start, first.start);
      const isCount =
        /^\d{3}[\r\n]+$/.test(before) &&
        /^\(?[0+]/.test(text.slice(first.start, first.start + 2)) &&
        match.end - match.start < first.end - first.start &&
        numberAt(text, match.end + 1) === null;
      if (!isCount) {
        first.start = match.start;
        while (isDigit(text[first.start - 1]) && first.start > (spans[i - 1]?.end ?? 0)) first.start--;
      }
    }
    let last = first;
    for (let k = i + 1; (spans[k]?.start ?? Infinity) < match.end; k++) {
      const next = spans[k] as PhoneSpan;
      last.end += text.slice(last.end, next.start).replace(/\D+$/, '').length;
      last = next;
    }
    if (match.end > last.end && (last.merged || !isTailAndNext(text, match.start, match.end))) {
      last.end = match.end;
      while (isDigit(text[last.end])) last.end++;
    }
  }
  return apart.length === 0 ? spans : [...spans, ...apart].sort((a, b) => a.start - b.start);
}

/** Every phone number of a text, in order and without overlaps. */
function phoneMatches(text: string): PiiMatch[] {
  let spans = withSpans(text, groupedPhoneSpans(text), plainPhoneSpans(text));
  spans = withSpans(text, spans, spansJoined(text, spans));
  return withSpans(text, spans, phoneSpansBetween(text, spans)).map(({ start, end }) => ({
    kind: 'PHONE',
    span: [start, end],
    raw: text.slice(start, end),
  }));
}

// ---------------------------------------------------------------------------
// The patterns, in the order classifyPii scans them. A scan reads the text and
// returns the candidates of one kind. Order matters only for the rare
// exact-tie overlap case where we keep "earlier-starting"; after sort, ties
// are decided by insertion order.
// ---------------------------------------------------------------------------

type Scan = (text: string) => PiiMatch[];

/**
 * A scan that makes a candidate of `kind` of every match of `re`, as it is or,
 * with `refine`, as that trims it (null drops it; `startDelta` moves the start).
 * NAME suppression (Phase 9) is such a refinement: it drops or trims NAME
 * candidates against the curated non-name dictionary, and only NAME is
 * filtered — IP/IBAN/EMAIL/PHONE/SSN/DATE are never suppressed.
 */
function byPattern(kind: PiiKind, re: RegExp, refine?: (raw: string) => { raw: string; startDelta: number } | null): Scan {
  return (text) => {
    const found: PiiMatch[] = [];
    // matchAll with /g returns iterator of RegExpMatchArray; m.index is set.
    for (const m of text.matchAll(re)) {
      let start = m.index ?? -1;
      if (start < 0) continue;
      let raw = m[0];
      if (refine !== undefined) {
        const resolved = refine(raw);
        if (resolved === null) continue;
        raw = resolved.raw;
        start += resolved.startDelta;
      }
      found.push({ kind, span: [start, start + raw.length], raw });
    }
    return found;
  };
}

// The table is built when the first text is scanned, not when the module loads:
// the patterns with Unicode property classes cost milliseconds to build, and
// every command that imports the module would pay for them, whether it
// redacts anything or not.
let scans: readonly Scan[] | undefined;

function patterns(): readonly Scan[] {
  return (scans ??= [
    byPattern('EMAIL', RE_EMAIL),
    // A labelled number is an ID even when its digits would also read as a phone
    // number (an NHS number is written like one), so ID is scanned first.
    byPattern('ID', new RegExp(ID_PATTERN, 'gu')),
    phoneMatches,
    byPattern('SSN', RE_SSN),
    // IP + IBAN + the written dates inserted BEFORE NAME so they win the
    // exact-tie overlap pass against the looser NAME regex (earlier insertion =
    // higher priority).
    byPattern('IP', RE_IP),
    byPattern('IBAN', RE_IBAN_LIKE),
    byPattern('DATE', new RegExp(DATE_DAY_FIRST_PATTERN, 'gi')),
    byPattern('DATE', new RegExp(DATE_MONTH_FIRST_PATTERN, 'gi')),
    byPattern('NAME', new RegExp(NAME_PATTERN, 'gu'), resolveSuppressedName),
    byPattern('DATE', RE_DATE_ISO),
    byPattern('DATE', RE_DATE_US),
    byPattern('DATE', RE_DATE_EU),
  ]);
}

// ---------------------------------------------------------------------------
// classifyPii — returns spans in source order, no overlaps.
// Overlap rule: candidates that overlap become one span that covers them all, so
// nothing a pattern matched stays in the text. Its kind is that of the longer; on
// a tie, of the one that starts earlier. A NAME is loose (Born March, of Born March
// 12, 2004), so a longer candidate of another kind replaces it instead.
// ---------------------------------------------------------------------------

export function classifyPii(text: string): PiiMatch[] {
  if (typeof text !== 'string' || text.length === 0) return [];

  const candidates = patterns().flatMap((scan) => scan(text));

  // Sort by start ascending; on tie, longer first. The sort is stable, so an exact
  // tie keeps the order of the patterns.
  candidates.sort((a, b) => {
    if (a.span[0] !== b.span[0]) return a.span[0] - b.span[0];
    return b.raw.length - a.raw.length;
  });

  const accepted: PiiMatch[] = [];
  // Whether the last accepted span already covers more than one candidate.
  let lastIsUnion = false;
  for (const cand of candidates) {
    const last = accepted.at(-1);
    if (last === undefined || cand.span[0] >= last.span[1]) {
      accepted.push(cand);
      lastIsUnion = false;
      continue;
    }
    const longer = cand.raw.length > last.raw.length ? cand : last;
    // A NAME that is already a union holds more than a name, so a longer candidate joins it instead of replacing it.
    if (longer.kind !== 'NAME' && (cand.kind === 'NAME' || (last.kind === 'NAME' && !lastIsUnion))) {
      accepted[accepted.length - 1] = longer;
      continue;
    }
    const start = last.span[0];
    const end = Math.max(last.span[1], cand.span[1]);
    accepted[accepted.length - 1] = { kind: longer.kind, span: [start, end], raw: text.slice(start, end) };
    lastIsUnion = true;
  }

  return accepted;
}

// ---------------------------------------------------------------------------
// redactPii — splice spans right-to-left so offsets remain valid.
// ---------------------------------------------------------------------------

export function redactPii(text: string): string {
  if (typeof text !== 'string' || text.length === 0) return text;
  const spans = classifyPii(text);
  if (spans.length === 0) return text;

  let out = text;
  // Walk REVERSE — splicing the rightmost span first keeps every leftward
  // span's [start,end] indices valid relative to `out`.
  for (let i = spans.length - 1; i >= 0; i--) {
    const s = spans[i];
    if (!s) continue;
    const tag = `[REDACTED:${s.kind}]`;
    out = out.slice(0, s.span[0]) + tag + out.slice(s.span[1]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// diffPii — pure, deterministic, reviewable diff (Phase 9 / ERGO-07, SC-3).
//
// Derives one PiiDiff per classified span from classifyPii(original) — which is
// already deterministic and overlap-resolved — and tags each with the SAME
// `[REDACTED:${kind}]` literal redactPii would splice in. The optional
// `redacted` arg is accepted only for API symmetry with redactPii callers; the
// diff is computed from `original` alone. We deliberately do NOT diff the two
// strings character-by-character: under tied spans that would be ambiguous and
// thus non-deterministic. Spans inherit classifyPii's start-ascending order.
//
// Idempotence: feeding already-redacted text yields an empty diff, because the
// `[REDACTED:KIND]` tags contain no classifiable PII (the redaction tag is not
// itself an EMAIL/PHONE/SSN/NAME/DATE/IP/IBAN). Pure — purely positional math,
// no Date.now / Math.random / randomUUID / I/O.
// ---------------------------------------------------------------------------

export interface PiiDiff {
  span: [number, number];
  kind: PiiKind;
  raw: string;
  tag: string;
}

export function diffPii(original: string, _redacted?: string): PiiDiff[] {
  void _redacted; // accepted for API symmetry; diff is derived from `original`.
  return classifyPii(original).map((m) => ({
    span: m.span,
    kind: m.kind,
    raw: m.raw,
    tag: `[REDACTED:${m.kind}]`,
  }));
}

// ---------------------------------------------------------------------------
// redactKeys — recursive deep-clone with sensitive-key value replacement.
// ---------------------------------------------------------------------------

// 15 keys, lowercase, exact-token match (case-insensitive via toLowerCase
// on the property name). Any change is a spec deviation — see SUMMARY.
const SENSITIVE: ReadonlySet<string> = new Set([
  'authorization',
  'x-api-key',
  'api_key',
  'apikey',
  'token',
  'access_token',
  'refresh_token',
  'secret',
  'client_secret',
  'cookie',
  'set-cookie',
  'password',
  'passwd',
  'ssn',
  'ssn_last4',
]);

// Plain-object guard: refuses class instances, Map, Set, Date, Buffer,
// Error, etc. Their prototype is not Object.prototype (or null for
// Object.create(null)) — we treat them as opaque scalars.
function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

// Pure deep-clone that uses Object.create(null) containers for plain
// objects. This means __proto__ keys (when planted as own properties via
// JSON.parse) become inert data on a null-prototype object — they never
// reach Object.prototype.
function deepClone(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(deepClone);
  if (isPlainObject(v)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(v)) {
      out[k] = deepClone(v[k]);
    }
    return out;
  }
  // Scalars and opaque objects (class instances, Map, Set, Date, Buffer,
  // Error...) returned by reference. They are NOT traversed and NOT
  // mutated; any sensitive-key path that points at one will be replaced
  // wholesale with '[REDACTED]' in the walk pass below.
  return v;
}

// Walk the cloned tree and replace sensitive-key values. Mutates the clone
// in place (which is safe — caller never sees the clone container).
function walkAndRedact(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) walkAndRedact(item);
    return;
  }
  if (!isPlainObject(node)) return;

  for (const key of Object.keys(node)) {
    const lower = key.toLowerCase();
    const val = node[key];
    if (SENSITIVE.has(lower)) {
      // Replace value. Per spec:
      //   - string with classifiable PII → keep redactPii(value)
      //   - string without PII          → literal '[REDACTED]'
      //   - non-string (anything else)   → literal '[REDACTED]'
      // Either branch erases the original raw secret.
      if (typeof val === 'string') {
        const redacted = redactPii(val);
        node[key] = redacted !== val ? redacted : '[REDACTED]';
      } else {
        node[key] = '[REDACTED]';
      }
      // Do NOT recurse into a redacted subtree.
      continue;
    }
    // Non-sensitive key — recurse into structures, leave scalars alone.
    if (Array.isArray(val) || isPlainObject(val)) {
      walkAndRedact(val);
    }
  }
}

export function redactKeys<T>(obj: T): T {
  // Clone first so the input object is never mutated. The clone uses
  // null-prototype containers for proto-pollution defense.
  const cloned = deepClone(obj);
  walkAndRedact(cloned);
  return cloned as T;
}

// ---------------------------------------------------------------------------
// deepRedactPii — recursive string-leaf redactor (HARD-03 / T-15-03).
//
// Complements redactKeys: redactKeys replaces VALUES under SENSITIVE key names
// at any depth, but does NOT apply redactPii to non-sensitive nested string
// leaves. deepRedactPii fills that gap by walking every node in the structure
// and applying redactPii to every string leaf.
//
// Structural rules (mirror walkAndRedact / deepClone patterns above):
//   - string  → redactPii(node)               (apply PII redaction)
//   - Array   → node.map(deepRedactPii)        (recurse into every element)
//   - plain object → recurse into a fresh Object.create(null) container so
//                    __proto__ keys stay inert (T-15-03c proto-pollution guard)
//   - anything else (number, boolean, null, class instance, Map, Set, …) →
//               returned unchanged; isPlainObject rejects opaque objects so
//               their internals are never traversed (matches deepClone sentinel)
//
// Output: always a NEW structure — the input is never mutated (same invariant
// as deepClone). Circular plain objects are not expected in log payloads;
// isPlainObject rejects class instances/Maps/Sets so the blast radius is
// bounded without needing a WeakSet visited-guard (Pitfall 4 in PLAN.md).
//
// Called by session-log.ts buildRecord AFTER redactKeys so the two stages
// compose without overlap: redactKeys (sensitive keys at depth) then
// deepRedactPii (PII in remaining non-sensitive string leaves).
// ---------------------------------------------------------------------------

export function deepRedactPii(node: unknown, _seen = new WeakSet()): unknown {
  if (typeof node === 'string') return redactPii(node);
  if (Array.isArray(node)) {
    // IN-01: guard against circular arrays to prevent stack overflow.
    if (_seen.has(node)) return '[CIRCULAR]';
    _seen.add(node);
    return node.map((el) => deepRedactPii(el, _seen));
  }
  if (isPlainObject(node)) {
    // IN-01: guard against circular plain objects to prevent stack overflow.
    if (_seen.has(node)) return '[CIRCULAR]';
    _seen.add(node);
    const out: Record<string, unknown> = Object.create(null);
    for (const k of Object.keys(node)) {
      const lower = k.toLowerCase();
      if (SENSITIVE.has(lower)) {
        // Sensitive key: replace value wholesale (mirrors walkAndRedact logic).
        // If the value is a string with classifiable PII, keep the redactPii
        // form; otherwise use the literal sentinel. Either branch erases the raw
        // secret — matching the walkAndRedact contract exactly.
        const val = node[k];
        if (typeof val === 'string') {
          const redacted = redactPii(val);
          out[k] = redacted !== val ? redacted : '[REDACTED]';
        } else {
          out[k] = '[REDACTED]';
        }
        // Do NOT recurse into a redacted subtree (mirrors walkAndRedact).
      } else {
        out[k] = deepRedactPii(node[k], _seen);
      }
    }
    return out;
  }
  // Non-string scalars (number, boolean, null, undefined) and opaque objects
  // (class instances, Map, Set, Date, Buffer, Error, …) — returned as-is.
  return node;
}
