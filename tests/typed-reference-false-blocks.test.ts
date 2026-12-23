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
  AFTER_A_RULE, CITATION_COUNTS, PLACE_AUTHOR_ENTRIES, PLACES, PLACES_DRAFT, PROSE_LIST_ITEMS, PROSE_LISTS_DRAFT, REFERENCE_LIST_ITEMS, SOURCES_ROWS,
  SOURCES_THEN_FINDINGS, SOURCES_THEN_FINDINGS_SETEXT, STATISTICS, STATISTICS_DRAFT, VOLUME_ENTRIES,
} from './lib/typed-reference-forms.js';
import { needsTool, pathWithoutPandoc } from './lib/export-fixture.js';
import { rawKeys, verificationMd, verifySection, VISIBLE_ISLANDS_BIB } from './lib/verify-cli.js';

const KEY = 'islands';
const BIB = VISIBLE_ISLANDS_BIB(KEY);

/**
 * `body` run in the verifier's two readings of a draft: its own alone, and
 * with Pandoc's printed text read too (where Pandoc is installed). A text
 * that passes in one and blocks in the other is a false block of the
 * second.
 */
function inBothReadings(name: string, body: (env: Record<string, string>) => void): void {
  test(`${name}, without Pandoc`, () => body({ PATH: pathWithoutPandoc() }));
  test(`${name}, with Pandoc`, needsTool('pandoc'), () => body({}));
}

const intro = (...blocks: string[]): string =>
  `# Introduction\n\nEvery lattice point of the plane is visible from the origin, as the note shows [@${KEY}].\n\n${blocks.join('\n\n')}\n`;

/** What `findRawCitations` reads in `md` as typed text, as the text of each row. */
const raws = (md: string): string[] => findRawCitations(md).map((r) => r.raw);

test('a list item of prose that opens with a short name and a full stop is no reference list', () => {
  for (const item of PROSE_LIST_ITEMS) assert.deepEqual(raws(`${item}\n`), [], item);
  // A list of them, as a draft holds them, in both kinds of list.
  assert.deepEqual(raws(`${PROSE_LIST_ITEMS.slice(0, 2).join('\n')}\n\n${PROSE_LIST_ITEMS.slice(6).join('\n')}\n`), []);
  // Henry VIII is not a Vancouver name, and was never flagged: the rule is the same for all of them.
  assert.deepEqual(raws('- Henry VIII. He broke with Rome. The act passed in 1534.\n'), []);
  // A kind of work is a tail only with the words of a work before it and the year at its end: not `See the report`, `Our thesis`, `Second edition`.
  for (const tail of ['See the report, 2020.', 'Our thesis, 2020.', 'Second edition, 2023.', 'The final report, 2020, was late.', 'A report, 2020.']) {
    assert.deepEqual(raws(`- Doe, Jane. A study of ghosts. ${tail}\n`), [], tail);
  }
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
  assert.deepEqual(raws('Measure      Value\n-----------  --------------\nMean Age     54 (12), 21-80\n'), []);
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
    '| Measure | Value |\n|---|---|\n| Mean Age | 54 (12), 21-80 |',
    'Measure      Value\n-----------  --------------\nMean Age     54 (12), 21-80\n',
  ]) assert.deepEqual(raws(s), [], s);
  // A bullet that is an entry (a sentence before the journal) still is one.
  assert.deepEqual(raws('- Doe, Jane. A study of ghosts. ghost studies 12(3), 45-67.\n'), ['12(3), 45-67']);
  // The bracket's escape clears a measure that follows capitalised words or an acronym with no unit.
  assert.deepEqual(raws('Mean Age 54 \\(12), 21-80 was reported.'), []);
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

test('a volume, issue and pages after one capitalised word that opens a line, or a name on the line before, is a reference', () => {
  for (const { md, row } of VOLUME_ENTRIES) assert.deepEqual(raws(md), [row], md);
  // Outside a table, a gap of spaces or a tab says nothing: Pandoc prints one space.
  assert.deepEqual(raws('Ghost Monthly  12(3), 45-67 shows it.'), ['12(3), 45-67']);
  // A word that opens a line before a year in brackets is a label (`Session 3 (2021), 10-12`).
  assert.deepEqual(raws('Session 3 (2021), 10–12 was held in Oslo.'), []);
  // The name wraps within its paragraph and its item, not onto a volume after a blank line or in the next item.
  assert.deepEqual(raws('It appeared in Ghost Monthly\n\n12(3), 45-67 followed.\n'), []);
  assert.deepEqual(raws('- Ghost Monthly\n- 12(3), 45-67 followed.\n'), []);
});

test('a line of many volumes is read with a window of context for each, not the whole line', () => {
  const line = 'Ghost Monthly 12(3), 45-67 '.repeat(8000);
  const t0 = Date.now();
  assert.equal(findRawCitations(`Text.\n\n${line}\n`).length, 8000);
  // 8000 volumes in one line of 216 KB: each volume's context is a window of its own, not the line
  // (a few tenths of a second; a context read from the whole line takes about 10 s).
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
});

test('a place typed with an abbreviation that reads as initials is no author and year', () => {
  for (const s of PLACES) assert.deepEqual(raws(s), [], s);
  // An author whose initials spell one is an entry when the bracket is followed by the title, at the start of a sentence.
  assert.deepEqual(raws('Smith, D.C. (2019). A study of ghosts.'), ['Smith, D.C. (2019)']);
  assert.deepEqual(raws('- Smith, L.A. (2019) A study of ghosts. Ghost Press.'), ['Smith, L.A. (2019)']);
  assert.deepEqual(raws('Smith, D.C., & Jones, A.B. (2019). A study.'), ['Smith, D.C., & Jones, A.B. (2019)']);
  assert.deepEqual(raws('Ghost, G., & Phantom, P. (2021). A study.'), ['Ghost, G., & Phantom, P. (2021)']);
  // Where no sentence carries on to it, as after a heading, a label or a line with no stop, it opens a block and is an entry.
  for (const { md, row } of PLACE_AUTHOR_ENTRIES) assert.deepEqual(raws(md), [row], md);
  assert.deepEqual(raws('## Key study\n\nSmith, D.C. (2019). A study.'), ['Smith, D.C. (2019)']);
  // A soft wrap is no break: the place after `held in` and a line break stays a place, a blank line makes it a block's start.
  assert.deepEqual(raws('The summit was held in\nWashington, D.C. (2019). The next one was in Paris.'), []);
  assert.deepEqual(raws('The summit was held in\n\nWashington, D.C. (2019). The next one was in Paris.'), ['Washington, D.C. (2019)']);
});

test('a dashed line alone in its block is a thematic break and opens no table', () => {
  for (const { md, rows } of AFTER_A_RULE) assert.deepEqual(raws(md), rows, md);
  // Next to its rows a dashed line is a table's: the cell after the two-space gap stays a cell.
  assert.deepEqual(raws('Mean Age    54 (12), 21-80'), ['54 (12), 21-80']);
  assert.deepEqual(raws('Measure      Value\n-----------  --------------\nMean Age     54 (12), 21-80\n'), []);
  assert.deepEqual(raws('Measure   Value\n- - -\nMean Age   54 (12), 21-80\n'), []);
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

test('a label in the middle of a list of sources ends nothing, and an introduction before the first entry stops no sweep', () => {
  const ghost = 'Gerald Ghost. 2021. Phantom Title. Phantom Press.';
  const phantom = 'Paul Phantom. 2020. Ghost Title. Ghost Press.';
  assert.deepEqual(raws(`## Sources\n\n${ghost}\n\nParish Registers of Hull\n\n${phantom}\n`), ['## Sources', ghost, phantom]);
  assert.deepEqual(raws(`**Sources**\n\n${ghost}\n\n**Secondary**\n\n${phantom}\n`), ['**Sources**', ghost, phantom]);
  // A heading that is followed by prose still ends the list.
  assert.deepEqual(raws(`**Sources**\n\n${ghost}\n\n**Findings**\n\nMortality rose sharply in 1847 and fell after 1850.\n`), ['**Sources**', ghost]);
  // The continuation of an entry in its own paragraph is swept, with or without a sentence before the first entry.
  const entry = 'Gerald Ghost. 2021. Phantom Title. Phantom Press.\nThe harbour minutes of 1851.';
  assert.deepEqual(raws(`## Sources\n\nThe following were consulted.\n\n${entry}\n`), ['## Sources', ghost, 'The harbour minutes of 1851.']);
  // Prose after the first entry still ends the sweep.
  assert.deepEqual(raws(`## Sources\n\n${ghost}\n\nThe registers record 412 burials in 1847 alone.\n\nThe harbour minutes of 1851.\n`), ['## Sources', ghost]);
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

inBothReadings('through the real verify, prose lists, statistics, places and counts of citations pass, and a Sources heading blocks only its own entries', (env) => {
  for (const draft of [PROSE_LISTS_DRAFT(KEY), STATISTICS_DRAFT(KEY), CITATION_COUNTS(KEY), PLACES_DRAFT(KEY)]) {
    const v = verifySection(draft, BIB, env);
    assert.deepEqual(rawKeys(v), [], v.out);
    assert.equal(v.status, 0, v.out);
    assert.equal(v.record.status, 'verified');
  }
  for (const draft of [SOURCES_THEN_FINDINGS(KEY), SOURCES_THEN_FINDINGS_SETEXT(KEY)]) {
    const v = verifySection(draft, BIB, env);
    assert.equal(v.status, 2, v.out);
    assert.deepEqual(rawKeys(v).map((k) => k.replace(/^\*\*|\*\*$/g, '')), ['Sources', '- Parish registers, 1840-1855'], v.out);
  }
});

inBothReadings('through the real verify, a sole author whose initials spell a place is an entry where a block opens, and a place after a rule is read as in Pandoc', (env) => {
  for (const { md, row } of PLACE_AUTHOR_ENTRIES) {
    const v = verifySection(intro(md), BIB, env);
    assert.equal(v.status, 2, `${md}\n${v.out}`);
    assert.deepEqual(rawKeys(v), [row], md);
  }
  // A text after a thematic break typed with spaces is read as the draft's and Pandoc's readings agree: the same rows, in both readings.
  for (const { md, rows } of AFTER_A_RULE) {
    const v = verifySection(intro(md), BIB, env);
    assert.deepEqual(rawKeys(v), rows, `${md}\n${v.out}`);
    assert.equal(v.status, rows.length === 0 ? 0 : 2, `${md}\n${v.out}`);
  }
});

inBothReadings('through the real verify, a statistic typed in a formula and again in prose is read as each stands', (env) => {
  // The formula's copy is the formula's; the prose copy has no title before it.
  const same = verifySection(intro('The ratio $x = 12(3), 45-67$ held, and the age was 12(3), 45-67.'), BIB, env);
  assert.deepEqual(rawKeys(same), [], same.out);
  assert.equal(same.status, 0, same.out);
  // A copy after a journal's name is a reference, a formula alongside or not.
  const named = verifySection(intro('The ratio $x = 12(3), 45-67$ held, as Ghost Monthly 12(3), 45-67 reports.'), BIB, env);
  assert.deepEqual(rawKeys(named), ['12(3), 45-67'], named.out);
  assert.equal(named.status, 2, named.out);
});

inBothReadings('through the real verify, a list item that gives its publication kind, or a volume after a name, is a typed reference list', (env) => {
  const items = REFERENCE_LIST_ITEMS.filter((item) => !item.startsWith('- Doe, Jane. A study of ghosts. Ghost studies'));
  const v = verifySection(intro(items.join('\n')), BIB, env);
  assert.equal(v.status, 2, v.out);
  const keys = rawKeys(v);
  // One row for each item, or for the part of it a pattern of its own reads.
  for (const item of items) assert.ok(keys.some((k) => item.includes(k) || k.includes(item.replace(/^(?:[-*+]|\d+\.)[ \t]+/, ''))), `${item}\n${keys.join('\n')}`);
  for (const { md, row } of VOLUME_ENTRIES) {
    const w = verifySection(intro(md), BIB, env);
    assert.equal(w.status, 2, `${md}\n${w.out}`);
    assert.deepEqual(rawKeys(w), [row], md);
  }
});

inBothReadings('through the real verify, the reason of a typed reference list names two escapes, and each one makes the item text', (env) => {
  const item = '- Smith, John. Ghost Title. Phantom Press, 2020.';
  const v = verifySection(intro(item), BIB, env);
  assert.equal(v.status, 2, v.out);
  assert.deepEqual(rawKeys(v), [item]);
  assert.match(verificationMd(v), /write a backslash before its opening bracket, `\\\(`, or before the full stop after the first words of the item, `Group A\\\.`/);
  // The full stop after the first words, where Pandoc prints no backslash.
  for (const escaped of [
    '- Smith, John\\. Ghost Title. Phantom Press, 2020.',
    '- Group A\\. Participants were recruited. Phantom Press, 2021.',
    // Another marker, a block quote, a nested item and an item that wraps: Pandoc prints each of them its own way.
    '* Group A\\. Participants were recruited. Phantom Press, 2021.',
    '1. Group A\\. Participants were recruited. Phantom Press, 2021.',
    '1) Group A\\. Participants were recruited. Phantom Press, 2021.',
    '> - Group A\\. Participants were recruited. Phantom Press, 2021.',
    '- The sites were these.\n  - Group A\\. Participants were recruited. Phantom Press, 2021.',
    '- Group A\\. Participants were\n  recruited. Phantom Press, 2021.',
  ]) {
    const w = verifySection(intro(escaped), BIB, env);
    assert.deepEqual(rawKeys(w), [], `${escaped}\n${w.out}`);
    assert.equal(w.status, 0, `${escaped}\n${w.out}`);
  }
  // Under a heading that may name something else the entry's escape clears the heading too, which Pandoc's prose reads for the entry.
  for (const escaped of [
    '## Sources\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.',
    '**Sources**\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.',
    'Sources\n-------\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.',
    '### Citations\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.\n\nPaul Phantom\\. 2020. Ghost Title. Ghost Press.',
    '## Sources\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.\n\n## Citations\n\nPaul Phantom\\. 2020. Ghost Title. Ghost Press.',
    // The bracket's escape, and both, under the heading.
    '## Sources\n\nGhost, G., & Phantom, P. \\(2021). Ghost paper.',
    '**Sources**\n\nGhost, G., & Phantom, P. \\(2021). Ghost paper.\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.',
  ]) {
    const w = verifySection(intro(escaped), BIB, env);
    assert.deepEqual(rawKeys(w), [], `${escaped}\n${w.out}`);
    assert.equal(w.status, 0, `${escaped}\n${w.out}`);
  }
  // An entry that is not escaped keeps the heading blocked, with its row; so does one in a later section of the paper.
  const mixed = verifySection(intro('## Sources\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.\n\nPaul Phantom. 2020. Ghost Title. Ghost Press.'), BIB, env);
  assert.equal(mixed.status, 2, mixed.out);
  assert.deepEqual(rawKeys(mixed), ['## Sources', 'Paul Phantom. 2020. Ghost Title. Ghost Press.']);
  const copy2 = verifySection(intro('## Sources\n\nGhost, G., & Phantom, P. \\(2021). Ghost paper.\n\nGhost, G., & Phantom, P. (2021). Ghost paper.'), BIB, env);
  assert.equal(copy2.status, 2, copy2.out);
  assert.deepEqual(rawKeys(copy2), ['## Sources', 'Ghost, G., & Phantom, P. (2021)']);
  const later = verifySection(intro('## Sources\n\nGerald Ghost\\. 2021. Phantom Title. Phantom Press.\n\n## Methods\n\n- Smith, John. Ghost Title. Phantom Press, 2020.'), BIB, env);
  assert.equal(later.status, 2, later.out);
  assert.deepEqual(rawKeys(later), ['- Smith, John. Ghost Title. Phantom Press, 2020.']);
  // Each escape is one item's: an unescaped copy, and an escape the item is still read through, block.
  const copy = verifySection(intro('- Group A\\. Participants were recruited. Phantom Press, 2021.\n- Group A. Participants were recruited. Phantom Press, 2021.'), BIB, env);
  assert.equal(copy.status, 2, copy.out);
  assert.deepEqual(rawKeys(copy), ['- Group A. Participants were recruited. Phantom Press, 2021.']);
  for (const later of ['- Smith, John. Ghost Title. Phantom\\. Press, 2020.', '- Smith, John. Ghost Title\\. Phantom Press, 2020.']) {
    const w = verifySection(intro(later), BIB, env);
    assert.equal(w.status, 2, `${later}\n${w.out}`);
    assert.equal(rawKeys(w).length, 1, w.out);
  }
  // The bracket.
  for (const escaped of ['Ghost, G., & Phantom, P. \\(2021). Ghost paper.', 'Age was 34 \\(8), 21-60 years.']) {
    const w = verifySection(intro(escaped), BIB, env);
    assert.deepEqual(rawKeys(w), [], `${escaped}\n${w.out}`);
    assert.equal(w.status, 0, `${escaped}\n${w.out}`);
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
