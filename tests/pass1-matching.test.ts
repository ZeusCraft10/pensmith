// tests/pass1-matching.test.ts — Pass 1 compares an entry with the registry's
// record the way a careful reader would, through the real runPass1 against
// recorded registry answers (tests/fixtures/cassettes).
//
// The old comparison was Jaro-Winkler on the raw title and on the CSL `family`
// of the first author, against Crossref only:
//   - pensmith's own bib round trip turns "van der Walt, Stéfan" into
//     {family: 'Walt', non-dropping-particle: 'van der'} while Crossref says
//     "van der Walt": MIS-CITED;
//   - Crossref titles carry <i>…</i> and subtitles; a bib title without them
//     fell below the threshold: MIS-CITED;
//   - a mixed-case DOI took the strict "redirect" branch: MIS-CITED (see
//     tests/doi-identity.test.ts);
//   - organization-only authors made Crossref's record unreadable: FABRICATED;
//   - a title one word or one number off, a wrong year, an invented co-author
//     or the wrong journal all passed: OK;
//   - an entry with no DOI was FABRICATED even with an arXiv ID, a PMID or an
//     ISBN that a registry holds.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseBibForPass1, runPass1, type Pass1Result } from '../bin/lib/verify/pass1.js';
import { claimedFromEntry } from '../bin/lib/verify/claimed-work.js';
import { matchWork } from '../bin/lib/verify/work-match.js';
import { nameFromDisplay, type WorkRecord } from '../bin/lib/sources/work-record.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';
import { pass1Verdict as verdict } from './lib/bib-fixture.js';
import { throughLibrary } from './lib/library-views.js';
import { fetchById } from '../bin/lib/sources/crossref.js';

function entry(type: string, key: string, fields: Record<string, string>): string {
  return `@${type}{${key},\n${Object.entries(fields).map(([k, v]) => `  ${k} = {${v}}`).join(',\n')}\n}\n`;
}

// The NumPy paper: Crossref lists Stefan van der Walt (family "van der Walt").
// The braced family and the lowercase DOI keep the particle and DOI-case
// defects (tested on their own above and below) out of the other cases.
const NUMPY = {
  title: 'The NumPy Array: A Structure for Efficient Numerical Computation',
  author: '{van der Walt}, Stéfan and Colbert, S. Chris and Varoquaux, Gaël',
  year: '2011',
  journal: 'Computing in Science \\& Engineering',
  doi: '10.1109/mcse.2011.37',
};

// Crossref's title: "Comparison of Sample Sequences of the\n <i>Salmonella typhi</i>\n Genome ...".
const IAI = {
  title: 'Comparison of Sample Sequences of the Salmonella typhi Genome to the Sequence of the Complete Escherichia coli K-12 Genome',
  author: 'McClelland, Michael and Wilson, Richard K.',
  year: '1998',
  journal: 'Infection and Immunity',
  doi: '10.1128/iai.66.9.4305-4312.1998',
};

test('Pass 1: a particle surname written by pensmith\'s own bib writer is OK', async () => {
  const candidate: SourceCandidate = {
    source: 'crossref',
    id: '10.1109/mcse.2011.37',
    doi: '10.1109/mcse.2011.37',
    title: NUMPY.title,
    authors: ['van der Walt, Stéfan', 'Colbert, S. Chris', 'Varoquaux, Gaël'],
    year: 2011,
    retracted: false,
    last_verified: '2026-11-25T00:00:00.000Z',
    citekey: 'walt2011',
    raw: {},
  };
  const { bibPath } = await throughLibrary([candidate]);
  const results = await runPass1('# S\n\nNumPy arrays [@vanderwalt2011].\n', bibPath);
  assert.equal(results[0]?.verdict, 'OK', results[0]?.reason);
});

test('Pass 1: a Crossref title with MathML markup matches the same title written as text', async () => {
  // Crossref's record (author list cut to its first 20 of 5156 to fit the
  // cassette budget) has the title "Combined Measurement of the Higgs Boson
  // Mass in <mml:math>…pp…</mml:math> Collisions at <mml:math>…√s=7…</mml:math> and 8 TeV …".
  const r = await verdict(entry('article', 'aad2015', {
    title: 'Combined Measurement of the Higgs Boson Mass in pp Collisions at √s=7 and 8 TeV with the ATLAS and CMS Experiments',
    author: 'Aad, G. and Abbott, B. and Abdallah, J.',
    year: '2015',
    journal: 'Phys. Rev. Lett.',
    doi: '10.1103/physrevlett.114.191803',
  }));
  assert.equal(r.verdict, 'OK', r.reason);
});

test('Pass 1: a Crossref title with <sub> markup matches the title written as CO2, CO$_2$ or CO\\textsubscript{2}', async () => {
  // Crossref's title (recorded live) is "Tailoring Copper Nanocrystals towards
  // C<sub>2</sub> Products in Electrochemical CO<sub>2</sub> Reduction".
  const LOIUDICE = {
    author: 'Loiudice, Anna and Lobaccaro, Peter and Kamali, Esmail A. and Thao, Timothy and Huang, Brandon H. and Ager, Joel W. and Buonsanti, Raffaella',
    journal: 'Angewandte Chemie International Edition',
    year: '2016',
    doi: '10.1002/anie.201601582',
  };
  for (const title of [
    'Tailoring Copper Nanocrystals towards C2 Products in Electrochemical CO2 Reduction',
    'Tailoring Copper Nanocrystals towards C$_2$ Products in Electrochemical CO$_2$ Reduction',
    'Tailoring Copper Nanocrystals towards {C}\\textsubscript{2} Products in Electrochemical {CO}\\textsubscript{2} Reduction',
  ]) {
    const r = await verdict(entry('article', 'loiudice2016', { ...LOIUDICE, title }));
    assert.equal(r.verdict, 'OK', `${title}: ${r.reason}`);
  }
  const other = await verdict(entry('article', 'loiudice2016', { ...LOIUDICE, title: 'Tailoring Copper Nanocrystals towards C3 Products in Electrochemical CO2 Reduction' }));
  assert.equal(other.verdict, 'MIS-CITED', other.reason);
});

// Four works whose Crossref titles space a subscript out. IEEE's and IOP's
// are pretty-printed XML ("CO\n <sub>2</sub>\n laser polishing", recorded
// live with the indentation), and Elsevier's has no markup at all, "reduction
// of CO 2". The entries write the same words as CO2 or CO$_2$.
const SPACED_SUBSCRIPTS = [
  {
    key: 'ullah2026',
    fields: { author: 'Ullah, Rahmat and Reid, Alistair and Haddad, Manu', year: '2026', doi: '10.1109/tdei.2026.3741475' },
    plain: 'Enhancing Partial Discharge Diagnostics in C4F7N-Mixture, CO2 and Technical Air: A Simultaneous Measurement Approach',
    tex: 'Enhancing Partial Discharge Diagnostics in C$_4$F$_7$N-Mixture, CO$_2$ and Technical Air: A Simultaneous Measurement Approach',
    // OpenAlex's title for the work.
    openalex: 'Enhancing Partial Discharge Diagnostics in C 4 F 7 N-Mixture, CO2 and Technical Air: A Simultaneous Measurement Approach',
    // The same title with the number of one subscript changed, in both spellings.
    others: [
      'Enhancing Partial Discharge Diagnostics in C4F8N-Mixture, CO2 and Technical Air: A Simultaneous Measurement Approach',
      'Enhancing Partial Discharge Diagnostics in C$_4$F$_8$N-Mixture, CO$_2$ and Technical Air: A Simultaneous Measurement Approach',
      'Enhancing Partial Discharge Diagnostics in C4F7N-Mixture, CO3 and Technical Air: A Simultaneous Measurement Approach',
      'Enhancing Partial Discharge Diagnostics in C$_4$F$_7$N-Mixture, CO$_3$ and Technical Air: A Simultaneous Measurement Approach',
      'Enhancing Partial Discharge Diagnostics in C4F7-Mixture, CO2 and Technical Air: A Simultaneous Measurement Approach',
    ],
  },
  {
    key: 'serhatlioglu2016',
    fields: {
      author: 'Serhatlioglu, Murat and Orta{\\c{c}}, B{\\"u}lend and Elbuken, Caglar and Biyikli, Necmi and Solmaz, Mehmet E.',
      year: '2016', doi: '10.1088/0960-1317/26/11/115011',
    },
    plain: 'CO2 laser polishing of microfluidic channels fabricated by femtosecond laser assisted carving',
    tex: '{CO}$_2$ laser polishing of microfluidic channels fabricated by femtosecond laser assisted carving',
    openalex: 'CO 2 laser polishing of microfluidic channels fabricated by femtosecond laser assisted carving',
    others: [
      'CO3 laser polishing of microfluidic channels fabricated by femtosecond laser assisted carving',
      '{CO}$_3$ laser polishing of microfluidic channels fabricated by femtosecond laser assisted carving',
      'CO laser polishing of microfluidic channels fabricated by femtosecond laser assisted carving',
    ],
  },
  {
    key: 'ribeiro2009',
    fields: { author: 'Ribeiro, Rui M. and Lobo, Ricardo F. M.', year: '2009', doi: '10.1088/0143-0807/30/4/023' },
    plain: 'Optimization performance of a CO2 pulsed tuneable laser',
    tex: 'Optimization performance of a {CO}$_2$ pulsed tuneable laser',
    openalex: 'Optimization performance of a CO 2 pulsed tuneable laser',
    others: [
      'Optimization performance of a CO3 pulsed tuneable laser',
      'Optimization performance of a {CO}$_3$ pulsed tuneable laser',
      'Optimization performance of a CO pulsed tuneable laser',
    ],
  },
  {
    key: 'cheng2016',
    fields: { author: 'Cheng, Xun and Chen, Rong and Zhu, Xun and Liao, Qiang and He, Xuefeng', year: '2016', doi: '10.1016/j.ijhydene.2015.12.066' },
    plain: 'Optofluidic membrane microreactor for photocatalytic reduction of CO2',
    tex: 'Optofluidic membrane microreactor for photocatalytic reduction of {CO}$_2$',
    openalex: 'Optofluidic membrane microreactor for photocatalytic reduction of CO 2',
    others: [
      'Optofluidic membrane microreactor for photocatalytic reduction of CO3',
      'Optofluidic membrane microreactor for photocatalytic reduction of {CO}$_3$',
      'Optofluidic membrane microreactor for photocatalytic reduction of CO',
    ],
  },
];

test('Pass 1: a Crossref title that spaces a subscript out (pretty-printed XML, or "CO 2") matches CO2 and CO$_2$', async () => {
  for (const w of SPACED_SUBSCRIPTS) {
    for (const title of [w.plain, w.tex]) {
      const r = await verdict(entry('article', w.key, { ...w.fields, title }));
      assert.equal(r.verdict, 'OK', `${title}: ${r.reason}`);
      // OpenAlex answered too: a missing recording would pass as an OK read from the record alone.
      assert.equal(r.retractionRecordOnly, undefined, `${w.key}: the retraction lookup was not answered`);
    }
  }
});

test('Pass 1: a spaced-out subscript does not let another number through', async () => {
  for (const w of SPACED_SUBSCRIPTS) {
    for (const title of w.others) {
      const r = await verdict(entry('article', w.key, { ...w.fields, title }));
      assert.equal(r.verdict, 'MIS-CITED', `${title}: ${r.reason}`);
      assert.match(r.reason, /title is not the one Crossref gives/);
    }
  }
});

test('Pass 1: a roman numeral an entry adds after a long word is another title, not that word set apart', async () => {
  // "tuneable" + "V" reads as "tuneablev", one letter off "tuneable", which the
  // alignment forgives as a slip in a word this long; the V is a number the
  // record does not have.
  const ribeiro = SPACED_SUBSCRIPTS.find((x) => x.key === 'ribeiro2009')!;
  const ullah = SPACED_SUBSCRIPTS.find((x) => x.key === 'ullah2026')!;
  for (const [w, title] of [
    [ribeiro, 'Optimization performance of a CO2 pulsed tuneable V laser'],
    [ribeiro, 'Optimization performance of a {CO}$_2$ pulsed tuneable V laser'],
    [ullah, 'Enhancing Partial I Discharge Diagnostics in C4F7N-Mixture, CO2 and Technical Air: A Simultaneous Measurement Approach'],
    [ullah, 'Enhancing Partial Discharge Diagnostics in C4F7N-Mixture, CO2 and Technical Air: A Simultaneous Measurement X Approach'],
  ] as const) {
    const r = await verdict(entry('article', w.key, { ...w.fields, title }));
    assert.equal(r.verdict, 'MIS-CITED', `${title}: ${r.reason}`);
    assert.match(r.reason, /title is not the one Crossref gives/);
  }
  // The same words without the numeral are the record's title.
  const r = await verdict(entry('article', ribeiro.key, { ...ribeiro.fields, title: 'Optimization performance of a CO2 pulsed tuneable laser' }));
  assert.equal(r.verdict, 'OK', r.reason);
});

/**
 * The Pass-1 row for the work of `doi`, cited from the bibliography the library
 * writes for its recorded Crossref answer: the title as the library keeps it.
 */
async function verdictThroughLibrary(doi: string): Promise<{ title: string; row: Pass1Result | undefined }> {
  const stored = await fetchById(doi);
  assert.ok(stored, `${doi}: no recorded Crossref answer`);
  const { bibPath } = await throughLibrary([stored]);
  const kept = /^@\w+\{([^,]+),/m.exec(readFileSync(bibPath, 'utf8'))![1]!;
  const [row] = await runPass1(`# S\n\nA claim [@${kept}].\n`, bibPath);
  return { title: stored.title, row };
}

test('Pass 1: the title a library stores or OpenAlex prints for the same work, with the subscript on one line, is OK', async () => {
  // The library keeps a registry's title on one line ("CO <sub>2</sub> laser
  // polishing"), and OpenAlex prints "CO 2 laser polishing". Each is the same
  // title as Crossref's pretty-printed one, read with the line breaks as the
  // spaces they stand for, and each was OK before the indentation was read as
  // the formula it is.
  for (const w of SPACED_SUBSCRIPTS) {
    const { title, row } = await verdictThroughLibrary(w.fields.doi);
    assert.equal(row?.verdict, 'OK', `${title}: ${row?.reason}`);
    const printed = await verdict(entry('article', w.key, { ...w.fields, title: w.openalex }));
    assert.equal(printed.verdict, 'OK', `${w.openalex}: ${printed.reason}`);
  }
});

test('Pass 1: the reason for a title that differs from a pretty-printed one shows the title on one line', async () => {
  const [w] = SPACED_SUBSCRIPTS.filter((x) => x.key === 'serhatlioglu2016');
  const r = await verdict(entry('article', w!.key, { ...w!.fields, title: w!.others[0]! }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /gives \("CO 2 laser polishing of microfluidic channels/);
});

// Royal Society of Chemistry's "Retracted Article: Novel Rh-substituted
// hexaaluminate catalysts for N\n <sub>2</sub>\n O decomposition", recorded
// live: the work is retracted, and its title has the label and a
// pretty-printed subscript in it. Crossref lists the retraction itself, so
// Pass 1 asks OpenAlex nothing about it, and there is no recording of OpenAlex.
const RETRACTED_SUBSCRIPT = {
  key: 'amrousse2016',
  fields: { author: 'Amrousse, R. and Tsutsumi, A.', year: '2016', doi: '10.1039/c5cy01380a' },
  rest: 'Novel Rh-substituted hexaaluminate catalysts for',
};

test('Pass 1: a retracted work whose title has the label and a spaced-out subscript is RETRACTED, not MIS-CITED', async () => {
  const { key, fields, rest } = RETRACTED_SUBSCRIPT;
  for (const title of [
    `${rest} N2O decomposition`, `${rest} N$_2$O decomposition`, `${rest} N 2 O decomposition`,
    `${rest} N <sub>2</sub> O decomposition`, `Retracted Article: ${rest} N2O decomposition`,
  ]) {
    const r = await verdict(entry('article', key, { ...fields, title }));
    assert.equal(r.verdict, 'RETRACTED', `${title}: ${r.reason}`);
  }
  for (const title of [`${rest} N3O decomposition`, `${rest} N$_3$O decomposition`, `${rest} NO decomposition`]) {
    const r = await verdict(entry('article', key, { ...fields, title }));
    assert.equal(r.verdict, 'MIS-CITED', `${title}: ${r.reason}`);
  }
});

test('Pass 1: the title a library stores for that retracted work, on one line, is RETRACTED, not MIS-CITED', async () => {
  const { title, row } = await verdictThroughLibrary(RETRACTED_SUBSCRIPT.fields.doi);
  assert.equal(row?.verdict, 'RETRACTED', `${title}: ${row?.reason}`);
});

test('Pass 1: a Crossref title with <i> markup matches the same title without it', async () => {
  const r = await verdict(entry('article', 'mcclelland1998', IAI));
  assert.equal(r.verdict, 'OK', r.reason);
});

test('Pass 1: a title that leaves out the subtitle is OK', async () => {
  const r = await verdict(entry('article', 'walt2011', { ...NUMPY, title: 'The NumPy Array' }));
  assert.equal(r.verdict, 'OK', r.reason);
});

// Crossref keeps many publishers' subtitles in a field of their own. This
// record is synthetic (the 10.0000 prefix is never registered): none of the
// recorded works has a non-empty Crossref `subtitle`.
const SUBTITLED = {
  author: 'Roe, Jane and Haddad, Omar',
  year: '2020',
  journal: 'Journal of Planetary Interiors',
  doi: '10.0000/pensmith-subtitle-field',
};

test('Pass 1: a subtitle Crossref keeps in its own field may be left out, but not replaced by another', async () => {
  const full = await verdict(entry('article', 'roe2020', { ...SUBTITLED, title: 'Tidal heating in icy moons: A laboratory model' }));
  assert.equal(full.verdict, 'OK', full.reason);
  const short = await verdict(entry('article', 'roe2020', { ...SUBTITLED, title: 'Tidal heating in icy moons' }));
  assert.equal(short.verdict, 'OK', short.reason);
  const other = await verdict(entry('article', 'roe2020', { ...SUBTITLED, title: 'Tidal heating in icy moons: A field survey' }));
  assert.equal(other.verdict, 'MIS-CITED', other.reason);
  assert.match(other.reason, /title is not the one Crossref gives \("Tidal heating in icy moons: A laboratory model"\)/);
});

test('Pass 1: a corporate author (Crossref lists only "The ENCODE Project Consortium") is OK', async () => {
  const r = await verdict(entry('article', 'encode2012', {
    title: 'An integrated encyclopedia of DNA elements in the human genome',
    author: '{The ENCODE Project Consortium}',
    year: '2012',
    journal: 'Nature',
    doi: '10.1038/nature11247',
  }));
  assert.equal(r.verdict, 'OK', r.reason);
});

test('Pass 1: a sibling title one word off is MIS-CITED, not OK', async () => {
  const r = await verdict(entry('article', 'walt2011', {
    ...NUMPY, title: 'The NumPy Array: A Structure for Efficient Numerical Simulation',
  }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /title/);
});

test('Pass 1: a title whose number differs ("K-13" for "K-12") is MIS-CITED', async () => {
  const r = await verdict(entry('article', 'mcclelland1998', { ...IAI, title: IAI.title.replace('K-12', 'K-13') }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
});

test('Pass 1: a year more than one off is MIS-CITED; one year off (online first) is OK', async () => {
  const wrong = await verdict(entry('article', 'walt2011', { ...NUMPY, year: '2015' }));
  assert.equal(wrong.verdict, 'MIS-CITED', wrong.reason);
  assert.match(wrong.reason, /year 2015/);
  const near = await verdict(entry('article', 'walt2011', { ...NUMPY, year: '2010' }));
  assert.equal(near.verdict, 'OK', near.reason);
});

test('Pass 1: an invented co-author is MIS-CITED', async () => {
  const r = await verdict(entry('article', 'walt2011', { ...NUMPY, author: `${NUMPY.author} and Doe, John` }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /Doe is not an author/);
});

test('Pass 1: a first author who is not the work\'s first author is MIS-CITED', async () => {
  const r = await verdict(entry('article', 'walt2011', { ...NUMPY, author: 'Varoquaux, Gaël and {van der Walt}, Stéfan' }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /first author/);
});

test('Pass 1: the wrong journal is MIS-CITED; the journal\'s abbreviation is OK', async () => {
  const wrong = await verdict(entry('article', 'walt2011', { ...NUMPY, journal: 'Nature' }));
  assert.equal(wrong.verdict, 'MIS-CITED', wrong.reason);
  assert.match(wrong.reason, /journal "Nature"/);
  const abbrev = await verdict(entry('article', 'walt2011', { ...NUMPY, journal: 'Comput. Sci. Eng.' }));
  assert.equal(abbrev.verdict, 'OK', abbrev.reason);
});

test('Pass 1: an entry with only an arXiv ID is resolved through the arXiv API', async () => {
  const r = await verdict(entry('misc', 'vaswani2017', {
    title: 'Attention Is All You Need',
    author: 'Vaswani, Ashish and Shazeer, Noam and Parmar, Niki',
    year: '2017',
    eprint: '1706.03762',
    archivePrefix: 'arXiv',
  }));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /arXiv record for arXiv:1706\.03762/);
});

test('Pass 1: an entry with only a PMID is resolved through PubMed', async () => {
  const r = await verdict(entry('article', 'encode2012', {
    title: 'An integrated encyclopedia of DNA elements in the human genome',
    author: '{ENCODE Project Consortium}',
    year: '2012',
    journal: 'Nature',
    pmid: '22955616',
  }));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /PubMed record for PMID 22955616/);
});

test('Pass 1: a book cited by ISBN is resolved through Open Library', async () => {
  const r = await verdict(entry('book', 'cormen2009', {
    title: 'Introduction to Algorithms',
    author: 'Cormen, Thomas H. and Leiserson, Charles E. and Rivest, Ronald L. and Stein, Clifford',
    year: '2009',
    publisher: 'MIT Press',
    isbn: '978-0-262-03384-8',
  }));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /Open Library record for ISBN/);
});

// Open Library's catalogue (its answers, recorded: tests/fixtures/cassettes/openlibrary/catalogue-noise.json):
// ISBN 9780387310732 is titled "Pattern Recognition and Machine Learning
// (Information Science and Statistics)" and dated "January 5, 2008", a later
// printing's; ISBN 9781482253443 has the main title "Statistical Rethinking"
// and the subtitle "A Bayesian Course with R Examples", where the book's own is
// "A Bayesian Course with Examples in R and Stan", and is dated 2015.
const BISHOP = {
  title: 'Pattern Recognition and Machine Learning',
  author: 'Bishop, Christopher M.',
  year: '2006',
  publisher: 'Springer',
  isbn: '9780387310732',
};
const MCELREATH = {
  title: 'Statistical Rethinking: A Bayesian Course with Examples in {R} and {Stan}',
  author: 'McElreath, Richard',
  year: '2016',
  publisher: 'CRC Press',
  isbn: '9781482253443',
};

test('Pass 1: a book whose Open Library title ends in its series and whose date is a later printing\'s is OK, with a note for each', async () => {
  const r = await verdict(entry('book', 'bishop2006', BISHOP));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /Open Library record for ISBN 9780387310732/);
  assert.match(r.reason, /Open Library prints the title as "Pattern Recognition and Machine Learning \(Information Science and Statistics\)"/);
  assert.match(r.reason, /Open Library's date, 2008, may be a later printing's/);
});

test('Pass 1: a book whose Open Library subtitle differs from the one its entry gives is OK when the main title is the same, with a note', async () => {
  const r = await verdict(entry('book', 'mcelreath2016', MCELREATH));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /Open Library prints the title as "Statistical Rethinking: A Bayesian Course with R Examples"/);
  assert.doesNotMatch(r.reason, /later printing/, 'the year is within one of the one Open Library gives');
});

test('Pass 1: Open Library\'s looseness stops at the work: another main title, a year after its printing, or another author is still MIS-CITED', async () => {
  const title = await verdict(entry('book', 'bishop2006', { ...BISHOP, title: 'Pattern Classification' }));
  assert.equal(title.verdict, 'MIS-CITED', title.reason);
  assert.match(title.reason, /the title is not the one Open Library gives/);
  // 2008 is the date Open Library gives, and 2009 is within a year of it; 2010 is after.
  for (const year of ['2008', '2009']) {
    const ok = await verdict(entry('book', 'bishop2006', { ...BISHOP, year }));
    assert.equal(ok.verdict, 'OK', `${year}: ${ok.reason}`);
  }
  const late = await verdict(entry('book', 'bishop2006', { ...BISHOP, year: '2010' }));
  assert.equal(late.verdict, 'MIS-CITED', late.reason);
  assert.match(late.reason, /the year 2010 is after 2008/);
  const subtitle = await verdict(entry('book', 'mcelreath2016', { ...MCELREATH, title: 'Bayesian Rethinking: A Course with Examples in R and Stan' }));
  assert.equal(subtitle.verdict, 'MIS-CITED', subtitle.reason);
  const author = await verdict(entry('book', 'bishop2006', { ...BISHOP, author: 'Hastie, Trevor' }));
  assert.equal(author.verdict, 'MIS-CITED', author.reason);
});

test('Pass 1: a book cited as another volume or edition of the title Open Library prints is MIS-CITED, and one worded otherwise with no volume in it is OK', async () => {
  for (const title of [
    'Pattern Recognition and Machine Learning: Volume 2', 'Pattern Recognition and Machine Learning: Second Edition',
    'Pattern Recognition and Machine Learning: Part II', 'Pattern Recognition and Machine Learning - 2nd ed.',
  ]) {
    const r = await verdict(entry('book', 'bishop2006', { ...BISHOP, title }));
    assert.equal(r.verdict, 'MIS-CITED', `${title}: ${r.reason}`);
    assert.match(r.reason, /the title is not the one Open Library gives/, title);
  }
  for (const title of [
    'Pattern Recognition and Machine Learning: A Course in Statistical Learning',
    'Pattern Recognition and Machine Learning (Information Science and Statistics)',
  ]) {
    const r = await verdict(entry('book', 'bishop2006', { ...BISHOP, title }));
    assert.equal(r.verdict, 'OK', `${title}: ${r.reason}`);
  }
  // A subtitle Open Library words otherwise does not make a volume of the book, and one that names a volume does.
  const rethinking = await verdict(entry('book', 'mcelreath2016', { ...MCELREATH, title: 'Statistical Rethinking: Volume 2' }));
  assert.equal(rethinking.verdict, 'MIS-CITED', rethinking.reason);
  assert.match(rethinking.reason, /the title is not the one Open Library gives/);
});

test('Pass 1: an ISBN with a wrong check digit is MIS-CITED: the entry is wrong, the book may be real', async () => {
  const r = await verdict(entry('book', 'cormen2009', {
    title: 'Introduction to Algorithms', author: 'Cormen, Thomas H.', year: '2009', isbn: '978-0-262-03384-9',
  }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /check digit/);
});

test('Pass 1: an entry with no identifier at all is UNRESOLVED (blocking), not FABRICATED', async () => {
  const r = await verdict(entry('book', 'doe2009', { title: 'A Book Without Identifiers', author: 'Doe, Jane', year: '2009' }));
  assert.equal(r.verdict, 'UNRESOLVED', r.reason);
  assert.match(r.reason, /no DOI, arXiv ID, PMID or ISBN/);
  assert.equal(r.retryable, undefined, 'verify again would only repeat it: nothing marks it as worth retrying');
});

test('Pass 1: an invented DOI next to a real arXiv ID is MIS-CITED: the reference list would print the fake DOI', async () => {
  const r = await verdict(entry('misc', 'vaswani2017', {
    title: 'Attention Is All You Need',
    author: 'Vaswani, Ashish',
    year: '2017',
    doi: '10.1038/s41586-024-99999-x',
    eprint: '1706.03762',
    archivePrefix: 'arXiv',
  }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /DOI 10\.1038\/s41586-024-99999-x is not registered/);
});

test('Pass 1: an ISBN written with a qualifier ("(hbk)") is read as the ISBN', async () => {
  const r = await verdict(entry('book', 'cormen2009', {
    title: 'Introduction to Algorithms',
    author: 'Cormen, Thomas H. and Leiserson, Charles E. and Rivest, Ronald L. and Stein, Clifford',
    year: '2009',
    isbn: '978-0-262-03384-8 (hbk), 978-0-262-53305-8 (pbk)',
  }));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /Open Library record for ISBN 978-0-262-03384-8/);
});

test('Pass 1: an ISBN field that is not an ISBN at all is not blamed on its check digit', async () => {
  const r = await verdict(entry('book', 'cormen2009', {
    title: 'Introduction to Algorithms', author: 'Cormen, Thomas H.', year: '2009', isbn: 'unknown',
  }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /unknown is not a valid ISBN/);
  assert.doesNotMatch(r.reason, /check digit/);
});

test('Pass 1: a PMID written "PMID: 22955616" is that PMID', async () => {
  const r = await verdict(entry('article', 'encode2012', {
    title: 'An integrated encyclopedia of DNA elements in the human genome',
    author: '{ENCODE Project Consortium}',
    year: '2012',
    journal: 'Nature',
    pmid: 'PMID: 22955616',
  }));
  assert.equal(r.verdict, 'OK', r.reason);
  assert.match(r.reason, /PubMed record for PMID 22955616\b/);
});

test('Pass 1: a DOI given only as a doi.org link in `url` is looked up as the DOI', async () => {
  const { title, author, year, journal } = NUMPY;
  for (const url of ['https://doi.org/10.1109/mcse.2011.37', 'http://dx.doi.org/10.1109/mcse.2011.37']) {
    const r = await verdict(entry('article', 'walt2011', { title, author, year, journal, url }));
    assert.equal(r.verdict, 'OK', `${url}: ${r.reason}`);
    assert.match(r.reason, /Crossref record for DOI 10\.1109\/mcse\.2011\.37/);
  }
});

/** A Crossref record of `title` by `authors`, for matchWork. */
const crossrefRecord = (title: string, authors: string[]): WorkRecord => ({
  registry: 'Crossref', title, authors: authors.map(nameFromDisplay), years: [], venues: [], journalArticle: false, raw: {},
});

test('matchWork: a name that starts with a comma is compared as written, not dropped', () => {
  // ", Smith" once parsed as an empty family name, which the matcher skips:
  // with no name left to compare, the author check passed. It is now a
  // display name, as the registry adapters read one.
  const match = (claimed: string, actual: string) => matchWork(
    { title: 'Attention Is All You Need', authors: [nameFromDisplay(claimed)] },
    crossrefRecord('Attention Is All You Need', [actual]),
  );
  for (const [claimed, actual] of [[', Smith', 'Jones, Bob'], [',Smith', 'Jones, Bob'], ['Jones, Bob', ', Smith']] as const) {
    const m = match(claimed, actual);
    assert.equal(m.ok, false, `${claimed} vs ${actual}: ${m.problems.join('; ')}`);
    assert.equal(m.authorScore, 0);
  }
  assert.equal(match(', Smith', ', Smith').ok, true);
});

test('matchWork: a record title labelled "RETRACTED:" does not match the title alone', () => {
  // runPass1 sets the label aside and reads it as RETRACTED
  // (tests/retraction.test.ts, tests/sources/retraction-signals.test.ts); the
  // matcher itself never treats the labelled title as the same one.
  const m = matchWork(
    { title: 'Tidal Heating in Icy Moons', authors: [nameFromDisplay('Jane Roe')] },
    crossrefRecord('RETRACTED: Tidal Heating in Icy Moons', ['Jane Roe']),
  );
  assert.equal(m.ok, false);
  assert.match(m.problems.join('; '), /the title is not the one Crossref gives \("RETRACTED: Tidal Heating in Icy Moons"\)/);
});

test('an entry whose DOI holds a control or format character is MIS-CITED, never looked up, and never OK', async () => {
  // The DOI is not well formed, so no registry is asked for it: the entry
  // is wrong, and nothing says that the work is invented.
  for (const typed of ['10.1109/mcse.2011.\u001b[2J37', '10.1109/mcse.2011.\u200b37', '10.1109/mcse.2011.37\u202e']) {
    const r = await verdict(entry('article', 'walt2011', { ...NUMPY, doi: typed }));
    assert.equal(r.verdict, 'MIS-CITED', `${JSON.stringify(typed)}: ${r.reason}`);
    assert.match(r.reason, /is not a valid DOI/);
  }
});

// BibTeX sets an accent over an i with {\'\i}, and citation-js reads that as
// the dotless i (U+0131) followed by the combining acute. A registry prints the
// accented letter, which loses its mark when the two are compared, so the
// dotless one has to become an i the same way. Díaz et al., "The global
// spectrum of plant form and function" (Nature, 2016), and the Spanish
// edition of the HFA-ESC heart-failure guideline (Revista Española de
// Cardiología, 2022), recorded 2026-12-21 (Crossref and OpenAlex); the first
// lists 35 people, and the entry names three.
test('Pass 1: a dotless i that TeX accents ({\\\'\\i}) is an i, in an author, a title and a journal', async () => {
  const diaz = (author: string) => entry('article', 'diaz2016global', {
    title: 'The global spectrum of plant form and function',
    author,
    journal: 'Nature',
    year: '2016',
    doi: '10.1038/nature16489',
  });
  for (const written of ['D{\\\'\\i}az, Sandra', 'D\\\'{\\i}az, Sandra', 'D{\\\'i}az, Sandra', 'Díaz, Sandra']) {
    const r = await verdict(diaz(`${written} and Kattge, Jens and Cornelissen, Johannes H. C.`));
    assert.equal(r.verdict, 'OK', `${written}: ${r.reason}`);
    assert.doesNotMatch(r.reason, /could not be asked/, `${written}: every lookup was recorded`);
  }
  // A different surname is still a different author.
  const dias = await verdict(diaz('Dias, Sandra and Kattge, Jens'));
  assert.equal(dias.verdict, 'MIS-CITED');
  assert.match(dias.reason, /first author Dias is not the first author Crossref lists \(Díaz\)/);

  const manito = (over: Record<string, string> = {}) => entry('article', 'manito2022', {
    title: 'Nueva gu\\\'{\\i}a de insuficiencia cardiaca de la {HFA-ESC} 2021. Un enfoque pr\\\'{a}ctico e integral',
    author: 'Manito, Nicol{\\\'a}s',
    journal: 'Revista Espa{\\~n}ola de Cardiolog{\\\'\\i}a',
    year: '2022',
    doi: '10.1016/j.recesp.2022.01.009',
    ...over,
  });
  const ok = await verdict(manito());
  assert.equal(ok.verdict, 'OK', ok.reason);
  assert.equal(ok.titleJW, 1, 'the title is the record\'s, letter for letter');
  assert.doesNotMatch(ok.reason, /could not be asked/);
  // The title spelled with a plain i was and is the same title; another guideline is not.
  assert.equal((await verdict(manito({ title: 'Nueva gu\\\'ia de insuficiencia cardiaca de la {HFA-ESC} 2021. Un enfoque pr\\\'{a}ctico e integral' }))).verdict, 'OK');
  const other = await verdict(manito({ title: 'Nueva gu\\\'{\\i}a de insuficiencia renal de la {HFA-ESC} 2021. Un enfoque pr\\\'{a}ctico e integral' }));
  assert.equal(other.verdict, 'MIS-CITED');
});

// A registry prints a surname with ß, ø, ł, đ, þ or ð, and a bibliography
// typed on a keyboard without them spells it with the letters a name is
// written with where they are missing. The record is the invented work of
// crossref/synthetic-name-letters.json: a real one (a Springer article whose
// first author is "Groß") was not recorded, because no live request is made
// here.
test('Pass 1: a surname the entry spells without ß ø æ ł đ þ ð œ is the registry\'s, in the first author and the others', async () => {
  const paper = (author: string) => entry('article', 'gross2009', {
    title: 'Reading tide tables in six languages',
    author,
    journal: 'Journal of Invented Names',
    year: '2009',
    doi: '10.0000/name-letters',
  });
  const ascii = 'Gross, Dietrich and Kjaer, Anna and Hoj, Lars and Golab, Piotr and Dokic, Milan and Thordarson, Jon and Coeur, Marie and Oye, Ingrid';
  const typed = 'Groß, Dietrich and Kjær, Anna and Høj, Lars and Gołąb, Piotr and Đokić, Milan and Þórðarson, Jón and Cœur, Marie and Øye, Ingrid';
  for (const [how, author] of [['without them', ascii], ['with them', typed]] as const) {
    const r = await verdict(paper(author));
    assert.equal(r.verdict, 'OK', `${how}: ${r.reason}`);
    assert.doesNotMatch(r.reason, /could not be asked/, `${how}: every lookup was recorded`);
    assert.equal(r.authorJW, 1, how);
  }
  // Another letter is still another author, as first author and as co-author.
  const first = await verdict(paper(ascii.replace('Gross, Dietrich', 'Gros, Dietrich')));
  assert.equal(first.verdict, 'MIS-CITED');
  assert.match(first.reason, /first author Gros is not the first author Crossref lists \(Groß\)/);
  const other = await verdict(paper(ascii.replace('Hoj, Lars', 'Hej, Lars')));
  assert.equal(other.verdict, 'MIS-CITED');
  assert.match(other.reason, /Hej is not an author/);
});

// neumark1992 is Crossref's "ILR Review", which the journal calls
// "Industrial and Labor Relations Review" in full (crossref/reconcile-works.json,
// recorded).
test('Pass 1: a journal written in full is the registry\'s name that is an acronym and a generic word (neumark1992: "ILR Review")', async () => {
  const neumark = (journal: string) => entry('article', 'neumark1992', {
    title: 'Employment Effects of Minimum and Subminimum Wages: Panel Data on State Minimum Wage Laws',
    author: 'Neumark, David and Wascher, William',
    journal,
    year: '1992',
    doi: '10.1177/001979399204600105',
  });
  for (const journal of ['Industrial and Labor Relations Review', 'ILR Review', 'Industrial \\& Labor Relations Review']) {
    const r = await verdict(neumark(journal));
    assert.equal(r.verdict, 'OK', `${journal}: ${r.reason}`);
    assert.doesNotMatch(r.reason, /could not be asked/, journal);
  }
  const wrong = await verdict(neumark('Journal of Labor Economics'));
  assert.equal(wrong.verdict, 'MIS-CITED');
  assert.match(wrong.reason, /the journal "Journal of Labor Economics" is not "ILR Review"/);
});

// The titles INSPIRE exports with TeX math in them. citation-js reads a formula
// in a title as it can ("\Lambda_b^0 \to J/\psi K^- p" becomes
// "Λ<sub>b</sub>⁰ \to J/ψK⁻ p", "$\sqrt{s}=7$" becomes "\sqrts=7", and the
// subscript in "B^0_s" becomes "ₚ"), and Crossref prints the same formulas in
// MathML or in plain text with Unicode symbols. The records are Nature's two
// (crossref/pass1-author-lists.json, recorded live) and the American Physical
// Society's pentaquark letter, whose MathML title is the synthetic
// crossref/synthetic-pentaquark-mathml.json: no live request is made here, so
// its nesting is the publisher's shape as recorded for a sibling letter
// (pass1-mathml-title.json), not a recording of this one.
const MATH_TITLES = [
  {
    key: 'LHCb:2015yax',
    fields: {
      author: 'Aaij, R. and Adeva, B. and Adinolfi, M. and others', collaboration: 'LHCb', journal: 'Phys. Rev. Lett.',
      year: '2015', doi: '10.1103/PhysRevLett.115.072001', eprint: '1507.03414', archivePrefix: 'arXiv',
    },
    title: String.raw`{Observation of $J/\psi p$ Resonances Consistent with Pentaquark States in $\Lambda_b^0 \to J/\psi K^- p$ Decays}`,
    // The same title typed another way, and each a different title.
    same: [
      String.raw`{Observation of $J/\psi\, p$ Resonances Consistent with Pentaquark States in $\Lambda^0_b\rightarrow J/\psi K^{-} p$ Decays}`,
      String.raw`Observation of $J/\psi p$ Resonances Consistent with Pentaquark States in $\Lambda_{b}^{0} \to J/\psi K^- p$ Decays`,
      // A script whose argument is a command, the way CMS and LHCb type a particle in INSPIRE.
      String.raw`{Observation of $J/\psi p$ Resonances Consistent with Pentaquark States in $\Lambda^0_\mathrm{b}\to J/\psi K^-p$ Decays}`,
      String.raw`{Observation of $J/\psi p$ Resonances Consistent with Pentaquark States in $\Lambda_\mathrm{b}^0 \to J/\psi K^- p$ Decays}`,
    ],
    others: [
      String.raw`{Observation of $J/\psi p$ Resonances Consistent with Pentaquark States in $\Lambda_b^0 \to J/\psi \pi^- p$ Decays}`,
      String.raw`{Observation of $J/\psi p$ Resonances Consistent with Pentaquark States in $\Lambda_b^0 \to J/\psi K^- \Lambda$ Decays}`,
      String.raw`{Observation of $\Upsilon p$ Resonances Consistent with Pentaquark States in $\Lambda_b^0 \to J/\psi K^- p$ Decays}`,
      String.raw`{Observation of $J/\psi p$ Resonances Consistent with Pentaquark States in $\Lambda_c^0 \to J/\psi K^- p$ Decays}`,
    ],
  },
  {
    key: 'ATLAS:2011zrx',
    fields: {
      author: 'Aad, G. and others', collaboration: 'ATLAS', journal: 'Nature Commun.', year: '2011',
      doi: '10.1038/ncomms1472', eprint: '1104.0326', archivePrefix: 'arXiv',
    },
    title: String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7$ TeV with the ATLAS Detector}`,
    same: [
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt s = 7$ TeV with the ATLAS Detector}`,
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7\,\mathrm{TeV}$ with the ATLAS Detector}`,
      // A tie before the unit, as a physicist types it.
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7~\mathrm{TeV}$ with the ATLAS Detector}`,
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s} = 7 \mathrm{~TeV}$ with the ATLAS Detector}`,
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7$~TeV with the ATLAS Detector}`,
      // LaTeX's own inline-math delimiters, and a title a BibTeX tool wrapped inside its formula.
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at \(\sqrt{s}=7\) TeV with the ATLAS Detector}`,
      '{Measurement of the Inelastic Proton-Proton Cross-Section at $\\sqrt{s}\n =7$ TeV with the ATLAS Detector}',
    ],
    others: [
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=8$ TeV with the ATLAS Detector}`,
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=7$ TeV with the CMS Detector}`,
      String.raw`{Measurement of the Inelastic Proton-Proton Cross-Section at $\sqrt{s}=13$ TeV with the ATLAS Detector}`,
    ],
  },
  {
    key: 'nature14474',
    fields: { author: '{CMS Collaboration} and {LHCb Collaboration}', journal: 'Nature', year: '2015', doi: '10.1038/nature14474' },
    title: String.raw`{Observation of the rare $B^0_s\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data}`,
    same: [
      String.raw`{Observation of the rare $B_s^0 \to \mu^+ \mu^-$ decay from the combined analysis of CMS and LHCb data}`,
      '{Observation of the rare ${B}^{0}_{s}\\rightarrow\\mu^{+}\\mu^{-}$ decay from the combined analysis of CMS and LHCb data}',
      // CMS's house style sets the particle's name in roman, and the script's argument is the command.
      String.raw`{Observation of the rare $\mathrm{B}^0_\mathrm{s}\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data}`,
      String.raw`{Observation of the rare $\mathrm{B}_\mathrm{s}^0\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data}`,
    ],
    others: [
      String.raw`{Observation of the rare $B^0\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data}`,
      String.raw`{Observation of the rare $B^0_d\to\mu^+\mu^-$ decay from the combined analysis of CMS and LHCb data}`,
      String.raw`{Observation of the rare $B^0_s\to\mu^+ e^-$ decay from the combined analysis of CMS and LHCb data}`,
    ],
  },
] as const;

test('Pass 1: a title with TeX math in it is the registry\'s, however the registry prints the formula', async () => {
  const wrong: string[] = [];
  for (const w of MATH_TITLES) {
    for (const title of [w.title, ...w.same]) {
      const r = await verdict(entry('article', w.key, { ...w.fields, title }));
      if (r.verdict !== 'OK' || r.titleJW !== 1) wrong.push(`${w.key}: ${title}: ${r.verdict} ${r.titleJW}: ${r.reason}`);
    }
  }
  assert.deepEqual(wrong, []);
});

// INSPIRE exports a preprint that has no DOI yet with its eprint only, and
// arXiv prints the formula in its own plain TeX: "at sqrt{s}=7 TeV".
test('Pass 1: an entry cited by its arXiv eprint only is the arXiv title, however it types the root', async () => {
  const fields = { author: 'Aad, G. and others', collaboration: 'ATLAS', year: '2011', eprint: '1104.0326', archivePrefix: 'arXiv' };
  const typed = (formula: string): string => `{Measurement of the Inelastic Proton-Proton Cross-Section at ${formula} TeV with the ATLAS Detector}`;
  const wrong: string[] = [];
  for (const formula of [
    String.raw`$\sqrt{s}=7$`, String.raw`$\sqrt{s} = 7$`, String.raw`$\sqrt s=7$`, String.raw`\(\sqrt{s}=7\)`,
    'sqrt{s}=7', 'sqrt(s)=7', '√s=7', String.raw`$\sqrt{s}\,{=}\,7$`,
  ]) {
    const r = await verdict(entry('article', 'ATLAS:2011zrx', { ...fields, title: typed(formula) }));
    if (r.verdict !== 'OK' || r.titleJW !== 1) wrong.push(`${formula}: ${r.verdict} ${r.titleJW}: ${r.reason}`);
  }
  assert.deepEqual(wrong, []);
  for (const formula of [String.raw`$\sqrt{s}=8$`, String.raw`$\sqrt{s}=13$`, String.raw`$\sqrt{s}=70$`, 'sqrt{s}=8']) {
    const r = await verdict(entry('article', 'ATLAS:2011zrx', { ...fields, title: typed(formula) }));
    assert.equal(r.verdict, 'MIS-CITED', `${formula}: ${r.reason}`);
    assert.match(r.reason, /title is not the one arXiv gives/, formula);
  }
});

test('Pass 1: a title whose formula differs from the record\'s stays MIS-CITED, as sibling papers differ only in their math', async () => {
  for (const w of MATH_TITLES) {
    for (const title of w.others) {
      const r = await verdict(entry('article', w.key, { ...w.fields, title }));
      assert.equal(r.verdict, 'MIS-CITED', `${w.key}: ${title}: ${r.reason}`);
      assert.match(r.reason, /title is not the one (?:Crossref|arXiv) gives/, `${w.key}: ${title}`);
    }
  }
});

test('Pass 1: the reason for a title that differs from a MathML one reads the formula as it prints', async () => {
  const w = MATH_TITLES[0];
  const r = await verdict(entry('article', w.key, { ...w.fields, title: w.others[0] }));
  assert.equal(r.verdict, 'MIS-CITED', r.reason);
  assert.match(r.reason, /\("Observation of J\/ψp Resonances Consistent with Pentaquark States in Λb0→J\/ψK−p Decays"\)/);
});

test('Pass 1: the title a library stores for a work whose title holds MathML, or OpenAlex prints for it, is OK', async () => {
  // The library keeps the registry's title on one line with its MathML tags
  // (the formula in one run, or with each element on its own as OpenAlex
  // prints it), and an entry that copied either one is the work's entry.
  for (const doi of ['10.1103/physrevlett.114.191803', '10.1103/PhysRevLett.115.072001']) {
    const { title, row } = await verdictThroughLibrary(doi);
    assert.match(title, /<mml:math/, 'the library keeps the formula as the registry sent it');
    assert.equal(row?.verdict, 'OK', `${doi}: ${row?.reason}`);
  }
  const lhcb = MATH_TITLES[0];
  for (const title of [
    'Observation of J / ψ p Resonances Consistent with Pentaquark States in Λ b 0 → J / ψ K − p Decays',
    'Observation of J/ψ p Resonances Consistent with Pentaquark States in Λ b 0 → J/ψ K − p Decays',
    'Observation of J/ψp Resonances Consistent with Pentaquark States in Λb0→J/ψK−p Decays',
    'Observation of J/ψp Resonances Consistent with Pentaquark States in Λb⁰→J/ψK⁻p Decays',
  ]) {
    const r = await verdict(entry('article', lhcb.key, { ...lhcb.fields, title }));
    assert.equal(r.verdict, 'OK', `${title}: ${r.reason}`);
  }
});

// Two dollars that are money are a formula to the TeX reader as soon as a
// character TeX reads (a brace, an accent, a backslash) stands between them,
// and the reader then sets the span as math, which has no spaces. citation-js
// reads the same title as plain text, so an entry that was the registry's
// before the TeX reader is the registry's after it, under whichever reading
// matches. The record is the invented work of
// crossref/synthetic-dollar-title.json: "The $100 Laptop & Müller in US$ terms".
const DOLLAR_TITLE = {
  key: 'laptop2009',
  fields: { author: 'Reader, Anna', journal: 'Journal of Invented Names', year: '2009', doi: '10.0000/dollar-title' },
};

test('Pass 1: a title whose dollars are money is the registry\'s however its braces, accents and ampersand are typed', async () => {
  const wrong: string[] = [];
  for (const title of [
    String.raw`The $100 Laptop and Müller in US$ terms`,
    String.raw`The $100 Laptop \& Müller in US$ terms`,
    String.raw`The $100 Laptop and M{\"u}ller in US$ terms`,
    String.raw`The $100 {Laptop} and Müller in US$ terms`,
    String.raw`The \$100 {Laptop} \& M{\"u}ller in US\$ terms`,
  ]) {
    const r = await verdict(entry('article', DOLLAR_TITLE.key, { ...DOLLAR_TITLE.fields, title }));
    if (r.verdict !== 'OK' || r.titleJW !== 1) wrong.push(`${title}: ${r.verdict} ${r.titleJW}: ${r.reason}`);
  }
  assert.deepEqual(wrong, []);
});

test('Pass 1: a different title with the same dollars and TeX characters stays MIS-CITED', async () => {
  for (const title of [
    String.raw`The $100 Desktop and Müller in US$ terms`,
    String.raw`The $200 {Laptop} and Müller in US$ terms`,
    String.raw`The $100 {Laptop} \& M{\"u}ller in EU$ terms`,
    String.raw`The $100 {Laptop} and Schmidt in US$ terms`,
    String.raw`The $100 Laptop \& Müller in US$ prices`,
  ]) {
    const r = await verdict(entry('article', DOLLAR_TITLE.key, { ...DOLLAR_TITLE.fields, title }));
    assert.equal(r.verdict, 'MIS-CITED', `${title}: ${r.reason}`);
    assert.match(r.reason, /title is not the one Crossref gives/, title);
  }
});

test('Pass 1: the claimed title of an entry with TeX math keeps the accents and braces of its text, and falls back to citation-js when the field cannot be read again', async () => {
  const claimedTitle = async (title: string): Promise<string> => {
    const bib = await parseBibForPass1(entry('article', 'k', { title, author: 'Aaij, R.', year: '2015' }));
    return (await claimedFromEntry(bib.entries.get('k')!, bib.fields.get('k'))).title;
  };
  // The accents of text mode are citation-js's, the formulas the reader's.
  assert.equal(await claimedTitle(String.raw`{Caf\'e et {\"u}ber: $\Lambda_b^0 \to J/\psi K^- p$ and $\sqrt{s}=7$ TeV}`),
    'Café et über: Λb0→J/ψK-p and √s=7 TeV');
  assert.equal(await claimedTitle(String.raw`Costs of \$5 and $B^0_s$ decays`), 'Costs of $5 and Bs0 decays');
  // With no formula that holds TeX, the title is the one citation-js gives, as it always was.
  const cslTitle = async (title: string): Promise<unknown> =>
    (await parseBibForPass1(entry('article', 'k', { title, author: 'Aaij, R.' }))).entries.get('k')!['title'];
  for (const title of [String.raw`Caf\'e at $5 to $10 and $x$`, 'Plain title']) {
    assert.equal(await claimedTitle(title), await cslTitle(title), title);
  }
  // A field that cannot be read again once its formulas are read (a brace the formula left open) leaves the entry's title.
  const bib = await parseBibForPass1(entry('article', 'k', { title: 'Plain title', author: 'Aaij, R.' }));
  const held = await claimedFromEntry(bib.entries.get('k')!, { title: String.raw`$\alpha$ {` });
  assert.equal(held.title, 'Plain title');
});
