// bin/cli/revise.ts — `pensmith revise --section N` verb (WRTE-02, PLAN-02/03).
//
// THIN ORCHESTRATOR: this verb delegates 100% to bin/lib/revise.ts::runRevise
// (the single Tier-1/Tier-2 chokepoint, D-06). No business logic lives here.
//
// Surface note: `revise` is NOT one of the verbs (UX02_VERBS, owned by
// bin/lib/verbs.ts and gated by tests/cli-verbs.test.ts +
// tests/workflows-keyequal.test.ts, bijective with workflows/).
// The canonical user-facing revise surface is `pensmith plan <N> --revise`
// (PLAN-02; workflows/plan.md step 7), which also delegates to runRevise — so
// both the standalone command exported here and the `plan --revise` path share
// the identical chokepoint. This file exists so the chokepoint has a citty
// CommandDef surface (and so future top-level promotion is a one-line
// dispatcher edit) without adding a verb.
//
// Phase 11 (GEN-02 / GEN-06): the local deterministic-remove proposeSwap stub is REMOVED.
// The shared real proposeSwap from bin/lib/revise-swap.ts calls complete() with
// the hash-pinned 'revise-swap' prompt. A fail-loud probe fires BEFORE runRevise:
// if no API key is configured (and PENSMITH_NO_LLM=1 is not set), the verb
// prints a banner to stderr + sets exitCode=1 + returns ok:false without calling
// runRevise. The membership guard in runRevise (T-04-14 / T-11-09) is untouched.
// The probe is the key check alone (keyMissing). It does not ask whether
// Claude Code started the process, as a verb's step does (modelUnavailable):
// with a key every run goes on to runRevise, so what asks no model runs there
// too (nothing to revise, a kept change shown again or applied on the user's
// answer). A new proposal is refused there by the shared proposeSwap, before
// the model and before the PENSMITH_NO_LLM placeholder (InsideClaudeCodeError,
// which the dispatcher reports as a refusal). With no key the command still
// gives the terminal's no-key message there; what it should say instead is for
// the task that makes it a verb. tests/revise-command.test.ts holds the rest.

import { defineCommand } from 'citty';
import { runRevise } from '../lib/revise.js';
import { proposeSwap } from '../lib/revise-swap.js';
import { keyMissing, refuseNoKey } from '../lib/anthropic.js';
import { sectionNumberArg, sectionSlugArg } from '../lib/section-slug.js';
import { projectRoot } from '../lib/paths.js';

export const reviseCommand = defineCommand({
  meta: {
    name: 'revise',
    description: 'Swap or remove a verifier-flagged citation in one section (approval-gated).',
  },
  args: {
    n: {
      type: 'positional',
      description: 'Section number (1-based). Alias: --section.',
      required: false,
      valueHint: '3',
    },
    section: {
      type: 'string',
      description: 'Section number (alias of the positional <n>).',
    },
    slug: {
      type: 'string',
      description: 'Section slug (lowercase-kebab); needed only with no outline, where it names the section\'s folder.',
    },
    research: {
      type: 'string',
      description: 'Not available in this version: no section-scoped search is wired, so it is refused and nothing is searched or written.',
    },
    yolo: {
      type: 'boolean',
      description: 'Skip the approval gate and auto-accept (retry cap 2 → RETRY_EXHAUSTED).',
      default: false,
    },
  },
  async run({ args }) {
    const n = sectionNumberArg('revise', args.n ?? args.section);
    if (n === null) return { ok: false, status: 'invalid-input' };
    const root = projectRoot();
    const slug = sectionSlugArg('revise', root, n, args.slug);
    if (slug === null) return { ok: false, status: 'not-in-outline' };
    const research = typeof args.research === 'string' && args.research.length > 0 ? args.research : undefined;

    // GEN-06 fail-loud probe: a key must be configured BEFORE runRevise
    // (PENSMITH_NO_LLM=1 answers from the offline mock and needs none). The
    // key's value is never logged — T-11-12 / T-01-07.
    const noKey = await keyMissing();
    if (noKey) return refuseNoKey('revise', noKey);

    const result = await runRevise({
      paperRoot: root,
      n,
      slug,
      yolo: args.yolo === true,
      ...(research ? { research } : {}),
      // Real proposeSwap from bin/lib/revise-swap.ts (GEN-02).
      // runRevise owns parsing the returned JSON + the membership guard that
      // rejects any replacement_citekey ∉ assigned_sources (T-04-14 / T-11-09).
      proposeSwap,
    });

    process.stdout.write(`pensmith revise: ${result.message}\n`);
    return { ok: !result.retryExhausted, ...result };
  },
});

export default reviseCommand;
