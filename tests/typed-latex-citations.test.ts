// tests/typed-latex-citations.test.ts — a LaTeX citation command typed in a
// draft names a work the verifier never looked up, and the export prints it as
// typed, so it blocks in every style; in code it is only text about LaTeX.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftProblems } from '../bin/lib/drafter-input.js';
import { inBothReadings, needsTool } from './lib/export-fixture.js';
import { rawKeys, verifyWritten, VISIBLE_ISLANDS_BIB, writtenSection } from './lib/verify-cli.js';

const COMMANDS = ['cite', 'citep', 'citet', 'parencite', 'textcite', 'autocite', 'footcite', 'citeauthor'];
const TYPED = COMMANDS.map((c) => `\\${c}{smith2020}`).concat('\\citep[p. 4]{smith2020}', '\\cite*{smith2020,lee2021}');
const PASSES = ['Write `\\cite{smith2020}` to cite in LaTeX.', 'The command `\\citep` takes a key.', 'The \\cite command takes a key.'];
const draftOf = (texts: readonly string[]): string =>
  `# Introduction\n\nVisible islands exist [@islands].\n\n${texts.join('\n\n')}\n`;
const sentences = TYPED.map((t) => `Such islands are rare ${t}.`);
/** Every reason the drafter's check gives for a draft of `sentence`, one per line. */
const problemsOf = (sentence: string): string => draftProblems({ draft: draftOf([sentence]), gaps: [] }, ['islands']).join('\n');

test('the drafter’s check refuses a LaTeX citation command, and takes one in code', () => {
  for (const s of sentences) {
    assert.equal(draftProblems({ draft: draftOf([s]), gaps: [] }, ['islands']).filter((p) => /citation as text/.test(p)).length, 1, s);
  }
  for (const s of PASSES) assert.deepEqual(draftProblems({ draft: draftOf([s]), gaps: [] }, ['islands']), [], s);
});

inBothReadings(needsTool('pandoc'))('verify blocks a LaTeX citation command and names backticks, which clear it', (env) => {
  const blocked = verifyWritten(writtenSection(draftOf(sentences), VISIBLE_ISLANDS_BIB('islands')), env);
  assert.equal(blocked.status, 2, blocked.out);
  const found = rawKeys(blocked);
  assert.deepEqual(TYPED.filter((t) => !found.includes(t)), []);
  const cleared = verifyWritten(writtenSection(draftOf([...PASSES, ...TYPED.map((t) => `See \`${t}\` here.`)]), VISIBLE_ISLANDS_BIB('islands')), env);
  assert.deepEqual(rawKeys(cleared), [], cleared.out);
});

// Each escape a reason names has to work where the command stands: backticks
// break a formula, and a code span over a line break is not read as code.
const HARD = ['$\\cite{a}$', '$$x \\cite{a}$$', '`\\citep{smith2020,\njones2019}`'];

test('a command in a formula or in code over two lines names an escape that can be typed there', () => {
  for (const s of HARD.slice(0, 2)) assert.match(problemsOf(`Such islands are rare ${s}.`), /take it out of the formula/, s);
  assert.match(problemsOf(`Such islands are rare ${HARD[2]}.`), /put it in backticks, all on one line/);
  assert.deepEqual(problemsOf('Such islands are rare `\\cite{a}` and `\\citep{smith2020, jones2019}`.'), '');
});

inBothReadings(needsTool('pandoc'))('verify names those escapes too, and they clear the row', (env) => {
  const blocked = verifyWritten(writtenSection(draftOf(HARD.map((s) => `Such islands are rare ${s}.`)), VISIBLE_ISLANDS_BIB('islands')), env);
  assert.equal(blocked.status, 2, blocked.out);
  const reasons = JSON.stringify(blocked.record);
  assert.match(reasons, /take it out of the formula/);
  assert.match(reasons, /all on one line/);
  const cleared = ['Such islands are rare `\\cite{a}` and `\\citep{smith2020, jones2019}`.'];
  const v = verifyWritten(writtenSection(draftOf(cleared), VISIBLE_ISLANDS_BIB('islands')), env);
  assert.deepEqual(rawKeys(v), [], v.out);
});

// Backticks are not read as code inside a comment, a tag's attribute or a
// link's address, so the reason names taking the command out of those.
const HIDDEN = ['<!-- \\cite{a} -->', '<!-- `\\cite{a}` -->', '<span title="\\cite{a}">here</span>', '[here](\\cite{a})'];
const REMOVED = ['<!-- -->', '<span title="">here</span>', 'here'];
const WAY_OUT = /remove it from a comment, a tag or a link's address/;
const rare = (t: string): string => `Such islands are rare ${t}.`;

test('a command in a comment, a tag or a link’s address is refused with a way out that works there', () => {
  for (const t of HIDDEN) assert.match(problemsOf(rare(t)), WAY_OUT, t);
  for (const t of REMOVED) assert.doesNotMatch(problemsOf(rare(t)), /citation as text|LaTeX/, t);
});

inBothReadings(needsTool('pandoc'))('verify names that way out too, and taking the command out clears the row', (env) => {
  const blocked = verifyWritten(writtenSection(draftOf(HIDDEN.map(rare)), VISIBLE_ISLANDS_BIB('islands')), env);
  assert.equal(blocked.status, 2, blocked.out);
  assert.match(JSON.stringify(blocked.record), WAY_OUT);
  const v = verifyWritten(writtenSection(draftOf(REMOVED.map(rare)), VISIBLE_ISLANDS_BIB('islands')), env);
  assert.deepEqual(rawKeys(v), [], v.out);
});
