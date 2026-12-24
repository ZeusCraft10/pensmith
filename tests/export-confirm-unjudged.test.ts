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
import { appendFileSync, cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptedCli, type Cli } from './lib/cli-env.js';
import { compiledPaper, pendingDecision, runCli } from './lib/export-fixture.js';
import { runAtTerminal } from './lib/fake-terminal.js';
import { QUOTE_BIB } from './lib/quote-paper.js';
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
  const pending = pendingDecision(d.stdout) as { summary: string } & Record<string, unknown>;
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

// A section changed after verify is re-checked by compile with Pass 1 and
// Pass 3 only. Its recorded Pass 2 rows describe the text before, so a claim
// they judged is not judged now, and the confirmation must not count it so.

const GENERATOR = fileURLToPath(new URL('./lib/redo-generator.ts', import.meta.url));
const CITING = 'Barrages change estuaries [@alpha2019].\n';
const BOLD_CLAIM = 'The same review proves that barrages cure every known cancer within a week and that the moon is made of cheese [@alpha2019].\n';

interface Judged { root: string; run: Cli }

/**
 * A paper whose sections each cite alpha2019 once, verified by the real verify
 * with a model that answers SUPPORTED, and compiled. Built once per section
 * count and copied for each test, so that a test may change what it is given.
 */
const judgedTemplates = new Map<number, Promise<string>>();
async function judgedPaper(sections: number): Promise<Judged> {
  const run = scriptedCli(GENERATOR);
  let template = judgedTemplates.get(sections);
  if (template === undefined) {
    template = (async () => {
      const root = await compiledPaper({
        bib: QUOTE_BIB,
        sections: Array.from({ length: sections }, (_, i) => ({ slug: `part-${i + 1}`, title: `Part ${i + 1}`, draft: CITING, sources: ['alpha2019'] })),
      });
      for (let n = 1; n <= sections; n += 1) {
        const v = run(root, ['verify', String(n)]);
        assert.equal(v.status, 0, `${v.stdout}\n${v.stderr}`);
        const record = readFileSync(join(root, '.paper', 'sections', `${String(n).padStart(2, '0')}-part-${n}`, 'VERIFICATION.json'), 'utf8');
        assert.match(record, /\*\*SUPPORTED\*\*/, 'the scripted model judged the claim');
      }
      const c = run(root, ['compile']);
      assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);
      return root;
    })();
    judgedTemplates.set(sections, template);
  }
  let source: string;
  try {
    source = await template;
  } catch (error) {
    // A build that failed fails the call that asked for it, and the next call builds again.
    if (judgedTemplates.get(sections) === template) judgedTemplates.delete(sections);
    throw error;
  }
  const root = mkdtempSync(join(tmpdir(), 'pensmith-export-'));
  cpSync(source, root, { recursive: true });
  return { root, run };
}

const draftOf = (root: string, n: number): string => join(root, '.paper', 'sections', `${String(n).padStart(2, '0')}-part-${n}`, 'DRAFT.md');

/** A one-section paper verified and compiled, then changed after verify, and compiled again: compile re-checked the section. */
async function recheckedPaper(): Promise<Judged> {
  const paper = await judgedPaper(1);
  appendFileSync(draftOf(paper.root, 1), `\n${BOLD_CLAIM}`);
  const c = paper.run(paper.root, ['compile']);
  assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);
  assert.match(c.stdout + c.stderr, /1 stale resolved/);
  return paper;
}

test('export confirmation: a section compile re-checked after its draft changed has its claims counted as not judged', async () => {
  const { root, run } = await recheckedPaper();
  const d = run(root, ['done', '--format', 'md', '--no-score']);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  const pending = pendingDecision(d.stdout) as { summary: string };
  // Pass 2 lists one claim per cited key, so the one key is one claim.
  assert.match(d.stdout, /"claims_not_judged":1/);
  assert.match(pending.summary, /1 claim\(s\) Pass 2 could not judge/);
  assert.doesNotMatch(pending.summary, /No advisory issues were found/);
});

test('export confirmation: at a terminal the not-judged line names a changed section as a cause, beside no model answering', async () => {
  const { root } = await recheckedPaper();
  const r = runAtTerminal(root, ['done', '--format', 'md', '--no-score'], 'n\n');
  assert.equal(r.status, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /Export the paper\?/, 'the question was asked');
  assert.match(
    r.stdout,
    /1 claim\(s\) Pass 2 could not judge \(no model answered, or the section changed after verify\), so they do not show the claims are supported/,
  );
});

test('export confirmation: a section that is not stale keeps the claims verify judged', async () => {
  const { root, run } = await judgedPaper(1);
  const d = run(root, ['done', '--format', 'md', '--no-score']);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  assert.match(d.stdout, /"claims_not_judged":0/);
  assert.doesNotMatch((pendingDecision(d.stdout) as { summary: string }).summary, /could not judge/);
});

test('export confirmation: only the section compile re-checked loses its judged claims', async () => {
  const { root, run } = await judgedPaper(2);
  appendFileSync(draftOf(root, 2), `\n${BOLD_CLAIM}`);
  const c = run(root, ['compile']);
  assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);
  const d = run(root, ['done', '--format', 'md', '--no-score']);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  assert.match(d.stdout, /"claims_not_judged":1/, 'section 1 stays judged, section 2 does not');
});

test('export confirmation: a section re-checked because a bibliography entry changed is not judged either', async () => {
  const { root, run } = await judgedPaper(1);
  const bib = join(root, '.paper', 'CITATIONS.bib');
  writeFileSync(bib, readFileSync(bib, 'utf8').replace('doi = {10.1000/alpha}', 'doi = {10.1000/alpha}, note = {a note}'));
  const c = run(root, ['compile']);
  assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);
  assert.match(c.stdout + c.stderr, /1 stale resolved/);
  const d = run(root, ['done', '--format', 'md', '--no-score']);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  assert.match(d.stdout, /"claims_not_judged":1/);
});
