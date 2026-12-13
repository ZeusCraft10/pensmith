// bin/lib/verify/pass4.ts — Pass 4 (per-paragraph orphan-claim audit), advisory (VRFY-06).
//
// Modeled structurally on TWO analogs:
//   - bin/lib/quote-extractor.ts — the deterministic, pure-Node, no-NLP/no-LLM
//     extraction shape (named threshold constants + regex iteration).
//   - bin/lib/verify/freshness.ts — the advisory side-channel shape: this module
//     runs AFTER the blocking verdict (Pass 1 + Pass 3) is frozen and NEVER feeds
//     back into `hasFail` / `status`. runPass4 returns Pass4Result[] ONLY. There
//     is NO hasFail / status reference anywhere in this file by design (VRFY-07;
//     tests/verify-advisory-isolation.test.ts is the structural gate).
//
// CORE DETERMINISM (the load-bearing correctness property, PRD §14):
//   Steps 1-2 (sentence split, claim extraction, orphan detection, orphanCount)
//   are PURE-NODE regex implementing the PINNED rule R1-R8 authored in Plan
//   05-01 Task 1 (the single source of truth from which every
//   tests/fixtures/pass4-orphan.json expected_orphan_count was mechanically
//   derived). Same input -> identical orphan set every time. NO NLP library, NO
//   Date, NO Math.random, NO locale-sensitive collation.
//
// PINNED RULE R1-R8 (copied verbatim from Plan 05-01 Task 1 — do not paraphrase):
//   R1 — Sentence split: split a paragraph on a `.`, `!`, or `?` terminator
//        followed by whitespace OR end-of-string. No NLP, no abbreviation
//        handling (residual abbreviation false-positives are an accepted advisory
//        limitation). Trim each resulting sentence.
//   R2 — In-text citation marker: a citation in any Pandoc form, as the
//        citation grammar reads it (`[@key]`, `[@k, p. 4]`, `[@a; @b]`,
//        `[-@k]`, `@k`). "Has a citation within proximity" = a citation starts
//        within ORPHAN_PROXIMITY_CHARS=500 characters of the sentence's
//        character span inside the paragraph (paragraphs are short, so in
//        practice this is "the paragraph contains a citation").
//   R3 — Rhetorical skip: a sentence ending in `?` is NOT a claim (discarded
//        BEFORE marker counting).
//   R4 — Definition skip: a sentence matching DEFINITION_MARKERS is NOT a claim
//        (discarded BEFORE marker counting).
//   R5 — Length skip: a sentence with word count < CLAIM_MIN_WORDS=8 is NOT a
//        claim. This is a PRE-FILTER applied BEFORE R6 marker counting (same skip
//        stage as R3/R4). A sentence dropped at R5 is never marker-counted and
//        can never be a claim or orphan. Word count is the trimmed sentence split
//        on whitespace (NO stripCites — [@citekey] tokens count as words).
//   R6 — Marker counting: count DISTINCT case-insensitive surface forms matched
//        by CLAIM_MARKERS in the surviving sentence.
//   R7 — Confidence: 0 distinct markers -> NOT a claim (dropped); exactly 1 ->
//        'AMBIGUOUS'; 2+ -> 'HIGH'.
//   R8 — orphanCount (the deterministic, LLM-INDEPENDENT summary number the
//        fixtures assert): count ONLY 'HIGH'-confidence claim sentences with NO
//        in-text citation within proximity (R2). AMBIGUOUS sentences are NEVER
//        counted toward orphanCount regardless of any later LLM Step-3 label.
//
// STEP 3 (advisory edge-case labeling — the ONLY LLM seam):
//   For AMBIGUOUS sentences ONLY, the hash-pinned `orphan-label` prompt is asked
//   for a {claim, definition, UNCLEAR} label. This is purely advisory metadata
//   for the per-claim `label` field; it NEVER changes orphanCount (R8 invariant)
//   and NEVER reclassifies a HIGH claim. It is gated behind the paper's cost
//   cap (checked in complete()) and the PENSMITH_NO_LLM guard — under
//   PENSMITH_NO_LLM=1 (or no ANTHROPIC_API_KEY) Step 3 is skipped entirely, every
//   AMBIGUOUS claim is labeled 'UNCLEAR', and ZERO network calls are made (CI path).

import { complete } from '../anthropic.js';
import { PaperLinkError } from '../atomic-write.js';
import { insideClaudeCode, NOT_JUDGED } from '../host.js';
import { loadPrompt, interpolate } from '../prompt-loader.js';
import { findCitations } from '../citation-grammar.js';
import { promptFenced } from '../untrusted-fence.js';

// ---- Named knob constants (PINNED rule — quote-extractor.ts constant-at-top style).

/** R5 — minimum word count for a sentence to be a candidate claim. */
const CLAIM_MIN_WORDS = 8;

/**
 * R6 — claim marker surface forms. Distinct case-insensitive matches in a
 * surviving sentence drive the R7 confidence: 1 -> AMBIGUOUS, 2+ -> HIGH.
 * Global + case-insensitive so matchAll yields every occurrence for dedup.
 */
const CLAIM_MARKERS =
  /\b(is|are|demonstrates|shows|proves|indicates|suggests|reveals|confirms|establishes|argues|claims|because|therefore|thus|hence|consequently)\b/gi;

/** R4 — definition-style sentences are NOT claims (Pitfall 6 precision guard). */
const DEFINITION_MARKERS = /\b(defined as|refers to|known as)\b/i;

/** R2 — a citation within this many chars of a claim sentence span = cited. */
const ORPHAN_PROXIMITY_CHARS = 500;

/** R1 — sentence boundary: a terminator (. ! ?) followed by whitespace. The
 *  lookbehind keeps the terminal punctuation attached to the preceding
 *  sentence so R3's trailing-`?` test and R6 word counting see it. */
const SENTENCE_BOUNDARY_RE = /(?<=[.!?])\s+/;

// ---- Step-3 LLM constants (advisory edge-case labeling — AMBIGUOUS only) ----

// What the orphan-label call is expected to use, thinking included, for the
// cost-cap check. The output limit is the verify role's: a limit this small would
// cut off the thinking a current model does first.
const EST_OUTPUT_TOKENS = 300;

/** Step-3 advisory label vocabulary (parsed from the orphan-label response). */
type OrphanLabel = 'claim' | 'definition' | 'UNCLEAR';

// ---- Exported result interfaces (from 05-PATTERNS §pass4.ts) ----------------

export interface ExtractedClaim {
  sentence: string;
  startIndex: number;
  endIndex: number;
  /** HIGH = 2+ distinct markers; AMBIGUOUS = exactly 1 (R7). */
  claimConfidence: 'HIGH' | 'AMBIGUOUS';
}

export interface Pass4ClaimResult {
  paragraphIndex: number;
  sentence: string;
  confidence: 'HIGH' | 'AMBIGUOUS';
  isOrphan: boolean;
  label: 'claim' | 'definition' | 'UNCLEAR';
  /** Why an AMBIGUOUS sentence has no label of its own, when no model was asked for one. */
  rationale?: string;
}

export interface Pass4Result {
  paragraphIndex: number;
  totalSentences: number;
  claimsDetected: number;
  /** R8 — HIGH-confidence orphans ONLY; LLM-independent and deterministic. */
  orphanCount: number;
  claims: Pass4ClaimResult[];
}

// ---- Deterministic helpers (pure-Node — no NLP, no LLM) ---------------------

/**
 * R5 word count on the TRIMMED RAW sentence split on whitespace. Deliberately
 * does NOT strip [@citekey] tokens (per the PINNED rule a citekey token counts
 * as one word) — this is the single source of truth for both the extractor and
 * the fixtures' R5 walks.
 */
function wordCount(sentence: string): number {
  return sentence.trim().split(/\s+/).filter(Boolean).length;
}

/**
 * R6 — count DISTINCT case-insensitive CLAIM_MARKERS surface forms in a
 * sentence. "Distinct" = number of unique lower-cased marker matches (e.g.
 * `is` twice -> 1; `proves` + `is` -> 2). Pure regex iteration, deterministic.
 */
function countDistinctMarkers(sentence: string): number {
  const seen = new Set<string>();
  for (const m of sentence.matchAll(CLAIM_MARKERS)) {
    const surface = m[1];
    if (surface) seen.add(surface.toLowerCase());
  }
  return seen.size;
}

/**
 * Split a paragraph into trimmed sentences (R1). Pure regex boundary —
 * terminator followed by whitespace OR end-of-string — with NO NLP and NO
 * abbreviation handling. Empty fragments are dropped.
 */
function splitSentences(para: string): string[] {
  return para
    .split(SENTENCE_BOUNDARY_RE)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * Locate the trusted character span of a sentence inside the paragraph. Uses
 * indexOf from a running cursor so repeated sentences resolve to successive
 * spans (deterministic). Falls back to [0, sentence.length) if not found
 * (whitespace-normalization edge) — span is only used for R2 proximity, which
 * for short paragraphs is "paragraph contains a citation".
 */
function locateSpan(para: string, sentence: string, fromIndex: number): { start: number; end: number } {
  const start = para.indexOf(sentence, fromIndex);
  if (start === -1) return { start: 0, end: sentence.length };
  return { start, end: start + sentence.length };
}

/**
 * R2 — the character offset of every citation inside the paragraph, in any
 * Pandoc form. Used by isOrphan for the ORPHAN_PROXIMITY_CHARS distance test.
 */
function citationOffsets(para: string): number[] {
  return findCitations(para).map((c) => c.start);
}

/**
 * R2/R8 — a HIGH-confidence claim is an orphan when NO citation starts
 * within ORPHAN_PROXIMITY_CHARS of the claim sentence's span, so a paragraph
 * with no citation at all leaves every HIGH claim an orphan. AMBIGUOUS claims
 * are NEVER auto-flagged here and NEVER contribute to orphanCount (R8).
 */
function isOrphan(offsets: number[], claim: ExtractedClaim): boolean {
  if (claim.claimConfidence !== 'HIGH') return false;
  for (const off of offsets) {
    // Distance from the citekey to the nearest edge of the sentence span.
    const distance =
      off < claim.startIndex
        ? claim.startIndex - off
        : off > claim.endIndex
          ? off - claim.endIndex
          : 0;
    if (distance <= ORPHAN_PROXIMITY_CHARS) return false; // cited within proximity
  }
  return true; // no citekey within proximity -> orphan
}

// ---- Public deterministic extraction (Step 1) ------------------------------

/**
 * Deterministic per-paragraph claim extraction implementing the PINNED rule
 * R1-R7 IN ORDER. Returns ONLY sentences that survive the R3/R4/R5 skip stage
 * AND have >=1 distinct marker (R6/R7): 1 -> AMBIGUOUS, 2+ -> HIGH. Pure-Node,
 * no NLP library, no LLM, no Date/Math.random — assert.deepEqual-identical
 * across repeated calls on the same input (VRFY-06 / PRD §14 determinism).
 *
 * CRITICAL ordering: R5 (the 8-word floor) runs BEFORE R6 marker counting, so a
 * sub-8-word sentence is dropped before it can ever be classified HIGH/orphan.
 */
export function extractClaimsFromParagraph(para: string): ExtractedClaim[] {
  const out: ExtractedClaim[] = [];
  let cursor = 0;
  for (const sentence of splitSentences(para)) {
    const { start, end } = locateSpan(para, sentence, cursor);
    cursor = end;

    // --- Skip stage (R3, R4, R5 — all BEFORE R6 marker counting) ---
    if (sentence.endsWith('?')) continue; // R3 rhetorical
    if (DEFINITION_MARKERS.test(sentence)) continue; // R4 definition
    if (wordCount(sentence) < CLAIM_MIN_WORDS) continue; // R5 length floor

    // --- R6 marker counting + R7 confidence (only for survivors) ---
    const markers = countDistinctMarkers(sentence);
    if (markers === 0) continue; // R7: not a claim
    out.push({
      sentence,
      startIndex: start,
      endIndex: end,
      claimConfidence: markers >= 2 ? 'HIGH' : 'AMBIGUOUS', // R7
    });
  }
  return out;
}

// ---- Deterministic per-paragraph audit (Step 1 + Step 2, no LLM) -----------

/**
 * Run the deterministic core (Step 1 extraction + Step 2 orphan detection) for a
 * single paragraph. orphanCount counts HIGH-confidence orphans ONLY (R8) and is
 * LLM-independent. The per-claim `label` defaults conservatively: HIGH claims ->
 * 'claim'; AMBIGUOUS claims -> 'UNCLEAR' (Task 2 may refine the AMBIGUOUS label
 * via the advisory Step-3 LLM, but that NEVER changes orphanCount).
 */
function auditParagraph(para: string, paragraphIndex: number): {
  result: Pass4Result;
  ambiguous: Array<{ index: number; claim: ExtractedClaim }>;
  offsets: number[];
} {
  const totalSentences = splitSentences(para).length;
  const claims = extractClaimsFromParagraph(para);
  const offsets = citationOffsets(para);

  const claimResults: Pass4ClaimResult[] = [];
  const ambiguous: Array<{ index: number; claim: ExtractedClaim }> = [];
  let orphanCount = 0;

  for (const claim of claims) {
    if (claim.claimConfidence === 'HIGH') {
      const orphan = isOrphan(offsets, claim);
      if (orphan) orphanCount += 1; // R8 — HIGH orphans ONLY
      claimResults.push({
        paragraphIndex,
        sentence: claim.sentence,
        confidence: 'HIGH',
        isOrphan: orphan,
        label: 'claim',
      });
    } else {
      // AMBIGUOUS — never counted toward orphanCount (R8). label deferred to
      // Step 3 (Task 2); conservative default until then.
      ambiguous.push({ index: claimResults.length, claim });
      claimResults.push({
        paragraphIndex,
        sentence: claim.sentence,
        confidence: 'AMBIGUOUS',
        isOrphan: false,
        label: 'UNCLEAR',
      });
    }
  }

  return {
    result: {
      paragraphIndex,
      totalSentences,
      claimsDetected: claims.length,
      orphanCount,
      claims: claimResults,
    },
    ambiguous,
    offsets,
  };
}

/**
 * Conservative offline placeholder for the Step-3 label (UNCLEAR-bias). Mirrors
 * the revise.ts Tier-2-placeholder stance: deterministic, never confident. Used
 * under PENSMITH_NO_LLM=1 (or no key) for every AMBIGUOUS sentence with NO
 * network call.
 */
function orphanLabelPlaceholder(): OrphanLabel {
  return 'UNCLEAR';
}

/**
 * Parse the orphan-label model response into the {claim, definition, UNCLEAR}
 * enum. Defensive: anything that is not a valid enum value -> 'UNCLEAR'
 * (UNCLEAR-bias). Never throws.
 */
function parseOrphanLabel(raw: string): OrphanLabel {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const label = parsed['label'];
    if (label === 'claim' || label === 'definition' || label === 'UNCLEAR') {
      return label;
    }
  } catch {
    // Unparseable -> conservative UNCLEAR below.
  }
  return 'UNCLEAR';
}

/**
 * Pass 4 advisory orphan audit. Splits `draftMd` into paragraphs on /\n{2,}/,
 * runs the deterministic core (Step 1 extraction + Step 2 orphan detection, R1-R8)
 * per paragraph, and returns one Pass4Result per paragraph. orphanCount is the
 * deterministic HIGH-only count (R8) — computed in Step 2 and byte-identical
 * whether or not the Step-3 LLM ran.
 *
 * Step 3 (advisory, AMBIGUOUS sentences only): under PENSMITH_NO_LLM=1 (or no
 * ANTHROPIC_API_KEY) every AMBIGUOUS claim is labeled 'UNCLEAR' with ZERO network
 * calls (CI path). Otherwise each AMBIGUOUS sentence is sent to the hash-pinned
 * `orphan-label` prompt behind the paper's cost cap; the parsed label
 * populates that record's `label` (and, when confirmed 'claim', its audit-only
 * per-claim `isOrphan`) — but NEVER changes orphanCount or reclassifies a HIGH
 * claim (R8 invariant). Advisory by construction — NEVER mutates hasFail/status.
 * Inside Claude Code no model is asked: each AMBIGUOUS claim stays 'UNCLEAR'
 * and carries the reason as its `rationale`.
 *
 * @throws PaperLinkError — config.toml, read for the cost cap, is a link out of .paper/
 */
export async function runPass4(
  draftMd: string,
  opts: { n: number },
): Promise<Pass4Result[]> {
  // Presence check ONLY — never reads the key VALUE (the resolved key, when the
  // live branch is reached, comes from getProviderApiKey('anthropic')).
  // Provider-agnostic offline gate (mirrors pass2): only PENSMITH_NO_LLM
  // short-circuits; complete() owns provider + key resolution and the per-call
  // catch yields UNCLEAR if no key resolves. (`|| !ANTHROPIC_API_KEY` wrongly
  // skipped valid non-Anthropic configs.)
  const noLlm = process.env['PENSMITH_NO_LLM'] === '1';

  const paragraphs = draftMd.split(/\n{2,}/);
  const audits: Array<{
    result: Pass4Result;
    ambiguous: Array<{ index: number; claim: ExtractedClaim }>;
    offsets: number[];
  }> = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const para = (paragraphs[i] ?? '').trim();
    if (para.length === 0) continue;
    audits.push(auditParagraph(para, i));
  }

  const results = audits.map((a) => a.result);
  const hasAmbiguous = audits.some((a) => a.ambiguous.length > 0);

  // Checked first: inside Claude Code no model labels an AMBIGUOUS sentence.
  // Each keeps its UNCLEAR and says why; the counts above never depended on it.
  if (insideClaudeCode()) {
    for (const audit of audits) {
      for (const { index } of audit.ambiguous) {
        const record = audit.result.claims[index];
        if (record) record.rationale = NOT_JUDGED;
      }
    }
    return results;
  }

  // --- Step 3 (advisory edge-case labeling — AMBIGUOUS sentences ONLY) ---
  if (noLlm || !hasAmbiguous) {
    // Offline / no-ambiguous: every AMBIGUOUS claim keeps the conservative
    // 'UNCLEAR' placeholder already set in auditParagraph. Zero network calls.
    return results;
  }

  // Live branch (only reached with a real key + LLM enabled + >=1 AMBIGUOUS).
  // Never reached in CI: the noLlm short-circuit above is the test path.
  const scopeId = `${opts.n}-pass4`;
  const promptTemplate = loadPrompt('orphan-label');

  for (const audit of audits) {
    // Both values are the draft's text, which a model wrote from registry
    // data, so each goes in fenced as data.
    const paragraphContext = promptFenced((paragraphs[audit.result.paragraphIndex] ?? '').trim().slice(0, 500));
    for (const { index, claim } of audit.ambiguous) {
      let label: OrphanLabel = orphanLabelPlaceholder();
      try {
        const prompt = interpolate(promptTemplate, {
          sentence: promptFenced(claim.sentence),
          paragraph_context: paragraphContext,
        });

        // complete() is the one model-call path: the http.ts
        // chokepoint, the paper's cost cap before the call and the cost ledger
        // after it. Errors are caught below as UNCLEAR (advisory must not
        // crash verify), except a config.toml linked out of .paper/.
        const res = await complete({
          system: '',
          messages: [{ role: 'user', content: prompt }],
          role: 'verify',
          // A one-word label: less than the role's usual answer.
          expectedOutputTokens: EST_OUTPUT_TOKENS,
          scope: 'section',
          scopeId,
        });
        label = parseOrphanLabel(res.text);
      } catch (err) {
        // A link out of .paper/ stops verify like any other refused read. Any
        // other failure (budget, transport, parse) -> conservative UNCLEAR,
        // never thrown out of runPass4 (advisory must not crash verify).
        if (err instanceof PaperLinkError) throw err;
        label = 'UNCLEAR';
      }

      // Write ONLY the per-claim advisory label. When Step 3 confirms 'claim',
      // populate the audit-only per-claim isOrphan (uncited -> true per R2) for
      // audit completeness. This NEVER feeds orphanCount (R8 invariant — that was
      // frozen in Step 2 and counts HIGH claims only).
      const record = audit.result.claims[index];
      if (record) {
        record.label = label;
        if (label === 'claim') {
          record.isOrphan = isOrphan(audit.offsets, {
            ...claim,
            claimConfidence: 'HIGH', // proximity test only; does NOT promote to orphanCount
          });
        }
      }
    }
  }

  return results;
}

// ---- Advisory render (deterministic, no LLM) -------------------------------

/**
 * Render the `## Pass-4` advisory section for VERIFICATION.md. Deterministic,
 * no LLM. Mirrors renderFreshnessTable: a per-paragraph orphan-count table. The
 * table carries integer counts only (no LLM-generated sentence text), so there
 * is no Markdown/HTML injection surface from the table body itself
 * (LLM-output-injection mitigation, T-05-03-01/02). Empty results -> a "no
 * paragraphs to audit" section.
 */
export function renderPass4Section(results: ReadonlyArray<Pass4Result>): string {
  if (results.length === 0) {
    return '## Pass-4 (orphan claims, advisory)\n\n_(no paragraphs to audit)_\n';
  }
  const lines = [
    '## Pass-4 (orphan claims, advisory — deterministic extraction + edge-case LLM labels)',
    '',
    '| Paragraph | Sentences | Claims | Orphans |',
    '|-----------|-----------|--------|---------|',
  ];
  for (const r of results) {
    lines.push(`| ${r.paragraphIndex} | ${r.totalSentences} | ${r.claimsDetected} | ${r.orphanCount} |`);
  }
  lines.push('');
  // The heading promises labels a model gives; where none was asked, say so.
  const unlabelled = results.flatMap((r) => r.claims).filter((c) => c.rationale !== undefined);
  if (unlabelled.length > 0) {
    lines.push(`_${unlabelled.length} edge-case sentence(s) ${unlabelled[0]!.rationale}._`, '');
  }
  return lines.join('\n');
}
