// tests/yolo-inside-claude-code.test.ts — an approval skips only with a `--yolo`
// the user typed.
//
// Inside Claude Code the session holds the command line and can type any
// arguments (the skill's rules approve `done` with none, but the user's own
// prompt can still allow `done --yolo`), so a `--yolo` it adds is not the
// user's word. `done --yolo` there keeps the export
// confirmation for a terminal: it exits 2, exports nothing and writes no
// approval; `sketch --yolo` keeps the question whether to start the paper. In a
// terminal the flag still skips the question, and the export's approval is
// recorded as given by `--yolo`. The real CLI is run in both places.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { approvalTuples } from './lib/approvals-log.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';
import { compiledPaper, nothingExported, pendingDecision, runCli } from './lib/export-fixture.js';

const BIB = [
  '@book{alpha2019,',
  '  author = {Alpha, Al},',
  '  title = {Barrage Effects on Estuaries},',
  '  publisher = {Coastal Press},',
  '  year = {2019},',
  '  isbn = {978-0-306-40615-7}',
  '}',
  '',
].join('\n');

/** A compiled, verified paper that cites one work, ready for `done`. */
function paper(): Promise<string> {
  return compiledPaper({
    bib: BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: 'A book on barrages [@alpha2019].\n', sources: ['alpha2019'] }],
  });
}

test('done --yolo inside Claude Code keeps the confirmation for a terminal: exit 2, nothing exported, no approval recorded', async () => {
  const root = await paper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root, INSIDE_CLAUDE_CODE);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, out);
  assert.match(out, /exporting needs your confirmation and there is no terminal to ask in/);
  assert.doesNotMatch(out, /pensmith done: exported/);
  nothingExported(root);
  assert.equal(existsSync(join(root, '.paper', 'APPROVALS.log')), false, 'no approval is written for a flag Claude typed');
});

test('done --yolo inside Claude Code settles nothing even when the confirmation was kept by an earlier run', async () => {
  const root = await paper();
  const first = runCli(['done', '--raw', '--format', 'md'], root, INSIDE_CLAUDE_CODE);
  assert.equal(first.status, 2, first.stdout + first.stderr);
  const again = runCli(['done', '--yolo', '--raw', '--format', 'md'], root, INSIDE_CLAUDE_CODE);
  assert.equal(again.status, 2, again.stdout + again.stderr);
  nothingExported(root);
  assert.equal(existsSync(join(root, '.paper', 'APPROVALS.log')), false);
  // The paper is not finished: the router still wants the export.
  const next = runCli(['next', '--json'], root, INSIDE_CLAUDE_CODE);
  assert.equal(next.status, 0, next.stdout + next.stderr);
  const action = (JSON.parse(next.stdout.trim().split('\n').pop()!) as { action: { type: string; reason?: string } }).action;
  assert.deepEqual([action.type, action.reason], ['stop', 'needs_terminal']);
});

test('done --yolo in a terminal still skips the confirmation, and the approval is recorded as given by --yolo', async () => {
  const root = await paper();
  const r = runCli(['done', '--yolo', '--raw', '--format', 'md'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.ok(existsSync(join(root, '.paper', 'export', 'DRAFT.md')), 'the paper is exported');
  assert.deepEqual(approvalTuples(root), [['export', ['export'], 'yolo']]);
  assert.match(readFileSync(join(root, '.paper', 'APPROVALS.log'), 'utf8'), /"captured_by":"yolo"/);
});

test('sketch --yolo inside Claude Code asks whether to start the paper as a decision (exit 3) and starts nothing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-sketch-yolo-'));
  const r = runCli(['sketch', '--thesis', 'Tidal barrages reshape estuaries', '--yolo'], dir, INSIDE_CLAUDE_CODE);
  assert.equal(r.status, 3, r.stdout + r.stderr);
  assert.equal(pendingDecision(r.stdout)['pending'], 'sketch-confirm');
  assert.deepEqual(readdirSync(dir), [], 'nothing is created before the user confirms');
});
