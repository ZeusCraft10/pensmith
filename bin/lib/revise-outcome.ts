// bin/lib/revise-outcome.ts — why the last revise of a section changed nothing.
//
// The router sends a section that failed on a repairable citation to `plan N
// --revise`. When that revise ends with DRAFT.md unchanged (the patch was
// refused, the model's proposal could not be used, or the user rejected the
// change), running it again from bare `pensmith` would only pay for another
// proposal, often refused the same way. runRevise records the outcome here,
// bound to the DRAFT.md and VERIFICATION.json it was about; while both are
// unchanged the router stops at attention with the reason instead. An applied
// change, or a new proposal waiting for approval, removes the record.

import { z } from 'zod';
import { removePath } from './atomic-write.js';
import { readJsonRecord, writeJsonRecord } from './json-record.js';
import { sectionDraft, sectionReviseOutcome, sectionVerificationRecord } from './paths.js';
import { fileSha256, HEX64 } from './verify/verification-record.js';

/** The forms a quotation is not removed from. The words are pensmith's own, never the draft's. */
export const HAND_FORMS = [
  'the heading row of a table',
  'a table that cannot lose a row by itself',
  'the last item of a list in a sentence, whose full stop it holds',
  'a block quotation inside a note',
  'a list item with items under it',
  'a list item that goes on with code',
] as const;
export type HandForm = (typeof HAND_FORMS)[number];

/** A passage the author has to edit: what the quotation stands in, and its line of DRAFT.md. */
const LeftToAuthorSchema = z.object({ what: z.enum(HAND_FORMS), line: z.number().int().min(1) }).strict();
export type LeftToAuthor = z.infer<typeof LeftToAuthorSchema>;

export const ReviseOutcomeSchema = z.object({
  $schemaVersion: z.literal(1),
  recorded_at: z.string().min(1),
  /** The DRAFT.md the revise left as it was. */
  draft_sha256: HEX64,
  /** The VERIFICATION.json it read the failing citation from (null: none). */
  verification_sha256: HEX64.nullable(),
  /** The citation it tried to repair. */
  citekey: z.string().min(1),
  /** refused: the change could not be applied or used; rejected: the user said no. */
  outcome: z.enum(['refused', 'rejected']),
  reason: z.string().min(1),
  /** Set when removing the flagged quotation is left to the author. */
  by_hand: LeftToAuthorSchema.optional(),
}).strict();

export type ReviseOutcome = z.infer<typeof ReviseOutcomeSchema>;

/** One line of at most `max` characters: a reason may quote a model's answer. */
function short(text: string, max = 240): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

/** Record that revising section `n` left DRAFT.md as it is now. */
export async function recordReviseOutcome(
  paperRoot: string,
  n: number,
  slug: string,
  outcome: { citekey: string; outcome: ReviseOutcome['outcome']; reason: string; byHand?: LeftToAuthor | undefined },
): Promise<void> {
  const draft = fileSha256(sectionDraft(n, slug, paperRoot));
  if (draft === null) return;
  const record: ReviseOutcome = {
    $schemaVersion: 1,
    recorded_at: new Date().toISOString(),
    draft_sha256: draft,
    verification_sha256: fileSha256(sectionVerificationRecord(n, slug, paperRoot)),
    citekey: outcome.citekey,
    outcome: outcome.outcome,
    reason: short(outcome.reason) || 'no reason was given',
    ...(outcome.byHand ? { by_hand: outcome.byHand } : {}),
  };
  await writeJsonRecord(sectionReviseOutcome(n, slug, paperRoot), ReviseOutcomeSchema, record);
}

/** Remove the record: the draft changed, or a new proposal is waiting. */
export async function clearReviseOutcome(paperRoot: string, n: number, slug: string): Promise<void> {
  await removePath(sectionReviseOutcome(n, slug, paperRoot));
}

/**
 * The recorded outcome when it is still about the DRAFT.md and
 * VERIFICATION.json whose hashes are `draftSha256` and `verificationSha256`
 * now, else null. Never throws.
 */
export function currentReviseOutcome(
  paperRoot: string,
  n: number,
  slug: string,
  draftSha256: string,
  verificationSha256: string | null,
): ReviseOutcome | null {
  const r = readJsonRecord(sectionReviseOutcome(n, slug, paperRoot), ReviseOutcomeSchema);
  return r && r.draft_sha256 === draftSha256 && r.verification_sha256 === verificationSha256 ? r : null;
}
