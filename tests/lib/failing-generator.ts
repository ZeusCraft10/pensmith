// tests/lib/failing-generator.ts — a model whose every call fails, loaded into
// the CLI process with `node --import` (tests/umbrella-failures.test.ts).
//
// It fails the way the Anthropic transport does when the provider cannot be
// reached: a GenerationError with exit code 1.
//
// Not a test file (the runner collects only *.test.ts).

import { _setGeneratorForTest } from '../../bin/lib/anthropic.js';
import { GenerationError } from '../../bin/lib/generator.js';

_setGeneratorForTest({
  async generate() {
    throw new GenerationError('LLM_FAILED', 'the Anthropic request failed: the provider could not be reached', 1);
  },
});
