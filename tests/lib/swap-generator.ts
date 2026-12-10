// tests/lib/swap-generator.ts — the scripted model for a revise that answers
// with a swap (tests/revise-swap-quotation.test.ts), loaded into the CLI
// process with `node --import`.
//
// plan assigns the works the outline gives the section; write drafts one
// sentence citing the first work the drafter is shown; revise answers what
// PENSMITH_TEST_REVISE names: `swap:<citekey>` or `remove`.
//
// Not a test file (the runner collects only *.test.ts).

import { installScriptedModel, requestText, worksShown } from './scripted-model.js';

installScriptedModel((req, step) => {
  if (step === 'plan') {
    const m = /"outline_sources":(\[[^\]]*\])/.exec(req.system);
    if (!m) throw new Error('swap: the plan request shows no outline_sources');
    const keys = JSON.parse(m[1]!) as string[];
    return {
      assigned_sources: keys,
      claims: [{ claim: 'What the cited work reports.', sources: keys }],
      brief: 'Summarise what the cited work reports, for a general academic reader, in a few careful sentences that cite only the assigned sources.',
      voice: 'plain',
    };
  }
  if (step === 'write') {
    const [key] = worksShown(req).keys();
    if (!key) throw new Error('swap: the drafter was shown no work');
    return { draft: `This section rests on one work [@${key}].\n`, gaps: [] };
  }
  if (step === 'revise') {
    const flagged = /^- Citekey: (\S+)$/m.exec(requestText(req, { system: false }))?.[1];
    if (!flagged) throw new Error('swap: the revise request names no flagged citation');
    const answer = process.env['PENSMITH_TEST_REVISE'] ?? '';
    const replacement = answer.startsWith('swap:') ? answer.slice('swap:'.length) : null;
    if (replacement === null && answer !== 'remove') throw new Error(`swap: PENSMITH_TEST_REVISE is "${answer}", not swap:<citekey> or remove`);
    return {
      action: replacement === null ? 'remove' : 'swap',
      flagged_citekey: flagged,
      replacement_citekey: replacement,
      rationale: replacement === null ? 'No source supports the sentence.' : 'The replacement covers the same topic.',
      patch: { before_excerpt: `[@${flagged}]`, after_excerpt: replacement === null ? '' : `[@${replacement}]` },
    };
  }
  return undefined;
});
