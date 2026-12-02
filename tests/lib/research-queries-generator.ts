// tests/lib/research-queries-generator.ts — the scripted model for
// tests/research-queries.test.ts, loaded into the CLI process with
// `node --import`: the topic disambiguator proposes one scope of three
// queries. The first has a recorded answer from Crossref and OpenAlex (no
// works); the other two have none.
//
// Not a test file (the runner collects only *.test.ts).

import { installScriptedModel } from './scripted-model.js';

export const QUERIES = ['a topic no recorded registry answers', 'second query nobody recorded', 'third query nobody recorded'];

installScriptedModel((_req, step) => (step === 'research' ? { scopes: [{ label: 'three queries', queries: QUERIES }] } : undefined));
