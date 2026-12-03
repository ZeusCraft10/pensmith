// bin/lib/exporter.ts — the trace-free export (`pensmith done`).
//
// Non-negotiable: no exported document carries a pensmith trace or a trace of
// the machine it was made on, in any format. Each export is built in a fresh
// staging folder inside .paper/, scrubbed, scanned by trace-scan.ts, and only
// then moved into the export folder. Anything the scanner finds refuses the
// export and nothing is written.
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

import * as fsp from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path, { basename, dirname, extname, join } from 'node:path';
import JSZip from 'jszip';
import { PDFDict, PDFDocument, PDFName, PDFRef, PDFStream } from 'pdf-lib';
import { cslFilePath, renderCitationsInDocument, SUPPORTED_STYLES, type RenderedCitations } from './citations.js';
import { atomicRename, atomicWriteFile, makeTempDir, removePath, type AtomicWriteOptions } from './atomic-write.js';
import { citedKeys, exportCitations, findCitations, type Citation } from './citation-grammar.js';
import { cslHtmlToLatex, cslHtmlToMarkdown, escapeLatexText } from './csl-html.js';
import { readBibEntries, readIdentifierFields, selectEntries, toBibtex, toRis, type CslEntry } from './export-bib.js';
import { isPandocPresent, isPdfEnginePresent } from './ecosystem-presence.js';
import { exportReplacedDir, homeDirs, packageRoot, paperDir, paperFinalStagedFile, realPath } from './paths.js';
import { describeFinding, EPOCH_W3CDTF, scanExportBuffer, type TraceFormat } from './trace-scan.js';
import { lastLines, PANDOC_READER, PandocError, runPandoc, TEX_REFUSED_READ, TEX_SANDBOX_ENV } from './pandoc.js';
import { MATH_COMMANDS, MATH_ENVIRONMENTS } from './tex-math-names.js';
import { mathPandocCannotRead, readWithPandoc, type PandocReading } from './verify/pandoc-reading.js';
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
 * Injectable TaskRunner seam (GEN-05). Mirrors the __setInterpolateForTest
 * pattern in bin/cli/intake.ts and the setZoteroClientForTest pattern in
 * bin/lib/sources/zotero-mcp.ts.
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
 * this as test-only (mirrors __setInterpolateForTest in intake.ts).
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
  const zip = await JSZip.loadAsync(await fsp.readFile(docxPath));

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
  const pdf = await PDFDocument.load(await fsp.readFile(pdfPath), { updateMetadata: false });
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
 * `md` with each citation replaced by a marker. In a note style the marker
 * goes after the punctuation that follows the citation, as notes are placed.
 */
function markCitations(md: string, cites: readonly Citation[], rendered: RenderedCitations): string {
  let out = '';
  let pos = 0;
  cites.forEach((c, i) => {
    let before = md.slice(pos, c.start);
    pos = c.end;
    if (!rendered.noteStyle) {
      // A superscript citation (AMA) sits against the word it follows.
      if ((rendered.citations[i] ?? '').startsWith('<sup>')) before = before.replace(/[ \t]+$/, '');
      out += before + CITE(i);
      return;
    }
    const inline = rendered.inline[i] ?? '';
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
}

function prepareOffline(md: string, cites: readonly Citation[], entries: CslEntry[], style: string): OfflineDoc {
  if (cites.length === 0) return { marked: md, rendered: null };
  const rendered = renderCitationsInDocument(entries, style, cites);
  let marked = markCitations(md, cites, rendered).replace(/\s+$/, '');
  if (rendered.bibliography.length > 0) {
    marked += `\n\n## ${referencesHeading(style)}\n\n${rendered.bibliography.map((_, j) => REF(j)).join('\n\n')}`;
  }
  return { marked: `${marked}\n`, rendered };
}

/**
 * `text` with each marker filled in: citations and reference entries through
 * `conv`, notes through `note` (which gets the citation's index).
 */
function fillMarkers(
  text: string,
  r: RenderedCitations,
  conv: (html: string) => string,
  note: (i: number) => string,
): string {
  return text.replace(SENTINEL_RE, (_m, c?: string, n?: string, ref?: string) => {
    if (c !== undefined) {
      const i = Number(c);
      return conv(r.noteStyle ? (r.inline[i] ?? '') : (r.citations[i] ?? ''));
    }
    if (n !== undefined) return note(Number(n));
    return conv(r.bibliography[Number(ref)] ?? '');
  });
}

/** A note is a sentence: its first letter is a capital ("See", not "see"). Skips leading tags. */
function capitalize(html: string): string {
  return html.replace(/^((?:<[^>]*>|[^\p{L}<])*)(\p{Ll})/u, (_m, pre: string, c: string) => pre + c.toUpperCase());
}

/** `count` footnote labels 1, 2, ... skipping every label the manuscript already uses. */
function freeNoteLabels(md: string, count: number): string[] {
  const taken = new Set([...md.matchAll(/\[\^([^\]\s]+)\]/g)].map((m) => m[1]!.toLowerCase()));
  const out: string[] = [];
  for (let n = 1; out.length < count; n++) if (!taken.has(String(n))) out.push(String(n));
  return out;
}

function renderMarkdown(doc: OfflineDoc): string {
  const r = doc.rendered;
  if (!r) return doc.marked;
  // In a note style every citation is a note, numbered in order around the
  // author's own footnotes.
  const labels = r.noteStyle ? freeNoteLabels(doc.marked, r.citations.length) : [];
  const body = fillMarkers(doc.marked, r, cslHtmlToMarkdown, (i) => `[^${labels[i]}]`);
  if (!r.noteStyle) return body;
  const notes = r.citations.map((html, i) => `[^${labels[i]}]: ${cslHtmlToMarkdown(capitalize(html))}`);
  return `${body.replace(/\s+$/, '')}\n\n${notes.join('\n\n')}\n`;
}

/**
 * The offline Markdown→LaTeX writer, used when Pandoc is not installed. It
 * writes a complete, compilable document: a leading `# ` heading becomes the
 * title, `## `/`### ` become sections, other blocks become paragraphs, and
 * citations, notes and references arrive already formatted.
 */
function renderLatex(doc: OfflineDoc): string {
  const lines = doc.marked.split(/\r?\n/);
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
  const latex = (html: string): string => cslHtmlToLatex(html, escapeLatexText);
  const joined = body.join('\n\n');
  const text = r
    ? fillMarkers(joined, r, latex, (i) => `\\footnote{${latex(capitalize(r.citations[i] ?? ''))}}`)
    : joined.replace(SENTINEL_RE, '');

  const preamble = ['\\documentclass{article}', '\\usepackage[utf8]{inputenc}', '\\usepackage[T1]{fontenc}'];
  if (title) preamble.push(`\\title{${title}}`, '\\author{}', '\\date{}');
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
 * Run Pandoc for an export in `cwd`; its warnings (stderr), or an ExportError
 * that names the failure. A pdf runs TeX in its sandbox (TEX_SANDBOX_ENV).
 * Exported for its test.
 */
export async function runExportPandoc(args: string[], cwd: string, format: ExportFormat): Promise<string> {
  try {
    return (await runPandoc(args, { cwd, ...(format === 'pdf' ? { env: TEX_SANDBOX_ENV } : {}) })).stderr;
  } catch (err) {
    if (!(err instanceof PandocError)) throw err;
    if (err.kind === 'missing') throw new ExportError('missing-tool', err.message);
    if (format === 'pdf' && (err.code === 47 || /not found\. Please select a different --pdf-engine/i.test(err.stderr))) {
      throw new ExportError('missing-tool', 'No PDF engine is installed (Pandoc needs pdflatex or another TeX engine).', [lastLines(err.stderr)]);
    }
    const refused = TEX_REFUSED_READ.exec(err.stderr);
    if (format === 'pdf' && refused) {
      throw new ExportError(
        'invalid-input',
        `The paper asks TeX to read or write a file outside the export (${refused[1]}), most likely a command in TeX math; ` +
          'pensmith never lets TeX open a local file. Remove the command from the text.',
        [lastLines(err.stderr)],
      );
    }
    if (err.kind === 'timeout') throw new ExportError('tool-failed', 'Pandoc did not finish within 3 minutes.');
    throw new ExportError('tool-failed', err.message, [lastLines(err.stderr)]);
  }
}

/** `s` on one line, cut to 80 characters, for a refusal's details. */
const shown = (s: string): string => {
  const line = s.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80)}…` : line;
};

// TeX's ^^ notation turns character codes into characters, a backslash
// among them, before TeX reads a command: `^^5cinput` is `\input`. Pandoc's
// math reader takes it as text, so a formula holding it is refused itself.
const TEX_CHAR_CODE = '^^';

// A command, not preceded by an escaped backslash (`\\def` is a line break
// and the letters d, e, f).
const command = (names: string): RegExp => new RegExp(String.raw`(?<!\\)(?:\\\\)*\\(?:${names})(?![A-Za-z])`, 'g');

// Pandoc's math reader accepts a definition (\newcommand and its kin)
// without reading the body of a macro the formula does not use, and a
// definition may change a command Pandoc's LaTeX writes after the formula,
// its closing `\)` among them, which then runs the body. So every command
// that defines a command, assigns to TeX's state or builds a command from its
// name is refused wherever it stands, those the reader does not know too
// (another version may know them). A formula never needs one.
const TEX_DEFINITION = command(
  [
    '(?:re)?newcommand', 'providecommand', '(?:re)?newenvironment', 'provideenvironment',
    'Declare[A-Za-z]*', '(?:New|Renew|Provide)[A-Za-z]*', 'newif',
    '[gex]?def', '(?:char|mathchar|count|dimen|skip|muskip|toks)def', 'let', 'futurelet',
    'global', 'long', 'outer', 'protected', 'every[a-z]+', 'after(?:group|assignment)',
    'catcode', '[lu]ccode', 'mathcode', 'delcode', 'sfcode',
    'csname', 'expandafter', 'noexpand', 'scantokens',
  ].join('|'),
);

/** Whether TeX `tex` holds a command that defines a command, assigns to TeX's state or builds one from its name. */
export function definesCommand(tex: string): boolean {
  return tex.search(TEX_DEFINITION) !== -1;
}

// It takes the argument of \label and \tag as written, to the first `}`,
// without reading it; TeX runs it, and prints a \tag's in the pdf. One that
// holds a command, a brace or a comment is refused (group 1 is unmatched).
const TEX_LABEL = new RegExp(`${command('label|tag').source}(\\s*\\*?\\s*\\{[^{}\\\\%]*\\})?`, 'g');

// A command as TeX reads it: a backslash and every letter after it (a
// control word), or a backslash and the one character after it (a control
// symbol, such as `\\` or `\{`). pdfTeX counts only A-Z and a-z as letters;
// XeTeX and LuaTeX count every letter, so a word runs on through any letter
// here, and one with a letter outside ASCII is on no list.
const TEX_COMMAND = /\\([\p{L}\p{M}]+|[\s\S])/gu;
const LETTER = /^[\p{L}\p{M}]/u;
// What \begin and \end take, as TeX reads it: a name in braces, after any spaces.
const ENVIRONMENT_NAME = /^\s*\{([A-Za-z]+\*?)\}/;

/**
 * Every command in formula `tex`, as TeX reads it, that is not one Pandoc's
 * math reader converts (MATH_COMMANDS), and every \begin or \end whose
 * environment it does not know (MATH_ENVIRONMENTS), in order, each once.
 * The reader is not asked here: in some argument positions it takes a
 * command's letters one by one as arguments (`\genfrac\input{…}` passes it
 * as six one-character delimiters), and TeX then runs a command the reader
 * never read. A comment is read too, so a command after a `%` counts.
 */
export function unlistedMathCommands(tex: string): string[] {
  const out = new Set<string>();
  for (const m of tex.matchAll(TEX_COMMAND)) {
    const name = m[1]!;
    if (!LETTER.test(name)) continue;
    if (name === 'begin' || name === 'end') {
      const env = ENVIRONMENT_NAME.exec(tex.slice(m.index + m[0].length));
      if (!env || !MATH_ENVIRONMENTS.has(env[1]!)) out.add(env ? `\\${name}{${env[1]!}}` : `\\${name}`);
    } else if (!MATH_COMMANDS.has(name)) {
      out.add(`\\${name}`);
    }
  }
  return [...out];
}

/** Whether TeX could run, in formula `tex`, a command Pandoc's math reader passes over. */
function unreadByMathReader(tex: string): boolean {
  return tex.includes(TEX_CHAR_CODE) || definesCommand(tex) || [...tex.matchAll(TEX_LABEL)].some((m) => m[1] === undefined) ||
    unlistedMathCommands(tex).length > 0;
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
 *     character codes, a definition, a \label's or \tag's argument, and any
 *     command, read as TeX reads it, that the reader does not convert).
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

/** Turn unknown narrative `@word`s into plain text so Pandoc does not cite them. */
function escapeUncited(md: string, ignored: readonly Citation[]): string {
  let out = md;
  for (const c of [...ignored].sort((a, b) => b.start - a.start)) {
    out = `${out.slice(0, c.start)}\\${out.slice(c.start)}`;
  }
  return out;
}

async function pandocExport(
  stage: string,
  stem: string,
  md: string,
  cites: readonly Citation[],
  ignored: readonly Citation[],
  style: string,
  format: 'docx' | 'pdf' | 'latex',
): Promise<string> {
  let manuscript = escapeUncited(md, ignored).replace(/\s+$/, '');
  if (cites.length > 0) manuscript += `\n\n## ${referencesHeading(style)}\n\n::: {#refs}\n:::`;
  manuscript += '\n';
  const refusal = await pandocRefusal(manuscript, format);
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
    await atomicWriteFile(join(stage, 'style.csl'), await fsp.readFile(cslFilePath(style)), STAGED);
    args.push('--citeproc', '--csl', 'style.csl', '--bibliography', 'CITATIONS.bib');
  }

  const warnings = await runExportPandoc(args, stage, format);
  const missing = [...warnings.matchAll(/Citeproc: citation (\S+) not found/g)].map((m) => m[1]!);
  if (missing.length > 0) {
    throw new ExportError('unresolved-citation', 'Pandoc found citations with no bibliography entry.', missing);
  }

  const outPath = join(stage, output);
  try {
    if (format === 'docx') await zeroTracePatch(outPath, STAGED);
    else if (format === 'pdf') await zeroTracePdf(outPath, STAGED);
    else {
      // Pandoc's LaTeX template signs the PDF it will make: pdfcreator={LaTeX via pandoc}.
      const tex = await fsp.readFile(outPath, 'utf8');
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

/**
 * Why `format` cannot be made on this machine, and what to install, or null
 * when it can: a docx or pdf needs Pandoc, and a pdf pdflatex too (the TeX
 * engine Pandoc uses). `pdfEnginePresent` is asked only for a pdf.
 */
export function formatUnavailable(
  format: ExportFormat,
  pandocPresent: boolean,
  pdfEnginePresent: () => boolean = isPdfEnginePresent,
): { reason: string; remedy: string } | null {
  if (format !== 'docx' && format !== 'pdf') return null;
  if (!pandocPresent) {
    return {
      reason: `Pandoc is not installed, so a .${format} cannot be made.`,
      remedy: `Install Pandoc (https://pandoc.org/installing.html)${format === 'pdf' ? ' and a TeX engine' : ''}, or export with --format md.`,
    };
  }
  if (format === 'pdf' && !pdfEnginePresent()) {
    return {
      reason: 'No PDF engine is installed (Pandoc needs pdflatex), so a .pdf cannot be made.',
      remedy: 'Install a TeX distribution with pdflatex (TeX Live, MiKTeX or MacTeX), or export with --format docx or md.',
    };
  }
  return null;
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
    entries = await fsp.readdir(parent);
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
    const names = await fsp.readdir(from).catch(() => null);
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
    await fsp.mkdir(dirname(to), { recursive: true });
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
  await fsp.mkdir(exportDir, { recursive: true });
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
        return previous[n] !== undefined && sha256(await fsp.readFile(join(hold, n))) === previous[n];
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

/**
 * Export one manuscript in one format. Builds every file in a staging folder,
 * scans each for traces, then replaces the previous export with them
 * (replaceExport). On any failure it throws an ExportError and leaves the
 * export folder as it was.
 */
export async function exportDraft(opts: ExportOptions): Promise<ExportResult> {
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
  const md = opts.markdown ?? await fsp.readFile(inputPath, 'utf8');

  // Citations and the works they cite.
  const bibPathSrc = join(paper, 'CITATIONS.bib');
  const bibText = opts.bibText ?? (existsSync(bibPathSrc) ? await fsp.readFile(bibPathSrc, 'utf8') : '');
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
  const { cites, ignored, unknownCited } = exportCitations(md, new Set(entries.map((e) => e.id)));
  if (unknownCited.length > 0) {
    throw new ExportError('unresolved-citation', 'The paper cites works that are not in CITATIONS.bib.', unknownCited);
  }
  const keys = citedKeys(cites);
  const { entries: exported } = selectEntries(entries, keys);

  // A Markdown export never needs Pandoc, so it is not probed for.
  const pandoc = format === 'md' ? false : (opts.pandocPresent ?? isPandocPresent());
  const unavailable = formatUnavailable(format, pandoc);
  if (unavailable) throw new ExportError('missing-tool', `${unavailable.reason} ${unavailable.remedy}`);

  const stage = await makeTempDir(paper, '.export-');
  try {
    const files: string[] = [];
    if (exported.length > 0) {
      await atomicWriteFile(join(stage, 'CITATIONS.bib'), toBibtex(exported, identifiers), STAGED);
      await atomicWriteFile(join(stage, 'CITATIONS.ris'), toRis(exported), STAGED);
      files.push(join(stage, 'CITATIONS.bib'), join(stage, 'CITATIONS.ris'));
    }

    let outputFile: string;
    let pandocUsed = false;
    if (format === 'md') {
      outputFile = join(stage, `${stem}.md`);
      await atomicWriteFile(outputFile, renderMarkdown(prepareOffline(md, cites, exported, style)), STAGED);
    } else if (format === 'latex' && !pandoc) {
      outputFile = join(stage, `${stem}.tex`);
      await atomicWriteFile(outputFile, renderLatex(prepareOffline(md, cites, exported, style)), STAGED);
    } else {
      outputFile = await pandocExport(stage, stem, md, cites, ignored, style, format);
      pandocUsed = true;
    }
    files.push(outputFile);

    // The last gate: every file that would ship is scanned, and the bytes
    // scanned are the bytes that ship.
    const ctx = {
      authorText: md,
      bibliographicText: JSON.stringify(exported),
      sensitivePaths: [...homeDirs(), paper, path.resolve(opts.paperRoot ?? process.cwd()), PKG_ROOT, tmpdir(), stage],
    };
    const bytes = await Promise.all(files.map((f) => fsp.readFile(f)));
    const findings = (
      await Promise.all(files.map((f, i) => scanExportBuffer(bytes[i]!, basename(f), traceFormat(f), ctx)))
    ).flat();
    if (findings.length > 0) {
      throw new ExportError(
        'trace-found',
        'The exported file would carry a trace of pensmith or of this computer, so it was not written.',
        findings.map(describeFinding),
      );
    }

    // Replace the previous export, whole or not at all: no stale file from
    // an earlier run stays, and none the user changed is lost.
    const stale = [...new Set(['DRAFT', 'FINAL', stem])].flatMap((s) => DELIVERABLE_EXTS.map((ext) => `${s}.${ext}`));
    const out = files.map((f, i) => ({ name: basename(f), bytes: bytes[i]! }));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const { kept, recovered } = await replaceExport(
      exportDir,
      ['CITATIONS.bib', 'CITATIONS.ris', ...stale],
      out,
      opts.previousFiles ?? {},
      join(exportReplacedDir(opts.paperRoot), stamp),
    );

    return {
      outputPath: join(exportDir, basename(outputFile)),
      format,
      pandocUsed,
      ...(exported.length > 0
        ? { bibPath: join(exportDir, 'CITATIONS.bib'), risPath: join(exportDir, 'CITATIONS.ris') }
        : {}),
      citedKeys: keys,
      files: Object.fromEntries(out.map((f) => [f.name, sha256(f.bytes)])),
      kept,
      recovered,
    };
  } finally {
    await removePath(stage);
  }
}
