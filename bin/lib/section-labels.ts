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
// So before it joins the drafts, compile writes a label that one section
// defines and another section holds too in a form of the defining section's
// own: `[^1]` of section 3 becomes `[^3-1]`, and the link label `[src]`
// becomes `[3-src]`. A label only one section holds is left as typed, so a
// paper whose sections share no label is joined exactly as it was verified.
//
// Only a label the section itself defines is rewritten, and only outside
// code, math and raw markup. Text that only looks like a label (`[^a-z]`), a
// note's mark with no note, and a link to a label defined in another section
// read after the join as they read when the section was verified: as text.
// So does a link inside another link's text, which Pandoc prints as typed.
//
// The definitions read are a note's (`[^label]:` opening a line) and a link's
// on one line (`[label]: destination "title"`) where a block may open: at the
// top, after a blank line, another definition, a heading, a rule or the end
// of a fenced code block. A link definition in a form not read here (its
// destination on the next line, a label with a bracket in it or over two
// lines, a definition inside a block quote or right under an HTML block, an
// indented code block or an underlined heading) keeps its label, and so does
// a note's definition that opens a list item numbered with a letter, a roman
// numeral, `#.` or `(1)`, or a definition's text (`:   [^1]:`). The export
// refuses the paper when Pandoc then finds the label defined twice.
//
// What is code is read at the margin and in list items. An indented code
// block inside a block quote or a fenced div is read as text, so a shared
// label printed in such code is written in its longer form.
//
// A label is rewritten wherever it stands in prose, so two places that
// Pandoc prints as typed print the new form instead: a note's mark inside a
// note's own text, where Pandoc reads no note, and the marks of a
// `[^label]:` line that runs on from a paragraph, which Pandoc reads as that
// paragraph's text.
//
// The new form is longer than the typed one. In a table whose cells Pandoc
// splits by position (a simple or a multiline table, by where the dashes of
// its rule begin; a grid table, by where its borders stand), text pushed to
// the right leaves its cell: a note's mark is cut in two, the note is dropped
// and its source with it. So on a line of such a table the added width is
// taken out of the spaces that end the cell, and what follows stays where it
// stood. Where the cell has too few (or its width cannot be told, or the
// longer text would change how the column is aligned), nothing written here
// would read as the section did, and compile refuses with the label and its
// line (LabelWithNoRoom).
//
// A row of such a table may open with four or more spaces (a right-aligned or
// a centred first cell). Pandoc reads it as the table's row; read line by
// line it is an indented code block, where no label is rewritten. A shared
// label there would keep its typed form while its definition took the
// section's own, so compile refuses that too, with the label and its line.

import {
  ATX_HEADING, bracketPairs, codeRanges, COLUMNS_RULE, DASHED_LINE, escapedAt, GRID_TABLE_RULE, inSorted, LINK_DEFINITION, linkTargetAt,
  mdLines, nonProseRanges, type BracketPair, type MdLine,
} from './citation-grammar.js';

/** One section's draft, with the number its labels are written under. */
export interface SectionText {
  n: number;
  text: string;
}

/** A label two sections share that stands in a table where its section's own form cannot be written. */
export interface LabelWithNoRoom {
  /** The section's number. */
  n: number;
  /** The label in its brackets, as typed: `[^1]`, `[src]`. */
  label: string;
  /** The line of the section's text it stands on, from 1. */
  line: number;
  /** The line is a table's row indented as a code block is, so no label on it is rewritten; otherwise its cell has no room. */
  indented?: true;
}

/** The sections' texts as compile joins them, in the order given, and the labels it could not write. */
export interface OwnLabels {
  texts: string[];
  noRoom: LabelWithNoRoom[];
}

/** A change to make to a text: `[start, end)` becomes `text`. */
interface Edit {
  start: number;
  end: number;
  text: string;
  /** The label it writes, in its brackets as typed, and where those brackets open. */
  label: string;
  at: number;
}

/** Sorted `[start, end)` spans of a text. */
type Ranges = ReadonlyArray<readonly [number, number]>;

// A footnote's label in its brackets, as Pandoc reads one: any run of
// characters that are not white space, up to the `]`. For matchAll only: it
// is shared, and a test or exec would leave its place in it.
export const NOTE_TOKEN = /\[\^([^\]\s]+)\]/g;
// What may stand before a note's definition on its line: indentation, block
// quote markers and a list item's marker. The export reads a definition's
// line by the same pattern (exporter.ts, ownNotesUnmarked).
export const BEFORE_NOTE_DEFINITION = String.raw`(?:[ \t>]|[-*+][ \t]|\d{1,9}[.)][ \t])*`;
const BEFORE_DEFINITION = new RegExp(`^${BEFORE_NOTE_DEFINITION}$`);
// How a label written here opens (withOwnLabels): its section's number, then
// a dash. The export knows a note compile wrote a label for by it.
export const OWN_LABEL_START = String.raw`\d+-`;
// A bracket with no bracket and no line break inside it.
const BRACKET = /\[([^[\]\n]+)\]/g;
// The same over line breaks too: how a text may hold a link label.
const LOOSE_BRACKET = /\[([^[\]]+)\]/g;
const LOOSE_BRACKET_AT = /\[([^[\]]+)\]/y;
// A note's mark closing the text before a bracket.
const AFTER_NOTE = /\[\^[^\]\s]+\]$/;
// Lines that are a block of their own, so that a block may open right under
// them: a heading (ATX_HEADING), a rule, and a fence (which closes a code block).
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const FENCE = /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/;

/** A link label as Pandoc compares labels: case and runs of white space aside. */
const linkKey = (label: string): string => label.trim().replace(/\s+/g, ' ').toLowerCase();

/** `text` with each of `edits` made. Of two at one place, the one that takes text out is made first. */
function applyEdits(text: string, edits: ReadonlyArray<Pick<Edit, 'start' | 'end' | 'text'>>): string {
  let out = text;
  for (const e of [...edits].sort((a, b) => b.start - a.start || b.end - a.end)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  return out;
}

/**
 * The labels `text` holds in brackets, each as another section's definition
 * of it would meet it: a note's as `^label`, a link's as Pandoc compares
 * them. Code and escapes count too: more held is more labels kept apart.
 */
function heldLabels(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(NOTE_TOKEN)) out.add(`^${m[1]!}`);
  for (const m of text.matchAll(LOOSE_BRACKET)) if (!m[1]!.startsWith('^')) out.add(linkKey(m[1]!));
  return out;
}

/** The edits that write as `own(label)` the footnote labels `text` defines that are `shared`. */
function noteEdits(text: string, skip: Ranges, own: (label: string) => string, shared: (held: string) => boolean): Edit[] {
  const tokens = [...text.matchAll(NOTE_TOKEN)].filter((m) => !inSorted(skip, m.index) && !escapedAt(text, m.index));
  const defined = new Set<string>();
  for (const m of tokens) {
    const lineStart = text.lastIndexOf('\n', m.index - 1) + 1;
    const defines = text[m.index + m[0].length] === ':' && BEFORE_DEFINITION.test(text.slice(lineStart, m.index));
    if (defines && shared(`^${m[1]!}`)) defined.add(m[1]!);
  }
  return tokens
    .filter((m) => defined.has(m[1]!))
    .map((m) => ({ start: m.index + 2, end: m.index + 2 + m[1]!.length, text: own(m[1]!), label: m[0], at: m.index }));
}

/** Whether the bracket opening at `start` is an image's: a `!` no backslash escapes stands before it. */
const isImage = (text: string, start: number): boolean => text[start - 1] === '!' && !escapedAt(text, start - 1);

/**
 * The text of each link in `text` that holds other brackets, as `[start,
 * end)` spans in order: brackets before a destination in parentheses, or
 * before the label of a link `defined` here. Pandoc reads no link inside a
 * link's text, so a label there is printed as typed. An image's text is not
 * a link's. `startOf` gives, for the place a pair of brackets closes, where
 * it opens.
 */
function linkTexts(text: string, skip: Ranges, defined: ReadonlySet<string>): { texts: Array<[number, number]>; startOf: Map<number, number> } {
  const texts: Array<[number, number]> = [];
  const startOf = new Map<number, number>();
  const read = (pair: BracketPair, inLink: boolean): void => {
    startOf.set(pair.end, pair.start);
    if (pair.inside.length === 0) return;
    let isLink = false;
    if (!inLink && !isImage(text, pair.start)) {
      LOOSE_BRACKET_AT.lastIndex = pair.end;
      const label = LOOSE_BRACKET_AT.exec(text)?.[1];
      isLink = linkTargetAt(text, pair.end) || (label !== undefined && defined.has(linkKey(label)));
    }
    if (isLink) texts.push([pair.start + 1, pair.end - 1]);
    for (const p of pair.inside) read(p, inLink || isLink);
  };
  for (const pair of bracketPairs(text, skip)) read(pair, false);
  return { texts, startOf };
}

/**
 * The edits that write as `own(label)` the link labels `text` defines that
 * are `shared`: in each definition, in each `[text][label]`, and after each
 * `[label][]` and `[label]`, which then name the label apart from their text.
 */
function linkEdits(text: string, code: Ranges, skip: Ranges, own: (label: string) => string, shared: (held: string) => boolean): Edit[] {
  // Each definition's label, by where its bracket opens. As Pandoc reads
  // them, a definition stands where a block may open; under a line of a
  // paragraph it is that paragraph's text.
  const definitions = new Map<number, string>();
  let mayOpen = true;
  for (const line of mdLines(text)) {
    const inCode = inSorted(code, line.start);
    const m = mayOpen && !inCode ? LINK_DEFINITION.exec(line.text) : null;
    if (m) definitions.set(line.start + m[1]!.indexOf('['), m[1]!.slice(m[1]!.indexOf('[') + 1, m[1]!.lastIndexOf(']')));
    else if (line.text.trim() === '') mayOpen = true;
    else if (inCode) mayOpen = FENCE.test(line.text) && !inSorted(code, line.end + 1);
    else mayOpen = mayOpen && (ATX_HEADING.test(line.text) || RULE.test(line.text));
  }
  const defined = new Set([...definitions.values()].map(linkKey));
  const newLabel = new Map(
    [...definitions.values()].filter((label) => shared(linkKey(label))).map((label) => [linkKey(label), own(label.trim().replace(/\s+/g, ' '))]),
  );
  if (newLabel.size === 0) return [];
  const inLinks = linkTexts(text, skip, defined);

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
      const to = newLabel.get(linkKey(inner));
      if (to !== undefined) edits.push({ start: start + 1, end: end - 1, text: to, label: m[0], at: start });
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
    // Where the link or image this bracket belongs to opens: at its text.
    const opens = isLabel ? inLinks.startOf.get(start) ?? start : start;
    const image = isImage(text, opens);
    if (!image && inSorted(inLinks.texts, opens)) continue;
    const next = text[end];
    if (isLabel) edits.push({ start: start + 1, end: end - 1, text: to, label: m[0], at: start });
    // `[label][]`: the empty brackets take the label.
    else if (next === '[' && text[end + 1] === ']') edits.push({ start: end + 1, end: end + 1, text: to, label: m[0], at: start });
    // `[label]` alone. Before `(` or `[` it is a link's text, unless the `[`
    // opens a note's mark (`[^`), which is no link's label. Before `{` it is
    // a span (an image's label still, since an image takes no span), after
    // `^` an inline note, and opening a line before `:` a definition in a
    // form not read here.
    else if (
      next !== '(' && (next !== '[' || text[end + 1] === '^') && (next !== '{' || image) && !before.endsWith('^')
      && !(next === ':' && /^ {0,3}$/.test(before))
    ) {
      edits.push({ start: end, end, text: `[${to}]`, label: m[0], at: start });
    }
  }
  return edits;
}

// A block quote's markers opening a line. A table inside the quote keeps its
// columns with them in place, so they are read as the spaces they stand for.
const QUOTE_MARKERS = /^(?:[ \t]*>)+/;
// Text whose every character Pandoc counts as one column wide: Latin, Greek
// and Cyrillic letters and the common punctuation, curly quotes and dashes
// among them. A tab, a combining mark or a wide character is not measured.
const ONE_COLUMN_EACH = /^[\x20-\x7e -¬®-˿Ͱ-҂‐-‧‰-›]*$/;

// In place of where a cell ends, when that cannot be told.
const UNPLACED = -1;

/** How a table whose cells are set by position splits one of its lines. */
type Frame =
  // A grid table: the places its borders stand.
  | { grid: true; stops: number[] }
  // A simple or a multiline table: where each column starts and how long its
  // dashes are, whether this line is one Pandoc reads the columns' alignment
  // from (a header's, or the first row's), and which line is the table's rule.
  | { grid: false; columns: Array<{ start: number; dashes: number }>; setsAlignment: boolean; rule: number };

/**
 * For the lines of a text, the table each may be a line of, or null. Read as
 * Pandoc finds such tables: a grid table is a block with a border line
 * (`+---+---+`); a rule of dashes (`---- ----`) is a table's when it is the
 * first line of its block, the second (under a simple table's header), or
 * follows the dashed line that opens a multiline table; the table's lines are
 * its block's, and a multiline table's run on over blank lines to the dashed
 * line that closes it. A block opens at the top, after a blank line and after
 * a heading.
 */
function tableFrames(lines: readonly MdLine[]): (li: number) => Frame | null {
  const norm = lines.map((l) => l.text.replace(QUOTE_MARKERS, (m) => ' '.repeat(m.length)));
  const blank = (i: number): boolean => norm[i]!.trim() === '';
  const dashed = (i: number): boolean => DASHED_LINE.test(norm[i]!);
  // A heading is a block of its own where a block may open, so a table may
  // open right under it; a `#` line further down a block is that block's.
  const heading = (i: number): boolean => ATX_HEADING.test(norm[i]!) && (i === 0 || blank(i - 1) || heading(i - 1));
  const first = (i: number): number => {
    let b = i;
    while (b > 0 && !blank(b - 1) && !heading(b - 1)) b -= 1;
    return b;
  };
  const isRule = (i: number): boolean => COLUMNS_RULE.test(norm[i]!) && (i - first(i) <= 1 || dashed(first(i)));
  const columnsOf = (rule: number): Array<{ start: number; dashes: number }> =>
    [...norm[rule]!.matchAll(/-+/g)].map((m) => ({ start: m.index, dashes: m[0].length }));

  return (li) => {
    if (heading(li)) return null;
    const b = first(li);
    let e = li;
    while (e + 1 < norm.length && !blank(e + 1)) e += 1;
    if (/^[ \t]*[|+]/.test(norm[li]!)) {
      const borders: string[] = [];
      for (let i = b; i <= e; i += 1) if (/^[ \t]*\+/.test(norm[i]!)) borders.push(norm[i]!);
      if (borders.some((t) => GRID_TABLE_RULE.test(t))) {
        const stops = new Set(borders.flatMap((t) => [...t.matchAll(/\+/g)].map((m) => m.index)));
        return { grid: true, stops: [...stops].sort((x, y) => x - y) };
      }
    }
    // A row: the nearest dashed line above is the table's rule, in this
    // block or, for a later row of a multiline table, in the block the table
    // opens with.
    let above = li - 1;
    while (above >= 0 && !dashed(above)) above -= 1;
    if (above >= 0 && isRule(above)) {
      const multiline = (above === first(above) || dashed(first(above))) && !blank(above + 1) && norm.slice(li + 1).some((t) => DASHED_LINE.test(t));
      // With no header above its rule, a table's first row sets the alignment.
      if (above >= b || multiline) return { grid: false, columns: columnsOf(above), setsAlignment: li === above + 1 && above === first(above), rule: above };
    }
    // A header's line: right above a simple table's rule, or between the
    // dashed line that opens a multiline table and its rule.
    let below = li + 1 <= e && isRule(li + 1) ? li + 1 : -1;
    if (below < 0 && li > b && dashed(b)) {
      for (let i = li + 1; i <= e && below < 0; i += 1) if (isRule(i)) below = i;
    }
    return below < 0 ? null : { grid: false, columns: columnsOf(below), setsAlignment: true, rule: below };
  };
}

/**
 * What `edits` need on the lines of position-split tables of a text: the
 * edits that take each cell's added width out of the spaces that end it, and
 * the labels of the cells with no room for that. `lines` are the text's, and
 * `frameOf` their table reader (tableFrames).
 */
function fitTables(
  lines: readonly MdLine[],
  frameOf: (li: number) => Frame | null,
  edits: readonly Edit[],
  skip: Ranges,
): { edits: Array<Pick<Edit, 'start' | 'end' | 'text'>>; noRoom: Array<{ label: string; line: number }> } {
  const out: Array<Pick<Edit, 'start' | 'end' | 'text'>> = [];
  const noRoom: Array<{ label: string; line: number }> = [];
  const sorted = [...edits].sort((a, b) => a.at - b.at);
  let k = 0;
  for (let li = 0; li < lines.length && k < sorted.length; li += 1) {
    const line = lines[li]!;
    const here: Edit[] = [];
    while (k < sorted.length && sorted[k]!.at <= line.end) here.push(sorted[k++]!);
    const frame = here.length > 0 ? frameOf(li) : null;
    if (!frame) continue;
    const row = line.text;
    // The edits of each cell, by the place the cell ends at (none for a row's last cell).
    const cells = new Map<number | undefined, Edit[]>();
    for (const e of here) {
      const col = e.at - line.start;
      let stop = frame.grid
        ? frame.stops.find((p) => p > col && (row[p] === '|' || row[p] === '+'))
        : frame.columns.find((c) => c.start > col)?.start;
      // A grid table's row whose next border stands where none of the table's does: its cells cannot be told.
      if (frame.grid && stop === undefined && row.indexOf('|', col) >= 0) stop = UNPLACED;
      cells.set(stop, [...(cells.get(stop) ?? []), e]);
    }
    for (const [stop, cell] of cells) {
      const added = cell.reduce((sum, e) => sum + e.text.length - (e.end - e.start), 0);
      const fits = (): boolean => {
        if (stop === UNPLACED) return false;
        const measured = ONE_COLUMN_EACH.test(stop === undefined ? row : row.slice(0, stop));
        if (!frame.grid && frame.setsAlignment) {
          // The alignment is read from where the text ends against the dashes.
          const column = frame.columns.filter((c) => c.start <= cell[0]!.at - line.start).at(-1);
          const width = column ? row.slice(column.start, stop).trimEnd().length : 0;
          if (column && (!measured || (width < column.dashes && width + added >= column.dashes))) return false;
        }
        // A grid row with no border to the right of the label is not one of the table's; the last cell of the others runs to the line's end.
        if (stop === undefined) return true;
        if (!measured) return false;
        // Nothing stands in a later cell: the longer text must end within this one.
        if (!frame.grid && row.trimEnd().length <= stop) return row.trimEnd().length + added <= stop;
        const from = stop - added;
        if (added < 0) out.push({ start: line.start + stop, end: line.start + stop, text: ' '.repeat(-added) });
        if (added <= 0) return true;
        if (from < cell.at(-1)!.end - line.start || row.slice(from, stop).trim() !== '' || inSorted(skip, line.start + from)) return false;
        out.push({ start: line.start + from, end: line.start + stop, text: '' });
        return true;
      };
      if (!fits()) noRoom.push({ label: cell[0]!.label, line: li + 1 });
    }
  }
  return { edits: out, noRoom };
}

/**
 * The labels `edits` write that also stand in a text where none was written:
 * on a line of a simple or a multiline table that `skip` holds whole, as it
 * does an indented code block, while the table's rule is no code. Pandoc
 * takes every line under such a rule for a row of the table, however far it
 * is indented, so the label there is the section's too. A table whose rule
 * is indented as code is a code block to Pandoc as well, and a grid table's
 * lines all open at the margin. `lines` and `frameOf` are as fitTables takes
 * them.
 */
function labelsInIndentedRows(
  lines: readonly MdLine[],
  frameOf: (li: number) => Frame | null,
  edits: readonly Edit[],
  skip: Ranges,
): Array<{ label: string; line: number }> {
  const notes = new Set(edits.filter((e) => e.label.startsWith('[^')).map((e) => e.label));
  const links = new Set(edits.filter((e) => !e.label.startsWith('[^')).map((e) => linkKey(e.label.slice(1, -1))));
  const skippedWhole = (line: MdLine): boolean => skip.some(([a, b]) => a <= line.start && b >= line.end);
  const out: Array<{ label: string; line: number }> = [];
  lines.forEach((line, li) => {
    const held = new Set<string>();
    for (const m of line.text.matchAll(BRACKET)) {
      const written = m[1]!.startsWith('^') ? notes.has(m[0]) : links.has(linkKey(m[1]!));
      if (written && !escapedAt(line.text, m.index)) held.add(m[0]);
    }
    if (held.size === 0 || !skippedWhole(line)) return;
    const frame = frameOf(li);
    if (!frame || frame.grid || skippedWhole(lines[frame.rule]!)) return;
    for (const label of held) out.push({ label, line: li + 1 });
  });
  return out;
}

/**
 * Each section's text as compile joins it: the footnote and link-reference
 * labels it defines that another section's text holds too are written in the
 * section's own form, `<n>-<label>`, so that no label of one section is
 * another's in the paper. The dash is doubled (and so on) until no bracket
 * typed in any section opens with a section's number and it: no label left as
 * typed can then be one written here. `noRoom` lists the labels that stand in
 * a table with no room for the longer form, or on a row of one that is
 * indented as a code block; the texts are then not to be joined.
 */
export function withOwnLabels(sections: readonly SectionText[]): OwnLabels {
  const numbers = sections.map((s) => String(s.n)).join('|');
  let dash = '-';
  while (sections.some((s) => new RegExp(String.raw`\[\^?\s*(?:${numbers})${dash}`).test(s.text))) dash += '-';
  const held = sections.map((s) => heldLabels(s.text));
  const shared = (label: string): boolean => held.filter((h) => h.has(label)).length > 1;
  const noRoom: LabelWithNoRoom[] = [];
  const texts = sections.map((s) => {
    const skip = nonProseRanges(s.text);
    const own = (label: string): string => `${s.n}${dash}${label}`;
    const edits = [...noteEdits(s.text, skip, own, shared), ...linkEdits(s.text, codeRanges(s.text), skip, own, shared)];
    if (edits.length === 0) return s.text;
    const lines = mdLines(s.text);
    const frameOf = tableFrames(lines);
    const fitted = fitTables(lines, frameOf, edits, skip);
    noRoom.push(...fitted.noRoom.map((r) => ({ n: s.n, ...r })));
    noRoom.push(...labelsInIndentedRows(lines, frameOf, edits, skip).map((r) => ({ n: s.n, ...r, indented: true as const })));
    return applyEdits(s.text, [...edits, ...fitted.edits]);
  });
  return { texts, noRoom };
}
