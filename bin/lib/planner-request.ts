// bin/lib/planner-request.ts — what a section's planner is asked, built from the paper.
//
// A plan of section N is made from that section's entry in the outline, the
// paper's topic and discipline, the briefs of the sections it depends on that
// are planned, and the works LIBRARY.json holds: nothing of another section.
// This file reads those, makes the refusals a plan is never asked through (a
// finished plan or a PLAN.md the author broke, unless asked to replace it; a
// library that cannot be read, which no plan's sources could be checked
// against), and returns the two parts of the prompt.
//
// Whoever asks for a plan takes the prompt from here: `pensmith plan` in a
// terminal, and the planner's action that a worker answers inside Claude Code
// (bin/lib/actions/roles.ts). The same function runs again when an answer is
// handed in, so a plan is judged against the library as it is then.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { readFileOrNullSync } from './atomic-write.js';
import { drafterOutlineFile } from './drafter-request.js';
import { frontmatterProblem, parseFrontmatter } from './frontmatter.js';
import { escapeTemplateTokens } from './intake-parse.js';
import { readIntake } from './intake-record.js';
import { libraryFile, readLibrarySync } from './library.js';
import type { lastCheckedOutline } from './outline-read.js';
import { paperDir, sectionPlan } from './paths.js';
import { isPlaceholderText } from './placeholder.js';
import { sectionEntry, type SectionEntry } from './plan-store.js';
import { interpolate, loadPrompt } from './prompt-loader.js';
import { readSectionState } from './router.js';
import { renderLibraryContext } from './source-context.js';

/** The list a plan reads the section from: the outline, as last checked. */
type CheckedOutline = ReturnType<typeof lastCheckedOutline>;

/** Why a plan of a section is not asked for. */
export type PlannerRefusalCode = 'plan_unreadable' | 'already_planned' | 'library_unreadable';

export interface PlannerRefusal {
  code: PlannerRefusalCode;
  /** Why, and what to do about it, as `pensmith plan` says it after "pensmith plan: ". */
  reason: string;
}

/** Everything a plan of one section is asked with. */
export interface PlannerRequest {
  entry: SectionEntry;
  /** The citekeys LIBRARY.json holds: the only ones a plan may assign. */
  libraryKeys: string[];
  /** PLAN.md as it is now, which a plan replaces; null when there is none. */
  existing: string | null;
  /** The plan files of the sections this one depends on whose briefs the prompt shows. */
  upstream: string[];
  /** The system text of the call. */
  system: string;
  /** Its one user turn. */
  user: string;
}

/** The paper's own INTAKE.json, or the INTAKE.md an older paper has, whichever the planner's topic and discipline come from; undefined when there is neither. */
export function plannerIntakeFile(paperRoot: string): string | undefined {
  return ['INTAKE.json', 'INTAKE.md'].map((name) => path.join(paperDir(paperRoot), name)).find((f) => existsSync(f));
}

/** The files a plan of `entry` is made from that exist, as an action lists its inputs: outline, intake, library, the plan it replaces, and upstream plans. */
export function plannerInputs(paperRoot: string, entry: SectionEntry, upstream: readonly string[]): string[] {
  const own = sectionPlan(entry.n, entry.slug, paperRoot);
  return [
    drafterOutlineFile(paperRoot),
    plannerIntakeFile(paperRoot),
    existsSync(libraryFile(paperRoot)) ? libraryFile(paperRoot) : undefined,
    existsSync(own) ? own : undefined,
    ...upstream,
  ].filter((f): f is string => f !== undefined);
}

/**
 * The briefs of the planned sections `entry` depends on, as data for the
 * prompt, and the files they were read from. A section not planned yet, or
 * planned with a placeholder, shows nothing.
 */
function upstreamPlans(root: string, outline: CheckedOutline, entry: SectionEntry): { text: string; files: string[] } {
  if (!outline) return { text: '[]', files: [] };
  const out: Array<{ slug: string; brief: string }> = [];
  const files: string[] = [];
  for (const dep of entry.depends_on) {
    const s = outline.sections.find((x) => x.slug === dep);
    if (!s) continue;
    const file = sectionPlan(s.n, s.slug, root);
    const text = readFileOrNullSync(file, 'utf8');
    if (text === null) continue; // not planned yet
    try {
      const { body, frontmatter } = parseFrontmatter(text);
      if (frontmatter['status'] !== 'stub' && frontmatter['placeholder'] !== true) {
        out.push({ slug: s.slug, brief: body.trim().slice(0, 2000) });
        files.push(file);
      }
    } catch {
      // frontmatter that cannot be read: not planned yet
    }
  }
  return { text: escapeTemplateTokens(JSON.stringify(out, null, 2)), files };
}

/**
 * The request for a plan of section `n` of the paper at `paperRoot`, or why
 * none is made. `force` lets a finished plan, and a PLAN.md that cannot be
 * read, be replaced. Reads files only. `quiet` is false for a terminal, which
 * then hears of a PLAN.md that cannot be read as the router has always said it.
 */
export function plannerRequest(
  paperRoot: string,
  n: number,
  slug: string,
  force: boolean,
  outline: CheckedOutline,
  quiet: boolean,
): PlannerRequest | { refused: PlannerRefusal } {
  // A finished plan is the user's work, and so is a PLAN.md they broke while
  // editing it: replace either only when asked to. An outline stub, and a
  // placeholder no model wrote, are not finished plans.
  const target = sectionPlan(n, slug, paperRoot);
  const state = readSectionState(target, quiet);
  const existing = state.absent ? null : readFileOrNullSync(target, 'utf8');
  if (!state.absent && !force) {
    // unreadable: refused as corrupt
    const text = existing ?? '';
    const broken = state.corrupt ? 'it cannot be read' : frontmatterProblem(text);
    if (!isPlaceholderText(text) && (broken !== null || state.status !== 'stub')) {
      return {
        refused: broken !== null
          ? {
              code: 'plan_unreadable',
              reason: `section ${n} (${slug}) has a PLAN.md whose frontmatter cannot be read (${broken}); nothing was changed. ` +
                `Fix it, or run \`pensmith plan ${n} --force\` to replace it with a new plan.`,
            }
          : {
              code: 'already_planned',
              reason: `section ${n} (${slug}) already has a plan (status ${state.status}); nothing was changed. ` +
                `Run \`pensmith plan ${n} --force\` to plan it again, or \`pensmith plan ${n} --revise\` to repair a flagged citation.`,
            },
      };
    }
  }

  // The planner's sources are checked against LIBRARY.json; without it no
  // plan could pass, so nothing is asked (or billed).
  const library = readLibrarySync(paperRoot);
  if (!library) {
    return {
      refused: {
        code: 'library_unreadable',
        reason: '.paper/LIBRARY.json cannot be read, so a plan\'s sources cannot be checked; nothing was asked or written. ' +
          'Run `pensmith research`, or repair .paper/LIBRARY.json.',
      },
    };
  }
  const entry = sectionEntry(outline, n, slug);
  const intake = readIntake(paperRoot);
  const upstream = upstreamPlans(paperRoot, outline, entry);
  return {
    entry,
    libraryKeys: library.entries.map((e) => e.id),
    existing,
    upstream: upstream.files,
    system: interpolate(loadPrompt('section-planner'), {
      section: escapeTemplateTokens(JSON.stringify({
        number: entry.n, slug: entry.slug, title: entry.title, purpose: entry.purpose, depends_on: entry.depends_on,
        word_target: entry.word_target, outline_sources: entry.assigned_sources,
      })),
      topic: escapeTemplateTokens(intake?.topic || '(no topic recorded)'),
      discipline: escapeTemplateTokens(intake?.discipline ?? 'other'),
      upstreamPlans: upstream.text,
      candidateSources: renderLibraryContext(library),
    }),
    user: `Plan section ${entry.n}, "${entry.title}".`,
  };
}
