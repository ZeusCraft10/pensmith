// bin/lib/library.ts — the paper's canonical bibliographic store.
//
// .paper/LIBRARY.json holds every work the paper may cite as a CSL-JSON item
// (bin/lib/schemas/library.ts). CITATIONS.bib and CITATIONS.ris are views of
// it, written in the same locked step as LIBRARY.json itself, so research,
// add and revise --research never rewrite the bibliography by hand.
//
// A work is found by its identifiers (bin/lib/library-item.ts), so a work
// research finds again, or the user adds again, keeps the citekey it was given
// the first time; a new work gets a key no other work has had. Nothing here
// removes a work, so a citekey a draft cites never comes to name another one.
// An identifier both records own joins them; one only a record declares (the
// DOI an arXiv submitter typed) joins them only when their titles or authors
// agree, so a wrong DOI typed there does not merge the preprint into another work;
// and an abstract or open-access link moves from one record to another only when
// both own an identifier or their whole titles agree (a shared surname is not enough).
//
// CITATIONS.bib is the file verify checks, and a person may edit it or an
// older pensmith may have written it. Before each write, any entry that is not
// what the library would write (an edited entry, or one the library does not
// hold) is read in as it is, and from then on written back byte for byte. So
// no entry, field or retraction flag is lost, and nothing verify checked is
// re-rendered.
//
// Every write goes through updateLibrary: one lock on LIBRARY.json for the
// read, the change and the three writes.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { ZodIssue } from 'zod';
import { atomicWriteFile, readFileGuarded, readFileOrNullSync } from './atomic-write.js';
import { withLock } from './lock.js';
import { loadAndMigrate, migrateValue, type Migration } from './migrations/loader.js';
import { migrateWithReport as v1ToV2WithReport, type LeftOut } from './migrations/library/v1_to_v2.js';
import { paperDir } from './paths.js';
import { printableLine } from './printable.js';
import { generateCitekey } from './citekey.js';
import { freeCitekey, isCollisionKeyOf, itemBibtex, libraryBibtex, splitBibtex, type BibBlock } from './bibtex-write.js';
import { libraryRis } from './ris-write.js';
import { candidateFamilies, candidateKeys, identityKeys, itemFamilies, itemFromBibEntry, itemFromCandidate, itemIdentities, itemKeys, printsInvalidDoi, type Keys } from './library-item.js';
import { arxivFromLink, bareArxivId } from './doi.js';
import { escapeRe } from './citation-grammar.js';
import { parseBibForPass1, type Bib } from './verify/pass1.js';
import { sameWholeTitle } from './verify/work-match.js';
import { canonicalJson } from './verify/verification-record.js';
import { isRegistryRecord, printSameDoi, withRegistryFields } from './sources/registry-fields.js';
import {
  CURRENT_LIBRARY_VERSION,
  LibraryItemSchema,
  Schema as LibrarySchema,
  type Library,
  type LibraryItem,
  type Provenance,
} from './schemas/library.js';
import type { SourceCandidate } from './schemas/source-candidate.js';

export type { Library, LibraryItem } from './schemas/library.js';

/** The library's migrations; `leftOut` gathers the v1 entries the v1 migration left out. */
function migrationsInto(leftOut: LeftOut[] = []): Record<number, Migration> {
  return {
    1: (v) => {
      const r = v1ToV2WithReport(v);
      leftOut.push(...r.leftOut);
      return r.library;
    },
  };
}

const LIBRARY_SCHEMA = { schema: LibrarySchema, schemaName: 'library', currentVersion: CURRENT_LIBRARY_VERSION } as const;

/** .paper/LIBRARY.json under the project at `root`. */
export function libraryFile(root: string): string {
  return join(paperDir(root), 'LIBRARY.json');
}

/** A library with no works. */
export function emptyLibrary(): Library {
  return { $schemaVersion: CURRENT_LIBRARY_VERSION, entries: [], bibtex_preamble: [] };
}

function isMissing(err: unknown): boolean {
  const e = err as NodeJS.ErrnoException & { cause?: NodeJS.ErrnoException };
  return e?.code === 'ENOENT' || e?.cause?.code === 'ENOENT';
}

/** The library in `file`; `leftOut` gathers the v1 entries a migration left out. */
async function readFrom(file: string, leftOut: LeftOut[] = []): Promise<Library> {
  try {
    return (await loadAndMigrate({ file, ...LIBRARY_SCHEMA, migrations: migrationsInto(leftOut) })) as Library;
  } catch (err) {
    if (isMissing(err)) return emptyLibrary();
    throw err;
  }
}

/**
 * The library of the project at `root`, migrated to the current version in
 * memory (the file is upgraded at the next write). A project with no
 * LIBRARY.json has an empty library. A newer version on disk throws
 * ForwardIncompatError rather than being misread.
 */
export async function loadLibrary(root: string): Promise<Library> {
  return readFrom(libraryFile(root));
}

/** loadLibrary, synchronously, for readers that cannot wait; null when the file cannot be read. */
export function readLibrarySync(root: string): Library | null {
  const file = libraryFile(root);
  if (!existsSync(file)) return emptyLibrary();
  const text = readFileOrNullSync(file, 'utf8');
  if (text === null) return null;
  try {
    return migrateValue(JSON.parse(text), { ...LIBRARY_SCHEMA, migrations: migrationsInto() }).value as Library;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Reading CITATIONS.bib back in.
// ---------------------------------------------------------------------------

/** The blocks of a bibliography that are not entries, which the library writes back first. */
const KEPT_BLOCKS: ReadonlySet<string> = new Set(['string', 'preamble', 'comment', 'text']);

/**
 * A bibliography's text with LF line endings, its blocks (splitBibtex), and
 * its @string and @preamble blocks, which an entry may use, as blocks and
 * joined as one text. A checkout with CRLF line endings (git's autocrlf)
 * holds the same entries the library wrote; compared byte for byte, every
 * one would read as edited.
 */
function readBlocks(raw: string): { text: string; blocks: BibBlock[]; macroBlocks: BibBlock[]; macroText: string } {
  const text = raw.replace(/\r\n?/g, '\n');
  const blocks = splitBibtex(text);
  const macroBlocks = blocks.filter((b) => b.type === 'string' || b.type === 'preamble');
  return { text, blocks, macroBlocks, macroText: macroBlocks.map((b) => b.text.trim()).join('\n') };
}

/** Parse one entry's `text` on its own, after the file's @string and @preamble blocks (`macroText`) it may use. */
const parseAlone = (macroText: string, text: string): Promise<Bib> => parseBibForPass1(`${macroText}\n${text}\n`);

/**
 * Read into `lib` every entry of `bibText` that is not what the library would
 * write for its key, keeping the entry's text. An edited entry replaces the
 * item under its key; the item's library-only data (abstract, open-access
 * link, the identifiers it was found by) is kept when the entry still names
 * the same work. Returns the keys read in.
 */
async function readInBibliography(lib: Library, rawBibText: string, at: string): Promise<string[]> {
  const { text: bibText, blocks, macroText } = readBlocks(rawBibText);
  if (bibText.trim() === '') return [];
  // @comment blocks (JabRef keeps its metadata in one) and other text between
  // entries are kept beside the @string and @preamble blocks, written first.
  lib.bibtex_preamble = blocks.filter((b) => KEPT_BLOCKS.has(b.type)).map((b) => b.text.trim());
  // A key given twice is read as Pass 1 reads it: the last entry counts, for
  // its text and its CSL alike. (An import refuses a file that gives one key
  // to two works: importBibliography.)
  const entries = new Map(blocks.filter((b) => b.key !== '').map((b) => [b.key, b.text.trim()]));
  const index = new Map(lib.entries.map((e, i) => [e.id, i]));
  const changed = [...entries].filter(([key, text]) => {
    const i = index.get(key);
    return i === undefined || itemBibtex(lib.entries[i]!) !== text;
  });
  if (changed.length === 0) return [];

  // One unreadable entry stops citation-js reading the file; each changed
  // entry is then read on its own, and one that still cannot be read is kept
  // as text alone (verify reports the file as unreadable).
  const bib = await parseBibForPass1(bibText).catch(() => null);
  for (const [key, text] of changed) {
    const parsed = bib ?? await parseAlone(macroText, text).catch(() => null);
    const csl = parsed?.entries.get(key);
    const fields = parsed?.fields.get(key);
    const i = index.get(key);
    const prior = i === undefined ? undefined : lib.entries[i]!;
    const item = itemFromBibEntry(key, text, csl, fields, prior?.custom.added_at ?? at, { source: 'CITATIONS.bib', at });
    if (prior) {
      item.custom.provenance = [...prior.custom.provenance, ...item.custom.provenance];
      const ids = itemIdentities(prior);
      if (item.custom.identities.some((k) => ids.includes(k))) {
        item.custom.identities = [...new Set([...item.custom.identities, ...ids])];
        if (prior.abstract && !item.abstract) item.abstract = prior.abstract;
        if (prior.custom.oa_pdf_url) item.custom.oa_pdf_url = prior.custom.oa_pdf_url;
        if (prior.custom.local_text) item.custom.local_text = prior.custom.local_text;
      }
      lib.entries[i!] = item;
    } else {
      index.set(key, lib.entries.length);
      lib.entries.push(item);
    }
  }
  return changed.map(([key]) => key);
}

/**
 * Change the library of the project at `root`: under one lock, read it (and
 * read in any CITATIONS.bib entry it would not write itself), let `fn` change
 * it, then write LIBRARY.json, CITATIONS.bib and CITATIONS.ris from it.
 */
export async function updateLibrary<T>(root: string, fn: (lib: Library, at: string) => T | Promise<T>): Promise<T> {
  const file = libraryFile(root);
  const paper = paperDir(root);
  const bibPath = join(paper, 'CITATIONS.bib');
  return withLock(file, async () => {
    const leftOut: LeftOut[] = [];
    const lib = await readFrom(file, leftOut);
    const at = new Date().toISOString();
    const bibText = existsSync(bibPath) ? await readFileGuarded(bibPath, 'utf8') : '';
    await readInBibliography(lib, bibText, at);
    const result = await fn(lib, at);
    const valid = validLibrary(lib);
    // LIBRARY.json first: if the views are not written, the next write
    // writes them from it.
    await atomicWriteFile(file, JSON.stringify(valid, null, 2) + '\n');
    await atomicWriteFile(bibPath, libraryBibtex(valid));
    await atomicWriteFile(join(paper, 'CITATIONS.ris'), libraryRis(valid));
    if (leftOut.length > 0) {
      process.stderr.write(
        `pensmith: WARN — LIBRARY.json was upgraded, leaving out ${leftOut.length} source(s) with no DOI, arXiv ID, ` +
        `PubMed ID or ISBN, which nothing could verify (they were not in CITATIONS.bib either): ` +
        `${leftOut.map((l) => `${printableLine(l.citekey)} ("${printableLine(l.title)}")`).join(', ')}. Their keys are not given to other works.\n`,
      );
    }
    return result;
  });
}

/** An item the library cannot hold, because one of its fields has a shape the schema refuses. */
export class LibraryShapeError extends Error {
  constructor(readonly key: string, readonly field: string, problem: string) {
    super(`could not store ${printableLine(key)}: its ${printableLine(field)} is ${problem}`);
    this.name = 'LibraryShapeError';
  }
}

const SCHEMA_KINDS: Readonly<Record<string, string>> = {
  string: 'text', array: 'a list', object: 'a record', number: 'a number', boolean: 'true or false', null: 'null',
};

/** What a schema issue says about the value, in a few words: "a list, not text", "empty". */
function problemOf(issue: ZodIssue): string {
  if (issue.code === 'invalid_type') {
    return issue.received === 'undefined'
      ? 'missing'
      : `${SCHEMA_KINDS[issue.received] ?? issue.received}, not ${SCHEMA_KINDS[issue.expected] ?? issue.expected}`;
  }
  if (issue.code === 'too_small' && issue.type === 'string') return 'empty';
  return printableLine(issue.message);
}

/**
 * The schema's first complaint about the item `key`, as a LibraryShapeError
 * that names the field, where `path` (the issue's, from the item on) reaches
 * one. An issue about the item as a whole names no field, so it stays as it is.
 */
function shapeError(key: string, issue: ZodIssue, path: ReadonlyArray<string | number>): LibraryShapeError | null {
  return path.length === 0 ? null : new LibraryShapeError(key, path.join('.'), problemOf(issue));
}

/** `lib` as the schema holds it; an item with a field of the wrong shape throws LibraryShapeError, naming it. */
function validLibrary(lib: Library): Library {
  const parsed = LibrarySchema.safeParse(lib);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const [head, index, ...path] = issue?.path ?? [];
  const item = head === 'entries' && typeof index === 'number' ? lib.entries[index] : undefined;
  throw (issue && item ? shapeError(item.id, issue, path) : null) ?? parsed.error;
}

/** Every key a new work may not be given, lowercased: the library's, and those it retired. */
function takenKeys(lib: Library): Set<string> {
  return new Set([...lib.entries.map((e) => e.id), ...(lib.retired_keys ?? [])].map((k) => k.toLowerCase()));
}

// ---------------------------------------------------------------------------
// Merging research candidates by identifier.
// ---------------------------------------------------------------------------

/**
 * Which record of a work the library takes its metadata from when several
 * sources return it, best first, after the discipline's own preference
 * (templates/presets/disciplines.json `sourcePreference`). Registries with
 * structured names and journal data come before display-name sources.
 */
const DEFAULT_SOURCE_ORDER: readonly string[] = ['crossref', 'pubmed', 'zotero-mcp', 'openalex', 'semanticscholar', 'arxiv', 'unpaywall'];

function sourceRank(preference: readonly string[]): (source: string) => number {
  const order = [...preference, ...DEFAULT_SOURCE_ORDER.filter((s) => !preference.includes(s))];
  return (source) => {
    const i = order.indexOf(source);
    return i === -1 ? order.length : i;
  };
}

export interface MergeOptions {
  /** The discipline's source preference, most trusted first. */
  preference?: readonly string[];
  /** Recorded once for each work merged, beside the registries it came from. */
  via?: Omit<Provenance, 'at'>;
}

export interface MergedWork {
  /** The key the work is cited by. */
  citekey: string;
  /** Whether the library already held the work. */
  status: 'added' | 'existing';
  title: string;
  /** The candidates that are this work. */
  candidates: SourceCandidate[];
}

export interface MergeResult {
  works: MergedWork[];
  /** Candidates with no DOI, arXiv ID, PMID, PMC ID or ISBN: nothing could verify them, so none is stored. */
  skipped: SourceCandidate[];
}

/**
 * What a record is known by (its keys), and what two records are compared by
 * when only a key one of them declares joins them.
 */
interface Known extends Keys {
  title: string;
  /**
   * The families of its authors (or editors). Read only when a declared key
   * joins two records whose titles differ, so a long author list is read
   * for the few records that need it.
   */
  families: () => readonly string[];
}

const lazy = (read: () => readonly string[]): (() => readonly string[]) => {
  let value: readonly string[] | undefined;
  return () => (value ??= read());
};

const knownCandidate = (c: SourceCandidate): Known => ({ ...candidateKeys(c), title: c.title, families: lazy(() => candidateFamilies(c)) });
const knownItem = (item: LibraryItem): Known => ({ ...itemKeys(item), title: item.title, families: lazy(() => itemFamilies(item)) });

/**
 * Whether two records that share a key only one of them declares are one work:
 * their whole titles agree, or they have an author in common. An arXiv
 * submitter's typed DOI is a claim: another work's DOI typed there must not
 * merge the preprint into that work, give it the preprint's abstract, or stop
 * the real DOI being added.
 */
function declaredKeyAgrees(a: Known, b: Known): boolean {
  if (sameWholeTitle(a.title, b.title)) return true;
  const theirs = b.families();
  return a.families().some((f) => theirs.includes(f));
}

/** Whether two records both own a key. */
const ownShared = (a: Known, b: Known): boolean => a.own.some((k) => b.own.includes(k));

/**
 * Whether two records are one work: a key both own joins them as it stands,
 * and a key either declares only when the two agree (declaredKeyAgrees).
 */
function sameWork(a: Known, b: Known): boolean {
  return ownShared(a, b) || (a.all.some((k) => b.all.includes(k)) && declaredKeyAgrees(a, b));
}

/**
 * Whether `b`'s abstract and open-access link may go into `a`'s work: the two
 * are one work, and either both own a key, so both registries say the work is
 * theirs, or their whole titles agree. A shared author joins records that
 * share a declared key, but a common surname is not proof that `b`'s text is
 * `a`'s.
 */
function sharesText(a: Known, b: Known): boolean {
  return ownShared(a, b) || (sameWork(a, b) && sameWholeTitle(a.title, b.title));
}

interface Group {
  /** The group's candidates, each with what it is known by. */
  members: Array<{ c: SourceCandidate; known: Known }>;
  /** Every key a member answers to, in first-seen order. */
  keys: string[];
}

const candidatesOf = (g: Group): SourceCandidate[] => g.members.map((m) => m.c);

/**
 * The candidates with no identifier, which nothing could verify, and the rest
 * grouped as one work for each set that shares an identifier (sameWork), in
 * first-seen order.
 */
function partitionByIdentity(candidates: SourceCandidate[]): { groups: Group[]; skipped: SourceCandidate[] } {
  const groups: Group[] = [];
  const skipped: SourceCandidate[] = [];
  for (const c of candidates) {
    const known = knownCandidate(c);
    if (known.all.length === 0) {
      skipped.push(c);
      continue;
    }
    // Only a group that has one of the candidate's keys can hold its work: the
    // keys spare comparing the candidate with every member of every group.
    const hits = groups.filter((g) => g.keys.some((k) => known.all.includes(k)) && g.members.some((m) => sameWork(m.known, known)));
    const into = hits[0] ?? { members: [], keys: [] };
    if (!hits[0]) groups.push(into);
    for (const other of hits.slice(1)) {
      into.members.push(...other.members);
      into.keys.push(...other.keys);
      groups.splice(groups.indexOf(other), 1);
    }
    into.members.push({ c, known });
    into.keys = [...new Set([...into.keys, ...known.all])];
  }
  return { groups, skipped };
}

/**
 * One candidate for a group: the preferred source's record, with an abstract
 * or open-access link another record of the work has, retracted if any record
 * says so, and the other records' identifiers and sources kept as
 * also_known_as and merged_from. Only the preferred record's own identifiers
 * are printed. Text comes only from a record that shares it with the preferred
 * one (sharesText), never from one that only a declared key and a shared
 * author tied to it.
 */
function mergedCandidate(g: Group, rank: (s: string) => number): SourceCandidate {
  const members = [...g.members].sort((a, b) => rank(a.c.source) - rank(b.c.source));
  const preferred = members[0]!;
  // A DOI's registry holds the record Pass 1 checks the entry against, so when
  // the group has it for the DOI the preferred record prints, its fields are
  // the work's. (A record that only names the DOI is the preprint's: it prints
  // its own identifiers and is checked against its own registry.)
  const registry = isRegistryRecord(preferred.c) ? undefined : members.find((m) => isRegistryRecord(m.c) && printSameDoi(preferred.c, m.c));
  const base: SourceCandidate = registry ? withRegistryFields(preferred.c, registry.c) : { ...preferred.c };
  if (members.length === 1) return base;
  const ordered = members.map((m) => m.c);
  const others = ordered.slice(1);
  const sameAsBase = members.filter((m) => m === preferred || sharesText(preferred.known, m.known)).map((m) => m.c);
  const abstract = sameAsBase.find((m) => m.abstract)?.abstract;
  if (abstract && !base.abstract) base.abstract = abstract;
  const oa = sameAsBase.find((m) => m.oa_pdf_url)?.oa_pdf_url;
  if (oa && !base.oa_pdf_url) base.oa_pdf_url = oa;
  const retracted = ordered.find((m) => m.retracted);
  if (retracted) {
    base.retracted = true;
    if (!base.retraction_details && retracted.retraction_details) base.retraction_details = retracted.retraction_details;
  }
  base.also_known_as = g.keys;
  base.merged_from = [
    ...(base.merged_from ?? []),
    ...others.flatMap((m) => [{ source: m.source, id: m.id }, ...(m.merged_from ?? [])]),
  ];
  return base;
}

/**
 * The works among `candidates`: those sharing an identifier merged into one
 * (mergedCandidate), in first-seen order, and the candidates with no
 * identifier, which nothing could verify. research shows the user these
 * works; mergeCandidates stores them.
 */
export function groupCandidates(
  candidates: SourceCandidate[],
  preference: readonly string[] = [],
): { works: SourceCandidate[]; skipped: SourceCandidate[] } {
  const rank = sourceRank(preference);
  const { groups, skipped } = partitionByIdentity(candidates);
  return { works: groups.map((g) => mergedCandidate(g, rank)), skipped };
}

/**
 * Merge `candidates` into `lib`. Candidates sharing an identifier are one
 * work (sameWork). A work the library already holds keeps its key and its entry; it
 * gains the other identifiers it is known by, an abstract or open-access link
 * it lacked, and a retraction a record reports. A new work gets the key
 * generated from its first author and year, suffixed past every key already
 * used (new works are keyed in a fixed order, so the keys do not depend on the
 * order the sources answered in). Candidates with no identifier are skipped.
 */
export function mergeCandidates(lib: Library, candidates: SourceCandidate[], at: string, opts: MergeOptions = {}): MergeResult {
  const { groups, skipped } = partitionByIdentity(candidates);
  const rank = sourceRank(opts.preference ?? []);

  // The library's works by each key they answer to, in library order, and what each is known by.
  const byIdentity = new Map<string, LibraryItem[]>();
  const heldAs = new Map<LibraryItem, Known>();
  for (const item of lib.entries) {
    const held = knownItem(item);
    heldAs.set(item, held);
    for (const k of held.all) byIdentity.set(k, [...(byIdentity.get(k) ?? []), item]);
  }
  const taken = takenKeys(lib);

  const provenanceOf = (c: SourceCandidate): Provenance[] => [
    { source: c.source, id: c.id, at },
    ...(c.merged_from ?? []).map((m) => ({ ...m, at })),
    ...(opts.via ? [{ ...opts.via, at }] : []),
  ];

  const work = new Map<Group, MergedWork>();
  const fresh: Array<{ g: Group; c: SourceCandidate; base: string }> = [];
  for (const g of groups) {
    const c = mergedCandidate(g, rank);
    const existing = g.keys.flatMap((k) => byIdentity.get(k) ?? []).find((item) => g.members.some((m) => sameWork(m.known, heldAs.get(item)!)));
    if (!existing) {
      fresh.push({ g, c, base: generateCitekey(c) });
      continue;
    }
    existing.custom.identities = [...new Set([...existing.custom.identities, ...g.keys])];
    existing.custom.provenance.push(...provenanceOf(c));
    // The merged record's text is the group's, so it goes in only where the
    // merged record shares it with the held work too.
    if (sharesText(knownCandidate(c), heldAs.get(existing)!)) {
      if (!existing.abstract && c.abstract) existing.abstract = c.abstract;
      if (!existing.custom.oa_pdf_url && c.oa_pdf_url) existing.custom.oa_pdf_url = c.oa_pdf_url;
    }
    if (c.retracted && !existing.custom.retracted) {
      existing.custom.retracted = true;
      if (c.retraction_details) existing.custom.retraction_details = c.retraction_details;
    }
    work.set(g, { citekey: existing.id, status: 'existing', title: existing.title, candidates: candidatesOf(g) });
  }

  fresh.sort((a, b) => (a.base < b.base ? -1 : a.base > b.base ? 1 : a.g.keys[0]! < b.g.keys[0]! ? -1 : 1));
  for (const { g, c, base } of fresh) {
    const citekey = freeCitekey(base, taken);
    const item = itemFromCandidate(c, citekey, at, { provenance: provenanceOf(c) });
    lib.entries.push(item);
    work.set(g, { citekey, status: 'added', title: item.title, candidates: candidatesOf(g) });
  }

  return { works: groups.map((g) => work.get(g)!), skipped };
}

/** Merge `candidates` into the library of the project at `root` (mergeCandidates), writing it and its views. */
export function addToLibrary(root: string, candidates: SourceCandidate[], opts: MergeOptions = {}): Promise<MergeResult> {
  return updateLibrary(root, (lib, at) => mergeCandidates(lib, candidates, at, opts));
}

// ---------------------------------------------------------------------------
// Importing a bibliography file (`pensmith add refs.bib` / `refs.json`).
// ---------------------------------------------------------------------------

/** The result of importing a file: each entry's work, and the entries no identifier names. */
export interface ImportResult {
  works: Array<Omit<MergedWork, 'candidates'>>;
  /**
   * Keys (as imported) of entries with no DOI, arXiv ID, PMID or ISBN of their
   * own (a chapter's ISBN is its book's): verify can never confirm them.
   */
  unidentified: string[];
  /** The keys among `unidentified` whose entry prints a DOI that is not valid: verify blocks them as wrong, not as missing an identifier. */
  invalidDoi: string[];
}

/** Record `item` in `result` when no identifier names it, and whether the DOI it prints is the reason. */
function noteIfUnidentified(result: ImportResult, item: LibraryItem): void {
  if (itemIdentities(item).length > 0) return;
  result.unidentified.push(item.id);
  if (printsInvalidDoi(item)) result.invalidDoi.push(item.id);
}

/** The library's entries by identity key, for an import to find the work an entry names. */
interface IdentityIndex {
  /** The first entry, in library order, that is the work `item` is (sameWork). */
  find(item: LibraryItem): number | undefined;
  /** Record the identities entry `i` has now. */
  note(i: number): void;
}

function identityIndex(lib: Library): IdentityIndex {
  // Each key names the entries that have it, and each entry is known by what it holds now.
  const byKey = new Map<string, number[]>();
  const heldAs: Known[] = [];
  const note = (i: number): void => {
    const held = knownItem(lib.entries[i]!);
    heldAs[i] = held;
    for (const k of held.all) {
      const at = byKey.get(k);
      if (at === undefined) byKey.set(k, [i]);
      else if (!at.includes(i)) at.push(i);
    }
  };
  lib.entries.forEach((_, i) => note(i));
  const find = (item: LibraryItem): number | undefined => {
    const wanted = knownItem(item);
    const named = new Set(wanted.all.flatMap((k) => byKey.get(k) ?? []));
    return [...named].sort((x, y) => x - y).find((j) => sameWork(wanted, heldAs[j]!));
  };
  return { find, note };
}

// The citekey in a BibTeX entry's header, after `@type{`.
const ENTRY_KEY = /^(@\s*\w+\s*[{(]\s*)[^,\s]+/;

/** What an imported entry says, whatever key it is filed under: its CSL variables and its BibTeX text. */
function importedContent(item: LibraryItem): string {
  const csl = Object.fromEntries(Object.entries(item).filter(([k]) => k !== 'id' && k !== 'custom'));
  return canonicalJson({ csl, bibtex: item.custom.bibtex?.replace(ENTRY_KEY, '$1') });
}

/**
 * The entry an earlier import made of `item`, which has no identifier: one
 * under its key, or under the key an import gave it when its own was taken,
 * that says exactly what it says. Without an identifier only the entry itself
 * shows that a file added again holds the same work; a different work that
 * shares the key is still a new one.
 */
function sameImportedEntry(lib: Library, item: LibraryItem): number | undefined {
  let content: string | undefined;
  const at = lib.entries.findIndex(
    (e) => isCollisionKeyOf(e.id, item.id) && importedContent(e) === (content ??= importedContent(item)),
  );
  return at < 0 ? undefined : at;
}

/**
 * Put an imported `item` into `lib`: a work the library already holds (by
 * identifier, or for an entry with none, the same entry imported before)
 * keeps its key and is not added again; a new one keeps its own key when no
 * work has it, and otherwise gets the next free one. Returns the work and the
 * key it is filed under.
 */
function placeImported(lib: Library, item: LibraryItem, taken: Set<string>, index: IdentityIndex): Omit<MergedWork, 'candidates'> {
  const ids = itemIdentities(item);
  const at = ids.length > 0 ? index.find(item) : sameImportedEntry(lib, item);
  if (at !== undefined) {
    const known = lib.entries[at]!;
    known.custom.identities = [...new Set([...known.custom.identities, ...ids])];
    known.custom.provenance.push(...item.custom.provenance);
    index.note(at);
    return { citekey: known.id, status: 'existing', title: known.title };
  }
  const key = freeCitekey(item.id, taken);
  if (key !== item.id) {
    // The entry is written as it was imported, under its new key.
    if (item.custom.bibtex) item.custom.bibtex = item.custom.bibtex.replace(ENTRY_KEY, `$1${key}`);
    item.id = key;
  }
  lib.entries.push(item);
  index.note(lib.entries.length - 1);
  return { citekey: key, status: 'added', title: item.title };
}

/** An import refused because a macro it defines would change entries the library already holds. */
export class MacroConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MacroConflictError';
  }
}

/** An import refused because the file gives one key to two works. */
export class DuplicateKeyError extends Error {
  constructor(file: string, key: string, first: string, second: string) {
    const shown = (t: string): string => {
      const line = printableLine(t);
      return line === '' ? '(no title)' : `"${line}"`;
    };
    super(
      `${printableLine(file)} uses the key ${printableLine(key)} for two works (${shown(first)} and ${shown(second)}); ` +
        'a draft that cites it could not say which one it means. Give one of them another key and import again',
    );
    this.name = 'DuplicateKeyError';
  }
}

/** An @string macro: its name as BibTeX compares it (lowercased), its value to compare, and the value as shown (cut and without what is not text, for a message). */
interface Macro {
  name: string;
  value: string;
  shown: string;
}

// `@string{name = value}` or `@string(name = value)`.
const STRING_BLOCK = /^\s*@\s*string\s*[{(]\s*([^\s=,{}()"#%]+)\s*=\s*([\s\S]*?)\s*[})]\s*$/i;

/**
 * The macro an @string block defines, or null when it cannot be read. "x" and
 * {x} are the same text; any other value is compared as it is written.
 */
function macroOf(block: string): Macro | null {
  const m = STRING_BLOCK.exec(block.trim());
  if (!m) return null;
  const raw = m[2]!.replace(/\s+/g, ' ');
  const literal = /^"([^"{}]*)"$/.exec(raw)?.[1] ?? /^\{([^{}]*)\}$/.exec(raw)?.[1];
  return literal === undefined
    ? { name: m[1]!.toLowerCase(), value: `raw:${raw}`, shown: printableLine(raw) }
    : { name: m[1]!.toLowerCase(), value: `text:${literal}`, shown: printableLine(`"${literal}"`) };
}

/** The pattern that finds macro `name` used in a field's value in a BibTeX entry's text (`= name` or `# name`). */
function macroUse(name: string): RegExp {
  return new RegExp(`(?:=|#)\\s*${escapeRe(name)}\\s*(?=[,})#]|$)`, 'i');
}

/**
 * The @string and @preamble blocks of an imported file that the library does
 * not have yet. A macro is read by name, as BibTeX reads it, and the later of
 * two definitions wins for every entry: so a file that defines a macro the
 * library already has with another value, or one that entries already in the
 * library use without its being defined, would silently change those entries.
 * That is refused (MacroConflictError), naming the macro. So is a file that
 * defines one macro twice with different values: its own entries would read
 * only the later one.
 */
function newMacroBlocks(lib: Library, incoming: readonly BibBlock[], fileName: string): string[] {
  // The messages below are shown whole (add never cuts a line): each piece of
  // the file's own text is cut here, so the advice that ends one never is.
  const file = printableLine(fileName);
  // Each macro defined so far, and whether this file (not the library) defined it.
  const defined = new Map<string, Macro & { inFile: boolean }>();
  for (const block of lib.bibtex_preamble) {
    const m = macroOf(block);
    if (m) defined.set(m.name, { ...m, inFile: false });
  }
  const added: string[] = [];
  for (const b of incoming) {
    const text = b.text.trim();
    if (b.type !== 'string') {
      if (!lib.bibtex_preamble.includes(text) && !added.includes(text)) added.push(text);
      continue;
    }
    const m = macroOf(text);
    if (!m) throw new MacroConflictError(`${file} has an @string block that cannot be read (${printableLine(text.slice(0, 80))}), so what it would change is unknown`);
    const known = defined.get(m.name);
    if (known && known.value === m.value) continue;
    const name = printableLine(m.name);
    if (known?.inFile) {
      throw new MacroConflictError(
        `${file} defines @string ${name} twice, with different values (${known.shown} and ${m.shown}), ` +
          `so the entries that use it would read the later one. Keep one definition in ${file}, then add it again`,
      );
    }
    if (known) {
      throw new MacroConflictError(
        `${file} defines @string ${name} as ${m.shown}, but the library already defines ${name} as ${known.shown}, ` +
          `and the entries that use it would change. Rename the macro in ${file} (and in its entries that use it), then add it again`,
      );
    }
    const uses = macroUse(m.name);
    const users = lib.entries.filter((e) => e.custom.bibtex !== undefined && uses.test(e.custom.bibtex)).map((e) => e.id);
    if (users.length > 0) {
      throw new MacroConflictError(
        `${file} defines @string ${name}, which ${printableLine(users.join(', '))} in the library already use${users.length === 1 ? 's' : ''} without its being defined, ` +
          `so they would change. Rename the macro in ${file} (and in its entries that use it), then add it again`,
      );
    }
    defined.set(m.name, { ...m, inFile: true });
    added.push(text);
  }
  return added;
}

/**
 * Whether two blocks that share a key are one work. Blocks with the same text
 * are. Otherwise identifiers decide when both blocks have some: they must
 * share one, and an article and a book of one title that share none are two
 * works. Without them, the whole titles must agree.
 */
function sameBlockWork(a: LibraryItem, b: LibraryItem): boolean {
  if (a.custom.bibtex !== undefined && a.custom.bibtex === b.custom.bibtex) return true;
  const ids = itemIdentities(a);
  const other = itemIdentities(b);
  if (ids.length > 0 && other.length > 0) return ids.some((k) => other.includes(k));
  return sameWholeTitle(a.title, b.title);
}

/** The item an imported block `text` makes under `key`, with the CSL and fields `bib` (the parse that holds the block) gives it. */
const importedItem = (key: string, text: string, bib: Bib, at: string, file: string): LibraryItem =>
  itemFromBibEntry(key, text, bib.entries.get(key), bib.fields.get(key), at, { source: 'bibtex', file, at });

/**
 * The item for key `key`, which `blocks` (two or more of one file) all use. Each
 * is read on its own, with the file's macros (`macroText`), so that its text and
 * its CSL come from the same block. Blocks that are one work give the last, as
 * Pass 1 reads them; blocks that are not refuse the file.
 */
async function itemOfRepeatedKey(key: string, blocks: readonly BibBlock[], macroText: string, at: string, file: string): Promise<LibraryItem> {
  const items: LibraryItem[] = [];
  for (const b of blocks) {
    const text = b.text.trim();
    items.push(importedItem(key, text, await parseAlone(macroText, text), at, file));
  }
  // Each block is compared with every earlier one: agreeing with the first is not
  // agreeing with the others (a block with no identifier agrees with two that
  // name different ones).
  for (const [i, item] of items.entries()) {
    const earlier = items.slice(0, i).find((e) => !sameBlockWork(e, item));
    if (earlier) throw new DuplicateKeyError(file, key, earlier.title, item.title);
  }
  return items[items.length - 1]!;
}

/**
 * Import the entries of BibTeX `text` (read from `file`) into `lib`, each
 * written back exactly as it is in the file (under a new key only when its
 * own is taken). @string blocks it defines are kept for the entries that use
 * them; one that would change an entry already in the library refuses the
 * whole import (MacroConflictError) before anything changes, and so does a key
 * the file gives to two works (DuplicateKeyError). A key it gives to one work
 * twice is that work, as its last block has it.
 */
export async function importBibliography(lib: Library, rawText: string, at: string, file: string): Promise<ImportResult> {
  const { text, blocks, macroBlocks, macroText } = readBlocks(rawText);
  const newMacros = newMacroBlocks(lib, macroBlocks, file);
  const bib = await parseBibForPass1(text);
  const byKey = new Map<string, BibBlock[]>();
  for (const b of blocks) if (b.key !== '') byKey.set(b.key, [...(byKey.get(b.key) ?? []), b]);
  const items: LibraryItem[] = [];
  for (const [key, same] of byKey) {
    items.push(same.length === 1
      ? importedItem(key, same[0]!.text.trim(), bib, at, file)
      : await itemOfRepeatedKey(key, same, macroText, at, file));
  }
  lib.bibtex_preamble.push(...newMacros);
  const taken = takenKeys(lib);
  const index = identityIndex(lib);
  const result: ImportResult = { works: [], unidentified: [], invalidDoi: [] };
  for (const item of items) {
    noteIfUnidentified(result, item);
    result.works.push(placeImported(lib, item, taken, index));
  }
  return result;
}

// An id of a CSL-JSON item that is kept as the work's key: letters, digits
// and underscores, from a letter. Zotero's own export gives each item its URI
// as its id, and other tools give a number: nothing an author would type in a
// citation, so such an item gets a generated key. CITATIONS.bib is written
// with every key as it stands, so a key with other punctuation (`doe-2020`)
// could be kept as well; for now it gets a generated key too.
const IMPORTABLE_KEY = /^[A-Za-z][A-Za-z0-9_]*$/;

// CSL's name variables: lists of name objects.
const CSL_NAME_VARIABLES: ReadonlySet<string> = new Set([
  'author', 'editor', 'translator', 'container-author', 'collection-editor', 'composer', 'director',
  'editorial-director', 'illustrator', 'interviewer', 'original-author', 'recipient', 'reviewed-author',
  'chair', 'compiler', 'contributor', 'curator', 'executive-producer', 'guest', 'host', 'narrator',
  'organizer', 'performer', 'producer', 'script-writer', 'series-creator',
]);

/** A CSL name without its empty parts, or null when none is left. */
function cslName(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'object') return null;
  const name = Object.fromEntries(Object.entries(raw).filter(([, v]) => !(typeof v === 'string' && v.trim() === '')));
  return ['family', 'given', 'literal'].some((k) => typeof name[k] === 'string') ? name : null;
}

/**
 * A CSL-JSON item as the library reads one. CSL lets a number variable
 * (volume, issue, page, number, edition) be a number and a name part be
 * empty; the library keeps variables as non-empty strings, so one such item
 * would otherwise make the whole file unreadable.
 */
function normalizedCsl(raw: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'number') {
      if (Number.isFinite(v)) out[k] = String(v);
    } else if (typeof v === 'string') {
      if (v.trim() !== '') out[k] = v;
    } else if (CSL_NAME_VARIABLES.has(k) && Array.isArray(v)) {
      const names = v.map(cslName).filter((n): n is Record<string, unknown> => n !== null);
      if (names.length > 0) out[k] = names;
    } else {
      out[k] = v;
    }
  }
  return out;
}

/**
 * Import CSL-JSON `items` (read from `file`): each a library item under its
 * own `citation-key` or `id` when that is a key BibTeX can write and no work
 * has it, else under a key made from its first author and year.
 */
export function importCslJson(lib: Library, items: unknown[], at: string, file: string): ImportResult {
  const taken = takenKeys(lib);
  const index = identityIndex(lib);
  const result: ImportResult = { works: [], unidentified: [], invalidDoi: [] };
  for (const raw of items) {
    if (!raw || typeof raw !== 'object') continue;
    const csl = normalizedCsl(raw as Record<string, unknown>);
    const year = Number((csl['issued'] as { 'date-parts'?: unknown[][] } | undefined)?.['date-parts']?.[0]?.[0]);
    const authors = Array.isArray(csl['author']) ? (csl['author'] as Array<Record<string, unknown>>) : [];
    const first = authors[0];
    const ownKey = [csl['citation-key'], csl['id']].find((k): k is string => typeof k === 'string' && IMPORTABLE_KEY.test(k));
    const name = first && typeof first['literal'] === 'string' ? { literal: first['literal'] }
      : first && typeof first['family'] === 'string' ? { family: first['family'] } : undefined;
    const key = ownKey ?? generateCitekey({
      authors: first ? [String(first['family'] ?? first['literal'] ?? first['given'] ?? '')] : [],
      ...(name ? { names: [name] } : {}),
      ...(typeof csl['title'] === 'string' ? { title: csl['title'] } : {}),
      ...(typeof csl['DOI'] === 'string' ? { doi: csl['DOI'] } : {}),
      ...(Number.isInteger(year) ? { year } : {}),
    });
    const fields = Object.fromEntries(Object.entries(csl).filter(([k]) => k !== 'custom' && k !== 'citation-key'));
    const str = (k: string): string | undefined => (typeof csl[k] === 'string' ? (csl[k] as string) : undefined);
    // A CSL URL is kept as written, so text can follow an arXiv link
    // ("https://arxiv.org/abs/1706.03762 (preprint)"): the link ends at the first space.
    const arxivLink = /arxiv\.org\/(?:abs|pdf)\/[^\s?#]+/i.exec(str('URL') ?? '')?.[0] ?? '';
    const arxiv = bareArxivId(arxivFromLink(arxivLink)) ?? bareArxivId(str('number') ?? '');
    const parsed = LibraryItemSchema.safeParse({
      ...fields,
      id: key,
      type: str('type') ?? 'document',
      title: str('title') ?? '',
      custom: {
        ...(arxiv ? { arxiv } : {}),
        identities: identityKeys({ doi: str('DOI'), arxiv, pmid: str('PMID'), pmcid: str('PMCID'), isbn: str('ISBN'), type: str('type'), container: str('container-title') }),
        provenance: [{ source: 'csl-json', file, at }],
        added_at: at,
      },
    });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw (issue ? shapeError(key, issue, issue.path) : null) ?? parsed.error;
    }
    const item = parsed.data;
    noteIfUnidentified(result, item);
    result.works.push(placeImported(lib, item, taken, index));
  }
  return result;
}
