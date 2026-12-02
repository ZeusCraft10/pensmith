// bin/lib/page-metadata.ts — the work an HTML page says it is, from its own metadata.
//
// `pensmith add <url>` files the work a page is about. A page names other
// works too: references, a sidebar, a news item, each with a DOI anywhere in
// its text. So only the page's own citation metadata counts: the citation
// <meta> tags publishers write for indexers (citation_doi, dc.identifier,
// prism.doi and the like, in <head>) and the JSON-LD entities a page states at
// its top level (a ScholarlyArticle's identifier, never a work it cites).
// Titles are read the same way, so the caller can check the DOI's record is
// the page's work.

import { normalizeDoi } from './doi.js';

/** What a page's own metadata says it is: its DOIs (normalized, each once) and its titles. */
export interface PageWork {
  dois: string[];
  titles: string[];
}

// <meta> names that hold the page's own DOI, and its own title.
const DOI_META = new Set(['citation_doi', 'bepress_citation_doi', 'dc.identifier', 'dc.identifier.doi', 'dcterms.identifier', 'prism.doi', 'doi']);
const TITLE_META = new Set(['citation_title', 'dc.title', 'dcterms.title']);

// JSON-LD types a work's own record has; a WebPage, a Person or a site has none.
const WORK_TYPES = new Set([
  'scholarlyarticle', 'medicalscholarlyarticle', 'article', 'report', 'book', 'chapter', 'thesis', 'dataset',
  'creativework', 'publicationissue', 'publicationvolume', 'softwaresourcecode',
]);

const NAMED_ENTITY: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

/** `s` with the HTML character references an attribute may hold decoded. */
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITY[ref.toLowerCase()] ?? whole;
  });
}

/** The DOI a metadata value names ("10.x/y", "doi:10.x/y", a doi.org link, "info:doi/10.x/y"), or null. */
function doiOf(value: string): string | null {
  return normalizeDoi(value.trim().replace(/^(?:info:doi\/|urn:doi:)/i, ''));
}

/** Each <meta> tag's name (or property) and content, in order. */
function metaTags(head: string): Array<{ name: string; content: string }> {
  const out: Array<{ name: string; content: string }> = [];
  for (const tag of head.matchAll(/<meta\b([^>]*)>/gi)) {
    const attrs = new Map<string, string>();
    for (const a of tag[1]!.matchAll(/([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs.set(a[1]!.toLowerCase(), decodeEntities(a[2] ?? a[3] ?? a[4] ?? ''));
    }
    const name = attrs.get('name') ?? attrs.get('property');
    const content = attrs.get('content');
    if (name !== undefined && content !== undefined) out.push({ name: name.toLowerCase(), content });
  }
  return out;
}

/** The text values of a JSON-LD property: a string, or each string of an array. */
function texts(v: unknown): string[] {
  return (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string');
}

/** The DOIs a JSON-LD entity gives as its own: `doi`, `identifier` (text or a DOI PropertyValue), and doi.org links in `@id`, `sameAs` and `url`. */
function entityDois(e: Record<string, unknown>): string[] {
  const values = [...texts(e['doi']), ...texts(e['identifier'])];
  for (const id of Array.isArray(e['identifier']) ? e['identifier'] : [e['identifier']]) {
    if (id && typeof id === 'object' && /^doi$/i.test(String((id as Record<string, unknown>)['propertyID'] ?? ''))) {
      values.push(...texts((id as Record<string, unknown>)['value']));
    }
  }
  const links = [...texts(e['@id']), ...texts(e['sameAs']), ...texts(e['url'])].filter((u) => /^https?:\/\/(?:dx\.)?doi\.org\//i.test(u));
  return [...values, ...links].map(doiOf).filter((d): d is string => d !== null);
}

/** The top-level entities of the page's JSON-LD blocks (an @graph's members included), never the works they cite. */
function jsonLdEntities(html: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(m[1]!);
    } catch {
      continue;
    }
    for (const top of Array.isArray(parsed) ? parsed : [parsed]) {
      if (!top || typeof top !== 'object') continue;
      const graph = (top as Record<string, unknown>)['@graph'];
      const members = Array.isArray(graph) ? graph : [top];
      for (const e of members) if (e && typeof e === 'object') out.push(e as Record<string, unknown>);
    }
  }
  return out.filter((e) => texts(e['@type']).some((t) => WORK_TYPES.has(t.toLowerCase())));
}

/** The DOIs and titles the page at `html` gives as its own. */
export function pageWork(html: string): PageWork {
  // The citation <meta> tags of <head>; a page's body can hold others' (microdata of a reference list).
  const headEnd = html.search(/<\/head\s*>/i);
  const head = headEnd < 0 ? html : html.slice(0, headEnd);
  const dois: string[] = [];
  const titles: string[] = [];
  const addTitle = (t: string): void => {
    const plain = t.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
    if (plain && !titles.includes(plain)) titles.push(plain);
  };
  for (const { name, content } of metaTags(head)) {
    if (DOI_META.has(name)) {
      const doi = doiOf(content);
      if (doi && !dois.includes(doi)) dois.push(doi);
    } else if (TITLE_META.has(name)) {
      addTitle(content);
    }
  }
  for (const e of jsonLdEntities(html)) {
    for (const doi of entityDois(e)) if (!dois.includes(doi)) dois.push(doi);
    for (const t of [...texts(e['headline']), ...texts(e['name'])]) addTitle(decodeEntities(t));
  }
  return { dois, titles };
}
