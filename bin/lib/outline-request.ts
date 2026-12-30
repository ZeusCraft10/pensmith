// bin/lib/outline-request.ts — what the outline author is asked, built from the paper.
//
// An outline is made from the paper's topic and discipline, its length, its
// counterargument rule and the works LIBRARY.json holds. This file reads
// those, makes the refusals an outline is never asked through (an outline
// the paper already has, unless asked to replace it; a library that cannot
// be read, which no assigned source could be checked against), and returns
// the two parts of the prompt and the checks the answer must pass.
//
// Whoever asks for an outline takes the prompt from here: `pensmith outline`
// in a terminal, and the outline author's action that a worker answers inside
// Claude Code (bin/lib/actions/roles.ts). The same function runs again when
// an answer is handed in, so a proposal is judged against the library as it
// is then.

import { existsSync } from 'node:fs';
import { escapeTemplateTokens } from './intake-parse.js';
import { readIntake, type Counterargument, type IntakeRead } from './intake-record.js';
import { readLibrarySync, type Library } from './library.js';
import { readOutline } from './outline-read.js';
import { styleForChecks } from './citation-style.js';
import type { OutlineRules } from './outline-store.js';
import { paperInputs } from './paper-inputs.js';
import { paperProjectFile } from './paths.js';
import { interpolate, loadPrompt } from './prompt-loader.js';
import { renderLibraryContext } from './source-context.js';

/** Why an outline is not asked for. */
export type OutlineRefusalCode = 'outline_exists' | 'library_unreadable';

export interface OutlineRefusal {
  code: OutlineRefusalCode;
  /** Why, and what to do about it, as `pensmith outline` says it after "pensmith outline: ". */
  reason: string;
}

/** The checks an outline of this paper must pass, and why none can be made (the library cannot be read). */
export type OutlineChecks = OutlineRules & {
  problems: string[];
  /** What the outline is to do about a counterargument section: the user's answer, as `--no-counter` leaves it. */
  counterargument: Counterargument;
};

/** The checks an outline of this paper must pass, given its library (null: unreadable) and its intake. */
export function outlineRules(library: Library | null, intake: IntakeRead | null, noCounter: boolean, style?: string): OutlineChecks {
  const answer = intake?.intake?.counterargument ?? 'optional';
  const counterargument = noCounter && answer === 'required' ? 'optional' : answer;
  return {
    style,
    libraryKeys: library ? new Set(library.entries.map((e) => e.id)) : null,
    counterargumentRequired: counterargument === 'required',
    counterargument,
    problems: library ? [] : ['.paper/LIBRARY.json cannot be read, so the assigned sources cannot be checked'],
  };
}

/** The checks an outline of the paper at `root` must pass, from its library and intake as they are now. */
export function outlineRulesAt(root: string, noCounter: boolean): OutlineChecks {
  return outlineRules(readLibrarySync(root), readIntake(root), noCounter, styleForChecks(root));
}

/** Everything an outline is asked with. */
export interface OutlineRequest {
  rules: OutlineChecks;
  /** The system text of the call. */
  system: string;
  /** Its one user turn. */
  user: string;
}

/**
 * The files an outline is asked for from that exist, as the action lists its
 * inputs: the paper's own (the outline a forced proposal replaces, the
 * intake, the library) and PROJECT.md, whose assignment is the request itself
 * (`user`, below).
 */
export function outlineInputs(paperRoot: string): string[] {
  const assignment = paperProjectFile(paperRoot);
  return [...paperInputs(paperRoot), ...(existsSync(assignment) ? [assignment] : [])];
}

/**
 * What a model's proposal breaks when the user wants no counterargument
 * section. It is asked of a model's answer only: a table the user wrote or
 * edited is theirs, and a title alone says nothing.
 */
export function unwantedCounterargument(sections: ReadonlyArray<{ counterargument: boolean }>, rules: OutlineChecks): string[] {
  if (rules.counterargument !== 'none') return [];
  return sections.flatMap((s, i) => (s.counterargument
    ? [`section ${i + 1}: it is marked as the counterargument section, and the user asked for none; leave the section out, or give it another purpose, and mark no section`]
    : []));
}

/**
 * Whether the paper has an outline a request for a new one would replace: a
 * usable one, one with a hand edit waiting to be checked, or one that cannot
 * be read (which is the user's to repair, not to be written over).
 */
export function hasOutline(paperRoot: string): boolean {
  const existing = readOutline(paperRoot);
  return existing.ok || existing.problem === 'edited' || existing.problem === 'invalid';
}

/**
 * The request for an outline of the paper at `paperRoot`, or why none is
 * made. `force` lets an outline the paper has be replaced; `noCounter`
 * waives the counterargument section the intake may ask for, and changes
 * nothing for a user who wants none. Reads files only.
 */
export function outlineRequest(paperRoot: string, force: boolean, noCounter: boolean): OutlineRequest | { refused: OutlineRefusal } {
  if (!force && hasOutline(paperRoot)) {
    return { refused: { code: 'outline_exists', reason: 'the paper already has an outline; pass --force to propose a new one.' } };
  }
  const library = readLibrarySync(paperRoot);
  const intake = readIntake(paperRoot);
  const rules = outlineRules(library, intake, noCounter, styleForChecks(paperRoot));
  if (rules.problems.length > 0) {
    return { refused: { code: 'library_unreadable', reason: `${rules.problems.join('; ')}. Nothing was asked or written. Run \`pensmith research\`, or repair .paper/LIBRARY.json.` } };
  }
  const system = interpolate(loadPrompt('outline-author'), {
    topic: escapeTemplateTokens(intake?.topic || '(no topic recorded; run `pensmith new`)'),
    discipline: escapeTemplateTokens(intake?.discipline ?? 'other'),
    length: String(intake?.intake?.length_words ?? 2000),
    counterargument: rules.counterargument,
    candidateSources: renderLibraryContext(library),
  });
  return { rules, system, user: intake?.assignment || intake?.topic || 'Propose an outline for the paper.' };
}
