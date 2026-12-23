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
  // A sentence of prose that opens with a year, after two sentences, is no journal's year.
  '- Group C. Participants were recruited. 2020 saw a second wave.',
  '- Wave 1. Data were collected in spring. (2020 cohort only.)',
  // A kind of work that a sentence of prose names before a year: it opens with a determiner, a verb or a number's word, or the year does not end it.
  '- Group A. Participants were recruited. See the report, 2020.',
  '- Group A. Participants were recruited. The final report, 2020, was late.',
  '- Stage A. Samples were drawn. A working paper, 2019, describes it.',
  '- Stage B. Samples were weighed. Second edition, 2023.',
  '1. Stage C. Samples were dried. This thesis, 2021, argues otherwise.',
  '- Group D. Participants were recruited. Working paper, 2019, describes it.',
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

/**
 * Places typed with an abbreviation that reads as a surname's initials: in
 * running text and at a sentence's end, and where Pandoc prints a block at
 * the start of a line of its own (a line, a list item, a block quote, a
 * table's cell, a note, a definition, the line after a soft break).
 */
export const PLACES: readonly string[] = [
  'The summit in Washington, D.C. (2019) agreed a plan.',
  'The summit was held in Washington, D.C. (2019).',
  'The mill closed in Albany, N.Y. (1890) and the town moved.',
  'The study was run in Manchester, U.K. (2018) and in Boston, U.S. (2019).',
  'The summit was held in Washington, D.C. (2019). The next one was in Paris.',
  'Washington, D.C. (2019) hosted the summit.',
  '- Washington, D.C. (2019) hosted the summit.',
  '1. Washington, D.C. (2019) hosted the summit.',
  '> Washington, D.C. (2019) hosted the summit.',
  '| Place | Year |\n|---|---|\n| Washington, D.C. (2019) | 12 |',
  'The first summit was held in\nWashington, D.C. (2019) and the second in Paris.',
  'Summit\n\n:   Washington, D.C. (2019) hosted the summit.',
  'The summit was long.[^place]\n\n[^place]: Washington, D.C. (2019) hosted it.',
];

/** A draft of all of them, and a citation. */
export const PLACES_DRAFT = (key: string): string => [
  '# Introduction',
  '',
  `Every lattice point of the plane is visible from the origin, as the note shows [@${key}].`,
  '',
  ...PLACES.flatMap((p) => [p, '']),
].join('\n');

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
  'Measure       Value',
  '-----------   --------------',
  'Mean Age      54 (12), 21-80',
  'Median Age    5 (3–8), 1–30',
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
  // The tail is a kind of publication, with or without a place or an institution before the year.
  '- Smith, John. Ghosts in the Machine. PhD diss., University of Hull, 2021.',
  '- Doe, Jane. A study of ghosts. Technical report, MIT, 2020.',
  '- Roe, Ann. Ghost counts. Working paper, 2019.',
  "- Roe, Ann. Ghost counts. Master's thesis, Hull University, 2020.",
  '- Roe, Ann. Ghost counts. Unpublished manuscript, 2020.',
  '- Roe, Ann. Ghost counts. arXiv preprint, 2020.',
  '- Roe, Ann. Ghost counts. Journal of Ghosts. 2020.',
  '1. Smith J. Ghost paper in the wild. J Ghost Stud. 2021.',
  // An edition's ordinal and a series' name before the kind of work, and pages after the year.
  '- Smith, John. Ghost Title. 2nd ed., Phantom Press, 2020.',
  '- Roe, Ann. Ghost counts. NBER working paper, 2019.',
  '- Roe, Ann. Ghost counts. Doctoral dissertation, Hull, 2021, pp. 3-4.',
];

/**
 * A sole author whose initials spell a place (`D.C.`, `L.A.`) that opens a
 * block: after a heading, a bold label or a line with no stop, which carries
 * no sentence on to it, and at a text's start. Each is an entry, with the one
 * row of its author and year.
 */
export const PLACE_AUTHOR_ENTRIES: ReadonlyArray<{ md: string; row: string }> = [
  { md: 'Smith, D.C. (2019). A study of ghosts. Ghost Press.', row: 'Smith, D.C. (2019)' },
  { md: '## Key study\n\nSmith, D.C. (2019). A study of ghosts. Ghost Press.', row: 'Smith, D.C. (2019)' },
  { md: '**Reading**\n\nSmith, L.A. (2019). A study of ghosts. Ghost Press.', row: 'Smith, L.A. (2019)' },
  { md: 'The key work is listed below\n\nSmith, L.A. (2019). A study of ghosts. Ghost Press.', row: 'Smith, L.A. (2019)' },
  { md: 'It was the first of its kind,\n\nSmith, U.K. (2019). A study of ghosts. Ghost Press.', row: 'Smith, U.K. (2019)' },
];

/**
 * What follows a thematic break typed with spaces (`- - -`), which opens no
 * table: the draft splits a cell at a gap of two spaces or a tab, and reads no
 * math, only where it may be a table, so after a rule the text is read as it
 * is anywhere else, and as Pandoc's prose reads it.
 */
export const AFTER_A_RULE: ReadonlyArray<{ md: string; rows: readonly string[] }> = [
  { md: 'A rule follows.\n\n- - -\n\nIt appeared in Ghost Monthly  12(3), 45-67.', rows: ['12(3), 45-67'] },
  { md: 'A rule follows.\n\n- - -\n\nIt appeared in Ghost Monthly\t13(4), 55-67.', rows: ['13(4), 55-67'] },
  { md: 'A rule follows.\n\n- - -\n\nMean Age    54 (12), 21-80', rows: ['54 (12), 21-80'] },
  // Math after it is math, as it is anywhere else in the draft.
  { md: 'A rule follows.\n\n- - -\n\nA set $[1, 2]$ and a formula $10.1234/abc$ here.', rows: [] },
  // A table after the rule is a table, with its own rule: its cell is read as a cell.
  { md: 'A rule follows.\n\n- - -\n\nMeasure       Value\n-----------   --------------\nMean Age      54 (12), 21-80', rows: [] },
  { md: 'A rule follows.\n\n- - -\n\n| Measure | Value |\n|---|---|\n| Mean Age | 54 (12), 21-80 |', rows: [] },
];

/**
 * A volume, issue and pages that a journal's name or a title stands before:
 * one word that opens a line, a name soft-wrapped onto the line before, and
 * a gap of spaces or a tab between the name and the volume. Each with a
 * volume of its own, so a row names it.
 */
export const VOLUME_ENTRIES: ReadonlyArray<{ md: string; row: string }> = [
  { md: 'Nature 12(3), 45-67 reported it.', row: '12(3), 45-67' },
  { md: 'It appeared in Ghost\nMonthly 13(4), 55-67.', row: '13(4), 55-67' },
  { md: 'It appeared in Ghost Monthly  14(5), 65-77.', row: '14(5), 65-77' },
  { md: 'It appeared in Ghost Monthly\t15(6), 75-87.', row: '15(6), 75-87' },
  { md: '- Ghost\n  Monthly 16(7), 85-97.', row: '16(7), 85-97' },
  { md: '> It appeared in Ghost\n> Monthly 17(8), 95-107.', row: '17(8), 95-107' },
];
