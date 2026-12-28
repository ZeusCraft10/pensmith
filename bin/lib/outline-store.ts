// bin/lib/outline-store.ts — write the paper's section list.
//
// `pensmith outline` gets the outline from the model as JSON to a schema
// (ProposedOutlineSchema), checks it here (outlineProblems), renders
// OUTLINE.md from it and writes OUTLINE.json, the one list of sections
// (read through outline-read.ts). STATE.json's `sections` and the section
// folders, each with a stub PLAN.md, are written from it, replacing what was
// there. Section folders keep their names, and OUTLINE.json records each
// section's folder: a section whose slug a new outline keeps keeps its folder
// (and its plan, draft and verdicts) whatever its new number; a new section
// takes `NN-slug` of its number when no kept folder has that number, or else
// the number of the section before it and the next free letter (`01b-slug`,
// PRD §17), so nothing is renumbered. A folder no section in the list names
// any more is reported, never deleted.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod/v4';
import { atomicWriteFile, readdirOrNullSync, readFileOrNullSync } from './atomic-write.js';
import { frontmatterProblem, parseFrontmatter, serializeFrontmatter } from './frontmatter.js';
import {
  listProblems,
  outlineMdHash,
  sourceProblems,
  StoredOutlineSchema,
  type CheckedSection,
  type OutlineSection,
  type StoredOutline,
} from './outline-read.js';
import {
  paperDir,
  paperOutlineFile,
  parseSectionDirName,
  recordedSections,
  sectionDirName,
  sectionDraft,
  sectionFolderName,
  sectionPlan,
  SLUG_MAX,
  SLUG_RE,
} from './paths.js';
import { initState, StateAlreadyExistsError, updateState } from './state.js';

/** A section as the outline author proposes it (structured output). */
export const OutlineSectionSchema = z.object({
  slug: z.string().regex(SLUG_RE).max(SLUG_MAX),
  title: z.string().min(1).max(200),
  purpose: z.string(),
  depends_on: z.array(z.string()),
  word_target: z.number().int().min(50).max(50_000),
  assigned_sources: z.array(z.string()),
  counterargument: z.boolean(),
}).strict();

/** What the outline author returns. pensmith numbers the sections in this order. */
export const ProposedOutlineSchema = z.object({
  title: z.string().min(1).max(300),
  thesis: z.string(),
  sections: z.array(OutlineSectionSchema).min(1).max(30),
}).strict();
export type ProposedOutline = z.infer<typeof ProposedOutlineSchema>;

/** An outline ready to be written: the proposal, numbered. */
export type Outline = Omit<StoredOutline, '$schemaVersion' | 'outline_md_sha256'>;

/** The proposal with its sections numbered 1..N in reader order. */
export function numberOutline(p: ProposedOutline): Outline {
  return { title: p.title, thesis: p.thesis, sections: p.sections.map((s, i) => ({ ...s, n: i + 1 })) };
}

export interface OutlineRules {
  /** The citekeys LIBRARY.json holds; every assigned source must be one. Null skips the check. */
  libraryKeys: ReadonlySet<string> | null;
  /** True when the paper must have a counterargument and rebuttal section. */
  counterargumentRequired: boolean;
  /** The paper's citation style, which decides what reads as a citation in a title (styleForChecks). */
  style?: string | undefined;
}

/** A reason an outline cannot be the paper's section list, and which rule it breaks when a caller has to tell the counterargument rule from the rest. */
export interface OutlineProblem {
  kind: 'counter' | 'other';
  text: string;
}

/** Every reason `outline` cannot be the paper's section list, each with the kind of rule it breaks; empty when it can. */
export function outlineProblemList(outline: { title: string; sections: readonly CheckedSection[] }, rules: OutlineRules): OutlineProblem[] {
  const problems: OutlineProblem[] = listProblems(outline.title, outline.sections, rules.style).map((text) => ({ kind: 'other', text }));
  if (rules.counterargumentRequired && !outline.sections.some((s) => s.counterargument === true)) {
    problems.push({ kind: 'counter', text: 'the paper needs a counterargument and rebuttal section, and no section is marked as one' });
  }
  if (rules.libraryKeys) problems.push(...sourceProblems(outline.sections, rules.libraryKeys).map((text): OutlineProblem => ({ kind: 'other', text })));
  return problems;
}

/** Every reason `outline` cannot be the paper's section list; empty when it can. */
export function outlineProblems(outline: { title: string; sections: readonly CheckedSection[] }, rules: OutlineRules): string[] {
  return outlineProblemList(outline, rules).map((p) => p.text);
}

/** OUTLINE.md for `outline`: the title, the thesis, the section table, and each section's purpose. */
export function renderOutlineMd(outline: Outline): string {
  const lines = [`# ${outline.title}`, ''];
  if (outline.thesis.trim()) lines.push(outline.thesis.trim(), '');
  lines.push('| # | slug | title | depends_on | word target | assigned_sources |', '| --- | --- | --- | --- | --- | --- |');
  for (const s of outline.sections) {
    lines.push(`| ${s.n} | ${s.slug} | ${s.title} | ${s.depends_on.join(', ')} | ${s.word_target} | ${s.assigned_sources.join(', ')} |`);
  }
  lines.push('', '## Sections', '');
  for (const s of outline.sections) {
    lines.push(`### ${s.n}. ${s.title}`, '');
    if (s.counterargument) lines.push('Counterargument and rebuttal.', '');
    if (s.purpose.trim()) lines.push(s.purpose.trim(), '');
  }
  return lines.join('\n');
}

/**
 * The status a PLAN.md names ('stub' when it names none), or null when it
 * cannot be read, or its frontmatter was broken by hand (then it is the
 * user's to fix, not a stub to replace).
 */
function planStatus(planPath: string): string | null {
  const text = readFileOrNullSync(planPath, 'utf8');
  if (text === null) return null;
  try {
    if (frontmatterProblem(text) !== null) return null;
    const status = parseFrontmatter(text).frontmatter['status'];
    return typeof status === 'string' ? status : 'stub';
  } catch {
    return null;
  }
}

/** The stub PLAN.md of an outline entry: its frontmatter written by code, its purpose as the body. */
export function stubPlan(s: OutlineSection): string {
  const fm = serializeFrontmatter({
    section: s.n,
    slug: s.slug,
    title: s.title,
    depends_on: [...s.depends_on],
    assigned_sources: [...s.assigned_sources],
    status: 'stub',
  });
  return `${fm}\n## Outline entry\n\n${s.purpose.trim() || s.title}\n`;
}

/** The section folders under `root`'s .paper/sections/, by name. */
function sectionFoldersOnDisk(root: string): string[] {
  return (readdirOrNullSync(path.join(paperDir(root), 'sections')) ?? []).filter((d) => parseSectionDirName(d) !== null).sort();
}

/**
 * Each section's folder for an outline about to be written: its own recorded
 * `dir` when that is a folder of its slug, else the folder a section had in
 * the outline it replaces (`prior`, by slug), or the one folder on disk for
 * its slug. A section new to the paper takes `NN-slug` of
 * its number when it comes after every kept section and that folder sorts
 * after the one before it; otherwise, inserted among kept sections, it takes
 * the number of the section before it with the next free letter (`01b-slug`;
 * `00b-slug` before the first), so the folders keep the reader's order. Kept
 * folders are never renamed.
 */
export function assignFolders(
  sections: ReadonlyArray<{ n: number; slug: string; dir?: string | undefined }>,
  prior: ReadonlyMap<string, string>,
  onDisk: readonly string[],
): string[] {
  const onDiskBySlug = new Map<string, string[]>();
  for (const d of onDisk) {
    const slug = parseSectionDirName(d)?.slug;
    if (slug !== undefined) onDiskBySlug.set(slug, [...(onDiskBySlug.get(slug) ?? []), d]);
  }
  const out = sections.map((s): string | undefined => {
    // A re-saved stored outline keeps each section's own folder, even where a
    // hand-edited OUTLINE.json repeats a slug and `prior` holds only the last.
    if (s.dir !== undefined && parseSectionDirName(s.dir)?.slug === s.slug) return s.dir;
    const found = onDiskBySlug.get(s.slug) ?? [];
    return prior.get(s.slug) ?? (found.length === 1 ? found[0] : undefined);
  });
  const lastKept = out.map((d) => d !== undefined).lastIndexOf(true);
  // The folders taken so far, parsed: the kept ones, then each one given below.
  const taken = out.flatMap((d) => {
    const p = d === undefined ? null : parseSectionDirName(d);
    return p ? [p] : [];
  });
  sections.forEach((s, i) => {
    if (out[i] !== undefined) return;
    // Every section before this one has its folder by now.
    const before = i === 0 ? undefined : out[i - 1];
    const base = before === undefined ? 0 : parseSectionDirName(before)!.n;
    let dir: string;
    if (i > lastKept && (before === undefined || s.n > base) && !taken.some((p) => p.n === s.n)) {
      dir = sectionDirName(s.n, s.slug);
    } else {
      const letter = FOLDER_LETTERS.find((l) => !taken.some((p) => p.n === base && p.letterSuffix === l));
      if (letter === undefined) throw new Error(`no section folder is left after ${base}: ${base}b to ${base}z are all taken`);
      dir = sectionDirName(base, s.slug, letter);
    }
    out[i] = dir;
    taken.push(parseSectionDirName(dir)!);
  });
  return out as string[];
}

/** The letters an inserted section's folder takes after its number, in order. */
const FOLDER_LETTERS = 'bcdefghijklmnopqrstuvwxyz'.split('');

/** Each section's folder as the OUTLINE.json being replaced records it (or `NN-slug` of its number there), by slug. */
function priorFolders(root: string): Map<string, string> {
  try {
    return new Map(recordedSections(root).map((s) => [s.slug, sectionFolderName(s.n, s.slug, root)]));
  } catch {
    return new Map();
  }
}

/**
 * The sections of the paper's current outline that `outline` leaves out and
 * that have work in them (a plan, a draft or verdicts), each as
 * `slug (status)`. Their folders are kept, but no longer part of the paper.
 */
export function droppedWork(root: string, outline: { sections: ReadonlyArray<{ slug: string }> }): string[] {
  const keep = new Set(outline.sections.map((s) => s.slug));
  const numbers = new Map(recordedSections(root).map((s) => [s.slug, s.n]));
  const out: string[] = [];
  // Through priorFolders, which is empty when a section in it has no usable folder.
  for (const slug of priorFolders(root).keys()) {
    if (keep.has(slug)) continue;
    const n = numbers.get(slug)!;
    const status = planStatus(sectionPlan(n, slug, root));
    const drafted = existsSync(sectionDraft(n, slug, root));
    if ((status !== null && status !== 'stub') || drafted) out.push(`${slug} (${status ?? 'drafted'})`);
  }
  return out;
}

/**
 * Make `outline` the paper's section list: OUTLINE.json, OUTLINE.md (unless
 * `keepMd`, when the user's own OUTLINE.md is the one being adopted),
 * STATE.json's sections (replaced, not added to), and a folder with a stub
 * PLAN.md for each section that has no plan. Returns the warnings to print:
 * folders no section in the list names.
 */
export async function writeOutline(root: string, outline: Outline, opts: { keepMd?: string } = {}): Promise<string[]> {
  const md = opts.keepMd ?? renderOutlineMd(outline);
  const onDisk = sectionFoldersOnDisk(root);
  const dirs = assignFolders(outline.sections, priorFolders(root), onDisk);
  const sections = outline.sections.map((s, i) => ({ ...s, dir: dirs[i]! }));
  const stored: StoredOutline = StoredOutlineSchema.parse({ $schemaVersion: 1, ...outline, sections, outline_md_sha256: outlineMdHash(md) });
  if (opts.keepMd === undefined) await atomicWriteFile(path.join(paperDir(root), 'OUTLINE.md'), md);
  await atomicWriteFile(paperOutlineFile(root), JSON.stringify(stored, null, 2) + '\n');

  try {
    await initState(root);
  } catch (e) {
    if (!(e instanceof StateAlreadyExistsError)) throw e;
  }
  await updateState(root, (s) => ({ ...s, sections: outline.sections.map((x) => ({ n: x.n, slug: x.slug })) }));

  for (const s of outline.sections) {
    const planPath = sectionPlan(s.n, s.slug, root);
    // A section that has a plan keeps it; a stub follows the outline.
    if (!existsSync(planPath) || planStatus(planPath) === 'stub') await atomicWriteFile(planPath, stubPlan(s));
  }

  // Every folder made above is one of `dirs`, so the listing taken before is enough.
  const named = new Set(dirs);
  const warnings: string[] = [];
  for (const d of onDisk) {
    if (named.has(d)) continue;
    warnings.push(`.paper/sections/${d}/ is not a section of the outline any more; it was left as it is, and nothing reads it`);
  }
  return warnings;
}
