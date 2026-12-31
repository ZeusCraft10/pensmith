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
import { readFileSync } from 'node:fs';
import { findCitations } from '../bin/lib/citation-grammar.js';
import { withoutQuotations } from '../bin/lib/revise.js';
import { renderPass1VerdictRow, renderPass3VerdictRow } from '../bin/lib/verify/verdict-rows.js';
import { runCli } from './lib/export-fixture.js';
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
  // A quotation inside a note goes from inside it: the note's mark, label and
  // bracket stay with what else it holds, and the note goes with its mark where
  // it held nothing else. The sentence the note hangs on is not the quotation's.
  {
    name: 'inside an inline note that says more',
    draft: `${OLD} The survey was blunt.^[It said ${Q} [@${K}, p. 3]. It was right about the dates.] ${NEXT}\n`,
    after: `${OLD} The survey was blunt.^[It was right about the dates.] ${NEXT}\n`,
    gone: [`It said ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'at the end of an inline note',
    draft: `${OLD} The survey was blunt.^[A first remark. It said ${Q} [@${K}, p. 3].] ${NEXT}\n`,
    after: `${OLD} The survey was blunt.^[A first remark.] ${NEXT}\n`,
    gone: [`It said ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'the whole of an inline note',
    draft: `${OLD} The survey was blunt.^[It said ${Q} [@${K}, p. 3].] ${NEXT}\n`,
    after: `${OLD} The survey was blunt. ${NEXT}\n`,
    gone: [`^[It said ${Q} [@${K}, p. 3].]`],
  },
  {
    name: 'inside a footnote that says more',
    draft: `${OLD} The survey was blunt.[^1] ${NEXT}\n\n[^1]: It said ${Q} [@${K}, p. 3]. It was right about the dates.\n`,
    after: `${OLD} The survey was blunt.[^1] ${NEXT}\n\n[^1]: It was right about the dates.\n`,
    gone: [`It said ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'at the end of a footnote',
    draft: `${OLD} The survey was blunt.[^1] ${NEXT}\n\n[^1]: A first remark. It said ${Q} [@${K}, p. 3].\n`,
    after: `${OLD} The survey was blunt.[^1] ${NEXT}\n\n[^1]: A first remark.\n`,
    gone: [`It said ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'the whole of a footnote',
    draft: `${OLD} The survey was blunt.[^1] ${NEXT}\n\n[^1]: It said ${Q} [@${K}, p. 3].\n`,
    after: `${OLD} The survey was blunt. ${NEXT}\n`,
    gone: ['[^1]', `[^1]: It said ${Q} [@${K}, p. 3].`],
  },
  // In a table the row goes: the heading row and the other rows stay.
  {
    name: 'a row of a table',
    draft: `${OLD}\n\n| Claim | Kind |\n| --- | --- |\n| ${Q} [@${K}, p. 3] | survey |\n| Other | none |\n\n${NEXT}\n`,
    after: `${OLD}\n\n| Claim | Kind |\n| --- | --- |\n| Other | none |\n\n${NEXT}\n`,
    gone: [`| ${Q} [@${K}, p. 3] | survey |`],
  },
  {
    name: 'the last row of a table, credited through a note',
    draft: `${OLD}\n\n| Claim | Kind |\n| --- | --- |\n| Other | none |\n| ${Q}[^1] | survey |\n\n${NEXT}\n\n${NOTE}`,
    after: `${OLD}\n\n| Claim | Kind |\n| --- | --- |\n| Other | none |\n\n${NEXT}\n`,
    gone: [`| ${Q}[^1] | survey |`, NOTE.trimEnd()],
  },
  // A list marker goes with an item that is left empty.
  {
    name: 'a numbered item that goes whole',
    draft: `${OLD}\n\n1. Smith wrote ${Q} [@${K}, p. 3].\n\n${NEXT}\n`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: [`1. Smith wrote ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'a numbered item before another',
    draft: `${OLD}\n\n1. Smith wrote ${Q} [@${K}, p. 3].\n2. Another thing.\n`,
    after: `${OLD}\n\n2. Another thing.\n`,
    gone: [`1. Smith wrote ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'the middle item of a tight list',
    draft: `- First thing.\n- Smith wrote ${Q} [@${K}].\n- Last thing.\n`,
    after: `- First thing.\n- Last thing.\n`,
    gone: [`- Smith wrote ${Q} [@${K}].`],
  },
  {
    name: 'an item with a second paragraph',
    draft: `1. Smith wrote ${Q} [@${K}].\n\n   ${NEXT}\n`,
    after: `1. ${NEXT}\n`,
    gone: [`Smith wrote ${Q} [@${K}].`],
  },
  // A comma introduction goes with the block it introduces, as a colon one does.
  block('a comma introduction before a block with its own citation', 'As the surveyors put it,\n\n', ` [@${K}, p. 3]`,
    ['As the surveyors put it,', `> ${W} [@${K}, p. 3]`]),
  block('a comma introduction before a block with a source line', 'As the surveyors put it,\n\n', `\n\n--- [@${K}, p. 3]`,
    ['As the surveyors put it,', `> ${W}`, `--- [@${K}, p. 3]`]),
  block('a comma introduction before a block credited through a note', 'As the surveyors put it,\n\n', '[^1]',
    ['As the surveyors put it,', `> ${W}[^1]`], NOTE),
  {
    name: 'a comma introduction that shares its paragraph, before a block with its own citation',
    draft: `${OLD} As the surveyors put it,\n\n> ${W} [@${K}, p. 3]\n\n${NEXT}\n`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: ['As the surveyors put it,', `> ${W} [@${K}, p. 3]`],
  },
  // Of a list whose items are sentences, the sentence that holds the quotation goes.
  {
    name: 'an enumeration item that is a sentence',
    draft: `${OLD} We did two things. (1) We read that ${Q} [@${K}, p. 3]. (2) We checked it. ${NEXT}\n`,
    after: `${OLD} We did two things. (2) We checked it. ${NEXT}\n`,
    gone: [`(1) We read that ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'the last enumeration item that is a sentence',
    draft: `${OLD} We did two things. (1) We checked it. (2) We read that ${Q} [@${K}, p. 3]. ${NEXT}\n`,
    after: `${OLD} We did two things. (1) We checked it. ${NEXT}\n`,
    gone: [`(2) We read that ${Q} [@${K}, p. 3].`],
  },
  {
    name: 'an enumeration item credited through a note',
    draft: `${OLD} We did two things. (1) We read that ${Q}.[^1] (2) We checked it. ${NEXT}\n\n${NOTE}`,
    after: `${OLD} We did two things. (2) We checked it. ${NEXT}\n`,
    gone: [`(1) We read that ${Q}.[^1]`, NOTE.trimEnd()],
  },
  // What a removal leaves around itself keeps its space and its indent.
  {
    name: 'the words before an enumeration',
    draft: `${OLD} We read ${Q} [@${K}]. (1) We looked. (2) We left.\n`,
    after: `${OLD} (1) We looked. (2) We left.\n`,
    gone: [`We read ${Q} [@${K}].`],
  },
  {
    name: 'the first paragraph of a longer footnote',
    draft: `${OLD}[^1]\n\n[^1]: It said ${Q} [@${K}].\n\n    It was right about the dates.\n`,
    after: `${OLD}[^1]\n\n[^1]: It was right about the dates.\n`,
    gone: [`It said ${Q} [@${K}].`],
  },
  {
    name: 'a middle paragraph of a longer footnote',
    draft: `${OLD}[^1]\n\n[^1]: A first remark.\n\n    It said ${Q} [@${K}].\n\n    A last one.\n`,
    after: `${OLD}[^1]\n\n[^1]: A first remark.\n\n    A last one.\n`,
    gone: [`It said ${Q} [@${K}].`],
  },
  // Whole lines go, and the line after them keeps its indent: it may be what
  // holds it in a note, a list or a table.
  {
    name: 'an item of a list inside a footnote',
    draft: `${OLD}[^1]\n\n[^1]: Notes:\n\n    - It said ${Q} [@${K}].\n    - Other.\n`,
    after: `${OLD}[^1]\n\n[^1]: Notes:\n\n    - Other.\n`,
    gone: [`- It said ${Q} [@${K}].`],
  },
  {
    name: 'a nested item before its sibling',
    draft: `- Parent.\n    - Smith wrote ${Q} [@${K}].\n    - Sibling.\n`,
    after: `- Parent.\n    - Sibling.\n`,
    gone: [`- Smith wrote ${Q} [@${K}].`],
  },
  {
    name: 'a row of an indented table',
    draft: `  | A | B |\n  | --- | --- |\n  | ${Q} [@${K}] | b |\n  | c | d |\n`,
    after: `  | A | B |\n  | --- | --- |\n  | c | d |\n`,
    gone: [`| ${Q} [@${K}] | b |`],
  },
  // A table in a note loses the row, as any table does.
  {
    name: 'a row of a table in a footnote',
    draft: `${OLD}[^1]\n\n[^1]: Notes:\n\n    | A | B |\n    |---|---|\n    | ${Q} [@${K}] | x |\n    | y | z |\n`,
    after: `${OLD}[^1]\n\n[^1]: Notes:\n\n    | A | B |\n    |---|---|\n    | y | z |\n`,
    gone: [`| ${Q} [@${K}] | x |`],
  },
  // However a list of sentences is numbered, the items that do not hold the
  // quotation stay.
  ...([['(i)', '(ii)'], ['(a)', '(b)']] as const).flatMap(([one, two]): Row[] => [
    {
      name: `a sentence numbered ${one}`,
      draft: `${OLD} ${one} We read that ${Q} [@${K}]. ${two} We checked. ${NEXT}\n`,
      after: `${OLD} ${two} We checked. ${NEXT}\n`,
      gone: [`${one} We read that ${Q} [@${K}].`],
    },
  ]),
  {
    name: 'a list that starts past its first number',
    draft: `${OLD} (9) We read that ${Q} [@${K}]. (10) Costs rose. (11) We left.\n`,
    after: `${OLD} (10) Costs rose. (11) We left.\n`,
    gone: [`(9) We read that ${Q} [@${K}].`],
  },
  {
    name: 'an item that opens with its narrative citation',
    draft: `${OLD} (1) Costs rose. (2) @${K} wrote ${Q}. (3) We left.\n`,
    after: `${OLD} (1) Costs rose. (3) We left.\n`,
    gone: [`(2) @${K} wrote ${Q}.`],
  },
  {
    name: 'an item of an example list',
    draft: `(@) Smith wrote ${Q} [@${K}].\n(@) Other.\n`,
    after: `(@) Other.\n`,
    gone: [`(@) Smith wrote ${Q} [@${K}].`],
  },
  // A heading or a list item that ends in a comma is not the block's introduction.
  {
    name: 'a heading that ends in a comma before the block',
    draft: `# Heading,\n\n> ${W} [@${K}]\n\n${NEXT}\n`,
    after: `# Heading,\n\n${NEXT}\n`,
    gone: [`> ${W} [@${K}]`],
  },
  {
    name: 'a list item that ends in a comma before the block',
    draft: `- pears,\n\n> ${W} [@${K}]\n\n${NEXT}\n`,
    after: `- pears,\n\n${NEXT}\n`,
    gone: [`> ${W} [@${K}]`],
  },
  {
    name: 'an inline note in a cell of a table',
    draft: `| Claim | Kind |\n| --- | --- |\n| Blunt^[It said ${Q} [@${K}]. It was right.] | survey |\n`,
    after: `| Claim | Kind |\n| --- | --- |\n| Blunt^[It was right.] | survey |\n`,
    gone: [`It said ${Q} [@${K}].`],
  },
  // A mark typed inside code is text, not a mark.
  {
    name: 'a note whose mark is also typed in code',
    draft: `Code \`x[^1]\` stays. Smith wrote ${Q}.[^1]\n\n${NOTE}`,
    after: 'Code `x[^1]` stays.\n',
    gone: [`Smith wrote ${Q}.[^1]`, NOTE.trimEnd()],
  },
];

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** What a repair must not leave behind; with `draft`, what it was made from. */
function assertNoLeftover(text: string, draft?: string): void {
  // A line that stays keeps its indent: it says what the line belongs to.
  if (draft !== undefined) {
    const indented = draft.split('\n').filter((line) => /^[ \t]+\S/.test(line));
    for (const line of indented) {
      const moved = text.split('\n').includes(line.trimStart()) && !draft.split('\n').includes(line.trimStart());
      assert.ok(!moved, `the line keeps its indent: ${line}`);
    }
  }
  const prose = text.replace(/`[^`\n]*`/g, '');
  const labels = (re: RegExp): string[] => [...new Set([...prose.matchAll(re)].map((m) => m[1]!))].sort();
  assert.deepEqual(labels(/^\[\^([^\]]+)\]:/gm), labels(/(?<!^)\[\^([^\]]+)\]/gm), 'each mark has its definition and each definition a mark');
  assert.doesNotMatch(text, /^\[\^[^\]]+\]:[^\p{L}\p{N}\n]*$/mu, 'no empty note');
  assert.doesNotMatch(text, /\^\[[^\p{L}\p{N}\]]*\]/u, 'no empty inline note');
  assert.doesNotMatch(text, /^[>\s]*(?:-{2,3}|—|–|&mdash;)\s*$/m, 'no lone dash line');
  assert.doesNotMatch(text, /[^\s([]\((?:\d|[a-z]\))/, 'no number against the word before it');
  assert.doesNotMatch(text, / [,.;]/, 'no space before a comma, a semicolon or a full stop');
  assert.doesNotMatch(text.replace(/^:{3,}.*$/gm, ''), /[,;][,;.]|:\s*(?:$|\n[ \t]*\n(?=\p{L}))/u, 'no comma or colon left with nothing after it');
  // A repair inside a note leaves no bracket of it behind in the body.
  const open = text.replace(/\\[[\]]/g, '').split(/\n[ \t]*\n/);
  for (const paragraph of open) assert.equal(paragraph.split('[').length, paragraph.split(']').length, `every bracket is closed: ${paragraph}`);
  // Nor does any repair part two parentheses. A list's `1)` has only the one.
  const parted = (md: string): number => md.split('(').length - md.split(')').length;
  if (draft !== undefined && !/(?<!\S)\w{1,5}\)(?=\s)/.test(draft)) assert.equal(parted(text), parted(draft), 'every parenthesis is closed');
  assert.doesNotMatch(text, /^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]*$/m, 'no empty list item');
  assert.doesNotMatch(text, /^(?![#-]|(?:[a-z]|[ivx]{2,4}|#)\. |\(@\) ).*(?<!\b(?:However|Moreover)),[ \t]*(?:\n[ \t]*\n(?![ \t]*>)|\n?(?![\s\S]))/m, 'no introduction left with nothing to introduce');
  // A table keeps its heading row right above its rule.
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (/^\|(?:[ \t]*:?-+:?[ \t]*\|)+$/.test(line)) assert.match(lines[i - 1] ?? '', /^\|/, 'a table keeps its heading row');
  });
}

const misquoted = (foundInOther?: true): string[] => ['## Pass-3', '',
  renderPass3VerdictRow(K, W.slice(0, 40), 'NOT_FOUND', 0, 'quote not found word for word in the OA PDF'),
  ...(foundInOther ? [renderPass3VerdictRow(B, W.slice(0, 40), 'OK', 1, 'quote found word for word')] : [])];
const failedKey = (): string[] => ['## Pass-1', '', renderPass1VerdictRow(K, 'FABRICATED', 0, 0, 'no registry holds DOI 10.1038/x')];

const REMOVE = JSON.stringify({
  action: 'remove', flagged_citekey: K, replacement_citekey: null, rationale: 'the quotation is not in the source',
  patch: { before_excerpt: `[@${K}]`, after_excerpt: '' },
});

// A number after an abbreviation numbers what the abbreviation names (a page,
// a rule, a person), so it starts no list and the sentence goes whole.
ROWS.push(
  {
    name: 'letters after an initialism',
    draft: `In the U.S. (a) federal law says ${Q} [@${K}], and (b) state law differs. ${NEXT}\n`,
    after: `${NEXT}\n`,
    gone: [`In the U.S. (a) federal law says ${Q} [@${K}], and (b) state law differs.`],
  },
  {
    name: 'numbers after a title',
    draft: `${OLD} According to Dr. (1) Smith and (2) Jones, ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`According to Dr. (1) Smith and (2) Jones, ${Q} [@${K}].`],
  },
  stays('a page numbered in roman', `See p. (i) of the preface, where ${Q} [@${K}].`, `${OLD} Then p. (ii) follows.`),
  stays('a numbered rule', `Rule no. 1) says ${Q} [@${K}].`, `${OLD} Rule no. 2) says less.`),
  {
    name: 'a list after a sentence that ends in a letter',
    draft: `We tried plan B. (2) We read ${Q} [@${K}]. (3) We left.\n`,
    after: 'We tried plan B. (3) We left.\n',
    gone: [`(2) We read ${Q} [@${K}].`],
  },
);
// A list item that ends in a comma is no introduction, however it is numbered.
for (const [name, marker] of [['a letter', 'a.'], ['a roman numeral', 'ii.'], ['the next number', '#.'], ['an example label', '(@)']] as const) {
  ROWS.push({
    name: `an item marked with ${name} above a block`,
    draft: `${marker} pears,\n\n> ${W} [@${K}, p. 3]\n\n${NEXT}\n`,
    after: `${marker} pears,\n\n${NEXT}\n`,
    gone: [`> ${W} [@${K}, p. 3]`],
  });
}

// A list in one sentence is one sentence, which goes whole; of items that are
// sentences only the quotation's goes, whatever numbers them.
for (const [name, labels] of [
  ['numbers in parentheses', ['(1)', '(2)', '(3)']], ['numbers before a bracket', ['1)', '2)', '3)']],
  ['roman numerals in parentheses', ['(i)', '(ii)', '(iii)']], ['roman numerals before a bracket', ['i)', 'ii)', 'iii)']],
  ['capital roman numerals', ['I)', 'II)', 'III)']], ['letters before a bracket', ['a)', 'b)', 'c)']], ['long numbers', ['(9)', '(10)', '(11)']],
] as const) {
  for (let k = 0; k < labels.length; k += 1) {
    const items = labels.map((label, i) => `${label} ${i === k ? `We read that ${Q} [@${K}]` : ['We looked', `We dated it [@${B}]`, 'We left'][i]!}`);
    for (const [separator, joint] of [[', ', ', and '], ['; ', '; and '], [', ', ' and '], [',\n', ',\nand ']] as const) {
      const sentence = `We did this: ${items[0]}${separator}${items[1]}${joint}${items[2]}.`;
      ROWS.push({ name: `item ${k + 1} of ${name}, joined by ${JSON.stringify(joint)}`, draft: `${OLD} ${sentence} ${NEXT}\n`, after: `${OLD} ${NEXT}\n`, gone: [sentence] });
    }
    for (const lead of ['We did this. ', '']) {
      const listed = (parts: readonly string[]): string => `${OLD} ${lead}${parts.map((part) => `${part}. `).join('')}${NEXT}\n`;
      ROWS.push({ name: `sentence ${k + 1} of ${name}, after "${lead}"`, draft: listed(items), after: listed(items.filter((_, i) => i !== k)), gone: [`${items[k]!}.`] });
    }
  }
}

const TURN = '“a turning point”';
const MORE = 'Later we did two more: (1) we swam and (2) we ate.';
ROWS.push(
  {
    name: 'the last item of a list in a sentence, with another list after it',
    draft: `${OLD} We did two things: (1) we left, and (2) we read that ${Q} [@${K}]. ${MORE} ${NEXT}\n`,
    after: `${OLD} ${MORE} ${NEXT}\n`,
    gone: [`We did two things: (1) we left, and (2) we read that ${Q} [@${K}].`],
  },
  {
    name: 'the last item that is a sentence, with another list after it',
    draft: `${OLD} (1) We left. (2) We read that ${Q} [@${K}]. Nobody minded. (1) We swam. (2) We ate. ${NEXT}\n`,
    after: `${OLD} (1) We left. Nobody minded. (1) We swam. (2) We ate. ${NEXT}\n`,
    gone: [`(2) We read that ${Q} [@${K}].`],
  },
  {
    name: 'two items of a list in a sentence',
    draft: `${OLD} The authors (1) surveyed the coast, (2) called it ${TURN} [@${K}], and (3) concluded that ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`The authors (1) surveyed the coast, (2) called it ${TURN} [@${K}], and (3) concluded that ${Q} [@${K}].`],
  },
  // A stop before an inline note ends after the note, past the stops inside it.
  {
    name: 'an item of a list inside an inline note, after a sentence of its own',
    draft: `${OLD}^[Two points. (1) We read that ${Q} [@${K}]. (2) We dated it [@${B}].] ${NEXT}\n`,
    after: `${OLD}^[Two points. (2) We dated it [@${B}].] ${NEXT}\n`,
    gone: [`(1) We read that ${Q} [@${K}].`],
  },
  {
    name: 'the only item in an inline note, after a sentence of its own',
    draft: `${OLD}^[One point. (1) We read that ${Q} [@${K}].] ${NEXT}\n\n(2) We left.\n`,
    after: `${OLD}^[One point.] ${NEXT}\n\n(2) We left.\n`,
    gone: [`(1) We read that ${Q} [@${K}].`],
  },
  // A bracket does not go without the one it stands with, and a stop between
  // two brackets ends no sentence outside them.
  {
    name: 'a sentence after an inline note whose last sentence has no stop',
    draft: `${OLD}^[Two points. We left] We read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD}^[Two points. We left] ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'an item after an inline note whose last sentence has no stop',
    draft: `${OLD}^[Two points. We left] (1) We read that ${Q} [@${K}]. (2) We dated it [@${B}]. ${NEXT}\n`,
    after: `${OLD}^[Two points. We left] (2) We dated it [@${B}]. ${NEXT}\n`,
    gone: [`(1) We read that ${Q} [@${K}].`],
  },
  {
    name: 'a sentence with an inline note of two sentences in it',
    draft: `${OLD} We^[Two points. We left] read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`We^[Two points. We left] read that ${Q} [@${K}].`],
  },
  {
    name: 'the last of several sentences in parentheses',
    draft: `${OLD} (So it was. We read that ${Q} [@${K}].) ${NEXT}\n`,
    after: `${OLD} (So it was.) ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first of several sentences in parentheses',
    draft: `${OLD} (We read that ${Q} [@${K}]. We left.) ${NEXT}\n`,
    after: `${OLD} (We left.) ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'one of several sentences in square brackets',
    draft: `${OLD} [So it was. We read that ${Q} [@${K}].] ${NEXT}\n`,
    after: `${OLD} [So it was.] ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the last sentence of a parenthesis inside another sentence',
    draft: `The matter (so it was. We read that ${Q} [@${K}]) is old. ${NEXT}\n`,
    after: `The matter (so it was.) is old. ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}]`],
  },
  {
    name: 'both sentences of a parenthesis',
    draft: `${OLD} (We read that ${Q} [@${K}]. They called it ${TURN} [@${K}].) ${NEXT}\n`,
    after: `${OLD} (They called it ${TURN} [@${K}].) ${NEXT}\n`,
    failed: `${OLD} ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first and the last sentence of a parenthesis',
    draft: `${OLD} (We read that ${Q} [@${K}]. We left. They called it ${TURN} [@${K}].) ${NEXT}\n`,
    after: `${OLD} (We left. They called it ${TURN} [@${K}].) ${NEXT}\n`,
    failed: `${OLD} (We left.) ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a sentence with a parenthesis of two sentences after the quotation',
    draft: `${OLD} We read that ${Q} [@${K}] (it was old. We left). ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}] (it was old. We left).`],
  },
  {
    name: 'a sentence with a parenthesis of two sentences before the quotation',
    draft: `${OLD} We (it was old. We left) read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`We (it was old. We left) read that ${Q} [@${K}].`],
  },
  {
    name: 'a list in a sentence whose quotation has a comma and a note of two sentences after it',
    draft: `${OLD} We did two things: (1) they say ${Q},^[Emphasis added. @${K}, p. 4.] @${B}, S. 4 and (2) we read on. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`We did two things: (1) they say ${Q},^[Emphasis added. @${K}, p. 4.] @${B}, S. 4 and (2) we read on.`],
  },
  {
    name: 'a list in a sentence whose quotation has a comma and a note of one sentence after it',
    draft: `${OLD} We did two things: (1) they say ${Q},^[See @${K}, p. 4.] @${B}, S. 4 and (2) we read on. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`We did two things: (1) they say ${Q},^[See @${K}, p. 4.] @${B}, S. 4 and (2) we read on.`],
  },
  // A page or a year in brackets closes its own bracket, and is no list number.
  {
    name: 'the first sentence of a parenthesis with a page in brackets in it',
    draft: `${OLD} (We read that ${Q} [@${K}]. It ended in May. Smith (p. 4) agrees.) ${NEXT}\n`,
    after: `${OLD} (It ended in May. Smith (p. 4) agrees.) ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first sentence of a parenthesis with a year and a page in brackets in it',
    draft: `${OLD} (We read that ${Q} [@${K}]. See Jones (2019, p. 4) for more.) ${NEXT}\n`,
    after: `${OLD} (See Jones (2019, p. 4) for more.) ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first sentence of a parenthesis with a year and a bare page in it',
    draft: `${OLD} (We read that ${Q} [@${K}]. See Jones (2019, 4) for more.) ${NEXT}\n`,
    after: `${OLD} (See Jones (2019, 4) for more.) ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the last sentence of a parenthesis that holds a list numbered with one bracket',
    draft: `${OLD} (We did two things: 1) we ate, and 2) we slept. We read that ${Q} [@${K}].) ${NEXT}\n`,
    after: `${OLD} (We did two things: 1) we ate, and 2) we slept.) ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  // The marker stays for what is left of the item, indented under it or not.
  {
    name: 'a bullet whose second line is not indented',
    draft: `- First one.\n- We read that ${Q} [@${K}].\nIts second line.\n- Third one.\n`,
    after: `- First one.\n- Its second line.\n- Third one.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a numbered item whose second line is not indented',
    draft: `1. First one.\n2. We read that ${Q} [@${K}].\nIts second line.\n3. Third one.\n`,
    after: `1. First one.\n2. Its second line.\n3. Third one.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a bullet whose second line is not indented, with a second paragraph',
    draft: `- First one.\n- We read that ${Q} [@${K}].\nIts second line.\n\n  A second paragraph.\n- Third one.\n`,
    after: `- First one.\n- Its second line.\n\n  A second paragraph.\n- Third one.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a bullet whose second line is not indented, with Windows line ends',
    draft: `- First one.\r\n- We read that ${Q} [@${K}].\r\nIts second line.\r\n- Third one.\r\n`,
    after: `- First one.\r\n- Its second line.\r\n- Third one.\r\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the last bullet with a note right under it',
    draft: `- First one.[^a]\n- We read that ${Q} [@${K}].\n[^a]: It was old.\n`,
    after: `- First one.[^a]\n[^a]: It was old.\n`,
    gone: [`- We read that ${Q} [@${K}].`],
  },
  // A block typed right under the paragraph, with no blank line, is no part of its last sentence.
  ...[
    ['bullets', '- We ate.\n- We slept.'],
    ['starred bullets', '* We ate.\n* We slept.'],
    ['a code block', '```\nx = 1\n```'],
    ['a heading', '## Methods'],
    ['a block quotation', '> We ate.'],
    ['a numbered list', '1. We ate.\n2. We slept.'],
    ['a figure', '![Reefs](reefs.png)'],
    ['a formula', '$$x = 1$$'],
    ['a LaTeX equation', '\\begin{equation}\nx = 1\n\\end{equation}'],
    ['a rule', '***'],
    ['a note', '[^a]: It was old.'],
    ['a link definition', '[reefs]: https://example.org/reefs'],
    ['a div', '::: note\nWe ate.\n:::'],
  ].map(([what, block]): Row => ({
    name: `the last sentence of a paragraph with ${what} right under it`,
    draft: `${OLD} We read that ${Q} [@${K}].\n${block}\n\n${NEXT}${what === 'a note' ? '[^a]' : ''}\n`,
    after: `${OLD}\n${block}\n\n${NEXT}${what === 'a note' ? '[^a]' : ''}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  })),
  ...[
    ['a heading', '## Methods'],
    ['an underlined heading', 'Methods\n-------'],
    ['a code block', '```\nx = 1\n```'],
    ['the line that opens a div', '::: note'],
    ['a rule', '***'],
    ['a figure', '![Reefs](reefs.png)'],
    ['a figure with a width', '![Reefs](reefs.png){width=50%}'],
    ['a formula', '$$x = 1$$'],
    ['a formula on three lines', '$$\nx = 1\n$$'],
    ['a comment', '<!-- to do -->'],
    ['a comment on two lines', '<!-- to do:\nmore of it -->'],
    ['a code block fenced with four marks', '````\n```\nx = 1\n````'],
    ['a line in bold', '**Key findings**'],
    ['a numbered line in bold', '**1. Key findings**'],
  ].flatMap(([what, block]): Row[] => [
    {
      name: `the first sentence of a paragraph with ${what} right above it`,
      draft: `${OLD}\n\n${block}\nWe read that ${Q} [@${K}]. ${NEXT}\n${what!.includes('div') ? ':::\n' : ''}`,
      after: `${OLD}\n\n${block}\n${NEXT}\n${what!.includes('div') ? ':::\n' : ''}`,
      gone: [`We read that ${Q} [@${K}].`],
    },
    {
      name: `the only sentence of a paragraph with ${what} right above it`,
      draft: `${block}\nWe read that ${Q} [@${K}].\n${what!.includes('div') ? ':::\n' : ''}\n${NEXT}\n`,
      after: `${block}\n${what!.includes('div') ? ':::\n' : ''}\n${NEXT}\n`,
      gone: [`We read that ${Q} [@${K}].`],
    },
  ]),
  // One typed right under a sentence that has ended stays too.
  ...[
    ['a formula', '$$x = 1$$'],
    ['a formula on three lines', '$$\nx = 1\n$$'],
    ['a comment', '<!-- to do -->'],
    ['a code block', '```\nx = 1\n```'],
  ].flatMap(([what, block]): Row[] => [OLD, `${OLD}[^1]`, 'We found this:'].map((above) => ({
    name: `the sentence after ${what} right under "${above}"`,
    draft: `${above}\n${block}\nWe read that ${Q} [@${K}]. ${NEXT}\n${above.endsWith('[^1]') ? '\n[^1]: A note.\n' : ''}`,
    after: `${above}\n${block}\n${NEXT}\n${above.endsWith('[^1]') ? '\n[^1]: A note.\n' : ''}`,
    gone: [`We read that ${Q} [@${K}].`],
  }))),
  // One inside the sentence goes with it: half a sentence says nothing.
  ...[
    ['a formula', 'Theorem 2 gives', '$$x = 1$$', 'which they call'],
    ['a formula that ends in a comma', 'Theorem 2 gives', '$$x = 1,$$', 'which they call'],
    ['a formula on three lines', 'Theorem 2 gives', '$$\nx = 1\n$$', 'which they call'],
    ['a formula after a colon', 'Theorem 2 gives:', '$$x = 1$$', 'which they call'],
    ['a comment', 'The team found,', '<!-- check this -->', 'as expected,'],
    ['a figure', 'As the figure', '![Reefs](reefs.png)', 'shows, they wrote'],
    ['a code block', 'The query', '```\nx = 1\n```', 'returns what they call'],
    ['a wrapped line that starts with a number sign', 'The team was ranked', '# 1 in the survey and', 'said'],
    ['a line in bold', 'The work of', '**Smith and Jones**', 'said'],
  ].map(([what, before, block, rest]): Row => ({
    name: `a sentence with ${what} inside it`,
    draft: `${OLD} ${before}\n${block}\n${rest} ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`${before}\n${block}\n${rest} ${Q} [@${K}].`],
  })),
  ...[
    ['a formula that holds a stop', 'Theorem 2 gives', '$$\nx = 1.\n$$', 'which they call'],
    ['a LaTeX equation', 'Theorem 2 gives', '\\begin{equation}\nx = 1.\n\\end{equation}', 'which they call'],
    ['a code block that holds a stop', 'The form asks', '```\nHow many reefs?\n```', 'in what they call'],
    ['a figure whose caption holds a stop', 'As the figure', '![The shore. A view.](reefs.png)', 'shows, they wrote'],
    ['a formula after an abbreviation', 'The loss follows Smith et al.', '$$x = 1$$', 'which they call'],
  ].map(([what, before, block, rest]): Row => ({
    name: `a sentence with ${what} inside it`,
    draft: `${OLD} ${before}\n${block}\n${rest} ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`${before}\n${block}\n${rest} ${Q} [@${K}].`],
  })),
  {
    name: 'a sentence that a formula ends on the last line, with no line break after it',
    draft: `${OLD} They call ${Q} [@${K}] the bound:\n$$\nx = 1. y = 2.\n$$`,
    after: `${OLD}`,
    gone: [`They call ${Q} [@${K}] the bound:\n$$\nx = 1. y = 2.\n$$`],
  },
  // The words of a figure's caption are sentences of their own.
  {
    name: 'the last sentence of a caption',
    draft: `${OLD}\n\n![A view. We read that ${Q} [@${K}].](reefs.png)\n\n${NEXT}\n`,
    after: `${OLD}\n\n![A view.](reefs.png)\n\n${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first sentence of a caption, right under words',
    draft: `${OLD}\n![We read that ${Q} [@${K}]. A view.](reefs.png)\n${NEXT}\n`,
    after: `${OLD}\n![A view.](reefs.png)\n${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a caption with no other words',
    draft: `${OLD}\n\n![We read that ${Q} [@${K}].](reefs.png)\n\n${NEXT}\n`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: [`![We read that ${Q} [@${K}].](reefs.png)`],
  },
  ...['(1) (2)', 'a) b)'].map((row) => row.split(' ')).map(([one, two]): Row => ({
    name: `the first item numbered ${one} right under a line in bold`,
    draft: `**Key findings**\n${one} We read that ${Q} [@${K}]. It was old.\n${two} We left.\n`,
    after: `**Key findings**\n${one} It was old.\n${two} We left.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  })),
  // A blank line inside a block is a part of it too.
  ...[
    ['a code block', '```\nx = 1\n\ny = 2\n```'],
    ['a comment', '<!-- to do soon\n\nmore of it -->'],
  ].flatMap(([what, block]): Row[] => [
    {
      name: `a sentence with ${what} that holds a blank line before the quotation`,
      draft: `${OLD} The query\n${block}\nreturns what they call ${Q} [@${K}]. ${NEXT}\n`,
      after: `${OLD} ${NEXT}\n`,
      gone: [`The query\n${block}\nreturns what they call ${Q} [@${K}].`],
    },
    {
      name: `a sentence with ${what} that holds a blank line after the quotation`,
      draft: `${OLD} They call ${Q} [@${K}] what the query\n${block}\nreturns. ${NEXT}\n`,
      after: `${OLD} ${NEXT}\n`,
      gone: [`They call ${Q} [@${K}] what the query\n${block}\nreturns.`],
    },
    {
      name: `the sentence after ${what} that holds a blank line`,
      draft: `${OLD}\n${block}\nWe read that ${Q} [@${K}]. ${NEXT}\n`,
      after: `${OLD}\n${block}\n${NEXT}\n`,
      gone: [`We read that ${Q} [@${K}].`],
    },
  ]),
  // A formula with its label or its number on the closing line, or opened after words.
  ...[
    ['a labelled formula', '\n$$\nx = 1.\n$$ {#eq:one}'],
    ['a numbered formula', '\n$$\nx = 1.\n$$ (1)'],
    ['a labelled formula on one line', '\n$$x = 1.$$ {#eq:one}'],
    ['a formula opened at the end of a line of words', ' $$\nx = 1.\n$$'],
    ['a formula inside a line of words', ' $$x = 1.$$'],
  ].flatMap(([what, block]): Row[] => [
    {
      name: `the sentence after ${what} that ends one`,
      draft: `${OLD} Solving for the mean we obtain${block}\nWe read that ${Q} [@${K}]. ${NEXT}\n`,
      after: `${OLD} Solving for the mean we obtain${block}\n${NEXT}\n`,
      gone: [`We read that ${Q} [@${K}].`],
    },
    {
      name: `the first sentence, with ${what} that ends it`,
      draft: `${OLD} They call ${Q} [@${K}] the bound:${block}\n${NEXT}\n`,
      after: `${OLD}\n${NEXT}\n`,
      gone: [`They call ${Q} [@${K}] the bound:${block}`],
    },
    {
      name: `a sentence that runs on through ${what}`,
      draft: `${OLD} They give${block}\nas what they call ${Q} [@${K}]. ${NEXT}\n`,
      after: `${OLD} ${NEXT}\n`,
      gone: [`They give${block}\nas what they call ${Q} [@${K}].`],
    },
  ]),
  {
    name: 'a sentence that runs on through two formulas in a row',
    draft: `${OLD} They call ${Q} [@${K}] what\n$$\nx = 1.\n$$\n$$\ny = 2.\n$$\nstate. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`They call ${Q} [@${K}] what\n$$\nx = 1.\n$$\n$$\ny = 2.\n$$\nstate.`],
  },
  ...['- [ ] ', 'a. ', '#. ', '100. ', '(@) ', '(@one) '].map((marker): Row => ({
    name: `the sentence after a formula that an item marked ${marker.trim()} starts with`,
    draft: `${OLD}\n\n${marker}$$\n   x = 1.\n   $$\n   We read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD}\n\n${marker}$$\n   x = 1.\n   $$\n   ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  })),
  {
    name: 'the sentence after a LaTeX list with a list of its own kind in it',
    draft: `${OLD}\n\n\\begin{itemize}\n\\item One.\n\\begin{itemize}\n\\item A point.\n\\end{itemize}\n\\item Two.\n\\end{itemize}\nWe read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD}\n\n\\begin{itemize}\n\\item One.\n\\begin{itemize}\n\\item A point.\n\\end{itemize}\n\\item Two.\n\\end{itemize}\n${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the sentence after a formula indented by a tab',
    draft: `${OLD} We obtain\n\n\t$$\n\tx = 1.\n\t$$\nWe read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} We obtain\n\n\t$$\n\tx = 1.\n\t$$\n${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the sentence after a formula that a definition starts with',
    draft: `Bound\n:   $$\n    x = 1.\n    $$\n    We read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `Bound\n:   $$\n    x = 1.\n    $$\n    ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a sentence inside a LaTeX environment of paragraphs',
    draft: `${OLD}\n\n\\begin{proof}\nWe compute it\n\nWe read that ${Q} [@${K}]. The rest follows.\n\\end{proof}\n\n${NEXT}\n`,
    after: `${OLD}\n\n\\begin{proof}\nWe compute it\n\nThe rest follows.\n\\end{proof}\n\n${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  // One that ends its sentence stays with the words that lead up to it.
  ...[
    ['a formula', '$$\nx = 1.\n$$'],
    ['a formula on one line', '$$x = 1.$$'],
    ['a formula of aligned lines', '$$\n\\begin{aligned}\nx &= 1.\n\\end{aligned}\n$$'],
    ['a LaTeX equation', '\\begin{equation}\nx = 1.\n\\end{equation}'],
    ['a code block', '```\nHow many reefs did you see?\n```'],
  ].flatMap(([what, block]): Row[] => [
    {
      name: `the sentence after ${what} that ends one`,
      draft: `${OLD} For the mean we obtain\n${block}\nWe read that ${Q} [@${K}]. ${NEXT}\n`,
      after: `${OLD} For the mean we obtain\n${block}\n${NEXT}\n`,
      gone: [`We read that ${Q} [@${K}].`],
    },
    {
      name: `the sentence that ${what} ends`,
      draft: `${OLD} They call ${Q} [@${K}] the bound:\n${block}\n${NEXT}\n`,
      after: `${OLD}\n${NEXT}\n`,
      gone: [`They call ${Q} [@${K}] the bound:\n${block}`],
    },
    {
      name: `the sentence after ${what} that opens an item`,
      draft: `- ${block!.replace(/\n/g, '\n  ')}\n  We read that ${Q} [@${K}]. It was old.\n- We left.\n`,
      after: `- ${block!.replace(/\n/g, '\n  ')}\n  It was old.\n- We left.\n`,
      gone: [`We read that ${Q} [@${K}].`],
    },
  ]),
  {
    name: 'the sentence that a formula with no stop ends',
    draft: `${OLD} They call ${Q} [@${K}] the bound:\n$$x = 1$$\n${NEXT}\n`,
    after: `${OLD}\n${NEXT}\n`,
    gone: [`They call ${Q} [@${K}] the bound:\n$$x = 1$$`],
  },
  {
    name: 'the first sentence of a paragraph with a LaTeX equation right above it',
    draft: `\\begin{equation}\nx = 1\n\\end{equation}\nWe read that ${Q} [@${K}]. ${NEXT}\n`,
    after: `\\begin{equation}\nx = 1\n\\end{equation}\n${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  // The words left on an indented line keep the indent, which holds them in the item or the note.
  ...['\n', '\r\n'].flatMap((nl): Row[] => [
    {
      name: `the first sentence of an item's second paragraph${nl === '\n' ? '' : ', with Windows line ends'}`,
      draft: `- We ate.\n\n  We read that ${Q} [@${K}]. It was old.\n- We left.\n`.replace(/\n/g, nl),
      after: `- We ate.\n\n  It was old.\n- We left.\n`.replace(/\n/g, nl),
      gone: [`We read that ${Q} [@${K}].`],
    },
    {
      name: `the first sentence of a note's second paragraph${nl === '\n' ? '' : ', with Windows line ends'}`,
      draft: `${OLD}[^1]\n\n[^1]: We ate.\n\n    We read that ${Q} [@${K}]. It was old.\n`.replace(/\n/g, nl),
      after: `${OLD}[^1]\n\n[^1]: We ate.\n\n    It was old.\n`.replace(/\n/g, nl),
      gone: [`We read that ${Q} [@${K}].`],
    },
  ]),
  // A line in bold or italics opens a sentence too: it is a heading where a paragraph starts with it.
  {
    name: 'a sentence that a title in italics opens in the middle of a paragraph',
    draft: `${OLD}\n*Studies of the Reef*\nSays ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`*Studies of the Reef*\nSays ${Q} [@${K}].`],
  },
  {
    name: 'a sentence that a title in italics and a year open',
    draft: `${OLD}\n\n*Studies of the Reef*\n(1998) says ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: [`*Studies of the Reef*\n(1998) says ${Q} [@${K}].`],
  },
  {
    name: 'the first item of a list under a line in bold that follows a sentence',
    draft: `${OLD}\n**Key findings**\n- We read that ${Q} [@${K}].\n- We left.\n`,
    after: `${OLD}\n**Key findings**\n- We left.\n`,
    gone: [`- We read that ${Q} [@${K}].`],
  },
  ...['```x = 1``` is the code.', '~~~old~~~ words stay.'].map((line): Row => ({
    name: `an item whose next line starts with "${line.slice(0, 6)}" and is no code block`,
    draft: `- We ate.\n- We read that ${Q} [@${K}].\n  ${line}\n- We left.\n`,
    after: `- We ate.\n- ${line}\n- We left.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  })),
  {
    name: 'a sentence that a line in bold opens',
    draft: `${OLD}\n\n**Smith and Jones**\nwrote ${Q} [@${K}]. ${NEXT}\n`,
    after: `${OLD}\n\n${NEXT}\n`,
    gone: [`**Smith and Jones**\nwrote ${Q} [@${K}].`],
  },
  // So does a list right under a heading, or under a line of words.
  ...['## Findings', '**Key findings**', '**1. Key findings**', 'We found three things:', '**We found three things:**', OLD].flatMap((above): Row[] => [
    ['an item', `- We ate.\n- We read that ${Q} [@${K}].\n- We left.`, '- We ate.\n- We left.'],
    ['the first item', `- We read that ${Q} [@${K}].\n- We ate.\n- We left.`, '- We ate.\n- We left.'],
    ['a sentence of an item', `- We ate.\n- We read that ${Q} [@${K}]. It was old.\n- We left.`, '- We ate.\n- It was old.\n- We left.'],
    ['a sentence of a nested item', `- We ate.\n  - It was old. We read that ${Q} [@${K}].\n- We left.`, '- We ate.\n  - It was old.\n- We left.'],
    ['a numbered item', `1. We ate.\n2. We read that ${Q} [@${K}].\n3. We left.`, '1. We ate.\n3. We left.'],
  ].map(([what, list, left]) => ({
    name: `${what} of a list right under "${above}"`,
    draft: `${above}\n${list}\n\n${NEXT}\n`,
    after: `${above}\n${left}\n\n${NEXT}\n`,
    gone: [`${what!.includes('sentence') ? '' : what!.includes('number') ? '2. ' : '- '}We read that ${Q} [@${K}].`],
  }))),
  {
    name: 'the last sentence of a div',
    draft: `::: note\n${OLD} We read that ${Q} [@${K}].\n:::\n\n${NEXT}\n`,
    after: `::: note\n${OLD}\n:::\n\n${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a quotation that holds its stop, with bullets right under it',
    draft: `${OLD} We read “${W}.” [@${K}]\n- We ate.\n- We slept.\n\n${NEXT}\n`,
    after: `${OLD}\n- We ate.\n- We slept.\n\n${NEXT}\n`,
    gone: [`We read “${W}.” [@${K}]`],
  },
  {
    name: 'the thirteenth item of a list in roman numerals',
    draft: `${OLD} (xii) We ate. (xiii) We read that ${Q} [@${K}]. It was old. (xiv) We left.\n`,
    after: `${OLD} (xii) We ate. (xiii) It was old. (xiv) We left.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  // A mark named in code or after a backslash is no half of a pair.
  ...['`$$`', '`` ``` ``', '`<!--`', '`\\end{itemize}`', '\\$$5'].map((mark): Row => {
    const code = `${NEXT}\n\n~~~\n${mark.replace(/^`+ ?| ?`+$|^\\(?=\$)/g, '')}\n~~~\n`;
    return {
      name: `a sentence that names ${mark}, which stands in code further on`,
      draft: `${OLD} We write ${mark} and call it ${Q} [@${K}]. ${code}`,
      after: `${OLD} ${code}`,
      gone: [`We write ${mark} and call it ${Q} [@${K}].`],
    };
  }),
  {
    name: 'the last sentence of a draft with Windows line ends',
    draft: `${OLD}\r\n\r\n${NEXT} We read that ${Q} [@${K}].\r\n`,
    after: `${OLD}\r\n\r\n${NEXT}\r\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  // The number stays for the item's other sentences, and goes where none is left.
  {
    name: 'two quotations in one item',
    draft: `${OLD} (1) We read that ${Q} [@${K}]. They called it ${TURN} [@${K}]. (2) We left.\n`,
    after: `${OLD} (1) They called it ${TURN} [@${K}]. (2) We left.\n`,
    failed: `${OLD} (2) We left.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'an item with more of its own sentences',
    draft: `${OLD} (1) We read that ${Q} [@${K}]. We slept. (2) We left.\n`,
    after: `${OLD} (1) We slept. (2) We left.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  // What introduces the items stays while one of them does.
  {
    name: 'the first item after a colon',
    draft: `${OLD} We did two things: (1) We read that ${Q} [@${K}]. (2) We checked it. ${NEXT}\n`,
    after: `${OLD} We did two things: (2) We checked it. ${NEXT}\n`,
    gone: [`(1) We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first item after a colon, with more of its own sentences',
    draft: `${OLD} We did two things: (1) We read that ${Q} [@${K}]. We slept. (2) We left. ${NEXT}\n`,
    after: `${OLD} We did two things: (1) We slept. (2) We left. ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'a middle item with more of its own sentences, on lines of a paragraph',
    draft: `${OLD}\nWe did this:\n1) We looked. It rained.\n2) We read that ${Q} [@${K}]. We slept.\n3) We left. ${NEXT}\n`,
    after: `${OLD}\nWe did this:\n1) We looked. It rained.\n2) We slept.\n3) We left. ${NEXT}\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first two of three items after a colon',
    draft: `${OLD} We did three things: (1) We read that ${Q} [@${K}]. (2) They called it ${TURN} [@${K}]. (3) We left. ${NEXT}\n`,
    after: `${OLD} We did three things: (2) They called it ${TURN} [@${K}]. (3) We left. ${NEXT}\n`,
    failed: `${OLD} We did three things: (3) We left. ${NEXT}\n`,
    gone: [`(1) We read that ${Q} [@${K}].`],
  },
  // Items on lines of one paragraph: no blank line may part it, or Pandoc
  // reads the next number as the start of a list.
  ...['(1) (2) (3)', '1) 2) 3)', 'a) b) c)', '(@) (@) (@)'].map((row) => row.split(' ')).flatMap(([one, two, three]): Row[] => [
    {
      name: `a middle item numbered ${two} on its own line`,
      draft: `${OLD}\n${one} We looked.\n${two} We read that ${Q} [@${K}].\n${three} We left.\n`,
      after: `${OLD}\n${one} We looked.\n${three} We left.\n`,
      gone: [`${two} We read that ${Q} [@${K}].`],
    },
    {
      name: `a last item numbered ${three} on its own line`,
      draft: `${OLD}\n${one} We looked.\n${two} We left.\n${three} We read that ${Q} [@${K}].\n`,
      after: `${OLD}\n${one} We looked.\n${two} We left.\n`,
      gone: [`${three} We read that ${Q} [@${K}].`],
    },
  ]),
  {
    name: 'an item between two that end with no stop',
    draft: `(1) First one\n(2) Smith wrote ${Q} [@${K}].\n(3) Third one\n`,
    after: '(1) First one\n(3) Third one\n',
    gone: [`(2) Smith wrote ${Q} [@${K}].`],
  },
  {
    name: 'the first item of an example list after a colon',
    draft: `${OLD} We did this:\n(@) We read that ${Q} [@${K}].\n(@) We left.\n\n${NEXT}\n`,
    after: `${OLD} We did this:\n(@) We left.\n\n${NEXT}\n`,
    gone: [`(@) We read that ${Q} [@${K}].`],
  },
  {
    name: 'the first item, on a line that the next one shares',
    draft: `${OLD} We did this:\n(1) We read that ${Q} [@${K}]. (2) We left. ${NEXT}\n`,
    after: `${OLD} We did this:\n(2) We left. ${NEXT}\n`,
    gone: [`(1) We read that ${Q} [@${K}].`],
  },
  ...([['\n', '(1)', '(2)', '(3)'], ['\n', '1)', '2)', '3)'], ['\r\n', '(1)', '(2)', '(3)'], [' ', '(1)', '(2)', '(3)']] as const).flatMap(([gap, one, two, three]): Row[] => {
    const both = (label: string): string => `${label} We read that ${Q} [@${K}]. They called it ${TURN} [@${K}].`;
    const listed = (...parts: string[]): string => `${OLD} We did this:${gap}${parts.join(gap)}${gap === ' ' ? '\n' : gap}`;
    return [
      {
        name: `a middle item of two quotations, ${JSON.stringify(gap)} ${two}`,
        draft: listed(`${one} We looked.`, both(two), `${three} We left.`),
        after: listed(`${one} We looked.`, `${two} They called it ${TURN} [@${K}].`, `${three} We left.`),
        failed: listed(`${one} We looked.`, `${three} We left.`),
        gone: [`We read that ${Q} [@${K}].`],
      },
      {
        name: `a first item of two quotations, ${JSON.stringify(gap)} ${one}`,
        draft: listed(both(one), `${two} We looked.`, `${three} We left.`),
        after: listed(`${one} They called it ${TURN} [@${K}].`, `${two} We looked.`, `${three} We left.`),
        failed: listed(`${two} We looked.`, `${three} We left.`),
        gone: [`We read that ${Q} [@${K}].`],
      },
    ];
  }),
  {
    name: 'an item of two quotations in a note',
    draft: `${OLD}[^1]\n\n[^1]: We did this:\n    (1) We looked.\n    (2) We read that ${Q} [@${K}]. They called it ${TURN} [@${K}].\n    (3) We left.\n`,
    after: `${OLD}[^1]\n\n[^1]: We did this:\n    (1) We looked.\n    (2) They called it ${TURN} [@${K}].\n    (3) We left.\n`,
    failed: `${OLD}[^1]\n\n[^1]: We did this:\n    (1) We looked.\n    (3) We left.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  {
    name: 'an item of two quotations with a sentence between them',
    draft: `${OLD} (1) We read that ${Q} [@${K}]. We slept. They called it ${TURN} [@${K}]. (2) We left.\n`,
    after: `${OLD} (1) We slept. They called it ${TURN} [@${K}]. (2) We left.\n`,
    failed: `${OLD} (1) We slept. (2) We left.\n`,
    gone: [`We read that ${Q} [@${K}].`],
  },
  // The first number opens a line, where Pandoc can read it as a list's marker.
  ...([['(1)', '(2)', '(3)'], ['1)', '2)', '3)']] as const).map(([one, two, three]): Row => ({
    name: `a paragraph that opens with ${one}`,
    draft: `# Reefs\n\n${one} We read that ${Q} [@${K}]. ${two} We looked. ${three} We left.\n`,
    after: `# Reefs\n\n${two} We looked. ${three} We left.\n`,
    gone: [`${one} We read that ${Q} [@${K}].`],
  })),
  // A number after a stop opens a sentence only where one can start: these are
  // items of one sentence, which goes whole.
  ...([
    ['a stop inside the mark', `The report (1) states “${W}.” [@${K}] (2) proposes a survey, and (3) asks for money.`],
    ['a question inside the mark', `The report (a) asks “${W}?” [@${K}] (b) proposes a survey, and (c) asks for money.`],
    ['an abbreviation at the end of an item', `The report (1) states that ${Q} [@${K}] for coral, algae, etc. (2) proposes a survey, and (3) asks for money.`],
    ['a stop inside the mark, after a colon', `The report makes three points: (1) it states “${W}.” [@${K}] (2) it proposes a survey, and (3) it asks for money.`],
    ['a stop inside the mark, in the second item', `The report (1) proposes a survey, (2) states “${W}.” [@${K}] (3) asks for money.`],
  ] as const).map(([name, sentence]): Row => ({ name: `a list in a sentence, ${name}`, draft: `${OLD} ${sentence} ${NEXT}\n`, after: `${OLD} ${NEXT}\n`, gone: [sentence] })),
  // The first number after a stop opens the list, however its words begin.
  {
    name: 'a list in a sentence, after a sentence of its own',
    draft: `${OLD} We did this. (1) we read that ${Q} [@${K}], (2) we looked and (3) we left. ${NEXT}\n`,
    after: `${OLD} We did this. ${NEXT}\n`,
    gone: [`(1) we read that ${Q} [@${K}], (2) we looked and (3) we left.`],
  },
  // The words before it on a line keep the line's end.
  ...(['\n', '\r\n'] as const).flatMap((nl): Row[] => [
    {
      name: `the last sentence of a list item, ${JSON.stringify(nl)}`,
      draft: `- First.${nl}- We slept. Smith wrote ${Q} [@${K}].${nl}- Third.${nl}`,
      after: `- First.${nl}- We slept.${nl}- Third.${nl}`,
      gone: [`Smith wrote ${Q} [@${K}].`],
    },
    {
      name: `the last two sentences of a numbered item, ${JSON.stringify(nl)}`,
      draft: `1. First.${nl}2. We slept. Smith wrote ${Q} [@${K}]. They called it ${TURN} [@${K}].${nl}3. Third.${nl}`,
      after: `1. First.${nl}2. We slept. They called it ${TURN} [@${K}].${nl}3. Third.${nl}`,
      failed: `1. First.${nl}2. We slept.${nl}3. Third.${nl}`,
      gone: [`Smith wrote ${Q} [@${K}].`],
    },
    {
      name: `the last sentence of a line that a number follows, ${JSON.stringify(nl)}`,
      draft: `# Reefs${nl}${nl}(1) We slept. We read that ${Q} [@${K}].${nl}(2) We looked.${nl}(3) We left.${nl}`,
      after: `# Reefs${nl}${nl}(1) We slept.${nl}(2) We looked.${nl}(3) We left.${nl}`,
      gone: [`We read that ${Q} [@${K}].`],
    },
    {
      name: `the last line of a paragraph, ${JSON.stringify(nl)}`,
      draft: `${OLD}${nl}Smith wrote ${Q} [@${K}].${nl}${nl}${NEXT}${nl}`,
      after: `${OLD}${nl}${nl}${NEXT}${nl}`,
      gone: [`Smith wrote ${Q} [@${K}].`],
    },
    {
      name: `the last item on its own line, ${JSON.stringify(nl)}`,
      draft: `${OLD}${nl}(1) We looked.${nl}(2) We left.${nl}(3) We read that ${Q} [@${K}].${nl}${nl}${NEXT}${nl}`,
      after: `${OLD}${nl}(1) We looked.${nl}(2) We left.${nl}${nl}${NEXT}${nl}`,
      gone: [`(3) We read that ${Q} [@${K}].`],
    },
    {
      name: `a paragraph of its own, ${JSON.stringify(nl)}`,
      draft: `${OLD}${nl}${nl}Smith wrote ${Q} [@${K}].${nl}${nl}${NEXT}${nl}`,
      after: `${OLD}${nl}${nl}${NEXT}${nl}`,
      gone: [`Smith wrote ${Q} [@${K}].`],
    },
  ]),
  // A line between two of its paragraph leaves no blank one.
  {
    name: 'a sentence on a line of its own',
    draft: `${OLD}\nSmith wrote ${Q} [@${K}].\n${NEXT}\n`,
    after: `${OLD}\n${NEXT}\n`,
    gone: [`Smith wrote ${Q} [@${K}].`],
  },
  {
    name: 'two sentences on a line of their own',
    draft: `${OLD}\nSmith wrote ${Q} [@${K}]. They called it ${TURN} [@${K}].\n${NEXT}\n`,
    after: `${OLD} They called it ${TURN} [@${K}].\n${NEXT}\n`,
    failed: `${OLD}\n${NEXT}\n`,
    gone: [`Smith wrote ${Q} [@${K}].`],
  },
  // A list that the quotation's sentence opens after it is that sentence's.
  {
    name: 'a quotation whose sentence goes on to a list of sentences',
    draft: `${OLD} We read ${Q} [@${K}] in two ways: (1) It is a claim. (2) It is a joke. ${NEXT}\n`,
    after: `${OLD} ${NEXT}\n`,
    gone: [`We read ${Q} [@${K}] in two ways: (1) It is a claim. (2) It is a joke.`],
  },
  {
    name: 'a quotation whose item goes on to a list of its own',
    draft: `${OLD} (1) We read ${Q} [@${K}] in two ways: a) It is a claim. b) It is a joke. (2) We left. ${NEXT}\n`,
    after: `${OLD} (2) We left. ${NEXT}\n`,
    gone: [`(1) We read ${Q} [@${K}] in two ways: a) It is a claim. b) It is a joke.`],
  },
  {
    name: 'the first item of a list inside an item',
    draft: `${OLD} (1) We did two things: a) We read that ${Q} [@${K}]. b) We looked. (2) We left. ${NEXT}\n`,
    after: `${OLD} (1) We did two things: b) We looked. (2) We left. ${NEXT}\n`,
    gone: [`a) We read that ${Q} [@${K}].`],
  },
  {
    name: 'every item after a colon',
    draft: `${OLD} We did two things: (1) We read that ${Q} [@${K}]. (2) They called it ${TURN} [@${K}]. ${NEXT}\n`,
    after: `${OLD} We did two things: (2) They called it ${TURN} [@${K}]. ${NEXT}\n`,
    failed: `${OLD} ${NEXT}\n`,
    gone: [`(1) We read that ${Q} [@${K}].`],
  },
  {
    name: 'a stop inside the quotation that ends a list in a sentence',
    draft: `We did two things: (1) we left and (2) we read “${W}.” [@${K}] ${NEXT}\n`,
    after: `${NEXT}\n`,
    gone: [],
  },
);

// A dashed table with its heading above the rule ends at the first blank line,
// whatever line of dashes stands further down, and table tags in code make none.
const SMITH = `Smith wrote ${Q} [@${K}].`;
const SIMPLE_TABLE = '  Claim   Kind\n  ------- ------\n  a       b\n  c       d\n\n';
for (const [name, before, after] of [
  ['a dashed table and a heading', SIMPLE_TABLE, '\n\nMethods\n-------\n\nText.\n'],
  ['a dashed table and a break', SIMPLE_TABLE, '\n\n-----\n\nText.\n'],
  ['table tags typed in code', 'The `<table>` tag opens it. ', ' The `</table>` tag closes it.\n'],
  ['blocks of code that hold a table’s tags', '```\n<table>\n```\n\n', '\n\n```\n</table>\n```\n'],
] as const) {
  ROWS.push({
    name: `a sentence between ${name}`,
    draft: `${before}${OLD} ${SMITH} ${NEXT}${after}`,
    after: `${before}${OLD} ${NEXT}${after}`,
    gone: [SMITH],
  });
}
ROWS.push({
  name: 'a row of a pipe table between a dashed one and a heading',
  draft: `${SIMPLE_TABLE}| A | B |\n|---|---|\n| ${Q} [@${K}] | x |\n| y | z |\n\nMethods\n-------\n\nText.\n`,
  after: `${SIMPLE_TABLE}| A | B |\n|---|---|\n| y | z |\n\nMethods\n-------\n\nText.\n`,
  gone: [`| ${Q} [@${K}] | x |`],
});

for (const row of ROWS) {
  test(`removing a misquotation: ${row.name}`, async () => {
    const root = seed(row.draft, misquoted(row.foundInOther));
    const { res, shown } = await revise(root, REMOVE);
    assert.equal(res.accepted, true, res.message);
    assert.equal(draftOf(root), row.after);
    assertNoLeftover(row.after, row.draft);
    // The person saw exactly the passages that left, whole.
    if (row.gone.length > 0) assert.equal(shown[0]!.p.patch.before_excerpt, row.gone.map(oneLine).join('\n'));
  });

  if (row.foundInOther) continue;
  test(`removing what a failed key was quoted for: ${row.name}`, async () => {
    const root = seed(row.draft, failedKey());
    const { res, shown } = await revise(root, REMOVE);
    assert.equal(res.accepted, true, res.message);
    assert.equal(draftOf(root), row.failed ?? row.after);
    assertNoLeftover(row.failed ?? row.after, row.draft);
    for (const passage of row.gone) assert.ok(shown[0]!.p.patch.before_excerpt.includes(oneLine(passage)), `shown: ${passage}`);
  });
}

// A form the repair cannot take apart is left as it is, and the words name the
// passage and say to edit it by hand.
const REFUSED: ReadonlyArray<readonly [name: string, draft: string, named: string]> = [
  ['the heading row of a table', `| ${Q} [@${K}] | Kind |\n| --- | --- |\n| Other | none |\n`, `| “the reefs`],
  // Only spaces, tabs and a carriage return may trail a table's rule: with any
  // other character after it the line is words, and the row below is a heading.
  ['a heading row under a rule line that ends in a no-break space',
    `| h | i |\n|---|---|\u00a0\n| ${Q} [@${K}] | x |\n|---|---|\n| 1 | 2 |\n`, `| “the reefs`],
  ['a grid table', `+---------+------+\n| ${Q} [@${K}] | s |\n+---------+------+\n| Other | none |\n+---------+------+\n`, `| “the reefs`],
  ['a table drawn with dashes', `  Claim      Kind\n  ---------- ------\n  ${Q} [@${K}]   survey\n  Other      none\n`, '“the reefs'],
  ['a multiline table with a heading', `  ------- -------\n  Claim   Kind\n  ------- -------\n  ${Q} [@${K}]  x\n\n  Other   none\n  -----------------\n\n${NEXT}\n`, '“the reefs'],
  ['a later row of a multiline table', `  ------- -------\n  First   one\n\n  ${Q} [@${K}]  x\n\n  Other   none\n  ------- -------\n\n${NEXT}\n`, '“the reefs'],
  ['a table of one column', `  -------\n  Claim\n  -------\n  ${Q} [@${K}]\n\n  Other\n  -------\n\n${NEXT}\n`, '“the reefs'],
  ['an HTML table', `<table>\n<tr><td>${Q} [@${K}]</td></tr>\n<tr><td>Other</td></tr>\n</table>\n\n${NEXT}\n`, '<tr><td>'],
  ['a block quotation inside a note that says more', `${OLD}[^1]\n\n[^1]: A remark.\n\n    > ${W} [@${K}]\n`, '> the reefs'],
  ['an item with items under it', `- Smith wrote ${Q} [@${K}].\n    - A point under it.\n`, '- Smith wrote'],
  ['an item that goes on with code', `- Smith wrote ${Q} [@${K}].\n\n      code here\n\n- ${NEXT}\n`, '- Smith wrote'],
  ['an item that goes on with a fenced code block', `- Smith wrote ${Q} [@${K}].\n\n  \`\`\`\n  code here\n  \`\`\`\n\n- ${NEXT}\n`, '- Smith wrote'],
  ['the first sentence of a LaTeX environment', `${OLD}\n\n\\begin{quote}\nSmith wrote ${Q} [@${K}]. The rest follows.\n\\end{quote}\n\n${NEXT}\n`, 'Smith wrote'],
  ['a sentence that a LaTeX environment of paragraphs runs into', `${OLD} Smith wrote ${Q} [@${K}] in\n\\begin{proof}\none part\n\nand another.\n\\end{proof}\n\n${NEXT}\n`, `${OLD} Smith wrote`],
  ['the last sentence of a LaTeX list inside another', `${OLD}\n\n\\begin{itemize}\n\\item One.\n\\begin{itemize}\n\\item A start. Smith wrote ${Q} [@${K}].\n\\end{itemize}\n\\item Two.\n\\end{itemize}\n\n${NEXT}\n`, 'Smith wrote'],
  ['a sentence between two fences that have words after them', `${OLD}[^1]\n\n[^1]: We ran\n    \`\`\`\n    code.\n    \`\`\` twice\n\n    Smith wrote ${Q} [@${K}]. ${NEXT}\n\n    \`\`\`\n    code.\n    \`\`\` twice\n`, 'Smith wrote'],
  ['an item with a fenced code block right under it', `- Smith wrote ${Q} [@${K}].\n  \`\`\`\n  code here\n  \`\`\`\n- ${NEXT}\n`, '- Smith wrote'],
];

test('a removal leaves a draft with Windows line ends as it leaves one without', () => {
  const crlf = (text: string): string => text.replace(/\r?\n/g, '\r\n');
  const drafts = [
    ...ROWS.map((row) => row.draft),
    `${OLD} Smith calls this ${Q} [@${K}], as the survey shows.\n\n${NEXT}\n`,
    `${OLD}\nSmith calls this ${Q} [@${K}] (see there).\n\n${NEXT}\n`,
  ];
  for (const draft of drafts) {
    const plain = withoutQuotations(draft.replace(/\r/g, ''), K, undefined, findCitations(draft.replace(/\r/g, '')));
    const windows = withoutQuotations(crlf(draft), K, undefined, findCitations(crlf(draft)));
    assert.equal(windows.text, crlf(plain.text), JSON.stringify(draft));
  }
});

// What a removal leaves of a formula, an environment, a comment or a code block is
// all of it or nothing, however it is typed and wherever the sentence stands.
test('no removal leaves one end of a formula, an environment, a comment or a code block', () => {
  const fence = '`'.repeat(3);
  const blocks = ['x = 1', 'x = 1.', 'x = 1. y = 2.', 'x = 1.\n\ny = 2.', 'How many? Two.'].flatMap((text) => [
    `$$\n${text}\n$$`, `$$${text}$$`, `$$\n${text}\n$$ {#eq:one}`, `$$\n${text}\n$$ (1)`, `$$\n${text}\n$$.`, `$$ ${text}\n$$`, `$$\n${text} $$`,
    `\\begin{align}\n${text}\n\\end{align}`, `\\begin{align}\n${text}\n\\end{align} words`, `\\begin{quote}\n${text}\n\\end{quote}`,
    `<!-- ${text} -->`, `<!--\n${text}\n-->`, `<!--\n${text}\n--> words`,
    `${fence}\n${text}\n${fence}`, `~~~\n${text}\n~~~`, `${fence}{.r}\n${text}\n${fence}`,
    // No fence opens after words, so the closing one opens a code block that runs on to the next.
    `A sample ${fence}\n${text}\n${fence}`, `\\begin{quote}\nA sample ${fence}\n${text}\n${fence}\n\\end{quote}`,
    `\\begin{quote}\n${text}\n\\begin{quote}\n${text}\n\\end{quote}\n${text}\n\\end{quote}`,
    `\\begin{quote}\nA start.\n$$\n${text}\n$$\n<!-- ${text} -->\n${text}\n\\end{quote}`,
  ]);
  const cited = `${Q} [@${K}]`;
  const shapes: Array<(block: string) => string> = [
    (b) => `${OLD} We obtain\n${b}\nThey call it ${cited}. ${NEXT}\n`,
    (b) => `${OLD} We obtain ${b}\nThey call it ${cited}. ${NEXT}\n`,
    (b) => `${OLD} We obtain\n${b}\nwhich they call ${cited}. ${NEXT}\n`,
    (b) => `${OLD} They call ${cited} the bound:\n${b}\n${NEXT}\n`,
    (b) => `${OLD} They call ${cited} what\n${b}\nstates. ${NEXT}\n`,
    (b) => `${OLD}\n${b}\nThey call it ${cited}.\n${b}\n${NEXT}\n`,
    (b) => `${OLD}\n\n${b}\n${b}\nThey call it ${cited}`,
    (b) => `${b}\n${b}\nthey call ${cited}\n${b}`,
    (b) => `${OLD}\n\\begin{quote}\n${b}\nThey call it ${cited}. ${NEXT}\n${b}\n\\end{quote}\n${NEXT}\n`,
    (b) => `${OLD}\n\\begin{quote}\nOne. They call it ${cited}.\n${b}\nThree.\n\\end{quote}\n${NEXT}\n`,
  ];
  const starts = ['', '- ', '- [ ] ', '1. ', 'a) ', ':   ', '> ', '[^1]: '];
  const apart = (text: string, mark: string): number => text.split(mark).length - 1;
  const ends = (text: string): number[] => [
    apart(text, '$$') % 2, apart(text, fence) % 2, apart(text, '~~~') % 2,
    apart(text, '<!--') - apart(text, '-->'), apart(text, '\\begin{') - apart(text, '\\end{'),
  ];
  let refused = 0;
  let removed = 0;
  for (const block of blocks) for (const shape of shapes) for (const start of starts) {
    const indent = start === '> ' ? '> ' : ' '.repeat(start === '' ? 0 : 4);
    const text = start + shape(block).replace(/\n(?=[^\n])/g, `\n${indent}`);
    const md = start === '[^1]: ' ? `${OLD}[^1]\n\n${text}` : text;
    const out = withoutQuotations(md, K, undefined, findCitations(md));
    if (out.refused !== undefined) {
      refused += 1;
      assert.equal(out.text, md);
      continue;
    }
    if (out.text !== md) removed += 1;
    assert.deepEqual(ends(out.text), ends(md), `${JSON.stringify(md)}\nbecame\n${JSON.stringify(out.text)}`);
  }
  // Refused: a formula or an environment that holds a blank line, and a fence that opens after words.
  assert.ok(removed > 6000 && refused < 1800, `${removed} removed, ${refused} refused`);
});

for (const [name, draft, named] of REFUSED) {
  test(`removing a misquotation is refused, to be done by hand: ${name}`, async () => {
    const root = seed(draft, misquoted());
    const { res, shown } = await revise(root, REMOVE);
    assert.equal(res.accepted, false);
    assert.equal(draftOf(root), draft);
    assert.equal(shown.length, 0, 'nothing is put to the user');
    assert.match(res.message, /edit DRAFT\.md by hand/);
    assert.ok(res.message.includes(named), res.message);
  });
}

test('removing what a failed key was quoted for is refused where a block quotation is a table', async () => {
  const draft = `> | A | B |\n> |---|---|\n> | ${Q} [@${K}] | x |\n> | y | z |\n\n${NEXT}\n`;
  const root = seed(draft, failedKey());
  const { res, shown } = await revise(root, REMOVE);
  assert.equal(res.accepted, false);
  assert.equal(draftOf(root), draft);
  assert.equal(shown.length, 0, 'nothing is put to the user');
  assert.match(res.message, /a table that cannot lose a row by itself[^]*edit DRAFT\.md by hand/);
});

test('a note that held only a failed citation goes without the mark typed in code', async () => {
  const root = seed(`Code \`x[^1]\` stays. A claim.[^1]\n\n[^1]: [@${K}].\n`, failedKey());
  const { res } = await revise(root, REMOVE);
  assert.equal(res.accepted, true, res.message);
  assert.equal(draftOf(root), 'Code `x[^1]` stays. A claim.\n');
});

/** `pensmith plan 1 --revise --yolo` offline on a failed section holding `draft`: what it printed, and the draft after. */
function reviseByCommand(draft: string): { out: string; status: number | null; after: string } {
  const root = seed(draft, misquoted());
  const r = runCli(['plan', '1', '--slug', 'arrays', '--revise', '--yolo'], root, { PENSMITH_NO_LLM: '1', PENSMITH_OFFLINE: '1' });
  return { out: `${r.stdout}\n${r.stderr}`, status: r.status, after: draftOf(root) };
}

test('pensmith plan --revise takes a quotation out of a footnote and leaves the note', () => {
  const r = reviseByCommand(`${OLD} The survey was blunt.[^1]\n\n[^1]: It said ${Q} [@${K}, p. 3]. It was right about the dates.\n`);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.after, `${OLD} The survey was blunt.[^1]\n\n[^1]: It was right about the dates.\n`, r.out);
});

test('pensmith plan --revise names the passage it cannot take out, and leaves the draft', () => {
  const draft = `| ${Q} [@${K}] | Kind |\n| --- | --- |\n| Other | none |\n`;
  const r = reviseByCommand(draft);
  assert.equal(r.after, draft);
  assert.match(r.out, /the heading row of a table \("\| “the reefs[^]*edit DRAFT\.md by hand/);
});

test('prose between two tables, or between headings underlined with dashes, is not taken for a table', () => {
  for (const [before, after] of [
    ['  -------\n  one\n  -------\n\n', '\n\n  -------\n  two\n  -------\n'],
    ['Title\n-----\n\n', '\n\nMore\n----\n\nText.\n'],
  ]) {
    const draft = `${before}${OLD} Smith wrote ${Q} [@${K}]. ${NEXT}${after}`;
    const { text, refused } = withoutQuotations(draft, K, { start: W.slice(0, 40), foundIn: [] }, findCitations(draft));
    assert.equal(refused, undefined);
    assert.equal(text, `${before}${OLD} ${NEXT}${after}`);
  }
});

// The same helper over the recorded corpus of quotation forms: whatever a
// repair takes from one of them, it leaves none of the above behind.
test('a repair of any form in the corpus leaves nothing broken behind', () => {
  // A floor for each file, so that a renamed field cannot empty one of the runs.
  for (const [file, atLeast] of [['quote-credit-forms.json', 250], ['quote-mark-forms.json', 150]] as const) {
    // The two files name a row's draft differently.
    const rows = JSON.parse(readFileSync(new URL(`./fixtures/${file}`, import.meta.url), 'utf8')) as Array<{ md?: string; text?: string }>;
    let repaired = 0;
    const wrong: string[] = [];
    for (const row of rows) {
      const md = row.md ?? row.text;
      assert.equal(typeof md, 'string', `every row of ${file} holds a draft`);
      try { assertNoLeftover(md!); } catch { continue; }
      const cites = findCitations(md!);
      for (const key of new Set(cites.flatMap((c) => c.items.map((i) => i.key)))) {
        for (const misquote of [{ start: '', foundIn: [] }, undefined]) {
          const { text } = withoutQuotations(md!, key, misquote, cites);
          if (text === md) continue;
          repaired += 1;
          try { assertNoLeftover(text, md); } catch (e) { wrong.push(`${JSON.stringify(md)} -> ${JSON.stringify(text)}: ${(e as Error).message.split('\n')[0]}`); }
        }
      }
    }
    assert.ok(repaired >= atLeast, `${repaired} repairs made of ${file}`);
    assert.deepEqual(wrong, []);
  }
});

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
