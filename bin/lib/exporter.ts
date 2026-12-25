// bin/lib/exporter.ts — the trace-free export (`pensmith done`).
//
// Non-negotiable: no exported document carries a pensmith trace or a trace of
// the machine it was made on, in any format. The text is first read for
// pensmith's own marks (markRefusal), whatever format is asked for: a PDF's
// page text is compressed, so a scan of the finished file cannot read it.
// Each export is then built in a fresh staging folder inside .paper/,
// scrubbed, scanned by trace-scan.ts, and only then moved into the export
// folder. Anything either finds refuses the export and nothing is written.
//
// Formats:
//   md     — always rendered here: one citeproc session over the whole paper
//            (citation-js), so numeric styles number by first appearance.
//   docx   — Pandoc with --citeproc, then docProps rebuilt from an allowlist.
//   pdf    — Pandoc + a TeX engine, then the info dictionary and XMP removed.
//   latex  — Pandoc --standalone when present (a file that compiles), else
//            the offline writer below.
// Pandoc runs inside the staging folder with relative file names, so no
// absolute path reaches its metadata. It reads raw TeX as text and no YAML
// block as metadata (PANDOC_READER), a docx or pdf of a text with an image is
// refused (Pandoc would read the file or fetch the address for it, outside
// http.ts), and so is a pdf or .tex of math Pandoc's math reader does not
// read as math, or that holds, read as TeX reads it, a command the reader
// does not convert (TeX would run it as a command). TeX Live's TeX also runs
// with reads and writes kept to its own folder (TEX_SANDBOX_ENV): nothing in the text makes
// either read a local file, fetch an address or run a program.
//
// A docx or pdf that cannot be made (no Pandoc, no TeX engine) is a refusal
// that names the missing tool; it is never swapped for a Markdown file.
//
// All file writes go through the atomic-write chokepoint.

import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { basename, dirname, extname, join } from 'node:path';
import JSZip from 'jszip';
import { PDFDict, PDFDocument, PDFName, PDFRef, PDFStream } from 'pdf-lib';
import { cslFilePath, renderCitationsInDocument, SUPPORTED_STYLES, type RenderedCitations } from './citations.js';
import { atomicRename, atomicWriteFile, ensureDir, makeTempDir, readdirGuarded, readFileGuarded, removePath, type AtomicWriteOptions } from './atomic-write.js';
import { citedKeys, codeRanges, ESCAPED_PUNCT, exportCitations, findCitations, headingsOf, inSorted, mdLines, noteBodies, type Citation, type NoteBody } from './citation-grammar.js';
import { cslHtmlToLatex, cslHtmlToMarkdown, escapeLatexText } from './csl-html.js';
import { readBibEntries, readIdentifierFields, selectEntries, toBibtex, toRis, type CslEntry } from './export-bib.js';
import { isPandocPresent, isPdfEnginePresent, programToRun, relativeEntryReason, relativeEntryRemedy, relativePathProgram } from './ecosystem-presence.js';
import { exportReplacedDir, homeDirs, packageRoot, paperDir, paperFinalStagedFile, realPath } from './paths.js';
import { describeFinding, EPOCH_W3CDTF, scanExportBuffer, type TraceFormat } from './trace-scan.js';
import { lastLines, PANDOC_READER, PandocError, runPandoc, TEX_REFUSED_READ, TEX_SANDBOX_ENV, TEX_UNSET_CHARACTER, texTempRoot, type PandocRunOptions } from './pandoc.js';
import { pensmithMarks } from './pensmith-marks.js';
import { holdsNonText } from './printable.js';
import { commandPattern, unlistedMathCommands } from './tex-math.js';
import { mathPandocCannotRead, readWithPandoc, type PandocReading } from './verify/pandoc-reading.js';
import { citedWithinUnreported, refsContainerProblem } from './verify/check-text.js';
import { REFS_ID } from './refs-container.js';
import { BEFORE_NOTE_DEFINITION, NOTE_TOKEN, OWN_LABEL_START } from './section-labels.js';
import { sha256 } from './verify/verification-record.js';

// PKG_ROOT — templates/citation-styles/ resolves against the install root.
const PKG_ROOT = packageRoot();

// Fixed epoch for ZIP entry timestamps and docx dates (EPOCH_W3CDTF, shared
// with the trace scanner): no authoring time ships.
const EPOCH = new Date(0);

// ---------------------------------------------------------------------------
// runHumanizer — DONE-03 humanizer wrap (skip-clean, never-throws)
// ---------------------------------------------------------------------------

/**
 * Injectable TaskRunner seam (GEN-05). Mirrors the setZoteroClientForTest
 * pattern in bin/lib/sources/zotero-mcp.ts.
 *
 * In Tier 1 production, the Claude Code Task transport is the runner.
 * In Tier 2 (or when no transport is available), this stays null and
 * runHumanizer cleanly skips.
 */
export type TaskRunner = (skill: string, input: Record<string, string>) => Promise<{ output: string }>;

let _taskRunner: TaskRunner | null = null;

/**
 * Test-only seam: override the module-level TaskRunner. Pass null to clear
 * (restores Tier-2 / no-transport behaviour). Double-underscore prefix marks
 * this as test-only.
 */
export function __setTaskRunnerForTest(fn: TaskRunner | null): void {
  _taskRunner = fn;
}

/** What done prints when no humanizer runs: none does in this version. */
const HUMANIZER_NOT_RUN = 'pensmith done: the humanizer does not run in this version of pensmith; the paper is exported as compiled.\n';

/**
 * DONE-03 humanizer wrap — the done-orchestrator humanize step (the symbol the
 * Wave-0 tests/humanizer-wrap.test.ts pins to this module).
 *
 * Behavior (T-06-05-03 — a missing skill must NEVER fail the export):
 *   - _taskRunner !== null (Tier 1 / injected runner): invoke the runner with
 *     the draft, write the output to `.paper/FINAL.staged.md` via
 *     atomicWriteFile, and return that path. This is the only path that
 *     returns a non-null value. The text is staged, not FINAL.md: FINAL.md
 *     marks a finished export, and done moves the staged text there only once
 *     the export succeeds.
 *   - _taskRunner === null (every production run in this version: nothing
 *     wires a runner yet): print that the humanizer does not run in this
 *     version, whether or not the skill is installed, and return null. The
 *     export proceeds on DRAFT.md.
 *
 * NEVER throws — any unexpected error degrades to a clean null skip (advisory).
 * `paperRoot` anchors the staged file; it always resolves via paperDir(paperRoot)
 * (never cwd-relative — Pitfall 8).
 *
 * done.ts OWNS the before/after scoreHonesty + renderHonestyReport flow —
 * this function must NOT call scoreHonesty.
 */
export async function runHumanizer(
  draftMd: string,
  paperRoot?: string,
): Promise<string | null> {
  try {
    // Tier-1 path: an injected TaskRunner (live Task API or test seam) runs
    // the humanizer; stage its output and return the path.
    if (_taskRunner !== null) {
      const { output } = await _taskRunner('humanizer', { draft: draftMd });
      const stagedPath = paperFinalStagedFile(paperRoot);
      await atomicWriteFile(stagedPath, output);
      return stagedPath;
    }

    // No runner wired: this version never runs the humanizer, whether or
    // not the skill is installed, so say that rather than blame the skill.
    process.stdout.write(HUMANIZER_NOT_RUN);
    return null;
  } catch (err) {
    // Advisory — the humanize step must NEVER fail the export (Pitfall 7).
    process.stdout.write(
      `pensmith done: the humanizer failed (${err instanceof Error ? err.message : String(err)}); the paper is exported as compiled.\n`,
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// zeroTracePatch — rebuild a .docx's package metadata from an allowlist
// ---------------------------------------------------------------------------

const REL_OFFICE_DOCUMENT = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const REL_CORE = 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties';
const REL_APP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties';
const CT_CORE = 'application/vnd.openxmlformats-package.core-properties+xml';
const CT_APP = 'application/vnd.openxmlformats-officedocument.extended-properties+xml';
const CT_MAIN = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml';
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

// The only document properties an export carries: two fixed timestamps.
const CORE_XML =
  XML_DECL +
  '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"' +
  ' xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/"' +
  ' xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  `<dcterms:created xsi:type="dcterms:W3CDTF">${EPOCH_W3CDTF}</dcterms:created>` +
  `<dcterms:modified xsi:type="dcterms:W3CDTF">${EPOCH_W3CDTF}</dcterms:modified>` +
  '</cp:coreProperties>';
const APP_XML =
  XML_DECL +
  '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"' +
  ' xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"></Properties>';

/** The attributes of each `<tag .../>` element in `xml`, raw (still escaped). */
function elementAttrs(xml: string, tag: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const m of xml.matchAll(new RegExp(`<${tag}\\b([^>]*?)\\/?>`, 'g'))) {
    const attrs: Record<string, string> = {};
    for (const a of (m[1] ?? '').matchAll(/([A-Za-z_:][\w.:-]*)\s*=\s*"([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    out.push(attrs);
  }
  return out;
}

/**
 * Rebuild a .docx's package metadata from an allowlist (the mandatory last
 * step of every docx export):
 *   - every docProps/ part is dropped, custom.xml included, where Pandoc
 *     records the --csl and --bibliography paths;
 *   - core.xml and app.xml are written fresh with no names, titles,
 *     application stamp or edit time;
 *   - _rels/.rels keeps only the main document and those two parts, and
 *     [Content_Types].xml is rewritten to match.
 * The document body is not touched: the author's words are the author's.
 * Idempotent. `opts` is passed to the write.
 */
export async function zeroTracePatch(docxPath: string, opts: AtomicWriteOptions = {}): Promise<void> {
  const zip = await JSZip.loadAsync(await readFileGuarded(docxPath));

  const rels = (await zip.file('_rels/.rels')?.async('string')) ?? '';
  const mainTarget =
    elementAttrs(rels, 'Relationship').find((r) => r['Type'] === REL_OFFICE_DOCUMENT)?.['Target'] ?? 'word/document.xml';

  for (const name of Object.keys(zip.files)) {
    if (/^docprops\//i.test(name)) zip.remove(name);
  }
  zip.file('docProps/core.xml', CORE_XML);
  zip.file('docProps/app.xml', APP_XML);

  zip.file(
    '_rels/.rels',
    XML_DECL +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="rId1" Type="${REL_OFFICE_DOCUMENT}" Target="${mainTarget}"/>` +
      `<Relationship Id="rId2" Type="${REL_CORE}" Target="docProps/core.xml"/>` +
      `<Relationship Id="rId3" Type="${REL_APP}" Target="docProps/app.xml"/>` +
      '</Relationships>',
  );

  const types = (await zip.file('[Content_Types].xml')?.async('string')) ?? '';
  const defaults = elementAttrs(types, 'Default');
  if (defaults.length === 0) {
    defaults.push(
      { Extension: 'rels', ContentType: 'application/vnd.openxmlformats-package.relationships+xml' },
      { Extension: 'xml', ContentType: 'application/xml' },
    );
  }
  const overrides = elementAttrs(types, 'Override').filter((o) => {
    const part = (o['PartName'] ?? '').replace(/^\//, '');
    return part.length > 0 && !/^docprops\//i.test(part) && zip.file(part) !== null;
  });
  const main = mainTarget.replace(/^\//, '');
  if (zip.file(main) && !overrides.some((o) => (o['PartName'] ?? '').replace(/^\//, '') === main)) {
    overrides.push({ PartName: `/${main}`, ContentType: CT_MAIN });
  }
  overrides.push({ PartName: '/docProps/core.xml', ContentType: CT_CORE }, { PartName: '/docProps/app.xml', ContentType: CT_APP });
  zip.file(
    '[Content_Types].xml',
    XML_DECL +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      defaults.map((d) => `<Default Extension="${d['Extension'] ?? ''}" ContentType="${d['ContentType'] ?? ''}"/>`).join('') +
      overrides.map((o) => `<Override PartName="${o['PartName'] ?? ''}" ContentType="${o['ContentType'] ?? ''}"/>`).join('') +
      '</Types>',
  );

  for (const entry of Object.values(zip.files)) entry.date = EPOCH;
  await atomicWriteFile(docxPath, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), opts);
}

// ---------------------------------------------------------------------------
// zeroTracePdf — remove the info dictionary, XMP and TeX producer keys
// ---------------------------------------------------------------------------

/**
 * Strip a PDF's metadata structurally (the mandatory last step of every pdf
 * export). The info dictionary is replaced by an empty one, which removes
 * /Producer, /Creator, /Title and TeX's /PTEX.Fullbanner banner together.
 * Every XMP metadata stream is deleted as an object (pdf-lib writes every
 * object it holds, reachable or not), and /Metadata and /PTEX.* keys are
 * dropped from every dictionary. No byte-level edits: they would break the
 * cross-reference offsets. Idempotent. `opts` is passed to the write.
 */
export async function zeroTracePdf(pdfPath: string, opts: AtomicWriteOptions = {}): Promise<void> {
  const pdf = await PDFDocument.load(await readFileGuarded(pdfPath), { updateMetadata: false });
  const ctx = pdf.context;

  const oldInfo = ctx.trailerInfo.Info;
  if (oldInfo instanceof PDFRef) ctx.delete(oldInfo);
  ctx.trailerInfo.Info = ctx.register(ctx.obj({}));

  const metadataStreams: PDFRef[] = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    // Every stream class (PDFRawStream, PDFContentStream, ...) extends PDFStream.
    const dict = obj instanceof PDFDict ? obj : obj instanceof PDFStream ? obj.dict : null;
    if (!dict) continue;
    if (dict.get(PDFName.of('Type')) === PDFName.of('Metadata')) metadataStreams.push(ref);
    for (const key of dict.keys()) {
      const k = key.asString();
      if (k === '/Metadata' || k.startsWith('/PTEX.')) dict.delete(key);
    }
  }
  pdf.catalog.delete(PDFName.of('Metadata'));
  for (const ref of metadataStreams) ctx.delete(ref);

  // Without object streams every dictionary is plain text in the file, so the
  // trace scan (and anyone auditing the file) can read it.
  await atomicWriteFile(pdfPath, Buffer.from(await pdf.save({ updateFieldAppearances: false, useObjectStreams: false })), opts);
}

// ---------------------------------------------------------------------------
// Export errors
// ---------------------------------------------------------------------------

export type ExportFailureKind =
  /** Pandoc or the TeX engine the format needs is not installed. */
  | 'missing-tool'
  /** Pandoc, TeX or a scrub step failed. */
  | 'tool-failed'
  /** The finished file still carries a trace, so it was not written. */
  | 'trace-found'
  /** A citation names a work that is not in CITATIONS.bib. */
  | 'unresolved-citation'
  /** The bibliography or the requested style cannot be used. */
  | 'invalid-input'
  /** A file of the previous export could not be replaced (open in another program, a read-only folder). */
  | 'output-locked';

/** Why an export did not happen. Nothing was written to the export folder. */
export class ExportError extends Error {
  constructor(
    readonly kind: ExportFailureKind,
    message: string,
    readonly details: readonly string[] = [],
  ) {
    super(message);
    this.name = 'ExportError';
  }
}

// ---------------------------------------------------------------------------
// Offline rendering: Markdown and LaTeX with document-level citeproc
// ---------------------------------------------------------------------------

/** The heading over the reference list, as each style names it. */
function referencesHeading(style: string): string {
  if (style === 'mla') return 'Works Cited';
  if (style === 'chicago-notes-bib') return 'Bibliography';
  return 'References';
}

// Private-use code points mark where rendered text goes, so the LaTeX writer
// can escape the prose first and insert already-formatted citations after.
const CITE = (i: number): string => `\uE000${i}\uE001`;
const NOTE = (i: number): string => `\uE002${i}\uE003`;
const REF = (i: number): string => `\uE004${i}\uE005`;
const SENTINEL_RE = /\uE000(\d+)\uE001|\uE002(\d+)\uE003|\uE004(\d+)\uE005/g;

/**
 * Where a citation stands: in the body, in a note the author wrote, or alone
 * in one (the whole of the note's text, with at most the full stop after it).
 */
type Standing = 'body' | 'note' | 'alone';

/**
 * `md` with each citation replaced by a marker, which prints `printed[i]`. In
 * a note style the marker goes after the punctuation that follows the
 * citation, as notes are placed, unless the citation stands in a note the
 * author wrote: it is then written where it stands, as part of that note's
 * text, and makes no note. One that is the whole note takes the full stop
 * after it, which its text ends with. In the other styles a citation in a
 * note is written where it stands, and the author's stop stays.
 */
function markCitations(md: string, cites: readonly Citation[], printed: readonly string[], standing: readonly Standing[], noteStyle: boolean): string {
  let out = '';
  let pos = 0;
  cites.forEach((c, i) => {
    let before = md.slice(pos, c.start);
    pos = c.end;
    if (!noteStyle || standing[i] !== 'body') {
      // A superscript citation (AMA) sits against the word it follows.
      if (!noteStyle && printed[i]!.startsWith('<sup>')) before = before.replace(/[ \t]+$/, '');
      out += before + CITE(i);
      // In a note style the citation's text ends with the stop that was typed after it; in the other styles it does not.
      if (noteStyle && standing[i] === 'alone' && md[pos] === '.') pos += 1;
      return;
    }
    // What a citation of the body leaves in the prose is the author's name, or nothing.
    const inline = printed[i]!;
    if (!inline) before = before.replace(/[ \t]+$/, '');
    out += before + (inline ? CITE(i) : '');
    const punct = /^[.,;:!?]/.exec(md.slice(pos));
    if (punct) {
      out += punct[0];
      pos += punct[0].length;
    }
    out += NOTE(i);
  });
  return out + md.slice(pos);
}

interface OfflineDoc {
  marked: string;
  rendered: RenderedCitations | null;
  /**
   * For each citation, the CSL HTML its marker prints in the text: the
   * citation itself in a style with no notes of its own. In a note style, the
   * author's name (or nothing) for a citation of the body, which makes a note;
   * for one in a note the author wrote, the citation as that note holds it,
   * in parentheses, or after the author's name for a narrative one, as Pandoc
   * writes them, and as it is where it is the whole note.
   */
  printed: readonly string[];
  /** For each citation, where it stands. */
  standing: readonly Standing[];
  /** The first code point of the characters that hold escaped marks (holdEscapes). */
  holders: number;
}

/**
 * The order Pandoc reads the citations in, as indexes into `cites`, where
 * each stands, and which note of the author's holds each (an index into
 * `noteBodies`, -1 for none): the innermost, as that is the note Pandoc
 * counts a citation in, where a note inside another is a note of its own.
 * A citation in a note is read where the outermost note that holds it is
 * referred to (an inline note, where it stands), not where its text is
 * written, which is how a numbered style numbers a work and a note style
 * tells a first citation from a repeated one. A note that is referred to
 * twice is printed twice by Pandoc, the second time as a repeat; a Markdown
 * definition is written once, so it keeps the text of its first reading.
 */
function readingOrder(md: string, cites: readonly Citation[]): { order: number[]; standing: Standing[]; noteOf: number[] } {
  const notes = noteBodies(md);
  // Notes come in the order they start, so the first that holds a citation is the outermost and the last the innermost.
  const held: Array<NoteBody | undefined> = [];
  const noteOf: number[] = [];
  for (const c of cites) {
    let outer: NoteBody | undefined;
    let inner = -1;
    for (let j = 0; j < notes.length && notes[j]!.start <= c.start; j += 1) {
      if (c.end > notes[j]!.end) continue;
      outer ??= notes[j];
      inner = j;
    }
    held.push(outer);
    noteOf.push(inner);
  }
  const at = (i: number): number => {
    const note = held[i];
    return note && note.at >= 0 ? note.at : cites[i]!.start;
  };
  const order = cites.map((_, i) => i).sort((a, b) => at(a) - at(b) || cites[a]!.start - cites[b]!.start);
  const standing = held.map((note, i): Standing => {
    if (!note) return 'body';
    const c = cites[i]!;
    // Pandoc prints a citation that is the whole of a note as the note's text, not as a remark in parentheses.
    return !c.narrative && md.slice(note.start, c.start).trim() === '' && /^\.?\s*$/.test(md.slice(c.end, note.end)) ? 'alone' : 'note';
  });
  return { order, standing, noteOf };
}

/** `html` without the full stop that ends it (and the closing tags and quotation marks after it): a citation's text in a note has none. */
const withoutFinalStop = (html: string): string => html.replace(/\.((?:<\/[a-z]+>|[”’])*)$/i, '$1');

// A `$…$` formula, which holds its own backslashes, or a backslash escape of punctuation.
const FORMULA_OR_ESCAPE = new RegExp(`(\\$(?![\\s$])(?:[^$\\\\]|\\\\.)*?(?<!\\s)\\$(?!\\d))|${ESCAPED_PUNCT.source}`, 'g');
// An escaped mark is held as one private-use character while the text is laid
// out, so that `\#` opens no heading and no writer escapes its backslash. The
// characters come from a block of 128 that the paper does not use: one the
// draft or a title holds itself (an icon font's) stays what it is.
const FIRST_HOLDER_BLOCK = 0xe100;

/** The first code point of a block of 128, from the private use area on, that `text` holds nothing of. */
function freeHolderBlock(text: string): number {
  const taken = new Set<number>();
  for (const ch of text) taken.add(ch.codePointAt(0)! >> 7);
  let block = FIRST_HOLDER_BLOCK >> 7;
  while (taken.has(block)) block += 1;
  return block << 7;
}

/** `md` with each escaped punctuation mark outside code and formulas held as one character of the block at `base`. */
function holdEscapes(md: string, base: number): string {
  const hold = (text: string): string =>
    text.replace(FORMULA_OR_ESCAPE, (_all, formula: string | undefined, mark: string) => formula ?? String.fromCodePoint(base + mark.charCodeAt(0)));
  let out = '';
  let at = 0;
  for (const [a, b] of codeRanges(md)) {
    out += hold(md.slice(at, a)) + md.slice(a, b);
    at = b;
  }
  return out + hold(md.slice(at));
}

/** `text` with each mark held in the block at `base` written by `write`. */
function printMarks(text: string, base: number, write: (mark: string) => string): string {
  const held = new RegExp(`[\\u{${base.toString(16)}}-\\u{${(base + 127).toString(16)}}]`, 'gu');
  return text.replace(held, (c) => write(String.fromCharCode(c.codePointAt(0)! - base)));
}

// The marks that start no markup in Markdown inside a citation's text; any
// other keeps its backslash.
const PLAIN_IN_MARKDOWN: ReadonlySet<string> = new Set([',', ';', ':', '(', ')', '%', '?', '/', '=', '+', '#', '}']);
const markdownMark = (mark: string): string => (PLAIN_IN_MARKDOWN.has(mark) ? mark : `\\${mark}`);

function prepareOffline(md: string, cites: readonly Citation[], entries: CslEntry[], style: string): OfflineDoc {
  const holders = freeHolderBlock(md + JSON.stringify(entries));
  if (cites.length === 0) return { marked: md, rendered: null, printed: [], standing: [], holders };
  // An escaped mark in a citation's own prefix or suffix prints as the mark, as Pandoc prints it.
  const held = cites.map((c) => ({
    ...c,
    items: c.items.map((it) => ({
      ...it,
      ...(it.prefix !== undefined && { prefix: holdEscapes(it.prefix, holders) }),
      ...(it.suffix !== undefined && { suffix: holdEscapes(it.suffix, holders) }),
    })),
  }));
  const { order, standing, noteOf } = readingOrder(md, cites);
  const rendered = renderCitationsInDocument(entries, style, held, { order, noteOf });
  const printed = cites.map((c, i) => {
    const html = rendered.citations[i]!;
    if (!rendered.noteStyle) return html;
    const author = rendered.inline[i]!;
    if (standing[i] === 'body') return author;
    if (standing[i] === 'alone') return html;
    const text = withoutFinalStop(html);
    return c.narrative ? [author, text].filter(Boolean).join(', ') : text && `(${text})`;
  });
  let marked = markCitations(md, cites, printed, standing, rendered.noteStyle).replace(/\s+$/, '');
  if (rendered.bibliography.length > 0) {
    marked += `\n\n## ${referencesHeading(style)}\n\n${rendered.bibliography.map((_, j) => REF(j)).join('\n\n')}`;
  }
  return { marked: `${marked}\n`, rendered, printed, standing, holders };
}

/**
 * `text` with each marker filled in: citations and reference entries through
 * `conv`, notes through `note` (which gets the citation's index).
 */
function fillMarkers(
  text: string,
  printed: readonly string[],
  bibliography: readonly string[],
  conv: (html: string) => string,
  note: (i: number) => string,
): string {
  return text.replace(SENTINEL_RE, (_m, c?: string, n?: string, ref?: string) => {
    if (c !== undefined) return conv(printed[Number(c)] ?? '');
    if (n !== undefined) return note(Number(n));
    return conv(bibliography[Number(ref)] ?? '');
  });
}

/** A note is a sentence: its first letter is a capital ("See", not "see"). Skips leading tags. */
function capitalize(html: string): string {
  return html.replace(/^((?:<[^>]*>|[^\p{L}<])*)(\p{Ll})/u, (_m, pre: string, c: string) => pre + c.toUpperCase());
}

/** `count` footnote labels 1, 2, ... skipping every label the manuscript already uses. */
function freeNoteLabels(md: string, count: number): string[] {
  if (count === 0) return [];
  const taken = new Set([...md.matchAll(NOTE_TOKEN)].map((m) => m[1]!.toLowerCase()));
  const out: string[] = [];
  for (let n = 1; out.length < count; n++) if (!taken.has(String(n))) out.push(String(n));
  return out;
}

function renderMarkdown(doc: OfflineDoc): string {
  const r = doc.rendered;
  if (!r) return doc.marked;
  // In a note style every citation of the body is a note, numbered in order
  // around the author's own footnotes. One in a note the author wrote is part
  // of that note, and has none.
  const noted = r.noteStyle ? r.citations.flatMap((_, i) => (doc.standing[i] === 'body' ? [i] : [])) : [];
  const labels = freeNoteLabels(doc.marked, noted.length);
  const label = new Map(noted.map((cite, k) => [cite, labels[k]!]));
  const markdown = (html: string): string => printMarks(cslHtmlToMarkdown(html), doc.holders, markdownMark);
  const body = fillMarkers(doc.marked, doc.printed, r.bibliography, markdown, (i) => `[^${label.get(i)}]`);
  if (noted.length === 0) return body;
  const notes = noted.map((i) => `[^${label.get(i)}]: ${markdown(capitalize(r.citations[i]!))}`);
  return `${body.replace(/\s+$/, '')}\n\n${notes.join('\n\n')}\n`;
}

/**
 * The offline Markdown→LaTeX writer, used when Pandoc is not installed. It
 * writes a complete, compilable document: a leading `# ` heading becomes the
 * title, `## `/`### ` become sections, other blocks become paragraphs, and
 * citations, notes and references arrive already formatted.
 */
function renderLatex(doc: OfflineDoc): string {
  const lines = holdEscapes(doc.marked, doc.holders).split(/\r?\n/);
  let title = '';
  const body: string[] = [];
  let para: string[] = [];
  const flush = (): void => {
    if (para.length > 0) {
      body.push(escapeLatexText(para.join(' ').trim()));
      para = [];
    }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const h = /^(#{1,3})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      const text = escapeLatexText(h[2]!.trim());
      if (h[1] === '#' && !title) title = text;
      else if (h[1] === '###') body.push(`\\subsection{${text}}`);
      else body.push(`\\section{${text}}`);
    } else if (line.trim() === '') {
      flush();
    } else {
      para.push(line);
    }
  }
  flush();

  const r = doc.rendered;
  const latexMarks = (text: string): string => printMarks(text, doc.holders, escapeLatexText);
  const latex = (html: string): string => latexMarks(cslHtmlToLatex(html, escapeLatexText));
  // The body's marks are printed before the citations and references are filled in.
  const joined = latexMarks(body.join('\n\n'));
  const text = r
    ? fillMarkers(joined, doc.printed, r.bibliography, latex, (i) => `\\footnote{${latex(capitalize(r.citations[i] ?? ''))}}`)
    : joined.replace(SENTINEL_RE, '');

  const preamble = ['\\documentclass{article}', '\\usepackage[utf8]{inputenc}', '\\usepackage[T1]{fontenc}'];
  if (title) preamble.push(`\\title{${latexMarks(title)}}`, '\\author{}', '\\date{}');
  preamble.push('\\begin{document}');
  if (title) preamble.push('\\maketitle');
  return `${preamble.join('\n')}\n\n${text}\n\n\\end{document}\n`;
}

// ---------------------------------------------------------------------------
// Pandoc
// ---------------------------------------------------------------------------

// Writes into the staging folder skip fsync: the folder is deleted when the
// export ends, and only the copies in the export folder need to be durable.
const STAGED: AtomicWriteOptions = { fsync: false };

/**
 * The sentence pdflatex's refusal opens with, as pdflatex spells the code
 * point: `pdflatex cannot set the character ≤ (U+2264)`. A character that
 * would act on what is printed around it, or show as nothing (a character that
 * is not text, a combining mark, a space), is named by its code point alone.
 */
const unsetCharacterLead = (char: string): string => {
  const point = `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`;
  const visible = !holdsNonText(char) && !/[\p{M}\p{Zs}]/u.test(char);
  return `pdflatex cannot set the character ${visible ? `${char} (${point})` : point}`;
};

/**
 * pdflatex stopped at a character it has no definition for, typed in the text
 * or inside a formula: not a fault of pensmith's, and one only the paper or
 * the format can mend. Its message names the character as pdflatex does
 * (`U+2264`); buildExport adds where the character stands (unsetCharacterRefusal).
 */
export class TexUnsetCharacterError extends ExportError {
  /** Its code point. */
  readonly codePoint: number;

  constructor(
    /** The character itself. */
    readonly char: string,
  ) {
    super('invalid-input', `${unsetCharacterLead(char)}.`);
    this.name = 'TexUnsetCharacterError';
    this.codePoint = char.codePointAt(0)!;
  }
}

/**
 * Run Pandoc for an export in `cwd`; its warnings (stderr), or an ExportError
 * that names the failure. A pdf runs TeX in its sandbox (TEX_SANDBOX_ENV),
 * in a temporary folder the sandbox may open files in (texTempRoot), and
 * names the pdflatex to run by its absolute path, so Pandoc never looks the
 * engine up by name from the export's folder. A pdf that fails on a character
 * pdflatex cannot set is a TexUnsetCharacterError. Exported for its test.
 */
export async function runExportPandoc(
  args: string[],
  cwd: string,
  format: ExportFormat,
  /** The folder TeX is given for its temporary files, as the export found it once; looked for here when not given. */
  texRoot: string | null = format === 'pdf' ? texTempRoot() : null,
): Promise<string> {
  let run: { args: string[]; opts: PandocRunOptions } = { args, opts: { cwd } };
  if (format === 'pdf') {
    const pdflatex = programToRun('pdflatex', cwd);
    if (pdflatex === null) throw new ExportError('missing-tool', 'No PDF engine is installed (Pandoc needs pdflatex).');
    const temp = texRoot === null ? {} : { TMPDIR: texRoot, TMP: texRoot, TEMP: texRoot };
    run = { args: [...args, `--pdf-engine=${pdflatex}`], opts: { cwd, env: { ...TEX_SANDBOX_ENV, ...temp } } };
  }
  try {
    return (await runPandoc(run.args, run.opts)).stderr;
  } catch (err) {
    if (!(err instanceof PandocError)) throw err;
    if (err.kind === 'missing') throw new ExportError('missing-tool', err.message);
    if (format === 'pdf' && (err.code === 47 || /not found\. Please select a different --pdf-engine/i.test(err.stderr))) {
      throw new ExportError('missing-tool', 'No PDF engine is installed (Pandoc needs pdflatex or another TeX engine).', [lastLines(err.stderr)]);
    }
    const unset = format === 'pdf' ? TEX_UNSET_CHARACTER.exec(err.stderr) : null;
    const code = unset ? Number.parseInt(unset[1]!, 16) : 0;
    if (code > 0 && code <= 0x10ffff) throw new TexUnsetCharacterError(String.fromCodePoint(code));
    const refused = TEX_REFUSED_READ.exec(err.stderr);
    if (format === 'pdf' && refused) {
      const file = refused[1]!;
      // Pandoc's own input file in its temporary folder is not the paper's fault: the sandbox refuses a dot in the path.
      if (basename(dirname(file)).startsWith('tex2pdf.') && (texRoot === null || path.resolve(dirname(dirname(file))) === path.resolve(texRoot))) {
        throw new ExportError(
          'tool-failed',
          `TeX's sandbox refused to read its own input file, ${file}: it refuses a path with a part that starts with a dot, and TeX's ` +
            'temporary folder has one. This is not a fault of the paper. Set TMPDIR to a writable folder whose path has no part ' +
            'starting with a dot (for example /tmp), or export with --format docx.',
          [lastLines(err.stderr)],
        );
      }
      throw new ExportError(
        'invalid-input',
        `The paper asks TeX to read or write a file outside the export (${file}), most likely a command in TeX math; ` +
          'pensmith never lets TeX open a local file. Remove the command from the text.',
        [lastLines(err.stderr)],
      );
    }
    if (err.kind === 'timeout') throw new ExportError('tool-failed', 'Pandoc did not finish within 3 minutes.');
    throw new ExportError('tool-failed', err.message, [lastLines(err.stderr)]);
  }
}

/**
 * `s` with control and format characters (an escape, a bidirectional override)
 * as spaces, so what a paper holds cannot move a terminal's cursor or colour
 * or reorder its text.
 */
const plain = (s: string): string => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ');

/** `s` on one line, cut to 80 characters, for a refusal's details; control and format characters are spaces (plain). */
const shown = (s: string): string => {
  const line = plain(s).replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

// TeX's ^^ notation turns character codes into characters, a backslash
// among them, before TeX reads a command: `^^5cinput` is `\input`. Pandoc's
// math reader takes it as text, so a formula holding it is refused itself.
const TEX_CHAR_CODE = '^^';

// It takes the argument of \label and \tag as written, to the first `}`,
// without reading it; TeX runs it, and prints a \tag's in the pdf. One that
// holds a command, a brace or a comment is refused (group 1 is unmatched).
const TEX_LABEL = new RegExp(`${commandPattern('label|tag').source}(\\s*\\*?\\s*\\{[^{}\\\\%]*\\})?`, 'g');

/**
 * Whether TeX could run, in formula `tex`, a command Pandoc's math reader
 * passes over: a definition is not on the list (definesCommand), so
 * unlistedMathCommands finds it too.
 */
function unreadByMathReader(tex: string): boolean {
  return tex.includes(TEX_CHAR_CODE) || [...tex.matchAll(TEX_LABEL)].some((m) => m[1] === undefined) || unlistedMathCommands(tex).length > 0;
}

/**
 * Why Pandoc may not make a .`format` of `md`, or null when it may: what in
 * it would make Pandoc or TeX read a local file, fetch an address or run a
 * program.
 *   - An image in a docx or pdf, which Pandoc embeds from wherever its
 *     address points: a path outside the paper, or a URL it would fetch
 *     itself, outside http.ts's checks and offline mode. (The LaTeX writer
 *     only names an image.)
 *   - In a pdf or a .tex, TeX math that Pandoc's own math reader cannot
 *     read, or that it passes over unread (unreadByMathReader: TeX's ^^
 *     character codes, a \label's or \tag's argument, and any command, read
 *     as TeX reads it, that the reader does not convert, a definition among
 *     them).
 *     Math is the one text Pandoc passes to TeX as written, and the math
 *     reader knows only math commands, so this keeps out a command that
 *     reads a file (`\input`), writes one or runs a program (`\write18`), on
 *     any TeX engine: TeX Live's sandbox (TEX_SANDBOX_ENV) is not read by
 *     MiKTeX, and a .tex is compiled by the user's own TeX.
 * The text is read in Pandoc's sandbox (`prior`: a reading of `md` the
 * caller already has); with no Pandoc there is nothing to ask (a .tex is
 * then written by the offline writer, which escapes math).
 */
export async function pandocRefusal(md: string, format: ExportFormat, prior?: PandocReading): Promise<ExportError | null> {
  if (format === 'md') return null;
  const reading = prior ?? await readWithPandoc(md);
  if (reading.status === 'missing') return null;
  if (reading.status === 'failed') return new ExportError('tool-failed', `Pandoc could not read the text (${reading.why}).`);
  if (format !== 'latex' && reading.images.length > 0) {
    return new ExportError(
      'invalid-input',
      `The paper holds an image, which pensmith does not put in a .${format}: Pandoc would read the file or fetch the ` +
        "address itself, outside pensmith's checks. Remove it and add the figure to the exported document yourself " +
        '(an export with --format md keeps it as written).',
      reading.images.map((src) => `image: ${shown(src)}`),
    );
  }
  if (format === 'docx') return null;
  const math = await mathPandocCannotRead(reading);
  if (math.status === 'failed') return new ExportError('tool-failed', `Pandoc could not read the paper's math (${math.why}).`);
  const unsafe = [...new Set(reading.math.map((m) => m.tex))].filter((tex) => math.unread.has(tex) || unreadByMathReader(tex));
  if (unsafe.length === 0) return null;
  const ext = format === 'latex' ? 'tex' : format;
  const detail = (tex: string): string => {
    const unknown = unlistedMathCommands(tex);
    return `math: ${shown(tex)}${unknown.length > 0 ? ` (not math: ${unknown.slice(0, 3).join(' ')})` : ''}`;
  };
  return new ExportError(
    'invalid-input',
    `The paper's math holds TeX that Pandoc's math reader does not read as math, which pensmith does not pass to TeX in a .${ext}: ` +
      'TeX would run it as a command, which may read a local file into the document or run a program. ' +
      'Write each formula with standard math commands only: no definition such as \\newcommand, no command in a \\label or ' +
      '\\tag, no ^^ character codes, and no text or cross-reference command such as \\emph or \\eqref ' +
      '(an export with --format docx or md keeps it as written).',
    [...new Set(unsafe.map(detail))],
  );
}

const TRACE_REFUSAL = 'The exported file would carry a trace of pensmith or of this computer, so it was not written.';

/**
 * The refusal for pensmith's own marks (its name, the marker round the data
 * its prompts show, a path in its paper folder) in the text an export is made
 * from, or null when it holds none. `name` names the text in the refusal.
 *
 * The finished files are scanned too, but a scan of a file reads only what
 * the format leaves readable: TeX compresses a PDF's page text, so a mark in
 * a paper's body was in no byte the scan saw. The text is the same for every
 * format, so it is read here, before any is made: as written, and as Pandoc
 * prints it (`reading`: Pandoc's reading of the text, when there is one),
 * where a character reference or an escape spells a mark the text does not.
 */
export function markRefusal(md: string, name: string, reading?: PandocReading): ExportError | null {
  const printed = reading?.status === 'read' ? reading.prose.text : '';
  const marks = pensmithMarks(`${md}\n${printed}`);
  if (marks.length === 0) return null;
  return new ExportError('trace-found', TRACE_REFUSAL, marks.map((m) => describeFinding({ file: name, ...m })));
}

/**
 * The refusal for a reference-list container in the text an export is made
 * from (refsContainerProblem), or null. The export adds the one such div the
 * reference list belongs in; `own` is how many of those `md` holds (it is
 * the text given to Pandoc), and `reading` Pandoc's reading of it.
 */
function refsContainerRefusal(md: string, reading?: PandocReading, own = 0): ExportError | null {
  const problem = refsContainerProblem(md, reading, own);
  if (problem === null) return null;
  return new ExportError(
    'invalid-input',
    'The paper holds a container for the reference list, which pensmith does not export: only the reference list the export adds ' +
      'itself, from CITATIONS.bib, may be printed as one. Delete the div and its text.',
    [problem],
  );
}

// How to write two works in one pair of brackets.
const SECOND_KEY_ADVICE = 'Put a semicolon between the works of one bracket, as in [@a; @b].';

/**
 * The refusal for a citation Pandoc reads inside another citation of the text
 * it is given (`reading`: its reading of `md`), where the grammar's own
 * reading found no second key in a citation's brackets, or null. Pandoc
 * prints such a citation in place of the outer one, or not at all.
 */
function citedWithinRefusal(md: string, reading: PandocReading): ExportError | null {
  const within = citedWithinUnreported(md, reading);
  if (within.length === 0) return null;
  return new ExportError(
    'invalid-input',
    `The paper holds a citation that Pandoc reads inside another citation, which the export neither renders nor lists. ${SECOND_KEY_ADVICE}`,
    within.map(({ key, within: outer }) => `@${key} inside the citation of @${outer}`),
  );
}

// Pandoc's warning for a second definition of a label, which replaces the
// first for every use of it: `Duplicate note reference '1' at line 7 column 1`
// and `Duplicate link reference '[src]' at line 9 column 1`. A link label may
// run over a line.
const DUPLICATE_LABEL = /Duplicate (note|link) reference '([^]*?)' at /g;

/** The labels Pandoc's `warnings` say are defined twice, each once, as typed in the text: `[^1]`, `[src]`. */
function labelsDefinedTwice(warnings: string): string[] {
  const labels = [...warnings.matchAll(DUPLICATE_LABEL)].map((m) => (m[1] === 'note' ? `[^${m[2]!}]` : m[2]!.replace(/\s+/g, ' ')));
  return [...new Set(labels)];
}

// Pandoc's warning for a note nothing refers to, which it leaves out of the
// document with the works cited in it: `Note with key '2-1' defined at line
// 14 column 1 but not used.` Only a label in the form compile writes for a
// label two sections share (`<section>-<label>`, OWN_LABEL_START) is read: a
// note of that form had a mark when its section was verified, unless the
// note was already spare there.
const UNUSED_OWN_NOTE = new RegExp(String.raw`Note with key '(${OWN_LABEL_START}[^']*)' defined at `, 'g');

/** The notes compile wrote a label for that Pandoc's `warnings` say nothing uses, each once, as written: `[^2-1]`. */
function ownNotesUnused(warnings: string): string[] {
  return [...new Set([...warnings.matchAll(UNUSED_OWN_NOTE)].map((m) => `[^${m[1]!}]`))];
}

// The definition of a note under a label of that form, after what compile
// lets stand before a definition on its line (BEFORE_NOTE_DEFINITION).
const OWN_NOTE_DEFINITION = new RegExp(String.raw`^${BEFORE_NOTE_DEFINITION}\[\^(${OWN_LABEL_START}[^\]\s]+)\]:`, 'gm');

/**
 * The notes of `md` that compile wrote a label for and no mark refers to, by
 * the text alone: the label stands nowhere in it but in its definitions. A
 * definition shown in code is no note. An export made without Pandoc has no
 * warning of Pandoc's to read.
 */
function ownNotesUnmarked(md: string): string[] {
  const code = codeRanges(md);
  const defined = new Map<string, number>();
  for (const m of md.matchAll(OWN_NOTE_DEFINITION)) {
    if (!inSorted(code, m.index + m[0].indexOf('['))) defined.set(m[1]!, (defined.get(m[1]!) ?? 0) + 1);
  }
  return [...defined].filter(([label, times]) => md.split(`[^${label}]`).length - 1 === times).map(([label]) => `[^${label}]`);
}

/** The refusal for the notes `unused`, which compile wrote a label for and no mark refers to; `leftOut` says what becomes of such a note. */
function unusedNotesRefusal(unused: readonly string[], leftOut: string): ExportError {
  return new ExportError(
    'invalid-input',
    `The paper defines a footnote that no mark in it refers to, so ${leftOut}. compile wrote its label as <section>-<label> because ` +
      'another section uses the label too; if the mark stood in a table, the longer label may have moved it out of its cell. Give the ' +
      'note a label no other section uses (or delete a note nothing refers to), verify the section and compile again.',
    [...unused],
  );
}

/** Turn unknown narrative `@word`s into plain text so Pandoc does not cite them. */
function escapeUncited(md: string, ignored: readonly Citation[]): string {
  let out = md;
  for (const c of [...ignored].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, c.start)}\\${out.slice(c.start)}`;
  }
  return out;
}

/**
 * TeX commands for a few symbols a paper types as the character itself, which a
 * refusal offers as the way to keep them in a PDF. Only symbols whose math
 * form is certain are listed: a letter such as Cyrillic has none.
 */
const TEX_MATH_FORMS: ReadonlyMap<string, string> = new Map(
  Object.entries({
    '≤': '\\le', '≥': '\\ge', '≠': '\\ne', '≈': '\\approx', '±': '\\pm', '×': '\\times', '−': '-', '→': '\\to', '∞': '\\infty',
    'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'ε': '\\epsilon', 'ζ': '\\zeta', 'η': '\\eta', 'θ': '\\theta',
    'ι': '\\iota', 'κ': '\\kappa', 'λ': '\\lambda', 'μ': '\\mu', 'ν': '\\nu', 'ξ': '\\xi', 'π': '\\pi', 'ρ': '\\rho', 'σ': '\\sigma',
    'τ': '\\tau', 'υ': '\\upsilon', 'φ': '\\phi', 'χ': '\\chi', 'ψ': '\\psi', 'ω': '\\omega',
    'Γ': '\\Gamma', 'Δ': '\\Delta', 'Θ': '\\Theta', 'Λ': '\\Lambda', 'Ξ': '\\Xi', 'Π': '\\Pi', 'Σ': '\\Sigma', 'Φ': '\\Phi', 'Ψ': '\\Psi', 'Ω': '\\Omega',
  }),
);

/**
 * Why a PDF cannot be made of a paper that holds a character pdflatex cannot
 * set: the character, where it stands (the first line of the manuscript that
 * holds it, with its section, else the first cited entry that holds it, else
 * text the export adds) and what the user can do. pdflatex stops at the
 * first such character, so others may follow.
 */
function unsetCharacterRefusal(err: TexUnsetCharacterError, md: string, name: string, entries: readonly CslEntry[]): ExportError {
  const more = 'pdflatex stops at the first such character, so other characters may follow it.';
  const other = 'export with --format docx, or with --format latex and typeset the .tex with xelatex or lualatex yourself';
  const lines = mdLines(md);
  const at = lines.findIndex((l) => l.text.includes(err.char));
  if (at >= 0) {
    const line = lines[at]!;
    // The section the line stands in, as compile reads the paper's headings; one with no title names nothing.
    const heading = headingsOf(md).filter((h) => h.level === 2 && h.text !== '' && h.start <= line.end).at(-1)?.text;
    const tex = TEX_MATH_FORMS.get(err.char);
    const advice = tex === undefined ? '' : `, or write the symbol as its TeX command ($${tex}$ in the text, ${tex} inside a formula)`;
    return new ExportError(
      'invalid-input',
      `${unsetCharacterLead(err.char)}, so this paper cannot be made as a PDF. It stands in ` +
        `${heading === undefined ? '' : `section "${plain(heading)}" of `}.paper/${name}, line ${at + 1}. ${more} Instead ${other}${advice}.`,
      [`line ${at + 1}: ${shown(line.text)}`],
    );
  }
  const holds = (v: unknown): boolean => JSON.stringify(v ?? null).includes(err.char);
  const fieldsOf = (e: CslEntry): string[] => Object.keys(e).filter((k) => holds(e[k]));
  const entry = entries.find((e) => fieldsOf(e).length > 0);
  const where = entry
    ? `in the entry [@${entry.id}] (its ${new Intl.ListFormat('en').format(fieldsOf(entry))}), which the paper cannot change`
    : 'in text the export adds (a reference list heading, or a phrase of the citation style), or the manuscript spells it so that it is not seen as typed (a character reference such as &le;)';
  return new ExportError('invalid-input', `${unsetCharacterLead(err.char)}, so this paper cannot be made as a PDF. It is ${where}. ${more} Instead ${other}.`);
}

async function pandocExport(
  stage: string,
  stem: string,
  /** The manuscript's file name, for a refusal. */
  name: string,
  md: string,
  cites: readonly Citation[],
  ignored: readonly Citation[],
  style: string,
  format: 'docx' | 'pdf' | 'latex',
  /** The folder TeX is given for its temporary files (texTempRoot, found once by the export); null for any other format. */
  texRoot: string | null,
): Promise<string> {
  let manuscript = escapeUncited(md, ignored).replace(/\s+$/, '');
  // The one div citeproc is to fill with the reference list.
  const ownRefs = cites.length > 0 ? 1 : 0;
  if (ownRefs > 0) manuscript += `\n\n## ${referencesHeading(style)}\n\n::: {#${REFS_ID}}\n:::`;
  manuscript += '\n';
  const reading = await readWithPandoc(manuscript);
  // What Pandoc or TeX would read or run comes first: it says more of a text that holds both.
  const refusal = await pandocRefusal(manuscript, format, reading)
    ?? markRefusal(md, name, reading)
    ?? refsContainerRefusal(manuscript, reading, ownRefs)
    ?? citedWithinRefusal(manuscript, reading);
  if (refusal) throw refusal;
  await atomicWriteFile(join(stage, 'manuscript.md'), manuscript, STAGED);

  const ext = format === 'latex' ? 'tex' : format;
  const output = `${stem}.${ext}`;
  const args = [
    'manuscript.md',
    ...PANDOC_READER,
    '--to', format,
    '--output', output,
    // A leading `# Title` becomes the document title; sections become level 1.
    '--shift-heading-level-by=-1',
    // Keep the title and any author out of the PDF metadata LaTeX would write.
    '--variable', 'title-meta=',
    '--variable', 'author-meta=',
  ];
  if (format === 'latex') args.push('--standalone');
  if (cites.length > 0) {
    await atomicWriteFile(join(stage, 'style.csl'), await readFileGuarded(cslFilePath(style)), STAGED);
    args.push('--citeproc', '--csl', 'style.csl', '--bibliography', 'CITATIONS.bib');
  }

  const warnings = await runExportPandoc(args, stage, format, texRoot);
  const missing = [...warnings.matchAll(/Citeproc: citation (\S+) not found/g)].map((m) => m[1]!);
  if (missing.length > 0) {
    throw new ExportError('unresolved-citation', 'Pandoc found citations with no bibliography entry.', missing);
  }
  const twice = labelsDefinedTwice(warnings);
  if (twice.length > 0) {
    throw new ExportError(
      'invalid-input',
      'The paper holds a footnote or link label that is defined more than once. Pandoc prints one of the definitions under every use ' +
        'of the label, so a claim would be exported with another note or address. Give each note and each link a label of its own ' +
        '(compile writes a label as <section>-<label>), verify the section and compile again.',
      twice,
    );
  }
  const unused = ownNotesUnused(warnings);
  if (unused.length > 0) {
    throw unusedNotesRefusal(unused, 'Pandoc leaves the note out, and the sources cited in it out of the reference list');
  }

  const outPath = join(stage, output);
  try {
    if (format === 'docx') await zeroTracePatch(outPath, STAGED);
    else if (format === 'pdf') await zeroTracePdf(outPath, STAGED);
    else {
      // Pandoc's LaTeX template signs the PDF it will make: pdfcreator={LaTeX via pandoc}.
      const tex = await readFileGuarded(outPath, 'utf8');
      await atomicWriteFile(outPath, tex.replace(/pdfcreator=\{LaTeX via pandoc\}/g, 'pdfcreator={}'), STAGED);
    }
  } catch (err) {
    throw new ExportError('tool-failed', `Could not remove the document metadata: ${err instanceof Error ? err.message : String(err)}`);
  }
  // manuscript.md and style.csl stay behind: only the files exportDraft lists
  // ship, and the staging folder is removed when the export ends.
  return outPath;
}

// ---------------------------------------------------------------------------
// exportDraft
// ---------------------------------------------------------------------------

export const EXPORT_FORMATS = ['docx', 'pdf', 'latex', 'md'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** The start of the name of an export's staging folder, made in .paper/ (mkdtemp adds the rest). */
const STAGE_PREFIX = '.export-';

/**
 * Why `format` cannot be made on this machine, and what to install, or null
 * when it can: a docx or pdf needs Pandoc, and a pdf pdflatex too (the TeX
 * engine Pandoc uses) and a temporary folder its sandbox may open files in
 * (`tempRoot`, which is asked only for a pdf, as `pdfEnginePresent` is). A program
 * PATH offers only through a relative entry is named (the export would
 * refuse to run it), looked for from where the export runs it: its staging
 * folder in `paper` (the paper's .paper/ folder), and the current folder.
 */
export function formatUnavailable(
  format: ExportFormat,
  pandocPresent: boolean,
  paper: string,
  pdfEnginePresent: () => boolean = isPdfEnginePresent,
  tempRoot: () => string | null = texTempRoot,
): { reason: string; remedy: string } | null {
  if (format !== 'docx' && format !== 'pdf') return null;
  // The staging folder is made only once the export starts; a name in the
  // same folder resolves a relative entry (`../../tools`) as it will.
  const stage = join(paper, STAGE_PREFIX);
  if (!pandocPresent) {
    const relative = relativePathProgram('pandoc', stage);
    if (relative) return onRelativePath('Pandoc', relative.entry, format, 'md');
    return {
      reason: `Pandoc is not installed, so a .${format} cannot be made.`,
      remedy: `Install Pandoc (https://pandoc.org/installing.html)${format === 'pdf' ? ' and a TeX engine' : ''}, or export with --format md.`,
    };
  }
  if (format === 'pdf' && !pdfEnginePresent()) {
    const relative = relativePathProgram('pdflatex', stage);
    if (relative) return onRelativePath('pdflatex', relative.entry, format, 'docx or md');
    return {
      reason: 'No PDF engine is installed (Pandoc needs pdflatex), so a .pdf cannot be made.',
      remedy: 'Install a TeX distribution with pdflatex (TeX Live, MiKTeX or MacTeX), or export with --format docx or md.',
    };
  }
  if (format === 'pdf' && tempRoot() === null) {
    return {
      reason:
        `TeX has no temporary folder it may use, so a .pdf cannot be made: its sandbox refuses a path with a part that starts with a dot, ` +
        `and no writable folder without one was found (the system's temporary folder is ${tmpdir()}).`,
      remedy: 'Set TMPDIR to a writable folder whose path has no part starting with a dot (for example /tmp), or export with --format docx or md.',
    };
  }
  return null;
}

/**
 * Why `format` cannot be made when PATH offers `program` only through the
 * relative entry `entry`: pensmith runs a program only from an absolute PATH
 * folder, as a relative entry finds whatever the current folder holds.
 */
function onRelativePath(program: string, entry: string, format: ExportFormat, other: string): { reason: string; remedy: string } {
  return {
    reason: `${relativeEntryReason(program, entry)}, so a .${format} cannot be made.`,
    remedy: `${relativeEntryRemedy(program)}; or export with --format ${other}.`,
  };
}

export interface ExportOptions {
  /** The manuscript to export (the compiled DRAFT.md or the humanized FINAL.md). */
  inputPath: string;
  /**
   * The manuscript's text as the caller already read and checked it, so the
   * bytes exported are the bytes checked; read from inputPath otherwise.
   */
  markdown?: string;
  /** CITATIONS.bib as the caller already read and checked it; read from the paper folder otherwise. */
  bibText?: string;
  /** The export folder; defaults to `<paperDir>/export`. */
  outputDir?: string;
  format: ExportFormat;
  /** Project root for paperDir() resolution. */
  paperRoot?: string;
  /** Injectable Pandoc presence (deterministic tests); defaults to a live probe. */
  pandocPresent?: boolean;
  /** Citation style key (`apa`, `ieee`, ...). Defaults to `apa`. */
  style?: string;
  /**
   * The files the previous export wrote, by name, with the SHA-256 of their
   * bytes (EXPORT.json). An old file of a deliverable's name whose bytes
   * differ, or that is not listed, was not written by pensmith or was changed
   * since, so it is kept, not deleted.
   */
  previousFiles?: Readonly<Record<string, string>>;
}

export interface ExportResult {
  outputPath: string;
  format: ExportFormat;
  pandocUsed: boolean;
  /** The exported bibliography files; absent when the paper cites nothing. */
  bibPath?: string;
  risPath?: string;
  /** The keys the exported paper cites, in first-appearance order. */
  citedKeys: string[];
  /** Each file this export wrote, by name, with the SHA-256 of its bytes. */
  files: Record<string, string>;
  /** Files of the previous export kept rather than deleted (see previousFiles), and where; null when none. */
  kept: MovedFiles | null;
  /** Files an earlier export that was stopped part way had moved aside, and where they are now. */
  recovered: MovedFiles[];
}

/** Files of an earlier export moved out of the export folder, and the folder they are in. */
export interface MovedFiles {
  dir: string;
  names: string[];
}

const DELIVERABLE_EXTS = ['md', 'docx', 'pdf', 'tex'];

// How the export reads citations against the bibliography; compile reads them the same way.
export { exportCitations };

function traceFormat(file: string): TraceFormat {
  const ext = extname(file).slice(1);
  return ext === 'tex' ? 'latex' : (ext as TraceFormat);
}

/** The refusal for a file of the export folder that could not be moved or written. */
function lockedError(exportDir: string, name: string, err: unknown, leftIn: string | null): ExportError {
  const code = (err as NodeJS.ErrnoException | null)?.code ?? (err instanceof Error ? err.message : String(err));
  return new ExportError(
    'output-locked',
    `${join(exportDir, name)} could not be replaced (${code}): it may be open in another program, or the folder may be read-only. ` +
      `Close it and run pensmith done again. ${leftIn === null ? 'The previous export was left as it was.' : `Some files of the previous export could not be put back; they are in ${leftIn}.`}`,
  );
}

// The holding folder a replacement moves the previous export into, beside
// the export folder, named with the process ID of the run that made it.
const HOLD_PREFIX = '.export-old-';
const HOLD_NAME = new RegExp(`^${HOLD_PREFIX.replace(/\./g, '\\.')}(?:(\\d+)-)?`);

/** Whether process `pid` is running (one of another user's counts). */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Holding folders that an earlier run left beside the export folder: it was
 * stopped (killed, or the machine lost power) between moving the previous
 * export aside and putting it back or deleting it, so they hold the user's
 * earlier files. Each is moved to `${keepDir}-stopped-<n>`, where done names
 * it. One whose run is still going (this process, or a running one) is
 * another export at work and is left alone.
 */
async function recoverStoppedHolds(parent: string, keepDir: string): Promise<MovedFiles[]> {
  let entries: string[];
  try {
    entries = await readdirGuarded(parent);
  } catch {
    return [];
  }
  const out: MovedFiles[] = [];
  for (const name of entries.sort()) {
    const m = HOLD_NAME.exec(name);
    if (!m) continue;
    const pid = m[1] === undefined ? null : Number(m[1]);
    if (pid !== null && (pid === process.pid || running(pid))) continue;
    const from = join(parent, name);
    const names = await readdirGuarded(from).catch(() => null);
    if (names === null) continue;
    if (names.length === 0) {
      await removePath(from);
      continue;
    }
    out.push({ dir: await moveFolder(from, `${keepDir}-stopped-${out.length + 1}`), names: names.sort() });
  }
  return out;
}

/** Move folder `from` to `to`; the folder the files are in afterwards (`from` when the move failed). */
async function moveFolder(from: string, to: string): Promise<string> {
  try {
    await ensureDir(dirname(to));
    await atomicRename(from, to);
    return to;
  } catch {
    return from;
  }
}

/**
 * Run `step` on each item in order, stopping at the first failure: the items
 * it succeeded for, and the item it failed for, with the error. The items
 * after a failure are never touched.
 */
async function eachUntilFailure<T>(
  items: readonly T[],
  step: (item: T) => Promise<unknown>,
): Promise<{ done: T[]; failed: { item: T; err: unknown } | null }> {
  const done: T[] = [];
  for (const item of items) {
    try {
      await step(item);
    } catch (err) {
      return { done, failed: { item, err } };
    }
    done.push(item);
  }
  return { done, failed: null };
}

/**
 * Put `files` into `exportDir` in place of the previous export, whole or not
 * at all. Every file there with one of `names` is first moved aside into a
 * holding folder beside the export folder; if one cannot be moved (open in
 * another program on Windows, a read-only folder), those already moved are
 * put back and nothing has changed. Then the new files are written, and if
 * one cannot be, that is undone the same way. Last, each old file whose bytes
 * are those the previous export wrote (`previous`) is deleted; any other was
 * not written by pensmith or was changed since, so it is moved to `keepDir`.
 * Then, and only then, what an earlier run that was stopped part way left in
 * its holding folder is moved out of it (recoverStoppedHolds): done names
 * those files only when the export succeeds, so a refused one moves none.
 */
async function replaceExport(
  exportDir: string,
  names: readonly string[],
  files: ReadonlyArray<{ name: string; bytes: Buffer }>,
  previous: Readonly<Record<string, string>>,
  keepDir: string,
): Promise<Pick<ExportResult, 'kept' | 'recovered'>> {
  await ensureDir(exportDir);
  const present = names.filter((n) => existsSync(join(exportDir, n)));
  const hold = await makeTempDir(dirname(exportDir), `${HOLD_PREFIX}${process.pid}-`);
  /** Put the `moved` files back; the holding folder, when one could not be. */
  const putBack = async (moved: readonly string[]): Promise<string | null> => {
    let stuck = false;
    for (const n of moved) {
      try {
        await atomicRename(join(hold, n), join(exportDir, n));
      } catch {
        stuck = true;
      }
    }
    if (stuck) return hold;
    await removePath(hold);
    return null;
  };
  const moves = await eachUntilFailure(present, (n) => atomicRename(join(exportDir, n), join(hold, n)));
  const moved = moves.done;
  if (moves.failed) throw lockedError(exportDir, moves.failed.item, moves.failed.err, await putBack(moved));
  // Written from the bytes scanned rather than moved: the export folder may be on another disk.
  const writes = await eachUntilFailure(files, (f) => atomicWriteFile(join(exportDir, f.name), f.bytes));
  if (writes.failed) {
    for (const f of writes.done) await removePath(join(exportDir, f.name)).catch(() => undefined);
    throw lockedError(exportDir, writes.failed.item.name, writes.failed.err, await putBack(moved));
  }
  // The export is in place. What pensmith wrote last time goes; anything else stays, in keepDir.
  const same = await Promise.all(
    moved.map(async (n) => {
      try {
        return previous[n] !== undefined && sha256(await readFileGuarded(join(hold, n))) === previous[n];
      } catch {
        return false;
      }
    }),
  );
  const kept: string[] = [];
  for (const [i, n] of moved.entries()) {
    if (same[i]) await removePath(join(hold, n));
    else kept.push(n);
  }
  let keptIn: MovedFiles | null = null;
  if (kept.length === 0) await removePath(hold);
  else keptIn = { dir: await moveFolder(hold, keepDir), names: kept };
  return { kept: keptIn, recovered: await recoverStoppedHolds(dirname(exportDir), keepDir) };
}

/** An export made and checked, in memory: nothing is in the export folder yet. */
interface BuiltExport {
  exportDir: string;
  stem: string;
  /** The files that would ship, with the bytes that were scanned. */
  files: ReadonlyArray<{ name: string; bytes: Buffer }>;
  /** The name of the file made from the manuscript. */
  outputName: string;
  /** The keys the exported paper cites, in first-appearance order. */
  citedKeys: string[];
  /** Whether Pandoc made it. */
  pandocUsed: boolean;
  /** Whether a bibliography was exported. */
  hasBibliography: boolean;
}

/**
 * Make every file of an export in a staging folder, and scan each for
 * traces. All of an export's refusals are made here: the export folder is
 * not touched, and the staging folder is gone when this returns or throws.
 */
async function buildExport(opts: ExportOptions): Promise<BuiltExport> {
  const { inputPath, format } = opts;
  const paper = paperDir(opts.paperRoot);
  const exportDir = opts.outputDir ?? join(paper, 'export');
  const style = opts.style ?? 'apa';
  if (!SUPPORTED_STYLES.includes(style)) {
    throw new ExportError('invalid-input', `Unknown citation style '${style}'. Supported: ${SUPPORTED_STYLES.join(', ')}.`);
  }
  const stem = basename(inputPath, extname(inputPath));
  // Each export replaces DRAFT.*, FINAL.*, <stem>.* and CITATIONS.* in the
  // export folder, so it must not be the paper folder (the canonical
  // CITATIONS.bib) or the folder that holds the manuscript itself.
  const target = realPath(exportDir);
  if (target === realPath(paper) || target === realPath(dirname(inputPath))) {
    throw new ExportError(
      'invalid-input',
      `The export folder ${exportDir} holds the manuscript or the paper's own files, which an export would replace. Choose another folder.`,
    );
  }
  const md = opts.markdown ?? await readFileGuarded(inputPath, 'utf8');

  // Citations and the works they cite.
  const bibPathSrc = join(paper, 'CITATIONS.bib');
  const bibText = opts.bibText ?? (existsSync(bibPathSrc) ? await readFileGuarded(bibPathSrc, 'utf8') : '');
  let entries: CslEntry[] = [];
  let identifiers = new Map<string, Record<string, string>>();
  try {
    entries = await readBibEntries(bibText);
    identifiers = await readIdentifierFields(bibText);
  } catch (err) {
    if (findCitations(md).some((c) => !c.narrative)) {
      throw new ExportError('invalid-input', `CITATIONS.bib could not be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const { cites, ignored, unknownCited, keyInside } = exportCitations(md, new Set(entries.map((e) => e.id)));
  if (unknownCited.length > 0) {
    throw new ExportError('unresolved-citation', 'The paper cites works that are not in CITATIONS.bib.', unknownCited);
  }
  if (keyInside.length > 0) {
    throw new ExportError(
      'invalid-input',
      `The paper holds a citation with a second key inside its brackets, which the export neither renders nor lists. ${SECOND_KEY_ADVICE}`,
      keyInside,
    );
  }
  const keys = citedKeys(cites);
  const { entries: exported } = selectEntries(entries, keys);

  // A Markdown export never needs Pandoc, so it is not probed for.
  const pandoc = format === 'md' ? false : (opts.pandocPresent ?? isPandocPresent());
  // The folder TeX is given for its temporary files, found once: the check
  // below, TeX's run and the trace scan all go by this one answer.
  const texRoot = format === 'pdf' ? texTempRoot() : null;
  const unavailable = formatUnavailable(format, pandoc, paper, undefined, () => texRoot);
  if (unavailable) throw new ExportError('missing-tool', `${unavailable.reason} ${unavailable.remedy}`);

  // pensmith's own marks refuse the text itself, whatever format is asked
  // for, and so does a container for the reference list. A docx or pdf with
  // no Pandoc was refused just above, so `pandoc` now says whether Pandoc
  // makes the export. One it makes reads them with Pandoc's reading of the
  // text as well (pandocExport); the others are made from the text as
  // written, and have no warning of Pandoc's for a note nothing refers to.
  if (!pandoc) {
    const refused = markRefusal(md, basename(inputPath)) ?? refsContainerRefusal(md);
    if (refused) throw refused;
    const unmarked = ownNotesUnmarked(md);
    if (unmarked.length > 0) throw unusedNotesRefusal(unmarked, 'whatever reads the exported file leaves the note out');
  }

  const stage = await makeTempDir(paper, STAGE_PREFIX);
  try {
    const files: string[] = [];
    if (exported.length > 0) {
      await atomicWriteFile(join(stage, 'CITATIONS.bib'), toBibtex(exported, identifiers), STAGED);
      await atomicWriteFile(join(stage, 'CITATIONS.ris'), toRis(exported), STAGED);
      files.push(join(stage, 'CITATIONS.bib'), join(stage, 'CITATIONS.ris'));
    }

    let outputFile: string;
    if (format === 'md') {
      outputFile = join(stage, `${stem}.md`);
      await atomicWriteFile(outputFile, renderMarkdown(prepareOffline(md, cites, exported, style)), STAGED);
    } else if (!pandoc) {
      outputFile = join(stage, `${stem}.tex`);
      await atomicWriteFile(outputFile, renderLatex(prepareOffline(md, cites, exported, style)), STAGED);
    } else {
      try {
        outputFile = await pandocExport(stage, stem, basename(inputPath), md, cites, ignored, style, format, texRoot);
      } catch (err) {
        throw err instanceof TexUnsetCharacterError ? unsetCharacterRefusal(err, md, basename(inputPath), exported) : err;
      }
    }
    files.push(outputFile);

    // The last gate: every file that would ship is scanned, and the bytes
    // scanned are the bytes that ship.
    const ctx = {
      authorText: md,
      bibliographicText: JSON.stringify(exported),
      sensitivePaths: [
        ...homeDirs(), paper, path.resolve(opts.paperRoot ?? process.cwd()), PKG_ROOT, tmpdir(), stage,
        ...(texRoot === null ? [] : [texRoot]),
      ],
    };
    const bytes = await Promise.all(files.map((f) => readFileGuarded(f)));
    const findings = (
      await Promise.all(files.map((f, i) => scanExportBuffer(bytes[i]!, basename(f), traceFormat(f), ctx)))
    ).flat();
    if (findings.length > 0) {
      throw new ExportError('trace-found', TRACE_REFUSAL, findings.map(describeFinding));
    }
    return {
      exportDir,
      stem,
      files: files.map((f, i) => ({ name: basename(f), bytes: bytes[i]! })),
      outputName: basename(outputFile),
      citedKeys: keys,
      pandocUsed: pandoc,
      hasBibliography: exported.length > 0,
    };
  } finally {
    await removePath(stage);
  }
}

/**
 * Export one manuscript in one format: build it (buildExport), then replace
 * the previous export with it (replaceExport). On any failure it throws an
 * ExportError and leaves the export folder as it was.
 */
export async function exportDraft(opts: ExportOptions): Promise<ExportResult> {
  const built = await buildExport(opts);
  const { exportDir, stem, files: out } = built;
  // Replace the previous export, whole or not at all: no stale file from
  // an earlier run stays, and none the user changed is lost.
  const stale = [...new Set(['DRAFT', 'FINAL', stem])].flatMap((s) => DELIVERABLE_EXTS.map((ext) => `${s}.${ext}`));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const { kept, recovered } = await replaceExport(
    exportDir,
    ['CITATIONS.bib', 'CITATIONS.ris', ...stale],
    out,
    opts.previousFiles ?? {},
    join(exportReplacedDir(opts.paperRoot), stamp),
  );
  return {
    outputPath: join(exportDir, built.outputName),
    format: opts.format,
    pandocUsed: built.pandocUsed,
    ...(built.hasBibliography
      ? { bibPath: join(exportDir, 'CITATIONS.bib'), risPath: join(exportDir, 'CITATIONS.ris') }
      : {}),
    citedKeys: built.citedKeys,
    files: Object.fromEntries(out.map((f) => [f.name, sha256(f.bytes)])),
    kept,
    recovered,
  };
}

/**
 * The refusal exportDraft would give for `opts`, or null when it would
 * export: the export is made and scanned as a real one is, then thrown
 * away. The export folder and the holding folders are never touched, so it
 * is run before an audit costs anything or an answer is asked for; what
 * needs the export folder (a file that cannot be replaced) is not found here.
 */
export async function exportProblem(opts: ExportOptions): Promise<ExportError | null> {
  try {
    await buildExport(opts);
    return null;
  } catch (err) {
    if (err instanceof ExportError) return err;
    throw err;
  }
}
