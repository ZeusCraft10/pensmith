// bin/lib/citations.ts — the BibTeX parse and citation render chokepoint.
//
// SOLE call site for citation-js in the repo. The ESLint chokepoint
// (eslint.config.js → no-restricted-imports for `citation-js` and every
// `@citation-js/` package) bans it everywhere EXCEPT this file (per-file
// `no-restricted-imports` override). The red-team fixture at
// tests/fixtures/lint-chokepoint-fixture.ts is the regression gate.
//
// =====================================================================
//   Only the core and the BibTeX, RIS and CSL plugins
// =====================================================================
// The `citation-js` package also registers inputs that fetch: Wikidata and
// DOI lookups, and a URL input, all through its own fetch, outside
// bin/lib/http.ts (no SSRF check, no offline mode, no cassettes). An item
// whose keys looked like a Wikidata entity made writing CITATIONS.ris fetch
// Wikidata. So this file loads the core and the three plugins it uses, drops
// the core's URL input, and names the type of every input it hands over;
// the bundle replaces the core's fetch with a stub that refuses
// (scripts/bundle.mjs).
//
// =====================================================================
//   renderCitationsInDocument — the exporter's renderer
// =====================================================================
// The exporter renders a paper's citations through renderCitationsInDocument:
// one citeproc session over every citation in document order, so numeric
// styles number works by first appearance and note styles shorten repeats.
// renderInText / renderStyle render a single group or list on its own and
// stay for callers that need exactly that.
//
// =====================================================================
//   Why parseBib is async, parseBibtex is the alias (executor reconciliation)
// =====================================================================
// Plan 03-02 specifies `parseBibtex`. Wave 0's tests/citation-render.test.ts
// already imports `{ parseBib, renderApa }` and `await parseBib(...)`. To
// pass the Wave 0 test without modification, we define ONE canonical
// async function `parseBib` (the test's spelling) and export an alias
// `parseBibtex = parseBib` so the plan's named signature also resolves.
//
// =====================================================================
//   Why renderApa(entries) takes parsed entries (not bibtex + csl)
// =====================================================================
// Wave 0's tests/citation-render.test.ts calls `await renderApa(entries)`
// with no second argument — entries is the array returned from parseBib.
// The CSL template is read from disk inside renderApa (apa.csl ships in
// Plan 05; until then the function throws a clear diagnostic naming the
// blocking plan). This keeps the test contract intact and concentrates
// the FS read for the CSL template inside the chokepoint instead of
// requiring every caller to read+pass it.
//
// =====================================================================
//   citation-js lazy CSL plugin (RESEARCH.md Pitfall #4 / Phase-10 Pitfall 1)
// =====================================================================
// `citation-js >= 0.7` lazy-loads CSL templates. A custom template must
// be registered via `plugins.config.get('@csl').templates.add(name, csl)`
// BEFORE the first `Cite.format()` call referencing it. citeproc's
// registry has NO idempotency — a second templates.add(name, ...) with the
// same name throws "template already registered" (Phase-10 RESEARCH
// Pitfall 1). We memoize registration via the `registeredStyles` Map so
// each style template (apa + the 7 new styles) is added at most once per
// process. The Map check BEFORE every templates.add is the collision guard.
//
// =====================================================================
//   Re-export Cite
// =====================================================================
// Other modules that need the Cite class (bin/lib/bibtex-write.ts,
// tests/bibtex-write.test.ts) import `{ Cite } from './citations.js'`
// instead of from citation-js, so this file stays the only one that
// imports citation-js.
//
import { existsSync } from 'node:fs';
import { readFileGuardedSync } from './atomic-write.js';
import path from 'node:path';
import { packageRoot } from './paths.js';

// @citation-js/core is CommonJS; Node's ESM loader finds its named exports
// (Cite, plugins, util), and esbuild bundles them the same way.
import { Cite, plugins, util as citeUtil, type BibtexRecord } from '@citation-js/core';
import '@citation-js/plugin-bibtex';
import '@citation-js/plugin-ris';
import '@citation-js/plugin-csl';
import type { Citation, CiteItem } from './citation-grammar.js';
import { escapeLatexText, withoutTags } from './csl-html.js';
import { CSL_NAME_VARIABLES } from './schemas/library.js';

// The core reads a string that looks like a URL by fetching it. pensmith
// never hands it one, and its requests go through http.ts only.
if (plugins.input.list().includes('@else/url')) plugins.input.remove('@else/url');

// Re-exported so other modules use Cite through this file, never by
// importing citation-js themselves.
export { Cite };

// =====================================================================
//   Locate apa.csl relative to the install root (paths.ts packageRoot)
// =====================================================================
const PKG_ROOT = packageRoot();

// =====================================================================
//   Memoized N-style custom-template registration (Pitfall #4 / Pitfall 1)
// =====================================================================
// CITE-02 / CITE-03: generalized from the single APA boolean to a Map so all
// 8 styles (apa + the 7 new bundled CSL files) share ONE memoization
// mechanism. The Map check before every templates.add is the Phase-10
// Pitfall-1 collision guard ("template already registered").
//
// SINGLE registration path for 'pensmith-apa' (H2 fix): renderApa delegates
// to renderStyle(entries,'apa'), so ensureStyleTemplate('apa') is the SOLE
// registrar of the 'pensmith-apa' citeproc template name. There is no longer
// an independent apa boolean / standalone ensureApaTemplate — calling both
// renderApa() and renderStyle(entries,'apa') in one process registers
// 'pensmith-apa' exactly once.
const registeredStyles = new Map<string, boolean>();

// On-disk filename per style key (value === key for all 8 — Plan 10-00 Task 1
// saved the files under these exact names; apa shipped in Phase 3).
const STYLE_FILENAMES: Readonly<Record<string, string>> = {
  'apa': 'apa',
  'mla': 'mla',
  'chicago-notes-bib': 'chicago-notes-bib',
  'chicago-author-date': 'chicago-author-date',
  'ieee': 'ieee',
  'ama': 'ama',
  'vancouver': 'vancouver',
  'harvard': 'harvard',
};

/**
 * The bundled CSL file for `style`. Throws a clear Error naming the path when
 * the .csl is absent (no silent empty bibliography — T-10-01-01).
 */
export function cslFilePath(style: string): string {
  const filename = STYLE_FILENAMES[style] ?? style;
  const cslPath = path.join(PKG_ROOT, 'templates', 'citation-styles', `${filename}.csl`);
  if (!existsSync(cslPath)) {
    throw new Error(
      `renderStyle: CSL file not found for style '${style}' at ${cslPath}`,
    );
  }
  return cslPath;
}

// Register the bundled CSL template for `style` under the citeproc name
// `pensmith-${style}` exactly once per process. Reads the committed .csl via
// readFileSync (OFFLINE — never fetches). For style==='apa' this resolves to
// templates/citation-styles/apa.csl and registers 'pensmith-apa', the same
// name+bytes the old renderApa used → byte-identical output.
function ensureStyleTemplate(style: string): void {
  if (registeredStyles.get(style)) return;
  const cslString = readFileGuardedSync(cslFilePath(style), 'utf8');
  plugins.config.get('@csl').templates.add(`pensmith-${style}`, cslString);
  registeredStyles.set(style, true);
}

/**
 * Test-only — clear ALL registered style templates so a second test run in
 * the same process re-registers cleanly. NEVER call from production code.
 */
export function _resetStyleTemplatesForTest(): void {
  registeredStyles.clear();
}

/**
 * Test-only — clear the apa-template registration memo so a second test
 * run in the same process re-registers (e.g. if a test mutates the CSL).
 *
 * H2 fix: apa now shares the registeredStyles Map (renderApa delegates to
 * renderStyle(entries,'apa')), so this deletes the single 'apa' entry rather
 * than flipping a stale separate boolean — keeping it in lockstep with
 * _resetStyleTemplatesForTest (both operate on the one Map).
 * NEVER call from production code.
 */
export function _resetApaTemplateForTest(): void {
  registeredStyles.delete('apa');
}

// =====================================================================
//   Public: parseBib (canonical) / parseBibtex (alias)
// =====================================================================
/**
 * Parse a BibTeX string into an array of CSL-JSON-shaped entries.
 *
 * Async return type lets future implementations defer the heavy lazy
 * plugin load (RESEARCH.md Pitfall #4) without breaking the existing
 * call sites. The Wave 0 test calls `await parseBib(bibContent)`.
 *
 * Throws (rather than returning an empty array) on invalid BibTeX so
 * malformed user input surfaces as a clear error, not a silent empty
 * reference list (T-3-04 mitigation — see threat register in PLAN).
 */
export async function parseBib(bibtex: string): Promise<Array<Record<string, unknown>>> {
  if (typeof bibtex !== 'string') {
    throw new TypeError('parseBib: input must be a string (BibTeX source text)');
  }
  try {
    const cite = new Cite(bibtex, { forceType: '@bibtex/text' });
    const data = cite.data as Array<Record<string, unknown>>;
    if (!Array.isArray(data) || data.length === 0) {
      throw new Error('parseBib: no entries parsed from input (malformed BibTeX or empty document)');
    }
    return data;
  } catch (err) {
    throw invalidBib(err);
  }
}

/**
 * The error for BibTeX that does not parse, with a clearer prefix so the
 * caller can distinguish "your BibTeX is bad" from other failures further
 * upstream.
 */
function invalidBib(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  return new Error(`parseBib: invalid BibTeX — ${msg}`);
}

/** Whether BibTeX source has at least one entry (`@type{` or `@type(`). */
const HAS_BIB_ENTRY = /^\s*@\s*\w+\s*[{(]/m;

/**
 * `parseBib`, except that a bibliography with no entries at all (empty, or
 * only comments) is an empty list rather than an error. Research writes an
 * empty CITATIONS.bib when it finds nothing; that is a library with no works,
 * against which every cited key is FABRICATED. A file that has entries but
 * cannot be parsed still throws.
 */
export async function parseBibOrEmpty(bibtex: string): Promise<Array<Record<string, unknown>>> {
  if (!HAS_BIB_ENTRY.test(bibtex)) return [];
  return parseBib(bibtex);
}

/** The entries of `bibtex` by citekey, read as parseBibOrEmpty reads them. */
export async function parseBibByCitekey<T = Record<string, unknown>>(bibtex: string): Promise<Map<string, T>> {
  const entries = await parseBibOrEmpty(bibtex);
  return new Map(entries.map((e) => [String(e['id'] ?? ''), e as T]));
}

/**
 * The raw BibTeX fields of each entry by citekey, field names lowercased.
 *
 * citation-js drops fields CSL has no slot for, among them `eprint`,
 * `archiveprefix`, `eprinttype` and `pmid`. Those carry a preprint's arXiv ID
 * and an article's PubMed ID, which Pass 1 resolves a work by, so it reads them
 * here. A bibliography with no entries gives an empty map; one that cannot be
 * read throws, as parseBib does.
 */
export async function parseBibFieldsByCitekey(bibtex: string): Promise<Map<string, Record<string, string>>> {
  if (!HAS_BIB_ENTRY.test(bibtex)) return new Map();
  let entries: unknown;
  try {
    entries = plugins.input.chain(bibtex, {
      forceType: '@bibtex/text',
      target: '@bibtex/entries+list',
      generateGraph: false,
    });
  } catch (err) {
    throw invalidBib(err);
  }
  const out = new Map<string, Record<string, string>>();
  for (const e of Array.isArray(entries) ? entries : []) {
    const { label, properties } = (e ?? {}) as { label?: unknown; properties?: unknown };
    if (typeof label !== 'string' || !properties || typeof properties !== 'object') continue;
    const fields: Record<string, string> = {};
    for (const [k, v] of Object.entries(properties as Record<string, unknown>)) {
      if (typeof v === 'string') fields[k.toLowerCase()] = v;
    }
    out.set(label, fields);
  }
  return out;
}

/**
 * Plan-spec alias for `parseBib`. Both names resolve to the same
 * canonical implementation so the plan's `parseBibtex` reference and the
 * Wave 0 test's `parseBib` import both work.
 */
export const parseBibtex = parseBib;

// =====================================================================
//   Public: formatBibtex — BibTeX that keeps every script
// =====================================================================

// citation-js writes BibTeX in ASCII by default: it turns accented Latin
// letters into LaTeX commands, Greek into math mode, and drops every other
// script (Chinese, Cyrillic, Arabic, ...). With ASCII-only output off it
// escapes nothing at all, so LaTeX's special characters are escaped here
// instead (escapeLatexText), the way citation-js escapes them. Every other
// character is kept as UTF-8, which Pandoc, biber and reference managers read.
// The markup citation-js keeps in titles (<i>, <sc>, <span class="nocase">)
// and turns into LaTeX commands itself.
const RICH_TEXT_TAG = /(<\/?(?:i|b|sc|sup|sub|span)(?:\s[^>]*)?>)/;
// Fields citation-js writes as they are (identifiers, DOI, URL).
const VERBATIM_CSL_FIELDS: ReadonlySet<string> = new Set(['id', 'citation-key', 'type', 'DOI', 'URL']);
const TITLE_CSL_FIELDS: ReadonlySet<string> = new Set([
  'title', 'title-short', 'container-title', 'container-title-short', 'collection-title', 'event-title',
]);

// A capital letter other than A-Z.
const NON_ASCII_CAPITAL = /(?![A-Z])[\p{Lu}\p{Lt}]/u;

/**
 * Pandoc lowercases title words that are not in braces when a style asks
 * for sentence case. citation-js braces only the A-Z part of a word (its
 * pattern stops at any other letter, so ÉCOLE becomes É{COLE}). A word with
 * any other capital (Łódź, Ελλάδα, России, ÉCOLE) is marked as no-case here,
 * which citation-js writes as braces round the whole word.
 */
function protectTitleCase(s: string): string {
  return s
    .split(RICH_TEXT_TAG)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(/[\p{L}\p{M}\p{N}]+/gu, (w) => (NON_ASCII_CAPITAL.test(w) ? `<span class="nocase">${w}</span>` : w)),
    )
    .join('');
}

function escapeBibtexText(s: string): string {
  return s
    .split(RICH_TEXT_TAG)
    .map((part, i) => (i % 2 === 1 ? part : escapeLatexText(part)))
    .join('');
}

function escapeBibtexValue(v: unknown): unknown {
  if (typeof v === 'string') return escapeBibtexText(v);
  if (Array.isArray(v)) return v.map(escapeBibtexValue);
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, escapeBibtexValue(x)]));
  }
  return v;
}

/**
 * One entry as citation-js writes it, less the copy of the URL it puts in
 * `howpublished` for a work with no publisher. That copy is a text field,
 * which citation-js does not escape with ASCII-only output off, so a `_`,
 * `%`, `&` or `#` in the URL stopped BibTeX, and Pandoc (which reads `%` as
 * a comment) listed a cut-off second copy of the address. `url` holds it.
 */
function writeBibtexRecord({ type, label, properties }: BibtexRecord, extra: Readonly<Record<string, string>> = {}): string {
  const fields = [
    ...Object.entries(properties).filter(([name, value]) => !(name === 'howpublished' && value === properties['url'])),
    ...Object.entries(extra).filter(([name]) => !(name in properties)),
  ]
    .map(([name, value]) => `\t${name} = {${value}},\n`)
    .join('');
  return `@${type}{${label},\n${fields}}\n`;
}

/**
 * BibTeX for CSL-JSON `entries`, keyed by each entry's `citation-key` (or
 * `id`) exactly as it is. Text in any script is kept as UTF-8.
 *
 * citation-js replaces a key that holds punctuation (a hyphen, a dot, a
 * colon, a slash, a plus: the keys Paperpile, DBLP, INSPIRE and ADS write)
 * with one it makes up from the author, year and title. A paper cites its
 * works by their own keys, so each record is written under the key of the
 * entry it was made from; citation-js keeps the entries' order.
 *
 * `extraFields` adds raw BibTeX fields CSL has no variable for, by citekey:
 * the `eprint` and `archiveprefix` of an arXiv preprint and the `pmid` of a
 * PubMed article, which Pass 1 looks a work up by. Their values are
 * identifiers and are written as they are.
 */
export function formatBibtex(
  entries: ReadonlyArray<Record<string, unknown>>,
  extraFields: ReadonlyMap<string, Readonly<Record<string, string>>> = new Map(),
): string {
  if (entries.length === 0) return '';
  const prepared = entries.map((e) =>
    Object.fromEntries(
      Object.entries(e).map(([k, v]) => {
        if (VERBATIM_CSL_FIELDS.has(k)) return [k, v];
        return [k, escapeBibtexValue(TITLE_CSL_FIELDS.has(k) && typeof v === 'string' ? protectTitleCase(v) : v)];
      }),
    ),
  );
  const config = plugins.config.get('@bibtex').format;
  const asciiOnly = config.asciiOnly;
  config.asciiOnly = false;
  try {
    const records = new Cite(prepared, { forceType: '@csl/list+object' }).format('bibtex', { format: 'object' });
    if (records.length !== entries.length) {
      throw new Error(`formatBibtex: ${entries.length} entries gave ${records.length} BibTeX records`);
    }
    return records.map((r, i) => {
      const own = entries[i]!['citation-key'] ?? entries[i]!['id'];
      const label = typeof own === 'string' && own.length > 0 ? own : r.label;
      return writeBibtexRecord({ ...r, label }, extraFields.get(label));
    }).join('') + '\n';
  } finally {
    config.asciiOnly = asciiOnly;
  }
}

// Stands for entry number <n>'s id while citation-js writes the RIS: private-use
// characters, so no text of an entry can hold it.
const RIS_ID = (i: number): string => `\uE010${i}\uE011`;
const RIS_ID_LINE = /^ID {2}- \uE010(\d+)\uE011$/gm;

const APOSTROPHE_END = /['\u2019\u02BC]$/;

/** Whether `text` is not empty. */
const present = (text: unknown): text is string => typeof text === 'string' && text.trim() !== '';

/**
 * `name` with its particles written into the family and the given name, where
 * RIS has room for them: the non-dropping "von" before "Luxburg", and the
 * dropping "van" after "Ludwig". citation-js's RIS writer prints only `family`
 * and `given`, so a name that keeps its particle apart prints without it. A
 * particle the family already begins with ("van der" and "van der Walt", which
 * Crossref gives as one family) is not written twice. Anything that is not a
 * name object is returned as it is.
 */
function nameWithParticles(name: unknown): unknown {
  if (typeof name !== 'object' || name === null || Array.isArray(name)) return name;
  const { 'non-dropping-particle': before, 'dropping-particle': after, ...rest } = name as Record<string, unknown>;
  const family = rest['family'];
  if (present(before) && present(family)) {
    const lead = before.trim();
    const joint = APOSTROPHE_END.test(lead) ? '' : ' ';
    const has = family.length > lead.length && family.slice(0, lead.length).toLowerCase() === lead.toLowerCase()
      && (joint === '' || /\s/.test(family.charAt(lead.length)));
    if (!has) rest['family'] = `${lead}${joint}${family}`;
  }
  if (present(after)) rest['given'] = [rest['given'], after.trim()].filter(present).join(' ');
  return rest;
}

/**
 * `entry` as RIS is written from it: with `id` when given, its titles without
 * markup tags, and the particles of its names written into them. RIS has no
 * markup, so a title's tags (`<i>Planck</i>`) would be printed as text in a
 * reference manager. The names are new objects: the caller's entries are not
 * changed.
 */
function risItem(entry: object, id: string | undefined): object {
  const item: Record<string, unknown> = { ...entry };
  for (const field of TITLE_CSL_FIELDS) {
    if (typeof item[field] === 'string') item[field] = withoutTags(item[field]);
  }
  for (const field of CSL_NAME_VARIABLES) {
    const names = item[field];
    if (Array.isArray(names)) item[field] = names.map(nameWithParticles);
  }
  if (id !== undefined) item['id'] = id;
  return item;
}

/**
 * RIS (RIS2001, the spec reference managers read) for CSL-JSON `entries`; ''
 * for none. Each record's ID is its entry's `id` in full: citation-js cuts an
 * ID to 20 characters, which names a work by a key the paper does not use
 * (and gives two long keys with one opening the same ID), so it is given a
 * short stand-in and the real id is written afterwards.
 */
export function formatRis(entries: readonly object[]): string {
  if (entries.length === 0) return '';
  const ids = entries.map((e) => (e as { id?: unknown }).id);
  // The type is named, not guessed from the item's keys: an item with
  // `entities` would otherwise read as a Wikidata entity.
  const ris = new Cite(
    entries.map((e, i) => risItem(e, typeof ids[i] === 'string' && ids[i] !== '' ? RIS_ID(i) : undefined)),
    { forceType: '@csl/list+object' },
  ).format('ris', { spec: 'new', format: 'text' });
  return ris.replace(RIS_ID_LINE, (_line, i: string) => `ID  - ${String(ids[Number(i)])}`);
}

// =====================================================================
//   Public: renderStyle (CITE-02 / CITE-03 — generic N-style renderer)
// =====================================================================
/**
 * Render the supplied parsed entries as a reference list in the given
 * `style` using the bundled `templates/citation-styles/<style>.csl`.
 *
 * Supported styles: apa, mla, chicago-notes-bib, chicago-author-date,
 * ieee, ama, vancouver, harvard.
 *
 * Accepts the array returned from `parseBib`. Registration is memoized via
 * the registeredStyles Map (Pitfall 1 collision guard) so back-to-back
 * calls for the same style never throw "template already registered".
 *
 * DETERMINISTIC + OFFLINE: format:'text' + lang:'en-US' make citeproc use
 * the bundled en-US locale (no fetch) and emit byte-identical output for
 * identical input. The .csl is read via readFileSync — no render-time
 * network access (T-10-01-04).
 *
 * Throws a clear Error naming the missing path for an unknown style (no
 * silent empty output — T-10-01-01).
 */
export async function renderStyle(
  entries: Array<Record<string, unknown>>,
  style: string,
): Promise<string> {
  if (!Array.isArray(entries)) {
    throw new TypeError('renderStyle: input must be an array of parsed entries (from parseBib)');
  }
  ensureStyleTemplate(style);
  const cite = new Cite(entries, { forceType: '@csl/object' });
  return cite.format('bibliography', {
    format: 'text',
    template: `pensmith-${style}`,
    lang: 'en-US',
  });
}

// =====================================================================
//   Public: renderInText (REND-01 / Phase 13 — per-entry in-text renderer)
// =====================================================================
/**
 * Render the supplied parsed entries as an in-text citation in the given
 * `style` using the bundled `templates/citation-styles/<style>.csl`.
 *
 * This is the in-text SIBLING of renderStyle (which renders a full bibliography).
 * Pass ONE entry at a time to get a per-key in-text string that can be
 * substituted token-by-token into a document (Pitfall 1 guard — passing all
 * entries at once yields one combined string for the entire group). For a
 * single-entry group in numeric styles (IEEE, Vancouver, AMA) the result
 * is always [1] or "1" — correct for single-entry groups only. A whole
 * document renders through renderCitationsInDocument.
 *
 * Accepts the array returned from `parseBib` (or a one-element slice of it).
 * Registration is memoized via ensureStyleTemplate (Pitfall 2 collision guard).
 *
 * DETERMINISTIC + OFFLINE: format:'text' + lang:'en-US' (same as renderStyle).
 * No wall-clock, no fetch — byte-stable for identical input.
 *
 * Throws a clear TypeError on a non-array input (mirrors renderStyle's guard).
 */
export async function renderInText(
  entries: Array<Record<string, unknown>>,
  style: string,
): Promise<string> {
  if (!Array.isArray(entries)) {
    throw new TypeError('renderInText: input must be an array of parsed entries (from parseBib)');
  }
  ensureStyleTemplate(style);
  const cite = new Cite(entries, { forceType: '@csl/object' });
  return cite.format('citation', {
    format: 'text',
    template: `pensmith-${style}`,
    lang: 'en-US',
  });
}

// =====================================================================
//   Public: document-level citation rendering
// =====================================================================

export interface RenderedCitations {
  /**
   * One string per input citation, in order. For an in-text style this is the
   * text that replaces the citation. For a note style it is the note's text.
   */
  citations: string[];
  /**
   * For a note style, the text that stays in the running prose (the author's
   * name for a narrative citation, otherwise empty). Empty for in-text styles.
   */
  inline: string[];
  /** The reference list entries, in the order the style sorts them. */
  bibliography: string[];
  /** True when the style puts citations in footnotes (Chicago notes). */
  noteStyle: boolean;
}

// citeproc's marker for a citation that prints nothing (an author-only cite in
// a numeric style).
const NO_PRINTED_FORM = '[NO_PRINTED_FORM]';

function toCiteprocItem(it: CiteItem, extra: Record<string, unknown> = {}): Record<string, unknown> {
  const out: Record<string, unknown> = { id: it.key, ...extra };
  if (it.prefix) out['prefix'] = /\s$/.test(it.prefix) ? it.prefix : `${it.prefix} `;
  if (it.locator) {
    out['locator'] = it.locator;
    out['label'] = it.label ?? 'page';
  }
  if (it.suffix) out['suffix'] = it.suffix;
  if (it.suppressAuthor) out['suppress-author'] = true;
  return out;
}

/**
 * Render every citation in a document with ONE citeproc session, so numeric
 * styles number works by first appearance, repeated works keep their number,
 * note styles shorten repeated notes, and the reference list follows the
 * style's own order. Rendering citations one at a time gives every numeric
 * citation the number 1.
 *
 * A narrative citation renders like Pandoc's: the author in the prose and the
 * year (or note) after it; in a numeric style it renders as the number alone.
 *
 * The citations are read in the order they stand in, or in `reading.order`:
 * their indexes in the order Pandoc reads them, which numbers the works of a
 * numeric style and tells a first citation from a repeat. In a note style each
 * citation is a note of its own, except those that `reading.noteOf` puts in
 * one note: citations that follow one another in the reading order with the
 * same number there (a note the author wrote, which holds more than one) share
 * it, as Pandoc counts them; -1 is no note. What comes back is one string per
 * citation, in the order of `citations`.
 *
 * Throws when a cited key has no entry in `entries`.
 */
export function renderCitationsInDocument(
  entries: Array<Record<string, unknown>>,
  style: string,
  citations: ReadonlyArray<Pick<Citation, 'narrative' | 'items'>>,
  reading: { order?: readonly number[]; noteOf?: readonly number[] } = {},
): RenderedCitations {
  ensureStyleTemplate(style);
  const known = new Set(entries.map((e) => String(e['id'] ?? '')));
  for (const c of citations) {
    for (const it of c.items) {
      if (!known.has(it.key)) throw new Error(`no bibliography entry for cited key '${it.key}'`);
    }
  }
  const engine = plugins.config.get('@csl').engine(citeUtil.downgradeCsl(entries), `pensmith-${style}`, 'en-US', 'html');
  const noteStyle = engine.opt?.xclass === 'note';

  // A narrative citation becomes two citeproc citations: the author alone, and
  // the rest with the author suppressed.
  const list: Array<{ citationID: string; citationItems: unknown[]; properties: { noteIndex: number } }> = [];
  let noteIndex = 0;
  const order = reading.order ?? citations.map((_, i) => i);
  const noteOf = order.map((at) => reading.noteOf?.[at] ?? -1);
  order.forEach((at, i) => {
    const c = citations[at]!;
    const sharesNote = noteOf[i]! >= 0 && noteOf[i] === noteOf[i - 1];
    if (noteStyle && !sharesNote) noteIndex += 1;
    if (c.narrative) {
      const it = c.items[0]!;
      // The author part stays in the prose, so it is never a note itself.
      list.push({ citationID: `a${i}`, citationItems: [{ id: it.key, 'author-only': true }], properties: { noteIndex: 0 } });
      list.push({
        citationID: `c${i}`,
        citationItems: [toCiteprocItem(it, { 'suppress-author': true })],
        properties: { noteIndex },
      });
    } else {
      list.push({ citationID: `c${i}`, citationItems: c.items.map((it) => toCiteprocItem(it)), properties: { noteIndex } });
    }
  });

  const byId = new Map<string, string>();
  if (list.length > 0) {
    for (const [id, , text] of engine.rebuildProcessorState(list, 'html', [])) byId.set(id, text.trim());
  }
  const printed = (s: string | undefined): string => (s && s !== NO_PRINTED_FORM ? s : '');

  const rendered: string[] = [];
  const inline: string[] = [];
  order.forEach((at, i) => {
    const main = printed(byId.get(`c${i}`));
    const author = citations[at]!.narrative ? printed(byId.get(`a${i}`)) : '';
    if (noteStyle) {
      rendered[at] = main;
      inline[at] = author;
    } else {
      rendered[at] = author && main ? `${author} ${main}` : author || main;
      inline[at] = '';
    }
  });

  let bibliography: string[] = [];
  if (list.length > 0) {
    const bib = engine.makeBibliography();
    if (Array.isArray(bib)) bibliography = (bib[1] as string[]).map((e) => e.trim()).filter((e) => e.length > 0);
  }
  return { citations: rendered, inline, bibliography, noteStyle };
}

// =====================================================================
//   Public: style names and discipline defaults
// =====================================================================

/** The citation styles pensmith ships a CSL file for. */
export const SUPPORTED_STYLES: readonly string[] = Object.keys(STYLE_FILENAMES);

// Spellings a person might type or the intake clarifier offers.
// Every style's own key is one of them.
const STYLE_ALIASES: ReadonlyMap<string, string> = new Map([
  ...SUPPORTED_STYLES.map((s) => [s, s] as const),
  ['apa 7', 'apa'], ['apa7', 'apa'], ['apa 7th', 'apa'],
  ['mla 8', 'mla'], ['mla 9', 'mla'],
  ['chicago', 'chicago-notes-bib'], ['chicago nb', 'chicago-notes-bib'], ['chicago notes', 'chicago-notes-bib'],
  ['chicago notes-bibliography', 'chicago-notes-bib'], ['chicago notes bibliography', 'chicago-notes-bib'],
  ['chicago (notes-bibliography)', 'chicago-notes-bib'],
  ['chicago ad', 'chicago-author-date'], ['chicago author-date', 'chicago-author-date'],
  ['chicago author date', 'chicago-author-date'], ['chicago (author-date)', 'chicago-author-date'],
]);

// Words around a style's name that do not change the style, removed from the
// end one at a time: "APA (7th ed.)", "MLA 9th edition", "IEEE style",
// "Harvard referencing". Each CSL file follows the current edition.
const STYLE_NAME_TAILS: readonly RegExp[] = [
  /[\s.,;:]+$/,
  /\s*\((?:\d+(?:st|nd|rd|th)?\s*)?(?:ed\.?|edition)?\)$/,
  /\s+(?:ed\.?|edition)$/,
  /\s+(?:citation\s+)?(?:style|format|referencing)$/,
  /\s+\d+(?:st|nd|rd|th)?$/,
];

/**
 * The style key for a style name as a person writes it ("Chicago (Author-Date)",
 * "APA 7th edition", "IEEE style", "vancouver"), or null when pensmith has no
 * CSL file for it.
 */
export function normalizeStyleName(name: string): string | null {
  let key = name.trim().toLowerCase().replace(/,/g, ' ').replace(/\s+/g, ' ');
  for (;;) {
    const hit = STYLE_ALIASES.get(key);
    if (hit) return hit;
    // Remove one tail per round: the first pattern that matches.
    const re = STYLE_NAME_TAILS.find((r) => r.test(key));
    if (!re) return null;
    key = key.replace(re, '');
    if (key.length === 0) return null;
  }
}

type Presets = Record<string, Record<string, unknown> | undefined>;

/** templates/presets/disciplines.json (the one place presets are defined), or undefined when it cannot be read. */
function readPresets(): Presets | undefined {
  try {
    return JSON.parse(readFileGuardedSync(path.join(PKG_ROOT, 'templates', 'presets', 'disciplines.json'), 'utf8')) as Presets;
  } catch {
    return undefined;
  }
}

/** `presets`' own entry for `discipline` (never a prototype property such as `constructor`). */
const presetIn = (presets: Presets, discipline: string): Record<string, unknown> | undefined =>
  Object.hasOwn(presets, discipline) ? presets[discipline] : undefined;

/**
 * The preset of `discipline` itself; undefined when it has none (no
 * fallback to `other`) or the presets cannot be read.
 */
export function disciplinePresetOf(discipline: string): Record<string, unknown> | undefined {
  const presets = readPresets();
  return presets ? presetIn(presets, discipline) : undefined;
}

/**
 * The preset for a discipline slug, in any case. An unknown discipline uses
 * the `other` preset; undefined when the presets cannot be read.
 */
export function disciplinePreset(discipline: string): Record<string, unknown> | undefined {
  const presets = readPresets();
  return presets ? presetIn(presets, discipline.toLowerCase()) ?? presetIn(presets, 'other') : undefined;
}

/** The default citation style for a discipline slug (its preset's `defaultCitationStyle`), else APA. */
export function resolveStyleName(discipline: string): string {
  const style = disciplinePreset(discipline)?.['defaultCitationStyle'];
  return (typeof style === 'string' ? normalizeStyleName(style) : null) ?? 'apa';
}

// =====================================================================
//   Public: renderApa (locked Wave-0 contract — delegates to renderStyle)
// =====================================================================
/**
 * Render the supplied parsed entries as an APA-7 reference list using
 * the bundled apa.csl template.
 *
 * Accepts the array returned from `parseBib` (the Wave 0 test contract).
 * This is the LOCKED Wave-0 export: its name, async-ness, and single-array
 * argument signature are unchanged.
 *
 * H2 single-registration fix: the body delegates to renderStyle(entries,'apa')
 * after the array guard, so 'pensmith-apa' has exactly ONE registrar
 * (ensureStyleTemplate). Output is byte-identical to the previous
 * self-contained implementation — same apa.csl (via the 'apa'
 * STYLE_FILENAMES entry), same 'pensmith-apa' template name, same
 * format:'text' / lang:'en-US' options. Calling renderApa() and
 * renderStyle(entries,'apa') in one process no longer collides.
 *
 * The not-yet-present apa.csl case is handled inside ensureStyleTemplate,
 * which throws a clear Error naming the path (no silent empty output).
 */
export async function renderApa(entries: Array<Record<string, unknown>>): Promise<string> {
  if (!Array.isArray(entries)) {
    throw new TypeError('renderApa: input must be an array of parsed entries (from parseBib)');
  }
  return renderStyle(entries, 'apa');
}
