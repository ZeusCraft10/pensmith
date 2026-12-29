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
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptedCli, type Cli } from './lib/cli-env.js';
import { compiledPaper, copyOfBuiltOnce, pendingDecision, runCli } from './lib/export-fixture.js';
import { runAtTerminal } from './lib/fake-terminal.js';
import { QUOTE_BIB } from './lib/quote-paper.js';
import { VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';
import { collectGateIssues } from '../bin/cli/done.js';
import { sectionDraft, sectionVerificationRecord } from '../bin/lib/paths.js';

test('export confirmation: claims Pass 2 could not judge are reported as not checked, never as no issues', () => {
  // The real verify with no model: every Pass 2 row is UNCLEAR.
  const v = verifySection('Every point set holds a visible island [@islands].\n', VISIBLE_ISLANDS_BIB('islands'));
  assert.equal(v.status, 0, v.out);
  assert.match(v.record.advisory_markdown, /\*\*UNCLEAR\*\*/);
  const c = runCli(['compile', '--yolo'], v.root);
  assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);

  const d = runCli(['done', '--format', 'md'], v.root);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  const pending = pendingDecision(d.stdout) as { summary: string } & Record<string, unknown>;
  assert.doesNotMatch(pending.summary, /The checks found nothing to review/);
  assert.match(pending.summary, /1 claim was not checked against its source/);
  assert.match(d.stdout, /"claims_not_judged":1/);
});

test('export confirmation: an UNCLEAR row counts as a claim not judged, and makes the summary print', () => {
  const unclear = { citekey: 'a', claimSentence: 's', verdict: 'UNCLEAR' as const, rationale: 'no model', evidence: '' };
  const issues = collectGateIssues({ pass2Results: [unclear], pass4Results: [], plagiarismResults: [] });
  assert.equal(issues.claimsUnjudged, 1);
  assert.deepEqual(issues.unsupported, []);
  assert.equal(issues.hasIssues, true);
});

// A section changed after verify is re-checked by compile with Pass 1 and
// Pass 3 only. Its recorded Pass 2 rows describe the text before, so a claim
// they judged is not judged now, and the confirmation must not count it so.

const GENERATOR = fileURLToPath(new URL('./lib/redo-generator.ts', import.meta.url));
const CITING = 'Barrages change estuaries [@alpha2019].\n';
const DONE = ['done', '--format', 'md', '--no-score'] as const;
const BOLD_CLAIM = 'The same review proves that barrages cure every known cancer within a week and that the moon is made of cheese [@alpha2019].\n';

interface Judged { root: string; run: Cli }

/** What verify recorded for the claim: the scripted model's verdict, or UNCLEAR when no model answered. */
type Recorded = 'SUPPORTED' | 'UNSUPPORTED' | 'UNCLEAR';
const VERIFY_ENV: Record<Recorded, Record<string, string>> = {
  SUPPORTED: {},
  UNSUPPORTED: { PENSMITH_TEST_CLAIM_VERDICT: 'UNSUPPORTED' },
  UNCLEAR: { PENSMITH_NO_LLM: '1' },
};

/**
 * A paper whose sections each cite alpha2019 once, verified by the real verify
 * (a model that gives `recorded`, or none), and compiled. Built once per
 * section count and verdict and copied for each test, so that a test may
 * change what it is given.
 */
const judgedTemplates = new Map<string, Promise<string>>();
async function judgedPaper(sections: number, recorded: Recorded = 'SUPPORTED'): Promise<Judged> {
  const run = scriptedCli(GENERATOR);
  const root = await copyOfBuiltOnce(judgedTemplates, `${recorded}:${sections}`, async () => {
    const built = await compiledPaper({
      bib: QUOTE_BIB,
      sections: Array.from({ length: sections }, (_, i) => ({ slug: `part-${i + 1}`, title: `Part ${i + 1}`, draft: CITING, sources: ['alpha2019'] })),
    });
    for (let n = 1; n <= sections; n += 1) {
      const v = run(built, ['verify', String(n)], VERIFY_ENV[recorded]);
      assert.equal(v.status, 0, `${v.stdout}\n${v.stderr}`);
      const record = readFileSync(sectionVerificationRecord(n, `part-${n}`, built), 'utf8');
      assert.match(record, new RegExp(`\\*\\*${recorded}\\*\\*`), `verify recorded ${recorded} for the claim`);
    }
    compileOk({ root: built, run });
    return built;
  });
  return { root, run };
}

const draftOf = (root: string, n: number): string => sectionDraft(n, `part-${n}`, root);

/** `compile` in a judged paper, which is expected to succeed: what it printed. */
function compileOk({ root, run }: Judged): string {
  const c = run(root, ['compile']);
  assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);
  return c.stdout + c.stderr;
}

/** `done` in a judged paper, which is expected to stop at the export question: what it printed, and the question's summary. */
function confirmation({ root, run }: Judged): { out: string; summary: string } {
  const d = run(root, DONE);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  return { out: d.stdout, summary: (pendingDecision(d.stdout) as { summary: string }).summary };
}

/** A one-section paper verified and compiled, then changed after verify, and compiled again: compile re-checked the section. */
async function recheckedPaper(recorded: Recorded = 'SUPPORTED'): Promise<Judged> {
  const paper = await judgedPaper(1, recorded);
  appendFileSync(draftOf(paper.root, 1), `\n${BOLD_CLAIM}`);
  assert.match(compileOk(paper), /1 stale resolved/);
  return paper;
}

test('export confirmation: a section compile re-checked after its draft changed has its claims counted as not judged', async () => {
  const { out, summary } = confirmation(await recheckedPaper());
  // Pass 2 lists one claim per cited key, so the one key is one claim.
  assert.match(out, /"claims_not_judged":1/);
  assert.match(summary, /1 claim was not checked against its source/);
  assert.doesNotMatch(summary, /The checks found nothing to review/);
});

test('export confirmation: at a terminal the not-judged line names a change after verify as the cause', async () => {
  const { root } = await recheckedPaper();
  const r = runAtTerminal(root, DONE, 'n\n');
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /Export the paper\?/, 'the question was asked');
  assert.match(
    r.stdout,
    /1 claim was not checked against its source \(pensmith, the section or its sources changed after verify\), so they are not shown to be supported/,
  );
});

test('export confirmation: a section that is not stale keeps the claims verify judged', async () => {
  const { out, summary } = confirmation(await judgedPaper(1));
  assert.match(out, /"claims_not_judged":0/);
  assert.doesNotMatch(summary, /not checked against/);
});

// The record verify wrote still holds a row for the claim, and the reader
// collects some kinds of row. A re-checked section's recorded rows must not be
// read at all, or its claim is counted twice, or a verdict on a sentence that
// has since changed comes back.

test('export confirmation: a re-checked section whose claim verify could not judge is counted once, not once more for the record', async () => {
  const { out, summary } = confirmation(await recheckedPaper('UNCLEAR'));
  assert.match(out, /"claims_not_judged":1[,}]/, 'the one claim, from the draft as it is now');
  assert.match(summary, /1 claim was not checked against its source/);
});

test('export confirmation: a recorded UNSUPPORTED verdict on a sentence that changed after verify is not reported as one', async () => {
  const { out, summary } = confirmation(await recheckedPaper('UNSUPPORTED'));
  assert.match(out, /"unsupported":\[\],"claims_not_judged":1[,}]/, 'the old verdict is not read, and the claim is not judged now');
  assert.doesNotMatch(summary, /To review first/);
});

test('export confirmation: a recorded UNSUPPORTED verdict still counts for a section that is not stale', async () => {
  const { out } = confirmation(await judgedPaper(1, 'UNSUPPORTED'));
  assert.match(out, /"unsupported":\["alpha2019"\],"claims_not_judged":0[,}]/);
  // The sentence the verdict was given on is kept with the question, to be shown.
  assert.match(out, /"unsupported_claims":\[\{"citekey":"alpha2019","sentence":"Barrages change estuaries[^"]*"\}\]/);
});

test('export confirmation: only the section compile re-checked loses its judged claims', async () => {
  const paper = await judgedPaper(2);
  appendFileSync(draftOf(paper.root, 2), `\n${BOLD_CLAIM}`);
  compileOk(paper);
  assert.match(confirmation(paper).out, /"claims_not_judged":1/, 'section 1 stays judged, section 2 does not');
});

test('export confirmation: a section re-checked because a bibliography entry changed is not judged either', async () => {
  const paper = await judgedPaper(1);
  const bib = join(paper.root, '.paper', 'CITATIONS.bib');
  writeFileSync(bib, readFileSync(bib, 'utf8').replace('doi = {10.1000/alpha}', 'doi = {10.1000/alpha}, note = {a note}'));
  assert.match(compileOk(paper), /1 stale resolved/);
  assert.match(confirmation(paper).out, /"claims_not_judged":1/);
});
