// tests/export-confirm-unjudged.test.ts — a claim-support check that judged
// nothing is reported as not done, never as clean.
//
// Pass 2 judges whether each cited source supports its claim. With no model
// (no key, PENSMITH_NO_LLM, a transport error or the cost cap) every row is
// UNCLEAR. The export confirmation counted only UNSUPPORTED rows, so it said
// "No advisory issues were found" for a paper whose claims nobody had
// judged, while the plagiarism half of the same line said "incomplete".

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runCli } from './lib/export-fixture.js';
import { VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';
import { collectGateIssues } from '../bin/cli/done.js';

test('export confirmation: claims Pass 2 could not judge are reported as not checked, never as no issues', () => {
  // The real verify with no model: every Pass 2 row is UNCLEAR.
  const v = verifySection('Every point set holds a visible island [@islands].\n', VISIBLE_ISLANDS_BIB('islands'));
  assert.equal(v.status, 0, v.out);
  assert.match(v.record.advisory_markdown, /\*\*UNCLEAR\*\*/);
  const c = runCli(['compile', '--yolo'], v.root);
  assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);

  const d = runCli(['done', '--format', 'md'], v.root);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  const line = d.stdout.split('\n').filter((l) => l.includes('{"pending":')).pop()!;
  const pending = JSON.parse(line.slice(line.indexOf('{"pending":'))) as { summary: string; issues?: Record<string, unknown> } & Record<string, unknown>;
  assert.doesNotMatch(pending.summary, /No advisory issues were found/);
  assert.match(pending.summary, /1 claim\(s\) Pass 2 could not judge/);
  assert.match(d.stdout, /"claims_not_judged":1/);
});

test('export confirmation: an UNCLEAR row counts as a claim not judged, and makes the summary print', () => {
  const unclear = { citekey: 'a', claimSentence: 's', verdict: 'UNCLEAR' as const, rationale: 'no model', evidence: '' };
  const issues = collectGateIssues({ pass2Results: [unclear], pass4Results: [], plagiarismResults: [] });
  assert.equal(issues.claimsUnjudged, 1);
  assert.deepEqual(issues.unsupported, []);
  assert.equal(issues.hasIssues, true);
});
