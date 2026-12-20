// tests/lib/intake-script.ts — what the scripted intake clarifier answers.
//
// One function gives the clarifier's answer, so a
// terminal's scripted model (tests/lib/draft-generator.ts, loaded into the CLI
// process) and a test that plays the worker inside Claude Code
// (tests/lib/tier1-sim.ts) answer the same request with the same suggestions.
//
// The suggestions are not the answers a test gives (tests/lib/intake-answers.ts),
// so that a suggestion kept as an answer is told from the user's own.
//
// Not a test file (the runner collects only *.test.ts).

import { QUESTION_IDS } from '../../bin/lib/intake-record.js';

/** The suggestion the scripted clarifier makes for each question. */
export const SUGGESTED = {
  topic: 'neural attention',
  discipline: 'other',
  length_words: '1500',
  citation_style: 'apa',
  audience: 'an undergraduate course',
  counterargument: 'none',
} as const;

/** The clarifier's answer for the clarifier request `req`: the same questions, and a suggestion for every one. */
export function clarifierAnswer(): unknown {
  return {
    topic: SUGGESTED.topic,
    questions: QUESTION_IDS.map((id) => ({ id, question: `Scripted question about ${id}?`, suggested: SUGGESTED[id] })),
  };
}
