// bin/lib/doi.ts — DOI/arXiv/PMID/PMCID normalization chokepoint.
//
// This is the SOLE file in the repo allowed to use the regex /^10\./
// (eslint.config.js forbids it everywhere else). Every other module that
// compares citations must call into this file — never re-implement the
// prefix/punctuation handling locally, or two spellings of one DOI could be
// read as two works.
//
// What each function does:
//
//   normalizeDoi(input)  ──→  string | null
//     1. trim whitespace
//     2. strip prefix (one of 6 forms, case-insensitive on prefix only):
//          'doi:', 'DOI:',
//          'https://doi.org/',  'http://doi.org/',
//          'https://dx.doi.org/', 'http://dx.doi.org/'
//     3. strip trailing sentence punctuation [. , ; : " '] and any closing
//        bracket [) ] } >] the DOI did not open: ASCE and SICI DOIs end in a
//        bracket of their own ("...109:6(1460)")
//     4. lowercase ASCII [A-Z] in BOTH halves; preserve non-ASCII bytes
//        verbatim (so '10.1234/résumé' round-trips identically)
//     5. validate against /^10\.\d{4,9}\/\S+$/, with no "." or ".." path
//        segment (a URL parser would resolve it to another DOI)
//        → return canonical OR null
//
//   doiFromLink(url)  ──→  string
//     - the DOI a doi.org / dx.doi.org link names (one of the URL forms in
//       DOI_PREFIXES), percent-decoded, query and fragment cut; '' otherwise
//
//   arxivFromLink(url)  ──→  string
//     - the arXiv ID an arxiv.org/abs or /pdf link names, as written (version
//       kept, `.pdf` cut); '' otherwise
//
//   doisIn(text) / arxivIdsIn(text)  ──→  string[]
//     - the DOIs / bare arXiv IDs printed in free text, in order, each once
//
//   gluedDoiCuts(doi)  ──→  string[]
//     - the shorter DOIs a printed one may be, when a text extraction ran a
//       link, a date or a word into it; at most two, leftmost first
//
//   normalizeArxiv(input)  ──→  string | null
//     - strip 'arxiv:' prefix (case-insensitive)
//     - new format: YYMM.NNNNN[vV]    → canonical 'arxiv:NNNN.NNNNN[vN]'
//     - old format: <archive>[.<class>]/YYMMNNN[vV] → canonical
//        '<archive>/YYMMNNN[vN]': a subject class written after the archive
//        (math.DG/0211159) is not part of the ID, and arXiv's API does not
//        take it
//
//   normalizePmid(input)   ──→  string | null
//     - accept digits-only OR 'PMID:digits' / 'PMID: digits' (case-insensitive prefix)
//     - canonical: bare digits (max 9, the PubMed limit)
//
//   normalizePmcid(input)  ──→  string | null
//     - accept 'PMC<digits>' (case-insensitive prefix)
//     - canonical: 'PMC<digits>' (PMC uppercase)
//
// Catastrophic backtracking: the input comes from drafts, bibliographies and
// PDFs, which anyone can write.
//   All regexes are LINEAR — no nested quantifiers, no `(.*)*` patterns.
//   The fast-check property test in tests/doi.property.test.ts runs 1000
//   iterations of garbage / valid / trailing-punct corpora and serves as
//   a fuzz harness against pathological input.

import { holdsNonText } from './printable.js';

// The 6 prefix forms (step 1 above). Order matters — we match longest-first
// so that 'https://dx.doi.org/' is tried before 'doi:' (which would also
// match the substring 'oi:' inside the URL form, but only at index 0).
const DOI_PREFIXES: readonly string[] = [
  'https://dx.doi.org/',
  'http://dx.doi.org/',
  'https://doi.org/',
  'http://doi.org/',
  'doi:',
  'DOI:',
];

// Sentence punctuation that may follow a DOI in text; never its last character.
const TRAILING_PUNCT = '.,;:"\'';
// Closing brackets, each with the one that opens it. A DOI may end in one it
// opened ("10.1061/(ASCE)0733-9399(1983)109:6(1460)"), so only a closer with
// no opener left in the DOI is the sentence's.
const CLOSERS: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{', '>': '<' };
const BRACKETS: ReadonlySet<string> = new Set([...Object.keys(CLOSERS), ...Object.values(CLOSERS)]);

/**
 * `s` without trailing sentence punctuation, any character of `alsoTrim`, and
 * closing brackets it did not open. The brackets are counted only once one
 * ends `s`, and only once, so a long run of them is linear. The citation
 * grammar trims an identifier typed in a draft with this too.
 */
export function trimIdentifierTail(s: string, alsoTrim = ''): string {
  const drop = TRAILING_PUNCT + alsoTrim;
  let counts: Map<string, number> | undefined;
  let end = s.length;
  while (end > 0) {
    const last = s[end - 1]!;
    if (drop.includes(last)) {
      end--;
      continue;
    }
    const opener = CLOSERS[last];
    if (opener === undefined) break;
    counts ??= bracketCounts(s, end);
    if ((counts.get(opener) ?? 0) >= (counts.get(last) ?? 0)) break;
    counts.set(last, counts.get(last)! - 1);
    end--;
  }
  return s.slice(0, end);
}

/** How many of each bracket `s` holds before `end`. */
function bracketCounts(s: string, end: number): Map<string, number> {
  const counts = new Map<string, number>();
  for (let i = 0; i < end; i++) {
    const ch = s[i]!;
    if (BRACKETS.has(ch)) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  return counts;
}

// The DOI chokepoint regex. This is the ONE file allowed to write
// the literal `/^10\./` pattern; eslint.config.js exempts it.
const DOI_VALID = /^10\.\d{4,9}\/\S+$/;
// A "." or ".." path segment. doi.org is asked for a DOI as a URL path, and a
// URL parser resolves such segments: 10.9999/fake/../../10.1038/nature14539
// reached 10.1038/nature14539, so a DOI no resolver holds verified OK.
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/;

/**
 * Lowercase only ASCII [A-Z]; preserve every other code point verbatim.
 * String#toLowerCase() would also touch latin-1 supplement and other
 * locale-affected ranges, and a DOI's non-ASCII bytes must stay as written.
 */
function lowerAsciiOnly(s: string): string {
  return s.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Normalize a DOI string to its canonical lowercase ASCII form.
 *
 * Returns null if the input is empty, garbage, holds a control or format
 * character inside it, or fails the /^10\.\d{4,9}\/\S+$/ validation after
 * normalization.
 *
 * The input is trimmed first, and String#trim also drops U+FEFF (a format
 * character) and U+00A0, so one at either end of the input is dropped: the DOI
 * is the clean one, and is asked of the registries as such. The same
 * character inside the DOI refuses it.
 *
 * Idempotent: for any input x where
 * `normalizeDoi(x) !== null`, `normalizeDoi(normalizeDoi(x)) === normalizeDoi(x)`.
 * Verified by tests/doi.property.test.ts over 1000 fast-check iterations.
 */
export function normalizeDoi(input: string): string | null {
  if (typeof input !== 'string') return null;
  let s = input.trim();
  if (!s) return null;

  // Step 1: strip prefix (longest match wins). Case-insensitive on the
  // prefix only — the body's case is handled by step 4.
  const lower = s.toLowerCase();
  for (const p of DOI_PREFIXES) {
    if (lower.startsWith(p.toLowerCase())) {
      s = s.slice(p.length);
      break;
    }
  }

  // Step 2: strip trailing punctuation and unbalanced closing brackets.
  s = trimIdentifierTail(s);
  if (!s) return null;

  // Step 3: split on first '/' to isolate registrant code from suffix.
  const idx = s.indexOf('/');
  if (idx < 0) return null;
  const prefix = s.slice(0, idx);
  const suffix = s.slice(idx + 1);
  if (!suffix) return null;

  // Step 4: lowercase ASCII alpha in BOTH halves; non-ASCII preserved.
  const canonical = `${lowerAsciiOnly(prefix)}/${lowerAsciiOnly(suffix)}`;

  // Step 5: validate against the chokepoint regex. A control or format
  // character (an escape, a direction override, a zero-width or tag character)
  // is no part of any DOI: `\S` accepts it, and a DOI that holds one is
  // printed, stored and asked of the registries as typed.
  return DOI_VALID.test(canonical) && !DOT_SEGMENT.test(suffix) && !holdsNonText(canonical) ? canonical : null;
}

/**
 * Type-guard form of normalizeDoi — true iff normalizeDoi(s) !== null.
 */
export function isDoi(s: string): boolean {
  return normalizeDoi(s) !== null;
}

/**
 * The DOI a doi.org or dx.doi.org link names, percent-decoded and without its
 * query or fragment, or '' when `url` is not such a link. An entry may give
 * its DOI only this way, in its `url` field.
 */
export function doiFromLink(url: string): string {
  const lower = url.toLowerCase();
  const prefix = DOI_PREFIXES.find((p) => p.includes('://') && lower.startsWith(p));
  const m = prefix ? /^10\.[^\s?#]+/.exec(url.slice(prefix.length)) : null;
  if (!m) return '';
  try {
    return decodeURIComponent(m[0]);
  } catch {
    return m[0];
  }
}

/** The DOIs printed in `text`, normalized, in order, each once. */
export function doisIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b10\.\d{4,9}\/[^\s"'<>]+/g)) {
    const d = normalizeDoi(m[0]);
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

// The most readings of a glued DOI that are asked for after it.
const MAX_GLUED_CUTS = 2;
// A date's month as a page prints it after a DOI ("...0262768 January 21, 2022").
const MONTH_THEN_DIGIT = /(?:january|february|march|april|may|june|july|august|september|october|november|december)(?=\d)/g;

/**
 * The shorter DOIs that `doi`, as printed, may be a longer reading of: a text
 * extraction runs the words that follow a DOI on its line into it
 * ("10.1371/journal.pone.0262768January21,20221", "10.3390/su12010001www.mdpi.
 * com/journal/sustainability"). Cut where a link ("www.", "http") begins, where
 * a month's name and digits do, and where a word follows a run of four digits
 * or more, leftmost first, at most MAX_GLUED_CUTS of them, each one a DOI.
 *
 * A DOI that is whole is cut as well when it has such a place in it, so a
 * caller asks for these only once no registry holds `doi` itself, never
 * instead of it.
 */
export function gluedDoiCuts(doi: string): string[] {
  const norm = normalizeDoi(doi);
  if (!norm) return [];
  const slash = norm.indexOf('/') + 1;
  const prefix = norm.slice(0, slash);
  const suffix = norm.slice(slash);
  // Each cut is made where a pattern matches: at a link (a "www." right after the slashes of a scheme is part of that link, which began before it),
  // at a month's name and digits, and between four digits or more and three letters.
  const at = [/(?<!\/\/)www\.|https?:/g, MONTH_THEN_DIGIT, /(?<=\d{4})(?=[a-z]{3})/g].flatMap((re) => [...suffix.matchAll(re)].map((m) => m.index ?? 0));
  const cuts: string[] = [];
  for (const end of [...new Set(at)].sort((a, b) => a - b)) {
    const cut = normalizeDoi(prefix + suffix.slice(0, end));
    if (cut && !cuts.includes(cut)) cuts.push(cut);
  }
  return cuts.slice(0, MAX_GLUED_CUTS);
}

/**
 * Whether two strings name the same DOI. DOIs are case-insensitive and come
 * with or without a `doi:` / doi.org prefix, so a raw string comparison calls
 * `10.1109/MCSE.2011.37` and Crossref's `10.1109/mcse.2011.37` different works.
 * Every DOI equality check goes through here.
 */
export function sameDoi(a: string | null | undefined, b: string | null | undefined): boolean {
  const na = typeof a === 'string' ? normalizeDoi(a) : null;
  return na !== null && na === (typeof b === 'string' ? normalizeDoi(b) : null);
}

/**
 * The DOIs among `candidates` that are not `own`, normalized, in order, each
 * once: the other versions a registry's record names for the work whose DOI
 * is `own`. A candidate that is no string or no DOI is left out.
 */
export function otherDois(candidates: readonly unknown[], own: string | null | undefined): string[] {
  const out: string[] = [];
  for (const c of candidates) {
    const doi = typeof c === 'string' ? normalizeDoi(c) : null;
    if (doi && !sameDoi(doi, own) && !out.includes(doi)) out.push(doi);
  }
  return out;
}

// arXiv new format (post-2007): YYMM.NNNNN[vV]
//   - YY = 00..99, MM = 01..12 — we accept any 4-digit prefix; the
//     authoritative arXiv API will reject impossible months. We're a
//     normalizer, not a validator of arXiv's own bookkeeping.
//   - NNNNN = 4..5 digits, optional 'v<digit>' suffix.
const ARXIV_NEW = /^(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?)$/i;

// The archives of arXiv IDs from before April 2007 (archive/YYMMNNN), those
// since retired or merged (q-alg, alg-geom, cmp-lg, ...) included: their IDs
// still name real papers. Archives opened later (stat, q-fin, eess, econ)
// have new-style IDs only. An ID in another archive is no arXiv ID.
const ARXIV_ARCHIVES: ReadonlySet<string> = new Set([
  'acc-phys', 'adap-org', 'alg-geom', 'ao-sci', 'astro-ph', 'atom-ph', 'bayes-an', 'chao-dyn', 'chem-ph', 'cmp-lg',
  'comp-gas', 'cond-mat', 'cs', 'dg-ga', 'funct-an', 'gr-qc', 'hep-ex', 'hep-lat', 'hep-ph', 'hep-th', 'math',
  'math-ph', 'mtrl-th', 'nlin', 'nucl-ex', 'nucl-th', 'patt-sol', 'physics', 'plasm-ph', 'q-alg', 'q-bio', 'quant-ph',
  'solv-int', 'supr-con',
]);

// An old-style ID: the archive, perhaps a subject class as references write
// it (math.DG, cs.CL, cond-mat.mes-hall, physics.acc-ph), YYMMNNN and perhaps
// a version. The archive is read in any case ("HEP-TH" is hep-th); a class is
// two capitals or lowercase words joined by hyphens.
const ARXIV_OLD = /^([A-Za-z]+(?:-[A-Za-z]+)?)(?:\.(?:[A-Z]{2}|[a-z]+(?:-[a-z]+)*))?\/(\d{7}(?:v\d+)?)$/;

/**
 * Normalize an arXiv identifier.
 *
 *   - 'arXiv:2103.00020'    → 'arxiv:2103.00020'
 *   - 'arXiv:2103.00020v2'  → 'arxiv:2103.00020v2'
 *   - '2103.00020'          → 'arxiv:2103.00020'
 *   - 'q-alg/9709040'       → 'q-alg/9709040'
 *   - 'math.DG/0211159'     → 'math/0211159' (the subject class is not part of the ID)
 *   - 'arXiv:hep-th/9711200v3' → 'hep-th/9711200v3'
 *
 * Returns null on garbage or an archive arXiv never had.
 */
export function normalizeArxiv(input: string): string | null {
  if (typeof input !== 'string') return null;
  const s = input.trim();
  if (!s) return null;

  // New format (with or without 'arxiv:' prefix). The capture group
  // contains the body (digits.digits[v<digit>]).
  const newMatch = ARXIV_NEW.exec(s);
  if (newMatch && newMatch[1]) {
    // Lowercase only the optional 'v' marker; the digits are case-neutral.
    return `arxiv:${newMatch[1].toLowerCase()}`;
  }

  // Old format: optional 'arxiv:' prefix, then archive[.class]/YYMMNNN[vN].
  const m = ARXIV_OLD.exec(s.replace(/^arxiv:/i, ''));
  const archive = m?.[1]?.toLowerCase();
  if (!m || !archive || !ARXIV_ARCHIVES.has(archive)) return null;
  return `${archive}/${m[2]}`;
}

/**
 * The arXiv ID as a library stores it: no `arXiv:` prefix and no version
 * ("1706.03762", "cs/0301012"), so every version of a preprint is one
 * work. Null when `input` is not an arXiv ID.
 */
export function bareArxivId(input: string): string | null {
  if (typeof input !== 'string') return null;
  const n = normalizeArxiv(input.trim().replace(/^arxiv:\s*/i, 'arXiv:'));
  return n === null ? null : n.replace(/^arxiv:/, '').replace(/v\d+$/, '');
}

/** arXiv's own DOI for the preprint `id` (10.48550/arxiv.<id>, normalized, no version), or null when `id` is no arXiv ID. */
export function arxivDoi(id: string): string | null {
  const bare = bareArxivId(id);
  return bare ? normalizeDoi(`10.48550/arXiv.${bare}`) : null;
}

/** The arXiv ID that arXiv's own DOI (10.48550/arXiv.<id>) names, or null for any other DOI. */
export function arxivFromDoi(doi: string): string | null {
  const m = /^10\.48550\/arxiv\.(.+)$/.exec(normalizeDoi(doi) ?? '');
  return m ? bareArxivId(m[1]!) : null;
}

// An arxiv.org abstract or PDF link ("arxiv.org/abs/1706.03762v7",
// "arxiv.org/pdf/1706.03762.pdf"). The ID neither starts nor ends with a slash:
// those at the end of the link ("abs/1706.03762/") are not part of it. Because
// the capture cannot end in one, each slash has one reading, and a long run of
// them is read in linear time (a capture that may end in a slash, beside a
// pattern for the slashes after it, took seconds for a few thousand).
const ARXIV_LINK = /arxiv\.org\/(?:abs|pdf)\/([^\s?#/](?:[^\s?#]*?[^\s?#/])??)(?:\.pdf)?\/*(?:[?#]|$)/i;

/**
 * The arXiv ID an arxiv.org abstract or PDF link names, as the link writes it
 * (version kept, `.pdf` cut), or '' when `url` is not such a link. bareArxivId
 * gives the form a library stores.
 */
export function arxivFromLink(url: string): string {
  return ARXIV_LINK.exec(url)?.[1] ?? '';
}

// An old-style arXiv ID as text prints it: archive, an optional subject
// class, and seven digits ("hep-th/9711200", "math.DG/0211159").
const ARXIV_OLD_IN_TEXT = String.raw`[A-Za-z]+(?:-[A-Za-z]+)?(?:\.[A-Za-z]+(?:-[a-z]+)*)?\/\d{7}(?:v\d+)?`;
// Any ID after "arXiv" ("arXiv:1706.03762", "arxiv.org/abs/hep-th/9711200");
// a new-style one only there, since bare, "1706.03762" is any number.
const ARXIV_PREFIXED = new RegExp(String.raw`\barxiv(?:\.org\/(?:abs|pdf)\/|[:\s]+)(\d{4}\.\d{4,5}(?:v\d+)?|${ARXIV_OLD_IN_TEXT})`, 'gi');
// An old-style ID is its archive (one arXiv had: bareArxivId checks) and
// seven digits, so it is read bare too, as a pre-2007 paper prints it, but
// not inside another path.
const ARXIV_OLD_BARE = new RegExp(String.raw`(?<![\w./-])(?:arxiv:\s*)?(${ARXIV_OLD_IN_TEXT})(?![\w/])`, 'gi');

/** The arXiv IDs printed in `text` ("arXiv:1706.03762", "arXiv 1706.03762v7", an arxiv.org link), bare, in order, each once. */
export function arxivIdsIn(text: string): string[] {
  const out: string[] = [];
  const add = (raw: string): void => {
    const id = bareArxivId(raw);
    if (id && !out.includes(id)) out.push(id);
  };
  for (const m of text.matchAll(ARXIV_PREFIXED)) add(m[1]!);
  for (const m of text.matchAll(ARXIV_OLD_BARE)) add(m[1]!);
  return out;
}

/**
 * Type-guard form of normalizeArxiv.
 */
export function isArxiv(s: string): boolean {
  return normalizeArxiv(s) !== null;
}

/**
 * Normalize a PubMed ID (PMID).
 *
 * Accepts bare digits OR a 'PMID:' prefix (case-insensitive, with or without
 * a space after the colon). Canonical form is bare digits, max 9 (PubMed's
 * hard upper bound — IDs above 1e9 have not been issued at the time of
 * writing).
 */
export function normalizePmid(input: string): string | null {
  if (typeof input !== 'string') return null;
  const s = input.trim().replace(/^pmid:\s*/i, '');
  return /^\d+$/.test(s) && s.length >= 1 && s.length <= 9 ? s : null;
}

/**
 * Type-guard form of normalizePmid.
 */
export function isPmid(s: string): boolean {
  return normalizePmid(s) !== null;
}

/**
 * Normalize a PMC (PubMed Central) identifier.
 *
 * Requires a 'PMC' prefix (case-insensitive on input); canonical form
 * uppercases the prefix: 'pmc1234567' → 'PMC1234567'. Bare digits return
 * null because they cannot be disambiguated from a PMID.
 */
export function normalizePmcid(input: string): string | null {
  if (typeof input !== 'string') return null;
  const m = /^pmc(\d+)$/i.exec(input.trim());
  return m && m[1] ? `PMC${m[1]}` : null;
}

/**
 * Type-guard form of normalizePmcid.
 */
export function isPmcid(s: string): boolean {
  return normalizePmcid(s) !== null;
}

/** The ISBN-13 check digit for its first 12 digits. */
function isbn13CheckDigit(body12: string): number {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(body12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}

/** Whether the check digit of a 10- or 13-character ISBN body is right. */
function isbnCheckDigitOk(body: string): boolean {
  if (/^\d{9}[\dX]$/.test(body)) {
    let sum = 0;
    for (let i = 0; i < 10; i++) sum += (body[i] === 'X' ? 10 : Number(body[i])) * (10 - i);
    return sum % 11 === 0;
  }
  if (/^\d{13}$/.test(body)) return isbn13CheckDigit(body) === Number(body[12]);
  return false;
}

/** The ISBN-13 of a valid ISBN-10 or ISBN-13 (already normalized), so both spellings of one book agree. */
export function isbn13(isbn: string): string {
  if (isbn.length === 13) return isbn;
  const body = `978${isbn.slice(0, 9)}`;
  return `${body}${isbn13CheckDigit(body)}`;
}

/**
 * Normalize an ISBN: drop an `ISBN` label, hyphens and spaces, and uppercase
 * the X check digit. Returns null unless the result is a 10- or 13-digit ISBN
 * whose check digit is right, so a mistyped or invented ISBN never reaches a
 * registry looking real.
 *
 *   - 'ISBN 978-0-262-03384-8' → '9780262033848'
 *   - '0-262-03384-4'          → '0262033844'
 *   - '978-0-262-03384-9'      → null (wrong check digit)
 */
export function normalizeIsbn(input: string): string | null {
  if (typeof input !== 'string') return null;
  const body = isbnBody(input);
  return isbnCheckDigitOk(body) ? body : null;
}

/** `s` without an `ISBN` / `ISBN-10` / `ISBN-13` label, spaces and hyphens; X uppercased. */
function isbnBody(s: string): string {
  return s.trim().replace(/^isbn(?:-1[03])?:?\s*/i, '').replace(/[\s-]/g, '').toUpperCase();
}

/** Whether `s` looks like an ISBN (10 or 13 digits after dropping separators), right check digit or not. */
export function looksLikeIsbn(s: string): boolean {
  return /^(?:\d{9}[\dX]|\d{13})$/.test(isbnBody(s));
}

// A 13- or 10-digit ISBN with its separators, inside text such as
// "0-262-03384-4 (hbk)" or "ISBN 978-0-262-03384-8".
const ISBN_SHAPE = /(?<![\dX])(?:(?:\d[\s-]?){12}\d|(?:\d[\s-]?){9}[\dX])(?![\dX])/i;

/**
 * The ISBNs an ISBN field lists. A field may list several (hardback,
 * paperback, ISBN-10 and -13), each perhaps with a label or a qualifier such
 * as "(pbk)"; each is given as written, cut to its ISBN when it has an
 * ISBN-shaped span, for normalizeIsbn to read.
 */
export function isbnsIn(field: string): string[] {
  return field.split(/[,;]|\s(?=[\dXx-]{10,}\b)/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => ISBN_SHAPE.exec(s)?.[0] ?? s);
}

