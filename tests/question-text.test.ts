// tests/question-text.test.ts — the words of every question the engine can
// build, as the question dialog gets them.
//
// The dialog draws a line break inside a description as a replacement
// character, and the session that passes a question on may complete a sentence
// that was cut, which the capture hook then denies. So no part of a question
// holds a control character or a line break, and pensmith's own sentences are
// short enough to be issued whole.

import test from 'node:test';
import assert from 'node:assert/strict';
import { ackQuestion, gptzeroConsentQuestion, questionFor, type BuiltQuestion } from '../bin/lib/actions/show.js';
import type { GateRecord } from '../bin/lib/gates.js';
import { candidatesWaiting, exportWaiting, outlineWaiting, repairWaiting, replacementWaiting, scopesWaiting } from './lib/paper-stages.js';

/** Every text of a question the dialog shows. */
const parts = (q: BuiltQuestion): string[] => [q.ask.question, q.ask.header, ...q.ask.options.flatMap((o) => [o.label, o.description])];

/** Each gate's question, and the two no gate record carries yet, built from facts around `word`. */
async function everyQuestion(word: (what: string) => string): Promise<Array<[string, BuiltQuestion]>> {
  const titles = [word('Introduction'), word('Methods'), word('Results')];
  const key = (k: string): string => word(k).replace(/ /g, '');
  const outline = (await outlineWaiting(titles)).record;
  const records: Array<[string, GateRecord]> = [
    ['outline', outline],
    ['outline replaced', (await replacementWaiting(titles)).record],
    ['outline table', { ...outline, args: { ...outline.args, table: true } }],
    ['two scopes', (await scopesWaiting([word('Tides'), word('Deltas')])).record],
    ['five scopes', (await scopesWaiting(['a', 'b', 'c', 'd', 'e'].map(word))).record],
    ['sources', (await candidatesWaiting([key('wu2017'), key('li2018')], word('A study'))).record],
    ['sources, none recommended', (await candidatesWaiting([key('wu2017')], word('A study'), [])).record],
    ['repair', (await repairWaiting(key('a2020'), key('b2021'))).record],
    ['export', (await exportWaiting('docx', [key('a2020')])).record],
  ];
  const warned = (await exportWaiting('md')).record;
  records.push(['export with warnings', {
    ...warned,
    shown: {
      ...warned.shown!,
      extra: {
        ...warned.shown!.extra,
        warnings: [word('A quotation was not checked.')],
        issues: { claims_not_judged: 4, plagiarism_not_checked: 2, plagiarism_quotations_only: true, quotations_not_checked: 1, orphan_claims: 1 },
      },
    },
  }]);
  const built = records.map(([name, record]): [string, BuiltQuestion] => {
    const q = questionFor(record);
    assert.ok(q, name);
    return [name, q];
  });
  built.push(['GPTZero consent', gptzeroConsentQuestion({ ref: 'gptzero-consent-0123456789ab', words: 2400 })]);
  built.push(['retraction', ackQuestion({ ref: 'ack-12-0123456789ab', section: 12, key: key('doe2019'), notice: word('Retracted.') })]);
  return built;
}

test('no part of any question holds a control character or a line break, whatever its facts hold', async () => {
  const hostile = (what: string): string => `${what}\nsecond\r\nline\u2028and\u2029more\u0007\u0085\ttail`;
  for (const [name, q] of await everyQuestion(hostile)) {
    for (const part of parts(q)) assert.doesNotMatch(part, /[\p{Cc}\p{Zl}\p{Zp}]/u, `${name}: ${JSON.stringify(part)}`);
  }
});

test('for an ordinary paper no question has a sentence cut short', async () => {
  for (const [name, q] of await everyQuestion((what) => what)) {
    for (const part of parts(q)) assert.ok(!part.includes('…'), `${name}: ${part}`);
  }
});

test('the facts of a first description stay apart: titles and scopes are numbered and joined, facts are sentences', async () => {
  const first = new Map((await everyQuestion((what) => what)).map(([name, q]) => [name, q.ask.options[0]!.description]));
  assert.equal(first.get('outline'), '1. Introduction; 2. Methods; 3. Results');
  assert.equal(first.get('two scopes'), '1. Tides; 2. Deltas');
  assert.equal(first.get('five scopes'), '1. a; 2. b; 3. c; 4. d; 5. e. To take a scope past the third, type its number.');
  assert.equal(first.get('sources'), '2 found, 2 recommended by the source evaluator. Recommended: wu2017, li2018. To keep others, type their ids with commas between them.');
  assert.equal(first.get('repair'), 'Old key: a2020. New key: b2021.');
  assert.equal(first.get('export'), 'Format: docx. Blocking problems: 0. 1 claim is not supported by the source it cites.');
});
