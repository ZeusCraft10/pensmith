// tests/drafter-input.test.ts — the drafter's input is checked as it is sent.
//
// The old check ran on constants ({planPath, sources: [], wordTarget: 300})
// while the prompt was built from other values, so it could never fail. Now
// the prompt is rendered from the one object that is checked: no field the
// schema lacks, and no source the section's PLAN.md does not assign.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fc from 'fast-check';
import {
  assertDrafterInput,
  draftProblems,
  renderDrafterPrompt,
  SectionDraftSchema,
  type DrafterInput,
} from '../bin/lib/drafter-input.js';
import { checkModelJson } from '../bin/lib/schemas/model-json.js';
import { readFileSync } from 'node:fs';
import { FENCE_CLOSE, FENCE_OPEN } from './lib/fence.js';

const INPUT: DrafterInput = {
  section: { number: 2, slug: 'background', title: 'Background', purpose: 'Set out the prior work.', depends_on: [], word_target: 600 },
  paper: { title: 'A Paper', thesis: 'A thesis.' },
  brief: '## Brief\n\nCover the prior work.',
  voice: 'formal',
  sources: [{ citekey: 'vaswani2017', title: 'Attention Is All You Need', authors: ['Vaswani, Ashish'], year: 2017 }],
};

test('drafter input: the exact shape is accepted and rendered, with its sources fenced', () => {
  assert.doesNotThrow(() => assertDrafterInput(INPUT, ['vaswani2017']));
  const prompt = renderDrafterPrompt(INPUT, ['vaswani2017']);
  assert.match(prompt, /"citekey": "vaswani2017"/);
  assert.match(prompt, /Attention Is All You Need/);
  assert.match(prompt, /Set out the prior work\./);
  assert.doesNotMatch(prompt, /\{\{\w+\}\}/, 'every placeholder is filled');
});

test('drafter input: a source the section was not assigned is refused, before anything is rendered', () => {
  assert.throws(() => assertDrafterInput(INPUT, ['devlin2018']), /vaswani2017 is not one the section's PLAN\.md assigns/);
  assert.throws(() => renderDrafterPrompt(INPUT, []), /not one the section's PLAN\.md assigns/);
  const twice = { ...INPUT, sources: [INPUT.sources[0]!, INPUT.sources[0]!] };
  assert.throws(() => assertDrafterInput(twice, ['vaswani2017']), /listed twice/);
});

test('drafter input: a missing field, or a source field the schema lacks, is refused', () => {
  const noBrief: Partial<DrafterInput> = { ...INPUT };
  delete noBrief.brief;
  assert.throws(() => assertDrafterInput(noBrief, ['vaswani2017']), /brief/);
  const withDoi = { ...INPUT, sources: [{ ...INPUT.sources[0]!, doi: '10.1/x' }] };
  assert.throws(() => assertDrafterInput(withDoi, ['vaswani2017']), /doi/);
});

test('drafter input: property — any extra top-level key is refused', () => {
  const EXTRA_KEYS = ['cwd', 'env', 'fullSourcePool', 'paperDir', 'sessionId', 'allSections', 'planPath'];
  fc.assert(
    fc.property(fc.constantFrom(...EXTRA_KEYS), (extraKey) => {
      assert.throws(() => assertDrafterInput({ ...INPUT, [extraKey]: 'injected' }, ['vaswani2017']), new RegExp(extraKey));
    }),
    { numRuns: EXTRA_KEYS.length },
  );
});

test('draft problems: keys outside the section\'s sources, citations typed as text, broken brackets, an empty draft', () => {
  const ok = { draft: 'Attention replaced recurrence [@vaswani2017, p. 2].', gaps: [] };
  assert.deepEqual(draftProblems(ok, ['vaswani2017']), []);
  assert.match(draftProblems({ draft: 'It works [@vaswani2017; @devlin2018].', gaps: [] }, ['vaswani2017']).join(), /devlin2018/);
  assert.match(draftProblems({ draft: 'As @devlin2018 shows, it works.', gaps: [] }, ['vaswani2017']).join(), /devlin2018/, 'a narrative citation counts');
  assert.match(draftProblems({ draft: 'It works [@vaswani2017].', gaps: [] }, []).join(), /it has none/);
  assert.match(draftProblems({ draft: 'It works (Vaswani et al., 2017).', gaps: [] }, ['vaswani2017']).join(), /as text/);
  assert.match(draftProblems({ draft: 'It works, see doi:10.48550/arXiv.1706.03762.', gaps: [] }, ['vaswani2017']).join(), /as text/);
  assert.match(draftProblems({ draft: 'It works [@ vaswani2017].', gaps: [] }, ['vaswani2017']).join(), /not a citation that can be read/);
  // A second key inside one citation, which the export neither renders nor lists.
  const twoInOne = draftProblems({ draft: 'It works [@vaswani2017, @devlin2018].', gaps: [] }, ['vaswani2017', 'devlin2018']);
  assert.equal(twoInOne.length, 1, twoInOne.join('\n'));
  assert.match(twoInOne[0]!, /"\[@vaswani2017, @devlin2018\]" holds a second key, @devlin2018, inside one citation.*\[@a; @b\]/);
  // The same after a bracket inside the citation's brackets.
  const afterBracket = draftProblems({ draft: 'It works [@vaswani2017, p. 3 [emphasis added], and @devlin2018].', gaps: [] }, ['vaswani2017', 'devlin2018']);
  assert.equal(afterBracket.length, 1, afterBracket.join('\n'));
  assert.match(afterBracket[0]!, /holds a second key, @devlin2018, inside one citation.*\[@a; @b\]/);
  assert.deepEqual(draftProblems({ draft: '\n  \n', gaps: [] }, ['vaswani2017']), ['the draft is empty']);
  // A draft that cites none of the section's sources fails verify, so it is sent back here.
  assert.match(draftProblems({ draft: 'Attention suffices for translation.', gaps: [] }, ['vaswani2017']).join(), /cites none of this section's sources \(vaswani2017\)/);
  assert.match(draftProblems({ draft: 'It works [@devlin2018].', gaps: [] }, ['vaswani2017']).join(), /cites none of this section's sources/);
  assert.deepEqual(draftProblems({ draft: 'The argument in brief.', gaps: [] }, []), [], 'a section with no sources may cite none');
});

test('draft problems: a code fence Pandoc does not read is named, with the fence to write', () => {
  const draft = (fence: string, close = '```'): { draft: string; gaps: [] } => ({ draft: `Attention replaced recurrence [@vaswani2017].\n\n${fence}\nx <- lru_cache(y)\n${close}\n`, gaps: [] });
  for (const [typed, write] of [
    ['```{r}', '```r'], ['```{r setup, include=FALSE}', '```r'], ['```{python}', '```python'], ['```python title="islands.py"', '```python'],
    ['```js filename', '```js'], ['```{=latex}', '```latex'], ['```}', '```'], ['  ```{r}', '```r'], ['- ```{r}', '```r'], ['> ```{r}', '```r'],
  ] as const) {
    const problems = draftProblems(draft(typed), ['vaswani2017']);
    assert.equal(problems.length, 1, `${typed}: ${problems.join('\n')}`);
    assert.ok(problems[0]!.startsWith('line 3\'s ```') && problems[0]!.includes('is not a code fence'), problems[0]);
    assert.ok(problems[0]!.includes(`write ${write}`), problems[0]);
  }
  assert.match(draftProblems(draft('~~~{r}', '~~~'), ['vaswani2017']).join(), /write ~~~r/);
  // Pandoc reads an escaped closing brace as part of the last value, so the braces never close.
  for (const typed of ['```{k=v\\}', '```python {k=v\\}']) {
    const problems = draftProblems(draft(typed), ['vaswani2017']);
    assert.equal(problems.length, 1, `${typed}: ${problems.join('\n')}`);
    assert.ok(problems[0]!.startsWith('line 3\'s ```'), problems[0]);
  }
  // Where the fence may or may not open a block (Pandoc reads one for the first two), it says only that it may not.
  for (const typed of ['```{#1}', '```{.r\n.numberLines}', '```{.1}']) {
    const [problem] = draftProblems(draft(typed), ['vaswani2017']);
    assert.ok(problem?.includes('may not be a code fence Pandoc reads, so the lines under it may be no code block'), `${typed}: ${problem}`);
  }
  // An escaped backslash before the brace closes it.
  assert.deepEqual(draftProblems(draft('```{k=v\\\\}'), ['vaswani2017']), []);
  assert.deepEqual(draftProblems(draft('````\n```{k=v\\}', '```\n````'), ['vaswani2017']), []);
  // What it says to write is a fence.
  for (const fence of ['```', '```r', '```{.r}', '```{.r .numberLines}', '``` python']) assert.deepEqual(draftProblems(draft(fence), ['vaswani2017']), [], fence);
  // A chunk typed inside a code block is code, and so is a span on one line.
  assert.deepEqual(draftProblems(draft('````\n```{r}', '```\n````'), ['vaswani2017']), []);
  assert.deepEqual(draftProblems({ draft: '```{r}``` opens a chunk [@vaswani2017].', gaps: [] }, ['vaswani2017']), []);
});

test('the section-drafter prompt\'s own example is a draft the schema and the checks accept', () => {
  const text = readFileSync(new URL('../templates/prompts/section-drafter.md', import.meta.url), 'utf8');
  const example = /```json\n([\s\S]*?)\n```/.exec(text)?.[1];
  assert.ok(example, 'the prompt has a JSON example');
  const checked = checkModelJson(SectionDraftSchema, JSON.parse(example));
  assert.ok(checked.ok, JSON.stringify(checked));
  assert.deepEqual(draftProblems(checked.value, ['smith2020', 'lee2021']), []);
});

test('drafter: a draft that names the tool or echoes the data marker is sent back', () => {
  for (const extra of [
    'As pensmith requires, every claim is checked.',
    FENCE_OPEN,
    FENCE_CLOSE,
  ]) {
    const problems = draftProblems({ draft: `Barrages trap sediment [@a].\n\n${extra}\n`, gaps: [] }, ['a']);
    assert.ok(problems.some((p) => /trace|tool|marker/i.test(p)), `${extra}: ${problems.join('\n')}`);
  }
  assert.deepEqual(draftProblems({ draft: 'Barrages trap sediment [@a].\n', gaps: [] }, ['a']), []);
});

test('drafter: a draft that names a path in the paper folder is sent back, as the export would refuse it', () => {
  const problems = draftProblems({ draft: 'Barrages trap sediment [@a], as .paper/notes.md records.\n', gaps: [] }, ['a']);
  assert.ok(problems.some((p) => /trace/i.test(p) && p.includes('.paper/notes.md')), problems.join('\n'));
});

test("drafter: a word such as untrusted_data is the paper's own, not the data marker", () => {
  const draft = 'Taint tracking marks each untrusted_data flow and each UNTRUSTED_DATA sink [@a].\n';
  assert.deepEqual(draftProblems({ draft, gaps: [] }, ['a']), []);
});

test('drafter: a statistic is not sent back as a reference list, and a typed reference list is told how to write text that only looks like one', () => {
  const stat = draftProblems({ draft: 'Age, mean (SD), range: 34 (8), 21–60 years [@a].\n', gaps: [] }, ['a']);
  assert.deepEqual(stat, []);
  const list = draftProblems({ draft: 'Barrages trap sediment [@a].\n\n## References\n\n- Smith, John. Ghost Title. Phantom Press, 2020.\n', gaps: [] }, ['a']).join('\n');
  assert.match(list, /types a reference list, "## References"; leave it out/);
  assert.match(list, /write a backslash before its opening bracket, `\\\(`, or before the full stop after the first words of the item, `Group A\\\.`/);
});
