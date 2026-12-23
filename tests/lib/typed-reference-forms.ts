// tests/lib/typed-reference-forms.ts — text that only looks like a typed
// reference list, and the shapes that are one.
//
// The false-block cases are the ways prose, statistics and a history paper's
// "Sources" held a block; the true ones are the shapes a typed reference list
// takes outside a reference heading, which must keep blocking. The unit test
// and the Pandoc cross-check test read the same forms, so the two readings
// cannot drift apart.
//
// Not a test file (the runner collects only *.test.ts).

/** List items that open with a short name and a full stop and then run on in prose with a year in a later sentence. */
export const PROSE_LIST_ITEMS: readonly string[] = [
  '- Group A. Participants were recruited in a clinic. They were followed until 2021.',
  '- Group B. Controls were matched to the first group. They were followed until 2022.',
  '1. Stage A. Samples were drawn from the site. The stage ran in 2022.',
  '2. Stage B. Samples were weighed. The stage ran in 2023.',
  '- Edward VI. He reformed the church. The prayer book came in 1549.',
  '- Mary I. She reversed it. The old rite returned in 1553.',
  '1. Lyon, France. The first site opened early. It is the largest since 2015.',
  '2. Curie, Marie. She won the prize in 1903. She won again in 1911.',
];

/** A draft whose lists are those items, and nothing else but a citation. */
export const PROSE_LISTS_DRAFT = (key: string): string => [
  '# Introduction',
  '',
  `Every lattice point of the plane is visible from the origin, as the note shows [@${key}].`,
  '',
  ...PROSE_LIST_ITEMS.slice(0, 2),
  '',
  ...PROSE_LIST_ITEMS.slice(2, 4),
  '',
  ...PROSE_LIST_ITEMS.slice(4, 6),
  '',
  ...PROSE_LIST_ITEMS.slice(6),
  '',
].join('\n');

/** Statistics typed as a volume, issue and pages, one to a line or sentence, with what follows each range. */
export const STATISTICS: readonly string[] = [
  'Doses were 10 (2), 5-15 mg.',
  'Age was 54 (12), 21-80 years.',
  '| Follow-up, months | 12 (6), 3–24 |',
  'Age, mean (SD), range: 34 (8), 21–60 points [@k].',
  'Age, median (IQR), range: 5 (3–8), 1–30.',
  'Session 3 (2021), 10–12 March was held in Oslo.',
  'Population grew 3(2), 1-10 per cent.',
  'The share was 12 (4), 20-30 % of the sample.',
];

/** Places typed with an abbreviation that reads as a surname's initials, mid-sentence and at a sentence's end. */
export const PLACES: readonly string[] = [
  'The summit in Washington, D.C. (2019) agreed a plan.',
  'The summit was held in Washington, D.C. (2019).',
  'The mill closed in Albany, N.Y. (1890) and the town moved.',
  'The study was run in Manchester, U.K. (2018) and in Boston, U.S. (2019).',
];

/** A draft of statistics in a sentence and in a pipe table, with a citation. */
export const STATISTICS_DRAFT = (key: string): string => [
  '# Introduction',
  '',
  `Every lattice point of the plane is visible from the origin, as the note shows [@${key}].`,
  '',
  'Doses were 10 (2), 5-15 mg, and age was 54 (12), 21-80 years.',
  '',
  '| Measure | Value |',
  '|---|---|',
  '| Follow-up, months | 12 (6), 3–24 |',
  '',
  'The summit in Washington, D.C. (2019) agreed a plan.',
  '',
].join('\n');

/** A "Sources" heading in bold, one archive, then findings under their own bold heading. */
export const SOURCES_THEN_FINDINGS = (key: string): string => [
  '# Introduction',
  '',
  `Every lattice point of the plane is visible from the origin, as the note shows [@${key}].`,
  '',
  '**Sources**',
  '',
  '- Parish registers, 1840-1855',
  '',
  '**Findings**',
  '',
  'Mortality rose sharply in 1847 and fell after 1850.',
  '',
  'The registers record 412 burials in 1847 alone.',
  '',
].join('\n');

/** The same, with setext headings. */
export const SOURCES_THEN_FINDINGS_SETEXT = (key: string): string => [
  '# Introduction',
  '',
  `Every lattice point of the plane is visible from the origin, as the note shows [@${key}].`,
  '',
  'Sources',
  '-------',
  '',
  '- Parish registers, 1840-1855',
  '',
  'Findings',
  '--------',
  '',
  'Mortality rose sharply in 1847 and fell after 1850.',
  '',
].join('\n');

/** A "Citations" heading over prose bullets about citation counts. */
export const CITATION_COUNTS = (key: string): string => [
  '# Introduction',
  '',
  `Every lattice point of the plane is visible from the origin, as the note shows [@${key}].`,
  '',
  '### Citations',
  '',
  '- Most papers received fewer than ten citations by 2020.',
  '- A few received hundreds.',
  '',
].join('\n');

/** The rows a bold "Sources" heading and its one item give, and nothing after them. */
export const SOURCES_ROWS: readonly string[] = ['**Sources**', '- Parish registers, 1840-1855'];

/**
 * List items outside any heading that are a typed reference list, each by
 * one of the evidence a list item needs: two authors, `et al.`, the year
 * right after the authors, a title-like publisher before the year, a volume
 * and its pages, a place and its publisher.
 */
export const REFERENCE_LIST_ITEMS: readonly string[] = [
  '- Smith, John. Ghost Title. Phantom Press, 2020.',
  '- Doe, Jane. *Another Ghost*. Nature, 2019.',
  '1. Smith JA, Doe A. Ghost paper. Phantom Lett. 2021.',
  '- Doe J, Roe R. A study of ghosts. A longer report 2020.',
  '- Doe J, et al. A study of ghosts. A longer report 2020.',
  '- Doe, J. 2020. A study of ghosts. Reprinted 2021.',
  '- Doe, Jane. A study of ghosts. Ghost studies 12(3), 45-67, 2020.',
  '- Doe, Jane. A study of ghosts. New York: Phantom press, 2020.',
];
