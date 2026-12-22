// bin/cli/add.ts — `pensmith add <doi|arXiv ID|pdf|url|file.bib|file.json>`.
//
// Ingests a source mid-paper into the library (.paper/LIBRARY.json, which
// writes CITATIONS.bib and CITATIONS.ris from it) and optionally remaps it
// onto sections:
//   - DOI       the registry record for exactly that DOI, from the
//               registries verify asks (Crossref, DataCite, doi.org; arXiv's
//               own DOIs from arXiv); a record for another DOI is refused;
//   - arXiv ID  the arXiv record;
//   - PDF       a local file or a URL serving one: identified by a DOI or
//               arXiv ID printed in its opening whose work's title (word
//               for word) and byline head the PDF, with no other work's
//               title and byline above them, else by a Crossref title
//               search whose hit's title heads it and whose author the
//               opening names, never the reference list or a work a notice
//               is about (bin/lib/source-hydrate.ts);
//               one it cannot identify is refused.
//               Its text is kept under .paper/sources/ for the quotation check;
//   - URL       an HTML page, by the one DOI its own citation metadata names
//               (citation <meta> tags, top-level JSON-LD), never a DOI
//               elsewhere on it; redirects are followed;
//   - .bib      every entry, written back as it is in the file;
//   - .json     CSL-JSON items.
// A work the library already holds (by DOI, arXiv ID, PMID or ISBN) is not
// added again: add reports its key and remaps with it. A new work whose key is
// taken gets the next free one, and that key is the one remapped and printed.
//
// The remap (approval gate default-on, --yolo skips) touches only
// assigned_sources[] in a section PLAN.md, never status or
// verified_against_draft_hash: a verified section stays verified, and Pass 1
// still checks the new source when the section is verified again.
//
// Every network request goes through bin/lib/http.ts (SSRF guard, rate
// limits); a local file is read by path and handed to the PDF chokepoint as
// bytes.

import { defineCommand } from 'citty';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { extractPdfText, MAX_PDF_BYTES } from '../lib/pdf-text.js';
import { updateFrontmatter } from '../lib/frontmatter.js';
import { atomicWriteFile, PaperLinkError, readFileGuarded } from '../lib/atomic-write.js';
import { withLock } from '../lib/lock.js';
import { canAskInTerminal, confirmOrNo } from '../lib/prompts.js';
import { paperSourceText, sectionPlan, projectRoot } from '../lib/paths.js';
import { parseSectionNumber, sectionSlugOrWhy } from '../lib/section-slug.js';
import { readOutline } from '../lib/outline-read.js';
import { fetchFollowingRedirects, type HttpResponse } from '../lib/http.js';
import { isOfflineMode } from '../lib/network-mode.js';
import { holdsNonText, printable, printableLine } from '../lib/printable.js';
import { classifySource } from '../lib/source-kind.js';
import { DuplicateKeyError, importBibliography, importCslJson, LibraryShapeError, MacroConflictError, mergeCandidates, updateLibrary, type ImportResult } from '../lib/library.js';
import { hydrateArxiv, hydrateDoi, hydrateFromPage, hydrateFromText, type Hydration } from '../lib/source-hydrate.js';
import { crossCheckRetractions } from '../lib/sources/retraction-cross-check.js';

/**
 * Everything add prints goes through here. A line holds words from outside: a
 * page's title, a registry's record, the names in a file, an error that quotes
 * them. None of it may write to the terminal or hold words nobody sees, and a
 * line printed any other way would skip that. A line is never cut here, since
 * what ends a refusal is the advice; a piece of outside text is cut where it is
 * put into a sentence (printableLine).
 */
function say(stream: NodeJS.WriteStream, text: string): void {
  stream.write(printable(text, Infinity));
}

/** The most of a parser's message that is shown: its code frame has a line to a line, and a long line of the file cuts it. */
const PARSE_MESSAGE_MAX = 2000;

/** `source`, as typed, inside a sentence: on one line, cut when it is long, and without what is not text. */
const quoted = (source: string): string => `"${printableLine(source)}"`;

/**
 * After a refusal that names `source`: when the name shown is not the one
 * typed, because it held characters that are not text (a zero-width space in a
 * DOI pasted from a page), say so. Without it the person is shown a name that
 * looks right and is called wrong.
 */
function noteHidden(stream: NodeJS.WriteStream, source: string): void {
  if (!holdsNonText(source)) return;
  say(stream, 'pensmith add: the source holds a character that is not text (an invisible or control character), which is not shown above; type it again without it.\n');
}

/**
 * A refusal that names `source`: the line `text`, then (when the name in it is
 * not the one typed) the note that says so, and exit 2. The two always go
 * together, so a refusal cannot show a name that looks right and is called wrong.
 */
function refuseNaming(stream: NodeJS.WriteStream, source: string, text: string): { ok: false } {
  say(stream, text);
  noteHidden(stream, source);
  return refuse();
}

/** `s` as one word for a POSIX shell: bare when it holds only plain characters, else in single quotes, which run nothing. */
function shellQuote(s: string): string {
  return /^[\w@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * Every refusal exits 2, so `pensmith add <doi> && pensmith verify` stops when
 * the source was not added.
 */
function refuse(): { ok: false } {
  process.exitCode = 2;
  return { ok: false };
}

/** The command's result: the key a source is filed under, or each key of an imported file. */
function addedResult(keys: string[]): { ok: true; citekey: string } | { ok: true; citekeys: string[] } {
  return keys.length === 1 ? { ok: true, citekey: keys[0]! } : { ok: true, citekeys: keys };
}

/**
 * The refusal for a store that stopped for a reason the person can act on (a
 * key the file gives to two works, an item whose field has a shape the library
 * cannot hold), or null for any other error. Nothing has been written then.
 */
function refusedStore(e: unknown): { ok: false } | null {
  if (!(e instanceof DuplicateKeyError || e instanceof LibraryShapeError)) return null;
  say(process.stderr, `pensmith add: ${e.message}. Nothing added.\n`);
  return refuse();
}

/** Refusal for a source that needs the network while offline / --dry-run. */
function reportOffline(what: string): { ok: false } {
  say(
    process.stderr,
    `pensmith add: ${what} requires network access and is disabled in ` +
    `offline / --dry-run mode. Source NOT added.\n`,
  );
  return refuse();
}

/** What a source turned out to be. */
type Ingested =
  | { kind: 'work'; hydration: Hydration; pdfText?: string; file?: string }
  | { kind: 'bibtex'; text: string; file: string }
  | { kind: 'csl'; items: unknown[]; file: string }
  | { kind: 'refused'; result: { ok: false } };

/** The record a local PDF or PDF bytes name, keeping the text. */
async function fromPdf(bytes: Buffer, file: string): Promise<Ingested> {
  const text = await extractPdfText(bytes);
  if (isOfflineMode()) return { kind: 'refused', result: reportOffline('looking up the PDF') };
  return { kind: 'work', hydration: await hydrateFromText(text), pdfText: text, file };
}

/** A link's page, or the PDF it serves. */
async function fromLink(source: string): Promise<Ingested> {
  let res: HttpResponse;
  try {
    // Redirects are followed, each hop through the SSRF guard. noCache: a
    // PDF must be read as the bytes served, never as cached text. A
    // response past the PDF size limit is refused while it downloads.
    res = (await fetchFollowingRedirects(source, { source: 'generic', purpose: 'document', noCache: true, maxBodyBytes: MAX_PDF_BYTES })).response;
  } catch (e) {
    return { kind: 'work', hydration: { kind: 'none', reason: `the page could not be read (${printableLine((e as Error).message)})` } };
  }
  // An error page says nothing about the work, whatever it holds.
  if (res.status < 200 || res.status >= 300) return { kind: 'work', hydration: { kind: 'none', reason: `the page answered HTTP ${res.status}` } };
  const ct = (res.headers['content-type'] ?? '').toLowerCase();
  if (ct.includes('application/pdf') || source.toLowerCase().endsWith('.pdf')) {
    try {
      return await fromPdf(res.bodyBytes ?? Buffer.from(res.body, 'binary'), source);
    } catch (e) {
      return { kind: 'work', hydration: { kind: 'none', reason: `the PDF could not be read (${printableLine((e as Error).message)})` } };
    }
  }
  return { kind: 'work', hydration: await hydrateFromPage(res.body) };
}

/** A local .bib file, CSL-JSON file or PDF. */
async function fromFile(source: string, kind: 'bib' | 'csl' | 'pdf'): Promise<Ingested> {
  const ext = path.extname(source).toLowerCase();
  let bytes: Buffer;
  try {
    bytes = await readFileGuarded(path.resolve(source));
  } catch (e) {
    return {
      kind: 'refused',
      result: refuseNaming(process.stderr, source, `pensmith add: could not read local ${ext === '.pdf' ? 'PDF' : 'file'} ${quoted(source)}: ${printableLine((e as Error).message)}\n`),
    };
  }
  if (kind === 'bib') return { kind: 'bibtex', text: bytes.toString('utf8'), file: source };
  if (kind === 'csl') {
    try {
      const parsed = JSON.parse(bytes.toString('utf8')) as unknown;
      const items = Array.isArray(parsed) ? parsed : (parsed as { items?: unknown })?.items;
      if (Array.isArray(items)) return { kind: 'csl', items, file: source };
    } catch {
      // reported below
    }
    return { kind: 'refused', result: refuseNaming(process.stderr, source, `pensmith add: ${quoted(source)} is not a CSL-JSON list of items. Source NOT added.\n`) };
  }
  try {
    return await fromPdf(bytes, source);
  } catch (e) {
    return {
      kind: 'refused',
      result: refuseNaming(process.stderr, source, `pensmith add: could not read local PDF ${quoted(source)}: ${printableLine((e as Error).message)}\n`),
    };
  }
}

async function ingest(source: string): Promise<Ingested> {
  // What the source is is decided by classifySource, which the dry run reads too.
  const what = classifySource(source);
  switch (what.kind) {
    case 'doi':
      if (isOfflineMode()) return { kind: 'refused', result: reportOffline('DOI lookup') };
      return { kind: 'work', hydration: await hydrateDoi(what.doi) };
    case 'arxiv':
      if (isOfflineMode()) return { kind: 'refused', result: reportOffline(what.link ? 'URL ingestion' : 'arXiv lookup') };
      return { kind: 'work', hydration: await hydrateArxiv(what.id) };
    case 'url':
      if (isOfflineMode()) return { kind: 'refused', result: reportOffline('URL ingestion') };
      return fromLink(source);
    case 'bib':
    case 'csl':
    case 'pdf':
      return fromFile(source, what.kind);
    case 'unknown':
      return { kind: 'work', hydration: { kind: 'none', reason: 'it is not a DOI, an arXiv ID, a URL or a readable file' } };
  }
}

/** Store one hydrated work, keeping a PDF's text beside it; the library's result. */
async function storeWork(root: string, ing: Extract<Ingested, { kind: 'work' }> & { hydration: { kind: 'found' } }): Promise<ImportResult> {
  const { candidate } = ing.hydration;
  // Its own record says whether it is retracted; the library keeps the flag.
  crossCheckRetractions([candidate]);
  return updateLibrary(root, async (lib, at) => {
    const r = mergeCandidates(lib, [candidate], at, ing.file ? { via: { source: 'pdf', file: ing.file } } : {});
    const work = r.works[0];
    if (work && ing.pdfText) {
      const item = lib.entries.find((e) => e.id === work.citekey);
      if (item && !item.custom.local_text) {
        const { rel, abs } = paperSourceText(work.citekey, root);
        await atomicWriteFile(abs, ing.pdfText);
        item.custom.local_text = rel;
      }
    }
    return { works: r.works, unidentified: [], invalidDoi: [] };
  });
}

/**
 * Remap a citekey onto sections by appending to assigned_sources[] ONLY.
 * NEVER mutates status or verified_against_draft_hash. When `only` is
 * provided, remaps exactly that one section; otherwise iterates every section
 * in STATE.json. Idempotent — a citekey already present is skipped.
 */
async function remapSections(
  paperRoot: string,
  citekeys: readonly string[],
  only?: { n: number; slug: string },
): Promise<number> {
  let targets: Array<{ n: number; slug: string }>;
  if (only) {
    targets = [only];
  } else {
    const outline = readOutline(paperRoot);
    targets = outline.ok ? outline.outline.sections.map((s) => ({ n: s.n, slug: s.slug })) : [];
  }

  let updatedCount = 0;
  for (const { n, slug } of targets) {
    const planPath = sectionPlan(n, slug, paperRoot);
    if (!fs.existsSync(planPath)) continue;
    await withLock(planPath, async () => {
      const text = await readFileGuarded(planPath, 'utf8');
      const updated = updateFrontmatter(text, (fm) => {
        const existing = Array.isArray(fm.assigned_sources)
          ? (fm.assigned_sources as unknown[])
          : [];
        fm.assigned_sources = [...existing, ...citekeys.filter((k) => !existing.includes(k))];
      });
      await atomicWriteFile(planPath, updated);
    });
    updatedCount++;
  }
  return updatedCount;
}

export const addCommand = defineCommand({
  meta: {
    name: 'add',
    description: 'Ingest a source mid-paper (DOI, arXiv ID, local PDF, URL, .bib or CSL-JSON file) and optionally remap sections.',
  },
  args: {
    source: { type: 'positional', description: 'DOI, arXiv ID, local PDF path, URL, .bib or CSL-JSON file.', required: true },
    section: { type: 'string', description: 'Section number to remap onto (optional).' },
    slug: { type: 'string', description: 'Section slug paired with --section (optional).' },
    remap: { type: 'boolean', description: 'Remap the new source onto sections (skips the prompt).', default: false },
    yolo: { type: 'boolean', description: 'Skip the remap approval gate.', default: false },
  },
  async run({ args }) {
    const paperRoot = projectRoot();
    const source = String(args.source);

    // (1) Find the work, or read the file.
    const ing = await ingest(source);
    let result: ImportResult;
    if (ing.kind === 'refused') return ing.result;
    if (ing.kind === 'work') {
      const h = ing.hydration;
      if (h.kind === 'mismatch') {
        say(
          process.stdout,
          `pensmith add: the registry answered ${printableLine(h.requested)} with a different work (${printableLine(h.returned)}). ` +
          `Source NOT added. If ${printableLine(h.returned)} is the work you meant, add that DOI directly.\n`,
        );
        return refuse();
      }
      if (h.kind === 'none') {
        return refuseNaming(process.stdout, source, `pensmith add: could not hydrate ${quoted(source)}: ${h.reason}. Source NOT added.\n`);
      }
      try {
        result = await storeWork(paperRoot, { ...ing, hydration: h });
      } catch (e) {
        const refused = refusedStore(e);
        if (refused) return refused;
        throw e;
      }
      if (result.works[0]?.status === 'added') {
        say(process.stdout, `pensmith add: found ${printableLine(h.candidate.title)} through ${h.via}.\n`);
      }
    } else {
      try {
        result = await updateLibrary(paperRoot, (lib, at) =>
          ing.kind === 'bibtex' ? importBibliography(lib, ing.text, at, ing.file) : importCslJson(lib, ing.items, at, ing.file));
      } catch (e) {
        if (e instanceof PaperLinkError) throw e;
        const refused = refusedStore(e);
        if (refused) return refused;
        // A macro's message is built of pieces already cut, so it is shown whole: the advice that
        // ends it is never cut. A parser's message keeps its lines, since its code frame points at
        // the place it stopped.
        return refuseNaming(
          process.stdout,
          source,
          e instanceof MacroConflictError
            ? `pensmith add: ${e.message}. Nothing added.\n`
            : `pensmith add: could not read ${quoted(source)}: ${printable((e as Error).message, PARSE_MESSAGE_MAX)}. Nothing added.\n`,
        );
      }
      if (result.works.length === 0) {
        return refuseNaming(process.stdout, source, `pensmith add: ${quoted(source)} has no entries. Nothing added.\n`);
      }
    }

    // (2) Say what happened to each work, by the key it is filed under.
    for (const w of result.works) {
      say(
        process.stdout,
        w.status === 'added'
          ? `pensmith add: added ${printableLine(w.citekey)}.\n`
          : `pensmith add: "${printableLine(w.title)}" is already in the library as ${printableLine(w.citekey)}; nothing added.\n`,
      );
    }
    for (const key of result.unidentified) {
      // The DOI is not printed back: with its invisible character cut it would read as a valid one.
      say(
        process.stderr,
        result.invalidDoi.includes(key)
          ? `pensmith add: WARN — ${printableLine(key)} prints a DOI that is not valid; verify cannot look it up and will block it as MIS-CITED until the DOI is corrected.\n`
          : `pensmith add: WARN — ${printableLine(key)} has no DOI, arXiv ID or PubMed ID of its own, nor, as a whole book, an ISBN ` +
            `(a chapter's ISBN is its book's); verify cannot confirm it and will block it as UNRESOLVED.\n`,
      );
    }
    const keys = [...new Set(result.works.map((w) => w.citekey))];

    // (3) Remap gate. Remap when --remap is set OR (not --yolo AND the user
    //     confirms). When --section/--slug are supplied, remap that one section;
    //     otherwise remap every section in STATE.json.
    //     Without a terminal nothing is asked (stdin is not the user): the
    //     answer defaults to no, and add says how to remap.
    let doRemap = args.remap === true;
    if (!doRemap && args.yolo !== true) {
      if (canAskInTerminal(process.stderr)) {
        doRemap = await confirmOrNo({
          id: 'add-remap',
          kind: 'confirm',
          label: 'Source added. Remap sections to reference it?',
          default: false,
        });
      } else {
        // A name with spaces or shell characters is in single quotes, so the command runs as printed
        // and runs nothing in the name. A name that holds a character that is not text (a line break
        // too) is not printed at all: a command that names another file would not do what it says.
        const source = String(args.source);
        const shown = holdsNonText(source) ? '<the same source>' : shellQuote(source);
        say(
          process.stdout,
          `pensmith add: not remapped onto any section. To have sections cite it, run ` +
          `\`pensmith add ${shown} --remap\` (add \`--section <N>\` for one section); the source is not added twice.\n`,
        );
      }
    }

    if (doRemap) {
      let only: { n: number; slug: string } | undefined;
      const secRaw = args.section;
      // With --section, remap only that section, its slug the one the outline
      // names (or, with no outline, --slug). One that cannot be resolved
      // remaps nothing (never every section), and says why; no --section
      // remaps every section, by design.
      if (secRaw !== undefined) {
        const unresolved = (why: string): ReturnType<typeof addedResult> => {
          say(process.stdout, `pensmith add: --section ${printableLine(String(secRaw))}: ${why}. No sections remapped.\n`);
          return addedResult(keys);
        };
        const n = parseSectionNumber(secRaw);
        if (n === null) return unresolved('a section number is a positive integer up to 99');
        const found = sectionSlugOrWhy(paperRoot, n, args.slug);
        if (found.slug === null) return unresolved(found.why);
        only = { n, slug: found.slug };
      }
      const count = await remapSections(paperRoot, keys, only);
      say(process.stdout, `pensmith add: remapped ${printableLine(keys.join(', '))} onto ${count} section(s) (assigned_sources only).\n`);
    }

    return addedResult(keys);
  },
});

export default addCommand;
