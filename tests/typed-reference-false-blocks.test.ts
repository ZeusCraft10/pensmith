// tests/typed-reference-false-blocks.test.ts — text that only looks like a
// typed reference list is not one: a list item of prose that opens with a short
// name and a full stop, a mean and its range typed like a volume, issue and
// pages, a place typed with the abbreviation that reads as initials, and the
// year-bearing prose under a history paper's "Sources" or a count of
// "Citations".
//
// Each case is read by the grammar alone, by the real `pensmith verify`, and
// by the drafter's own check (draftProblems); the Pandoc cross-check of the
// same forms is in verify-pandoc-crosscheck.test.ts. The shapes that are a
// typed reference list keep blocking, and the reason that names them also
// says how to write text that only looks like one.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findRawCitations } from '../bin/lib/citation-grammar.js';
import { draftProblems } from '../bin/lib/drafter-input.js';
import {
  CITATION_COUNTS, PLACES, PROSE_LIST_ITEMS, PROSE_LISTS_DRAFT, REFERENCE_LIST_ITEMS, SOURCES_ROWS, SOURCES_THEN_FINDINGS,
  SOURCES_THEN_FINDINGS_SETEXT, STATISTICS, STATISTICS_DRAFT,
} from './lib/typed-reference-forms.js';
import { rawKeys, verificationMd, verifySection, VISIBLE_ISLANDS_BIB } from './lib/verify-cli.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);

/** What `findRawCitations` reads in `md` as typed text, as the text of each row. */
const raws = (md: string): string[] => findRawCitations(md).map((r) => r.raw);

test('a list item of prose that opens with a short name and a full stop is no reference list', () => {
  for (const item of PROSE_LIST_ITEMS) assert.deepEqual(raws(`${item}\n`), [], item);
  // A list of them, as a draft holds them, in both kinds of list.
  assert.deepEqual(raws(`${PROSE_LIST_ITEMS.slice(0, 2).join('\n')}\n\n${PROSE_LIST_ITEMS.slice(6).join('\n')}\n`), []);
  // Henry VIII is not a Vancouver name, and was never flagged: the rule is the same for all of them.
  assert.deepEqual(raws('- Henry VIII. He broke with Rome. The act passed in 1534.\n'), []);
});

test('a list item that names its authors, a title and a publisher, volume or place before the year is a reference list', () => {
  for (const item of REFERENCE_LIST_ITEMS) {
    const rows = raws(`Text [@k].\n\n${item}\n`);
    // The item as one row, or the part of it that a pattern of its own reads (a volume and its pages).
    assert.ok(rows.length > 0 && rows.every((r) => item.includes(r)), `${item}: ${JSON.stringify(rows)}`);
  }
  // The APA entry keeps being read by its own pattern.
  assert.ok(raws('- Ghost, G. (2020). Title. *J*, 3, 1–10.\n').includes('Ghost, G. (2020)'));
  // A name and a year in a sentence of prose are not that evidence.
  assert.deepEqual(raws('- Smith, John. He argued the point. The reply came much later in 2021.\n'), []);
  // Under a heading that sure names a reference list, every item is an entry whatever it says, as before.
  assert.deepEqual(raws(`## References\n\n${PROSE_LIST_ITEMS[0]}\n`), ['## References', PROSE_LIST_ITEMS[0]]);
});

test('a mean and its range typed like a volume, issue and pages is no reference', () => {
  for (const s of STATISTICS) assert.deepEqual(raws(s), [], s);
  // In a pipe table, where the cell stands alone, and in a simple table, where it stands after its row's name.
  assert.deepEqual(raws('| Measure | Value |\n|---|---|\n| Follow-up, months | 12 (6), 3–24 |\n'), []);
  assert.deepEqual(raws('-----  ------\nAge    54 (12), 21-80\n'), []);
  // The citation's own locator was never read as one.
  assert.deepEqual(raws('See [@k, 3(2), pp. 1-10].'), []);
});

test('a measure typed with a label, a rate, a second group or a bullet is no volume, issue and pages either', () => {
  for (const s of [
    'Age was 54 (12), 21-80 in group A and 51 (11), 20-79 in group B.',
    'Group A: 34 (8), 21–60; Group B: 36 (9), 22–58.',
    'Mean Age: 54 (12), 21-80.',
    'median PSA 8 (5), 2-40 ng/ml.',
    '- Age, mean (SD), range: 34 (8), 21–60.',
    'Mean Age    54 (12), 21-80\n',
    '| Measure | Value |\n|---|---|\n| Mean Age | 54 (12), 21-80 |',
  ]) assert.deepEqual(raws(s), [], s);
  // A bullet that is an entry (a sentence before the journal) still is one.
  assert.deepEqual(raws('- Doe, Jane. A study of ghosts. ghost studies 12(3), 45-67.\n'), ['12(3), 45-67']);
});

test('a volume, issue and pages after a journal, a quoted or emphasised title or a list item is a reference', () => {
  assert.deepEqual(raws('Ghost Monthly 12(3), 45-67.'), ['12(3), 45-67']);
  assert.deepEqual(raws('See Ghost Monthly 12(3), 45-67.'), ['12(3), 45-67']);
  assert.deepEqual(raws('As shown in Ghost Monthly 12(3), 45-67.'), ['12(3), 45-67']);
  assert.deepEqual(raws('The result is in *Nature* 12(3), 45-67 for the details.'), ['12(3), 45-67']);
  assert.deepEqual(raws('Ghost, G. "Ghost paper." 12(3), 45-67.'), ['12(3), 45-67']);
  assert.deepEqual(raws('Smith, J. (2019). A study. 12(3), 45-67.').filter((r) => r.includes('12(3)')), ['12(3), 45-67']);
  // A formula Pandoc prints as typed is read as before, without a title.
  assert.deepEqual(raws('A ratio $x = 12(3), 45-67 \\jobname$ holds.'), ['12(3), 45-67']);
});

test('a place typed with an abbreviation that reads as initials is no author and year', () => {
  for (const s of PLACES) assert.deepEqual(raws(s), [], s);
  // An author whose initials spell one, at the start of an entry, is an entry.
  assert.deepEqual(raws('Smith, D.C. (2019). A study of ghosts.'), ['Smith, D.C. (2019)']);
  assert.deepEqual(raws('Ghost, G., & Phantom, P. (2021). A study.'), ['Ghost, G., & Phantom, P. (2021)']);
});

test('the year-bearing lines under a bold or a setext "Sources" stop at the next heading', () => {
  const bold = SOURCES_THEN_FINDINGS(KEY);
  assert.deepEqual(raws(bold), SOURCES_ROWS);
  assert.deepEqual(raws(SOURCES_THEN_FINDINGS_SETEXT(KEY)), ['Sources', '- Parish registers, 1840-1855']);
  // A heading in sentence case, bold or underlined, ends it as well.
  assert.deepEqual(raws(bold.replace('**Findings**', '**Key findings**\n')), SOURCES_ROWS);
  assert.deepEqual(raws(SOURCES_THEN_FINDINGS_SETEXT(KEY).replace('Findings\n--------', 'Key findings\n------------')), ['Sources', '- Parish registers, 1840-1855']);
});

test('a label before the first entry of a list of sources is no end of it, and a reference list is divided by labels', () => {
  for (const label of ['Primary Sources', '**Books**']) {
    assert.deepEqual(raws(`## Sources\n\n${label}\n\nGerald Ghost. 2021. Phantom Title. Phantom Press.\n`), ['## Sources', 'Gerald Ghost. 2021. Phantom Title. Phantom Press.'], label);
  }
  assert.deepEqual(
    raws('Text.\n\n## References\n\n**Books**\n\nGhost, G. 2021. Title. Press.\n\n**Articles**\n\nPhantom, P. 2020. Title. J 3: 1-10.\n'),
    ['## References', 'Ghost, G. 2021. Title. Press.', 'Phantom, P. 2020. Title. J 3: 1-10.'],
  );
});

test('prose bullets about citation counts under "Citations" are no reference list', () => {
  assert.deepEqual(raws(CITATION_COUNTS(KEY)), []);
  assert.deepEqual(raws('### Citations\n\n- Most papers received fewer than ten citations by 2020.\n\nThe counts were taken in 2021.\n'), []);
});

test('under a heading that may name something else, the sweep of year-bearing lines ends at the first paragraph that holds no entry', () => {
  // The heading and its entries, and a paragraph of prose after them.
  assert.deepEqual(raws('## Sources\n\n- Parish registers, 1840-1855\n\nThe registers record 412 burials in 1847 alone.\n'), ['## Sources', '- Parish registers, 1840-1855']);
  // Prose before the first entry stops it as well.
  assert.deepEqual(raws('## Sources\n\nThe data come from the 2019 census.\n\n- Archive of the Harbour Board, minutes 1851-1880.\n'), ['## Sources', '- Archive of the Harbour Board, minutes 1851-1880.']);
  // In the paragraph of an entry the sweep goes on, as it did.
  assert.deepEqual(
    raws('## Sources\n\nGerald Ghost. 2021. Phantom Title. Phantom Press.\nThe harbour minutes of 1851.\n'),
    ['## Sources', 'Gerald Ghost. 2021. Phantom Title. Phantom Press.', 'The harbour minutes of 1851.'],
  );
  // Under a heading that sure names a reference list every line with a year stays one.
  assert.deepEqual(raws('## References\n\n- Parish registers, 1840-1855\n\nThe registers record 412 burials in 1847 alone.\n'), [
    '## References', '- Parish registers, 1840-1855', 'The registers record 412 burials in 1847 alone.',
  ]);
});

test('a list item under a heading that may name something else is an entry when it is shaped like one, is title-like or ends in a source', () => {
  for (const item of ['- Smith, John. Ghost Title. Phantom Press, 2020.', '1. Smith J. Ghost paper. Phantom Letters 2021.', '- Parish Registers', '- Harbour Board Minutes. Hull, 1851.', '- Parish registers, 1840-1855', '- Archive of the Harbour Board, minutes 1851-1880.']) {
    assert.deepEqual(raws(`## Sources\n\n${item}\n`), ['## Sources', item], item);
  }
  for (const item of ['- Most papers received fewer than ten citations by 2020.', '- The harbour was dredged in 1851.']) {
    assert.deepEqual(raws(`## Sources\n\n${item}\n`), [], item);
  }
});

test('through the real verify, prose lists, statistics and counts of citations pass, and a Sources heading blocks only its own entries', () => {
  for (const draft of [PROSE_LISTS_DRAFT(KEY), STATISTICS_DRAFT(KEY), CITATION_COUNTS(KEY)]) {
    const v = verifySection(draft, BIB);
    assert.deepEqual(rawKeys(v), [], v.out);
    assert.equal(v.status, 0, v.out);
    assert.equal(v.record.status, 'verified');
  }
  for (const draft of [SOURCES_THEN_FINDINGS(KEY), SOURCES_THEN_FINDINGS_SETEXT(KEY)]) {
    const v = verifySection(draft, BIB);
    assert.equal(v.status, 2, v.out);
    assert.deepEqual(rawKeys(v).map((k) => k.replace(/^\*\*|\*\*$/g, '')), ['Sources', '- Parish registers, 1840-1855'], v.out);
  }
});

test('the drafter is not told to delete a statistic or a prose list, and is told how to write a reference list that is not one', () => {
  const ok = (draft: string): string[] => draftProblems({ draft, gaps: [] }, ['k']);
  assert.deepEqual(ok('Age, mean (SD), range: 34 (8), 21–60 years [@k].'), []);
  assert.deepEqual(ok('The summit in Washington, D.C. (2019) agreed a plan [@k].'), []);
  assert.deepEqual(ok(`${PROSE_LIST_ITEMS.slice(0, 2).join('\n')}\n\nA claim [@k].\n`), []);
  const problems = ok('A claim [@k].\n\n- Smith, John. Ghost Title. Phantom Press, 2020.\n').join('\n');
  assert.match(problems, /^it types a reference list, "- Smith, John\. Ghost Title\. Phantom Press, 2020\."; leave it out/);
  assert.match(problems, /if it is not a reference list, write a backslash before its opening bracket, `\\\(`, or before the full stop after the first words of the item, `Group A\\\.`/);
});

test('the reason of a typed reference list says how to write text that only looks like one, and both ways read as text', () => {
  const v = verifySection(`# Introduction\n\nEvery lattice point is visible from the origin [@${KEY}].\n\n- Smith, John. Ghost Title. Phantom Press, 2020.\n`, BIB);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rawKeys(v), ['- Smith, John. Ghost Title. Phantom Press, 2020.']);
  const md = verificationMd(v);
  assert.match(md, /if it is not a reference list, write a backslash before its opening bracket, `\\\(`, or before the full stop after the first words of the item, `Group A\\\.`/);
  // The full stop after the item's first words, and the bracket.
  assert.deepEqual(raws('- Smith, John\\. Ghost Title. Phantom Press, 2020.\n'), []);
  assert.deepEqual(raws('- Group A\\. Participants were recruited. They were followed until 2021.\n'), []);
  assert.deepEqual(raws('Ghost, G., & Phantom, P. \\(2021). Ghost paper.\n'), []);
  assert.deepEqual(raws('Age was 34 \\(8), 21-60 years.\n'), []);
});
