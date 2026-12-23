// tests/research-answers.test.ts — what is wrong with the scopes a model proposes.
//
// A scope is chosen by its label in the question and by its place in the list
// in the log, so two scopes that read alike could not be told apart. Every
// label that is given more than once is named, each in a problem of its own.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { holdsNonText } from '../bin/lib/printable.js';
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
  const first = 'a" and "b';
  const second = 'b';
  assert.ok(repeats(first).includes(JSON.stringify(second)), 'the second label\'s quoted form is inside the first one\'s problem');
  assert.deepEqual(scopeProblems(scopes(first, first, second, second)), [repeats(first), repeats(second)]);
});

const unusable = (label: string): string =>
  `the scope label ${JSON.stringify(label)} must start with a letter or a digit`;

test('a label that starts with a dash of any kind, a space, a bracket or a quotation mark is a problem, since it cannot be typed as a choice', () => {
  for (const label of ['-partial-discharge', '--sf6', '\u2013sf6-alternatives', '\u2014sf6', '\u2212sf6', ' sf6', '(sf6)', '[sf6]', '"sf6"', '\u201csf6\u201d', '']) {
    assert.deepEqual(scopeProblems(scopes(label, 'b')), label === '' ? [] : [unusable(label)], JSON.stringify(label));
  }
});

test('a label that starts with a letter or digit, in any script, is taken, whatever else it holds', () => {
  assert.deepEqual(scopeProblems(scopes('sf6 with space', '2nd reading', '\u00c9lectricit\u00e9, again', '\u6c14\u4f53 insulation', 'a-b')), []);
});

test('an unusable label and a repeated one are each named', () => {
  assert.deepEqual(scopeProblems(scopes('-a', 'b', 'b')), [unusable('-a'), repeats('b')]);
});

test('a label with a character that is not text is written as an escape in its problem, so the line sent back to the model and shown to the user holds only text', () => {
  // A zero-width space, a C1 control (U+009B is a terminal's escape introducer), DEL and a line separator:
  // JSON.stringify leaves each of them as it is.
  assert.deepEqual(scopeProblems(scopes('\u200bfoo', 'b')), ['the scope label "\\u200bfoo" must start with a letter or a digit']);
  for (const [label, written] of [['dup\u009b', 'dup\\u009b'], ['dup\u007f', 'dup\\u007f'], ['dup\u2028', 'dup\\u2028'], ['dup\u200b', 'dup\\u200b']] as const) {
    const problems = scopeProblems(scopes(label, label));
    assert.deepEqual(problems, [`more than one scope is labelled "${written}"; give each scope a label of its own`]);
    assert.equal(holdsNonText(problems.join('\n')), false, JSON.stringify(problems));
  }
});
