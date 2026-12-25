// tests/lib/typed-citation-forms.ts — names and years in a citation's own text,
// numbers in square brackets, and section titles, as the typed-citation tests
// read them.
//
// Not a test file (the runner collects only *.test.ts).

/** A name and year typed in a citation's own text that is a topic, a place or an event: no typed citation. */
export const TOPIC_NOTES: readonly string[] = [
  '[@k, figures for Japan, 2018]',
  '[@k, on Germany 1933–1939]',
  '[@k, for the UK, 2008-2010]',
  '[@k, comparing Chile 1973 and Argentina 1976]',
  '[@k, esp. Britain, 1914-1918]',
  '[@k, on ImageNet 2012]',
  '[@k, about the Katrina 2005 season]',
  '[@k, during Weimar 1929]',
  '[@k, across Europe 2015]',
  '[@k, within OECD 2019]',
  '[@k, data on Germany, 1933]',
  '[@k, figures of Japan, 2018]',
  '[@k, on Japan 1990s]',
  '[@k, on Smith, 2019 and Jones, 2020]',
  '[@k, for Japan, 2018, and China, 2019]',
  '[@k, a survey of the Smith 2019]',
  '@k [on Doe, 2019]',
  '[@k, on Japan 2018; on China 2019]',
  '[@k, for Japan 2018 on Korea 2019]',
];

/** Each a work typed as text in a citation's own text, with the rows' text: none is a topic. */
export const WORK_NOTES: ReadonlyArray<readonly [string, string]> = [
  // A lead before the key stands in the same clause as the name after it.
  ['[see @k, for O’Brien, 2018 cases]', 'O’Brien, 2018'],
  ['[see also @k, on Smith 2019]', 'Smith 2019'],
  // The name is plainly a work: a page or another locator, a year letter, no date, several names.
  ['[@k, on Smith, 2019, ch. 2]', 'Smith, 2019, ch. 2'],
  ['[@k, on Smith, 2019, 45]', 'Smith, 2019, 45'],
  ['[@k, on Smith, 2019, p. 4]', 'Smith, 2019, p. 4'],
  ['[@k, on Smith, 2019, para. 3]', 'Smith, 2019, para. 3'],
  ['[@k, on Smith, 2019, sec. 3]', 'Smith, 2019, sec. 3'],
  ['[@k, on Smith, 2019, § 3]', 'Smith, 2019, § 3'],
  ['[@k, on Smith 2019: 45]', 'Smith 2019: 45'],
  ['[@k, of Smith 2019a]', 'Smith 2019a'],
  ['[@k, for Smith 2019a, 2019b]', 'Smith 2019a, 2019b'],
  ['[@k, on Smith 2018–19a]', 'Smith 2018–19a'],
  ['[@k, for Smith, n.d.]', 'Smith, n.d.'],
  ['[@k, on Smith, in press]', 'Smith, in press'],
  ['[@k, on Smith, forthcoming]', 'Smith, forthcoming'],
  ['[@k, for Smith, Jones, 2019]', 'Smith, Jones, 2019'],
  ['[@k, on Smith & Jones, 2019]', 'Smith & Jones, 2019'],
  ['[@k, for Smith and Jones, 2019]', 'Smith and Jones, 2019'],
  ['[@k, for Smith et al., 2019]', 'Smith et al., 2019'],
  ['[@k, on Smith 2019 p. 4]', 'Smith 2019'],
  ['[@k, on Smith, 2019, fig. 2]', 'Smith, 2019'],
  ['[@k, on Smith 2019, Table 1]', 'Smith 2019'],
  ['[@k, on Smith 2019, page 4]', 'Smith 2019'],
  ['[@k, on Smith, 2019, vol. 2]', 'Smith, 2019'],
  ['[@k, on Smith, 2019, chapter 2]', 'Smith, 2019'],
  ['[@k, on Smith, 2019, n. 4]', 'Smith, 2019'],
  ['[@k, on Smith 2019, P. 4]', 'Smith 2019'],
  ['[@k, on Smith 2019 , p. 4]', 'Smith 2019'],
  ['[@k, on Smith 2019 (p. 4)]', 'Smith 2019'],
  ['[@k, on Smith 2019, iv]', 'Smith 2019'],
  // A second plain year of the same name.
  ['[@k, on Smith 2019, 2020]', 'Smith 2019, 2020'],
  ['[@k, on Smith, 2019, 2020]', 'Smith, 2019, 2020'],
  ['[@k, on Smith 2019 and 2020]', 'Smith 2019'],
  ['[@k, on Smith 1905/2019]', 'Smith 1905'],
  ['[@k, for Japan, 2018, 2019]', 'Japan, 2018, 2019'],
  // A work noun or participle, or a locator, before `of` or `on`.
  ['[@k, a critique of Doe 2019]', 'Doe 2019'],
  ['[@k, a review of Doe, 2019]', 'Doe, 2019'],
  ['[@k, building on Doe, 2019]', 'Doe, 2019'],
  ['[@k, drawing on the Doe 2019]', 'Doe 2019'],
  ['[@k, a reanalysis of Doe 2019]', 'Doe 2019'],
  ['[@k, reviews of Doe 2019]', 'Doe 2019'],
  ['[@k, a critique (of Doe 2019)]', 'Doe 2019'],
  ['[@k, p. 3 of Doe, 2019]', 'Doe, 2019'],
  ['[@k, ch. 2 of Doe 2019]', 'Doe 2019'],
  ['[@k, pp. 3, 5 of Doe 2019]', 'Doe 2019'],
  ['[@k, p. 3f. of Doe 2019]', 'Doe 2019'],
  ['[@k, pp. 3 ff. of Doe 2019]', 'Doe 2019'],
  ['[@k, fig. 2 of Doe 2019]', 'Doe 2019'],
  ['[@k, n. 4 of Doe 2019]', 'Doe 2019'],
  ['[@k, part 2 of Doe 2019]', 'Doe 2019'],
  ['[@k, table 1 of Doe 2019]', 'Doe 2019'],
  ['[@k, § 3 of Doe 2019]', 'Doe 2019'],
  ['[@k, vol. II of Doe 2019]', 'Doe 2019'],
  // A lead in the same clause.
  ['[@k, see on Smith, 2019]', 'Smith, 2019'],
  ['[@k, cited in the Smith, 2019]', 'Smith, 2019'],
  ['[@k, see for Japan, 2018]', 'Japan, 2018'],
  ['[@k, cf. the data for Japan, 2018]', 'Japan, 2018'],
  ['[@k, see esp. Britain, 1914-1918]', 'Britain, 1914-1918'],
  ['[@k, see e.g. the figures for Japan, 2018]', 'Japan, 2018'],
  ['[see on Doe, 2019; @k]', 'Doe, 2019'],
  ['[@a; see for Japan, 2018; @k]', 'Japan, 2018'],
  // An abbreviation before a number or a capital ends no clause, and neither
  // does the semicolon of a character reference.
  ['[@k, see Thm. 2 of Smith 2019]', 'Smith 2019'],
  ['[@k, see Sect. 3 of Smith 2019]', 'Smith 2019'],
  ['[@k, see App. A of Smith, 2019]', 'Smith, 2019'],
  ['[@k, cf. Prop. 3.1 of Doe 2020]', 'Doe 2020'],
  ['[@k, see n.d. 4 for Smith 2019]', 'Smith 2019'],
  ['[@k, see Tab. 2 on Smith 2019]', 'Smith 2019'],
  ['[@k, see pp. 3&ndash;5 for Smith 2019]', 'Smith 2019'],
  ['[@k, see p.&nbsp;4 for the Smith 2019]', 'Smith 2019'],
  ['[@k, see Roe &amp; Co. on Smith 2019]', 'Smith 2019'],
  ['[@k, a critique of&nbsp;Doe 2019]', 'Doe 2019'],
  // An organisation named with `of`, `for` or `on`, or with `The`, is a name.
  ['[@k; Bank of England, 2019]', 'England, 2019'],
  ['[@k, Bank of England, 2019]', 'England, 2019'],
  ['[@k; Department of Health, 2012]', 'Health, 2012'],
  ['[@k; University of Oxford, 2020]', 'Oxford, 2020'],
  ['[@k; The Guardian, 2019]', 'Guardian, 2019'],
  ['[@k; A Smith 2019]', 'Smith 2019'],
  ['[@k; Government of Canada 2020]', 'Canada 2020'],
  ['[@k; House of Commons, 2018]', 'Commons, 2018'],
  ['[@k; Department for Education, 2019]', 'Education, 2019'],
  ['[@k; National Academy of Sciences, 2019]', 'Sciences, 2019'],
  ['[@k; Friends of the Earth, 2017]', 'Earth, 2017'],
  ['[@k; The Lancet 2020]', 'Lancet 2020'],
  ['[@k; Dept. of Health, 2012]', 'Health, 2012'],
  ['[@k; Bank Of England, 2019]', 'England, 2019'],
  ['[@k; U.S. Department of Labor, 2019]', 'Labor, 2019'],
  // A part of a work, named with a number or a letter, before `of` or `on`.
  ['[@k, Theorem 2 of Smith 2019]', 'Smith 2019'],
  ['[@k, Appendix A of Smith 2019]', 'Smith 2019'],
  ['[@k, Eq. 4 of Smith 2019]', 'Smith 2019'],
  ['[@k, Algorithm 1 on Smith 2019]', 'Smith 2019'],
  ['[@k, chs. 2-3 of Doe 2019]', 'Doe 2019'],
  ['[@k, on Smith 2019, pg. 4]', 'Smith 2019'],
  ['[@k, on Smith 2019, eq. (3)]', 'Smith 2019'],
  ['[@k, Lemma 2.1(b) of Smith 2019]', 'Smith 2019'],
  ['[@k, based largely on Doe 2019]', 'Doe 2019'],
  ['[@k, a critique of Doe 2019 and of Roe 2020]', 'Roe 2020'],
  // A lead just before the citation leads the names inside it.
  ['see [@k, on Smith 2019]', 'Smith 2019'],
  ['(See [@k, on Smith 2019])', 'Smith 2019'],
  ['cf. [@k, the Smith 2019 study]', 'Smith 2019'],
  ['see, e.g., [@k, on Smith 2019]', 'Smith 2019'],
  ['*cf.* [@k, on Smith 2019]', 'Smith 2019'],
  ['see @k [on Smith 2019]', 'Smith 2019'],
  // No topic word at all.
  ['[@k, see Smith, 2019]', 'Smith, 2019'],
  ['[@k, Doe, 2019]', 'Doe, 2019'],
  ['[@k; Doe, 2019]', 'Doe, 2019'],
  ['[@k, CPI 2022]', 'CPI 2022'],
  ['[@k, a response to Doe, 2019]', 'Doe, 2019'],
];

/**
 * Works in forms where the part before `of`, or what follows the year, is
 * written otherwise: each with the name and year its row holds.
 */
export const PART_WORKS: ReadonlyArray<readonly [string, string]> = [
  // Roman and parenthesised values, a range with `to`, a part after a part.
  ['[@k, Theorem II of Smith 2019]', 'Smith 2019'],
  ['[@k, Lemma IV of Smith 2019]', 'Smith 2019'],
  ['[@k, Appendix II of Smith 2019]', 'Smith 2019'],
  ['[@k, equation 3 of Doe 2019]', 'Doe 2019'],
  ['[@k, eq. (3) of Doe 2019]', 'Doe 2019'],
  ['[@k, Equation (3) of Doe 2019]', 'Doe 2019'],
  ['[@k, Eq. (3) of Doe 2019]', 'Doe 2019'],
  ['[@k, footnote 4 of Doe 2019]', 'Doe 2019'],
  ['[@k, fn 4 of Doe 2019]', 'Doe 2019'],
  ['[@k, item 3 of Doe 2019]', 'Doe 2019'],
  ['[@k, pp. 3 to 5 of Doe 2019]', 'Doe 2019'],
  ['[@k, chapter 3 (pp. 40-60) of Doe 2019]', 'Doe 2019'],
  ['[@k, ch. 2 (p. 3) of Doe 2019]', 'Doe 2019'],
  ['[@k, 45 of Doe 2019]', 'Doe 2019'],
  // Pandoc's spellings of a dash, a space and emphasis.
  ['[@k, pp. 3--5 of Doe 2019]', 'Doe 2019'],
  ['[@k, pp. 3---5 of Doe 2019]', 'Doe 2019'],
  ['[@k, chapters 2--3 of Doe 2019]', 'Doe 2019'],
  ['[@k, Tables 2--4 of Doe 2019]', 'Doe 2019'],
  ['[@k, p.\\ 3 of Doe 2019]', 'Doe 2019'],
  ['[@k, fig.\\ 2 of Doe 2019]', 'Doe 2019'],
  ['[@k, Theorem\\ 2 of Doe 2019]', 'Doe 2019'],
  ['[@k, a critique\\ of Doe 2019]', 'Doe 2019'],
  ['[@k, on Smith 2019, p.\\ 4]', 'Smith 2019'],
  ['[@k, on Smith 2019, *p. 4*]', 'Smith 2019'],
  ['[@k, on Smith 2019, _p. 4_]', 'Smith 2019'],
  ['[@k, on Smith 2019, **45**]', 'Smith 2019'],
  ['[@k, on Smith 2019~a~]', 'Smith 2019'],
  // A part after the year, as before `of`.
  ['[@k, on Smith 2019, Theorem 2]', 'Smith 2019'],
  ['[@k, on Smith 2019, Appendix A]', 'Smith 2019'],
  ['[@k, on Smith 2019, Tab. 1]', 'Smith 2019'],
  ['[@k, on Smith 2019, esp. p. 4]', 'Smith 2019'],
  ['[@k, on Smith 2019, at p. 4]', 'Smith 2019'],
  ['[@k, on Smith 2019, pp 3-5]', 'Smith 2019'],
  ['[@k, on Smith 2019: xii]', 'Smith 2019'],
  // An organisation named with `of` after a stop.
  ['[@k, p. 4. Bank of England, 2019]', 'England, 2019'],
  ['[@k, ch. 3. Bank of England, 2019]', 'England, 2019'],
  ['[@k, table 2. Department of Health, 2012]', 'Health, 2012'],
  ['[@k, emphasis added. Bank of England, 2019]', 'England, 2019'],
];

/** A lead in an earlier clause opens nothing: a topic after it stays one. */
export const ENDED_LEADS: readonly string[] = [
  '[@k, see the web. Figures for Japan, 2018]',
  '[@k, see Table A1. Figures for Japan, 2018]',
  '[@k, see the appendix.) Figures for Japan, 2018]',
  '[@k, see above; figures for Japan, 2018]',
  '[see the web; @k, for Japan, 2018]',
  '[see @k. Figures for Japan, 2018]',
  '[@k, see pp. 3-4. For Japan, 2018]',
];

/** An escaped comma clears a single name and year that nothing marks as a work. */
export const ESCAPED_TOPICS: readonly string[] = [
  '[@k, figures for Japan\\, 2018]',
  '[@k, figures, Japan\\, 2018]',
  '[@k, WHO\\, 2021]',
  '[@k, CPI\\, 2022]',
  '[@k; Doe\\, 2019]',
  '[@k, WHO\\, 2021; see above]',
  '[@k, the Council of Trent\\, 1545]',
  '[@k, the Kingdom of Italy\\, 1861]',
  '[@k, the Journal of Japan\\, 2018]',
];

/** An escaped comma that clears nothing: the name is plainly a work, or behind a lead. */
export const ESCAPED_WORKS: readonly string[] = [
  '[@k, see Smith\\, 2019]',
  '[@k, as cited in Smith et al.\\, 2019, p. 4]',
  '[@k, see Smith\\, 2019, p. 4]',
  '[@k, on Piketty\\, 2014a]',
  '[@k, Tversky & Kahneman\\, 1974]',
  '[@k, Tversky \\& Kahneman\\, 1974]',
  '[@k, Smith et al\\.\\, 2019]',
  '[@k, for Smith\\, Jones\\, 2019]',
  '[@k, for Sen\\, n.d.]',
  '[@k, Smith 2019\\, p. 4]',
  '[@k, a critique of Doe\\, 2019]',
  '[@k; see Smith\\, 2019, p. 4]',
  '[see Smith et al.\\, 2019, p. 4; @k]',
  '[see on Doe\\, 2019; @k]',
  '[Smith\\, 2019a; @k]',
];

/** Bracketed numbers that are part of a chemistry name. */
export const CHEMISTRY_NAMES: readonly string[] = [
  'The [3,3]-sigmatropic rearrangement is known.',
  'Some [2]rotaxanes move.',
  'A [1,2,4]triazolo[1,5-a]pyrimidine core.',
  'The [2,3]-Wittig shift.',
  'A [4]catenane was made.',
  'The [1]benzothieno[3,2-b]benzothiophene film.',
  'A [3,3]–sigmatropic shift.',
  'The [1,2]-as-indaceno core is flat.',
  'A [3]-in-[3]catenane knot.',
  '[2]Rotaxanes are made this way.',
  '[1]Benzothieno[3,2-b]benzothiophene films are flat.',
];

/** Each a numeric citation marker, with the markers it gives. */
export const MARKERS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['This holds [1].', ['[1]']],
  ['As the trial showed [1]² the effect holds.', ['[1]']],
  ['This holds [1, 7] here.', ['[1, 7]']],
  ['This holds [2-4]', ['[2-4]']],
  ['This holds [1]-[3].', ['[1]', '[3]']],
  ['This holds [1]–[3].', ['[1]', '[3]']],
  ['This holds [1]- and so on.', ['[1]']],
  ['This holds [1] - and so on.', ['[1]']],
  ['This holds [1]—and so on.', ['[1]']],
  ['This holds [1]*x*.', ['[1]']],
  ['这是已知的[1]结果。', ['[1]']],
  ['이것은[2]알려져 있다.', ['[2]']],
  ['これは知られている[3]という。', ['[3]']],
  ['Shown before[1]and after.', ['[1]']],
  ['Shown [2]in the text.', ['[2]']],
  ['Shown [3]the first time.', ['[3]']],
  ['Shown [1]and[13] so.', ['[1]', '[13]']],
  ['Shown [1]’s way.', ['[1]']],
  ['Shown [3]–and more.', ['[3]']],
  ['Shown earlier[1]The second claim follows.', ['[1]']],
  ['Shown here[2]In a trial.', ['[2]']],
  ['[3]J. Smith and A. Lee wrote a book.', ['[3]']],
  ['[4]J.A. Smith wrote a book.', ['[4]']],
  // A marker that opens a line, before what opens a reference entry.
  ['[1]Smith, J. and Lee, A. A Book Title. London: Press, 2019.', ['[1]']],
  ['[1]Jane Smith, Title, 2019.', ['[1]']],
  ['[1]World Health Organization. Report. Geneva, 2019.', ['[1]']],
  ['[1]Smith and Lee wrote it.', ['[1]']],
  ['[1]See Smith 2019.', ['[1]']],
];

/** Each a section title that reads as a citation, with the escaped title that is accepted. */
export const CITING_TITLES: ReadonlyArray<readonly [string, string, string]> = [
  ['The Paris Commune (1871)', 'The Paris Commune \\(1871)', '\\('],
  ['After [Smith, 2019]', 'After \\[Smith, 2019]', '\\['],
  ['Results [see Smith 2019]', 'Results \\[see Smith 2019]', '\\['],
  ['After (Smith, 2019)', 'After \\(Smith, 2019)', '\\('],
  ['The Shift [1]', 'The Shift \\[1]', '\\['],
];
