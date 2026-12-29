// bin/cli/done.ts — `pensmith done` verb entrypoint (DONE-01 / DONE-03 / DONE-09).
//
// THIN ORCHESTRATOR — delegates to bin/lib/* (runPass4, runPlagiarism,
// scoreHonesty, exportDraft). Both tiers run this same path: the skill runs
// the `done` step the engine issues.
//
// stdout-only (no console.*, so stdout carries only what the verb prints, as
// in compile.ts and the other verbs).
//
// DONE-09 export-confirmation gate is the SOLE escape valve reconciling the
// Core Value ("every citation supports its claim") with VRFY-07 (advisory Pass
// 2/4 never auto-block). Without the gate the Core Value would force compile/
// export to block automatically. The gate ALWAYS prompts (generic confirm even
// when clean — PRD §7.9), shows a per-issue summary when UNSUPPORTED / orphan /
// plagiarism issues exist, and ONLY --yolo skips it. The answer defaults to no.
// With no terminal to ask in, done keeps the audit (.paper/gates/export.json),
// exits 3 with the pending decision as JSON, and takes the answer back through
// `pensmith gate answer <ref> export|cancel`, which exports those same bytes.
//
// Exports go to the exporter's DISTINCT export dir (default `.paper/export/`),
// never over the source DRAFT.md. The format defaults to docx when Pandoc is
// installed and to md otherwise; an explicit docx/pdf that cannot be made is
// refused. A failed export (ExportError) writes nothing and does not mark the
// paper done: a refusal exits 2, a crashed tool exits 1.

import { defineCommand } from 'citty';
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { runPass4, renderPass4Section, type Pass4Result } from '../lib/verify/pass4.js';
import { runPass3 } from '../lib/verify/pass3.js';
import { parseBibForPass1, readBibText, type Bib } from '../lib/verify/pass1.js';
import { extractQuotes, uncreditedQuotes } from '../lib/quote-extractor.js';
import { unjudgedClaimRows, type Pass2Result, type Pass2Verdict } from '../lib/verify/pass2.js';
import { PLAGIARISM_SKIPS, QUOTATIONS_ONLY_NOTE, runPlagiarism, renderPlagiarismSection, searchedNothingForQuotations, type PlagiarismResult } from '../lib/plagiarism.js';
import { decideGptzeroConsent, gptzeroConsentStage, keepGptzeroConsent, HONESTY_SKIPS, scoreHonesty, renderHonestyReport, renderHonestySkipped, type HonestySkip } from '../lib/honesty.js';
import {
  EXPORT_FORMATS,
  exportDraft,
  ExportError,
  exportProblem,
  formatUnavailable,
  markRefusal,
  pandocRefusal,
  runHumanizer,
  type ExportFailureKind,
  type ExportFormat,
  type ExportOptions,
} from '../lib/exporter.js';
import { paperDir, paperFinalFile, paperFinalStagedFile, sectionFolderName, projectRoot } from '../lib/paths.js';
import { recordIssuedGate } from '../lib/actions/trace.js';
import { gateWords } from '../lib/actions/types.js';
import { takesOneStep } from '../lib/actions/one-step.js';
import { canAskForApproval, chosenInDialog, closeGate, gateStillApplies, openGate, readGate, stopForAnswer, type GateRecord } from '../lib/gates.js';
import { consentBinding, exportBinding } from '../lib/gate-binding.js';
import { isOfflineMode } from '../lib/network-mode.js';
import { currentCompileSha256, readCompileManifest } from '../lib/compile-manifest.js';
import { capturedByOf, recordApproval } from '../lib/approvals.js';
import { resolveCitationStyle } from '../lib/citation-style.js';
import { isPandocPresent } from '../lib/ecosystem-presence.js';
import { atomicWriteFile, PaperLinkError, readdirOrNullSync, readFileGuardedSync, readFileOrNullSync, removePath } from '../lib/atomic-write.js';
import { confirmOrNo, type PromptQuestion } from '../lib/prompts.js';
import { printRefusal, type ArgumentChecks } from '../lib/section-slug.js';
import { insideClaudeCode, yoloEstablished } from '../lib/host.js';
import {
  citedKeys,
  findCitations,
  findRawCitations,
  findUnparseableCitations,
  headingsOf,
  type Citation,
} from '../lib/citation-grammar.js';
import { EXIT_ERROR, EXIT_REFUSED } from '../lib/exit-codes.js';
import { readOutline } from '../lib/outline-read.js';
import { isPlaceholderText } from '../lib/placeholder.js';
import { recheckExportText, runExportBlockingGate, type ExportBlock } from '../lib/export-gate.js';
import { NO_PANDOC_WARNING } from '../lib/verify/pandoc-reading.js';
import { canonicalJson, readVerificationRecord, sha256 } from '../lib/verify/verification-record.js';
import { readExportRecord, writeExportRecord } from '../lib/export-record.js';
import { printableLine, quotations } from '../lib/verify/verdict-rows.js';
import { field, QUESTION_CAPS } from '../lib/actions/show.js';
import { gapsOnRecord, relativeToPaper } from '../lib/actions/roles.js';
import { isEngineSlug } from '../lib/actions/attention.js';
import { NOT_JUDGED } from '../lib/host.js';
import { sectionGaps } from '../lib/paths.js';
import {
  findingLines, findingWords, gapWords, uncitedWords, unjudgedWords, unsearchedWords, unsupportedWords, webWords,
  type FindingEntries, type NotJudgedWhy, type SectionGaps,
} from '../lib/export-findings.js';

// ---------------------------------------------------------------------------
// DONE-09 gate-issue collection
// ---------------------------------------------------------------------------

export interface GateIssues {
  /** Pass-2 rows whose verdict is UNSUPPORTED. */
  unsupported: Pass2Result[];
  /** Pass-2 claims nobody judged (UNCLEAR): no model answered, or the section, its sources or pensmith changed after verify. Claim support is not checked for them, which is not clean. */
  claimsUnjudged: number;
  /** Pass-4 paragraphs carrying at least one HIGH-confidence orphan claim. */
  orphanClaims: Pass4Result[];
  /** The orphan claims in those paragraphs, added up. */
  orphanClaimCount: number;
  /** Those claims' sentences, each with its section's title when the draft shows it. */
  uncited: Array<{ section?: string; sentence: string }>;
  /** Why the claims nobody judged were not. */
  claimsUnjudgedWhy: NotJudgedWhy;
  /** What the drafts left out for want of a source: information, never an issue. */
  gaps: SectionGaps[];
  /** Plagiarism results that returned at least one match URL. */
  plagiarismHits: PlagiarismResult[];
  /** Phrases the plagiarism check could not search: it is incomplete, not clean. */
  plagiarismUnchecked: number;
  /** The check searched nothing because the text is quotations, which it does not search: it did not run, which is not clean. */
  plagiarismQuotationsOnly: boolean;
  /**
   * What passed but must not look clean: a quotation no source text could
   * check, an unattributed one, an acknowledged retraction, an expression of
   * concern, the notice that Pandoc is missing. Worded as done prints them.
   */
  warnings: string[];
  /** How many quotations could not be checked against their source text (each is also among the warnings). */
  quotationsNotChecked: number;
  /** True iff ANY of the buckets is non-empty, or the claim or plagiarism check is incomplete, or a warning stands. */
  hasIssues: boolean;
}

/** Whether `issues` holds any of the advisory checks' own findings, which the warnings are not. */
function hasAdvisoryIssues(issues: Omit<GateIssues, 'hasIssues'>): boolean {
  return issues.unsupported.length > 0 || issues.claimsUnjudged > 0 || issues.orphanClaims.length > 0 ||
    issues.plagiarismHits.length > 0 || issues.plagiarismUnchecked > 0 || issues.plagiarismQuotationsOnly;
}

/** What the gate issues are collected from: the advisory checks' results and what passed with a warning. */
export interface GateInputs {
  pass2Results: Pass2Result[];
  pass4Results: Pass4Result[];
  plagiarismResults: PlagiarismResult[];
  plagiarismQuotationsOnly?: boolean;
  warnings?: readonly string[];
  quotationsNotChecked?: number;
  /** The draft Pass 4 read, whose headings name each sentence's section. */
  draftMd?: string;
  gaps?: readonly SectionGaps[];
}

/**
 * The title of the section each paragraph of `draftMd` stands in, the
 * paragraphs split as Pass 4 splits them and the headings read as compile and
 * the exporter read them.
 */
function paragraphSections(draftMd: string): Array<string | undefined> {
  const titles = headingsOf(draftMd).filter((h) => h.level === 2 && h.text !== '');
  const ends = [...Array.from(draftMd.matchAll(/\n{2,}/g), (gap) => gap.index), draftMd.length];
  return ends.map((end) => titles.filter((h) => h.start < end).at(-1)?.text.replace(/[ \t]*\{[^{}]*\}$/, ''));
}

/** The sentences Pass 4 counts as orphan claims (R8: HIGH and uncited). */
function uncitedSentences(results: readonly Pass4Result[], draftMd: string): GateIssues['uncited'] {
  const sections = paragraphSections(draftMd);
  return results.flatMap((r) => r.claims
    .filter((c) => c.confidence === 'HIGH' && c.isOrphan && typeof c.sentence === 'string')
    .map((c) => {
      const section = sections[r.paragraphIndex];
      return { ...(section === undefined ? {} : { section }), sentence: c.sentence };
    }));
}

/** Why the claims nobody judged were not, when one reason covers them all. */
function notJudgedWhy(rows: readonly Pass2Result[]): NotJudgedWhy {
  if (rows.length === 0) return null;
  if (rows.every((r) => r.rationale.startsWith(NOT_JUDGED))) return 'no-model-here';
  return rows.every((r) => r.rationale === CHANGED_AFTER_VERIFY) ? 'changed' : null;
}

/**
 * Bucket the three advisory inputs into the DONE-09 gate issue set. Pure,
 * deterministic, never throws:
 *   - UNSUPPORTED  ← Pass2Result.verdict === 'UNSUPPORTED'
 *   - not judged   ← Pass2Result.verdict === 'UNCLEAR' (no model answered, or
 *                    the section, its sources or pensmith changed after verify)
 *   - orphan       ← Pass4Result.orphanCount > 0
 *   - plagiarism   ← PlagiarismResult.matches.length > 0, a phrase not searched,
 *                    or nothing searched because the text is quotations
 *   - warnings     ← what passed but must not look clean (done's `warnings`)
 * hasIssues is true when any bucket is non-empty: a check that did not run
 * is reported, never read as clean.
 */
export function collectGateIssues(input: GateInputs): GateIssues {
  const unsupported = (input.pass2Results ?? []).filter((r) => r.verdict === 'UNSUPPORTED');
  const unjudged = (input.pass2Results ?? []).filter((r) => r.verdict === 'UNCLEAR');
  const claimsUnjudged = unjudged.length;
  const orphanClaims = (input.pass4Results ?? []).filter((r) => r.orphanCount > 0);
  const plagiarismHits = (input.plagiarismResults ?? []).filter(
    (r) => Array.isArray(r.matches) && r.matches.length > 0,
  );
  const orphanClaimCount = orphanClaims.reduce((sum, r) => sum + r.orphanCount, 0);
  const plagiarismUnchecked = (input.plagiarismResults ?? []).filter((r) => r.skipped !== undefined).length;
  const plagiarismQuotationsOnly = input.plagiarismQuotationsOnly === true;
  const warnings = [...(input.warnings ?? [])];
  const quotationsNotChecked = input.quotationsNotChecked ?? 0;
  const found = {
    unsupported, claimsUnjudged, orphanClaims, orphanClaimCount, plagiarismHits, plagiarismUnchecked, plagiarismQuotationsOnly,
    warnings, quotationsNotChecked,
    uncited: uncitedSentences(orphanClaims, input.draftMd ?? ''),
    claimsUnjudgedWhy: notJudgedWhy(unjudged),
    gaps: [...(input.gaps ?? [])],
  };
  return { ...found, hasIssues: hasAdvisoryIssues(found) || warnings.length > 0 || quotationsNotChecked > 0 };
}

// ---------------------------------------------------------------------------
// DONE-09 export-confirmation gate
// ---------------------------------------------------------------------------

export interface DoneGateResult {
  exported?: boolean;
  gateSkipped?: boolean;
}

/** How many entries of each list the terminal prints before its prompt. */
const LISTED_AT_TERMINAL = 3;

/** The entries behind the counts of `issues`, as findingLines lists them. */
function findingEntries(issues: GateIssues): FindingEntries {
  return {
    unsupported: issues.unsupported.map((r) => ({ citekey: r.citekey, sentence: r.claimSentence })),
    uncited: issues.uncited,
    web: issues.plagiarismHits.map((r) => ({ phrase: r.phrase, pages: r.matches })),
  };
}

/** One kind of finding at the terminal: its count in words, the lines listed, and how many of its `entries` are not. */
function writeFindings(words: string, lines: readonly string[], entries: number): void {
  process.stdout.write(`  - ${words}:\n`);
  for (const line of lines) process.stdout.write(`      ${line}\n`);
  if (entries > lines.length) process.stdout.write(`      (and ${entries - lines.length} more)\n`);
}

/**
 * Print what the confirmation asks the user to look at, BEFORE approve().
 * What passed with a warning comes first, under a heading of its own: those
 * are not advisory findings, and "advisory only" is said of the findings alone.
 * The claims the drafts left out are information, under a heading of their own.
 */
function writeGateSummary(issues: GateIssues): void {
  if (issues.warnings.length > 0) {
    process.stdout.write('pensmith done: passed, but not checked or with a warning:\n');
    for (const w of issues.warnings) process.stdout.write(`  - ${printableLine(w)}\n`);
  }
  if (issues.gaps.length > 0) {
    process.stdout.write(`pensmith done: ${gapWords(issues.gaps)}:\n`);
    for (const g of issues.gaps) process.stdout.write(`  - section ${g.section}: ${g.file}\n`);
  }
  if (!hasAdvisoryIssues(issues)) return;
  process.stdout.write('pensmith done: to review before you export:\n');
  const entries = findingEntries(issues);
  const lines = findingLines(entries, { entries: LISTED_AT_TERMINAL, pages: 1 }, field);
  if (issues.unsupported.length > 0) {
    writeFindings(unsupportedWords(issues.unsupported.length), lines.unsupported, entries.unsupported.length);
  }
  if (issues.claimsUnjudged > 0) {
    process.stdout.write(`  - ${unjudgedWords(issues.claimsUnjudged, issues.claimsUnjudgedWhy)}, so they are not shown to be supported\n`);
  }
  if (issues.orphanClaimCount > 0) {
    writeFindings(uncitedWords(issues.orphanClaimCount), lines.uncited, entries.uncited.length);
  }
  if (issues.plagiarismHits.length > 0) {
    writeFindings(webWords(issues.plagiarismHits.length), lines.web, entries.web.length);
  }
  if (issues.plagiarismUnchecked > 0) {
    process.stdout.write(`  - ${unsearchedWords(issues.plagiarismUnchecked)}, so the plagiarism check does not show the paper is clean\n`);
  }
  if (issues.plagiarismQuotationsOnly) {
    process.stdout.write(`  - the ${QUOTATIONS_ONLY_NOTE}, so it does not show the paper is clean\n`);
  }
  process.stdout.write('These are advisory only — review before confirming export.\n');
}

/**
 * The DONE-09 export-confirmation gate. Accepts the three advisory result sets
 * directly (the locked Wave-0 export-gate test shape), an injectable approver
 * (so tests pass a deterministic approve()), and the --yolo flag.
 *
 *   - yolo === true  → { gateSkipped: true }; approve() is NEVER called.
 *   - otherwise      → collectGateIssues; if hasIssues, print the per-issue
 *                      summary FIRST; then ALWAYS call approve() (generic
 *                      confirm even on a clean paper, PRD §7.9):
 *                        approve() === false → { exported: false }
 *                        approve() === true  → { exported: true }
 *
 * Never throws beyond the injected approver's own behavior (the --yolo path
 * never touches approve, so a throwing approver there is a test guard only).
 */
export async function runDoneGate(input: GateInputs & {
  yolo: boolean;
  approve: () => Promise<boolean>;
}): Promise<DoneGateResult> {
  if (input.yolo === true) {
    return { gateSkipped: true };
  }
  const issues = collectGateIssues(input);
  if (issues.hasIssues || issues.gaps.length > 0) {
    writeGateSummary(issues);
  }
  // ALWAYS call approve() in the non-yolo path — generic confirm even when the
  // paper is clean (PRD §7.9). The approver is the SOLE export decision.
  const approved = await input.approve();
  return { exported: approved === true };
}

// ---------------------------------------------------------------------------
// DONE-01 whole-paper Pass 4 helper
// ---------------------------------------------------------------------------

/**
 * Run the whole-paper Pass 4 orphan audit on the compiled `.paper/DRAFT.md`
 * (DONE-01). Reads the draft via paperDir; a missing draft yields [] (the
 * caller surfaces the missing-draft error separately). runPass4 is deterministic
 * and offline under PENSMITH_NO_LLM=1 (CI path). Never throws, except to refuse
 * a link out of .paper/.
 */
export async function runWholePaperPass4(paperRoot: string): Promise<Pass4Result[]> {
  const draftMd = readFileOrNullSync(join(paperDir(paperRoot), 'DRAFT.md'), 'utf8');
  if (draftMd === null) return [];
  try {
    return await runPass4(draftMd, { n: 0 });
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    // Advisory — a Pass-4 failure must never crash the export.
    return [];
  }
}

// ---------------------------------------------------------------------------
// UNCONDITIONAL export blocking gate (bin/lib/export-gate.ts)
// ---------------------------------------------------------------------------

// The export is bound to the bytes the last gated compile wrote and to the
// sections' recorded verdicts (runExportBlockingGate), and the citations of
// the exact text being exported are checked again (recheckExportText).
// Neither --raw nor --yolo skips them: --yolo skips only the advisory export
// confirmation.
export { runExportBlockingGate, type ExportBlock } from '../lib/export-gate.js';

// ---------------------------------------------------------------------------
// readSectionPass2Issues — the FAIL-SAFE section Pass-2 UNSUPPORTED/UNCLEAR reader (HIGH-3)
// ---------------------------------------------------------------------------

// PINNED Pass-2 table contract (HIGH-3). The SINGLE writer of this shape is
// bin/lib/verify/pass2.ts renderPass2Section — if that writer ever changes its
// table header or its bolded-verdict cell convention, the desync MUST be caught
// here (the parser fails safe rather than silently dropping UNSUPPORTED rows).
//   header:        | Citekey | Claim Sentence | Verdict | Rationale |
//   verdict cell:  **<VERDICT>**  (e.g. **UNSUPPORTED**)
//   empty section: _(no citations to judge)_
const PASS2_HEADING = '## Pass-2';
const PASS2_TABLE_HEADER = '| Citekey | Claim Sentence | Verdict | Rationale |';
const PASS2_EMPTY_MARKER = '_(no citations to judge)_';
const VALID_VERDICTS: ReadonlySet<string> = new Set([
  'SUPPORTED',
  'PARTIAL',
  'UNSUPPORTED',
  'UNCLEAR',
]);

/** Build the synthetic fail-safe sentinel row for an unparseable Pass-2 table. */
function unparseableSentinel(sectionName: string): Pass2Result {
  return {
    citekey: '<unparseable>',
    claimSentence: `Pass-2 table in ${sectionName}/VERIFICATION.md could not be parsed — failing safe`,
    verdict: 'UNSUPPORTED',
    rationale: 'parser/writer contract desync',
    evidence: '',
  };
}

/**
 * Parse the ## Pass-2 table out of ONE section VERIFICATION.md and return the
 * UNSUPPORTED rows it carries, and the UNCLEAR ones (claims no model judged).
 * FAIL-SAFE (HIGH-3):
 *   - NO `## Pass-2` heading at all → return [] (nothing to report — clean).
 *   - the `_(no citations to judge)_` empty marker → return [] (clean).
 *   - heading present + header matches the pinned contract + rows parse →
 *     return the UNSUPPORTED and UNCLEAR rows (filtering out SUPPORTED/PARTIAL).
 *   - heading present but the header does NOT match the pinned contract, OR a
 *     data row cannot be split into the expected 4 cells → return a synthetic
 *     `<unparseable>` UNSUPPORTED sentinel so hasIssues becomes true and the
 *     gate REQUIRES confirmation. NEVER a silent clean for a present-but-
 *     unparseable table.
 */
function parseSectionPass2(md: string, sectionName: string): Pass2Result[] {
  // Locate the ## Pass-2 heading line. Absent → clean (nothing to report).
  const lines = md.split(/\r?\n/);
  let headingIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if ((lines[i] ?? '').startsWith(PASS2_HEADING)) {
      headingIdx = i;
      break;
    }
  }
  if (headingIdx === -1) return []; // absent Pass-2 section = clean

  // Slice the body of the Pass-2 section: from the heading to the next `## ` or EOF.
  const body: string[] = [];
  for (let i = headingIdx + 1; i < lines.length; i++) {
    if ((lines[i] ?? '').startsWith('## ')) break;
    body.push(lines[i] ?? '');
  }
  const bodyText = body.join('\n');

  // Explicit empty-section marker → clean.
  if (bodyText.includes(PASS2_EMPTY_MARKER)) return [];

  // The Pass-2 section is present but non-empty. Find the pinned header row.
  const headerLineIdx = body.findIndex((l) => l.trim() === PASS2_TABLE_HEADER);
  if (headerLineIdx === -1) {
    // Heading present but the pinned 4-column header is missing → fail safe.
    return [unparseableSentinel(sectionName)];
  }

  // Data rows start AFTER the header + the dashed separator line.
  const sepIdx = headerLineIdx + 1;
  const sep = (body[sepIdx] ?? '').trim();
  if (!/^\|[\s|:-]+\|$/.test(sep)) {
    // The separator is missing/malformed → fail safe (shape desync).
    return [unparseableSentinel(sectionName)];
  }

  const out: Pass2Result[] = [];
  for (let i = sepIdx + 1; i < body.length; i++) {
    const raw = (body[i] ?? '').trim();
    if (raw.length === 0) continue; // blank line ends the table body
    if (!raw.startsWith('|')) break; // non-table content ends the table
    // Split a GFM table row into its cells. A 4-column table yields 4 inner
    // cells once the leading/trailing empty splits are dropped.
    const cells = raw
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length !== 4) {
      // A row that does not parse into the expected 4 cells → fail safe.
      return [unparseableSentinel(sectionName)];
    }
    const [citekey, claimSentence, verdictCell, rationale] = cells as [
      string,
      string,
      string,
      string,
    ];
    // The verdict cell is bolded: **<VERDICT>**. Strip the ** markers.
    const verdict = verdictCell.replace(/\*\*/g, '').trim();
    if (!VALID_VERDICTS.has(verdict)) {
      // A verdict cell that is not one of the four enum values → fail safe.
      return [unparseableSentinel(sectionName)];
    }
    if (verdict === 'UNSUPPORTED' || verdict === 'UNCLEAR') {
      out.push({
        citekey,
        claimSentence,
        verdict: verdict as Pass2Verdict,
        rationale,
        evidence: '',
      });
    }
  }
  return out;
}

/** Why a claim of a section that changed after verify is not judged. */
const CHANGED_AFTER_VERIFY = 'changed after verify; compile re-checked its citations and quotations, not its claims';

/**
 * The claims of a section's current DRAFT.md as claims nobody judged. Used for
 * a section compile re-checked: it did so with Pass 1 and Pass 3 only, so the
 * Pass-2 rows recorded by verify describe a text or a bibliography that has
 * changed since, and what they say of support is not read. A draft that
 * cannot be read counts as one claim (the export gate refuses it first).
 */
function changedSectionClaims(draftPath: string, entry: string): Pass2Result[] {
  const draft = readFileOrNullSync(draftPath, 'utf8');
  if (draft !== null) return unjudgedClaimRows(draft, CHANGED_AFTER_VERIFY);
  return [{
    citekey: '<unreadable>',
    claimSentence: `${entry}/DRAFT.md could not be read`,
    verdict: 'UNCLEAR',
    rationale: CHANGED_AFTER_VERIFY,
    evidence: '',
  }];
}

/**
 * The ## Pass-2 UNSUPPORTED and UNCLEAR rows of each section, as
 * Pass2Result[], for the export confirmation's UNSUPPORTED and not-judged
 * buckets. They are read from the advisory
 * part of the section's recorded verdicts (VERIFICATION.json), so deleting
 * rows from the rendered VERIFICATION.md hides nothing; a section with no
 * record is read from its VERIFICATION.md. A record that cannot be read gives
 * the fail-safe sentinel. A section the compile manifest marks as re-checked
 * (changed after verify) is not read from its record: each claim of its
 * current draft is one that nobody judged.
 *
 * Defensive on I/O ONLY: a missing sections dir or an unreadable report is
 * SKIPPED (contributes nothing for that section) and never throws (a link out
 * of .paper/ is refused, not skipped). This is
 * DISTINCT from the fail-safe in parseSectionPass2: missing/absent = clean;
 * present-but-unparseable = a synthetic UNSUPPORTED issue.
 */
export function readSectionPass2Issues(paperRoot: string): Pass2Result[] {
  const sectionsDir = join(paperDir(paperRoot), 'sections');
  // The outline's sections only: a folder the outline no longer names is not
  // part of the paper. Without an outline, every section folder is read.
  const outline = readOutline(paperRoot);
  const entries = outline.ok
    ? outline.outline.sections.map((s) => sectionFolderName(s.n, s.slug, paperRoot))
    : (readdirOrNullSync(sectionsDir) ?? []); // no sections dir → nothing to report
  const manifest = readCompileManifest(paperRoot);
  const reChecked = new Set(
    manifest.ok ? manifest.manifest.sections.filter((s) => s.re_verified).map((s) => sectionFolderName(s.n, s.slug, paperRoot)) : [],
  );
  const out: Pass2Result[] = [];
  for (const entry of entries) {
    if (reChecked.has(entry)) {
      out.push(...changedSectionClaims(join(sectionsDir, entry, 'DRAFT.md'), entry));
      continue;
    }
    const record = readVerificationRecord(join(sectionsDir, entry, 'VERIFICATION.json'));
    if (record.ok) {
      out.push(...parseSectionPass2(record.record.advisory_markdown, entry));
      continue;
    }
    if (record.problem === 'unreadable') {
      out.push(unparseableSentinel(entry));
      continue;
    }
    const vPath = join(sectionsDir, entry, 'VERIFICATION.md');
    const md = existsSync(vPath) ? readFileOrNullSync(vPath, 'utf8') : null;
    if (md === null) continue; // missing or unreadable → skip (I/O defensive only)
    out.push(...parseSectionPass2(md, entry));
  }
  return out;
}

// ---------------------------------------------------------------------------
// GATE-04 reCheckFinalMd — re-verify the humanized FINAL.md before export
// ---------------------------------------------------------------------------

/** The citations of `md` that are not Pandoc citations: raw identifiers and broken brackets. */
function nonPandocCitations(md: string, cites: readonly Citation[]): string[] {
  return [...findRawCitations(md, cites), ...findUnparseableCitations(md, cites)].map((c) => c.raw)
    .concat(uncreditedQuotes(md, cites).map((q) => q.text));
}

/** The entries of `after` left once each entry of `before` has matched one of them: what `after` adds. */
function addedEntries(after: readonly string[], before: readonly string[]): string[] {
  const left = [...before];
  return after.filter((x) => {
    const i = left.indexOf(x);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
}

/** Each quotation Pass 3 reads in `md`, with the work it is attributed to ('' for none). */
function quotationSpans(md: string, cites: readonly Citation[]): string[] {
  return extractQuotes(md, cites).map((q) => `${q.citekey}\u0000${q.text}`);
}

/** A quotation span (quotationSpans) as people read it. */
function describeQuotation(span: string): string {
  const [key, text] = span.split('\u0000') as [string, string];
  return key === '' ? `no citation "${text.slice(0, 40)}"` : `[@${key}] "${text.slice(0, 40)}"`;
}

/**
 * Re-verify the humanized FINAL.md immediately before export (GATE-04).
 *
 * (a) Citation diff: the keys FINAL.md cites, in any Pandoc form, MUST equal
 *     the keys draftMd cites, and FINAL.md must not add a citation typed as
 *     text or a broken one. Any add/drop/swap is a HARD block.
 * (b) Humanize runs on protected text: every citation must be written as
 *     DRAFT.md writes it (prefix and locator included), in the same order,
 *     with none left out even when its key is cited elsewhere; every
 *     quotation must be word for word in DRAFT.md and attributed to the
 *     same work. A citation or quotation the humanizer changed, separated
 *     from its citation, or swapped with another claim's is a HARD block,
 *     whether or not the source's text can be read: Pass 3 below can only
 *     check a quotation against a source it can read. The order check also
 *     refuses sentences the humanizer reordered (the safe direction). It
 *     cannot see a citation moved to the neighbouring sentence with the order
 *     kept: the protected-text humanizer must keep each citation in its
 *     sentence.
 * (c) Pass-3 quote re-check on finalMd against the whole CITATIONS.bib, not
 *     only the works the draft cites, so a quote moved onto another work is
 *     still checked; an absent or empty bib is an empty library. Any
 *     NOT_FOUND quote is a HARD block. Each source is read again for this
 *     check, so FINAL.md is checked against the source as it is now.
 *
 * Never throws, except to refuse a link out of .paper/. Returns { passed: boolean; reason: string }.
 */
export async function reCheckFinalMd(
  finalMd: string,
  draftMd: string,
  bibPath: string,
): Promise<{ passed: boolean; reason: string }> {
  // Step (a): the citation diff runs first, so its reason is the one reported.
  const finalCites = findCitations(finalMd);
  const draftCites = findCitations(draftMd);
  const finalKeys = new Set(citedKeys(finalCites));
  const draftKeys = new Set(citedKeys(draftCites));

  const added = [...finalKeys].filter((k) => !draftKeys.has(k));
  const dropped = [...draftKeys].filter((k) => !finalKeys.has(k));
  const addedRaw = addedEntries(nonPandocCitations(finalMd, finalCites), nonPandocCitations(draftMd, draftCites));

  if (added.length > 0 || dropped.length > 0 || addedRaw.length > 0) {
    const parts: string[] = [];
    if (added.length > 0) parts.push(`added: [${added.join(', ')}]`);
    if (dropped.length > 0) parts.push(`dropped: [${dropped.join(', ')}]`);
    if (addedRaw.length > 0) parts.push(`added text that is not a [@key] citation: [${addedRaw.join(', ')}]`);
    return {
      passed: false,
      reason: `citekey-set mismatch after humanization — ${parts.join('; ')}`,
    };
  }

  // Step (b): the citations and quotations themselves, span for span.
  const draftRaw = draftCites.map((c) => c.raw);
  const finalRaw = finalCites.map((c) => c.raw);
  const rewritten = addedEntries(finalRaw, draftRaw);
  const droppedRaw = addedEntries(draftRaw, finalRaw);
  if (rewritten.length > 0) {
    return {
      passed: false,
      reason: `a citation in the humanized FINAL.md is not written as in .paper/DRAFT.md: ${rewritten.join(', ')} (DRAFT.md has ${droppedRaw.join(', ') || 'no other'})`,
    };
  }
  // A citation left out, though its key is still cited elsewhere: the claim it backed has no source now.
  if (droppedRaw.length > 0) {
    return {
      passed: false,
      reason: `the humanized FINAL.md dropped ${droppedRaw.join(', ')}, which .paper/DRAFT.md cites there, so a claim lost its source`,
    };
  }
  // The same citations in another order: one claim now carries another's source.
  const moved = finalRaw.findIndex((raw, i) => raw !== draftRaw[i]);
  if (moved !== -1) {
    return {
      passed: false,
      reason: `the citations in the humanized FINAL.md are not in the order .paper/DRAFT.md has them (citation ${moved + 1} is ${finalRaw[moved]}, ` +
        `where DRAFT.md has ${draftRaw[moved]}), so a claim may now carry another claim's source`,
    };
  }
  const changedQuotes = addedEntries(quotationSpans(finalMd, finalCites), quotationSpans(draftMd, draftCites));
  if (changedQuotes.length > 0) {
    const unattributed = changedQuotes.some((q) => q.startsWith('\u0000')) ? ' (UNATTRIBUTED where it has no citation)' : '';
    return {
      passed: false,
      reason: `a quotation in the humanized FINAL.md is not word for word in .paper/DRAFT.md, attributed to the same work${unattributed}: ${changedQuotes.map(describeQuotation).join('; ')}`,
    };
  }

  // Step (c): Pass-3 quote re-check only when the citations match.
  // Missing or unreadable: read as an empty library.
  const bibText = (existsSync(bibPath) ? readFileOrNullSync(bibPath, 'utf8') : null) ?? '';

  // Read as Pass 1 reads it: the raw fields hold an arXiv ID, which citation-js drops.
  let bib: Bib;
  try {
    bib = await parseBibForPass1(bibText);
  } catch {
    // Unparseable bib → skip-clean (no DOIs to check against).
    return { passed: true, reason: '' };
  }

  let pass3Results;
  try {
    pass3Results = await runPass3(finalMd, bib.entries, bib.fields);
  } catch (err) {
    // GATE-04 FAIL-CLOSED: an unexpected runPass3 error is NOT a clean pass.
    // We already have a valid bibliography here, so an exception is unexpected
    // (not a "nothing to do" case like the bib-parse catch above). Fail closed so
    // a humanizer-introduced NOT_FOUND quote that also triggers a runPass3 bug
    // cannot silently escape the gate. Log to stderr and block export.
    process.stderr.write(
      `pensmith done: the quote re-check of FINAL.md failed unexpectedly (${
        err instanceof Error ? err.message : String(err)
      }) — blocking export (fail-closed verifier gate).\n`,
    );
    return {
      passed: false,
      reason: `Pass-3 re-check threw unexpectedly: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  const notFound = pass3Results.filter((r) => r.verdict === 'NOT_FOUND');
  if (notFound.length > 0) {
    const detail = notFound.map((r) => `[@${r.citekey}] "${r.quoteSnippet}"`).join('; ');
    return {
      passed: false,
      reason: `Pass-3 quote NOT_FOUND in humanized FINAL.md: ${detail}`,
    };
  }

  return { passed: true, reason: '' };
}

// ---------------------------------------------------------------------------
// doneCommand — the thin orchestrator (DONE-01 + DONE-02 + DONE-03 + DONE-04/05
//               + DONE-06/07/08 + DONE-09)
// ---------------------------------------------------------------------------

const VALID_FORMATS: ReadonlySet<string> = new Set(EXPORT_FORMATS);

/** The export confirmation. It defaults to no: exporting needs an explicit yes. */
export const EXPORT_CONFIRM_QUESTION = {
  id: 'export-confirm',
  kind: 'confirm',
  label: 'Export the paper?',
  default: false,
} as const satisfies PromptQuestion;

/**
 * The one-line question the export confirmation asks. What the checks found
 * is named kind by kind; a check that did not run (claims no model judged,
 * phrases not searched, a text that is only quotations) is named, and so is
 * what passed with a warning (a quotation no source text could check, the
 * notice that Pandoc is missing): the line then never says that nothing was
 * found.
 */
function pendingExportSummary(issues: GateIssues, format: string, source: string): string {
  const findings = findingWords({ unsupported: issues.unsupported.length, uncited: issues.orphanClaimCount, web: issues.plagiarismHits.length });
  const unchecked: string[] = [];
  if (issues.claimsUnjudged > 0) unchecked.push(` ${unjudgedWords(issues.claimsUnjudged, issues.claimsUnjudgedWhy)}.`);
  if (issues.plagiarismUnchecked > 0) unchecked.push(` ${unsearchedWords(issues.plagiarismUnchecked)}.`);
  if (issues.plagiarismQuotationsOnly) unchecked.push(` The ${QUOTATIONS_ONLY_NOTE}.`);
  const warned = issues.warnings.length > 0 || issues.quotationsNotChecked > 0;
  const head = findings.length > 0
    ? ` To review first: ${findings.join('; ')}.`
    : unchecked.length > 0 ? '' : warned ? ' The checks of claims and copied text found nothing else to review.' : ' The checks found nothing to review.';
  // Said first among the rest, so that no cut of a long line takes it.
  const n = issues.quotationsNotChecked;
  const read = n > 0 ? `${quotations(n)} could not be checked against ${n === 1 ? 'its' : 'their'} source text; read` : 'Read';
  const left = gapWords(issues.gaps);
  return `Export ${source} as ${format}?${head}${warned ? ` ${read} the warnings before you answer.` : ''}${unchecked.join('')}${left === null ? '' : ` ${left}.`}`;
}

/** The claims the drafts of the outline's sections left out, as their GAPS.md files record them. */
function exportGaps(paperRoot: string): SectionGaps[] {
  const outline = readOutline(paperRoot);
  if (!outline.ok) return [];
  return outline.outline.sections.flatMap(({ n, slug }) => {
    const gaps = gapsOnRecord(paperRoot, n, slug);
    if (gaps === null) return [];
    // A folder name pensmith could not have made is text someone typed, and is not repeated.
    const file = isEngineSlug(slug) ? relativeToPaper(paperRoot, sectionGaps(n, slug, paperRoot)) : `GAPS.md in the folder of section ${n}`;
    return [{ section: n, claims: gaps.count, file }];
  });
}

const EXPORT_PENDING = 'export-confirmation';

/**
 * What a question shows, to compare with another: a fact an earlier build did
 * not keep stands as what that build knew (no warning, no quotation counted),
 * so a question that only lacks a field is the same question.
 */
function shownFacts(extra: Record<string, unknown> | undefined): string {
  const issues = (extra?.['issues'] ?? {}) as Record<string, unknown>;
  return canonicalJson({
    ...extra,
    issues: { plagiarism_quotations_only: false, quotations_not_checked: 0, ...issues },
    warnings: extra?.['warnings'] ?? [],
  });
}

/** How many result pages of one phrase the question keeps. */
const KEPT_PAGES = 3;

/**
 * What each count of the advisory issues stands for, kept with the question
 * so that it can be shown: at most as many entries as the question lists,
 * each cut to the length it shows. A kind with nothing has no key.
 */
function exportFound(issues: GateIssues): Record<string, unknown> {
  const { unsupported, uncited, web } = findingEntries(issues);
  const kept = <T, U>(entries: readonly T[], render: (entry: T) => U): U[] => entries.slice(0, QUESTION_CAPS.shownEntries).map(render);
  return {
    ...(unsupported.length > 0
      ? { unsupported_claims: kept(unsupported, (c) => ({ citekey: field(c.citekey), sentence: field(c.sentence) })) }
      : {}),
    ...(uncited.length > 0
      ? { uncited_sentences: kept(uncited, (s) => ({ ...(s.section === undefined ? {} : { section: field(s.section) }), sentence: field(s.sentence) })) }
      : {}),
    ...(web.length > 0
      ? {
        web_pages: kept(web, (w) => ({
          phrase: field(w.phrase),
          pages: w.pages.slice(0, KEPT_PAGES).map(field),
          more: Math.max(0, w.pages.length - KEPT_PAGES),
        })),
      }
      : {}),
    ...(issues.claimsUnjudged > 0 ? { claims_not_judged_why: issues.claimsUnjudgedWhy } : {}),
  };
}

/**
 * What the export decision shows: the advisory issues to review, and the
 * warnings of what passed but must not look clean. Printed as part of one JSON
 * line when there is no terminal to ask in; nothing is exported, and the
 * user's answer comes back through `pensmith gate answer <ref> export|cancel`.
 */
function exportShown(issues: GateIssues): Record<string, unknown> {
  const found = exportFound(issues);
  return {
    needs_confirmation: true,
    issues: {
      unsupported: issues.unsupported.map((r) => r.citekey),
      claims_not_judged: issues.claimsUnjudged,
      orphan_claims: issues.orphanClaimCount,
      plagiarism_hits: issues.plagiarismHits.map((r) => r.phrase.replace(/\s+/g, ' ').slice(0, 80)),
      plagiarism_not_checked: issues.plagiarismUnchecked,
      plagiarism_quotations_only: issues.plagiarismQuotationsOnly,
      quotations_not_checked: issues.quotationsNotChecked,
    },
    // What passed but must not look clean, in the words done prints it in.
    warnings: issues.warnings,
    ...(Object.keys(found).length > 0 ? { found } : {}),
    ...(issues.gaps.length > 0 ? { gaps: issues.gaps } : {}),
  };
}

/**
 * What done keeps with a pending export confirmation, so the answering run
 * audits nothing again. A kept audit is used only when it fits: the
 * confirmation counts each orphan-claim entry's `orphanCount`, and the report
 * written after the export reads each of its `claims` for a `rationale`. done
 * writes both in every entry, so an entry without them is not one it wrote.
 */
const ExportAuditSchema = z.object({
  pass4Results: z.array(z.object({
    orphanCount: z.number(),
    claims: z.array(z.object({ rationale: z.string().optional() }).passthrough()),
  }).passthrough()),
  plagiarismResults: z.array(z.object({
    phrase: z.string(),
    matches: z.array(z.string()),
    skipped: z.enum(PLAGIARISM_SKIPS).optional(),
  }).strict()),
  honestyReport: z.string(),
  /**
   * Why the audit has no GPTZero score, or null when it has one. An audit kept
   * by an earlier build has no such field: why it has no score is unknown.
   */
  honestySkip: z.enum(HONESTY_SKIPS).nullable().optional(),
  /**
   * That the plagiarism check searched nothing because the text is quotations
   * (searchedNothingForQuotations). An audit kept by an earlier build has no
   * such field, and its plagiarismResults are what it knew.
   */
  plagiarismQuotationsOnly: z.boolean().optional(),
  humanized: z.boolean(),
}).strict();

/** The audit as done builds it. The schema checks what is read of each Pass 4 result (its orphanCount and its claims) and keeps the rest as it was. */
interface ExportAudit extends Omit<z.infer<typeof ExportAuditSchema>, 'pass4Results' | 'plagiarismResults'> {
  pass4Results: Pass4Result[];
  plagiarismResults: PlagiarismResult[];
}

const CONSENT_PENDING = 'gptzero-consent';

/**
 * The GPTZero consent as a kept question. An answer given to it (from the
 * dialog inside Claude Code, or with `gate answer` in a terminal) is kept for
 * the paper, and only "send" is recorded as an approval. Inside Claude Code an
 * unanswered consent stops the run: the question is kept and `waits` names it.
 * In a terminal nothing is kept here, since done asks at its own prompt.
 */
async function settleConsentQuestion(
  paperRoot: string,
  run: { score: boolean | undefined; compile: string; draftMd: string; args: GateRecord['args'] },
): Promise<{ waits?: string; given?: boolean }> {
  let held = readGate(paperRoot, 'gptzero-consent');
  // With no key, a kept answer, --no-score or no network, there is nothing to ask.
  if (gptzeroConsentStage(paperRoot, { score: run.score, offline: isOfflineMode() }) !== 'ask') {
    if (held) await closeGate(paperRoot, 'gptzero-consent');
    return {};
  }
  const binding = consentBinding(run.compile);
  if (held && !gateStillApplies(held, binding)) held = null;
  const inside = insideClaudeCode();
  // Inside Claude Code only what the dialog's hook recorded is the user's word.
  // Another answer is dropped with its record, or it would be passed on for ever.
  if (inside && held?.answer && capturedByOf(held) !== 'hook') held = null;
  if (held?.answer) {
    const send = held.answer.options[0] === 'send';
    if (send) await recordApproval(paperRoot, { gate: 'gptzero-consent', ref: held.ref, options: ['send'], capturedBy: capturedByOf(held) });
    await keepGptzeroConsent(paperRoot, send);
    await closeGate(paperRoot, 'gptzero-consent');
    if (!send) process.stdout.write('pensmith done: nothing is sent to GPTZero, and you will not be asked again for this paper.\n');
    return { given: send };
  }
  if (!inside) return {};
  const words = run.draftMd.split(/\s+/).filter((w) => w !== '').length;
  const record = held ?? await openGate(paperRoot, {
    gate: 'gptzero-consent',
    args: run.args,
    summary: 'Send the paper text to GPTZero for an AI-likelihood score?',
    options: ['do-not-send', 'send'],
    default: ['do-not-send'],
    binding,
    payload: { words },
    shown: { pending: CONSENT_PENDING, extra: {} },
  });
  stopForAnswer(
    'pensmith done: sending the paper text to GPTZero needs your consent. Nothing was sent or exported.',
    record,
    CONSENT_PENDING,
    {},
  );
  return { waits: record.ref };
}

/** Skip reasons `--score` overturns: the user had not consented, or had said no. */
const CONSENT_SKIPS: ReadonlySet<HonestySkip | null> = new Set<HonestySkip | null>(['no-consent', 'declined']);

/** Build the whole-paper `.paper/VERIFICATION.md` report body (a SOURCE
 *  artifact, NOT written into the distinct export dir). */
function buildVerificationReport(
  honestyReport: string,
  plagiarismResults: PlagiarismResult[],
  plagiarismQuotationsOnly: boolean,
  pass4Results: Pass4Result[],
): string {
  return [
    '# Paper Verification (done)',
    '',
    '## Honesty',
    '',
    honestyReport,
    '',
    renderPlagiarismSection(plagiarismResults, { quotationsOnly: plagiarismQuotationsOnly }),
    '',
    renderPass4Section(pass4Results),
    '',
  ].join('\n');
}

/**
 * Report an export that failed or was refused (`lead` comes before the
 * message) and set the exit code: a tool that crashed is an error, anything
 * else a refusal.
 */
function reportExportFailure(err: ExportError, lead: string): { ok: false; exportFailed: ExportFailureKind } {
  process.stdout.write(`pensmith done: ${lead}${err.message} Nothing was exported.\n`);
  for (const d of err.details) process.stdout.write(`  ${d.replace(/\n/g, '\n  ')}\n`);
  process.exitCode = err.kind === 'tool-failed' ? EXIT_ERROR : EXIT_REFUSED;
  return { ok: false, exportFailed: err.kind };
}

/** The words `done` refuses before it reads anything (a dry run asks the same). */
export const argumentChecks: ArgumentChecks = {
  refusals: (args) =>
    args['score'] === true && insideClaudeCode()
      ? 'pensmith done: inside Claude Code, consent to send the text to GPTZero is taken only from your own answer in the question dialog, ' +
        'so --score is refused here and nothing was read, sent or written. Without it, done asks for your consent first.'
      : null,
};

/**
 * A question `done` asks at its own prompt while the loop runs it is one the
 * stream hands out inside Claude Code, so its line goes into ACTIONS.log as
 * the loop's own lines do.
 */
async function traceAsked(paperRoot: string, args: Record<string, unknown>, gate: 'export' | 'gptzero-consent'): Promise<void> {
  if (takesOneStep(args)) await recordIssuedGate(paperRoot, gate);
}

/**
 * The closing line of a refused export: what the reader does next. Null when
 * the reasons already say it (offline, where the way on is network access).
 */
function refusalWayOn(why: Pick<ExportBlock, 'retryOnly' | 'sections'> | undefined): string | null {
  if (why?.retryOnly === true) {
    if (isOfflineMode()) return null;
    return insideClaudeCode()
      ? "Nothing in the paper has to change: a registry did not answer. In a few minutes, type /pensmith again or ask Claude for the next step, and 'pensmith done' runs again."
      : "Nothing in the paper has to change: a registry did not answer. Run 'pensmith done' again in a few minutes.";
  }
  const sections = why?.sections ?? [];
  const verify = (sections.length > 0 ? sections.map(String) : ['<N>']).map((n) => `'pensmith verify ${n}'`).join(', ');
  return `Fix the cited section(s) — re-run ${verify} then 'pensmith compile' — and try again.`;
}

export const doneCommand = defineCommand({
  meta: {
    name: 'done',
    description: 'Finalize the paper: audit and export with no metadata trace (the humanizer does not run in this version).',
  },
  args: {
    yolo: {
      type: 'boolean',
      description: 'Skip the export confirmation gate.',
      default: false,
    },
    format: {
      type: 'string',
      description: 'Export format: docx | pdf | latex | md (default: docx when Pandoc is installed, otherwise md).',
    },
    raw: {
      type: 'boolean',
      description: 'Skip the humanizer step (it does not run in this version, so the export is the compiled draft either way).',
      default: false,
    },
    score: {
      type: 'boolean',
      description: 'Consent to sending the paper text to GPTZero for the AI-likelihood score (kept for this paper); --no-score skips the score.',
    },
  },
  async run({ args }) {
    const paperRoot = projectRoot();
    const draftPath = join(paperDir(paperRoot), 'DRAFT.md');
    // --yolo counts only when the user typed it: on this command line in a
    // terminal, to /pensmith inside Claude Code.
    const yolo = yoloEstablished(args.yolo === true);
    // Inside Claude Code the flag holds for every run of the session, so an
    // answer already given to the export question (the user's "cancel", or the
    // one `gate answer` has just recorded) is applied to it, not passed over.
    const yoloSkips = (gate: GateRecord): boolean => yolo && !(insideClaudeCode() && gate.answer !== undefined);
    // Consent to send the text to GPTZero is the user's own. Inside Claude Code
    // the session holds the command line, so a --score there is not their word:
    // the run is refused before anything is read, and the dialog asks instead.
    if (printRefusal(argumentChecks.refusals(args, paperRoot))) return { ok: false };

    const draftBytes = readFileOrNullSync(draftPath);
    if (draftBytes === null) {
      process.stdout.write(
        `pensmith done: no compiled draft at ${draftPath} — run 'pensmith compile' first.\n`,
      );
      process.exitCode = EXIT_REFUSED;
      return { ok: false };
    }
    // UNCONDITIONAL export blocking gate, BEFORE any advisory, humanizer or
    // export work, for EVERY done invocation (explicit, bare /pensmith, next),
    // and NOT skipped by --raw or --yolo: the compiled draft must be the one a
    // gated compile wrote, from sections, verdicts and bibliography entries
    // that have not changed since; then every citation and quotation in it is
    // checked again.
    const refuseExport = (heading: string, reasons: readonly string[], why?: Pick<ExportBlock, 'retryOnly' | 'sections'>): { ok: false; blocked: true } => {
      process.stdout.write(`pensmith done: BLOCKED — ${heading}:\n`);
      for (const r of reasons) process.stdout.write(`  - ${r}\n`);
      const wayOn = refusalWayOn(why);
      if (wayOn !== null) process.stdout.write(`${wayOn}\n`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false, blocked: true };
    };

    // One read of the manuscript and of the bibliography: the gate, the
    // checks and the export all use these bytes.
    const draftMd = draftBytes.toString('utf8');
    let bibText: string;
    try {
      bibText = readBibText(paperRoot) ?? '';
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err));
      return refuseExport('export refused (the bibliography cannot be checked)', [`.paper/CITATIONS.bib could not be read (${code})`]);
    }
    const blocking = await runExportBlockingGate(paperRoot, draftBytes, bibText);
    if (blocking.blocked) {
      return refuseExport('export refused (the compiled draft is not what a gated compile produced, a section is unverified, or text is placeholder)', blocking.reasons, blocking);
    }
    for (const w of blocking.warnings) process.stderr.write(`pensmith done: WARN — ${w}.\n`);
    const recheck = await recheckExportText(paperRoot, draftMd, { label: '.paper/DRAFT.md', bibText });
    if (recheck.blocked) {
      return refuseExport('export refused (a citation or quotation in the text being exported does not pass when checked again)', recheck.reasons, recheck);
    }
    // Without Pandoc, what the export prints was not compared with what the
    // verifier read; that must not look like the full check.
    const recheckWarnings = recheck.pandoc === 'missing' ? [...recheck.warnings, NO_PANDOC_WARNING] : recheck.warnings;
    for (const w of recheckWarnings) process.stderr.write(`pensmith done: WARN — ${w}.\n`);
    // The same warnings are part of the export question: stderr alone is not
    // what the user reads before they answer it.
    const exportWarnings = [...blocking.warnings, ...recheckWarnings];
    const quotationsNotChecked = blocking.uncheckedQuotes + recheck.uncheckedQuotes;

    // The format, settled before any audit work: a format that cannot be made
    // here is refused now, not after the user has confirmed the export.
    const requested = typeof args.format === 'string' && args.format.length > 0 ? args.format : undefined;
    if (requested !== undefined && !VALID_FORMATS.has(requested)) {
      process.stdout.write(`pensmith done: unknown export format '${requested}' — use docx, pdf, latex or md.\n`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false };
    }
    // A Markdown export never needs Pandoc, so it is not probed for.
    const pandoc = requested === 'md' ? false : isPandocPresent();
    const format: ExportFormat = (requested as ExportFormat | undefined) ?? (pandoc ? 'docx' : 'md');
    const unavailable = formatUnavailable(format, pandoc, paperDir(paperRoot));
    if (unavailable) {
      process.stdout.write(
        `pensmith done: ${unavailable.reason} Nothing was exported.\n  ${unavailable.remedy}\n`,
      );
      process.exitCode = EXIT_REFUSED;
      return { ok: false };
    }
    // What in the text Pandoc may not be given (an image it would read or
    // fetch, math TeX would run as a command) is refused now too. The
    // exporter checks the text it is given again. The re-check's reading of
    // the draft is the one asked here.
    const pandocRefused = await pandocRefusal(draftMd, format, recheck.reading) ?? markRefusal(draftMd, 'DRAFT.md', recheck.reading);
    if (pandocRefused) return reportExportFailure(pandocRefused, '');

    // The citation style is read now, although only the export uses it. It
    // is the one read of .paper/config.toml every run of done makes, and a
    // config.toml that cannot be read (it links out of the paper) must refuse
    // before the audit searches or scores anything and before the user is
    // asked to confirm, not once they have answered.
    const citation = resolveCitationStyle(paperRoot);

    // The options of an export of `markdown`, kept at `inputPath`: the trial
    // below and the export itself are made from this one, so the trial
    // predicts the export.
    const exportOptions = (inputPath: string, markdown: string): ExportOptions => ({
      inputPath,
      markdown,
      bibText,
      format,
      paperRoot,
      pandocPresent: pandoc,
      style: citation.style,
    });

    // An export confirmation kept from an earlier run without a terminal: its
    // audit is reused (nothing is searched, scored or humanized again), and an
    // answer given through `pensmith gate answer` decides the export. One
    // kept for another draft, bibliography, format or humanized text is
    // dropped, and the audit runs again. --yolo needs no confirmation. So
    // does `--score` for an audit that had no score for want of consent: it
    // is the consent the kept audit asked for, so the audit runs again with it.
    const stagedPath = paperFinalStagedFile(paperRoot);
    // What a confirmation is about, with the hash of the humanized text staged for it.
    const bindingTo = (stagedSha256: string | null, compile: string | null): ReturnType<typeof exportBinding> =>
      exportBinding(draftBytes, bibText, format, args.raw === true, stagedSha256, compile);
    // Whether the confirmation `gate` is about this export, and the audit it kept if so.
    const keptAbout = (gate: GateRecord, compile: string | null): { about: 'unreadable' | 'another' } | { about: 'this'; audit: z.infer<typeof ExportAuditSchema> } => {
      const kept = ExportAuditSchema.safeParse(gate.payload);
      if (!kept.success) return { about: 'unreadable' };
      const staged = existsSync(stagedPath) ? sha256(readFileGuardedSync(stagedPath)) : null;
      return gateStillApplies(gate, bindingTo(staged, compile)) ? { about: 'this', audit: kept.data } : { about: 'another' };
    };
    // The user said no, and nothing of the export is left: the staged humanized
    // text `staged` is dropped, and so is the confirmation.
    const cancel = async (staged: string | null): Promise<{ ok: false }> => {
      process.stdout.write('pensmith done: export cancelled by user.\n');
      process.exitCode = EXIT_REFUSED;
      if (staged !== null) await removePath(staged);
      await closeGate(paperRoot, 'export');
      return { ok: false };
    };

    // A "cancel" kept for this very export is the answer, so the trial below is
    // not made for it: the export is not wanted, and a failure of the trial
    // would hide the answer behind a report that the export failed. The
    // compile is worked out from the files as they are now, as below. An answer
    // for another export, a "yes" and a question not yet answered are left to
    // the run below, which refuses an export that cannot be made before it
    // asks or uses anything kept.
    const keptBefore = readGate(paperRoot, 'export');
    if (keptBefore?.answer !== undefined && !yoloSkips(keptBefore) && keptBefore.answer.options[0] !== 'export') {
      const about = keptAbout(keptBefore, currentCompileSha256(paperRoot));
      if (about.about === 'this') return cancel(about.audit.humanized ? stagedPath : null);
    }
    // What the user chose for this very export in the dialog, not taken in yet, says more than the flag.
    if (yolo && keptBefore !== null && keptBefore.answer === undefined && insideClaudeCode() && chosenInDialog(keptBefore) !== null
      && keptAbout(keptBefore, currentCompileSha256(paperRoot)).about === 'this') {
      process.stderr.write(`pensmith done: the user has answered the export question in the dialog, and that answer counts over --yolo. Nothing was exported. Run \`pensmith ${gateWords(keptBefore.ref)}\`, which takes it in.\n`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false };
    }

    // The export is made once here, before the audit and the question, and
    // thrown away: a refusal only the finished file shows (a character the
    // PDF's TeX cannot set, a path the file carries, a note label used twice)
    // is found now, not after the audit has been spent and the user has
    // answered, which lost the answer. The same check is made again by the
    // export itself. The humanizer does not run in this version, so draftMd
    // is what ships; when it does, the humanized text needs this check too,
    // after reCheckFinalMd.
    const trial = await exportProblem(exportOptions(draftPath, draftMd));
    if (trial) return reportExportFailure(trial, 'export failed — ');

    // The compile is the one the blocking gate above checked the draft against.
    // It is worked out from the paper's files as they are now, not from the
    // bytes read at the start: a draft or bibliography changed while the
    // checks ran leaves no current compile, and the kept answer is not reused.
    const compile = currentCompileSha256(paperRoot);

    // GPTZero consent that waits for the user (inside Claude Code), or that they
    // have given to the kept question, is settled before the audit: nothing is
    // searched or scored under a question still open.
    const consentNow = await settleConsentQuestion(paperRoot, {
      score: typeof args.score === 'boolean' ? args.score : undefined,
      compile: compile ?? '',
      draftMd,
      args: { format, raw: args.raw === true },
    });
    if (consentNow.waits !== undefined) return { ok: false, pending: true, ref: consentNow.waits };

    const keptGate = readGate(paperRoot, 'export');
    let audit: ExportAudit | null = null;
    let answer: boolean | null = null;
    if (keptGate && !yoloSkips(keptGate)) {
      const kept = keptAbout(keptGate, compile);
      if (kept.about === 'unreadable') {
        process.stderr.write('pensmith done: the export confirmation kept earlier cannot be read by this version of pensmith; the audit runs again.\n');
      } else if (kept.about === 'this') {
        // With no reason kept, the audit may have had no score for want of consent.
        const skip = kept.audit.honestySkip;
        // Consent just given to the kept question is later than any answer to the
        // export question, so that one is asked again with the score.
        const consented = consentNow.given === true;
        // An audit made with no key lacks the score for that reason alone.
        const unscored = skip === undefined || CONSENT_SKIPS.has(skip) || (consented && skip === 'no-key');
        if ((consented || (args.score === true && !keptGate.answer)) && unscored) {
          process.stderr.write(`pensmith done: ${args.score === true ? '--score' : 'your answer'} gives the consent the kept audit had no score for; the audit runs again with it.\n`);
        } else {
          audit = {
            ...kept.audit,
            pass4Results: kept.audit.pass4Results as unknown as Pass4Result[],
            plagiarismResults: kept.audit.plagiarismResults as PlagiarismResult[],
          };
          if (keptGate.answer) answer = keptGate.answer.options[0] === 'export';
        }
      } else {
        process.stderr.write('pensmith done: the export confirmation kept earlier was for another draft, bibliography or format; the audit runs again.\n');
      }
    }
    const reused = audit !== null;
    if (keptGate && !reused) await closeGate(paperRoot, 'export');

    // The audit: the whole-paper Pass 4 (orphaned claims), the plagiarism
    // check, the honesty score before humanizing, the humanizer (staged;
    // skipped when none is wired), and the score after.
    if (audit === null) {
      const pass4Results = await runWholePaperPass4(paperRoot);
      const plagiarismResults = await runPlagiarism(draftMd);
      // GPTZero consent, decided once for this run (before and after humanize
      // alike): only with a key, and only with the user's consent, which
      // defaults to no and which --yolo never gives.
      const consent = await decideGptzeroConsent(paperRoot, {
        asking: () => traceAsked(paperRoot, args, 'gptzero-consent'),
        ...(typeof args.score === 'boolean' ? { score: args.score } : {}),
        terminal: canAskForApproval(process.stderr),
      });
      // A question kept from a session is settled by what this run decided at its own prompt.
      if (consent.skip !== 'no-consent') await closeGate(paperRoot, 'gptzero-consent');
      // One disclosure per run: the consent question, or the first score, shows it.
      const scoring = { consentGranted: consent.consent, disclosed: consent.disclosed === true, paperRoot };
      const before = consent.consent ? await scoreHonesty(draftMd, undefined, scoring) : null;
      let humanizedPath: string | null = null;
      let after: Awaited<ReturnType<typeof scoreHonesty>> = null;
      if (args.raw !== true) {
        humanizedPath = await runHumanizer(draftMd, paperRoot);
        if (humanizedPath !== null && before !== null) {
          try {
            after = await scoreHonesty(readFileGuardedSync(humanizedPath, 'utf8'), undefined, scoring);
          } catch (err) {
            if (err instanceof PaperLinkError) throw err;
            after = null;
          }
        }
      }
      // Honesty report: guard the null score explicitly — the skip line names
      // why, never a made-up percent. The audit keeps the reason the report names.
      let honestySkip: HonestySkip | null = null;
      let honestyReport: string;
      if (before === null) {
        honestySkip = consent.skip ?? 'backend-error';
        honestyReport = renderHonestySkipped(honestySkip);
      } else {
        // Why there is no after-score, when there is none.
        const afterMissing = args.raw === true ? 'raw' : humanizedPath === null ? 'not-run' : 'failed';
        honestyReport = renderHonestyReport(before.aiProbability, after?.aiProbability ?? null, before.backend, afterMissing);
      }
      audit = {
        pass4Results,
        plagiarismResults,
        plagiarismQuotationsOnly: searchedNothingForQuotations(draftMd, plagiarismResults),
        honestyReport,
        honestySkip,
        humanized: humanizedPath !== null,
      };
    }
    const { pass4Results, plagiarismResults, honestyReport } = audit;
    const plagiarismQuotationsOnly = audit.plagiarismQuotationsOnly === true;
    const finalPath: string | null = audit.humanized ? stagedPath : null;

    // The humanized text is checked again before export, and a failure blocks
    // it, before the export confirmation. It is skipped only when no humanizer
    // ran. --yolo never skips it: integrity checks are unconditional, and
    // --yolo belongs only to the advisory confirmation below.
    // The humanized text waits under a staging name (runHumanizer); it becomes
    // FINAL.md only once the export succeeds, so a refusal here leaves no mark
    // that the paper was exported. A kept text is checked again too.
    let finalMd: string | null = null;
    let finalBytes: Buffer | null = null;
    if (finalPath !== null) {
      finalBytes = readFileGuardedSync(finalPath);
      finalMd = finalBytes.toString('utf8');
      const refuseHumanized = async <T>(result: T): Promise<T> => {
        await removePath(finalPath);
        await closeGate(paperRoot, 'export');
        return result;
      };
      if (isPlaceholderText(finalMd)) {
        process.stdout.write('pensmith done: BLOCKED — the humanized FINAL.md is placeholder text (PENSMITH_NO_LLM), not a paper.\n');
        process.exitCode = EXIT_REFUSED;
        return refuseHumanized({ ok: false, blocked: true });
      }
      const bibPath = join(paperDir(paperRoot), 'CITATIONS.bib');
      const gate4 = await reCheckFinalMd(finalMd, draftMd, bibPath);
      if (!gate4.passed) {
        process.stdout.write(
          `pensmith done: BLOCKED — FINAL.md failed re-verification: ${gate4.reason}\n`,
        );
        process.exitCode = EXIT_REFUSED;
        return refuseHumanized({ ok: false });
      }
      // FINAL.md is what is exported, so its citations are checked as well
      // (reCheckFinalMd has just run Pass 3 on it). It cites exactly the works
      // DRAFT.md cites, so its warnings are the ones already printed. The
      // sections are read again: one edited since the gate is checked as it is now.
      const finalCheck = await recheckExportText(paperRoot, finalMd, { pass3: false, label: '.paper/FINAL.md', bibText });
      if (finalCheck.blocked) {
        return refuseHumanized(refuseExport('export refused (a citation in the humanized FINAL.md does not pass when checked again)', finalCheck.reasons, finalCheck));
      }
    }

    // The export confirmation. Pass-2 UNSUPPORTED rows, and the claims no
    // model judged, are read from the sections' recorded verdicts: that is
    // what feeds the confirmation.
    const pass2Results = readSectionPass2Issues(paperRoot);

    // What the question says, from what this run found: the advisory issues
    // as they are now (a section's VERIFICATION.md can change while an audit
    // is kept) and the warnings of the checks that passed.
    const gateInputs: GateInputs = {
      pass2Results, pass4Results, plagiarismResults, plagiarismQuotationsOnly,
      warnings: exportWarnings, quotationsNotChecked, draftMd, gaps: exportGaps(paperRoot),
    };
    const issues = collectGateIssues(gateInputs);
    const summary = pendingExportSummary(issues, format, finalPath !== null ? '.paper/FINAL.md' : '.paper/DRAFT.md');
    const shownExtra = exportShown(issues);
    // A kept question is put again as it was kept only while it says what this
    // run found. One an older build kept, or kept before a warning appeared,
    // is not: the user would answer a question that leaves the warning out, so
    // it is put again, with the audit it kept (nothing is searched or scored
    // again), and an export answered under it is not taken.
    const stale = reused && keptGate !== null &&
      (keptGate.summary !== summary || shownFacts(keptGate.shown?.extra) !== shownFacts(shownExtra));
    // The question kept earlier, when it is the one asked now: whoever answers it answers this one.
    const asked = reused && !stale ? keptGate : null;
    if (stale && answer === true) {
      answer = null;
      // Fixed words only: nothing from the draft or a registry. Without it the
      // user sees their answer taken and the same question again.
      process.stderr.write('pensmith done: the export question changed since it was answered, so that answer was not taken and the question is asked again.\n');
    }

    if (answer === false) return cancel(finalPath);
    if (answer === null && !yolo) {
      // With no terminal there is nobody to ask. Keep the audit for the
      // user's answer, report the pending decision and stop; never read stdin
      // for it and never treat silence as a yes.
      if (!canAskForApproval(process.stderr)) {
        const record = asked ?? await openGate(paperRoot, {
          gate: 'export',
          args: { format, raw: args.raw === true },
          summary,
          options: ['export', 'cancel'],
          default: ['cancel'],
          // Bound to the staged bytes checked above, not to the file as it is
          // now: a text changed during the checks is audited again.
          binding: bindingTo(finalBytes === null ? null : sha256(finalBytes), compile),
          payload: audit,
          shown: { pending: EXPORT_PENDING, extra: shownExtra },
        });
        stopForAnswer(
          'pensmith done: exporting needs your confirmation and there is no terminal to ask in. Nothing was exported; the audit is kept until you answer.',
          record,
          EXPORT_PENDING,
          shownExtra,
        );
        return { ok: false, pending: true, ref: record.ref };
      }
      await traceAsked(paperRoot, args, 'export');
      const gateResult = await runDoneGate({
        ...gateInputs,
        yolo: false,
        approve: () => confirmOrNo(EXPORT_CONFIRM_QUESTION),
      });
      if (gateResult.exported !== true) return cancel(finalPath);
    }

    // The approval goes on record, with how it was given, before anything leaves the paper.
    // A confirmation kept earlier was the decision asked, whether `gate answer` or the prompt here answered it.
    await recordApproval(paperRoot, {
      gate: 'export',
      ref: asked?.ref ?? null,
      options: ['export'],
      capturedBy: asked ? capturedByOf(asked) : yolo ? 'yolo' : 'terminal',
      of: sha256(draftBytes),
    });

    // The export, into the exporter's own export folder.

    // The user's chosen citation style, else the discipline preset (read
    // above, before the audit).
    if (citation.warning) process.stderr.write(`pensmith done: WARN — ${citation.warning}\n`);

    // The humanized text exports under FINAL's name, as it will be kept.
    const finalMdPath = paperFinalFile(paperRoot);
    const exported = finalMd ?? draftMd;
    let result: Awaited<ReturnType<typeof exportDraft>>;
    try {
      result = await exportDraft({
        ...exportOptions(finalMd !== null ? finalMdPath : draftPath, exported),
        previousFiles: readExportRecord(paperRoot)?.files ?? {},
      });
    } catch (err) {
      if (!(err instanceof ExportError)) throw err;
      // A file that could not be replaced is a retry once it is closed: the
      // confirmation, its audit and the staged text are kept for it, so the
      // retry asks nothing and sends nothing out again.
      if (err.kind !== 'output-locked') {
        if (finalPath !== null) await removePath(finalPath);
        await closeGate(paperRoot, 'export');
      }
      return reportExportFailure(err, 'export failed — ');
    }
    await closeGate(paperRoot, 'export');
    // A consent still unanswered has nothing left to decide: the paper is out.
    await closeGate(paperRoot, 'gptzero-consent');
    if (result.kept) {
      process.stdout.write(
        `pensmith done: kept ${result.kept.names.join(', ')} from the earlier export in ${result.kept.dir} ` +
          '(pensmith did not write them, or they were changed since it did).\n',
      );
    }
    for (const r of result.recovered) {
      process.stdout.write(
        `pensmith done: an earlier export was stopped part way; the files it had moved aside (${r.names.join(', ')}) are in ${r.dir}.\n`,
      );
    }

    // Write the whole-paper VERIFICATION.md (a SOURCE artifact, not the export dir).
    const verificationPath = join(paperDir(paperRoot), 'VERIFICATION.md');
    await atomicWriteFile(
      verificationPath,
      buildVerificationReport(honestyReport, plagiarismResults, plagiarismQuotationsOnly, pass4Results),
    );

    // The export happened: FINAL.md is the text it shipped (humanized, or the
    // compiled draft itself), and EXPORT.json binds it to the compiled draft
    // it was checked against. The router counts the paper done only while
    // both still match (a recompile moves FINAL.md aside).
    await atomicWriteFile(finalMdPath, exported);
    await writeExportRecord(paperRoot, {
      $schemaVersion: 1,
      exported_at: new Date().toISOString(),
      draft_sha256: sha256(draftBytes),
      final_sha256: sha256(Buffer.from(exported, 'utf8')),
      format,
      humanized: finalMd !== null,
      files: result.files,
    });
    if (finalPath !== null) await removePath(finalPath);

    process.stdout.write(`pensmith done: exported ${result.outputPath} (${citation.style} citations)\n`);
    if (requested === undefined && !pandoc) {
      process.stdout.write(
        'pensmith done: Pandoc is not installed, so the paper was exported as Markdown. Install Pandoc to get a .docx.\n',
      );
    }
    return { ok: true, ...result };
  },
});

export default doneCommand;
