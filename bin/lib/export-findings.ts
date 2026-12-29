// bin/lib/export-findings.ts — the export confirmation's findings in words.
//
// The question's summary and description, the file shown before it and the
// terminal's list before its prompt say the same things, so the words are
// built here: what each kind of finding and each check that did not run is
// called, with its number. A user approves only what they are told, so none
// of them names a pass of the verifier.

import { andList } from './verify/verdict-rows.js';

/** Why the claims that were not judged were not, when it is one reason for all of them; null for several or unknown ones. */
export type NotJudgedWhy = 'no-model-here' | 'changed' | null;

/** The claims one section's draft left out of the paper, as its GAPS.md records them (`claims` null when the file cannot be counted). */
export interface SectionGaps {
  section: number;
  claims: number | null;
  /** Where they are listed. */
  file: string;
}

const counted = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export const unsupportedWords = (n: number): string =>
  counted(n, 'claim is not supported by the source it cites', 'claims are not supported by the sources they cite');

export const uncitedWords = (n: number): string => counted(n, 'sentence makes a claim and cites nothing', 'sentences make a claim and cite nothing');

export const webWords = (n: number): string => counted(n, 'phrase was found elsewhere on the web', 'phrases were found elsewhere on the web');

/** What the advisory checks found, one clause for each kind that has something. */
export function findingWords(found: { unsupported: number; uncited: number; web: number }): string[] {
  return [
    ...(found.unsupported > 0 ? [unsupportedWords(found.unsupported)] : []),
    ...(found.uncited > 0 ? [uncitedWords(found.uncited)] : []),
    ...(found.web > 0 ? [webWords(found.web)] : []),
  ];
}

// The comma after "pensmith" matters: no string of an action may read as a command (`pensmith ...`).
const NOT_JUDGED_REASONS = {
  'no-model-here': 'no model is asked inside Claude Code',
  changed: 'pensmith, the section or its sources changed after verify',
  several: 'no model answered, or pensmith, the section or its sources changed after verify',
} as const;

/** The claims nobody judged. `why` undefined says no reason: the record kept none. */
export function unjudgedWords(n: number, why?: NotJudgedWhy): string {
  const words = counted(n, 'claim was not checked against its source', 'claims were not checked against their sources');
  return why === undefined ? words : `${words} (${NOT_JUDGED_REASONS[why ?? 'several']})`;
}

export const unsearchedWords = (n: number): string => counted(n, 'phrase could not be looked up on the web', 'phrases could not be looked up on the web');

/** How many sections are named before the rest are counted. */
const SECTIONS_NAMED = 3;

/** How many claims of the plan the drafts left out, and whose GAPS.md lists them; null when none did. */
export function gapWords(gaps: readonly SectionGaps[]): string | null {
  if (gaps.length === 0) return null;
  const named = gaps.slice(0, SECTIONS_NAMED).map((g) => String(g.section));
  if (gaps.length > SECTIONS_NAMED) named.push(`${gaps.length - SECTIONS_NAMED} more`);
  const total = gaps.every((g) => g.claims !== null) ? gaps.reduce((sum, g) => sum + g.claims!, 0) : null;
  const claims = total === null
    ? 'Claims of the plan were'
    : counted(total, 'claim of the plan was', 'claims of the plan were');
  return `${claims} left out for want of a source (GAPS.md of ${gaps.length === 1 ? 'section' : 'sections'} ${andList(named)})`;
}
