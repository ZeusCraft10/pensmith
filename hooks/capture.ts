#!/usr/bin/env node
// hooks/capture.ts — the plugin's hook on the question dialog (bundled,
// readable, to plugin/dist/capture.mjs).
//
// Claude Code runs it before and after every AskUserQuestion call, with the
// call as JSON on stdin, and when a slash command the user typed expands (for a
// typed `--yolo`: onExpansion). It is what makes an approval the user's own: inside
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
// earlier answer with it. Where an answer was kept, and only then, the hook
// tells Claude the command that takes it in.
//
// It reads the paper's decision and writes only its own session record. It
// never loads the network code. A shell command can write that record too:
// what stands in the way of that is the user's own permission prompt.

import { gateWords, QuestionSchema } from '../bin/lib/actions/types.js';
import { DIALOG_ANSWER_CHARS, dialogAnswer, questionSha256, readGateByRef, refIn, type GateRecord } from '../bin/lib/gates.js';
import { isSessionId, paperOfHookFolder } from '../bin/lib/paths.js';
import { callerOf } from './guard-rules.js';
import { decidePreToolUse, readStdin } from './hook-io.js';
import { mergeSessionRecord, removeUnclearedRecord, YOLO_MAY_STAND } from './session-record.js';

/** The modes in which the dialog was seen to wait for the user. In any other, and in one not named, nothing is recorded. */
const WAITS_FOR_THE_USER = ['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto'];

/**
 * `mode` when it is one of those, else ''. A mode outside the list is kept as
 * none: the check after the dialog fails either way, and a value of any length
 * would make a record the reader refuses.
 */
const waitingMode = (mode: unknown): string => (typeof mode === 'string' && WAITS_FOR_THE_USER.includes(mode) ? mode : '');

/** How many dialogs and answers a record keeps: with the longest answer each, far below what the record's reader takes. */
const ASKED_KEPT = 8;
const ANSWERS_KEPT = 8;

/** The slash command of pensmith's own skill, as Claude Code names it for `/pensmith` and `/pensmith:pensmith` alike. */
const PENSMITH_COMMAND = 'pensmith:pensmith';

/**
 * Whether `--yolo` is a leading flag of `args`, the words typed after the
 * command: among those before the first that does not start with `--`. Only
 * ASCII blanks part words, and `--` ends the flags, so a word in a question or
 * a pasted brief, and a dash that only looks like a hyphen, are not the flag.
 */
function leadingYolo(args: string): boolean {
  for (const word of args.split(/[ \t\r\n\f\v]+/).filter((w) => w !== '')) {
    if (word === '--yolo') return true;
    if (word === '--' || !word.startsWith('--')) return false;
  }
  return false;
}

type Input = {
  hook_event_name?: unknown;
  expansion_type?: unknown;
  command_name?: unknown;
  command_source?: unknown;
  command_args?: unknown;
  tool_name?: unknown;
  tool_input?: unknown;
  tool_response?: unknown;
  tool_use_id?: unknown;
  session_id?: unknown;
  permission_mode?: unknown;
  cwd?: unknown;
  agent_id?: unknown;
  agent_type?: unknown;
};

type Fields = Record<string, unknown>;

const fields = (v: unknown): Fields | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Fields : null);

/** Print what a hook of the event `hookEventName` adds to Claude's context. */
function addContext(hookEventName: string, additionalContext: string): void {
  process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext } })}\n`);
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
  const { multiSelect, ...question } = asked;
  if ((multiSelect ?? false) !== false) return false;
  // Strict: a key the question's shape does not have is one the dialog might show.
  const shown = QuestionSchema.safeParse(question);
  return shown.success && questionSha256(shown.data) === questionSha256(issued);
}

/** The decision waiting under `ref` in the paper the session is in; null for none, or one that cannot be read. */
function decisionFor(ref: string, cwd: unknown): GateRecord | null {
  for (const from of [cwd, process.env['CLAUDE_PROJECT_DIR']]) {
    try {
      const root = paperOfHookFolder(from);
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
const deny = (why: string): Promise<never> => decidePreToolUse('deny', `pensmith: ${why}`);

/** The call about to be shown: note it, or deny it. */
async function beforeTheDialog(input: Input, sessionId: string, toolUseId: string, ref: string): Promise<void> {
  const call = fields(input.tool_input) ?? {};
  const [asked, ...more] = questionsOf(call);
  if (callerOf(input) !== 'main') return deny('only the main session asks the user a question of pensmith\'s. Return to it.');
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
    mode: waitingMode(input.permission_mode),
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

/**
 * What Claude is told once an answer is kept: the command that takes it in. It
 * names the reference from the paper's own record and nothing of the dialog,
 * whose answer may be words the user typed. Claude that composed this command
 * itself added the option to it, which Claude Code asks the user about.
 */
const takeItIn = (ref: string): string =>
  `pensmith has recorded the user's answer. The command that takes it in is \`${gateWords(ref)}\`, with nothing after the reference: the answer is not part of the command.`;

/** The dialog is over: keep what the user chose, when everything about the call is as it was noted. */
async function afterTheDialog(input: Input, sessionId: string, toolUseId: string, ref: string): Promise<void> {
  const [asked, ...more] = questionsOf(input.tool_input);
  const response = fields(input.tool_response);
  const [shown, ...others] = questionsOf(response);
  const record = callerOf(input) === 'main' ? decisionFor(ref, input.cwd) : null;
  const issued = record?.issued;
  const answers = fields(response?.['answers']);
  let taken = false;
  await mergeSessionRecord(sessionId, (r) => {
    const earlier = r.answers.filter((a) => a.ref !== ref);
    const none = { ...r, dialog_capture: true, answers: earlier };
    if (record === null || issued === undefined || asked === undefined || shown === undefined || more.length > 0 || others.length > 0) return none;
    if (!isIssued(asked, issued) || !isIssued(shown, issued)) return none;
    const noted = r.asked.find((a) => a.tool_use_id === toolUseId && a.ref === ref);
    if (noted === undefined || noted.question_sha256 !== questionSha256(issued)) return none;
    if (!waitingMode(input.permission_mode) || !waitingMode(noted.mode)) return none;
    const answer = answers?.[issued.question];
    if (typeof answer !== 'string' || answer === '' || answer.length > DIALOG_ANSWER_CHARS || dialogAnswer(record, answer) === null) return none;
    const kept = { tool_use_id: toolUseId, ref, question_sha256: noted.question_sha256, answer, answered_at: new Date().toISOString() };
    // Kept either way, but the engine takes it only for a question handed to this session (askedHere).
    taken = record.issued_to?.session_id === sessionId;
    return { ...none, answers: [...earlier, kept].slice(-ANSWERS_KEPT) };
  });
  // Said only once the record is written: a write that failed throws above, and nothing was kept.
  if (taken) addContext('PostToolUse', takeItIn(ref));
}

/**
 * A slash command a person typed expanded. Claude Code sends this event for
 * no prompt the session makes for itself, so it is the one thing that shows
 * what the user typed: whether their `/pensmith` carries `--yolo`. A later one
 * without it takes the flag back.
 */
async function onExpansion(input: Input): Promise<void> {
  const { session_id: sessionId, command_args: args } = input;
  if (input.expansion_type !== 'slash_command' || input.command_source !== 'plugin' || input.command_name !== PENSMITH_COMMAND) return;
  if (callerOf(input) !== 'main' || !isSessionId(sessionId)) return;
  // An event that carries no words after the command carries no flag.
  const yolo = typeof args === 'string' && leadingYolo(args);
  try {
    await mergeSessionRecord(sessionId, (r) => ({ ...r, yolo }));
  } catch (err) {
    // A flag that was not saved approves nothing. One that was not taken back must not stay.
    if (!yolo && (await removeUnclearedRecord(sessionId))) {
      addContext('UserPromptExpansion', YOLO_MAY_STAND);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const raw = await readStdin();
  let input: Input;
  try {
    input = (fields(JSON.parse(raw)) ?? {}) as Input;
  } catch {
    return;
  }
  if (input.hook_event_name === 'UserPromptExpansion') return onExpansion(input);
  if (input.tool_name !== 'AskUserQuestion') return;
  const refs = [...questionsOf(input.tool_input), ...questionsOf(input.tool_response)].map((q) => (typeof q['question'] === 'string' ? refIn(q['question']) : null));
  const ref = refs.find((r): r is string => r !== null);
  if (ref === undefined) return;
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
// Exit once what was written to stdout has left.
process.stdout.write('', () => process.exit(0));
