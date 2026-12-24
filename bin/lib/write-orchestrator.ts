// bin/lib/write-orchestrator.ts — wave-driven multi-section write orchestrator.
//
// Phase 4 Plan 04-03 (ARCH-19 / ARCH-20). This is the glue between the Plan
// 04-01 read-only wave scheduler and the EXISTING per-section writer: when
// `pensmith write` is invoked WITHOUT a section number, it loads the outline,
// builds the wave graph, and drains the waves one at a time — running each
// wave's sections in bounded parallel (up to --max-parallel at once) by calling
// `opts.writeSection` for each node.
//
// HARD INVARIANTS:
//   - READ-ONLY orchestrator (ARCH-20 / D-04): this module persists NOTHING of
//     its own. It reads the outline + each section's PLAN.md frontmatter (its
//     status, and the scheduler's `wave:` overrides), then delegates ALL writes to
//     `opts.writeSection`, which performs the existing per-section atomic writes.
//     No wave-state / progress file is ever written here.
//   - Only sections with something to draft are scheduled: status 'planned'
//     or 'writing' and no draft yet, or with --force any section that has a
//     plan. A stub, a section already drafted, and a planned one whose
//     DRAFT.md someone may have written (`plan N --force` leaves it there)
//     are reported as skipped and never touched.
//   - Each wave drains FULLY before the next begins (D-02 — no cross-wave
//     pipelining). A fresh Semaphore is constructed per wave.
//   - Within-wave failure does NOT cancel siblings (D-03) — runWave uses
//     Promise.allSettled.
//   - After a wave settles, any downstream node whose `depends_on` (transitively)
//     includes a failed/blocked slug is marked `blocked` and SKIPPED in later
//     waves (D-03). Orthogonal subtrees proceed normally.
//   - opts.maxParallel caps how many sections of a wave are drafted at once,
//     as given (write's --max-parallel, default 5); 1 drafts them in turn.
//   - A thrown non-Error from writeSection is normalized to an Error by runWave
//     (Research §P-5); we never nest Semaphore.withLock (§P-4).

import { Semaphore } from './budget.js';
import { readFileGuarded } from './atomic-write.js';
import type { ParsedOutline } from './outline-parse.js';
import { readOutlineOrThrow } from './outline-read.js';
import { frontmatterProblem, parseFrontmatter } from './frontmatter.js';
import { sectionPlan } from './paths.js';
import { PlanFrontmatterSchema, type PlanFrontmatter } from './schemas/plan-frontmatter.js';
import { sectionDraftIsAuthors, sectionVerb } from './router.js';
import { buildWaveGraph, runWave, WaveOverrideError } from './scheduler.js';
import { EXIT_REFUSED } from './exit-codes.js';
import type { SectionNode } from './schemas/wave-graph.js';
import { ZodError } from 'zod';

/** Per-section outcome within a wave (final settled status only). */
export interface SectionResult {
  slug: string;
  n: number;
  /** Terminal status: 'done' (write succeeded), 'failed' (write threw),
   *  'blocked' (a transitive dependency failed, so the write was skipped), or
   *  'skipped' (nothing to draft: no plan yet, or already drafted). */
  status: 'done' | 'failed' | 'blocked' | 'skipped';
  /** Error message when status === 'failed'; why, when status === 'skipped'. */
  error?: string;
  /** The exit code the error asks for (2 for a refusal), when it carries one. */
  exitCode?: number;
  /** True when the section failed because its PLAN.md could not be used (so it never started). */
  unusablePlan?: boolean;
}

/** The settled outcome of a single wave. */
export interface WaveResult {
  /** The wave's number (SectionNode.computed_wave), or 0 for the sections that never started. */
  wave: number;
  sections: SectionResult[];
}

/**
 * Additive, GOAL-UNAWARE observer seam (Plan 09-02). Invoked once after each
 * FULFILLED section with the section's identity + its assigned source citekeys.
 * Foundation knows NOTHING about who consumes this or why — the CLI tier wires a
 * consumer (or leaves it `undefined`). This is a callback-invocation seam, NOT a
 * mode/branch check: the only guard this module adds is `if (opts.onSectionWritten)`.
 */
export type SectionWrittenCallback = (opts: {
  n: number;
  slug: string;
  planPath: string;
  assignedSources: string[];
}) => void;

export interface RunAllSectionsOpts {
  /** How many sections of a wave are drafted at once (write's --max-parallel). */
  maxParallel: number;
  /** The existing per-section writer, invoked once per non-blocked node. */
  writeSection: (node: SectionNode) => Promise<void>;
  /**
   * Optional slug allow-list. When present, only these sections are written
   * (a re-run of one or more named sections); the rest are left untouched.
   * Sections NOT in the list are omitted from the wave graph entirely, so the
   * section-as-phase isolation invariant holds by construction.
   */
  only?: string[];
  /**
   * Optional additive observer (09-02). When set, invoked once after each
   * fulfilled section. Foundation stays GOAL-UNAWARE — it never inspects this
   * callback's behavior; a goal-aware CLI caller decides whether to supply one.
   */
  onSectionWritten?: SectionWrittenCallback;
  /** The outline, when the caller has already read it; else it is read here. */
  outline?: ParsedOutline;
  /** Draft sections that are already drafted too (never a stub). */
  force?: boolean;
}

/** Why a section is not drafted: `code` for code, `reason` in words (after "not drafted: "). */
export interface DraftRefusal {
  code: 'no_plan' | 'already_drafted';
  reason: string;
}

/**
 * Why section `n`, whose PLAN.md has `status`, is not drafted, or null when it
 * is: when the router's next verb for it is write (planned, or a draft that
 * did not finish) and nothing is there to lose. A stub has no plan to draft
 * from, --force or not. A section already drafted (written, verified, failed,
 * ...) is the author's work, and so is a planned one whose DRAFT.md holds a
 * draft (`hasDraft`: `plan N --force` leaves it there): it is drafted again
 * only with --force.
 */
export function draftRefusal(n: number, status: string, force: boolean, hasDraft: boolean): DraftRefusal | null {
  if (sectionVerb(status) === 'plan') return { code: 'no_plan', reason: `it has no plan yet; run \`pensmith plan ${n}\` first` };
  if (force || sectionVerb(status, hasDraft) === 'write') return null;
  if (sectionVerb(status) === 'write') {
    return {
      code: 'already_drafted',
      reason: `it already has a draft, and its plan changed after the section was drafted (status ${status}); nothing was changed. ` +
        `Run \`pensmith write ${n} --force\` to draft it again from the plan (the current DRAFT.md is kept as DRAFT.md.bak), ` +
        `or \`pensmith verify ${n}\` to check the draft as it is`,
    };
  }
  return {
    code: 'already_drafted',
    reason: `it is already drafted (status ${status}); nothing was changed. Run \`pensmith write ${n} --force\` to draft it again (the current DRAFT.md is kept as DRAFT.md.bak)`,
  };
}

/** A section's PLAN.md: its text, its checked frontmatter and its body. */
export interface SectionPlanFile {
  text: string;
  frontmatter: PlanFrontmatter;
  body: string;
}

/**
 * Read a single section's PLAN.md and validate its frontmatter against
 * PlanFrontmatterSchema. Returns `null` when the PLAN.md is absent — the
 * scheduler treats a not-yet-planned section as "skip this run" (D-04).
 * Throws when it cannot be read or its frontmatter cannot be used.
 */
export async function loadSectionPlan(paperRoot: string, n: number, slug: string): Promise<SectionPlanFile | null> {
  let text: string;
  try {
    text = await readFileGuarded(sectionPlan(n, slug, paperRoot), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  // A YAML slip (a lost colon, a deleted closing ---) can still parse, as a
  // PLAN.md with no status, which reads as a stub. It is the user's broken
  // plan, not a stub, and `pensmith plan N` refuses to replace it without --force.
  const problem = frontmatterProblem(text);
  if (problem !== null) throw new Error(`its frontmatter cannot be read: ${problem}`);
  const { frontmatter, body } = parseFrontmatter(text);
  return { text, frontmatter: PlanFrontmatterSchema.parse(frontmatter), body };
}

/** Why section `n` is not drafted when loadSectionPlan threw `e` for its PLAN.md, with what to do. */
export function unusablePlanReason(n: number, e: unknown): string {
  const why = e instanceof ZodError
    ? e.issues.map((i) => `${i.path.join('.') || '(frontmatter)'}: ${i.message}`).join('; ')
    : (e as Error).message;
  return `its PLAN.md cannot be used (${why}); plan it again with \`pensmith plan ${n} --force\``;
}

/** What readWavePlans found: the plans to draft, and the sections left out with why. */
export interface WavePlans {
  plans: Map<string, PlanFrontmatter>;
  unusable: SectionResult[];
  skipped: SectionResult[];
}

/**
 * Read the PLAN.md and the DRAFT.md of each section of `outline`, as a wave
 * write does before it schedules anything, and sort the sections into those
 * to draft (`plans`, by slug), those whose PLAN.md cannot be used, and those
 * with nothing to draft.
 *
 * A section with NO PLAN.md is skipped (buildWaveGraph omits it). Honor an
 * `only` allow-list by skipping any section not named: those sections never
 * enter the graph, so their artifacts are never touched (section-as-phase
 * isolation). A PLAN.md whose frontmatter cannot be used fails its own
 * section (and blocks the sections that depend on it); the rest of the paper
 * goes on. A section with nothing to draft (a stub, or one already drafted
 * without --force) is left out too, and reported as skipped; a section that
 * depends on it is drafted, since its upstream is not failing.
 *
 * Throws to refuse a draft that is a folder or a link out of `.paper/`
 * (readSectionDraft), whatever the section's status. A dry run of the wave
 * makes these same reads, so it asks this and ignores the result.
 */
export async function readWavePlans(
  paperRoot: string,
  outline: ParsedOutline,
  opts: { only?: string[]; force?: boolean },
): Promise<WavePlans> {
  const allow = opts.only ? new Set(opts.only) : null;
  const plans = new Map<string, PlanFrontmatter>();
  const unusable: SectionResult[] = [];
  const skipped: SectionResult[] = [];
  for (const s of outline.sections) {
    if (allow && !allow.has(s.slug)) continue;
    let plan: PlanFrontmatter | undefined;
    try {
      plan = (await loadSectionPlan(paperRoot, s.n, s.slug))?.frontmatter;
    } catch (e) {
      unusable.push({ slug: s.slug, n: s.n, status: 'failed', error: unusablePlanReason(s.n, e), unusablePlan: true, exitCode: EXIT_REFUSED });
      continue;
    }
    if (!plan) continue;
    // Read outside the try above, and for every section whatever its status:
    // a DRAFT.md that is a link out of .paper/ stops the verb before any
    // section is handed to the drafter, and is not a PLAN.md that cannot be
    // used.
    const refusal = draftRefusal(s.n, plan.status, opts.force === true, sectionDraftIsAuthors(paperRoot, s.n, s.slug));
    if (refusal) skipped.push({ slug: s.slug, n: s.n, status: 'skipped', error: refusal.reason });
    else plans.set(s.slug, plan);
  }
  return { plans, unusable, skipped };
}

/**
 * Drain every planned section into waves and write them wave-by-wave under a
 * bounded-parallel cap. See module header for the full invariant set.
 *
 * @param paperRoot project root containing `.paper/`
 * @returns one WaveResult per wave, in ascending wave order.
 */
export async function runAllSections(
  paperRoot: string,
  opts: RunAllSectionsOpts,
): Promise<WaveResult[]> {
  // 1. Load + parse the outline (reader-order section list + dependency graph).
  const outline = opts.outline ?? readOutlineOrThrow(paperRoot);

  // 2. Build the slug→PlanFrontmatter map (readWavePlans).
  const { plans, unusable, skipped } = await readWavePlans(paperRoot, outline, opts);

  // 3. Build the wave graph (Kahn topo-sort + override validation + cycles).
  //    A `wave:` override the section's dependencies make impossible fails
  //    that section, as an unusable PLAN.md does, and the graph is built
  //    again without it; its dependents are blocked below.
  let graph: ReturnType<typeof buildWaveGraph>;
  for (;;) {
    try {
      graph = buildWaveGraph(outline, plans);
      break;
    } catch (e) {
      if (!(e instanceof WaveOverrideError) || !plans.has(e.slug)) throw e;
      const n = outline.sections.find((s) => s.slug === e.slug)?.n ?? 0;
      plans.delete(e.slug);
      unusable.push({
        slug: e.slug, n, status: 'failed', unusablePlan: true, exitCode: EXIT_REFUSED,
        error: `its PLAN.md's wave: override cannot be used (${e.message.replace(/^scheduler: /, '')}); ${e.fix}`,
      });
    }
  }

  // 4. Drain waves serially. Track slugs that ended `failed` or `blocked` so a
  //    downstream node whose deps include one is pruned from later waves (D-03).
  const failedOrBlocked = new Set<string>(unusable.map((u) => u.slug));
  const notRun = [...unusable, ...skipped].sort((a, b) => a.n - b.n);
  const results: WaveResult[] = notRun.length > 0 ? [{ wave: 0, sections: notRun }] : [];

  for (const waveNodes of graph.waves) {
    const wave = waveNodes[0]!.computed_wave;

    // Partition this wave into runnable vs. blocked (transitive dep failed).
    const runnable: SectionNode[] = [];
    const blocked: SectionNode[] = [];
    for (const node of waveNodes) {
      const depFailed = node.depends_on.some((d) => failedOrBlocked.has(d));
      if (depFailed) {
        node.status = 'blocked';
        failedOrBlocked.add(node.slug); // cascade to this node's own dependents
        blocked.push(node);
      } else {
        runnable.push(node);
      }
    }

    // Run the runnable nodes in bounded parallel. A FRESH Semaphore per wave
    // enforces "each wave drains fully before the next" (D-02). One rejection
    // never cancels siblings (D-03) — runWave uses Promise.allSettled.
    const sem = new Semaphore(opts.maxParallel);
    const settled = await runWave(runnable, sem, opts.writeSection);

    const sections: SectionResult[] = [];
    for (let i = 0; i < runnable.length; i += 1) {
      const node = runnable[i]!;
      const r = settled[i]!;
      if (r.status === 'fulfilled') {
        node.status = 'done';
        sections.push({ slug: node.slug, n: node.n, status: 'done' });
        // Additive observer seam (09-02): the ONE callback-invocation guard this
        // module adds. Pass the section identity + its assigned source citekeys
        // (already in the `plans` map — no re-read). This is NOT a mode check;
        // Foundation never learns what the consumer does with it.
        if (opts.onSectionWritten) {
          opts.onSectionWritten({
            n: node.n,
            slug: node.slug,
            planPath: sectionPlan(node.n, node.slug, paperRoot),
            assignedSources: plans.get(node.slug)?.assigned_sources ?? [],
          });
        }
      } else {
        node.status = 'failed';
        failedOrBlocked.add(node.slug);
        const reason = r.reason instanceof Error ? r.reason.message : String(r.reason);
        const exitCode = (r.reason as { exitCode?: unknown } | null)?.exitCode;
        sections.push({
          slug: node.slug,
          n: node.n,
          status: 'failed',
          error: reason,
          ...(typeof exitCode === 'number' ? { exitCode } : {}),
        });
      }
    }
    for (const node of blocked) {
      sections.push({ slug: node.slug, n: node.n, status: 'blocked' });
    }

    results.push({ wave, sections });
  }

  return results;
}
