// bin/lib/actions/cut.ts — text shortened for the dialog and the logs.
//
// Apart from show.ts, which writes a question's material and imports what that takes: approvals.ts is
// read by the session-start hook, whose bundle carries none of it.

/**
 * `text` in at most `cap` characters, ending in an ellipsis when it was cut.
 * A character outside the Basic Multilingual Plane (most emoji) is two code
 * units, and the cut never falls between them: half of one is no character,
 * and the question would not come back from the dialog as it was issued.
 * APPROVALS.log cuts a long option with it too (approvals.ts).
 */
export function cut(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const end = /[\uD800-\uDBFF]/.test(text.charAt(cap - 2)) ? cap - 2 : cap - 1;
  return `${text.slice(0, end).trimEnd()}…`;
}
