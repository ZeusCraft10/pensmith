// bin/lib/sources/pubmed.ts — PubMed E-utilities adapter (RSCH-03, RSCH-04, T-3-13).
//
// Endpoints (two-step search, single-step fetchById):
//   search step 1: GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=<encoded>&retmode=json&retmax=20
//                  -> .esearchresult.idlist: string[] of PMIDs
//   search step 2: GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=<csv>&retmode=json
//                  -> .result.<pmid> objects
//   fetchById:     GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=<pmid>&retmode=json
//
// PubMed authors come as a surname and initials, "Wakefield AJ" (no comma);
// author-normalize.ts parsePubmedName reads them as family "Wakefield", given
// "A. J.". A collective author is kept whole.
//
// RESEARCH pitfall: pubdate is a loose string like "2019 Jul" or "2020 May 12".
// Year extraction = first 4-digit token only.
//
// For an article not in English, `title` is PubMed's English translation in
// brackets ("[Validation of SHI Claims Data …]."), and `vernaculartitle` the
// title it was published under, which Crossref and every reference list give.
// That title is the work's; the translation is kept as an alternative title.

import { fetch as httpFetch } from '../http.js';
import { withCitekey } from '../citekey.js';
import { displayName, parsePubmedName, presentNames } from '../author-normalize.js';
import { normalizePmcid } from '../doi.js';
import type { CslName, SourceCandidate } from '../schemas/source-candidate.js';
import { askRegistry, askSearch, definedFields, firstString, RETRACTION_STATUS_FETCH, unavailable, type Lookup, type WorkName, type WorkRecord } from './work-record.js';

const BASE = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';

interface PubmedAuthor {
  name?: string;
  authtype?: string;
}
interface PubmedArticleId {
  idtype?: string;
  value?: string;
}
interface PubmedRecord {
  uid?: string;
  title?: string;
  authors?: PubmedAuthor[];
  pubdate?: string;
  epubdate?: string;
  source?: string;
  fulljournalname?: string;
  volume?: string;
  issue?: string;
  pages?: string;
  articleids?: PubmedArticleId[];
  /** The title in the article's own language, when PubMed's `title` is an English translation. */
  vernaculartitle?: string;
  /** Set instead of the fields above when the PMID does not exist. */
  error?: string;
}

function parseYear(pubdate: string | undefined): number | undefined {
  if (!pubdate) return undefined;
  const m = pubdate.match(/(\d{4})/);
  if (!m || !m[1]) return undefined;
  const y = Number(m[1]);
  return y >= 1800 && y <= 2100 ? y : undefined;
}

// PubMed prints "[Formula: see text]" where a title holds a formula it cannot
// set, and keeps its full stop after it. Crossref has the formula itself, and a
// reference list has no use for the marker. The run of whitespace before it is
// read from its start only, so a long run is read once.
const FORMULA_MARKER = /(?<!\s)\s*\[Formula: see text\](?=\.?$)/;

/**
 * The text and the closing full stop of a title that is wholly one bracketed
 * phrase, which is PubMed's sign of a translation ("[State of …]."), or null.
 * The opening bracket must close at the title's last bracket: "[18F]FDG uptake
 * in tumours [corrected]." starts and ends with a bracket and is no translation,
 * and neither is a title that is only the marker of a formula.
 */
function bracketedTranslation(printed: string): { text: string; stop: string } | null {
  const m = /^(\[[\s\S]+\])(\.?)$/.exec(printed);
  if (!m) return null;
  const whole = m[1]!;
  let depth = 0;
  for (let i = 0; i < whole.length; i++) {
    if (whole[i] === '[') depth++;
    else if (whole[i] === ']' && --depth === 0 && i < whole.length - 1) return null;
  }
  const text = whole.slice(1, -1).trim();
  if (depth !== 0 || !/[\p{L}\p{N}]/u.test(text) || /^Formula: see text$/i.test(text)) return null;
  return { text, stop: m[2]! };
}

/**
 * The article's title without the marker of a formula, and the other titles
 * Pass 1 accepts for it (`alternatives`). An article not in English has
 * PubMed's English translation in brackets in its place ("[Validation of SHI
 * Claims Data …]."): when it also has the title the article was published
 * under, that is the title and the translation an alternative one; otherwise the
 * translation is all there is, and its brackets are PubMed's, not the title's.
 * A title the marker was taken from stays an alternative as PubMed prints it,
 * since a PubMed export holds it that way and PubMed is the registry such an
 * entry is checked against.
 */
function titlesOf(rec: PubmedRecord): { title: string; alternatives: string[] } {
  const printed = String(rec.title ?? '').trim();
  const own = String(rec.vernaculartitle ?? '').trim();
  const translated = bracketedTranslation(printed);
  const withOwn = translated !== null && own !== '';
  const read = withOwn ? own : translated ? `${translated.text}${translated.stop}` : printed;
  const title = withoutFormulaMarker(read);
  const alternatives = [...(withOwn ? [translated.text] : []), ...(title !== read ? [read] : [])];
  return { title, alternatives };
}

/** `title` without a trailing formula marker, unless that leaves no word. */
function withoutFormulaMarker(title: string): string {
  const bare = title.replace(FORMULA_MARKER, '');
  return /[\p{L}\p{N}]/u.test(bare) ? bare : title;
}

/** The article ID of type `idtype` ('doi', 'pmc'), or undefined. */
function articleId(rec: PubmedRecord, idtype: string): string | undefined {
  for (const id of rec.articleids ?? []) {
    if (id.idtype === idtype && typeof id.value === 'string' && id.value) return id.value;
  }
  return undefined;
}

/** A PubMed author as a CSL name: a collective name whole, a person as surname and initials. */
function cslName(a: PubmedAuthor): CslName | null {
  const name = String(a.name ?? '').trim();
  if (!name) return null;
  return a.authtype === 'CollectiveName' ? { literal: name } : parsePubmedName(name);
}

function toCandidate(rec: PubmedRecord): SourceCandidate | null {
  const pmid = rec.uid;
  if (!pmid) return null;
  const { title } = titlesOf(rec);
  if (!title) return null;

  const names = presentNames((rec.authors ?? []).map(cslName));
  if (names.length === 0) return null;
  const authors = names.map(displayName);

  const year = parseYear(rec.pubdate);
  const doi = articleId(rec, 'doi');
  const pmcid = normalizePmcid(articleId(rec, 'pmc') ?? '');

  return withCitekey({
    source: 'pubmed',
    id: pmid,
    doi,
    title,
    authors,
    names,
    year,
    pmid,
    ...(pmcid ? { pmcid } : {}),
    csl_type: 'article-journal',
    ...definedFields({
      // NLM adds a place to some journal names ("Lancet (London, England)").
      container_title: firstString(rec.fulljournalname?.replace(/\s*\([^()]*\)\s*$/, '')) ?? firstString(rec.source),
      volume: firstString(rec.volume),
      issue: firstString(rec.issue),
      page: firstString(rec.pages),
    }),
    retracted: false,
    last_verified: new Date().toISOString(),
    raw: rec,
  });
}

interface EsearchResponse {
  esearchresult?: { idlist?: string[] };
}
interface EsummaryResponse {
  result?: Record<string, unknown> & { uids?: string[] };
}

function recordsFromEsummary(body: EsummaryResponse, ids: string[]): PubmedRecord[] {
  const result = body.result ?? {};
  const records: PubmedRecord[] = [];
  for (const id of ids) {
    const rec = result[id];
    if (rec && typeof rec === 'object') {
      records.push(rec as PubmedRecord);
    }
  }
  return records;
}

export async function search(
  query: string,
  opts: { limit?: number } = {},
): Promise<SourceCandidate[]> {
  const limit = opts.limit ?? 20;
  // Two-step request via the chokepoint.
  const esearchUrl = `${BASE}/esearch.fcgi?db=pubmed&term=${encodeURIComponent(query)}&retmode=json&retmax=${limit}`;
  const idlist = await askSearch('PubMed', esearchUrl, { source: 'pubmed' }, (res) => {
    const ids = (JSON.parse(res.body) as EsearchResponse | null)?.esearchresult?.idlist;
    return Array.isArray(ids) ? ids : null;
  });
  if (idlist.length === 0) return [];
  const esummaryUrl = `${BASE}/esummary.fcgi?db=pubmed&id=${encodeURIComponent(idlist.join(','))}&retmode=json`;
  return askSearch('PubMed', esummaryUrl, { source: 'pubmed' }, (res) => {
    const body = JSON.parse(res.body) as EsummaryResponse | null;
    return body?.result ? recordsFromEsummary(body, idlist).map(toCandidate).filter((c): c is SourceCandidate => c !== null) : null;
  });
}

/**
 * The PubMed article with `pmid` as a research candidate, read as search()
 * reads an esummary record, or null when there is none or PubMed could not be
 * asked. Pass 1 does not use this: it asks lookupPmid, which tells "no such
 * paper" from "no answer".
 */
export async function fetchById(pmid: string): Promise<SourceCandidate | null> {
  const url = `${BASE}/esummary.fcgi?db=pubmed&id=${encodeURIComponent(pmid)}&retmode=json`;
  try {
    const res = await httpFetch(url, { source: 'pubmed' });
    if (res.status !== 200) return null;
    const body = typeof res.body === 'string' ? (JSON.parse(res.body) as unknown) : res.body;
    const first = recordsFromEsummary(body as EsummaryResponse, [pmid])[0];
    return first ? toCandidate(first) : null;
  } catch {
    return null;
  }
}

/** A PubMed author: "Vaswani A" (surname, then initials) or a collective name. */
function pubmedName(a: PubmedAuthor): WorkName | null {
  const name = String(a.name ?? '').trim();
  if (!name) return null;
  return a.authtype === 'CollectiveName' ? { literal: name } : { text: name };
}

/**
 * Ask PubMed for the article with `pmid`. esummary answers an unknown PMID
 * with an `error` entry under that PMID, which is not_found. A top-level
 * `error` is about the request (a rate limit, a refused parameter), not the
 * PMID, so it is unavailable like any other failure.
 */
export async function lookupPmid(pmid: string): Promise<Lookup> {
  const url = `${BASE}/esummary.fcgi?db=pubmed&id=${encodeURIComponent(pmid)}&retmode=json`;
  return askRegistry('PubMed', url, { source: 'pubmed', ...RETRACTION_STATUS_FETCH }, (res) => {
    if (res.status !== 200) return null;
    const body = JSON.parse(res.body) as EsummaryResponse & { error?: string };
    if (typeof body.error === 'string') return unavailable('PubMed', body.error.slice(0, 120));
    const rec = recordsFromEsummary(body, [pmid])[0];
    if (rec?.error) return { kind: 'not_found', registry: 'PubMed', authoritative: true };
    if (!rec) return null;
    const { title, alternatives } = titlesOf(rec);
    if (!title) return null;
    const years = [parseYear(rec.pubdate), parseYear(rec.epubdate)].filter((y): y is number => y !== undefined);
    const record: WorkRecord = {
      registry: 'PubMed',
      title,
      ...(alternatives.length > 0 ? { altTitles: alternatives } : {}),
      authors: (rec.authors ?? []).map(pubmedName).filter((n): n is WorkName => n !== null),
      years: [...new Set(years)],
      venues: [rec.fulljournalname, rec.source].filter((v): v is string => typeof v === 'string' && v.trim() !== ''),
      journalArticle: true,
      raw: rec,
    };
    const doi = articleId(rec, 'doi');
    if (doi) record.doi = doi;
    return { kind: 'found', registry: 'PubMed', record };
  });
}
