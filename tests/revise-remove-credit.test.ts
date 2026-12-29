// tests/revise-remove-credit.test.ts — `revise` removing a quotation that is
// credited through a note, a source line or an introduction.
//
// The repair edits the author's own prose. A note's mark stands after the full
// stop, so a span that ran from the quotation to its credit took the next
// sentence with it; an introduction that ends in a comma and the dash of a
// source line stayed behind, broken. Each draft below is repaired both ways (a
// quotation the source does not hold, and a key that failed) and compared with
// the exact text expected, and what the person was shown is compared with what
// left the draft.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderPass1VerdictRow, renderPass3VerdictRow } from '../bin/lib/verify/verdict-rows.js';
import { draftOf, revise, seed } from './lib/revise-fixture.js';

const K = 'numpy-braced';
const B = 'higgs-mass';
const W = 'the reefs of the northern shore are dying faster than anyone had expected';
const Q = `“${W}”`;
const NOTE = `[^1]: [@${K}, p. 3].\n`;
const BOTH = `[^1]: [@${K}; @${B}, p. 3].\n`;
const OLD = 'The matter is old.';
const NEXT = 'This is contested.';

interface Row {
  name: string;
  draft: string;
  /** The draft after the repair of a quotation the source does not hold. */
  after: string;
  /** After the repair of a key that failed, where that differs. */
  failed?: string;
  /** The passages that leave the draft, in order. */
  gone: string[];
  /** The other cited work was found to hold the quotation. */
  foundInOther?: true;
}

const note = (name: string, sentence: string, gone: string, def = NOTE): Row => ({
  name,
  draft: `${OLD} ${sentence} ${NEXT}\n\n${def}`,
  after: `${OLD} ${NEXT}\n`,
  gone: [gone, def.trimEnd()],
});

/** A block quotation between two paragraphs, with what introduces it or follows it. */
const block = (name: string, before: string, after: string, gone: string[], def = ''): Row => ({
  name,
  draft: `${OLD}\n\n${before}> ${W}${after}\n\n${NEXT}\n${def === '' ? '' : `\n${def}`}`,
  after: `${OLD}\n\n${NEXT}\n`,
  gone: def === '' ? gone : [...gone, def.trimEnd()],
});

const sourceLine = (name: string, line: string, def = ''): Row =>
  block(name, '', `\n\n${line}`, [`> ${W}`, line], def);

const ROWS: Row[] = [
  note('a mark after the full stop', `Smith wrote ${Q}.[^1]`, `Smith wrote ${Q}.[^1]`),
  note('a mark before the full stop', `Smith wrote ${Q}[^1].`, `Smith wrote ${Q}[^1].`),
  note('the full stop inside the marks', `Smith wrote “${W}.”[^1]`, `Smith wrote “${W}.”[^1]`),
  note('a question inside the marks', `Smith asked “${W}?”[^1]`, `Smith asked “${W}?”[^1]`),
  {
    name: 'an inline note',
    draft: `${OLD} Smith wrote ${Q}.^[[@${K}, p. 3].] ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`Smith wrote ${Q}.^[[@${K}, p. 3].]`],
  },
  {
    name: 'two marks in a row',
    draft: `${OLD} Smith wrote ${Q}.[^1][^2] ${NEXT}\n\n${NOTE}\n[^2]: A remark on the survey.\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`Smith wrote ${Q}.[^1][^2]`, NOTE.trimEnd(), '[^2]: A remark on the survey.'],
  },
  {
    name: 'a mark that is used elsewhere as well',
    draft: `${OLD}[^1] Smith wrote ${Q}.[^1] ${NEXT}\n\n${NOTE}`,
    after: `${OLD}[^1] ${NEXT}\n\n${NOTE}`,
    failed: `${OLD} ${NEXT}\n`,
    gone: [`Smith wrote ${Q}.[^1]`],
  },
  {
    name: 'a quotation that ends its paragraph',
    draft: `${OLD} Smith wrote ${Q}.[^1]\n\n${NEXT}\n\n${NOTE}`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: [`Smith wrote ${Q}.[^1]`, NOTE.trimEnd()],
  },
  note('a sentence that goes on after the mark', `Smith wrote “${W}.”[^1] and left it there.`, `Smith wrote “${W}.”[^1] and left it there.`),
  {
    name: 'a citation in brackets after a stop inside the marks',
    draft: `${OLD} Smith wrote “${W}.” [@${K}, p. 3] ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`Smith wrote “${W}.” [@${K}, p. 3]`],
  },
  {
    name: 'a citation in brackets after the full stop',
    draft: `${OLD} Smith wrote ${Q}. [@${K}, p. 3] ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`Smith wrote ${Q}. [@${K}, p. 3]`],
  },
  block('a comma after a narrative key', `As @${K} writes,\n\n`, '', [`As @${K} writes,`, `> ${W}`]),
  block('a comma after a citation, in a paragraph of its own', `In the words of Smith [@${K}, p. 3],\n\n`, '',
    [`In the words of Smith [@${K}, p. 3],`, `> ${W}`]),
  {
    name: 'a comma introduction that shares its paragraph',
    draft: `${OLD} In the words of Smith [@${K}, p. 3],\n\n> ${W}\n\n${NEXT}\n`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: [`In the words of Smith [@${K}, p. 3],`, `> ${W}`],
  },
  block('a comma and a note', 'Smith puts it so,[^1]\n\n', '', ['Smith puts it so,[^1]', `> ${W}`], NOTE),
  {
    name: 'an introduction credited through the note of the sentence before it',
    draft: `${OLD}[^1] He wrote,\n\n> ${W}\n\n${NEXT}\n\n${NOTE}`,
    after: `${OLD}[^1]\n\n${NEXT}\n\n${NOTE}`,
    failed: `${OLD}\n\n${NEXT}\n`,
    gone: ['He wrote,', `> ${W}`],
  },
  {
    name: 'an inline quotation introduced after another sentence and its note',
    draft: `${OLD}[^1] He wrote,\n\n${Q}.\n\n${NEXT}\n\n${NOTE}`,
    after: `${OLD}[^1]\n\n${NEXT}\n\n${NOTE}`,
    failed: `${OLD}\n\n${NEXT}\n`,
    gone: ['He wrote,', `${Q}.`],
  },
  {
    name: 'a comma line that introduces nothing stays',
    draft: `However,\n\n> ${W} [@${K}, p. 3]\n\n${NEXT}\n`,
    after: `However,\n\n${NEXT}\n`,
    gone: [`> ${W} [@${K}, p. 3]`],
  },
  sourceLine('a source line with three hyphens', `--- [@${K}, p. 3]`),
  sourceLine('a source line with two hyphens', `-- [@${K}, p. 3]`),
  sourceLine('a source line with an em dash', `— [@${K}, p. 3]`),
  sourceLine('a source line with an en dash', `– [@${K}, p. 3]`),
  sourceLine('a source line with a typed reference', `&mdash; [@${K}, p. 3]`),
  sourceLine('a source line that names the author', `--- Smith [@${K}, p. 3]`),
  sourceLine('a source line that names the author and the work', `— Jane Smith, *The reefs of the north* [@${K}].`),
  sourceLine('a source line credited through a note', '— Jane Smith[^1]', NOTE),
  {
    name: 'a source line inside the block',
    draft: `${OLD}\n\n> ${W}\n>\n> --- Smith [@${K}, p. 3]\n\n${NEXT}\n`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: [`> ${W}\n>\n> --- Smith [@${K}, p. 3]`],
  },
  {
    name: 'a dash line that is the author’s own sentence keeps its words',
    draft: `> ${W}\n\n— and that was never checked by anyone [@${K}].\n`,
    after: '— and that was never checked by anyone.\n',
    gone: [`> ${W}`, `[@${K}]`],
  },
  {
    name: 'another work holds it: a note',
    draft: `${OLD} Smith wrote ${Q}.[^1] ${NEXT}\n\n${BOTH}`,
    after: `${OLD} Smith wrote ${Q}.[^1] ${NEXT}\n\n[^1]: [@${B}, p. 3].\n`,
    gone: [],
    foundInOther: true,
  },
  {
    name: 'another work holds it: a source line',
    draft: `> ${W}\n\n--- Smith [@${K}; @${B}]\n`,
    after: `> ${W}\n\n--- Smith [@${B}]\n`,
    gone: [],
    foundInOther: true,
  },
  {
    name: 'another work holds it: a comma introduction',
    draft: `As both say [@${K}; @${B}],\n\n> ${W}\n`,
    after: `As both say [@${B}],\n\n> ${W}\n`,
    gone: [],
    foundInOther: true,
  },
];

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** What a repair must not leave behind. */
function assertNoLeftover(text: string): void {
  const labels = (re: RegExp): string[] => [...new Set([...text.matchAll(re)].map((m) => m[1]!))].sort();
  assert.deepEqual(labels(/^\[\^([^\]]+)\]:/gm), labels(/(?<!^)\[\^([^\]]+)\]/gm), 'each mark has its definition and each definition a mark');
  assert.doesNotMatch(text, /^\[\^[^\]]+\]:[^\p{L}\p{N}\n]*$/mu, 'no empty note');
  assert.doesNotMatch(text, /\^\[[^\p{L}\p{N}\]]*\]/u, 'no empty inline note');
  assert.doesNotMatch(text, /^[>\s]*(?:-{2,3}|—|–|&mdash;)\s*$/m, 'no lone dash line');
  assert.doesNotMatch(text, / [,.]/, 'no space before a comma or a full stop');
}

const misquoted = (foundInOther?: true): string[] => ['## Pass-3', '',
  renderPass3VerdictRow(K, W.slice(0, 40), 'NOT_FOUND', 0, 'quote not found word for word in the OA PDF'),
  ...(foundInOther ? [renderPass3VerdictRow(B, W.slice(0, 40), 'OK', 1, 'quote found word for word')] : [])];
const failedKey = (): string[] => ['## Pass-1', '', renderPass1VerdictRow(K, 'FABRICATED', 0, 0, 'no registry holds DOI 10.1038/x')];

const REMOVE = JSON.stringify({
  action: 'remove', flagged_citekey: K, replacement_citekey: null, rationale: 'the quotation is not in the source',
  patch: { before_excerpt: `[@${K}]`, after_excerpt: '' },
});

for (const row of ROWS) {
  test(`removing a misquotation: ${row.name}`, async () => {
    const root = seed(row.draft, misquoted(row.foundInOther));
    const { res, shown } = await revise(root, REMOVE);
    assert.equal(res.accepted, true, res.message);
    assert.equal(draftOf(root), row.after);
    assertNoLeftover(row.after);
    // The person saw exactly the passages that left, whole.
    if (row.gone.length > 0) assert.equal(shown[0]!.p.patch.before_excerpt, row.gone.map(oneLine).join('\n'));
  });

  if (row.foundInOther) continue;
  test(`removing what a failed key was quoted for: ${row.name}`, async () => {
    const root = seed(row.draft, failedKey());
    const { res, shown } = await revise(root, REMOVE);
    assert.equal(res.accepted, true, res.message);
    assert.equal(draftOf(root), row.failed ?? row.after);
    assertNoLeftover(row.failed ?? row.after);
    for (const passage of row.gone) assert.ok(shown[0]!.p.patch.before_excerpt.includes(oneLine(passage)), `shown: ${passage}`);
  });
}
