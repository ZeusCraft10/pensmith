// tests/lib/scripted-model.test.ts — the scripted model reads the works a
// request shows only when it logs the request.
//
// worksShown parses every fenced JSON array of a request and reads each
// element's citekey; an array holding null is one it cannot read. That
// reading is for the log (PENSMITH_JOURNEY_LOG). A run that names no log
// (most scripted CLI tests) is answered without it: a paper whose
// CITATIONS.bib title is `[null]` puts that array, fenced, in Pass 2's
// request, and Pass 2 then records the scripted verdict, not a model error.

import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _setGeneratorForTest, complete } from '../../bin/lib/anthropic.js';
import { FENCE_CLOSE, FENCE_OPEN } from './fence.js';
import { installScriptedModel, modelCalls } from './scripted-model.js';

const ENV = ['PENSMITH_JOURNEY_LOG', 'PENSMITH_NO_LLM', 'PENSMITH_OFFLINE', 'ANTHROPIC_API_KEY'];
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  // complete() asks for a key before any model call; the scripted model never sends it.
  process.env['ANTHROPIC_API_KEY'] = 'sk-ant-scripted-not-sent';
});
afterEach(() => {
  _setGeneratorForTest(null);
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

const fenced = (json: string): string => `Judge the claim against this source.\n${FENCE_OPEN}\n${json}\n${FENCE_CLOSE}`;

/** One user turn `user` sent through the real complete(), for a paper of its own; the answer's text. */
async function ask(user: string): Promise<string> {
  const paperRoot = mkdtempSync(join(tmpdir(), 'pensmith-scripted-model-'));
  return (await complete({ system: '', messages: [{ role: 'user', content: user }], paperRoot })).text;
}

test('a call that is not logged is answered without reading the works it was shown', async () => {
  installScriptedModel(() => 'answered');
  assert.equal(await ask(fenced('[null]')), 'answered');
});

test('a call is logged, when a log is named, with its step, the works it was shown and its user turn', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'pensmith-scripted-model-log-')), 'requests.jsonl');
  assert.deepEqual(modelCalls(log), [], 'nothing is logged yet');
  process.env['PENSMITH_JOURNEY_LOG'] = log;
  installScriptedModel(() => 'answered');
  const user = fenced('[{"citekey":"smith2020","title":"A Work"},{"citekey":"lee2021","title":"Another"}]');
  assert.equal(await ask(user), 'answered');
  assert.deepEqual(modelCalls(log), [{ step: 'other', shown: ['smith2020', 'lee2021'], user }]);
});
