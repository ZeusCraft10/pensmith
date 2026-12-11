// tests/lib/trap-generator.ts — a model that must never be asked, loaded into
// the CLI process with `node --import` (tests/tier1-refusal.test.ts).
//
// It stands where the provider would. A call reaching it is the failure the
// test is looking for: it leaves a line in the file PENSMITH_TRAP_LOG names,
// which the test checks was never written, and throws.
//
// Not a test file (the runner collects only *.test.ts).

import { appendFileSync } from 'node:fs';
import { _setGeneratorForTest } from '../../bin/lib/anthropic.js';
import type { GenerateRequest } from '../../bin/lib/generator.js';

_setGeneratorForTest({
  async generate(req: GenerateRequest) {
    const file = process.env['PENSMITH_TRAP_LOG'];
    if (file) appendFileSync(file, `${JSON.stringify({ model: req.model, user: req.messages.at(-1)?.content.slice(0, 80) ?? '' })}\n`);
    throw new Error('a model call was made: the trap generator was asked');
  },
});
