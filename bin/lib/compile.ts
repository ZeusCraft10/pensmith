// bin/lib/compile.ts — the compile pipeline.
//
// runCompile turns the verified sections into .paper/DRAFT.md and
// .paper/COMPILE-REPORT.md under one lock, and never writes into a section
// folder. It leaves .paper/CITATIONS.bib as verify read it: the export writes
// the cited subset of it into the export folder, and rewriting it here would
// change the entries every section's verdicts are about.
//
// Pipeline:
//   0. Acquire .paper/.compile.lock for the whole run, so no other compile
//      races on the output files.
//   1. readOutline (outline-store.ts); for each section in outline order:
//        - read PLAN.md frontmatter (assigned_sources), the section's DRAFT.md
//          bytes and the verdicts verify recorded in VERIFICATION.json (never
//          the Markdown report rendered from them);
//        - refuse a section with no record, a record verify could not check, a
//          failed status, or any blocking verdict, naming the citation;
//        - when the draft, its assigned sources, a cited CITATIONS.bib entry or
//          the acknowledgements changed since the record was made, warn and
//          re-verify (Pass 1 and Pass 3 only, never the advisory Pass 2/4). A
//          failed re-verify refuses the section.
//      Any refusal: write no DRAFT.md, and move one left by an earlier compile
//      aside to DRAFT.stale.md.
//   2. Concatenate the drafts in outline order, each ending in exactly one
//      '\n', joined by a blank line, under `# <paper title>` and one
//      `## <outline title>` per section.
//   3. Smooth each boundary between sections: every citation becomes a
//      {{cite_K_M}} placeholder before the smoother sees the text (the model
//      never sees a citation), and a boundary whose placeholders or citations
//      changed keeps its original prose. Then the consistency scan (flags
//      only) and citation density (a warning against the discipline target).
//   4. Refuse if the manuscript cites a work CITATIONS.bib does not hold; else
//      write DRAFT.md and COMPILE-REPORT.md, then COMPILE-MANIFEST.json, the
//      hashes done checks before it exports (bin/lib/compile-manifest.ts).
//      Either way an export of the earlier compile no longer stands: its
//      FINAL.md is moved aside to FINAL.stale.md.
//
// The smoother and re-verify are injectable seams, so tests never reach a
// model or the network. bin/cli/compile.ts wires the production re-verify.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  paperDir,
  paperFinalFile,
  paperFinalStagedFile,
  sectionAcknowledgements,
  sectionDraft,
  sectionPlan,
  sectionVerificationRecord,
} from './paths.js';
import { type ParsedOutlineSection } from './outline-parse.js';
import { readOutline } from './outline-read.js';
import { parseFrontmatter } from './frontmatter.js';
import { atomicRename, atomicWriteFile, readFileGuardedSync, removePath } from './atomic-write.js';
import { withLock } from './lock.js';
import { runConsistencyScan, type SectionSpan } from './consistency-scan.js';
import { computeCitationDensity } from './citation-density.js';
import { readIntake } from './intake-record.js';
import { styleForChecks } from './citation-style.js';
import { SUPPORTED_STYLES } from './citations.js';
import {
  citationsInFragment,
  citedKeys,
  exportCitations,
  findRawCitations,
  headingsOf,
  replaceCitations,
  type Heading,
} from './citation-grammar.js';
import { deepEqual } from './deep-equal.js';
import {
  renderCompileReport,
  type TransitionEntry,
  type ConsistencyEntry,
  type CitationDensityEntry,
  type StalenessEntry,
} from './compile-report.js';
import { isPlaceholderText } from './placeholder.js';
import { parseBibForPass1, readBibText, type Bib } from './verify/pass1.js';
import { readAcknowledgements } from './verify/acknowledgements.js';
import { assignedSourcesFrom } from './plan-status.js';
import {
  readVerificationRecord,
  sha256,
  verificationGate,
  verificationStaleness,
  type Staleness,
} from './verify/verification-record.js';
import { bibFileSha256, manifestBibEntries, writeCompileManifest, type ManifestSection } from './compile-manifest.js';
import { writeCompileRefusal, type RefusedSection } from './compile-refusal.js';
import { withOwnLabels } from './section-labels.js';

/** The boundary window handed to the (injectable) smoother seam. */
export interface SmoothBoundaryInput {
  /** Title of the section that ENDS at this boundary. */
  sectionATitle: string;
  /** Last paragraph of section A, its citations already {{cite_K_M}} placeholders. */
  tail: string;
  /** Title of the section that STARTS at this boundary. */
  sectionBTitle: string;
  /** First paragraph of section B, its citations already {{cite_K_M}} placeholders. */
  head: string;
}

/**
 * The re-verify seam input (staleness path — Pass 1+3 only). The draft is the
 * one compile read; the seam reads the section's other inputs (PLAN.md,
 * CITATIONS.bib, ACKNOWLEDGEMENTS.json) when it runs, so an edit made while
 * compile runs is re-verified as it is then.
 */
export interface ReVerifyInput {
  n: number;
  slug: string;
  /** The section's DRAFT.md as compile read it: the text it will compile. */
  draft: string;
  /** Why the recorded verdicts no longer apply (verificationStaleness). */
  why: Staleness[];
  /** Present ONLY so a test can prove Pass 2/4 are never wired here. */
  runPass2?: () => void;
  runPass4?: () => void;
}

export interface ReVerifyResult {
  passed: boolean;
  /** Citekeys that re-verify flagged (named in the refuse reason on failure). */
  failingCitekeys: string[];
  /** The refusal for each blocking verdict, when the seam gives them; replaces the citekey list. */
  reasons?: string[];
  /** What passes but must not look clean (an acknowledged retraction, a quotation with no citation). */
  warnings?: string[];
}

export interface RunCompileOpts {
  paperRoot: string;
  yolo?: boolean;
  /** Enable the opt-in heading-tense consistency heuristic. */
  lintHeadings?: boolean;
  /** Discipline preset for the citation-density target. */
  discipline?: string;
  /**
   * Boundary smoother seam. Returns the rewritten boundary text (rewritten
   * tail, a blank line, rewritten head). The pipeline owns placeholder
   * substitution + post-call token-set equality. Omit → no smoothing (raw concat).
   */
  smoothBoundary?: (input: SmoothBoundaryInput) => Promise<string>;
  /**
   * Staleness re-verify seam (Pass 1 + Pass 3 only). Omit → a stale
   * section is treated as a re-verify failure (fail-safe: never let a stale
   * section escape unverified). Production wires runPass1 + runPass3.
   */
  reVerify?: (input: ReVerifyInput) => Promise<ReVerifyResult>;
  /** WARN sink (default: process.stderr). */
  onWarn?: (msg: string) => void;
}

export interface CompileResult {
  refused: boolean;
  refuseReasons?: string[];
  /** On a refusal: where an earlier compile's DRAFT.md was moved, if there was one. */
  staleDraftPath?: string;
  draftPath?: string;
  reportPath?: string;
  sectionsCount: number;
  staleResolvedCount: number;
}

interface LoadedSection {
  outline: ParsedOutlineSection;
  slug: string;
  /** Normalized to exactly one trailing '\n'. */
  draft: string;
  draftBytes: Buffer;
  assignedSources: string[];
}

/** Normalize a draft to end in exactly one '\n'. */
function normalizeTrailingNewline(s: string): string {
  return s.replace(/\n+$/, '') + '\n';
}

/**
 * A heading's text as compared with an outline title: inline emphasis, closing
 * #s, case and spacing aside.
 */
function headingText(s: string): string {
  return s.replace(/\s+#+\s*$/, '').replace(/[*_]+/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * `heading` as Markdown at `level`. An ATX heading keeps its line and takes
 * only new marks. A setext heading becomes an ATX one, so a trailing `#` of
 * its text, which would read as the closing marks, is escaped.
 */
function headingAt(body: string, heading: Heading, level: number): string {
  const marks = '#'.repeat(level);
  if (!heading.setext) return marks + body.slice(heading.start + heading.level, heading.end);
  return `${marks} ${heading.text.replace(/(?<!\\)#+$/, (run) => '\\#'.repeat(run.length))}`;
}

/**
 * `body` with each of its `headings` (headingsOf(body)) written at the level
 * `levelOf` gives, between 1 and 6, a setext heading as an ATX one.
 */
function rewriteHeadings(body: string, headings: readonly Heading[], levelOf: (heading: Heading) => number): string {
  let out = '';
  let from = 0;
  for (const h of headings) {
    out += body.slice(from, h.start) + headingAt(body, h, Math.min(6, Math.max(1, levelOf(h))));
    from = h.end;
  }
  return out + body.slice(from);
}

/** How many levels `headings` move down so that the shallowest ends at level 3 or deeper; none when they are deeper already or there are none. */
function belowTitle(headings: readonly Heading[]): number {
  return 3 - Math.min(3, ...headings.map((h) => h.level));
}

/**
 * `draft` under a `## <title>` heading. A draft that opens with its own title
 * as a heading (marks or underline, emphasis aside) keeps it, moved to level
 * 2, and the headings under it move down below it. Any other draft gets the
 * outline's title, and its own headings move down so the shallowest is level
 * 3: a subheading the draft opens with, or a heading of level 1 or 2 of
 * another name, is part of the section, never its title. The paper title
 * stays the only `# `. Headings are those Pandoc reads (headingsOf): a line
 * of `=` or `-` under a line of text is one, and a `#` line inside a code
 * block is code and stays as it is.
 */
function withSectionHeading(draft: string, title: string): string {
  const body = draft.replace(/^\s+/, '');
  const name = title.trim();
  const headings = headingsOf(body);
  const first = headings[0];
  const opening = first?.start === 0 && first.level <= 2 && (!name || headingText(first.text) === headingText(name)) ? first : undefined;
  if (opening) {
    const by = Math.max(2 - opening.level, belowTitle(headings.slice(1)));
    return rewriteHeadings(body, headings, (h) => (h === opening ? 2 : h.level + by));
  }
  const by = name ? belowTitle(headings) : 0;
  const moved = rewriteHeadings(body, headings, (h) => h.level + by);
  return name ? `## ${name}\n\n${moved}` : moved;
}

/** Split markdown into paragraphs (blocks separated by blank lines). */
function splitParagraphs(md: string): string[] {
  return md.split(/\n\s*\n/);
}

/** First non-empty paragraph index in a paragraph list. */
function firstParaIdx(paras: string[]): number {
  for (let i = 0; i < paras.length; i += 1) {
    if ((paras[i] ?? '').trim().length > 0) return i;
  }
  return -1;
}

/** Last non-empty paragraph index in a paragraph list. */
function lastParaIdx(paras: string[]): number {
  for (let i = paras.length - 1; i >= 0; i -= 1) {
    if ((paras[i] ?? '').trim().length > 0) return i;
  }
  return -1;
}

/** A placeholder holds no `@` or bracket, so it never reads as a citation. */
function makePlaceholder(k: number, m: number): string {
  return `{{cite_${k}_${m}}}`;
}

/** Extract the set of {{cite_K_M}} placeholder tokens from a string. */
function placeholderSet(s: string): Set<string> {
  const set = new Set<string>();
  for (const m of s.matchAll(/\{\{cite_\d+_\d+\}\}/g)) set.add(m[0]);
  return set;
}

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const x of a) if (!b.has(x)) return false;
  return true;
}

/**
 * Replace every citation in `text`, in any Pandoc form (`[see @a, p. 3; @b]`,
 * `-@a`, `@a [p. 4]`), with a fresh {{cite_K_M}} placeholder. Returns the
 * masked text and the placeholder→citation restore map.
 */
function substitutePlaceholders(text: string, k: number): { masked: string; restore: Map<string, string> } {
  const restore = new Map<string, string>();
  const masked = replaceCitations(text, (c) => {
    const ph = makePlaceholder(k, restore.size);
    restore.set(ph, c.raw);
    return ph;
  });
  return { masked, restore };
}

/** Restore every {{cite_K_M}} placeholder back to its citation. */
function restorePlaceholders(text: string, restore: Map<string, string>): string {
  let out = text;
  for (const [ph, token] of restore) {
    out = out.split(ph).join(token);
  }
  return out;
}

/** The citations and citation-like text of `text`, as a sorted list to compare. */
function citationFingerprint(text: string): string[] {
  const cites = citationsInFragment(text);
  return [...cites.map((c) => c.raw), ...findRawCitations(text, cites).map((r) => r.raw)].sort();
}

/** The section's files as compile reads them, or why it cannot. */
async function loadSection(
  paperRoot: string,
  outlineSection: ParsedOutlineSection,
): Promise<LoadedSection | string> {
  const { n, slug } = outlineSection;
  let draftPath: string;
  let planPath: string;
  try {
    draftPath = sectionDraft(n, slug, paperRoot);
    planPath = sectionPlan(n, slug, paperRoot);
  } catch (err) {
    return `no section folder for it (${err instanceof Error ? err.message : String(err)})`;
  }
  if (!existsSync(draftPath) || !existsSync(planPath)) return 'missing PLAN.md or DRAFT.md';

  const draftBytes = readFileGuardedSync(draftPath);
  return {
    outline: outlineSection,
    slug,
    draft: normalizeTrailingNewline(draftBytes.toString('utf8')),
    draftBytes,
    assignedSources: assignedSourcesFrom(parseFrontmatter(readFileGuardedSync(planPath, 'utf8')).frontmatter),
  };
}

/**
 * An export of an earlier compile no longer describes the paper: its FINAL.md
 * (the router's done mark) is moved aside to FINAL.stale.md, kept, and text
 * humanized from the earlier draft and not exported yet is dropped. A failure
 * is a warning: the router also checks FINAL.md against the export record.
 */
async function invalidateExport(paperRoot: string, warn: (msg: string) => void): Promise<void> {
  const finalPath = paperFinalFile(paperRoot);
  try {
    if (existsSync(finalPath)) await atomicRename(finalPath, join(paperDir(paperRoot), 'FINAL.stale.md'));
    await removePath(paperFinalStagedFile(paperRoot));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err));
    warn(`WARN: could not move the earlier .paper/FINAL.md aside (${code}); it no longer matches the compiled draft`);
  }
}

/**
 * Finish a refusal. A DRAFT.md from an earlier compile no longer reflects the
 * sections; left in place, the router would send the user to `done` and done
 * would read it. Move it aside (kept, not deleted) and say where it went.
 */
async function refuse(paperRoot: string, warn: (msg: string) => void, result: CompileResult): Promise<CompileResult> {
  await invalidateExport(paperRoot, warn);
  const draftPath = join(paperDir(paperRoot), 'DRAFT.md');
  if (!existsSync(draftPath)) return result;
  const staleDraftPath = join(paperDir(paperRoot), 'DRAFT.stale.md');
  try {
    await atomicRename(draftPath, staleDraftPath);
  } catch (err) {
    // On Windows a file another program holds open cannot be renamed. The
    // refusal stands either way; the user has to know the old draft is still
    // where done reads it.
    const code = (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err));
    return {
      ...result,
      refuseReasons: [
        ...(result.refuseReasons ?? []),
        `could not move the earlier compiled .paper/DRAFT.md aside (${code}); delete it before running 'pensmith done'`,
      ],
    };
  }
  return { ...result, staleDraftPath };
}

/**
 * Run the Phase-4 compile pipeline. See module header for the full contract.
 */
export async function runCompile(opts: RunCompileOpts): Promise<CompileResult> {
  const warn = opts.onWarn ?? ((m: string) => process.stderr.write(`${m}\n`));
  const lockResource = join(paperDir(opts.paperRoot), '.compile.lock');

  return withLock(lockResource, async (): Promise<CompileResult> => {
    // ---- Step 1: load sections in outline order + refuse-gate + staleness ----
    // No usable outline (none, a placeholder, an unchecked hand edit, or a
    // table that cannot be read) is a refusal with the reason, never a stack trace.
    const read = readOutline(opts.paperRoot);
    if (!read.ok) {
      return refuse(opts.paperRoot, warn, {
        refused: true,
        refuseReasons: [`no usable outline: ${read.detail}`],
        sectionsCount: 0,
        staleResolvedCount: 0,
      });
    }
    const outline = read.outline;
    if (outline.sections.length === 0) {
      return refuse(opts.paperRoot, warn, {
        refused: true,
        refuseReasons: [
          "no sections in .paper/OUTLINE.md — run 'pensmith outline' to populate the section table",
        ],
        sectionsCount: 0,
        staleResolvedCount: 0,
      });
    }
    const ordered = outline.sections.slice().sort((a, b) => a.n - b.n);

    // The bibliography, read once: each record's cited entries are compared
    // with it, and the manuscript's citations are checked against it.
    const bibText = readBibText(opts.paperRoot);
    let bib: Bib;
    try {
      bib = await parseBibForPass1(bibText ?? '');
    } catch (err) {
      return refuse(opts.paperRoot, warn, {
        refused: true,
        refuseReasons: [`.paper/CITATIONS.bib could not be read (${err instanceof Error ? err.message : String(err)}) — fix it, then verify again`],
        sectionsCount: 0,
        staleResolvedCount: 0,
      });
    }

    const loaded: LoadedSection[] = [];
    const refuseReasons: string[] = [];
    // Verified sections whose re-check failed: the router sends each to verify.
    const recheckRefused: RefusedSection[] = [];
    const stalenessResolved: StalenessEntry[] = [];
    const manifestSections: ManifestSection[] = [];
    // Refuse for `reasons`, once the sections are read: each is warned of, and no DRAFT.md is written.
    const refuseFor = (reasons: string[]): Promise<CompileResult> => {
      for (const r of reasons) warn(`REFUSE: ${r}`);
      return refuse(opts.paperRoot, warn, { refused: true, refuseReasons: reasons, sectionsCount: loaded.length, staleResolvedCount: stalenessResolved.length });
    };

    // The same for every section, so read once.
    const citationStyle = styleForChecks(opts.paperRoot) ?? null;
    for (const os of ordered) {
      const where = `section ${os.n} (${os.slug})`;
      const sec = await loadSection(opts.paperRoot, os);
      if (typeof sec === 'string') {
        refuseReasons.push(`${where}: ${sec}`);
        continue;
      }
      if (isPlaceholderText(sec.draft)) {
        refuseReasons.push(
          `${where}: DRAFT.md is placeholder text, not a draft (PENSMITH_NO_LLM) — ` +
          `re-run 'pensmith write ${os.n} --force' with a model configured`,
        );
        continue;
      }
      loaded.push(sec);

      // The verdicts verify recorded. A section with none was never
      // verified and never compiles; VERIFICATION.md is only their rendering.
      const read = readVerificationRecord(sectionVerificationRecord(os.n, os.slug, opts.paperRoot));
      if (!read.ok) {
        refuseReasons.push(
          read.problem === 'missing'
            ? `${where}: never verified (no VERIFICATION.json) — run 'pensmith verify ${os.n}'`
            : `${where}: its recorded verdicts could not be read (${read.detail}) — run 'pensmith verify ${os.n}'`,
        );
        continue;
      }
      const record = read.record;
      // The record of the same slug, from the section's own folder, is its
      // record whatever number a renumbering outline gave the section since.
      if (record.slug !== os.slug) {
        refuseReasons.push(`${where}: VERIFICATION.json is the record of section ${record.section} (${record.slug}) — run 'pensmith verify ${os.n}'`);
        continue;
      }
      // Refuse-gate: a section verify did not pass, or any blocking verdict,
      // whatever the status says.
      const gate = verificationGate(record, where);
      refuseReasons.push(...gate.reasons);
      for (const w of gate.warnings) warn(`WARN: ${w}`);
      if (gate.reasons.length > 0) continue;

      // Staleness: the record must still describe the section.
      const stale = verificationStaleness(record, {
        draftBytes: sec.draftBytes,
        assignedSources: sec.assignedSources,
        bib,
        acknowledgementsSha256: readAcknowledgements(sectionAcknowledgements(os.n, os.slug, opts.paperRoot)).sha256,
        citationStyle,
        knownStyles: SUPPORTED_STYLES,
      });
      if (stale.length > 0) {
        const staleText = stale.map((w) => w.text);
        warn(`WARN: ${where} stale (${staleText.join('; ')}) — re-verifying (Pass 1+3)`);
        // Without a seam a stale section is a re-verify failure: it never
        // escapes unverified. The seam checks the text compile will use.
        const reVerify =
          opts.reVerify ??
          (async () => ({ passed: false, failingCitekeys: [] } as ReVerifyResult));
        const result = await reVerify({ n: os.n, slug: os.slug, draft: sec.draftBytes.toString('utf8'), why: stale });
        for (const w of result.warnings ?? []) warn(`WARN: ${w}`);
        if (!result.passed) {
          const reasons = result.reasons && result.reasons.length > 0
            ? result.reasons
            : [`${where}: staleness re-verify FAILED — ${
              result.failingCitekeys.length > 0 ? result.failingCitekeys.map((ck) => `[@${ck}]`).join(', ') : '(stale, re-verify failed)'}`];
          refuseReasons.push(...reasons);
          recheckRefused.push({ n: os.n, slug: os.slug, draft_sha256: sha256(sec.draftBytes), verification_sha256: read.sha256, reasons });
          continue;
        }
        stalenessResolved.push({
          section: `${os.n} (${os.slug})`,
          why: staleText,
          re_verify_passed: true,
        });
      }
      manifestSections.push({
        n: os.n,
        slug: os.slug,
        draft_sha256: sha256(sec.draftBytes),
        verification_sha256: read.sha256,
        re_verified: stale.length > 0,
      });
    }

    // Refuse: no DRAFT.md is written, so a bad citation never escapes.
    await writeCompileRefusal(opts.paperRoot, recheckRefused);
    if (refuseReasons.length > 0) return refuseFor(refuseReasons);

    // ---- Step 2: concatenate in outline order --------------------------------
    // Keep per-section draft strings so per-boundary smoothing can replace only
    // the adjacent paragraphs without disturbing the rest of each section.
    // A footnote or link label two sections share is written in each
    // section's own form first: Pandoc keeps one definition of a label for
    // the whole paper, so the `[^1]` of two sections would otherwise share
    // one note. Where a table leaves no room for the longer label, or a row
    // of it is indented as a code block is, the paper could not be joined as
    // its sections were verified.
    const labelled = withOwnLabels(loaded.map((s) => ({ n: s.outline.n, text: s.draft })));
    if (labelled.noRoom.length > 0) {
      const reasons = labelled.noRoom.map((r) => {
        const slug = loaded.find((s) => s.outline.n === r.n)?.outline.slug ?? '';
        const why = r.indented
          ? 'on a row indented four or more spaces, which compile reads as a code block and writes no label in, so the label would ' +
            `keep this form there while its definition took the one compile writes for this section (${r.n}-…)`
          : `and the longer label compile would write for this section (${r.n}-…) does not fit its cell: too few spaces end the cell, ` +
            'or a tab or a wide character stands in it';
        return `section ${r.n} (${slug}): line ${r.line} holds the label ${r.label}, which another section uses too, in a table whose columns ` +
          `are set by position, ${why} — give it a label no other section uses, in its definition and wherever the section refers ` +
          `to it, then run 'pensmith verify ${r.n}' and compile again`;
      });
      return refuseFor(reasons);
    }
    const drafts = labelled.texts;

    // ---- Step 3: smooth each boundary between sections ----------------------
    const transitions: TransitionEntry[] = [];
    for (let k = 0; k < drafts.length - 1; k += 1) {
      const left = splitParagraphs(drafts[k] ?? '');
      const right = splitParagraphs(drafts[k + 1] ?? '');
      const li = lastParaIdx(left);
      const ri = firstParaIdx(right);
      if (li === -1 || ri === -1) continue; // empty section → nothing to smooth

      const tailRaw = left[li] ?? '';
      const headRaw = right[ri] ?? '';
      const beforeChars = tailRaw.length + headRaw.length;
      const boundary = `${k + 1}→${k + 2}`;
      // Keep the original prose at this boundary, and say why.
      const reject = (why: string): void => {
        warn(`WARN: boundary ${boundary} smoothing ${why}`);
        transitions.push({ boundary, status: 'rejected', before_chars: beforeChars, after_chars: beforeChars });
      };

      if (!opts.smoothBoundary) {
        transitions.push({ boundary, status: 'skipped', before_chars: beforeChars, after_chars: beforeChars });
        continue;
      }

      // Mask every citation → {{cite_K_M}} BEFORE the model sees the window.
      const tailMask = substitutePlaceholders(tailRaw, k);
      const headMask = substitutePlaceholders(headRaw, k + 1);
      const inputSet = new Set<string>([...placeholderSet(tailMask.masked), ...placeholderSet(headMask.masked)]);

      let smoothed: string;
      try {
        smoothed = await opts.smoothBoundary({
          sectionATitle: loaded[k]?.outline.title ?? '',
          tail: tailMask.masked,
          sectionBTitle: loaded[k + 1]?.outline.title ?? '',
          head: headMask.masked,
        });
      } catch (err) {
        // Smoothing is best-effort prose — a seam error NEVER refuses compile.
        reject(`threw (${err instanceof Error ? err.message : String(err)}) — keeping original prose`);
        continue;
      }

      // The placeholders must come back exactly: any drift rejects the boundary.
      const outputSet = placeholderSet(smoothed);
      if (!setsEqual(inputSet, outputSet)) {
        reject('rejected — citation placeholder set drifted; keeping original prose');
        continue;
      }

      // Split the smoothed output back into rewritten tail + head and restore
      // the real citations (mask maps merged — placeholders are unique across
      // the K / K+1 namespaces).
      const restore = new Map<string, string>([...tailMask.restore, ...headMask.restore]);
      const parts = smoothed.split(/\n\s*\n/);
      const newTail = restorePlaceholders((parts[0] ?? smoothed), restore);
      const newHead = restorePlaceholders(parts.length > 1 ? parts.slice(1).join('\n\n') : '', restore);

      // The model may also have written a citation of its own (`@key`,
      // `(Author, 2020)`): the boundary must cite exactly what it cited before.
      if (!deepEqual(citationFingerprint(`${tailRaw}\n\n${headRaw}`), citationFingerprint(`${newTail}\n\n${newHead}`))) {
        reject('rejected — the smoother changed the citations; keeping original prose');
        continue;
      }
      left[li] = newTail;
      if (newHead.trim().length > 0) right[ri] = newHead;
      drafts[k] = left.join('\n\n');
      drafts[k + 1] = right.join('\n\n');
      transitions.push({ boundary, status: 'smoothed', before_chars: beforeChars, after_chars: newTail.length + newHead.length });
    }

    // Build the compiled manuscript (outline order, one blank line between):
    // the paper title, then each section under its outline title.
    const title = outline.paper_title.trim();
    const head = title ? `# ${title}\n\n` : '';
    let cursor = head.length;
    const spans: SectionSpan[] = [];
    const pieces: string[] = [head];
    for (let i = 0; i < loaded.length; i += 1) {
      const piece = withSectionHeading(normalizeTrailingNewline(drafts[i] ?? ''), loaded[i]!.outline.title);
      const start = cursor;
      const sep = i < loaded.length - 1 ? '\n' : '';
      const block = piece + sep; // piece already ends with one '\n'; sep adds the blank line
      pieces.push(block);
      cursor += block.length;
      spans.push({ n: loaded[i]!.outline.n, slug: loaded[i]!.slug, start, end: cursor });
    }
    const compiled = pieces.join('');

    // Consistency scan (flags only) and citation density (a warning).
    const consistencyWarnings = runConsistencyScan(compiled, spans, { lintHeadings: opts.lintHeadings === true });
    const consistencyEntries: ConsistencyEntry[] = consistencyWarnings.map((w) => ({ detail: w.detail }));

    // The density target: --discipline, else the discipline intake recorded.
    const densityReport = computeCitationDensity(
      loaded.map((s) => ({ n: s.outline.n, slug: s.slug, text: s.draft })),
      opts.discipline ?? readIntake(opts.paperRoot)?.discipline ?? 'default',
    );
    const densityEntries: CitationDensityEntry[] = densityReport.sections.map((d) => ({
      section: `${d.n} (${d.slug})`,
      citations_per_1000_words: Math.round(d.citations_per_1000_words * 10) / 10,
    }));
    for (const w of densityReport.warnings) warn(`WARN: citation density — ${w.detail}`);

    // ---- Step 4: write the manuscript, the report and the manifest ---------
    // A bracketed citation of a work the bibliography does not hold would
    // export as a raw token with no reference, so it refuses here. A
    // narrative `@word` with no entry is text: compile reads the citations
    // through the same function the exporter does.
    const { cites: rendered, unknownCited: missing } = exportCitations(compiled, new Set(bib.entries.keys()));
    if (missing.length > 0) {
      return refuseFor(missing.map((key) => `citation [@${key}] has no entry in .paper/CITATIONS.bib — re-run research or \`pensmith add\` it, then verify`));
    }

    await invalidateExport(opts.paperRoot, warn);
    const draftPath = join(paperDir(opts.paperRoot), 'DRAFT.md');
    await atomicWriteFile(draftPath, compiled);

    const reportPath = join(paperDir(opts.paperRoot), 'COMPILE-REPORT.md');
    const report = renderCompileReport({
      compiled_at: new Date().toISOString(),
      sections_count: loaded.length,
      stale_resolved_count: stalenessResolved.length,
      refuse_reasons: [],
      transitions,
      consistency_flags: consistencyEntries,
      citation_density: densityEntries,
      staleness_resolved: stalenessResolved,
    });
    await atomicWriteFile(reportPath, report);

    // What done checks before it exports: the manuscript, each section's draft
    // and recorded verdicts, and the bibliography entry of each work the
    // export renders (every one is in CITATIONS.bib, or compile refused above).
    await writeCompileManifest(opts.paperRoot, {
      $schemaVersion: 1,
      compiled_at: new Date().toISOString(),
      draft_sha256: sha256(Buffer.from(compiled, 'utf8')),
      sections: manifestSections,
      bib_entries: manifestBibEntries(citedKeys(rendered), bib),
      bib_sha256: bibFileSha256(bibText),
    });

    return {
      refused: false,
      draftPath,
      reportPath,
      sectionsCount: loaded.length,
      staleResolvedCount: stalenessResolved.length,
    };
  });
}

export default runCompile;
