// bin/lib/revise.ts — the one revise path, shared by the plugin and the CLI.
//
// `pensmith revise` and `pensmith plan <n> --revise` both call runRevise, so
// the two tiers cannot diverge. The flow:
//
//   1. Read sections/<N>/VERIFICATION.md (with the parser compile uses) for the
//      FIRST failing citation (FABRICATED / MIS-CITED / NOT_FOUND / RETRACTED),
//      in order of appearance. Other blocking verdicts are named, not repaired.
//   2. Load the PLAN.md frontmatter: assigned_sources and the section's voice
//      hint, which go into the prompt with the works LIBRARY.json holds for
//      those sources (title, authors, year, venue, abstract), as fenced data.
//   3. Ask the model (the hash-pinned revise-swap prompt) for a swap or a
//      remove, as structured JSON. The proposal is an agent action, as a plan
//      and a draft are (actions/roles.ts, `revise-swap`): `next --json` hands
//      it to the worker inside Claude Code, and a terminal runs it here; both
//      are taken in by `submit`, which checks it with the functions below and
//      keeps it for the user's approval. The answer is parsed with a strict
//      zod schema and rejected unless the action is swap or remove and any
//      replacement key is in assigned_sources, so no new citekey ever enters
//      DRAFT.md.
//   4. Approval gate (default-on, PRD §19): show the change, with the
//      replacement's abstract, and ask. Skipped under --yolo. Without a
//      terminal the checked proposal is kept (.paper/gates/revise-<N>.json,
//      bound to the DRAFT.md and VERIFICATION.md it was made from) and
//      returned as pending; `pensmith gate answer <ref> approve` applies
//      exactly that change, with no new model call.
//   5. On accept: `swap` replaces the flagged key in the citations of the one
//      sentence the model was shown (prefix and locator kept); the key's other
//      citations stay, for verify to flag again and revise to judge one by
//      one. A misquotation is never swapped: the words are not in the cited
//      work, and citing another work for them would leave them unchecked
//      wherever that work has no text to read. Nor is any sentence that
//      quotes the flagged key, whatever Pass 3 said of the quotation: the
//      words were quoted from that work, not from the replacement, and a
//      fabricated work's quotation has no Pass-3 failure to stop it.
//      `remove` is mechanical too (no
//      model rewrite). For a misquotation (a Pass-3 NOT_FOUND row) it deletes
//      the quotation, with the sentence or block quote that holds it, and
//      leaves the work's other citations alone; a quotation that also cites a
//      work Pass 3 found it in stays, cited to that work. For a failed
//      citation it deletes the key from its clusters, or the whole bracketed
//      citation when it is the only key, and every quotation attributed to
//      that key alone: removing only the key would leave the quotation in
//      quote marks with nothing to check it against. A patch that changes
//      nothing is not applied. The gate shows the real before and after of
//      every passage the change touches, taken from the draft, never the
//      model's own excerpt. DRAFT.md is written through atomicWriteFile,
//      and PLAN.md's verified_against_draft_hash is reset to null under a
//      lock, so verify must run again.
//   6. --yolo applies the proposal unasked, a kept one the user has not
//      answered too. It also asks again up to 2 more times when a proposal
//      cannot be used; when every one is invalid the verb (not `submit`)
//      writes a RETRY_EXHAUSTED note to VERIFICATION.md.
//
// --research merges the query's findings into the library (.paper/LIBRARY.json,
// which writes CITATIONS.bib; each records the section as its provenance),
// appends them to the project-level .paper/RESEARCH.md, and appends a provenance row
// to sections/<N>/RESEARCH-LOG.md (query, adapter, hit count, citekeys added,
// ISO timestamp). RESEARCH-LOG.md is the only section-level file --research
// creates; no other section's files are touched.
//
// Every write goes through atomicWriteFile, never raw fs.

import { z } from 'zod/v4';
import { existsSync } from 'node:fs';
import { atomicWriteFile, readFileGuardedSync, refuseFolderAt } from './atomic-write.js';
import { updateFrontmatter, parseFrontmatter } from './frontmatter.js';
import { withLock } from './lock.js';
import {
  citationsOf,
  clusterWithoutKey,
  findCitations,
  afterSourceDash,
  codeRanges,
  COLUMNS_RULE,
  GRID_TABLE_RULE,
  inSorted,
  lineAt,
  mdLines,
  mergeRanges,
  PIPE_TABLE_RULE,
  findQuotes,
  introductionSpan,
  NOTE_LABEL_PATTERN,
  noteBodies,
  removalBreaks,
  renameCitedKey,
  blockUnder,
  bracketsWithStops,
  ITEM_NUMBER,
  sentenceSpan,
  splitsBlock,
  afterItemMarker,
  DASHED_LINE,
  numbersAfterAbbreviation,
  opensListItem,
  stopClosingQuotation,
  tableSpans,
  type Citation,
  type NoteBody,
  type Quote,
} from './citation-grammar.js';
import { oneLine, parseVerdictRowDetails, REPAIRABLE_VERDICTS, type VerdictRow } from './verify/verdict-rows.js';
import { addToLibrary, loadLibrary, type Library } from './library.js';
import { renderSourceContext, sourceContext, type SourceContextEntry } from './source-context.js';
import { stripFenceMarkers } from './untrusted-fence.js';
import { sectionDraft, sectionPlan, sectionVerification, sectionVerificationRecord, sectionResearch, paperDir } from './paths.js';
import { keptSinceVerified, readVerificationRecord, sha256 } from './verify/verification-record.js';
import { assignedSourcesFrom } from './plan-status.js';
import type { SourceCandidate } from './schemas/source-candidate.js';
import { reconcileWithRegistry } from './sources/reconcile.js';
import { answerGate, canAskForApproval, closeGate, gateStillApplies, openGate, readGate, sayThenCloseAck, yoloSettles, type CapturedBy, type GateRecord } from './gates.js';
import { capturedByOf, recordApproval } from './approvals.js';
import { gateAppliesNow, reviseBinding } from './gate-binding.js';
import { keptInstead, lapsedReason, repairApplied } from './gate-unfinished.js';
import { InsideClaudeCodeError } from './generator.js';
import { insideClaudeCode } from './host.js';
import { isNoLlmMode } from './placeholder.js';
import { clearReviseOutcome, recordReviseOutcome, type HandForm, type LeftToAuthor } from './revise-outcome.js';

// --yolo retry cap: 2 retries → 3 total attempts, then RETRY_EXHAUSTED.
const YOLO_RETRY_CAP = 2;

/** How many proposals one repair may be asked for: --yolo asks again when one cannot be used. */
export const reviseAttempts = (yolo: boolean): number => (yolo ? YOLO_RETRY_CAP + 1 : 1);

/** The verifier verdicts that --revise repairs (the router routes on the same set). */
const FAILING_VERDICTS = REPAIRABLE_VERDICTS;
/** FAILING_VERDICTS as message text: `FABRICATED/MIS-CITED/...`. */
const FAILING_VERDICT_LIST = [...FAILING_VERDICTS].join('/');

/** The revise-swap answer (its JSON Schema is sent as the structured output format). */
export const ReviseSwapSchema = z.object({
  action: z.enum(['swap', 'remove']),
  flagged_citekey: z.string(),
  replacement_citekey: z.string().nullable(),
  rationale: z.string(),
  patch: z.object({
    before_excerpt: z.string(),
    after_excerpt: z.string(),
  }).strict(),
}).strict();
export type ReviseSwapProposal = z.infer<typeof ReviseSwapSchema>;

/** Variables handed to the LLM proposeSwap seam (mirror the prompt's {{vars}}). */
export interface ReviseSwapVars {
  flagged_citekey: string;
  verifier_reason: string;
  claim_context: string;
  /** The section's assigned works, rendered as fenced JSON (source-context.ts). */
  available_sources: string;
  voice_hint: string;
}

/** One passage a change touches, as DRAFT.md has it and as the change leaves it ('(deleted)' when it goes). */
export interface PassageChange {
  before: string;
  after: string;
}

/** What the approval gate is shown besides the proposal. */
export interface ReviseGateContext {
  /** The work a swap would cite instead, as LIBRARY.json holds it (absent when it holds no record of it). */
  replacement?: SourceContextEntry;
  /** Every passage the change touches, from the draft (absent only for a note built from a bare proposal). */
  changes?: PassageChange[];
  /** How many citations of the flagged key a swap leaves as they are. */
  unchanged?: number;
}

/** A research hit the --research adapter returns (loose superset of SourceCandidate). */
export interface ResearchHit {
  citekey: string;
  title: string;
  authors: string[];
  year?: number;
  doi?: string;
  source?: SourceCandidate['source'];
}

export interface ReviseOptions {
  /** Keep an accepted proposal for the user's answer, and ask nothing (a terminal's loop asks in its next step). */
  keepOnly?: boolean;
  paperRoot: string;
  n: number;
  slug: string;
  yolo: boolean;
  /** Section-scoped additional research query; refused unless `researchAdapter` is given. */
  research?: string;
  /**
   * Proposal seam: returns the raw strict-JSON text the revise-swap prompt
   * asks for, checked here as `submit` checks an answer. Tests inject it.
   * Without one the proposal is asked for as an agent action (askForRepair),
   * or is the placeholder under PENSMITH_NO_LLM.
   */
  proposeSwap?: (vars: ReviseSwapVars, paperRoot?: string) => Promise<string>;
  /**
   * Approval-gate seam (default-on, PRD §19). Default uses @clack/prompts in a
   * TTY (exit code 3 in a non-TTY without --yolo). Tests inject a boolean.
   */
  approve?: (proposal: ReviseSwapProposal, context: ReviseGateContext) => Promise<boolean>;
  /** The --research search. None is wired in production yet, so --research is refused without one. */
  researchAdapter?: (query: string) => Promise<ResearchHit[]>;
}

export interface ReviseResult {
  /** The action the LLM proposed for the accepted/last proposal. */
  action: 'swap' | 'remove' | null;
  /** True iff a patch was applied to DRAFT.md (and the hash reset). */
  accepted: boolean;
  flagged_citekey: string | null;
  replacement_citekey: string | null;
  /** True iff --yolo exhausted its retry budget. */
  retryExhausted: boolean;
  /** Why a proposal was rejected (membership guard / invalid shape), if any. */
  rejectedReason?: string;
  /** True iff a --research query was applied. */
  researchApplied: boolean;
  /** Human-readable summary for the CLI / workflow narration. */
  message: string;
  /** The change kept for the user's approval, when there was no terminal to ask in. */
  pending?: GateRecord;
  /** What the pending decision shows: the change and the replacement work. */
  pendingChange?: string;
  /** True when the user rejected the change at the approval gate. */
  rejected?: boolean;
  /**
   * True when no outcome of a repair is to be recorded: the answer was for a change proposed for an earlier
   * DRAFT.md or VERIFICATION.md, or the proposal was not taken in.
   */
  answerStale?: boolean;
  /** For a repair that was refused: the passage it leaves to the author (removalLeftToAuthor). */
  byHand?: LeftToAuthor | undefined;
  /** True when the message says that a reason the user typed to keep the source was not recorded. */
  reasonUnrecorded?: true;
}


// ---------------------------------------------------------------------------
// VERIFICATION.md parsing — first failing citation, in appearance order.
// ---------------------------------------------------------------------------

export interface FailingCitation {
  citekey: string;
  reason: string;
  /**
   * For a misquotation (a Pass-3 row): the start of the quotation, and the
   * other cited works Pass 3 found it in.
   */
  misquoted?: { start: string; foundIn: string[] };
}

/**
 * Find the FIRST failing citation in VERIFICATION.md (one at a time, in order
 * of appearance), read with the parser compile and done use, so every key
 * compile blocks on is found here too. Returns null when the
 * section has no FABRICATED / MIS-CITED / NOT_FOUND / RETRACTED citation.
 *
 * A key that holds a misquotation is repaired for the misquotation first.
 * Pass 3 checks every quotation whatever Pass 1 said, and the Pass-1 rows come
 * first, so a quoted work that is also RETRACTED or MIS-CITED would otherwise
 * be handled as a plain failed citation, and its misquotation swapped to
 * another work.
 */
export function firstFailingCitation(verificationMd: string): FailingCitation | null {
  return firstFailingFrom(parseVerdictRowDetails(verificationMd));
}

/** firstFailingCitation of VERIFICATION.md's rows, read once by the caller. */
function firstFailingFrom(rows: readonly VerdictRow[]): FailingCitation | null {
  const first = rows.find((r) => FAILING_VERDICTS.has(r.verdict));
  if (!first) return null;
  const row = rows.find((r) => r.citekey === first.citekey && r.quote !== undefined && FAILING_VERDICTS.has(r.verdict)) ?? first;
  const failing: FailingCitation = { citekey: row.citekey, reason: `${row.verdict}: ${row.detail}` };
  if (row.quote !== undefined) {
    const foundIn = rows.filter((r) => r.verdict === 'OK' && r.quote === row.quote && r.citekey !== row.citekey).map((r) => r.citekey);
    failing.misquoted = { start: row.quote, foundIn };
  }
  return failing;
}

/**
 * The works this record itself fails (FABRICATED, MIS-CITED, RETRACTED), each
 * with its verdict. None is ever a replacement: a swap to one would be flagged
 * at the next verify and could be swapped straight back.
 */
function failedWorks(rows: readonly VerdictRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const r of rows) {
    if (r.quote === undefined && FAILING_VERDICTS.has(r.verdict) && !out.has(r.citekey)) out.set(r.citekey, r.verdict);
  }
  return out;
}

/** Blocking rows revise cannot repair with a swap or a remove (raw citations, broken keys, offline). */
function unrepairableRows(rows: readonly VerdictRow[]): VerdictRow[] {
  return rows.filter((r) => r.blocking && !FAILING_VERDICTS.has(r.verdict));
}

// ---------------------------------------------------------------------------
// Claim-context extraction — the sentence that cites the flagged key.
// ---------------------------------------------------------------------------

/**
 * The sentence the model is shown, as a span of `draftMd`: for a misquotation
 * the one with that quotation in it, otherwise the first that cites the key.
 * A swap changes the citations in this sentence and nowhere else.
 */
function shownSentence(draftMd: string, failing: FailingCitation, cites: readonly Citation[]): [number, number] | null {
  const q = failing.misquoted && quotationsOf(findQuotes(draftMd, cites), failing.citekey, failing.misquoted.start)[0];
  if (q?.citation) return sentenceSpan(draftMd, Math.min(q.start, q.citation.start), Math.max(q.end, q.citation.end), cites);
  const c = citationsOf(draftMd, failing.citekey, cites)[0];
  return c ? sentenceSpan(draftMd, c.start, c.end, cites) : null;
}

/**
 * A verifier reason as the revise model is shown it: the advice in it is the
 * author's (commands to run), and a model echoes what its prompt says, while
 * the export refuses any text that names the tool. The commands go, and the
 * name becomes "the verifier".
 */
function forTheModel(reason: string): string {
  return reason
    .replace(/\s*\([^()]*`pensmith [^`]*`[^()]*\)/gi, '')
    .replace(/`pensmith [^`]*`/gi, 'the command given to the author')
    .replace(/\bpensmith\b/gi, 'the verifier');
}

function claimContext(draftMd: string, failing: FailingCitation, cites: readonly Citation[]): string {
  const span = shownSentence(draftMd, failing, cites);
  return span ? draftMd.slice(span[0], span[1]).trim() : '(citation not found in DRAFT.md)';
}

/**
 * Whether a citation lies in `span`. A swap renames the flagged key's
 * citations in the sentence the model is shown, and no others.
 */
const inside = (span: readonly [number, number]) => (c: { start: number; end: number }): boolean =>
  c.start >= span[0] && c.end <= span[1];

/** How much of a quotation a refusal shows: what a Pass-3 row shows of one. */
const QUOTE_SHOWN = 40;

/**
 * The quotation a swap would move to another work, or undefined: one
 * attributed to a citation the swap renames (a block quotation may stand
 * after the sentence that cites it), or one in the sentence shown that is
 * attributed to the key. Its Pass 3 verdict is not asked: a work that failed
 * Pass 1 has no text to fail the quotation against, and words found in a
 * retracted work are still not the replacement's.
 */
function quotationASwapWouldMove(draftMd: string, failing: FailingCitation, cites: readonly Citation[]): Quote | undefined {
  const span = shownSentence(draftMd, failing, cites);
  if (!span) return undefined;
  // Every quotation here is attributed to a citation of the key.
  // A quotation credited through a note has a second citation, in the note.
  return quotationsOf(findQuotes(draftMd, cites), failing.citekey, undefined)
    .find((q) => inside(span)(q.citation!) || (q.noteCitation !== undefined && inside(span)(q.noteCitation))
      || (q.start < span[1] && q.end > span[0]));
}

/**
 * Why no swap can repair `failing`, or undefined when one can: only a remove
 * is accepted for a misquotation, and for a sentence that quotes the flagged
 * key. Decided once per revise, from the verdict rows and the draft.
 */
function swapRefusal(draftMd: string, failing: FailingCitation, cites: readonly Citation[]): string | undefined {
  const flagged = failing.citekey;
  // The quoted words are not in the cited work. Citing another work for
  // them would have them checked only where that work's text can be read,
  // and pass unchecked where it cannot.
  if (failing.misquoted) {
    return `the quotation "${failing.misquoted.start}…" is not in ${flagged}, so it can only be removed, not swapped to another work (a misquotation is never re-attributed)`;
  }
  // The words were quoted from the flagged work. Under another key they
  // would read as that work's own, and go unchecked wherever it has no text.
  const moved = quotationASwapWouldMove(draftMd, failing, cites);
  if (moved) {
    return `the sentence quotes ${flagged} ("${oneLine(moved.text).slice(0, QUOTE_SHOWN).trimEnd()}…"), and a swap would attribute those words to another work, so the citation can only be removed with its quotation, not swapped (a quotation is never re-attributed)`;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Edits, and the passages they change as the gate shows them
// ---------------------------------------------------------------------------

/** Text `text` in place of [s, e) of the draft. */
interface Edit {
  s: number;
  e: number;
  text: string;
}

/** `md` with `edits` (in `md`'s offsets, none overlapping) applied. */
function applyEdits(md: string, edits: readonly Edit[]): string {
  let out = md;
  for (const ed of [...edits].sort((a, b) => b.s - a.s)) out = out.slice(0, ed.s) + ed.text + out.slice(ed.e);
  return out;
}

/** How a passage is shown at the gate: on one line, trimmed, '(deleted)' when nothing is left. */
function passage(text: string): string {
  const one = oneLine(text).trim();
  return one === '' ? '(deleted)' : one;
}

/** Each sentence of `md` that `edits` touch, as it is and as they leave it, with where it starts, in document order. */
function sentenceChanges(
  md: string,
  edits: readonly Edit[],
  cites: readonly Citation[],
  breaks: readonly number[] = removalBreaks(md),
): Array<PassageChange & { at: number }> {
  const spans: Array<{ s: number; e: number; edits: Edit[] }> = [];
  for (const ed of [...edits].sort((a, b) => a.s - b.s)) {
    const [s, e] = sentenceSpan(md, ed.s, ed.e, cites, breaks, [], true);
    const last = spans[spans.length - 1];
    if (last && s < last.e) {
      last.e = Math.max(last.e, e);
      last.edits.push(ed);
    } else {
      spans.push({ s: Math.min(s, ed.s), e: Math.max(e, ed.e), edits: [ed] });
    }
  }
  return spans.map(({ s, e, edits: inSpan }) => ({
    at: s,
    before: passage(md.slice(s, e)),
    after: passage(applyEdits(md.slice(s, e), inSpan.map((x) => ({ s: x.s - s, e: x.e - s, text: x.text })))),
  }));
}

// ---------------------------------------------------------------------------
// Taking quotations out
// ---------------------------------------------------------------------------

/**
 * The quotations attributed to a citation of `key`; with `start`, only those
 * whose text begins with it (the snippet a Pass-3 row shows).
 */
function quotationsOf(quotes: readonly Quote[], key: string, start: string | undefined): Quote[] {
  return quotes.filter((q) =>
    q.citation?.items.some((i) => i.key === key) && (start === undefined || q.text.startsWith(start)));
}

/** `md` without [s, e), leaving no space dangling and no empty paragraph behind. */
function cut(md: string, s: number, e: number): string {
  // A Windows line end is one end: neither half of it goes without the other.
  if (md[e - 1] === '\r' && md[e] === '\n') e -= 1;
  let before = md.slice(0, s);
  // Words left before it on the line keep the line's end; an item's marker takes the next line's.
  const own = before.slice(before.lastIndexOf('\n') + 1).trim();
  const ending = own === '' || (!/\s/.test(own) && opensItem(`${own} `)) ? '' : /\r?\n$/.exec(md.slice(Math.max(s, e - 2), e))?.[0] ?? '';
  let after = ending + md.slice(e);
  const ended = ending === '' && md[e - 1] === '\n';
  // Whole lines gone: the line after them keeps its indent, which may be what
  // holds it in a note, a list or a table.
  const lines = ended && /(^|\n)$/.test(before);
  const indent = /(?:^|\n)([ \t]*)$/.exec(before)?.[1];
  if (indent !== undefined || /^[ \t]*(\r?\n|$)/.test(after)) {
    before = before.replace(/[ \t]+$/, '');
    if (!lines) after = after.replace(/^[ \t]+/, '');
    // Words left on the line keep its indent, for the same reason.
    if (!lines && indent !== undefined && /^[^\r\n]/.test(after)) after = indent + /^[ \t]*/.exec(md.slice(s, e))![0] + after;
  } else if (/[ \t([]$/.test(before)) {
    after = after.replace(/^[ \t]+/, '');
    if (/^[)\]]/.test(after)) before = before.replace(/[ \t]+$/, '');
  }
  if ((before === '' || before.endsWith('\n')) && (after === '' || /^\r?\n/.test(after))) {
    // A line emptied between two of its paragraph leaves no blank one, which
    // would part them. Before a line of dashes it does: alone under a line of
    // words, that would make them a heading.
    if (!ended && /\S[ \t]*\r?\n$/.test(before) && /^\r?\n[ \t]*(?![-=]+[ \t]*\r?(?:\n|$))\S/.test(after)) return before.replace(/\r?\n$/, '') + after;
    // A paragraph emptied: one blank line between what is left around it. What
    // follows keeps its indent: it may be a note's or a list item's.
    const nl = /\r\n$/.test(before) || after.startsWith('\r') ? '\r\n' : '\n';
    before = before.replace(/(\r?\n[ \t]*)+$/, '');
    after = after.replace(/^([ \t]*\r?\n)+/, '');
    if (before === '') return after;
    return after === '' ? before + nl : before + nl + nl + after;
  }
  return before + after;
}

/** Where `md` is without the spaces and tabs before `at`. */
const spaceBefore = (md: string, at: number): number => md.slice(0, at).replace(/[ \t]+$/, '').length;

/** Where the definition of a footnote opens. */
const definitionStart = (md: string, note: NoteBody): number => md.lastIndexOf('[^', note.start - 1);

// What may stand between a quotation and a note's mark or citation set after
// it: space on one line or a wrapped one, punctuation and a page note.
const TRAILER_GAP = /(?:[ \t.,;:!?…]|\r?\n(?![ \t]*\r?\n)|\([^()\n]{0,40}\))*/y;
const TRAILER_MARK = new RegExp(NOTE_LABEL_PATTERN, 'y');
const NOTE_MARKS = new RegExp(NOTE_LABEL_PATTERN, 'g');
const CLOSING_STOP = /[ \t]*[.!?…]+/y;
// The quoted words end in a stop of their own, inside the closing mark.
const STOP_INSIDE = /[.!?…][*_~)\]"'”’»]+$/;
const OPENING_BRACKET = /^\s*\[/;
// Words that follow in the same item: on the line, or on one that opens none.
const ITEM_GOES_ON = /^[ \t]*(?:\r?\n(?![ \t]*(?:[-*+]|\d{1,9}[.)])[ \t])[ \t]*)?\S/;
// What follows ends the paragraph or opens a sentence.
const SENTENCE_FOLLOWS = /^(?:\s*$|[ \t]*\r?\n[ \t]*\r?\n|\s+[*_~]*["“‘'\p{Lu}\p{N}[@])/u;

/**
 * Where the sentence of the inline quotation `q` ends when note marks or
 * citations in brackets follow it: after the last of them, where a full stop
 * stands before one, after it or inside the closing mark, and a new sentence
 * follows. Null otherwise. The shared sentence reader runs on past a stop
 * inside the marks, and a span that reached a mark set after the full stop
 * took the next sentence with it.
 */
function endOfTrailer(md: string, q: Quote, cites: readonly Citation[], notes: readonly NoteBody[]): number | null {
  let stop = STOP_INSIDE.test(md.slice(q.start, q.end));
  let end = -1;
  for (let at = q.end; ;) {
    TRAILER_GAP.lastIndex = at;
    const gap = TRAILER_GAP.exec(md)![0];
    const next = at + gap.length;
    TRAILER_MARK.lastIndex = next;
    const mark = TRAILER_MARK.exec(md);
    const inline = notes.find((n) => n.label === null && n.at === next);
    const cite = cites.find((c) => c.start === next && !c.narrative);
    const past = mark ? next + mark[0].length : inline ? inline.end + 1 : cite?.end;
    if (past === undefined) break;
    stop ||= /[.!?…]/.test(gap.replace(/\([^()]*\)/g, ''));
    end = at = past;
  }
  if (end < 0) return null;
  CLOSING_STOP.lastIndex = end;
  const closing = CLOSING_STOP.exec(md);
  if (closing) {
    stop = true;
    end += closing[0].length;
  }
  return stop && (SENTENCE_FOLLOWS.test(md.slice(end, end + 80)) || blockUnder(md, end)) ? end : null;
}

// Words a source line may hold in lower case; every other word of one starts
// with a capital, unless it stands in a title set off by emphasis or marks.
const SOURCE_WORDS: ReadonlySet<string> = new Set([
  'a', 'al', 'an', 'and', 'as', 'at', 'bin', 'by', 'cf', 'ch', 'cited', 'da', 'de', 'del', 'den', 'der', 'di', 'du',
  'ed', 'eds', 'et', 'for', 'from', 'ibid', 'ibn', 'in', 'la', 'le', 'no', 'of', 'on', 'p', 'pp', 'quoted', 'see', 'the',
  'to', 'trans', 'translated', 'van', 'vol', 'von', 'y',
]);
const SET_OFF_TITLE = /\*[^*\n]+\*|_[^_\n]+_|“[^”\n]*”|"[^"\n]*"/g;

/**
 * The source line under the block quotation `q` that holds its citation `c`,
 * from its dash to the end of the citation's line, or null when `c` stands on
 * no such line or the line holds more than a source: a sentence of the
 * author's that only opens with a dash keeps its words.
 */
function sourceLineSpan(md: string, q: Quote, c: Citation, cites: readonly Citation[]): [number, number] | null {
  const from = q.end + (/^\s*/.exec(md.slice(q.end))?.[0].length ?? 0);
  const words = afterSourceDash(md, from);
  if (words === null || c.start < words || /\n[ \t\r]*\n/.test(md.slice(from, c.start))) return null;
  const newline = md.indexOf('\n', c.end);
  const to = newline === -1 ? md.length : newline;
  const own = [c, ...cites].filter((x) => x.start >= words && x.end <= to)
    .map((x): Edit => ({ s: x.start - words, e: x.end - words, text: ' ' }));
  const rest = applyEdits(md.slice(words, to), own.filter((x, i) => own.findIndex((y) => y.s === x.s) === i))
    .replace(NOTE_MARKS, ' ').replace(SET_OFF_TITLE, ' ');
  const named = (rest.match(/\p{L}[\p{L}\p{M}'’-]*/gu) ?? []).every((w) => /^\p{Lu}/u.test(w) || SOURCE_WORDS.has(w.toLowerCase()));
  return named ? [from, to] : null;
}

// An item of an example list, `(@)` or `(@label)`, which the sentence reader
// does not read as one.
const EXAMPLE_ITEM = /^[ \t]*\(@[\w-]*\)[ \t]+/;

/** Whether `line` opens a list item, whatever marks it: the same answer wherever the repair asks. */
const opensItem = (line: string): boolean => opensListItem(line) || EXAMPLE_ITEM.test(line);

// What may stand before the first word of a heading's or a list item's line:
// its one marker.
const ONLY_MARKER = /^[ \t]*(?:\S+[ \t]+)?$/;

/**
 * Whether the sentence from `start` to `end` is a heading or a list item from
 * its first word: ending in a comma, it is still not the introduction of the
 * block under it.
 */
function opensHeadingOrItem(md: string, start: number, end: number): boolean {
  const first = start + /^\s*/.exec(md.slice(start, end))![0].length;
  const line = md.lastIndexOf('\n', first - 1) + 1;
  const text = md.slice(line, end);
  return (/^[ \t]*#{1,6}[ \t]/.test(text) || opensItem(text)) && ONLY_MARKER.test(md.slice(line, first));
}

// A comma line that only links what is before it to what follows: it names no
// one and introduces nothing, so it stays when the block under it goes.
const LINKING_WORDS = new RegExp(
  '^(?:' +
    'accordingly|after all|again|also|and|as a result|but|by contrast|consequently|conversely|even so|finally|first|' +
    'for example|for instance|furthermore|hence|here|however|in contrast|in fact|in other words|in particular|in short|' +
    'in sum|indeed|instead|likewise|meanwhile|moreover|nevertheless|next|nonetheless|now|on the other hand|second|' +
    'similarly|so|still|that is|then|therefore|third|thus|to be sure|yet' +
    ')\\s*,$',
  'i',
);

// A closing mark or one of emphasis, which may stand after a sentence's stop.
const CLOSING = String.raw`[)\]*_~"'”’»]`;
// An item's number (ITEM_NUMBER) or an example list's `@`, with its brackets.
const ITEM_LABEL = new RegExp(String.raw`(?<!\S)(?:\((?:${ITEM_NUMBER}|@[\w-]*)\)|(?:${ITEM_NUMBER})\))(?=\s)`, 'gi');
// A stop, with what may stand between it and the next item's number.
const STOP_BEFORE_ITEM = new RegExp(String.raw`[.!?…]${CLOSING}*(?:\[\^[^\]\s]+\])*(?:[ \t]*\[[^\]\n]*\])?\s+$`);
const STOPPED_SHORT = /(?<!\p{L})(?:al|cf|ch|e\.g|eqs?|figs?|i\.e|sec|vs)\.\s+$/iu;

/** Whether the number at `at` numbers what an abbreviation before it names, and so is no item's label. */
function numbersAbbreviation(md: string, at: number): boolean {
  const close = md.indexOf(')', at);
  return close >= 0 && numbersAfterAbbreviation(md.slice(Math.max(0, at - 60), at), md.slice(close + 1, close + 40));
}

const ROMAN = [
  '', 'i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x',
  'xi', 'xii', 'xiii', 'xiv', 'xv', 'xvi', 'xvii', 'xviii', 'xix', 'xx',
];

/** Whether the item labelled `b` is the one after the item labelled `a` in one list: `(2)` after `(1)`, `c)` after `b)`, any `(@)` after another. */
function follows(a: string, b: string): boolean {
  if (a.startsWith('(@') || b.startsWith('(@')) return a.startsWith('(@') && b.startsWith('(@');
  if (a.startsWith('(') !== b.startsWith('(')) return false;
  const [m, n] = [a, b].map((label) => label.replace(/[()]/g, '').toLowerCase()) as [string, string];
  if (/^\d/.test(m)) return Number(n) === Number(m) + 1;
  return (m.length === 1 && n.length === 1 && n.charCodeAt(0) === m.charCodeAt(0) + 1) || ROMAN.indexOf(n) === ROMAN.indexOf(m) + 1;
}

interface ItemLabel {
  at: number;
  text: string;
  /** It opens a sentence: what stands before it ends one, and it is a list's first number or what follows can start one. */
  opens: boolean;
  /** It stands after a colon, and so opens the list that the colon introduces. */
  introduced: boolean;
}

/** What may number a list's items in `md`, in order. Text in `quotes` numbers none, and one number alone in a draft is no list. */
function itemLabels(md: string, quotes: readonly Quote[], notes: readonly NoteBody[]): ItemLabel[] {
  const inlineNotes = notes.filter((n) => n.label === null);
  const stopped = (before: string): boolean => STOP_BEFORE_ITEM.test(before) && !STOPPED_SHORT.test(before);
  const labels = [...md.matchAll(ITEM_LABEL)]
    .filter(({ index: at }) => !numbersAbbreviation(md, at) && !quotes.some((x) => at > x.start && at < x.end))
    .map((m) => {
      const before = md.slice(Math.max(0, m.index - 60), m.index);
      return {
        at: m.index, text: m[0],
        // A stop may have an inline note between it and the number.
        opens: (stopped(before) || inlineNotes.some((n) => n.end < m.index && md.slice(n.end + 1, m.index).trim() === '' && stopped(`${md.slice(Math.max(0, n.at - 60), n.at)} `)))
          && (/^\(?[1ai]\)$/i.test(m[0]) || !/^\s*[*_~]*\p{Ll}/u.test(md.slice(m.index + m[0].length, m.index + m[0].length + 80))),
        introduced: /:[*_]*\s+$/.test(before),
      };
    });
  return labels.length >= 2 ? labels : [];
}

/**
 * What goes of `span`, the sentence that holds the inline quotation `q` and its
 * citation `c`. A list inside one sentence goes with it, as one sentence. Where
 * the items of a list are sentences, the sentence reader can run over their
 * numbers: `span` is cut at each number that follows a stop, so that the other
 * items stay, but for a list that the sentence itself goes on to introduce. The
 * number goes with the sentence, unless more sentences of its item stand before
 * the next one, and the words before a colon that introduce the list stay where
 * one of its items does. `numbers` are the draft's itemLabels, `going` the
 * quotations that go, and `limit` is where the text that may hold the list ends.
 */
function sentenceInList(
  md: string,
  [s, e]: readonly [number, number],
  q: Quote,
  c: Citation,
  numbers: readonly ItemLabel[],
  going: readonly Quote[],
  limit: number,
): [number, number] {
  const first = s + /^\s*/.exec(md.slice(s, e))![0].length;
  const labels = numbers.filter(({ at }) => at >= s && at < limit);
  const isItem = ({ at, opens }: ItemLabel): boolean => opens || at === first;
  const from = Math.min(q.start, c.start);
  const to = Math.max(q.end, c.end);
  let next: ItemLabel | undefined;
  let within: ItemLabel | undefined;
  for (const label of labels) {
    if (label.at < to) continue;
    if (label.introduced || (within && isItem(label) && follows(within.text, label.text))) within = label;
    else if (isItem(label)) { next = label; break; }
  }
  const end = next && next.at < e ? s + md.slice(s, next.at).trimEnd().length : e;
  const loses = (start: number, stop: number): boolean => going.some((x) => x !== q && x.start >= start && x.start < stop);
  const before = labels.filter(({ at }) => at <= from);
  let own = before.filter(isItem).at(-1);
  const opener = before.filter((label) => label.introduced && label.at > (own?.at ?? -1)).at(-1);
  if (opener) {
    const list = [opener];
    for (const label of labels) if (label.at >= to && isItem(label) && follows(list.at(-1)!.text, label.text)) list.push(label);
    if (list[1] === next && list.some((item, i) => i > 0 && !loses(item.at, list[i + 1]?.at ?? limit))) own = opener;
  }
  if (!own) return [s, end];
  const more = next && follows(own.text, next.text) && md.slice(end, next.at).trim() !== '';
  return [more ? own.at + /^\S+\s*/.exec(md.slice(own.at, end))![0].length : own.at, end];
}

/** `deletion` widened to the number of an item it would leave empty: nothing stands between that number and the next item's. */
function withItemNumber(md: string, [s, e]: readonly [number, number], numbers: readonly ItemLabel[]): [number, number] {
  const own = numbers.filter(({ at }) => at < s).at(-1);
  const next = numbers.find(({ at }) => at >= e);
  if (!own || !next || !follows(own.text, next.text)) return [s, e];
  const bare = md.slice(own.at + own.text.length, s) + md.slice(e, next.at);
  return [bare.trim() === '' ? own.at : s, e];
}

/**
 * Whether a quotation stands in an HTML table of `md`, or between the rules of
 * a table drawn with dashes. A table of several lines a row (a multiline one)
 * has rows apart by blank lines, which the reader of table spans stops short
 * of: the dashed line above the quotation is one that opens rows, and the next
 * one below closes them. A table whose heading stands above its only rule (a
 * simple one) ends at the first blank line instead. `code` is where the draft's
 * code stands: a table's tag typed there opens and closes none.
 */
function uncuttableTables(md: string, code: ReadonlyArray<readonly [number, number]>): (q: Quote) => boolean {
  const html: Array<[number, number]> = [];
  let opened = -1;
  for (const m of md.matchAll(/<table[\s>]|<\/table>/gi)) {
    if (inSorted(code, m.index)) continue;
    if (m[0][1] !== '/') { if (opened < 0) opened = m.index; }
    else if (opened >= 0) { html.push([opened, m.index + m[0].length]); opened = -1; }
  }
  const lines = mdLines(md);
  const blank = (i: number): boolean => (lines[i]?.text ?? '').trim() === '';
  const dashed = (i: number): boolean => DASHED_LINE.test((lines[i]?.text ?? '').trimEnd());
  return (q) => {
    if (html.some(([a, b]) => q.start > a && q.start < b)) return true;
    const at = lines.findIndex((line) => q.start <= line.end);
    for (let i = at - 1; i >= 0; i -= 1) {
      if (!dashed(i)) continue;
      // Followed by a blank line, it closed what was above it.
      if (blank(i + 1)) return false;
      // A column rule, or a table's top line; else a heading's underline, so look further up.
      if (!COLUMNS_RULE.test(lines[i]!.text.trimEnd()) && !blank(i - 1)) continue;
      let first = i;
      while (first > 0 && !blank(first - 1)) first -= 1;
      if (!dashed(first) && lines.slice(i, at).some((line) => line.text.trim() === '')) return false;
      const below = lines.findIndex((_, j) => j > at && dashed(j));
      return below >= 0 && blank(below + 1);
    }
    return false;
  };
}

/**
 * What a table that holds the quotation `q` lets go of: its row, as a span to
 * delete; the form that keeps it in, where it stands in a heading row or the
 * table's rows are not lines of their own; undefined where no table holds it.
 * The heading row, the rule and every other row stay. A quotation in a note
 * that stands in a cell (`inCell`) goes from inside the note, not with a row.
 */
function tableRow(
  md: string,
  q: Quote,
  inCell: boolean,
  tables: ReadonlyArray<readonly [number, number]>,
  uncuttable: (q: Quote) => boolean,
): [number, number] | HandForm | undefined {
  const whole: HandForm = 'a table that cannot lose a row by itself';
  if (!inCell && uncuttable(q)) return whole;
  const table = tables.find(([a, b]) => q.start < b && q.end > a);
  // A block quotation that holds a table is the whole table.
  if (q.kind === 'block') return table ? whole : undefined;
  if (inCell || !table) return undefined;
  const start = md.lastIndexOf('\n', q.start - 1) + 1;
  const newline = md.indexOf('\n', start);
  const end = newline === -1 ? md.length : newline;
  const lines = md.slice(table[0], table[1]).split('\n');
  // Only spaces, tabs and a carriage return may trail a rule: trimEnd() would
  // make a rule of a line that ends in any other white space, and a body row of
  // the heading under it. The look-behind keeps a long run of spaces linear.
  const rule = lines.findIndex((line) => line.includes('|') && PIPE_TABLE_RULE.test(line.replace(/(?<![ \t\r])[ \t\r]+$/, '')));
  const row = md.slice(table[0], start).split('\n').length - 1;
  if (rule < 0 || q.end > end || !md.slice(start, end).includes('|')
    || lines.some((line) => GRID_TABLE_RULE.test(line) || COLUMNS_RULE.test(line))) return whole;
  return row > rule ? [start, newline === -1 ? md.length : newline + 1] : 'the heading row of a table';
}

const FENCE = /^(?:`{3,}(?![^\n]*`)|~{3,}(?![^\n]*~))/;

/**
 * `deletion` widened to the marker of a list item it would leave empty, or
 * narrowed to keep the marker for a later paragraph of the item. A form that
 * cannot lose the words: the item has items under it, which would be left under
 * nothing, or goes on with code, which the marker would turn into words.
 */
function withItemMarker(md: string, [s, e]: readonly [number, number], breaks: readonly number[]): [number, number] | HandForm {
  const line = md.lastIndexOf('\n', s - 1) + 1;
  const words = afterItemMarker(md, line, breaks);
  if (words === line || s > words) return [s, e];
  let rest = md.slice(e);
  if (md[e - 1] !== '\n') {
    const ended = /^[ \t\r]*(?:\n|$)/.exec(rest);
    if (!ended) return FENCE.test(rest) ? 'a list item that goes on with code' : [s, e];
    rest = rest.slice(ended[0].length);
  }
  const next = /^((?:[ \t\r]*\n)*)([ \t]*)(?=\S)/.exec(rest);
  const indent = /^[ \t]*/.exec(md.slice(line))![0].length;
  if (next && next[2]!.length > indent) {
    if (opensItem(rest.slice(next[1]!.length))) return 'a list item with items under it';
    // A fence, or a line four columns past the item's words, is code inside the item.
    if (FENCE.test(rest.slice(next[0].length)) || (next[1] !== '' && next[2]!.length >= words - line + 4)) {
      return 'a list item that goes on with code';
    }
    return [words, md.length - rest.length + next[0].length];
  }
  // So does a line of the item that is not indented under it.
  if (next && next[1] === '' && !opensItem(rest) && !blockUnder(md, md.length - rest.length - 1)) {
    return [words, md.length - rest.length + next[0].length];
  }
  // Before a sibling item the line break goes too, so a tight list stays one.
  return [line, next && next[1] === '' && opensItem(rest) ? md.length - rest.length : e];
}

/**
 * What goes with a note a removal leaves with no word: an inline note itself,
 * or the definition of a labelled one, first, and then the marks left with no
 * definition. `code` is where the draft's code stands (codeRanges): a mark
 * typed there is not one.
 */
function wholeNoteSpans(
  md: string,
  note: NoteBody,
  notes: readonly NoteBody[],
  code: ReadonlyArray<readonly [number, number]>,
): Array<[number, number]> {
  if (note.label === null) return [[spaceBefore(md, note.start - 2), note.end + 1]];
  const spans: Array<[number, number]> = [[definitionStart(md, note), note.end]];
  // Pandoc prints the last definition of a label; with that one gone, so go the marks.
  if (notes.filter((n) => n.label === note.label).at(-1) !== note) return spans;
  const mark = `[^${note.label}]`;
  for (let at = md.indexOf(mark); at !== -1; at = md.indexOf(mark, at + 1)) {
    if (!inSorted(code, at) && !notes.some((n) => n.label === note.label && definitionStart(md, n) === at)) {
      spans.push([spaceBefore(md, at), at + mark.length]);
    }
  }
  return spans;
}

/** Why a removal is left to the author: what `passage`, a line of the draft, stands in. */
function byHand(what: HandForm, passage: string): string {
  return `the quotation stands in ${what} ("${excerpt(passage)}"), which removing it would break; edit DRAFT.md by hand, then verify the section again`;
}

/**
 * `md` with quotations attributed to `key` taken out, and the text taken out.
 *
 * With `misquoted` (a Pass-3 row), the quotation that begins with its `start`.
 * When its citation also cites a work Pass 3 found it in (`foundIn`), only
 * `key` leaves that citation and the quotation stays. Otherwise it goes: the
 * verifier showed it is not in one of its cited works, and keeping it on the
 * others' word, unchecked, would discard that. Without `misquoted` (the key
 * itself failed), every quotation attributed to `key` alone; one that cites
 * other works too stays with them, to be checked against them.
 *
 * An inline quotation goes with its sentence, and with the note marks and
 * citations set after that sentence's stop (endOfTrailer); where it takes the
 * introduction of the paragraph before, with that sentence. A block quotation
 * goes with its block, its citation or note mark, the source line that holds
 * it (sourceLineSpan) or names another work, and the sentence that introduces it: one that ends in a
 * colon, or one the quotation is credited through. A note or a bracket in a
 * sentence before the introduction stays, but for a bracket before a colon. A
 * comma introduction goes as a colon one does, unless it is only a linking
 * word. A footnote left with no mark goes too.
 *
 * What is around a removal is left whole: a quotation inside a note goes from
 * inside it, and the note with its marks only where no word is left; in a table
 * its row goes; a list marker goes with an item left empty; and of a list whose
 * items are sentences only the sentence goes. A form that cannot be taken apart so is
 * refused (`refused`), with words that name the passage, and nothing changes.
 */
export function withoutQuotations(
  md: string,
  key: string,
  misquoted: { start: string; foundIn: readonly string[] } | undefined,
  cites: readonly Citation[],
): { text: string; removed: string[]; changes: PassageChange[]; refused?: string; hand?: LeftToAuthor } {
  const breaks = removalBreaks(md);
  const refused = (what: HandForm, at: number): ReturnType<typeof withoutQuotations> => ({
    text: md, removed: [], changes: [],
    refused: byHand(what, md.slice(md.lastIndexOf('\n', at - 1) + 1).split('\n', 1)[0]!),
    hand: { what, line: lineAt(md, at) },
  });
  // A block quote's marks blanked, so that a table inside one is read as a table.
  const unquoted = md.replace(/^[ \t]*(?:>[ \t]?)+/gm, (marks) => ' '.repeat(marks.length));
  const tables = tableSpans(unquoted);
  const code = codeRanges(md);
  const uncuttable = uncuttableTables(unquoted, code);
  const spans: Array<[number, number]> = [];
  const rewrites: Array<{ s: number; e: number; text: string }> = [];
  const notes = noteBodies(md);
  const quotes = findQuotes(md, cites);
  const going = quotationsOf(quotes, key, misquoted?.start);
  const numbers = itemLabels(md, quotes, notes);
  const brackets = bracketsWithStops(md, cites, breaks);
  const without = (from: number, to: number, gone: ReadonlyArray<readonly [number, number]>): string => {
    let left = '';
    for (let at = from; at < to; at += 1) if (!gone.some(([s, e]) => at >= s && at < e)) left += md[at];
    return left;
  };
  for (const q of going) {
    const c = q.citation!;
    if (!misquoted && c.items.some((i) => i.key !== key)) continue;
    if (misquoted && c.items.some((i) => i.key !== key && misquoted.foundIn.includes(i.key))) {
      // In a note, the note's own citation is the one that changes.
      const typed = q.noteCitation ?? c;
      if (!typed.narrative) rewrites.push({ s: typed.start, e: typed.end, text: clusterWithoutKey(typed, key) });
      continue;
    }
    // Inside a note the quotation is taken out of the note's own text.
    const note = notes.find((n) => q.start >= n.start && q.end <= n.end);
    const first = spans.length;
    const inCell = note !== undefined && md.lastIndexOf('\n', q.start - 1) + 1 < note.start;
    const row = tableRow(unquoted, q, inCell, tables, uncuttable);
    if (typeof row === 'string') return refused(row, q.start);
    if (row) {
      spans.push(row);
      continue;
    }
    const introEnd = md.slice(0, q.start).trimEnd().length;
    const colon = md[introEnd - 1] === ':';
    // A citation typed in brackets before a colon goes with the quotation
    // wherever it stands; a note's mark, or any citation before a comma,
    // belongs to the sentence it is in.
    const earlier = (intro: readonly [number, number]): void => {
      if (colon && !q.noteCitation && c.end <= intro[0]) spans.push([c.start, c.end]);
    };
    if (q.kind === 'inline') {
      const own = sentenceSpan(md, q.start, q.end, cites, breaks, quotes, true);
      // With no mark or citation to take along, a stop inside the closing mark
      // ends the sentence; a bracket after it is not left behind on its own.
      const closed = stopClosingQuotation(md, q.start, q.end, breaks, quotes);
      own[1] = endOfTrailer(md, q, cites, notes)
        ?? (closed !== null && !OPENING_BRACKET.test(md.slice(closed, closed + 80)) ? closed : own[1]);
      // A list item's marker stays for what is left of the item.
      const line = md.lastIndexOf('\n', own[0]) + 1;
      const words = afterItemMarker(md, line, breaks);
      if (words > line && words >= own[0] && md[own[1] - 1] !== '\n' && ITEM_GOES_ON.test(md.slice(own[1]))) {
        own[0] = words;
        own[1] += /^\s*/.exec(md.slice(own[1]))![0].length;
      }
      // A citation in the paragraph before introduces the quotation from there.
      const apart = c.end <= own[0] && /\n[ \t\r]*\n/.test(md.slice(introEnd, q.start));
      if (apart) {
        const intro = introductionSpan(md, q.start, cites, breaks, true);
        spans.push(intro);
        earlier(intro);
      }
      const holding = apart || (c.start >= own[0] && c.end <= own[1])
        ? own
        : sentenceSpan(md, Math.min(q.start, c.start), Math.max(q.end, c.end), cites, breaks, [], true);
      // Of a pair of brackets around the quotation the sentence takes both or neither.
      for (const [open, close] of brackets) {
        if (q.start < open || q.end > close) continue;
        if (holding[0] > open) holding[1] = Math.min(holding[1], close - 1);
        else if (holding[1] < close) holding[0] = open + (md[open] === '^' ? 2 : 1);
      }
      const limit = Math.min(note?.end ?? md.length, breaks.find((at) => at > q.end) ?? md.length);
      spans.push(sentenceInList(md, holding, q, c, numbers, going, Math.max(limit, holding[1])));
    } else {
      spans.push([q.start, q.end]);
      const intro = introductionSpan(md, q.start, cites, breaks, true);
      const introducing = md.slice(0, introEnd).replace(/(?:\[\^[^\]\s]+\])+$/, '').endsWith(',')
        && !LINKING_WORDS.test(md.slice(...intro).replace(/[*_~]+/g, '').trim()) && !/^\s*>/.test(md.slice(...intro))
        && !opensHeadingOrItem(md, intro[0], introEnd);
      // Before the block, the citation is one the introduction credits it
      // through, whether that ends in a colon or a comma.
      if (colon || introducing || c.end <= q.start) {
        spans.push(intro);
        earlier(intro);
      }
      if (c.start >= q.end) {
        const after = /^(?:[.,;:!?]|[ \t]*\r?(?:\n|$))/.test(md.slice(c.end, c.end + 80));
        spans.push(sourceLineSpan(md, q, c, cites) ?? [after ? spaceBefore(md, c.start) : c.start, c.end]);
      }
      // A source line that names another work than the introduction goes with
      // the block it stood under, where it holds nothing but a source.
      const under = q.rivalFromLine ? sourceLineSpan(md, q, q.rival!, cites) : null;
      if (under) spans.push(under);
    }
    if (note) {
      const within = spans.splice(first)
        .map(([s, e]): [number, number] => [Math.max(s, note.start), Math.min(e, note.end)])
        .filter(([s, e]) => s < e);
      // A block quotation leaves a note whole or not at all: what is left
      // around it would fall out of the note.
      if (q.kind === 'block' && /[\p{L}\p{N}]/u.test(without(note.start, note.end, within))) {
        return refused('a block quotation inside a note', q.start);
      }
      // The first words of a note take the space after them, so the note's next
      // words follow its label or bracket.
      spans.push(...within.map(([s, e]): [number, number] => {
        const lead = /^\s*/.exec(md.slice(note.start, note.end))![0].length;
        return s <= note.start + lead ? [note.start + lead, e + /^\s*/.exec(md.slice(e, note.end))![0].length] : [s, e];
      }));
    }
  }
  // A note the removal leaves with no word goes whole, with its marks.
  for (const note of notes) {
    const within = spans.filter(([s, e]) => s >= note.start && e <= note.end);
    if (within.length === 0) continue;
    if (/[\p{L}\p{N}]/u.test(without(note.start, note.end, within))) continue;
    spans.push(...wholeNoteSpans(md, note, notes, code));
  }
  for (const [open, close] of brackets) {
    const within = spans.filter(([s, e]) => s > open && e < close);
    if (within.length > 0 && !/[\p{L}\p{N}]/u.test(without(open + 1, close, within))) spans.push([open, close]);
  }
  // A footnote with no mark left goes too: Pandoc prints none, and its
  // citation of the key would stand in no sentence.
  const opened = new Set(notes.filter((n) => n.label !== null).map((n) => definitionStart(md, n)));
  const gone = (at: number): boolean => spans.some(([s, e]) => at >= s && at < e);
  const marks = [...md.matchAll(/\[\^([^\]\s]+)\]/g)].filter((m) => !opened.has(m.index) && !inSorted(code, m.index));
  const left = new Set(marks.filter((m) => !gone(m.index)).map((m) => m[1]!));
  const orphaned = new Set(marks.map((m) => m[1]!).filter((label) => !left.has(label)));
  spans.push(...notes.filter((n) => n.label !== null && orphaned.has(n.label))
    .map((n): [number, number] => [definitionStart(md, n), n.end]));
  // Overlapping deletions become one; a rewrite inside a deletion goes with it.
  const marked: Array<[number, number]> = [];
  for (const span of mergeRanges(spans)) {
    const whole = withItemMarker(md, withItemNumber(md, span, numbers), breaks);
    if (typeof whole === 'string') return refused(whole, span[0]);
    marked.push(whole);
  }
  const deletions = mergeRanges(marked);
  const split = deletions.find((span) => splitsBlock(md, span));
  if (split) {
    const held = going.find((q) => q.start >= split[0] && q.start < split[1]);
    return refused('a sentence joined to a formula, a comment or code', held?.start ?? split[0]);
  }
  const kept = rewrites.filter((r) => !deletions.some(([s, e]) => r.s < e && r.e > s));
  const edits = [
    ...deletions.map(([s, e]) => ({ s, e, text: '' })),
    ...kept,
  ].sort((a, b) => b.s - a.s);
  let text = md;
  for (const ed of edits) text = ed.text === '' ? cut(text, ed.s, ed.e) : text.slice(0, ed.s) + ed.text + text.slice(ed.e);
  // What the gate shows: each deleted passage, and each sentence a citation leaves.
  const changes = [
    ...deletions.map(([s, e]) => ({ at: s, before: passage(md.slice(s, e)), after: '(deleted)' })),
    ...sentenceChanges(md, kept, cites, breaks),
  ].sort((a, b) => a.at - b.at);
  // A note's mark taken out with its note is shown, and is no passage of its own.
  const removed = deletions.map(([s, e]) => md.slice(s, e).trim()).filter((gone) => !/^\[\^[^\]\s]+\]$/.test(gone));
  return { text, removed, changes };
}

// ---------------------------------------------------------------------------
// The assigned works the swap is proposed from.
// ---------------------------------------------------------------------------

/**
 * The paper's library, or null when LIBRARY.json cannot be read: the sources
 * are then named without records, and the author is told why.
 */
async function libraryOrNull(root: string, quiet: boolean): Promise<Library | null> {
  try {
    return await loadLibrary(root);
  } catch (e) {
    if (!quiet) process.stderr.write(
      `pensmith revise: WARN — .paper/LIBRARY.json cannot be read (${(e as Error).message.split('\n')[0]}), so the ` +
        'replacement is proposed, and shown to you, without the works\' titles and abstracts.\n',
    );
    return null;
  }
}

// ---------------------------------------------------------------------------
// Voice-hint extraction.
// The section-planner prompt writes a one-line `Voice: ...` in the ## Brief.
// ---------------------------------------------------------------------------

function voiceHint(planMd: string): string {
  const m = /(^|\n)\s*Voice:\s*([^\n]+)/i.exec(planMd);
  return m && m[2] ? `Voice: ${m[2].trim()}` : 'Voice: formal academic tone.';
}

// ---------------------------------------------------------------------------
// Default approval gate — @clack/prompts confirm in a TTY; exit 3 otherwise.
// ---------------------------------------------------------------------------

/** The replacement work as the gate shows it: key, title, authors, year, and the abstract to judge support by. */
function describeReplacement(r: SourceContextEntry): string {
  const by = [r.authors.slice(0, 3).join('; '), r.year].filter(Boolean).join(', ');
  return [
    `Replacement: [@${r.citekey}] ${r.title}${by ? ` (${by})` : ''}${r.retracted ? ' — RETRACTED' : ''}`,
    r.abstract ? `Abstract: ${r.abstract}` : 'Abstract: none in LIBRARY.json — check that this work supports the sentence before you accept.',
  ].join('\n');
}

/**
 * What the approval gate shows: every passage the change touches, before and
 * after (from the draft; a note built from a bare proposal shows its excerpt),
 * then the replacement work, or that LIBRARY.json has no record of it.
 */
export function gateNote(proposal: ReviseSwapProposal, context: ReviseGateContext): string {
  const passages = context.changes && context.changes.length > 0
    ? context.changes.map((c) => `- ${c.before}\n+ ${c.after}`).join('\n\n')
    : `- ${proposal.patch.before_excerpt}\n+ ${proposal.patch.after_excerpt}`;
  const left = context.unchanged
    ? `\n\n${context.unchanged} other citation(s) of [@${proposal.flagged_citekey}] are left as they are: verify flags them again, and each gets a proposal of its own.`
    : '';
  const change = passages + left;
  if (context.replacement) return `${change}\n\n${describeReplacement(context.replacement)}`;
  if (proposal.replacement_citekey) {
    return `${change}\n\nReplacement: [@${proposal.replacement_citekey}] — no record in LIBRARY.json, so its title and ` +
      'abstract cannot be shown; check that this work exists and supports the sentence before you accept.';
  }
  return change;
}

async function defaultApprove(proposal: ReviseSwapProposal, context: ReviseGateContext): Promise<boolean> {
  const clack = await import('@clack/prompts');
  clack.note(gateNote(proposal, context), `Proposed ${proposal.action} — ${proposal.rationale}`);
  const ok = await clack.confirm({ message: `Apply this ${proposal.action}?` });
  return ok === true && !clack.isCancel(ok);
}

// ---------------------------------------------------------------------------
// Validate + parse one LLM proposal against the strict schema + membership.
// ---------------------------------------------------------------------------

type CheckedProposal = { ok: true; proposal: ReviseSwapProposal } | { ok: false; reason: string };

/** What a proposal is checked against: the flagged key, why no swap can repair it (swapRefusal), the section's sources, and the works the record fails. */
export interface ProposalRules {
  flagged: string;
  noSwap: string | undefined;
  assignedSources: readonly string[];
  failed: ReadonlyMap<string, string>;
}

/** The model's answer `raw` (JSON text), checked as checkProposal checks it. */
function validateProposal(raw: string, rules: ProposalRules): CheckedProposal {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, reason: 'LLM response was not valid JSON' };
  }
  return checkProposal(json, rules);
}

/**
 * `json` as a proposal for the flagged key: the strict schema, the membership
 * guard (no new citekey), no swap for a misquotation or for a sentence that
 * quotes the flagged key (`noSwap`), and no swap to a work the record fails
 * (`failed`).
 */
function checkProposal(json: unknown, { flagged, noSwap, assignedSources, failed }: ProposalRules): CheckedProposal {
  const parsed = ReviseSwapSchema.safeParse(json);
  if (!parsed.success) {
    return { ok: false, reason: `LLM response failed strict schema: ${parsed.error.issues[0]?.message ?? 'invalid'}` };
  }
  const p = parsed.data;
  if (p.flagged_citekey !== flagged) {
    return { ok: false, reason: `LLM flagged_citekey "${p.flagged_citekey}" does not match the verifier-flagged "${flagged}"` };
  }
  if (p.action === 'swap') {
    if (noSwap !== undefined) return { ok: false, reason: noSwap };
    if (!p.replacement_citekey) {
      return { ok: false, reason: 'swap action requires a non-null replacement_citekey' };
    }
    if (p.replacement_citekey === flagged) {
      return { ok: false, reason: `swap replaces "${flagged}" with itself, which repairs nothing` };
    }
    // The replacement must be one of assigned_sources: no new citekeys.
    if (!assignedSources.includes(p.replacement_citekey)) {
      return { ok: false, reason: `replacement_citekey "${p.replacement_citekey}" is not in assigned_sources (no new citekeys allowed)` };
    }
    const verdict = failed.get(p.replacement_citekey);
    if (verdict !== undefined) {
      return { ok: false, reason: `replacement_citekey "${p.replacement_citekey}" is ${verdict} in this section's verification, so it cannot replace "${flagged}"` };
    }
  } else {
    // remove
    if (p.replacement_citekey !== null) {
      return { ok: false, reason: 'remove action requires replacement_citekey: null' };
    }
  }
  return { ok: true, proposal: p };
}

// ---------------------------------------------------------------------------
// Apply an accepted proposal: patch DRAFT.md + reset the hash under withLock.
// ---------------------------------------------------------------------------

/** An accepted proposal's patched draft, the text it deletes, every passage it changes, and the flagged citations it leaves. */
interface Patch {
  patched: string;
  removed: string[];
  changes: PassageChange[];
  unchanged: number;
}

/**
 * The patch for an accepted proposal, or why it cannot be applied: the
 * citation or quotation is no longer in the draft, or removing a narrative
 * citation would leave a sentence without its subject.
 */
function patchFor(
  proposal: ReviseSwapProposal,
  draftMd: string,
  failing: FailingCitation,
  all: readonly Citation[],
): Patch | { refused: string } {
  const flagged = proposal.flagged_citekey;
  const cites = citationsOf(draftMd, flagged, all);
  if (cites.length === 0) {
    return { refused: `the draft no longer cites ${flagged}, so the ${proposal.action} changed nothing — re-run verify` };
  }
  if (proposal.action === 'swap') {
    // Only the sentence the model judged the replacement against changes, with
    // each citation's prefix and locator kept. The key's other citations make
    // other claims, which nobody judged the replacement for.
    const span = shownSentence(draftMd, failing, all);
    const shown = span ? cites.filter(inside(span)) : [];
    const edits = shown.map((c) => ({ s: c.start, e: c.end, text: renameCitedKey(c.raw, flagged, proposal.replacement_citekey as string) }));
    const patched = applyEdits(draftMd, edits);
    return patched === draftMd
      ? { refused: 'the swap changed nothing in DRAFT.md' }
      : { patched, removed: [], changes: sentenceChanges(draftMd, edits, all), unchanged: cites.length - shown.length };
  }
  // A misquotation: the quotation goes, and the work stays cited where Pass 1
  // confirmed it. A failed citation: the quotations it alone supports go, then the key.
  const { text, removed, changes, refused } = withoutQuotations(draftMd, flagged, failing.misquoted, all);
  if (refused !== undefined) return { refused };
  if (failing.misquoted) {
    return text === draftMd
      ? { refused: `the draft no longer holds the quotation "${failing.misquoted.start}…" cited to ${flagged} — re-run verify` }
      : { patched: text, removed, changes, unchanged: 0 };
  }
  const left = text === draftMd ? all : findCitations(text);
  const own = citationsOf(text, flagged, left);
  if (own.some((c) => c.narrative)) {
    return { refused: `@${flagged} is a narrative citation in running text; removing it would break the sentence — edit DRAFT.md by hand or swap it` };
  }
  // The key leaves each cluster; a citation of it alone goes with the space before it.
  const edits = own.map((c): Edit => {
    const kept = clusterWithoutKey(c, flagged);
    if (kept !== '') return { s: c.start, e: c.end, text: kept };
    return { s: text.slice(0, c.start).trimEnd().length, e: c.end, text: '' };
  });
  const { all: whole, patched } = withoutEmptiedNotes(text, edits);
  return patched === draftMd
    ? { refused: 'the remove changed nothing in DRAFT.md' }
    : { patched, removed, changes: [...changes, ...sentenceChanges(text, whole, left)], unchanged: 0 };
}

/**
 * `md` with `edits`, which take a key's citations out, applied, and every note
 * they leave with no word in it taken out whole, with its marks: a note that
 * held only the key's citation would print as an empty one. `all` is the edits
 * as made.
 */
function withoutEmptiedNotes(md: string, edits: readonly Edit[]): { all: Edit[]; patched: string } {
  const notes = noteBodies(md);
  const code = codeRanges(md);
  const whole: Edit[] = [];
  const definitions = new Set<Edit>();
  for (const note of notes) {
    const inside = edits.filter((ed) => ed.s >= note.start && ed.e <= note.end);
    const body = applyEdits(md.slice(note.start, note.end), inside.map((ed) => ({ ...ed, s: ed.s - note.start, e: ed.e - note.start })));
    if (inside.length === 0 || /[\p{L}\p{N}]/u.test(body)) continue;
    const gone = wholeNoteSpans(md, note, notes, code).map(([from, to]): Edit => ({ s: from, e: to, text: '' }));
    whole.push(...gone);
    if (note.label !== null) definitions.add(gone[0]!);
  }
  const all = [...edits.filter((ed) => !whole.some((w) => ed.s < w.e && ed.e > w.s)), ...whole].sort((a, b) => b.s - a.s);
  let patched = md;
  // A definition goes as a paragraph does, leaving no blank lines behind.
  for (const ed of all) patched = definitions.has(ed) ? cut(patched, ed.s, ed.e) : patched.slice(0, ed.s) + ed.text + patched.slice(ed.e);
  return { all, patched };
}

/** How much deleted text the message shows. */
const DELETED_SHOWN = 60;

/** `text` on one line, cut to DELETED_SHOWN characters, with an ellipsis only when cut. */
function excerpt(text: string): string {
  const one = oneLine(text).trim();
  return one.length > DELETED_SHOWN ? `${one.slice(0, DELETED_SHOWN).trimEnd()}…` : one;
}

async function applyProposal(draftPath: string, planPath: string, patched: string): Promise<void> {
  await atomicWriteFile(draftPath, patched);
  await unbindVerification(planPath);
}

/** Reset verified_against_draft_hash → null under a per-PLAN.md lock. */
async function unbindVerification(planPath: string): Promise<void> {
  await withLock(planPath, async () => {
    const cur = readFileGuardedSync(planPath, 'utf8');
    const next = updateFrontmatter(cur, (fm) => {
      fm['verified_against_draft_hash'] = null;
    });
    await atomicWriteFile(planPath, next);
  });
}

// ---------------------------------------------------------------------------
// --research: library merge + project RESEARCH.md + section RESEARCH-LOG.md.
// ---------------------------------------------------------------------------

/** The hits `applyResearch` did not add, by why. */
interface NotAdded {
  /** No DOI, arXiv ID, PubMed ID or ISBN names them, so nothing could verify them. */
  noIdentifier: ResearchHit[];
  /** Their only identifier is a DOI no registry holds. */
  leftOut: ResearchHit[];
}

/** Merge `hits` into the library and the research notes; the hits not added, and why. */
async function applyResearch(opts: ReviseOptions, hits: ResearchHit[]): Promise<NotAdded> {
  const query = opts.research ?? '';
  const root = opts.paperRoot;
  const now = new Date().toISOString();

  // 1. Merge the hits into the library, which writes CITATIONS.bib from it.
  //    A work it already holds keeps its key; a new one may get a suffixed
  //    key, so RESEARCH.md and the log below name the keys the library gave.
  //    A hit's DOI is looked up first, as research does, so the library holds
  //    the record the DOI's registry has and not the search's spelling of it.
  const built: SourceCandidate[] = hits.map((h) => ({
    source: h.source ?? 'openalex',
    id: h.doi ?? h.citekey,
    title: h.title,
    authors: h.authors.length > 0 ? h.authors : ['Unknown'],
    ...(h.year !== undefined ? { year: h.year } : {}),
    ...(h.doi !== undefined ? { doi: h.doi } : {}),
    retracted: false,
    last_verified: now,
    citekey: h.citekey,
    raw: {},
  } as SourceCandidate));
  const reconciled = await reconcileWithRegistry(built);
  for (const r of reconciled) if (r.warning) process.stderr.write(`pensmith revise: WARN — ${r.warning}\n`);
  const candidates = reconciled.flatMap((r) => (r.work ? [r.work] : []));
  const merged = await addToLibrary(root, candidates, { via: { source: 'revise --research', section: opts.n } });
  const keyOf = new Map<SourceCandidate, string>();
  for (const w of merged.works) for (const c of w.candidates) keyOf.set(c, w.citekey);
  // Research leaves out a work no DOI, arXiv ID, PMID or ISBN names, since
  // nothing could verify it; say which, rather than drop them unseen. A work
  // reconcile left out has said why in its own warning.
  // The notes name the listed works as the library holds them, not as the search spelled them.
  const listed: Array<{ key: string; work: SourceCandidate }> = [];
  const leftOut: ResearchHit[] = [];
  const noIdentifier: ResearchHit[] = [];
  hits.forEach((h, i) => {
    const { work } = reconciled[i]!;
    const key = work ? keyOf.get(work) : undefined;
    if (!work) leftOut.push(h);
    else if (key === undefined) noIdentifier.push(h);
    else listed.push({ key, work });
  });
  const citekeysAdded = [...new Set(listed.map((x) => x.key))];
  if (noIdentifier.length > 0) {
    process.stderr.write(
      `pensmith revise: WARN — ${noIdentifier.length} hit(s) had no DOI, arXiv ID, PubMed ID or ISBN and were not added: ` +
      `${noIdentifier.map((h) => `"${h.title}"`).join(', ')}.\n`,
    );
  }

  // 2. Append to project-level .paper/RESEARCH.md (append, never overwrite).
  const researchPath = `${paperDir(root)}/RESEARCH.md`;
  const prior = existsSync(researchPath) ? readFileGuardedSync(researchPath, 'utf8') : '';
  const block = [
    prior.endsWith('\n') || prior.length === 0 ? '' : '\n',
    `\n## Section ${opts.n} additional research — ${now}`,
    '',
    `Query: ${query}`,
    '',
    ...listed.map(({ key, work }) => `- [@${key}] ${work.title} (${work.authors.join('; ')}${work.year ? `, ${work.year}` : ''})`),
    '',
  ].join('\n');
  await atomicWriteFile(researchPath, prior + block);

  // 3. Append a provenance row to sections/<N>/RESEARCH-LOG.md (the ONLY
  //    section-level file --research writes).
  const logPath = sectionResearch(opts.n, opts.slug, root).replace(/RESEARCH\.md$/, 'RESEARCH-LOG.md');
  const priorLog = existsSync(logPath) ? readFileGuardedSync(logPath, 'utf8') : '# RESEARCH-LOG (section provenance)\n\n| timestamp | query | adapter | hits | citekeys-added |\n| --- | --- | --- | --- | --- |\n';
  const row = `| ${now} | ${query} | revise --research | ${hits.length} | ${citekeysAdded.join(', ')} |\n`;
  await atomicWriteFile(logPath, priorLog + row);
  return { noIdentifier, leftOut };
}

// ---------------------------------------------------------------------------
// RETRY_EXHAUSTED verdict → VERIFICATION.md.
// ---------------------------------------------------------------------------

async function writeRetryExhausted(verifPath: string, flagged: string): Promise<void> {
  const cur = existsSync(verifPath) ? readFileGuardedSync(verifPath, 'utf8') : '';
  const note = [
    '',
    '## Revise (RETRY_EXHAUSTED)',
    '',
    `- ${flagged}: **RETRY_EXHAUSTED** — --yolo auto-revise reached the ${YOLO_RETRY_CAP}-retry cap without a valid swap. Human review required.`,
    '',
  ].join('\n');
  await atomicWriteFile(verifPath, cur + note);
}

// ===========================================================================
// The repair as the paper stands: what is flagged, and what a proposal may do.
// ===========================================================================

/** A section's repair, read from its files: the flagged citation, the rules a proposal is held to, and the prompt's variables. */
export interface Repair {
  failing: FailingCitation;
  rules: ProposalRules;
  vars: ReviseSwapVars;
  /** The hashes of the DRAFT.md, VERIFICATION.md and kept retracted works the proposal is made for. */
  binding: ReturnType<typeof reviseBinding>;
  draftMd: string;
  draftCites: readonly Citation[];
  /** The assigned works LIBRARY.json holds, as the prompt is given them. */
  sources: readonly SourceContextEntry[];
}

/** Why a section has no repair to propose. */
export type NoRepairCode = 'not_verified' | 'kept_since_verified' | 'unrepairable' | 'nothing_flagged' | 'section_incomplete';

export type ReadRepair =
  | { ok: true; repair: Repair }
  /** `message` is written for a terminal and may name a command; `flagged` is the citation it is about, when one was found. */
  | { ok: false; code: NoRepairCode; flagged: string | null; message: string };

/**
 * The repair of section `n` as its files stand, or why there is none. Writes
 * nothing. `quiet` keeps a library that cannot be read off stderr, for a
 * caller whose stderr is no terminal's.
 */
export async function readRepair(paperRoot: string, n: number, slug: string, quiet = false): Promise<ReadRepair> {
  const draftPath = sectionDraft(n, slug, paperRoot);
  const planPath = sectionPlan(n, slug, paperRoot);
  const verifPath = sectionVerification(n, slug, paperRoot);
  const none = (code: NoRepairCode, message: string, flagged: string | null = null): ReadRepair => ({ ok: false, code, flagged, message });

  refuseFolderAt(verifPath, 'report');
  refuseFolderAt(planPath, 'plan');
  refuseFolderAt(draftPath, 'draft');
  if (!existsSync(verifPath)) return none('not_verified', `No VERIFICATION.md at section ${n} — nothing to revise.`);
  const verificationMd = readFileGuardedSync(verifPath, 'utf8');
  const rows = parseVerdictRowDetails(verificationMd);
  const failing = firstFailingFrom(rows);
  if (!failing) {
    const other = unrepairableRows(rows);
    if (other.length > 0) {
      const named = other.map((r) => `${r.citekey} (${r.verdict})`).join('; ');
      return none(
        'unrepairable',
        `Section ${n} has blocking verdict(s) revise cannot repair by swapping or removing a citekey: ${named}. ` +
          'Rewrite a raw or broken citation as [@key]; for UNRESOLVED, re-run verify once the registry ' +
          'answers, or give the entry a DOI, arXiv ID, PMID or ISBN if it has none; then verify again.',
      );
    }
    return none('nothing_flagged', `No ${FAILING_VERDICT_LIST} citation in section ${n}.`);
  }

  // The flagged source may be the one the user has kept since: the report does not say so until the section is
  // verified again, which is what the router asks for too.
  const recorded = readVerificationRecord(sectionVerificationRecord(n, slug, paperRoot));
  if (recorded.ok && keptSinceVerified(recorded.record, n, slug, paperRoot)) {
    return none('kept_since_verified', `Section ${n}'s ACKNOWLEDGEMENTS.json changed since it was verified, so no repair is made from its report. Run \`pensmith verify ${n}\` first.`, failing.citekey);
  }
  if (!existsSync(planPath) || !existsSync(draftPath)) {
    return none('section_incomplete', `Section ${n} is missing PLAN.md or DRAFT.md.`, failing.citekey);
  }
  const planMd = readFileGuardedSync(planPath, 'utf8');
  const assignedSources = assignedSourcesFrom(parseFrontmatter(planMd).frontmatter);
  const draftMd = readFileGuardedSync(draftPath, 'utf8');
  const draftCites = findCitations(draftMd);

  const failed = failedWorks(rows);
  const rules: ProposalRules = { flagged: failing.citekey, noSwap: swapRefusal(draftMd, failing, draftCites), assignedSources, failed };
  const failedOthers = [...failed].filter(([key]) => key !== failing.citekey && assignedSources.includes(key));
  const { sources, missing } = sourceContext(await libraryOrNull(paperRoot, quiet), assignedSources);
  const vars: ReviseSwapVars = {
    flagged_citekey: failing.citekey,
    verifier_reason: forTheModel(failing.reason),
    claim_context: claimContext(draftMd, failing, draftCites),
    available_sources: renderSourceContext(sources) + (missing.length > 0
      ? `\n\nAssigned, but with no record in the library to judge them by: ${stripFenceMarkers(missing.join(', '))}.`
      : '') + (failedOthers.length > 0
      ? `\n\nAssigned, but failed verification in this section, so never a replacement: ${stripFenceMarkers(failedOthers.map(([key, verdict]) => `${key} (${verdict})`).join(', '))}.`
      : ''),
    voice_hint: voiceHint(planMd),
  };
  return { ok: true, repair: { failing, rules, vars, binding: reviseBinding(paperRoot, n, slug, draftMd, verificationMd), draftMd, draftCites, sources } };
}

/** A proposal that can be applied: the patch, and what the approval gate shows for it. */
type Prepared = Patch & { shown: ReviseSwapProposal; context: ReviseGateContext };

/** The patch for `proposal` and what the gate shows for it, or why it cannot be applied. */
function prepareRepair(repair: Repair, proposal: ReviseSwapProposal): Prepared | { refused: string } {
  const patch = patchFor(proposal, repair.draftMd, repair.failing, repair.draftCites);
  if ('refused' in patch) return patch;
  // The gate shows every passage the patch changes, from the draft, never
  // the model's own excerpt.
  const shown: ReviseSwapProposal = {
    ...proposal,
    patch: { before_excerpt: patch.changes.map((c) => c.before).join('\n'), after_excerpt: patch.changes.map((c) => c.after).join('\n') },
  };
  const replacement = repair.sources.find((src) => src.citekey === proposal.replacement_citekey);
  return {
    ...patch,
    shown,
    // The approver sees each passage as before and after only, and a count
    // of untouched citations only when there is one.
    context: {
      ...(replacement ? { replacement } : {}),
      changes: patch.changes.map(({ before, after }) => ({ before, after })),
      ...(patch.unchanged > 0 ? { unchanged: patch.unchanged } : {}),
    },
  };
}

/**
 * `json` checked as a proposal for `repair`, the patch included: an answer
 * whose patch would be refused is a refused answer, and nothing is asked
 * about it.
 */
export function checkRepair(repair: Repair, json: unknown): { ok: true; proposal: ReviseSwapProposal; prepared: Prepared } | { ok: false; reason: string } {
  const checked = checkProposal(json, repair.rules);
  if (!checked.ok) return checked;
  const prepared = prepareRepair(repair, checked.proposal);
  return 'refused' in prepared ? { ok: false, reason: prepared.refused } : { ok: true, proposal: checked.proposal, prepared };
}

/** The proposal `record` keeps (keepRepair's payload), checked again for `repair`. */
function checkKept(repair: Repair, record: GateRecord): ReturnType<typeof checkRepair> {
  return checkRepair(repair, (record.payload as { proposal?: unknown } | null)?.proposal);
}

/** Keep a checked proposal for the user's approval. It writes nothing of the section. */
export function keepRepair(
  paperRoot: string,
  section: { n: number; slug: string },
  repair: Repair,
  proposal: ReviseSwapProposal,
  prepared: Prepared,
): Promise<GateRecord> {
  const { n, slug } = section;
  const flagged = repair.failing.citekey;
  return openGate(paperRoot, {
    gate: 'revise',
    n,
    args: { n, slug, revise: true },
    summary: `Apply this ${proposal.action} of [@${flagged}] in section ${n}?`,
    options: ['approve', 'reject'],
    default: ['reject'],
    binding: repair.binding,
    // The verdict and what the verifier found, which holds a registry's own
    // words: the question shows it, and no line of JSON a command prints does.
    payload: { proposal, reason: repair.vars.verifier_reason },
    shown: {
      pending: 'revise-approval',
      extra: {
        section: n,
        flagged_citekey: flagged,
        change: gateNote(prepared.shown, prepared.context),
      },
    },
  });
}

/**
 * Ask a model for section `n`'s repair by the one path a model's text takes
 * (an agent action, run here and taken in by submit). A proposal that passes
 * is kept for approval; `refused` holds why the last one did not.
 */
async function askForRepair(opts: ReviseOptions): Promise<
  | { kind: 'kept'; record: GateRecord }
  | { kind: 'unusable'; reason: string }
  | { kind: 'not_asked'; message: string }
> {
  // Inside Claude Code the session's worker proposes (next --json), never this process.
  if (insideClaudeCode()) throw new InsideClaudeCodeError();
  // Loaded here: the roles this runs through are built from this file.
  const { runToEnd } = await import('./actions/run-agent.js');
  const { n, slug } = opts;
  const run = await runToEnd(opts.paperRoot, { role: 'revise-swap', section: { n, slug }, yolo: opts.yolo });
  if (!run.ok) return { kind: 'not_asked', message: run.reason };
  const { outcome } = run;
  if (outcome.kind === 'failed') return { kind: 'unusable', reason: outcome.problems.join('; ') };
  const record = outcome.kind === 'accepted' ? readGate(opts.paperRoot, 'revise', n) : null;
  return record !== null
    ? { kind: 'kept', record }
    : { kind: 'not_asked', message: `The proposal for section ${n} was not taken in: the section changed while it was made. Run the step again.` };
}

/** What PENSMITH_NO_LLM answers in a model's place: the mechanical removal of the flagged citation. */
function placeholderProposal(vars: ReviseSwapVars): Promise<string> {
  return Promise.resolve(JSON.stringify({
    action: 'remove',
    flagged_citekey: vars.flagged_citekey,
    replacement_citekey: null,
    rationale: 'Offline mode (PENSMITH_NO_LLM=1): deterministic mechanical removal of the flagged citation.',
    patch: { before_excerpt: `[@${vars.flagged_citekey}]`, after_excerpt: '' },
  }));
}

/**
 * Print `line`, which says how the revise `result` of section `n` ended. One
 * that says a reason of the user's was not recorded settles that question once
 * it is out: a run killed before then leaves the action stream to say it.
 */
export async function sayRevise(paperRoot: string, n: number, result: ReviseResult, line: string): Promise<void> {
  await sayThenCloseAck(paperRoot, result.reasonUnrecorded === true ? n : null, process.stdout, line);
}

// ===========================================================================
// runRevise — the single Tier-1/Tier-2 chokepoint.
// ===========================================================================

/**
 * The passage a removal of the flagged quotation of `repair` is left to the
 * author, or undefined. It names the form and the line only: it is said where
 * no text of the draft may be.
 */
export function removalLeftToAuthor({ draftMd, failing, draftCites }: Repair): LeftToAuthor | undefined {
  return withoutQuotations(draftMd, failing.citekey, failing.misquoted, draftCites).hand;
}

export async function runRevise(opts: ReviseOptions): Promise<ReviseResult> {
  const result = await reviseOnce(opts);
  // How the revise ended, for the router: a change applied, or one waiting
  // for approval, clears the last outcome; one that left DRAFT.md as it was
  // is recorded, so bare `pensmith` does not send the section back to it.
  if (result.accepted || result.pending) {
    await clearReviseOutcome(opts.paperRoot, opts.n, opts.slug);
  } else if (result.flagged_citekey && !result.answerStale && (result.rejected || result.rejectedReason !== undefined)) {
    await recordReviseOutcome(opts.paperRoot, opts.n, opts.slug, {
      citekey: result.flagged_citekey,
      outcome: result.rejected ? 'rejected' : 'refused',
      reason: result.rejected ? 'the user rejected the change proposed for it' : (result.rejectedReason ?? ''),
      byHand: result.byHand,
    });
  }
  return result;
}

async function reviseOnce(opts: ReviseOptions): Promise<ReviseResult> {
  const draftPath = sectionDraft(opts.n, opts.slug, opts.paperRoot);
  const planPath = sectionPlan(opts.n, opts.slug, opts.paperRoot);

  const base: ReviseResult = {
    action: null,
    accepted: false,
    flagged_citekey: null,
    replacement_citekey: null,
    retryExhausted: false,
    researchApplied: false,
    message: '',
  };

  // --research is orthogonal to the swap loop and may run alongside it. With
  // no search to run it does nothing: reporting "0 hits" and writing a
  // RESEARCH.md the router reads as research done would both be untrue.
  if (opts.research && opts.research.trim().length > 0) {
    if (!opts.researchAdapter) {
      return { ...base, rejectedReason: 'no section-scoped search is wired in this version', message: '--research did not run: no section-scoped search is wired in this version, so nothing was searched or written. Run `pensmith research`, or `pensmith add` a work.' };
    }
    const hits = await opts.researchAdapter(opts.research);
    const { noIdentifier, leftOut } = await applyResearch(opts, hits);
    base.researchApplied = true;
    const notAdded = [
      ...(noIdentifier.length > 0 ? [`${noIdentifier.length} not added (no DOI, arXiv ID, PubMed ID or ISBN)`] : []),
      ...(leftOut.length > 0 ? [`${leftOut.length} left out (their only identifier is a DOI no registry can verify)`] : []),
    ];
    base.message = `--research applied: ${hits.length} hit(s) for "${opts.research}"` + (notAdded.length > 0 ? `; ${notAdded.join('; ')}.` : '.');
  }

  // --research is orthogonal to the swap loop: a call with a search and no
  // proposal seam is a "research only" one, and asks for no repair.
  if (base.researchApplied && !opts.proposeSwap) {
    return base;
  }

  /** What a repair that is in the draft says, however it got there; `extra` tells what else changed. */
  const appliedMessage = (change: ReviseSwapProposal, flagged: string, extra: string = ''): string =>
    `${base.message} Applied ${change.action} for [@${flagged}]${change.replacement_citekey ? ` → [@${change.replacement_citekey}]` : ''}.${extra} Verification hash reset — re-run verify.`.trim();

  // An approved change already in the draft, by a run killed before it closed the question: the rest of it
  // is done, and nothing is proposed, asked or recorded again.
  const kept = readGate(opts.paperRoot, 'revise', opts.n);
  if (kept !== null && repairApplied(opts.paperRoot, kept)) {
    if (existsSync(planPath)) await unbindVerification(planPath);
    await closeGate(opts.paperRoot, 'revise', opts.n);
    const done = (kept.payload as { proposal: ReviseSwapProposal }).proposal;
    return {
      ...base,
      action: done.action,
      accepted: true,
      flagged_citekey: done.flagged_citekey,
      replacement_citekey: done.replacement_citekey,
      message: appliedMessage(done, done.flagged_citekey),
    };
  }

  const read = await readRepair(opts.paperRoot, opts.n, opts.slug);
  if (!read.ok) {
    // A question kept for a section with nothing left to repair is closed: it would otherwise be listed as
    // waiting for ever. No approval or refusal is recorded, since the user gave none here. A section that
    // only lacks a file keeps a question that is still about its draft and report.
    if (kept !== null && (read.code !== 'section_incomplete' || !gateAppliesNow(opts.paperRoot, kept))) {
      await closeGate(opts.paperRoot, 'revise', opts.n);
    }
    return { ...base, flagged_citekey: read.flagged, message: `${base.message} ${read.message}`.trim() };
  }
  const { repair } = read;
  const { failing, rules, vars, binding } = repair;
  base.flagged_citekey = failing.citekey;

  // The change waits for the person's approval: an injected approver (tests)
  // or a terminal asks now; otherwise it is kept for `pensmith gate answer`.
  const approve = opts.approve ?? defaultApprove;
  const interactive = opts.approve !== undefined || canAskForApproval(process.stdout);

  /**
   * Apply `proposal` once approved; a rejection leaves DRAFT.md as it is. An
   * approval leaves its line in APPROVALS.log first, with how it was given
   * and the kept decision it answers (none for one asked at this run's prompt).
   */
  const settle = async (proposal: ReviseSwapProposal, patch: Patch, accepted: boolean, how: { ref: string | null; capturedBy: CapturedBy }): Promise<ReviseResult> => {
    if (!accepted) {
      return { ...base, accepted: false, rejected: true, message: `${base.message} Proposal rejected at the approval gate — DRAFT.md unchanged.`.trim() };
    }
    // A --yolo takes out a source the user gave a reason to keep, once the paper that reason was about has
    // changed: that is said with the change, and the question it was given to goes.
    const lapsed = how.capturedBy === 'yolo' ? lapsedReason(opts.paperRoot, opts.n, failing.citekey) : null;
    const unrecorded = lapsed === null ? ''
      : ` The reason you typed to keep [@${failing.citekey}] was not recorded: the paper it was given for had changed since.`;
    // `of` is the draft the approval makes, by which a run killed after writing it is told from one that never did.
    await recordApproval(opts.paperRoot, { gate: 'revise', n: opts.n, ref: how.ref, options: ['approve'], capturedBy: how.capturedBy, of: sha256(patch.patched) });
    await applyProposal(draftPath, planPath, patch.patched);
    const what = failing.misquoted ? 'the misquotation'
      : patch.removed.length === 1 ? 'the quotation it alone supported' : `${patch.removed.length} passages with quotations it alone supported`;
    const deleted = patch.removed.length === 0 ? '' : ` Deleted ${what}: "${excerpt(patch.removed[0]!)}".`;
    const left = patch.unchanged === 0 ? ''
      : ` ${patch.unchanged} other citation(s) of [@${failing.citekey}] make other claims and are unchanged: verify flags them again, and revise proposes a repair for each.`;
    return {
      ...base,
      accepted: true,
      message: appliedMessage(proposal, failing.citekey, `${deleted}${left}${unrecorded}`),
      // Its question is closed by whoever prints the message (sayRevise), once it is out.
      ...(lapsed === null ? {} : { reasonUnrecorded: true as const }),
    };
  };

  const waits = (action: ReviseSwapProposal['action'], record: GateRecord, prepared: Prepared): ReviseResult => ({
    ...base,
    pending: record,
    pendingChange: gateNote(prepared.shown, prepared.context),
    message: `${base.message} The proposed ${action} for [@${failing.citekey}] waits for the user's approval.`.trim(),
  });
  const unusable = (reason: string): ReviseResult => ({
    ...base, accepted: false, rejectedReason: reason, byHand: removalLeftToAuthor(repair),
    message: `${base.message} Proposal rejected (${reason}); DRAFT.md unchanged.`.trim(),
  });

  /**
   * Settle the decision `kept` keeps, whose checked change is `prepared`: with
   * the person's answer, with --yolo (only a question not yet answered), or by
   * asking at a terminal; with no one to ask it stays.
   */
  const settleKept = async (kept: GateRecord, proposal: ReviseSwapProposal, prepared: Prepared): Promise<ReviseResult> => {
    base.action = proposal.action;
    base.replacement_citekey = proposal.replacement_citekey;
    const skip = yoloSettles(kept, opts.yolo) && !keptInstead(opts.paperRoot, kept);
    if (!kept.answer && !skip && !interactive) return waits(proposal.action, kept, prepared);
    const accepted = kept.answer ? kept.answer.options[0] === 'approve' : skip || await approve(prepared.shown, prepared.context);
    const capturedBy = kept.answer ? capturedByOf(kept) : skip ? 'yolo' : 'terminal';
    // An approval given here is kept with the question before the draft is written, so a killed run applies it again.
    if (accepted && !kept.answer) await answerGate(opts.paperRoot, kept, ['approve'], capturedBy);
    const result = await settle(proposal, prepared, accepted, { ref: kept.ref, capturedBy });
    await closeGate(opts.paperRoot, 'revise', opts.n);
    return result;
  };

  // A change kept for approval: apply the person's answer (which stands
  // whatever this run's flags), apply it under --yolo, ask at a terminal, or
  // show it again, with no new model call. One proposed for another DRAFT.md
  // or VERIFICATION.md is never applied.
  if (kept) {
    // The binding first: a change proposed for another draft is not prepared at all.
    const checked = gateStillApplies(kept, binding) ? checkKept(repair, kept) : null;
    if (checked?.ok) return settleKept(kept, checked.proposal, checked.prepared);
    // An unanswered change that no longer applies is dropped for a new
    // proposal. Inside Claude Code none is made here, so it is left as it is.
    if (!kept.answer && insideClaudeCode()) throw new InsideClaudeCodeError();
    await closeGate(opts.paperRoot, 'revise', opts.n);
    if (kept.answer) {
      // With the draft and the report as they were, it is the check of the change itself that fails now: a
      // source taken out of the plan since it was proposed, say.
      const why = checked === null
        ? `The change answered was proposed before DRAFT.md, VERIFICATION.md or ACKNOWLEDGEMENTS.json of section ${opts.n} changed`
        : `The change answered can no longer be used in section ${opts.n} (${checked.reason})`;
      return {
        ...base, accepted: false, rejected: true, answerStale: true,
        message: `${base.message} ${why}, so it was not applied; DRAFT.md unchanged. Run \`pensmith verify ${opts.n}\`, then revise again.`.trim(),
      };
    }
  }

  // Exhausted (every proposal invalid): RETRY_EXHAUSTED is written only under --yolo.
  const exhausted = async (reason: string): Promise<ReviseResult> => {
    if (!opts.yolo) return unusable(reason);
    await writeRetryExhausted(sectionVerification(opts.n, opts.slug, opts.paperRoot), failing.citekey);
    return { ...base, retryExhausted: true, rejectedReason: reason, byHand: removalLeftToAuthor(repair), message: `${base.message} --yolo retries exhausted (${reason}); RETRY_EXHAUSTED written.`.trim() };
  };

  const proposeSwap = opts.proposeSwap ?? (isNoLlmMode() && !insideClaudeCode() ? placeholderProposal : undefined);
  if (proposeSwap === undefined) {
    const asked = await askForRepair(opts);
    if (asked.kind === 'unusable') return exhausted(asked.reason);
    // A step that could not be asked is no outcome of a repair, so none is recorded.
    if (asked.kind === 'not_asked') {
      return { ...base, rejectedReason: asked.message, answerStale: true, message: `${base.message} ${asked.message}`.trim() };
    }
    const checked = checkKept(repair, asked.record);
    if (!checked.ok) return unusable(checked.reason);
    // A caller that takes the proposal and the question about it as two steps gets the change back, waiting.
    return opts.keepOnly ? waits(checked.proposal.action, asked.record, checked.prepared) : settleKept(asked.record, checked.proposal, checked.prepared);
  }

  let lastRejection = '';
  for (let attempt = 0; attempt < reviseAttempts(opts.yolo); attempt++) {
    const raw = await proposeSwap(vars, opts.paperRoot);
    const validated = validateProposal(raw, rules);
    if (!validated.ok) {
      lastRejection = validated.reason;
      continue; // --yolo retries; single-attempt mode falls through to reject
    }
    const proposal = validated.proposal;
    base.action = proposal.action;
    base.replacement_citekey = proposal.replacement_citekey;

    const prepared = prepareRepair(repair, proposal);
    if ('refused' in prepared) {
      return { ...base, accepted: false, rejectedReason: prepared.refused, byHand: removalLeftToAuthor(repair), message: `${base.message} Not applied: ${prepared.refused}; DRAFT.md unchanged.`.trim() };
    }

    // Approval gate (default-on, PRD §19). --yolo skips.
    if (opts.yolo) return settle(proposal, prepared, true, { ref: null, capturedBy: 'yolo' });
    if (interactive) return settle(proposal, prepared, await approve(prepared.shown, prepared.context), { ref: null, capturedBy: 'terminal' });
    return waits(proposal.action, await keepRepair(opts.paperRoot, opts, repair, proposal, prepared), prepared);
  }
  return exhausted(lastRejection);
}

export default runRevise;
