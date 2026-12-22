// bin/lib/source-kind.ts — what `pensmith add <source>` takes a source for.
//
// One reading of the word typed after `add`, in the order add tries them. add
// acts on it, and the dry run names from it what add would contact, so the
// account cannot say one thing while the command does another.
//
//   a DOI          looked up at the registries Pass 1 asks; a DOI arXiv itself
//                  registers is arXiv's own record
//   an arXiv ID    arXiv, as a bare ID or the link to its abstract page
//   a link         the page, and any host it redirects to
//   a file         a .bib or .json file (a bibliography or CSL-JSON items), or
//                  any other file or name ending in .pdf, read as a PDF
//   anything else  nothing add can use

import { existsSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { arxivFromDoi, bareArxivId, normalizeDoi } from './doi.js';

export type SourceKind =
  /** `doi` is the DOI as normalised; `arxiv` is whether arXiv registers it. */
  | { kind: 'doi'; doi: string; arxiv: boolean }
  /** `link` is whether the ID came from the link to its abstract page rather than as a bare ID. */
  | { kind: 'arxiv'; id: string; link: boolean }
  | { kind: 'url'; host: string | null }
  | { kind: 'bib' }
  | { kind: 'csl' }
  | { kind: 'pdf' }
  | { kind: 'unknown' };

/** True for an http(s) URL — a URL ending in .pdf must not be read as a local file. */
function isHttpUrl(s: string): boolean {
  return /^https?:\/\//i.test(s.trim());
}

/** The host a link names, or null for one that does not parse. */
function hostOf(url: string): string | null {
  try {
    return new URL(url.trim()).host || null;
  } catch {
    return null;
  }
}

/**
 * What `source` is, as add reads it, in add's order: a DOI; a link (an arXiv
 * abstract page is its arXiv ID); a file that exists or whose name ends in
 * .pdf, .bib or .json, by its extension; a bare arXiv ID. Reads the folder,
 * for a file that exists, and nothing else.
 */
export function classifySource(source: string): SourceKind {
  const doi = normalizeDoi(source);
  if (doi !== null) return { kind: 'doi', doi, arxiv: arxivFromDoi(doi) !== null };

  if (isHttpUrl(source)) {
    const abs = /arxiv\.org\/abs\/([^\s?#]+)/i.exec(source)?.[1];
    if (abs && bareArxivId(abs)) return { kind: 'arxiv', id: abs, link: true };
    return { kind: 'url', host: hostOf(source) };
  }

  const ext = extname(source).toLowerCase();
  if (existsSync(resolve(source)) || ext === '.pdf' || ext === '.bib' || ext === '.json') {
    return ext === '.bib' ? { kind: 'bib' } : ext === '.json' ? { kind: 'csl' } : { kind: 'pdf' };
  }

  return bareArxivId(source) ? { kind: 'arxiv', id: source, link: false } : { kind: 'unknown' };
}
