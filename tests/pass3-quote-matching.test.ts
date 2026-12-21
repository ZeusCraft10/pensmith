// tests/pass3-quote-matching.test.ts — a quotation matches its source word for
// word, allowing standard quoting practice and PDF extraction noise, never a
// changed word.
//
// Pass 3 used a 0.95 character-level similarity: a 267-character quotation
// could absorb 13 edits, so an inserted "not", a changed number or an antonym
// passed as OK. The same matcher read an ellipsis, a bracketed insertion or an
// omitted reference marker as a mismatch and blocked faithful quotations, and
// it ran a full edit-distance table at every offset of the source, which took
// seconds to minutes per quotation on a long paper.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { RUN_TOGETHER, matchQuote, prepareSource, runsTogether, wordLengths } from '../bin/lib/verify/quote-match.js';
import { extractPdfText } from '../bin/lib/pdf-text.js';
import { LIGATURE_SPLIT_LINES } from './lib/ligature-split-lines.js';

// The verdict Pass 3 gives once it has the source's text (runPass3 calls matchQuote).
const verdict = (quote: string, source: string): string => (matchQuote(quote, source).found ? 'OK' : 'NOT_FOUND');

const SOURCE =
  'Across all twelve cohorts, the treatment did not reduce mortality in patients over 65 years of age, ' +
  'although it shortened the hospital stay by 2.4 days on average [14]. The effect on younger patients was ' +
  'small but consistent, and no serious adverse events were reported during the follow-up period.';

// ---------------------------------------------------------------------------
// A changed word is never accepted
// ---------------------------------------------------------------------------

test('a one-word misquotation that reverses the meaning is NOT_FOUND', () => {
  const misquotes = [
    // the negation dropped
    'Across all twelve cohorts, the treatment did reduce mortality in patients over 65 years of age',
    // a negation added
    'The effect on younger patients was not small but consistent, and no serious adverse events were reported',
    // an antonym
    'The effect on younger patients was large but consistent, and no serious adverse events were reported',
    // a changed number
    'although it shortened the hospital stay by 4.2 days on average',
    'Across all twelve cohorts, the treatment did not reduce mortality in patients over 55 years of age',
    // one word replaced, one dropped, one added
    'Across all twelve cohorts, the drug did not reduce mortality in patients over 65 years of age',
    'Across all twelve cohorts, the treatment did not reduce mortality in patients 65 years of age',
    'Across all twelve cohorts, the new treatment did not reduce mortality in patients over 65 years of age',
    // spliced from both sentences without an ellipsis
    'the treatment did not reduce mortality and no serious adverse events were reported',
  ];
  for (const q of misquotes) assert.equal(verdict(q, SOURCE), 'NOT_FOUND', q);
});

test('a quotation made of a source that only shares letters is NOT_FOUND', () => {
  // A run-together word is accepted for PDF spacing noise, but never across a negation.
  assert.equal(verdict('the result was notable in every cohort we studied', 'In short, the result was not able in every cohort we studied.'), 'NOT_FOUND');
  assert.equal(verdict('the result was not able in every cohort we studied', 'In short, the result was notable in every cohort we studied.'), 'NOT_FOUND');
  assert.equal(verdict('a cure for the disease is now here, the authors said', 'A cure for the disease is nowhere, the authors said.'), 'NOT_FOUND');
});

// The spacing allowance refused only a join or split at a negation, so a
// quotation that ran two of the source's words into another word ("a typical"
// as "atypical", "may be" as "maybe") was found word for word. Joining or
// splitting a word that makes another word of its neighbour is a changed word,
// in either text.
test('a word spacing difference that makes another word is NOT_FOUND, in either text', () => {
  const changed: Array<[string, string]> = [
    // The quotation runs two source words into another word.
    ['a hidden layer in atypical sequence transduction encoder or decoder', 'replacing a hidden layer in a typical sequence transduction encoder or decoder.'],
    ['a more sophisticated compatibility function than dot product maybe beneficial', 'a more sophisticated compatibility function than dot product may be beneficial.'],
    ['In this study we used asymmetric kernel for all of the experiments', 'In this study we used a symmetric kernel for all of the experiments.'],
    ['the survey found apolitical majority in every district', 'The survey found a political majority in every district.'],
    ['the study recruited asexual minority sample in two cities', 'The study recruited a sexual minority sample in two cities.'],
    ['Smaller models useless energy per query than larger ones', 'Smaller models use less energy per query than larger ones.'],
    ['The method results incorrect estimates for every sample', 'The method results in correct estimates for every sample.'],
    // The quotation splits a source word into two.
    ['This is a typical behaviour for a model of this size', 'This is atypical behaviour for a model of this size.'],
    ['the cohort was followed for some time after the trial', 'The cohort was followed for sometime after the trial.'],
    ['May be the effect is small in older patients', 'Maybe the effect is small in older patients.'],
    ['The new method is in valid for small samples', 'The new method is invalid for small samples.'],
    ['These guidelines are use less for rural clinics', 'These guidelines are useless for rural clinics.'],
  ];
  for (const [q, source] of changed) assert.equal(verdict(q, source), 'NOT_FOUND', q);

  // The reason says where the spacing differs.
  const r = matchQuote(changed[0]![0], changed[0]![1]);
  assert.match(r.reason, /"a typical"/);
  assert.match(r.reason, /"atypical"/);
});

// What pdf.js and OCR do to spacing stays accepted where it cannot make
// another word: words run together, and a word split where one part is no
// word at all.
test('PDF spacing noise that cannot make another word is still accepted', () => {
  assert.equal(verdict('but we found that self-attention helps in every case', 'butwe found that self-attention helps in every case.'), 'OK');
  assert.equal(verdict('the points in the plane are in general position', 'the points inthe plane are in general position.'), 'OK');
  assert.equal(verdict('every finite set of points in the plane', 'every finite set of pointsin the plane.'), 'OK');
  // A scanned page's text splits a word where one part has no vowel.
  assert.equal(verdict('It is, perhaps, the most complicated of all the branches of biology', 'It is, perhaps, the most complicated of a ll the branches of biology.'), 'OK');
  assert.equal(verdict('There is nothing new in the use of a resistance with an electric lamp', 'There is nothing new in the use of a resistance with a n electric lamp.'), 'OK');
  assert.equal(verdict('The Transformer follows this overall architecture', 'The T ransformer follows this overall architecture.'), 'OK');
  // A font's kerning sets a capital Y apart, and pdf.js may split a word at a ligature.
  assert.equal(verdict('You can see that the method converges quickly', 'Y ou can see that the method converges quickly.'), 'OK');
  assert.equal(verdict('Yet the method converges quickly in practice', 'Y et the method converges quickly in practice.'), 'OK');
  assert.equal(verdict('we define the term carefully before using it', 'we de fi ne the term carefully before using it.'), 'OK');
  assert.equal(verdict('the results reflect the new design of the trial', 'the results re fl ect the new design of the trial.'), 'OK');
});

test('a quotation must start and end on whole words of the source', () => {
  assert.equal(verdict('he treatment did not reduce mortality in patients', SOURCE), 'NOT_FOUND');
  assert.equal(verdict('the treatment did not reduce mortality in patient', SOURCE), 'NOT_FOUND');
});

// ---------------------------------------------------------------------------
// Standard quoting practice is accepted
// ---------------------------------------------------------------------------

test('a faithful quotation is OK, ignoring case, punctuation and quote marks', () => {
  assert.equal(verdict('across all twelve cohorts the treatment did not reduce mortality in patients over 65 years of age', SOURCE), 'OK');
  assert.equal(verdict('The effect on younger patients was “small but consistent,” and no serious adverse events were reported', SOURCE), 'OK');
});

test('an ellipsis leaves out words within a sentence; each part must appear in order', () => {
  assert.equal(verdict('Across all twelve cohorts, the treatment did not reduce mortality ... although it shortened the hospital stay', SOURCE), 'OK');
  assert.equal(verdict('The effect on younger patients was small … and no serious adverse events were reported', SOURCE), 'OK');
  assert.equal(verdict('The effect on younger patients was small [...] and no serious adverse events were reported', SOURCE), 'OK');
  // Parts in the wrong order, or one part changed.
  assert.equal(verdict('no serious adverse events were reported ... The effect on younger patients was small', SOURCE), 'NOT_FOUND');
  assert.equal(verdict('The effect on younger patients was small ... and serious adverse events were reported', SOURCE), 'NOT_FOUND');
});

test('an ellipsis may not leave out a negation with only a word or two around it', () => {
  // "did ... reduce" for "did not reduce" reverses the source.
  assert.equal(verdict('Across all twelve cohorts, the treatment did ... reduce mortality in patients over 65 years of age', SOURCE), 'NOT_FOUND');
  assert.equal(verdict('The effect on younger patients was small but consistent, and ... serious adverse events were reported', SOURCE), 'NOT_FOUND');
  // A clause that happens to hold a negation may be left out.
  const clause = 'The vaccine, which was not tested in children under five at any of the sites, proved safe for adults.';
  assert.equal(verdict('The vaccine ... proved safe for adults', clause), 'OK');
});

test('an ellipsis between longer parts may leave out a sentence, but not a whole page', () => {
  // Five or more quoted words on each side: the omission may cross a sentence end.
  assert.equal(verdict('the treatment did not reduce mortality in patients over 65 years of age ... The effect on younger patients was small but consistent', SOURCE), 'OK');
  const far = `${SOURCE} ${'Further cohorts were recruited at three new sites during the second year. '.repeat(30)}The final analysis confirmed the earlier estimate.`;
  assert.equal(verdict('the treatment did not reduce mortality in patients over 65 years of age ... The final analysis confirmed the earlier estimate', far), 'NOT_FOUND');
});

// The limit on what an ellipsis may leave out (150 characters of one sentence,
// 1000 across sentences) is counted in the cleaned source, where a reference
// marker stands with a space on each side, so a marker counts 2 characters more
// than it is written, or 1 against an em dash that stood against it (the dash
// sets a clause off and takes no space). That fails closed, and it is the
// measure the limit has had: dropping the space on the marker's right counted
// 1 character less per marker and let an ellipsis leave out up to 1 more.
test('what an ellipsis may leave out counts each reference marker in it as two characters more than it is written', () => {
  const quote = 'alpha beta gamma ... delta epsilon zeta';
  const passageQuote = 'alpha beta gamma delta epsilon ... zeta eta theta iota kappa';
  // `width` characters stand between "gamma" and "delta" as written.
  const oneSentence = (width: number, markers: number): string => {
    const source = `alpha beta gamma ${'w'.repeat(width - 2 - 5 * markers)}${' [12]'.repeat(markers)} delta epsilon zeta.`;
    assert.equal(source.indexOf('delta') - source.indexOf('gamma') - 'gamma'.length, width);
    return source;
  };
  // `width` characters stand between "epsilon" and "zeta"; a sentence ends in them.
  const acrossSentences = (width: number, markers: number): string => {
    const source = `alpha beta gamma delta epsilon ${'w'.repeat(width - 3 - 5 * markers)}.${' [12]'.repeat(markers)} zeta eta theta iota kappa.`;
    assert.equal(source.indexOf('zeta') - source.indexOf('epsilon') - 'epsilon'.length, width);
    return source;
  };
  // [markers in the gap, the widest gap as written that is still found]
  for (const [markers, widest] of [[0, 150], [1, 148], [3, 144], [5, 140]] as const) {
    assert.equal(matchQuote(quote, oneSentence(widest, markers)).found, true, `${markers} marker(s), ${widest} characters`);
    const refused = matchQuote(quote, oneSentence(widest + 1, markers));
    assert.equal(refused.found, false, `${markers} marker(s), ${widest + 1} characters`);
    assert.match(refused.reason, /an ellipsis may leave out at most 150 characters/);
  }
  for (const [markers, widest] of [[0, 1000], [1, 998], [3, 994]] as const) {
    assert.equal(matchQuote(passageQuote, acrossSentences(widest, markers)).found, true, `${markers} marker(s), ${widest} characters`);
    assert.equal(matchQuote(passageQuote, acrossSentences(widest + 1, markers)).found, false, `${markers} marker(s), ${widest + 1} characters`);
  }
  // An em dash that stood against the marker's right takes no space there.
  const dashed = (width: number): string => `alpha beta gamma ${'w'.repeat(width - 7)} [12]\u2014delta epsilon zeta.`;
  assert.equal(matchQuote(quote, dashed(149)).found, true);
  assert.equal(matchQuote(quote, dashed(150)).found, false);
});

test('a bracketed insertion or replacement, [sic] and a capital in brackets are accepted', () => {
  assert.equal(verdict('Across all twelve cohorts, the treatment [a beta blocker] did not reduce mortality in patients over 65', SOURCE), 'OK');
  assert.equal(verdict('[The trial] shortened the hospital stay by 2.4 days on average', SOURCE), 'OK');
  assert.equal(verdict('[T]he effect on younger patients was small but consistent', SOURCE), 'OK');
  assert.equal(verdict('The effect on younger patients was small [sic] but consistent, and no serious adverse events', SOURCE), 'OK');
  assert.equal(verdict('The effect on [them] was small but consistent, and no serious adverse events were reported', SOURCE), 'OK');
  // A bracket may stand for a few words, never for a negation or a number, and not for a clause.
  assert.equal(verdict('Across all twelve cohorts, the treatment [did] reduce mortality in patients over 65 years of age', SOURCE), 'NOT_FOUND');
  assert.equal(verdict('the treatment did not reduce mortality in patients over [70] years of age', SOURCE), 'NOT_FOUND');
  assert.equal(verdict('the treatment did not reduce mortality [overall], although it shortened the hospital stay', SOURCE), 'NOT_FOUND');
});

// A bracket at the start or end of a quotation, or next to an ellipsis, was
// dropped unchecked, so "[Not] all ..." verified against a source that says
// "all ...". It is held to the rule a bracket between quoted words is: it
// holds a negation only where the source words it stands for do.
test('a bracket at the start or end of a quotation, or by an ellipsis, may not add or drop a negation', () => {
  const lattice = 'We show that all lattice points are visible from the origin under the stated condition.';
  assert.equal(verdict('[Not] all lattice points are visible from the origin', lattice), 'NOT_FOUND');
  assert.equal(verdict('all lattice points are visible from the origin [only if they are not prime]', lattice), 'NOT_FOUND');
  assert.equal(verdict('[Not] all lattice points are visible from the origin', 'Not all lattice points are visible from the origin.'), 'OK');
  // A bracket with no negation may not stand where the source has one.
  assert.equal(verdict('[All] lattice points are visible from the origin', 'Not all lattice points are visible from the origin.'), 'NOT_FOUND');
  assert.equal(verdict('Most patients improved [with treatment]', 'Most patients improved without treatment.'), 'NOT_FOUND');
  assert.equal(verdict('Most patients improved [with treatment]', 'Most patients improved, without treatment.'), 'OK');
  // Next to an ellipsis.
  assert.equal(verdict('The treatment ... [not] reduce mortality in patients', 'The treatment did reduce mortality in patients over 65.'), 'NOT_FOUND');
  assert.equal(verdict('The treatment did reduce mortality [not] ... in patients over 65', 'The treatment did reduce mortality in patients over 65.'), 'NOT_FOUND');
  assert.equal(
    verdict('The treatment ... [did not] reduce mortality in patients', 'The treatment, in all twelve cohorts, did not reduce mortality in patients.'),
    'OK',
  );
  // A lead-in or close with no negation, where the source has none, still fits.
  assert.equal(verdict('[The trial] shortened the hospital stay by 2.4 days on average', SOURCE), 'OK');
  assert.equal(verdict('the treatment did not reduce mortality in patients over 65 [in this trial]', SOURCE), 'OK');
  const r = matchQuote('[Not] all lattice points are visible from the origin', lattice);
  assert.match(r.reason, /start or end of a quotation/);
});

// A bracketed number list and a superscript were dropped from both texts as
// reference and footnote markers, so a changed bound ("[0, 2]" for "[0, 1]")
// or unit ("m³" for "m²") passed. A quotation that keeps them is now compared
// with them.
test('a quotation that keeps a bracketed number list or a superscript must match it', () => {
  const interval = 'We show that the solution lies in the interval [0, 1] for every input.';
  assert.equal(verdict('the solution lies in the interval [0, 2] for every input', interval), 'NOT_FOUND');
  assert.equal(verdict('the solution lies in the interval [0, 1] for every input', interval), 'OK');
  assert.equal(verdict('the tank holds 10 m³ of water at most', 'The tank holds 10 m² of water at most.'), 'NOT_FOUND');
  assert.equal(verdict('the tank holds 10 m² of water at most', 'The tank holds 10 m² of water at most.'), 'OK');
  // pdf.js extracts a raised digit as a plain one.
  assert.equal(verdict('the tank holds 10 m² of water at most', 'The tank holds 10 m2 of water at most.'), 'OK');
  assert.equal(verdict('the tank holds 10 m2 of water at most', 'The tank holds 10 m3 of water at most.'), 'NOT_FOUND');
});

// A quotation that kept one marker was compared with every marker of the
// source, so leaving out another reference marker, as quoting allows, read
// NOT_FOUND. Each marker the quotation keeps must stand at the same place in
// the source; the source's others may still be left out.
test('a quotation that keeps one marker may leave out the others', () => {
  const interval = 'We prove that the function maps [0, 1] onto itself [7] and is continuous on its domain.';
  assert.equal(verdict('the function maps [0, 1] onto itself and is continuous', interval), 'OK');
  assert.equal(verdict('the function maps [0, 1] onto itself [7] and is continuous', interval), 'OK');
  assert.equal(verdict('the function maps [0, 2] onto itself and is continuous', interval), 'NOT_FOUND');
  // A kept number must be the one at that place, not one found elsewhere.
  assert.equal(verdict('the function maps [7] onto itself and is continuous', interval), 'NOT_FOUND');
  assert.equal(verdict('the function maps onto itself [0, 1] and is continuous', interval), 'NOT_FOUND');

  const cited = 'The drug works well in adults [3] and is safe in children [4].';
  assert.equal(verdict('the drug works well in adults and is safe in children [4]', cited), 'OK');
  assert.equal(verdict('the drug works well in adults [3] and is safe in children', cited), 'OK');
  assert.equal(verdict('the drug works well in adults and is safe in children [3]', cited), 'NOT_FOUND');

  const tank = 'The tank holds 10 m² of water.² It leaks slowly.';
  assert.equal(verdict('the tank holds 10 m² of water. It leaks slowly', tank), 'OK');
  assert.equal(verdict('the tank holds 10 m² of water.² It leaks slowly', tank), 'OK');
  assert.equal(verdict('the tank holds 10 m³ of water. It leaks slowly', tank), 'NOT_FOUND');

  // pdf.js put the footnote number on a line of its own, or ran it into the text.
  assert.equal(verdict('The drug works well in adults.¹ It is safe in children', 'The drug works well in adults.\n1\nIt is safe in children.'), 'OK');
  assert.equal(verdict('The drug works well in adults.¹ It is safe in children', 'The drug works well in adults.1 It is safe in children.'), 'OK');
  assert.equal(verdict('The drug works well in adults.² It is safe in children', 'The drug works well in adults.\n1\nIt is safe in children.'), 'NOT_FOUND');

  // The reason no longer says the kept number is missing when it is there.
  const r = matchQuote('the function maps [0, 1] onto itself and is not continuous', interval);
  assert.equal(r.found, false);
  assert.match(r.reason, /must stand at the same place in the source/);
});

// "not only A but also B" says B; an ellipsis that leaves out the whole "not
// only A but also" reverses nothing. A negation the quotation needs is still
// refused, and the reason names it.
test('an ellipsis may leave out "not only ... but also", and the reason names a negation it may not leave out', () => {
  const both = 'The intervention not only reduced pain but also improved quality of life.';
  assert.equal(verdict('The intervention ... improved quality of life', both), 'OK');
  assert.equal(verdict('The intervention ... reduced pain', both), 'NOT_FOUND');
  assert.equal(verdict('The intervention ... only reduced pain but also improved quality of life', both), 'NOT_FOUND');
  assert.equal(
    verdict('The drug ... improved quality of life', 'The drug not only failed to reduce pain but did not improve quality of life.'),
    'NOT_FOUND',
  );
  // A restrictive "with no" stays refused: "Patients treated ... improved" for
  // "Patients treated with no drug improved" says the opposite.
  assert.equal(verdict('Patients treated ... improved within a week', 'Patients treated with no drug improved within a week.'), 'NOT_FOUND');

  const r = matchQuote('The vaccine was ... safe for adults', 'The vaccine was not found to be safe for adults.');
  assert.equal(r.found, false);
  assert.match(r.reason, /would leave out "not"/);
  const c = matchQuote('The treatment ... reduce mortality in patients', "The treatment didn't reduce mortality in patients.");
  assert.match(c.reason, /would leave out "didn't"/);
});

// A bracket is the author's words, so a "[not]" the source lacks reverses it.
// An ellipsis that leaves out a negation in the same clause as a quoted part
// reverses it too, however many words it leaves out; a whole clause set off by
// commas or parentheses may go.
test('a bracketed negation, or an ellipsis that leaves out a negation in a quoted clause, is NOT_FOUND', () => {
  assert.equal(verdict('The treatment did [not] reduce mortality in patients', 'The treatment did reduce mortality in patients over 65.'), 'NOT_FOUND');
  assert.equal(verdict('The vaccine was ... safe for adults', 'The vaccine was not found to be safe for adults.'), 'NOT_FOUND');
  assert.equal(verdict('It is ... effective in adults', 'It is not, in our view, effective in adults.'), 'NOT_FOUND');
  assert.equal(verdict('The treatment ... reduce mortality in patients', "The treatment didn't reduce mortality in patients."), 'NOT_FOUND');
  assert.equal(verdict('The treatment [did] reduce mortality in patients', "The treatment didn't reduce mortality in patients."), 'NOT_FOUND');
  // A clause that holds a negation, set off on both sides, may be left out.
  assert.equal(verdict('The effect was small ... and consistent across sites', 'The effect was small, not large, and consistent across sites.'), 'OK');
  assert.equal(verdict('It is ... effective in adults', 'It is, not surprisingly, effective in adults.'), 'OK');
  assert.equal(verdict('The vaccine ... proved safe for adults', 'The vaccine (not yet tested in children) proved safe for adults.'), 'OK');
});

test('a reference marker the quotation leaves out, or keeps, is accepted', () => {
  assert.equal(verdict('although it shortened the hospital stay by 2.4 days on average. The effect on younger patients was small', SOURCE), 'OK');
  assert.equal(verdict('although it shortened the hospital stay by 2.4 days on average [14]. The effect on younger patients was small', SOURCE), 'OK');
  // A footnote number pdf.js put on a line of its own.
  const footnoted = 'the treatment did not reduce\n3\nmortality in patients over 65 years of age.';
  assert.equal(verdict('the treatment did not reduce mortality in patients over 65 years of age', footnoted), 'OK');
});

test('PDF extraction noise is accepted: hyphenation, ligatures, soft hyphens, run-together words, spaced accents', () => {
  const extracted =
    'Across all twelve co-\nhorts, the treat­ment did not reduce mortality in pa-\ntients over 65 years of age, alﬁne ' +
    'butwe found that self-\nattention helps. Recam ́an asked whether the eﬀect is robust.';
  assert.equal(verdict('Across all twelve cohorts, the treatment did not reduce mortality in patients over 65 years', extracted), 'OK');
  assert.equal(verdict('but we found that self-attention helps', extracted), 'OK');
  assert.equal(verdict('Recamán asked whether the effect is robust', extracted), 'OK');
});

test('short quotations follow the same rules', () => {
  assert.equal(matchQuote('did not reduce mortality', SOURCE).found, true);
  assert.equal(matchQuote('did reduce mortality', SOURCE).found, false);
  assert.equal(matchQuote('by 2.4 days', SOURCE).found, true);
  assert.equal(matchQuote('by 2.5 days', SOURCE).found, false);
});

// ---------------------------------------------------------------------------
// A minus sign is the same whatever dash prints it
// ---------------------------------------------------------------------------

// Typography prints a minus as a hyphen, a minus sign, an en dash, a figure
// dash and more. A quotation that drops the sign changes the number, so it
// is refused whichever dash the source prints, and one that keeps it is found
// whichever dash it writes. The small hyphen-minus and the fullwidth one fold
// to "-" under NFKC; they are listed so that a later change cannot lose them.
const DASHES = ['\u2010', '\u2011', '\u2012', '\u2013', '\u2014', '\u2015', '\uFE63', '\uFF0D'];

/** A dash's code point, for a failure message. */
const hex = (d: string): string => `U+${d.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;

/** For each source, the quotations that drop its minus sign (refused) and those that keep it (found). */
function checkSigns(cases: Array<[source: string, dropped: string[], kept: string[]]>): void {
  for (const [source, dropped, kept] of cases) {
    for (const q of dropped) assert.equal(matchQuote(q, source).found, false, `sign dropped: ${q}`);
    for (const q of kept) assert.equal(matchQuote(q, source).found, true, `sign kept: ${q}`);
  }
}

test('a quotation that drops a minus sign is NOT_FOUND, whichever dash the source prints', () => {
  for (const d of DASHES) {
    const name = hex(d);
    const source = `In the trial, mean change in HbA1c was ${d}0.42 percentage points at week 26. Samples were stored at ${d}80 °C until analysis.`;
    assert.equal(matchQuote('mean change in HbA1c was 0.42 percentage points at week 26', source).found, false, `${name}: sign dropped`);
    assert.equal(matchQuote('stored at 80 °C until analysis', source).found, false, `${name}: sign dropped before a unit`);
    assert.equal(matchQuote(`mean change in HbA1c was ${d}0.42 percentage points at week 26`, source).found, true, `${name}: sign kept`);
    assert.equal(matchQuote(`stored at ${d}80 °C until analysis`, source).found, true, `${name}: sign kept before a unit`);
  }
});

test('a quotation that adds a minus sign is NOT_FOUND, in whichever dash it writes it', () => {
  const source = 'In the trial, mean change in HbA1c was 0.42 percentage points at week 26.';
  for (const d of DASHES) {
    const r = matchQuote(`mean change in HbA1c was ${d}0.42 percentage points at week 26`, source);
    assert.equal(r.found, false, `${hex(d)}: sign added`);
  }
});

test('a minus sign written with another dash than the source prints is the same sign', () => {
  const signs = ['-', '\u2212', '\u2013', '\u2012'];
  for (const s of signs) {
    for (const q of signs) {
      const source = `In the trial, mean change in HbA1c was ${s}0.42 percentage points at week 26.`;
      const r = matchQuote(`mean change in HbA1c was ${q}0.42 percentage points at week 26`, source);
      assert.equal(r.found, true, `source ${hex(s)}, quotation ${hex(q)}: ${r.reason}`);
    }
  }
});

// Pandoc prints a typed "--" as an en dash and "---" as an em dash, so a run of
// dashes before a number is one sign, as one dash is.
test('a run of dashes before a number is a sign, and a quotation can neither add it nor drop it', () => {
  const unsigned = 'In the trial, mean change in HbA1c was 0.42 percentage points at week 26. Samples were stored at 80 °C until analysis.';
  for (const run of ['--', '---']) {
    assert.equal(matchQuote(`mean change in HbA1c was ${run}0.42 percentage points at week 26`, unsigned).found, false, `${run}: sign added`);
    assert.equal(matchQuote(`stored at ${run}80 °C until analysis`, unsigned).found, false, `${run}: sign added before a unit`);
  }
  for (const printed of ['-', '\u2212', '\u2013', '\u2014', '--', '---']) {
    const signed = `In the trial, mean change in HbA1c was ${printed}0.42 percentage points at week 26.`;
    assert.equal(matchQuote('mean change in HbA1c was 0.42 percentage points at week 26', signed).found, false, `${JSON.stringify(printed)}: sign dropped`);
    for (const typed of ['--', '---', '\u2013']) {
      assert.equal(matchQuote(`mean change in HbA1c was ${typed}0.42 percentage points at week 26`, signed).found, true, `source ${JSON.stringify(printed)}, quotation ${JSON.stringify(typed)}`);
    }
  }
});

test('a dash that is no sign stays no sign, in a range, a compound or a spaced dash', () => {
  assert.equal(verdict('see the results on pages 12-15 of the report', 'See the results on pages 12–15 of the report.'), 'OK');
  assert.equal(verdict('the results on pages 12–15 of the report show', 'The results on pages 12-15 of the report show.'), 'OK');
  assert.equal(verdict('older COVID-19 patients did worse in the trial', 'Older COVID\u201019 patients did worse in the trial.'), 'OK');
  assert.equal(verdict('a 3-5 day course of treatment was given', 'A 3 – 5 day course of treatment was given.'), 'OK');
  // A doubled hyphen is a dash, not a sign: "3--20" holds no negative number.
  assert.equal(verdict('the dose ranged from 3--20 mg per day in all arms', 'The dose ranged from 3–20 mg per day in all arms.'), 'OK');
  assert.equal(verdict('the dose ranged from 3–20 mg per day in all arms', 'The dose ranged from 3--20 mg per day in all arms.'), 'OK');
  // The digits of a range still have to be the source's.
  assert.equal(verdict('the dose ranged from 3--30 mg per day in all arms', 'The dose ranged from 3–20 mg per day in all arms.'), 'NOT_FOUND');
});

// A range's own dash does not stop the sign of the number after it: "5–-20"
// and "−0.61–−0.23" end in a negative number, and so does a negative value
// after an unspaced em dash. Only the dash that follows a letter or a digit
// is the range's.
test('a minus sign that follows a range dash or an em dash is a sign, and a quotation cannot drop it', () => {
  checkSigns([
    [
      'The difference was \u22120.61\u2013\u22120.23 units in the treated arm.',
      ['the difference was \u22120.61\u20130.23 units in the treated arm', 'the difference was -0.61-0.23 units in the treated arm'],
      ['the difference was \u22120.61\u2013\u22120.23 units in the treated arm', 'the difference was -0.61\u2013-0.23 units in the treated arm'],
    ],
    [
      'Samples kept at 5\u2013-20 \u00B0C until analysis began.',
      ['samples kept at 5\u201320 \u00B0C until analysis began', 'samples kept at 5-20 \u00B0C until analysis began'],
      ['samples kept at 5\u2013-20 \u00B0C until analysis began', 'samples kept at 5\u2013\u221220 \u00B0C until analysis began'],
    ],
    [
      'The effect was negative\u2014\u22120.42 units on average.',
      ['the effect was negative\u20140.42 units on average', 'the effect was negative 0.42 units on average'],
      ['the effect was negative\u2014\u22120.42 units on average', 'the effect was negative\u2014-0.42 units on average'],
    ],
  ]);
});

// A dash after a percent sign, a degree sign or a closing bracket joins what
// stands before it to what stands after it, as a dash after a number does. A
// source may print it spaced or break the line after it.
test('a dash after a percent sign, a degree sign or a closing bracket is no sign', () => {
  assert.equal(verdict('rates of 5%\u201310% were seen in the trial', 'Rates of 5% \u2013 10% were seen in the trial.'), 'OK');
  assert.equal(verdict('rates of 5%\u201310% were seen in the trial', 'Rates of 5%\u2013\n10% were seen in the trial.'), 'OK');
  assert.equal(verdict('rates of 5% \u2013 10% were seen in the trial', 'Rates of 5%\u201310% were seen in the trial.'), 'OK');
  assert.equal(verdict('angles of 20\u00B0\u201330\u00B0 were used in the test', 'Angles of 20\u00B0 \u2013 30\u00B0 were used in the test.'), 'OK');
  assert.equal(verdict('42 percent of patients responded to treatment', 'Most improved (Table 1)\u201442 percent of patients responded to treatment.'), 'OK');
  assert.equal(verdict('42 percent of patients responded to treatment', 'Most improved [see Table 1]\u201442 percent of patients responded to treatment.'), 'OK');
  // A sign after the range's own dash still counts, and a sign after a space does too.
  assert.equal(verdict('rates of 5%\u201310% were seen in the trial', 'Rates of 5%\u2013\u221210% were seen in the trial.'), 'NOT_FOUND');
  assert.equal(verdict('rates of 5%\u201310% were seen in the trial', 'Rates of 5% \u221210% were seen in the trial.'), 'NOT_FOUND');
});

// A reference marker or a superscript ends what stands before it only for a
// dash that stands right against it ("[12]—42 percent"). Text extraction puts a
// space, or a page break and a page number, between a marker and the number
// that follows, and a dash after that space is the number's minus sign: an en
// dash is how a table or a results paragraph prints it.
test('a minus sign after a space, a line break or a page number that follows a marker is a sign', () => {
  checkSigns([
    [
      'Smith et al. [12] \u20130.42 (95% CI \u20130.61 to \u20130.23) favours treatment.',
      ['Smith et al. [12] 0.42 (95% CI \u20130.61 to \u20130.23)'],
      ['Smith et al. [12] \u20130.42 (95% CI \u20130.61 to \u20130.23)', 'Smith et al. [12] -0.42 (95% CI -0.61 to \u22120.23)', 'Smith et al. [12] \u22120.42 (95% CI \u20130.61 to \u20130.23)', '\u20130.42 (95% CI \u20130.61 to \u20130.23) favours treatment'],
    ],
    [
      'The pooled estimate was lower in women,\u00B3 \u20130.42 units at week 26.',
      ['the pooled estimate was lower in women,\u00B3 0.42 units at week 26'],
      ['the pooled estimate was lower in women,\u00B3 \u20130.42 units at week 26', 'the pooled estimate was lower in women,\u00B3 -0.42 units at week 26', 'the pooled estimate was lower in women,\u00B3 \u22120.42 units at week 26', '\u20130.42 units at week 26'],
    ],
    [
      'The adjusted coefficient was\n12\n\u20130.42 units at week 26.',
      ['the adjusted coefficient was 0.42 units at week 26'],
      ['the adjusted coefficient was \u20130.42 units at week 26', 'the adjusted coefficient was -0.42 units at week 26', 'the adjusted coefficient was \u22120.42 units at week 26'],
    ],
    [
      'The slope per m\u00B2 \u20130.42 units was steady at week 26.',
      ['the slope per m\u00B2 0.42 units was steady at week 26'],
      ['the slope per m\u00B2 \u20130.42 units was steady at week 26', 'the slope per m\u00B2 -0.42 units was steady at week 26'],
    ],
    [
      'The value of R\u00B2 \u20130.42 units was steady at week 26.',
      ['the value of R\u00B2 0.42 units was steady at week 26'],
      ['the value of R\u00B2 \u20130.42 units was steady at week 26', 'the value of R\u00B2 -0.42 units was steady at week 26'],
    ],
  ]);
});

// An en dash is how a minus sign is printed; only an em dash sets a clause off.
// So an en dash right against a marker is a sign too, as it is after a space.
test('an en dash right against a marker is a minus sign, and an em dash is not', () => {
  const reference = 'The estimate [12]\u20130.42 units was the mean change at week 26.';
  assert.equal(matchQuote('the estimate [12] 0.42 units was the mean change at week 26', reference).found, false);
  assert.equal(matchQuote('the estimate [12]\u20130.42 units was the mean change at week 26', reference).found, true);
  assert.equal(matchQuote('the estimate [12]-0.42 units was the mean change at week 26', reference).found, true);
  assert.equal(matchQuote('the estimate [12]\u20130.42 units was the mean change at week 26', 'The estimate [12] 0.42 units was the mean change at week 26.').found, false);
  const superscript = 'The pooled estimate was lower in women,\u00B3\u20130.42 units at week 26.';
  assert.equal(matchQuote('the pooled estimate was lower in women,\u00B3 0.42 units at week 26', superscript).found, false);
  assert.equal(matchQuote('the pooled estimate was lower in women,\u00B3\u20130.42 units at week 26', superscript).found, true);
  // An em dash there sets off what follows, so a quotation may leave it out.
  assert.equal(verdict('42 percent of patients responded to treatment', 'Most improved [12]\u201442 percent of patients responded to treatment.'), 'OK');
  assert.equal(verdict('42 percent of patients responded to treatment', 'Most improved.\u00B3\u201442 percent of patients responded to treatment.'), 'OK');
  assert.equal(verdict('42 percent of patients responded to treatment', 'Most improved [12]\u201542 percent of patients responded to treatment.'), 'OK');
});

test('a quotation cannot add a minus sign after a space that follows a marker', () => {
  const source = 'The estimate [12] 0.42 units was the mean change at week 26.';
  for (const d of ['-', '\u2212', '\u2013', '\u2014']) {
    assert.equal(matchQuote(`the estimate [12] ${d}0.42 units was the mean change at week 26`, source).found, false, `${hex(d)}: sign added after a marker`);
  }
  const superscript = 'The pooled estimate was lower in women,\u00B3 0.42 units at week 26.';
  assert.equal(matchQuote('the pooled estimate was lower in women,\u00B3 \u20130.42 units at week 26', superscript).found, false);
  const pageBreak = 'The adjusted coefficient was\n12\n0.42 units at week 26.';
  assert.equal(matchQuote('the adjusted coefficient was \u20130.42 units at week 26', pageBreak).found, false);
});

// Only a typographic dash is read as a range's or a clause's after a closing
// bracket, a percent or a degree sign. A hyphen or a minus sign there was a
// sign before, and a quotation may still not drop it.
test('a hyphen or a minus sign after a closing bracket is still a sign', () => {
  for (const d of ['-', '\u2212']) {
    const source = `Change in glucose (mmol/L)${d}0.42 units was seen at week 26.`;
    assert.equal(matchQuote('change in glucose (mmol/L) 0.42 units was seen at week 26', source).found, false, `${hex(d)}: sign dropped after a bracket`);
    assert.equal(matchQuote('change in glucose (mmol/L)\u22120.42 units was seen at week 26', source).found, true, `${hex(d)}: sign kept after a bracket`);
  }
});

// The README says where a sign is read: right against a number that starts
// with a digit. Before ".42", or set apart from its number by a space, a dash
// is not read as a sign, so a quotation may keep it or leave it out.
test('a sign before a number with no leading digit, or set apart from its number by a space, is not read as a sign', () => {
  for (const [source, dropped, kept] of [
    ['the correlation was r = \u2212.42 in the whole sample', 'the correlation was r = .42 in the whole sample', 'the correlation was r = -.42 in the whole sample'],
    ['the mean change was \u2013 0.42 units after tuning', 'the mean change was 0.42 units after tuning', 'the mean change was - 0.42 units after tuning'],
  ] as const) {
    assert.equal(matchQuote(dropped, source).found, true, `${source}: sign left out`);
    assert.equal(matchQuote(kept, source).found, true, `${source}: sign kept`);
  }
  // Set right against a digit it is a sign: the quotation can neither drop it nor add it.
  assert.equal(matchQuote('the mean change was 0.42 units after tuning', 'the mean change was \u22120.42 units after tuning').found, false);
  assert.equal(matchQuote('the mean change was \u22120.42 units after tuning', 'the mean change was 0.42 units after tuning').found, false);
});

// After a percent, per-mille or degree sign or a closing bracket a typographic
// dash other than the minus sign is a range's, which the quotation may write
// with a space. It is not the same dash as a hyphen there, nor as a minus sign.
test('a range after a percent, per-mille or degree sign or a closing bracket is quoted with the source\'s dash', () => {
  for (const [source, spaced] of [
    ['a rise of 5%\u201310% in the final outcome here', 'a rise of 5% 10% in the final outcome here'],
    ['a rise of 2\u2030\u20133\u2030 in the final outcome here', 'a rise of 2\u2030 3\u2030 in the final outcome here'],
    ['a range of 20\u00B0\u201330\u00B0 in the final outcome here', 'a range of 20\u00B0 30\u00B0 in the final outcome here'],
    ['a range of (a)\u2013(b) in the final outcome here', 'a range of (a) (b) in the final outcome here'],
  ] as const) {
    assert.equal(matchQuote(spaced, source).found, true, `${source}: written with a space`);
  }
  assert.equal(matchQuote('a rise of 5%-10% in the final outcome here', 'a rise of 5%\u201310% in the final outcome here').found, false, 'a hyphen for the en dash');
  assert.equal(matchQuote('a rise of 5%\u201310% in the final outcome here', 'a rise of 5%-10% in the final outcome here').found, false, 'an en dash for the hyphen');
  assert.equal(matchQuote('a rise of 5% 10% in the final outcome here', 'a rise of 5%\u221210% in the final outcome here').found, false, 'a minus sign there is a sign');
});

// A dash is also the punctuation that sets a clause off, and a negation may be
// left out of a quotation by an ellipsis only in such a clause. Reading a dash
// as a minus must not stop it from being one.
test('an ellipsis may still leave out a negation in a clause set off by dashes', () => {
  const source = 'The vaccine—which was not tested in children—proved safe for adults.';
  assert.equal(verdict('The vaccine ... proved safe for adults', source), 'OK');
  assert.equal(verdict('The vaccine ... proved safe for adults', source.replace(/—/g, '–')), 'OK');
  // Without the dashes the "not" is in the quoted clause, and leaving it out reverses the source.
  assert.equal(verdict('The vaccine was ... safe for adults', 'The vaccine was not found to be safe for adults.'), 'NOT_FOUND');
});

// ---------------------------------------------------------------------------
// A word a PDF splits after a ligature is read whole
// ---------------------------------------------------------------------------

// The lines are the text pdf.js extracts from the printable PDF of an open
// access paper (tests/lib/ligature-split-lines.ts, which credits it). Its font
// leaves a space after the fi and fl ligatures.
const LIGATURE_SPLIT_SOURCE = LIGATURE_SPLIT_LINES.join('\n');

test('a word split after a ligature is found whole, and the match says word spacing was set aside', () => {
  const corollary = 'The greater the flexibility in designs, definitions, outcomes, and analytical modes in a scientific field, the less likely the research findings are to be true';
  assert.deepEqual(matchQuote(corollary, LIGATURE_SPLIT_SOURCE), { found: true, reason: 'found word for word, word spacing aside' });
  assert.equal(matchQuote('ability to yield statistically significant results through data dredging', LIGATURE_SPLIT_SOURCE).found, true);
  assert.equal(matchQuote('Conflicts of interest and prejudice may increase bias', LIGATURE_SPLIT_SOURCE).found, true);
});

test('only a split after an fi, fl, ffi or ffl ligature is read whole: a bare ff, and a split inside run-together text, are not', () => {
  for (const [split, whole] of [
    ['signifi cant', 'significant'],
    ['fl ow', 'flow'],
    ['o ffi ce', 'office'],
    ['ba ffl ed', 'baffled'],
  ] as const) {
    assert.equal(matchQuote(`the ${whole} result was seen in the final outcome`, `the ${split} result was seen in the final outcome`).found, true, split);
  }
  assert.equal(matchQuote('this had a large effect on the final outcome', 'this had a large eff ect on the final outcome').found, false, 'a bare ff');
  assert.equal(matchQuote('we found significant results in the final outcome here', 'we found signifi cantresults in the final outcome here').found, false, 'inside run-together text');
});

test('a ligature split accepts only the word the quotation writes, and a quotation that changes a word is still NOT_FOUND', () => {
  assert.equal(matchQuote('ability to yield statistically insignificant results through data dredging', LIGATURE_SPLIT_SOURCE).found, false);
  assert.equal(matchQuote('The greater the flexibility in designs, definitions, outcomes, and analytical modes in a scientific field, the less likely the research findings are not to be true', LIGATURE_SPLIT_SOURCE).found, false);
});

test('every refusal at a negation names the spacing it refused, in either direction', () => {
  for (const [quote, source] of [
    ['this result is not able to explain the effect', 'We found that this result is notable to explain the effect.'],
    ['this result is notable to explain the effect', 'We found that this result is not able to explain the effect.'],
    ['this result is not able', 'this result is notable'],
  ] as const) {
    const r = matchQuote(quote, source);
    assert.equal(r.found, false, quote);
    assert.match(r.reason, /"notable"/);
    assert.match(r.reason, /"not able"/);
  }
});

// ---------------------------------------------------------------------------
// The text of a real PDF
// ---------------------------------------------------------------------------

const PDF = fileURLToPath(new URL('./fixtures/cassettes/oa-pdf/arxiv-2109.00022.pdf', import.meta.url));

test('quotations of a real PDF, which pdf.js extracts with words run together and accents spaced out', async () => {
  const text = await extractPdfText(readFileSync(PDF));
  assert.equal(verdict('The famous Big-line Big-clique Conjecture, introduced by Kára, Pór, and Wood [3], states that', text), 'OK');
  assert.equal(verdict('The famous Big-line Big-clique Conjecture, introduced by Kára, Pór, and Wood, states that', text), 'OK');
  assert.equal(verdict('However, a famous construction due to Horton shows that this is false', text), 'OK');
  assert.equal(verdict('In this paper, we study a relaxed version of this question by replacing holes with visible islands', text), 'OK');
  assert.equal(verdict('In this paper, we study a relaxed version of this question by replacing islands with visible holes', text), 'NOT_FOUND');
  assert.equal(verdict('However, a famous construction due to Horton shows that this is true', text), 'NOT_FOUND');
});

// ---------------------------------------------------------------------------
// Source text whose words run together
// ---------------------------------------------------------------------------

// pdf.js sets some PLOS ONE PDFs with most of their spaces gone
// ("Trillionsof microbessuchasbacteria"). The abstract of PLoS ONE 17(4),
// e0264556 (Yadav et al., 2022, CC0) is that text as extracted; the other
// openings and the two arXiv PDFs are prose.
const openingLines = (name: string): string[] =>
  (JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/pdf-openings/${name}.json`, import.meta.url)), 'utf8')) as { lines: string[] }).lines;
const GLUED = openingLines('pone-0264556').join('\n');
const GLUED_QUOTE = 'Trillions of microbes such as bacteria, fungi, and viruses exist in the healthy human gut microbiome';
const PROSE_OPENINGS = ['acp-19-3515-2019', 'se-10-1685-2019', 'fphys-2022-982537', 's41598-021-84393-5', 'arxiv-1812.00332'];

test('a source whose words run together is told from prose by how long its words are', async () => {
  const glued = wordLengths(GLUED);
  assert.ok(glued.mean > 1.5 * RUN_TOGETHER.mean && glued.longShare > 1.5 * RUN_TOGETHER.longShare, JSON.stringify(glued));
  assert.equal(runsTogether(GLUED), true);
  const prose = [
    ...PROSE_OPENINGS.map((n) => [n, openingLines(n).join('\n')] as const),
    ...(['arxiv-2109.00022', 'arxiv-2205.14719'] as const).map(
      async (n) => [n, await extractPdfText(readFileSync(fileURLToPath(new URL(`./fixtures/cassettes/oa-pdf/${n}.pdf`, import.meta.url))))] as const),
  ];
  for (const [name, text] of await Promise.all(prose)) {
    const stats = wordLengths(text);
    assert.ok(stats.mean < 0.6 * RUN_TOGETHER.mean && stats.longShare < RUN_TOGETHER.longShare / 4, `${name}: ${JSON.stringify(stats)}`);
    assert.equal(runsTogether(text), false, name);
  }
});

test('long words that are not run-together text do not make a source run together', () => {
  const prose = SOURCE.repeat(4);
  // A few very long words, however long.
  assert.equal(runsTogether('Pneumonoultramicroscopicsilicovolcanoconiosis Supercalifragilisticexpialidocious'), false);
  // Addresses in a reference list.
  const refs = Array.from({ length: 12 }, (_, i) => `https://doi.org/10.1016/j.cub.2017.08.0${i}${i} https://www.example.org/journals/articles/${i}/full-text`).join('\n');
  assert.equal(runsTogether(`${prose}\n${refs}`), false);
  // Chinese and Thai are written without spaces, so a line of them is one "word".
  assert.equal(runsTogether('这是一个很长的句子没有空格但是每个字都是一个词。'.repeat(40).replace(/(.{40})/g, '$1\n')), false);
  assert.equal(runsTogether('การวิจัยนี้ศึกษาผลของการรักษาในผู้ป่วยสูงอายุ '.repeat(40)), false);
  // Tibetan joins its syllables with a mark and has no spaces between words either: a line of it is one stretch.
  assert.equal(runsTogether('བོད་ཀྱི་སྐད་ཡིག་ནི་རིང་ལུགས་ཀྱི་སྐད་ཡིག་ཅིག་ཡིན་པ་དང་། '.repeat(40)), false);
  assert.equal(runsTogether('བོད་ཀྱི་སྐད་ཡིག་ནི་རིང་ལུགས་ཀྱི་སྐད་ཡིག་ཅིག་ཡིན་པ་དང་། '.repeat(40).replace(/(.{40})/gu, '$1\n')), false);
});

// Languages with long compounds. These paragraphs are synthetic, written for this test in ordinary academic
// register (function words and all), not copied from a paper.
const GERMAN_PROSE =
  'Die Ergebnisse der Studie zeigen, dass die Teilnehmenden, die an dem Programm teilgenommen hatten, nach sechs Monaten ' +
  'deutlich bessere Werte erreichten als die Kontrollgruppe. Dieser Unterschied blieb auch dann bestehen, wenn Alter, ' +
  'Geschlecht und Bildungsstand der Befragten statistisch berücksichtigt wurden. Allerdings war die Zahl der Personen, die ' +
  'den Fragebogen vollständig ausfüllten, mit 112 relativ gering, sodass die Aussagekraft der Befunde eingeschränkt ist. ' +
  'In weiteren Untersuchungen sollte daher geprüft werden, ob sich die beobachteten Effekte auch in einer größeren ' +
  'Stichprobe zeigen und ob sie über einen längeren Zeitraum stabil bleiben.';
const FINNISH_PROSE =
  'Tutkimuksen tulokset osoittavat, että opiskelijat, jotka osallistuivat ohjelmaan, saavuttivat kuuden kuukauden ' +
  'kuluttua selvästi parempia tuloksia kuin vertailuryhmä. Ero säilyi myös silloin, kun vastaajien ikä, sukupuoli ja ' +
  'koulutustaso otettiin huomioon tilastollisessa analyysissä. Kyselyyn vastasi kuitenkin kokonaan vain 112 henkilöä, ' +
  'joten tulosten yleistettävyys on rajallinen. Jatkossa olisi syytä selvittää, havaitaanko samat vaikutukset myös ' +
  'suuremmassa otoksessa ja pysyvätkö ne vakaina pidemmän ajan kuluessa.';

// Sentences stacked with long compounds are the nearest prose comes to the thresholds: 9.0 letters and 13% of
// 18 or more for the German, 11.4 and 15% for the Finnish, against 12 and 20%. Real prose has function words
// between its compounds, as the two above do; these only show where the line is.
const STACKED_GERMAN =
  'Die Untersuchung der Wechselwirkungen zwischen Bodenfeuchtigkeit, Landnutzungsänderungen und Niederschlagsvariabilität ' +
  'erfordert langfristige Beobachtungsreihen. Im Rahmen der vorliegenden Längsschnittstudie wurden Grundwasserstände an ' +
  'insgesamt 214 Messstellen erhoben und mit den Ergebnissen der Fernerkundung verglichen. Die Auswertung der Messdaten ' +
  'ergab, dass die Schwankungsbreite der Grundwasserneubildung in landwirtschaftlich genutzten Einzugsgebieten deutlich ' +
  'größer ist als in bewaldeten Gebieten. Dieser Befund steht im Einklang mit früheren Arbeiten zur ' +
  'Wasserhaushaltsmodellierung, widerspricht jedoch den Annahmen, die den derzeit verwendeten Bewirtschaftungsplänen ' +
  'zugrunde liegen. Zukünftige Forschungsvorhaben sollten daher die Wechselwirkungen zwischen Vegetationsentwicklung und ' +
  'Verdunstungsverlusten systematisch berücksichtigen.';
const STACKED_FINNISH =
  'Tutkimuksessa selvitettiin yliopisto-opiskelijoiden kokemuksia etäopiskelun aikaisesta vuorovaikutuksesta ja ' +
  'oppimismotivaation muutoksista. Aineisto kerättiin puolistrukturoiduilla haastatteluilla, joihin osallistui ' +
  'kolmekymmentäkaksi opiskelijaa kolmesta eri tiedekunnasta. Haastattelujen sisällönanalyysi osoitti, että vertaistuen ' +
  'puute heikensi opiskelumotivaatiota erityisesti ensimmäisen vuoden opiskelijoilla. Toisaalta joustavat ' +
  'opiskelujärjestelyt ja tutkimusryhmien säännölliset verkkokokoukset lisäsivät opiskelijoiden kokemusta ' +
  'yhteisöllisyydestä. Tulokset viittaavat siihen, että korkeakoulujen kannattaisi kehittää vuorovaikutteisia ' +
  'opetusmenetelmiä ja lisätä opiskelijoiden mahdollisuuksia osallistua oppimisympäristöjen suunnitteluun.';

test('prose of a language with long compounds is not run-together text, with room to spare', () => {
  for (const [name, text] of [['German', GERMAN_PROSE], ['Finnish', FINNISH_PROSE]] as const) {
    const stats = wordLengths(text);
    assert.ok(stats.words >= RUN_TOGETHER.minWords, `${name} is long enough to be judged`);
    assert.ok(stats.mean < 0.75 * RUN_TOGETHER.mean && stats.longShare < RUN_TOGETHER.longShare / 2, `${name}: ${JSON.stringify(stats)}`);
    assert.equal(runsTogether(text), false, name);
  }
  // Stacked with compounds, it is closer, and still under both thresholds. A wrong "true" would refuse every
  // ellipsis and bracket of a source, so this line is held.
  for (const [name, text] of [['German', STACKED_GERMAN], ['Finnish', STACKED_FINNISH]] as const) {
    const stats = wordLengths(text);
    assert.ok(stats.mean < RUN_TOGETHER.mean && stats.longShare < RUN_TOGETHER.longShare, `${name}: ${JSON.stringify(stats)}`);
    assert.equal(runsTogether(text), false, name);
  }
});

test('a quotation of source text whose words run together is found letter for letter, and the reason says so', () => {
  const r = matchQuote(GLUED_QUOTE, GLUED);
  assert.equal(r.found, true, r.reason);
  assert.match(r.reason, /^found word for word/);
  assert.match(r.reason, /the source text runs its words together; matched letter for letter/);
  // Quoted as the source has it, with no break the quotation adds, it is found as plainly as in any text.
  assert.equal(matchQuote('Trillionsof microbessuchasbacteria, fungi', GLUED).found, true);
  assert.equal(matchQuote('Trillionsof microbessuchasbacteria, fungi', GLUED).reason, 'found word for word');
  // The same words in a source that spaces its words say nothing of it.
  assert.equal(matchQuote(GLUED_QUOTE, `${SOURCE} ${GLUED_QUOTE}.`).reason, 'found word for word');
});

test('a quotation of source text whose words run together still may not change a letter, a word or a negation', () => {
  for (const quote of [
    'Trillions of microbes such as bacteria, fungi, and viruses do not exist in the healthy human gut microbiome',
    'Trillions of microbes such as bacteria, fungi, and viruses exist not in the healthy human gut microbiome',
    'Trillions of microbe such as bacteria, fungi, and viruses exist in the healthy human gut microbiome',
    'Trillions of microbes such as bacteria, fungi, and many viruses exist in the healthy human gut microbiome',
    'Trillions of microbes such as bacteria, fungi, and viruses exist in the unhealthy human gut microbiome',
  ]) assert.equal(matchQuote(quote, GLUED).found, false, quote);
});

test('a quotation of source text whose words run together starts and ends on a word the source has, as in any text', () => {
  // The source token "thehealthyhumangut" goes on past "healthy", and "microbiome" past "microbiom".
  assert.equal(matchQuote('Trillions of microbes such as bacteria, fungi, and viruses exist in the healthy', GLUED).found, false);
  assert.equal(matchQuote('Trillions of microbes such as bacteria, fungi, and viruses exist in the healthy human gut microbiom', GLUED).found, false);
  assert.equal(matchQuote('rillions of microbes such as bacteria, fungi, and viruses exist in the healthy human gut microbiome', GLUED).found, false);
});

test('a spacing difference that could make another word is refused in source text whose words run together, and the reason names it', () => {
  // "analteredmycobiomein" is "an altered" or "a naltered": the matcher has no dictionary to tell.
  const r = matchQuote('Our results demonstrate an altered mycobiome in RRMS patients compared with HC', GLUED);
  assert.equal(r.found, false);
  assert.match(r.reason, /"analteredmycobiomein"/);
  assert.match(r.reason, /"an altered"/);
  // A negation the quotation sets apart from the word the source runs it into: "notable" or "not able".
  assert.equal(matchQuote('was not able to run the whole analysis again', `${GLUED}\nwasnotabletorunthewholeanalysisagain.`).found, false);
  // Two words that make a negation together ("now here" / "nowhere"), though neither is one and the source's word is longer.
  const nowhere = matchQuote('The cure for the disease is now here, the authors said', `${GLUED}\nThecureforthediseaseisnowhere,theauthorssaid.`);
  assert.equal(nowhere.found, false);
  assert.match(nowhere.reason, /"now here"/);
});

// "nowhere" was refused as the source's word only when the quotation split that very word, so a word that held
// it with others ("isnowhere") let "now here" through within the allowance of any text.
test('"now here" is not "nowhere", whatever else the source word holds', () => {
  const r = matchQuote('the cure is now here to be seen', `${SOURCE} The cure isnowhere to be seen.`);
  assert.equal(r.found, false);
  assert.match(r.reason, /"now here"/);
});

// What an ellipsis or a bracket leaves out is judged by the source's words, and
// "wasnotfoundtobe" is one of them in run-together text, so a "not" in it cannot
// be seen. Those quotations are not read there at all.
test('an ellipsis or a bracket is refused for source text whose words run together, because a negation hides in a word', () => {
  const source = `${GLUED}\nThetreatment wasnotfoundtobe safeandeffectivein allpatients.`;
  assert.equal(matchQuote('The treatment was not found to be safe and effective in all patients', source).found, false, 'not even whole');
  for (const quote of [
    'The treatment ... safe and effective in all patients',
    'The treatment [is] safe and effective in all patients',
    '[The] treatment [is] safe and effective in all patients',
  ]) {
    const r = matchQuote(quote, source);
    assert.equal(r.found, false, quote);
    assert.match(r.reason, /^not found word for word/);
    assert.match(r.reason, /runs its words together, so what an ellipsis or a bracket stands for cannot be read there/);
    assert.match(r.reason, /quote the passage whole/);
    assert.doesNotMatch(r.reason, /at most \d+ characters/, 'the reason is not the ordinary ellipsis allowance, which does not apply there');
  }
});

// Each of these was OK: the source's own break between the pieces took the quotation's added breaks within the
// ordinary allowance, and what the ellipsis or the bracket stood for was read through the source's words, which
// hold the negation inside a longer word ("wasnotfoundtobe", "hasnot", "hasneverreliably").
test('an ellipsis or a bracket never reads a negation that is inside a run-together word as absent', () => {
  for (const [quote, line] of [
    ['The treatment ... safe and effective for most patients', 'Thetreatment wasnotfoundtobe safeand effective formost patients.'],
    ['the treatment ... reduced mortality', 'Wefoundthat the treatment hasnot reduced mortality.'],
    ['the new treatment ... reduced overall mortality', 'Wefoundthat the new treatment hasneverreliably reduced overallmortality.'],
    ['The treatment [was] safe and effective for most patients', 'Thetreatment wasnot safeand effective formost patients.'],
  ] as const) {
    const r = matchQuote(quote, `${GLUED}\n${line}`);
    assert.equal(r.found, false, `${quote} / ${line}: ${r.reason}`);
    assert.match(r.reason, /runs its words together, so what an ellipsis or a bracket stands for cannot be read there/);
  }
});

// A source that cannot show a negation cannot show that there is none either, so the rule does not wait for one.
test('an ellipsis or a bracket is refused for run-together source text whatever it leaves out, and only there', () => {
  const clause = 'Thetreatment reduced overallmortality inthe wholecohort wedetected nosignificantharm anywhere.';
  assert.equal(matchQuote('The treatment reduced overall mortality in the whole cohort', `${GLUED}\n${clause}`).found, true, 'whole, it is found');
  for (const quote of [
    'The treatment ... in the whole cohort',
    'The treatment reduced [total] mortality in the whole cohort',
    '[Overall] mortality in the whole cohort',
    'The treatment reduced overall mortality [here]',
  ]) {
    const r = matchQuote(quote, `${GLUED}\n${clause}`);
    assert.equal(r.found, false, quote);
    assert.match(r.reason, /cannot be read there/, quote);
  }
  // The same words in text that spaces its words keep an ellipsis and a bracket, with their negation rules.
  const spaced = `${SOURCE} The treatment reduced overall mortality in the whole cohort, we detected no significant harm anywhere.`;
  assert.equal(runsTogether(spaced), false);
  assert.equal(matchQuote('The treatment ... in the whole cohort', spaced).found, true);
  assert.equal(matchQuote('The treatment reduced [total] mortality in the whole cohort', spaced).found, true);
  assert.equal(matchQuote('The treatment reduced overall mortality [here]', spaced).found, true);
});

// A bracket inside a word and an editorial note stand for no source words, so they are no bracket in the sense above.
test('a bracket inside a word or an editorial note is read in source text whose words run together as in any text', () => {
  const rest = 'rillions of microbes such as bacteria, fungi, and viruses exist in the healthy human gut microbiome';
  assert.equal(matchQuote(`[T]${rest}`, GLUED).found, true);
  assert.equal(matchQuote(`Trillions of microbes such as bacteria, fungi, and viruses exist [sic] in the healthy human gut microbiome`, GLUED).found, true);
  assert.equal(matchQuote(`[t]${rest} [sic]`, GLUED).found, true);
});

test('ordinary text keeps the spacing allowance: a quotation that adds more breaks than a third of its words is NOT_FOUND', () => {
  const source = `${SOURCE} The group wassafeandeffectiveinallpatients overall.`;
  assert.equal(runsTogether(source), false);
  assert.equal(matchQuote('The group was safe and effective in all patients overall', source).found, false);
  // Only the breaks the quotation adds go uncounted: a source that spaces a word where the quotation does not
  // ("T ransformer", "a ll", "b ranches" are split where one part is no word) is held to the same allowance as ever.
  const split = 'the T ransformer a ll b ranches';
  assert.equal(matchQuote('the Transformer all branches', `${SOURCE} ${split}.`).found, false);
  const mixed = `${GLUED}\n${split}`;
  assert.equal(runsTogether(mixed), true);
  assert.equal(matchQuote('the Transformer all branches', mixed).found, false);
  assert.equal(matchQuote('the Transformer all branches', `${GLUED}\nthe T ransformer a ll branches`).found, true, 'two such splits are within it');
});

// ---------------------------------------------------------------------------
// Speed
// ---------------------------------------------------------------------------

/** About `pages` pages of deterministic, varied prose; with `every`, "of the" once per that many words. */
function longText(pages: number, every = 0): string {
  const words = ('the of and a to in is was for that on with as by at from this which be are were an have has not or ' +
    'cohort treatment effect patients mortality trial analysis results sample study model data control group risk ' +
    'outcome baseline estimate variance significant measure response follow-up survey participants evidence method').split(' ');
  let seed = 42;
  const next = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed;
  };
  const out: string[] = [];
  let count = 0;
  for (let p = 0; p < pages; p += 1) {
    for (let s = 0; s < 30; s += 1) {
      const n = 8 + (next() % 20);
      const sentence: string[] = [];
      for (let w = 0; w < n; w += 1) {
        count += 1;
        sentence.push(every > 0 && count % every === 0 ? 'of the' : words[next() % words.length]!);
      }
      out.push(`${sentence.join(' ')}.`);
    }
    out.push(`\n${p + 1}\n\n`);
  }
  return out.join(' ');
}

test('a 400-page source text is matched in well under a second per quotation', () => {
  const text = `${longText(400)} ${SOURCE}`;
  assert.ok(text.length > 1_000_000, `long enough (${text.length} chars)`);
  const quotes: Array<[string, string]> = [
    ['The effect on younger patients was small but consistent, and no serious adverse events were reported during the follow-up period', 'OK'],
    ['The effect on younger patients was large but consistent, and no serious adverse events were reported during the follow-up period', 'NOT_FOUND'],
    ['the treatment effect was significant in every cohort and the trial results were robust to the choice of baseline model', 'NOT_FOUND'],
    ['Across all twelve cohorts, the treatment did not reduce mortality ... although it shortened the hospital stay', 'OK'],
  ];
  for (const [q, expected] of quotes) {
    const t0 = performance.now();
    assert.equal(verdict(q, text), expected, q);
    const ms = performance.now() - t0;
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms for: ${q}`);
  }
});

// A part after an ellipsis or a bracket can only lie close to the part before
// it. It used to be searched for to the end of the source once per placement
// of the part before, so a quotation that starts with a common phrase took
// seconds on a long source.
test('a quotation whose first part is common is matched in well under a second on a 400-page source', () => {
  const text = `${longText(400, 25)} In the largest of the trials, the treatment did not reduce mortality in patients over 65 years of age.`;
  assert.ok(text.split('of the').length > 7000, 'the first part is common');
  const src = prepareSource(text);
  const repeated = prepareSource('The cohorts differed in age and baseline risk across the sites. '.repeat(20000));
  const cases: Array<[string, typeof src, boolean]> = [
    ['of the ... did not reduce mortality', src, true],
    ['of the ... did not reduce hospital stays', src, false],
    ['of the [x] reduce mortality', src, false],
    ['The cohorts differed ... baseline mortality', repeated, false],
    ['The cohorts differed [in] age and baseline mortality', repeated, false],
  ];
  for (const [q, source, found] of cases) {
    const t0 = performance.now();
    assert.equal(matchQuote(q, source).found, found, q);
    const ms = performance.now() - t0;
    assert.ok(ms < 500, `${ms.toFixed(0)} ms for: ${q}`);
  }
});

// A run of dashes is read for a sign once, not from each position in it: a rule
// line of a table, or a dash run in a PDF that is not trusted to be short, took
// seconds when every position read on to the end of the run.
test('a source with long runs of dashes is prepared in well under a second', () => {
  for (const dash of ['\u2014', '-', '\u2013', '-\u2013']) {
    const t0 = performance.now();
    const src = prepareSource(`The estimate was ${dash.repeat(20000)} 0.42 units in the ${dash.repeat(20000)} trial.`);
    const ms = performance.now() - t0;
    assert.ok(ms < 1000, `${ms.toFixed(0)} ms for runs of ${JSON.stringify(dash)}`);
    assert.equal(matchQuote('the estimate was 0.42 units in the trial', src).found, true, JSON.stringify(dash));
  }
});
