// tests/plagiarism-coverage.test.ts — a check that could not run never reads as clean.
//
// The plagiarism probe ignored the HTTP status, so DuckDuckGo's bot check
// (HTTP 202 with an "anomaly" challenge page) parsed to zero results and was
// reported as "(no matches)"; so were a cassette miss and a transport error.
// Its queries were unquoted bags of words with every word of two letters or
// fewer dropped, so nothing was searched verbatim, and its ten overlapping
// windows covered only the opening of the paper. Now each phrase is sent as
// an exact quoted phrase, verbatim, one per paragraph spread across the paper;
// a search that did not get a real answer is "not checked"; DuckDuckGo's
// redirect links are decoded; and the report states its coverage.
//
// The searches are answered from
// tests/fixtures/cassettes/duckduckgo/synthetic-plagiarism-coverage.json.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectGateIssues } from '../bin/cli/done.js';
import { extractDistinctivePhrases, renderPlagiarismSection, runPlagiarism } from '../bin/lib/plagiarism.js';
import { runCli } from './lib/export-fixture.js';
import { FAITHFUL_SENTENCE, VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';

const BLOCKED_202 = 'Estuary sediment budgets shift sharply after barrage construction begins.';
const BLOCKED_PAGE = 'Mangrove root systems trap fine silt during spring tides.';
const HIT = 'Tidal lagoons store water behind a sea wall for later release.';
const NO_RESULTS = 'Seagrass meadows recover slowly once turbidity rises above a threshold.';
const UNRECORDED = 'Saltmarsh accretion rates outpace sea level rise in sheltered bays.';

test('a phrase is searched verbatim: short words stay in it', () => {
  assert.deepEqual(extractDistinctivePhrases(HIT), ['Tidal lagoons store water behind a sea wall']);
});

test('DuckDuckGo\'s bot check (HTTP 202, or a challenge page) is "not checked", never "no matches"', async () => {
  const results = await runPlagiarism(`${BLOCKED_202}\n\n${BLOCKED_PAGE}`);
  assert.equal(results.length, 2);
  for (const r of results) {
    assert.deepEqual(r.matches, []);
    assert.equal(r.skipped, 'blocked', JSON.stringify(r));
  }
  const md = renderPlagiarismSection(results);
  assert.doesNotMatch(md, /_\(no matches\)_/);
  assert.match(md, /not checked/i);
  assert.match(md, /incomplete/i);
});

test('a search with no answer (no recording, a transport error) is "not checked"', async () => {
  const [r] = await runPlagiarism(UNRECORDED);
  assert.ok(r);
  assert.equal(r.skipped, 'no-answer');
  assert.match(renderPlagiarismSection([r]), /not checked/i);
});

test('a real answer: hits are decoded from DuckDuckGo\'s redirect links; "No results." is a checked phrase with no match', async () => {
  const results = await runPlagiarism(`${HIT}\n\n${NO_RESULTS}`);
  assert.deepEqual(results.map((r) => r.matches), [['https://example.org/tidal-lagoons?page=2'], []]);
  assert.deepEqual(results.map((r) => r.skipped), [undefined, undefined]);
  const md = renderPlagiarismSection(results);
  assert.match(md, /_\(no matches\)_/);
  assert.match(md, /2 of 2 phrases? (were )?checked/i);
  assert.doesNotMatch(md, /incomplete/i);
});

test('phrases are spread across the whole paper, one per paragraph, not taken from its opening', () => {
  const paragraphs = Array.from({ length: 20 }, (_, i) => `Paragraph number ${i + 1} discusses estuarine morphology and sediment transport processes.`);
  const phrases = extractDistinctivePhrases(paragraphs.join('\n\n'));
  assert.equal(phrases.length, 10);
  assert.match(phrases[0]!, /^Paragraph number 1 /);
  assert.match(phrases[phrases.length - 1]!, /^Paragraph number 20 /, 'the last paragraph is probed too');
  assert.equal(new Set(phrases).size, 10, 'each phrase from a different paragraph');
});

// The probe searches the author's own words. A quotation is someone else's
// (the verifier checks it against its source), so a web match on it would read
// as the author's plagiarism, and a phrase that runs from the author's words
// into a quotation matches nothing anywhere.
const LECUN_QUOTATION = 'Deep learning allows computational models that are composed of multiple processing layers to learn representations of data with multiple levels of abstraction.';
const LECUN_SENTENCE = 'these methods have dramatically improved the state-of-the-art in speech recognition';

test('a block quote and a quotation inside the author\'s sentence are never probed', () => {
  const paragraphs = [
    '## Introduction',
    'LeCun and colleagues open their review with a sweeping summary of the field [@lecun2015].',
    `> ${LECUN_QUOTATION} [@lecun2015, p. 436]`,
    `As @lecun2015 put it, "${LECUN_SENTENCE}" (p. 436).`,
  ];
  assert.deepEqual(extractDistinctivePhrases(paragraphs.join('\n\n')), ['LeCun and colleagues open their review with a']);
});

test('a quotation after a long lead-in is left out, and the phrase stops before it', () => {
  const paragraph = 'Every review of tidal energy since then repeats the claim that "barrages change estuaries in measurable ways" [@alpha2019].';
  const phrases = extractDistinctivePhrases(paragraph);
  assert.equal(phrases.length, 1);
  assert.doesNotMatch(phrases[0]!, /barrages|estuaries|measurable/);
  assert.match(phrases[0]!, /^Every review of tidal energy/);
});

test('a quotation that cites nothing is left out too', () => {
  const phrases = extractDistinctivePhrases('Every review of tidal energy since then repeats the claim that "barrages change estuaries in measurable ways".');
  assert.equal(phrases.length, 1);
  assert.doesNotMatch(phrases[0]!, /barrages|estuaries|measurable/);
});

test('a lead-in too short to fill a phrase ends where the quotation starts', () => {
  // Eight words from the start would run into the quoted words.
  for (const tail of [' [@alpha2019].', '.']) {
    assert.deepEqual(
      extractDistinctivePhrases(`Reviews repeat the claim that "barrages change estuaries in measurable ways"${tail}`),
      ['Reviews repeat the claim that'],
    );
  }
  assert.deepEqual(extractDistinctivePhrases('The claim "barrages change estuaries in measurable ways" is repeated [@alpha2019].'), []);
});

test('the author\'s words after a quotation are probed, and a phrase never takes in the quoted words', () => {
  assert.deepEqual(
    extractDistinctivePhrases('Lee says "alpha beta gamma delta epsilon" and then left the building quickly [@lee2020].'),
    ['and then left the building quickly'],
  );
  assert.deepEqual(
    extractDistinctivePhrases('"Deep learning allows computational models to learn" is how colleagues describe the method [@lecun2015].'),
    ['is how colleagues describe the method'],
  );
});

test('a block quote in a paragraph of its own, or typed right after the author\'s sentence, is not probed', () => {
  const author = 'The reviewers describe the method in plain terms before they turn to its limits.';
  assert.deepEqual(extractDistinctivePhrases(`${author}\n\n> ${LECUN_QUOTATION} [@lecun2015]`), ['The reviewers describe the method in plain terms']);
  assert.deepEqual(extractDistinctivePhrases(`${author}\n> ${LECUN_QUOTATION} [@lecun2015]`), ['The reviewers describe the method in plain terms']);
  assert.deepEqual(extractDistinctivePhrases(`> ${LECUN_QUOTATION} [@lecun2015]`), []);
});

test('curly quotation marks and a second quotation in one sentence are left out', () => {
  const phrases = extractDistinctivePhrases(
    'Tidal range matters, but “sediment budgets shift sharply after barrage construction begins” and “mangrove root systems trap fine silt during spring tides” are reported elsewhere in sections of the literature.',
  );
  assert.equal(phrases.length, 1);
  assert.doesNotMatch(phrases[0]!, /sediment|barrage|mangrove|silt/);
});

test('runPlagiarism searches the author\'s words and not the quotations', async () => {
  const saved = process.env['PENSMITH_OFFLINE'];
  process.env['PENSMITH_OFFLINE'] = '1';
  try {
    const draft = [
      'LeCun and colleagues open their review with a sweeping summary of the field [@lecun2015].',
      `> ${LECUN_QUOTATION} [@lecun2015, p. 436]`,
      `As @lecun2015 put it, "${LECUN_SENTENCE}" (p. 436).`,
    ].join('\n\n');
    const results = await runPlagiarism(draft);
    assert.deepEqual(results.map((r) => r.phrase), ['LeCun and colleagues open their review with a']);
  } finally {
    if (saved === undefined) delete process.env['PENSMITH_OFFLINE'];
    else process.env['PENSMITH_OFFLINE'] = saved;
  }
});

test('done searches the author\'s words and not a quotation that verified, through the real CLI', () => {
  // The quotation is word for word from the cited work, so verify and compile pass.
  const author = 'Point sets with large empty regions have been studied for decades by geometers.';
  const v = verifySection(`# Introduction\n\nThe authors write "${FAITHFUL_SENTENCE}" [@islands].\n\n${author}\n`, VISIBLE_ISLANDS_BIB('islands'));
  assert.equal(v.status, 0, v.out);
  const c = runCli(['compile', '--yolo'], v.root);
  assert.equal(c.status, 0, `${c.stdout}\n${c.stderr}`);
  // No terminal to ask in: the audit ran and is kept with the confirmation.
  const d = runCli(['done', '--format', 'md'], v.root);
  assert.equal(d.status, 3, `${d.stdout}\n${d.stderr}`);
  const gate = JSON.parse(readFileSync(join(v.root, '.paper', 'gates', 'export.json'), 'utf8')) as { payload: { plagiarismResults: Array<{ phrase: string }> } };
  assert.deepEqual(gate.payload.plagiarismResults.map((r) => r.phrase), ['Point sets with large empty regions have been']);
});

test('a quotation at the end or start of a wrapped line leaves the paragraph whole: one phrase, not two', () => {
  const wrapped = [
    'The reviewers describe the method in plain terms before they turn to',
    '"barrages change estuaries in measurable ways"',
    'and then they close the section with caveats about scope.',
  ].join('\n');
  assert.deepEqual(extractDistinctivePhrases(wrapped), ['The reviewers describe the method in plain terms']);
  const endsLine = 'The reviewers describe the method in plain terms and say "barrages change estuaries"\nholds across basins that were measured over decades.';
  assert.deepEqual(extractDistinctivePhrases(endsLine), ['The reviewers describe the method in plain terms']);
});

test('a quotation inside a block quote goes with it, and the author\'s paragraphs around it are probed', () => {
  const draft = [
    'The author wrote this opening paragraph about estuary morphology processes.',
    '> She said "tidal lagoons store water behind a sea wall" and left the room entirely. [@a2019]',
    'After the block the author continues with sediment transport arguments here.',
  ].join('\n\n');
  assert.deepEqual(extractDistinctivePhrases(draft), [
    'The author wrote this opening paragraph about estuary',
    'After the block the author continues with sediment',
  ]);
});

test('a short term in marks is left out too: the sentence is probed on either side of it, not across it', () => {
  assert.deepEqual(
    extractDistinctivePhrases('The "digital divide" persists across the region and affects many households in rural areas today.'),
    ['persists across the region and affects many households'],
  );
});

test('marks the grammar does not read as a quotation are only stripped, and their words are probed', () => {
  // `5"` is an inch mark, not a quotation, so the sentence stays whole around it.
  assert.deepEqual(
    extractDistinctivePhrases('Sediment budgets shift where the 5" pipe fills with silt during spring tides.'),
    ['Sediment budgets shift where the 5 pipe fills'],
  );
});

test('an apostrophe is no quotation: the author\'s sentence stays whole', () => {
  assert.deepEqual(
    extractDistinctivePhrases("The reviewers say that tides don't matter here because barrages change little."),
    ["The reviewers say that tides don't matter here"],
  );
});

test('the export confirmation counts an incomplete plagiarism check as an issue to review', () => {
  const issues = collectGateIssues({
    pass2Results: [],
    pass4Results: [],
    plagiarismResults: [{ phrase: 'a phrase never searched', matches: [], skipped: 'blocked' }],
  });
  assert.equal(issues.hasIssues, true);
  assert.equal(issues.plagiarismUnchecked, 1);
});
