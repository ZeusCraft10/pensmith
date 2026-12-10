// bin/lib/pensmith-marks.ts — pensmith's own marks in a text.
//
// An exported document must not carry pensmith's name, the marker round the
// data its prompts show (the marker's name or its ID, not the words
// "untrusted data", which a paper may use), or a path in its paper folder.
// The manuscript is model-written, and a drafter can echo its prompt, so
// these are never the author's words: the trace scan (trace-scan.ts) never
// excuses them, and the drafter sends back a draft holding one
// (drafter-input.ts), so a draft is refused for what the export would refuse.
//
// Every pattern of kind `mark` is declared here and listed in MARKS. This
// module has no heavy dependencies, so the drafter's check does not load the
// trace scan's PDF and ZIP readers.

import { FENCE_ID } from './untrusted-fence.js';

/** A trace the scan looks for. */
export interface Pattern {
  what: string;
  re: RegExp;
  /**
   * A path is never excused by the bibliography, only by the author's text;
   * pensmith's own marks (`mark`) are never excused at all.
   */
  kind: 'word' | 'path' | 'mark';
}

// Path fragments that only ever come from a local machine. A URL such as
// https://example.org/home/ does not match: the lookbehind rules out a host
// or path character before the slash. Each match runs to the end of the path.
export const PATH_TAIL = String.raw`[^\s"'<>(){}\[\]]*`;

export const TOOL_NAME: Pattern = { what: 'tool name', re: /pensmith/gi, kind: 'mark' };
export const DATA_MARKER: Pattern = { what: 'data marker', re: new RegExp(`PENSMITH_UNTRUSTED_DATA|${FENCE_ID}`, 'gi'), kind: 'mark' };
export const PAPER_PATH: Pattern = { what: 'paper folder path', re: new RegExp(String.raw`(?<![\w.-])\.paper[\\/]${PATH_TAIL}`, 'g'), kind: 'mark' };

const MARKS: readonly Pattern[] = [TOOL_NAME, DATA_MARKER, PAPER_PATH];

/** `s` on one line, cut to 120 characters. */
export function shorten(s: string): string {
  const one = s.replace(/\s+/g, ' ');
  return one.length > 120 ? `${one.slice(0, 117)}...` : one;
}

/** Each of pensmith's own marks in `text`, once: the export refuses them whoever wrote the text. */
export function pensmithMarks(text: string): Array<{ what: string; match: string }> {
  const found = new Map<string, { what: string; match: string }>();
  for (const p of MARKS) {
    for (const m of text.matchAll(p.re)) {
      const mark = { what: p.what, match: shorten(m[0]) };
      found.set(`${mark.what}\u0000${mark.match}`, mark);
    }
  }
  return [...found.values()];
}

/** The first of pensmith's own marks in `text`; null when there is none. */
export function pensmithMark(text: string): { what: string; match: string } | null {
  return pensmithMarks(text)[0] ?? null;
}
