// bin/lib/cut.ts — a text cut to a length, for what a line or a dialog shows.
//
// A leaf: it imports nothing, so a module that only needs to shorten a string
// (the usage errors in verbs.ts, which the SessionStart hook bundles) does not
// bring a question builder along.

/**
 * `text` in at most `cap` characters, ending in an ellipsis when it was cut.
 * A character outside the Basic Multilingual Plane (most emoji) is two code
 * units, and the cut never falls between them: half of one is no character,
 * and the question would not come back from the dialog as it was issued.
 * APPROVALS.log cuts a long option with it too (approvals.ts), and the usage
 * errors cut a typed word (verbs.ts).
 */
export function cut(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const end = /[\uD800-\uDBFF]/.test(text.charAt(cap - 2)) ? cap - 2 : cap - 1;
  return `${text.slice(0, end).trimEnd()}…`;
}
