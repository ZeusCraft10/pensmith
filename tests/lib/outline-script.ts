// tests/lib/outline-script.ts — what the scripted outline author answers.
//
// One function gives the outline for an outline request, so a terminal's
// scripted model (tests/lib/draft-generator.ts, loaded into the CLI process)
// and a test that plays the worker inside Claude Code (tests/lib/tier1-sim.ts)
// answer the same request with the same outline. It has two sections, each
// assigned a work the request shows: the first work to the first section, the
// second (or the first again, when only one is shown) to the second.
//
// Not a test file (the runner collects only *.test.ts).

import { worksShown, type RequestText } from './scripted-model.js';

/** One section of a proposed outline, as the outline author's schema has it. */
export interface ProposedSection {
  slug: string;
  title: string;
  purpose: string;
  depends_on: string[];
  word_target: number;
  assigned_sources: string[];
  counterargument: boolean;
}

/** A proposed outline whose two sections are assigned `keys` (the first to the first, the second to the second). */
export function proposalFor(keys: readonly string[]): { title: string; thesis: string; sections: ProposedSection[] } {
  const first = keys[0];
  const second = keys[1] ?? first;
  return {
    title: 'Arrays and Genomes',
    thesis: 'Array programming and the comparison of genomes rest on the same habit of mind.',
    sections: [
      { slug: 'arrays', title: 'Array Computing', purpose: 'Say what array programming is.', depends_on: [], word_target: 300, assigned_sources: first === undefined ? [] : [first], counterargument: false },
      { slug: 'genomes', title: 'Comparing Genomes', purpose: 'Say what comparing genomes asks of it.', depends_on: ['arrays'], word_target: 300, assigned_sources: second === undefined ? [] : [second], counterargument: false },
    ],
  };
}

/** The outline for the outline request `req`: the works it shows, in the order it shows them. */
export function outlineAnswer(req: RequestText): unknown {
  return proposalFor([...worksShown(req).keys()]);
}
