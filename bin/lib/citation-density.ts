// bin/lib/citation-density.ts — COMP-05 citation density vs discipline target.
//
// Phase 4 Plan 04-05. Deterministic — no LLM, no network; it reads only the
// bundled discipline presets. Mirrors
// the structured-result-producer shape of bin/lib/verify/pass1.ts. WARN-ONLY:
// the report carries warnings; it NEVER throws and NEVER signals a block (COMP-05
// is advisory).
//
// D-14 §3 (LOCKED): the `## Citation Density` body carries per-section
// {citations_per_1000_words} plus paper-wide mean and stdev. COMP-05 adds the
// comparison of the paper-wide mean to the discipline preset target.
//
// Discipline preset target (COMP-05): the discipline chosen at intake drives the
// target citations-per-1000-words band, read from that discipline's preset
// (`densityTarget` in templates/presets/disciplines.json, keyed by the names
// intake stores: computer-science, biology, ...). compile passes the intake's
// discipline (or --discipline); an unknown or unset one gets a documented
// default band. The comparison is WARN-only and NEVER blocks compile.

import { findCitations } from './citation-grammar.js';
import { disciplinePresetOf } from './citations.js';

export interface CitationDensitySectionEntry {
  n: number;
  slug: string;
  /** Number of works cited in the section text, counted per citation (any Pandoc form). */
  citations: number;
  /** Number of whitespace-delimited tokens in the section text. */
  words: number;
  /** citations / words * 1000 (0 when the section has no words). */
  citations_per_1000_words: number;
}

export interface CitationDensityWarning {
  detail: string;
}

export interface CitationDensityReport {
  sections: CitationDensitySectionEntry[];
  /** Paper-wide mean of the per-section densities (0 when no sections). */
  mean: number;
  /** Paper-wide population stdev of the per-section densities (0 when <2). */
  stdev: number;
  /** The discipline whose target band was applied (resolved or 'default'). */
  discipline: string;
  /** The resolved target citations-per-1000-words (the band centre). */
  target: number;
  /** Where the paper-wide mean falls relative to the target band. */
  comparison: 'below' | 'within' | 'above';
  /** Advisory warnings (empty when the mean is within the band). NEVER blocks. */
  warnings: CitationDensityWarning[];
}

/** The band for an unknown or unset discipline: ±50% around 15 per 1000 words. */
const DEFAULT_TARGET = { low: 7.5, center: 15, high: 22.5 };

/** Short names the --discipline flag has taken, for the preset each stands for. */
const ALIASES: Readonly<Record<string, string>> = {
  cs: 'computer-science', bio: 'biology', psych: 'psychology', econ: 'economics', lit: 'literature',
};

/**
 * The preset `discipline` names (a preset's name, or one of ALIASES) and its
 * band; the default band for any other name (`default` included).
 */
function resolveTarget(discipline: string): { discipline: string; low: number; center: number; high: number } {
  const raw = (discipline ?? '').trim().toLowerCase();
  const key = ALIASES[raw] ?? raw;
  const band = disciplinePresetOf(key)?.['densityTarget'] as { low?: unknown; center?: unknown; high?: unknown } | undefined;
  if (band && typeof band.low === 'number' && typeof band.center === 'number' && typeof band.high === 'number') {
    return { discipline: key, low: band.low, center: band.center, high: band.high };
  }
  return { discipline: 'default', ...DEFAULT_TARGET };
}

/** Count whitespace-delimited tokens (citation markers count as tokens too). */
function countWords(text: string): number {
  const trimmed = text.trim();
  if (trimmed.length === 0) return 0;
  return trimmed.split(/\s+/).length;
}

/** Count cited works (occurrences, not distinct keys): `[@a; @b]` cites two. */
function countCitations(text: string): number {
  return findCitations(text).reduce((n, c) => n + c.items.length, 0);
}

/**
 * Compute per-section + paper-wide citation density and compare the paper-wide
 * mean to the discipline preset target (COMP-05). WARN-only; NEVER throws.
 *
 * @param sections the compiled sections ({ n, slug, text }).
 * @param discipline the discipline preset chosen at intake (any string;
 *   unknown values fall back to the documented default target).
 */
export function computeCitationDensity(
  sections: Array<{ n: number; slug: string; text: string }>,
  discipline: string,
): CitationDensityReport {
  const { discipline: resolvedDiscipline, low, center: target, high } = resolveTarget(discipline);
  const warnings: CitationDensityWarning[] = [];

  const entries: CitationDensitySectionEntry[] = (Array.isArray(sections) ? sections : []).map((s) => {
    const words = countWords(s.text ?? '');
    const citations = countCitations(s.text ?? '');
    const density = words > 0 ? (citations / words) * 1000 : 0;
    return { n: s.n, slug: s.slug, citations, words, citations_per_1000_words: density };
  });

  const densities = entries.map((e) => e.citations_per_1000_words);
  const mean = densities.length > 0 ? densities.reduce((a, b) => a + b, 0) / densities.length : 0;
  const variance =
    densities.length > 0
      ? densities.reduce((a, d) => a + (d - mean) * (d - mean), 0) / densities.length
      : 0;
  const stdev = Math.sqrt(variance);

  let comparison: 'below' | 'within' | 'above';
  if (entries.length === 0) {
    comparison = 'within'; // no sections → nothing to warn about
  } else if (mean < low) {
    comparison = 'below';
    warnings.push({
      detail: `paper-wide citation density mean ${mean.toFixed(1)}/1000 words is BELOW the ${resolvedDiscipline} target band (~${target}/1000, band ${low.toFixed(1)}–${high.toFixed(1)})`,
    });
  } else if (mean > high) {
    comparison = 'above';
    warnings.push({
      detail: `paper-wide citation density mean ${mean.toFixed(1)}/1000 words is ABOVE the ${resolvedDiscipline} target band (~${target}/1000, band ${low.toFixed(1)}–${high.toFixed(1)})`,
    });
  } else {
    comparison = 'within';
  }

  return { sections: entries, mean, stdev, discipline: resolvedDiscipline, target, comparison, warnings };
}

export default computeCitationDensity;
