// bin/lib/drafter-request.ts — what a section's drafter is asked, built from the paper.
//
// A draft of section N is made from that section's PLAN.md, its entry in the
// outline, the paper's voice, and the works LIBRARY.json holds for the sources
// the plan assigns: nothing of another section. This file reads those, makes
// the refusals a draft is never asked through (no usable plan, a section
// already drafted, a placeholder plan, a library that cannot be read, none of
// the assigned sources in it), and returns the two parts of the prompt.
//
// Whoever asks for a draft takes the prompt from here: `pensmith write` in a
// terminal, and the drafter's action that a worker answers inside Claude Code
// (bin/lib/actions/roles.ts). The same function runs again when an answer is
// handed in, so a draft is judged against the sources as they are then.

import path from 'node:path';
import { renderDrafterPrompt, type DrafterInput } from './drafter-input.js';
import { readJsonRecord } from './json-record.js';
import { loadLibrary, type Library } from './library.js';
import type { lastCheckedOutline } from './outline-read.js';
import { paperDir } from './paths.js';
import { isNoLlmMode, isPlaceholderParsed } from './placeholder.js';
import { sectionEntry } from './plan-store.js';
import { sectionDraftIsAuthors } from './router.js';
import { StyleProfileSchema, type StyleProfile } from './schemas/style.js';
import { sourceContext } from './source-context.js';
import { styleMatchToVoiceHint } from './style-match.js';
import { draftRefusal, loadSectionPlan, unusablePlanReason, type SectionPlanFile } from './write-orchestrator.js';

// The voice when neither the plan nor a style profile gives one.
const DEFAULT_VOICE_HINT = 'formal academic tone';

// STYL-03 / Pitfall 7 — extract an EXPLICIT per-section voice direction from a
// section PLAN.md. A user can pin the section's voice either in frontmatter
// (`voice_hint: …`) or as a `Voice:` line inside the ## Brief body. Either form
// is the user's explicit per-section direction and MUST win over the inferred
// style-match render. Returns the trimmed direction, or '' when absent.
function planVoiceDirection(planMd: string): string {
  if (typeof planMd !== 'string' || planMd.length === 0) return '';
  // (a) frontmatter `voice_hint:` (the artifact contract names this token).
  const fmMatch = /(?:^|\n)voice_hint:\s*(.+)/.exec(planMd);
  if (fmMatch && typeof fmMatch[1] === 'string') {
    const v = fmMatch[1].replace(/^["']|["']$/g, '').trim();
    if (v.length > 0) return v;
  }
  // (b) a body `Voice: …` line (the ## Brief convention the RED test pins).
  const bodyMatch = /(?:^|\n)\s*Voice:\s*(.+)/.exec(planMd);
  if (bodyMatch && typeof bodyMatch[1] === 'string') {
    const v = bodyMatch[1].trim();
    if (v.length > 0) return v;
  }
  return '';
}

/**
 * STYL-03 / Pitfall 7 — resolve the drafter's effective voice hint by STRICT
 * priority:
 *
 *   1. an EXPLICIT PLAN.md voice direction (frontmatter `voice_hint:` or a
 *      `Voice:` line in the body) ALWAYS wins — the user's per-section
 *      direction is never overridden by the inferred style profile (T-08-05-02);
 *   2. else, when a style profile is present, the style-match render
 *      (styleMatchToVoiceHint — PURE, no I/O);
 *   3. else, the non-empty DEFAULT_VOICE_HINT.
 *
 * PURE — no I/O. The caller reads the section PLAN.md + STYLE.json from disk
 * and passes the parsed values in. Exported so the write-style-integration
 * contract test can pin the precedence directly.
 */
export function resolveVoiceHint(input: {
  planMd: string;
  styleProfile?: StyleProfile;
}): string {
  const planVoice = planVoiceDirection(input.planMd);
  if (planVoice.length > 0) return planVoice; // (1) section override WINS.
  if (input.styleProfile) return styleMatchToVoiceHint(input.styleProfile); // (2)
  return DEFAULT_VOICE_HINT; // (3) never empty.
}

/** `<root>/.paper/STYLE.json`: the paper's style profile (bin/lib/schemas/style.ts). */
export function styleProfileFile(paperRoot: string): string {
  return path.join(paperDir(paperRoot), 'STYLE.json');
}

/**
 * The paper's STYLE.json, when there is one that parses. A malformed or
 * partial STYLE.json falls back to the default tone; it never stops a draft.
 */
export function loadStyleProfile(paperRoot: string): StyleProfile | undefined {
  return readJsonRecord(styleProfileFile(paperRoot), StyleProfileSchema) ?? undefined;
}

/**
 * What every draft of one run reads alike, read once per run: the outline (as
 * lastCheckedOutline reads it), STYLE.json, and LIBRARY.json, loaded only when
 * a section has sources to show.
 */
export interface DrafterReads {
  outline: ReturnType<typeof lastCheckedOutline>;
  profile: StyleProfile | undefined;
  library: () => Promise<Library>;
}

/** The DrafterReads of the paper at `paperRoot`, with `outline` as the section list. LIBRARY.json is loaded once, when first asked for. */
export function drafterReads(paperRoot: string, outline: DrafterReads['outline']): DrafterReads {
  let library: Promise<Library> | undefined;
  return { outline, profile: loadStyleProfile(paperRoot), library: () => (library ??= loadLibrary(paperRoot)) };
}

/** Why a draft of a section is not asked for. */
export type DrafterRefusalCode =
  | 'plan_unusable'
  | 'no_plan'
  | 'already_drafted'
  | 'plan_placeholder'
  | 'library_unreadable'
  | 'no_source_in_library';

export interface DrafterRefusal {
  code: DrafterRefusalCode;
  /** Why, and what to do about it, as `pensmith write` says it after "not drafted: ". */
  reason: string;
}

/** Everything a draft of one section is asked with. */
export interface DrafterRequest {
  plan: SectionPlanFile;
  /** The citekeys the plan assigns. */
  assigned: string[];
  /** Those of them LIBRARY.json holds no work for: the drafter is not shown them and may not cite them. */
  missing: string[];
  input: DrafterInput;
  /** The system text of the call. */
  system: string;
  /** Its one user turn. */
  user: string;
}

/**
 * The request for a draft of section `n` of the paper at `paperRoot`, or why
 * none is made. `force` lets a section that is already drafted be drafted
 * again. `answering` says the request is read again for an answer to an
 * action already issued: the section is then `writing` for that action, and
 * a draft in its folder may be the action's own, saved before its save was
 * cut short, not one to keep. Reads files only.
 */
export async function drafterRequest(
  paperRoot: string,
  n: number,
  slug: string,
  force: boolean,
  reads: DrafterReads,
  answering = false,
): Promise<DrafterRequest | { refused: DrafterRefusal }> {
  // The PLAN.md is checked as a wave write checks it: one that cannot be
  // read, or whose frontmatter cannot be used, is planned again with --force.
  let plan: SectionPlanFile | null;
  try {
    plan = await loadSectionPlan(paperRoot, n, slug);
  } catch (e) {
    return { refused: { code: 'plan_unusable', reason: `${unusablePlanReason(n, e)}.` } };
  }
  const status = plan?.frontmatter.status ?? 'stub';
  // DRAFT.md is read whatever the status: a link out of .paper/ in it stops
  // the request here, before a forced one is built and sent. The reader
  // already leaves out the draft of an open action whose answer is written
  // (sectionDraftIsAuthors). The `answering` clause covers what it cannot see:
  // an answer being handed in whose file is not an answer yet (missing, empty
  // or a link), beside a draft in a `writing` section. Submit then refuses the
  // file, and leaves the action open, instead of ending it as superseded (the
  // test of submit with no answer written beside a draft holds it). In that
  // state the draft is the author's, and `write` and `next --json` close the
  // action instead; a written answer then replaces that draft, keeping it as
  // DRAFT.md.bak. Whether submit should end the action there too is open.
  const hasDraft = sectionDraftIsAuthors(paperRoot, n, slug, force) && !(answering && status === 'writing');
  const refusal = draftRefusal(n, status, force, hasDraft);
  if (refusal !== null) return { refused: { ...refusal, reason: `${refusal.reason}.` } };
  // No PLAN.md reads as a stub, which draftRefusal always refuses.
  if (plan === null) throw new Error(`section ${n} has no PLAN.md`);
  // A PLAN.md written under PENSMITH_NO_LLM holds a placeholder, not a plan.
  // A model asked to draft from it would invent the section.
  if (!isNoLlmMode() && isPlaceholderParsed(plan.text, plan.frontmatter)) {
    return {
      refused: {
        code: 'plan_placeholder',
        reason: 'its PLAN.md is a placeholder written without a model (PENSMITH_NO_LLM), not a plan. ' +
          `Plan the section with \`pensmith plan ${n} --force\`.`,
      },
    };
  }
  const { text: planMd, body, frontmatter: { assigned_sources: assigned } } = plan;

  // The works the plan assigns, from LIBRARY.json. An introduction or a
  // conclusion may assign none, and is then drafted to cite none.
  let sources: DrafterInput['sources'] = [];
  let missing: string[] = [];
  if (assigned.length > 0) {
    let library: Library;
    try {
      library = await reads.library();
    } catch (e) {
      return {
        refused: {
          code: 'library_unreadable',
          reason: `.paper/LIBRARY.json cannot be read (${(e as Error).message.split('\n')[0]}), ` +
            'so the sources its plan assigns cannot be shown to the drafter. Repair it, or run `pensmith research`.',
        },
      };
    }
    ({ sources, missing } = sourceContext(library, assigned));
    if (sources.length === 0) {
      return {
        refused: {
          code: 'no_source_in_library',
          reason: `none of the sources its plan assigns (${assigned.join(', ')}) is in .paper/LIBRARY.json, ` +
            'so it has nothing to cite. Add them (`pensmith add` or `pensmith research`), or plan the section again ' +
            `(\`pensmith plan ${n} --force\`).`,
        },
      };
    }
  }

  const { outline, profile } = reads;
  const { title, purpose, depends_on, word_target } = sectionEntry(outline, n, slug);
  const input: DrafterInput = {
    section: { number: n, slug, title, purpose, depends_on, word_target: word_target && word_target > 0 ? word_target : null },
    paper: { title: outline?.paper_title ?? '', thesis: outline?.stored?.thesis ?? '' },
    brief: body.trim() || `(The plan gives no brief: write the section "${title}" as the outline describes it.)`,
    voice: resolveVoiceHint({ planMd, ...(profile ? { styleProfile: profile } : {}) }),
    sources,
  };
  return {
    plan,
    assigned,
    missing,
    input,
    system: renderDrafterPrompt(input, assigned),
    user: `Write section ${n}, "${title}".`,
  };
}
