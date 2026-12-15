// bin/cli/write.ts — `pensmith write [<n>]`: draft a section, or every section.
//
// `pensmith write <n>` drafts one section. The drafter is given what the
// section needs and nothing else (bin/lib/drafter-input.ts): the outline's
// entry for it, its PLAN.md body without the frontmatter, its voice, and the
// works LIBRARY.json holds for the sources its PLAN.md assigns, as fenced
// data. It answers with JSON: the draft, and the claims no source supports
// ("gaps"), which stay out of the draft and are printed for the author. A
// draft that cites any other key, writes a citation as text or is empty is
// sent back once with the problems, then refused (exit 2, nothing saved).
// A section whose plan assigns sources the library holds none of is not
// drafted, since there would be nothing to cite.
//
// `pensmith write` with no <n> drafts the sections wave by wave in dependency
// order (bin/lib/write-orchestrator.ts), each through the same writer.

import { defineCommand } from 'citty';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, readFileGuardedSync } from '../lib/atomic-write.js';
import { readGoalFromConfig } from './goal.js';
import { sectionDraft, sectionPlan, paperDir, projectRoot } from '../lib/paths.js';
import { updatePlanFrontmatter } from '../lib/plan-status.js';
import { draftProblems, SectionDraftSchema, type SectionDraft } from '../lib/drafter-input.js';
import { drafterReads, drafterRequest, type DrafterReads } from '../lib/drafter-request.js';
import { runAllSections } from '../lib/write-orchestrator.js';
import { lastCheckedOutline, readOutline } from '../lib/outline-read.js';
import type { SectionNode } from '../lib/schemas/wave-graph.js';
import { TutorialSubscriber } from '../lib/tutorial.js';
import { InsideClaudeCodeError, modelUnavailable, refuseNoModel } from '../lib/anthropic.js';
import { insideClaudeCode } from '../lib/host.js';
import { completeChecked } from '../lib/structured-call.js';
import { MAX_SECTION, parseSectionNumber, sectionNumberArg, sectionSlugArg } from '../lib/section-slug.js';
import { artifactText } from '../lib/placeholder.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { CostCapConfigError, CostCapExceededError, isCostCapRefusal } from '../lib/budget.js';
import { describeFailure } from '../lib/failure.js';

const DEFAULT_MAX_PARALLEL = 5;

/**
 * `--max-parallel` as a number of sections to draft at once (the default
 * when it is not given), or null after refusing: one line on stderr and exit
 * code 2. Only a plain whole number from 1 to MAX_SECTION is taken, since no
 * paper has more sections than that; anything else used to run the default
 * without a word, and `1e2` ran a hundred at once.
 */
function maxParallelArg(raw: unknown): number | null {
  if (raw === undefined) return DEFAULT_MAX_PARALLEL;
  const n = typeof raw === 'string' && /^[1-9]\d*$/.test(raw) ? parseSectionNumber(raw) : null;
  if (n !== null) return n;
  const got = typeof raw === 'string' && raw !== '' ? `; got ${JSON.stringify(raw)}` : '';
  process.stderr.write(`pensmith write: --max-parallel takes a whole number from 1 to ${MAX_SECTION}${got}\n`);
  process.exitCode = EXIT_REFUSED;
  return null;
}

/** A section that was not drafted: nothing to cite, or a draft that could not be used. Exit 2. */
export class DraftRefusedError extends Error {
  readonly exitCode = EXIT_REFUSED;
  constructor(message: string) {
    super(message);
    this.name = 'DraftRefusedError';
  }
}

/** One section's failure in plain words, as the CLI prints an unhandled one. */
function failureLine(e: unknown): string {
  if (e instanceof DraftRefusedError) return `REFUSED — ${e.message}`;
  return describeFailure(e)?.text ?? `ERROR — ${e instanceof Error ? e.message : String(e)}`;
}

/**
 * Construct the educator-mode subscriber in the CLI tier (the SOLE goal-aware
 * seam — Foundation never imports this). Returns `undefined` for goal=draft (the
 * zero-activation contract) and on any construction error (non-fatal, mirrors
 * runStyleProducerNonFatal): a bad subscriber must never break `write`.
 *
 * goal is read via the SHARED readGoalFromConfig from bin/cli/goal.ts (L5 dedup —
 * one helper, two consumers: this file + the four goal-aware router callers).
 */
function makeSubscriberNonFatal(paperRoot: string): TutorialSubscriber | undefined {
  const goal = readGoalFromConfig(paperRoot);
  if (goal !== 'learning' && goal !== 'both') return undefined;
  try {
    return new TutorialSubscriber({
      tutorialPath: path.join(paperDir(paperRoot), 'TUTORIAL.md'),
      goal,
    });
  } catch (e) {
    process.stderr.write(
      `pensmith write: WARN — tutorial subscriber construction failed (non-fatal): ${(e as Error).message}\n`,
    );
    return undefined;
  }
}

/** What a terminal run says of a section's sources before it asks for the draft. */
function reportSources(n: number, slug: string, assigned: readonly string[], missing: readonly string[]): void {
  if (assigned.length === 0) {
    // An introduction or conclusion may need none, but the author should
    // know the drafter had nothing to cite.
    process.stderr.write(
      `pensmith write: section ${n} (${slug}) has no assigned sources, so it is drafted to cite none; ` +
        'a claim that needs a source is listed as a gap, not written.\n',
    );
  }
  if (missing.length > 0) {
    process.stderr.write(
      `pensmith write: WARN — section ${n} (${slug}): ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} assigned but not in ` +
        `.paper/LIBRARY.json, so the drafter is not shown ${missing.length === 1 ? 'it' : 'them'} and the draft cannot cite ` +
        `${missing.length === 1 ? 'it' : 'them'}.\n`,
    );
  }
}

/** Print the claims the drafter left out because no source supports them. */
function reportGaps(n: number, slug: string, gaps: SectionDraft['gaps']): void {
  if (gaps.length === 0) return;
  process.stderr.write(
    `pensmith write: section ${n} (${slug}): ${gaps.length} claim${gaps.length === 1 ? '' : 's'} the plan asks for ` +
      `${gaps.length === 1 ? 'has' : 'have'} no supporting source and ${gaps.length === 1 ? 'was' : 'were'} left out of the draft:\n` +
      gaps.map((g) => `  - ${g.claim} (${g.reason})\n`).join(''),
  );
}

/**
 * Draft one section: build the drafter's input from the outline, PLAN.md and
 * LIBRARY.json, render the prompt from it, ask for a draft that cites only
 * the section's sources, and save it as DRAFT.md. Both `pensmith write <n>`
 * and each node of a wave write run through here. Returns DRAFT.md's path
 * and the sources the plan assigns.
 */
async function writeOneSection(
  n: number,
  slug: string,
  force: boolean,
  run: DrafterReads,
): Promise<{ path: string; assigned: string[] }> {
  const paperRoot = projectRoot();
  const planPath = sectionPlan(n, slug, paperRoot);
  // The refusals, the sources and the prompt are the drafter's, whoever asks for the draft.
  const request = await drafterRequest(paperRoot, n, slug, force, run);
  if ('refused' in request) throw new DraftRefusedError(`not drafted: ${request.refused.reason}`);
  const { assigned, system, user, plan: { frontmatter: { status } } } = request;
  reportSources(n, slug, assigned, request.missing);

  // Inside Claude Code no draft is asked for, so the section's status is not
  // touched either: the command refuses before it gets here, and this holds
  // for any other caller.
  if (insideClaudeCode()) throw new InsideClaudeCodeError();

  // A planned section is 'writing' during the call, so a draft that does not
  // finish leaves it to be written again. A drafted section being drafted
  // again (--force) keeps its status until the new draft is saved: its
  // DRAFT.md is unchanged until then, and 'writing' would let a plain
  // `pensmith write` replace it.
  if (status === 'planned') {
    await updatePlanFrontmatter(planPath, (fm) => {
      fm.status = 'writing';
    });
  }

  const sourceKeys = request.input.sources.map((s) => s.citekey);
  const answer = await completeChecked({
    system,
    messages: [{ role: 'user', content: user }],
    role: 'write',
    scope: 'section',
    scopeId: `write-${n}`,
    schema: SectionDraftSchema,
    problemsOf: (d) => draftProblems(d, sourceKeys),
    noun: 'draft',
  });
  if ('problems' in answer) {
    throw new DraftRefusedError(
      'not drafted, and nothing was saved: the draft still cannot be used after one repair:\n' +
        answer.problems.map((p) => `  - ${p}`).join('\n'),
    );
  }

  // A draft about to be replaced (only --force, or a re-plan, gets here with
  // one) is kept beside the new one.
  const targetPath = sectionDraft(n, slug, paperRoot);
  if (existsSync(targetPath)) await atomicWriteFile(`${targetPath}.bak`, readFileGuardedSync(targetPath));
  if ('placeholder' in answer) {
    await atomicWriteFile(targetPath, artifactText(answer.placeholder));
  } else {
    await atomicWriteFile(targetPath, `${answer.value.draft.trim()}\n`);
    reportGaps(n, slug, answer.value.gaps);
  }

  // 'written' sends the router on to verify. verify owns
  // verified_against_draft_hash, so a new draft leaves the old hash stale and
  // compile re-verifies it.
  if (!(await updatePlanFrontmatter(planPath, (fm) => { fm.status = 'written'; }))) {
    process.stderr.write(
      `pensmith write: WARN — could not set status:'written' on ${planPath} ` +
      `(PLAN.md absent/unwritable); the router may not advance this section to verify.\n`,
    );
  }
  return { path: targetPath, assigned };
}

export const writeCommand = defineCommand({
  meta: {
    name: 'write',
    description:
      'Draft DRAFT.md for one planned section, or (no <n>) every planned section in waves; --force drafts a drafted one again.',
  },
  args: {
    n: {
      type: 'positional',
      description: 'Section number (1-based). Omit to write ALL sections wave-by-wave.',
      required: false,
      valueHint: '3',
    },
    slug: {
      type: 'string',
      description: "Section slug: the outline's for this section, which --slug must match. Only with no outline does it name the folder.",
    },
    'max-parallel': {
      type: 'string',
      description:
        `How many sections a wave write drafts at once, from 1 to ${MAX_SECTION} (default ${DEFAULT_MAX_PARALLEL}; 1 drafts them one after another).`,
    },
    force: {
      type: 'boolean',
      description: 'Draft a section that is already drafted again (its DRAFT.md is kept as DRAFT.md.bak).',
      default: false,
    },
    yolo: {
      type: 'boolean',
      description: 'Skip approval gates.',
      default: false,
    },
  },
  async run({ args }) {
    const force = args.force === true;
    // An <n> that is not a section number is invalid input (exit 2), with a
    // key or without one.
    const waveMode = args.n === undefined || args.n === null || args.n === '';
    const n = waveMode ? null : sectionNumberArg('write', args.n);
    if (!waveMode && n === null) return { ok: false, mode: 'invalid-input' };
    const maxParallel = maxParallelArg(args['max-parallel']);
    if (maxParallel === null) return { ok: false, mode: 'invalid-input' };
    // Inside Claude Code the session drafts, not this process, and no key is
    // looked for; in a terminal there is no drafter to ask without one. Either
    // way write says so before it looks at any section (in a wave, before the
    // first one starts).
    const noModel = await modelUnavailable();
    if (noModel) return refuseNoModel('write', noModel, n === null ? 'drafts the planned sections' : 'drafts this section');

    // ---- Wave mode: no positional <n> ----
    // When <n> is absent, schedule the sections that have something to draft
    // into waves and write them wave by wave, each through writeOneSection.
    // Progress streams as JSON lines to stdout; warnings go to stderr.
    if (n === null) {
      const paperRoot = projectRoot();

      // A missing, placeholder, hand-edited or section-less outline is
      // reported here with its reason, and the list is handed to the wave
      // orchestrator (write-orchestrator.ts), which reads it with
      // readOutlineOrThrow only when it is not given one.
      const outline = readOutline(paperRoot);
      if (!outline.ok || outline.outline.sections.length === 0) {
        process.stderr.write(
          `pensmith write: no usable outline (${outline.ok ? 'it has no sections' : outline.detail}) — run \`pensmith outline\` ` +
          `to create the section table first.\n`,
        );
        process.exitCode = EXIT_REFUSED;
        return { ok: false, mode: 'no-outline' };
      }

      // Goal awareness is confined to the CLI tier. goal=draft yields undefined,
      // so the `subscriber ? … : undefined` below makes the Foundation callback a
      // no-op — the zero-branch mechanism. Foundation never imports tutorial.ts.
      const subscriber = makeSubscriberNonFatal(paperRoot);
      const run = drafterReads(paperRoot, outline.outline);
      // Once one section is refused over the cost cap, the paper is at its
      // ceiling (or its cap cannot be read): sections not yet started are not
      // attempted. A refusal over only the estimates held by sections still
      // running says nothing about the next section, which may start after
      // they finish: that one checks the cap for itself.
      let capRefusal: CostCapExceededError | CostCapConfigError | null = null;
      const results = await runAllSections(paperRoot, {
        maxParallel,
        outline: outline.outline,
        force,
        writeSection: async (node: SectionNode) => {
          if (capRefusal) {
            const why = capRefusal instanceof CostCapConfigError ? 'its cost cap cannot be read' : 'the paper is at its cost cap';
            process.stderr.write(`pensmith write: section ${node.n} (${node.slug}): not drafted, because ${why}.\n`);
            throw capRefusal;
          }
          process.stdout.write(
            JSON.stringify({ event: 'section_start', wave: node.computed_wave, section: node.slug }) + '\n',
          );
          try {
            await writeOneSection(node.n, node.slug, force, run);
          } catch (e) {
            if (isCostCapRefusal(e) && !(e instanceof CostCapExceededError && e.byHolds)) capRefusal ??= e;
            process.stderr.write(`pensmith write: section ${node.n} (${node.slug}): ${failureLine(e)}\n`);
            throw e;
          }
          process.stdout.write(
            JSON.stringify({ event: 'section_done', wave: node.computed_wave, section: node.slug, status: 'done' }) + '\n',
          );
        },
        // Additive observer: the key is present ONLY when a subscriber was
        // constructed (goal ∈ {learning, both}). goal=draft omits it entirely →
        // the Foundation guard is a no-op (zero-branch). The conditional spread
        // satisfies exactOptionalPropertyTypes (never pass an explicit undefined).
        ...(subscriber
          ? {
              onSectionWritten: (evt: {
                n: number;
                slug: string;
                planPath: string;
                assignedSources: string[];
              }) => subscriber.emit({ kind: 'section.written', payload: evt }),
            }
          : {}),
      });

      // Drain the subscriber so TUTORIAL.md is complete before returning. No-op
      // when no subscriber was constructed (goal=draft).
      await subscriber?.flush();

      for (const wave of results) {
        const counts = wave.sections.reduce<Record<string, number>>((acc, s) => {
          acc[s.status] = (acc[s.status] ?? 0) + 1;
          return acc;
        }, {});
        process.stdout.write(
          JSON.stringify({ event: 'wave_complete', wave: wave.wave, results: counts }) + '\n',
        );
      }

      for (const wave of results) {
        for (const s of wave.sections) {
          if (s.unusablePlan) {
            process.stderr.write(`pensmith write: section ${s.n} (${s.slug}): ERROR — not drafted, because ${s.error}.\n`);
          }
          if (s.status === 'skipped') {
            process.stderr.write(`pensmith write: section ${s.n} (${s.slug}): not drafted, because ${s.error}.\n`);
          }
          if (s.status === 'blocked') {
            process.stderr.write(
              `pensmith write: section ${s.n} (${s.slug}): not drafted, because a section it depends on was not.\n`,
            );
          }
        }
      }

      // citty does not map a verb's return value to an exit code, so set it
      // here: 2 when any section was refused (the cost cap, a declined
      // request), else 1 when any failed.
      const failed = results.flatMap((w) => w.sections.filter((s) => s.status === 'failed'));
      const anyFailed = failed.length > 0;
      if (failed.some((s) => s.exitCode === EXIT_REFUSED)) process.exitCode = EXIT_REFUSED;
      else if (anyFailed) process.exitCode = 1;
      return { ok: !anyFailed, mode: 'wave', waves: results };
    }

    // ---- Single-section mode: positional <n> present ----
    // The slug is the outline's for section n, and a --slug must match it
    // (it names the folder only when there is no outline).
    const paperRoot = projectRoot();
    const outline = lastCheckedOutline(paperRoot);
    const slug = sectionSlugArg('write', paperRoot, n, args.slug, outline);
    if (slug === null) return { ok: false, mode: 'not-in-outline' };
    // Construct the goal-aware subscriber for a single-section re-do too, so a
    // re-write in learning/both mode still re-annotates TUTORIAL.md. goal=draft
    // yields undefined → the emit/flush below are no-ops and DRAFT.md is
    // byte-unchanged for every goal (the writer never sees the subscriber).
    const subscriber = makeSubscriberNonFatal(paperRoot);

    let written: { path: string; assigned: string[] };
    try {
      written = await writeOneSection(n, slug, force, drafterReads(paperRoot, outline));
    } catch (e) {
      if (e instanceof DraftRefusedError) {
        process.stderr.write(`pensmith write: section ${n} (${slug}): ${failureLine(e)}\n`);
        process.exitCode = e.exitCode;
        return { ok: false, mode: 'refused' };
      }
      throw e;
    }

    if (subscriber) {
      subscriber.emit({
        kind: 'section.written',
        payload: {
          n,
          slug,
          planPath: sectionPlan(n, slug, paperRoot),
          assignedSources: written.assigned,
        },
      });
      await subscriber.flush();
    }

    process.stdout.write(`pensmith write: wrote DRAFT.md to ${written.path}\n`);
    return { ok: true, path: written.path, mode: 'real' };
  },
});

export default writeCommand;
