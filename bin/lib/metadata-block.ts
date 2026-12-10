// bin/lib/metadata-block.ts — YAML metadata blocks in a draft.
//
// Pandoc reads a block that opens with a `---` line and closes with a `---`
// or `...` line as document metadata wherever a block may start: at the top,
// after a blank line or a block that ends at its own line (a fenced block, an
// HTML block, a table, a setext heading), and inside a block quote, a list
// item, a note or a div. Citeproc lets `references:` there replace or add to
// the bibliography file, and `nocite`, `suppress-bibliography` or
// `link-citations` change the reference list; any other key just hides its
// text from the export. pensmith's text never needs metadata (the title comes
// from the outline, the references from CITATIONS.bib), so the verifier
// blocks a section holding such a block, and the export reads markdown with
// the extension off (bin/lib/pandoc.ts) so that none it missed can set
// metadata either.
//
// Pandoc parses the block as YAML and takes it only when it is a mapping, or
// holds nothing but comments; a scalar or a list between the lines is read as
// text. YAML it cannot parse stops Pandoc altogether, so that is reported too.

import { parse } from 'yaml';
import { codeRanges, inSorted, mdLines } from './citation-grammar.js';

export interface MetadataBlock {
  /** The 1-based line of its opening `---`. */
  line: number;
  /** The offset of that line in the text. */
  start: number;
  /** The keys it sets (none for a block of comments), or null when Pandoc cannot read its YAML. */
  keys: string[] | null;
}

// What may stand before a block's own column: block-quote markers and the
// indentation of a list item, a note or a div's content. Any indentation is
// taken, so a block Pandoc would read in some container is never missed.
// One class of characters reads a line in one way. A pattern that pairs each
// `>` with the spaces round it takes the same lines, but tries 2^k readings
// of k markers before it gives up on a line that lacks what is to follow them
// (the fence of refs-container.ts).
export const CONTAINER = /^[ \t>]*/;
const OPENER = /^---[ \t]*$/;
const CLOSER = /^(?:---|\.\.\.)[ \t]*$/;
// A line that may end a block needing no blank line after it, so that a
// `---` right after it starts a new block: a fenced code block's or div's
// fence; the last line of an HTML block (ending in `>`); a table's row or
// border (holding `|`, or starting with `+`); a line of dashes or equals
// signs (a table's border, a setext heading's underline). A paragraph line
// can look like one of these (ending in an inline tag, holding `|`), and
// is taken too: that only reports a block Pandoc would read as headings.
const ENDS_BLOCK = /^(?:`{3,}|~{3,}|:{3,}|\+)|\||>[ \t]*$|^[-=+: \t]*[-=]{3,}[-=+: \t]*$/;

interface Line { text: string; content: string; prefix: string; start: number }

/** The lines of `md`, each with its container prefix split from its content. */
function linesOf(md: string): Line[] {
  return mdLines(md).map(({ text, start }) => {
    const prefix = CONTAINER.exec(text)![0];
    return { text, content: text.slice(prefix.length), prefix, start };
  });
}

/** The keys of the YAML `text` as Pandoc takes it, `undefined` when Pandoc reads it as text, or null when it cannot parse it. */
function metadataKeys(text: string): string[] | null | undefined {
  let value: unknown;
  try {
    value = parse(text);
  } catch {
    return null;
  }
  if (value === null || value === undefined) return [];
  if (typeof value === 'object' && !Array.isArray(value)) return Object.keys(value);
  return undefined;
}

/** Every YAML metadata block Pandoc would read in `md`, in order. */
export function findMetadataBlocks(md: string): MetadataBlock[] {
  const lines = linesOf(md);
  const code = codeRanges(md);
  const out: MetadataBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i]!;
    if (!OPENER.test(open.content) || inSorted(code, open.start)) continue;
    // A `---` with a blank line after it is a rule; one under a line of text
    // underlines a heading or belongs to that paragraph or list item.
    const next = lines[i + 1];
    if (next === undefined || next.content.trim() === '') continue;
    const prev = lines[i - 1];
    if (prev !== undefined && prev.content.trim() !== '' && !ENDS_BLOCK.test(prev.content)) continue;
    let close = i + 1;
    while (close < lines.length && !CLOSER.test(lines[close]!.content)) close += 1;
    if (close === lines.length) continue;
    const yaml = lines.slice(i + 1, close)
      .map((l) => (l.text.startsWith(open.prefix) ? l.text.slice(open.prefix.length) : l.content))
      .join('\n');
    const keys = metadataKeys(yaml);
    if (keys === undefined) continue;
    out.push({ line: i + 1, start: open.start, keys });
    i = close;
  }
  return out;
}
