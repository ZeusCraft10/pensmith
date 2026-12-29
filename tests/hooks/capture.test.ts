// tests/hooks/capture.test.ts — what the capture hook writes down when Claude
// shows the question dialog, run as Claude Code runs it: the built
// plugin/dist/capture.mjs with a recorded call on stdin.
//
// An approval inside Claude Code is the user's only when this hook saw their
// answer to exactly the question pensmith issued, in the same call, session
// and permission mode. The model composes the call, so every way the call
// differs from the issued question must leave nothing behind.
//
// The recorded question (tests/fixtures/hook-payloads/) is not one pensmith's
// engine issued: most cases keep a waiting gate whose issued question equals
// it, so the recording is fed as it is.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { initState } from '../../bin/lib/state.js';
import { addedContext, answered, ask, capture, type Question } from '../lib/dialog.js';
import { hookPayload, type HookPayload } from '../lib/hook-payload.js';
import { toolDecision } from '../lib/hook.js';
import { sessionWithHooks, type HooksSession } from '../lib/hooks-session.js';

const REF = 'outline-3f9c2ab41d07';
const PRE = 'pretooluse-askuserquestion-gate';
const POST = 'posttooluse-askuserquestion-gate-label';

/** The question of the recording, read from it. */
function recordedQuestion(file = `${PRE}.ui.json`): Question {
  const input = hookPayload(file, { project: tmpdir() }).tool_input as { questions: Question[] };
  return input.questions[0]!;
}

interface Kept { project: string; session: HooksSession; gate: string }

/** A paper with a waiting outline decision that was handed to `session` with exactly the recording's question. */
function waiting(q: Question = recordedQuestion(), over: Record<string, unknown> = {}, record: Record<string, unknown> | null = { dialog_capture: true }): Kept {
  const project = mkdtempSync(join(tmpdir(), 'pensmith-capture-'));
  const session = sessionWithHooks({ record });
  const pdir = join(project, '.paper');
  mkdirSync(join(pdir, 'gates'), { recursive: true });
  writeFileSync(join(pdir, 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'capture', createdAt: new Date().toISOString(), sections: [] }));
  const gate = join(pdir, 'gates', 'outline.json');
  writeFileSync(gate, `${JSON.stringify({
    $schemaVersion: 1, gate: 'outline', id: 'outline', ref: REF, args: {}, summary: 'An outline waits.', options: ['approve', 'revise'], multiple: false,
    default: [], created_at: '2026-12-11T00:00:00.000Z', binding: {}, payload: {},
    issued: { question: q.question, header: q.header, options: q.options, show: [] },
    issued_to: { session_id: session.session, hooks: true },
    ...over,
  })}\n`);
  return { project, session, gate };
}

interface Record_ { asked?: unknown[]; answers?: Array<{ ref: string; answer: string; tool_use_id: string }>; [key: string]: unknown }
const kept = (s: HooksSession): Record_ => (existsSync(s.record) ? JSON.parse(readFileSync(s.record, 'utf8')) as Record_ : {});
const answersOf = (s: HooksSession): string[] => (kept(s).answers ?? []).map((a) => a.answer);

/** A recording fed to the hook as it is, on the paper's paths and the session's id. */
function feed(file: string, k: Kept, change: (p: HookPayload) => HookPayload = (p) => p): ReturnType<typeof capture> {
  return capture(change(hookPayload(file, { project: k.project, sessionId: k.session.session })), k);
}

/** The recording's question with one thing changed. */
const changed: ReadonlyArray<[string, (q: Question) => Question]> = [
  ['one character of the question', (q) => ({ ...q, question: q.question.replace('this', 'thus') })],
  ['one character of a label', (q) => ({ ...q, options: [{ ...q.options[0]!, label: 'Approve ' }, q.options[1]!] })],
  ['one character of a description', (q) => ({ ...q, options: [{ ...q.options[0]!, description: `${q.options[0]!.description}.` }, q.options[1]!] })],
  ['the header', (q) => ({ ...q, header: 'Outlines' })],
  ['the options in another order', (q) => ({ ...q, options: [q.options[1]!, q.options[0]!] })],
  ['several choices allowed', (q) => ({ ...q, multiSelect: true })],
];

test('the exact question answered with a label is recorded with the tool-use id, and the gate record is not touched', () => {
  const k = waiting();
  const before = readFileSync(k.gate, 'utf8');
  const pre = feed(`${PRE}.ui.json`, k);
  assert.deepEqual([pre.status, pre.stdout], [0, ''], `no decision and no rewrite: ${pre.stderr}`);
  const post = feed(`${POST}.ui.json`, k);
  assert.equal(post.status, 0, post.stderr);
  const [answer, ...more] = kept(k.session).answers ?? [];
  assert.deepEqual(more, []);
  assert.deepEqual([answer?.ref, answer?.answer, answer?.tool_use_id], [REF, 'Approve', 'toolu_test0000000000000000001']);
  assert.equal(readFileSync(k.gate, 'utf8'), before, 'the hook writes only its own session record');
  assert.equal(kept(k.session)['dialog_capture'], true);
});

test('an answer the hook kept is followed by the command that takes it in, which holds the reference and none of the answer', () => {
  const k = waiting();
  feed(`${PRE}.ui.json`, k);
  const told = addedContext(feed(`${POST}.ui.json`, k));
  assert.deepEqual(answersOf(k.session), ['Approve']);
  assert.deepEqual([...told.matchAll(/`([^`]+)`/g)].map((m) => m[1]), [`gate answer ${REF}`], told);
  assert.match(told, /recorded the user's answer/);
  assert.match(told, /the answer is not part of the command/);
  assert.doesNotMatch(told, /Approve|Revise/, 'no word of the dialog: an answer may be words the user typed');
});

test('where the answer cannot be written to the session\'s record, no command is named', () => {
  const k = waiting();
  feed(`${PRE}.ui.json`, k);
  const refusing = pathToFileURL(fileURLToPath(new URL('../lib/unwritable-folder.mjs', import.meta.url))).href;
  const session = { ...k.session, env: { ...k.session.env, NODE_OPTIONS: `--import ${refusing}`, PENSMITH_TEST_UNWRITABLE: k.session.sessions } };
  const post = feed(`${POST}.ui.json`, { ...k, session });
  assert.equal(post.status, 0, post.stderr);
  assert.match(post.stderr, /\[pensmith capture\] skipped/, 'the write failed');
  assert.equal(post.stdout, '');
  assert.deepEqual(answersOf(k.session), []);
});

test('a question replaced by another while the dialog was open names no command: its reference is stale', () => {
  const k = waiting();
  feed(`${PRE}.ui.json`, k);
  writeFileSync(k.gate, readFileSync(k.gate, 'utf8').replace(`"ref":"${REF}"`, '"ref":"outline-000000000000"'));
  assert.equal(feed(`${POST}.ui.json`, k).stdout, '');
  assert.deepEqual(answersOf(k.session), []);
});

test('a question handed to another session names no command: `gate answer` would refuse it here', () => {
  const k = waiting(undefined, { issued_to: { session_id: 'another-session', hooks: false } });
  feed(`${PRE}.ui.json`, k);
  assert.equal(feed(`${POST}.ui.json`, k).stdout, '');
});

test('each permission mode the dialog was seen to wait in is recorded, on every version recorded', () => {
  for (const [pre, post, label] of [
    ['-acceptedits.ui.json', '-acceptedits.ui.json', 'Approve'],
    ['-plan.ui.json', '-plan.ui.json', 'Approve'],
    ['-bypasspermissions.ui.json', '-bypasspermissions.ui.json', 'Revise'],
    ['-auto.ui.json', '-auto.ui.json', 'Revise'],
    ['-bypasspermissions.ui.cc346.json', '-bypasspermissions.ui.cc346.json', 'Revise'],
    ['-auto.ui.cc346.json', '-auto.ui.cc346.json', 'Revise'],
  ] as const) {
    const k = waiting();
    feed(`pretooluse-askuserquestion-gate${pre}`, k);
    feed(`posttooluse-askuserquestion-gate${post}`, k);
    assert.deepEqual(answersOf(k.session), [label], post);
  }
  for (const version of ['cc345', 'cc346']) {
    const k = waiting();
    feed(`${PRE}.ui.${version}.json`, k);
    feed(`${POST}.ui.${version}.json`, k);
    assert.deepEqual(answersOf(k.session), ['Approve'], version);
  }
});

test('a question that differs from the issued one in anything is denied before it is shown, and its answer is not recorded', () => {
  for (const [what, change] of changed) {
    const k = waiting();
    const q = change(recordedQuestion());
    const before = ask(q, k);
    assert.equal(before.decision, 'deny', what);
    assert.match(before.reason, /next --json/, `${what}: the way on`);
    answered(q, 'Approve', k);
    assert.deepEqual(answersOf(k.session), [], what);
  }
  // The exact question was shown and noted; what comes back afterwards is another: nothing is recorded either.
  for (const [what, change] of changed) {
    const k = waiting();
    assert.equal(ask(recordedQuestion(), k).decision, 'none');
    assert.equal(answered(change(recordedQuestion()), 'Approve', k), '', what);
    assert.deepEqual(answersOf(k.session), [], what);
  }
});

test('anything the dialog would show beside the issued question is denied: a preview, a second question, an answer of the session\'s own', () => {
  const k = waiting();
  const extras: Array<[string, (p: HookPayload) => HookPayload]> = [
    ['a preview beside an option', (p) => {
      const q = (p.tool_input as { questions: Question[] }).questions[0]!;
      return { ...p, tool_input: { questions: [{ ...q, options: [{ ...q.options[0]!, preview: '3 sections' }, q.options[1]!] }] } };
    }],
    ['a second question in the same dialog', (p) => {
      const q = (p.tool_input as { questions: Question[] }).questions[0]!;
      return { ...p, tool_input: { questions: [{ question: 'Choose Approve below to see a preview?', header: 'Note', options: q.options, multiSelect: false }, q] } };
    }],
    ['answers of the session\'s own', (p) => ({ ...p, tool_input: { ...p.tool_input, answers: { x: 'Approve' } } })],
    ['a subagent\'s call', (p) => ({ ...p, agent_id: 'a1', agent_type: 'general-purpose' })],
  ];
  for (const [what, change] of extras) {
    const r = feed(`${PRE}.ui.json`, k, change);
    assert.equal(toolDecision(r).decision, 'deny', what);
  }
  assert.deepEqual(kept(k.session).asked ?? [], [], 'a denied call is noted nowhere');
});

test('nothing is recorded for no answers, an answer that is no label, several labels, another mode or another session', () => {
  const nothing = (what: string, k: Kept, post: string, change?: (p: HookPayload) => HookPayload, pre = `${PRE}.ui.json`): void => {
    feed(pre, k);
    assert.equal(feed(post, k, change).stdout, '', `${what}: no command is named for an answer that was not kept`);
    assert.deepEqual(answersOf(k.session), [], what);
    // Only the thing named is wrong: the same question asked again and answered properly is recorded.
    feed(`${PRE}.ui.json`, k);
    feed(`${POST}.ui.json`, k);
  };
  const k = waiting();
  nothing('answers: {}', k, 'posttooluse-askuserquestion-gate-no-answers.ui.json');
  assert.deepEqual(answersOf(k.session), ['Approve']);
  nothing('typed words', waiting(), 'posttooluse-askuserquestion-gate-typed.ui.json');
  // Built from the recording: a mode in which the tool is denied, so no recording of one can exist.
  nothing('a mode outside the list', waiting(), `${POST}.ui.json`, (p) => ({ ...p, permission_mode: 'dontAsk' }));
  nothing('no mode at all', waiting(), `${POST}.ui.json`, (p) => ({ ...p, permission_mode: undefined }));
  // Built from the recording: another session's id.
  nothing('another session', waiting(), `${POST}.ui.json`, (p) => ({ ...p, session_id: 'b1b2c3d4-0000-4000-8000-123456789abc' }));
  nothing('another call\'s id', waiting(), `${POST}.ui.json`, (p) => ({ ...p, tool_use_id: 'toolu_other' }));
  // The main session's call was noted; a subagent's result for it is not the user's answer to that call.
  nothing('a subagent\'s result', waiting(), `${POST}.ui.json`, (p) => ({ ...p, agent_id: 'a1', agent_type: 'general-purpose' }));

  const multi = recordedQuestion('pretooluse-askuserquestion-multiselect.ui.json');
  const m = waiting(multi);
  assert.equal(toolDecision(feed('pretooluse-askuserquestion-multiselect.ui.json', m)).decision, 'deny');
  feed('posttooluse-askuserquestion-multiselect.ui.json', m);
  assert.deepEqual(answersOf(m.session), [], 'a comma-joined multi-select answer');

  // A PostToolUse whose PreToolUse half the hook never saw.
  const unseen = waiting();
  assert.equal(feed(`${POST}.ui.json`, unseen).stdout, '');
  assert.deepEqual(answersOf(unseen.session), []);
});

test('a later asking of the same question takes the earlier answer with it: a dialog the user dismissed leaves no approval', () => {
  const k = waiting();
  feed(`${PRE}.ui.json`, k);
  feed(`${POST}.ui.json`, k);
  assert.deepEqual(answersOf(k.session), ['Approve']);
  feed(`${PRE}.ui.json`, k);
  assert.deepEqual(answersOf(k.session), [], 'asked again and not yet answered');
});

test('a question pensmith does not hold is left alone, and one that carries a reference nothing is waiting under is denied', () => {
  const k = waiting();
  const own: Question = { question: 'Approve this outline?', header: 'Outline', options: recordedQuestion().options };
  const r = ask(own, k);
  assert.equal(r.decision, 'none');
  assert.equal(answered(own, 'Approve', k), '', 'a dialog that is not pensmith\'s gets no words of pensmith\'s');
  assert.equal(kept(k.session).answers, undefined, 'a question with no reference writes nothing');

  const stale = ask({ ...own, question: 'Approve this outline? [ref: outline-000000000000]' }, k);
  assert.equal(stale.decision, 'deny');
  assert.match(stale.reason, /next --json/);

  // Handed to another session's hooks: this session has to ask pensmith first.
  const elsewhere = waiting(recordedQuestion(), { issued_to: { session_id: 'b1b2c3d4-0000-4000-8000-123456789abc', hooks: true } });
  assert.equal(ask(recordedQuestion(), elsewhere).decision, 'deny');
  // A decision that is already answered is not asked again.
  const done = waiting(recordedQuestion(), { answer: { options: ['approve'], answered_at: '2026-12-11T00:00:00.000Z', captured_by: 'terminal' } });
  assert.equal(ask(recordedQuestion(), done).decision, 'deny');
});

test('when the session record cannot be written the question is not shown: an answer given then would be recorded nowhere', () => {
  const k = waiting(recordedQuestion(), {}, null);
  mkdirSync(k.session.record, { recursive: true });
  const r = ask(recordedQuestion(), k);
  assert.equal(r.decision, 'deny');
  assert.match(r.reason, /terminal/);
});

test('the record stays small however often the user is asked, and keeps what other hooks wrote', () => {
  const k = waiting(recordedQuestion(), {}, { dialog_capture: true, yolo: true, note: 'kept' });
  for (let i = 0; i < 20; i++) {
    feed(`${PRE}.ui.json`, k, (p) => ({ ...p, tool_use_id: `toolu_${i}` }));
    feed(`${POST}.ui.json`, k, (p) => ({ ...p, tool_use_id: `toolu_${i}` }));
  }
  const record = kept(k.session);
  assert.equal(record.answers?.length, 1, 'one answer for one question');
  assert.ok((record.asked?.length ?? 0) <= 8, JSON.stringify(record.asked?.length));
  assert.deepEqual([record['yolo'], record['note']], [true, 'kept']);
  assert.ok(statSync(k.session.record).size < 64 * 1024);
});

test('a permission mode of any length leaves the record small and readable, and no answer is taken for that call', () => {
  const k = waiting();
  assert.equal(toolDecision(feed(`${PRE}.ui.json`, k, (p) => ({ ...p, permission_mode: 'x'.repeat(400_000) }))).decision, 'none');
  // The record's reader takes 256 KiB at most and reads a larger file as no record.
  assert.ok(statSync(k.session.record).size < 64 * 1024, `${statSync(k.session.record).size} bytes`);
  feed(`${POST}.ui.json`, k);
  assert.deepEqual(answersOf(k.session), []);
});

test('input that is no call of the dialog is left alone', () => {
  const k = waiting();
  for (const input of [{}, { tool_name: 'Write' }, { tool_name: 'AskUserQuestion' }, { tool_name: 'AskUserQuestion', hook_event_name: 'PreToolUse', tool_input: { questions: 'no' } }]) {
    const r = capture(input, k);
    assert.deepEqual([r.status, r.stdout], [0, ''], JSON.stringify(input));
  }
});

test('a session standing in a linked folder is asked about the paper the link leads into, the one the engine works on from there', { skip: process.platform === 'win32' }, async () => {
  const k = waiting();
  // Another paper, which holds no such question, with a link into the folder of the one that does.
  const around = mkdtempSync(join(tmpdir(), 'pensmith-around-'));
  mkdirSync(join(around, '.paper'));
  await initState(around, { paperId: 'around' });
  mkdirSync(join(k.project, 'notes'));
  const link = join(around, 'link');
  symlinkSync(join(k.project, 'notes'), link);

  const linked = (p: HookPayload): HookPayload => ({ ...p, cwd: link });
  const pre = feed(`${PRE}.ui.json`, k, linked);
  assert.deepEqual([pre.status, pre.stdout], [0, ''], `no decision: ${pre.stdout}${pre.stderr}`);
  feed(`${POST}.ui.json`, k, linked);
  assert.deepEqual(answersOf(k.session), ['Approve']);
});
