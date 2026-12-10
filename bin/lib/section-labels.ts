// bin/lib/section-labels.ts — a section's footnote and link-reference labels
// in the compiled paper.
//
// Sections are drafted and verified one at a time, so each numbers its notes
// from `[^1]` and names its links as it likes. Pandoc resolves a label across
// the whole document, and of two definitions of one label it keeps the last.
// In drafts joined as they stand, one section's claim would then carry
// another section's note, with that note's source, which no check ever saw
// beside the claim, and the first note's own source would be gone from the
// reference list.
//
// So compile writes every label a section defines in a form of that
// section's own before it joins the drafts: `[^1]` of section 3 becomes
// `[^3-1]`, and the link label `[src]` becomes `[3-src]`.
//
// Only a label the section itself defines is rewritten, and only outside
// code, math and raw markup. Text that only looks like a label (`[^a-z]`), a
// note's mark with no note, and a link to a label defined in another section
// read after the join as they read when the section was verified: as text.
//
// The definitions read are a note's (`[^label]:` opening a line) and a link's
// on one line (`[label]: destination "title"`). A link definition in a form
// not read here (its destination on the next line, a label with a bracket in
// it or over two lines, a definition inside a block quote) keeps its label,
// and the export refuses the paper when Pandoc then finds the label defined
// twice.
//
// A label is rewritten wherever it stands in prose, so two places that
// Pandoc prints as typed print the new form instead: a note's mark inside a
// note's own text, where Pandoc reads no note, and the marks of a
// `[^label]:` line that runs on from a paragraph, which Pandoc reads as that
// paragraph's text.

import { codeRanges, escapedAt, inSorted, LINK_DEFINITION, mdLines, nonProseRanges } from './citation-grammar.js';

/** One section's draft, with the number its labels are written under. */
export interface SectionText {
  n: number;
  text: string;
}

/** A change to make to a text: `[start, end)` becomes `text`. */
interface Edit { start: number; end: number; text: string }

/** Sorted `[start, end)` spans of a text. */
type Ranges = ReadonlyArray<readonly [number, number]>;

// A footnote's label in its brackets, as Pandoc reads one: any run of
// characters that are not white space, up to the `]`.
const NOTE_TOKEN = /\[\^([^\]\s]+)\]/g;
// What may stand before a note's definition on its line: indentation, block
// quote markers and a list item's marker.
const BEFORE_DEFINITION = /^(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*$/;
// A bracket with no bracket and no line break inside it.
const BRACKET = /\[([^[\]\n]+)\]/g;
// A note's mark closing the text before a bracket.
const AFTER_NOTE = /\[\^[^\]\s]+\]$/;

/** A link label as Pandoc compares labels: case and runs of white space aside. */
const linkKey = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase();

/** `text` with each of `edits` made. */
function applyEdits(text: string, edits: readonly Edit[]): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/** The edits that write the footnote labels `text` defines as `own(label)`. */
function noteEdits(text: string, skip: Ranges, own: (label: string) => string): Edit[] {
  const tokens = [...text.matchAll(NOTE_TOKEN)].filter((m) => !inSorted(skip, m.index) && !escapedAt(text, m.index));
  const defined = new Set<string>();
  for (const m of tokens) {
    const lineStart = text.lastIndexOf('\n', m.index - 1) + 1;
    if (text[m.index + m[0].length] === ':' && BEFORE_DEFINITION.test(text.slice(lineStart, m.index))) defined.add(m[1]!);
  }
  return tokens
    .filter((m) => defined.has(m[1]!))
    .map((m) => ({ start: m.index + 2, end: m.index + 2 + m[1]!.length, text: own(m[1]!) }));
}

/**
 * The edits that write the link labels `text` defines as `own(label)`: in
 * each definition, in each `[text][label]`, and after each `[label][]` and
 * `[label]`, which then name the label apart from their text.
 */
function linkEdits(text: string, code: Ranges, skip: Ranges, own: (label: string) => string): Edit[] {
  // Each definition's label, by where its bracket opens. As Pandoc reads
  // them, a definition opens the text or follows a blank line or another
  // definition; under a line of a paragraph it is that paragraph's text.
  const definitions = new Map<number, string>();
  let mayOpen = true;
  for (const line of mdLines(text)) {
    const m = mayOpen && !inSorted(code, line.start) ? LINK_DEFINITION.exec(line.text) : null;
    if (m) definitions.set(line.start + m[1]!.indexOf('['), m[1]!.slice(m[1]!.indexOf('[') + 1, m[1]!.lastIndexOf(']')));
    else mayOpen = line.text.trim() === '';
  }
  if (definitions.size === 0) return [];
  const newLabel = new Map([...definitions.values()].map((label) => [linkKey(label), own(label.trim().replace(/\s+/g, ' '))]));

  const edits: Edit[] = [];
  // Where the last bracket read as the label of `[text][label]` ends: the
  // bracket right after it is a link of its own (`[a][b][c]`).
  let labelEnd = -1;
  for (const m of text.matchAll(BRACKET)) {
    const start = m.index;
    const end = start + m[0].length;
    const inner = m[1]!;
    if (inner.startsWith('^')) continue;
    if (definitions.has(start)) {
      edits.push({ start: start + 1, end: end - 1, text: newLabel.get(linkKey(inner))! });
      continue;
    }
    if (inSorted(skip, start) || escapedAt(text, start)) continue;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const before = text.slice(lineStart, start);
    // The second bracket of `[text][label]`, unless what closes before it is a label or a note's mark.
    const isLabel = before.endsWith(']') && labelEnd !== start && !AFTER_NOTE.test(before);
    if (isLabel) labelEnd = end;
    const to = newLabel.get(linkKey(inner));
    if (to === undefined) continue;
    const next = text[end];
    if (isLabel) edits.push({ start: start + 1, end: end - 1, text: to });
    // `[label][]`: the empty brackets take the label.
    else if (next === '[' && text[end + 1] === ']') edits.push({ start: end + 1, end: end + 1, text: to });
    // `[label]` alone. Before `(` or `[` it is a link's text, before `{` a
    // span, after `^` an inline note, and opening a line before `:` a
    // definition in a form not read here.
    else if (next !== '(' && next !== '[' && next !== '{' && !before.endsWith('^') && !(next === ':' && /^ {0,3}$/.test(before))) {
      edits.push({ start: end, end, text: `[${to}]` });
    }
  }
  return edits;
}

/**
 * Each section's text with the footnote and link-reference labels it defines
 * written in that section's own form, `<n>-<label>`, so that no label of one
 * section is another's in the paper they are joined into. The dash is doubled
 * (and so on) until no bracket typed in any section opens with a section's
 * number and it: no label left as typed can then be one written here.
 */
export function withOwnLabels(sections: readonly SectionText[]): string[] {
  const numbers = sections.map((s) => String(s.n)).join('|');
  let dash = '-';
  while (sections.some((s) => new RegExp(String.raw`\[\^?\s*(?:${numbers})${dash}`).test(s.text))) dash += '-';
  return sections.map((s) => {
    const skip = nonProseRanges(s.text);
    const own = (label: string): string => `${s.n}${dash}${label}`;
    return applyEdits(s.text, [...noteEdits(s.text, skip, own), ...linkEdits(s.text, codeRanges(s.text), skip, own)]);
  });
}
