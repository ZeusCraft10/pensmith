// tests/citation-work-words.test.ts — words in a citation's own text that may
// make a name and year a work's, where it would else be read as a topic.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findRawCitations } from '../bin/lib/citation-grammar.js';

const raws = (note: string): string[] => findRawCitations(`A claim ${note}.`).map((r) => r.raw);

const AFTER_OF = [
  'view', 'views', 'idea', 'ideas', 'insight', 'insights', 'notion', 'notions', 'observation', 'observations',
  'suggestion', 'suggestions', 'position', 'positions', 'contribution', 'contributions', 'definition', 'definitions',
  'lemma', 'lemmas', 'construction', 'constructions', 'technique', 'techniques', 'terminology', 'notation',
  'notations', 'logic', 'assumption', 'assumptions', 'intuition', 'intuitions',
];
const AFTER_YEAR = ['result', 'results', 'finding', 'findings', 'framework', 'frameworks', 'analysis', 'analyses', 'estimate', 'estimates'];

test('a word for what a work holds makes a name and year after it a possible work, which an escaped comma clears', () => {
  for (const word of AFTER_OF) {
    assert.deepEqual(raws(`[@k, the ${word} of Smith 2019]`), ['Smith 2019'], word);
    assert.deepEqual(raws(`[@k, the ${word} of Japan\\, 2018]`), [], word);
  }
});

test('a name and year named before a word for what a work holds is a possible work, which an escaped comma clears', () => {
  for (const word of AFTER_YEAR) {
    assert.deepEqual(raws(`[@k, the Smith 2019 ${word}]`), ['Smith 2019'], word);
    assert.deepEqual(raws(`[@k, the PISA\\, 2018 ${word}]`), [], word);
  }
  // A study or a paper named so is plainly a work, and the comma does not clear it.
  for (const word of ['study', 'paper']) assert.deepEqual(raws(`[@k, the Smith\\, 2019 ${word}]`), ['Smith\\, 2019'], word);
});

test('a word that goes with a place as well as with an author leaves a topic a topic', () => {
  for (const word of ['sample', 'dataset', 'scale', 'index', 'measure', 'test', 'survey', 'data', 'figures']) {
    assert.deepEqual(raws(`[@k, the ${word} of Japan, 2018]`), [], word);
    assert.deepEqual(raws(`[@k, the PISA 2018 ${word}]`), [], word);
  }
});
