// tests/hook-only-questions.test.ts — the two decisions only the user can make:
// keeping a retracted source, and sending the paper's text to GPTZero.
//
// Both change what leaves the paper or what it claims, so inside Claude Code
// neither is taken from anything the session types: not a flag on a command
// line, not Claude's relayed answer, not --yolo. Each is a question put in the
// dialog, and only what pensmith's hook saw the user choose or type there is
// applied. With no such hook the decision is a terminal's. The CLI is the real
// one and the dialog's answers go through the built capture hook.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EnvelopeSchema, type Action, type AckAction } from '../bin/lib/actions/types.js';
import { approvalLines } from './lib/approvals-log.js';
import { claudeCodeClis, type CliStreams } from './lib/cli-env.js';
import { answered, ask, chooseInDialog, type Dialog } from './lib/dialog.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { runCli } from './lib/export-fixture.js';
import { FAKE_TERMINAL_ALL } from './lib/fake-terminal.js';
import { asGate } from './lib/next-action.js';
import { sessionWithHooks, type HooksSession } from './lib/hooks-session.js';
import { compiledUncitedPaper, OUTLINE_HEAD, writeApprovedOutline } from './lib/paper-stages.js';
import { retractedSection } from './lib/retracted-section.js';

const KEY = 'gptzero-test-key-not-sent';
const WITH_KEY = { GPTZERO_API_KEY: KEY, PENSMITH_COST_CAP_USD: '100' };
const REASON = 'This section is about the retraction itself — and why it was withdrawn.';
/** The same as the user types it in the dialog: only an answer that begins so keeps the source. */
const TYPED = `keep because ${REASON}`;

interface Session {
  hooks: HooksSession;
  cli: (root: string, args: string[], env?: Record<string, string>) => CliStreams;
  next: (root: string, args?: string[], env?: Record<string, string>) => Action;
  dialog: (root: string) => Dialog;
}

/** A Claude Code session, with (unless `record` is null) hooks that record the dialog's answers. */
function session(record?: null): Session {
  const hooks = sessionWithHooks(record === null ? { record } : {});
  const clis = claudeCodeClis(hooks.env);
  const cli: Session['cli'] = (root, args, env) => clis.source(root, args, env);
  const next: Session['next'] = (root, args = [], env) => {
    const r = cli(root, ['next', '--json', ...args], env);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    return EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
  };
  return { hooks, cli, next, dialog: (root) => ({ project: root, session: hooks }) };
}

const read = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '');
const config = (root: string): string => read(join(root, '.paper', 'config.toml'));
const consented = (root: string): boolean | null => {
  const m = /gptzero_consent\s*=\s*(true|false)/.exec(config(root));
  return m === null ? null : m[1] === 'true';
};
const sentToDetector = (root: string): number => egressLines(egressLogOf(root)).filter((l) => l.host === 'api.gptzero.me').length;
const exportedFiles = (root: string): string[] => (existsSync(join(root, '.paper', 'export')) ? readdirSync(join(root, '.paper', 'export')) : []);
const gatesKept = (root: string): string[] => (existsSync(join(root, '.paper', 'gates')) ? readdirSync(join(root, '.paper', 'gates')).filter((f) => f.endsWith('.json')).sort() : []);

/** A compiled paper with no citation whose next step, as the action stream reads it, is the export. */
async function readyToExport(): Promise<string> {
  const root = await compiledUncitedPaper();
  writeFileSync(join(root, '.paper', 'RESEARCH.md'), '# Research\n');
  writeApprovedOutline(join(root, '.paper'), `${OUTLINE_HEAD}| 1 | intro | Intro | | 300 | |\n`);
  return root;
}

const asAck = (action: Action): AckAction => {
  assert.equal(action.type, 'ack', JSON.stringify(action));
  return action as AckAction;
};

const reasonsKept = (ackFile: string): string[] =>
  existsSync(ackFile) ? (JSON.parse(readFileSync(ackFile, 'utf8')) as { acknowledgements: Array<{ reason: string }> }).acknowledgements.map((a) => a.reason) : [];

// ---- keeping a retracted source ----

test('ack with a reason on the command line is refused inside Claude Code, and nothing is acknowledged', () => {
  const s = session();
  const { root, ackFile } = retractedSection();
  const r = s.cli(root, ['ack', '1', 'wakefield1998', '--reason', 'x']);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /next --json --ack/, 'the way that does work is named');
  assert.equal(existsSync(ackFile), false);
  assert.deepEqual(approvalLines(root), []);
});

test('--ack hands out the question, and only a reason typed in the dialog acknowledges, word for word', () => {
  const s = session();
  const { root, ackFile } = retractedSection();
  const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
  assert.deepEqual([action.capture, action.yolo, action.kind, action.subject], ['hook', 'never', 'retracted', { section: 1, key: 'wakefield1998' }]);
  assert.deepEqual(action.ask.options.map((o) => o.label), ['Do not keep it', 'Ask me later']);
  assert.match(read(action.show[0]!), /retract/i, 'the notice is in the text shown first');
  assert.match(read(join(root, '.paper', 'ACTIONS.log')).trim().split('\n').at(-1)!, /"type":"ack".*"section":"01-intro"/);
  // Asking again is the same question.
  assert.equal(asAck(s.next(root, ['--ack', '1', 'wakefield1998'])).ref, action.ref);

  // Before the dialog, and with a word of Claude's own, nothing is taken.
  for (const args of [['gate', 'answer', action.ref], ['gate', 'answer', action.ref, 'It is fine']]) {
    const r = s.cli(root, args);
    assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  }
  assert.equal(existsSync(ackFile), false);

  const told = chooseInDialog(action.ask, TYPED, s.dialog(root));
  assert.ok(told.includes(`\`gate answer ${action.ref}\``), told);
  assert.ok(!told.includes(REASON), 'the user\'s own words are no part of what Claude is told to run');
  const r = s.cli(root, ['gate', 'answer', action.ref]);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.deepEqual(reasonsKept(ackFile), [REASON]);
  assert.deepEqual(approvalLines(root).map((l) => [l['gate'], l['captured_by']]), [['ack', 'hook']]);
  assert.deepEqual(gatesKept(root), []);
  const verified = runCli(['verify', '1'], root, { PENSMITH_OFFLINE: '0' });
  assert.equal(verified.status, 0, verified.stdout + verified.stderr);
  assert.match(read(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.json')), /RETRACTED_ACKNOWLEDGED/);
});

test('a label chosen acknowledges nothing, and the question is not asked again unasked', () => {
  for (const label of ['Do not keep it', 'Ask me later']) {
    const s = session();
    const { root, ackFile } = retractedSection();
    const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
    chooseInDialog(action.ask, label, s.dialog(root));
    const r = s.cli(root, ['gate', 'answer', action.ref]);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /nothing is acknowledged/i);
    assert.equal(existsSync(ackFile), false, label);
    assert.deepEqual(approvalLines(root), [], label);
    assert.deepEqual(gatesKept(root), [], label);
    assert.notEqual(s.next(root).type, 'ack', label);
  }
});

test('a dismissed retraction question acknowledges nothing and is not asked again unasked', () => {
  const s = session();
  const { root, ackFile } = retractedSection();
  const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
  assert.equal(ask(action.ask, s.dialog(root)).decision, 'none');
  answered(action.ask, null, s.dialog(root));
  const r = s.cli(root, ['gate', 'answer', action.ref]);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /nothing is acknowledged/i);
  assert.doesNotMatch(r.stderr, /still waiting/, 'the skill asks again only for a decision said to be still waiting');
  assert.equal(existsSync(ackFile), false);
  assert.notEqual(s.next(root).type, 'ack');
  assert.doesNotMatch(s.cli(root, ['status']).stdout, /ack-1/);
});

test('a reason that is empty or holds a control character is not kept', () => {
  for (const typed of ['   ', 'keep because first line\nsecond line', 'keep because a\u0007bell', 'keep because a\u202Ebell', 'keep because\nthe reason']) {
    const s = session();
    const { root, ackFile } = retractedSection();
    const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
    chooseInDialog(action.ask, typed, s.dialog(root));
    const r = s.cli(root, ['gate', 'answer', action.ref]);
    assert.equal(r.status, 2, `${JSON.stringify(typed)}: ${r.stdout}${r.stderr}`);
    assert.equal(existsSync(ackFile), false, JSON.stringify(typed));
  }
  const { root, ackFile } = retractedSection();
  const r = runCli(['ack', '1', 'wakefield1998', '--reason', 'first line\nsecond line'], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.equal(existsSync(ackFile), false);
});

test('a failed section with a RETRACTED citation is never given the question unasked', () => {
  const s = session();
  const { root } = retractedSection();
  assert.notEqual(s.next(root).type, 'ack');
  assert.deepEqual(gatesKept(root), []);
});

test('--ack for a citation that is not RETRACTED, or a section the outline lacks, is a stop', () => {
  const s = session();
  const { root } = retractedSection();
  for (const args of [['--ack', '1', 'ghost2099'], ['--ack', '7', 'wakefield1998']]) {
    const action = s.next(root, args);
    assert.equal(action.type, 'stop', JSON.stringify(action));
  }
  assert.deepEqual(gatesKept(root), []);
});

test('with no record of the session, keeping a retracted source is a terminal\'s', () => {
  const s = session(null);
  const { root, ackFile } = retractedSection();
  const action = s.next(root, ['--ack', '1', 'wakefield1998']);
  assert.deepEqual(action.type === 'stop' ? action.reason : action.type, 'needs_terminal');
  assert.equal(existsSync(ackFile), false);
});

test('only an answer typed in the dialog that begins "keep because" keeps the source, whatever else it says', () => {
  const typed = [
    'no', 'No.', 'decline', 'ask me later', 'Do not keep it.', 'no, take it out of the paper', 'what was it retracted for?',
    'No thanks I changed my mind', 'no i do not want to keep it', 'No thanks, remove it please', 'nah take that source out please',
    'I do not want to keep this', 'remove it from the paper please', 'yes yes yes yes', 'ok ok ok ok', 'cancel this and go back',
    'what is this about anyway', 'Actually take that source out now', 'I said no to this', 'wrong button sorry about that',
    'you decide for me please', 'go ahead and keep it', 'sure keep it in there', 'asdf asdf asdf asdf',
    'I changed my mind about it', 'the older study is better', 'because it is the subject of the paper', 'This section is about the retraction itself.',
    'do not keep because it is wrong', 'I would not keep because', 'keep', 'keep because', 'keep because ...', 'keep it because: \u2014',
    'keep it', 'keepbecause it matters', 'keep becauseof the retraction',
  ];
  // One paper for them all: what keeps nothing leaves the same question to be asked for again.
  const s = session();
  const { root, ackFile } = retractedSection();
  for (const words of typed) {
    const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
    chooseInDialog(action.ask, words, s.dialog(root));
    const r = s.cli(root, ['gate', 'answer', action.ref]);
    assert.equal(r.status, 2, `${JSON.stringify(words)}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /nothing is acknowledged/i);
    assert.match(r.stderr, /only an answer[^.]*begins with `keep because`[^.]*reason[^.]*keeps the source/i);
    assert.match(r.stderr, /not asked again unless the user asks/);
    assert.doesNotMatch(r.stderr, /still waiting/);
    if (words.split(' ').length > 3) assert.equal(r.stderr.includes(words), false, r.stderr);
    assert.equal(existsSync(ackFile), false, JSON.stringify(words));
    assert.deepEqual(approvalLines(root), [], words);
  }
  assert.notEqual(s.next(root).type, 'ack');
  const verified = runCli(['verify', '1'], root, { PENSMITH_OFFLINE: '0' });
  assert.notEqual(verified.status, 0, verified.stdout + verified.stderr);
  assert.match(read(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.json')), /"RETRACTED"/);
});

test('the words after "keep because" are the reason, otherwise as typed, and are not echoed', () => {
  const cases: Array<[string, string]> = [
    ['keep because the paper is about this retraction', 'the paper is about this retraction'],
    ['Keep it because the retraction is my subject.', 'the retraction is my subject.'],
    ['  KEEP  BECAUSE: it is  what the section examines  ', 'it is  what the section examines'],
    ['keep because, as the text says, it was withdrawn', 'as the text says, it was withdrawn'],
    ['keep because \u672C\u7BC0\u306F\u64A4\u56DE\u305D\u306E\u3082\u306E\u3092\u8AD6\u3058\u308B', '\u672C\u7BC0\u306F\u64A4\u56DE\u305D\u306E\u3082\u306E\u3092\u8AD6\u3058\u308B'],
  ];
  for (const [words, reason] of cases) {
    const s = session();
    const { root, ackFile } = retractedSection();
    const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
    assert.match(action.ask.question, /type "keep because" and your reason\./);
    assert.match(action.ask.options[0]!.description, /Only an answer that begins "keep because" keeps it\./);
    chooseInDialog(action.ask, words, s.dialog(root));
    const r = s.cli(root, ['gate', 'answer', action.ref]);
    assert.equal(r.status, 0, `${words}: ${r.stdout}${r.stderr}`);
    assert.deepEqual(reasonsKept(ackFile), [reason]);
    // The gate's line says only that the reason is taken and being checked: `ack` may still refuse it.
    assert.match(r.stderr, /^pensmith gate: took your reason for ack-1-\S+ from the dialog; checking it\.$/m);
    assert.equal(r.stderr.includes(reason), false, r.stderr);
  }
});

test('an answered question whose reason cannot be recorded stops the loop, and is finished once the file is fixed', () => {
  const s = session();
  const { root, ackFile } = retractedSection();
  const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
  chooseInDialog(action.ask, TYPED, s.dialog(root));
  writeFileSync(ackFile, '{ not json');
  const r = s.cli(root, ['gate', 'answer', action.ref]);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /your reason is kept/i);
  for (const args of [[], ['--ack', '1', 'wakefield1998']]) {
    const stop = s.next(root, args);
    assert.equal(stop.type, 'stop', JSON.stringify(stop));
    assert.match(stop.type === 'stop' ? stop.message : '', /ACKNOWLEDGEMENTS\.json/);
  }
  rmSync(ackFile);
  const run = s.next(root);
  assert.deepEqual(run.type === 'run' ? [run.verb, run.args] : run.type, ['gate', ['answer', action.ref]]);
  assert.equal(s.cli(root, ['gate', 'answer', action.ref]).status, 0);
  assert.deepEqual(reasonsKept(ackFile), [REASON]);
});

test('a link or a folder where a reason or its approval is recorded stops the loop by name, and is finished once it is gone', () => {
  const blockers: Array<{ name: RegExp; put: (root: string, ackFile: string) => string }> = [
    { name: /ACKNOWLEDGEMENTS\.json/, put: (root, ackFile) => { symlinkSync(join(root, 'nowhere.json'), ackFile); return ackFile; } },
    { name: /APPROVALS\.log/, put: (root) => { const log = join(root, '.paper', 'APPROVALS.log'); mkdirSync(log); return log; } },
  ];
  for (const { name, put } of blockers) {
    const s = session();
    const { root, ackFile } = retractedSection();
    const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
    chooseInDialog(action.ask, TYPED, s.dialog(root));
    const blocker = put(root, ackFile);
    assert.notEqual(s.cli(root, ['gate', 'answer', action.ref]).status, 0);
    for (const args of [[], ['--ack', '1', 'wakefield1998']]) {
      const stop = s.next(root, args);
      assert.equal(stop.type, 'stop', JSON.stringify(stop));
      assert.match(stop.type === 'stop' ? stop.message : '', name);
    }
    rmSync(blocker, { recursive: true });
    const run = s.next(root);
    assert.deepEqual(run.type === 'run' ? [run.verb, run.args] : run.type, ['gate', ['answer', action.ref]]);
    assert.equal(s.cli(root, ['gate', 'answer', action.ref]).status, 0);
    assert.deepEqual(reasonsKept(ackFile), [REASON]);
  }
});

test('the file that cannot take a reason is named before the user is asked to type one', () => {
  const s = session();
  const { root, ackFile } = retractedSection();
  writeFileSync(ackFile, '{ not json');
  const stop = s.next(root, ['--ack', '1', 'wakefield1998']);
  assert.equal(stop.type, 'stop', JSON.stringify(stop));
});

test('an answer for a section whose folder the outline has since renamed is not passed on again', () => {
  const s = session();
  const { root, ackFile } = retractedSection();
  writeApprovedOutline(join(root, '.paper'), `${OUTLINE_HEAD}| 1 | intro | Intro | | 300 | |\n`);
  const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
  chooseInDialog(action.ask, TYPED, s.dialog(root));
  forgeAnswer(root, 'ack-1.json', ['reason', REASON], 'hook');
  writeApprovedOutline(join(root, '.paper'), `${OUTLINE_HEAD}| 1 | opening | Opening | | 300 | |\n`);
  const next = s.next(root);
  assert.notEqual(next.type === 'run' ? next.verb : next.type, 'gate', JSON.stringify(next));
  const r = s.cli(root, ['gate', 'answer', action.ref]);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stderr, /--slug/);
  assert.equal(existsSync(ackFile), false);
  assert.deepEqual(gatesKept(root), []);
});

test('the verdict on a retracted source says where it can be kept from inside Claude Code too', () => {
  const { root } = retractedSection();
  const verdicts = read(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'));
  assert.match(verdicts, /in a terminal[^\n]*inside Claude Code/);
});

// ---- sending the text to GPTZero ----

test('done --score inside Claude Code sends nothing and keeps no consent', async () => {
  const s = session(null);
  const root = await readyToExport();
  const refused = s.cli(root, ['done', '--score'], WITH_KEY);
  assert.equal(refused.status, 2, `${refused.stdout}${refused.stderr}`);
  assert.match(refused.stderr, /consent/i);
  // With a --yolo the user typed, --score is refused all the same.
  s.hooks.keep({ yolo: true });
  const flagged = s.cli(root, ['done', '--yolo', '--score'], WITH_KEY);
  assert.equal(flagged.status, 2, `${flagged.stdout}${flagged.stderr}`);
  assert.match(flagged.stderr, /consent/i);
  assert.equal(consented(root), null);
  assert.equal(sentToDetector(root), 0);
  assert.deepEqual(exportedFiles(root), []);
});

test('a terminal the session makes for itself does not answer the consent question', async () => {
  const s = session();
  const root = await readyToExport();
  // NODE_OPTIONS is split at spaces, so the module that fakes the terminal is a file.
  const terminal = join(mkdtempSync(join(tmpdir(), 'pensmith-terminal-')), 'terminal.mjs');
  writeFileSync(terminal, decodeURIComponent(FAKE_TERMINAL_ALL.slice('data:text/javascript,'.length)));
  const r = s.cli(root, ['done', '--format', 'md'], { ...WITH_KEY, NODE_OPTIONS: `--import=${pathToFileURL(terminal).href}`, PENSMITH_PROMPT_MODE: 'numbered' });
  assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
  assert.doesNotMatch(r.stderr, /Send paper text to GPTZero/);
  assert.equal(consented(root), null);
  assert.equal(sentToDetector(root), 0);
});

test('the consent question comes before the export question, and "Do not send" is kept', async () => {
  const s = session();
  const root = await readyToExport();
  const run = s.next(root, [], WITH_KEY);
  assert.deepEqual(run.type === 'run' ? [run.verb, run.args] : run.type, ['done', []]);
  const stopped = s.cli(root, ['done'], WITH_KEY);
  assert.equal(stopped.status, 3, `${stopped.stdout}${stopped.stderr}`);
  assert.deepEqual(gatesKept(root), ['gptzero-consent.json']);

  const consent = asGate(s.next(root, [], WITH_KEY));
  assert.deepEqual([consent.id, consent.capture, consent.yolo], ['gptzero-consent', 'hook', 'never']);
  assert.deepEqual(consent.ask.options.map((o) => o.label), ['Do not send', 'Send']);
  const shown = consent.ask.options[0]!.description;
  assert.match(shown, /GPTZero/);
  assert.match(shown, /not a promise about detection/);

  // Typed words, and an option on the command line, approve nothing.
  chooseInDialog(consent.ask, 'Send', s.dialog(root));
  const other = s.cli(root, ['gate', 'answer', consent.ref, 'Do not send'], WITH_KEY);
  assert.equal(other.status, 2, `${other.stdout}${other.stderr}`);
  chooseInDialog(consent.ask, 'yes, send it', s.dialog(root));
  const typed = s.cli(root, ['gate', 'answer', consent.ref], WITH_KEY);
  assert.equal(typed.status, 2, `${typed.stdout}${typed.stderr}`);
  assert.equal(consented(root), null);

  chooseInDialog(consent.ask, 'Do not send', s.dialog(root));
  const kept = s.cli(root, ['gate', 'answer', consent.ref], WITH_KEY);
  assert.equal(kept.status, 3, `the export question follows: ${kept.stdout}${kept.stderr}`);
  assert.equal(consented(root), false);
  assert.deepEqual(gatesKept(root), ['export.json']);
  assert.equal(sentToDetector(root), 0);
  assert.deepEqual(approvalLines(root), [], 'a refusal is no approval');
});

test('"Send" chosen in the dialog is kept, and the text goes to GPTZero once', async () => {
  const s = session();
  const root = await readyToExport();
  assert.equal(s.cli(root, ['done'], WITH_KEY).status, 3);
  const consent = asGate(s.next(root, [], WITH_KEY));
  chooseInDialog(consent.ask, 'Send', s.dialog(root));
  const r = s.cli(root, ['gate', 'answer', consent.ref], WITH_KEY);
  assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
  assert.equal(consented(root), true);
  assert.equal(sentToDetector(root), 1);
  assert.deepEqual(approvalLines(root).map((l) => [l['gate'], l['options'], l['captured_by']]), [['gptzero-consent', ['send'], 'hook']]);
});

test('--yolo does not consent, and with no record of the session the consent is a terminal\'s', async () => {
  const s = session(null);
  const root = await readyToExport();
  // With no record that the user typed it, the flag is refused; without it, the question is a terminal's.
  const flagged = s.cli(root, ['done', '--yolo'], WITH_KEY);
  assert.equal(flagged.status, 2, `${flagged.stdout}${flagged.stderr}`);
  assert.match(flagged.stderr, /could not confirm that you typed --yolo/);
  const r = s.cli(root, ['done'], WITH_KEY);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.match(r.stderr, /terminal that Claude Code did not start/);
  const action = s.next(root, [], WITH_KEY);
  assert.deepEqual(action.type === 'stop' ? action.reason : action.type, 'needs_terminal');
  assert.equal(consented(root), null);
  assert.equal(sentToDetector(root), 0);
  assert.deepEqual(exportedFiles(root), []);

  // A --yolo the user typed changes nothing either: the consent is theirs to give in the dialog.
  const held = session();
  held.hooks.keep({ dialog_capture: true, yolo: true });
  const other = await readyToExport();
  assert.equal(held.cli(other, ['done', '--yolo'], WITH_KEY).status, 3);
  assert.equal(asGate(held.next(other, [], WITH_KEY)).yolo, 'never');
  assert.equal(consented(other), null);
});

test('a terminal that lacks consent says what is missing and names no command, and done --score there gives it', async () => {
  const root = await readyToExport();
  const skipped = runCli(['done', '--yolo', '--format', 'md'], root, WITH_KEY);
  assert.equal(skipped.status, 0, skipped.stdout + skipped.stderr);
  const said = skipped.stdout + skipped.stderr + read(join(root, '.paper', 'VERIFICATION.md'));
  assert.match(said, /consent/i);
  assert.doesNotMatch(said, /--score/);

  const other = await readyToExport();
  const given = runCli(['done', '--yolo', '--score', '--format', 'md'], other, WITH_KEY);
  assert.equal(given.status, 0, given.stdout + given.stderr);
  assert.equal(consented(other), true);
  assert.equal(sentToDetector(other), 1);
});

// ---- what a dry run says ----

test('a dry run inside Claude Code says that --score and --reason are refused there, and where consent is asked', async () => {
  const s = session(null);
  const root = await readyToExport();
  for (const args of [['done', '--score', '--dry-run'], ['ack', '1', 'wakefield1998', '--reason', 'x', '--dry-run']]) {
    const r = s.cli(root, args, WITH_KEY);
    assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /would be refused with exit 2/, r.stdout);
  }
  const plain = s.cli(root, ['done', '--dry-run'], WITH_KEY);
  assert.equal(plain.status, 0, `${plain.stdout}${plain.stderr}`);
  assert.match(plain.stdout, /whether to send the paper text to GPTZero \(asked once per paper, in a terminal/, plain.stdout);
  const held = session().cli(root, ['done', '--dry-run'], WITH_KEY);
  assert.match(held.stdout, /whether to send the paper text to GPTZero \(asked once per paper, in the question dialog\)/, held.stdout);
  assert.equal(consented(root), null);
});

// ---- what is kept from an earlier run ----

/** An export question kept while no GPTZero key was set, with the key set afterwards and Export chosen. */
async function exportChosenBeforeTheKey(): Promise<{ s: Session; root: string }> {
  const s = session();
  const root = await readyToExport();
  const stopped = s.cli(root, ['done', '--format', 'md']);
  assert.equal(stopped.status, 3, `${stopped.stdout}${stopped.stderr}`);
  const exportAsked = asGate(s.next(root, [], WITH_KEY));
  assert.equal(exportAsked.id, 'export');
  chooseInDialog(exportAsked.ask, 'Export', s.dialog(root));
  const waits = s.cli(root, ['gate', 'answer', exportAsked.ref], WITH_KEY);
  assert.equal(waits.status, 3, `${waits.stdout}${waits.stderr}`);
  assert.deepEqual(gatesKept(root), ['export.json', 'gptzero-consent.json']);
  return { s, root };
}

test('a consent question that appears after the export was answered is the next one asked, and "Do not send" finishes the export', async () => {
  const { s, root } = await exportChosenBeforeTheKey();
  assert.match(s.cli(root, ['status'], WITH_KEY).stdout, /GPTZero/);
  const consent = asGate(s.next(root, [], WITH_KEY));
  assert.equal(consent.id, 'gptzero-consent');
  chooseInDialog(consent.ask, 'Do not send', s.dialog(root));
  const r = s.cli(root, ['gate', 'answer', consent.ref], WITH_KEY);
  assert.equal(r.status, 0, `${r.stdout}${r.stderr}`);
  assert.ok(exportedFiles(root).length > 0);
  assert.equal(sentToDetector(root), 0);
  assert.deepEqual(gatesKept(root), []);
});

test('"Send" chosen after the export was answered gets the score, and the export is asked about again', async () => {
  const { s, root } = await exportChosenBeforeTheKey();
  const consent = asGate(s.next(root, [], WITH_KEY));
  chooseInDialog(consent.ask, 'Send', s.dialog(root));
  const r = s.cli(root, ['gate', 'answer', consent.ref], WITH_KEY);
  assert.equal(r.status, 3, `the audit ran again: ${r.stdout}${r.stderr}`);
  assert.equal(sentToDetector(root), 1);
  const again = asGate(s.next(root, [], WITH_KEY));
  chooseInDialog(again.ask, 'Export', s.dialog(root));
  const done = s.cli(root, ['gate', 'answer', again.ref], WITH_KEY);
  assert.equal(done.status, 0, `${done.stdout}${done.stderr}`);
  assert.equal(sentToDetector(root), 1);
});

test('a consent question left waiting is gone once the paper is exported in a terminal', async () => {
  const s = session();
  const root = await readyToExport();
  assert.equal(s.cli(root, ['done'], WITH_KEY).status, 3);
  assert.deepEqual(gatesKept(root), ['gptzero-consent.json']);
  const r = runCli(['done', '--yolo', '--format', 'md'], root, WITH_KEY);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(gatesKept(root), []);
  assert.notEqual(s.next(root, [], WITH_KEY).type, 'gate');
});

/** Write an answer into the decision kept in `file`, by default one no dialog gave. */
function forgeAnswer(root: string, file: string, options: string[], capturedBy = 'command_line'): void {
  const path = join(root, '.paper', 'gates', file);
  const record = JSON.parse(read(path)) as Record<string, unknown>;
  writeFileSync(path, JSON.stringify({ ...record, answer: { options, answered_at: new Date().toISOString(), captured_by: capturedBy } }));
}

test('a kept consent answer no dialog gave is not taken, and the question is put again', async () => {
  const s = session();
  const root = await readyToExport();
  assert.equal(s.cli(root, ['done'], WITH_KEY).status, 3);
  forgeAnswer(root, 'gptzero-consent.json', ['send']);
  const run = s.next(root, [], WITH_KEY);
  assert.equal(run.type, 'run', JSON.stringify(run));
  const r = s.cli(root, ['gate', 'answer', (run as { args: string[] }).args[1]!], WITH_KEY);
  assert.equal(r.status, 3, `${r.stdout}${r.stderr}`);
  assert.equal(consented(root), null);
  assert.equal(sentToDetector(root), 0);
  assert.equal(asGate(s.next(root, [], WITH_KEY)).id, 'gptzero-consent');
});

test('a kept reason no dialog gave is not taken, and is dropped', () => {
  const s = session();
  const { root, ackFile } = retractedSection();
  const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
  forgeAnswer(root, 'ack-1.json', ['reason', REASON]);
  const r = s.cli(root, ['gate', 'answer', action.ref]);
  assert.equal(r.status, 2, `${r.stdout}${r.stderr}`);
  assert.equal(existsSync(ackFile), false);
  assert.deepEqual(gatesKept(root), []);
  assert.notEqual(s.next(root).type, 'run', 'the refused answer is not passed on again');
});

test('a reason nobody can see, or one that reorders what is shown, is not kept', () => {
  for (const typed of ['\u200b', '\u2060\u00ad', 'a\u200eb\u202egnp.exe']) {
    const s = session();
    const { root, ackFile } = retractedSection();
    const action = asAck(s.next(root, ['--ack', '1', 'wakefield1998']));
    chooseInDialog(action.ask, typed, s.dialog(root));
    const r = s.cli(root, ['gate', 'answer', action.ref]);
    assert.equal(r.status, 2, `${JSON.stringify(typed)}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /4,000 characters/);
    assert.equal(existsSync(ackFile), false, JSON.stringify(typed));
    const terminal = runCli(['ack', '1', 'wakefield1998', '--reason', typed], root);
    assert.equal(terminal.status, 2, `${JSON.stringify(typed)}: ${terminal.stdout}${terminal.stderr}`);
    assert.equal(existsSync(ackFile), false, JSON.stringify(typed));
  }
  // A joiner is part of how some languages are written.
  const { root, ackFile } = retractedSection();
  const r = runCli(['ack', '1', 'wakefield1998', '--reason', 'می\u200cشود: about the retraction'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(reasonsKept(ackFile).length, 1);
});

test('the text shown with the retraction question carries the registry\'s notice and no command', () => {
  const s = session();
  const { root } = retractedSection();
  const shown = read(asAck(s.next(root, ['--ack', '1', 'wakefield1998'])).show[0]!);
  assert.match(shown, /retract/i);
  assert.doesNotMatch(shown, /pensmith|--reason|cite another source/);
});

test('--ack typed in a terminal says to give the reason there, and speaks of no session', () => {
  const { root } = retractedSection();
  const r = runCli(['next', '--json', '--ack', '1', 'wakefield1998'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const action = EnvelopeSchema.parse(JSON.parse(r.stdout)).action;
  assert.equal(action.type, 'stop');
  const said = action.type === 'stop' ? action.message : '';
  assert.match(said, /--reason/);
  assert.doesNotMatch(said, /session|Claude Code/);
});

test('a consent question is not handed out once there is no key to send with', async () => {
  const s = session();
  const root = await readyToExport();
  assert.equal(s.cli(root, ['done'], WITH_KEY).status, 3);
  const next = s.next(root);
  assert.deepEqual(next.type === 'run' ? [next.verb, next.args] : next.type, ['done', []]);
  assert.doesNotMatch(s.cli(root, ['status']).stdout, /GPTZero/);
});
