// bin/lib/trace-scan.ts — the last check before an export reaches the user.
//
// An exported document must carry no trace of pensmith and no trace of the
// machine it was made on: not the tool's name, not a generator stamp, not the
// user's home folder, the paper folder or the plugin's install path. The
// scrubbers in exporter.ts remove what Pandoc and TeX are known to add; this
// scanner reads the finished files and refuses the export if anything is
// left, so an unknown leak fails closed instead of shipping.
//
// The paper's own words are not a trace. A match inside the document body that
// also appears in the author's manuscript (or, for words, in the titles and
// names of the cited works) is allowed. Metadata parts get no such allowance,
// and neither do pensmith's own marks: its name, the marker round the data its
// prompts show, and its paper folder. The manuscript is model-written, and a
// drafter can echo its prompt, so those are never the author's words.

import path from 'node:path';
import { readFileGuarded } from './atomic-write.js';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFStream, PDFString } from 'pdf-lib';
import { decodeEntities, latexEscapeGap, latexLoosen, latexUnescape } from './csl-html.js';
import { realPath } from './paths.js';
import { DATA_MARKER, PAPER_PATH, PATH_TAIL, shorten, TOOL_NAME, type Pattern } from './pensmith-marks.js';

/** The one timestamp an exported docx carries (the scrubber writes it, the scanner allows it). */
export const EPOCH_W3CDTF = '1970-01-01T00:00:00Z';

export type TraceFormat = 'docx' | 'pdf' | 'latex' | 'md' | 'bib' | 'ris';

export interface TraceFinding {
  /** File name of the exported artifact. */
  file: string;
  /** The part inside the file (a docx ZIP entry, the PDF info dictionary). */
  part?: string;
  /** What kind of trace this is. */
  what: string;
  /** The offending text, shortened. */
  match: string;
}

export interface TraceScanContext {
  /** The manuscript the export was made from. Text found there is the author's. */
  authorText?: string;
  /** Titles, names and other data of the cited works. Covers word matches only. */
  bibliographicText?: string;
  /** Absolute paths that must never appear: home, paper folder, plugin root. */
  sensitivePaths?: string[];
}

// pensmith's own marks (TOOL_NAME, DATA_MARKER, PAPER_PATH) are declared in
// pensmith-marks.ts, which the drafter's check reads too.

// A stamp may be wrapped across lines, so words are separated by any whitespace.
const WORD_PATTERNS: readonly Pattern[] = [
  TOOL_NAME,
  DATA_MARKER,
  { what: 'generator stamp', re: /generated\s+(?:by|with)\b/gi, kind: 'word' },
  { what: 'generator stamp', re: /\bvia\s+pandoc\b/gi, kind: 'word' },
];

const PATH_PATTERNS: readonly Pattern[] = [
  PAPER_PATH,
  { what: 'Claude folder path', re: new RegExp(String.raw`(?<![\w.-])\.claude[\\/]${PATH_TAIL}`, 'g'), kind: 'path' },
  {
    what: 'absolute local path',
    re: new RegExp(
      String.raw`(?<![\w.~:%-])(?:/(?:home|Users|root|tmp|private/var|var/folders)/|[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/])${PATH_TAIL}`,
      'g',
    ),
    kind: 'path',
  },
  { what: 'file URL', re: new RegExp(String.raw`\bfile:/{2,3}${PATH_TAIL}`, 'gi'), kind: 'path' },
];

const BASE_PATTERNS: readonly Pattern[] = [...WORD_PATTERNS, ...PATH_PATTERNS];

// TeX and PDF tools sign their output; none of it belongs in the deliverable.
const PDF_STAMPS: readonly Pattern[] = [
  { what: 'PDF producer stamp', re: /This is (?:pdf|lua|xe|e-)?TeX/gi, kind: 'word' },
  { what: 'PDF producer stamp', re: /PTEX\.[A-Za-z]+/g, kind: 'word' },
  { what: 'PDF producer stamp', re: /\b(?:pdf|lua|xe)TeX-\d/gi, kind: 'word' },
  { what: 'PDF producer stamp', re: /pdf-lib/gi, kind: 'word' },
];

const AUTHOR_DOCX_PART = /^word\/(document|header\d*|footer\d*|footnotes|endnotes|comments)\.xml$/i;
const BINARY_DOCX_PART = /^(word\/(media|embeddings|fonts)\/|docprops\/thumbnail)|\.(png|jpe?g|gif|bmp|tiff?|emf|wmf|bin|ttf|otf|odttf|woff2?|eot)$/i;

function pathVariants(p: string): string[] {
  const out = new Set<string>();
  // A tool may write the real path (macOS's /var/folders is /private/var/folders).
  for (const abs of new Set([path.resolve(p), realPath(p)])) {
    const forward = abs.replace(/\\/g, '/');
    const back = abs.replace(/\//g, '\\');
    for (const v of [abs, forward, back, back.replace(/\\/g, '\\\\')]) out.add(v);
    try {
      out.add(pathToFileURL(abs).href);
    } catch {
      // not representable as a URL
    }
  }
  return [...out];
}

/** Sensitive paths worth looking for (the filesystem root and short paths match everything). */
function sensitiveNeedles(paths: readonly string[] | undefined): string[] {
  const out = new Set<string>();
  for (const p of paths ?? []) {
    if (!p) continue;
    for (const v of pathVariants(p)) {
      const trimmed = v.replace(/[\\/]+$/, '');
      if (trimmed.length >= 5) out.add(trimmed);
    }
  }
  return [...out];
}

/** Every run of whitespace as one space: a writer wraps its lines, and may do so inside a path. */
function flat(s: string): string {
  return s.replace(/\s+/g, ' ');
}

/** Lower case and flat: Pandoc and the LaTeX writer reflow lines. */
function comparable(s: string): string {
  return flat(s.toLowerCase());
}

/** A scan context with everything that does not change between texts worked out once. */
interface Prepared {
  /** The author's text, comparable; null when there is none. */
  author: string | null;
  /** The bibliographic text, comparable; null when there is none. */
  bibliographic: string | null;
  needles: string[];
}

function prepare(ctx: TraceScanContext): Prepared {
  return {
    author: ctx.authorText ? comparable(ctx.authorText) : null,
    bibliographic: ctx.bibliographicText ? comparable(ctx.bibliographicText) : null,
    needles: sensitiveNeedles(ctx.sensitivePaths),
  };
}

/**
 * A match may be excused when the author's text holds it. The exported file
 * writes text in its format's escaping (`deep\_learning` in LaTeX,
 * `&lt;user&gt;` in a docx), so a match is also read back as typed before it
 * is looked up. Both readings are tried, since the author may have typed the
 * escape too. `read` is the whole path as written (see wholePath).
 */
function excused(read: string, kind: Pattern['kind'], prep: Prepared, opts: ScanOptions): boolean {
  if (opts.strict || kind === 'mark') return false;
  return [...new Set([read, opts.reading?.unescape?.(read) ?? read])].some((text) => {
    const m = comparable(text);
    if (prep.author !== null && prep.author.includes(m)) return true;
    return kind === 'word' && prep.bibliographic !== null && prep.bibliographic.includes(m);
  });
}

const PATH_RUN = new RegExp(PATH_TAIL, 'y');

/**
 * The match with the rest of the path that an escape cut off. A pattern for a
 * path stops at a brace and at a blank, so `/home/\textless{}bob` is read as
 * `/home/\textless`, which is the author's whenever they typed `/home/<`.
 * What is compared with the author's text is the whole path.
 */
function wholePath(text: string, m: RegExpMatchArray, gap: NonNullable<Reading['escapeGap']>): string {
  let read = m[0];
  let end = m.index! + read.length;
  for (let n = gap(read, text, end); n > 0; n = gap(read, text, end)) {
    PATH_RUN.lastIndex = end + n;
    const run = PATH_RUN.exec(text)?.[0] ?? '';
    read += text.slice(end, end + n) + run;
    end += n + run.length;
  }
  return read;
}

// A character that continues a file or folder name, or a host name before a path.
const NAME_CHAR = /[\p{L}\p{N}_-]/u;
const BEFORE_PATH_CHAR = /[\p{L}\p{N}_.~%-]/u;
// A needle shorter than this (`/root`, `/home/a`) is a path only when a
// separator follows it: "the /root of the tree" is prose.
const SHORT_NEEDLE = 8;

/**
 * True when the needle found at `start` is that path, not part of a longer
 * name ("shoot/root", "/home/alpha") or a path on another host
 * ("example.org/home/al/").
 */
function atPathBoundary(text: string, start: number, needle: string): boolean {
  const before = text[start - 1];
  if (before !== undefined && BEFORE_PATH_CHAR.test(before)) return false;
  const end = start + needle.length;
  const next = text[end];
  if (next === undefined) return needle.length >= SHORT_NEEDLE;
  if (next === '/' || next === '\\') return true;
  if (needle.length < SHORT_NEEDLE) return false;
  // A full stop ends a sentence unless a name continues after it (".bak").
  if (next === '.') return !NAME_CHAR.test(text[end + 1] ?? '');
  return !NAME_CHAR.test(next);
}

function containsPath(hay: string, needle: string): boolean {
  for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + 1)) {
    if (atPathBoundary(hay, i, needle)) return true;
  }
  return false;
}

/**
 * What a caller of scanText says about a format that escapes text: one
 * callback for each part of how the scan reads it back, each optional and
 * none needing another. Inside this module they are one `Reading`.
 */
interface ScanTextOptions {
  strict?: boolean;
  extra?: readonly Pattern[];
  /**
   * Reads text back as typed when the file's format escapes it. The excuse
   * uses it on a match, and a path of this machine is looked for in the text
   * as written and as read back, so an escape the reading knows never hides one.
   */
  unescape?: (text: string) => string;
  /** A wider reading of the text as written, for the search for a path of this machine only, which it can never excuse. */
  searchAlso?: (text: string) => string;
  /**
   * How many characters at `text[at]` the escape that `read` ends in still
   * claims, where a pattern for a path stopped inside it (see latexEscapeGap).
   */
  escapeGap?: (read: string, text: string, at: number) => number;
}

/**
 * Scan one text for traces. `strict` (metadata) text gets no allowance for
 * the author's own words.
 */
export function scanText(
  text: string,
  ctx: TraceScanContext,
  opts: ScanTextOptions = {},
): Array<{ what: string; match: string }> {
  const { unescape, searchAlso, escapeGap, ...scan } = opts;
  const reading: Reading = {};
  if (unescape) reading.unescape = unescape;
  // A Reading widens the text read back, and this callback takes the text as written.
  if (searchAlso) reading.loosen = (_typed, written) => searchAlso(written);
  if (escapeGap) reading.escapeGap = escapeGap;
  return scanPrepared(text, prepare(ctx), { ...scan, reading });
}

/** How a format escapes text, and so how a scan reads it back. */
interface Reading {
  /**
   * Reads text back as typed. The excuse uses it on a match, and a path of
   * this machine is looked for in the text as written and as read back, so an
   * escape the reading knows never hides one.
   */
  unescape?: (text: string) => string;
  /**
   * A wider reading of the text, for the search for a path of this machine
   * only, which it can never excuse. It is given the text as typed and as written.
   */
  loosen?: (typed: string, written: string) => string;
  /**
   * How many characters at `text[at]` the escape that `read` ends in still
   * claims, where a pattern for a path stopped inside it (see latexEscapeGap).
   */
  escapeGap?: (read: string, text: string, at: number) => number;
}

const LATEX_READING: Reading = { unescape: latexUnescape, loosen: latexLoosen, escapeGap: latexEscapeGap };
const DOCX_READING: Reading = { unescape: decodeEntities };

interface ScanOptions {
  strict?: boolean;
  extra?: readonly Pattern[];
  /** Set for a format that escapes text. */
  reading?: Reading | undefined;
}

function scanPrepared(text: string, prep: Prepared, opts: ScanOptions = {}): Array<{ what: string; match: string }> {
  const found: Array<{ what: string; match: string }> = [];
  const { escapeGap, loosen, unescape } = opts.reading ?? {};
  // Every pattern has the g flag; matchAll iterates its own copy of the regex.
  for (const p of opts.extra ? [...BASE_PATTERNS, ...opts.extra] : BASE_PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      const read = p.kind === 'path' && escapeGap ? wholePath(text, m, escapeGap) : m[0];
      if (!excused(read, p.kind, prep, opts)) found.push({ what: p.what, match: shorten(m[0]) });
    }
  }
  const caseless = process.platform === 'win32';
  const fold = (s: string): string => (caseless ? s.toLowerCase() : s);
  const typed = unescape?.(text) ?? text;
  const readings = [...new Set([text, typed, loosen?.(typed, text) ?? typed])].map(fold);
  const hit = (rs: readonly string[], needle: string): boolean => rs.some((r) => containsPath(r, needle));
  let wrapped: string[] | undefined;
  for (const needle of prep.needles) {
    const n = fold(needle);
    // A name with a space in it can be wrapped at the space, so each reading is also looked at with its lines joined.
    if (hit(readings, n) || (/\s/.test(n) && hit((wrapped ??= readings.map(flat)), flat(n)))) {
      found.push({ what: 'local path of this machine', match: shorten(needle) });
    }
  }
  return found;
}

const CORE_ALLOWED = /^(dcterms:created|dcterms:modified)$/;

/** Elements with text in a docProps part, other than the allowed timestamps. */
function docPropsValues(xml: string, allowTimestamps: boolean): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<([A-Za-z][\w.:-]*)\b[^>]*>([^<]+)<\/\1>/g)) {
    const value = m[2]!.trim();
    if (!value) continue;
    if (allowTimestamps && CORE_ALLOWED.test(m[1]!) && value === EPOCH_W3CDTF) continue;
    out.push(`${m[1]}=${value}`);
  }
  return out;
}

async function scanDocx(buf: Buffer, file: string, prep: Prepared): Promise<TraceFinding[]> {
  const findings: TraceFinding[] = [];
  const zip = await JSZip.loadAsync(buf);
  for (const [name, entry] of Object.entries(zip.files)) {
    if (entry.dir) continue;
    if (/^docprops\//i.test(name) && !/^docProps\/(core|app)\.xml$/.test(name)) {
      findings.push({ file, part: name, what: 'document property part', match: name });
      continue;
    }
    if (BINARY_DOCX_PART.test(name)) continue;
    const text = await entry.async('string');
    if (text.includes('\u0000')) continue;
    if (name === 'docProps/core.xml' || name === 'docProps/app.xml') {
      for (const v of docPropsValues(text, name === 'docProps/core.xml')) {
        findings.push({ file, part: name, what: 'document property', match: shorten(v) });
      }
    }
    if (/custom-properties/i.test(text) && /\.rels$|\[Content_Types\]\.xml$/.test(name)) {
      findings.push({ file, part: name, what: 'custom document properties', match: 'custom-properties' });
    }
    // Only an author part can excuse a path, but a path of this machine is looked for in every part's typed reading.
    for (const f of scanPrepared(text, prep, { strict: !AUTHOR_DOCX_PART.test(name), reading: DOCX_READING })) {
      findings.push({ file, part: name, ...f });
    }
  }
  return findings;
}

async function scanPdf(buf: Buffer, file: string, prep: Prepared): Promise<TraceFinding[]> {
  const findings: TraceFinding[] = [];
  const pdf = await PDFDocument.load(buf, { updateMetadata: false });
  const info = pdf.context.lookup(pdf.context.trailerInfo.Info);
  if (info instanceof PDFDict) {
    for (const key of info.keys()) {
      findings.push({ file, part: 'document information', what: 'document property', match: key.asString() });
    }
  }
  if (pdf.catalog.get(PDFName.of('Metadata'))) {
    findings.push({ file, part: 'catalog', what: 'XMP metadata', match: '/Metadata' });
  }
  // Strings inside dictionaries (bookmarks, link targets, any leftover info)
  // are scanned decoded: a UTF-16 string hides its text from a byte search.
  const strings: string[] = [];
  const collect = (v: unknown): void => {
    if (v instanceof PDFString || v instanceof PDFHexString) strings.push(v.decodeText());
    else if (v instanceof PDFDict) for (const [, x] of v.entries()) collect(x);
    else if (v instanceof PDFArray) for (const x of v.asArray()) collect(x);
  };
  for (const [, obj] of pdf.context.enumerateIndirectObjects()) {
    // Every stream class (PDFRawStream, PDFContentStream, ...) extends PDFStream.
    if (obj instanceof PDFStream) {
      if (obj.dict.get(PDFName.of('Type')) === PDFName.of('Metadata')) {
        findings.push({ file, part: 'metadata stream', what: 'XMP metadata', match: '/Type /Metadata' });
      }
      collect(obj.dict);
    } else {
      collect(obj);
    }
  }
  for (const f of scanPrepared(strings.join('\n'), prep, { extra: PDF_STAMPS })) findings.push({ file, part: 'strings', ...f });

  const raw = buf.toString('latin1');
  if (/<x:xmpmeta|<\?xpacket/i.test(raw)) {
    findings.push({ file, part: 'raw bytes', what: 'XMP metadata', match: 'x:xmpmeta' });
  }
  for (const f of scanPrepared(raw, prep, { extra: PDF_STAMPS })) findings.push({ file, part: 'raw bytes', ...f });
  return findings;
}

/** Scan one exported file's bytes; `file` names it in the findings. An empty result means it may ship. */
export async function scanExportBuffer(
  buf: Buffer,
  file: string,
  format: TraceFormat,
  ctx: TraceScanContext,
): Promise<TraceFinding[]> {
  const prep = prepare(ctx);
  if (format === 'docx') return scanDocx(buf, file, prep);
  if (format === 'pdf') return scanPdf(buf, file, prep);
  return scanPrepared(buf.toString('utf8'), prep, format === 'latex' ? { reading: LATEX_READING } : {}).map((f) => ({ file, ...f }));
}

/** Scan one exported file. An empty result means it may ship. */
export async function scanExportFile(
  filePath: string,
  format: TraceFormat,
  ctx: TraceScanContext,
): Promise<TraceFinding[]> {
  return scanExportBuffer(await readFileGuarded(filePath), path.basename(filePath), format, ctx);
}

/** One line per finding, for a refusal message. */
export function describeFinding(f: TraceFinding): string {
  return `${f.file}${f.part ? ` (${f.part})` : ''}: ${f.what}: ${f.match}`;
}
