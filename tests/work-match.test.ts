// tests/work-match.test.ts — the title, author, year and journal comparison
// Pass 1 runs between a bibliography entry and a registry record.
//
// Cases a raw string similarity got wrong in both directions: real titles
// blocked for markup, entities, spelling or a missing subtitle, and different
// works passed because only one word or one number told them apart.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  claimedWork, matchTitle, matchWork, RETRACTION_LABEL, sameWholeTitle, stripMarkup, texMathTitle, venuesMatch, withoutRetractionLabel,
  WORDS_THAT_DO_NOT_VOTE,
  type ClaimedWork,
} from '../bin/lib/verify/work-match.js';
import { parseBibForPass1 } from '../bin/lib/verify/pass1.js';
import { recordRetraction } from '../bin/lib/verify/retraction.js';
import type { WorkName, WorkRecord } from '../bin/lib/sources/work-record.js';
import { cpuMs } from './lib/cpu-ms.js';

function record(over: Partial<WorkRecord>): WorkRecord {
  return { registry: 'Crossref', title: '', authors: [], years: [], venues: [], journalArticle: false, raw: {}, ...over };
}

const titleOk = (claimed: string, title: string, subtitle?: string): boolean =>
  matchTitle(claimed, subtitle ? { title, subtitle } : { title }).ok;

/** Two titles that are one title whichever of them is typed and whichever is the registry's, to Pass 1 and to the library alike. */
const sameTitle = (a: string, b: string): boolean => titleOk(a, b) && titleOk(b, a) && sameWholeTitle(a, b) && sameWholeTitle(b, a);

// Crossref's pretty-printed titles of an IOP and an IEEE work: the XML's
// indentation stands between the words and the subscripts.
const IOP_TITLE = 'CO\n                    <sub>2</sub>\n                    laser polishing of microfluidic channels';
const IEEE_TITLE = 'Partial discharge in C\n  <sub>4</sub>\n  F\n  <sub>7</sub>\n  N-mixture and technical air';

test('titles: markup, entities, case and punctuation do not make a title different', () => {
  assert.ok(titleOk('Measurement of the Higgs boson mass in pp collisions at √s = 7 and 8 TeV',
    'Measurement of the Higgs Boson Mass in\n <mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML"><mml:mi>p</mml:mi><mml:mi>p</mml:mi></mml:math>\n Collisions at <mml:math><mml:msqrt><mml:mi>s</mml:mi></mml:msqrt><mml:mo>=</mml:mo><mml:mn>7</mml:mn></mml:math> and 8 TeV'));
  assert.ok(titleOk('Computing in Science & Engineering', 'Computing in Science &amp; Engineering'));
  assert.ok(titleOk('Attention is all you need.', 'Attention Is All You Need'));
  assert.ok(titleOk('Pretraining deep bidirectional transformers', 'Pre-training of Deep Bidirectional Transformers'));
  assert.ok(titleOk('Modelling tumour behaviour', 'Modeling tumor behavior'));
  assert.ok(titleOk('Nature vs. nurture in twins', 'Nature versus nurture in twins'));
  assert.ok(titleOk('alpha-synuclein aggregation in vivo', '<i>α</i>-Synuclein aggregation <i>in vivo</i>'));
  assert.equal(stripMarkup('p &lt; 0.05 and x < y'), 'p < 0.05 and x < y');
});

test('titles: a sub- or superscript in <sub>/<sup> markup or TeX reads as the text it prints', () => {
  // Crossref writes CO<sub>2</sub>; a bibliography writes CO2, or CO$_2$,
  // which citation-js reads as CO₂ (CO2 under NFKC). Each tag used to become
  // a space, so the record had a number 2 the entry lacked: a false MIS-CITED.
  assert.equal(stripMarkup('CO<sub>2</sub> and <sup>13</sup>C'), 'CO2 and 13C');
  const record = 'Global CO<sub>2</sub> emissions and <sup>13</sup>C uptake';
  assert.ok(titleOk('Global CO2 emissions and 13C uptake', record));
  assert.ok(titleOk('Global CO₂ emissions and ¹³C uptake', record), 'Unicode sub- and superscripts');
  assert.ok(titleOk('Global CO2 emissions and 13C uptake', 'Global CO$_2$ emissions and $^{13}$C uptake'), 'TeX a registry kept');
  assert.ok(titleOk('Magnetite Fe3O4 nanoparticles', 'Magnetite Fe<sub>3</sub>O<sub>4</sub> nanoparticles'));
  assert.ok(!titleOk('Global CO3 emissions and 13C uptake', record), 'another number is another title');
  assert.ok(!titleOk('Global CO emissions and 13C uptake', record), 'a dropped subscript is another title');
  assert.ok(titleOk('Mechanisms of fatigue, Part 2', 'Mechanisms of <i>fatigue</i>, Part II'), 'other tags still part words');
});

test('titles: a sub- or superscript tag joins under any namespace prefix', () => {
  // A namespace prefix is the depositor's choice: a generic XML serialiser
  // writes ns0:, ns1: where JATS writes jats:, and <ns1:sub> is the same
  // subscript as <jats:sub>. Only a prefix of letters alone used to join, so
  // the record read "CO 2" and a correct entry was MIS-CITED.
  assert.equal(stripMarkup('CO<ns1:sub>2</ns1:sub> capture'), 'CO2 capture');
  assert.equal(stripMarkup('CO<a:b:sub>2</a:b:sub> capture'), 'CO2 capture');
  assert.equal(stripMarkup('H<x-y:sup>+</x-y:sup> transport'), 'H+ transport');
  const title = 'CO<ns1:sub>2</ns1:sub> capture by amine scrubbing';
  const authors = names({ family: 'Roe', given: 'Jane' });
  const m = matchWork({ title: 'CO2 capture by amine scrubbing', authors }, record({ title, authors }));
  assert.ok(m.ok, m.problems.join('; '));
  assert.ok(sameWholeTitle('CO2 capture by amine scrubbing', title), 'add <pdf> reads the record the same way');
  assert.ok(!titleOk('CO3 capture by amine scrubbing', title), 'another number is another title');
  // A tag of another name still parts words, whatever its prefix.
  assert.equal(stripMarkup('CO<mml:msub>2</mml:msub>'), 'CO 2 ');
  assert.equal(stripMarkup('CO<ns1:subscript>2</ns1:subscript>'), 'CO 2 ');
});

test('titles: a line break around a sub- or superscript tag is the XML\'s indentation, not the publisher\'s spacing', () => {
  // IEEE and IOP hand Crossref titles pretty-printed: "CO", a line break and
  // indentation, <sub>2</sub>, another line break, "laser polishing". The
  // breaks and the indentation were kept, so the record read "CO 2 laser" and
  // "C 4 F 7 N-Mixture", with numbers the entry does not have.
  assert.equal(stripMarkup('CO\n                    <sub>2</sub>\n                    laser polishing'), 'CO2laser polishing');
  assert.equal(stripMarkup('the\n  <sup>13</sup>\n  C NMR spectra'), 'the13C NMR spectra');
  assert.equal(stripMarkup('C\n    <sub>4</sub>\n    F\n    <sub>7</sub>\n    N-Mixture'), 'C4F7N-Mixture');
  assert.equal(stripMarkup('CO\r\n  <ns1:sub>2</ns1:sub>\r\n  laser'), 'CO2laser', 'under any namespace prefix, with Windows line breaks');
  assert.equal(stripMarkup('H\n <inf>2</inf>\n O'), 'H2O');
  // A space the publisher typed is kept, and so is one before a tag that is no script.
  assert.equal(stripMarkup('CO <sub>2</sub> laser'), 'CO 2 laser');
  assert.equal(stripMarkup('CO<sub>2</sub> laser'), 'CO2 laser');
  assert.equal(stripMarkup('effect of\n  <i>E. coli</i>\n  on growth'), 'effect of\n   E. coli \n  on growth', 'another tag keeps its surroundings and parts words');
  // Text that merely ends in a line break is left alone.
  assert.equal(stripMarkup('Part one\n  Part <sub>2</sub>'), 'Part one\n  Part 2');
});

test('titles: a long run of whitespace beside a tag is read once, not once per character', () => {
  // A registry's title is read as it comes, so a run of 300,000 spaces next to
  // a tag must not cost a pass over the run for each of its characters.
  const run = ' '.repeat(300_000);
  const ms = cpuMs(() => {
    stripMarkup(`CO${run}<b>2</b>${run}x`);
    stripMarkup(`CO${run}<sub>2</sub>${run}x`);
    assert.equal(stripMarkup(`CO${run}\n${run}<sub>2</sub>${run}\n${run}x`), 'CO2x');
  });
  assert.ok(ms < 2000, `took ${ms} ms`);
});

test('titles: a registry that spaces a subscript out still names the same title', () => {
  assert.ok(titleOk('CO2 laser polishing', 'CO\n   <sub>2</sub>\n   laser polishing'));
  assert.ok(titleOk('the 13C NMR spectra', 'the\n  <sup>13</sup>\n  C NMR spectra'));
  assert.ok(titleOk('CO2 laser polishing of microfluidic channels', IOP_TITLE));
  assert.ok(titleOk('CO₂ laser polishing of microfluidic channels', IOP_TITLE), 'Unicode subscript');
  assert.ok(titleOk('CO$_2$ laser polishing of microfluidic channels', IOP_TITLE), 'TeX');
  assert.ok(!titleOk('CO3 laser polishing of microfluidic channels', IOP_TITLE), 'another number is another title');
  assert.ok(!titleOk('CO laser polishing of microfluidic channels', IOP_TITLE), 'a dropped subscript is another title');
  const isotope = 'Assignment of the\n  <sup>13</sup>\n  C NMR spectra';
  assert.ok(titleOk('Assignment of the 13C NMR spectra', isotope));
  assert.ok(!titleOk('Assignment of the 12C NMR spectra', isotope));
  assert.ok(titleOk('Partial discharge in C4F7N-mixture and technical air', IEEE_TITLE));
  assert.ok(titleOk('Partial discharge in C$_4$F$_7$N-mixture and technical air', IEEE_TITLE));
  assert.ok(!titleOk('Partial discharge in C4F8N-mixture and technical air', IEEE_TITLE));
  assert.ok(!titleOk('Partial discharge in C3F7N-mixture and technical air', IEEE_TITLE));
});

test('titles: a title the library keeps on one line, or OpenAlex prints with spaces, is the registry\'s pretty-printed title', () => {
  // The library stores "CO <sub>2</sub> laser" and OpenAlex prints "CO 2
  // laser" for the title Crossref sends as "CO\n <sub>2</sub>\n laser". Both
  // were the same title before the indentation was read as the formula it is,
  // and still are, beside the formula's own spelling.
  assert.ok(titleOk('CO <sub>2</sub> laser polishing of microfluidic channels', IOP_TITLE), 'as the library stores it');
  assert.ok(titleOk('CO 2 laser polishing of microfluidic channels', IOP_TITLE), 'as OpenAlex prints it');
  assert.ok(titleOk('CO2 laser polishing of microfluidic channels', IOP_TITLE));
  assert.ok(!titleOk('CO 3 laser polishing of microfluidic channels', IOP_TITLE));
  assert.ok(!titleOk('CO <sub>3</sub> laser polishing of microfluidic channels', IOP_TITLE));
  assert.ok(!titleOk('CO laser polishing of microfluidic channels', IOP_TITLE));
  assert.ok(titleOk('Partial discharge in C <sub>4</sub> F <sub>7</sub> N-mixture and technical air', IEEE_TITLE), 'as the library stores it');
  assert.ok(titleOk('Partial discharge in C 4 F 7 N-mixture and technical air', IEEE_TITLE), 'as OpenAlex prints it');
  assert.ok(titleOk('Partial discharge in C4F7N-mixture and technical air', IEEE_TITLE));
  assert.ok(!titleOk('Partial discharge in C 4 F 8 N-mixture and technical air', IEEE_TITLE));
  assert.ok(!titleOk('Partial discharge in C4F8N-mixture and technical air', IEEE_TITLE));
  // The same words in the other direction, and for the PDF check and the library's own matching.
  assert.ok(titleOk(IOP_TITLE, 'CO 2 laser polishing of microfluidic channels'), 'the pretty-printed title as the entry');
  assert.ok(sameWholeTitle('CO 2 laser polishing of microfluidic channels', IOP_TITLE));
  assert.ok(sameWholeTitle(IOP_TITLE, 'CO2 laser polishing of microfluidic channels'));
  assert.ok(sameWholeTitle(IEEE_TITLE, 'Partial discharge in C 4 F 7 N-mixture and technical air'));
  assert.ok(!sameWholeTitle('CO 3 laser polishing of microfluidic channels', IOP_TITLE));
  assert.ok(!sameWholeTitle(IEEE_TITLE, 'Partial discharge in C4F8N-mixture and technical air'));
  // matchWork names the record's title on one line, as it was read before.
  const authors = names({ family: 'Roe', given: 'Jane' });
  const m = matchWork({ title: 'CO3 laser polishing of microfluidic channels', authors }, record({ title: IOP_TITLE, authors }));
  assert.ok(!m.ok);
  assert.match(m.problems.join('; '), /gives \("CO 2 laser polishing of microfluidic channels"\)/);
});

test('titles: a number set apart from its word ("CO 2") is that word\'s number, in either direction', () => {
  // Elsevier's Crossref title for this work is plain text, "reduction of CO 2".
  // The tokens "co" and "2" paired with the entry's "co2", but the 2 was
  // counted as a number of the record's own, and the title was MIS-CITED.
  assert.ok(titleOk('reduction of CO2', 'reduction of CO 2'));
  assert.ok(titleOk('reduction of CO 2', 'reduction of CO2'));
  assert.ok(!titleOk('reduction of CO3', 'reduction of CO 2'));
  assert.ok(!titleOk('reduction of CO 2', 'reduction of CO3'));
  assert.ok(titleOk('Photocatalytic reduction of CO2', 'Photocatalytic reduction of CO 2'));
  assert.ok(titleOk('Photocatalytic reduction of CO 2', 'Photocatalytic reduction of CO2'));
  assert.ok(titleOk('Photocatalytic reduction of CO$_2$', 'Photocatalytic reduction of CO 2'));
  assert.ok(titleOk('Photocatalytic reduction of CO₂', 'Photocatalytic reduction of CO 2'));
  assert.ok(sameWholeTitle('Photocatalytic reduction of CO2', 'Photocatalytic reduction of CO 2'), 'add <pdf> reads the record the same way');
  assert.ok(sameWholeTitle('Photocatalytic reduction of CO 2', 'Photocatalytic reduction of CO2'));
  assert.ok(!titleOk('Photocatalytic reduction of CO3', 'Photocatalytic reduction of CO 2'));
  assert.ok(!titleOk('Photocatalytic reduction of CO 3', 'Photocatalytic reduction of CO2'));
  assert.ok(!titleOk('Photocatalytic reduction of CO', 'Photocatalytic reduction of CO 2'), 'a dropped number is another title');
  assert.ok(!titleOk('Photocatalytic reduction of CO 2', 'Photocatalytic reduction of CO'));
  assert.ok(!sameWholeTitle('Photocatalytic reduction of CO3', 'Photocatalytic reduction of CO 2'));
  assert.ok(!sameWholeTitle('Photocatalytic reduction of CO', 'Photocatalytic reduction of CO 2'));
});

test('titles: a roman numeral added to or left out of a long word is another title, not that word set apart', () => {
  // The alignment pairs "annexin" + "v" with "annexin" (one letter added to a
  // word of seven letters or more is a slip it forgives), but the V is a
  // number the other title does not hold, so these are different works.
  const pairs = [
    ['Annexin V binding in apoptotic cells', 'Annexin binding in apoptotic cells'],
    ['Complex I deficiency in mitochondria', 'Complex deficiency in mitochondria'],
    ['Elizabeth I and her court', 'Elizabeth and her court'],
    ['Lectures on physics, Chapter I', 'Lectures on physics, Chapter'],
    ['Generation X at work', 'Generation at work'],
    ['Collagen I and collagen V', 'Collagen and collagen'],
    ['The reign of Richard I', 'The reign of Richards'],
    ['Windows 7 security', 'Windows security'],
    // The other title holds the joined word once, and the numeral is set apart twice or the word stands there on its own.
    ['Annexin V and annexin V signalling', 'AnnexinV and annexin signalling'],
    ['Annexin V in AnnexinV studies', 'Annexin in AnnexinV studies'],
  ] as const;
  for (const [withNumber, without] of pairs) {
    assert.ok(!titleOk(withNumber, without), `${withNumber} / ${without}`);
    assert.ok(!titleOk(without, withNumber), `${without} / ${withNumber}`);
    assert.ok(!sameWholeTitle(withNumber, without), `${withNumber} / ${without}`);
    assert.ok(!sameWholeTitle(without, withNumber), `${without} / ${withNumber}`);
    // A score under one half says the words agree and the number does not.
    assert.ok(matchTitle(withNumber, { title: without }).score <= 0.5, `${withNumber} / ${without}`);
  }
  // The same numeral printed inside the word is the word set apart.
  for (const [apart, inside] of [
    ['Annexin V binding in apoptotic cells', 'AnnexinV binding in apoptotic cells'],
    ['Complex I deficiency in mitochondria', 'ComplexI deficiency in mitochondria'],
    ['Generation X at work', 'GenerationX at work'],
    ['Annexin V and AnnexinV signalling', 'AnnexinV and AnnexinV signalling'],
    ['Annexin V and annexin V signalling', 'AnnexinV and annexinV signalling'],
    ['CO 2 and CO 2 yield', 'CO2 and CO 2 yield'],
    ['CO 2 and CO 2 yield', 'CO2 and CO2 yield'],
  ] as const) {
    assert.ok(titleOk(apart, inside), `${apart} / ${inside}`);
    assert.ok(titleOk(inside, apart), `${inside} / ${apart}`);
    assert.ok(sameWholeTitle(apart, inside), `${apart} / ${inside}`);
    assert.ok(sameWholeTitle(inside, apart), `${inside} / ${apart}`);
  }
  // Another numeral is another title, inside the word or apart from it.
  assert.ok(!titleOk('Annexin V binding in apoptotic cells', 'AnnexinX binding in apoptotic cells'));
  assert.ok(!titleOk('Annexin X binding in apoptotic cells', 'AnnexinV binding in apoptotic cells'));
});

test('titles: a numeral set apart in one place and inside a word in another does not hide a numeral only one title has', () => {
  // "Health 1" against "Health1" and "part1" against "part 1" cancelled in a
  // count of the numbers each title sets apart, and the word that covers one
  // of them then hid a numeral that only one title has (a roman numeral after
  // a long word, which the alignment forgives as a slip in that word). So did
  // two numbers set apart in one title, both printed inside their words in the
  // other, beside a numeral the other adds.
  const pairs = [
    ['Health 1 and part1 of interleukin I', 'Health1 and part 1 of interleukin'],
    ['Health 5 and part5 of interleukin V', 'Health5 and part 5 of interleukin'],
    ['Phase 5 trial and part5 of interleukin V', 'Phase5 trial and part 5 of interleukin'],
    ['Health 1 and part1 of insulin I', 'Health1 and part 1 of insulin'],
    ['Health 1 and part 1 of interleukin', 'Health1 and part1 of interleukin I'],
    ['Health 5 and part 5 of insulin', 'Health5 and part5 of insulin V'],
  ] as const;
  for (const [withNumeral, without] of pairs) {
    for (const [x, y] of [[withNumeral, without], [without, withNumeral]] as const) {
      assert.ok(!titleOk(x, y), `${x} / ${y}`);
      assert.ok(!sameWholeTitle(x, y), `${x} / ${y}`);
    }
    // A score under one half says the words agree and the numbers do not.
    assert.ok(matchTitle(withNumeral, { title: without }).score <= 0.5, withNumeral);
  }
  // The same numerals, spelled apart in one title and inside their words in the other, are one title, whichever way each is spelled.
  for (const [apart, inside] of [
    ['Health 1 and part 1 of interleukin', 'Health1 and part1 of interleukin'],
    ['Health 1 and part 1 of interleukin I', 'Health1 and part1 of interleukinI'],
    ['Health 1 and part 1 of insulin', 'Health1 and part 1 of insulin'],
    ['Health 1 and part1 of interleukin', 'Health1 and part 1 of interleukin'],
    ['Insulin X and complex and co5', 'InsulinX and complex and co 5'],
    ['Part II and complexIV', 'PartII and complex IV'],
  ] as const) {
    assert.ok(titleOk(apart, inside) && titleOk(inside, apart), `${apart} / ${inside}`);
    assert.ok(sameWholeTitle(apart, inside) && sameWholeTitle(inside, apart), `${apart} / ${inside}`);
  }
  // A numeral that the other title does not have is another title whichever way the rest is spelled: with the joins alike, a digit in its place, or two letters.
  for (const [x, y] of [
    ['Health 1 and part 1 of interleukin I', 'Health 1 and part 1 of interleukin'],
    ['Health 1 and part1 of interleukin 1', 'Health1 and part 1 of interleukin'],
    ['Health 1 and part1 of interleukin II', 'Health1 and part 1 of interleukin'],
  ] as const) {
    assert.ok(!titleOk(x, y) && !titleOk(y, x), `${x} / ${y}`);
  }
});

test('titles: a number still tells titles apart when it stands apart from its word', () => {
  // The same numbers on both sides, wherever each is printed, and a number
  // that differs is another title, whether or not it is set against a word.
  assert.ok(titleOk('Type 2 diabetes', 'Type II diabetes'));
  assert.ok(titleOk('Mechanisms of fatigue, Part 2', 'Mechanisms of fatigue, Part II'));
  assert.ok(!titleOk('Type 2 diabetes', 'Type 1 diabetes'));
  assert.ok(!titleOk('Type 2 diabetes', 'Type III diabetes'));
  assert.ok(!titleOk('Type 2 diabetes', 'Type diabetes'));
  // A number after a stopword, or with none before it, is its own number, and
  // either side may leave out the stopword between a word and its number.
  assert.ok(titleOk('A 2020 vision', 'The 2020 vision'));
  assert.ok(titleOk('Lessons from 2020', 'Lessons 2020'));
  assert.ok(titleOk('Lessons 2020', 'Lessons in 2020'));
  assert.ok(titleOk('Studies of 3 cohorts', 'Studies 3 cohorts'));
  assert.ok(!titleOk('Lessons from 2020', 'Lessons from 2021'));
  assert.ok(!titleOk('Lessons from 2020', 'Lessons 2021'));
  assert.ok(!titleOk('Lessons 2020', 'Lessons from 2021'));
  assert.ok(!titleOk('A 2020 vision', 'The 2021 vision'));
  // Two numbers read as one: not a title the entry may spell that way.
  assert.ok(!titleOk('Chapter 1 2 findings', 'Chapter 12 findings'));
  // A number that differs still caps the score at one half, which says the
  // words alone agree.
  const longer = 'Mechanisms of muscle fatigue in long term studies of rats, Part';
  assert.ok(matchTitle(`${longer} 2`, { title: `${longer} 3` }).score <= 0.5);
  assert.ok(matchTitle('Photocatalytic reduction of CO3 in water', { title: 'Photocatalytic reduction of CO 2 in water' }).score <= 0.5);
});

test('titles: a retraction label comes off a pretty-printed title with its line breaks and scripts left in', () => {
  // Pass 1 sets the label aside on both sides, then compares. The registry's
  // title must reach the comparison as it was printed, so that both of its
  // readings (with the indentation dropped, and on one line) are still there.
  const rsc = 'Retracted Article: Novel catalysts for N\n      <sub>2</sub>\n      O decomposition';
  assert.equal(withoutRetractionLabel(rsc), 'Novel catalysts for N\n      <sub>2</sub>\n      O decomposition');
  assert.equal(withoutRetractionLabel('<i>RETRACTED:</i> A\n  <sub>2</sub>\n  study'), '</i> A\n  <sub>2</sub>\n  study');
  assert.equal(withoutRetractionLabel('<b>WITHDRAWN</b>: Foo'), 'Foo');
  assert.equal(withoutRetractionLabel('<!-- x --> Retracted  Article :\tFoo'), 'Foo');
  const iop = 'RETRACTED: CO\n    <sub>2</sub>\n    laser polishing';
  const ieee = 'WITHDRAWN: C\n    <sub>4</sub>\n    F\n    <sub>7</sub>\n    N-Mixture';
  for (const [entry, printed] of [
    ['CO2 laser polishing', iop], ['CO 2 laser polishing', iop], ['CO <sub>2</sub> laser polishing', iop],
    ['CO$_2$ laser polishing', iop], ['RETRACTED: CO2 laser polishing', iop],
    ['C4F7N-Mixture', ieee], ['C 4 F 7 N-Mixture', ieee], ['C <sub>4</sub> F <sub>7</sub> N-Mixture', ieee],
    ['C$_4$F$_7$N-Mixture', ieee],
    ['Novel catalysts for N2O decomposition', rsc], ['Novel catalysts for N 2 O decomposition', rsc],
  ] as const) {
    assert.ok(sameWholeTitle(entry, printed), `${entry} / ${printed}`);
    assert.ok(sameWholeTitle(printed, entry), `${printed} / ${entry}`);
    // What Pass 1 does with the two.
    const authors = [{ family: 'Roe', given: 'Jane' }];
    assert.ok(matchWork({ title: withoutRetractionLabel(entry), authors }, record({ title: withoutRetractionLabel(printed), authors })).ok, `${entry} / ${printed}`);
  }
  for (const [entry, printed] of [
    ['CO3 laser polishing', iop], ['CO 3 laser polishing', iop], ['C4F8N-Mixture', ieee],
    ['Novel catalysts for N3O decomposition', rsc],
  ] as const) {
    assert.ok(!sameWholeTitle(entry, printed), `${entry} / ${printed}`);
    assert.ok(!sameWholeTitle(printed, entry), `${printed} / ${entry}`);
  }
});

test('titles: a labelled record whose markup or ampersand is typed twice over still matches the plain and the marked-up title', () => {
  // Crossref sends some titles with their markup typed as character references
  // (`&lt;i&gt;…`) or an ampersand typed twice (`&amp;amp;`). The title was
  // read twice over when the label was set aside (once there, once in the
  // comparison), so a plain or marked-up entry matched a labelled record that
  // holds it, and it still does.
  const record = (t: string): string => `RETRACTED: ${t}`;
  // What Pass 1 does with the titles: the label is set aside on both sides, then they are compared.
  const pass1 = (entry: string, printed: string): boolean =>
    matchTitle(withoutRetractionLabel(entry), { title: withoutRetractionLabel(printed) }).ok;
  const escaped = '&lt;i&gt;Escherichia coli&lt;/i&gt; growth in soil';
  for (const entry of ['Escherichia coli growth in soil', '<i>Escherichia coli</i> growth in soil']) {
    assert.ok(pass1(entry, record(escaped)), entry);
    assert.ok(sameWholeTitle(entry, record(escaped)), entry);
  }
  for (const entry of ['A & B in soil', 'A &amp; B in soil']) {
    assert.ok(pass1(entry, record('A &amp;amp; B in soil')), entry);
    assert.ok(sameWholeTitle(entry, record('A &amp;amp; B in soil')), entry);
  }
  // A title with a single layer of markup or entities keeps its markup for the comparison.
  assert.equal(withoutRetractionLabel(record('A &amp; B <sub>2</sub> in soil')), 'A &amp; B <sub>2</sub> in soil');
  assert.equal(withoutRetractionLabel(record('A &amp; B in soil')), 'A &amp; B in soil');
  // Another number still differs.
  assert.ok(!sameWholeTitle('Escherichia coli growth in soil 2', record(escaped)));
});

test('titles: cutting a label from a title is linear in its length, whatever stands where the label would be', () => {
  const ms = cpuMs(() => {
    for (const title of [
      `RETRACTED${' '.repeat(300_000)}no colon`, `${' '.repeat(300_000)}Foo`, `${'<!--a-->'.repeat(30_000)}x`,
      `${'<!--a--> '.repeat(30_000)}RETRACTED article`, `${'<i>'.repeat(30_000)}RETRACTED`, `<!--${' '.repeat(300_000)}`,
    ]) {
      assert.equal(withoutRetractionLabel(title), title);
    }
    // Labels that only the entity makes: the cut from the printed title fails after
    // reading everything before the label.
    for (const title of [
      `${'<!--a-->'.repeat(30_000)}RETRACTED&#58; x`, `${'<!--a--> '.repeat(30_000)}Retracted Article&#58; x`,
      `${' '.repeat(300_000)}RETRACTED&#58; x`, `RETRACTED${' '.repeat(300_000)}&#58; x`,
      `RETRACTED article${'<i>'.repeat(30_000)}&#58;x`,
    ]) {
      assert.ok(!RETRACTION_LABEL.test(stripMarkup(withoutRetractionLabel(title))), title.slice(0, 40));
    }
  });
  assert.ok(ms < 4000, `took ${ms} ms`);
});

test('titles: the label comes off a title behind millions of spaces or tags, as far as the cut could read before the tag grammar was shared', () => {
  // The tag alternative sits inside the starred group of the label's regex, and
  // a capture group there is saved and cleared on every iteration, which
  // overflows the regex stack at about 4.2 million spaces or 2.4 million tags.
  // Without the group the cut reads 8 million spaces and 3.3 million tags, so a
  // title of 5 million spaces or 2.7 million tags is cut, and not thrown at the
  // verdict (verdictForRecord has no catch).
  for (const [what, lead] of [['spaces', ' '.repeat(5_000_000)], ['tags', '<i>'.repeat(2_700_000)]] as const) {
    assert.equal(withoutRetractionLabel(`${lead}RETRACTED: A study of things`), 'A study of things', what);
    assert.equal(withoutRetractionLabel(`${lead}Retracted Article: A study of things`), 'A study of things', what);
  }
});

test('titles: a run of self-closing tags before a label only an entity makes is read once, not once per way to read each tag', () => {
  // A tag may end in a slash that its attributes could also hold ("<br />",
  // "<a b/>"). When the label cut fails after such a run, every way to read
  // each tag was retried, and the time doubled with each tag: 26 tags took
  // seconds, and about 40 would hang `verify` on a title a registry sent. A
  // small run first, so that a regression fails by the clock rather than by
  // never finishing.
  const tags = ['<br />', '<br/>', '<a b/>', '<br\t/>'];
  const hidden = (title: string): boolean => !RETRACTION_LABEL.test(stripMarkup(withoutRetractionLabel(title)));
  for (const tag of tags) {
    for (const title of [`${tag.repeat(26)}RETRACTED&#58; x`, `${tag.repeat(26)}Retracted Article&#58; x`, `RETRACTED${tag.repeat(26)}&#58; x`]) {
      const ms = cpuMs(() => assert.ok(hidden(title), title.slice(0, 40)));
      assert.ok(ms < 1000, `${title.slice(0, 40)}: 26 tags took ${ms} ms`);
    }
  }
  const ms = cpuMs(() => {
    for (const tag of ['<br />', '<a b/>']) {
      for (const title of [`${tag.repeat(10_000)}RETRACTED&#58; x`, `RETRACTED${tag.repeat(10_000)}&#58; x`]) {
        assert.ok(hidden(title), title.slice(0, 40));
        assert.ok(sameWholeTitle('x', title), title.slice(0, 40));
      }
    }
  });
  assert.ok(ms < 4000, `took ${ms} ms`);
});

test('titles: a retraction label the markup hides from the title as printed still comes off', () => {
  // "&#58;" is a colon only once entities are decoded, so the label cannot be
  // cut from the title as printed; the title is read without its tags, as it
  // was before the label was cut from the printed title.
  const printed = 'RETRACTED&#58; CO\n    <sub>2</sub>\n    laser polishing';
  assert.ok(sameWholeTitle('CO 2 laser polishing', printed));
  assert.ok(sameWholeTitle('CO <sub>2</sub> laser polishing', printed));
  assert.ok(!sameWholeTitle('CO3 laser polishing', printed));
  assert.ok(!RETRACTION_LABEL.test(stripMarkup(withoutRetractionLabel(printed))));
});

test('titles: any tag-shaped text is markup, so a label behind an unusual tag is still read', () => {
  // A tag's name may hold a colon anywhere: "_" may start a namespaced name
  // (<ns:_t>), and a malformed one (<x:1>) is still not text the title prints.
  // A "RETRACTED:" label behind either is still a retraction label.
  assert.equal(stripMarkup('<ns:_t>RETRACTED: Foo bar baz</ns:_t>'), ' RETRACTED: Foo bar baz ');
  assert.equal(stripMarkup('<x:1>RETRACTED: Foo bar baz'), ' RETRACTED: Foo bar baz');
  assert.equal(stripMarkup('Effect <R:2> of <a:>dose'), 'Effect   of  dose');
  assert.equal(withoutRetractionLabel('<x:1>RETRACTED: Foo bar baz'), 'Foo bar baz');
  assert.ok(sameWholeTitle('Foo bar baz', '<x:1>RETRACTED: Foo bar baz'));
  assert.deepEqual(recordRetraction({ registry: 'Crossref', title: '<x:1>RETRACTED: Foo bar baz', raw: {} }).map((s) => s.kind), ['retracted']);
  assert.ok(titleOk('Odds ratio estimates in cohort studies', 'Odds <R:2> ratio estimates in cohort studies'));
  // A name with an empty or digit-led part is no sub- or superscript: it parts words.
  assert.equal(stripMarkup('CO<a::sub>2</a::sub>'), 'CO 2 ');
});

test('titles: a subtitle may be missing on either side, but not replaced by another', () => {
  assert.ok(titleOk('The NumPy array', 'The NumPy Array: A Structure for Efficient Numerical Computation'));
  assert.ok(titleOk('EcoGene: a genome sequence database for Escherichia coli K-12', 'EcoGene'), 'a registry title without the subtitle');
  assert.ok(titleOk('Deep learning: A critical appraisal', 'Deep learning', 'A critical appraisal'), 'Crossref keeps the subtitle in its own field');
  assert.ok(titleOk('Deep learning', 'Deep learning', 'A critical appraisal'), 'the entry leaves out a subtitle kept in its own field');
  assert.ok(!titleOk('Deep learning: Methods and applications', 'Deep learning: A critical appraisal'));
  assert.ok(!titleOk('Deep learning: Methods and applications', 'Deep learning', 'A critical appraisal'),
    'another subtitle, against a subtitle kept in its own field');
  assert.ok(!titleOk('BERT', 'BERT', 'Pre-training of Deep Bidirectional Transformers'),
    'a one-word main title is too little, wherever the registry keeps the subtitle');
  assert.ok(!titleOk('BERT', 'BERT: Pre-training of Deep Bidirectional Transformers'), 'a one-word main title is too little');
});

test('titles: one changed content word or number makes a different work', () => {
  assert.ok(!titleOk('Deep residual learning for image segmentation', 'Deep residual learning for image recognition'));
  assert.ok(!titleOk('Insulin increases glucose uptake in muscle', 'Insulin decreases glucose uptake in muscle'));
  assert.ok(!titleOk('The effect of X on male mice', 'The effect of X on female mice'));
  assert.ok(!titleOk('Language models are few-shot learners', 'Language models are unsupervised multitask learners'));
  assert.ok(!titleOk('Mechanisms of fatigue: Part I', 'Mechanisms of fatigue: Part II'));
  assert.ok(!titleOk('Mechanisms of fatigue, Part 2', 'Mechanisms of fatigue, Part III'));
  assert.ok(titleOk('Mechanisms of fatigue, Part 2', 'Mechanisms of Fatigue, Part II'), 'a roman numeral is its number');
  assert.ok(!titleOk('GPT-4 technical report', 'GPT-3 technical report'));
  assert.ok(!titleOk('Comparison of the complete Escherichia coli K-13 genome', 'Comparison of the complete <i>Escherichia coli</i> K-12 genome'));
});

test('titles: a typo in a long word is tolerated, a different short word is not', () => {
  assert.ok(titleOk('Attnetion mechanisms in neural translation', 'Attention mechanisms in neural translation'));
  assert.ok(titleOk('Attenion mechanisms in neural translation', 'Attention mechanisms in neural translation'), 'a letter left out');
  assert.ok(!titleOk('Mouse models of disease', 'Moose models of disease'));
});

test('titles: British and US spellings are the same words, in either direction', () => {
  // Many of these differ by one letter in place of another, which the typo
  // allowance does not forgive, so each spelling has to be folded.
  const pairs: Array<[string, string]> = [
    ['Analysing behaviour in organisations', 'Analyzing behavior in organizations'],
    ['Organisational culture and performance', 'Organizational culture and performance'],
    ['Organisationally embedded routines', 'Organizationally embedded routines'],
    ['Recognisable patterns in speech', 'Recognizable patterns in speech'],
    ['Generalisability of clinical trials', 'Generalizability of clinical trials'],
    ['Customisable and analysable data', 'Customizable and analyzable data'],
    ['Host defence peptides in immunity', 'Host defense peptides in immunity'],
    ['Software licence compliance', 'Software license compliance'],
    ['Licencing of criminal offences', 'Licensing of criminal offenses'],
    ['Pretence in defenceless children', 'Pretense in defenseless children'],
    ['Motion artefacts in magnetic resonance imaging', 'Motion artifacts in magnetic resonance imaging'],
    ['Sceptical attitudes toward vaccination', 'Skeptical attitudes toward vaccination'],
    ['Scepticism and sceptics in science', 'Skepticism and skeptics in science'],
    ['Practising medicine in rural areas', 'Practicing medicine in rural areas'],
    ['Leucocyte migration in inflammation', 'Leukocyte migration in inflammation'],
    ['Freshwater molluscs of Europe', 'Freshwater mollusks of Europe'],
    ['An enquiry into human understanding', 'An inquiry into human understanding'],
    ['Despatch of emergency ambulances', 'Dispatch of emergency ambulances'],
    ['Grey matter volume in greyscale images', 'Gray matter volume in grayscale images'],
    ['Sulphur metabolism and disulphide bonds', 'Sulfur metabolism and disulfide bonds'],
    ['Dietary fibre in a school programme', 'Dietary fiber in a school program'],
    ['Ageing and haem oxygenase', 'Aging and heme oxygenase'],
    ['Conservation ploughing in clay soils', 'Conservation plowing in clay soils'],
  ];
  for (const [uk, us] of pairs) {
    assert.ok(titleOk(uk, us), `"${uk}" against "${us}"`);
    assert.ok(titleOk(us, uk), `"${us}" against "${uk}"`);
  }
});

test('titles: one letter in place of another makes another word, however long', () => {
  assert.ok(!titleOk('Protein conformation in lipid membranes', 'Protein confirmation in lipid membranes'));
  assert.ok(!titleOk('Afferent pathways of the spinal cord', 'Efferent pathways of the spinal cord'));
  assert.ok(!titleOk('Adsorption of water on silica', 'Absorption of water on silica'));
});

test('titles: the letters that names are read by are read in a title too, and another letter is another word', () => {
  assert.ok(titleOk('Tide tables of the Wadden Sea in Strasse and Boulevard', 'Tide tables of the Wadden Sea in Straße and Boulevard'));
  assert.ok(titleOk('Hoj tides and the Oresund', 'Høj tides and the Øresund'));
  assert.ok(titleOk('Høj tides and the Øresund', 'Hoj tides and the Oresund'));
  assert.ok(!titleOk('Hej tides and the Oresund', 'Høj tides and the Øresund'));
  assert.ok(!titleOk('Tide tables of the Wadden Sea in Strase and Boulevard', 'Tide tables of the Wadden Sea in Straße and Boulevard'));
});

test('titles: a stopword may be left out, but not swapped for another', () => {
  assert.ok(!titleOk('Learning to rank', 'Learning from rank'));
  assert.ok(!titleOk('Transition to democracy in Spain', 'Transition from democracy in Spain'));
  assert.ok(!titleOk('Cats and dogs', 'Cats or dogs'));
  assert.ok(titleOk('Pretraining deep bidirectional transformers', 'Pre-training of Deep Bidirectional Transformers'), 'one left out');
  assert.ok(titleOk('A theory of justice', 'The Theory of Justice'), 'an article for an article');
});

test('titles in scripts without spaces are compared character by character', () => {
  assert.ok(titleOk('起業者の情報行動からみた公共図書館のビジネス支援サービス',
    '起業者の情報行動からみた公共図書館のビジネス支援サービス : ある自治体のビジネス相談会の事例に基づく分析'));
  assert.ok(!titleOk('起業者の情報行動からみた大学図書館のビジネス支援サービス',
    '起業者の情報行動からみた公共図書館のビジネス支援サービス'));
});

const names = (...n: WorkName[]): WorkName[] => n;

function authorsOk(claimed: WorkName[], actual: WorkName[]): boolean {
  const c: ClaimedWork = { title: 'A study', authors: claimed };
  return matchWork(c, record({ title: 'A study', authors: actual })).ok;
}

test('authors: particles, structure, transliteration and suffixes do not change a surname', () => {
  assert.ok(authorsOk(names({ family: 'Walt', given: 'Stéfan', particle: 'van der' }), names({ family: 'van der Walt', given: 'Stefan' })));
  assert.ok(authorsOk(names({ family: 'van der Walt', given: 'S.' }), names({ text: 'Stéfan van der Walt' })));
  assert.ok(authorsOk(names({ family: 'Vaswani', given: 'Ashish' }), names({ text: 'Vaswani A' })));
  assert.ok(authorsOk(names({ family: 'Mueller', given: 'K.' }), names({ family: 'Müller', given: 'Klaus' })));
  assert.ok(authorsOk(names({ family: 'Smith', given: 'John', suffix: 'Jr.' }), names({ family: 'Smith Jr.', given: 'John' })));
  assert.ok(authorsOk(names({ family: 'García Márquez', given: 'Gabriel' }), names({ text: 'Gabriel García Márquez' })));
  assert.ok(authorsOk(names({ family: 'Márquez', given: 'G.' }), names({ family: 'García Márquez', given: 'Gabriel' })));
  assert.ok(authorsOk(names({ family: '滑川', given: '貴之' }), names({ family: '滑川', given: '貴之' })));
  assert.ok(!authorsOk(names({ family: '山田', given: '太郎' }), names({ family: '山本', given: '太郎' })));
  assert.ok(authorsOk(names({ family: 'Wang', given: 'Li' }), names({ family: 'Li', given: 'Wang' })), 'family and given swapped by the registry');
  assert.ok(!authorsOk(names({ family: 'Wang', given: 'Li' }), names({ family: 'Li', given: 'Wei' })));
});

test('authors: ß æ œ ø ł đ ð þ in a surname are the letters a bibliography spells it with, and a different name stays different', () => {
  const pairs: Array<[string, string]> = [
    ['Weiss', 'Weiß'], ['Gross', 'Groß'], ['Strauss', 'Strauß'], ['Meissner', 'Meißner'],
    ['Kjaer', 'Kjær'], ['Hoj', 'Høj'], ['Loken', 'Løken'],
    ['Golab', 'Gołąb'], ['Wolk', 'Wołk'], ['Dokic', 'Đokić'],
    ['Isik', 'Işık'], ['Kilic', 'Kılıç'], ['Yildiz', 'Yıldız'], ['Kılıç', 'KILIÇ'], ['Çıvgın', 'ÇIVGIN'],
    // The rest of the letters, and a capital where the other side has a small letter.
    ['Thordarson', 'Þórðarson'], ['Coeur', 'Cœur'], ['Duric', 'Ðurić'], ['Oye', 'Øye'], ['Ostergaard', 'ØSTERGAARD'],
    ['Aero', 'Ærø'], ['Gross', 'GROẞ'],
    // A capital that becomes two letters is still one name when the whole surname is in capitals.
    ['Kjaer', 'KJÆR'], ['Coeur', 'CŒUR'], ['Thordarson', 'ÞÓRÐARSON'],
    // A transliteration that was already read still is: Hoej is Høj as Mueller is Müller.
    ['Hoej', 'Høj'], ['Kjar', 'Kjær'], ['Aeroe', 'Ærø'],
  ];
  for (const [typed, registry] of pairs) {
    assert.ok(authorsOk(names({ family: typed, given: 'D.' }), names({ family: registry, given: 'Dietrich' })), `${typed} typed, ${registry} registered`);
    assert.ok(authorsOk(names({ family: registry, given: 'D.' }), names({ family: typed, given: 'Dietrich' })), `${registry} typed, ${typed} registered`);
    // A registry that prints a display name is read the same.
    assert.ok(authorsOk(names({ family: typed, given: 'Dietrich' }), names({ text: `Dietrich ${registry}` })), `${typed} typed, "Dietrich ${registry}" registered`);
  }
  // Another letter is another name, with the letters read: ß is ss, not s.
  for (const [typed, registry] of [['Weiss', 'Weise'], ['Groß', 'Gros'], ['Høj', 'Hej'], ['Łoś', 'Lis'], ['Gross', 'Grob'], ['Kjær', 'Kjer'], ['Đokić', 'Bokić']] as const) {
    assert.ok(!authorsOk(names({ family: typed, given: 'D.' }), names({ family: registry, given: 'Dietrich' })), `${typed} is not ${registry}`);
    assert.ok(!authorsOk(names({ family: registry, given: 'D.' }), names({ family: typed, given: 'Dietrich' })), `${registry} is not ${typed}`);
  }
  // PubMed prints the surname in capitals before the initials: "KJÆR A" is the family Kjaer, not the family A.
  assert.ok(authorsOk(names({ family: 'Kjaer', given: 'Anna' }), names({ text: 'KJÆR A' })));
  assert.ok(authorsOk(names({ family: 'Kjær', given: 'Anna' }), names({ text: 'KJÆR A' })));
  assert.ok(authorsOk(names({ family: 'Kjaer', given: 'Anna' }), names({ text: 'ANNA KJÆR' })));
  assert.ok(!authorsOk(names({ family: 'A', given: 'Anna' }), names({ text: 'KJÆR A' })), 'the initial is not a surname');
  assert.ok(!authorsOk(names({ family: 'Kjer', given: 'Anna' }), names({ text: 'KJÆR A' })));
  // A co-author who is not listed is still not an author, whatever letters the names hold.
  assert.ok(!authorsOk(
    names({ family: 'Gross', given: 'D.' }, { family: 'Hej', given: 'L.' }),
    names({ family: 'Groß', given: 'Dietrich' }, { family: 'Høj', given: 'Lars' }),
  ));
  assert.ok(authorsOk(
    names({ family: 'Gross', given: 'D.' }, { family: 'Hoj', given: 'L.' }),
    names({ family: 'Groß', given: 'Dietrich' }, { family: 'Høj', given: 'Lars' }),
  ));
});

test('authors: corporate names match by their telling words, not by "Collaboration"', () => {
  assert.ok(authorsOk(names({ family: 'The ENCODE Project Consortium' }), names({ literal: 'ENCODE Project Consortium' })));
  assert.ok(authorsOk(names({ literal: 'World Health Organization' }), names({ literal: 'World Health Organization (WHO)' })));
  assert.ok(!authorsOk(names({ literal: 'CMS Collaboration' }), names({ literal: 'ATLAS Collaboration' })));
  assert.ok(authorsOk(names({ literal: 'ATLAS Collaboration' }), names({ family: 'Aad', given: 'G.' }, { literal: 'ATLAS Collaboration' })),
    'a consortium listed after the people');
});

test('authors: an organisation is never a person, but one name read both ways is the same name', () => {
  // A made-up group whose name holds a listed author's surname is not that author.
  assert.ok(!authorsOk(names({ literal: 'Adams Research Group' }), names({ family: 'Aad', given: 'G.' }, { family: 'Adams', given: 'D. L.' })));
  assert.ok(!authorsOk(names({ family: 'Aad', given: 'G.' }, { literal: 'Adams Research Group' }), names({ family: 'Aad', given: 'G.' }, { family: 'Adams', given: 'D. L.' })));
  // {UNESCO} in BibTeX reads as a surname; the registry lists the organisation.
  assert.ok(authorsOk(names({ family: 'UNESCO' }), names({ literal: 'UNESCO' })));
  // A collaboration written without braces reads as given "ATLAS", family "Collaboration".
  assert.ok(authorsOk(names({ family: 'Collaboration', given: 'ATLAS' }), names({ family: 'Aad', given: 'G.' }, { literal: 'ATLAS Collaboration' })));
});

test('authors: a body\'s name split into given and family names is still that body', () => {
  // BibTeX reads an unbraced "World Bank" as given World, family Bank, and a
  // registry can deposit a body the same way. Read whole, it is the same name.
  const split = (given: string, family: string, particle?: string): WorkName => (particle ? { given, family, particle } : { given, family });
  const cases: Array<[WorkName, string]> = [
    [split('World', 'Bank'), 'World Bank'],
    [split('European', 'Commission'), 'European Commission'],
    [split('World Health', 'Organization'), 'World Health Organization'],
    [split('Bank', 'England', 'of'), 'Bank of England'],
  ];
  for (const [person, body] of cases) {
    assert.ok(authorsOk([person], names({ literal: body })), `unbraced ${body} against the registry's ${body}`);
    assert.ok(authorsOk(names({ literal: body }), [person]), `${body} against a registry's split name`);
    assert.ok(authorsOk(names({ family: body }), [person]), `{${body}} against a registry's split name`);
  }
  // A person whose surname is one word of a body's name is still not the body.
  assert.ok(!authorsOk(names({ literal: 'Adams Research Group' }), names({ family: 'Adams', given: 'David' })));
  assert.ok(!authorsOk(names({ literal: 'Adams Group' }), names({ family: 'Adams', given: 'D. L.' })));
  assert.ok(!authorsOk([split('World', 'Bank')], names({ literal: 'Bank of England' })));
});

test('authors: "World Bank" without braces in a .bib, as Pass 1 reads it, is the registry\'s World Bank', async () => {
  const bib = await parseBibForPass1(
    '@techreport{wb, title = {A study}, author = {World Bank}, year = {2020}}\n' +
    '@techreport{wbb, title = {A study}, author = {{World Bank}}, year = {2020}}\n');
  const unbraced = claimedWork(bib.entries.get('wb')!);
  assert.deepEqual(unbraced.authors.map((n) => [n.given, n.family]), [['World', 'Bank']], 'BibTeX reads it as a person');
  const literal = matchWork(unbraced, record({ title: 'A study', authors: [{ literal: 'World Bank' }], years: [2020] }));
  assert.ok(literal.ok, literal.problems.join('; '));
  const split = matchWork(claimedWork(bib.entries.get('wbb')!), record({ title: 'A study', authors: [{ given: 'World', family: 'Bank' }], years: [2020] }));
  assert.ok(split.ok, split.problems.join('; '));
});

test('authors: a consortium a record lists only by its people is the author when the title names it', () => {
  const people = names({ family: 'Aad', given: 'G.' }, { family: 'Abajyan', given: 'T.' });
  const title = 'Observation of a new particle with the ATLAS detector at the LHC';
  const work = (author: WorkName[]): ReturnType<typeof matchWork> =>
    matchWork({ title, authors: author }, record({ title, authors: people }));
  const atlas = work(names({ literal: 'ATLAS Collaboration' }));
  assert.ok(atlas.ok, atlas.problems.join('; '));
  assert.match(atlas.notes.join(' '), /lists no organisation/);
  assert.ok(!work(names({ literal: 'CMS Collaboration' })).ok, 'a consortium the title does not name');
  assert.ok(!work(names({ literal: 'ATLAS Collaboration' }, { family: 'Hinton', given: 'G.' })).ok, 'an invented co-author still fails');
  // An acronym of title words names the consortium too.
  const gbdTitle = 'Global burden of 369 diseases and injuries, 1990–2019: an analysis for the Global Burden of Disease Study 2019';
  const gbd = matchWork({ title: gbdTitle, authors: names({ literal: 'GBD 2019 Diseases and Injuries Collaborators' }) },
    record({ title: gbdTitle, authors: names({ family: 'Vos', given: 'T.' }) }));
  assert.ok(gbd.ok, gbd.problems.join('; '));
  // A record that lists organisations is compared with them.
  assert.ok(!matchWork({ title, authors: names({ literal: 'ATLAS Collaboration' }) },
    record({ title, authors: [...people, { literal: 'CMS Collaboration' }] })).ok);
});

/** `n` people, as a consortium's paper lists them. */
const crowd = (n: number): WorkName[] => Array.from({ length: n }, (_, i) => ({ family: `Person${i + 1}`, given: 'A.' }));

/** Prepositions formed from a participle, which Title Case may leave in lower case. */
const PARTICIPIAL_PREPOSITIONS = [
  'regarding', 'concerning', 'including', 'excluding', 'following', 'considering', 'notwithstanding', 'pending', 'barring', 'save',
];

/** The organisation `org` cited as the author of `title`, against a record of the people `by`. */
const citedAs = (title: string, org: string, by: WorkName[]): ReturnType<typeof matchWork> =>
  matchWork({ title, authors: names({ literal: org }) }, record({ title, authors: by }));
const DAYA_BAY_TITLE = 'Observation of Electron-Antineutrino Disappearance at Daya Bay';
const ATLAS_TITLE = 'Observation of a new particle in the search for the Standard Model Higgs boson with the ATLAS detector at the LHC';

test('authors: a consortium the title prints whole as a name, in ordinary capitals or in full, is the author of a people-only record', () => {
  // Daya Bay and the Global Burden of Disease Study 2013 are printed as names
  // are, neither in capitals nor as an acronym. A Title Case title capitalises
  // every word, so the name must stand apart: a stopword, a mark or a
  // lower-case word on either side, not a capitalised word that makes it part
  // of a longer name, unless that name is the experiment's or study's own.
  // There its capitals are no evidence, so the record must list a consortium's
  // people (Daya Bay's paper lists 271).
  const people = names({ family: 'An', given: 'F. P.' }, { family: 'Bai', given: 'J. Z.' });
  const consortium = [...people, ...crowd(269)];
  const gbd = 'Global, regional, and national incidence, prevalence, and years lived with disability for 301 acute and chronic diseases ' +
    'and injuries in 188 countries, 1990–2013: a systematic analysis for the Global Burden of Disease Study 2013';
  const accepted: Array<[string, string, WorkName[]]> = [
    [DAYA_BAY_TITLE, 'Daya Bay Collaboration', consortium],
    [DAYA_BAY_TITLE, 'The Daya Bay Collaboration', consortium],
    // Sentence case: two words of the name with capitals of their own.
    [gbd, 'Global Burden of Disease Study 2013 Collaborators', people],
    ['Measurement of the reactor antineutrino flux with the Daya Bay Reactor Neutrino Experiment', 'Daya Bay Collaboration', people],
    ['Cosmic-ray anisotropy observed at the Pierre Auger Observatory', 'Pierre Auger Collaboration', people],
    ['Randomised trial of cholesterol lowering in 4444 patients with coronary heart disease: the Scandinavian Simvastatin Survival Study (4S)',
      'Scandinavian Simvastatin Survival Study Group', people],
  ];
  for (const [title, org, by] of accepted) {
    const m = citedAs(title, org, by);
    assert.ok(m.ok, `${org}: ${m.problems.join('; ')}`);
    assert.match(m.notes.join(' '), /lists no organisation/, org);
  }
  const unprinted = /the work's title has the words of .+ but does not print them as a name/;
  const refused: Array<[string, string, RegExp]> = [
    [DAYA_BAY_TITLE, 'RENO Collaboration', /the work's title does not name RENO Collaboration/],
    [DAYA_BAY_TITLE, 'Disappearance Collaboration', unprinted], // the tail of "Electron-Antineutrino Disappearance"
    [DAYA_BAY_TITLE, 'Observation Collaboration', unprinted], // capitalised only for coming first
    [gbd, 'Global Collaboration', unprinted],
    [ATLAS_TITLE, 'Standard Model Consortium', unprinted], // the head of "Standard Model Higgs"
    [ATLAS_TITLE, 'Higgs Collaboration', unprinted],
    [ATLAS_TITLE, 'Higgs Boson Search Group', /Higgs Boson Search Group does not call itself a collaboration, consortium or study group/],
    ['OBSERVATION OF ELECTRON-ANTINEUTRINO DISAPPEARANCE AT DAYA BAY', 'Daya Bay Collaboration', unprinted],
    // "Teaem" folds into "team", a word for a kind of body, but it is a word
    // of this name, and the title does not print it.
    [DAYA_BAY_TITLE, 'Daya Bay Teaem Collaboration', /the work's title does not name Daya Bay Teaem Collaboration/],
  ];
  for (const [title, org, why] of refused) {
    const m = citedAs(title, org, people);
    assert.ok(!m.ok, org);
    assert.match(m.problems.join(' '), why, org);
  }
});

test('authors: the verifier rules page lists exactly the small words that do not vote on a title\'s case, and none of them votes', () => {
  const readme = readFileSync(new URL('../docs/guide/verifier-rules.md', import.meta.url), 'utf8');
  const listed = /These small words count neither way, since Title Case may leave them in lower case too: ([^.]+)\./.exec(readme)?.[1];
  assert.ok(listed, 'the verifier rules page must list the small words that count neither way');
  const words = listed.split(/,\s+|\s+and\s+(?=\S+$)/);
  assert.deepEqual([...words].sort(), [...WORDS_THAT_DO_NOT_VOTE].sort(), 'the verifier rules page must list exactly the words the code leaves out of the vote');
  // A word that voted lower case would make the title sentence case, where
  // the name's own two capitals pass it; one that does not vote leaves the
  // title in Title Case, where they do not.
  const two = names({ family: 'Smith', given: 'A.' }, { family: 'Jones', given: 'B.' });
  for (const word of words) {
    const m = citedAs(`Questions ${word} Image Recognition`, 'Image Recognition Consortium', two);
    assert.ok(!m.ok, `"${word}" must not vote`);
    assert.match(m.problems.join(' '), /capitalises too many of its words/, word);
  }
  assert.ok(citedAs('Questions because Image Recognition', 'Image Recognition Consortium', two).ok, 'a word not listed votes');
});

test('authors: capitals alone do not make a title\'s words the name of a people-only record\'s author', () => {
  // A title prints any number of capitalised words: every word of a Title
  // Case title, and proper names and adjectives in any title. Each group below
  // was taken as the author of a two-person record because the title printed
  // its words with capitals ("Image Recognition", "Go", "Sun"), or its name
  // words such as "Network" were never looked for.
  const two = names({ family: 'Smith', given: 'A.' }, { family: 'Jones', given: 'B.' });
  const alphaGoTitleCase = 'Mastering the Game of Go with Deep Neural Networks and Tree Search';
  const nmt = 'Neural Machine Translation by Jointly Learning to Align and Translate';
  const refused: Array<[string, string, WorkName[], RegExp]> = [
    // Title Case: capitals are no evidence, and a few people are no consortium.
    ['Deep Residual Learning for Image Recognition', 'Image Recognition Consortium', two, /capitalises too many of its words.*2 people/],
    [alphaGoTitleCase, 'Tree Search Collaboration', two, /capitalises too many of its words/],
    [nmt, 'Neural Machine Translation Consortium', two, /capitalises too many of its words/],
    ['Deep Learning', 'Deep Learning Consortium', two, /capitalises too many of its words/],
    // One word is any title word, however many people the record lists.
    ['Mastering the game of Go with deep neural networks and tree search', 'Go Collaboration', two, /one word/],
    ['Neutrinos from the primary proton-proton fusion process in the Sun', 'Sun Collaboration', two, /one word/],
    ['Genetic risk factors in European populations', 'European Consortium', two, /one word/],
    [nmt, 'Align Collaboration', two, /one word/],
    ['Neutrinos from the primary proton-proton fusion process in the Sun', 'Sun Collaboration', crowd(300), /one word/],
    ['Constraints on inflation from Planck', 'Planck Collaboration', crowd(300), /one word/],
    // Only the collective words may be left out of the printed name: "Network",
    // "Study", "University" and the like must be printed too.
    ['A Bayesian approach to model selection', 'Bayesian Network Consortium', two, /title does not name Bayesian Network Consortium/],
    ['A Bayesian approach to model selection', 'Bayesian Network Consortium', crowd(300), /title does not name Bayesian Network Consortium/],
    ['Deep Learning', 'Deep Learning Study Group', crowd(300), /title does not name Deep Learning Study Group/],
    // Sentence case: one word of the name has a capital only for opening the title.
    ['Daya Bay results on reactor antineutrino oscillation', 'Daya Bay Collaboration', two, /only one word of Daya Bay Collaboration a capital of its own/],
    // A Title Case title over a few people, though the name is a real one.
    [DAYA_BAY_TITLE, 'Daya Bay Collaboration', two, /capitalises too many of its words/],
    // The tail of a longer name, "the Global Burden of Disease Study".
    ['A systematic analysis for the Global Burden of Disease Study 2013', 'Disease Study Collaborators', crowd(300), /does not print them as a name/],
    // Title Case leaves prepositions and conjunctions in lower case, and some
    // styles every preposition, whatever its length: "about", "over",
    // "through", "without" and "under" do not make a title sentence case.
    ['Talking about Large Language Models', 'Large Language Models Consortium', names({ family: 'Shanahan', given: 'Murray' }),
      /capitalises too many of its words.*1 person is too few/],
    ['Attention over Image Recognition', 'Image Recognition Consortium', two, /capitalises too many of its words/],
    ['Learning through Image Recognition', 'Image Recognition Consortium', two, /capitalises too many of its words/],
    ['Reasoning about Knowledge Graphs', 'Knowledge Graphs Consortium', two, /capitalises too many of its words/],
    ['Learning without Forgetting under Domain Shift', 'Domain Shift Collaboration', two, /capitalises too many of its words/],
    ['Humans versus Speech Recognition', 'Speech Recognition Consortium', two, /capitalises too many of its words/],
    ['Humans vs Speech Recognition', 'Speech Recognition Consortium', two, /capitalises too many of its words/],
    // A preposition formed from a participle is a preposition too, and Title
    // Case leaves it in lower case as it does "about" or "through".
    ['Questions regarding Image Recognition', 'Image Recognition Consortium', two, /capitalises too many of its words/],
    ['Notes concerning Knowledge Graphs', 'Knowledge Graphs Consortium', two, /capitalises too many of its words/],
    ['Learning following Domain Shift', 'Domain Shift Collaboration', two, /capitalises too many of its words/],
    ['Benchmarks including Image Recognition', 'Image Recognition Consortium', two, /capitalises too many of its words/],
    ...PARTICIPIAL_PREPOSITIONS.map((word): [string, string, WorkName[], RegExp] =>
      [`Questions ${word} Image Recognition`, 'Image Recognition Consortium', two, /capitalises too many of its words/]),
    // "Group" says a body is a collective only after "Study" or
    // "Collaborative": a research group is a group.
    ['Reduction in the incidence of type 2 diabetes in the Diabetes Prevention Program', 'Diabetes Prevention Program Research Group', crowd(300),
      /Diabetes Prevention Program Research Group does not call itself a collaboration, consortium or study group/],
  ];
  for (const [title, org, by, why] of refused) {
    const m = citedAs(title, org, by);
    assert.ok(!m.ok, `${org} on "${title}" (${by.length} people)`);
    assert.match(m.problems.join(' '), why, org);
  }
  // A consortium-sized list over a Title Case title, or two capitals of the
  // name's own in a sentence-case title, is evidence the made-up cases lack.
  const accepted: Array<[string, string, WorkName[]]> = [
    [DAYA_BAY_TITLE, 'Daya Bay Collaboration', crowd(50)],
    ['Neutrino oscillations at Daya Bay', 'Daya Bay Collaboration', two],
    // A sentence-case title is read as one by its other words, whatever its prepositions.
    ['Reactor antineutrino oscillations measured over three years at Daya Bay', 'Daya Bay Collaboration', two],
    ['MRC/BHF Heart Protection Study of cholesterol lowering with simvastatin in 20 536 high-risk individuals: a randomised placebocontrolled trial',
      'Heart Protection Study Collaborative Group', two],
  ];
  for (const [title, org, by] of accepted) {
    const m = citedAs(title, org, by);
    assert.ok(m.ok, `${org}: ${m.problems.join('; ')}`);
  }
  // 49 people are not a consortium's list.
  assert.ok(!citedAs(DAYA_BAY_TITLE, 'Daya Bay Collaboration', crowd(49)).ok);
  // With a consortium's people, the made-up groups of the ATLAS title still fail.
  for (const made of ['Higgs Boson Search Group', 'Standard Model Consortium', 'Higgs Collaboration', 'Particle Search Collaboration']) {
    assert.ok(!citedAs(ATLAS_TITLE, made, crowd(2932)).ok, made);
  }
});

test('authors: a made-up group among the co-authors of a people-only record is told to cite the people, a made-up person is not', () => {
  // The group's reason says what the record lists instead; a person who is not
  // an author keeps the plain one.
  const title = 'Deep Residual Learning for Image Recognition';
  const m = matchWork(
    { title, authors: names({ family: 'He', given: 'K.' }, { literal: 'Image Recognition Consortium' }, { family: 'Hinton', given: 'G.' }) },
    record({ title, authors: names({ family: 'He', given: 'Kaiming' }, { family: 'Zhang', given: 'Xiangyu' }) }));
  assert.ok(!m.ok);
  assert.equal(m.problems.length, 2, m.problems.join('; '));
  const group = m.problems.find((p) => p.startsWith('Image Recognition Consortium')) ?? '';
  assert.match(group, /^Image Recognition Consortium is not an author Crossref lists: it lists 2 people \(first He\) and no group, and /);
  assert.match(group, /the entry can cite the people Crossref lists instead$/);
  assert.equal(m.problems.find((p) => p.startsWith('Hinton')), 'Hinton is not an author of this work in Crossref');
});

test('authors: a collaborative group the title names is the author of a record that lists its writing committee', () => {
  // Real bylines of two Lancet trials, against a registry that lists only the
  // people of the writing committee. "Collaborative" and "Trialists'" say what
  // kind of body it is, as "Collaboration" does; they are not words the title
  // must hold.
  const committee = names({ family: 'Collins', given: 'R.' }, { family: 'Peto', given: 'R.' });
  const cases: Array<[string, string]> = [
    ['Randomised trial of intravenous streptokinase, oral aspirin, both, or neither among 17,187 cases of suspected acute myocardial infarction: ISIS-2',
      'ISIS-2 Collaborative Group'],
    ['MRC/BHF Heart Protection Study of cholesterol lowering with simvastatin in 20 536 high-risk individuals: a randomised placebocontrolled trial',
      'Heart Protection Study Collaborative Group'],
  ];
  for (const [title, group] of cases) {
    const m = matchWork({ title, authors: names({ literal: group }) }, record({ title, authors: committee }));
    assert.ok(m.ok, `${group}: ${m.problems.join('; ')}`);
    assert.match(m.notes.join(' '), /lists no organisation/, group);
  }
  // The group's own words must still be the title's.
  const ebctcg = matchWork({ title: cases[0]![0], authors: names({ literal: "Early Breast Cancer Trialists' Collaborative Group" }) },
    record({ title: cases[0]![0], authors: committee }));
  assert.ok(!ebctcg.ok);
  assert.match(ebctcg.problems.join(' '), /title does not name Early Breast Cancer Trialists' Collaborative Group/);
  // An organisation record is still compared by its telling words.
  assert.ok(authorsOk(names({ literal: "Early Breast Cancer Trialists' Collaborative Group" }),
    names({ family: "Early Breast Cancer Trialists' Collaborative Group (EBCTCG)" })));
  assert.ok(!authorsOk(names({ literal: "Antithrombotic Trialists' Collaboration" }), names({ literal: "Cholesterol Treatment Trialists' Collaboration" })));
});

test('authors: title words alone do not make an organisation the author of a work listed by its people', () => {
  // Any group can be named from a title's ordinary words. The consortium must
  // call itself one, and the title must print its name in capitals, spell out
  // its acronym of three letters or more, or print its name whole as a name.
  const deep = record({ title: 'Deep learning', authors: names({ family: 'LeCun', given: 'Yann' }, { family: 'Bengio', given: 'Yoshua' }, { family: 'Hinton', given: 'Geoffrey' }) });
  for (const made of ['Deep Learning Group', 'Deep Learning Consortium', 'Learning Team', 'DL Collaboration']) {
    assert.ok(!matchWork({ title: 'Deep learning', authors: names({ literal: made }) }, deep).ok, made);
  }
  const title = 'Observation of a new particle in the search for the Standard Model Higgs boson with the ATLAS detector at the LHC';
  const atlas = record({ title, authors: names({ family: 'Aad', given: 'G.' }, { family: 'Abajyan', given: 'T.' }) });
  for (const made of ['Higgs Boson Search Group', 'Standard Model Consortium', 'LHC Detector Team', 'Particle Search Collaboration']) {
    assert.ok(!matchWork({ title, authors: names({ literal: made }) }, atlas).ok, made);
  }
  // A title set in capitals throughout prints no name in capitals of its own.
  const caps = 'OBSERVATION OF A NEW PARTICLE WITH THE ATLAS DETECTOR';
  assert.ok(!matchWork({ title: caps, authors: names({ literal: 'Particle Detector Collaboration' }) }, record({ title: caps, authors: atlas.authors })).ok);
  // The consortia that do write such papers still pass.
  for (const real of ['ATLAS Collaboration', 'The ATLAS Collaboration']) {
    const m = matchWork({ title, authors: names({ literal: real }) }, atlas);
    assert.ok(m.ok, `${real}: ${m.problems.join('; ')}`);
  }
});

test('authors: a truncated list ("and others") is fine; an invented co-author is not', () => {
  const work = names({ family: 'Vaswani', given: 'A.' }, { family: 'Shazeer', given: 'N.' }, { family: 'Parmar', given: 'N.' });
  assert.ok(authorsOk(names({ family: 'Vaswani', given: 'Ashish' }, { family: 'others' }), work));
  assert.ok(authorsOk(names({ family: 'Vaswani', given: 'Ashish' }, { family: 'Parmar', given: 'Niki' }), work));
  assert.ok(!authorsOk(names({ family: 'Vaswani', given: 'Ashish' }, { family: 'Hinton', given: 'Geoffrey' }), work));
  assert.ok(!authorsOk(names({ family: 'Shazeer', given: 'Noam' }, { family: 'Vaswani', given: 'Ashish' }), work), 'the first author must be first');
});

test('authors: a record that lists no authors gives nothing to compare, and says so', () => {
  const m = matchWork({ title: 'A study', authors: names({ family: 'Doe', given: 'J.' }) }, record({ title: 'A study' }));
  assert.ok(m.ok);
  assert.match(m.notes.join(' '), /lists no authors/);
  assert.equal(m.authorScore, null, 'nothing was compared, so there is no score to print');
});

test('authors: the score is a number only when an author was compared', () => {
  const work = names({ family: 'Vaswani', given: 'A.' }, { family: 'Shazeer', given: 'N.' });
  const claimed = (...n: WorkName[]): ClaimedWork => ({ title: 'A study', authors: n });
  const rec = record({ title: 'A study', authors: work });
  assert.equal(matchWork(claimed(...names({ family: 'Vaswani', given: 'Ashish' }, { family: 'Shazeer', given: 'Noam' })), rec).authorScore, 1);
  assert.equal(matchWork(claimed(...names({ family: 'Vaswani', given: 'Ashish' }, { family: 'Hinton', given: 'Geoffrey' })), rec).authorScore, 0.5);
  // An entry that names nobody but "others" is compared with nobody, and says so.
  const nobody = matchWork(claimed(...names({ family: 'others' })), rec);
  assert.equal(nobody.authorScore, null);
  assert.ok(nobody.ok);
  assert.match(nobody.notes.join('; '), /the entry names no author to compare/);
});

test('authors: a record that has no authors of its own can be given another registry\'s people, and the reasons name that registry', () => {
  const title = 'A note on community moderation';
  const lists = record({ title, authors: names({ family: 'Doe', given: 'Jane' }, { family: 'Roe', given: 'Richard' }), authorsFrom: { registry: 'OpenAlex', answer: 'listed' } });
  const right = matchWork({ title, authors: names({ family: 'Doe', given: 'J.' }, { family: 'Roe', given: 'R.' }) }, lists);
  assert.ok(right.ok, right.problems.join('; '));
  assert.equal(right.authorScore, 1);
  assert.match(right.notes.join(' '), /Crossref lists no authors, so OpenAlex's were compared/);
  const wrong = matchWork({ title, authors: names({ family: 'Smith', given: 'John' }, { family: 'Roe', given: 'R.' }) }, lists);
  assert.ok(!wrong.ok);
  assert.match(wrong.problems.join('; '), /first author Smith is not the first author OpenAlex lists \(Doe\)/);
  assert.doesNotMatch(wrong.problems.join('; '), /Crossref lists/);
});

// A record that lists only groups: arXiv gives "The ATLAS Collaboration" for the
// ATLAS paper, and Crossref gives "CMS Collaboration" and "LHCb Collaboration"
// for theirs. No person is listed, so a person the entry names first cannot be
// compared with one, and an entry that ends in "others", or that names the
// collaboration in a field of its own, is the way such a paper is cited.
const XSECTION_TITLE = 'Measurement of the inelastic proton-proton cross-section with the ATLAS detector';
const ATLAS_ARXIV = record({ registry: 'arXiv', title: XSECTION_TITLE, authors: names({ text: ' The ATLAS Collaboration' }) });

/** The problems `matchWork` finds with `claimed` against `rec`, which it must find. */
function refusedBy(claimed: ClaimedWork, rec: WorkRecord): string {
  const m = matchWork(claimed, rec);
  assert.ok(!m.ok, `${JSON.stringify(claimed.authors)} ${claimed.collaboration ?? ''}`);
  return m.problems.join('; ');
}

test('authors: a record that lists only groups does not refuse a first author who ends in "others" or whose collaboration it lists', () => {
  const title = XSECTION_TITLE;
  const arxiv = ATLAS_ARXIV;
  const aad = names({ family: 'Aad', given: 'Georges' });
  const others = names({ family: 'Aad', given: 'Georges' }, { family: 'others' });

  const withOthers = matchWork({ title, authors: others }, arxiv);
  assert.ok(withOthers.ok, withOthers.problems.join('; '));
  assert.match(withOthers.notes.join(' '), /arXiv lists only groups \(The ATLAS Collaboration\), so first author Aad was not compared/);
  assert.equal(withOthers.authorScore, null, 'no author was compared with anyone');

  const withField = matchWork({ title, authors: aad, collaboration: 'ATLAS' }, arxiv);
  assert.ok(withField.ok, withField.problems.join('; '));
  assert.equal(withField.authorScore, 1, 'the collaboration the entry names is an author the record lists');
  for (const c of ['ATLAS', 'ATLAS Collaboration', 'The ATLAS Collaboration', 'the ATLAS collaboration']) {
    assert.ok(matchWork({ title, authors: aad, collaboration: c }, arxiv).ok, c);
  }
  // "et al." as citation-js reads it: a particle "et" and a family "al.".
  assert.ok(matchWork({ title, authors: names({ family: 'Aad', given: 'Georges' }, { family: 'al.', particle: 'et' }) }, arxiv).ok);
  assert.ok(matchWork({ title, authors: names({ family: 'Aad', given: 'Georges' }, { text: 'et al.' }) }, arxiv).ok);

  // The people the entry names after the first are still checked: the record lists none of them.
  const more = matchWork({ title, authors: names({ family: 'Aad', given: 'Georges' }, { family: 'Smith', given: 'John' }, { family: 'others' }) }, arxiv);
  assert.ok(!more.ok);
  assert.match(more.problems.join('; '), /Smith is not an author of this work in arXiv/);
  // A group as the first author is compared as it always was, and the collaboration field adds nothing to the count.
  const group = matchWork({ title, authors: [{ literal: 'ATLAS Collaboration' }, ...names({ family: 'Smith', given: 'John' })], collaboration: 'ATLAS' }, arxiv);
  assert.equal(group.authorScore, 0.5, 'the group matched and the person did not');
});

test('authors: a person is still refused against a record of groups unless the entry says it is a truncated list or names the collaboration', () => {
  const title = XSECTION_TITLE;
  const smith = names({ family: 'Smith', given: 'John' });
  assert.match(refusedBy({ title, authors: smith }, ATLAS_ARXIV), /first author Smith is not the first author arXiv lists \(The ATLAS Collaboration\)/);
  // A collaboration field that names another group is no evidence for it.
  refusedBy({ title, authors: smith, collaboration: 'CMS' }, ATLAS_ARXIV);
  refusedBy({ title, authors: smith, collaboration: 'LHCb Collaboration' }, ATLAS_ARXIV);
  // A field that holds only the word every such name ends in names no group.
  refusedBy({ title, authors: smith, collaboration: 'Collaboration' }, ATLAS_ARXIV);
  refusedBy({ title, authors: smith, collaboration: '  ' }, ATLAS_ARXIV);
  // Nor does "others" make a person the author of a work whose record lists people who are not them.
  const people = record({ registry: 'Crossref', title, authors: names({ family: 'Aad', given: 'G.' }, { family: 'Abbott', given: 'B.' }) });
  const m = matchWork({ title, authors: names({ family: 'Smith', given: 'John' }, { family: 'others' }), collaboration: 'ATLAS' }, people);
  assert.ok(!m.ok, 'a record that lists people is compared with them');
  // A record that lists the group, then people, compares the person as before.
  const mixed = record({ title, authors: [{ literal: 'The ATLAS Collaboration' }, ...people.authors] });
  assert.ok(matchWork({ title, authors: names({ family: 'Aad', given: 'Georges' }, { family: 'others' }) }, mixed).ok);
  assert.ok(!matchWork({ title, authors: names({ family: 'Smith', given: 'John' }, { family: 'others' }) }, mixed).ok);
});

test('authors: only a record of collectives gives a first author nothing to be compared with, not any single organisation', () => {
  // A report, a standard or a dataset has one organisation as its author, and
  // that organisation is not "the collaboration" a physics paper is listed
  // under: a person the entry names is not that organisation, "others" or not.
  const title = 'Global health estimates';
  const smith = names({ family: 'Smith', given: 'John' }, { family: 'others' });
  const who = record({ registry: 'Crossref', title, authors: names({ literal: 'World Health Organization' }) });
  assert.match(refusedBy({ title, authors: smith }, who), /first author Smith is not the first author Crossref lists \(World Health Organization\)/);
  refusedBy({ title, authors: smith, collaboration: 'World Health Organization' }, who);
  // An organisation word in a person's name does not make the person a group.
  const council = record({ registry: 'arXiv', title, authors: names({ text: 'James Council' }) });
  refusedBy({ title, authors: names({ family: 'Fake', given: 'Joe' }, { family: 'others' }) }, council);
  // The organisation itself is still compared with itself.
  assert.ok(matchWork({ title, authors: names({ literal: 'World Health Organization' }) }, who).ok);
  // A group that calls itself a collective is the kind a first author may be left uncompared against.
  for (const group of ['The ATLAS Collaboration', 'Global Burden of Disease Collaborators', 'Heart Protection Study Collaborative Group', 'Image Recognition Consortium', 'The Cochrane Investigators']) {
    const m = matchWork({ title, authors: smith }, record({ registry: 'arXiv', title, authors: names({ text: group }) }));
    assert.ok(m.ok, `${group}: ${m.problems.join('; ')}`);
    assert.match(m.notes.join('; '), /lists only groups/);
  }
  // A body that is not one of those is not, though it is corporate.
  for (const group of ['Research Group', 'Moderation Editorial Office', 'Science Advisory Committee']) {
    refusedBy({ title, authors: smith }, record({ registry: 'arXiv', title, authors: names({ text: group }) }));
  }
});

test('authors: a collaboration field that names several groups waives the first person only when the record lists every one', () => {
  const title = 'Observation of the rare decay';
  const cmsLhcb = record({ title, authors: names({ literal: 'CMS Collaboration' }, { literal: 'LHCb Collaboration' }) });
  const khachatryan = names({ family: 'Khachatryan', given: 'Vardan' });
  const waived = (collaboration: string): boolean => matchWork({ title, authors: khachatryan, collaboration }, cmsLhcb).ok;
  // One group the record lists, as one name or as several.
  assert.ok(waived('CMS'));
  assert.ok(waived('LHCb Collaboration'));
  assert.ok(waived('CMS and LHCb'));
  assert.ok(waived('{CMS}, {LHCb}'));
  assert.ok(waived('CMS & LHCb Collaborations'));
  // A group it does not list, named beside one it does, is no evidence for the person.
  assert.ok(!waived('ATLAS and CMS'));
  assert.ok(!waived('ATLAS, CMS'));
  assert.ok(!waived('CMS; ATLAS'));
  assert.ok(!waived('ATLAS'));
  // A name that holds "and" itself is read whole when the record lists it whole.
  const joint = record({ title, authors: names({ literal: 'Alpha and Omega Collaboration' }) });
  assert.ok(matchWork({ title, authors: khachatryan, collaboration: 'Alpha and Omega Collaboration' }, joint).ok);
  const m = matchWork({ title, authors: khachatryan, collaboration: 'CMS and LHCb' }, cmsLhcb);
  assert.match(m.notes.join('; '), /the entry's collaboration CMS and LHCb names only groups among them/);
  assert.match(matchWork({ title, authors: khachatryan, collaboration: 'CMS' }, cmsLhcb).notes.join('; '), /the entry's collaboration CMS is one of them/);
});

test('authors: a display name given first keeps a surname that is a particle or one letter', () => {
  // OpenAlex, arXiv and Semantic Scholar give "Quoc V. Le", not "Le, Quoc V.".
  const display = (shown: string, family: string, given: string): void => {
    assert.ok(authorsOk(names({ family, given }), names({ text: shown })), `${family}, ${given} for ${shown}`);
  };
  display('Quoc V. Le', 'Le', 'Quoc V.');
  display('Soham De', 'De', 'Soham');
  display('Minh N. Do', 'Do', 'Minh N.');
  display('Simon S. Du', 'Du', 'Simon S.');
  display('Heejin Bin', 'Bin', 'Heejin');
  display('Weinan E', 'E', 'Weinan');
  display('Anh Van', 'Van', 'Anh');
  display('Luca Di', 'Di', 'Luca');
  // The other surname is still a different person.
  assert.ok(!authorsOk(names({ family: 'Li', given: 'Quoc V.' }), names({ text: 'Quoc V. Le' })));
  assert.ok(!authorsOk(names({ family: 'Dee', given: 'Soham' }), names({ text: 'Soham De' })));
  assert.ok(!authorsOk(names({ family: 'Ee', given: 'Weinan' }), names({ text: 'Weinan E' })));
  assert.ok(!authorsOk(names({ family: 'Smith', given: 'John' }), names({ text: 'Jane Doe' })));
  // What a display name already gave is kept: a surname that is not the last word, the PubMed order, a surname written first.
  assert.ok(authorsOk(names({ family: 'García', given: 'María' }), names({ text: 'María García López' })));
  assert.ok(authorsOk(names({ family: 'Vaswani', given: 'Ashish' }), names({ text: 'Vaswani A' })));
  assert.ok(authorsOk(names({ family: 'Wang', given: 'L.' }), names({ text: 'Wang Li' })));
  assert.ok(authorsOk(names({ family: 'Li', given: 'Wang' }), names({ text: 'Li Wang' })));
  assert.ok(authorsOk(names({ family: 'Walt', given: 'S.', particle: 'van der' }), names({ text: 'Stéfan van der Walt' })));
});

test('year: within one year of a year the record gives', () => {
  const base = { title: 'A study', authors: names({ family: 'Doe', given: 'J.' }) };
  const rec = record({ title: 'A study', authors: names({ family: 'Doe', given: 'Jane' }), years: [2019, 2020] });
  assert.ok(matchWork({ ...base, year: 2021 }, rec).ok);
  assert.ok(matchWork({ ...base, year: 2018 }, rec).ok);
  assert.ok(!matchWork({ ...base, year: 2022 }, rec).ok);
  assert.ok(matchWork(base, rec).ok, 'an entry with no year is not compared');
});

test('year: a record of every version of a work (a concept DOI) takes any year up to its latest version\'s', () => {
  // The record's dates say when its latest version came out and when the DOI
  // was minted, which may be years after the first release: only a year after
  // the latest version refutes the entry, and the note says how it was checked.
  const base = { title: 'A tool', authors: names({ literal: 'The Tool Team' }) };
  const rec = record({ title: 'A tool', authors: names({ literal: 'The Tool Team' }), years: [2026], everyVersion: true });
  for (const year of [2012, 2016, 2021, 2026, 2027]) {
    const m = matchWork({ ...base, year }, rec);
    assert.ok(m.ok, `${year}: ${m.problems.join('; ')}`);
    assert.match(m.notes.join(' '), /checked only against its latest, 2026/);
  }
  const late = matchWork({ ...base, year: 2028 }, rec);
  assert.ok(!late.ok);
  assert.match(late.problems.join(' '), /2028 is after 2026/);
});

test('catalogue: a record that stands for a library catalogue\'s entry takes a main title whose subtitle differs, and a year up to a later printing\'s', () => {
  const people = names({ family: 'McElreath', given: 'Richard' });
  const claimed: ClaimedWork = { title: 'Statistical Rethinking: A Bayesian Course with Examples in R and Stan', authors: people, year: 2016 };
  const book = record({ registry: 'Open Library', title: 'Statistical Rethinking', subtitle: 'A Bayesian Course with R Examples', authors: people, years: [2016] });
  const catalogue = { ...book, catalogue: true };
  const m = matchWork(claimed, catalogue);
  assert.ok(m.ok, m.problems.join('; '));
  assert.match(m.notes.join(' '), /Open Library prints the title as "Statistical Rethinking: A Bayesian Course with R Examples"/);
  // A registry that prints subtitles faithfully keeps the rule: two subtitles are two works.
  const crossref = matchWork(claimed, { ...book, registry: 'Crossref' });
  assert.ok(!crossref.ok, 'a registry that is not a catalogue');
  assert.match(crossref.problems.join(' '), /the title is not the one Crossref gives/);
  // The main title is the work: another one is another work, catalogue or not.
  assert.ok(!matchWork({ ...claimed, title: 'Bayesian Rethinking: A Course with Examples in R and Stan' }, catalogue).ok);
  // A main title of one word is too little to stand for a whole title.
  const shortMain = record({ registry: 'Open Library', title: 'Rethinking', subtitle: 'A Course in R', authors: people, years: [2016], catalogue: true });
  assert.ok(!matchWork({ ...claimed, title: 'Rethinking: A Course with Stan' }, shortMain).ok);
});

test('catalogue: two subtitles that name different volumes, parts or editions are two books, not two wordings of one', () => {
  const people = names({ family: 'Doe', given: 'Jane' });
  const book = (subtitle: string): WorkRecord => record({ registry: 'Open Library', title: 'Handbook of Econometrics', subtitle, authors: people, years: [2008], catalogue: true });
  const refused: Array<[string, string]> = [
    ['Volume 3', 'Handbook of Econometrics: Volume 2'],
    ['Volume 3', 'Handbook of Econometrics: Vol. III'],
    ['Part B', 'Handbook of Econometrics: Part A'],
    ['Book 2', 'Handbook of Econometrics: Book Three'],
    ['Fourth Edition', 'Handbook of Econometrics: Third Edition'],
    ['Fourth Edition', 'Handbook of Econometrics: 3rd ed.'],
    // The entry's own subtitle names the volume and the catalogue's names another.
    ['Statistics for Economists, Volume 3', 'Handbook of Econometrics: Statistics for Economists, Volume 2'],
    // The catalogue's names one and the entry's wording does not.
    ['Volume 3', 'Handbook of Econometrics: An Introduction'],
  ];
  for (const [printed, cited] of refused) {
    const m = matchWork({ title: cited, authors: people, year: 2008 }, book(printed));
    assert.ok(!m.ok, `${printed} / ${cited}`);
    assert.match(m.problems.join(' '), /the title is not the one Open Library gives/, `${printed} / ${cited}`);
  }
  // The same volume matches whole, and a main title with no subtitle is no claim about a volume.
  assert.ok(matchWork({ title: 'Handbook of Econometrics: Volume 3', authors: people, year: 2008 }, book('Volume 3')).ok);
  assert.ok(matchWork({ title: 'Handbook of Econometrics', authors: people, year: 2008 }, book('Volume 3')).ok);
  // Wording with no number in it is still the cataloguer's.
  assert.ok(matchWork({ title: 'Handbook of Econometrics: A Course for Economists', authors: people, year: 2008 }, book('A Course in Economics')).ok);
});

test('catalogue: a title with a series after it is the title without it', () => {
  const people = names({ family: 'Bishop', given: 'Christopher M.' });
  const catalogue = record({
    registry: 'Open Library', title: 'Pattern Recognition and Machine Learning (Information Science and Statistics)', authors: people, years: [2008],
    altTitles: ['Pattern Recognition and Machine Learning'], catalogue: true,
  });
  const m = matchWork({ title: 'Pattern Recognition and Machine Learning', authors: people }, catalogue);
  assert.ok(m.ok, m.problems.join('; '));
  assert.match(m.notes.join(' '), /Open Library prints the title as "Pattern Recognition and Machine Learning \(Information Science and Statistics\)"/);
  // A title that is the catalogue's whole one needs no note.
  const whole = matchWork({ title: 'Pattern Recognition and Machine Learning (Information Science and Statistics)', authors: people }, catalogue);
  assert.ok(whole.ok);
  assert.deepEqual(whole.notes, []);
});

test('catalogue: another volume or edition of a title is not the title with its series cut from it', () => {
  const people = names({ family: 'Bishop', given: 'Christopher M.' });
  const bare = 'Pattern Recognition and Machine Learning';
  const series = `${bare} (Information Science and Statistics)`;
  const cut = { title: series, altTitles: [bare], catalogue: true };
  const another = [
    `${bare}: Volume 2`, `${bare}: Second Edition`, `${bare}: 2nd ed.`, `${bare}: Part II`, `${bare}: Book Two`,
    `${bare} - Vol. III`, `${bare} \u2014 Volume 2`, `${bare}: Student Edition`, `${bare}: Solutions Manual, Volume 2`,
  ];
  for (const cited of another) {
    assert.ok(!matchTitle(cited, cut).ok, cited);
    const m = matchWork({ title: cited, authors: people, year: 2008 }, record({ registry: 'Open Library', authors: people, years: [2008], ...cut }));
    assert.ok(!m.ok, cited);
    assert.match(m.problems.join(' '), /the title is not the one Open Library gives/, cited);
  }
  // What the series and a subtitle in the cataloguer's words still allow.
  for (const cited of [bare, series, `${bare}: An Introduction`, `${bare}: A Course in Statistical Learning`]) {
    assert.ok(matchTitle(cited, cut).ok, cited);
  }
  // A subtitle with a year, a number word or a capital letter in it, against a record that prints the main title alone, is no reading the catalogue cut.
  assert.ok(matchTitle('Postwar: A History of Europe since 1945', { title: 'Postwar', catalogue: true }).ok);
  assert.ok(matchTitle(`${bare}: A First Course`, { title: bare, catalogue: true }).ok);
  // The catalogue's own subtitle: the entry's volume is still not the record's wording.
  const rethinking = { title: 'Statistical Rethinking', subtitle: 'A Bayesian Course with R Examples', catalogue: true };
  assert.ok(!matchTitle('Statistical Rethinking: Volume 2', rethinking).ok);
  assert.ok(matchTitle('Statistical Rethinking: A Bayesian Course with Examples in R and Stan', rethinking).ok);
  const seriesAndSubtitle = { title: 'Statistical Rethinking (Texts in Statistical Science)', subtitle: 'A Bayesian Course with R Examples', altTitles: ['Statistical Rethinking: A Bayesian Course with R Examples'], catalogue: true };
  assert.ok(!matchTitle('Statistical Rethinking: Second Edition', seriesAndSubtitle).ok);
  assert.ok(matchTitle('Statistical Rethinking: A Bayesian Course with Examples in R and Stan', seriesAndSubtitle).ok);
  // A record that is not a catalogue is read as it was.
  assert.ok(matchTitle(`${bare}: Volume 2`, { title: series, altTitles: [bare] }).ok);
});

test('catalogue: any year up to the date it gives, and a year after it, are told apart; a record that is not a catalogue keeps the year within one', () => {
  const people = names({ family: 'Bishop', given: 'Christopher M.' });
  const book = record({ registry: 'Open Library', title: 'Pattern Recognition', authors: people, years: [2008] });
  const catalogue = { ...book, catalogue: true };
  const claimed = (year: number): ClaimedWork => ({ title: 'Pattern Recognition', authors: people, year });
  for (const year of [1995, 2006]) {
    const m = matchWork(claimed(year), catalogue);
    assert.ok(m.ok, `${year}: ${m.problems.join('; ')}`);
    assert.match(m.notes.join(' '), /Open Library's date, 2008, may be a later printing's/);
  }
  // A year the plain rule takes needs no note.
  for (const year of [2007, 2008, 2009]) {
    const m = matchWork(claimed(year), catalogue);
    assert.ok(m.ok, `${year}: ${m.problems.join('; ')}`);
    assert.deepEqual(m.notes, [], String(year));
  }
  const late = matchWork(claimed(2010), catalogue);
  assert.ok(!late.ok);
  assert.match(late.problems.join(' '), /the year 2010 is after 2008/);
  const plain = matchWork(claimed(2006), { ...book, registry: 'Crossref' });
  assert.ok(!plain.ok);
  assert.match(plain.problems.join(' '), /2006 is not within a year of 2008/);
});

test('journals: a full name matches the registry\'s acronym with a generic word, and a name of generic words only matches its own qualified form', () => {
  const notSame = (pairs: ReadonlyArray<readonly [string, string]>): void => {
    for (const [a, b] of pairs) {
      assert.ok(!venuesMatch(a, b), `${a} is not ${b}`);
      assert.ok(!venuesMatch(b, a), `${b} is not ${a}`);
    }
  };
  const same: Array<[string, string]> = [
    ['Industrial and Labor Relations Review', 'ILR Review'],
    ['Management Information Systems Quarterly', 'MIS Quarterly'],
    ['Proceedings of the Institute of Radio Engineers', 'Proceedings of the IRE'],
    ['SERIEs: Journal of the Spanish Economic Association', 'SERIEs'],
    ['Proceedings (MDPI)', 'Proceedings'],
    ['Research (Washington, D.C.)', 'Research'],
    ['Proceedings: Biological Sciences', 'Proceedings'],
    // A space around a name (a registry's field is not always trimmed) does not make it a cut one.
    ['Research (Washington, D.C.)', 'Research '], [' Proceedings (MDPI) ', ' Proceedings'],
    // The generic word may be abbreviated, as it is in a bibliography.
    ['ILR Rev.', 'Industrial and Labor Relations Review'],
    ['Proc. of the IRE', 'Proceedings of the Institute of Radio Engineers'],
  ];
  for (const [a, b] of same) {
    assert.ok(venuesMatch(a, b), `${a} / ${b}`);
    assert.ok(venuesMatch(b, a), `${b} / ${a}`);
  }
  // The names that were matched before still are.
  assert.ok(venuesMatch('British Medical Journal', 'BMJ'));
  assert.ok(venuesMatch('Journal of the American Medical Association', 'JAMA'));
  assert.ok(venuesMatch('Proceedings of the National Academy of Sciences', 'PNAS'));
  assert.ok(venuesMatch('Econometrica', 'Econometrica: Journal of the Econometric Society'));
  // Another journal is still another journal.
  notSame([
    ['Journal of Finance', 'Journal of Financial Economics'],
    ['Proceedings of the IRE', 'Proceedings of the IEEE'],
    ['Research Policy', 'Research'],
    ['ILR Review', 'Journal of Labor Economics'],
    ['MIS Quarterly', 'Quarterly Journal of Economics'],
    ['Industrial Relations', 'ILR Review'],
    ['Proceedings', 'Proceedings of the IEEE'],
    ['Research (Washington, D.C.)', 'Research Policy'],
    ['Proceedings (MDPI)', 'Science'],
  ]);
  // Initials of the telling words stand for a name only when the generic words beside them agree:
  // two journals that share the acronym, or the words it is made of, are two journals.
  notSame([
    ['MIS Quarterly', 'Journal of Management Information Systems'],
    ['AI Magazine', 'Artificial Intelligence Review'],
    ['IT Quarterly', 'Information Technology Letters'],
    ['Review of AI', 'Animal Intelligence Quarterly'],
    ['ILR Review', 'Industrial and Labor Relations Quarterly'],
    ['Proceedings of the IRE', 'Transactions of the Institute of Radio Engineers'],
    ['MIS', 'Journal of Management Information Systems'],
    ['MIS', 'Management Information Systems Quarterly'],
  ]);
  // A qualifier tells two journals that share a generic head apart, so a cut name is
  // compared with a name that was not cut, and never with another cut name.
  notSame([
    ['Proceedings: Biological Sciences', 'Proceedings (MDPI)'],
    ['Review (Fernand Braudel Center)', 'Review: Literature and Arts of the Americas'],
    ['Research (Washington, D.C.)', 'Research: Ideas for Today'],
    ['Journal (American Water Works Association)', 'Journal: The Institute of Brewing'],
    ['Proceedings (MDPI)', 'Proceedings (IEEE)'],
    ['Research (Washington, D.C.)', 'Research Letters'],
  ]);
  // The same through the whole match: the entry names the wrong journal of such a pair.
  const entry = { title: 'A study', authors: names({ family: 'Doe', given: 'J.' }) };
  const article = (venue: string) => record({ title: 'A study', authors: names({ family: 'Doe', given: 'Jane' }), venues: [venue], journalArticle: true });
  assert.ok(matchWork({ ...entry, venue: 'MIS Quarterly' }, article('Management Information Systems Quarterly')).ok);
  assert.ok(!matchWork({ ...entry, venue: 'MIS Quarterly' }, article('Journal of Management Information Systems')).ok);
  assert.ok(!matchWork({ ...entry, venue: 'Proceedings: Biological Sciences' }, article('Proceedings (MDPI)')).ok);
  // A name that is only a place or a qualifier names no journal, so it cannot stand for every one.
  assert.ok(!venuesMatch('(MDPI)', 'Science'));
  assert.ok(!venuesMatch('Science', ': a journal'));
});

test('journals: abbreviations and acronyms match; a different journal does not', () => {
  assert.ok(venuesMatch('Phys. Rev. Lett.', 'Physical Review Letters'));
  assert.ok(venuesMatch('Proc. Natl. Acad. Sci. U.S.A.', 'Proceedings of the National Academy of Sciences'));
  assert.ok(venuesMatch('PNAS', 'Proceedings National Academy Sciences'));
  assert.ok(venuesMatch('J. Am. Chem. Soc.', 'Journal of the American Chemical Society'));
  assert.ok(venuesMatch('The Lancet', 'Lancet'));
  assert.ok(venuesMatch('J. Neurosci.', 'Journal of Neuroscience'));
  assert.ok(!venuesMatch('Neuron', 'Journal of Neuroscience'), 'an abbreviation is the word cut short, or keeps its first and last letters');
  assert.ok(!venuesMatch('Nature', 'Science'));
  assert.ok(!venuesMatch('Journal of Biology', 'Journal of Chemistry'));
  const base = { title: 'A study', authors: names({ family: 'Doe', given: 'J.' }) };
  const article = record({ title: 'A study', authors: names({ family: 'Doe', given: 'Jane' }), venues: ['Science'], journalArticle: true });
  assert.ok(!matchWork({ ...base, venue: 'Nature' }, article).ok);
  assert.ok(matchWork({ ...base, venue: 'arXiv preprint arXiv:2001.00001' }, article).ok, 'a preprint venue is not compared');
  assert.ok(matchWork({ ...base, venue: 'Nature' }, { ...article, journalArticle: false }).ok, 'only a journal article\'s journal is compared');
});

test('titles: matchWork compares titles as given; a "RETRACTED:" label is set aside by Pass 1, not here', () => {
  // Pass 1 (verdictForRecord) strips the label from both titles before it
  // calls matchWork, and reads it as a retraction. A caller that does not
  // strip it sees a different title.
  const authors = names({ family: 'Roe', given: 'Jane' });
  assert.ok(!matchWork({ title: 'RETRACTED: A study', authors }, record({ title: 'A study', authors })).ok);
  assert.ok(!matchWork({ title: 'A study', authors }, record({ title: 'RETRACTED: A study', authors })).ok);
  assert.ok(matchWork({ title: withoutRetractionLabel('RETRACTED: A study'), authors },
    record({ title: withoutRetractionLabel('Retracted Article: A study'), authors })).ok);
});

test('whole titles: the same words as Pass 1 compares them, with no subtitle left out', () => {
  // `pensmith add` names a PDF by the record whose whole title the PDF prints.
  assert.ok(sameWholeTitle('The NumPy array: a structure for efficient numerical computation', 'The NumPy Array: A Structure for Efficient Numerical Computation'));
  assert.ok(sameWholeTitle('Modelling tumour behaviour', 'Modeling <i>tumor</i> behavior'));
  assert.ok(sameWholeTitle('A study of things', 'RETRACTED: A study of things'), 'a retraction label is not part of the title');
  assert.ok(!sameWholeTitle('Deep learning', 'Deep learning: a review'), 'a subtitle the PDF does not print is another work');
  assert.ok(!sameWholeTitle('Deep learning: a review', 'Deep learning'));
  assert.ok(!sameWholeTitle('Climate change and human health', 'Climate change and mental health'));
  assert.ok(!sameWholeTitle('Attention is all you need', 'Attention is not all you need'));
  assert.ok(!sameWholeTitle('Part I of the survey', 'Part II of the survey'));
  assert.ok(!sameWholeTitle('', ''));
});

// ---------------------------------------------------------------------------
//   TeX math in a title, and MathML in a record
// ---------------------------------------------------------------------------

// A record prints a formula as Unicode text (Springer: "Bs0 →µ+µ−"), as MathML
// (the American Physical Society, Crossref's pretty-printed form), or as the
// authors' own TeX (arXiv and DataCite). An entry types it as TeX.
const mml = (inner: string): string =>
  `<mml:math xmlns:mml="http://www.w3.org/1998/Math/MathML" display="inline">${inner}</mml:math>`;
const BS_MATHML = mml('<mml:msubsup><mml:mi>B</mml:mi><mml:mi>s</mml:mi><mml:mn>0</mml:mn></mml:msubsup>');

test('titles: TeX math is read as it prints, with a base\'s subscript before its superscript, whichever order was typed', () => {
  const printed = 'Observation of the rare Bs0 →µ+µ− decay from the combined analysis of CMS and LHCb data';
  for (const typed of [
    String.raw`Observation of the rare $B^0_s\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data`,
    String.raw`Observation of the rare $B_s^0 \to \mu^+ \mu^-$ decay from the combined analysis of CMS and LHCb data`,
    String.raw`Observation of the rare $B_{s}^{0}\rightarrow\mu^{+}\mu^{-}$ decay from the combined analysis of CMS and LHCb data`,
    'Observation of the rare ${B}^{0}_{s}\\to\\mu^{+}\\mu^{-}$ decay from the combined analysis of CMS and LHCb data',
  ]) {
    assert.ok(titleOk(typed, printed), typed);
  }
  // The same words with the formula's pieces changed are another title.
  for (const typed of [
    String.raw`Observation of the rare $B^0\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data`,
    String.raw`Observation of the rare $B^0_d\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data`,
    String.raw`Observation of the rare $B^0_s\to\mu^+ e^-$ decay from the combined analysis of CMS and LHCb data`,
    String.raw`Observation of the rare $B^+_s\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data`,
  ]) {
    assert.ok(!titleOk(typed, printed), typed);
  }
});

test('titles: \\sqrt, Greek letters and a thin space in TeX math read as the record prints them', () => {
  const printed = 'Measurement of the inelastic proton–proton cross-section at √s=7 TeV with the ATLAS detector';
  for (const typed of [
    String.raw`Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7$ TeV with the ATLAS Detector`,
    String.raw`Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt s = 7$ TeV with the ATLAS Detector`,
    String.raw`Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7\,\mathrm{TeV}$ with the ATLAS Detector`,
    String.raw`Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s} = 7\,\text{TeV}$ with the ATLAS Detector`,
  ]) {
    assert.ok(titleOk(typed, printed), typed);
  }
  for (const typed of [
    String.raw`Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=8$ TeV with the ATLAS Detector`,
    String.raw`Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7$ TeV with the CMS Detector`,
    String.raw`Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7$ with the ATLAS Detector`,
  ]) {
    assert.ok(!titleOk(typed, printed), typed);
  }
  const jpsi = 'Observation of J/ψp resonances in Λb0→J/ψK−p decays';
  assert.ok(titleOk(String.raw`Observation of $J/\psi p$ resonances in $\Lambda_b^0 \to J/\psi K^- p$ decays`, jpsi));
  assert.ok(titleOk(String.raw`Observation of $J/\psi\, p$ resonances in $\Lambda^0_b\rightarrow J/\psi K^{-}p$ decays`, jpsi));
  assert.ok(!titleOk(String.raw`Observation of $J/\psi p$ resonances in $\Lambda_b^0 \to J/\psi \pi^- p$ decays`, jpsi));
  assert.ok(!titleOk(String.raw`Observation of $\Upsilon p$ resonances in $\Lambda_b^0 \to J/\psi K^- p$ decays`, jpsi));
});

test('titles: the reader of a formula gives a record that keeps its authors\' TeX the same tokens as a registry\'s MathML', () => {
  // arXiv and DataCite keep the authors' TeX in a title.
  assert.ok(titleOk('Decays of Λb0 baryons', 'Decays of $\\Lambda_b^0$ baryons'));
  assert.ok(titleOk('Decays of $\\Lambda_b^0$ baryons', 'Decays of $\\Lambda^0_b$ baryons'));
  assert.ok(!titleOk('Decays of $\\Lambda_b^0$ baryons', 'Decays of $\\Lambda_c^0$ baryons'));
  assert.ok(titleOk(String.raw`Decays of $B_s^0$ mesons`, `Decays of ${BS_MATHML} mesons`));
  assert.ok(titleOk(String.raw`Decays of $\Lambda_b^0$ baryons`,
    `Decays of ${mml('<mml:msubsup><mml:mi mathvariant="normal">Λ</mml:mi><mml:mi>b</mml:mi><mml:mn>0</mml:mn></mml:msubsup>')} baryons`));
  assert.ok(!titleOk(String.raw`Decays of $\Lambda_b^0$ baryons`,
    `Decays of ${mml('<mml:msubsup><mml:mi mathvariant="normal">Λ</mml:mi><mml:mi>c</mml:mi><mml:mn>0</mml:mn></mml:msubsup>')} baryons`));
});

test('titles: a formula in MathML reads as one run, and any other tag still breaks a word', () => {
  assert.equal(stripMarkup(`Higgs decays to ${mml('<mml:mi>t</mml:mi>\n  <mml:mi>t</mml:mi>\n  <mml:mi>H</mml:mi>')} pairs`), 'Higgs decays to ttH pairs');
  assert.equal(stripMarkup(mml('\n <mml:mi>J</mml:mi>\n <mml:mo>/</mml:mo>\n <mml:mi>ψ</mml:mi>\n')), 'J/ψ');
  assert.equal(stripMarkup(`at ${mml('<mml:mi>s</mml:mi><mml:mo>=</mml:mo><mml:mn>7</mml:mn><mml:mspace width="0.167em"/><mml:mtext> TeV</mml:mtext>')} now`), 'at s=7  TeV now');
  assert.equal(stripMarkup('<math><msup><mi>K</mi><mo>−</mo></msup></math> decays'), 'K− decays');
  // A tag outside a formula is the word break it was, and so is one around it.
  assert.equal(stripMarkup('CO<mml:msub>2</mml:msub>'), 'CO 2 ');
  assert.equal(stripMarkup('<i>a</i><b>b</b>'), ' a  b ');
  // A formula that is never closed is read as it was.
  assert.equal(stripMarkup('<mml:math><mml:mi>x</mml:mi> and more'), '  x  and more');
});

test('titles: an entry that spells a formula\'s pieces apart, as OpenAlex prints them, is still the record\'s title', () => {
  // The registry's formula is read both ways: as one run ("Bs0") and with its
  // pieces apart ("B s 0"). An entry that was OK in either spelling stays OK.
  const record = (title: string) => ({ title });
  const ttH = `Evidence for the associated production of ${mml('<mml:mi>t</mml:mi><mml:mi>t</mml:mi><mml:mi>H</mml:mi>')} with the ATLAS detector`;
  for (const typed of ['ttH', 't t H', 'tt H', 't tH']) {
    assert.ok(matchTitle(`Evidence for the associated production of ${typed} with the ATLAS detector`, record(ttH)).ok, typed);
  }
  assert.ok(!matchTitle('Evidence for the associated production of ttZ with the ATLAS detector', record(ttH)).ok);
  const bs = `Decays of ${BS_MATHML} mesons`;
  for (const typed of ['Bs0', 'B s 0', 'B_s^0', 'B s0', 'Bs 0']) {
    assert.ok(matchTitle(`Decays of ${typed} mesons`, record(bs)).ok, typed);
    assert.ok(sameWholeTitle(`Decays of ${typed} mesons`, bs), typed);
    assert.ok(sameWholeTitle(bs, `Decays of ${typed} mesons`), typed);
  }
  for (const typed of ['B0', 'B s 1', 'Bd0', 'B s']) {
    assert.ok(!matchTitle(`Decays of ${typed} mesons`, record(bs)).ok, typed);
    assert.ok(!sameWholeTitle(`Decays of ${typed} mesons`, bs), typed);
  }
  // The pretty-printed record, as the XML is indented.
  const pretty = `Decays of\n  ${BS_MATHML.replace(/></g, '>\n    <')}\n  mesons`;
  for (const typed of ['Bs0', 'B s 0', 'B_s^0']) assert.ok(matchTitle(`Decays of ${typed} mesons`, record(pretty)).ok, typed);
});

test('titles: a dollar sign that is a price, or a formula that Pandoc would not read, is not math', () => {
  const price = 'Cheap flights from $5 to $10 a day';
  assert.ok(titleOk(price, price));
  assert.ok(titleOk('Cheap flights from 5 to 10 a day', price));
  assert.ok(titleOk(price, 'Cheap flights from 5 to 10 a day'));
  assert.ok(!titleOk('Cheap flights from 5 to 11 a day', price));
  // Braces and an underscore in the text between two prices do not make them a formula.
  const braces = 'Why {A} costs $5 and why {B} costs $10';
  assert.ok(titleOk('Why A costs 5 and why B costs 10', braces));
  assert.ok(titleOk(braces, 'Why A costs 5 and why B costs 10'));
  assert.ok(!titleOk('Why A costs 5 and why B costs 11', braces));
  // An escaped dollar opens nothing, even with a formula after it.
  assert.ok(titleOk(String.raw`Costs of \$5 and $x_2$`, String.raw`Costs of \$5 and $x_2$`));
});

test('titles: reading TeX math and MathML takes time linear in the title', () => {
  const ms = cpuMs(() => {
    const n = 30_000;
    for (const title of [
      '$'.repeat(300_000), `$\\${'{'.repeat(150)}`.repeat(2_000), `$x_{${'{'.repeat(190)}`.repeat(2_000), `${'$a_2 '.repeat(n)}`,
      '<mml:math>'.repeat(n), `${'<mml:math><mml:mi>x</mml:mi>'.repeat(n)}`, `${mml('<mml:mi>x</mml:mi>').repeat(n)}`,
      `<mml:math>${' '.repeat(300_000)}<mml:mi>x</mml:mi>`, `<mml:math>${'<mml:mi>x</mml:mi>\n  '.repeat(n)}</mml:math>`,
      `<mml:math>${'<mml:mspace/>'.repeat(n)}</mml:math> y`,
      '\\('.repeat(100_000), `\\(${'a'.repeat(190)}`.repeat(2_000), `\\(${'\\a'.repeat(95)}`.repeat(2_000),
      `${'$a\n'.repeat(n)}`, `$a${' \n'.repeat(100_000)}`, `${'$a\n  '.repeat(n)}\n \n`, `${'\n'.repeat(200_000)}$x_2$`,
    ]) {
      stripMarkup(title);
      texMathTitle(title);
      matchTitle(title.slice(0, 1_500), { title: title.slice(0, 1_500) });
    }
  });
  assert.ok(ms < 6000, `took ${ms} ms`);
});

test('claimed work: the title of an entry with TeX math is read before citation-js reads it, and only that title', () => {
  const read = texMathTitle;
  assert.equal(read(String.raw`{Observation of $J/\psi p$ in $\Lambda_b^0 \to J/\psi K^- p$ Decays}`), '{Observation of J/ψp in Λb0→J/ψK-p Decays}');
  assert.equal(read(String.raw`{Cross-Section at $\sqrt{s}=7$ TeV}`), '{Cross-Section at √s=7 TeV}');
  assert.equal(read(String.raw`{Rare $B^0_s\to\mu^+\mu^-$ decay}`), '{Rare Bs0→μ+μ- decay}');
  // Text-mode TeX around a formula is left for citation-js: accents, an escaped dollar, braces that protect a case.
  assert.equal(read(String.raw`Caf\'e costs \$5 and {CO}$_2$ is $x^2$`), String.raw`Caf\'e costs \$5 and {CO}2 is x2`);
  // Nothing to read: a title with no formula, a price, a lone dollar, and a formula with no TeX in it.
  for (const title of ['A plain title', 'Cheap flights from $5 to $10 a day', String.raw`Costs \$5 and \$10`, 'It costs $5', 'The $x$ value']) {
    assert.equal(read(title), null, title);
  }
  // The text an unread formula leaves is nothing the BibTeX parser could take for markup.
  assert.equal(read(String.raw`A $\{a\}\%\#\&\_$ and $x_{\mathrm{a b}}$ and $\text{TeV c}^2$`), 'A a and xab and TeV c2');
});

// A record that keeps the authors' TeX (arXiv, DataCite) and an entry that types the
// same title plainly (DBLP, Scholar, a hand-typed entry) are one title. A command
// that prints a word in a formula prints that word, and one that prints a symbol
// is no word.
const TEX_AND_PLAIN: ReadonlyArray<readonly [string, string]> = [
  ['An O(n log n) algorithm for sorting things', String.raw`An $O(n \log n)$ algorithm for sorting things`],
  ['Sorting in O(n log log n) expected time', String.raw`Sorting in $O(n \log \log n)$ expected time`],
  ['Measurement of sin^2 theta_W at low energy', String.raw`Measurement of $\sin^2 \theta_W$ at low energy`],
  ['Bounds on the max cut of sparse graphs', String.raw`Bounds on the $\max$ cut of sparse graphs`],
  ['Lower bounds for log n factors', String.raw`Lower bounds for $\log n$ factors`],
  ['Lower bounds for log_2 n factors', String.raw`Lower bounds for $\log_2 n$ factors`],
  ['Convergence for x in R^n and y in R^m', String.raw`Convergence for $x \in R^n$ and $y \in R^m$`],
  ['Counting points x in S', String.raw`Counting points $x\in S$`],
  ['Proton-proton collisions at sqrt(s) = 13 TeV', String.raw`Proton-proton collisions at $\sqrt{s} = 13$ TeV`],
  ['Proton-proton collisions at sqrt s = 13 TeV', String.raw`Proton-proton collisions at $\sqrt{s} = 13$ TeV`],
  ['Proton-proton collisions at sqrt{s} = 13 TeV', String.raw`Proton-proton collisions at $\sqrt{s} = 13$ TeV`],
  [String.raw`Proton-proton collisions at \sqrt{s} = 13 TeV`, String.raw`Proton-proton collisions at $\sqrt{s} = 13$ TeV`],
  ['Proton-proton collisions at √s = 13 TeV', String.raw`Proton-proton collisions at $\sqrt{s} = 13$ TeV`],
  ['Proton-proton collisions at sqrt(s_NN) = 5.02 TeV', String.raw`Proton-proton collisions at $\sqrt{s_{NN}} = 5.02$ TeV`],
  ['A quantum-inspired O(sqrt(n)) algorithm', String.raw`A quantum-inspired $O(\sqrt{n})$ algorithm`],
  ['A quantum-inspired O(√n) algorithm', String.raw`A quantum-inspired $O(\sqrt{n})$ algorithm`],
  ['Stability of the ln n term', String.raw`Stability of the $\ln n$ term`],
  ['The cos theta distribution of decays', String.raw`The $\cos \theta$ distribution of decays`],
  ['Estimates of tan beta from data', String.raw`Estimates of $\tan\beta$ from data`],
  ['The exp function in analysis', String.raw`The $\exp$ function in analysis`],
  ['A min-max theorem for graphs', String.raw`A $\min$-$\max$ theorem for graphs`],
  ['On the determinant det A of matrices', String.raw`On the determinant $\det A$ of matrices`],
  ['The dim of a vector space', String.raw`The $\dim$ of a vector space`],
  ['The ker of a map', String.raw`The $\ker$ of a map`],
  ['The gcd of polynomials', String.raw`The $\gcd$ of polynomials`],
  ['The deg of a polynomial', String.raw`The $\deg$ of a polynomial`],
  ['The arg of a complex number', String.raw`The $\arg$ of a complex number`],
  ['A bound on Pr of failure', String.raw`A bound on $\Pr$ of failure`],
  ['Computing a mod b quickly', String.raw`Computing $a \mod b$ quickly`],
  ['Sup norm estimates for eigenfunctions', String.raw`$\sup$ norm estimates for eigenfunctions`],
  ['Z -> e+ e- at the LHC', String.raw`$Z\to e^+e^-$ at the LHC`],
  ['Laser polishing of CO2 channels', String.raw`Laser polishing of CO$_2$ channels`],
  ['Decays of Bs0 mesons', String.raw`Decays of $\mathrm{B}^0_\mathrm{s}$ mesons`],
  ['Decays of Lambda_b^0 baryons', String.raw`Decays of $\Lambda^0_\mathrm{b}$ baryons`],
  ['Measurement at sqrt{s}=7 TeV with the ATLAS Detector', String.raw`Measurement at $\sqrt{s}=7~\mathrm{TeV}$ with the ATLAS Detector`],
];

test('titles: a record that keeps the authors\' TeX is the title typed plainly, in both directions', () => {
  const refused = TEX_AND_PLAIN.filter(([plainTitle, tex]) =>
    !sameTitle(plainTitle, tex));
  assert.deepEqual(refused, []);
});

test('titles: a command that prints a word in a formula is that word, and another word is another title', () => {
  for (const [typed, record] of [
    [String.raw`An $O(n \log n)$ algorithm`, 'An O(n log log n) algorithm'],
    [String.raw`An $O(n \log n)$ algorithm`, 'An O(n sin n) algorithm'],
    [String.raw`Measurement of $\sin^2 \theta_W$ at low energy`, 'Measurement of cos^2 theta_W at low energy'],
    [String.raw`Bounds on the $\max$ cut of sparse graphs`, 'Bounds on the min cut of sparse graphs'],
    [String.raw`Convergence for $x \in R^n$ and $y \in R^m$`, 'Convergence for x in R^n and y in R^k'],
    [String.raw`Lower bounds for $\log_2 n$ factors`, 'Lower bounds for log_3 n factors'],
  ] as const) {
    assert.ok(!titleOk(typed, record), typed);
    assert.ok(!titleOk(record, typed), typed);
    assert.ok(!sameWholeTitle(typed, record), typed);
  }
  // An operator is set apart from what it stands beside, as TeX sets it, and its script is set apart too.
  assert.equal(texMathTitle(String.raw`An $O(n \log n)$ algorithm`), 'An O(n log n) algorithm');
  assert.equal(texMathTitle(String.raw`$\sin^2 \theta_W$`), ' sin 2 θW');
  assert.equal(texMathTitle(String.raw`Lower bounds for $\log_2 n$ factors`), 'Lower bounds for  log 2 n factors');
  assert.equal(texMathTitle(String.raw`Convergence for $x \in R^n$`), 'Convergence for x in Rn');
  // A command is looked up by its own name only: a name every object has prints nothing.
  assert.equal(texMathTitle(String.raw`A $\constructor x_2$ and $\toString$`), 'A x2 and ');
});

test('titles: the root sign is the word "sqrt", which a title may leave out and may not change', () => {
  const printed = 'Proton-proton collisions at √s = 13 TeV';
  for (const typed of ['at sqrt(s) = 13 TeV', 'at sqrt s = 13 TeV', 'at sqrt{s}=13 TeV', 'at √(s) = 13 TeV', 'at s = 13 TeV', 'at √{s} = 13 TeV']) {
    assert.ok(titleOk(`Proton-proton collisions ${typed}`, printed), typed);
    assert.ok(titleOk(printed, `Proton-proton collisions ${typed}`), typed);
  }
  for (const typed of ['at sqrt(s) = 14 TeV', 'at √s = 13 GeV', 'at sqrt(t) = 13 TeV']) {
    assert.ok(!titleOk(`Proton-proton collisions ${typed}`, printed), typed);
  }
  // MathML prints a root as the element, with no sign in the text.
  const msqrt = mml('<mml:msqrt><mml:mi>s</mml:mi></mml:msqrt><mml:mo>=</mml:mo><mml:mn>7</mml:mn>');
  for (const typed of ['√s=7', 'sqrt(s)=7', 's=7', String.raw`$\sqrt{s}=7$`]) {
    assert.ok(titleOk(`Cross-section at ${typed} TeV`, `Cross-section at ${msqrt} TeV`), typed);
  }
  assert.ok(!titleOk('Cross-section at √s=8 TeV', `Cross-section at ${msqrt} TeV`));
});

test('titles: a script whose argument is a command reads as the braced script does', () => {
  assert.equal(texMathTitle(String.raw`$\mathrm{B}^0_\mathrm{s}$`), 'Bs0');
  assert.equal(texMathTitle(String.raw`$\mathrm{B}_\mathrm{s}^0$`), 'Bs0');
  assert.equal(texMathTitle(String.raw`$\mathrm{B}^0_{\mathrm{s}}$`), 'Bs0');
  assert.equal(texMathTitle(String.raw`$\Lambda^0_\mathrm{b}\to J/\psi K^-p$`), 'Λb0→J/ψK-p');
  assert.equal(texMathTitle(String.raw`$p_\hat{T}^\mathbf{2}$`), 'pT2');
  assert.equal(texMathTitle(String.raw`$x_\text{max}^2$`), 'xmax2');
  // A command that prints a symbol takes no argument of its own: what follows it is the next piece.
  assert.equal(texMathTitle(String.raw`$x^\prime y$`), 'xy');
  assert.equal(texMathTitle(String.raw`$a^\mu_\nu b$`), 'aνμb');
  const printed = 'Observation of the rare Bs0 →µ+µ− decay';
  for (const typed of [
    String.raw`Observation of the rare $\mathrm{B}^0_\mathrm{s}\to\mu^+\mu^-$ decay`,
    String.raw`Observation of the rare $\mathrm{B}_\mathrm{s}^0\to\mu^+\mu^-$ decay`,
  ]) {
    assert.ok(titleOk(typed, printed), typed);
  }
  assert.ok(!titleOk(String.raw`Observation of the rare $\mathrm{B}^0_\mathrm{d}\to\mu^+\mu^-$ decay`, printed));
});

test('titles: a tie in a formula is a space, as the thin-space commands are', () => {
  assert.equal(texMathTitle(String.raw`at $\sqrt{s}=7~\mathrm{TeV}$ now`), 'at √s=7 TeV now');
  assert.equal(texMathTitle(String.raw`at $\sqrt{s} = 7 \mathrm{~TeV}$ now`), 'at √s=7 TeV now');
  assert.equal(texMathTitle(String.raw`at $\sqrt{s}=7\,\mathrm{TeV}$ now`), 'at √s=7 TeV now');
  assert.equal(texMathTitle(String.raw`at $\sqrt{s}=7$~TeV now`), 'at √s=7~TeV now');
  const printed = 'Measurement at √s=7 TeV with the ATLAS detector';
  for (const typed of [
    String.raw`Measurement at $\sqrt{s}=7~\mathrm{TeV}$ with the ATLAS detector`,
    String.raw`Measurement at $\sqrt{s} = 7 \mathrm{~TeV}$ with the ATLAS detector`,
    String.raw`Measurement at $\sqrt{s}=7\,\mathrm{TeV}$ with the ATLAS detector`,
  ]) {
    assert.ok(titleOk(typed, printed), typed);
  }
  assert.ok(!titleOk(String.raw`Measurement at $\sqrt{s}=8~\mathrm{TeV}$ with the ATLAS detector`, printed));
});

test('titles: LaTeX\'s own inline-math delimiters, and a line break inside a formula, read as a formula', () => {
  const printed = 'Measurement at √s=7 TeV with the ATLAS detector';
  for (const typed of [
    String.raw`Measurement at \(\sqrt{s}=7\) TeV with the ATLAS detector`,
    'Measurement at $\\sqrt{s}\n =7$ TeV with the ATLAS detector',
    'Measurement at $\\sqrt{s}=\n7$ TeV with the ATLAS detector',
    'Measurement at \\(\\sqrt{s}\n=7\\) TeV with the ATLAS detector',
  ]) {
    assert.ok(titleOk(typed, printed), typed);
    assert.equal(texMathTitle(typed)?.includes('√s=7'), true, typed);
  }
  assert.ok(!titleOk(String.raw`Measurement at \(\sqrt{s}=8\) TeV with the ATLAS detector`, printed));
  // A blank line ends the paragraph, and what it holds is no formula; an unclosed `\(` is text.
  assert.equal(texMathTitle('Measurement at $\\sqrt{s}\n\n =7$ TeV'), null);
  assert.equal(texMathTitle(String.raw`Measurement at \(\sqrt{s}=7 TeV`), null);
  // A formula with no TeX in it is its own text, in any delimiter.
  assert.equal(texMathTitle(String.raw`The \(x\) value`), null);
  assert.ok(titleOk(String.raw`The \(x\) value`, 'The x value'));
});

// A title typed with its TeX undollared ("L^\infty", "a \leq b"), as a registry or
// a hand-typed entry has it, reads each command as the word it is named. A title
// that holds the same formula in dollars is the same title, as it was when every
// command was a word.
test('titles: a formula with its commands typed as words, and the same formula in dollars, are one title', () => {
  const pairs: ReadonlyArray<readonly [string, string]> = [
    [String.raw`Bounds in the L^\infty norm`, String.raw`Bounds in the $L^\infty$ norm`],
    [String.raw`Inequalities such as a \leq b`, String.raw`Inequalities such as $a \leq b$`],
    [String.raw`Estimating x \pm y quickly`, String.raw`Estimating $x \pm y$ quickly`],
    [String.raw`Products A \times B of sets`, String.raw`Products $A \times B$ of sets`],
    [String.raw`Decays B \rightarrow K mesons`, String.raw`Decays $B \rightarrow K$ mesons`],
    [String.raw`Tensors A \otimes B of spaces`, String.raw`Tensors $A \otimes B$ of spaces`],
    [String.raw`Spaces of \ell_1 sequences`, String.raw`Spaces of $\ell_1$ sequences`],
    [String.raw`Sets A \subset B`, String.raw`Sets $A \subset B$`],
    // The plain spelling of a symbol's name, which no registry prints but a hand-typed entry may.
    ['Spaces of ell_1 sequences', String.raw`Spaces of $\ell_1$ sequences`],
    ['Bounds in the infty norm', String.raw`Bounds in the $\infty$ norm`],
    ['Inequalities such as a leq b', String.raw`Inequalities such as $a \leq b$`],
    ['The set A subset B', String.raw`The set $A \subset B$`],
  ];
  const refused = pairs.filter(([a, b]) => !sameTitle(a, b));
  assert.deepEqual(refused, []);
  // Reading the commands as words adds no title that a different formula would not be: the numbers and letters still vote.
  assert.ok(!titleOk(String.raw`Bounds in the $L^\infty$ norm`, String.raw`Bounds in the $L^2$ norm`));
  assert.ok(!titleOk(String.raw`Inequalities such as $a \leq b$`, String.raw`Inequalities such as a \geq b`));
  assert.ok(!titleOk(String.raw`Cross-section at $\sqrt{s}=8$ TeV`, String.raw`Cross-section at \sqrt{s}=7 TeV`));
  assert.ok(!sameWholeTitle(String.raw`Decays $B^0\to\mu^+\mu^-$`, String.raw`Decays of $B^0_s\to\mu^+\mu^-$`));
});
