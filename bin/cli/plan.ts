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
// The plan is asked for as an agent action (bin/lib/actions/), as it is
// inside Claude Code: the action is issued (its brief and its record), this
// process sends the brief's prompt to the provider and writes the answer where
// a worker would, and `submit` decides whether it becomes PLAN.md
// (actions/run-agent.ts). So both tiers hold a plan to the same checks, and
// ACTIONS.log has the same lines.
//
// A section that already has a finished plan is refused unless --force is
// given. `--revise` repairs a flagged citation through bin/lib/revise.ts
// instead. `--research` is refused: no section-scoped search is wired yet.

import { defineCommand } from 'citty';
import { atomicWriteFile } from '../lib/atomic-write.js';
import { sectionPlan, projectRoot } from '../lib/paths.js';
import { runRevise } from '../lib/revise.js';
import { proposeSwap } from '../lib/revise-swap.js';
import { InsideClaudeCodeError, MissingApiKeyError, modelUnavailable, refuseNoModel, requireModel } from '../lib/anthropic.js';
import { outlineReadOnce, parseSectionNumber, printRefusal, resolveSectionSlug, sectionNumberOrWhy, sectionSlugProblem, type ArgumentChecks } from '../lib/section-slug.js';
import { isNoLlmMode, noLlmPlaceholderText } from '../lib/placeholder.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { readGate, stopForAnswer } from '../lib/gates.js';
import { renderPlan } from '../lib/plan-store.js';
import { plannerRequest, type PlannerRefusalCode } from '../lib/planner-request.js';
import { closeRefusedWork, runToEnd } from '../lib/actions/run-agent.js';
import { withoutAskAgain } from '../lib/actions/answer-file.js';

/**
 * What `plan <N> --revise` says where it would ask a model and cannot: inside
 * Claude Code the repair is made in a terminal in this alpha (the stream does
 * not hand it out), and in a terminal with no key the no-key message is given.
 */
const repairInTerminal = (n: number): { what: string; typeIt: string } => ({
  what: 'the repair of a flagged citation (a model proposes it and you approve the change)',
  typeIt: `pensmith plan ${n} --revise`,
});

/** How the result of a plan that was not asked for names it. */
const REFUSED_MODE: Record<PlannerRefusalCode, string> = {
  plan_unreadable: 'plan-unreadable',
  already_planned: 'already-planned',
  library_unreadable: 'no-library',
};

/**
 * Whether `plan` with `args` asks a model: planning a section always does,
 * and a citation repair does unless a change kept for the user's approval is
 * there to show or apply (one that no longer applies needs a new proposal,
 * which asks then). Inside Claude Code a step that asks one is refused. A
 * repair asks this before it looks for a key, and `--dry-run` asks it for
 * both, so the two cannot come to say different things.
 */
export function asksModel(args: Record<string, unknown>, root: string): boolean {
  if (args['revise'] !== true) return true;
  const n = parseSectionNumber(args['n']);
  return args['yolo'] === true || n === null || readGate(root, 'revise', n) === null;
}

/** The line that refuses `--research` (no final newline). */
const researchUnavailable = (n: number): string =>
  'pensmith plan: --research is not available in this version, so nothing was searched or written. ' +
  'Run `pensmith research` to search the registries for the paper, or `pensmith add <doi | arXiv ID | PDF>` to add a work, ' +
  `then \`pensmith plan ${n} --force\` to plan the section with it.`;

/** What the record of a refused `plan` names: the first of the three checks of argumentChecks that refuses, as the checks were once separate. */
const refusedMode = (args: Record<string, unknown>): 'invalid-input' | 'research-unavailable' | 'not-in-outline' =>
  parseSectionNumber(args['n']) === null ? 'invalid-input' : typeof args['research'] === 'string' ? 'research-unavailable' : 'not-in-outline';

/** What `plan` refuses in the words it was typed with, in the order it asks: the number, `--research`, then the slug. */
export const argumentChecks: ArgumentChecks = {
  refusals: (args, root, outline) => {
    const num = sectionNumberOrWhy('plan', args['n']);
    if (num.n === null) return num.why;
    return typeof args['research'] === 'string' ? researchUnavailable(num.n) : sectionSlugProblem('plan', root, num.n, args['slug'], outline?.());
  },
};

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
    // The number, `--research` and the slug are refused here by the checks the dry run reports (argumentChecks).
    // No section-scoped search is wired in this version: saying a search ran when none did, and writing a
    // RESEARCH.md the router reads as research done, would tell the user the registries hold nothing.
    // The outline is read once: the list the slug was checked against is the list the section is planned from.
    const outlineOf = outlineReadOnce(root);
    if (printRefusal(argumentChecks.refusals(args, root, outlineOf))) return { ok: false, mode: refusedMode(args) };
    const n = parseSectionNumber(args.n)!;
    const outline = outlineOf();
    const slug = resolveSectionSlug(root, n, args.slug, outline)!; // the check above found it in this list

    // `plan <N> --revise` repairs a citation through runRevise, whose
    // membership guard refuses a replacement outside assigned_sources.
    // A change kept for the user's approval is shown or applied with no model
    // call, so it needs no key; otherwise a missing key is said first. A kept
    // change that no longer applies needs a new proposal, which asks for the
    // key then. Inside Claude Code the proposal is the session's to make, so
    // the same two points refuse, before the key is looked for.
    if (args.revise === true) {
      const noModel = asksModel(args, root) ? await modelUnavailable() : null;
      if (noModel !== null) return refuseNoModel('plan', noModel, repairInTerminal(n));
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
        if (e instanceof InsideClaudeCodeError || e instanceof MissingApiKeyError) return refuseNoModel('plan', e, repairInTerminal(n));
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
    const noModel = await modelUnavailable();
    if (noModel !== null) return refuseNoModel('plan', noModel, 'plans this section');

    // The refusals and the prompt are the planner's, whoever asks for the
    // plan: a finished plan (or a PLAN.md the user broke) is replaced only
    // with --force, and without a readable library no plan could be checked.
    const force = args.force === true;
    const asked = plannerRequest(root, n, slug, force, outline, false);
    if ('refused' in asked) {
      await closeRefusedWork(root, { role: 'section-planner', section: { n, slug }, force });
      process.stderr.write(`pensmith plan: ${asked.refused.reason}\n`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false, mode: REFUSED_MODE[asked.refused.code] };
    }

    const targetPath = sectionPlan(n, slug, root);
    if (isNoLlmMode()) {
      // No model runs, so no work is handed to one: code still writes the
      // frontmatter; the body is the flagged placeholder, which verify,
      // compile and done refuse.
      await atomicWriteFile(targetPath, renderPlan(asked.entry, null, noLlmPlaceholderText(asked.user)));
      process.stdout.write(`pensmith plan: wrote placeholder PLAN.md to ${targetPath}\n`);
      return { ok: true, path: targetPath, mode: 'placeholder' };
    }

    const planned = await runToEnd(root, { role: 'section-planner', section: { n, slug }, force });
    if (!planned.ok) {
      process.stderr.write(`pensmith plan: ${planned.reason}\n`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false, mode: 'refused' };
    }
    const { outcome } = planned;
    switch (outcome.kind) {
      case 'accepted':
        process.stdout.write(`pensmith plan: wrote PLAN.md to ${targetPath}\n`);
        return { ok: true, path: targetPath };
      case 'failed': {
        // The problems may quote the answer: they are this terminal's to show its own user, and go nowhere else.
        const { problems } = outcome;
        process.stderr.write(`pensmith plan: the plan for section ${n} (${slug}) cannot be used; nothing was written:\n${problems.map((p) => `  - ${p}\n`).join('')}`);
        process.exitCode = EXIT_REFUSED;
        return { ok: false, mode: 'refused', problems };
      }
      case 'refused': {
        // The paper changed under the action while the model wrote, or its brief did.
        const why = withoutAskAgain(outcome.message);
        process.stderr.write(`pensmith plan: the plan for section ${n} (${slug}) was not saved: the answer could not be handed in (${why}); nothing was written.\n`);
        process.exitCode = EXIT_REFUSED;
        return { ok: false, mode: 'refused' };
      }
    }
  },
});

export default planCommand;
