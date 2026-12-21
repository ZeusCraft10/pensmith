// tests/research-answers.test.ts — what is wrong with the scopes a model proposes.
//
// A scope is chosen by its label in the question and by its place in the list
// in the log, so two scopes that read alike could not be told apart. Every
// label that is given more than once is named, each in a problem of its own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scopeProblems, type ScopesAnswer } from '../bin/lib/research-answers.js';

/** Scopes with these labels, in this order, each with a query. */
const scopes = (...labels: string[]): ScopesAnswer => ({ scopes: labels.map((label) => ({ label, queries: ['q'] })) });

const repeats = (label: string): string => `more than one scope is labelled ${JSON.stringify(label)}; give each scope a label of its own`;

test('labels that are all different are no problem', () => {
  assert.deepEqual(scopeProblems(scopes('a', 'b', 'c')), []);
});

test('a label given more than once is one problem, however many times it is given', () => {
  assert.deepEqual(scopeProblems(scopes('a', 'a', 'a')), [repeats('a')]);
});

test('each repeated label is named, in the order each was first repeated', () => {
  assert.deepEqual(scopeProblems(scopes('a', 'b', 'a', 'b', 'a')), [repeats('a'), repeats('b')]);
  assert.deepEqual(scopeProblems(scopes('b', 'a', 'a', 'b')), [repeats('a'), repeats('b')]);
});

test('a repeated label is named even when its quoted form is part of another repeated label\'s problem', () => {
  // The second label, quoted, is a piece of the first label's problem text, so
  // asking whether a problem already names it by looking for it there says yes.
  const first = 'x" and "y';
  const second = ' and "y';
  assert.ok(repeats(first).includes(JSON.stringify(second)), 'the second label\'s quoted form is inside the first one\'s problem');
  assert.deepEqual(scopeProblems(scopes(first, first, second, second)), [repeats(first), repeats(second)]);
});
