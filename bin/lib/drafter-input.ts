// bin/lib/drafter-input.ts — the section drafter's contract.
//
// In: a DrafterInput, built in code from the outline entry, the section's
// PLAN.md and the works LIBRARY.json holds for the sources it assigns. The
// prompt is rendered from that one object (renderDrafterPrompt), after it is
// checked (assertDrafterInput): no field beyond the schema's, and no source
// the section was not assigned (PRD §7.6), so what is checked is what is sent.
//
// Out: JSON to SectionDraftSchema: the draft, and the claims the plan asks for
// that no source supports ("gaps"), which stay out of the draft and are shown
// to the author. draftProblems gives every reason a draft cannot be saved: it
// is empty, cites a key outside the section's sources, cites none of them
// when it has some, writes a citation as text, backs a claim with a web link
// (nothing checks a link, and the export would carry it as a live
// hyperlink: any address Pandoc reads as a link's, however it is spelled, or
// one printed as text), holds a metadata block or a container for the reference list,
// or names the tool or echoes the prompt's data marker, which the export
// would refuse as a trace. write.ts
// sends a failing draft back once, then refuses.

import { uncreditedQuotes } from './quote-extractor.js';
import { z } from 'zod/v4';
import {
  citedKeys,
  codeRanges,
  findCitations,
  findFailedFences,
  findRawCitations,
  bareEscape,
  escapeAdvice,
  type RawCitation,
  findUnparseableCitations,
  lineAt,
  linkDestinations,
  NOT_A_NOTE_REFERENCE,
  NOT_A_REFERENCE_LIST,
} from './citation-grammar.js';
import { findMetadataBlocks } from './metadata-block.js';
import { findRefsContainers } from './refs-container.js';
import { interpolate, loadPrompt } from './prompt-loader.js';
import { renderSourceContext, SourceContextEntrySchema } from './source-context.js';
import { pensmithMark } from './pensmith-marks.js';
import { promptText } from './untrusted-fence.js';
import { printableLine } from './verify/verdict-rows.js';

/** Everything the drafter prompt is rendered from, and nothing else. */
export const DrafterInputSchema = z.object({
  section: z.object({
    number: z.number().int().min(1),
    slug: z.string().regex(/^[a-z0-9-]+$/),
    title: z.string().min(1),
    purpose: z.string(),
    depends_on: z.array(z.string()),
    word_target: z.number().int().positive().nullable(),
  }).strict(),
  paper: z.object({ title: z.string(), thesis: z.string() }).strict(),
  /** PLAN.md's body (the brief, the voice line, the claims), without its frontmatter. */
  brief: z.string().min(1),
  voice: z.string().min(1),
  /** The works the section's PLAN.md assigns that LIBRARY.json holds. */
  sources: z.array(SourceContextEntrySchema),
}).strict();
export type DrafterInput = z.infer<typeof DrafterInputSchema>;

/**
 * Check a drafter input. Throws on a field the schema does not have, a
 * missing or mistyped field, or a source that is not one of
 * `assignedSources` (or is listed twice).
 */
export function assertDrafterInput(input: unknown, assignedSources: readonly string[]): asserts input is DrafterInput {
  const parsed = DrafterInputSchema.parse(input);
  const assigned = new Set(assignedSources);
  const seen = new Set<string>();
  for (const s of parsed.sources) {
    if (!assigned.has(s.citekey)) throw new Error(`drafter input: source ${s.citekey} is not one the section's PLAN.md assigns`);
    if (seen.has(s.citekey)) throw new Error(`drafter input: source ${s.citekey} is listed twice`);
    seen.add(s.citekey);
  }
}

/** How much of PLAN.md's body the drafter is shown. */
const BRIEF_CHARS = 12_000;

/** The drafter's system prompt, from `input` alone, once it is checked. */
export function renderDrafterPrompt(input: unknown, assignedSources: readonly string[]): string {
  assertDrafterInput(input, assignedSources);
  return interpolate(loadPrompt('section-drafter'), {
    section: promptText(JSON.stringify(input.section)),
    paper: promptText(JSON.stringify(input.paper)),
    brief: promptText(input.brief.slice(0, BRIEF_CHARS)),
    voice: promptText(input.voice),
    sources: renderSourceContext(input.sources),
  });
}

/** What the drafter returns. */
export const SectionDraftSchema = z.object({
  draft: z.string(),
  gaps: z.array(z.object({ claim: z.string(), reason: z.string() }).strict()),
}).strict();
export type SectionDraft = z.infer<typeof SectionDraftSchema>;

/** How a problem quotes the text it is about. */
const QUOTED = 80;

// A web address printed as text: one with a scheme, one starting www. (or
// www2.), or a domain followed by a path (`example.org/report.pdf`), a port
// and a path (`example.org:8080/report`) or a query (`example.org?id=5`). A
// domain alone is not matched, so an e-mail address or a name like `Node.js`
// is not taken for a link, and a domain with a path must also pass
// webLikeDomain.
const URL_CHARS = '[^\\s<>()[\\]{}"\'`]';
const WEB_LINK = new RegExp(
  `\\b(?:(?:https?|ftp)://${URL_CHARS}+` +
    `|www\\d*\\.[a-z0-9-]+(?:\\.[a-z0-9-]+)+(?:/${URL_CHARS}*)?` +
    `|(?<![@./\\w-])(?:[a-z0-9-]+\\.)+[a-z]{2,24}(?:(?::\\d{1,5})?/${URL_CHARS}*|\\?[\\w.%-]{1,40}=${URL_CHARS}*))`,
  'gi',
);

// Endings of file and framework names (`main.py`, `Node.js`, `lib.rs`,
// `README.md`). Several are also country domains (`gazeta.pl`, `docs.rs`,
// `notion.so`, `bun.sh`), so such an ending makes a two-label name before a
// slash a file name only when it reads as one (webLikeDomain).
const CODE_ENDINGS = new Set([
  'cc', 'cjs', 'cpp', 'cs', 'css', 'csv', 'go', 'hpp', 'hs', 'ipynb', 'java', 'jl', 'js', 'json', 'jsx', 'kt', 'lua',
  'md', 'ml', 'mjs', 'php', 'pl', 'py', 'rb', 'rs', 'sh', 'so', 'sql', 'swift', 'tex', 'toml', 'ts', 'tsx', 'txt',
  'xml', 'yaml', 'yml',
]);

/** A file name with a file or framework ending (`utils.py`, `main.rs`). */
const isCodeFileName = (name: string): boolean => {
  const m = /^[\w-]+\.([a-z0-9]+)$/i.exec(name);
  return m !== null && CODE_ENDINGS.has(m[1]!.toLowerCase());
};

// The generic endings, which a web address carries far more often than a name
// does. Spelled `NET`, all in capitals, the ending is a framework's
// (`Microsoft.NET`, `Infer.NET`): the frameworks are written that way and a
// web address almost never is.
const GENERIC_WEB_ENDINGS = new Set(['com', 'org', 'net', 'edu', 'gov', 'int', 'mil', 'info', 'biz']);
const isGenericWebEnding = (ending: string): boolean =>
  ending !== 'NET' && GENERIC_WEB_ENDINGS.has(ending.toLowerCase());

/**
 * Whether `link`, a domain and path with no scheme, reads as a web address
 * rather than a dotted name before a slash. A name written all in capitals
 * (`ASP.NET/MVC`, `VB.NET/WinForms`) is a framework's, and so are two
 * capitalised names on either side of one slash (`Socket.IO/Redis`,
 * `Microsoft.NET/Mono`, `Phys.Rev/Lett`): the name has two labels and starts
 * with a capital, its ending has one, and one capitalised name follows the
 * slash. A generic web ending is never such a name's, however it is spelled
 * (`Example.Com/Report`, `Example.COM/About`), and neither is a name with
 * more labels or a longer path (`GitHub.Io/Owner/Repo`). No other ending is
 * told apart from a name's, so `Europa.Eu/Report` still reads as two names,
 * and `Example.NET/About` as a framework's. Any other name is
 * a domain, whatever the case of its ending (`Example.COM/about`), unless
 * that ending is a file or framework ending too and the name has only two
 * labels. Such a name is a file name when it reads as one: its first label
 * has a capital (`Node.js/Deno`, `README.md/…`), or the slash leads to
 * another file name (`main.py/utils.py`, `lib.rs/main.rs`). Otherwise it is
 * a web address (`gazeta.pl/raport`, `docs.rs/serde`), since a link the
 * verifier never checks must not pass for a file name.
 */
function webLikeDomain(link: string): boolean {
  const cut = /[/?:]/.exec(link)!.index;
  const host = link.slice(0, cut);
  if (!/[a-z]/.test(host)) return false;
  const labels = host.split('.');
  if (labels.length >= 3) return true;
  // WEB_LINK gives a domain at least two labels, so these are both of them.
  const [first, last] = labels as [string, string];
  // A port or a query after a dotted name is an address's, unless the name is
  // a framework's or a file's, written with a capital (`Node.js:3000/api`).
  if (link[cut] !== '/') return !CODE_ENDINGS.has(last.toLowerCase()) || !/[A-Z]/.test(first);
  const path = link.slice(cut + 1);
  const next = path.split('/')[0]!;
  const twoNames = next === path && !isGenericWebEnding(last) && /^[A-Z]/.test(first) && /[A-Z]/.test(last) && /^[A-Z]/.test(next);
  if (twoNames) return false;
  if (!CODE_ENDINGS.has(last.toLowerCase())) return true;
  if (/[A-Z]/.test(first)) return false;
  return !isCodeFileName(next);
}

interface WebLink {
  start: number;
  end: number;
  url: string;
  /** Where the line of a reference definition starts, when its words hold no address: the text of a line that only reads as one. */
  definition?: number;
}

// A first word that reads as an address: a scheme, a path or a dotted name.
const ADDRESS_LIKE = /^[a-z][a-z0-9+.-]*:|[/.]/i;

/**
 * The web links in `md` outside code, each with its span: what a reader
 * would follow to a page no verifier has checked. Two kinds, both read as the
 * export would print them:
 *
 * - an address Pandoc reads as a link's or an image's, however it is typed
 *   (linkDestinations): the target of a link or an image, an autolink, a
 *   reference definition, a tag's `href` or `src`, with character references
 *   and escapes decoded, so `https&#58;//host`, `//host`, `host.example`,
 *   `mailto:` and a relative path are each one. A same-document anchor
 *   (`#methods`) leads to no page, and an empty address is none;
 * - an address printed as text (WEB_LINK) that no link's address holds.
 *   Trailing sentence punctuation is not part of it.
 *
 * `url` is what a problem quotes: the address as it is read, on one line and
 * with no control or format character, which decoding may have made.
 */
function webLinks(md: string): WebLink[] {
  const code = codeRanges(md);
  const out: WebLink[] = [];
  for (const d of linkDestinations(md)) {
    if (d.url.startsWith('#')) continue;
    const url = printableLine(d.url);
    // The address of a reference definition (`[label]: address`) that is no address: the words of a line that only reads as one.
    const words = d.definition !== undefined && !ADDRESS_LIKE.test(url.split(' ')[0]!) ? { definition: d.definition } : {};
    out.push({ start: d.start, end: d.end, url, ...words });
  }
  for (const m of md.matchAll(WEB_LINK)) {
    const url = m[0].replace(/[.,;:!?*_~]+$/, '');
    if (!/^(?:https?|ftp):\/\/|^www\d*\./i.test(url) && !webLikeDomain(url)) continue;
    const start = m.index;
    const end = start + url.length;
    if (code.some(([a, b]) => start < b && end > a)) continue;
    // One address, one problem: a link's own address is the printed text. An
    // anchor is no address Pandoc prints, so what is printed in one is its own.
    if (out.some((d) => start < d.end && end > d.start)) continue;
    out.push({ start, end, url });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Where the definition whose line starts at `from` is, and its words: `line 3, "[Note]: This is a note"`. */
function definitionLine(md: string, from: number): string {
  const to = md.indexOf('\n', from);
  const text = md.slice(from, to === -1 ? md.length : to).trim();
  return `line ${lineAt(md, from)}, "${text.slice(0, QUOTED)}"`;
}

/** How to write `row`, which the verifier reads as a citation typed as text, when it is none. */
function notACitation(row: RawCitation): string {
  if (row.inFormula) return '; if it is not a citation, take it out of the formula and put it in backticks';
  const way = escapeAdvice(row) ?? (row.bare ? bareEscape(row) : null);
  return way === null ? '' : `; if it is not a citation, ${way}`;
}

/** Every reason `d` cannot be saved as the section's draft; empty when it can. */
export function draftProblems(d: SectionDraft, sourceKeys: readonly string[], style?: string): string[] {
  if (d.draft.trim().length === 0) return ['the draft is empty'];
  const problems: string[] = [];
  const cites = findCitations(d.draft);
  const allowed = new Set(sourceKeys);
  const cited = citedKeys(cites);
  const outside = cited.filter((k) => !allowed.has(k));
  if (outside.length > 0) {
    problems.push(
      `it cites ${outside.join(', ')}, which ${outside.length === 1 ? 'is' : 'are'} not among this section's sources ` +
        `(${sourceKeys.length > 0 ? sourceKeys.join(', ') : 'it has none'}); cite only those, ` +
        'or leave the claim out of the draft and list it in gaps',
    );
  }
  // verify fails a draft that cites none of the sources its plan assigns,
  // since none of its claims could be checked; the drafter fixes that here.
  if (sourceKeys.length > 0 && !cited.some((k) => allowed.has(k))) {
    problems.push(
      `it cites none of this section's sources (${sourceKeys.join(', ')}), so none of its claims can be checked; ` +
        'cite each source as [@citekey] where it supports a claim',
    );
  }
  const raw = findRawCitations(d.draft, cites, { ...(style === undefined ? {} : { style }) });
  for (const r of raw) {
    problems.push(r.note
      ? `it types a reference list entry in a note, "${r.raw.slice(0, QUOTED)}"; cite the work as [@citekey] (a note may hold [@citekey, p. 45]); ${NOT_A_NOTE_REFERENCE}`
      : r.kind === 'reference'
      ? `it types a reference list, "${r.raw.slice(0, QUOTED)}"; leave it out (the reference list is written from the sources) and cite each source as [@citekey] where it supports a claim; ${NOT_A_REFERENCE_LIST}`
      : `it writes a citation as text, "${r.raw.slice(0, QUOTED)}"; cite a source as [@citekey], or leave the claim out and list it in gaps${notACitation(r)}`);
  }
  // A link to a DOI, arXiv or PubMed page is reported once, as the citation written as text above.
  for (const l of webLinks(d.draft)) {
    if (raw.some((r) => l.start < r.end && l.end > r.start)) continue;
    problems.push(l.definition !== undefined
      ? `${definitionLine(d.draft, l.definition)} reads as a link definition, which the export drops from the text; ` +
        'reword it, or write a backslash before its opening bracket so that it stays text'
      : `it links to a web page as a source, "${l.url.slice(0, QUOTED)}"; nothing checks a link, so cite a source from the list ` +
        'as [@citekey] where it supports the claim, or leave the claim out and list it in gaps');
  }
  for (const u of findUnparseableCitations(d.draft, cites)) {
    problems.push(u.inner === undefined
      ? `"${u.raw.slice(0, QUOTED)}" is not a citation that can be read; write [@citekey] with a key from the list`
      : `"${u.raw.slice(0, QUOTED)}" holds a second key, @${u.inner}, inside one citation; cite several sources at once as [@a; @b], with a semicolon between them`);
  }
  // A quotation beside a citation that is not its source by any rule: verify blocks it.
  for (const q of uncreditedQuotes(d.draft, cites)) {
    problems.push(`it quotes "${q.text.slice(0, QUOTED)}": ${q.reason}`);
  }
  // The marks the export refuses whoever wrote them (pensmith-marks.ts): the
  // tool's name, the marker round the source data, a path in the paper folder.
  const mark = pensmithMark(d.draft);
  if (mark) {
    problems.push(`it carries a trace of how it was drafted (${mark.what}: "${mark.match}"); leave it out: the paper must carry no such trace`);
  }
  for (const b of findMetadataBlocks(d.draft)) {
    problems.push(`line ${b.line} opens a YAML metadata block (--- … ---), which the export would read as document metadata; leave it out, and use --- only as a rule with blank lines around it`);
  }
  for (const f of findFailedFences(d.draft)) {
    const what = f.mayOpen
      ? 'may not be a code fence Pandoc reads, so the lines under it may be no code block'
      : 'is not a code fence Pandoc reads, so the lines under it are no code block';
    problems.push(`line ${f.line}'s ${f.typed.slice(0, QUOTED)} ${what}; write ${f.write} there, with nothing after it`);
  }
  for (const c of findRefsContainers(d.draft)) {
    problems.push(`line ${c.line} opens a div with the id refs (or the class csl-bib-body), which the export would fill with the reference list; leave it out, and write no reference list: one is added from the sources cited`);
  }
  return problems;
}
