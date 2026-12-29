// tests/lib/dialog.ts — the question dialog, as Claude Code shows it to the
// hooks: a PreToolUse call for the question the session composed, and a
// PostToolUse call with what the user chose, both fed to the capture hook the
// plugin ships (plugin/dist/capture.mjs).
//
// Every input starts from a recording (tests/fixtures/hook-payloads/); the
// question, its options and the answer are put into the parsed values, since
// no recording holds a question of pensmith's engine.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import type { HooksSession } from './hooks-session.js';
import { runToolHook, toolDecision, type HookRun, type ToolDecision } from './hook.js';
import { hookPayload, type HookPayload } from './hook-payload.js';

/** A question as an action or a fixture words it. */
export interface Question {
  question: string;
  header: string;
  options: ReadonlyArray<{ label: string; description: string }>;
  multiSelect?: boolean;
}

/** What differs from an ordinary call of the dialog. */
export interface Dialog {
  project: string;
  session: HooksSession;
  toolUseId?: string;
  /** The `permission_mode` of both calls; the recording's `default` unless given. */
  mode?: string;
  /** Keys added to both payloads (a subagent's `agent_id`, another session's `session_id`). */
  extra?: Record<string, unknown>;
}

/** The recorded call of the dialog, before (PreToolUse) or after (PostToolUse) the user answered, holding `q`. */
function payload(phase: 'pre' | 'post', q: Question, answer: string | null, d: Dialog): HookPayload {
  const recorded = hookPayload(phase === 'pre' ? 'pretooluse-askuserquestion-gate.ui.json' : 'posttooluse-askuserquestion-gate-label.ui.json', {
    project: d.project,
    sessionId: d.session.session,
    ...(d.toolUseId === undefined ? {} : { toolUseId: d.toolUseId }),
  });
  const questions = [{ question: q.question, header: q.header, options: q.options.map((o) => ({ ...o })), multiSelect: q.multiSelect ?? false }];
  const answers = answer === null ? {} : { [q.question]: answer };
  return {
    ...recorded,
    ...(d.mode === undefined ? {} : { permission_mode: d.mode }),
    tool_input: phase === 'pre' ? { questions } : { questions, answers, annotations: {} },
    ...(phase === 'post' ? { tool_response: { questions, answers, annotations: {} } } : {}),
    ...d.extra,
  };
}

/** Feed `input` to the built capture hook, on the session's environment. */
export function capture(input: HookPayload | Record<string, unknown>, d: Pick<Dialog, 'session'>): HookRun {
  return runToolHook({ built: 'dist/capture.mjs' }, JSON.stringify(input), { env: d.session.env });
}

/** The PreToolUse call for `q`: what the hook answered. */
export function ask(q: Question, d: Dialog): ToolDecision {
  return toolDecision(capture(payload('pre', q, null, d), d));
}

/**
 * What the hook told Claude after the dialog: the context it added to the
 * call's result, or '' where it printed nothing. It gives no decision and no
 * other field, so anything else it printed fails here.
 */
export function addedContext(r: HookRun): string {
  if (r.stdout === '') return '';
  const frame = JSON.parse(r.stdout) as { hookSpecificOutput: { additionalContext: string } };
  const text = frame.hookSpecificOutput.additionalContext;
  assert.deepEqual(frame, { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } }, r.stdout);
  return text;
}

/** The PostToolUse call for `q`, answered with `answer` (null: no answer at all). The hook exits 0; returns what it told Claude. */
export function answered(q: Question, answer: string | null, d: Dialog): string {
  const r = capture(payload('post', q, answer, d), d);
  assert.equal(r.status, 0, r.stderr);
  return addedContext(r);
}

/** One whole dialog the hook let through: asked, and answered with `answer`. */
export function chooseInDialog(q: Question, answer: string | null, d: Dialog): string {
  const before = ask(q, d);
  assert.equal(before.decision, 'none', before.reason);
  return answered(q, answer, d);
}
