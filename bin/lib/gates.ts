// bin/lib/gates.ts — decisions that wait for a person, kept until answered.
//
// An approval gate with nobody at a terminal to ask (Claude Code's Bash tool,
// CI, a pipe) used to fail after the paid work, discard what it had made, and
// tell the caller to add --yolo. Now the gate is two-phase:
//
//   1. The verb does its work, keeps what the person must decide about in
//      .paper/gates/<id>.json (the proposal, and the hashes of the files it is
//      about), prints one line of JSON — {pending, gate, ref, summary,
//      options, default, how_to_answer, ...} — and exits 3.
//   2. `pensmith gate answer <ref> <option>` records the person's answer and
//      runs the verb again, which applies exactly the kept proposal (checked
//      again against the files as they are then) and removes the record.
//
// Running the verb again before it is answered shows the same decision
// without redoing the work. A record whose files changed since is dropped and
// the work done afresh. Nothing here ever suggests --yolo.
//
// Inside Claude Code a decision that takes no answer given there is kept for
// a terminal instead: the export, where no hook of the session records the
// answers given in the dialog and the question was not handed to a session
// whose hook did. Step 1 then ends with the words the action stream's stop uses, no JSON line naming
// `gate answer`, and exit 2.
//
// `pensmith next --json` hands a waiting decision out as a question
// (actions/show.ts builds it). What was asked is then written into the record
// word for word, with the session it was handed to, so that whoever checks
// an answer can hold it to the question the user was shown. An answer is
// recorded with how it was given (`captured_by`): at a terminal, on a command
// line, by pensmith's hook from the dialog, by `--yolo`, or relayed by Claude
// with nothing to confirm it.

import { dirname, join } from 'node:path';
import { z } from 'zod';
import { QUESTION_OPTIONS, QuestionSchema } from './actions/types.js';
import { readdirOrNullSync, removePath } from './atomic-write.js';
import { deepEqual } from './deep-equal.js';
import { EXIT_NEEDS_ANSWER, EXIT_REFUSED } from './exit-codes.js';
import { claudeSessionId, dialogCaptureRunning, insideClaudeCode, readSessionRecord } from './host.js';
import { readJsonRecord, writeJsonRecord } from './json-record.js';
import { paperDir, paperGatesDir, workFolderFile } from './paths.js';
import { canAskInTerminal } from './prompts.js';
import { andList } from './verify/verdict-rows.js';
import { sha256 } from './verify/verification-record.js';
import { writeWorkFile } from './work-file.js';

/** The gates that wait this way, and the verb that owns each. */
export const GATE_VERBS = {
  outline: 'outline',
  'research-scope': 'research',
  'research-candidates': 'research',
  revise: 'plan',
  export: 'done',
  'gptzero-consent': 'done',
  ack: 'ack',
} as const;
export type GateName = keyof typeof GATE_VERBS;

/**
 * The gates only the user's own answer settles: sending the paper's text to
 * GPTZero, and keeping a retracted source. --yolo approves neither, no answer
 * Claude relays is taken, and inside Claude Code only what the dialog's hook
 * recorded counts.
 */
type UserOnlyGate = 'gptzero-consent' | 'ack';

/**
 * What `--yolo` approves unasked at each gate, in the words `--help` prints.
 * Keyed by the gate table: a gate added there does not compile until it is
 * named here, so the help cannot name fewer gates than there are.
 */
const YOLO_APPROVES: Readonly<Record<Exclude<GateName, UserOnlyGate>, string>> = {
  outline: 'the outline',
  'research-scope': "research's scope",
  'research-candidates': "research's sources",
  revise: 'a citation repair to the draft',
  export: 'the export',
};

const YOLO_NEVER = 'Never waives a citation verdict, consents to GPTZero or keeps a retracted source.';

/** `--yolo` in the help of `next` and `resume`, which run whatever step is next. */
export const YOLO_HELP = `Skip approval of ${andList(Object.values(YOLO_APPROVES))}. ${YOLO_NEVER}`;

/**
 * `--yolo` in the top-level help. The flag is global, so this also covers the
 * two questions asked outside the gate table: each is one command's prompt at
 * a terminal, with nothing kept to answer later.
 */
export const YOLO_HELP_ALL_COMMANDS =
  `Skip approval of ${andList([...Object.values(YOLO_APPROVES), "sketch's thesis"])}; add does not ask about a remap. ${YOLO_NEVER}`;

/** Every gate's name, for a schema's enum: the gate record's and APPROVALS.log's. */
export const GATE_NAMES = Object.keys(GATE_VERBS) as [GateName, ...GateName[]];

/**
 * The labels each gate's question offers, in order. They are fixed here, so
 * that a label is never a model's text and never holds a comma (the dialog
 * joins several answers with one). A scope question offers as many of its
 * three as there are scopes, and a choice of sources with nothing recommended
 * does not offer to keep the recommended ones.
 */
export const GATE_LABELS = {
  outline: ['Approve', 'Revise'],
  'research-scope': ['Scope 1', 'Scope 2', 'Scope 3'],
  'research-candidates': ['Keep recommended', 'Keep all', 'Keep none'],
  revise: ['Apply', 'Reject'],
  export: ['Export', 'Not yet'],
  // "Do not send" comes first: the option a user takes by pressing Enter sends nothing.
  'gptzero-consent': ['Do not send', 'Send'],
  ack: ['Do not keep it', 'Ask me later'],
} as const satisfies Record<GateName, readonly [string, string, ...string[]]>;

/**
 * The gates whose answer Claude may relay when nothing can confirm it (a
 * session pensmith's hooks keep no record of). The export is not one: what
 * leaves the paper is confirmed by the user, or not at all.
 */
const RELAYED_ANSWER_TAKEN: Readonly<Record<GateName, boolean>> = {
  outline: true,
  'research-scope': true,
  'research-candidates': true,
  revise: true,
  export: false,
  'gptzero-consent': false,
  ack: false,
};

/** How an answer reached the engine. */
export const CAPTURED_BY = ['terminal', 'command_line', 'hook', 'yolo', 'model_attested'] as const;
export type CapturedBy = (typeof CAPTURED_BY)[number];

/** A question as it was handed out, word for word (its question ends in its ` [ref: <ref>]`). */
const IssuedSchema = QuestionSchema.extend({
  /** The files written for the user to read first, as paths below `.paper/`. */
  show: z.array(z.string().min(1)),
});
export type IssuedQuestion = z.infer<typeof IssuedSchema>;

/** Who a question was handed to. */
const IssuedToSchema = z.object({
  /** The Claude Code session that asked for it last; null in a terminal. */
  session_id: z.string().min(1).nullable(),
  /** Whether a hook of a session it was handed to recorded answers given in the dialog. Once true it stays true. */
  hooks: z.boolean(),
}).strict();
export type IssuedTo = z.infer<typeof IssuedToSchema>;

/** What may follow a gate's name in its id (a section's number), and what a ref adds to the id (the hash). */
const SECTION_TAIL = '(?:-\\d{1,2})?';
const HASH_TAIL = '-[0-9a-f]{12}';

/** One gate's file name: its name, and for a per-section gate the section number. */
const GATE_ID = new RegExp(`^[a-z-]+${SECTION_TAIL}$`);

export const GateRecordSchema = z.object({
  $schemaVersion: z.literal(1),
  gate: z.enum(GATE_NAMES),
  /** The file name, without `.json`: `outline`, `revise-3`. */
  id: z.string().regex(GATE_ID),
  /** What the person names in `pensmith gate answer`. */
  ref: z.string().regex(new RegExp(`^[a-z-]+${SECTION_TAIL}${HASH_TAIL}$`)),
  /** The arguments the owning verb runs with again once answered. */
  args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
  summary: z.string().min(1),
  options: z.array(z.string().min(1)).min(1),
  /** True when the answer may name several options (or `all` / `none`). */
  multiple: z.boolean(),
  default: z.array(z.string()),
  created_at: z.string().min(1),
  /** The hashes of the files the proposal is about; the verb checks them again before applying it. */
  binding: z.record(z.string(), z.string().nullable()),
  /** What the verb kept to apply: its proposal, and what it showed. */
  payload: z.unknown(),
  /**
   * The pending line the verb printed (its name and what it showed), so
   * `gate list` prints the same. A record kept by a build from before it was
   * written has none; it is still read, listed and answered.
   */
  shown: z.object({ pending: z.string().min(1), extra: z.record(z.string(), z.unknown()) }).strict().optional(),
  /** The question `next --json` handed out for this decision; none until it has. */
  issued: IssuedSchema.optional(),
  issued_to: IssuedToSchema.optional(),
  /**
   * The answer, and how it was given. A record answered by a build from
   * before the origin was kept has none.
   */
  answer: z.object({ options: z.array(z.string()), answered_at: z.string().min(1), captured_by: z.enum(CAPTURED_BY).optional() }).strict().optional(),
}).strict();

export type GateRecord = z.infer<typeof GateRecordSchema>;

export interface OpenGate {
  gate: GateName;
  /** A per-section gate's section number. */
  n?: number;
  args?: GateRecord['args'];
  summary: string;
  options: string[];
  multiple?: boolean;
  default: string[];
  binding: GateRecord['binding'];
  payload: unknown;
  /** The pending name and what the decision line shows besides the record's own fields. */
  shown: NonNullable<GateRecord['shown']>;
}

function gateFile(paperRoot: string, id: string): string {
  return join(paperGatesDir(paperRoot), `${id}.json`);
}

/** The id of `gate` (for section `n`, when it is per section). */
export function gateId(gate: GateName, n?: number): string {
  return n === undefined ? gate : `${gate}-${n}`;
}

/** The record of a decision for a person to make, as it is kept (openGate keeps it; nothing is written here). */
export function newGateRecord(spec: OpenGate): GateRecord {
  const id = gateId(spec.gate, spec.n);
  const created_at = new Date().toISOString();
  const ref = `${id}-${sha256(JSON.stringify({ id, created_at, binding: spec.binding, payload: spec.payload })).slice(0, 12)}`;
  return {
    $schemaVersion: 1,
    gate: spec.gate,
    id,
    ref,
    args: spec.args ?? {},
    summary: spec.summary,
    options: spec.options,
    multiple: spec.multiple === true,
    default: spec.default,
    created_at,
    binding: spec.binding,
    payload: spec.payload,
    shown: spec.shown,
    // Kept in a session that records the dialog's answers, it is held for the dialog from the start: a record of the
    // session lost before the question is handed out does not let Claude's word answer it.
    ...(dialogCaptureRunning() ? { issued_to: { session_id: claudeSessionId(), hooks: true } } : {}),
  };
}

/** Keep a decision for a person to make, replacing any earlier one of the same id. */
export async function openGate(paperRoot: string, spec: OpenGate): Promise<GateRecord> {
  const record = newGateRecord(spec);
  // The decision this one replaces takes the text shown for it with it.
  await removeShown(paperRoot, gateFile(paperRoot, record.id));
  return writeJsonRecord(gateFile(paperRoot, record.id), GateRecordSchema, record);
}

/** The record at `file`, or null when there is none or it cannot be trusted. Never throws, except to refuse a link out of .paper/ (PaperLinkError). */
function readGateFile(file: string): GateRecord | null {
  return readJsonRecord(file, GateRecordSchema);
}

/** The decision kept for `gate` (section `n`), or null. Never throws, except to refuse a link out of .paper/ (PaperLinkError). */
export function readGate(paperRoot: string, gate: GateName, n?: number): GateRecord | null {
  return readGateFile(gateFile(paperRoot, gateId(gate, n)));
}

/** The decision whose ref is `ref` (`<id>-<12 hex>`, in `<id>.json`), or null. Never throws, except to refuse a link out of .paper/ (PaperLinkError). */
export function readGateByRef(paperRoot: string, ref: string): GateRecord | null {
  const id = ref.replace(new RegExp(`${HASH_TAIL}$`), '');
  if (id === ref || !GATE_ID.test(id)) return null;
  const record = readGateFile(gateFile(paperRoot, id));
  return record?.ref === ref ? record : null;
}

/**
 * Every decision kept for the paper, oldest first, except that the GPTZero
 * consent comes before the export confirmation: the confirmation can be older
 * (a key set since it was kept) and cannot be finished while the consent is
 * open, so asking it first would hand out the same step for ever. Never throws,
 * except to refuse a link out of .paper/ (PaperLinkError).
 */
export function listGates(paperRoot: string): GateRecord[] {
  const gates = (readdirOrNullSync(paperGatesDir(paperRoot)) ?? [])
    .filter((f) => f.endsWith('.json'))
    .map((f) => readGateFile(join(paperGatesDir(paperRoot), f)))
    .filter((r): r is GateRecord => r !== null)
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  const confirmation = gates.findIndex((g) => g.gate === 'export');
  const consent = gates.findIndex((g) => g.gate === 'gptzero-consent');
  if (confirmation !== -1 && consent > confirmation) gates.splice(confirmation, 0, ...gates.splice(consent, 1));
  return gates;
}

/** Remove the files at `shown` (paths below `.paper/`), each with the work folder it is in. */
async function removeShownFiles(paperRoot: string, shown: readonly string[]): Promise<void> {
  for (const file of shown) {
    // Only a file in a work folder of its own is ever removed with its folder, whatever the record says.
    const below = file.split('/');
    if (workFolderFile(below) !== null) await removePath(dirname(join(paperDir(paperRoot), ...below)));
  }
}

/** Remove the text written to show before the question of the decision kept in `file`, if any was. */
async function removeShown(paperRoot: string, file: string): Promise<void> {
  await removeShownFiles(paperRoot, readGateFile(file)?.issued?.show ?? []);
}

/** Remove the decision kept for `gate` (section `n`), answered or not, and the text written to show before its question. */
export async function closeGate(paperRoot: string, gate: GateName, n?: number): Promise<void> {
  const file = gateFile(paperRoot, gateId(gate, n));
  await removeShown(paperRoot, file);
  await removePath(file);
}

/**
 * Write `text` to `out`. With `n`, `text` tells the user that a reason of theirs
 * was not recorded, and only once it is written is the question of section `n`
 * it was given to removed: a run killed between the two says it again instead
 * of never. A null `n` closes nothing.
 */
export async function sayThenCloseAck(paperRoot: string, n: number | null, out: NodeJS.WritableStream, text: string): Promise<void> {
  if (n === null) {
    out.write(text);
    return;
  }
  const sent = await new Promise<boolean>((done) => { out.write(text, (e) => done(!e)); });
  if (sent) await closeGate(paperRoot, 'ack', n);
}

/**
 * Write down the question about to be handed out for `record`: the text to
 * show before it (`shownText`, at `issued.show`), then the question word for
 * word in the record, and to whom it goes. A file already as given is not
 * written again, so asking again changes nothing; a text shown for an earlier
 * question that this one does not name is removed.
 */
export async function recordIssuedQuestion(paperRoot: string, record: GateRecord, issued: IssuedQuestion, to: IssuedTo, shownText: string | null): Promise<GateRecord> {
  const [shown] = issued.show;
  if (shown !== undefined && shownText !== null) await writeWorkFile(paperRoot, join(paperDir(paperRoot), ...shown.split('/')), shownText);
  const issuedTo: IssuedTo = { session_id: to.session_id, hooks: to.hooks || record.issued_to?.hooks === true };
  if (deepEqual([record.issued, record.issued_to], [issued, issuedTo])) return record;
  // A record made as it is asked (newGateRecord) replaces what was kept under its id, and takes its shown text with it.
  const kept = readGateFile(gateFile(paperRoot, record.id));
  const replaced = kept !== null && kept.ref !== record.ref ? (kept.issued?.show ?? []) : [];
  await removeShownFiles(paperRoot, [...replaced, ...(record.issued?.show ?? [])].filter((f) => !issued.show.includes(f)));
  return writeJsonRecord(gateFile(paperRoot, record.id), GateRecordSchema, { ...record, issued, issued_to: issuedTo });
}

/**
 * How an answer to `record` is taken inside Claude Code: from the dialog by
 * pensmith's hook, when a hook of the session records answers there or a
 * question about it was handed out while one did (once so, always so); else as
 * Claude relays it, where such an answer may be taken; else not there at all,
 * only in a terminal. The action stream hands out the question, and
 * `gate answer` takes or refuses an answer, by this one rule.
 */
export function insideCapture(record: GateRecord): 'hook' | 'model_attested' | 'terminal_only' {
  if (record.issued_to?.hooks === true || dialogCaptureRunning()) return 'hook';
  return RELAYED_ANSWER_TAKEN[record.gate] ? 'model_attested' : 'terminal_only';
}

/**
 * Whether a step may ask for an approval at its own prompt on `out`: at a
 * terminal, and never inside Claude Code. The session can give its own command
 * a terminal and type the answer itself, and the line kept would say the user
 * answered at one; so there every answer goes through `gate answer`, which
 * says how it was given or refuses it.
 */
export function canAskForApproval(out: { readonly isTTY?: boolean }): boolean {
  return canAskInTerminal(out) && !insideClaudeCode();
}

/** A question as it is shown, word for word, hashed: what an answer captured from the dialog is an answer to. */
export function questionSha256(q: Pick<IssuedQuestion, 'question' | 'header' | 'options'>): string {
  return sha256(JSON.stringify([q.question, q.header, q.options.map((o) => [o.label, o.description])]));
}

/** The reference a question of pensmith's ends in, wherever it stands in `text`; null for none. */
export function refIn(text: string): string | null {
  return new RegExp(`\\[ref: ((?:${GATE_NAMES.join('|')})${SECTION_TAIL}${HASH_TAIL})\\]`).exec(text)?.[1] ?? null;
}

/** How long an answer typed in the dialog may be; the hook keeps none that is longer. */
export const DIALOG_ANSWER_CHARS = 4000;

/**
 * Why `reason` is not one that acknowledges a retracted source, or null when it
 * is: the user's words, visible, on one line. `ack` at a terminal and the answer
 * typed in the dialog are held to the same. The two joiners stay: some scripts
 * cannot be written without them.
 */
export function reasonProblem(reason: string): string | null {
  if (reason.replace(/[\s\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, '') === '') return 'the reason is empty';
  if (/[\p{Cc}\p{Zl}\p{Zp}]/u.test(reason)) return 'the reason holds a line break or another control character';
  if (/\p{Cf}/u.test(reason.replace(/[\u200c\u200d]/g, ''))) return 'the reason holds an invisible or direction-changing character';
  return null;
}

/** How an answer typed in the dialog opens when it keeps a retracted source. */
const KEEP_BECAUSE = /^[\t\p{Zs}]*keep[\t\p{Zs}]+(?:it[\t\p{Zs}]+)?because(?=[\t\p{Zs}:,])[\t\p{Zs}]*[:,]?/iu;

/**
 * The reason in `typed`, the free text of the dialog, or null when it keeps no
 * source. That box is also how a user talks back to the session, and no command
 * undoes an acknowledgement, so only words that say "keep because" are taken:
 * there is no end to the ways of saying no. The reason is what follows them.
 */
export function dialogReason(typed: string): string | null {
  const opening = KEEP_BECAUSE.exec(typed);
  if (opening === null) return null;
  const rest = typed.slice(opening[0].length);
  return reasonProblem(rest) === null && /[\p{L}\p{N}]/u.test(rest) ? rest.trim() : null;
}

/**
 * The options that `answer`, as the question dialog gave it back, stands for
 * as the user's decision on `record`; null when it is not one. A label the
 * question offers always is. Words the user typed are one only for research's
 * two choices, where they name a scope or candidates, and for a retracted
 * source, where those after "keep because" are the reason (`['reason', <them>]`):
 * typed text approves no outline, repair, export or consent.
 */
export function dialogAnswer(record: GateRecord, answer: string): string[] | null {
  const byLabel = optionsForLabel(record, answer);
  if (byLabel !== null) return byLabel;
  if (record.gate === 'ack') {
    const reason = dialogReason(answer);
    return reason === null ? null : ['reason', reason];
  }
  if (record.gate !== 'research-scope' && record.gate !== 'research-candidates') return null;
  const typed = parseAnswer(record, answer);
  return 'error' in typed ? null : typed.options;
}

/** Whether `record`'s question was handed to the Claude Code session `id`: the one this runs in, unless a hook names its own. */
export function askedHere(record: GateRecord, id: string | null = claudeSessionId()): record is GateRecord & { issued: IssuedQuestion } {
  return id !== null && record.issued !== undefined && record.issued_to?.session_id === id;
}

/** The options the user chose for `record`'s question in this session's dialog, as pensmith's hook kept them; null when it kept none. */
export function chosenInDialog(record: GateRecord, id: string | null = claudeSessionId()): string[] | null {
  if (id === null || !askedHere(record, id)) return null;
  // The later of two answers to one question is the one that stands.
  const kept = readSessionRecord(id)?.answers.filter((a) => a.ref === record.ref).at(-1);
  return kept === undefined || kept.question_sha256 !== questionSha256(record.issued) ? null : dialogAnswer(record, kept.answer);
}

/**
 * Whether a `--yolo` in force (`yolo`) settles the waiting `record`: not one
 * the user has answered, whether the answer is taken in or still in this
 * session's record of the dialog. What they chose says more than the flag.
 */
export function yoloSettles(record: GateRecord, yolo: boolean, id?: string | null): boolean {
  return yolo && record.answer === undefined && chosenInDialog(record, id) === null;
}

/**
 * Whether a decision of `gate` is settled inside Claude Code while pensmith's
 * hooks keep no record of the session: Claude's relayed answer is taken. The
 * others go to a terminal. The user documents name both lists, and
 * tests/docs.test.ts holds them to this.
 */
export function settledInsideClaudeCode(gate: GateName): boolean {
  return RELAYED_ANSWER_TAKEN[gate];
}

/**
 * The labels the question for `record` offers: its gate's, for a choice of
 * scope as many as there are scopes, and for a choice of sources with nothing
 * recommended all but the label that keeps the recommended ones, which would
 * only keep none.
 */
export function gateLabels(record: GateRecord): string[] {
  const labels: readonly string[] = GATE_LABELS[record.gate];
  if (record.gate === 'research-candidates' && record.default.length === 0) return labels.slice(1);
  return record.gate === 'research-scope' ? labels.slice(0, Math.max(QUESTION_OPTIONS.min, record.options.length)) : [...labels];
}

/** The options of `record` that choosing `label` in its question stands for, or null when it is not one of its labels. */
function optionsForLabel(record: GateRecord, label: string): string[] | null {
  const at = gateLabels(record).indexOf(label);
  if (at === -1) return null;
  const [keepRecommended, keepAll] = GATE_LABELS['research-candidates'];
  switch (record.gate) {
    case 'outline':
    case 'revise':
    case 'export':
    case 'research-scope':
    case 'gptzero-consent':
    case 'ack':
      // The labels stand for the options the record keeps, in that order: of an outline, a repair or an export
      // the first says yes, and a scope's label stands for the scope of its number.
      return record.options[at] === undefined ? null : [record.options[at]];
    case 'research-candidates':
      return label === keepRecommended ? [...record.default] : label === keepAll ? [...record.options] : [];
  }
}

/**
 * What a `--yolo` the user typed answers `record` with: it approves the
 * outline, the repair and the export, takes the first scope and keeps the
 * sources the evaluator recommends. Null when there is nothing for it to
 * approve: the evaluator recommended no source, so the choice stays the
 * user's; and nothing at all for the consent or a retracted source.
 */
export function yoloAnswer(record: GateRecord): string[] | null {
  switch (record.gate) {
    case 'outline':
    case 'revise':
    case 'export':
    case 'research-scope':
      return record.options[0] === undefined ? null : [record.options[0]];
    case 'research-candidates':
      return record.default.length > 0 ? [...record.default] : null;
    case 'gptzero-consent':
    case 'ack':
      return null;
  }
}

/**
 * The step that owns `record`, as it is typed in a terminal: the command that
 * asks the question at its own prompt there, with the flags the decision was
 * kept under. An outline proposal, or a table the user wrote that waits for
 * approval, is asked by plain `outline`, which applies it under the flags it
 * was proposed with: before an answer, `outline --yolo` approves what was
 * kept, and `outline --force` drops a proposal and asks a model for a new one.
 */
export function gateStep(record: GateRecord): { verb: (typeof GATE_VERBS)[GateName]; args: string[] } {
  const { args } = record;
  const verb = GATE_VERBS[record.gate];
  switch (record.gate) {
    case 'outline':
      return { verb, args: args['no-counter'] === true ? ['--no-counter'] : [] };
    case 'research-scope':
    case 'research-candidates':
      return { verb, args: typeof args['queries'] === 'string' && /^[1-9]\d*$/.test(args['queries']) ? ['--queries', args['queries']] : [] };
    case 'revise':
      return { verb, args: [String(args['n']), '--revise'] };
    case 'ack':
      // Typed in a terminal, the step also takes the reason, which only the user writes.
      return { verb, args: [String(args['n']), String(args['citekey'])] };
    case 'gptzero-consent':
    case 'export':
      return { verb, args: [...(typeof args['format'] === 'string' && /^[a-z]+$/.test(args['format']) ? ['--format', args['format']] : []), ...(args['raw'] === true ? ['--raw'] : [])] };
  }
}

/**
 * Whether `record` is put to the user by whoever asks for the next step. A
 * retracted source is asked about only when the user asked for it: a question
 * left unanswered there is a no, and is not put again unasked. The consent is
 * not asked once there is no GPTZero key, since nothing could be sent.
 */
export function askedUnasked(record: GateRecord): boolean {
  if (record.answer !== undefined) return true;
  return record.gate !== 'ack' && (record.gate !== 'gptzero-consent' || Boolean(process.env['GPTZERO_API_KEY']));
}

/** Whether the user gave a reason in the dialog of session `id` to keep the source `record` asks about, and it is not taken in yet. */
export function reasonWaits(record: GateRecord, id?: string | null): boolean {
  return record.gate === 'ack' && record.answer === undefined && chosenInDialog(record, id)?.[0] === 'reason';
}

/**
 * Whether `record` holds a reason of the user's to keep a source that may not
 * be recorded yet: waiting in the dialog of session `id`, or taken in by a
 * step that was killed before it finished.
 */
export function reasonHeld(record: GateRecord, id?: string | null): boolean {
  return reasonWaits(record, id) || (record.gate === 'ack' && record.answer?.options[0] === 'reason');
}

/** The citation a kept repair question is about; null for another decision, or a record that names none. */
export function repairFlagged(record: GateRecord | null): string | null {
  if (record?.gate !== 'revise') return null;
  const flagged = (record.payload as { proposal?: { flagged_citekey?: unknown } } | null)?.proposal?.flagged_citekey;
  return typeof flagged === 'string' ? flagged : null;
}

/** Whether `record` is still about files whose hashes are `now`. */
export function gateStillApplies(record: Pick<GateRecord, 'binding'>, now: GateRecord['binding']): boolean {
  const keys = new Set([...Object.keys(record.binding), ...Object.keys(now)]);
  return [...keys].every((k) => (record.binding[k] ?? null) === (now[k] ?? null));
}

/**
 * The options `typed` names for `record`, or why it names none it takes. An
 * answer is a label of the question (as the dialog gives one back), the
 * gate's own option words, or for a choice of scope its number in the list.
 */
export function parseAnswer(record: GateRecord, typed: string): { options: string[] } | { error: string } {
  const byLabel = optionsForLabel(record, typed.trim());
  if (byLabel !== null) return { options: byLabel };
  if (record.gate === 'research-scope' && /^[1-9]\d?$/.test(typed.trim())) {
    const scope = record.options[Number(typed.trim()) - 1];
    return scope === undefined ? { error: `there is no scope ${typed.trim()}` } : { options: [scope] };
  }
  const words = typed.split(',').map((w) => w.trim()).filter((w) => w.length > 0);
  if (words.length === 0) return { error: 'no option given' };
  if (record.multiple) {
    if (words.length === 1 && words[0] === 'all') return { options: [...record.options] };
    if (words.length === 1 && words[0] === 'none') return { options: [] };
  } else if (words.length > 1) {
    return { error: `this decision takes one option, not ${words.length}` };
  }
  const unknown = words.filter((w) => !record.options.includes(w));
  if (unknown.length > 0) return { error: `not an option here: ${unknown.join(', ')}` };
  return { options: [...new Set(words)] };
}

/** Record `options` as the answer to `record`, and how it was given. */
export async function answerGate(paperRoot: string, record: GateRecord, options: string[], capturedBy: CapturedBy): Promise<GateRecord> {
  return writeJsonRecord(gateFile(paperRoot, record.id), GateRecordSchema, {
    ...record,
    answer: { options, answered_at: new Date().toISOString(), captured_by: capturedBy },
  });
}

/** Keep `record` as it is with other `args`: its ref, and what it keeps, do not change. */
export function writeGateArgs(paperRoot: string, record: GateRecord, args: GateRecord['args']): Promise<GateRecord> {
  return writeJsonRecord(gateFile(paperRoot, record.id), GateRecordSchema, { ...record, args });
}

/**
 * How the person's answer comes back, for the pending JSON. A decision held
 * for the dialog takes no choice the session passes on, so the line does not
 * ask for one.
 */
export function howToAnswer(record: GateRecord): string {
  if (insideClaudeCode() && insideCapture(record) === 'hook') {
    return `\`next --json\` prints this question; the user answers it in the question dialog, and then \`pensmith gate answer ${record.ref}\`, with no option, takes that answer. Never choose for them.`;
  }
  const pick = record.multiple
    ? `<option>[,<option>...] (or \`all\` / \`none\`)`
    : '<option>';
  return `Show this to the user and ask them to choose; then run \`pensmith gate answer ${record.ref} ${pick}\` with their choice. Never choose for them.`;
}

/**
 * The one JSON line a verb prints when it stops for this decision. `extra`
 * carries what the person needs to see to decide (the proposal itself); a
 * verb builds it from the payload it applies, so what is shown is what an
 * approval applies. `pensmith gate list` prints the same line from the
 * record's `shown`.
 */
export function pendingDecision(record: GateRecord, pending: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pending,
    gate: record.gate,
    ref: record.ref,
    summary: record.summary,
    options: record.options,
    ...(record.multiple ? { multiple: true } : {}),
    default: record.multiple ? record.default : (record.default[0] ?? null),
    ...extra,
    how_to_answer: howToAnswer(record),
  };
}

/**
 * What is said inside Claude Code of the decision `record` keeps when no
 * answer to it is taken there (insideCapture: `terminal_only`). The action
 * stream's stop and a verb that keeps such a decision say it in these words,
 * and neither names a command: there is none the session may run to answer.
 */
export function terminalOnlyWords(record: GateRecord): string {
  return `A decision only you can confirm is waiting (${record.id}). Nothing in this session can show that an answer came from you, ` +
    'so none is taken here: answer it in a terminal that Claude Code did not start.';
}

/**
 * Stop the verb for the person's answer: `note` (one line, saying why) on
 * stderr, the decision line (`pendingDecision`) on stdout, exit 3.
 *
 * Inside Claude Code a decision no answer given there is taken for
 * (insideCapture: `terminal_only`) is kept for a terminal instead:
 * `note` and the stream's words for it on stderr, no decision line (its
 * `how_to_answer` names `gate answer`, which would be refused there), and
 * exit 2, a refusal the session reports as it is said, not a question it asks.
 */
export function stopForAnswer(
  note: string,
  record: GateRecord,
  pending: string,
  extra: Record<string, unknown> = {},
): { ok: false; mode: 'pending'; ref: string } {
  if (insideClaudeCode() && insideCapture(record) === 'terminal_only') {
    process.stderr.write(`${note}\n${terminalOnlyWords(record)}\n`);
    process.exitCode = EXIT_REFUSED;
    return { ok: false, mode: 'pending', ref: record.ref };
  }
  process.stderr.write(`${note}\n`);
  process.stdout.write(`${JSON.stringify(pendingDecision(record, pending, extra))}\n`);
  process.exitCode = EXIT_NEEDS_ANSWER;
  return { ok: false, mode: 'pending', ref: record.ref };
}
