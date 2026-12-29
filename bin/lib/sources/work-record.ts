// bin/lib/sources/work-record.ts — the shape every registry lookup answers with.
//
// Pass 1 asks several registries about one identifier (Crossref, DataCite and
// doi.org for a DOI; arXiv, PubMed and Open Library for the others). Each
// adapter turns its own response into a WorkRecord, so the verifier compares a
// bibliography entry against one shape whatever registry answered.
//
// A lookup has four outcomes, and only one of them says a work does not exist:
//   found        the registry returned the work's metadata;
//   not_found    the registry answered and has no such work;
//   no_metadata  the identifier is registered, but where it is registered
//                offers no metadata pensmith can read (doi.org sends the
//                request to an agency with no content negotiation): asking
//                again gives the same answer;
//   unavailable  no answer: a timeout, a 429 or 5xx after retries, a proxy or
//                DNS failure, or a response that could not be read.
// Treating "unavailable" as "not found" is what made rate limits and outages
// read as fabricated references. askSource below holds that rule, so an
// adapter only says which answers are "found" and which are "no such work".

import { decodeEntities } from '../csl-html.js';
import { earlierRunAnswer, fetch as httpFetch, type FetchOptions, type HttpResponse } from '../http.js';
import { RegistryPausedError } from '../pacing.js';

/**
 * A personal or corporate name as a registry gives it. Structured registries
 * fill family/given (CSL also has particles and suffixes); corporate authors
 * come as `literal`; registries that only give a display string ("Ashish
 * Vaswani", "Vaswani A") put it in `text`.
 */
export interface WorkName {
  family?: string;
  given?: string;
  /** "van der", "de la": the CSL non-dropping and dropping particles, joined. */
  particle?: string;
  suffix?: string;
  /** A corporate or consortium name ("The ENCODE Project Consortium"). */
  literal?: string;
  /** An unstructured display name, order unknown. */
  text?: string;
}

export type RegistryName = 'Crossref' | 'DataCite' | 'doi.org' | 'arXiv' | 'PubMed' | 'Open Library';

export interface WorkRecord {
  registry: RegistryName;
  /** The DOI the registry reports for the work, when it has one. */
  doi?: string;
  /**
   * DOIs of another version of the work that the registry links to it,
   * normalized (normalizeDoi): the journal version arXiv gives for a
   * preprint, and the versions a DataCite record names. That version has its
   * own title, years and sometimes authors, so it is never compared with the
   * entry; Pass 1 asks OpenAlex whether it was retracted.
   */
  relatedDois?: string[];
  /**
   * Main title as the registry gives it; it may hold HTML, MathML or entities.
   * When the registry keeps the subtitle in its own field, this is only the
   * main title: wholeTitle() gives the work's whole title.
   */
  title: string;
  subtitle?: string;
  /** Translated or alternative titles the work is also known by. */
  altTitles?: string[];
  authors: WorkName[];
  editors?: WorkName[];
  /** Every year the work is dated by: issued, print, online, preprint versions. */
  years: number[];
  /**
   * Set when the record is a library catalogue's entry for a book (Open
   * Library), which prints the edition its cataloguer held: a series after
   * the title, a subtitle of its own wording and the date of a later
   * printing. Pass 1 holds such a record to a looser rule than a registry of
   * works, which prints a work's title and year as published.
   */
  catalogue?: boolean;
  /**
   * Set when the record stands for every version of a work (a DataCite
   * concept DOI for software or data), whose `years` are its latest
   * version's. An entry may give the year of any version, and the record does
   * not say when the first came out.
   */
  everyVersion?: boolean;
  /** Journal or container names, full and abbreviated. */
  venues: string[];
  /** A journal article, whose journal name the bibliography must get right. */
  journalArticle: boolean;
  /**
   * What Pass 1 found when the record lists no one and a second registry was
   * asked for the people (verdictForRecord): `listed` means `authors` are that
   * registry's own (the other fields stay the record's); `none` and
   * `unavailable` leave `authors` empty, for the note that says why nothing
   * was compared.
   */
  authorsFrom?: { registry: 'OpenAlex'; answer: 'listed' | 'none' | 'unavailable' };
  /** The registry's own response, for checks that read more of it. */
  raw: unknown;
}

export type Lookup =
  | { kind: 'found'; registry: RegistryName; record: WorkRecord }
  | {
      kind: 'not_found';
      registry: RegistryName;
      /**
       * False when the registry's silence does not show the work is not real.
       * Open Library holds only some books, so a missing ISBN there means
       * "cannot confirm", not "invented".
       */
      authoritative: boolean;
    }
  | { kind: 'no_metadata'; registry: RegistryName; detail: string }
  | { kind: 'unavailable'; registry: RegistryName; detail: string };

/**
 * A title's words (runs of letters and digits), lowercased, for telling whether
 * one title ends with another. Character references are read first, so the
 * title the library stores decoded ("Café") and the record as Crossref sent it
 * ("Caf&eacute;") have the same words.
 */
const titleWords = (s: string): string[] => decodeEntities(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * A work's whole title from the main title and the subtitle a registry keeps
 * in a field of its own: `title: subtitle`. The subtitle is left out when it
 * has no word, or when the title already ends with its words (whole words:
 * "Bullying" is not the end of "Cyberbullying"). The entry `add` stores and the
 * title Pass 1 compares it with are both made here, from the same text whether
 * it is decoded or as the registry sent it, so the two cannot disagree.
 */
export function titleWithSubtitle(title: string, subtitle: string | null | undefined): string {
  const sub = subtitle?.trim();
  const words = titleWords(sub ?? '').join(' ');
  // A title's words hold no space, so a suffix that starts after a space is a whole-word one.
  if (!sub || !words || ` ${titleWords(title).join(' ')}`.endsWith(` ${words}`)) return title;
  return `${title}: ${sub}`;
}

// Words that say which volume, part, book or edition of a work a title is
// ("Volume 3", "Part B", "Book Two", "4th ed.", "Band 2"), and the numbers that
// follow them. "Book" is the singular only: a series called "Dover Books on
// Mathematics" is not a volume.
const VOLUME_WORDS: ReadonlySet<string> = new Set([
  'v', 'vol', 'vols', 'volume', 'volumes', 'part', 'parts', 'pt', 'pts', 'book', 'bk', 'edition', 'editions', 'edn', 'ed', 'eds',
  'band', 'bd', 'tome', 'tomes', 'tomo', 'teil',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth',
]);
// A roman numeral of capitals, standing alone ("III", "IX"); the lowercase ones
// that follow a word above ("vol. iii") are found through that word.
const ROMAN_NUMERAL = /(?<![\p{L}\p{N}])(?=[IVXLCDM])M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})(?![\p{L}\p{N}])/u;

/**
 * Whether `text` may say which volume, part, book or edition of a work it is:
 * it holds a digit, a roman numeral, an ordinal or number word, or a word such
 * as "volume", "part", "book" or "edition". What tells two books with one main
 * title apart is that, so a reader that drops a series name or lets two
 * subtitles differ must not drop this. It errs toward yes: a "yes" about a
 * series called "Part of the Oxford Series" only keeps a rule from loosening.
 */
export function namesVolumeOrEdition(text: string): boolean {
  return titleWords(text).some((w) => VOLUME_WORDS.has(w) || /\p{N}/u.test(w)) || ROMAN_NUMERAL.test(decodeEntities(text));
}

/** The work's whole title: the main title and, when the registry keeps one apart, its subtitle. */
export function wholeTitle(r: Pick<WorkRecord, 'title' | 'subtitle'>): string {
  return titleWithSubtitle(r.title, r.subtitle);
}

// The end of a tag: attributes, or a closing slash, then ">". Written once for
// every reader of a tag (this file's and verify/work-match.ts's).
export const TAG_END = String.raw`(?:\s[^<>]*|\/)?>`;

// A tag name's namespace prefix, or chain of them (the `jats:` of <jats:sub>,
// the `ns1:` a generic XML serialiser writes). Written once, so every reader of
// a tag name takes the same prefixes.
export const NAMESPACE_PREFIX = String.raw`(?:[A-Za-z][\w.-]*:)*`;

// The name of a sub- or superscript tag, under any namespace prefix.
export const SCRIPT_NAME = String.raw`${NAMESPACE_PREFIX}(?:sub|sup|inf)`;

// An XML serialiser indents what it prints, and Crossref hands IEEE and IOP
// titles that way: "CO\n    <sub>2</sub>\n    laser polishing". The whitespace
// right before an opening script tag or right after a closing one is where
// that indentation is. Each run is read from its start only, so a long run is
// read once. Both readers of a title (the text a registry sent and the record
// Pass 1 compares it with) find it here, and each decides what it stands for.
export const SCRIPT_INDENTATION = new RegExp(
  String.raw`(?<!\s)\s+(?=<${SCRIPT_NAME}${TAG_END})|(?<=<\/${SCRIPT_NAME}(?:\s[^<>]*)?>)\s+`,
  'gi',
);

const OPENS_SCRIPT = new RegExp(`<${SCRIPT_NAME}${TAG_END}`, 'iy');
const STARTS_WORD = /[\p{L}\p{N}]/uy;
// What can continue a formula after a subscript: element symbols (a capital and
// perhaps a lowercase letter, one after another) that are not the start of a longer word.
const FORMULA_RUN = /(?:[A-Z][a-z]?)+(?![A-Za-z])/y;
// Short words that no element's symbol spells ("In", "As" and "At" do, so they are not here): a capital
// one after a subscript is a word of the title, which FORMULA_RUN alone would join to the formula.
const SHORT_WORD = /(?:To|Of|On|By|A)(?![A-Za-z])/y;
const at = (re: RegExp, s: string, i: number): boolean => {
  re.lastIndex = i;
  return re.test(s);
};

/**
 * What the whitespace `white`, found by SCRIPT_INDENTATION at `i` of `whole`,
 * stands for in the text a registry sent. A space the publisher typed on one
 * line stays. A line break before an opening script tag is indentation, since
 * the script is attached to the glyph before it ("C", "<sub>4</sub>"). After a
 * closing tag it is the publisher's space or no space at all, and the next
 * text says which: a word (more than an element's letters, or a number) is
 * set apart ("CO2 laser", "CO2 Emissions"), and what continues a formula is
 * not ("C4F7N-Mixture": an element's symbol, a bracket, a hyphen, a stop).
 */
function scriptIndentation(white: string, i: number, whole: string): string {
  if (!/[\r\n]/.test(white)) return white;
  const next = i + white.length;
  if (at(OPENS_SCRIPT, whole, next)) return '';
  return at(STARTS_WORD, whole, next) && (!at(FORMULA_RUN, whole, next) || at(SHORT_WORD, whole, next)) ? ' ' : '';
}

// A tag typed as character references (`&lt;i&gt;`, `&#60;/i&#62;`): the
// reference to "<", a letter, "/", "!" or "?", and up to the reference to ">".
const ESCAPED_TAG = /((?:&lt;|&#0*60;|&#x0*3c;)[A-Za-z/!?][^<>]*?(?:&gt;|&#0*62;|&#x0*3e;))/i;

// Control characters other than spacing, and the characters that override or
// isolate the direction of text: none belongs in a title, and a decoded
// numeric reference (`&#27;`) is as live as a typed one.
const UNSAFE_CHARS = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;

/**
 * A text a registry sent (a title, a journal, a publisher) as the entry
 * should hold it: its character references decoded (Crossref sends
 * `Social Science &amp; Medicine`), control and direction-override characters
 * dropped, whitespace runs made one space (a title can hold a line break and
 * its indent), trimmed.
 *
 * A tag typed as character references (`&lt;i&gt;`) is left as it was sent.
 * Some records hold markup typed twice over (`&lt;i&gt;E. coli&lt;/i&gt;`);
 * decoded, the stored title would read `<i>E. coli</i>`, which is no longer
 * the registry's own text, and Pass 1 would call the entry mis-cited. A `<`
 * that is a comparison (`P &lt; 0.05`) is decoded.
 */
export function registryText(s: string): string {
  return s
    .split(ESCAPED_TAG)
    .map((part, i) => (i % 2 === 1 ? part : decodeEntities(part)))
    .join('')
    .replace(UNSAFE_CHARS, '')
    .replace(SCRIPT_INDENTATION, scriptIndentation)
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * How long a cached answer that carries a work's retraction status is kept: a
 * day, not the week other registry answers get, because a work can be
 * retracted long after it was published.
 */
const RETRACTION_STATUS_TTL_MS = 24 * 3_600_000;

/**
 * The request options of every lookup whose answer feeds the retraction reader
 * (verify/retraction.ts): the short cache, and the mark that lets the check
 * before an export ask the registry again (withFreshRetractionStatus). An
 * answer that carries no retraction status, arXiv's or Open Library's, keeps
 * its week.
 */
export const RETRACTION_STATUS_FETCH = { cacheTtlMs: RETRACTION_STATUS_TTL_MS, carriesRetractionStatus: true } as const;

/** No answer from `registry`, and why. */
export const unavailable = (registry: RegistryName, detail: string): Lookup => ({ kind: 'unavailable', registry, detail });

/** A status that says the registry holds no such record. */
export const isGone = (status: number): boolean => status === 404 || status === 410;

/** Why a request got no answer, in a few words, without the URL. */
export function unavailableDetail(err: unknown): string {
  // A registry that asked for a long wait: the sentence says until when.
  if (err instanceof RegistryPausedError) return err.message;
  const e = err as { status?: number; code?: string; name?: string } | null;
  if (e && typeof e.status === 'number') return `HTTP ${e.status}`;
  if (e && typeof e.code === 'string') return e.code;
  if (e && typeof e.name === 'string' && e.name !== 'Error') return e.name;
  return 'no response';
}

/**
 * Ask `url`, and let `read` recognise the answers it can give. Everything else
 * is `none(detail)`, "no answer": a request that throws, and a response `read`
 * returns null for or fails on ("unreadable response" for a 200,
 * `HTTP <status>` otherwise). A case a caller does not handle thus fails
 * toward "no answer", never toward "not found".
 *
 * `retracted` says whether an answer reports the work as retracted. The check
 * before an export asks the registry again instead of reading an earlier
 * run's cached answer (withFreshRetractionStatus). When that ask fails (the
 * request throws, or ends in a status that is not cached: a 429 or 5xx after
 * retries, a 403) the earlier answer is not forgotten if it reported a
 * retraction: that answer is returned in `none`'s place. One that reported
 * none is not, because it says nothing about the work now. A 200 that `read`
 * cannot read is not covered: fetch() has saved it over the earlier answer by
 * then. A lookup needs `retracted` when another registry can answer in its
 * place, or when its absence is only a note; the last registry for an
 * identifier gives UNRESOLVED when it is down, which blocks.
 */
export async function askSource<A>(
  url: string,
  opts: FetchOptions,
  read: (res: HttpResponse) => A | null,
  none: (detail: string) => A,
  retracted?: (answer: A) => boolean,
): Promise<A> {
  let answer: A | null = null;
  let detail: string;
  try {
    const res = await httpFetch(url, opts);
    answer = orNull(() => read(res));
    detail = res.status === 200 ? 'unreadable response' : `HTTP ${res.status}`;
  } catch (err) {
    detail = unavailableDetail(err);
  }
  return answer ?? (await earlierRetraction(url, opts, read, retracted)) ?? none(detail);
}

/** `fn`'s result, or null when it throws: an answer that cannot be read is no answer. */
function orNull<T>(fn: () => T | null): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

/** The answer an earlier run's cached response gives, when it reports the work as retracted (askSource). */
async function earlierRetraction<A>(
  url: string,
  opts: FetchOptions,
  read: (res: HttpResponse) => A | null,
  retracted: ((answer: A) => boolean) | undefined,
): Promise<A | null> {
  if (!retracted) return null;
  const earlier = await earlierRunAnswer(url, opts);
  if (!earlier) return null;
  return orNull(() => {
    const answer = read(earlier);
    return answer !== null && retracted(answer) ? answer : null;
  });
}

/**
 * A search that got no answer: the request failed, the registry answered with
 * an error status (a 429 or 5xx after retries, a 403), or its answer could not
 * be read. It says nothing about what the registry holds, so it is never
 * reported as "found none".
 */
export class SearchUnavailableError extends Error {
  readonly registry: string;
  readonly detail: string;
  constructor(registry: string, detail: string) {
    super(`${registry} could not be searched (${detail})`);
    this.name = 'SearchUnavailableError';
    this.registry = registry;
    this.detail = detail;
  }
}

/**
 * Search `registry` at `url`: `read` gives the works of its 200 answer (none
 * is an answer too), or null when that answer cannot be read. Anything else
 * throws SearchUnavailableError.
 */
export function askSearch<T>(registry: string, url: string, opts: FetchOptions, read: (res: HttpResponse) => T | null): Promise<T> {
  return askSource(url, opts, (res) => (res.status === 200 ? read(res) : null), (detail) => {
    throw new SearchUnavailableError(registry, detail);
  });
}

/**
 * Ask `registry` at `url`, and let `read` recognise its "found" and "no such
 * work" answers. Everything else is unavailable (askSource, which says what
 * `retracted` is for).
 */
export function askRegistry(
  registry: RegistryName,
  url: string,
  opts: FetchOptions,
  read: (res: HttpResponse) => Lookup | null,
  retracted?: (answer: Lookup) => boolean,
): Promise<Lookup> {
  return askSource(url, opts, read, (detail) => unavailable(registry, detail), retracted);
}

/**
 * A registry's answer to "where is an open-access PDF of the work with this
 * DOI?": the PDF links it lists, best first (possibly none), "no such work",
 * or no answer.
 */
export type OaPdfAnswer =
  | { kind: 'found'; urls: string[] }
  | { kind: 'not_found' }
  | { kind: 'unavailable'; detail: string };

/** The distinct http(s) links among `values`, in order. */
function httpLinks(values: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const v of values) {
    if (typeof v === 'string' && /^https?:\/\//i.test(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * Ask a registry at `url` for the open-access PDFs of one work: `links` picks
 * the PDF links out of the JSON record it answers with, best first. A 404 or
 * 410 is "no such work"; anything else that is not a readable 200 is no answer.
 */
export function askOaPdfs<R extends object>(
  url: string,
  opts: FetchOptions,
  links: (record: R) => readonly unknown[],
): Promise<OaPdfAnswer> {
  return askSource<OaPdfAnswer>(
    url,
    opts,
    (res) => {
      if (isGone(res.status)) return { kind: 'not_found' };
      if (res.status !== 200) return null;
      const record = JSON.parse(res.body) as unknown;
      if (!record || typeof record !== 'object') return null;
      return { kind: 'found', urls: httpLinks(links(record as R)) };
    },
    (detail) => ({ kind: 'unavailable', detail }),
  );
}

/**
 * The query parameter (`?mailto=…`, `&email=…`) that carries
 * PENSMITH_CONTACT_EMAIL to a registry's polite pool, or '' when no address is
 * configured, so nothing identifying is sent.
 */
export function contactParam(name: 'mailto' | 'email', sep: '?' | '&'): string {
  const email = contactEmail();
  return email ? `${sep}${name}=${encodeURIComponent(email)}` : '';
}

/** PENSMITH_CONTACT_EMAIL, or '' when it is not set. */
export function contactEmail(): string {
  return process.env['PENSMITH_CONTACT_EMAIL']?.trim() ?? '';
}

/** A year between 1500 and 2100 from a number or the start of a date string. */
export function yearOf(v: unknown): number | undefined {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(/^\s*(\d{4})/.exec(v)?.[1]) : NaN;
  return Number.isInteger(n) && n >= 1500 && n <= 2100 ? n : undefined;
}

/** The first year of a CSL / Crossref date (`{ 'date-parts': [[2017, 6]] }`). */
export function cslDateYear(d: unknown): number | undefined {
  const parts = (d as { 'date-parts'?: unknown } | null)?.['date-parts'];
  if (!Array.isArray(parts) || !Array.isArray(parts[0])) return undefined;
  return yearOf(parts[0][0]);
}

/** A string, or the first string of an array (CSL and Crossref use both). */
export function firstString(v: unknown): string | undefined {
  if (typeof v === 'string') return v.trim() || undefined;
  if (Array.isArray(v)) {
    for (const x of v) if (typeof x === 'string' && x.trim()) return x.trim();
  }
  return undefined;
}

/** The fields of `fields` that have a value (not null or undefined), for spreading into a candidate. */
export function definedFields<T extends Record<string, string | null | undefined>>(fields: T): Partial<Record<keyof T, string>> {
  const out: Partial<Record<keyof T, string>> = {};
  for (const [k, v] of Object.entries(fields)) if (v != null) out[k as keyof T] = v;
  return out;
}

/** Every non-empty string of a string or string array. */
export function allStrings(v: unknown): string[] {
  if (typeof v === 'string') return v.trim() ? [v.trim()] : [];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim());
  return [];
}

interface CslName {
  family?: unknown;
  given?: unknown;
  literal?: unknown;
  name?: unknown;
  suffix?: unknown;
  'non-dropping-particle'?: unknown;
  'dropping-particle'?: unknown;
}

/** A trimmed string, or '' for anything else. */
export const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * A CSL-JSON (or Crossref) name. Crossref writes an organization as `name`,
 * CSL as `literal`; both become a corporate name.
 */
export function cslName(n: unknown): WorkName | null {
  if (!n || typeof n !== 'object') return null;
  const c = n as CslName;
  const literal = str(c.literal) || str(c.name);
  const family = str(c.family);
  if (!family) return literal ? { literal } : null;
  const particle = [str(c['dropping-particle']), str(c['non-dropping-particle'])].filter(Boolean).join(' ');
  const out: WorkName = { family };
  const given = str(c.given);
  if (given) out.given = given;
  if (particle) out.particle = particle;
  const suffix = str(c.suffix);
  if (suffix) out.suffix = suffix;
  return out;
}

export function cslNames(v: unknown): WorkName[] {
  return Array.isArray(v) ? v.map(cslName).filter((x): x is WorkName => x !== null) : [];
}

/**
 * A display name ("Vaswani, Ashish", "Ashish Vaswani") as a WorkName: family
 * and given when it has a comma after the family name, else unstructured text.
 */
export function nameFromDisplay(s: string): WorkName {
  const comma = s.indexOf(',');
  if (comma <= 0) return { text: s };
  const family = s.slice(0, comma).trim();
  const given = s.slice(comma + 1).trim();
  return given ? { family, given } : { family };
}

/**
 * A WorkRecord from a CSL-JSON item, the format DOI content negotiation
 * returns for every registration agency that supports it, or (registry
 * 'Crossref') from a Crossref REST `message`, which is CSL-shaped.
 *
 * Each source is read under its own key spellings only. A Crossref message
 * adds its `published` year and `short-container-title` venue; a CSL item adds
 * `original-date` and `container-title-short`. A CSL item from doi.org may
 * carry the Crossref spellings too. Reading them would give an entry extra
 * years and journal names to match, so a MIS-CITED mismatch would pass as OK
 * (tests/sources/registry-lookups.test.ts pins both paths).
 */
export function recordFromCsl(registry: RegistryName, item: Record<string, unknown>): WorkRecord | null {
  const title = firstString(item['title']);
  if (!title) return null;
  const crossref = registry === 'Crossref';
  const years = ['issued', 'published-print', 'published-online', crossref ? 'published' : 'original-date']
    .map((k) => cslDateYear(item[k]))
    .filter((y): y is number => y !== undefined);
  const type = str(item['type']);
  const rec: WorkRecord = {
    registry,
    title,
    authors: cslNames(item['author']),
    editors: cslNames(item['editor']),
    years: [...new Set(years)],
    venues: [...allStrings(item['container-title']), ...allStrings(item[crossref ? 'short-container-title' : 'container-title-short'])],
    // Crossref types a journal article exactly 'journal-article'; CSL's
    // type is 'article-journal'.
    journalArticle: crossref ? item['type'] === 'journal-article' : type === 'article-journal' || type === 'journal-article',
    raw: item,
  };
  const doi = firstString(item['DOI']);
  if (doi) rec.doi = doi;
  const subtitle = firstString(item['subtitle']);
  if (subtitle) rec.subtitle = subtitle;
  const alt = allStrings(item['original-title']);
  if (alt.length > 0) rec.altTitles = alt;
  return rec;
}
