// bin/cli/plan.ts — `pensmith plan <n>`: plan one section.
//
// The section planner returns the plan's content as JSON to a schema
// (structured output): the sources the section cites, its claims, a brief for
// the drafter and a voice line. Code checks it (bin/lib/plan-store.ts: every
// source is one LIBRARY.json holds, every claim's sources are among them, the
// brief is not empty), sends a failing answer back once with the problems, and refuses
// (exit 2, nothing written) if it still fails. Code then writes PLAN.md: its
// frontmatter (section, slug, title and depends_on from the outline, status
// 'planned') and a body made of the brief, the voice line and the claims.
//
// A section that already has a finished plan is refused unless --force is
// given. `--revise` repairs a flagged citation through bin/lib/revise.ts
// instead. `--research` is refused: no section-scoped search is wired yet.

import { defineCommand } from 'citty';
import { atomicWriteFile, readFileOrNullSync } from '../lib/atomic-write.js';
import { sectionPlan, projectRoot } from '../lib/paths.js';
import { runRevise } from '../lib/revise.js';
import { proposeSwap } from '../lib/revise-swap.js';
import { InsideClaudeCodeError, MissingApiKeyError, modelUnavailable, refuseNoModel, requireModel } from '../lib/anthropic.js';
import { loadPrompt, interpolate } from '../lib/prompt-loader.js';
import { parseSectionNumber, sectionNumberArg, sectionSlugArg } from '../lib/section-slug.js';
import { isPlaceholderText } from '../lib/placeholder.js';
import { readSectionState } from '../lib/router.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { readGate, stopForAnswer } from '../lib/gates.js';
import { frontmatterProblem, parseFrontmatter } from '../lib/frontmatter.js';
import { escapeTemplateTokens } from '../lib/intake-parse.js';
import { readIntake } from '../lib/intake-record.js';
import { readLibrarySync } from '../lib/library.js';
import { renderLibraryContext } from '../lib/source-context.js';
import { lastCheckedOutline } from '../lib/outline-read.js';
import { planProblems, renderPlan, sectionEntry, SectionPlanSchema, type SectionEntry } from '../lib/plan-store.js';
import { completeChecked } from '../lib/structured-call.js';

/** What Claude does in place of `plan <N> --revise`, in the words of the refusal given inside Claude Code. */
const REPAIRS = 'proposes the repair of the flagged citation';

/** The list `plan` reads the section from: the outline, as last checked. */
type CheckedOutline = ReturnType<typeof lastCheckedOutline>;

/** The briefs of the planned sections `entry` depends on, as data for the prompt. */
function upstreamPlans(root: string, outline: CheckedOutline, entry: SectionEntry): string {
  if (!outline) return '[]';
  const out: Array<{ slug: string; brief: string }> = [];
  for (const dep of entry.depends_on) {
    const s = outline.sections.find((x) => x.slug === dep);
    if (!s) continue;
    const text = readFileOrNullSync(sectionPlan(s.n, s.slug, root), 'utf8');
    if (text === null) continue; // not planned yet
    try {
      const { body, frontmatter } = parseFrontmatter(text);
      if (frontmatter['status'] !== 'stub' && frontmatter['placeholder'] !== true) out.push({ slug: s.slug, brief: body.trim().slice(0, 2000) });
    } catch {
      // frontmatter that cannot be read: not planned yet
    }
  }
  return escapeTemplateTokens(JSON.stringify(out, null, 2));
}

/**
 * Whether `plan` with `args` asks a model: planning a section always does,
 * and a citation repair does unless a change kept for the user's approval is
 * there to show or apply (one that no longer applies needs a new proposal,
 * which asks then). Inside Claude Code a step that asks one is refused. The
 * run asks this before it looks for a key, and `--dry-run` asks it too, so
 * the two cannot come to say different things.
 */
export function asksModel(args: Record<string, unknown>, root: string): boolean {
  if (args['revise'] !== true) return true;
  const n = parseSectionNumber(args['n']);
  return args['yolo'] === true || n === null || readGate(root, 'revise', n) === null;
}

export const planCommand = defineCommand({
  meta: {
    name: 'plan',
    description: 'Generate a per-section PLAN.md (one section at a time). --revise repairs a verifier-flagged citation.',
  },
  args: {
    n: {
      type: 'positional',
      description: 'Section number (1-based).',
      required: true,
      valueHint: '3',
    },
    slug: {
      type: 'string',
      description: "Section slug: the outline's for this section, which --slug must match. Only with no outline does it name the folder.",
    },
    revise: {
      type: 'boolean',
      description: 'Repair a verifier-flagged citation (delegates to bin/lib/revise.ts runRevise).',
      default: false,
    },
    research: {
      type: 'string',
      description: 'Not available in this version (refused, exit 2): use `pensmith research` or `pensmith add`.',
    },
    force: {
      type: 'boolean',
      description: 'Plan again, replacing a finished PLAN.md.',
      default: false,
    },
    yolo: {
      type: 'boolean',
      description: 'Skip approval gates.',
      default: false,
    },
  },
  async run({ args }) {
    const root = projectRoot();
    const n = sectionNumberArg('plan', args.n);
    if (n === null) return { ok: false, mode: 'invalid-input' };
    // No section-scoped search is wired in this version. Saying a search ran
    // when none did, and writing a RESEARCH.md the router reads as research
    // done, would tell the user the registries hold nothing.
    if (typeof args.research === 'string') {
      process.stderr.write(
        'pensmith plan: --research is not available in this version, so nothing was searched or written. ' +
          'Run `pensmith research` to search the registries for the paper, or `pensmith add <doi | arXiv ID | PDF>` to add a work, ' +
          `then \`pensmith plan ${n} --force\` to plan the section with it.\n`,
      );
      process.exitCode = EXIT_REFUSED;
      return { ok: false, mode: 'research-unavailable' };
    }
    const outline = lastCheckedOutline(root);
    const slug = sectionSlugArg('plan', root, n, args.slug, outline);
    if (slug === null) return { ok: false, mode: 'not-in-outline' };

    // `plan <N> --revise` repairs a citation through runRevise, whose
    // membership guard refuses a replacement outside assigned_sources.
    // A change kept for the user's approval is shown or applied with no model
    // call, so it needs no key; otherwise a missing key is said first. A kept
    // change that no longer applies needs a new proposal, which asks for the
    // key then. Inside Claude Code the proposal is the session's to make, so
    // the same two points refuse, before the key is looked for.
    if (args.revise === true) {
      const noModel = asksModel(args, root) ? await modelUnavailable() : null;
      if (noModel !== null) return refuseNoModel('plan', noModel, REPAIRS);
      let result: Awaited<ReturnType<typeof runRevise>>;
      try {
        result = await runRevise({
          paperRoot: root,
          n,
          slug,
          yolo: args.yolo === true,
          // The key is checked again before each proposal, so one removed
          // between --yolo's attempts stops the next one. Inside Claude Code
          // no proposal is asked for, and the key is not looked for.
          proposeSwap: async (vars, paperRoot) => {
            await requireModel();
            return proposeSwap(vars, paperRoot);
          },
        });
      } catch (e) {
        if (e instanceof InsideClaudeCodeError || e instanceof MissingApiKeyError) return refuseNoModel('plan', e, REPAIRS);
        throw e;
      }
      if (result.pending) {
        // No terminal to ask in: the checked change waits for the user's answer.
        // The change is shown as revise prepares it now (with the replacement
        // work as LIBRARY.json holds it now).
        return stopForAnswer(`pensmith plan --revise: ${result.message}`, result.pending, 'revise-approval', {
          section: n,
          flagged_citekey: result.flagged_citekey,
          change: result.pendingChange ?? '',
        });
      }
      process.stdout.write(`pensmith plan --revise: ${result.message}\n`);
      // A change the user rejected, one that could not be applied, and a
      // proposal that could not be used are refused steps: DRAFT.md is unchanged.
      const refused = result.rejected === true || (!result.accepted && result.rejectedReason !== undefined);
      if (refused) process.exitCode = EXIT_REFUSED;
      return { ok: !result.retryExhausted && !refused, mode: 'revise', ...result };
    }

    // Inside Claude Code the session plans, not this process; in a terminal
    // there is no planner to ask without a key. Either way plan says so.
    const noModel = asksModel(args, root) ? await modelUnavailable() : null;
    if (noModel !== null) return refuseNoModel('plan', noModel, 'plans this section');

    // A finished plan is the user's work, and so is a PLAN.md they broke while
    // editing it: replace either only when asked to. An outline stub, and a
    // placeholder no model wrote, are not finished plans.
    const targetPath = sectionPlan(n, slug, root);
    const existing = readSectionState(targetPath);
    if (!existing.absent && args.force !== true) {
      // unreadable: refused below, as corrupt
      const text = readFileOrNullSync(targetPath, 'utf8') ?? '';
      const broken = existing.corrupt ? 'it cannot be read' : frontmatterProblem(text);
      if (!isPlaceholderText(text) && (broken !== null || existing.status !== 'stub')) {
        process.stderr.write(
          broken !== null
            ? `pensmith plan: section ${n} (${slug}) has a PLAN.md whose frontmatter cannot be read (${broken}); nothing was changed. ` +
                `Fix it, or run \`pensmith plan ${n} --force\` to replace it with a new plan.\n`
            : `pensmith plan: section ${n} (${slug}) already has a plan (status ${existing.status}); nothing was changed. ` +
                `Run \`pensmith plan ${n} --force\` to plan it again, or \`pensmith plan ${n} --revise\` to repair a flagged citation.\n`,
        );
        process.exitCode = EXIT_REFUSED;
        return { ok: false, mode: broken !== null ? 'plan-unreadable' : 'already-planned' };
      }
    }

    // The planner's sources are checked against LIBRARY.json; without it no
    // plan could pass, so nothing is asked (or billed).
    const library = readLibrarySync(root);
    if (!library) {
      process.stderr.write(
        `pensmith plan: .paper/LIBRARY.json cannot be read, so a plan's sources cannot be checked; nothing was asked or written. ` +
          `Run \`pensmith research\`, or repair .paper/LIBRARY.json.\n`,
      );
      process.exitCode = EXIT_REFUSED;
      return { ok: false, mode: 'no-library' };
    }
    const libraryKeys = new Set(library.entries.map((e) => e.id));
    const entry = sectionEntry(outline, n, slug);
    const intake = readIntake(root);
    const system = interpolate(loadPrompt('section-planner'), {
      section: escapeTemplateTokens(JSON.stringify({
        number: entry.n, slug: entry.slug, title: entry.title, purpose: entry.purpose, depends_on: entry.depends_on,
        word_target: entry.word_target, outline_sources: entry.assigned_sources,
      })),
      topic: escapeTemplateTokens(intake?.topic || '(no topic recorded)'),
      discipline: escapeTemplateTokens(intake?.discipline ?? 'other'),
      upstreamPlans: upstreamPlans(root, outline, entry),
      candidateSources: renderLibraryContext(library),
    });
    const answer = await completeChecked({
      system,
      messages: [{ role: 'user', content: `Plan section ${entry.n}, "${entry.title}".` }],
      role: 'plan',
      scope: 'section',
      scopeId: `plan-${n}`,
      schema: SectionPlanSchema,
      problemsOf: (plan) => planProblems(plan, libraryKeys),
      noun: 'plan',
    });
    if ('placeholder' in answer) {
      // No model ran (PENSMITH_NO_LLM): code still writes the frontmatter; the
      // body is the flagged placeholder, which verify, compile and done refuse.
      await atomicWriteFile(targetPath, renderPlan(entry, null, answer.placeholder.text));
      process.stdout.write(`pensmith plan: wrote placeholder PLAN.md to ${targetPath}\n`);
      return { ok: true, path: targetPath, mode: 'placeholder' };
    }
    if ('problems' in answer) {
      const { problems } = answer;
      process.stderr.write(`pensmith plan: the plan for section ${n} (${slug}) cannot be used; nothing was written:\n${problems.map((p) => `  - ${p}\n`).join('')}`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false, mode: 'refused', problems };
    }

    await atomicWriteFile(targetPath, renderPlan(entry, answer.value));
    process.stdout.write(`pensmith plan: wrote PLAN.md to ${targetPath}\n`);
    return { ok: true, path: targetPath };
  },
});

export default planCommand;
