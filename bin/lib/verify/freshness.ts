// bin/lib/verify/freshness.ts — RSCH-10 source-freshness probe (D-10, WARN-only).
//
// Advisory side-channel for the verifier. For each resolved citekey the probe
// issues an HTTP HEAD against https://doi.org/<doi> (via the bin/lib/http.ts
// chokepoint — never a direct undici/fetch). Whether the work is retracted is
// Pass 1's question (bin/lib/verify/retraction.ts), and it blocks.
//
// Offline (--offline / --dry-run) the probe does not run; the result says
// "skipped (offline)" so the table never implies the source was checked. The
// same goes for an entry with no DOI to ask about and for a DOI whose HEAD
// got no answer: "ok" in the table means doi.org answered below 400, and
// nothing else.
//
// WARN-only policy (D-10 / PRD §14):
//   - DOI HEAD below 400      → ok, no warning
//   - DOI HEAD 4xx (not 429)  → WARN
//   - no answer (ECONNREFUSED / ETIMEDOUT / a request that was refused / a
//     429 or 5xx the retries did not get past) → no warning, and the table says
//     "not checked" (network noise is not source staleness)
//
// Freshness verdicts NEVER escalate to FABRICATED / MIS-CITED. The hard-block
// path is reserved for Pass 1 (DOI/author/title) and Pass 3 (quote presence).
//
// SSRF mitigation (T-04-05): the DOI is format-validated via bin/lib/doi.ts
// BEFORE any request, and the HEAD target is always constructed as
// `https://doi.org/<normalized-doi>` — never an arbitrary caller-supplied URL.

import { normalizeDoi } from '../doi.js';
import { fetch as httpFetch } from '../http.js';
import { isOfflineMode, OFFLINE_SKIP_NOTE } from '../network-mode.js';
import { Semaphore } from '../budget.js';

export type FreshnessStatus = 'WARN';

/** A DOI HEAD probe's warning. */
export interface FreshnessWarning {
  /** Always 'WARN' — freshness is advisory-only by construction (D-10). */
  status: FreshnessStatus;
  /** Human-readable detail for the VERIFICATION.md table. */
  detail: string;
}

export interface FreshnessResult {
  citekey: string;
  /** DOI that was probed (normalized) or null when none was available. */
  doi: string | null;
  /** Zero or more advisory warnings. Empty array == no staleness signal. */
  warnings: FreshnessWarning[];
  /**
   * Set when the probe saw nothing of the source, so an empty `warnings` means
   * "not checked": it was offline, the entry has no usable DOI, or the HEAD
   * got no answer.
   */
  skipped?: 'offline' | 'no-doi' | 'no-answer';
}

function debug(msg: string): void {
  if (process.env['PENSMITH_DEBUG'] === '1') {
    process.stderr.write(`[freshness] ${msg}\n`);
  }
}

/**
 * Probe one source's freshness. Returns a FreshnessResult whose `warnings`
 * array is empty when the source looks fresh or was not seen: `skipped` says
 * which. Never throws on network/transport failures — those are no warning
 * (network noise is not a stale source), and read `skipped: 'no-answer'`.
 */
export async function probeFreshness(
  citekey: string,
  doi: string | null,
): Promise<FreshnessResult> {
  const warnings: FreshnessWarning[] = [];

  // SSRF mitigation: validate DOI format before issuing ANY request.
  const normalized = doi ? normalizeDoi(doi) : null;
  if (doi && !normalized) {
    debug(`citekey=${citekey} doi=${JSON.stringify(doi)} failed normalization — skipping HEAD`);
  }

  // Nothing to ask about: no DOI, or one that is not a DOI.
  if (!normalized) return { citekey, doi: null, warnings, skipped: 'no-doi' };
  if (isOfflineMode()) return { citekey, doi: normalized, warnings, skipped: 'offline' };
  // --- DOI HEAD probe ---
  try {
    // HEAD goes ONLY to doi.org (SSRF mitigation), 10s timeout, 1 retry
    // via the http chokepoint's built-in retry wrapper.
    const res = await httpFetch(`https://doi.org/${normalized}`, {
      method: 'HEAD',
      // doi.org is asked whether the DOI still resolves; nothing is read from where it leads.
      purpose: 'registry',
      timeoutMs: 10_000,
    });
    if (res.status >= 400) {
      warnings.push({
        status: 'WARN',
        detail: `DOI HEAD returned ${res.status} — source may be stale or moved`,
      });
    }
  } catch (err) {
    // No answer: ECONNREFUSED / ETIMEDOUT / DNS, a request that was refused,
    // or a 429 / 5xx that outlasted the retries. That is network noise, NOT
    // source staleness, so no warning; but it is not "ok" either.
    debug(`citekey=${citekey} doi=${normalized} HEAD got no answer: ${String(err)}`);
    return { citekey, doi: normalized, warnings, skipped: 'no-answer' };
  }

  return { citekey, doi: normalized, warnings };
}

/**
 * Probe many sources concurrently under a Semaphore(5) HEAD fan-out cap
 * (same primitive as the wave scheduler — no new dependency). Results preserve
 * input order. Persists nothing (in-memory for the run, per D-04 spirit).
 */
export async function probeFreshnessAll(
  sources: ReadonlyArray<{ citekey: string; doi: string | null }>,
): Promise<FreshnessResult[]> {
  const sem = new Semaphore(5);
  return Promise.all(
    sources.map((s) => sem.withLock(() => probeFreshness(s.citekey, s.doi))),
  );
}

/** The status and detail cells of a row for a source the probe saw nothing of, by why. */
const SKIPPED_ROW: Record<NonNullable<FreshnessResult['skipped']>, { status: string; detail: string }> = {
  offline: { status: 'skipped', detail: OFFLINE_SKIP_NOTE },
  'no-doi': { status: 'not checked', detail: 'no DOI' },
  'no-answer': { status: 'not checked', detail: 'no answer from doi.org' },
};

/**
 * Render the `## Source Freshness (RSCH-10)` table for VERIFICATION.md.
 * Deterministic, no LLM. A source whose HEAD answered below 400 emits an "ok"
 * row; one that was not probed, or got no answer, emits "not checked" with the
 * reason, so the reader can tell what the probe saw (RESEARCH §J table shape).
 */
export function renderFreshnessTable(results: ReadonlyArray<FreshnessResult>): string {
  const lines = [
    '## Source Freshness',
    '',
    '| Citekey | Probe | Status | Detail |',
    '|---------|-------|--------|--------|',
  ];
  if (results.length === 0) {
    lines.push('| _(none)_ | — | — | no DOIs to probe |');
    return lines.join('\n');
  }
  for (const r of results) {
    if (r.skipped) {
      const { status, detail } = SKIPPED_ROW[r.skipped];
      lines.push(`| ${r.citekey} | DOI HEAD | ${status} | ${detail} |`);
      continue;
    }
    if (r.warnings.length === 0) {
      lines.push(`| ${r.citekey} | DOI HEAD | ok | |`);
      continue;
    }
    for (const w of r.warnings) {
      lines.push(`| ${r.citekey} | DOI HEAD | ${w.status} | ${w.detail} |`);
    }
  }
  return lines.join('\n');
}
