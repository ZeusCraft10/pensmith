// bin/lib/outline-read.ts — read the paper's section list.
//
// The outline is the roadmap: every verb that walks the sections (the router,
// status, add, the estimator, write, compile, the export gate) reads the list
// here and nowhere else.
//   - .paper/OUTLINE.json is the list. `pensmith outline` writes it
//     (outline-store.ts) and renders OUTLINE.md from it, keeping the hash of
//     that OUTLINE.md: a different OUTLINE.md means the user edited it, and
//     the list is not used until `pensmith outline` has checked the edit.
//   - A paper with only a hand-written OUTLINE.md table (or one an older
//     pensmith wrote) is read from that table.
// This module is light on purpose: the SessionStart hook reads the list
// through the router.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { PaperLinkError, readFileGuardedSync, readFileOrNullSync } from './atomic-write.js';
import path from 'node:path';
import { z } from 'zod';
import { citationsInFragment, findRawCitations, findUnparseableCitations, isReferenceHeading, typedEscape, escapeAdvice } from './citation-grammar.js';
import { insideClaudeCode } from './host.js';
import { parseOutline, type ParsedOutline, type ParsedOutlineSection } from './outline-parse.js';
import { paperDir, paperOutlineFile, SLUG_MAX, SLUG_RE } from './paths.js';
import { isPlaceholderText } from './placeholder.js';
import { kahnOrder } from './scheduler.js';

const StoredSectionSchema = z.object({
  n: z.number().int().min(1).max(99),
  slug: z.string().regex(SLUG_RE).max(SLUG_MAX),
  title: z.string().min(1).max(200),
  purpose: z.string(),
  depends_on: z.array(z.string()),
  word_target: z.number().int().min(0),
  assigned_sources: z.array(z.string()),
  counterargument: z.boolean(),
  /**
   * The section's folder under .paper/sections/ (`NN-slug`, or `NNb-slug`
   * for one a later outline inserted), kept when a new outline renumbers it.
   * Absent in an outline written before folders were recorded: `NN-slug`.
   */
  dir: z.string().regex(/^\d{2}[a-z]?-[a-z0-9-]+$/).optional(),
}).strict();

/** .paper/OUTLINE.json. */
export const StoredOutlineSchema = z.object({
  $schemaVersion: z.literal(1),
  title: z.string().min(1),
  thesis: z.string(),
  sections: z.array(StoredSectionSchema).min(1),
  /** The outlineMdHash of the OUTLINE.md rendered from this list. */
  outline_md_sha256: z.string(),
}).strict();
export type StoredOutline = z.infer<typeof StoredOutlineSchema>;
export type OutlineSection = z.infer<typeof StoredSectionSchema>;

function sha256(text: string | Buffer): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * The hash that binds OUTLINE.md to OUTLINE.json. Line endings and trailing
 * whitespace are not part of it, so a checkout that turns \n into \r\n, or
 * an editor that adds a final newline, is not taken for a hand edit.
 */
export function outlineMdHash(md: string): string {
  return sha256(md.replace(/\r\n?/g, '\n').trimEnd());
}

/** A section as the structure checks see it. */
export interface CheckedSection {
  n: number;
  slug: string;
  title: string;
  depends_on: readonly string[];
  assigned_sources?: readonly string[];
  counterargument?: boolean;
}

/** Why `sections` cannot be walked: bad or repeated slugs and numbers, dependencies that do not resolve or form a cycle. */
function structureProblems(sections: readonly CheckedSection[]): string[] {
  const problems: string[] = [];
  const at = (s: { n: number; slug: string }): string => `section ${s.n} (${s.slug})`;
  const slugs = new Set<string>();
  const numbers = new Set<number>();
  for (const s of sections) {
    if (!SLUG_RE.test(s.slug)) problems.push(`${at(s)}: the slug must be lowercase letters, digits and hyphens`);
    if (slugs.has(s.slug)) problems.push(`${at(s)}: the slug ${s.slug} is used twice`);
    if (numbers.has(s.n)) problems.push(`${at(s)}: the number ${s.n} is used twice`);
    if (!Number.isInteger(s.n) || s.n < 1 || s.n > 99) problems.push(`${at(s)}: the number must be 1 to 99`);
    slugs.add(s.slug);
    numbers.add(s.n);
  }
  for (const s of sections) {
    for (const d of s.depends_on) {
      if (d === s.slug) problems.push(`${at(s)} depends on itself`);
      else if (!slugs.has(d)) problems.push(`${at(s)} depends on ${d}, which is not a section of this outline`);
    }
  }
  const cycle = kahnOrder(sections).residual;
  if (cycle.length > 0) problems.push(`the sections ${cycle.join(', ')} depend on each other in a cycle`);
  return problems;
}

/**
 * Why `text` cannot be a heading: it holds a citation, which no heading's check
 * ever verifies. `style` is the paper's citation style, under which a number in
 * a heading may read as a marker (RawCitationOptions).
 */
export function citationIn(text: string, style?: string): string | null {
  const opts = style === undefined ? {} : { style };
  const cites = citationsInFragment(text);
  if (cites.length > 0) return `holds the citation ${cites[0]!.raw}`;
  const raw = findRawCitations(text, cites, opts)[0];
  if (raw) {
    const way = wayToClear(text, opts);
    return `reads as a citation (${raw.kind}: ${raw.raw})${way === null ? '' : `; if it is not a citation, ${way}`}`;
  }
  const broken = findUnparseableCitations(text, cites)[0];
  if (broken) return `holds a citation bracket (${broken.raw})`;
  return null;
}

/**
 * How to write `text`, a heading that reads as a typed citation, so that it
 * holds none, in words, or null where that cannot be said: each escaped
 * bracket or caret, and the way out of a raised number that has neither.
 */
function wayToClear(text: string, opts: { style?: string }): string | null {
  const brackets = new Set<string>();
  let caret = false;
  let raised: string | null = null;
  let rest = text;
  // A heading holds few markers: each round clears one.
  for (let round = 0; round < 10; round += 1) {
    const cites = citationsInFragment(rest);
    if (cites.length > 0 || findUnparseableCitations(rest, cites).length > 0) return null;
    const row = findRawCitations(rest, cites, opts)[0];
    if (row === undefined) {
      const ways: string[] = [];
      const its: string[] = [];
      if (brackets.size > 0) its.push(`its bracket as ${[...brackets].map((e) => `\`${e}\``).join(' or ')}`);
      if (caret) its.push('its first caret as `\\^`');
      if (its.length > 0) ways.push(`write ${its.join(' and ')}`);
      if (raised !== null) ways.push(raised);
      return ways.length === 0 ? null : ways.join(' and ');
    }
    const escape = typedEscape(row);
    if (escape === '`') return null;
    if (escape === null) {
      // Superscript digits or a tag: there is nothing to escape, so the number
      // is set aside to find what else the heading holds.
      raised = escapeAdvice(row);
      if (raised === null) return null;
      rest = `${rest.slice(0, row.start)}${rest.slice(row.end)}`;
      continue;
    }
    const at = row.start + row.raw.indexOf(escape[1]!);
    rest = `${rest.slice(0, at)}\\${rest.slice(at)}`;
    if (escape === '\\^') caret = true;
    else brackets.add(escape);
  }
  return null;
}

/** Why the paper's title or a section title cannot be a heading. */
export function headingProblems(title: string, sections: readonly CheckedSection[], style?: string): string[] {
  const problems: string[] = [];
  const titleProblem = citationIn(title, style);
  if (titleProblem) problems.push(`the paper's title "${title}" ${titleProblem}; a title may not hold a citation`);
  for (const s of sections) {
    if (/[|\r\n]/.test(s.title)) problems.push(`section ${s.n} (${s.slug}): the title may not contain "|" or a line break`);
    // A References section would only ever hold a typed reference list, which verify refuses.
    if (isReferenceHeading(s.title)) {
      problems.push(`section ${s.n} (${s.slug}): the title "${s.title}" names a reference list; the reference list is written from the library, so the outline needs no References section; drop it`);
      continue;
    }
    const tp = citationIn(s.title, style);
    if (tp) problems.push(`section ${s.n} (${s.slug}): the title "${s.title}" ${tp}; a heading is never verified, so it may not hold a citation`);
  }
  return problems;
}

/**
 * Why `title` and `sections` cannot be the paper's section list, whatever the
 * library holds: its structure and its headings. Every list is checked this
 * way, whether it comes from `pensmith outline`, OUTLINE.json or an
 * OUTLINE.md table.
 */
export function listProblems(title: string, sections: readonly CheckedSection[], style?: string): string[] {
  return [...structureProblems(sections), ...headingProblems(title, sections, style)];
}

/** Why `sections` assign a source `libraryKeys` does not hold. */
export function sourceProblems(sections: readonly CheckedSection[], libraryKeys: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  for (const s of sections) {
    const unknown = (s.assigned_sources ?? []).filter((k) => !libraryKeys.has(k));
    if (unknown.length > 0) problems.push(`section ${s.n} (${s.slug}) assigns ${unknown.join(', ')}, which LIBRARY.json does not hold`);
  }
  return problems;
}

/**
 * The citekeys of .paper/LIBRARY.json in its current shape, read here rather
 * than through library.ts so the SessionStart hook's bundle stays small. Null
 * when there is no such file, or it is in a shape only library.ts reads.
 */
function libraryKeys(root: string): Set<string> | null {
  const text = readFileOrNullSync(path.join(paperDir(root), 'LIBRARY.json'), 'utf8');
  if (text === null) return null;
  try {
    const v = JSON.parse(text) as { $schemaVersion?: unknown; entries?: unknown };
    if (v.$schemaVersion !== 2 || !Array.isArray(v.entries)) return null;
    return new Set(v.entries.map((e: { id?: unknown } | null) => e?.id).filter((id): id is string => typeof id === 'string'));
  } catch {
    return null;
  }
}

/**
 * Where an outline's problem is, in the engine's own words and never the
 * row's: the file, and each row named by its section number or its line
 * (none when the problem is the table as a whole).
 */
export interface OutlineProblemPlace {
  file: 'OUTLINE.md' | '.paper/OUTLINE.json';
  rows: string[];
}

export type OutlineRead =
  | { ok: true; source: 'json' | 'md'; outline: ParsedOutline & { stored: StoredOutline | null } }
  | { ok: false; problem: 'missing' | 'placeholder'; detail: string }
  | { ok: false; problem: 'invalid'; detail: string; place: OutlineProblemPlace }
  /** OUTLINE.md was edited; `stored` is the list as last checked, still the paper's until the edit is taken in. */
  | { ok: false; problem: 'edited'; detail: string; stored: StoredOutline };

/**
 * The rows `problems` are about. Each problem is the engine's sentence, and
 * it opens with the row it is about ("section 2 (methods): …"), so the
 * number is read from there and nothing the row holds is taken.
 */
function problemRows(problems: readonly string[]): string[] {
  const rows = problems.map((p) => {
    const n = /^section (\d{1,9}) /.exec(p)?.[1];
    if (n !== undefined) return `section ${n}`;
    if (p.startsWith("the paper's title ")) return 'the title';
    return p.startsWith('the sections ') ? 'the dependencies between sections' : 'the table';
  });
  return [...new Set(rows)];
}

/** The line of OUTLINE.md a parse error names, as the parser opens its message with it. */
function parseErrorRows(message: string): string[] {
  const line = /^outline-parse: couldn't parse line (\d{1,9}):/.exec(message)?.[1];
  return line === undefined ? [] : [`line ${line}`];
}

/** A stored outline as the section list every reader walks. */
function asParsed(o: StoredOutline): ParsedOutline & { stored: StoredOutline } {
  return {
    paper_title: o.title,
    sections: o.sections.map((s): ParsedOutlineSection => ({
      n: s.n, slug: s.slug, title: s.title, depends_on: [...s.depends_on], estimated_word_count: s.word_target, assigned_sources: [...s.assigned_sources],
    })),
    stored: o,
  };
}

/**
 * An OUTLINE.md table read as the list (no OUTLINE.json). It gets the checks
 * `pensmith outline` would make that need nothing but the paper's files: the
 * structure, headings that hold no citation, and sources LIBRARY.json holds.
 */
function readMdOutline(root: string, md: string): OutlineRead {
  if (isPlaceholderText(md)) return { ok: false, problem: 'placeholder', detail: 'OUTLINE.md is placeholder text (PENSMITH_NO_LLM), not an outline' };
  let parsed: ParsedOutline;
  try {
    parsed = parseOutline(md);
  } catch (e) {
    const message = (e as Error).message;
    return { ok: false, problem: 'invalid', detail: `OUTLINE.md has no usable section table: ${message}`, place: { file: 'OUTLINE.md', rows: parseErrorRows(message) } };
  }
  if (parsed.sections.length === 0) return { ok: false, problem: 'invalid', detail: 'OUTLINE.md has no sections in its table', place: { file: 'OUTLINE.md', rows: [] } };
  const keys = libraryKeys(root);
  const problems = [...listProblems(parsed.paper_title, parsed.sections), ...(keys ? sourceProblems(parsed.sections, keys) : [])];
  if (problems.length > 0) return { ok: false, problem: 'invalid', detail: `OUTLINE.md: ${problems.join('; ')}`, place: { file: 'OUTLINE.md', rows: problemRows(problems) } };
  return { ok: true, source: 'md', outline: { ...parsed, stored: null } };
}

/**
 * The outline file the paper's section list is read from, as an action lists
 * it among its inputs: OUTLINE.json, or the OUTLINE.md table where there is
 * no OUTLINE.json. Undefined when there is neither.
 */
export function outlineListFile(root: string): string | undefined {
  return [paperOutlineFile(root), path.join(paperDir(root), 'OUTLINE.md')].find((f) => existsSync(f));
}

/**
 * The paper's section list. Never throws (except to refuse a link out of
 * .paper/): a missing, placeholder, hand-edited or unusable outline is
 * reported, with the reason, instead.
 */
export function readOutline(root: string): OutlineRead {
  const jsonFile = paperOutlineFile(root);
  const md = readFileOrNullSync(path.join(paperDir(root), 'OUTLINE.md'), 'utf8');
  if (!existsSync(jsonFile)) {
    if (md === null) return { ok: false, problem: 'missing', detail: "there is no outline yet — run 'pensmith outline'" };
    return readMdOutline(root, md);
  }
  let stored: StoredOutline;
  try {
    stored = StoredOutlineSchema.parse(JSON.parse(readFileGuardedSync(jsonFile, 'utf8')));
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    return { ok: false, problem: 'invalid', detail: `.paper/OUTLINE.json cannot be read (${(e as Error).message.split('\n')[0]})`, place: { file: '.paper/OUTLINE.json', rows: [] } };
  }
  // The list is checked as a table is, before anything uses it, even as the
  // list last checked while an OUTLINE.md edit waits: a slug used twice would
  // put two sections in one folder. Its sources are not checked here: the
  // library changes after the outline is made (`pensmith revise` removes
  // sources), and a read that refused then would stop every verb.
  const problems = listProblems(stored.title, stored.sections);
  if (problems.length > 0) return { ok: false, problem: 'invalid', detail: `.paper/OUTLINE.json: ${problems.join('; ')}`, place: { file: '.paper/OUTLINE.json', rows: problemRows(problems) } };
  if (md !== null && outlineMdHash(md) !== stored.outline_md_sha256) {
    return {
      ok: false,
      problem: 'edited',
      detail: "OUTLINE.md was changed after the outline was written; run 'pensmith outline' to check the change and use it",
      stored,
    };
  }
  return { ok: true, source: 'json', outline: asParsed(stored) };
}

/**
 * The list a verb that works on one section uses (plan, write, verify): the
 * outline, or, while a hand edit of OUTLINE.md waits to be checked, the list
 * as last checked. Null when there is no usable list.
 */
export function lastCheckedOutline(root: string): (ParsedOutline & { stored: StoredOutline | null }) | null {
  return checkedList(readOutline(root));
}

/** lastCheckedOutline of an outline already read. */
export function checkedList(r: OutlineRead): (ParsedOutline & { stored: StoredOutline | null }) | null {
  if (r.ok) return r.outline;
  return r.problem === 'edited' ? asParsed(r.stored) : null;
}

/** Why an outline that is there cannot be used, with its file's problem, or null for any other. */
export function unusableOutlineWhy(r: OutlineRead): string | null {
  return !r.ok && r.problem === 'invalid' ? `the outline cannot be used: ${r.detail} — fix it, or run \`pensmith outline\`` : null;
}

/** readOutline, for callers that stop on any problem: the list, or an Error naming the reason. */
export function readOutlineOrThrow(root: string): ParsedOutline & { stored: StoredOutline | null } {
  const r = readOutline(root);
  if (!r.ok) throw new Error(r.detail);
  return r.outline;
}

/**
 * Whether `read` holds a table in OUTLINE.md that is to be taken in: 'new'
 * for one with no OUTLINE.json beside it, 'edited' for one changed after
 * OUTLINE.json was written (the list last checked is still the paper's until
 * then). Null for an outline in order, none yet, or one that cannot be read.
 */
export function tableKind(read: OutlineRead): 'new' | 'edited' | null {
  if (read.ok) return read.source === 'md' ? 'new' : null;
  return read.problem === 'edited' ? 'edited' : null;
}

/**
 * The table of sections that no one has approved, which inside Claude Code no
 * step past the outline goes on from: one in OUTLINE.md with no OUTLINE.json
 * beside it. Gives the outline as read; null where there is no such table, and
 * in a terminal, which takes such a table in as it always has.
 */
export function unapprovedTableRead(root: string): OutlineRead | null {
  // OUTLINE.md is read as the list only where there is no OUTLINE.json, so with one there is no table to hold back.
  if (!insideClaudeCode() || existsSync(paperOutlineFile(root))) return null;
  const read = readOutline(root);
  return tableKind(read) === 'new' ? read : null;
}
