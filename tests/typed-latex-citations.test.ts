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
