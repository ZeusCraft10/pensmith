// bin/lib/refs-container.ts — a reference-list container in a draft.
//
// Pandoc's citeproc puts the reference list into every div whose id is
// `refs`, and Pandoc's writers set such a div in the bibliography's style (in
// LaTeX, a div of the class `csl-bib-body` as well). The export adds one such
// div itself, under the heading of the reference list. One in a section's
// text is filled too: whatever is typed in it is printed as a reference,
// styled like the real ones and directly above them, and the list is printed
// a second time. So the verifier blocks a section that holds one, as it
// blocks a metadata block (metadata-block.ts), and the exporter refuses a
// text with one of its own.
//
// A div is written as a fenced div (`::: {#refs}`) or as HTML (`<div
// id="refs">`). This reading takes more than Pandoc does (a second id in the
// attributes, an id inside another attribute's quoted value), never less:
// no text needs such a div, so one that only looks like it is refused too.
// Where Pandoc is installed its own reading is asked as well
// (verify/pandoc-reading.ts counts these divs in its document).

import { codeRanges, inSorted, mdLines } from './citation-grammar.js';
import { decodeEntities } from './csl-html.js';
import { CONTAINER } from './metadata-block.js';

export interface RefsContainer {
  /** The 1-based line it opens on. */
  line: number;
  /** The offset of its opening fence or tag in the text. */
  start: number;
}

/** The id of the div citeproc fills with the reference list. */
export const REFS_ID = 'refs';
/** The class of a div Pandoc's LaTeX writer sets as the reference list. */
export const REFS_CLASS = 'csl-bib-body';

// A fenced div's opening line: what may stand before a block's own column
// (CONTAINER: block-quote markers and any indentation), three or more
// colons, then its attributes.
const FENCE = new RegExp(String.raw`${CONTAINER.source}:{3,}[ \t]*(.*)$`);
// Attributes in braces may run over a few lines.
const ATTRIBUTE_LINES = 5;
// In a fenced div's attributes: `#refs`, or the id given as a key.
const FENCED_ID = new RegExp(String.raw`(?:^|[\s{])(?:#${REFS_ID}|id\s*=\s*["']?${REFS_ID}["']?)(?=[\s}]|$)`, 'i');
// An HTML div's opening tag, and each id attribute in it.
const DIV_TAG = /<div(?=[\s/>])[^>]*>/gi;
const HTML_ID = /(?:^|[\s"'/])id\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

/** Whether a fenced div's attributes (`{…}`, or one bare word naming a class) make it a reference-list container. */
function fencedContainer(attributes: string): boolean {
  if (!attributes.startsWith('{')) return attributes.split(/[\s:]/, 1)[0] === REFS_CLASS;
  const braces = attributes.includes('}') ? attributes.slice(0, attributes.indexOf('}') + 1) : attributes;
  return FENCED_ID.test(braces) || braces.includes(REFS_CLASS);
}

/** Whether an HTML div's opening tag makes it a reference-list container. */
function htmlContainer(tag: string): boolean {
  if (tag.includes(REFS_CLASS)) return true;
  return [...tag.matchAll(HTML_ID)].some((m) => decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim() === REFS_ID);
}

/** Every div in `md`, outside code, that Pandoc would fill or set as the reference list, in order. */
export function findRefsContainers(md: string): RefsContainer[] {
  const code = codeRanges(md);
  const lines = mdLines(md);
  const out: RefsContainer[] = [];
  lines.forEach((line, i) => {
    const fence = FENCE.exec(line.text);
    if (!fence || inSorted(code, line.start)) return;
    const first = fence[1]!.trim();
    const attributes = first.startsWith('{') && !first.includes('}')
      ? [first, ...lines.slice(i + 1, i + ATTRIBUTE_LINES).map((l) => l.text)].join('\n')
      : first;
    if (fencedContainer(attributes)) out.push({ line: i + 1, start: line.start });
  });
  // The lines are walked once for all the tags, which come in order.
  let line = 0;
  for (const tag of md.matchAll(DIV_TAG)) {
    if (inSorted(code, tag.index) || !htmlContainer(tag[0])) continue;
    while (line + 1 < lines.length && lines[line + 1]!.start <= tag.index) line += 1;
    out.push({ line: line + 1, start: tag.index });
  }
  return out.sort((a, b) => a.start - b.start);
}
