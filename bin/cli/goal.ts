// bin/cli/goal.ts — Phase 9 educator-mode CLI-tier helpers (ERGO-07 / H1).
//
// THE GOAL-AWARE TIER. This file is the SINGLE place the educator `goal` is read
// and the SINGLE place the goal→behavior mapping lives. Foundation (bin/lib/**,
// router.ts included) stays goal-UNAWARE: the goal→stopAfterResearch mapping
// (stopAfterResearchFor) is here in the CLI tier, NOT in the router. The
// zero-branch invariant (tests/lint-tutorial-no-branch.test.ts) scans
// bin/lib/** and the skill's reference files, NOT bin/cli/**, so this mapping living here is
// correct-by-architecture — not an exclusion.
//
// Three exports:
//   - readGoalFromConfig(paperRoot): the SINGLE shared goal-read helper (config
//     .toml [project] goal, default 'draft'). write.ts (09-02) imports this one
//     instead of keeping its own copy (resolves L5 duplication).
//   - stopAfterResearchFor(goal): the ONLY goal→behavior mapping (learning ⇒
//     true). The goal-aware callers feed its result to resolveNextAction's
//     goal-AGNOSTIC stopAfterResearch param. routeNext(paperRoot) asks the
//     router with it, for every caller that wants the next step.
//     resolveNext(paperRoot) asks for the same step as an action, for
//     `next --json` and for the dry run that describes what it would hand out.
//   - renderLearningEndState(paperRoot): the H2 learning END-STATE — at the
//     research hard-stop, build a research.done payload from LIBRARY.json +
//     RESEARCH.md and render per-claim provenance into TUTORIAL.md via the
//     TutorialSubscriber, with NO section ever written. Non-fatal (mirrors
//     runStyleProducerNonFatal): a bad render must never break the verb.

import { existsSync } from 'node:fs';
import { readFileOrNullSync } from '../lib/atomic-write.js';
import path from 'node:path';
import { paperDir } from '../lib/paths.js';
import { readLibrarySync } from '../lib/library.js';
import { TutorialSubscriber } from '../lib/tutorial.js';
import { resolveAction, type ResolveActionOptions, type Resolved } from '../lib/actions/resolve.js';
import { readGoalFromConfig, stopAfterResearchFor } from './goal-config.js';

// The goal read and its mapping live in goal-config.ts, which the SessionStart
// hook imports too without the tutorial and library code below.
export { readGoalFromConfig, routeNext, stopAfterResearchFor, type Goal } from './goal-config.js';

/**
 * The next step of the paper as an action, with its goal's stop after
 * research applied. `next --json` hands this out and a dry run describes it,
 * so the two cannot come to different steps.
 */
export function resolveNext(paperRoot: string, opts: Omit<ResolveActionOptions, 'stopAfterResearch'> = {}): Promise<Resolved> {
  return resolveAction(paperRoot, { ...opts, stopAfterResearch: stopAfterResearchFor(readGoalFromConfig(paperRoot)) });
}

/** One curated source in the research.done payload. */
interface ResearchDoneSource {
  citekey: string;
  title?: string;
  year?: number;
}

/**
 * Parse a RESEARCH.md curated-sources block into per-citekey supported-claim
 * lines. Mirrors the tutorial-paper fixture shape: one `### <citekey>` block
 * carrying a `supports:` claim line. Returns a citekey→claim map. Pure + total
 * (returns an empty map on a malformed/empty document) — never throws.
 *
 * This is the EXECUTION-level RESEARCH.md→payload parse glue (cycle-2 MEDIUM):
 * the per-claim provenance the learning end-state renders comes from REAL
 * research-stage data, not a structurally-asserted stub.
 */
export function parseResearchClaims(researchMd: string): Map<string, string> {
  const claims = new Map<string, string>();
  if (typeof researchMd !== 'string' || researchMd.length === 0) return claims;
  const blocks = researchMd.split(/^### /m).slice(1);
  for (const block of blocks) {
    const citekey = block.split(/\s|\n/)[0]?.trim() ?? '';
    const m = /supports:\s*([\s\S]+?)(?:\n\n|\n###|$)/.exec(block);
    const claim = m?.[1]?.replace(/\s+/g, ' ').trim() ?? '';
    if (citekey && claim) claims.set(citekey, claim);
  }
  return claims;
}

/**
 * Build the research.done payload from LIBRARY.json (the library's items) +
 * RESEARCH.md (per-source `supports:` claim lines). The shape matches the
 * TutorialSubscriber's research.done reader: `{ sources: [{citekey,title,year}],
 * claims: [{citekey,claim}] }`. Best-effort — a missing/malformed file yields an
 * empty contribution rather than throwing.
 */
export function buildResearchDonePayload(
  paperRoot: string,
): { sources: ResearchDoneSource[]; claims: Array<{ citekey: string; claim: string }> } {
  const pDir = paperDir(paperRoot);

  // LIBRARY.json → the curated source list (citekey + light metadata).
  const sources: ResearchDoneSource[] = (readLibrarySync(paperRoot)?.entries ?? []).map((item) => {
    const out: ResearchDoneSource = { citekey: item.id };
    if (item.title) out.title = item.title;
    const year = (item.issued as { 'date-parts'?: unknown[][] } | undefined)?.['date-parts']?.[0]?.[0];
    if (typeof year === 'number') out.year = year;
    return out;
  });

  // RESEARCH.md → the per-citekey supported claim.
  const rPath = path.join(pDir, 'RESEARCH.md');
  const researchMd = (existsSync(rPath) ? readFileOrNullSync(rPath, 'utf8') : null) ?? '';
  const claimMap = parseResearchClaims(researchMd);
  const claims = [...claimMap.entries()].map(([citekey, claim]) => ({ citekey, claim }));

  return { sources, claims };
}

/**
 * The H2 learning END-STATE. At the research hard-stop (goal=learning), render
 * per-claim source provenance into TUTORIAL.md from LIBRARY.json + RESEARCH.md —
 * BEFORE any section exists, so the learning artifact is produced at the
 * hard-stop. Then print a learning-appropriate end-state message that REPLACES
 * the router's generic "ready to export" status line.
 *
 * NON-FATAL (mirrors runStyleProducerNonFatal): wrapped in try/catch so a bad
 * render (malformed fixtures, a write failure) WARNs but never breaks the verb.
 */
export async function renderLearningEndState(paperRoot: string): Promise<void> {
  try {
    const payload = buildResearchDonePayload(paperRoot);
    const subscriber = new TutorialSubscriber({
      tutorialPath: path.join(paperDir(paperRoot), 'TUTORIAL.md'),
      goal: 'learning',
    });
    subscriber.emit({ kind: 'research.done', payload });
    await subscriber.flush();
    // With no source in the library there is no provenance to render, and nothing is written.
    process.stdout.write(
      (payload.sources.length > 0
        ? 'pensmith: Learning mode — wrote per-claim source provenance to TUTORIAL.md; '
        : 'pensmith: Learning mode — no source was kept, so there is no per-claim source provenance and no TUTORIAL.md; ') +
        'stopping after research per your goal=learning (no section drafted).\n',
    );
  } catch (e) {
    process.stderr.write(
      `pensmith: WARN — learning end-state render failed (non-fatal): ${(e as Error).message}\n`,
    );
  }
}
