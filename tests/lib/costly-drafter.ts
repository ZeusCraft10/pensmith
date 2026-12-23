// tests/lib/costly-drafter.ts — a drafter that takes its time and reports a
// heavy usage, for the tests of the cost cap that run the real CLI
// (tests/cost-cap.test.ts), loaded into the CLI process with `node --import`.
//
// Every model call waits 300 ms, then answers a short draft that cites
// nothing, with a usage of 2,000 input and 40,000 output tokens. Every model
// call still goes through the real complete() (cost cap, ledger,
// structured-output checks), as with tests/lib/scripted-model.ts.
//
// It is a preload and exports nothing: importing it would put the drafter in
// place in the importing process too.
//
// Not a test file (the runner collects only *.test.ts).

import { _setGeneratorForTest } from '../../bin/lib/anthropic.js';

const delayMs = 300;
const inputTokens = 2_000;
const outputTokens = 40_000;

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
