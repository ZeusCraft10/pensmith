// tests/lib/costly-drafter.ts — a drafter that takes its time and reports a
// heavy usage, for the tests of the cost cap that run the real CLI
// (tests/cost-cap.test.ts), loaded into the CLI process with `node --import`.
//
// Every model call waits COSTLY_DELAY_MS (default 300), then answers a short
// draft that cites nothing, with the usage COSTLY_IN and COSTLY_OUT name
// (default 2000 input and 40000 output tokens). Every model call still goes
// through the real complete() (cost cap, ledger, structured-output checks), as
// with tests/lib/scripted-model.ts.
//
// It is a preload and exports nothing: importing it would put the drafter in
// place in the importing process too.
//
// Not a test file (the runner collects only *.test.ts).

import { _setGeneratorForTest } from '../../bin/lib/anthropic.js';

/** `name`'s value as a whole number of 0 or more, or `fallback` when it is not set. */
function count(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`costly drafter: ${name} is "${raw}", not a whole number`);
  return n;
}

const delayMs = count('COSTLY_DELAY_MS', 300);
const inputTokens = count('COSTLY_IN', 2_000);
const outputTokens = count('COSTLY_OUT', 40_000);

_setGeneratorForTest({
  async generate(req) {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    return {
      text: JSON.stringify({ draft: 'A short draft that cites nothing, because this section has no sources assigned to it.\n', gaps: [] }),
      model: req.model,
      stop: 'complete',
      stopReason: 'end_turn',
      usage: [{ model: req.model, inputTokens, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }],
    };
  },
});
