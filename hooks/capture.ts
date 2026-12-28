#!/usr/bin/env node
// hooks/capture.ts — the plugin's hook on the question dialog (bundled,
// readable, to plugin/dist/capture.mjs).
//
// Claude Code runs it before and after every AskUserQuestion call, with the
// call as JSON on stdin. It is what makes an approval the user's own: inside
// Claude Code the session composes the commands, so `gate answer` takes a
// decision pensmith asked only with what this hook saw the user choose
// (bin/cli/gate.ts).
//
// A question of pensmith's carries its reference, `[ref: …]`. Before the
// dialog is shown the call has to hold exactly the question, header, labels
// and descriptions that pensmith issued for that reference, and nothing else
// the user would see in the dialog: anything else is denied, with what to do.
// The call is never rewritten and never answered. A question with no
// reference is not pensmith's and gets no decision.
//
// After the dialog the answer is kept in the session's record
// (session-record.ts) only when it is the call noted before, with the same
// question, in a permission mode in which the dialog waits for the user, and
// the answer is one the decision takes. Anything else leaves no answer, so
// the decision stays waiting and is asked again. Each asking takes the
// earlier answer with it.
//
// It reads the paper's decision and writes only its own session record. It
// never loads the network code. A shell command can write that record too:
// what stands in the way of that is the user's own permission prompt.

import path from 'node:path';
import { dialogAnswer, questionSha256, readGateByRef, refIn, type GateRecord } from '../bin/lib/gates.js';
import { findPaperRoot, isSessionId } from '../bin/lib/paths.js';
import { mergeSessionRecord } from './session-record.js';

/** The modes in which the dialog was seen to wait for the user. In any other, and in one not named, nothing is recorded. */
const WAITS_FOR_THE_USER = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto'];

/** How many dialogs and answers a record keeps, and how long an answer may be: far below what the record's reader takes. */
const ASKED_KEPT = 8;
const ANSWERS_KEPT = 16;
const ANSWER_CHARS = 4000;

interface Input {
  hook_event_name?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
  tool_response?: unknown;
  tool_use_id?: unknown;
  session_id?: unknown;
  permission_mode?: unknown;
  cwd?: unknown;
  agent_id?: unknown;
  agent_type?: unknown;
}

type Fields = Record<string, unknown>;

const fields = (v: unknown): Fields | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Fields : null);

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Uint8Array));
  return Buffer.concat(chunks).toString('utf8');
}

/** The questions of a call or of its result, as objects. */
function questionsOf(holder: unknown): Fields[] {
  const list = fields(holder)?.['questions'];
  return Array.isArray(list) ? list.map((q) => fields(q) ?? {}) : [];
}

/** Whether `object` holds no key besides `allowed`. */
const only = (object: Fields, allowed: readonly string[]): boolean => Object.keys(object).every((k) => allowed.includes(k));

/** Whether the call's one question `asked` is the issued one, word for word, with nothing beside it that the dialog would show. */
function isIssued(asked: Fields, issued: NonNullable<GateRecord['issued']>): boolean {
  const options = asked['options'];
  if (!only(asked, ['question', 'header', 'options', 'multiSelect']) || (asked['multiSelect'] ?? false) !== false || !Array.isArray(options)) return false;
  const shown = options.map((o) => fields(o) ?? {});
  if (!shown.every((o) => only(o, ['label', 'description']) && typeof o['label'] === 'string' && typeof o['description'] === 'string')) return false;
  if (typeof asked['question'] !== 'string' || typeof asked['header'] !== 'string') return false;
  return questionSha256({ question: asked['question'], header: asked['header'], options: shown as Array<{ label: string; description: string }> }) === questionSha256(issued);
}

/** The decision waiting under `ref` in the paper the session is in; null for none, or one that cannot be read. */
function decisionFor(ref: string, cwd: unknown): GateRecord | null {
  for (const from of [cwd, process.env['CLAUDE_PROJECT_DIR']]) {
    if (typeof from !== 'string' || !path.isAbsolute(from)) continue;
    try {
      const root = findPaperRoot(from);
      const record = root === null ? null : readGateByRef(root, ref);
      if (record !== null) return record;
    } catch {
      // A link out of .paper/: not a decision to ask from here.
    }
  }
  return null;
}

const ASK_PENSMITH = 'Run `next --json` and ask the user exactly the question of the action it prints, with nothing added or changed.';

/** Stop the dialog from being shown, saying why and what to do. None of the words are the call's. */
function deny(why: string): Promise<never> {
  const frame = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `pensmith: ${why}` } };
  return new Promise<never>(() => process.stdout.write(`${JSON.stringify(frame)}\n`, () => process.exit(0)));
}

/** The call about to be shown: note it, or deny it. */
async function beforeTheDialog(input: Input, sessionId: string, toolUseId: string, ref: string): Promise<void> {
  const call = fields(input.tool_input) ?? {};
  const [asked, ...more] = questionsOf(call);
  if (input.agent_id !== undefined || input.agent_type !== undefined) return deny('only the main session asks the user a question of pensmith\'s. Return to it.');
  if (!only(call, ['questions', 'metadata']) || asked === undefined || more.length > 0) {
    return deny(`a question of pensmith's is asked alone, in a dialog that holds nothing but it. ${ASK_PENSMITH}`);
  }
  const record = decisionFor(ref, input.cwd);
  const elsewhere = record?.issued_to?.hooks === true && record.issued_to.session_id !== sessionId;
  if (record === null || record.issued === undefined || record.answer !== undefined || elsewhere) {
    return deny(`no question with this reference is waiting to be asked in this session. ${ASK_PENSMITH}`);
  }
  if (!isIssued(asked, record.issued)) return deny(`this is not the question pensmith issued: the words, the labels or the descriptions differ. ${ASK_PENSMITH}`);
  const noted = {
    tool_use_id: toolUseId,
    ref,
    question_sha256: questionSha256(record.issued),
    mode: typeof input.permission_mode === 'string' ? input.permission_mode : '',
  };
  try {
    await mergeSessionRecord(sessionId, (r) => ({
      ...r,
      dialog_capture: true,
      asked: [...r.asked.filter((a) => a.tool_use_id !== toolUseId), noted].slice(-ASKED_KEPT),
      // The user is being asked again, so what they said before no longer stands.
      answers: r.answers.filter((a) => a.ref !== ref),
    }));
  } catch {
    // An answer given now would be recorded nowhere, and an earlier one would stand.
    return deny('the answer cannot be recorded, because pensmith cannot write this session\'s record. Tell the user to answer this in a terminal that Claude Code did not start, where `pensmith status` names the command.');
  }
}

/** The dialog is over: keep what the user chose, when everything about the call is as it was noted. */
async function afterTheDialog(input: Input, sessionId: string, toolUseId: string, ref: string): Promise<void> {
  const [asked, ...more] = questionsOf(input.tool_input);
  const response = fields(input.tool_response);
  const [shown, ...others] = questionsOf(response);
  const record = input.agent_id === undefined && input.agent_type === undefined ? decisionFor(ref, input.cwd) : null;
  const issued = record?.issued;
  const answers = fields(response?.['answers']);
  const mode = input.permission_mode;
  await mergeSessionRecord(sessionId, (r) => {
    const earlier = r.answers.filter((a) => a.ref !== ref);
    const none = { ...r, dialog_capture: true, answers: earlier };
    if (record === null || issued === undefined || asked === undefined || shown === undefined || more.length > 0 || others.length > 0) return none;
    if (!isIssued(asked, issued) || !isIssued(shown, issued)) return none;
    const noted = r.asked.find((a) => a.tool_use_id === toolUseId && a.ref === ref);
    if (noted === undefined || noted.question_sha256 !== questionSha256(issued)) return none;
    if (typeof mode !== 'string' || !WAITS_FOR_THE_USER.includes(mode) || !WAITS_FOR_THE_USER.includes(noted.mode)) return none;
    const answer = answers?.[issued.question];
    if (typeof answer !== 'string' || answer === '' || answer.length > ANSWER_CHARS || dialogAnswer(record, answer) === null) return none;
    const kept = { tool_use_id: toolUseId, ref, question_sha256: noted.question_sha256, answer, answered_at: new Date().toISOString() };
    return { ...none, answers: [...earlier, kept].slice(-ANSWERS_KEPT) };
  });
}

async function main(): Promise<void> {
  const raw = await readStdin();
  let input: Input;
  try {
    input = (fields(JSON.parse(raw)) ?? {}) as Input;
  } catch {
    return;
  }
  if (input.tool_name !== 'AskUserQuestion') return;
  const refs = [...questionsOf(input.tool_input), ...questionsOf(input.tool_response)].map((q) => (typeof q['question'] === 'string' ? refIn(q['question']) : null));
  const ref = refs.find((r) => r !== null);
  if (ref === undefined || ref === null) return;
  const { session_id: sessionId, tool_use_id: toolUseId } = input;
  const before = input.hook_event_name === 'PreToolUse';
  if (!isSessionId(sessionId) || typeof toolUseId !== 'string' || toolUseId === '' || toolUseId.length > 128) {
    return before ? deny(`this call cannot be matched to an answer. ${ASK_PENSMITH}`) : undefined;
  }
  if (before) await beforeTheDialog(input, sessionId, toolUseId, ref);
  else if (input.hook_event_name === 'PostToolUse') await afterTheDialog(input, sessionId, toolUseId, ref);
}

try {
  await main();
} catch (err) {
  process.stderr.write(`[pensmith capture] skipped: ${err instanceof Error ? err.message : String(err)}\n`);
}
process.exit(0);
