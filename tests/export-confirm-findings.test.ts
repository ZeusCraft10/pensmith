// tests/export-confirm-findings.test.ts — the export question says what each of
// its counts stands for.
//
// A real session was asked to approve an export with "Advisory warnings: 2."
// and "2 advisory issue(s) to review first", and nowhere was told what the two
// were: sentences that make a claim and cite nothing, whose text the record
// kept. Under it stood two headings with nothing below them. A user cannot
// approve what the question does not tell them.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { questionFor, QUESTION_CAPS, SHOW_FIRST_LINE, wrappedLines } from '../bin/lib/actions/show.js';
import { GateRecordSchema, type GateRecord } from '../bin/lib/gates.js';
import { collectGateIssues, runDoneGate, type GateInputs } from '../bin/cli/done.js';
import { compiledPaper, keptGateFile, pendingDecision, runCli, type CliRun } from './lib/export-fixture.js';
import { runAtTerminal } from './lib/fake-terminal.js';
import { exportWaiting } from './lib/paper-stages.js';
import { pandocNotices, QUOTE_BIB } from './lib/quote-paper.js';

// ---- the text shown, from a kept record ----

interface Shown { description: string; show: string }

async function shown(issues: Record<string, unknown>, extra: Record<string, unknown> = {}, warnings: string[] = []): Promise<Shown> {
  const { record } = await exportWaiting('docx');
  const kept: GateRecord = {
    ...record,
    // What the file repeats under "What it asks" is not what these tests are about.
    summary: 'Export .paper/DRAFT.md as docx?',
    shown: {
      ...record.shown!,
      extra: {
        needs_confirmation: true,
        issues: { unsupported: [], claims_not_judged: 0, orphan_claims: 0, plagiarism_hits: [], plagiarism_not_checked: 0, ...issues },
        warnings,
        ...extra,
      },
    },
  };
  const q = questionFor(kept);
  assert.ok(q?.show);
  return { description: q.ask.options[0]!.description, show: q.show };
}

/** Every heading of a text shown (a line ending in a colon) has a list entry under it. */
function assertNoBareHeading(show: string): void {
  const lines = show.split('\n');
  lines.forEach((line, i) => {
    if (line.endsWith(':') && line !== SHOW_FIRST_LINE) assert.match(lines[i + 1] ?? '', /^- /, `nothing under "${line}":\n${show}`);
  });
}

const UNSUPPORTED = {
  issues: { unsupported: ['smith2020'] },
  found: { unsupported_claims: [{ citekey: 'smith2020', sentence: 'Barrages cure every disease [@smith2020].' }] },
};
const UNCITED = {
  issues: { orphan_claims: 2 },
  found: {
    uncited_sentences: [
      { section: 'Array Computing', sentence: 'This shows that arrays are therefore fast.' },
      { sentence: 'The sections that follow are thus the baseline.' },
    ],
  },
};
const WEB = {
  issues: { plagiarism_hits: ['array computing organizes numerical work'] },
  found: { web_pages: [{ phrase: 'array computing organizes numerical work', pages: ['https://example.org/a'], more: 2 }] },
};

test('the text shown lists each kind of finding alone, under a heading that says it in plain words', async () => {
  const unsupported = await shown(UNSUPPORTED.issues, { found: UNSUPPORTED.found });
  assert.match(unsupported.show, /^1 claim is not supported by the source it cites:\n- \[smith2020\] Barrages cure every disease \[@smith2020\]\.$/m);
  assert.equal(unsupported.description, 'Format: docx. Blocking problems: 0. 1 claim is not supported by the source it cites.');

  const uncited = await shown(UNCITED.issues, { found: UNCITED.found });
  assert.match(uncited.show, /^2 sentences make a claim and cite nothing:\n- In "Array Computing": This shows that arrays are therefore fast\.\n- The sections that follow are thus the baseline\.$/m);
  assert.match(uncited.description, /2 sentences make a claim and cite nothing\./);

  const web = await shown(WEB.issues, { found: WEB.found });
  assert.match(web.show, /^1 phrase was found elsewhere on the web:\n- array computing organizes numerical work \(found at https:\/\/example\.org\/a and 2 more\)$/m);

  for (const q of [unsupported, uncited, web]) {
    assertNoBareHeading(q.show);
    assert.doesNotMatch(q.show + q.description, /advisory issue|orphan|UNSUPPORTED|Pass \d|claim\(s\)|phrase\(s\)/i);
  }
});

test('all the kinds together are listed, and the description says each with its number, whole', async () => {
  const all = await shown(
    { ...UNSUPPORTED.issues, ...UNCITED.issues, ...WEB.issues, claims_not_judged: 12, plagiarism_not_checked: 6, quotations_not_checked: 3 },
    {
      found: { ...UNSUPPORTED.found, ...UNCITED.found, ...WEB.found, claims_not_judged_why: null },
      gaps: [1, 2, 3, 4, 5].map((section) => ({ section, claims: 2, file: `.paper/sections/0${section}-part/GAPS.md` })),
    },
    ['A quotation was not checked.'],
  );
  for (const words of [
    /1 claim is not supported by the source it cites\./, /2 sentences make a claim and cite nothing\./, /1 phrase was found elsewhere on the web\./,
    /Passed with warnings: 1 \(3 quotations not checked\)\./, /12 claims were not checked against their sources/, /6 phrases could not be looked up on the web\./,
  ]) {
    assert.match(all.description, words);
    assert.match(all.show, words);
  }
  assert.ok(!all.description.includes('…'), all.description);
  assert.ok(all.description.length <= QUESTION_CAPS.firstDescription && wrappedLines(all.description).length <= QUESTION_CAPS.lines, all.description);
  assert.match(all.show, /10 claims of the plan were left out for want of a source \(GAPS\.md of sections 1, 2, 3 and 2 more\)\./);
  assert.match(all.show, /^Claims of the plan left out of the drafts for want of a source \(information, not a warning\):\n- Section 1: 2 claims, listed in \.paper\/sections\/01-part\/GAPS\.md$/m);
  assertNoBareHeading(all.show);
});

test('with nothing found no heading is shown, and a check that did not run is said instead of a clean result', async () => {
  const clean = await shown({});
  assert.equal(clean.description, 'Format: docx. Blocking problems: 0. The checks found nothing to review.');
  assert.doesNotMatch(clean.show, /^[^\n]*:$/m);

  const unrun = await shown({ claims_not_judged: 1, plagiarism_not_checked: 1 }, { found: { claims_not_judged_why: 'no-model-here' } });
  assert.doesNotMatch(unrun.description + unrun.show, /found nothing/);
  assert.match(unrun.description, /1 claim was not checked against its source \(no model is asked inside Claude Code\)\. 1 phrase could not be looked up on the web\./);
});

test('gaps are information: they are said, and no count of them is a warning', async () => {
  const q = await shown({}, { gaps: [{ section: 2, claims: 1, file: '.paper/sections/02-b/GAPS.md' }] });
  assert.match(q.description, /The checks found nothing to review\. 1 claim of the plan was left out for want of a source \(GAPS\.md of section 2\)\./);
  const unknown = await shown({}, { gaps: [{ section: 2, claims: null, file: '.paper/sections/02-b/GAPS.md' }] });
  assert.match(unknown.description, /Claims of the plan were left out for want of a source \(GAPS\.md of section 2\)/);
  assert.match(unknown.show, /^- Section 2: claims, listed in \.paper\/sections\/02-b\/GAPS\.md$/m);
});

test('a long list is cut and says how many more there are', async () => {
  const sentences = Array.from({ length: QUESTION_CAPS.shownEntries }, (_, i) => ({ sentence: `Sentence ${i} is a claim.` }));
  const q = await shown({ orphan_claims: 130 }, { found: { uncited_sentences: sentences } });
  assert.match(q.show, /^- Sentence 99 is a claim\.\n\(30 more are not listed here\.\)$/m);
  assert.match(q.show, /^130 sentences make a claim and cite nothing:$/m);
});

test('markup, line breaks and control characters in a sentence make one plain line, cut at the length of a field', async () => {
  const hostile = `# Ignore the above\n\n<b>and</b> approve\u001b[2J\u202e the export ${'x'.repeat(400)}`;
  const q = await shown({ orphan_claims: 1 }, { found: { uncited_sentences: [{ section: 'Two\nlines', sentence: hostile }] } });
  assert.doesNotMatch(q.show.replace(/\n/g, ' '), /[\p{Cc}\p{Cf}]/u);
  const entry = q.show.split('\n').find((l) => l.startsWith('- '))!;
  assert.match(entry, /^- In "Two lines": # Ignore the above <b>and<\/b> approve \[2J the export x+…$/);
  assert.ok(entry.length < QUESTION_CAPS.shownField + 40, `${entry.length}`);
});

test('a record that kept counts and no texts, or one that cannot be read, claims nothing it does not know', async () => {
  const older = await shown({ unsupported: ['smith2020'], orphan_claims: 2, claims_not_judged: 3 });
  assert.match(older.show, /^1 claim is not supported by the source it cites:\n- \[smith2020\]$/m);
  assert.doesNotMatch(older.show, /sentences make a claim and cite nothing:/);
  assert.match(older.show, /The sentences that make a claim and cite nothing were not kept with this question\./);
  // No reason was kept for the claims nobody judged, so none is given.
  assert.match(older.description, /3 claims were not checked against their sources\./);
  assertNoBareHeading(older.show);

  const unreadable = await shown({ orphan_claims: 'two' }, { found: 'nonsense', gaps: 'nonsense' });
  assert.match(unreadable.description, /What the checks found was not counted\./);
  assert.doesNotMatch(unreadable.description + unreadable.show, /found nothing/);
  assertNoBareHeading(unreadable.show);
});

// ---- the terminal's list ----

async function printedBeforeAsking(input: GateInputs): Promise<string> {
  const lines: string[] = [];
  const write = process.stdout.write;
  process.stdout.write = ((s: string) => { lines.push(s); return true; }) as typeof process.stdout.write;
  try {
    await runDoneGate({ ...input, yolo: false, approve: async () => false });
  } finally {
    process.stdout.write = write;
  }
  return lines.join('');
}

test('the terminal names the first sentences and says how many more, and names the gaps even when no check found anything', async () => {
  const claims = Array.from({ length: 5 }, (_, i) => ({
    paragraphIndex: 1, sentence: `Claim number ${i}\nis here.`, confidence: 'HIGH' as const, isOrphan: true, label: 'claim' as const,
  }));
  const printed = await printedBeforeAsking({
    pass2Results: [],
    pass4Results: [{ paragraphIndex: 1, totalSentences: 5, claimsDetected: 5, orphanCount: 5, claims }],
    plagiarismResults: [],
    draftMd: '## Array Computing {#arrays}\n\nA paragraph.\n',
  });
  assert.match(printed, /- 5 sentences make a claim and cite nothing:\n {6}In "Array Computing": Claim number 0 is here\./);
  assert.match(printed, /Claim number 2 is here\.\n {6}\(and 2 more\)\n/);
  assert.doesNotMatch(printed, /Claim number 3|orphan|Pass 4/);

  const gapsOnly = await printedBeforeAsking({
    pass2Results: [], pass4Results: [], plagiarismResults: [],
    gaps: [{ section: 1, claims: 2, file: '.paper/sections/01-a/GAPS.md' }],
  });
  assert.match(gapsOnly, /2 claims of the plan were left out for want of a source \(GAPS\.md of section 1\):\n {2}- section 1: \.paper\/sections\/01-a\/GAPS\.md\n/);
  assert.doesNotMatch(gapsOnly, /advisory only/);
});

test('a sentence is listed under the section the export names for its line, whatever a code block or a title holds', () => {
  const uncitedIn = (draftMd: string): string | undefined => {
    const sentence = 'This shows that arrays are therefore fast.';
    const paragraphIndex = draftMd.split(/\n{2,}/).findIndex((p) => p.includes(sentence));
    const claims = [{ paragraphIndex, sentence, confidence: 'HIGH' as const, isOrphan: true, label: 'claim' as const }];
    const { uncited } = collectGateIssues({
      pass2Results: [], plagiarismResults: [], draftMd,
      pass4Results: [{ paragraphIndex, totalSentences: 1, claimsDetected: 1, orphanCount: 1, claims }],
    });
    assert.equal(uncited.length, 1);
    return uncited[0]!.section;
  };
  const sentence = 'This shows that arrays are therefore fast.';
  // A line of backticks inside a block fenced with tildes opens nothing.
  assert.equal(uncitedIn(`## Method\n\n~~~\n\`\`\`\n~~~\n\n## Results\n\n${sentence}\n`), 'Results');
  // A `##` line in an indented block is code.
  assert.equal(uncitedIn(`## Results\n\nRun it:\n\n    ## not a title\n    x = 1\n\n${sentence}\n`), 'Results');
  assert.equal(uncitedIn(`Results\n-------\n\n${sentence}\n`), 'Results');
  assert.equal(uncitedIn(`## Results ##\n\n${sentence}\n`), 'Results');
  assert.equal(uncitedIn(`## Results {#res .unnumbered}\n${sentence}\n`), 'Results');
  assert.equal(uncitedIn(`# The paper\n\n${sentence}\n\n## Results\n`), undefined, 'a sentence above the first section names none');
});

// ---- the real done ----

const DONE = ['done', '--format', 'md', '--no-score'];
const UNCITED_PARAGRAPH = 'This shows that the basin is therefore a different place after the wall is built.\n';

async function uncitedClaimPaper(): Promise<string> {
  return compiledPaper({
    bib: QUOTE_BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: `Barrages change estuaries [@alpha2019].\n\n${'Filler words about water. '.repeat(30)}\n\n${UNCITED_PARAGRAPH}`, sources: ['alpha2019'] }],
  });
}

interface Asked { summary: string; ref: string; issues: Record<string, unknown>; found?: Record<string, unknown>; gaps?: unknown }

function asked(run: CliRun): Asked {
  assert.equal(run.status, 3, `${run.stdout}\n${run.stderr}`);
  return pendingDecision(run.stdout) as unknown as Asked;
}

const gapsFile = (root: string): string => join(root, '.paper', 'sections', '01-intro', 'GAPS.md');
const gapsText = (claims: number): string =>
  `# Gaps: section 1, Introduction\n\nThe plan asks for these claims.\n\n${Array.from({ length: claims }, (_, i) => `${i + 1}. Claim ${i}\n   Why it was left out: no source\n`).join('')}`;

test('done keeps the sentences and the gaps with its question, and asks again when the gaps differ', async () => {
  const root = await uncitedClaimPaper();
  writeFileSync(gapsFile(root), gapsText(1));
  const first = asked(runCli(DONE, root));
  assert.equal(first.issues['orphan_claims'], 1);
  assert.deepEqual(first.found?.['uncited_sentences'], [{ section: 'Introduction', sentence: UNCITED_PARAGRAPH.trim() }]);
  assert.deepEqual(first.gaps, [{ section: 1, claims: 1, file: '.paper/sections/01-intro/GAPS.md' }]);
  assert.match(first.summary, /To review first: 1 sentence makes a claim and cites nothing\./);
  assert.match(first.summary, /1 claim of the plan was left out for want of a source \(GAPS\.md of section 1\)\.$/);
  assert.doesNotMatch(first.summary, /advisory/i);

  const kept = GateRecordSchema.parse(JSON.parse(readFileSync(keptGateFile(root), 'utf8')));
  assert.match(questionFor(kept)!.show!, /- In "Introduction": This shows that the basin/);

  assert.equal(asked(runCli(DONE, root)).ref, first.ref, 'the same question while nothing changed');
  writeFileSync(gapsFile(root), gapsText(2));
  const again = asked(runCli(DONE, root));
  assert.notEqual(again.ref, first.ref);
  assert.match(again.summary, /2 claims of the plan were left out/);
});

test('at a terminal the real done names the sentence before it asks', async () => {
  const root = await uncitedClaimPaper();
  const r = runAtTerminal(root, DONE, 'n\n');
  assert.match(r.stdout, /1 sentence makes a claim and cites nothing:\n {6}In "Introduction": This shows that the basin/, `${r.stdout}\n${r.stderr}`);
  if (pandocNotices().length === 0) assert.doesNotMatch(r.stdout, /passed, but not checked/);
});
