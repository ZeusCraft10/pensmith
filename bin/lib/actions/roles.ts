// bin/lib/actions/roles.ts — the roles a model plays, and what each one's answer may become.
//
// An agent action asks a model for one thing: a plan of a section, a draft of
// a section, an outline. A role says, for one such thing, what the prompt is made from,
// which refusals come before any prompt, what schema and what further checks
// the answer must pass, and which of the paper's files an accepted answer
// becomes. Nothing else of the engine knows any of that, and `submit` goes by
// this table alone.
//
// The table is closed. An answer can only ever become what its role's `apply`
// writes, and no `apply` here writes a verdict, a verification file, the
// bibliography, an answer to a gate, an approval or an acknowledgement: those
// come from `verify`, which works them out, and from the person. An accepted
// plan is the section's PLAN.md, with a status the code writes; an accepted
// draft leaves its section `written`, which is where `verify` picks it up. An
// accepted outline proposal is not the outline: it is kept, unanswered, in the
// outline's gate, and it becomes the outline only when the person approves it.
//
// A role's `prepare` runs twice: when the action is issued, and again when an
// answer is handed in. The second run reads the paper as it is then, so the
// answer is judged against the sources the section has at that moment, and a
// `binding` that no longer matches the first run's says the answer was written
// for a paper that has since changed.

import { existsSync } from 'node:fs';
import path from 'node:path';
import type { z } from 'zod/v4';
import type { BudgetSpec } from '../budget.js';
import type { LlmRole } from '../generator.js';
import type { Ux02Verb } from '../verbs.js';
import { atomicWriteFile, PaperLinkError, readFileGuardedSync, readFileOrNullSync } from '../atomic-write.js';
import { isPlaceholderText } from '../placeholder.js';
import { styleForChecks } from '../citation-style.js';
import { draftProblems, SectionDraftSchema, type SectionDraft } from '../drafter-input.js';
import { drafterReads, drafterRequest, styleProfileFile, type DrafterRefusalCode } from '../drafter-request.js';
import { libraryFile } from '../library.js';
import { ClarifierSchema, withoutThesisMark, type ClarifierAnswer } from '../intake-record.js';
import { keepQuestions } from '../intake-pending.js';
import { clarifierRequest, keepStartingAssignment, resolvePaperMeta } from '../intake-request.js';
import { clarifierSource, type ClarifierRefusalCode } from '../intake-stage.js';
import { keepOutline, type OutlineFlags } from '../outline-gate.js';
import { lastCheckedOutline, outlineListFile } from '../outline-read.js';
import { outlineInputs, outlineRequest, unwantedCounterargument, type OutlineChecks, type OutlineRefusalCode } from '../outline-request.js';
import { numberOutline, outlineProblems, ProposedOutlineSchema, type ProposedOutline } from '../outline-store.js';
import { paperDir, paperOutlineFile, paperProjectFile, researchEvaluationFile, researchScopesFile, sectionDraft, sectionGaps, sectionPlan, sectionVerification } from '../paths.js';
import { readSectionDraft } from '../router.js';
import { planProblems, renderPlan, SectionPlanSchema, type SectionEntry, type SectionPlan } from '../plan-store.js';
import { updatePlanFrontmatter } from '../plan-status.js';
import { plannerInputs, plannerRequest, type PlannerRefusalCode } from '../planner-request.js';
import { EvaluationSchema, evaluationProblems, ScopesAnswerSchema, scopeProblems, type Evaluation, type ScopesAnswer } from '../research-answers.js';
import { keepEvaluation, keepFallbackScope, keepScopes } from '../research-gate.js';
import { disambiguatorInputs, disambiguatorRequest, evaluatorInputs, evaluatorRequest, researchContext } from '../research-request.js';
import { readCandidates, readEvaluation, readScopes, type CandidatesFile } from '../research-store.js';
import { checkRepair, keepRepair, readRepair, reviseAttempts, ReviseSwapSchema, type NoRepairCode, type Repair, type ReviseSwapProposal } from '../revise.js';
import { clearReviseOutcome, recordReviseOutcome } from '../revise-outcome.js';
import { reviseSwapRequest } from '../revise-swap.js';
import { fileSha256, sha256 } from '../verify/verification-record.js';
import { continueOn, inTerminal, redo, replan, sectionWords, whereAmI } from './attention.js';
import type { PromptParts } from './brief.js';
import type { StopAction, UserCan } from './types.js';

/** The section an action is for: its number, its slug, and its folder's name. */
export interface SectionRef {
  n: number;
  slug: string;
  folder: string;
}

/** What an action of a role is asked about. */
export interface RoleRequest {
  /** Null for a role of the paper as a whole. */
  section: SectionRef | null;
  /** Do it again where it was already done. */
  force: boolean;
  /** The outline author's: the counterargument section the intake asks for is waived for this paper. */
  noCounter?: boolean;
}

/** A role's reading of the paper for one request. */
export interface Prepared<C> {
  prompt: PromptParts;
  /**
   * Hashes of what the prompt was made from. An answer is used only while
   * every one of them still matches. What another section owns, and what the
   * engine itself rewrites while the action is open, is in none of them. The
   * store adds the hash of `prompt` itself (bindingOf in store.ts), so what is
   * named here is what may change without changing the prompt and must still
   * supersede the action.
   */
  binding: Record<string, string>;
  /** The paper's files the prompt was made from, relative to the paper's folder, with forward slashes. */
  inputs: string[];
  /** What the role's own checks and its `apply` need of the paper. */
  context: C;
}

export type PrepareResult<C> =
  | { ok: true; prepared: Prepared<C> }
  /** `reason` is written for a terminal and may name a command; `code` is for everything else. */
  | { ok: false; code: string; reason: string };

/**
 * How the action stream words a refusal of a role's `prepare`: the stop's
 * reason, what is wrong ("<the work> is not asked for: <why>"), and the ways
 * on. In the stream's words, with no command and none of the refusal's own
 * text, which names commands and files.
 */
export interface Refusal {
  reason: StopAction['reason'];
  why: string;
  userCan: UserCan[];
}

/** How a runner in a terminal sends a role's prompt: the model setting it uses, and the labels of its row in the cost ledger. */
export interface RoleCall {
  role: LlmRole;
  scope: BudgetSpec['scope'];
  scopeId: string;
}

export interface Role<T = unknown, C = unknown> {
  name: RoleName;
  /** Whether an action of the role is for one section or for the paper. */
  scope: 'section' | 'paper';
  /** What the answer is called where a refused one is sent back ("This <noun> cannot be used"). */
  noun: string;
  /** The work of an action of the role, as a sentence opens ("Drafting section 2 (methods)"). Names no command. */
  doing(request: RoleRequest): string;
  /**
   * The command that does this work in a terminal, as a verb and its
   * arguments: there the command issues the action, runs it and hands the
   * answer in. A terminal's account of the next step names it.
   */
  terminal(request: RoleRequest): { verb: Ux02Verb; args: string[] };
  /** How a runner in a terminal sends the prompt (run-agent.ts). */
  call(request: RoleRequest): RoleCall;
  /** How many answers one action takes before it has failed, at most. A role with `attempts` is issued that number instead. */
  maxAttempts: number;
  /** For a role whose number depends on whether a --yolo the user typed is in force: how many an action issued now takes. */
  attempts?(yolo: boolean): number;
  /** What the answer's `result` must be. */
  schema: z.ZodType<T>;
  /**
   * Read the paper for `request`: the prompt and its binding, or why no prompt is made. Writes nothing.
   * `answering` is set when an answer to the action is being handed in, and not when it is issued.
   */
  prepare(paperRoot: string, request: RoleRequest, answering?: boolean): Promise<PrepareResult<C>>;
  /**
   * Set for a role whose open action is the next step only while the paper is
   * as it was asked about. A plan or a draft is still wanted when a source of
   * it changes, and is asked for again; a repair of a citation is not, once
   * the user has mended the draft, kept the source or verified the section.
   */
  asAskedOnly?: true;
  /** The words of the refusal `prepare` gave with this `code`; null for a code the role does not name. */
  refusal(request: RoleRequest, code: string): Refusal | null;
  /**
   * What issuing changes in the paper before the model is asked. Returns what
   * `undo` needs to put it back, or null when nothing was changed.
   */
  begin(paperRoot: string, request: RoleRequest, context: C): Promise<string | null>;
  /** Put back what `begin` changed, for an action that ended without an accepted answer. */
  undo(paperRoot: string, request: RoleRequest, restore: string | null): Promise<void>;
  /** Every reason a schema-valid `value` cannot be used; empty when it can. A reason may quote the value. */
  problems(value: T, context: C): string[];
  /** For a role whose accepted answer has a place that can be blocked: refuse, by name, when it cannot be kept there. */
  assertCanKeep?(paperRoot: string, section: SectionRef | null): void;
  /** Make `value` part of the paper. Returns the counts and paths `submit` prints. */
  apply(paperRoot: string, request: RoleRequest, value: T, context: C): Promise<Record<string, number | string>>;
  /**
   * For a role whose work goes on without its answer: what the paper keeps
   * when every answer was refused, so that the step that waited on it can go
   * on. It writes what `apply` writes of a paper that has no answer to use,
   * and nothing the user's answer decides.
   */
  exhausted?(paperRoot: string, request: RoleRequest, context: C): Promise<void>;
}

export const ROLE_NAMES = ['section-planner', 'section-drafter', 'outline-author', 'topic-disambiguator', 'source-evaluator', 'intake-clarifier', 'revise-swap'] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

/** `file` relative to the paper's folder, as an action lists its inputs. */
export function relativeToPaper(paperRoot: string, file: string): string {
  return path.relative(paperRoot, file).split(path.sep).join('/');
}

/** The section of a request to a section's role. */
function sectionOf(request: RoleRequest): SectionRef {
  if (request.section === null) throw new Error('this role is for one section, and the request names none');
  return request.section;
}

// ---- section-planner ----

interface PlannerContext {
  /** The citekeys LIBRARY.json holds, which a plan may assign. */
  libraryKeys: ReadonlySet<string>;
  /** The section as the outline has it, which PLAN.md's frontmatter is written from. */
  entry: SectionEntry;
}

/** What the action stream says of each refusal of a plan (planner-request.ts), for section `n`. */
const PLANNER_REFUSALS: Record<PlannerRefusalCode, (n: number) => Refusal> = {
  already_planned: (n) => ({
    reason: 'blocked',
    why: 'the section is already planned, and nothing was changed.',
    userCan: [replan(n), continueOn()],
  }),
  plan_unreadable: (n) => ({
    reason: 'blocked',
    why: 'the section\'s plan cannot be read as a plan, and replacing a file you may have edited needs your asking for it.',
    userCan: [replan(n), whereAmI()],
  }),
  library_unreadable: () => ({
    reason: 'needs_user',
    why: 'the paper\'s library of sources cannot be read, so the sources a plan assigns cannot be checked. The library needs repairing.',
    userCan: [whereAmI()],
  }),
};

const sectionPlanner: Role<SectionPlan, PlannerContext> = {
  name: 'section-planner',
  scope: 'section',
  noun: 'plan',
  doing: (request) => {
    const { n, slug } = sectionOf(request);
    return `Planning ${sectionWords(n, slug)}${request.force ? ' again' : ''}`;
  },
  terminal: (request) => ({ verb: 'plan', args: [String(sectionOf(request).n), ...(request.force ? ['--force'] : [])] }),
  // The model setting and the ledger row `pensmith plan` has always used.
  call: (request) => ({ role: 'plan', scope: 'section', scopeId: `plan-${sectionOf(request).n}` }),
  maxAttempts: 2,
  schema: SectionPlanSchema,

  async prepare(paperRoot, request) {
    const { n, slug } = sectionOf(request);
    // Read as `next --json` reads everything: a PLAN.md it cannot read is the refusal's to say, not stderr's.
    const asked = plannerRequest(paperRoot, n, slug, request.force, lastCheckedOutline(paperRoot), true);
    if ('refused' in asked) return { ok: false, ...asked.refused };
    const { entry, existing, upstream, libraryKeys, system, user } = asked;
    return {
      ok: true,
      prepared: {
        prompt: { system, user },
        // Everything else the plan is made from is in the prompt, which the store binds an action to. The plan it
        // replaces is not: an edit of it while the model works is the author's, and the answer is for another file.
        binding: { plan_file: sha256(existing ?? '') },
        inputs: plannerInputs(paperRoot, entry, upstream).map((f) => relativeToPaper(paperRoot, f)),
        context: { libraryKeys: new Set(libraryKeys), entry },
      },
    };
  },

  refusal: (request, code) => (Object.hasOwn(PLANNER_REFUSALS, code) ? PLANNER_REFUSALS[code as PlannerRefusalCode](sectionOf(request).n) : null),

  // The stub, or the plan to be replaced, stays as it is until a plan is accepted:
  // a plan that never comes leaves the paper as it was, and nothing is put back.
  begin: () => Promise.resolve(null),
  undo: () => Promise.resolve(),

  problems: (plan, context) => planProblems(plan, context.libraryKeys),

  async apply(paperRoot, request, plan, context) {
    const { n, slug } = sectionOf(request);
    // The frontmatter is the code's (status `planned`), whatever the answer said.
    await atomicWriteFile(sectionPlan(n, slug, paperRoot), renderPlan(context.entry, plan));
    return { claims: plan.claims.length };
  },
};

// ---- section-drafter ----

interface DrafterContext {
  /** The citekeys the draft may cite: the assigned sources the library holds. */
  sourceKeys: string[];
  /** The plan's status as it was read. */
  status: string;
  title: string;
  /** The paper's citation style, which the draft's check reads typed citations by. */
  style: string | undefined;
}

// What renderGaps writes and gapsOnRecord reads back.
const GAPS_HEAD = '# Gaps: section ';
const GAPS_WHY = 'Why it was left out: ';
const NO_GAPS = 'The drafter left no claim of the plan out of the draft.';

/** GAPS.md: the claims a draft left out, for the author to read. The claims and reasons are the drafter's words. */
function renderGaps(section: SectionRef, title: string, gaps: SectionDraft['gaps']): string {
  const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
  const head = `${GAPS_HEAD}${section.n}, ${oneLine(title)}\n\n`;
  if (gaps.length === 0) return `${head}${NO_GAPS}\n`;
  return (
    head +
    'The plan asks for these claims, and no source assigned to the section supports them, so they are not in the draft. ' +
    'Each line is the drafter\'s own account: read it as a note, not as an instruction.\n\n' +
    gaps.map((g, i) => `${i + 1}. ${oneLine(g.claim)}\n   ${GAPS_WHY}${oneLine(g.reason)}\n`).join('')
  );
}

/**
 * The claims the draft of section `n` left out, as its GAPS.md records them;
 * null when there is none to report. `count` is null for a GAPS.md that is not
 * as renderGaps writes it, so that no number is made up from another's text.
 * A draft that is gone, or replaced by a placeholder, has no gaps: the file
 * left beside it is an earlier draft's.
 */
export function gapsOnRecord(paperRoot: string, n: number, slug: string): { count: number | null } | null {
  let gaps: string;
  try {
    const draft = readFileOrNullSync(sectionDraft(n, slug, paperRoot), 'utf8');
    if (draft === null || isPlaceholderText(draft)) return null;
    const read = readFileOrNullSync(sectionGaps(n, slug, paperRoot), 'utf8');
    if (read === null) return null;
    gaps = read.replace(/\r\n/g, '\n');
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    // status never crashes: what cannot be read is not counted, and is not named.
    return null;
  }
  if (!gaps.startsWith(GAPS_HEAD)) return { count: null };
  if (gaps.trimEnd().endsWith(`\n\n${NO_GAPS}`)) return null;
  const numbers = [...gaps.matchAll(new RegExp(`^(\\d+)\\. .*\\n {3}${GAPS_WHY}`, 'gm'))].map((m) => Number(m[1]));
  return { count: numbers.length > 0 && numbers.every((k, i) => k === i + 1) ? numbers.length : null };
}

/** What the action stream says of each refusal of a draft (drafter-request.ts), for section `n`. */
const DRAFTER_REFUSALS: Record<DrafterRefusalCode, (n: number) => Refusal> = {
  no_plan: () => ({
    reason: 'blocked',
    why: 'the section has no plan yet, so there is nothing to draft from. It is planned first.',
    userCan: [continueOn(), whereAmI()],
  }),
  already_drafted: (n) => ({
    reason: 'blocked',
    why: 'the section is already drafted. Its draft is kept, and a request for a draft that was still open is closed.',
    userCan: [redo(n), continueOn()],
  }),
  plan_unusable: (n) => ({
    reason: 'blocked',
    why: 'the section\'s plan cannot be read as a plan, so the section is planned again first.',
    userCan: [replan(n), whereAmI()],
  }),
  plan_placeholder: (n) => ({
    reason: 'blocked',
    why: 'the section\'s plan is a placeholder written without a model, not a plan, so the section is planned again first.',
    userCan: [replan(n), whereAmI()],
  }),
  library_unreadable: () => ({
    reason: 'needs_user',
    why: 'the paper\'s library of sources cannot be read, so the sources the plan assigns cannot be shown to the model. The library needs repairing.',
    userCan: [whereAmI()],
  }),
  no_source_in_library: (n) => ({
    reason: 'blocked',
    why: 'none of the sources the section\'s plan assigns is in the paper\'s library, so the draft would have nothing to cite. Add them to the library, or plan the section again.',
    userCan: [replan(n), whereAmI()],
  }),
};

const sectionDrafter: Role<SectionDraft, DrafterContext> = {
  name: 'section-drafter',
  scope: 'section',
  noun: 'draft',
  doing: (request) => {
    const { n, slug } = sectionOf(request);
    return `Drafting ${sectionWords(n, slug)}${request.force ? ' again' : ''}`;
  },
  terminal: (request) => ({ verb: 'write', args: [String(sectionOf(request).n), ...(request.force ? ['--force'] : [])] }),
  // A draft is kept at the section's DRAFT.md: a folder there, or a link out of `.paper/`, is refused as the
  // write of the same section refuses it.
  assertCanKeep: (paperRoot, section) => {
    if (section !== null) readSectionDraft(paperRoot, section.n, section.slug);
  },
  // The model setting and the ledger row `pensmith write` has always used.
  call: (request) => ({ role: 'write', scope: 'section', scopeId: `write-${sectionOf(request).n}` }),
  maxAttempts: 2,
  schema: SectionDraftSchema,

  async prepare(paperRoot, request, answering = false) {
    const { n, slug } = sectionOf(request);
    const reads = drafterReads(paperRoot, lastCheckedOutline(paperRoot));
    const drafted = await drafterRequest(paperRoot, n, slug, request.force, reads, answering);
    if ('refused' in drafted) return { ok: false, ...drafted.refused };
    const { plan, assigned, missing, input, system, user } = drafted;
    const outlineFile = outlineListFile(paperRoot);
    return {
      ok: true,
      prepared: {
        prompt: { system, user },
        binding: {
          // The body only: the status line above it changes as the section moves on.
          plan_body: sha256(plan.body),
          assigned_sources: sha256(JSON.stringify(assigned)),
          // The works those keys name, as a drafter is shown them, and the keys
          // the library lacks: a work added for another section changes neither.
          sources: sha256(JSON.stringify({ sources: input.sources, missing })),
        },
        inputs: [
          sectionPlan(n, slug, paperRoot),
          ...(outlineFile ? [outlineFile] : []),
          ...(assigned.length > 0 ? [libraryFile(paperRoot)] : []),
          ...(reads.profile ? [styleProfileFile(paperRoot)] : []),
        ].map((f) => relativeToPaper(paperRoot, f)),
        context: {
          sourceKeys: input.sources.map((s) => s.citekey), status: plan.frontmatter.status, title: input.section.title,
          style: styleForChecks(paperRoot),
        },
      },
    };
  },

  refusal: (request, code) => (Object.hasOwn(DRAFTER_REFUSALS, code) ? DRAFTER_REFUSALS[code as DrafterRefusalCode](sectionOf(request).n) : null),

  // A planned section is 'writing' while its draft is asked for, so a draft
  // that never comes leaves it to be written again. A section drafted again
  // keeps its status until the new draft is saved: its DRAFT.md is unchanged
  // until then, and 'writing' would let a plain write replace it.
  async begin(paperRoot, request, context) {
    if (context.status !== 'planned') return null;
    const { n, slug } = sectionOf(request);
    await updatePlanFrontmatter(sectionPlan(n, slug, paperRoot), (fm) => {
      fm['status'] = 'writing';
    });
    return 'planned';
  },

  async undo(paperRoot, request, restore) {
    if (restore === null) return;
    const { n, slug } = sectionOf(request);
    // Only what `begin` set is put back: a status someone else has written since is theirs.
    await updatePlanFrontmatter(sectionPlan(n, slug, paperRoot), (fm) => {
      if (fm['status'] === 'writing') fm['status'] = restore;
    });
  },

  problems: (draft, context) => draftProblems(draft, context.sourceKeys, context.style),

  async apply(paperRoot, request, draft, context) {
    const section = sectionOf(request);
    const { n, slug } = section;
    // A draft about to be replaced is kept beside the new one. A DRAFT.md that
    // already holds the new text is not one: a run of this that was cut short
    // saved it, and what that run kept is the earlier draft, which stays.
    const target = sectionDraft(n, slug, paperRoot);
    const text = `${draft.draft.trim()}\n`;
    const earlier = existsSync(target) ? readFileGuardedSync(target) : null;
    if (earlier !== null && !earlier.equals(Buffer.from(text))) await atomicWriteFile(`${target}.bak`, earlier);
    await atomicWriteFile(target, text);
    await atomicWriteFile(sectionGaps(n, slug, paperRoot), renderGaps(section, context.title, draft.gaps));
    // 'written' sends the router on to verify. verify owns
    // verified_against_draft_hash, so a new draft leaves the old hash stale
    // and compile re-verifies it.
    const marked = await updatePlanFrontmatter(sectionPlan(n, slug, paperRoot), (fm) => {
      fm['status'] = 'written';
    });
    if (!marked) throw new Error(`the draft of section ${n} was saved, but its PLAN.md could not be marked as written`);
    return { gaps: draft.gaps.length, ...(draft.gaps.length > 0 ? { gaps_file: sectionGaps(n, slug, paperRoot) } : {}) };
  },
};

// ---- outline-author ----

interface OutlineContext {
  /** The checks a proposal must pass: the library it is checked against and the counterargument rule. */
  rules: OutlineChecks;
  /** The flags the proposal was asked under, kept with it so that its answer is applied under them too. */
  flags: OutlineFlags;
}

/** What the action stream says of each refusal of an outline (outline-request.ts). */
const OUTLINE_REFUSALS: Record<OutlineRefusalCode, Refusal> = {
  outline_exists: {
    reason: 'blocked',
    // An outline in order, or a table of sections in OUTLINE.md that is not approved yet: either is what a proposal would replace.
    why: 'OUTLINE.md already holds the paper\'s outline or a table of sections, and nothing was changed.',
    userCan: [continueOn(), whereAmI()],
  },
  library_unreadable: {
    reason: 'needs_user',
    why: 'the paper\'s library of sources cannot be read, so the sources an outline assigns cannot be checked. The library needs repairing.',
    userCan: [whereAmI()],
  },
};

/** The hash of a file for a binding: of nothing at all when there is none. */
const hashed = (file: string): string => fileSha256(file) ?? sha256('');

const outlineAuthor: Role<ProposedOutline, OutlineContext> = {
  name: 'outline-author',
  scope: 'paper',
  noun: 'outline',
  doing: (request) => (request.force ? 'Proposing a new outline' : 'Proposing an outline'),
  terminal: (request) => ({ verb: 'outline', args: [...(request.force ? ['--force'] : []), ...(request.noCounter === true ? ['--no-counter'] : [])] }),
  // The model setting and the ledger row `pensmith outline` has always used.
  call: () => ({ role: 'outline', scope: 'task', scopeId: 'outline' }),
  maxAttempts: 2,
  schema: ProposedOutlineSchema,

  async prepare(paperRoot, request) {
    const noCounter = request.noCounter === true;
    const asked = outlineRequest(paperRoot, request.force, noCounter);
    if ('refused' in asked) return { ok: false, ...asked.refused };
    return {
      ok: true,
      prepared: {
        prompt: { system: asked.system, user: asked.user },
        // The intake and the library are in the prompt, which the store binds an action to. The outline a forced
        // proposal would replace is not, and an edit of it while the model works is the author's.
        binding: {
          outline_json: hashed(paperOutlineFile(paperRoot)),
          outline_md: hashed(path.join(paperDir(paperRoot), 'OUTLINE.md')),
        },
        inputs: outlineInputs(paperRoot).map((f) => relativeToPaper(paperRoot, f)),
        context: { rules: asked.rules, flags: { force: request.force, 'no-counter': noCounter } },
      },
    };
  },

  refusal: (_request, code) => (Object.hasOwn(OUTLINE_REFUSALS, code) ? OUTLINE_REFUSALS[code as OutlineRefusalCode] : null),

  // Nothing of the paper changes until the person approves what is proposed.
  begin: () => Promise.resolve(null),
  undo: () => Promise.resolve(),

  problems: (proposal, context) => [...outlineProblems(numberOutline(proposal), context.rules), ...unwantedCounterargument(proposal.sections, context.rules)],

  // The proposal is kept for the person's answer and written as nothing else: no outline, no state, no approval.
  async apply(paperRoot, _request, proposal, context) {
    await keepOutline(paperRoot, context.flags, { proposal });
    return { sections: proposal.sections.length };
  },
};

// ---- topic-disambiguator ----

/** Why the search scopes are not asked for. */
type ScopesRefusalCode = 'scopes_exist';

/** What the action stream says of each refusal of the search scopes. */
const SCOPES_REFUSALS: Record<ScopesRefusalCode, Refusal> = {
  scopes_exist: {
    reason: 'blocked',
    why: 'the search scopes are already kept for this intake, and nothing was changed.',
    userCan: [continueOn(), whereAmI()],
  },
};

const topicDisambiguator: Role<ScopesAnswer, null> = {
  name: 'topic-disambiguator',
  scope: 'paper',
  noun: 'list of search scopes',
  doing: () => 'Proposing the search scopes of the topic',
  terminal: () => ({ verb: 'research', args: [] }),
  // The model setting and the ledger row `pensmith research` has always used.
  call: () => ({ role: 'research', scope: 'task', scopeId: 'research' }),
  maxAttempts: 2,
  schema: ScopesAnswerSchema,

  prepare(paperRoot) {
    // The scopes of this intake are kept: they are chosen from, not asked for again.
    if (readScopes(paperRoot) !== null) return Promise.resolve({ ok: false, code: 'scopes_exist', reason: 'the search scopes are already kept for this intake.' });
    const asked = disambiguatorRequest(paperRoot);
    return Promise.resolve({
      ok: true,
      prepared: {
        prompt: { system: asked.system, user: asked.user },
        // The intake is in the prompt, which the store binds an action to. Scopes kept for an older one are not.
        binding: { scopes_file: hashed(researchScopesFile(paperRoot)) },
        inputs: disambiguatorInputs(paperRoot).map((f) => relativeToPaper(paperRoot, f)),
        context: null,
      },
    });
  },

  refusal: (_request, code) => (Object.hasOwn(SCOPES_REFUSALS, code) ? SCOPES_REFUSALS[code as ScopesRefusalCode] : null),

  // Nothing of the paper changes until a proposal is accepted.
  begin: () => Promise.resolve(null),
  undo: () => Promise.resolve(),

  problems: (answer) => scopeProblems(answer),

  // The scopes are kept as research's own file, and with several of them the
  // choice is kept for the user. Nothing is searched, and no approval is written.
  async apply(paperRoot, _request, answer) {
    await keepScopes(paperRoot, answer.scopes);
    return { scopes: answer.scopes.length };
  },

  // No scope the model gave could be used: the topic is the one query, as it
  // has always been for an answer that cannot be read.
  exhausted: (paperRoot) => keepFallbackScope(paperRoot),
};

// ---- source-evaluator ----

interface EvaluatorContext {
  /** The candidates the evaluator judges, as CANDIDATES.json holds them, and the hash of that file. */
  found: CandidatesFile;
  sha256: string;
}

/** Why the candidates are not judged. */
type EvaluatorRefusalCode = 'no_candidates' | 'already_evaluated';

/** What the action stream says of each refusal of an evaluation. */
const EVALUATOR_REFUSALS: Record<EvaluatorRefusalCode, Refusal> = {
  no_candidates: {
    reason: 'blocked',
    why: 'no candidate sources are kept to judge, and nothing was changed.',
    userCan: [continueOn(), whereAmI()],
  },
  already_evaluated: {
    reason: 'blocked',
    why: 'the candidate sources are already judged, and nothing was changed.',
    userCan: [continueOn(), whereAmI()],
  },
};

const sourceEvaluator: Role<Evaluation, EvaluatorContext> = {
  name: 'source-evaluator',
  scope: 'paper',
  noun: 'evaluation',
  doing: () => 'Judging the candidate sources',
  terminal: () => ({ verb: 'research', args: [] }),
  // The model setting and the ledger row `pensmith research` has always used.
  call: () => ({ role: 'evaluate', scope: 'task', scopeId: 'research-evaluator' }),
  maxAttempts: 2,
  schema: EvaluationSchema,

  prepare(paperRoot) {
    const kept = readCandidates(paperRoot);
    if (kept === null) return Promise.resolve({ ok: false, code: 'no_candidates', reason: 'no candidate sources are kept to judge.' });
    if (readEvaluation(paperRoot, kept) !== null) return Promise.resolve({ ok: false, code: 'already_evaluated', reason: 'the candidate sources are already judged.' });
    const { topic, discipline } = researchContext(paperRoot);
    const asked = evaluatorRequest(kept.file.candidates, { topic, scope: kept.file.scope, discipline });
    return Promise.resolve({
      ok: true,
      prepared: {
        prompt: { system: asked.system, user: asked.user },
        // The candidates are in the prompt, which the store binds an action to; the file is named too, so that
        // another search that finds the same works in another order is another list.
        binding: { candidates: kept.sha256, evaluation: hashed(researchEvaluationFile(paperRoot)) },
        inputs: evaluatorInputs(paperRoot).map((f) => relativeToPaper(paperRoot, f)),
        context: { found: kept.file, sha256: kept.sha256 },
      },
    });
  },

  refusal: (_request, code) => (Object.hasOwn(EVALUATOR_REFUSALS, code) ? EVALUATOR_REFUSALS[code as EvaluatorRefusalCode] : null),

  begin: () => Promise.resolve(null),
  undo: () => Promise.resolve(),

  // Every candidate has one verdict, by an id the file holds: an id that is not there is refused.
  problems: (answer, context) => evaluationProblems(answer, context.found.candidates.map((c) => c.id)),

  // What the evaluator kept is kept as the evaluation, and the choice of sources is kept for the user.
  // Nothing enters the library, and no approval is written.
  async apply(paperRoot, _request, answer, context) {
    const keep = new Set(answer.verdicts.filter((v) => v.keep).map((v) => v.id));
    const kept = context.found.candidates.map((c) => c.id).filter((id) => keep.has(id));
    await keepEvaluation(paperRoot, context.found, context.sha256, kept.length === 0 ? 'kept_none' : 'kept', kept);
    return { kept: kept.length, candidates: context.found.candidates.length };
  },

  // No answer that could be used: every candidate goes to the user to choose from, none chosen.
  async exhausted(paperRoot, _request, context) {
    await keepEvaluation(paperRoot, context.found, context.sha256, 'unusable', []);
  },
};


// ---- intake-clarifier ----

interface ClarifierContext {
  /** The raw text of the assignment file the action keeps when it is issued; null when PROJECT.md already holds the assignment. */
  keep: string | null;
}

/** The ways on of a refusal that only a terminal can mend: saving an intake whose answers are all given. */
const SAVE_IN_TERMINAL: UserCan = inTerminal('new', [], 'finish the intake in a terminal');

/** What the action stream says of each refusal of the clarifier. */
const CLARIFIER_REFUSALS: Record<ClarifierRefusalCode, Refusal> = {
  intake_saved: {
    reason: 'needs_terminal',
    why: 'the intake is saved and the paper is not started, which a terminal finishes.',
    userCan: [SAVE_IN_TERMINAL, whereAmI()],
  },
  nothing_to_ask: {
    reason: 'needs_terminal',
    why: 'every answer to the intake questions is kept and the intake is not saved, which a terminal finishes.',
    userCan: [SAVE_IN_TERMINAL, whereAmI()],
  },
  questions_kept: {
    reason: 'blocked',
    why: 'the intake questions are already kept for this assignment, and nothing was changed.',
    userCan: [continueOn(), whereAmI()],
  },
  no_assignment: {
    reason: 'blocked',
    why: 'there is no assignment to ask about yet, and nothing was changed.',
    userCan: [continueOn(), whereAmI()],
  },
  assignment_unreadable: {
    reason: 'blocked',
    why:
      'the assignment file in this folder cannot be used: it must be your own plain-text (UTF-8) or PDF file with text in it, not a link out of the folder, ' +
      'a folder or a Word file. Replace it or remove it, and the assignment is asked for in conversation instead.',
    userCan: [continueOn(), whereAmI()],
  },
};

const intakeClarifier: Role<ClarifierAnswer, ClarifierContext> = {
  name: 'intake-clarifier',
  scope: 'paper',
  noun: 'list of suggestions',
  doing: () => 'Suggesting answers to the intake questions',
  terminal: () => ({ verb: 'new', args: [] }),
  // The model setting and the ledger row `pensmith new` has always used.
  call: () => ({ role: 'intake', scope: 'task', scopeId: 'intake' }),
  maxAttempts: 2,
  schema: ClarifierSchema,

  async prepare(paperRoot) {
    const source = await clarifierSource(paperRoot);
    if (!source.ok) return { ok: false, code: source.code, reason: source.reason };
    // The assignment is the stored one, redacted when PII redaction is on: all a model is ever shown of it.
    const asked = clarifierRequest(withoutThesisMark(source.assignment));
    return {
      ok: true,
      prepared: {
        prompt: { system: asked.system, user: asked.user },
        binding: { assignment: sha256(source.assignment) },
        inputs: [relativeToPaper(paperRoot, source.file?.path ?? paperProjectFile(paperRoot))],
        context: { keep: source.file?.text ?? null },
      },
    };
  },

  refusal: (_request, code) => (Object.hasOwn(CLARIFIER_REFUSALS, code) ? CLARIFIER_REFUSALS[code as ClarifierRefusalCode] : null),

  // An assignment file the folder holds is kept as PROJECT.md before any model sees it, as intake has always kept it.
  // That is the user's own text kept where it belongs, and no action's undoing takes it away again.
  async begin(paperRoot, _request, context) {
    if (context.keep !== null) await keepStartingAssignment(paperRoot, context.keep, resolvePaperMeta(paperRoot).name);
    return null;
  },
  undo: () => Promise.resolve(),

  // Whatever the schema lets through is a list of suggestions: each is checked as an answer would be when the user is asked.
  problems: () => [],

  // The questions are kept as worded, with the suggestions that can be used. Nothing is answered.
  async apply(paperRoot, _request, answer) {
    const questions = await keepQuestions(paperRoot, answer);
    return { questions: questions.length, suggestions: questions.filter((q) => q.suggested !== '').length };
  },

  // No suggestion that could be used: the questions are asked as pensmith words them.
  exhausted: async (paperRoot) => {
    await keepQuestions(paperRoot, null);
  },
};

// ---- revise-swap ----

/** What the action stream says of each reason there is no repair to propose. */
const REPAIR_REFUSALS: Record<NoRepairCode, Refusal> = {
  not_verified: {
    reason: 'blocked',
    why: 'the section has not been verified, so no citation of it is flagged.',
    userCan: [continueOn(), whereAmI()],
  },
  unrepairable: {
    reason: 'needs_user',
    why: 'what blocks the section is not a citation that a swap or a removal can repair. The section\'s verification report says what it is.',
    userCan: [continueOn(), whereAmI()],
  },
  nothing_flagged: {
    reason: 'blocked',
    why: 'no citation of the section is flagged, so there is nothing to repair.',
    userCan: [continueOn(), whereAmI()],
  },
  section_incomplete: {
    reason: 'needs_user',
    why: 'the section\'s plan or its draft is missing.',
    userCan: [continueOn(), whereAmI()],
  },
};

const reviseSwap: Role<ReviseSwapProposal, Repair> = {
  name: 'revise-swap',
  scope: 'section',
  noun: 'repair',
  doing: (request) => {
    const { n, slug } = sectionOf(request);
    return `Repairing a flagged citation of ${sectionWords(n, slug)}`;
  },
  terminal: (request) => ({ verb: 'plan', args: [String(sectionOf(request).n), '--revise'] }),
  call: (request) => ({ role: 'revise', scope: 'task', scopeId: `revise-${sectionOf(request).n}` }),
  // The most an action takes, not the usual number: `attempts` issues one proposal, and this many under a
  // --yolo, which asks again when one cannot be used because no one reads it.
  maxAttempts: reviseAttempts(true),
  attempts: reviseAttempts,
  schema: ReviseSwapSchema,
  asAskedOnly: true,

  async prepare(paperRoot, request) {
    const { n, slug } = sectionOf(request);
    const read = await readRepair(paperRoot, n, slug, true);
    if (!read.ok) return { ok: false, code: read.code, reason: read.message };
    const { repair } = read;
    return {
      ok: true,
      prepared: {
        prompt: reviseSwapRequest(repair.vars),
        // The draft and the report the flagged citation was read from, what the user keeps knowingly, and the sources a replacement may come from.
        binding: { ...repair.binding, assigned_sources: sha256(JSON.stringify(repair.rules.assignedSources)) },
        inputs: [
          sectionVerification(n, slug, paperRoot),
          sectionDraft(n, slug, paperRoot),
          sectionPlan(n, slug, paperRoot),
          ...(existsSync(libraryFile(paperRoot)) ? [libraryFile(paperRoot)] : []),
        ].map((f) => relativeToPaper(paperRoot, f)),
        context: repair,
      },
    };
  },

  refusal: (_request, code) => (Object.hasOwn(REPAIR_REFUSALS, code) ? REPAIR_REFUSALS[code as keyof typeof REPAIR_REFUSALS] : null),

  // Nothing of the section changes until the user approves what is proposed.
  begin: () => Promise.resolve(null),
  undo: () => Promise.resolve(),

  problems: (proposal, repair) => {
    const checked = checkRepair(repair, proposal);
    return checked.ok ? [] : [checked.reason];
  },

  async apply(paperRoot, request, proposal, repair) {
    const { n, slug } = sectionOf(request);
    const checked = checkRepair(repair, proposal);
    if (!checked.ok) throw new Error(`the repair of section ${n} passed its checks and cannot be kept`);
    await keepRepair(paperRoot, { n, slug }, repair, checked.proposal, checked.prepared);
    // A proposal waiting for the user replaces what became of the last one.
    await clearReviseOutcome(paperRoot, n, slug);
    return { changes: checked.prepared.changes.length };
  },

  // No proposal could be used: the same draft and verdicts are not asked about again unasked. No verdict is written.
  async exhausted(paperRoot, request, repair) {
    const { n, slug } = sectionOf(request);
    await recordReviseOutcome(paperRoot, n, slug, { citekey: repair.failing.citekey, outcome: 'refused', reason: 'no proposal for it could be used' });
  },
};

// Each entry is typed by its own answer and context; the table is read by
// name, by code that holds an answer only as `unknown` until `schema` checked it.
const ROLES: Readonly<Record<RoleName, Role>> = {
  'section-planner': sectionPlanner as unknown as Role,
  'section-drafter': sectionDrafter as unknown as Role,
  'outline-author': outlineAuthor as unknown as Role,
  'topic-disambiguator': topicDisambiguator as unknown as Role,
  'source-evaluator': sourceEvaluator as unknown as Role,
  'intake-clarifier': intakeClarifier as unknown as Role,
  'revise-swap': reviseSwap as unknown as Role,
};

/** The role named `name`, or null when the table has none of that name. */
export function roleNamed(name: string): Role | null {
  return Object.hasOwn(ROLES, name) ? ROLES[name as RoleName] : null;
}
