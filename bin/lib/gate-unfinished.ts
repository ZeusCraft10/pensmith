// bin/lib/gate-unfinished.ts — a decision whose effect is already on disk, and whose record is still there.
//
// The step that applies an approval records it, writes what was approved and
// only then removes the kept decision. A process killed in between leaves the
// decision behind a paper that already shows its effect, so the files it was
// bound to have changed and it looks like one that was overtaken. The step
// that owns it has to close it, so the action stream, `status` and the
// session-start text have to know it is still that step's to finish.
//
// The sign is the approval's own line in APPROVALS.log: it names the decision
// and holds the hash of what was approved. Reading only.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { PaperLinkError, readFileOrNullSync } from './atomic-write.js';
import { approvedOutline, readApprovals, type ApprovalLine } from './approvals.js';
import { gateAppliesNow, outlineBinding, sectionOfGate } from './gate-binding.js';
import { askedUnasked, listGates, readGate, reasonHeld, repairFlagged, type GateRecord } from './gates.js';
import { outlineMdHash, StoredOutlineSchema, type StoredOutline } from './outline-read.js';
import { proposalKept, type Outline } from './outline-text.js';
import { paperDir, paperOutlineFile, sectionAcknowledgements, sectionDraft, sectionPlan } from './paths.js';
import { fileSha256 } from './verify/verification-record.js';

/** The last approval recorded for the kept decision `record`; undefined for none. */
function approvalOf(root: string, record: GateRecord): ApprovalLine | undefined {
  return readApprovals(root).filter((l) => l.gate === record.gate && l.ref === record.ref).at(-1);
}

/** Whether the citation repair `record` keeps was approved and is what the section's draft now holds. */
export function repairApplied(root: string, record: GateRecord): boolean {
  if (record.gate !== 'revise') return false;
  const section = sectionOfGate(record);
  if (section === null) return false;
  const of = approvalOf(root, record)?.of;
  return of !== undefined && of === fileSha256(sectionDraft(section.n, section.slug, root));
}

/** An approved outline that is in the paper's files and not finished with: the list it writes and the text of its OUTLINE.md. */
export interface OutlineUnderWay {
  outline: Outline;
  md: string;
  /** The list is a table the user wrote, whose OUTLINE.md stays as they wrote it. */
  table: boolean;
  /** OUTLINE.json lists it already; false while only OUTLINE.md holds it. */
  written: boolean;
}

/**
 * OUTLINE.json as stored, read by its schema only; null when there is none that
 * reads. Not the checked read: an approved list that a hand edit since makes
 * fail the list checks is still the step's to finish.
 */
function storedOutline(root: string): StoredOutline | null {
  const text = readFileOrNullSync(paperOutlineFile(root), 'utf8');
  if (text === null) return null;
  try {
    return StoredOutlineSchema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

/**
 * The outline the decision `record` keeps, when it was approved and the
 * paper's files hold some of it: the step has the rest to write and the
 * decision to close. Null otherwise.
 *
 * An outline is written as OUTLINE.md, then OUTLINE.json, then STATE.json and
 * the section folders. Between the first two, OUTLINE.md beside no
 * OUTLINE.json (or the one being replaced) would read as a table the user
 * typed: while the decision is kept, it is the approved outline not applied
 * yet.
 */
export function outlineUnderWay(root: string, record: GateRecord): OutlineUnderWay | null {
  if (record.gate !== 'outline') return null;
  const of = approvalOf(root, record)?.of;
  if (of === undefined) return null;
  const now = outlineBinding(root);
  if (now.intake_sha256 !== record.binding['intake_sha256']) return null;
  const table = record.args['table'] === true;
  const mdNow = readFileOrNullSync(join(paperDir(root), 'OUTLINE.md'), 'utf8');
  const payload = (record.payload as { proposal?: unknown } | null)?.proposal;
  let outline: Outline;
  let md: string;
  if (table) {
    // The user's own file, as it was when the question was about it.
    if (mdNow === null || now.outline_md_sha256 !== record.binding['outline_md_sha256']) return null;
    outline = payload as Outline;
    md = mdNow;
  } else {
    // The proposal the engine kept; the list it writes is read back by the schema every reader holds it to.
    try {
      ({ outline, md } = proposalKept(payload as Parameters<typeof proposalKept>[0]));
      StoredOutlineSchema.parse({ $schemaVersion: 1, outline_md_sha256: '', ...outline });
    } catch {
      return null;
    }
  }
  // An OUTLINE.md edited since is the user's new table, not this decision's.
  if (mdNow !== null && outlineMdHash(mdNow) !== outlineMdHash(md)) return null;
  const stored = storedOutline(root);
  if (stored !== null && stored.outline_md_sha256 === outlineMdHash(md) && approvedOutline(stored.sections) === of) {
    return { outline, md, table, written: true };
  }
  // Half written: the approved OUTLINE.md is there, and OUTLINE.json is still the one the question was about.
  const half = !table && mdNow !== null && approvedOutline(outline.sections) === of &&
    now.outline_json_sha256 === record.binding['outline_json_sha256'];
  return half ? { outline, md, table, written: false } : null;
}

/** Whether some of what the approval of `record` writes is in the paper's files, and the step has not finished with it. */
function effectInPaper(root: string, record: GateRecord): boolean {
  return repairApplied(root, record) || outlineUnderWay(root, record) !== null;
}

/**
 * Whether the kept decision `record` is still one for its step to act on: it
 * is about the paper's files as they are, or its effect is in them and the
 * step has not finished with it.
 */
export function gateStands(root: string, record: GateRecord): boolean {
  if (gateAppliesNow(root, record)) return true;
  try {
    return effectInPaper(root, record);
  } catch (e) {
    if (e instanceof PaperLinkError) throw e;
    return false;
  }
}

/**
 * Whether the decision `record` keeps was approved and some of what it
 * approves is in the paper already: the files it was bound to have changed,
 * and by the approval itself.
 */
export function partlyApplied(root: string, record: GateRecord): boolean {
  return !gateAppliesNow(root, record) && effectInPaper(root, record);
}

/** Whether the reason the kept question `record` holds is on record already, by a step killed before it closed the question. */
function reasonRecorded(root: string, record: GateRecord): boolean {
  const reason = record.answer?.options[1];
  if (reason === undefined) return false;
  const text = readFileOrNullSync(sectionAcknowledgements(Number(record.args['n']), String(record.args['slug']), root), 'utf8');
  // Read for these two fields only: the file's own reader brings the registry clients into the hook's bundle.
  try {
    const { acknowledgements } = JSON.parse(text ?? '') as { acknowledgements: Array<{ citekey: unknown; reason: unknown }> };
    return acknowledgements.some((a) => a.citekey === record.args['citekey'] && a.reason === reason);
  } catch {
    return false;
  }
}

/**
 * Whether the reason the user gave, not recorded yet, is one for the paper as
 * it was: the question it answers no longer stands, so nothing can record it.
 * It keeps no source from then on, and is not dropped unsaid.
 */
export function reasonLapsed(root: string, record: GateRecord, sessionId?: string | null): boolean {
  return reasonHeld(record, sessionId) && !gateStands(root, record) && !reasonRecorded(root, record);
}

/** The kept question of section `n` about the source cited as `citekey`, when the user's reason for it has lapsed. */
export function lapsedReason(root: string, n: number, citekey: string): GateRecord | null {
  const ack = readGate(root, 'ack', n);
  return ack !== null && ack.args['citekey'] === citekey && reasonLapsed(root, ack) ? ack : null;
}

/**
 * Whether the user's reason, not recorded yet, keeps the very source the repair
 * `record` would take out or replace: a --yolo typed since does not apply it.
 * Only while the question it answers stands, which is also when the stream
 * hands that reason out first; the two differing would hand out a step that
 * refuses.
 */
export function keptInstead(root: string, record: GateRecord): boolean {
  if (record.gate !== 'revise') return false;
  const ack = readGate(root, 'ack', Number(record.args['n']));
  return ack !== null && ack.args['citekey'] === repairFlagged(record) && reasonHeld(ack) && gateStands(root, ack);
}

/**
 * Whether the repair `record` keeps can be made or finished: one asked of a
 * section whose PLAN.md is gone changes nothing, however it is answered, so the
 * section is planned first and the question waits.
 */
function repairReady(root: string, record: GateRecord): boolean {
  if (record.gate !== 'revise') return true;
  const section = sectionOfGate(record);
  return section === null || existsSync(sectionPlan(section.n, section.slug, root)) || repairApplied(root, record);
}

/**
 * The kept decisions there are to act on, in the order they come: a reason to
 * keep a retracted source that the user gave in the dialog of session
 * `sessionId` and that is not recorded (or that has lapsed, which is to be
 * said), then the oldest first of those put to the user unasked. The action
 * stream and the session-start text both read the order here, so that the text
 * names the decision the stream hands out.
 */
export function* decisionsInOrder(root: string, sessionId?: string | null): Generator<GateRecord, void, void> {
  const gates = listGates(root);
  // A reason typed and not recorded comes before every other step: any of them,
  // a repair a --yolo approves among them, could go on to take the source out.
  const held = gates.filter((g) => reasonHeld(g, sessionId));
  const reason = held.find((g) => gateStands(root, g)) ?? held.find((g) => reasonLapsed(root, g, sessionId));
  if (reason !== undefined) yield reason;
  for (const record of gates) {
    // One killed after its effect was written is still its step's to finish.
    if (askedUnasked(record) && gateStands(root, record) && repairReady(root, record)) yield record;
  }
}
