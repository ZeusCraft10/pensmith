// tests/export-confirm-warnings.test.ts — the export question names what passed
// without being checked, as well as the advisory issues.
//
// A quotation whose source has no readable text cannot be checked, and a
// section that has one is compiled with a warning, not blocked. `done` wrote
// that warning, and the notice that Pandoc is missing, only to stderr; the
// question put to the user listed the advisory checks alone, and said "No
// advisory issues were found" for a paper whose invented quotation nothing
// had checked. The warnings are now part of the question: its JSON line, its
// summary, the terminal's prompt and the action stream's gate.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GateRecordSchema } from '../bin/lib/gates.js';
import { compiledPaper, keptGateFile, pathWithoutPandoc, pendingDecision, runCli, type CliRun } from './lib/export-fixture.js';
import { isolatedCliEnv } from './lib/cli-env.js';
import { OWN_WORDS, pandocNotices, QUOTE_BIB, quotePaper, sessionWithHooks, UNCHECKED_QUOTE_WARNING } from './lib/quote-paper.js';

const NO_ADVISORY_ISSUES = /No advisory issues were found/;
const PENSMITH_TS = fileURLToPath(new URL('../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');
// A terminal on stdin and stderr, with the answer piped into stdin: done then asks as it does a person.
const FAKE_TERMINAL = 'data:text/javascript,process.stdin.isTTY=true;process.stderr.isTTY=true;';

const DONE = ['done', '--format', 'md', '--no-score'];

/** What the export question prints when there is no terminal to ask in. */
interface Question {
  summary: string;
  warnings?: unknown;
  issues: Record<string, unknown>;
  ref: string;
}

function question(run: CliRun): Question {
  assert.equal(run.status, 3, `${run.stdout}\n${run.stderr}`);
  return pendingDecision(run.stdout) as unknown as Question;
}

function assertNamesTheQuotation(q: Question, label: string): void {
  assert.ok(Array.isArray(q.warnings), `${label}: warnings is a list: ${JSON.stringify(q.warnings)}`);
  const warnings = q.warnings as unknown[];
  assert.equal(warnings.filter((w) => typeof w === 'string' && UNCHECKED_QUOTE_WARNING.test(w)).length, 1, `${label}: ${JSON.stringify(warnings)}`);
  assert.equal(q.issues['quotations_not_checked'], 1, label);
  assert.doesNotMatch(q.summary, NO_ADVISORY_ISSUES, label);
  assert.match(q.summary, /1 quotation[^.]*could not be checked/, label);
}

/**
 * Rewrites the kept export question as an older build kept it: no warnings and
 * no count of quotations not checked in what it shows, and, when `summary` is
 * given, that summary in place of this build's.
 */
function keepAsAnOlderBuildDid(root: string, summary?: string): void {
  const file = keptGateFile(root);
  const kept = GateRecordSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  const extra: Record<string, unknown> = { ...kept.shown!.extra };
  const issues: Record<string, unknown> = { ...(extra['issues'] as Record<string, unknown>) };
  delete issues['quotations_not_checked'];
  delete extra['warnings'];
  extra['issues'] = issues;
  const older = { ...kept, ...(summary === undefined ? {} : { summary }), shown: { ...kept.shown!, extra } };
  writeFileSync(file, `${JSON.stringify(GateRecordSchema.parse(older), null, 2)}\n`);
}

/** The lines of the paper's APPROVALS.log. */
function approvalLines(root: string): Array<Record<string, unknown>> {
  const file = join(root, '.paper', 'APPROVALS.log');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as Record<string, unknown>);
}

/** `done` with a terminal to ask in, `answer` piped in for the prompt. */
function doneAtTerminal(root: string, answer: string): SpawnSyncReturns<string> {
  const env = isolatedCliEnv({
    ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: undefined, GPTZERO_API_KEY: undefined,
    PENSMITH_NO_LLM: '1', PENSMITH_OFFLINE: undefined, PENSMITH_TEST_CASSETTES: '1', PENSMITH_PROMPT_MODE: 'numbered',
  });
  return spawnSync(process.execPath, ['--import', FAKE_TERMINAL, '--import', TSX_LOADER, PENSMITH_TS, ...DONE], {
    cwd: root, env, encoding: 'utf8', input: answer, stdio: ['pipe', 'pipe', 'pipe'], timeout: 120_000,
  });
}

test('the export question names a quotation no source text could check, in a terminal and inside Claude Code, and the export is still allowed', async () => {
  for (const [label, env] of [['a pipe', {}], ['Claude Code, with its hooks running', sessionWithHooks()]] as const) {
    const root = await quotePaper();
    assertNamesTheQuotation(question(runCli(DONE, root, env)), label);
  }

  // Not a block: an unverifiable section is exported after a yes, as it always was.
  const root = await quotePaper();
  const asked = question(runCli(DONE, root));
  const answered = runCli(['gate', 'answer', asked.ref, 'export'], root);
  assert.equal(answered.status, 0, `${answered.stdout}\n${answered.stderr}`);
  const exported = readFileSync(join(root, '.paper', 'export', 'DRAFT.md'), 'utf8');
  assert.match(exported, /barrages are entirely unrelated to estuaries/);
});

test('inside Claude Code with no hooks the question is kept for a terminal, which names the quotation at its prompt', async () => {
  const root = await quotePaper();
  const r = runCli(DONE, root, { CLAUDECODE: '1' });
  // No answer given in this session is taken, so no decision line is printed and nothing is exported.
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.doesNotMatch(r.stdout, /"pending"/);
  assert.match(r.stderr, UNCHECKED_QUOTE_WARNING);
  // What the terminal will ask is kept with the warning in it.
  const kept = GateRecordSchema.parse(JSON.parse(readFileSync(keptGateFile(root), 'utf8')));
  assert.match(kept.summary, /1 quotation[^.]*could not be checked/);
  assert.doesNotMatch(kept.summary, NO_ADVISORY_ISSUES);
});

test('without Pandoc the export question says the full check did not run', async () => {
  const root = await quotePaper();
  const q = question(runCli(DONE, root, { PATH: pathWithoutPandoc() }));
  const notice = /Pandoc is not installed/;
  const warnings = q.warnings as string[];
  assert.ok(Array.isArray(warnings) && warnings.some((w) => notice.test(w)), JSON.stringify(warnings));
  assert.ok(warnings.some((w) => UNCHECKED_QUOTE_WARNING.test(w)), JSON.stringify(warnings));
  assert.doesNotMatch(q.summary, NO_ADVISORY_ISSUES);
});

test('a paper with nothing to warn of is asked the plain question, with no warnings', async () => {
  const root = await compiledPaper({
    bib: QUOTE_BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'Barrages change estuaries [@alpha2019].\n', sources: ['alpha2019'] }],
  });
  const q = question(runCli(DONE, root));
  // Without Pandoc the full check did not run, and the question says so; nothing else is warned of.
  assert.deepEqual(q.warnings ?? [], pandocNotices());
  assert.equal(q.issues['quotations_not_checked'] ?? 0, 0);
  assert.doesNotMatch(q.summary, /quotation/);
  if (pandocNotices().length === 0) assert.doesNotMatch(q.summary, /warning/);
  else assert.match(q.summary, /Read the warnings before you answer\./);
});

test('a kept export question from an older build is asked again with the warnings of this run, and nothing is searched again', async () => {
  const root = await quotePaper(OWN_WORDS);
  const first = question(runCli(DONE, root));
  assertNamesTheQuotation(first, 'first run');
  const searches = (): number => {
    const log = readFileSync(join(root, '.paper', 'EGRESS.log'), 'utf8');
    return log.split('\n').filter((l) => /"purpose":\s*"search"/.test(l)).length;
  };
  const before = searches();
  assert.ok(before > 0, 'the audit searched for a phrase, so a second search would show');

  // The question as an older build kept it: a clean summary and no warnings.
  const file = keptGateFile(root);
  keepAsAnOlderBuildDid(root, 'Export .paper/DRAFT.md as md? No advisory issues were found.');

  const again = question(runCli(DONE, root));
  assertNamesTheQuotation(again, 'second run');
  assert.notEqual(again.ref, first.ref, 'a new question, with a new ref');
  assert.equal(searches(), before, 'the kept audit is reused: nothing is searched again');
  // The question kept is the one just printed.
  const now = GateRecordSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
  assert.equal(now.ref, again.ref);
  assert.equal(now.summary, again.summary);
});

test('a kept question that already names this run\'s warnings is kept as it is', async () => {
  const root = await quotePaper();
  const first = question(runCli(DONE, root));
  const again = question(runCli(DONE, root));
  assert.equal(again.ref, first.ref);
});

test('a kept question from an older build that has nothing to warn of is kept as it is: a field it did not keep is not a difference', async () => {
  const root = await compiledPaper({
    bib: QUOTE_BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'Barrages change estuaries [@alpha2019].\n', sources: ['alpha2019'] }],
  });
  const first = question(runCli(DONE, root));
  keepAsAnOlderBuildDid(root);
  const again = question(runCli(DONE, root));
  if (pandocNotices().length === 0) {
    assert.equal(again.ref, first.ref);
  } else {
    // Without Pandoc this run names a warning that an older build's question never did, so it is not the same question.
    assert.notEqual(again.ref, first.ref);
    assert.deepEqual(again.warnings, pandocNotices());
  }
});

test('at a terminal the warnings are on the screen before the question is asked', async () => {
  const root = await quotePaper();
  const r = doneAtTerminal(root, 'n\n');
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /Export the paper\?/, 'the question was asked');
  assert.match(r.stdout, /passed, but not checked or with a warning:\n {2}- section 1 \(intro\) has 1 quotation that could not be checked against the source text\n/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'a no exports nothing');
});

test('an export answered under a question that left a warning out is not taken: it is asked again, and the approval is recorded for the question that names the warning', async () => {
  const root = await quotePaper();
  const first = question(runCli(DONE, root));
  // The usual way this happens after an upgrade: the question was kept by an older build, and the user answers it through `gate answer`.
  keepAsAnOlderBuildDid(root, 'Export .paper/DRAFT.md as md? No advisory issues were found.');

  const answered = runCli(['gate', 'answer', first.ref, 'export'], root);
  assert.equal(answered.status, 3, `${answered.stdout}\n${answered.stderr}`);
  const again = pendingDecision(answered.stdout) as unknown as Question;
  assertNamesTheQuotation(again, 'asked again');
  assert.notEqual(again.ref, first.ref, 'a new question, with a new ref');
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing was exported under the question that left the warning out');
  assert.deepEqual(approvalLines(root), [], 'no approval is on record');
  // Said once, in fixed words: the answer was not lost without a word.
  assert.equal(
    answered.stderr.split('\n').filter((l) => l.includes('the export question changed since it was answered')).join('\n'),
    'pensmith done: the export question changed since it was answered, so that answer was not taken and the question is asked again.',
  );

  const confirmed = runCli(['gate', 'answer', again.ref, 'export'], root);
  assert.equal(confirmed.status, 0, `${confirmed.stdout}\n${confirmed.stderr}`);
  assert.match(readFileSync(join(root, '.paper', 'export', 'DRAFT.md'), 'utf8'), /barrages are entirely unrelated to estuaries/);
  assert.deepEqual(approvalLines(root).map((l) => [l['gate'], l['ref'], l['captured_by']]), [['export', again.ref, 'command_line']]);
});

test('a cancel answered under a question that left a warning out is still taken', async () => {
  const root = await quotePaper();
  const first = question(runCli(DONE, root));
  keepAsAnOlderBuildDid(root, 'Export .paper/DRAFT.md as md? No advisory issues were found.');
  const answered = runCli(['gate', 'answer', first.ref, 'cancel'], root);
  assert.equal(answered.status, 2, `${answered.stdout}\n${answered.stderr}`);
  assert.ok(!existsSync(join(root, '.paper', 'export')));
  assert.deepEqual(approvalLines(root), []);
});

test('at a terminal a question an older build kept is asked at the prompt with the warnings, and a yes there is recorded as the terminal\'s', async () => {
  const root = await quotePaper();
  question(runCli(DONE, root));
  keepAsAnOlderBuildDid(root, 'Export .paper/DRAFT.md as md? No advisory issues were found.');

  const r = doneAtTerminal(root, 'y\n');
  assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /Export the paper\?/, 'the question was asked');
  assert.match(r.stdout, /passed, but not checked or with a warning:\n {2}- section 1 \(intro\) has 1 quotation that could not be checked against the source text\n/);
  assert.match(readFileSync(join(root, '.paper', 'export', 'DRAFT.md'), 'utf8'), /barrages are entirely unrelated to estuaries/);
  // The user answered at the prompt, not the question kept earlier: no ref, and `terminal`.
  assert.deepEqual(approvalLines(root).map((l) => [l['gate'], l['ref'], l['captured_by']]), [['export', null, 'terminal']]);
});
