// bin/lib/scheduler.ts — read-only wave scheduler (Phase 4 Plan 04-01).
//
// This module is the canonical home of COMP-06 (`computeWaves()`): it
// topologically sorts sections by `depends_on` via Kahn's algorithm so
// independent sections can be written in parallel waves (Tier 1) or serially
// (Tier 2). It also validates optional PLAN.md `wave:` overrides (PLAN-02 /
// PLAN-03) and runs siblings in bounded parallel via the existing in-repo
// `Semaphore` (ARCH-19 / D-02).
//
// HARD INVARIANTS:
//   - READ-ONLY (D-04 / ARCH-20): this module performs NO fs I/O and persists
//     NOTHING. The caller supplies the parsed outline + a slug→PlanFrontmatter
//     map; wave assignment is recomputed in memory each run.
//   - Reuse the in-repo Semaphore (budget.ts) — NO new dependency (D-15).
//   - computed_wave = max(deps.computed_wave) + 1 in Kahn order; roots = wave 1.
//   - A valid override (>= floor) PROMOTES computed_wave; an invalid override
//     (< floor) THROWS (never silently bumps).
//   - A dependency cycle is detected after Kahn and THROWS with the residual
//     slug list (Research §P pitfall 1) — never silently accepted.
//   - runWave uses Promise.allSettled so one rejection never cancels siblings
//     (D-03), and normalizes a thrown non-Error before allSettled sees it
//     (Research §P pitfall 5).

import type { Semaphore } from './budget.js';
import type { ParsedOutline } from './outline-parse.js';
import type { PlanFrontmatter } from './schemas/plan-frontmatter.js';
import {
  SectionNodeSchema,
  type SectionNode,
  type WaveGraph,
} from './schemas/wave-graph.js';

/**
 * How many sections of one wave are worked on at once: a terminal's `write`
 * takes it where `--max-parallel` is not given, and the action stream hands
 * out no more than this many model steps side by side. One number, so that
 * both tiers ask a model for as much at once.
 */
export const MAX_PARALLEL = 5;

/**
 * Kahn's algorithm over `depends_on`, counting only dependencies on slugs in
 * `nodes`: the slugs in topological order (roots first, in input order), and
 * the residual — every slug left in, or downstream of, a cycle, in input order.
 */
export function kahnOrder(
  nodes: ReadonlyArray<{ slug: string; depends_on: readonly string[] }>,
): { order: string[]; residual: string[] } {
  const known = new Set(nodes.map((s) => s.slug));
  const indegree = new Map<string, number>();
  const dependents = new Map<string, string[]>(); // dep slug -> [slugs that depend on it]
  for (const s of nodes) {
    const realDeps = s.depends_on.filter((d) => known.has(d));
    indegree.set(s.slug, realDeps.length);
    for (const dep of realDeps) dependents.set(dep, [...(dependents.get(dep) ?? []), s.slug]);
  }
  const queue = [...indegree].filter(([, d]) => d === 0).map(([s]) => s);
  const order: string[] = [];
  while (queue.length > 0) {
    const s = queue.shift()!;
    order.push(s);
    for (const c of dependents.get(s) ?? []) {
      const left = indegree.get(c)! - 1;
      indegree.set(c, left);
      if (left === 0) queue.push(c);
    }
    indegree.delete(s);
  }
  return { order, residual: [...indegree.keys()] };
}

/**
 * A section's `wave:` override that its dependencies make impossible, or that
 * is no wave number a section can be told from the next; `slug` names the
 * section, and `fix` what to do about its PLAN.md.
 */
export class WaveOverrideError extends Error {
  constructor(
    readonly slug: string,
    message: string,
    readonly fix: string,
  ) {
    super(message);
    this.name = 'WaveOverrideError';
  }
}

const SMALLER_WAVE = 'remove the wave: line from its PLAN.md, or set it to a smaller number';
const AT_OR_ABOVE_WAVE = 'remove the wave: line from its PLAN.md, or set it at or above that wave';

/** The error for `slug`'s `wave:` override: its message says `why` the declared wave `wave` cannot be used. */
const invalidOverride = (slug: string, wave: number | undefined, why: string, fix: string): WaveOverrideError =>
  new WaveOverrideError(slug, `scheduler: invalid wave override for section "${slug}": declared wave ${wave} ${why}`, fix);

/** The one of `nodes` that ends in the latest wave (the first of those that tie). */
const latest = (nodes: readonly SectionNode[]): SectionNode => nodes.reduce((a, b) => (b.computed_wave > a.computed_wave ? b : a));

/**
 * The section whose `wave:` override put the last wave of `from` where it is:
 * the one among them that ends latest, or, where that one was only lifted past
 * a dependency, the one that dependency traces back to.
 */
function overrideBehind(nodes: ReadonlyMap<string, SectionNode>, from: readonly SectionNode[]): SectionNode {
  let holder = latest(from);
  while (holder.wave_override === undefined) {
    const behind = holder.depends_on.filter((d) => nodes.has(d)).map((d) => nodes.get(d)!);
    if (behind.length === 0) break;
    holder = latest(behind);
  }
  return holder;
}

/**
 * Build the in-memory wave graph (COMP-06 `computeWaves()`): Kahn topological
 * sort by `depends_on`, optional-override validation, and grouping into waves.
 * `waves` holds one non-empty row per distinct computed_wave, in ascending
 * order, so a row's number is its nodes' computed_wave, not its index + 1.
 *
 * @param outline  parsed OUTLINE.md (reader order, slug + depends_on per section)
 * @param plans    slug → PLAN.md frontmatter (source of `wave:` overrides).
 *                 A section whose PLAN.md is ABSENT from this map is skipped
 *                 ("not yet planned" — INFO, not an error).
 * @throws if an override is below its dependency floor (PLAN-03) or the
 *         dependency graph contains a cycle.
 */
export function buildWaveGraph(
  outline: ParsedOutline,
  plans: Map<string, PlanFrontmatter>,
): WaveGraph {
  // 1. Materialize nodes ONLY for sections that have a PLAN.md (D-04: skip
  //    not-yet-planned sections silently). depends_on comes from the outline
  //    (the canonical dependency graph); the plan supplies the wave override.
  const nodes = new Map<string, SectionNode>();
  for (const s of outline.sections) {
    const plan = plans.get(s.slug);
    if (!plan) continue; // not yet planned — skip this run (INFO)
    const node: SectionNode = SectionNodeSchema.parse({
      n: s.n,
      slug: s.slug,
      title: s.title,
      depends_on: s.depends_on,
      ...(plan.wave !== undefined ? { wave_override: plan.wave } : {}),
      computed_wave: 1, // provisional; assigned below
      status: 'pending',
    });
    nodes.set(s.slug, node);
  }

  // 2. Kahn's algorithm: the topological order, so override re-propagation
  //    (step 4) can walk dependencies-before-dependents (audit #33). In-degree
  //    counts only dependencies that are themselves materialized nodes (a dep
  //    on a not-yet-planned section is treated as already satisfied for THIS
  //    run). Step 4 assigns every computed_wave.
  const { order: topoOrder, residual } = kahnOrder([...nodes.values()]);

  // 3. Cycle detection (Research §P pitfall 1): any node not processed by Kahn
  //    is part of (or downstream of) a cycle.
  if (residual.length > 0) {
    throw new Error(
      `scheduler: dependency cycle detected — unresolved sections: ${residual.join(', ')}`,
    );
  }

  // 4. Override application + dependency re-propagation in TOPOLOGICAL order
  //    (PLAN-02 / PLAN-03 / D-01, audit #33). Walking topoOrder guarantees every
  //    dependency is FINAL before its dependents. For each node the legal floor
  //    is max(deps.computed_wave) + 1 computed from the now-FINAL dependency
  //    waves — so when a `wave:` override PROMOTES a dependency to a later wave,
  //    its dependents are lifted past it and the topo invariant (dependent wave >
  //    dependency wave) still holds. The old single pass validated each override
  //    against its Kahn depth only and never re-propagated promotions, so a valid
  //    override on a dependency could leave a dependent scheduled in the same or
  //    an earlier wave. An override below the (post-override) floor is illegal.
  for (const slug of topoOrder) {
    const node = nodes.get(slug)!;
    const depNodes = node.depends_on.filter((d) => nodes.has(d)).map((d) => nodes.get(d)!);
    const depFloor = depNodes.length === 0 ? 1 : latest(depNodes).computed_wave + 1;
    // Past 2 ** 53 a float cannot tell one whole number from the next, so a
    // section would be placed in the very wave of the section it depends on.
    // The override that is too big is refused, or, where a dependent has no
    // wave left after it, the one that left it too little room.
    if (!Number.isSafeInteger(depFloor)) {
      const holder = overrideBehind(nodes, depNodes);
      throw invalidOverride(
        holder.slug,
        holder.wave_override,
        `leaves no wave after it for the sections that depend on it (the last wave is ${Number.MAX_SAFE_INTEGER})`,
        SMALLER_WAVE,
      );
    }
    if (node.wave_override !== undefined) {
      if (!Number.isSafeInteger(node.wave_override)) {
        throw invalidOverride(
          node.slug,
          node.wave_override,
          `is not a wave a section can be written in (the last wave is ${Number.MAX_SAFE_INTEGER})`,
          SMALLER_WAVE,
        );
      }
      if (node.wave_override < depFloor) {
        throw invalidOverride(
          node.slug,
          node.wave_override,
          `is below the minimum legal wave ${depFloor} (a section is written in a wave after every section it depends on)`,
          AT_OR_ABOVE_WAVE,
        );
      }
      node.computed_wave = node.wave_override;
    } else {
      node.computed_wave = depFloor;
    }
  }

  // 5. Group into waves[], one row per distinct wave number in ascending
  //    order, so an override that skips wave numbers leaves no empty row.
  //    Counting up to the highest number instead made one row per number,
  //    and a `wave:` set by hand to 99999999999 ran out of memory.
  const byWave = new Map<number, SectionNode[]>();
  for (const nde of nodes.values()) byWave.set(nde.computed_wave, [...(byWave.get(nde.computed_wave) ?? []), nde]);
  const waves = [...byWave].sort(([a], [b]) => a - b).map(([, row]) => row);

  return { nodes, waves };
}

/**
 * Run a wave's nodes in bounded parallel under `sem` (ARCH-19 / D-02).
 *
 * Uses Promise.allSettled so one rejection never cancels its siblings (D-03).
 * A thrown non-Error is normalized to an Error before allSettled records the
 * rejection reason (Research §P pitfall 5). Does NOT nest withLock calls
 * (pitfall 4) — each node is a single top-level acquire.
 *
 * @returns settled results in the SAME order as `nodes`.
 */
export async function runWave<T, R>(
  nodes: T[],
  sem: Semaphore,
  run: (node: T) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  return Promise.allSettled(
    nodes.map((node) =>
      sem.withLock(async () => {
        try {
          return await run(node);
        } catch (err) {
          // Normalize non-Error throws so allSettled has a usable reason.
          throw err instanceof Error ? err : new Error(String(err));
        }
      }),
    ),
  );
}
