// tests/yolo-provenance.test.ts — inside Claude Code, `--yolo` counts only when
// the user typed it.
//
// Claude composes every command line there, so a flag on one says nothing about
// the user. What says it is Claude Code's UserPromptExpansion event, which the
// plugin's hook gets for a slash command a person typed: the hook writes the
// fact in the session's record, and the engine reads it there. The hooks are
// the built plugin/dist scripts fed recorded payloads
// (tests/fixtures/hook-payloads/); every case the recordings do not hold is
// built from the recorded expansion by changing its arguments, its command or
// its source. The CLI is the real one.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EnvelopeSchema, type Envelope } from '../bin/lib/actions/types.js';
import { readApprovals } from '../bin/lib/approvals.js';
import { tryAcquire } from '../bin/lib/lock.js';
import { claudeCodeClis, scriptedCli, type CliStreams } from './lib/cli-env.js';
import { chooseInDialog, capture } from './lib/dialog.js';
import { withEnv } from './lib/env.js';
import { compiledPaper, runCli } from './lib/export-fixture.js';
import { fileHashes } from './lib/files.js';
import { hookPayload, type HookPayload } from './lib/hook-payload.js';
import { runToolHook, type HookRun } from './lib/hook.js';
import { sessionWithHooks, type HooksSession } from './lib/hooks-session.js';
import { proposalFor } from './lib/outline-script.js';
import { researchedPaper } from './lib/planned-paper.js';
import { plainPaper } from './lib/quote-paper.js';
import { retractedSection } from './lib/retracted-section.js';
import { answer as writeAnswer } from './lib/worker-answer.js';
import { fixtureBibHashes, writeCompileManifestFixture, writeVerificationFixture } from './lib/verification-fixture.js';

const RECORDED = 'userpromptexpansion-slash-yolo-leading.json';
const UNWRITABLE = pathToFileURL(fileURLToPath(new URL('./lib/unwritable-folder.mjs', import.meta.url))).href;
const STALE_WARNING = /a typed --yolo may still be in force; type \/pensmith to clear it/;
const NOT_CONFIRMED = /could not confirm that you typed --yolo; type `\/pensmith --yolo` yourself/;

// ---- the hooks ----

const project = (): string => mkdtempSync(join(tmpdir(), 'pensmith-yolo-'));

const recordOf = (s: HooksSession): Record<string, unknown> | null =>
  existsSync(s.record) ? (JSON.parse(readFileSync(s.record, 'utf8')) as Record<string, unknown>) : null;

/** The recorded expansion of a typed `/pensmith` in `s`, with `args` as what was typed after it and `over` on the payload. */
function expansion(root: string, s: HooksSession, args: string, over: Record<string, unknown> = {}): HookPayload {
  const recorded = hookPayload(RECORDED, { project: root, sessionId: s.session });
  return { ...recorded, command_args: args, prompt: `/pensmith:pensmith${args === '' ? '' : ` ${args}`}`, ...over };
}

/** The user types `/pensmith <args>`: the built capture hook on that expansion. */
function typed(root: string, s: HooksSession, args: string, over: Record<string, unknown> = {}): HookRun {
  const r = capture(expansion(root, s, args, over), { session: s });
  assert.equal(r.status, 0, r.stderr);
  return r;
}

/** The built SessionStart hook on the recorded `file`, in `s`. */
function sessionStart(root: string, s: HooksSession, file: string, env: Record<string, string> = {}): HookRun {
  const input = hookPayload(file, { project: root, sessionId: s.session });
  const r = runToolHook({ built: 'dist/hook.mjs' }, JSON.stringify(input), { env: { ...s.env, ...env } });
  assert.equal(r.status, 0, r.stderr);
  return r;
}

test('the recorded expansion of a typed /pensmith --yolo sets the fact, and the hook prints nothing', () => {
  const root = project();
  const s = sessionWithHooks({ record: null });
  const input = hookPayload(RECORDED, { project: root, sessionId: s.session });
  const r = capture(input, { session: s });
  assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  assert.equal(recordOf(s)?.['yolo'], true);
});

test('the flag counts as a leading word of what was typed after the command, spelled exactly', () => {
  for (const args of ['--yolo', '--yolo A short paper', '  --yolo\nA brief on two lines', '--other --yolo text']) {
    const root = project();
    const s = sessionWithHooks();
    typed(root, s, args);
    assert.equal(recordOf(s)?.['yolo'], true, JSON.stringify(args));
  }
  for (const args of [
    '', '--yolox', '--yolo-test', '--yolo=1', '--YOLO', '-yolo', 'yolo', '"--yolo"',
    // A dash that only looks like a hyphen is not the flag.
    '\u2011\u2011yolo', '\u2013yolo', '\u2014yolo', '-\u2010yolo', '--yolo\u200b', '--yolo\u00a0text',
    // The word inside a question or a brief is not the flag.
    'what does --yolo do?', 'Write about the --yolo switch of build tools', 'A paper.\n--yolo', '-- --yolo',
  ]) {
    const root = project();
    const s = sessionWithHooks();
    typed(root, s, args);
    assert.equal(recordOf(s)?.['yolo'], false, JSON.stringify(args));
  }
});

test('a later /pensmith without the flag clears it; another command, another source or an agent neither sets nor clears it', () => {
  const root = project();
  const s = sessionWithHooks();
  const notTheUsersPensmith: Array<Record<string, unknown>> = [
    { command_name: 'pensmith:whoami' },
    { command_name: 'other:pensmith' },
    { command_name: 'pensmith' },
    { command_source: 'user' },
    { command_source: 'project' },
    { expansion_type: 'mcp_prompt' },
    { agent_id: 'a0000000000000001', agent_type: 'pensmith:worker' },
  ];
  for (const over of notTheUsersPensmith) {
    typed(root, s, '--yolo', over);
    assert.equal(recordOf(s)?.['yolo'], false, `not set by ${JSON.stringify(over)}`);
  }
  typed(root, s, '--yolo');
  assert.equal(recordOf(s)?.['yolo'], true);
  for (const over of notTheUsersPensmith) {
    typed(root, s, '', over);
    assert.equal(recordOf(s)?.['yolo'], true, `not cleared by ${JSON.stringify(over)}`);
  }
  // The recording of another skill of the same plugin, as it is.
  capture(hookPayload('userpromptexpansion-slash-other-skill.ui.json', { project: root, sessionId: s.session }), { session: s });
  assert.equal(recordOf(s)?.['yolo'], true);
  capture(hookPayload('userpromptexpansion-slash-no-args.json', { project: root, sessionId: s.session }), { session: s });
  assert.equal(recordOf(s)?.['yolo'], false);
  // A version that leaves the words out when there are none says no flag.
  for (const command_args of [undefined, null]) {
    typed(root, s, '--yolo');
    typed(root, s, '', { command_args });
    assert.equal(recordOf(s)?.['yolo'], false, `command_args ${command_args}`);
  }
});

test('a session that starts again clears it, and a compaction keeps it', () => {
  for (const [file, stays] of [
    ['sessionstart-compact.json', true],
    ['sessionstart-compact.ui.json', true],
    ['sessionstart-resume.json', false],
    ['sessionstart-startup.json', false],
    ['sessionstart-clear.ui.json', false],
  ] as const) {
    const root = project();
    const s = sessionWithHooks();
    typed(root, s, '--yolo');
    sessionStart(root, s, file);
    assert.equal(recordOf(s)?.['yolo'], stays, file);
  }
});

test('a session branched from one with a typed --yolo does not have it', () => {
  const root = project();
  const from = sessionWithHooks();
  typed(root, from, '--yolo');
  // The same data folder, and a session id of its own: the branch.
  const id = 'f0a1b2c3-0000-4000-8000-123456789abc';
  const branch: HooksSession = { ...from, session: id, env: { ...from.env, CLAUDE_CODE_SESSION_ID: id }, record: join(from.sessions, `${id}.json`) };
  sessionStart(root, branch, 'sessionstart-fork.json');
  assert.equal(recordOf(branch)?.['yolo'], false);
  assert.equal(recordOf(from)?.['yolo'], true, 'the session branched from keeps what was typed in it');
});

/** Hold the lock the hooks write the record of `s` under, as another writer of it would. */
function holdRecord(s: HooksSession): Promise<() => Promise<void>> {
  const { HOME, XDG_DATA_HOME, LOCALAPPDATA } = s.env;
  return withEnv({ HOME, XDG_DATA_HOME, LOCALAPPDATA }, () => tryAcquire(s.record));
}

test('a clearing write that cannot get the lock removes the record, so no --yolo from before is left', async () => {
  for (const [what, clear] of [
    ['a resume', (root: string, s: HooksSession) => sessionStart(root, s, 'sessionstart-resume.json')],
    ['a /pensmith without the flag', (root: string, s: HooksSession) => typed(root, s, '')],
  ] as const) {
    const root = project();
    const s = sessionWithHooks({ record: { dialog_capture: true, yolo: true } });
    const release = await holdRecord(s);
    try {
      const r = clear(root, s);
      assert.doesNotMatch(r.stdout, STALE_WARNING, what);
    } finally {
      await release();
    }
    assert.equal(recordOf(s), null, what);
  }
});

test('a compaction that cannot write the record leaves it: the flag lasts through a compaction', async () => {
  const root = project();
  const s = sessionWithHooks({ record: { dialog_capture: true, yolo: true } });
  const release = await holdRecord(s);
  try {
    sessionStart(root, s, 'sessionstart-compact.json');
  } finally {
    await release();
  }
  assert.equal(recordOf(s)?.['yolo'], true);
});

test('where the record can be neither written nor removed, the hook says a typed --yolo may still be in force, and does not fail', () => {
  const root = project();
  const s = sessionWithHooks({ record: { dialog_capture: true, yolo: true } });
  const refusing = { NODE_OPTIONS: `--import ${UNWRITABLE}`, PENSMITH_TEST_UNWRITABLE: s.sessions };

  // Unwritable but removable: the record goes, and there is nothing to warn of.
  const removed = sessionStart(root, s, 'sessionstart-resume.json', refusing);
  assert.equal(recordOf(s), null, removed.stderr);
  assert.doesNotMatch(removed.stdout, STALE_WARNING);

  s.keep({ dialog_capture: true, yolo: true });
  const stuck = { ...refusing, PENSMITH_TEST_UNREMOVABLE: '1' };
  // Also outside a paper, where the hook otherwise prints nothing: the flag would hold in any paper of the session.
  const start = sessionStart(root, s, 'sessionstart-resume.json', stuck);
  const frame = JSON.parse(start.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(frame.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(frame.hookSpecificOutput.additionalContext, STALE_WARNING);

  const without = capture(expansion(root, s, ''), { session: { ...s, env: { ...s.env, ...stuck } } });
  assert.equal(without.status, 0, without.stderr);
  const said = JSON.parse(without.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(said.hookSpecificOutput.hookEventName, 'UserPromptExpansion');
  assert.match(said.hookSpecificOutput.additionalContext, STALE_WARNING);

  // Where no --yolo is kept there is nothing to say.
  s.keep({ dialog_capture: true, yolo: false });
  assert.doesNotMatch(sessionStart(root, s, 'sessionstart-resume.json', stuck).stdout, STALE_WARNING);
});

// ---- the engine ----

interface Tier1 {
  hooks: HooksSession;
  cli: (root: string, args: string[], env?: Record<string, string>) => CliStreams;
  next: (root: string, args?: string[]) => Envelope;
  typed: (root: string, args: string) => void;
}

/** A Claude Code session whose hooks record; `yolo` says whether the user has typed the flag in it. */
function tier1(yolo = false): Tier1 {
  const hooks = sessionWithHooks();
  const clis = claudeCodeClis(hooks.env);
  const cli: Tier1['cli'] = (root, args, env) => clis.source(root, args, env);
  const out: Tier1 = {
    hooks,
    cli,
    next: (root, args = []) => {
      const r = cli(root, ['next', '--json', ...args]);
      assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
      return EnvelopeSchema.parse(JSON.parse(r.stdout));
    },
    typed: (root, args) => void typed(root, hooks, args),
  };
  if (yolo) out.typed(project(), '--yolo');
  return out;
}

const approvals = (root: string): Array<[string, readonly string[], string]> => readApprovals(root).map((a) => [a.gate, a.options, a.captured_by]);
const gateFile = (root: string, name: string): string => join(root, '.paper', 'gates', `${name}.json`);
const refOf = (root: string, name: string): string => (JSON.parse(readFileSync(gateFile(root, name), 'utf8')) as { ref: string }).ref;
const PROPOSAL = proposalFor(['numpy-braced', 'encode-doi']);

/** A researched paper whose outline proposal, written by a worker inside Claude Code, waits for approval in `t`'s session. */
async function proposedOutline(t: Tier1): Promise<string> {
  const root = await researchedPaper();
  const action = t.next(root).action;
  assert.equal(action.type, 'agent', JSON.stringify(action));
  if (action.type === 'agent') {
    writeAnswer(action, PROPOSAL);
    const submitted = t.cli(root, ['submit', action.id]);
    assert.equal(submitted.status, 0, `${submitted.stdout}${submitted.stderr}`);
  }
  return root;
}

test('inside Claude Code a --yolo on a command line, with no record that the user typed it, is refused and changes nothing', async () => {
  const t = tier1();
  const root = await proposedOutline(t);
  const ref = refOf(root, 'outline');
  const before = fileHashes(join(root, '.paper'));
  for (const args of [
    ['--yolo'], ['outline', '--yolo'], ['next', '--json', '--yolo'], ['gate', 'answer', ref, '--yolo'],
    ['done', '--yolo'], ['research', '--yolo'], ['status', '--yolo'], ['outline', '--yolo', '--dry-run'], ['done', '--yolo', '--estimate'],
  ]) {
    const r = t.cli(root, args);
    if (args.includes('--dry-run')) {
      assert.match(r.stdout, NOT_CONFIRMED, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
    } else {
      assert.equal(r.status, 2, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
      assert.match(r.stderr, NOT_CONFIRMED, args.join(' '));
      assert.equal(r.stdout, '', args.join(' '));
    }
  }
  assert.deepEqual(fileHashes(join(root, '.paper')), before, 'nothing of the paper changed');
});

test('a record that cannot be believed as this session\'s says nothing was typed', async () => {
  const t = tier1();
  const root = await proposedOutline(t);
  const cases: Array<[string, () => void, Record<string, string>?]> = [
    ['not JSON', () => writeFileSync(t.hooks.record, '{')],
    ['another session\'s', () => t.hooks.keep({ yolo: true, session_id: 'another-session' })],
    ['a newer version', () => t.hooks.keep({ yolo: true, $schemaVersion: 2 })],
    ['a text for the flag', () => t.hooks.keep({ yolo: 'true' })],
    ['not kept by the hooks', () => t.hooks.keep({ yolo: true, hooks: false })],
  ];
  if (process.getuid !== undefined) {
    const otherUser = pathToFileURL(fileURLToPath(new URL('./lib/fake-uid.mjs', import.meta.url))).href;
    cases.push(['another user\'s', () => t.hooks.keep({ yolo: true }), { NODE_OPTIONS: `--import ${otherUser}`, PENSMITH_TEST_FAKE_UID: '4242' }]);
  }
  for (const [what, make, env] of cases) {
    make();
    const r = t.cli(root, ['outline', '--yolo'], env);
    assert.equal(r.status, 2, `${what}\n${r.stdout}${r.stderr}`);
    assert.match(r.stderr, NOT_CONFIRMED, what);
  }
  assert.ok(!existsSync(join(root, '.paper', 'OUTLINE.json')));
  // And the record as the hooks write it is believed.
  t.hooks.keep({ dialog_capture: true, yolo: true });
  assert.equal(t.next(root).yolo, true);
});

test('with the flag typed, the waiting outline is handed out as a step to run, and running it approves the kept proposal as --yolo', async () => {
  const t = tier1();
  const root = await proposedOutline(t);
  const asked = t.next(root);
  assert.deepEqual([asked.yolo, asked.action.type], [false, 'gate']);
  const ref = refOf(root, 'outline');

  t.typed(root, '--yolo');
  const envelope = t.next(root);
  assert.equal(envelope.yolo, true);
  assert.equal(envelope.action.type, 'run', JSON.stringify(envelope.action));
  assert.ok(envelope.action.type === 'run');
  assert.deepEqual([envelope.action.verb, envelope.action.args], ['gate', ['answer', ref]]);

  const r = t.cli(root, [envelope.action.verb, ...envelope.action.args]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(approvals(root), [['outline', ['approve'], 'yolo']]);
  assert.ok(existsSync(join(root, '.paper', 'OUTLINE.json')));
});

test('a later /pensmith without the flag puts the question to the user again', async () => {
  const t = tier1(true);
  const root = await proposedOutline(t);
  t.typed(root, '');
  const envelope = t.next(root);
  assert.deepEqual([envelope.yolo, envelope.action.type], [false, 'gate']);
  const r = t.cli(root, ['gate', 'answer', refOf(root, 'outline')]);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.deepEqual(approvals(root), []);
});

/** A compiled paper whose export confirmation is kept, handed to `t`'s session. */
async function keptExport(t: Tier1): Promise<{ root: string; ref: string }> {
  const root = await plainPaper();
  const r = runCli(['done', '--format', 'md', '--no-score'], root, t.hooks.env);
  assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
  return { root, ref: refOf(root, 'export') };
}

const exported = (root: string): boolean => existsSync(join(root, '.paper', 'export', 'DRAFT.md'));

test('with the flag typed, a kept export confirmation is applied to the audit already made and recorded as --yolo', async () => {
  const t = tier1();
  const { root, ref } = await keptExport(t);
  t.typed(root, '--yolo');
  const r = runCli(['gate', 'answer', ref], root, t.hooks.env);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stderr, /the audit runs again/);
  assert.ok(exported(root), r.stdout + r.stderr);
  assert.deepEqual(readApprovals(root).map((a) => [a.gate, a.ref, a.options, a.captured_by]), [['export', ref, ['export'], 'yolo']]);
});

test('what the user answered in the dialog is applied, not --yolo: a "Not yet" given to the question stands', async () => {
  const t = tier1();
  const { root, ref } = await keptExport(t);
  const action = t.next(root).action;
  assert.ok(action.type === 'gate', JSON.stringify(action));
  chooseInDialog(action.ask, 'Not yet', { project: root, session: t.hooks });
  t.typed(root, '--yolo');
  // The export step run in place of `gate answer` does not pass over it either.
  const passedOver = runCli(['done', '--format', 'md', '--no-score'], root, t.hooks.env);
  assert.equal(passedOver.status, 2, `${passedOver.stdout}${passedOver.stderr}`);
  assert.ok(passedOver.stderr.includes(`pensmith gate answer ${ref}`), passedOver.stderr);
  assert.ok(!exported(root));
  const r = runCli(['gate', 'answer', ref], root, t.hooks.env);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stdout, /export cancelled by user/);
  assert.ok(!exported(root));
  assert.deepEqual(approvals(root), []);
});

test('with the flag typed, done asks no export confirmation and records --yolo', async () => {
  const t = tier1(true);
  const root = await plainPaper();
  const r = runCli(['done', '--format', 'md', '--no-score'], root, t.hooks.env);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(exported(root));
  assert.deepEqual(approvals(root), [['export', ['export'], 'yolo']]);
});

const BIB = '@article{smith2020,\n  author = {Smith, Jane},\n  title = {A Work},\n  year = {2020},\n  doi = {10.5555/pensmith.yolo}\n}\n';

/** A compiled paper of one section whose verify gave `verdict`: of its quotation for NOT_FOUND, of its citation otherwise. */
async function compiledWith(verdict: 'OK' | 'FABRICATED' | 'MIS-CITED' | 'UNRESOLVED' | 'NOT_FOUND'): Promise<string> {
  const draft = 'The method is described [@smith2020].\n';
  const root = await compiledPaper({ sections: [{ slug: 'intro', title: 'Intro', draft, sources: ['smith2020'] }], bib: BIB });
  writeVerificationFixture(join(root, '.paper', 'sections', '01-intro'), {
    n: 1, slug: 'intro', draft, assignedSources: ['smith2020'], bibEntries: await fixtureBibHashes(BIB, draft),
    ...(verdict === 'NOT_FOUND'
      ? { quotes: [{ citekey: 'smith2020', quote: 'the method is described', verdict }] }
      : { citations: [{ citekey: 'smith2020', verdict }] }),
  });
  // Compiled again over that record, so that the verdict is what stops the export.
  await writeCompileManifestFixture(root, [{ n: 1, slug: 'intro' }]);
  return root;
}

test('--yolo passes no blocking verdict: a citation or quotation that failed still refuses the export', async () => {
  for (const verdict of ['FABRICATED', 'MIS-CITED', 'UNRESOLVED', 'NOT_FOUND'] as const) {
    const t = tier1(true);
    const root = await compiledWith(verdict);
    const r = runCli(['done', '--format', 'md', '--no-score'], root, t.hooks.env);
    assert.equal(r.status, 2, `${verdict}\n${r.stdout}${r.stderr}`);
    assert.match(r.stdout, new RegExp(`is ${verdict}`), verdict);
    assert.doesNotMatch(r.stdout, /changed after compile/, verdict);
    assert.ok(!exported(root), verdict);
    assert.deepEqual(approvals(root), [], verdict);
  }
});

test('--yolo gives no consent for GPTZero and keeps no retracted source: both stay questions for the user', async () => {
  const t = tier1(true);
  const root = await plainPaper();
  const env = { ...t.hooks.env, GPTZERO_API_KEY: 'gptzero-test-key-not-sent', PENSMITH_COST_CAP_USD: '100' };
  const r = runCli(['done', '--format', 'md'], root, env);
  assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
  assert.ok(existsSync(gateFile(root, 'gptzero-consent')) && !exported(root));
  assert.deepEqual(approvals(root), []);
  const answered = runCli(['gate', 'answer', refOf(root, 'gptzero-consent')], root, env);
  assert.equal(answered.status, 2, `${answered.stdout}${answered.stderr}`);
  assert.deepEqual(approvals(root), []);

  const retracted = retractedSection();
  t.typed(retracted.root, '--yolo');
  const { action } = t.next(retracted.root, ['--ack', '1', 'wakefield1998']);
  assert.ok(action.type === 'ack', JSON.stringify(action));
  for (const args of [['gate', 'answer', action.ref], ['ack', '1', 'wakefield1998', '--reason', 'my own', '--yolo']]) {
    const refused = runCli(args, retracted.root, t.hooks.env);
    assert.equal(refused.status, 2, `${args.join(' ')}: ${refused.stdout}${refused.stderr}`);
  }
  assert.ok(!existsSync(retracted.ackFile), 'nothing is acknowledged');
  assert.deepEqual(approvals(retracted.root), []);
});

test('in Claude Code the --yolo cost check does not run, and --estimate says pensmith sends no tokens', async () => {
  const t = tier1(true);
  const root = await plainPaper();
  const tiny = { ...t.hooks.env, PENSMITH_COST_CAP_USD: '0.000001' };
  const estimate = runCli(['done', '--estimate'], root, tiny);
  assert.equal(estimate.status, 0, `${estimate.stdout}${estimate.stderr}`);
  assert.match(estimate.stdout, /sends no tokens/);
  assert.doesNotMatch(estimate.stdout, /\$/);
  const done = runCli(['done', '--yolo', '--format', 'md', '--no-score'], root, tiny);
  assert.equal(done.status, 0, `${done.stdout}${done.stderr}`);
  assert.doesNotMatch(done.stderr, /50% of the session cap/);
});

test('a dry run and status name the step --yolo makes of a waiting question, and status counts the agent runs', async () => {
  const t = tier1();
  const root = await proposedOutline(t);
  const ref = refOf(root, 'outline');
  t.typed(root, '--yolo');
  const dry = t.cli(root, ['--dry-run']);
  assert.match(dry.stdout, new RegExp(`gate answer ${ref}`), dry.stdout + dry.stderr);
  const status = t.cli(root, ['status']);
  assert.equal(status.status, 0, `${status.stdout}${status.stderr}`);
  assert.match(status.stdout, /--yolo/);
  assert.match(status.stdout, /agent runs: 1\b/);
});

test('in a terminal --yolo counts from the command line, with no session record', async () => {
  const cli = scriptedCli(fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url)), { PENSMITH_DRY_RUN: undefined });
  const root = await researchedPaper();
  const r = cli(root, ['outline', '--yolo']);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(approvals(root), [['outline', ['approve'], 'yolo']]);
});
