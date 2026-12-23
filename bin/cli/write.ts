// bin/cli/write.ts — `pensmith write [<n>]`: draft a section, or every section.
//
// `pensmith write <n>` drafts one section. The drafter is given what the
// section needs and nothing else (bin/lib/drafter-input.ts): the outline's
// entry for it, its PLAN.md body without the frontmatter, its voice, and the
// works LIBRARY.json holds for the sources its PLAN.md assigns, as fenced
// data. It answers with JSON: the draft, and the claims no source supports
// ("gaps"), which stay out of the draft, go to GAPS.md and are printed for
// the author. A draft that cites any other key, writes a citation as text or
// is empty is sent back once with the problems, then refused (exit 2,
// nothing saved). A section whose plan assigns sources the library holds
// none of is not drafted, since there would be nothing to cite.
//
// The draft is asked for as an agent action (bin/lib/actions/), as it is
// inside Claude Code: the action is issued (its brief and its record, and
// the section set to `writing`), this process sends the brief's prompt to
// the provider and writes the answer where a worker would, and `submit`
// decides whether it becomes DRAFT.md (actions/run-agent.ts). So both tiers
// hold a draft to the same checks, and ACTIONS.log has the same lines.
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
import { SectionDraftSchema, type SectionDraft } from '../lib/drafter-input.js';
import { drafterReads, drafterRequest, type DrafterReads } from '../lib/drafter-request.js';
import { closeRefusedWork, runToEnd } from '../lib/actions/run-agent.js';
import { withoutAskAgain } from '../lib/actions/answer-file.js';
import { sectionDraftIsAuthors } from '../lib/router.js';
import { loadSectionPlan, runAllSections } from '../lib/write-orchestrator.js';
import { lastCheckedOutline, readOutline } from '../lib/outline-read.js';
import type { SectionNode } from '../lib/schemas/wave-graph.js';
import { TutorialSubscriber } from '../lib/tutorial.js';
import { InsideClaudeCodeError, modelUnavailable, refuseNoModel } from '../lib/anthropic.js';
import { insideClaudeCode } from '../lib/host.js';
import { MAX_SECTION, parseSectionNumber, sectionNumberArg, sectionNumberProblem, sectionSlugArg, sectionSlugOrWhy, sectionSlugProblem, type ArgumentChecks } from '../lib/section-slug.js';
import { artifactText, isNoLlmMode, noLlmPlaceholderText } from '../lib/placeholder.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { CostCapConfigError, CostCapExceededError, isCostCapRefusal } from '../lib/budget.js';
import { describeFailure } from '../lib/failure.js';
import { quotedText } from '../lib/printable.js';

const DEFAULT_MAX_PARALLEL = 5;

/**
 * The line that refuses `--max-parallel` (no final newline), or null when it is
 * unset or a whole number from 1 to MAX_SECTION. No paper has more sections than
 * that; anything else used to run the default without a word, and `1e2` ran a
 * hundred at once.
 */
function maxParallelProblem(raw: unknown): string | null {
  if (raw === undefined || (typeof raw === 'string' && /^[1-9]\d*$/.test(raw) && parseSectionNumber(raw) !== null)) return null;
  const got = typeof raw === 'string' && raw !== '' ? `; got ${quotedText(raw)}` : '';
  return `pensmith write: --max-parallel takes a whole number from 1 to ${MAX_SECTION}${got}`;
}

/**
 * `--max-parallel` as a number of sections to draft at once (the default
 * when it is not given), or null after refusing: one line on stderr and exit
 * code 2.
 */
function maxParallelArg(raw: unknown): number | null {
  const problem = maxParallelProblem(raw);
  if (problem !== null) {
    process.stderr.write(`${problem}\n`);
    process.exitCode = EXIT_REFUSED;
    return null;
  }
  return raw === undefined ? DEFAULT_MAX_PARALLEL : parseSectionNumber(raw);
}

/** Whether `write` is typed with no section number: it drafts every planned section. */
const waveModeOf = (n: unknown): boolean => n === undefined || n === null || n === '';

/**
 * What `write` refuses in the words it was typed with, in the order it asks:
 * the section number, `--max-parallel`, and the slug (the outline's for the
 * section, which a `--slug` must match), all before it looks for a model, so a
 * word that is wrong is refused the same way with or without one.
 */
export const argumentChecks: ArgumentChecks = {
  refusals: (args, root) => {
    if (waveModeOf(args['n'])) return maxParallelProblem(args['max-parallel']);
    const bad = sectionNumberProblem('write', args['n']);
    if (bad !== null) return bad;
    return maxParallelProblem(args['max-parallel']) ?? sectionSlugProblem('write', root, parseSectionNumber(args['n'])!, args['slug']);
  },
  reads: readDrafts,
};

/**
 * The reads `write` makes of the drafts before it hands anything to a model,
 * which refuse a link out of `.paper/` or a folder where a DRAFT.md belongs
 * (they throw, as the command's own reads do): the section's, or in a wave
 * every section's whose PLAN.md can be used.
 */
async function readDrafts(args: Record<string, unknown>, root: string): Promise<void> {
  const n = parseSectionNumber(args['n']);
  if (n !== null) {
    const slug = sectionSlugOrWhy(root, n, args['slug']).slug;
    if (slug !== null) sectionDraftIsAuthors(root, n, slug);
    return;
  }
  // The wave refuses an outline that is missing, hand-edited, placeholder or without sections before it reads any
  // draft, so a draft that cannot be read is not what it would say then.
  const outline = readOutline(root);
  if (!outline.ok || outline.outline.sections.length === 0) return;
  for (const s of outline.outline.sections) {
    if (await loadSectionPlan(root, s.n, s.slug).then((plan) => plan !== null, () => false)) sectionDraftIsAuthors(root, s.n, s.slug);
  }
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
 * Under PENSMITH_NO_LLM no model runs, so no work is handed to one: the
 * section gets the placeholder a model call would have given, marked as one,
 * as it always has. The router sends a placeholder draft back to be drafted
 * once a model is configured.
 */
async function writePlaceholderDraft(paperRoot: string, n: number, slug: string, user: string): Promise<string> {
  const planPath = sectionPlan(n, slug, paperRoot);
  const targetPath = sectionDraft(n, slug, paperRoot);
  if (existsSync(targetPath)) await atomicWriteFile(`${targetPath}.bak`, readFileGuardedSync(targetPath));
  await atomicWriteFile(targetPath, artifactText({ text: noLlmPlaceholderText(user), placeholder: true }));
  if (!(await updatePlanFrontmatter(planPath, (fm) => { fm.status = 'written'; }))) {
    process.stderr.write(
      `pensmith write: WARN — could not set status:'written' on ${planPath} ` +
      `(PLAN.md absent/unwritable); the router may not advance this section to verify.\n`,
    );
  }
  return targetPath;
}

/**
 * Draft one section: say what its sources are, issue the drafter's action
 * for it, send the prompt to the provider, and hand the answer in, which
 * saves it as DRAFT.md (the earlier one kept as DRAFT.md.bak) and GAPS.md
 * and sets the section `written`. Both `pensmith write <n>` and each node of
 * a wave write run through here. Returns DRAFT.md's path and the sources the
 * plan assigns.
 */
async function writeOneSection(
  n: number,
  slug: string,
  force: boolean,
  run: DrafterReads,
): Promise<{ path: string; assigned: string[] }> {
  const paperRoot = projectRoot();
  // The refusals and the sources are the drafter's, whoever asks for the
  // draft; read here first, so a terminal says what the drafter is shown
  // before the draft is asked for.
  const request = await drafterRequest(paperRoot, n, slug, force, run);
  if ('refused' in request) {
    await closeRefusedWork(paperRoot, { role: 'section-drafter', section: { n, slug }, force });
    throw new DraftRefusedError(`not drafted: ${request.refused.reason}`);
  }
  const { assigned } = request;
  reportSources(n, slug, assigned, request.missing);

  // Inside Claude Code no draft is asked for, so no action is issued and the
  // section's status is not touched either: the command refuses before it
  // gets here, and this holds for any other caller.
  if (insideClaudeCode()) throw new InsideClaudeCodeError();
  if (isNoLlmMode()) return { path: await writePlaceholderDraft(paperRoot, n, slug, request.user), assigned };

  const drafted = await runToEnd(paperRoot, { role: 'section-drafter', section: { n, slug }, force });
  if (!drafted.ok) throw new DraftRefusedError(`not drafted: ${drafted.reason}`);
  const { outcome } = drafted;
  switch (outcome.kind) {
    case 'accepted': {
      // The answer submit took; its gaps are said here, as they always were.
      const answer = SectionDraftSchema.safeParse(drafted.result);
      if (!outcome.already && answer.success) reportGaps(n, slug, answer.data.gaps);
      return { path: sectionDraft(n, slug, paperRoot), assigned };
    }
    case 'failed':
      // The problems may quote the answer: they are this terminal's to show its own user, and go nowhere else.
      throw new DraftRefusedError(
        'not drafted, and nothing was saved: the draft still cannot be used after one repair:\n' +
          outcome.problems.map((p) => `  - ${p}`).join('\n'),
      );
    case 'refused':
      // The paper changed under the action while the model wrote, or its brief did.
      throw new DraftRefusedError(
        `not drafted, and nothing was saved: the answer could not be handed in (${withoutAskAgain(outcome.message)})`,
      );
  }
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
    const waveMode = waveModeOf(args.n);
    const n = waveMode ? null : sectionNumberArg('write', args.n);
    if (!waveMode && n === null) return { ok: false, mode: 'invalid-input' };
    const maxParallel = maxParallelArg(args['max-parallel']);
    if (maxParallel === null) return { ok: false, mode: 'invalid-input' };
    // The slug is the outline's for section n, and a --slug must match it (it
    // names the folder only when there is no outline). Asked before a model is
    // looked for, as `plan` asks it.
    const paperRoot = projectRoot();
    const outline = n === null ? null : lastCheckedOutline(paperRoot);
    let target: { n: number; slug: string } | null = null;
    if (n !== null) {
      const slug = sectionSlugArg('write', paperRoot, n, args.slug, outline);
      if (slug === null) return { ok: false, mode: 'not-in-outline' };
      target = { n, slug };
    }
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
    if (target === null) {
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
    // Construct the goal-aware subscriber for a single-section re-do too, so a
    // re-write in learning/both mode still re-annotates TUTORIAL.md. goal=draft
    // yields undefined → the emit/flush below are no-ops and DRAFT.md is
    // byte-unchanged for every goal (the writer never sees the subscriber).
    const subscriber = makeSubscriberNonFatal(paperRoot);

    const { n: section, slug } = target;
    let written: { path: string; assigned: string[] };
    try {
      written = await writeOneSection(section, slug, force, drafterReads(paperRoot, outline));
    } catch (e) {
      if (e instanceof DraftRefusedError) {
        process.stderr.write(`pensmith write: section ${section} (${slug}): ${failureLine(e)}\n`);
        process.exitCode = e.exitCode;
        return { ok: false, mode: 'refused' };
      }
      throw e;
    }

    if (subscriber) {
      subscriber.emit({
        kind: 'section.written',
        payload: {
          n: section,
          slug,
          planPath: sectionPlan(section, slug, paperRoot),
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
