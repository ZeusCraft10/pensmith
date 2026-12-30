// bin/lib/approvals.ts — every approval the paper rests on, and how it was given.
//
// A decision kept for the user (gates.ts) is removed once its answer is
// applied, and one answered at a step's own prompt in a terminal is never
// kept at all. So the step that applies an approval writes one line here
// first, in .paper/APPROVALS.log:
//
//   {"time":"2026-12-14T09:30:00.000Z","gate":"outline","id":"outline",
//    "ref":"outline-3f9c2ab41d07","options":["approve"],"captured_by":"terminal"}
//
// `ref` names the kept decision the answer was given to, whether `gate answer`
// or the step's own prompt took it; it is null when no decision was kept (a
// question the step asked at its prompt as it made the proposal, or --yolo).
// `captured_by` is how the answer reached the engine (gates.ts).
// `of` is a hash of what was approved: the outline's sections, the intake a
// search scope was chosen for, the works the library held once the sources
// were kept, the compiled draft exported.
// `status` says who approved what the paper rests on: for the outline,
// research's two choices and the export, the last line whose `of` is that of
// what the paper holds now.
//
// A line that cannot be written stops the step before it applies anything
// (ApprovalLogError): an approval is applied with its origin on record or not
// at all. A rejection is no approval, and leaves no line.

import { z } from 'zod';
import { atomicAppendFile, errnoOf, PaperLinkError, readFileOrNullSync } from './atomic-write.js';
import { EXIT_ERROR } from './exit-codes.js';
import { cut } from './actions/show.js';
import { CAPTURED_BY, GATE_NAMES, gateId, type CapturedBy, type GateName, type GateRecord } from './gates.js';
import { paperApprovalsLog } from './paths.js';
import { canonicalJson, HEX64, sha256 } from './verify/verification-record.js';

/** How many chosen options a line names; a longer choice (sources kept) is counted past them. */
const OPTIONS_KEPT = 20;

/** How much of one option a line keeps: a scope's label is a model's text. */
const OPTION_CHARS = 120;

const ApprovalLineSchema = z.object({
  time: z.string().min(1),
  gate: z.enum(GATE_NAMES),
  id: z.string().min(1),
  ref: z.string().min(1).nullable(),
  options: z.array(z.string()),
  /** How many options were chosen, when that is more than `options` names. */
  chosen: z.number().int().min(0).optional(),
  captured_by: z.enum(CAPTURED_BY),
  /** What was approved, hashed (a repair's: the draft it makes); absent in a line from an earlier version. */
  of: HEX64.optional(),
}).strict();
export type ApprovalLine = z.infer<typeof ApprovalLineSchema>;

/** An approval's line could not be written, so the approval was not applied. */
export class ApprovalLogError extends Error {
  readonly code = 'PENSMITH_APPROVALS_LOG';
  readonly exitCode = EXIT_ERROR;
  constructor(cause: unknown) {
    super(`the approval was not applied: its line could not be written to .paper/APPROVALS.log (${errnoOf(cause) ?? 'the file cannot be written'})`, { cause });
    this.name = 'ApprovalLogError';
  }
}

/** One approval: the decision it answers, what was chosen, and how the answer came. */
export interface Approval {
  gate: GateName;
  /** A per-section decision's section number. */
  n?: number;
  /** The reference of the kept decision this answers, however it was answered; null when none was kept. */
  ref: string | null;
  options: readonly string[];
  capturedBy: CapturedBy;
  /** The hash of what is approved (approvedOutline, approvedResearch, approvedSources, the draft a repair makes, or the compiled draft's). */
  of?: string;
}

/** What a row of an outline says of its section. */
interface OutlineRow {
  n: number;
  slug: string;
  title: string;
  depends_on?: readonly (string | number)[];
  word_target?: number | undefined;
  estimated_word_count?: number | undefined;
  assigned_sources?: readonly string[];
}

/** The hash of an outline's sections: what approving an outline approves. */
export function approvedOutline(sections: ReadonlyArray<OutlineRow>): string {
  // The outline as written names the length `word_target`, and as read back `estimated_word_count`.
  return sha256(canonicalJson(sections.map((s) => [s.n, s.slug, s.title, s.depends_on ?? [], s.word_target ?? s.estimated_word_count ?? 0, s.assigned_sources ?? []])));
}

/**
 * The hash of the works a library holds: what keeping research's sources
 * approved. A work added, removed or changed afterwards makes it another
 * library.
 */
export function approvedSources(works: ReadonlyArray<{ id: string; title: string; DOI?: string | undefined }>): string {
  return sha256(canonicalJson(works.map((w) => [w.id, w.title, w.DOI ?? '']).sort(([a], [b]) => (a! < b! ? -1 : 1))));
}

/** The hash of the intake a search scope was chosen for (gate-binding.ts, researchBinding). */
export function approvedResearch(binding: { intake_sha256: string | null }): string {
  return sha256(canonicalJson(binding));
}

/**
 * How the answer to a kept decision came: the origin recorded with its
 * answer, or, for one not answered before this run, this run's prompt at a
 * terminal. An answer kept by a build from before the origin was recorded
 * was given to `gate answer`, at a prompt or not.
 */
export function capturedByOf(record: GateRecord): CapturedBy {
  return record.answer ? (record.answer.captured_by ?? 'command_line') : 'terminal';
}

/** Whether two lines record one answer to one kept decision: everything but when it was written. */
function sameApproval(a: ApprovalLine, b: ApprovalLine): boolean {
  return canonicalJson({ ...a, time: '' }) === canonicalJson({ ...b, time: '' });
}

/** Append the line for `approval`. Call it before the approval is applied: a line that cannot be written throws ApprovalLogError. */
export async function recordApproval(paperRoot: string, approval: Approval): Promise<void> {
  const line: ApprovalLine = {
    time: new Date().toISOString(),
    gate: approval.gate,
    id: gateId(approval.gate, approval.n),
    ref: approval.ref,
    options: approval.options.slice(0, OPTIONS_KEPT).map((o) => cut(o, OPTION_CHARS)),
    ...(approval.options.length > OPTIONS_KEPT ? { chosen: approval.options.length } : {}),
    captured_by: approval.capturedBy,
    ...(approval.of === undefined ? {} : { of: approval.of }),
  };
  // Each option is a gate's own word or a citation key; the cap keeps a line within one atomic append.
  const text = `${JSON.stringify(line)}\n`;
  // A step killed after this line and before it finished applies the same answer again: it is one approval.
  if (line.ref !== null && readApprovals(paperRoot).some((l) => sameApproval(l, line))) return;
  try {
    if (Buffer.byteLength(text) > 4096) throw new Error('line too long');
    await atomicAppendFile(paperApprovalsLog(paperRoot), text);
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    throw new ApprovalLogError(e);
  }
}

/** Every line of the paper's APPROVALS.log that can be read, oldest first. Never throws, except to refuse a link out of .paper/ (PaperLinkError). */
export function readApprovals(paperRoot: string): ApprovalLine[] {
  const text = readFileOrNullSync(paperApprovalsLog(paperRoot), 'utf8') ?? '';
  return text.split('\n').flatMap((raw) => {
    if (raw.trim() === '') return [];
    try {
      const parsed = ApprovalLineSchema.safeParse(JSON.parse(raw));
      return parsed.success ? [parsed.data] : [];
    } catch {
      return [];
    }
  });
}
