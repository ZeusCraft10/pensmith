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
import { findCitations } from '../bin/lib/citation-grammar.js';
import { withoutQuotations } from '../bin/lib/revise.js';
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

/** A sentence that goes whole, between two of the author's that stay. */
const stays = (name: string, gone: string, old = OLD): Row => ({
  name,
  draft: `${old} ${gone} ${NEXT}\n`,
  after: `${old} ${NEXT}\n`,
  gone: [gone],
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
  sourceLine('a source line in italics', `*— Jane Smith [@${K}, p. 3]*`),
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
  // A stop inside the closing mark ends the writer's sentence, as American
  // punctuation sets it: the sentence after the quotation is not part of it.
  stays('a stop inside the marks, then the next sentence', `According to @${K}, “${W}.”`),
  stays('a narrative key with a locator before straight marks', `@${K} [p. 3] wrote: "${W}."`),
  ...['!', '?', '…', '...'].map((stop) => stays(`${stop} inside the marks`, `According to @${K}, “${W}${stop}”`)),
  stays('single marks', `According to @${K}, ‘${W}.’`),
  stays('guillemets', `According to @${K}, «${W}.»`),
  stays('TeX marks', `According to @${K}, \`\`${W}.''`),
  stays('emphasis after the closing mark', `According to @${K}, *“${W}.”*`),
  stays('a bracket after the closing mark', `As @${K} writes (“${W}.”)`),
  {
    name: 'a list item whose quotation ends in a stop',
    draft: `- According to @${K}, “${W}.” ${NEXT}\n- ${OLD}\n`,
    after: `- ${NEXT}\n- ${OLD}\n`,
    gone: [`According to @${K}, “${W}.”`],
  },
  {
    name: 'the first sentence of a list item, on a line of its own',
    draft: `1. According to @${K}, “${W}.”\n   ${NEXT}\n`,
    after: `1. ${NEXT}\n`,
    gone: [`According to @${K}, “${W}.”`],
  },
  {
    name: 'a list item that goes whole takes its marker',
    draft: `- According to @${K}, “${W}.”\n- ${OLD}\n`,
    after: `- ${OLD}\n`,
    gone: [`- According to @${K}, “${W}.”`],
  },
  stays('a question the sentence goes on after', `“${W}!” was what @${K} wrote.`),
  stays('a question and its asker', `“${W}?” asks @${K}, and rightly.`),
  stays('a citation in brackets after a stop inside the marks, mid paragraph', `“${W}.” [@${K}, p. 3]`),
  stays('a credit in the sentence after the quotation', `The report says, “${W}.” The finding stands [@${K}].`),
  // "The chair said no." ends the writer's sentence. "report no. Seven" between
  // a quotation and its citation, and a "no." inside a parenthesis, end none.
  block('an introduction and a source line that cite two works', `As @${K} writes,\n\n`, `\n\n— [@${B}]`,
    [`As @${K} writes,`, `> ${W}`, `— [@${B}]`]),
  // A sentence that opens with emphasis or a parenthesis is the writer's next
  // one, or the one that goes: neither takes its neighbour with it.
  stays('a removed sentence that opens with emphasis', `*According to @${K}, “${W}.”*`),
  stays('a removed sentence that opens with a parenthesis', `(Smith wrote “${W}” [@${K}].)`),
  ...['*This* is contested.', '(This is contested.)', '_Nobody_ has settled it.'].map((next): Row => ({
    name: `the writer's next sentence opens "${next.slice(0, 6)}"`,
    draft: `${OLD} Smith wrote “${W}” [@${K}]. ${next}\n`,
    after: `${OLD} ${next}\n`,
    gone: [`Smith wrote “${W}” [@${K}].`],
  })),
  stays('a citation after a "no." before a number in words', `“${W},” wrote the authors of report no. Seven [@${K}, p. 1].`),
  stays('a "no." inside a parenthesis', `The bulletin (vol. 3, no. Suppl 2) has it that “${W}” [@${K}].`),
  stays('a sentence after one that ends in "no."', `Smith wrote “${W}” [@${K}, p. 3].`, 'The chair said no.'),
  {
    name: 'a note after a sentence that ends in "no."',
    draft: `The chair said no. Smith wrote “${W}”.[^1]\n\n${NOTE}`,
    after: 'The chair said no.\n',
    gone: [`Smith wrote “${W}”.[^1]`, NOTE.trimEnd()],
  },
  ...['no. 5', 'No. IV', 'no. A-12', 'nos. 3 and 4', 'no. “B-12”'].map((n) =>
    stays(`"${n}" is one sentence with what is around it`, `In room ${n} Smith wrote “${W}” [@${K}].`)),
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

test('the sentence shown for a citation that changes starts after a "no." that ends one', async () => {
  const root = seed(`The chair said no. Smith wrote “${W}” [@${K}; @${B}].\n`, misquoted(true));
  const { res, shown } = await revise(root, REMOVE);
  assert.equal(res.accepted, true, res.message);
  assert.equal(shown[0]!.p.patch.before_excerpt, `Smith wrote “${W}” [@${K}; @${B}].`);
  assert.equal(shown[0]!.p.patch.after_excerpt, `Smith wrote “${W}” [@${B}].`);
});

// The author's own sentences in, the same sentences out: drafts built from them
// with one quotation between, each compared with the same draft written without
// it. The seed is fixed, so a failure repeats.
test('removing a quotation from generated drafts leaves the author\'s own sentences as they were', () => {
  const OWN = ['The matter is old.', 'This is contested.', 'Nobody has settled it (see below).',
    'Costs rose by 3.5 percent in 2019.', 'Dr. Lee disagreed with the plan.', 'Was it ever so simple?',
    'The committee, i.e. its chair, said no.', 'The survey was “never finished on time by anyone” [@b, p. 2].',
    'He wrote 12 books!', 'The site (Fig. 2) was closed.', 'Room no. 5 was shut.',
    '*Nobody* doubts it.', '(So it seems.)', '**Note** the date.'];
  const UNITS = [`Smith wrote “${W}”.[^1]`, `Smith wrote “${W}”[^1].`, `Smith wrote “${W}.”[^1]`, `“${W}.”[^1]`,
    `Smith wrote “${W}” [@a, p. 3].`, `As @a writes, “${W}”.`, `@a [p. 3] wrote: “${W}.”`, `@a wrote: "${W}!"`,
    `According to @a, “${W}.”`, `According to @a, «${W}?»`, `Smith wrote “${W}”.^[[@a, p. 3].]`,
    `“${W}?” asks @a, and rightly.`];
  let seedState = 7;
  const rnd = (n: number): number => {
    // In 32 bits: the product is past what a double holds exactly.
    seedState = (Math.imul(seedState, 1103515245) + 12345) >>> 0;
    return Math.floor(seedState / 65536) % n;
  };
  const some = (): string[] => Array.from({ length: rnd(3) }, () => OWN[rnd(OWN.length)]!);
  for (let i = 0; i < 300; i += 1) {
    const before = some();
    const after = some();
    const unit = UNITS[rnd(UNITS.length)]!;
    const def = unit.includes('[^1]') ? '\n[^1]: [@a, p. 3].\n' : '';
    const draft = `${[...before, unit, ...after].join(' ')}\n${def}`;
    const own = [...before, ...after].join(' ');
    for (const misquote of [{ start: W.slice(0, 30), foundIn: [] }, undefined]) {
      const { text } = withoutQuotations(draft, 'a', misquote, findCitations(draft));
      assert.equal(text.trim(), own, draft);
    }
  }
});
