// tests/lib/research-queries-generator.ts — the scripted model for
// tests/research-queries.test.ts, loaded into the CLI process with
// `node --import`: the topic disambiguator proposes two scopes, the first of
// three queries, so that without --yolo the author is asked which to search.
// The first query has a recorded answer from Crossref and OpenAlex (no
// works); the others have none. RESEARCH_QUERIES_FIRST, when set, replaces
// the first query (a query Crossref answers with works, so that the
// candidates are asked about too). The source evaluator keeps every
// candidate it is shown.
//
// Not a test file (the runner collects only *.test.ts).

import { installScriptedModel } from './scripted-model.js';
import { fencedBlocks } from './fence.js';

export const QUERIES = [
  process.env['RESEARCH_QUERIES_FIRST'] ?? 'a topic no recorded registry answers',
  'second query nobody recorded',
  'third query nobody recorded',
];

installScriptedModel((req, step) => {
  if (step === 'research') {
    return { scopes: [{ label: 'three queries', queries: QUERIES }, { label: 'another reading', queries: ['another reading nobody recorded'] }] };
  }
  if (step === 'evaluate') {
    const block = fencedBlocks(req.system).find((b) => b.includes('"id"'));
    const shown = block ? (JSON.parse(block) as Array<{ id: string }>) : [];
    return { verdicts: shown.map((c) => ({ id: c.id, keep: true, reason: 'in scope' })) };
  }
  return undefined;
});
