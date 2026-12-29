// bin/lib/router.ts — the next-step resolver behind bare `/pensmith`.
//
// resolveNextAction only reads: STATE.json, the outline (outline-read.ts),
// each section's PLAN.md, DRAFT.md, VERIFICATION.json, ACKNOWLEDGEMENTS.json
// and REVISE.json, and the paper's COMPILE-MANIFEST.json, COMPILE-REFUSAL.json,
// DRAFT.md, CITATIONS.bib, FINAL.md and EXPORT.json. It IGNORES HANDOFF.json: a non-done
// HANDOFF must not trap bare /pensmith in a resume loop, so the resolver
// always returns a concrete next work verb (plan / write / verify / compile /
// done) or a status terminus. No decision is `resume`: the resume verb
// dispatches into this function, so it always advances.
//
// The decision table, first match wins:
//   - no STATE.json → new; no research run → research; no usable outline →
//     outline.
//   - each section in order: no PLAN.md or a stub → plan; planned / writing →
//     write, but plan N --force when its PLAN.md is a placeholder written
//     under PENSMITH_NO_LLM and a model is configured, since write refuses to
//     draft from one, and verify when DRAFT.md holds a draft someone may have
//     written (plan N --force leaves one beside a planned status), which only
//     write N --force replaces (a draft that is the answer of the drafter's own
//     open action, whose saving was cut short, is not one: write takes that
//     answer); written / verifying → verify; failed, unverifiable or verified →
//     what its recorded verdicts (VERIFICATION.json) call for:
//       * no record, or one about another draft, assigned sources,
//         acknowledgements or verifier version → verify (a failed or
//         unverifiable section only; compile checks a verified one again,
//         and one whose re-check compile refused goes to verify);
//       * failed on a citation revise can repair (FABRICATED, MIS-CITED, quote
//         NOT_FOUND, RETRACTED) → plan N --revise, naming each, and for a
//         retraction `pensmith ack` too; but when the last revise of this
//         same draft and record changed nothing (REVISE.json) → attention,
//         with why, so the same refusal is not paid for again;
//       * failed on placeholder or empty text → write N --force, which loses
//         nothing; but under PENSMITH_NO_LLM, where write would only save
//         another placeholder, attention;
//       * failed on a draft that cites none of its assigned sources →
//         attention: the drafter never saves one, so the user wrote it or a
//         revise took its last citation out, and bare `pensmith` never
//         replaces it (redrafting it is the user's call, and with only
//         blocked sources it would loop through revise forever);
//       * failed only because a registry did not answer (UNRESOLVED) → verify;
//         an UNRESOLVED that verify would only repeat (the entry has no
//         identifier of its own, as a chapter whose only ISBN is its
//         book's; the only registry for it does not hold it; or its
//         DOI's agency gives no metadata to read) → attention, naming
//         the entry;
//       * failed on a citation typed as text or a broken bracket, or a
//         refusal verify recorded → attention, with what to do;
//       * unverifiable (a quotation nothing could check) → compiled, with a
//         warning: in this alpha it does not block.
//     verify is never sent an unchanged draft whose verdicts it would repeat.
//   - every section through: compile until .paper/DRAFT.md is what the last
//     compile wrote from the sections, outline and bibliography as they are
//     now (COMPILE-MANIFEST.json); a compiled draft edited by hand needs
//     attention, so compile does not overwrite the edit unasked; then done
//     until FINAL.md is the recorded export of that draft (EXPORT.json); then
//     status 'done'.
// Every decision carries `why`, the reason in plain words for a terminal. An
// attention decision also carries a `code` (ATTENTION_CODES): `why` names
// commands to type and may quote a file, a model or a registry, so a caller
// that cannot show that (the action stream, bin/lib/actions/) words the case
// itself from the code, the section and the flagged citations. A status
// 'done' decision carries one too (DoneCode): exported, or stopped after
// research because the caller asked for that.
//
// NEVER-THROW INVARIANT (load-bearing): resolveNextAction is total over its
// input and never throws or returns undefined. Every read is guarded, and an
// outer try/catch backstops anything unforeseen as status/attention. The one
// exception is a read refused because a link leads out of .paper/
// (PaperLinkError): it stops the verb with exit 2, naming the link.
//
// readSectionState is the single guarded per-section PLAN.md read; status.ts
// reuses it, so nothing does a raw unguarded parse of a PLAN.md.

import { existsSync } from 'node:fs';
import { PaperLinkError, readFileGuardedSync, readFileOrNullSync } from './atomic-write.js';
import { join } from 'node:path';
import { hasAnsweredAction } from './actions/records.js';
import { loadState, StateNotFoundError } from './state.js';
import {
  isFolder,
  paperDir,
  paperFinalFile,
  sectionAcknowledgements,
  sectionDraft,
  sectionFolderName,
  sectionPlan,
  sectionVerificationRecord,
  paperIntakePendingFile,
  paperProjectFile,
} from './paths.js';
import { parseFrontmatter } from './frontmatter.js';
import { readOutline } from './outline-read.js';
import { assignedSourcesFrom } from './plan-status.js';
import { computeDraftHash } from './draft-hash.js';
import { compileDrift, readCompileManifest, type CompileDrift } from './compile-manifest.js';
import { readExportRecord } from './export-record.js';
import { currentReviseOutcome } from './revise-outcome.js';
import { readCompileRefusal, refusalFor, type CompileRefusal } from './compile-refusal.js';
import { realRunNetworkMode } from './network-mode.js';
import { isAuthorDraft, isPlaceholderParsed, isPlaceholderText, noModelInRealRun } from './placeholder.js';
import { isBlockingVerdict, REPAIRABLE_VERDICTS, TEXT_VERDICTS } from './verify/verdict-rows.js';
import { fileSha256, readVerificationRecord, sha256, UNCHECKED_QUOTE, type VerificationRecord } from './verify/verification-record.js';
import { VERSION } from './version.generated.js';

type SectionRef = { n: number; slug: string };

/**
 * Each case the router stops at for the user's attention. A new case needs a
 * code here, and the action stream does not compile until it has words for it
 * (bin/lib/actions/attention.ts).
 */
export const ATTENTION_CODES = [
  'state_unreadable',
  'library_unreadable',
  'outline_invalid',
  'plan_unreadable',
  'plan_status_unknown',
  'placeholder_draft_no_model',
  'verify_could_not_check',
  'draft_cites_no_assigned_source',
  'revise_left_draft_unchanged',
  'unresolved_entry',
  'unresolved_offline',
  'citation_typed_as_text',
  'compiled_draft_edited',
  'router_error',
] as const;

export type AttentionCode = (typeof ATTENTION_CODES)[number];

/** A citation an attention decision is about, with the verdict it got. For a citation typed as text, `key` is that text. */
export interface FlaggedCitation {
  verdict: string;
  key: string;
}

/** Something only a person can sort out: `why` says what in a terminal's words, `code` which case it is. */
export interface AttentionDecision {
  verb: 'status';
  reason: 'attention';
  code: AttentionCode;
  why: string;
  section?: SectionRef;
  /** The citations the section is stopped on, when it is stopped on its verdicts. */
  flagged?: readonly FlaggedCitation[];
}

/**
 * Each way a paper has nothing left to do: its compile was exported, or the
 * caller asked to stop once research had run. The decision carries which, so
 * whoever words it does not have to be told again what the router was asked.
 */
export type DoneCode = 'exported' | 'stopped_after_research';

/** A section's key in the manifest comparison: `n-slug`. */
const sectionKey = (s: SectionRef): string => `${s.n}-${s.slug}`;

/** The router's steps that go on from the outline, which an outline not yet approved holds back. */
export const PAST_OUTLINE: ReadonlySet<RouterDecision['verb']> = new Set(['plan', 'write', 'verify', 'compile', 'done']);

export type RouterDecision =
  | { verb: 'new'; why: string }
  | { verb: 'research'; why: string }
  | { verb: 'outline'; why: string }
  | { verb: 'plan'; n: number; slug: string; why: string; revise?: true; force?: true }
  | { verb: 'write'; n: number; slug: string; why: string; force?: true }
  | { verb: 'verify'; n: number; slug: string; why: string }
  | { verb: 'compile'; why: string }
  | { verb: 'done'; why: string }
  //   reason:'done'      → nothing is left to do; `code` says which way (DoneCode)
  //   reason:'attention' → something only a person can sort out; `why` says what
  | { verb: 'status'; reason: 'done'; code: DoneCode; why: string }
  | AttentionDecision;

/**
 * Normalized, never-throwing result of reading a per-section PLAN.md.
 */
export interface SectionStateRead {
  /** parsed `status` frontmatter, defaulted to 'stub' (not planned yet) when absent. */
  status: string;
  /** true if the file was PRESENT but readFileSync/parseFrontmatter threw. */
  corrupt: boolean;
  /** true if the file does not exist on disk (existsSync === false). */
  absent: boolean;
  /** The sources the PLAN.md assigns (assignedSourcesFrom); none when absent or corrupt. */
  assignedSources: string[];
  /** true if the PLAN.md is placeholder output (PENSMITH_NO_LLM), not a plan. */
  placeholder: boolean;
}

/**
 * The single guarded per-section PLAN.md read. resolveNextAction's section
 * walk uses it, and bin/cli/status.ts reuses it.
 *
 * Never throws, except to refuse a link out of .paper/ (PaperLinkError):
 *   - absent file                                   → { status:'stub', corrupt:false, absent:true }
 *   - present but unreadable or malformed YAML      → { status:'stub', corrupt:true,  absent:false }
 *                                                     + one-line stderr diagnostic, unless `quiet`
 *   - well-formed                                   → { status:<fm.status ?? 'stub'>, corrupt:false, absent:false }
 */
export function readSectionState(planPath: string, quiet = false): SectionStateRead {
  if (!existsSync(planPath)) {
    return { status: 'stub', corrupt: false, absent: true, assignedSources: [], placeholder: false };
  }
  try {
    const text = readFileGuardedSync(planPath, 'utf8');
    const { frontmatter } = parseFrontmatter(text);
    const status = (frontmatter as { status?: unknown }).status;
    return {
      status: typeof status === 'string' ? status : 'stub',
      corrupt: false,
      absent: false,
      assignedSources: assignedSourcesFrom(frontmatter),
      placeholder: isPlaceholderParsed(text, frontmatter),
    };
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    if (!quiet) {
      process.stderr.write(
        `[pensmith] PLAN.md at ${planPath} is unreadable/corrupt: ${(e as Error).message}\n`,
      );
    }
    return { status: 'stub', corrupt: true, absent: false, assignedSources: [], placeholder: false };
  }
}

/**
 * Whether a planned (or half-drafted) section must be planned again before
 * write drafts it: its PLAN.md is a placeholder written under PENSMITH_NO_LLM,
 * and a model is configured, which write refuses to draft from.
 */
export function needsRealPlan(r: SectionStateRead): boolean {
  return (r.status === 'planned' || r.status === 'writing') && r.placeholder && !noModelInRealRun();
}

/**
 * The verb a section with PLAN.md `status` needs next, by status alone:
 * 'verified' when it is through, or null for a status pensmith does not know.
 * The estimator prices the rest of a section from it. 'failed' and
 * 'unverifiable' map to 'verify' here; the router decides them from the
 * recorded verdicts instead (routeRecorded). `hasDraft` (see
 * sectionHasAuthorDraft) is the one thing beside the status: `plan N --force`
 * leaves a drafted section's DRAFT.md beside a planned status, and writing
 * from the status alone would replace it, so a planned or half-drafted
 * section with a draft someone may have written is verified instead.
 */
export function sectionVerb(status: string, hasDraft = false): 'plan' | 'write' | 'verify' | 'verified' | null {
  switch (status) {
    case 'verified':
      return 'verified';
    case 'stub':
      return 'plan';
    case 'planned':
    case 'writing': // a draft that did not finish
      return hasDraft ? 'verify' : 'write';
    case 'written':
    case 'verifying':
    case 'failed':
    case 'unverifiable':
      return 'verify';
    default:
      return null;
  }
}

/**
 * Section `n`'s DRAFT.md as text, or null when there is none. It throws to
 * refuse a link out of `.paper/`, or a folder where DRAFT.md belongs: the
 * reader that says "nothing there" for a folder would have the section
 * drafted, and its draft could not be saved. A caller that has read the
 * section's action records already and wants only that refusal (openAction)
 * calls this and ignores the text.
 */
export function readSectionDraft(paperRoot: string, n: number, slug: string): string | null {
  const file = sectionDraft(n, slug, paperRoot);
  const text = readFileOrNullSync(file, 'utf8');
  if (text === null && isFolder(file)) {
    throw new PaperLinkError(file, file, 'read', `refused to read ${file}: it is a folder, not a file, so no draft can be kept there. Move or remove it.`);
  }
  return text;
}

/**
 * Whether section `n` has a draft that someone may have written, and that an
 * unforced draft would keep: a DRAFT.md that is not absent, blank or
 * placeholder text, and is not the answer of an unforced action the section's
 * drafter has open and answered (saved before the saving of the rest, GAPS.md
 * and the status, was cut short: `pensmith submit` and the terminal's `write`
 * take that answer, they do not keep it). Only unforced work asks, since
 * draftRefusal ignores the draft under `force`, and a forced action is not an
 * unforced request's work. It is read whatever the section's status. The two
 * writes read it this way (a wave write and the drafter's request), so a
 * DRAFT.md that is a link out of `.paper/` stops the verb in any section,
 * before a model is asked for anything: read only where the status needs it, a
 * wave write drafted the sections around a drafted section's link, and `write
 * N --force` sent its request before the refusal at the read of the old draft.
 * Throws only as readSectionDraft does.
 */
export function sectionDraftIsAuthors(paperRoot: string, n: number, slug: string): boolean {
  return isAuthorDraft(readSectionDraft(paperRoot, n, slug)) && !hasAnsweredAction(paperRoot, 'section-drafter', sectionFolderName(n, slug, paperRoot), false);
}

/**
 * Whether section `n`, whose PLAN.md has `status`, has a draft that someone
 * may have written and that its status would have written over (see
 * sectionDraftIsAuthors). DRAFT.md is read only where it changes sectionVerb,
 * so a section already drafted, or not yet planned, is never read here. The
 * router and the cost estimate ask this: they route and price from it, and
 * must not be stopped, or emptied, by a link in a draft that decides nothing.
 */
export function sectionHasAuthorDraft(paperRoot: string, n: number, slug: string, status: string): boolean {
  if (sectionVerb(status, true) === sectionVerb(status)) return false;
  return sectionDraftIsAuthors(paperRoot, n, slug);
}

/**
 * Whether research has run for the paper whose `.paper/` folder is `pDir`:
 * the legacy RESEARCH.md exists, or LIBRARY.json records a research run.
 * `pensmith add` writes LIBRARY.json too, so the file being there is not
 * enough; a v1 library (or the older bare list) was written only by research.
 * Null when LIBRARY.json is there but cannot be read. Never throws, except to refuse a link out of .paper/.
 */
export function researchDone(pDir: string): boolean | null {
  if (existsSync(join(pDir, 'RESEARCH.md'))) return true;
  const file = join(pDir, 'LIBRARY.json');
  if (!existsSync(file)) return false;
  const text = readFileOrNullSync(file, 'utf8');
  if (text === null) return null;
  try {
    const lib: unknown = JSON.parse(text);
    if (Array.isArray(lib)) return true;
    if (!lib || typeof lib !== 'object') return null;
    const { $schemaVersion: version, researched_at: at } = lib as { $schemaVersion?: unknown; researched_at?: unknown };
    if (typeof version !== 'number' || version < 2) return true;
    return typeof at === 'string';
  } catch {
    return null;
  }
}

/**
 * Behavior options for resolveNextAction. `stopAfterResearch` is a flag the
 * CLI caller sets; the router never reads any config and never knows why the
 * caller wants to stop.
 */
export interface ResolveOptions {
  /**
   * When true AND research has run, halt at the research stage and return
   * `{ verb:'status', reason:'done', code:'stopped_after_research' }` instead
   * of advancing to outline.
   */
  stopAfterResearch?: boolean;
  /**
   * When true, nothing is written to stderr. The diagnostics quote parse
   * errors and outline text, which a caller that prints only engine-written
   * words must not pass on.
   */
  quiet?: boolean;
}

/** Each blocking verdict of `record` as `VERDICT [@key]` (or the text, for a citation typed as text). */
function blockingVerdicts(record: VerificationRecord): Array<{ verdict: string; key: string; label: string }> {
  const rows = [
    ...record.citations.map((c) => ({ verdict: c.verdict, key: c.citekey })),
    ...record.quotes.map((q) => ({ verdict: q.verdict, key: q.citekey })),
  ].filter((r) => isBlockingVerdict(r.verdict));
  return rows.map((r) => ({
    ...r,
    label: TEXT_VERDICTS.has(r.verdict) ? `${r.verdict} "${r.key}"` : `${r.verdict} [@${r.key}]`,
  }));
}

/** The verdict and key of each row, for an attention decision. */
function flaggedOf(rows: ReadonlyArray<{ verdict: string; key: string }>): FlaggedCitation[] {
  return rows.map(({ verdict, key }) => ({ verdict, key }));
}

/** `items` without repeats, joined for a sentence. */
function listed(items: readonly string[]): string {
  return [...new Set(items)].join('; ');
}

/** What the section walk shares between the sections it routes from their records. */
interface RecordedWalk {
  paperRoot: string;
  /** Told what must not look clean in a section that is through. */
  warn: (w: string) => void;
  /** COMPILE-REFUSAL.json, read at most once a walk, when a verified section needs it. */
  refusal: () => CompileRefusal | null;
  /** The DRAFT.md and VERIFICATION.json hashes each section that is through was routed on, by sectionKey. */
  through: Map<string, { draft: string; verification: string }>;
}

/** A RecordedWalk over the paper at `paperRoot` that has routed nothing yet. */
function recordedWalk(paperRoot: string, warn: (w: string) => void): RecordedWalk {
  let refusal: CompileRefusal | null | undefined;
  return {
    paperRoot,
    warn,
    refusal: () => (refusal === undefined ? (refusal = readCompileRefusal(paperRoot)) : refusal),
    through: new Map(),
  };
}

/**
 * What a section whose PLAN.md says failed, unverifiable or verified needs,
 * from its recorded verdicts: a decision, or null when it is through (with
 * `walk.warn` told what must not look clean, and `walk.through` the hashes).
 */
function routeRecorded(
  walk: RecordedWalk,
  s: SectionRef,
  planStatus: string,
  assignedSources: readonly string[],
): RouterDecision | null {
  const { paperRoot } = walk;
  const { n, slug } = s;
  const where = `section ${n} (${slug})`;
  const read = readVerificationRecord(sectionVerificationRecord(n, slug, paperRoot));
  if (!read.ok) {
    return {
      verb: 'verify', n, slug,
      why: read.problem === 'missing'
        ? `${where} has no recorded verdicts (no VERIFICATION.json)`
        : `${where}'s recorded verdicts cannot be read (${read.detail})`,
    };
  }
  const record = read.record;
  // A section is its slug and its folder: a new outline that renumbers it
  // keeps both, so a record of the same slug from its folder is its own,
  // whatever number it was verified under.
  if (record.slug !== slug) {
    return { verb: 'verify', n, slug, why: `${where}'s VERIFICATION.json is the record of section ${record.section} (${record.slug})` };
  }
  const draft = readFileOrNullSync(sectionDraft(n, slug, paperRoot));
  if (draft === null) {
    return { verb: 'write', n, slug, force: true, why: `${where} has no DRAFT.md to compile` };
  }
  const draftSha = sha256(draft);
  if (record.draft_sha256 !== draftSha) {
    return { verb: 'verify', n, slug, why: `${where}'s DRAFT.md changed since it was verified` };
  }
  const through = (): null => {
    walk.through.set(sectionKey(s), { draft: draftSha, verification: read.sha256 });
    return null;
  };

  // A verified record about this draft: compile re-checks it against the
  // sources, bibliography and acknowledgements as they are then. One whose
  // re-check compile refused goes to verify, which records the verdicts as
  // they are now; compile would only refuse it again.
  if (record.status === 'verified' && record.checked) {
    const refused = refusalFor(walk.refusal(), n, slug, draftSha, read.sha256);
    if (refused) {
      return {
        verb: 'verify', n, slug,
        why: `compile refused ${where} when it checked it again (${listed(refused.reasons)}); verify ${n} records its verdicts as they are now`,
      };
    }
    return through();
  }

  // A failed or unverifiable record whose inputs changed may now pass.
  if (record.checked && record.draft_hash !== computeDraftHash(draft, [...assignedSources])) {
    return { verb: 'verify', n, slug, why: `${where}'s assigned sources changed in PLAN.md since it was verified` };
  }
  // The hash verify and compile bind (readAcknowledgements' sha256: null when
  // there is no file to read). acknowledgements.ts is not imported here: it
  // would bring the registry adapters into the SessionStart hook's bundle.
  if (record.checked && record.acknowledgements_sha256 !== fileSha256(sectionAcknowledgements(n, slug, paperRoot))) {
    return { verb: 'verify', n, slug, why: `${where}'s ACKNOWLEDGEMENTS.json changed since it was verified` };
  }
  if (record.verifier_version !== VERSION) {
    return { verb: 'verify', n, slug, why: `${where} was verified by pensmith ${record.verifier_version}, not by this verifier (${VERSION})` };
  }

  if (!record.checked) {
    // verify stopped before checking anything (placeholder or empty text, no
    // bibliography): its reason says what to do. Redrafting replaces only a
    // placeholder or an empty draft, never text someone wrote; and a
    // placeholder under PENSMITH_NO_LLM would only be replaced by another.
    const reason = record.reason ?? 'verify could not check it';
    if (record.status === 'failed') {
      const text = draft.toString('utf8');
      const placeholder = isPlaceholderText(text);
      if (placeholder && noModelInRealRun()) {
        return {
          verb: 'status', reason: 'attention', code: 'placeholder_draft_no_model', section: s,
          why: `${where} was not verified: ${reason}; with PENSMITH_NO_LLM set no model can draft it — configure a model, then run \`pensmith write ${n} --force\``,
        };
      }
      if (!isAuthorDraft(text)) return { verb: 'write', n, slug, force: true, why: `${where} was not verified: ${reason}` };
    }
    return { verb: 'status', reason: 'attention', code: 'verify_could_not_check', section: s, why: `${where} could not be verified: ${reason}` };
  }

  if (record.status === 'unverifiable') {
    const unchecked = record.quotes.filter((q) => UNCHECKED_QUOTE.has(q.verdict)).length;
    const unattributed = record.quotes.filter((q) => q.verdict === 'UNATTRIBUTED').length;
    const parts = [
      ...(unchecked > 0 ? [`${unchecked} quotation(s) could not be checked against their source text`] : []),
      ...(unattributed > 0 ? [`${unattributed} quotation(s) cite nothing`] : []),
    ];
    walk.warn(`${where} is unverifiable: ${parts.length > 0 ? parts.join(', ') : 'it cites nothing and the library is empty'}; in this alpha that does not block compile`);
    return through();
  }

  // Failed on its verdicts.
  const blocking = blockingVerdicts(record);
  if (blocking.length === 0) {
    // decideStatus's only failure without a blocking verdict: a draft that
    // cites none of its assigned sources. The drafter never saves one, so
    // the user wrote it, or a revise took out its last citation; a new draft
    // would replace the user's words, or loop back through revise when the
    // section's only sources are blocked. The user decides.
    const reason = record.reason ?? `verify failed it (PLAN.md says ${planStatus})`;
    const sources = assignedSources.length > 0 ? ` (${assignedSources.map((k) => `[@${k}]`).join(', ')})` : '';
    return {
      verb: 'status', reason: 'attention', code: 'draft_cites_no_assigned_source', section: s,
      why: `${where} failed verification: ${reason} — cite one of its assigned sources${sources} in DRAFT.md where it supports a claim, ` +
        `or change assigned_sources in its PLAN.md (\`pensmith plan ${n} --force\` plans it again), or redraft it with \`pensmith write ${n} --force\` ` +
        '(which replaces DRAFT.md, keeping the current one as DRAFT.md.bak); bare `pensmith` never replaces a draft on its own; ' +
        `then run \`pensmith verify ${n}\``,
    };
  }
  const repairable = blocking.filter((b) => REPAIRABLE_VERDICTS.has(b.verdict));
  if (repairable.length > 0) {
    const retracted = [...new Set(repairable.filter((b) => b.verdict === 'RETRACTED').map((b) => b.key))];
    const ack = retracted.length === 0 ? '' :
      `; if the paper must cite a retracted work (it discusses the retraction), the user can instead run ${
        retracted.map((k) => `\`pensmith ack ${n} ${k} --reason "<why>"\``).join(' or ')} and verify again`;
    const others = blocking.filter((b) => !REPAIRABLE_VERDICTS.has(b.verdict));
    const failedOn = `${where} failed verification: ${listed(repairable.map((b) => b.label))}${others.length > 0 ? ` (also ${listed(others.map((b) => b.label))})` : ''}`;
    // The last revise of this very draft and record changed nothing: sending
    // the section back to it would only pay for the same refusal again.
    const last = currentReviseOutcome(paperRoot, n, slug, draftSha, read.sha256);
    if (last) {
      return {
        verb: 'status', reason: 'attention', code: 'revise_left_draft_unchanged', section: s, flagged: flaggedOf(blocking),
        why: `${failedOn} — the last \`pensmith plan ${n} --revise\` left DRAFT.md unchanged (${
          last.outcome === 'rejected' ? `the user rejected the change proposed for [@${last.citekey}]` : `it could not repair [@${last.citekey}]: ${last.reason}`}); ` +
          `edit that citation in DRAFT.md, redraft with \`pensmith write ${n} --force\`, or run \`pensmith plan ${n} --revise\` for another proposal, ` +
          `then run \`pensmith verify ${n}\`${ack}`,
      };
    }
    return {
      verb: 'plan', n, slug, revise: true,
      why: `${failedOn} — this step proposes a repair for the user to approve${ack}`,
    };
  }
  if (blocking.every((b) => b.verdict === 'UNRESOLVED')) {
    const keys = listed(blocking.map((b) => b.label));
    // verify again can change a verdict a registry that did not answer gave,
    // and every verdict of a record made offline or from recordings once the
    // registries can be asked. An entry with no identifier, or one the only
    // registry for it does not hold, gets the same verdict until it changes.
    // The network is the real run's: a dry run that turned it off for itself
    // is asking what that run would do.
    const network = realRunNetworkMode();
    const unresolved = record.citations.filter((c) => c.verdict === 'UNRESOLVED');
    const sameNetwork = record.network_mode === 'live' || record.network_mode === network;
    const settled = sameNetwork ? unresolved.filter((c) => c.retry !== true) : [];
    if (settled.length > 0) {
      return {
        verb: 'status', reason: 'attention', code: 'unresolved_entry', section: s,
        flagged: settled.map((c) => ({ verdict: c.verdict, key: c.citekey })),
        why: `${where} failed verification: ${settled.map((c) => `UNRESOLVED [@${c.citekey}] (${c.reason})`).join('; ')} — ` +
          `verify ${n} would only repeat ${settled.length > 1 ? 'these' : 'this'} until the entry changes; fix the CITATIONS.bib entry as the reason says ` +
          `(or \`pensmith add\` the source again), then run \`pensmith verify ${n}\``,
      };
    }
    if (network === 'offline') {
      return {
        verb: 'status', reason: 'attention', code: 'unresolved_offline', section: s, flagged: flaggedOf(blocking),
        why: `${where}: ${keys}: no registry could be asked with the network off; run verify ${n} with network access`,
      };
    }
    return {
      verb: 'verify', n, slug,
      why: `${where}: ${keys}: a registry did not answer, so verify ${n} runs again; if it keeps failing, the entry may need a DOI, arXiv ID, PMID or ISBN`,
    };
  }
  return {
    verb: 'status', reason: 'attention', code: 'citation_typed_as_text', section: s, flagged: flaggedOf(blocking),
    why: `${where} failed verification: ${listed(blocking.map((b) => b.label))} — rewrite each as a [@key] citation of a work in the library ` +
      `in DRAFT.md (\`pensmith add\` it first if the library lacks it), or redraft with \`pensmith write ${n} --force\`, then run \`pensmith verify ${n}\``,
  };
}

/**
 * What a section whose PLAN.md says failed, unverifiable or verified needs
 * next, from its recorded verdicts, as resolveNextAction decides it; null
 * when it is through. For the estimator, which prices that step.
 */
export function recordedSectionDecision(
  paperRoot: string,
  s: SectionRef,
  planStatus: string,
  assignedSources: readonly string[],
): RouterDecision | null {
  return routeRecorded(recordedWalk(paperRoot, () => {}), s, planStatus, assignedSources);
}

/** Why the paper goes back to compile, for each way it has moved on from the last one. */
function driftWhy(drift: CompileDrift): string {
  switch (drift.what) {
    case 'sections':
      return "the outline's sections are not the ones last compiled";
    case 'draft':
      return `section ${drift.section.n} (${drift.section.slug})'s DRAFT.md changed since compile`;
    case 'verification':
      return `section ${drift.section.n} (${drift.section.slug}) was verified again since compile`;
    case 'bib':
      return '.paper/CITATIONS.bib changed since compile';
  }
}

/**
 * What follows once every section is through: compile while the compiled
 * .paper/DRAFT.md is not what the last compile wrote from the paper as it is
 * now, attention for a compiled draft edited by hand, then done until it is
 * exported. `through` holds the hashes the walk routed each section on.
 */
function compileDue(
  paperRoot: string,
  sections: readonly SectionRef[],
  through: ReadonlyMap<string, { draft: string; verification: string }>,
): RouterDecision {
  const pDir = paperDir(paperRoot);
  const draft = readFileOrNullSync(join(pDir, 'DRAFT.md'));
  if (draft === null) return { verb: 'compile', why: 'every section is through verification and nothing is compiled yet' };
  const read = readCompileManifest(paperRoot);
  if (!read.ok) return { verb: 'compile', why: `.paper/DRAFT.md was not produced by a gated compile (${read.why})` };
  const m = read.manifest;
  if (sha256(draft) !== m.draft_sha256) {
    return {
      verb: 'status', reason: 'attention', code: 'compiled_draft_edited',
      why: '.paper/DRAFT.md was edited after compile, and an edit to the compiled draft is never verified — make the change in its section and verify it; ' +
        '`pensmith compile` then writes DRAFT.md again from the sections, replacing the edit',
    };
  }
  const drift = compileDrift(m, {
    sections,
    draftSha256: (s) => through.get(sectionKey(s))?.draft,
    verificationSha256: (s) => through.get(sectionKey(s))?.verification,
    bibText: () => readFileOrNullSync(join(pDir, 'CITATIONS.bib'), 'utf8'),
  });
  if (drift !== null) return { verb: 'compile', why: driftWhy(drift) };

  // Compiled from the paper as it is: exported yet?
  const exported = readExportRecord(paperRoot);
  const final = readFileOrNullSync(paperFinalFile(paperRoot));
  if (exported === null || final === null) return { verb: 'done', why: 'the compiled draft has not been exported yet' };
  if (exported.draft_sha256 !== m.draft_sha256 || sha256(final) !== exported.final_sha256) {
    return { verb: 'done', why: 'the last export was of an earlier compile' };
  }
  return { verb: 'status', reason: 'done', code: 'exported', why: `the current compile was exported (${exported.format}, ${exported.exported_at})` };
}

/**
 * Resolve the next work action for the active paper at `paperRoot`. Total and
 * never-throwing; never returns undefined. See the file header for the
 * decision table.
 */
export async function resolveNextAction(
  paperRoot: string,
  opts: ResolveOptions = {},
): Promise<RouterDecision> {
  const diagnose = (line: string): void => {
    if (!opts.quiet) process.stderr.write(line);
  };
  try {
    // STATE.json says a paper was started: absent → new; present but corrupt,
    // schema-invalid or unreadable → attention, never re-thrown.
    try {
      await loadState(paperRoot);
    } catch (e) {
      if (e instanceof PaperLinkError) throw e;
      // Intake keeps the assignment or its pending answers before STATE.json is made.
      if (e instanceof StateNotFoundError) {
        const underWay = existsSync(paperProjectFile(paperRoot)) || existsSync(paperIntakePendingFile(paperRoot));
        return { verb: 'new', why: underWay ? 'its intake is under way' : 'no paper has been started here' };
      }
      diagnose(`[pensmith] STATE.json at ${paperRoot} is unreadable/corrupt: ${(e as Error).message}\n`);
      return { verb: 'status', reason: 'attention', code: 'state_unreadable', why: `STATE.json is unreadable or corrupt: ${(e as Error).message}` };
    }

    const pDir = paperDir(paperRoot);
    const researched = researchDone(pDir);
    if (researched === null) {
      diagnose(`[pensmith] LIBRARY.json at ${pDir} cannot be read; research cannot be told to have run.\n`);
      return { verb: 'status', reason: 'attention', code: 'library_unreadable', why: '.paper/LIBRARY.json cannot be read, so whether research ran cannot be told' };
    }
    if (!researched) return { verb: 'research', why: 'no research has run for this paper yet' };

    // Once research is done, a caller that asked to stop there stops.
    if (opts.stopAfterResearch) {
      return { verb: 'status', reason: 'done', code: 'stopped_after_research', why: 'research is done, and this paper stops after research' };
    }

    // The outline is the one list of sections (outline-store.ts). With none
    // yet, a placeholder, or a hand edit to check, the next step is outline.
    const outline = readOutline(paperRoot);
    if (!outline.ok) {
      // The step is `outline` itself, so its reason names no command to run; outline-read.ts's does, for the commands that refuse.
      if (outline.problem !== 'invalid') {
        const why = outline.problem === 'missing' ? 'there is no outline yet'
          : outline.problem === 'edited' ? 'OUTLINE.md was changed after the outline was written, and the change is not checked yet'
          : outline.detail;
        return { verb: 'outline', why };
      }
      diagnose(`[pensmith] ${outline.detail}\n`);
      return { verb: 'status', reason: 'attention', code: 'outline_invalid', why: outline.detail };
    }
    const sections = outline.outline.sections;
    if (sections.length === 0) return { verb: 'outline', why: 'the outline has no sections' };

    // Walk the sections in order; the first one not through decides.
    const warnings: string[] = [];
    const walk = recordedWalk(paperRoot, (w) => warnings.push(w));
    for (const { n, slug } of [...sections].sort((a, b) => a.n - b.n)) {
      const where = `section ${n} (${slug})`;
      const r = readSectionState(sectionPlan(n, slug, paperRoot), opts.quiet === true);
      if (r.absent) return { verb: 'plan', n, slug, why: `${where} has no PLAN.md yet` };
      if (r.corrupt) return { verb: 'status', reason: 'attention', code: 'plan_unreadable', section: { n, slug }, why: `${where}'s PLAN.md cannot be read` };
      if (needsRealPlan(r)) {
        return { verb: 'plan', n, slug, force: true, why: `${where}'s PLAN.md is a placeholder written without a model (PENSMITH_NO_LLM), not a plan` };
      }
      // `plan N --force` sets a drafted section back to planned and leaves its
      // DRAFT.md. Writing from the status alone would replace the draft that
      // command was run beside, so the draft is checked, and drafted again
      // only by the author's `write N --force`.
      if (sectionHasAuthorDraft(paperRoot, n, slug, r.status)) {
        return {
          verb: 'verify', n, slug,
          why: `${where} has a draft that was written before its current plan; verify checks it against the plan, ` +
            `and \`pensmith write ${n} --force\` drafts it again from the plan (keeping DRAFT.md.bak)`,
        };
      }
      switch (r.status) {
        case 'stub':
          return { verb: 'plan', n, slug, why: `${where} is not planned yet` };
        case 'planned':
          return { verb: 'write', n, slug, why: `${where} is planned and not drafted yet` };
        case 'writing':
          return { verb: 'write', n, slug, why: `${where}'s draft did not finish` };
        case 'written':
        case 'verifying':
          return { verb: 'verify', n, slug, why: `${where} is drafted and not verified yet` };
        case 'verified':
        case 'failed':
        case 'unverifiable': {
          const d = routeRecorded(walk, { n, slug }, r.status, r.assignedSources);
          if (d) return d;
          continue;
        }
        default:
          return {
            verb: 'status', reason: 'attention', code: 'plan_status_unknown', section: { n, slug },
            why: `${where}'s PLAN.md has status '${r.status}', which pensmith does not know`,
          };
      }
    }

    const next = compileDue(paperRoot, sections, walk.through);
    const note = warnings.length > 0 ? ` (WARN: ${warnings.join('; ')})` : '';
    return { ...next, why: `${next.why}${note}` };
  } catch (e) {
    // A read refused for a link out of .paper/ stops the verb, as it does everywhere.
    if (e instanceof PaperLinkError) throw e;
    // Backstop: anything that throws despite the per-read guards.
    diagnose(`[pensmith] router resolveNextAction hit an unexpected error: ${(e as Error).message}\n`);
    return { verb: 'status', reason: 'attention', code: 'router_error', why: `the router hit an unexpected error: ${(e as Error).message}` };
  }
}

/** The decision's arguments for the verb it names: section, slug, and --revise / --force. */
export function decisionArgs(decision: RouterDecision): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if ('n' in decision) out['n'] = decision.n;
  if ('slug' in decision) out['slug'] = decision.slug;
  if ('revise' in decision && decision.revise) out['revise'] = true;
  if ('force' in decision && decision.force) out['force'] = true;
  if (decision.verb === 'status') out['reason'] = decision.reason;
  return out;
}

/** The flags the decision runs its verb with: `--revise`, `--force`. */
export function decisionFlags(decision: RouterDecision): string[] {
  return [
    ...('revise' in decision && decision.revise ? ['--revise'] : []),
    ...('force' in decision && decision.force ? ['--force'] : []),
  ];
}

/** The step the decision runs: its verb, section and flags (`plan 2 --revise`). */
export function decisionStep(decision: RouterDecision): string {
  return [decision.verb, ...('n' in decision ? [String(decision.n)] : []), ...decisionFlags(decision)].join(' ');
}

/** The command the decision runs, as the user would type it (`pensmith plan 2 --revise`). */
export function decisionCommand(decision: RouterDecision): string {
  return `pensmith ${decisionStep(decision)}`;
}
