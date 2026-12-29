// bin/lib/export-gate.ts — what done checks before anything is exported.
//
// The export is bound to the bytes a gated compile produced and to the
// verdicts behind them, and the citations of the exact text being exported
// are checked again:
//
//   1. runExportBlockingGate — the compiled .paper/DRAFT.md, each section's
//      DRAFT.md and VERIFICATION.json, and each cited CITATIONS.bib entry must
//      match .paper/COMPILE-MANIFEST.json, the outline must hold the sections
//      compile used, and each section's recorded verdicts must pass the same
//      gate compile applies. Placeholder text never passes.
//   2. recheckExportText — Pandoc's reading compared with the grammar's
//      (verify/pandoc-reading.ts), Pass 1, and Pass 3 unless the caller just
//      ran it, on the text being exported, against CITATIONS.bib as it is
//      now. A quotation Pandoc prints that the grammar did not read, a work
//      retracted since verify, an acknowledgement withdrawn, or a registry
//      that cannot be reached (offline: UNRESOLVED) blocks the export; a
//      warning no section's record gave (a new expression of concern, a
//      quotation whose source text can no longer be read) is reported.
//
// Neither --raw nor --yolo skips either step.

import { join } from 'node:path';
import { PaperLinkError, readFileGuardedSync, readFileOrNullSync } from './atomic-write.js';
import { paperDir, sectionAcknowledgements, sectionDraft, sectionVerificationRecord } from './paths.js';
import { readOutline } from './outline-read.js';
import { readCompileManifest, type ManifestSection } from './compile-manifest.js';
import { isPlaceholderText } from './placeholder.js';
import { isOfflineMode } from './network-mode.js';
import { withFreshRetractionStatus } from './http.js';
import { parseBibForPass1, pass1CitedKeys, readBibText, type Bib } from './verify/pass1.js';
import { readAcknowledgements, type Acknowledgement } from './verify/acknowledgements.js';
import { styleForChecks } from './citation-style.js';
import { checkCitationsAndQuotes } from './verify/check-text.js';
import type { CrossCheck, PandocReading } from './verify/pandoc-reading.js';
import { blockingReasons, citationWarnings, isBlockingVerdict, TEXT_VERDICTS, uncheckedQuoteWarning } from './verify/verdict-rows.js';
import {
  bibEntryHashes,
  readVerificationRecord,
  sha256,
  UNCHECKED_QUOTE,
  verificationGate,
  type ReadVerification,
  type VerificationRecord,
} from './verify/verification-record.js';

export interface ExportBlock {
  blocked: boolean;
  reasons: string[];
  /** What passes but must not look clean (quotations with no citation or no source text, acknowledged retractions, expressions of concern). */
  warnings: string[];
  /** How many quotations could not be checked against their source text: a count of its own, since it is not read back out of a warning's words. */
  uncheckedQuotes: number;
  /**
   * Every reason here is one that only a registry's answer can clear: nothing
   * in the paper has to change, and the same check made again may pass.
   */
  retryOnly: boolean;
  /**
   * The numbers of the sections whose text the other reasons are about, in
   * order; null when that is not certain for one of them.
   */
  sections: number[] | null;
}

/** A section the manifest lists: its DRAFT.md bytes and recorded verdicts, or why they could not be read. */
interface SectionInputs {
  section: ManifestSection;
  draft: { bytes: Buffer } | { error: string };
  record: ReadVerification;
}

type SectionRef = Pick<ManifestSection, 'n' | 'slug'>;

const RECOMPILE = "run 'pensmith compile' again";

/** The bytes at `path`, or why they could not be read. */
function readBytes(path: string): { bytes: Buffer } | { error: string } {
  try {
    return { bytes: readFileGuardedSync(path) };
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    return { error: (err as NodeJS.ErrnoException).code ?? String(err) };
  }
}

function readSection(paperRoot: string, s: ManifestSection): SectionInputs {
  return {
    section: s,
    draft: readBytes(sectionDraft(s.n, s.slug, paperRoot)),
    record: readVerificationRecord(sectionVerificationRecord(s.n, s.slug, paperRoot)),
  };
}

/** The bibliography (`bibText`, else .paper/CITATIONS.bib; none is an empty library), or why it could not be read. */
async function readBib(paperRoot: string, bibText?: string): Promise<Bib | { error: string }> {
  try {
    return await parseBibForPass1(bibText ?? readBibText(paperRoot) ?? '');
  } catch (err) {
    return { error: `.paper/CITATIONS.bib could not be read (${err instanceof Error ? err.message : String(err)})` };
  }
}

/**
 * Whether the compiled draft (`compiled`: its bytes, else read from
 * .paper/DRAFT.md) may be exported: it is the one the last gated compile
 * wrote, from sections and a bibliography (`bibText`, else read from
 * .paper/CITATIONS.bib) that have not changed since, and every section's
 * recorded verdicts pass. Deterministic and offline; never throws, except to refuse a link out of .paper/.
 */
export async function runExportBlockingGate(paperRoot: string, compiled?: Buffer, bibText?: string): Promise<ExportBlock> {
  const reasons: string[] = [];
  const warnings: string[] = [];
  let uncheckedQuotes = 0;
  // The reasons a section's own files give, and that section: any other reason leaves the sections uncertain.
  const failing = new Set<number>();
  let inSections = 0;
  const blocked = (): ExportBlock => ({
    blocked: reasons.length > 0, reasons, warnings, uncheckedQuotes,
    // What is read here is on disk: asking a registry again changes none of it.
    retryOnly: false,
    sections: inSections === reasons.length ? [...failing].sort((a, b) => a - b) : null,
  });

  const draftPath = join(paperDir(paperRoot), 'DRAFT.md');
  const bytes = compiled ?? readFileOrNullSync(draftPath);
  if (bytes === null) {
    reasons.push("no compiled draft at .paper/DRAFT.md — run 'pensmith compile' first");
    return blocked();
  }
  // Placeholder text (PENSMITH_NO_LLM) is not a paper, whatever the verdicts say.
  if (isPlaceholderText(bytes.toString('utf8'))) {
    reasons.push('.paper/DRAFT.md is placeholder text (PENSMITH_NO_LLM), not a draft');
  }

  const read = readCompileManifest(paperRoot);
  if (!read.ok) {
    reasons.push(`.paper/DRAFT.md was not produced by a gated compile (${read.why}) — ${RECOMPILE}`);
    return blocked();
  }
  const manifest = read.manifest;
  if (sha256(bytes) !== manifest.draft_sha256) {
    reasons.push(`.paper/DRAFT.md changed after compile, and an edit to the compiled draft is never verified — make the change in its section, then verify that section and ${RECOMPILE}`);
  }

  // The outline must still hold exactly the sections compile used.
  let outlineSections: Array<{ n: number; slug: string }> = [];
  const outline = readOutline(paperRoot);
  if (outline.ok) outlineSections = outline.outline.sections;
  else reasons.push(`the outline cannot be checked against the compile (${outline.detail}) — ${RECOMPILE}`);
  const listed = (xs: ReadonlyArray<{ n: number; slug: string }>): string =>
    xs.slice().sort((a, b) => a.n - b.n).map((s) => `${s.n}-${s.slug}`).join(', ');
  if (outlineSections.length > 0 && listed(outlineSections) !== listed(manifest.sections)) {
    reasons.push(`the outline's sections (${listed(outlineSections)}) are not the ones compiled (${listed(manifest.sections)}) — ${RECOMPILE}`);
  }

  const sections = manifest.sections.map((s) => readSection(paperRoot, s));
  for (const { section: s, draft, record } of sections) {
    const where = `section ${s.n} (${s.slug})`;
    const before = reasons.length;
    const counted = (): void => {
      if (reasons.length === before) return;
      failing.add(s.n);
      inSections += reasons.length - before;
    };
    if ('error' in draft) {
      reasons.push(`${where}: DRAFT.md could not be read (${draft.error}) — ${RECOMPILE}`);
    } else {
      if (isPlaceholderText(draft.bytes.toString('utf8'))) {
        reasons.push(`${where}: DRAFT.md is placeholder text (PENSMITH_NO_LLM), not a draft`);
      }
      if (sha256(draft.bytes) !== s.draft_sha256) {
        reasons.push(`${where}: DRAFT.md changed after compile — verify it ('pensmith verify ${s.n}') and ${RECOMPILE}`);
      }
    }
    if (!record.ok) {
      reasons.push(`${where}: its recorded verdicts are ${record.problem === 'missing' ? 'missing' : `unreadable (${record.detail})`} — run 'pensmith verify ${s.n}' and ${RECOMPILE}`);
      counted();
      continue;
    }
    if (record.sha256 !== s.verification_sha256) {
      reasons.push(`${where}: VERIFICATION.json changed after compile — ${RECOMPILE}`);
    }
    // The same gate compile applies, on the record compile accepted.
    const gate = verificationGate(record.record, where);
    reasons.push(...gate.reasons);
    warnings.push(...gate.warnings);
    uncheckedQuotes += gate.uncheckedQuotes;
    counted();
  }

  const bib = await readBib(paperRoot, bibText);
  if ('error' in bib) {
    reasons.push(bib.error);
    return blocked();
  }
  const now = bibEntryHashes(Object.keys(manifest.bib_entries), bib);
  for (const [key, hash] of Object.entries(manifest.bib_entries)) {
    if (now[key] !== hash) reasons.push(`the CITATIONS.bib entry for [@${key}] changed after compile — verify the sections that cite it and ${RECOMPILE}`);
  }
  return blocked();
}

/** The keys each section's draft cites; null for a draft that cannot be read. */
function sectionCitations(paperRoot: string, sections: readonly SectionRef[]): Array<{ section: SectionRef; cites: Set<string> | null }> {
  return sections.map((s) => {
    const draft = readBytes(sectionDraft(s.n, s.slug, paperRoot));
    return { section: s, cites: 'bytes' in draft ? new Set(pass1CitedKeys(draft.bytes.toString('utf8'))) : null };
  });
}

/**
 * The sections that hold what `rows` block, by the keys their drafts cite, or
 * null when that is not certain: text typed as a citation has no key, a draft
 * cannot be read, no draft cites the key, or a quotation's work is cited by
 * several sections, of which only one may hold the quotation.
 */
function sectionsOf(paperRoot: string, sections: readonly SectionRef[], rows: ReadonlyArray<{ citekey: string; verdict: string; quoteId?: string }>): number[] | null {
  const cited = sectionCitations(paperRoot, sections);
  const out = new Set<number>();
  for (const row of rows) {
    if (TEXT_VERDICTS.has(row.verdict) || cited.some((s) => s.cites === null)) return null;
    const citing = cited.filter((s) => s.cites!.has(row.citekey));
    if (citing.length === 0 || (row.quoteId !== undefined && citing.length > 1)) return null;
    for (const s of citing) out.add(s.section.n);
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The acknowledgements that apply to `text` as a whole: a retracted work's
 * acknowledgement counts only when every section citing it acknowledged it,
 * since each acknowledgement covers its own section.
 */
function paperAcknowledgements(paperRoot: string, sections: readonly SectionRef[]): Acknowledgement[] {
  // A missing draft cites nothing; the manifest check refuses it anyway.
  const perSection = sectionCitations(paperRoot, sections).map(({ section: s, cites }) => ({
    cites: cites ?? new Set<string>(),
    acks: readAcknowledgements(sectionAcknowledgements(s.n, s.slug, paperRoot)).acknowledgements,
  }));
  const out: Acknowledgement[] = [];
  const keys = new Set(perSection.flatMap((s) => [...s.cites]));
  for (const key of keys) {
    const citing = perSection.filter((s) => s.cites.has(key));
    const acked = citing.map((s) => s.acks.filter((a) => a.citekey === key));
    if (acked.every((a) => a.length > 0)) out.push(...acked.flat());
  }
  return out;
}

/** The warnings the sections' records already gave: each work's verdict, and each quotation that had no source text. */
function reportedBySections(paperRoot: string, sections: readonly SectionRef[]): { verdicts: Set<string>; uncheckedQuotes: Set<string> } {
  const verdicts = new Set<string>();
  const uncheckedQuotes = new Set<string>();
  for (const s of sections) {
    const read = readVerificationRecord(sectionVerificationRecord(s.n, s.slug, paperRoot));
    const record: VerificationRecord | null = read.ok ? read.record : null;
    for (const c of record?.citations ?? []) verdicts.add(`${c.citekey}\u0000${c.verdict}`);
    for (const q of record?.quotes ?? []) if (UNCHECKED_QUOTE.has(q.verdict)) uncheckedQuotes.add(q.quote_id);
  }
  return { verdicts, uncheckedQuotes };
}

/**
 * Pass 1, and Pass 3 unless `pass3` is false (the caller already ran it on
 * these bytes), on the exact text being exported, against CITATIONS.bib as it
 * is now (`bibText`, else read). The manifest's sections, their drafts and
 * their records are read here, at the time of the check, not taken from an
 * earlier read: a section edited since then is checked as it is now. A
 * blocking verdict is a reason to refuse the export. What passes but must not
 * look clean, and that no section's record reported (a work under an
 * expression of concern since verify, a quotation whose source text can no
 * longer be read), is a warning. `pandoc` says whether Pandoc's reading of
 * the text was compared with the grammar's (`missing`: Pandoc is not
 * installed), and `reading` is that reading. An unexpected failure of the check throws: nothing is
 * exported, and it is not a verdict.
 */
export async function recheckExportText(
  paperRoot: string,
  text: string,
  opts: { pass3?: boolean; label?: string; bibText?: string } = {},
): Promise<ExportBlock & { pandoc?: CrossCheck['status']; reading?: PandocReading }> {
  const label = opts.label ?? 'the exported text';
  const bib = await readBib(paperRoot, opts.bibText);
  if ('error' in bib) return { blocked: true, reasons: [bib.error], warnings: [], uncheckedQuotes: 0, retryOnly: false, sections: null };
  const manifest = readCompileManifest(paperRoot);
  const sections = manifest.ok ? manifest.manifest.sections : [];
  const acknowledgements = paperAcknowledgements(paperRoot, sections);
  // The last check before an export reads each work's retraction status from
  // the registry, not from an earlier run's cached answer; a retraction that
  // answer held is kept when the registry gives none.
  const checked = await withFreshRetractionStatus(() => checkCitationsAndQuotes(text, { bib, acknowledgements, style: styleForChecks(paperRoot), pass3: opts.pass3 !== false }));
  const blocking = [...checked.pass1, ...checked.pass3].filter((r) => isBlockingVerdict(r.verdict));
  // What a registry's silence left unchecked is not sent to `verify`: this check asks again itself.
  const silent = (r: (typeof blocking)[number]): boolean => 'retryable' in r && r.retryable === true;
  const reasons = blockingReasons(blocking.map((r) => ('retryReason' in r && r.retryReason !== undefined ? { ...r, reason: r.retryReason } : r)), label);
  const retryOnly = blocking.length > 0 && blocking.every(silent);
  const failing = sectionsOf(paperRoot, sections, blocking.filter((r) => !silent(r)));
  if (reasons.length > 0 && isOfflineMode() && checked.pass1.some((r) => r.verdict === 'UNRESOLVED')) {
    reasons.push('done checks every citation against the registries before it exports, and the network is off (offline / --dry-run) — run it with network access');
  }
  const reported = reportedBySections(paperRoot, sections);
  const warnings = citationWarnings(checked.pass1.filter((r) => !reported.verdicts.has(`${r.citekey}\u0000${r.verdict}`)), label);
  const unchecked = checked.pass3.filter((r) => UNCHECKED_QUOTE.has(r.verdict) && !reported.uncheckedQuotes.has(r.quoteId));
  if (unchecked.length > 0) {
    warnings.push(`${uncheckedQuoteWarning(label, unchecked.length)}: ${unchecked.map((r) => `[@${r.citekey}] "${r.quoteSnippet}"`).join('; ')}`);
  }
  return { blocked: reasons.length > 0, reasons, warnings, uncheckedQuotes: unchecked.length, retryOnly, sections: failing, pandoc: checked.pandoc, reading: checked.reading };
}
