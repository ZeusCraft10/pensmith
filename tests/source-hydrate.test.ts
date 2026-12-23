// tests/source-hydrate.test.ts — which work a PDF's first page names as its own.
//
// A first page can print a cited work's DOI and title. hydrateFromText takes
// a printed DOI only when its work's title is printed where the paper's own
// title is: in the title block, before the abstract and before any reference
// list, with the work's authors named in the lines after it. It used to miss
// the abstract when it was labelled "Summary" or "a b s t r a c t", the
// reference list under headings such as "Notes" or "Références", and to take
// the title from anywhere in the first 30 lines. It then missed a byline
// whose names carry affiliation marks ("Walt1", "Walt¹", "Walta,∗") or that
// is printed above the title, and took a cited title with its byline below
// the PDF's own title and text. The fix for that refused papers with a
// notice or a running head above their title, took a reference set authors
// first for a byline above a title, and read "Cheng," as "Chen". Its fix
// then took a cited title below the PDF's own title whenever the PDF's
// byline did not read as names, and took the first of two works sharing a
// title. Each case runs on the recorded Crossref and arXiv answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hydrateFromPage, hydrateFromText, pdfIdentity, titleSearches } from '../bin/lib/source-hydrate.js';
import { notText } from './lib/not-text.js';
import { opening, SOIL_PAGE } from './lib/pdf-openings.js';

const TITLE = 'Attention Is All You Need';
const AUTHORS = 'Ashish Vaswani, Noam Shazeer, Niki Parmar';
const CITED = 'The NumPy Array: A Structure for Efficient Numerical Computation';
const CITED_BYLINE = 'S. van der Walt, S. C. Colbert, G. Varoquaux. doi:10.1109/MCSE.2011.37';

async function workOf(lines: string[]): Promise<string> {
  const r = await hydrateFromText(lines.join('\n'));
  return r.kind === 'found' ? r.candidate.title : `(${r.kind})`;
}

for (const heading of [
  'References and Notes', 'Notes and References', 'Notes', 'NOTES', 'Endnotes', 'Literatur', 'Literaturverzeichnis',
  'Références', 'Références', 'Referencias', 'Bibliografía', '4 Notes',
]) {
  test(`a cited work listed under "${heading}" is not taken for the PDF's own`, async () => {
    // The cited title, then its authors and DOI, as a reference list sets them.
    assert.doesNotMatch(await workOf([TITLE, AUTHORS, heading, CITED, CITED_BYLINE]), /NumPy/);
  });
}

for (const label of ['Summary', 'SUMMARY', 'a b s t r a c t', 'A B S T R A C T']) {
  test(`an abstract labelled "${label}" ends the title block`, async () => {
    const lines = [TITLE, AUTHORS, `${label} We build on earlier work on array computing, in particular:`, CITED, CITED_BYLINE];
    assert.doesNotMatch(await workOf(lines), /NumPy/);
    assert.doesNotMatch(await workOf([TITLE, AUTHORS, label, 'We build on earlier work on array computing, in particular:', CITED, CITED_BYLINE]), /NumPy/);
  });
}

test('a printed DOI is taken when its title heads the page and its authors follow', async () => {
  assert.match(await workOf([CITED, 'Stefan van der Walt, S. Chris Colbert and Gael Varoquaux', 'doi:10.1109/MCSE.2011.37']), /NumPy/);
  // Journal furniture and an article-type label above the title.
  assert.match(
    await workOf(['Computing in Science & Engineering, vol. 13', 'SCIENTIFIC PROGRAMMING', CITED, 'Stefan van der Walt, S. Chris Colbert and Gael Varoquaux', 'Summary In the Python world, NumPy arrays are the standard.', 'doi:10.1109/MCSE.2011.37']),
    /NumPy/,
  );
});

test('a cited title in the body, not followed by its authors, is not the PDF\'s own, whatever its DOI says', async () => {
  assert.doesNotMatch(await workOf([TITLE, AUTHORS, 'We build on earlier work on array computing, in particular:', CITED, 'doi:10.1109/MCSE.2011.37']), /NumPy/);
});

for (const [kind, byline] of [
  ['digits', 'Stefan van der Walt1, S. Chris Colbert2 and Gael Varoquaux3'],
  ['superscripts', 'Stefan van der Walt¹, S. Chris Colbert² and Gael Varoquaux³'],
  ['symbols', 'Stefan van der Walt*, S. Chris Colbert† and Gael Varoquaux‡'],
  ['letters set against the name', 'Stefan van der Walta,∗, S. Chris Colbertb, Gael Varoquauxc'],
  ['a letter at the line\'s end', 'Gael Varoquauxc'],
] as const) {
  test(`a byline whose names carry affiliation marks (${kind}) names the paper's authors`, async () => {
    assert.match(await workOf([CITED, byline, 'doi:10.1109/MCSE.2011.37']), /NumPy/);
  });
}

test('a byline printed above the title names the paper\'s authors', async () => {
  assert.match(await workOf(['Stefan van der Walt, S. Chris Colbert and Gael Varoquaux', CITED, 'doi:10.1109/MCSE.2011.37']), /NumPy/);
  assert.match(await workOf(['Stefan van der Walt1, S. Chris Colbert2 and', 'Gael Varoquaux3', CITED, 'doi:10.1109/MCSE.2011.37']), /NumPy/);
});

test('a first page with the journal\'s furniture above the title is the work it names', async () => {
  assert.match(
    await workOf([
      'Computing in Science & Engineering 13 (2011) 22–30',
      'Contents lists available at ScienceDirect',
      'Computing in Science & Engineering',
      'journal homepage: www.computer.org/cise',
      CITED,
      'Stefan van der Walta,∗, S. Chris Colbertb, Gael Varoquauxc',
      'a b s t r a c t',
      'In the Python world, NumPy arrays are the standard representation for numerical data.',
      'doi:10.1109/MCSE.2011.37',
    ]),
    /NumPy/,
  );
  assert.match(await workOf(['Published as a conference paper at ICLR 2019', CITED, 'Stefan van der Walt, S. Chris Colbert and Gael Varoquaux', 'doi:10.1109/MCSE.2011.37']), /NumPy/);
});

test('a cited title with its byline, below the PDF\'s own title, byline and text, is not the PDF\'s own', async () => {
  // Erratum and commentary first pages set the work they discuss this way.
  const byline = 'S. van der Walt, S. C. Colbert, G. Varoquaux';
  assert.doesNotMatch(await workOf([TITLE, AUTHORS, 'We build on earlier work on array computing, in particular:', CITED, byline, 'doi:10.1109/MCSE.2011.37']), /NumPy/);
  assert.doesNotMatch(
    await workOf([TITLE, AUTHORS, 'We build on earlier work on array computing.', 'See also', CITED, 'van der Walt, Colbert, Varoquaux (2011)', 'https://doi.org/10.1109/MCSE.2011.37']),
    /NumPy/,
  );
  // A byline of the cited work's authors above it does not make it the PDF's own when its own title comes first.
  assert.doesNotMatch(await workOf([TITLE, AUTHORS, 'We build on the work of', 'S. van der Walt, S. C. Colbert and G. Varoquaux:', CITED, 'doi:10.1109/MCSE.2011.37']), /NumPy/);
});

test('a notice about a work (an erratum, a comment, a reply) is not that work', async () => {
  const byline = 'Stefan van der Walt, S. Chris Colbert and Gael Varoquaux';
  for (const label of ['ERRATUM', 'Erratum', 'Corrigendum', 'Correction', 'Comment on', 'Reply to', 'Retraction', 'Expression of Concern']) {
    assert.doesNotMatch(await workOf([label, CITED, byline, 'doi:10.1109/MCSE.2011.37']), /NumPy/, label);
  }
  assert.doesNotMatch(await workOf(['Comment on van der Walt et al.', CITED, byline, 'John Roe', 'doi:10.1109/MCSE.2011.37']), /NumPy/);
});

test('a work with no personal author is the PDF\'s own only when its title is the first title line', async () => {
  const encode = 'An integrated encyclopedia of DNA elements in the human genome';
  const doi = 'doi:10.1038/nature11247';
  assert.match(await workOf(['Nature 489 (2012) 57–74', encode, 'The ENCODE Project Consortium', doi]), /encyclopedia/);
  assert.doesNotMatch(await workOf(['Erratum', encode, 'The ENCODE Project Consortium', doi]), /encyclopedia/);
  assert.doesNotMatch(await workOf(['Deep Nets', 'Jane Roe', encode, doi]), /encyclopedia/);
});

// What sits above a paper's own title is often not a label: a permission
// notice, a template's header, a journal's running head. Requiring every line
// above the title to be furniture or a short label refused the arXiv PDF of
// "Attention Is All You Need" and the papers below, each of which prints its
// own identifier. Only positive evidence that another work heads the PDF (a
// notice, or a title with a byline of other people) refuses it.
const OWN_BYLINE = 'Stefan van der Walt, S. Chris Colbert and Gael Varoquaux';
const NUMPY_DOI = 'doi:10.1109/MCSE.2011.37';

test('the arXiv PDF of "Attention Is All You Need", with Google\'s permission notice above its title, is that paper', async () => {
  // The first page as pdf.js reads it: one author per line, each with a mark
  // on the next line, an affiliation and an email; arXiv's stamp comes later.
  const lines = [
    'Provided proper attribution is provided, Google hereby grants permission to',
    'reproduce the tables and figures in this paper solely for use in journalistic or',
    'scholarly works.',
    TITLE,
    'Ashish Vaswani', '∗', 'Google Brain', 'avaswani@google.com',
    'Noam Shazeer', '∗', 'Google Brain', 'noam@google.com',
    'Niki Parmar', '∗', 'Google Research', 'nikip@google.com',
    'Jakob Uszkoreit', '∗', 'Google Research', 'usz@google.com',
    'Abstract',
    'The dominant sequence transduction models are based on complex recurrent or',
    'convolutional neural networks that include an encoder and a decoder.',
    'arXiv:1706.03762v7 [cs.CL] 2 Aug 2023',
  ];
  const r = await hydrateFromText(lines.join('\n'));
  assert.equal(r.kind, 'found', JSON.stringify(r));
  assert.equal(r.kind === 'found' && r.candidate.title, TITLE);
  assert.match(r.kind === 'found' ? r.via : '', /arXiv ID printed in the PDF \(1706\.03762\)/);
});

for (const [name, header] of [
  ['the Springer svjour3 template header', ['Noname manuscript No.', '(will be inserted by the editor)']],
  ['the AASTeX template header', ['Draft version February 1, 2022', 'Typeset using LATEX twocolumn style in AASTeX631']],
  ['a journal running head', ['IEEE Transactions on Pattern Analysis and Machine Intelligence']],
  ['a running head with its page count', ['Behavioral and Brain Sciences (2017), Page 1 of 72']],
  ['a journal name', ['Current Directions in Psychological Science']],
  ['a special-issue line', ['Special Issue: Python for Scientific Computing']],
  ['a special-issue sentence', ['This article is part of the special issue on Python for scientific computing']],
  ['a retraction stamp on the work itself', ['RETRACTED ARTICLE']],
  ['two labels', ['Research Article', 'Open Access']],
  ['a label and a licence', ['Research Article', 'Open Access', 'CC BY 4.0']],
  ['Physical Review\'s labels', ['PHYSICAL REVIEW LETTERS 120, 123456 (2018)', 'Featured in Physics', 'Editors\' Suggestion']],
] as const) {
  test(`a paper with ${name} above its title is the work its printed DOI names`, async () => {
    const byline = name.startsWith('the Springer') ? 'Stefan van der Walt · S. Chris Colbert · Gael Varoquaux' : OWN_BYLINE;
    assert.match(await workOf([...header, CITED, byline, NUMPY_DOI]), /NumPy/);
  });
}

test('another work\'s title and byline above a cited title still refuse it, however short or capitalised', async () => {
  const cited = 'S. van der Walt, S. C. Colbert, G. Varoquaux';
  // A short title and a one-author byline.
  assert.doesNotMatch(await workOf(['Deep Nets', 'Jane Roe', CITED, cited, NUMPY_DOI]), /NumPy/);
  // An all-capitals title and byline.
  assert.doesNotMatch(await workOf(['ATTENTION IS ALL YOU NEED', 'ASHISH VASWANI, NOAM SHAZEER, NIKI PARMAR', CITED, cited, NUMPY_DOI]), /NumPy/);
  // One author per line, as pdf.js reads the arXiv PDF.
  assert.doesNotMatch(await workOf([TITLE, 'Ashish Vaswani', '∗', 'Google Brain', CITED, cited, NUMPY_DOI]), /NumPy/);
  // A byline that names one of the cited work's authors among others.
  assert.doesNotMatch(await workOf(['Deep Learning for Arrays', 'Stefan van der Walt and John Roe', 'We build on', CITED, cited, NUMPY_DOI]), /NumPy/);
});

test('a refusal does not say a printed DOI names another work when the PDF prints that work\'s title', async () => {
  const r = await hydrateFromText([TITLE, AUTHORS, 'We build on earlier work on array computing, in particular:', CITED, 'S. van der Walt, S. C. Colbert, G. Varoquaux', NUMPY_DOI].join('\n'));
  assert.equal(r.kind, 'none');
  const reason = r.kind === 'none' ? r.reason : '';
  assert.doesNotMatch(reason, /names another work/, reason);
  assert.match(reason, /DOI 10\.1109\/mcse\.2011\.37 names "The NumPy Array[^"]*", whose title the PDF prints but not as its own/, reason);
});

// A reference in the authors-first form ("[1] S. van der Walt, ...", then
// the title, then the venue) has the shape of a byline above a title.
test('a reference entry set authors first is not a byline above the title', async () => {
  const ref = 'S. van der Walt, S. C. Colbert, G. Varoquaux.';
  assert.doesNotMatch(await workOf(['Deep Nets', 'Jane Roe', 'Works Consulted', `[1] ${ref}`, CITED, NUMPY_DOI]), /NumPy/);
  assert.doesNotMatch(await workOf(['ATTENTION IS ALL YOU NEED', 'ASHISH VASWANI, NOAM SHAZEER, NIKI PARMAR', ref, CITED, NUMPY_DOI]), /NumPy/);
  assert.doesNotMatch(await workOf(['Deep Nets', 'Jane Roe', ref, CITED, 'Computing in Science & Engineering 13(2), 2011. doi:10.1109/MCSE.2011.37']), /NumPy/);
  assert.doesNotMatch(await workOf([`[1] ${ref}`, CITED, NUMPY_DOI]), /NumPy/);
  assert.doesNotMatch(await workOf([ref, CITED, 'Computing in Science & Engineering 13(2), 2011. doi:10.1109/MCSE.2011.37']), /NumPy/);
});

test('a book review or an obituary is not the work it names', async () => {
  for (const label of ['Book Review', 'BOOK REVIEWS', 'News & Views', 'In Memoriam']) {
    assert.doesNotMatch(await workOf([label, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, label);
  }
});

// Four works share a title (synthetic records, 10.0000 test prefix), each
// with Ruiz: one by Chen, one by Cheng, one by Hann and one by Hanna. Reading
// "Cheng," as "Chen", or "Hanna," as "Hann", plus an affiliation letter would
// name both authors of two of them.
test('a family name is not read as a shorter one, so a shared title goes to the work whose authors the PDF names', async () => {
  const doiOf = async (lines: string[]): Promise<string> => {
    const r = await hydrateFromText(lines.join('\n'));
    return r.kind === 'found' ? (r.candidate.doi ?? '') : `(${r.kind})`;
  };
  const title = 'Graph signals on sparse sensor networks';
  assert.equal(await doiOf([title, 'Wei Cheng, Ana Ruiz', 'Abstract We sample graph signals.']), '10.0000/pensmith-shared-title-cheng');
  assert.equal(await doiOf([title, 'Ana Ruiz', 'Abstract We extend the sampling of Cheng, Ruiz and others.']), '10.0000/pensmith-shared-title-cheng');
  // A word in the text below the byline is read as it is printed.
  assert.equal(await doiOf([title, 'Ana Ruiz', 'Abstract We extend the sampling of Hanna, Ruiz and others.']), '10.0000/pensmith-shared-title-hanna');
  // An affiliation letter set against a name in the byline still names its author.
  assert.equal(await doiOf([title, 'Li Chena,∗, Ana Ruizb', 'Abstract We sample graph signals.']), '10.0000/pensmith-shared-title-chen');
});

// A first page can set a cited work's title, byline and DOI below its own
// title and byline. That used to be refused only when the PDF's own byline
// read as names, and many real bylines do not: an initial, an affiliation on
// the line, an email, "by", a degree, non-Latin names, names run together by
// pdf.js. So a line above the title that could be a title counts against it
// unless it is page furniture, prose or the work's own byline.
const OWN_TITLE = 'Some Remarks on Array Computing in Python';
const CITED_AUTHORS = 'S. van der Walt, S. C. Colbert, G. Varoquaux';

for (const byline of [
  ['J. Roe'],
  ['John Roe, University of Somewhere'],
  ['John Roe (University of Somewhere)'],
  ['John Roe∗ Google Brain jroe@google.com'],
  ['by John Roe'],
  ['John Roe, Ph.D.'],
  ['王 伟'],
  ['John Roe Jane Doe Max Mustermann Erika Musterfrau'],
  ['John Roe, Editor-in-Chief, Department of Physics, University of Somewhere'],
  ['Jane Roe, Editor-in-Chief', 'Department of Physics, University of Somewhere'],
]) {
  test(`a cited title below the PDF's own title and the byline "${byline.join(' / ')}" is not the PDF's own`, async () => {
    assert.doesNotMatch(await workOf([OWN_TITLE, ...byline, CITED, CITED_AUTHORS, NUMPY_DOI]), /NumPy/);
  });
}

test('a cited title below a sentence heading that names its authors is not the PDF\'s own', async () => {
  assert.doesNotMatch(await workOf(['A comment on the paper by van der Walt and colleagues in this issue', CITED, CITED_AUTHORS, NUMPY_DOI]), /NumPy/);
});

test('a PDF whose identity is in doubt is refused with the command that adds it by its DOI', async () => {
  const r = await hydrateFromText([OWN_TITLE, 'J. Roe', CITED, CITED_AUTHORS, NUMPY_DOI].join('\n'));
  assert.equal(r.kind, 'none');
  assert.match(r.kind === 'none' ? r.reason : '', /pensmith add <doi>/);
});

test('a correction, an editor\'s note, a review or a withdrawal notice is not the work it names', async () => {
  for (const label of ['Author Correction', 'Publisher Correction', 'Editor\'s Note', 'Editors’ Note', 'Review of', 'Withdrawal Notice', 'Withdrawal']) {
    assert.doesNotMatch(await workOf([label, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, label);
  }
});

test('a supplement or an appendix that reprints a work\'s title and byline is not that work', async () => {
  for (const heading of [
    'Online Supplement', 'Data Supplement', 'Online Data Supplement', 'Supplementary Data', 'Supplement', 'Supplementary Materials for', 'Supporting Information',
    'Supplementary Online Content', 'Supplementary Figures and Tables',
    // A heading whose line ends in "to", with the title on the next line.
    'Supplement to', 'Online Appendix to', 'Appendix to', 'Supplementary Material to', 'Online Appendix to Accompany',
  ]) {
    assert.doesNotMatch(await workOf([heading, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, heading);
  }
});

test('a commentary that reprints a work\'s title and authors under its own is not that work', async () => {
  for (const heading of [
    'A commentary on', 'A Commentary on', 'A reply to', 'A response to', 'In reply to', `Commentary: ${CITED}`, `Response: Commentary: ${CITED}`,
    'Discussion of', 'Invited commentary on', 'Authors\' reply to', 'Author’s response to', 'Re:', `Re: ${CITED}`, 'Commentary regarding', 'Rejoinder to',
  ]) {
    assert.doesNotMatch(await workOf([heading, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, heading);
  }
});

// A journal's banner, or a first page's footnote that the supplementary
// material is online, is not a supplement's heading.
test('a line above the title that only starts like a supplement\'s heading does not refuse the work', async () => {
  for (const above of [
    'Supplement to Computing in Science & Engineering',
    'Supplement to Volume 13',
    'Supplementary Information: The online version contains supplementary material available at https://doi.org/10.1109/MCSE.2011.37.',
    'Electronic supplementary material: The online version of this article (https://doi.org/10.1109/MCSE.2011.37) contains supplementary material.',
    'Supplementary material for this article can be found online.',
  ]) {
    assert.match(await workOf([above, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, above);
  }
});

test('a label above a byline printed above the title does not hide the paper\'s authors', async () => {
  for (const label of [['Research Article'], ['Open Access'], ['Research Article', 'Open Access']]) {
    assert.match(await workOf([...label, OWN_BYLINE, CITED, NUMPY_DOI]), /NumPy/, label.join(' / '));
  }
  // Another work's title is still not a label.
  assert.doesNotMatch(await workOf(['Deep Nets for Arrays', OWN_BYLINE, CITED, NUMPY_DOI]), /NumPy/);
});

// Synthetic records (10.0000 test prefix) by Wei Liu and Jun Zhu, and by Jun
// Li and Wei Xu: family names of three and two letters, which an Elsevier
// byline sets with an affiliation letter against them ("Liua,∗", "Lia,∗").
test('a byline whose short family names carry affiliation letters names the paper\'s authors', async () => {
  const lines = ['Sampling graph signals on sensor networks', 'Wei Liua,∗, Jun Zhub', 'doi:10.0000/pensmith-short-family-names'];
  assert.equal(await workOf(lines), 'Sampling graph signals on sensor networks');
  const twoLetters = ['Sparse coding of graph signals on sensor arrays', 'Jun Lia,∗, Wei Xub', 'doi:10.0000/pensmith-two-letter-family-names'];
  assert.equal(await workOf(twoLetters), 'Sparse coding of graph signals on sensor arrays');
});

test('works sharing a title whose authors the PDF names equally are refused, not decided by the order of the hits', async () => {
  const r = await hydrateFromText(['Graph signals on sparse sensor networks', 'Ana Ruiz', 'Abstract We sample graph signals.'].join('\n'));
  assert.equal(r.kind, 'none', JSON.stringify(r.kind === 'found' ? r.candidate.doi : r));
  assert.match(r.kind === 'none' ? r.reason : '', /pensmith add <doi>/);
  // A family name printed whole is matched before one read without its last letter.
  const hanna = await hydrateFromText(['Graph signals on sparse sensor networks', 'Sam Hanna, Ana Ruiz', 'Abstract We sample graph signals.'].join('\n'));
  assert.equal(hanna.kind === 'found' ? hanna.candidate.doi : hanna.kind, '10.0000/pensmith-shared-title-hanna');
});

test('a publisher\'s labels, running heads and editor lines above a paper\'s title still let its printed DOI name it', async () => {
  for (const header of [
    ['JAMA', 'Original Investigation'],
    ['JAMA Internal Medicine'],
    ['Annals of Internal Medicine'],
    ['The Lancet'],
    ['BMJ Open', 'Research'],
    ['Randomized Controlled Trial'],
    ['Observational Study'],
    ['Discussion Paper'],
    ['Hypothesis and Theory'],
    ['Matters Arising'],
    ['PLOS ONE', 'RESEARCH ARTICLE'],
    ['Cognitive Science', 'A Multidisciplinary Journal'],
    ['Communicated by Jane Roe'],
    ['Editorial Board Member Jane Roe handled this article'],
    ['Annual Review of Psychology', 'Editor\'s Choice'],
    ['Bioinformatics, 36(1), 2020, 1–8', 'Advance Access Publication Date: 1 May 2019', 'Original Paper', 'Sequence analysis'],
    ['Article', 'Psychological Science', '2019, Vol. 30(1) 3–17', '© The Author(s) 2018', 'Article reuse guidelines:', 'sagepub.com/journals-permissions'],
    ['Nature Human Behaviour', 'Article'],
    ['Brain and Language', 'Short Communication'],
    ['Highlights', 'Graphical Abstract'],
    ['Version of Record', 'Accepted Manuscript'],
    ['Workshop Track - ICLR 2018'],
    ['Check for updates'],
    // An APA manuscript's running head.
    ['Running head: NUMPY ARRAYS'],
    ['Running head: THE NUMPY ARRAY: A STRUCTURE FOR EFFICIENT NUMERICAL COMPUTATION'],
  ]) {
    assert.match(await workOf([...header, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, header.join(' / '));
  }
});

// The PDF's own title can follow a line that ends in a comma or "of the"
// without being prose: a venue's citation line, a running head, an editor's
// line. Only a line that holds a sentence runs on to the next.
test('a title below page furniture that ends in a comma or a joining word is still a title', async () => {
  for (const header of [
    'Proceedings of the',
    'Computing in Science & Engineering, vol. 13,',
    'Computing in Science & Engineering, vol. 13, no. 2,',
    'Edited by Jane Roe,',
    'edited by Jane Roe and',
    'by Jane Roe,',
  ]) {
    assert.doesNotMatch(await workOf([header, OWN_TITLE, 'J. Roe', CITED, CITED_AUTHORS, NUMPY_DOI]), /NumPy/, header);
  }
});

// A label's words with an acronym no venue is known by make a title, not a
// label ("GPT Technical Report"). A venue's acronym still reads as a label.
// A venue's or publisher's acronym above a paper's title is a label like any
// other: each of these headers once made the PDF's own printed DOI refused.
test('a header naming a common venue or publisher by its acronym still lets the printed DOI name the paper', async () => {
  for (const header of [
    ['SAGE Open'],
    ['Original Research', 'SAGE Open'],
    ['FEBS Letters'],
    ['AIAA Journal'],
    ['The MIT Press'],
    ['MIT Press'],
    ['TPAMI Regular Paper'],
    ['CMAJ Research'],
    ['Published at TMLR'],
    ['CHI Conference Paper'],
    ['AISTATS 2021'],
    ['UAI 2019'],
    ['COLT 2020'],
    ['ICRA 2022'],
    ['IROS 2021'],
    ['TACL'],
    ['COLING 2020'],
    ['EACL 2021'],
    ['ICASSP 2020'],
    ['INTERSPEECH 2019'],
    ['MICCAI 2021'],
    ['WACV 2022'],
    ['BMVC 2020'],
    ['CoRL 2021'],
    ['SIGMOD 2020'],
    ['VLDB 2019'],
    ['ICDE 2021'],
    ['WSDM 2022'],
    ['CIKM 2020'],
    ['RecSys 2021'],
    ['UIST 2019'],
    ['CSCW 2020'],
    ['SIGCOMM 2019'],
    ['NSDI 2021'],
    ['OSDI 2020'],
    ['SOSP 2019'],
    ['USENIX Association'],
    ['ISCA 2020'],
    ['ASPLOS 2021'],
    ['PLDI 2020'],
    ['POPL 2021'],
    ['ICSE 2022'],
    ['FOCS 2019'],
    ['STOC 2020'],
    ['SODA 2021'],
    ['ICALP 2020'],
    ['IJCV'],
    ['JAIR'],
    ['IEEE TKDE'],
    ['IEEE TNNLS'],
    ['JACS Articles'],
    ['JBC Papers in Press'],
    ['SPIE Proceedings'],
    ['ASME Journal'],
    ['ASCE Journal'],
    ['AIChE Journal'],
    ['OSA Publishing'],
    ['MDPI', 'Article'],
    ['PeerJ'],
    ['JMIR Research Protocols'],
    ['eLife', 'Research Article'],
  ]) {
    assert.match(await workOf([...header, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, header.join(' / '));
  }
});

test('a title made of a label\'s words and an acronym is not taken for a label', async () => {
  assert.doesNotMatch(await workOf(['GPT Technical Report', 'J. Roe', CITED, CITED_AUTHORS, NUMPY_DOI]), /NumPy/);
  assert.match(await workOf(['Workshop Track - ICLR 2018', CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/);
});

test('prose above a paper\'s title, and its own byline there, do not count against it', async () => {
  // A reprint notice: a sentence, then a line that starts in lower case.
  assert.match(
    await workOf(['Personal use of this material is permitted.', 'reprinted from Computing in Science & Engineering with permission', CITED, OWN_BYLINE, NUMPY_DOI]),
    /NumPy/,
  );
  // IEEE's notice, whose sentence runs on to a line that starts with a capital.
  assert.match(
    await workOf(['© 2011 IEEE. Personal use of this material is permitted. Permission from', 'IEEE must be obtained for all other uses', CITED, OWN_BYLINE, NUMPY_DOI]),
    /NumPy/,
  );
  // A venue named on the line after the notice that announces it.
  for (const notice of [['Accepted for publication in', 'The Astrophysical Journal'], ['To appear in the', 'Annual Meeting of the Association for Computational Linguistics']]) {
    assert.match(await workOf([...notice, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, notice.join(' / '));
  }
  // The byline above the title, and an author named again below it.
  assert.match(await workOf([OWN_BYLINE, CITED, 'Correspondence: Gael Varoquaux, INRIA Saclay', NUMPY_DOI]), /NumPy/);
});

test('a title whose subscripts the PDF prints on lines of their own still heads the PDF', async () => {
  // pdf-parse puts a glyph set on another baseline on a line of its own, so the
  // title's C₂ and CO₂ (C<sub>2</sub>, CO<sub>2</sub> in Crossref) come out as
  // "C", "2" and "CO", "2". They print as one word, as the record reads them.
  const byline = 'Anna Loiudice, Peter Lobaccaro, Esmail A. Kamali, Timothy Thao, Brandon H. Huang';
  const lines = ['Tailoring Copper Nanocrystals towards C', '2', ' Products in Electrochemical CO', '2', ' Reduction', byline, 'doi:10.1002/anie.201601582'];
  assert.match(await workOf(lines), /^Tailoring Copper Nanocrystals/);
  // A number the title does not have is still another title.
  assert.doesNotMatch(await workOf(['Tailoring Copper Nanocrystals towards C', '3', ' Products in Electrochemical CO', '2', ' Reduction', byline, 'doi:10.1002/anie.201601582']), /^Tailoring/);
});

test('a byline that prints a surname with ß ø ł đ þ, or spells it without them, or sets it in capitals, names the same authors the registry lists', async () => {
  // crossref/synthetic-name-letters.json lists Groß, Kjær, Høj, Gołąb, Đokić,
  // Þórðarson, Cœur and Øye (invented).
  const title = 'Reading tide tables in six languages';
  const doi = 'doi:10.0000/name-letters';
  const bylines = [
    'Dietrich Groß, Anna Kjær, Lars Høj, Piotr Gołąb, Milan Đokić, Jón Þórðarson, Marie Cœur and Ingrid Øye',
    'Dietrich Gross, Anna Kjaer, Lars Hoj, Piotr Golab, Milan Dokic, Jon Thordarson, Marie Coeur and Ingrid Oye',
    'DIETRICH GROẞ, ANNA KJÆR, LARS HØJ, PIOTR GOŁĄB, MILAN ĐOKIĆ, JÓN ÞÓRÐARSON, MARIE CŒUR AND INGRID ØYE',
    'DIETRICH GROSS, ANNA KJAER, LARS HOJ, PIOTR GOLAB, MILAN DOKIC, JON THORDARSON, MARIE COEUR AND INGRID OYE',
  ];
  for (const byline of bylines) {
    assert.equal(await workOf([title, byline, doi]), title, byline);
  }
  // Another name beside the title is still another paper.
  assert.notEqual(await workOf([title, 'Dietrich Grob, Anna Kjer, Lars Hej', doi]), title);
});

// What a page or a PDF says about itself is other people's text, and a refusal
// names it. Its words stay, in one line; its controls, escapes and direction
// overrides do not (tests/add-url.test.ts runs the same through the CLI).

test('a page title written with character references cannot reach a reason as a control character either', async () => {
  const r = await hydrateFromPage(
    '<html><head><meta name="citation_doi" content="10.1109/MCSE.2011.37"><meta name="citation_title" content="&#27;[2Jplain&#7; &#x202E;words"></head></html>',
  );
  assert.equal(r.kind, 'none');
  const reason = r.kind === 'none' ? r.reason : '';
  assert.deepEqual(notText(reason), []);
  assert.match(reason, /the page is titled "\[2Jplain words"/);
});

test('a PDF whose title line holds control characters gives a reason without them', async () => {
  // No DOI is printed, so the title line is what the Crossref search is asked
  // for; with no recorded answer it says so, in a reason that names the title.
  const r = await hydrateFromText(['A Title No\u0007 Registry Has\u001b[2J Been\u202E Asked About', 'Jane Roe and John Doe', 'Abstract We study nothing at all.'].join('\n'));
  assert.equal(r.kind, 'none');
  const reason = r.kind === 'none' ? r.reason : '';
  assert.deepEqual(notText(reason), []);
  assert.match(reason, /for the title "A Title No Registry Has \[2J Been Asked About"/, reason);
});

test('a page that names many DOIs, or long ones, gives a reason of a bounded length', async () => {
  const dois = Array.from({ length: 60 }, (_, i) => `10.1000/${String(i).padStart(3, '0')}${'x'.repeat(40)}`);
  const html = `<html><head>${dois.map((d) => `<meta name="citation_doi" content="${d}">`).join('')}</head></html>`;
  const r = await hydrateFromPage(html);
  assert.equal(r.kind, 'none');
  const reason = r.kind === 'none' ? r.reason : '';
  assert.match(reason, /names more than one DOI \(10\.1000\/000x+, 10\.1000\/001/, reason);
  assert.ok(reason.length < 700, `${reason.length} characters`);
});

// Identifiers and titles as a PDF's text extraction gives them. pdf.js runs a
// title's words, and the names under it, together ("ADAM: A METHOD
// FORSTOCHASTICOPTIMIZATION", "AnnaLindqvist"), prints a journal's citation
// line, a banner or the place and date of a conference above the title, and
// runs a date into the DOI that stands before it ("...0262768January21,20221").
// Each of those used to refuse a PDF whose printed DOI or arXiv ID names it, and
// to say that the identifier "names another work". The openings are written for
// these tests from the shapes of real first pages (tests/fixtures/pdf-openings,
// the files that begin "synthetic-"), and the registries' answers are recorded
// beside them.

const shape = (name: string): string[] => opening(name).lines;
const foundOf = async (lines: readonly string[]): Promise<{ title: string; doi: string | undefined; via: string }> => {
  const r = await hydrateFromText(lines.join('\n'));
  assert.equal(r.kind, 'found', r.kind === 'none' ? r.reason : r.kind);
  return { title: r.candidate.title, doi: r.candidate.doi, via: r.via };
};
const reasonOf = async (lines: readonly string[]): Promise<string> => {
  const r = await hydrateFromText(lines.join('\n'));
  assert.equal(r.kind, 'none', `${lines.join(' / ')}: ${r.kind === 'found' ? `found ${r.candidate.title}: ${r.candidate.doi} ${r.via}` : r.kind}`);
  return r.kind === 'none' ? r.reason : '';
};

test('an arXiv paper whose title the PDF runs together is the work its printed arXiv ID names', async () => {
  const r = await foundOf(shape('synthetic-arxiv-adam'));
  assert.equal(r.title, 'Adam: A Method for Stochastic Optimization');
  assert.match(r.via, /arXiv ID printed in the PDF \(1412\.6980\)/);
});

test('a PLOS paper whose title, names and DOI the PDF runs together is the work its printed DOI names', async () => {
  const lines = shape('synthetic-plos-glued-doi');
  const r = await foundOf(lines);
  assert.equal(r.doi, '10.0000/pensmith.pone.0262768', 'the DOI of the work, not the one with a date run into it');
  // With only the glued DOI printed, the cut one is asked for.
  for (const stamp of ['January21,20221', 'October18,20171']) {
    const glued = lines.filter((l) => !l.startsWith('Citation:')).map((l) => l.replace('January21,20221', stamp));
    const cut = await foundOf(glued);
    assert.equal(cut.doi, '10.0000/pensmith.pone.0262768', stamp);
    assert.match(cut.via, /DOI printed in the PDF \(10\.0000\/pensmith\.pone\.0262768\)/);
  }
});

test('a PLOS Medicine essay under an "Open access, freely available online" banner is the work its printed DOI names', async () => {
  const r = await foundOf(shape('synthetic-plos-medicine-banner'));
  assert.equal(r.title, 'Why Most Published Research Findings Are False');
});

test('an MDPI paper whose DOI the PDF runs into its journal\'s address is the work the DOI before the address names', async () => {
  const r = await foundOf(shape('synthetic-mdpi-glued-doi'));
  assert.equal(r.doi, '10.0000/pensmith-su12010001');
  assert.match(r.via, /DOI printed in the PDF \(10\.0000\/pensmith-su12010001\)/);
});

test('a Copernicus paper with its journal\'s citation line above the title, and the real first pages of two others, are the works their DOIs name', async () => {
  // The citation line ("Atmos. Chem. Phys., 20, 1–13, 2020") is no other work's title, and the title's formula sits on lines of its own.
  assert.equal((await foundOf(shape('synthetic-copernicus-citation-line'))).doi, '10.0000/pensmith-acp-20-1-2020');
  // Real first pages, as pdf.js reads them, with the registries' records of the works.
  assert.equal((await foundOf(shape('acp-19-3515-2019'))).doi, '10.5194/acp-19-3515-2019');
  assert.equal((await foundOf(shape('se-10-1685-2019'))).doi, '10.5194/se-10-1685-2019');
});

test('an ACL paper with the conference\'s place and dates above its wrapped title is found by the title, and the footer is not asked about', async () => {
  const r = await foundOf(shape('synthetic-acl-footer'));
  assert.equal(r.doi, '10.18653/v1/N19-1423');
  assert.match(r.via, /a Crossref title search for "BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding"/);
});

test('the line that is asked about is the next one that can be a title, when the first finds nothing', async () => {
  // The authors' line is set above the title, so it is the first line that can be one: it is asked about first...
  const byline = 'Jacob Devlin, Ming-Wei Chang, Kenton Lee, Kristina Toutanova';
  const below = shape('synthetic-acl-footer').slice(4);
  assert.match(await reasonOf([byline.replace(/, /g, '; '), ...below]), /could not be searched .* for the title "Jacob Devlin; Ming-Wei Chang/);
  // ...and when Crossref has no work by that name, the title under it is asked about, and is the work.
  assert.equal((await foundOf([byline, ...below])).doi, '10.18653/v1/N19-1423');
});

test('a wrapped title is asked about as one line, and a PDF with no identifier that nothing finds is sent to a .bib import, not to a DOI it does not print', async () => {
  const reason = await reasonOf(shape('synthetic-jmlr-wrapped'));
  assert.match(reason, /Crossref has no work titled "Dropout: A Simple Way to Prevent Neural Networks from Overfitting" by an author the PDF names/, reason);
  assert.match(reason, /pensmith add refs\.bib/, reason);
  assert.doesNotMatch(reason, /add it by its DOI|pensmith add <doi>/, reason);
  // The authors and their department are no title: nothing but that one line was asked (a request with no recording would say so).
  assert.doesNotMatch(reason, /could not be searched/, reason);
});

test('a DOI no registry could be asked about is not asked again as a shorter one, and a cut that names another work is refused', async () => {
  const own = ['Some Remarks on Array Computing in Python', 'J. Roe', 'Abstract We study arrays.'];
  // Registries that cannot say whether the DOI exists end the matter: nothing is asked about its cuts, which would be a different DOI.
  const unasked = await reasonOf([...own, 'doi:10.0000/pensmith.unrecorded.0099999march3,20221']);
  assert.match(unasked, /could not be looked up/, unasked);
  assert.doesNotMatch(unasked, /0099999(?!march)/, unasked);
  // The DOI before a link run into it is another paper's: its title is not the PDF's.
  const other = await reasonOf([...own, 'doi:10.1109/MCSE.2011.37www.example.org/journal/cise']);
  assert.match(other, /DOI 10\.1109\/mcse\.2011\.37 names another work, "The NumPy Array/, other);
  // A DOI that is whole and held is taken as printed, with nothing cut from it.
  assert.equal((await foundOf([CITED, OWN_BYLINE, NUMPY_DOI])).doi, '10.1109/mcse.2011.37');
});

// The letters of two titles that differ in a number are not the same title. A
// printed DOI is that of the work whose title the PDF prints as its own, so a
// sibling's (the same authors, a year later) is not taken for it.
test('a printed DOI of a sibling whose title differs in a year only is not the PDF\'s own work', async () => {
  const lines = (year: number): string[] => [
    `Graph signals on sensor networks: a survey for ${year}`,
    'Wei Cheng, Ana Ruiz',
    'Abstract We survey graph signals.',
    'See also doi:10.0000/pensmith-twin-2020',
  ];
  const reason = await reasonOf(lines(2019));
  assert.match(reason, /DOI 10\.0000\/pensmith-twin-2020 names "Graph signals on sensor networks: a survey for 2020"/, reason);
  assert.equal((await foundOf(lines(2020))).doi, '10.0000/pensmith-twin-2020');
});

test('a printed DOI whose title the PDF does not print anywhere is said to name another work', async () => {
  const reason = await reasonOf([OWN_TITLE, 'J. Roe', 'Abstract We study arrays.', NUMPY_DOI]);
  assert.match(reason, /DOI 10\.1109\/mcse\.2011\.37 names another work, "The NumPy Array/, reason);
  assert.doesNotMatch(reason, /whose title the PDF prints/, reason);
});

// A search that could not be made says nothing about whether the work exists,
// but a PDF that prints no identifier has none to add it by either: it can be
// searched again, or imported from a .bib entry. One that prints an identifier
// can still be added by it.
test('a PDF that prints no identifier, whose title search could not be made, is told to try again or to import a .bib', async () => {
  // No recording holds this title, which is how a search that fails looks in a test.
  const reason = await reasonOf(['A Title That No Recording Holds In Any Cassette Here', 'Jane Roe']);
  assert.match(reason, /could not be searched/, reason);
  assert.match(reason, /try again when Crossref answers/, reason);
  assert.match(reason, /pensmith add refs\.bib/, reason);
  assert.doesNotMatch(reason, /add it by its DOI|pensmith add <doi>/, reason);
});

test('a PDF that prints an identifier, whose title search could not be made, is still told to add the work by it', async () => {
  const reason = await reasonOf(['Another Title That No Recording Holds In Any Cassette', 'J. Roe', 'Abstract We study arrays.', NUMPY_DOI]);
  assert.match(reason, /could not be searched/, reason);
  assert.match(reason, /pensmith add <doi>/, reason);
  assert.doesNotMatch(reason, /refs\.bib/, reason);
});

// Lines that only look like the furniture the new patterns name are still lines
// that can be another work's title above the one a printed DOI names.
test('a line that holds a banner, a citation or a conference place only within a title is still another work\'s title', async () => {
  for (const above of [
    'Open access, freely available online data and their users',
    'Research articles that nobody reads',
    'Chem. Phys., 20, 1–13, 2020 and what came after',
    'Minneapolis, Minnesota, June 2 - June 7, 2019 and the Trouble with Footers',
    'Reconsidered',
  ]) {
    assert.doesNotMatch(await workOf([above, 'Jane Roe', CITED, CITED_AUTHORS, NUMPY_DOI]), /NumPy/, above);
  }
});

test('a PDF that prints a banner and its journal\'s citation line above the work\'s title and byline is still read as that work', async () => {
  for (const above of [
    ['RESEARCH ARTICLE'],
    ['Open access, freely available online'],
    ['Atmos. Chem. Phys., 20, 1–13, 2020'],
    ['Solid Earth, 10, 1685–1705, 2019'],
    ['Minneapolis, Minnesota, June 2 - June 7, 2019.'],
    ['Florence, Italy, July 28 - August 2, 2019.'],
    ['sustainability'],
  ]) {
    assert.match(await workOf([...above, CITED, OWN_BYLINE, NUMPY_DOI]), /NumPy/, above.join(' / '));
  }
});

// What leaves the machine for a title search is a line of the PDF's title
// block that can be a title: never an e-mail address, a byline or an
// affiliation that follows a title, or the authors' line, and only the one
// title at that, but when a first line that is none finds no work.
test('the lines asked about as a PDF\'s title are the title, and not what follows it', () => {
  const jmlr = shape('synthetic-jmlr-wrapped');
  assert.deepEqual(titleSearches(jmlr.join('\n')), ['Dropout: A Simple Way to Prevent Neural Networks from Overfitting']);
  // Contact lines, an affiliation without "University", an address and a note under the title are not asked about, nor anything past them.
  const crowded = [
    ...jmlr.slice(0, 8),
    'firstname.lastname@cs.example.edu',
    '{first,second}@cs.example.edu',
    'Example Research Laboratory',
    'Example Research Laboratory, Springfield, ST',
    '1 Example Street, Springfield, ST 00000',
    'Corresponding author: First Last',
    'Keywords: neural networks, regularization, model combination',
    ...jmlr.slice(8),
  ];
  assert.deepEqual(titleSearches(crowded.join('\n')), ['Dropout: A Simple Way to Prevent Neural Networks from Overfitting']);
  // The authors of an ACL paper, set in one line with no commas, are not read as a byline, and are not a title.
  assert.deepEqual(titleSearches(shape('synthetic-acl-footer').join('\n')), ['BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding']);
  // An e-mail address is no title line, when it is the first line there is.
  assert.deepEqual(titleSearches(['jane.roe@example.org', 'Some Remarks on Array Computing in Python', 'Jane Roe'].join('\n')), ['Some Remarks on Array Computing in Python']);
  // The authors above a title are the first line, as they were; the title under them is the next.
  const byline = 'Jacob Devlin, Ming-Wei Chang, Kenton Lee, Kristina Toutanova';
  assert.deepEqual(titleSearches([byline, ...shape('synthetic-acl-footer').slice(4)].join('\n')), [byline, 'BERT: Pre-training of Deep Bidirectional Transformers for Language Understanding']);
  // Three at most, and a line of one short word, a label or a notice's heading is none.
  const titles = ['First Title Of A Series for Readers', 'Second Title Of A Series for Readers', 'Third Title Of A Series for Readers', 'Fourth Title Of A Series for Readers'];
  assert.equal(titleSearches(['sustainability', 'RESEARCH ARTICLE', ...titles].join('\n')).length, 3);
  assert.deepEqual(titleSearches(['sustainability', 'Erratum: Some Remarks on Array Computing in Python', 'Abstract'].join('\n')), []);
});

// The words of affiliations that a title can hold as well.
const AFFILIATION_WORDS = ['University', 'Universities', 'Hospital', 'School', 'College', 'Institute', 'Faculty', 'Academy', 'Centre', 'Center', 'Laboratory', 'Department'];

// A title is asked about whatever words it holds. "University", "Hospital" and
// "School" are words of affiliations, and of titles ("Why University Rankings
// Fail to Measure Teaching"); the first line that can be a title is the title,
// and it is the byline under it that ends the list, not the title that is
// skipped for a word. A title of one word is no search either, and the byline
// under it is not asked about in its place.
test('a title that holds an affiliation word is the line asked about, and the byline under it is not', async () => {
  for (const word of AFFILIATION_WORDS) {
    const title = `Why ${word} Rankings Fail to Measure Teaching`;
    assert.deepEqual(titleSearches([title, 'Jane Roe', 'Abstract We study rankings.'].join('\n')), [title], word);
    // Nothing under the byline is asked about either, whatever it reads like.
    assert.deepEqual(titleSearches([title, 'Jane Roe', 'Some Second Line of words', 'Another Line of text for the Reader'].join('\n')), [title], word);
  }
  const hospital = 'Deep Learning in the Hospital Ward';
  assert.deepEqual(titleSearches([hospital, 'Jane Roe', 'Some Second Line of words', 'Another Line of text for the Reader'].join('\n')), [hospital]);
  // A sidebar's field is no title, even as the first line that could be one.
  for (const field of ['Keywords: rankings, teaching, universities', 'Corresponding author: Jane Roe', 'Received: 12 May 2014']) {
    assert.deepEqual(titleSearches([field, hospital, 'Jane Roe'].join('\n')), [hospital], field);
  }
  const found = await foundOf(['Why University Rankings Fail to Measure Teaching', 'Jane Roe', 'Abstract We study rankings of universities.']);
  assert.equal(found.doi, '10.0000/pensmith-university-rankings');
  assert.equal(found.via, 'a Crossref title search for "Why University Rankings Fail to Measure Teaching"');
});

test('a title of one word is no search, and the byline under it is not asked about in its place', () => {
  assert.deepEqual(titleSearches(['Metamorphosis', 'Jane Roe', 'Abstract We study insects.'].join('\n')), []);
  assert.deepEqual(titleSearches(['Metamorphosis', 'Jane Roe, University of Somewhere', 'Some Second Line of words', 'Another Line of text for the Reader'].join('\n')), []);
  assert.deepEqual(titleSearches(['Metamorphosis', 'jane.roe@example.org', 'Some Second Line of words'].join('\n')), []);
  // A journal's name above the title is skipped the same way, and the title under it is asked about.
  assert.deepEqual(titleSearches(['sustainability', 'Why University Rankings Fail to Measure Teaching', 'Jane Roe'].join('\n')), ['Why University Rankings Fail to Measure Teaching']);
});

// An institution's name printed above the title ("Department of Physics,
// University of Somewhere") is no title, and is not sent in its place; a title
// that holds an institution's word, or an institution's joining words, is one.
test('an institution\'s name or address above the title is not asked about, and the title under it is', () => {
  const title = 'Some Remarks on Array Computing in Python';
  for (const header of [
    'Department of Physics, University of Somewhere',
    'Department of Physics and Astronomy, Example University',
    'University of Somewhere Working Paper Series',
    'The University of Somewhere',
    'Example Research Laboratory',
    'School of Education, Example University, Springfield',
    'Johns Hopkins University School of Medicine',
    'Massachusetts Institute of Technology',
  ]) {
    assert.deepEqual(titleSearches([header, title, 'Jane Roe', 'Abstract We study arrays.'].join('\n')), [title], header);
  }
  // A byline right after the skipped line is not asked about in its place, as under a title of one word.
  assert.deepEqual(titleSearches(['Department of Physics, University of Somewhere', 'Jane Roe', title].join('\n')), []);
  assert.deepEqual(titleSearches(['University of Somewhere Working Paper Series', 'jane.roe@example.org', title].join('\n')), []);
  // A title that holds the same words, as a title does, is the line asked about.
  for (const line of [
    'Race, School Choice, and the University',
    'A History of the University of Chicago',
    'Teaching, Learning and University Rankings',
    'University Rankings Fail to Measure Teaching',
    'Rankings of the Modern University',
    'Rethinking the University',
    'Why Rankings Fail the University',
    'Deep Learning in the Hospital Ward',
  ]) {
    assert.deepEqual(titleSearches([line, 'Jane Roe', 'Abstract We study rankings.'].join('\n')), [line], line);
  }
});

// Where the authors are printed above the title, the authors' line is the
// first line asked about and the title under it the second, whatever words the
// title holds; an affiliation printed there is not a title.
test('a title that holds an affiliation word is asked about under a byline printed above it, and an affiliation is not', async () => {
  const title = 'Why University Rankings Fail to Measure Teaching';
  assert.deepEqual(titleSearches(['Jane Roe', title, 'Abstract We study rankings of universities.'].join('\n')), ['Jane Roe', title]);
  for (const word of AFFILIATION_WORDS) {
    const t = `Why ${word} Rankings Fail to Measure Teaching`;
    assert.deepEqual(titleSearches(['Jane Roe', t, 'Abstract We study rankings.'].join('\n')), ['Jane Roe', t], word);
  }
  const own = 'Some Remarks on Array Computing in Python';
  for (const affiliation of ['University of Somewhere', 'Section of Cardiology, Hospital X', 'Example University Hospital', 'Department of Physics, University of Somewhere']) {
    assert.deepEqual(titleSearches(['Jane Roe', affiliation, own, 'Abstract We study arrays.'].join('\n')), ['Jane Roe', own], affiliation);
  }
  // The work is found by that title, as it is when the byline is under it: the authors' line asked about first found no work (recorded).
  const found = await foundOf(['Jane Roe', title, 'Abstract We study rankings of universities.']);
  assert.equal(found.doi, '10.0000/pensmith-university-rankings');
  assert.equal(found.via, `a Crossref title search for "${title}"`);
});

// The title searched for second or third is held to a stricter rule than the
// first line is: lines above it that could be another work's must not be read as
// its byline, since those searches are made for a PDF whose first line is not a title.
test('a cited work, asked about after a first line that finds nothing, is not the PDF\'s own', async () => {
  // The first line is asked about, Crossref has no such work (recorded), and the cited work's title is the next line.
  assert.doesNotMatch(await workOf([OWN_TITLE, 'J. Roe', CITED, CITED_AUTHORS]), /NumPy/);
  assert.doesNotMatch(await workOf(['Remarks on van der Walt and Colbert', CITED, CITED_AUTHORS]), /NumPy/);
  assert.doesNotMatch(await workOf(['Remarks on van der Walt and Colbert', CITED, OWN_BYLINE]), /NumPy/);
  // The authors' own line above the title is still a byline of the work, and the title below it is that work's (the test above, for BERT).
  assert.match(await workOf([OWN_BYLINE, CITED, 'Abstract We study arrays.']), /NumPy/);
});

// A first line that reads as prose (it ends in a full stop, or starts in lower
// case) is a line that was asked about as the PDF's title, and found nothing.
// A notes page, a summary or a cover sheet about a paper prints it above that
// paper's title, so the paper under it is the one the page is about, not the PDF.
test('a cited work whose title is the second line, under a first line of prose that finds no work, is not the PDF\'s own', async () => {
  for (const first of [
    'This note sums up the paper below for the reading group.',
    'notes on the paper below, written for a reading group',
    'A reading-group summary of the paper below.',
  ]) {
    const r = await hydrateFromText([first, CITED, OWN_BYLINE].join('\n'));
    assert.equal(r.kind, 'none', `${first}: ${r.kind === 'found' ? r.candidate.title : ''}`);
    // Both lines were searched, and Crossref's recorded answers were read: the refusal is the PDF's, not a request that failed.
    const reason = r.kind === 'none' ? r.reason : '';
    assert.match(reason, /Crossref has no work titled/, reason);
    assert.doesNotMatch(reason, /could not be searched/, reason);
  }
});

// A title and a byline that pdf.js runs together can be printed over many
// lines: one affiliation mark to a line, each name on a line of its own. Two
// works with the one title (an earlier version with fewer authors) are both
// named by what the PDF prints, so a title search that finds both has two
// works the PDF cannot tell apart, and is refused: the work with fewer authors
// is never taken for the PDF's because the later names were not read.
const SLEEP_TITLE = ['RESEARCHARTICLE', 'Sleepdurationandscreentimeamong', 'childreninasmalltownduringa', 'schoolyear'];
const SLEEP_AFTER = [
  '1Departmentof PublicHealth,Universityof Examples,Exampleton,Freeland,2Instituteof',
  'Paediatrics,Universityof Examples,Exampleton,Freeland,3Schoolof Education,Universityof',
  'Examples,Exampleton,Freeland,4CityHealthService,Exampleton,Freeland',
  'Abstract',
  'Wetrackedsleepandscreentimeof 140childrenacrossoneschoolyear.Thisisastand-in',
  'abstractwrittenforatestanditreportsnoresults.',
];
const SLEEP_BYLINES: Array<[string, string[]]> = [
  ['glued names over six lines, one mark to a line', ['AnnaLindqvist', '1,2*', ', BenOkafor', '3*', ', CarlaMendes', '4']],
  ['all three glued names on one line', ['AnnaLindqvist, BenOkafor, CarlaMendes', '1,2*,3*,4']],
  ['spaced names on one line', ['Anna Lindqvist, Ben Okafor, Carla Mendes']],
  ['spaced names over six lines', ['Anna Lindqvist', '1,2*', ', Ben Okafor', '3*', ', Carla Mendes', '4']],
];

for (const [what, byline] of SLEEP_BYLINES) {
  test(`two works that share a run-together title, named alike by the byline (${what}), are refused, not added as the one with fewer authors`, async () => {
    const reason = await reasonOf([...SLEEP_TITLE, ...byline, ...SLEEP_AFTER]);
    assert.match(reason, /Crossref has several works titled "Sleepdurationandscreentimeamong" whose authors the PDF names alike/, reason);
    assert.match(reason, /pensmith-glued-byline-three/, reason);
    assert.match(reason, /pensmith-glued-byline-two/, reason);
  });
}

test('a run-together title with a byline over many lines is added when Crossref holds one work of that title', async () => {
  const found = await foundOf(SOIL_PAGE);
  assert.equal(found.doi, '10.0000/pensmith-glued-byline-only');
  assert.equal(found.via, 'a Crossref title search for "Soilmoisturememoryandcropyieldinsemi"');
});

// A title that goes on in the next line is another work's title: an extended
// version, a part or an annual edition whose first line is an earlier work's
// whole title. A line that could be title text between the matched title and
// the byline is not read as anything else, and the work whose title is the
// first line alone is not the PDF's, whether it is found by a title search or
// by a DOI the PDF prints.
const SHORT_BYLINE = 'Jane Roe, John Doe';
const SHORT_DOI_LINE = 'See also https://doi.org/10.0000/pensmith-two-line-short';
const WORK = { title: 'Graph signals on sensor networks', names: [{ family: 'Roe' }, { family: 'Doe' }] };
/** A first page that prints WORK's title, `between` lines under it, then its byline and the abstract. */
const page = (...between: string[]): string[] => [WORK.title, ...between, SHORT_BYLINE, 'Abstract', 'We study.'];

test('a title that goes on in the next line is not the earlier work titled by its first line alone', async () => {
  for (const lines of [
    page('A survey for 2020'),
    [...page('A survey for 2020'), SHORT_DOI_LINE],
    page('1', 'A survey for 2020'),
    ['Graphsignalsonsensornetworks', 'Asurveyfor2020', 'JaneRoe, JohnDoe', 'Abstract', 'We study.'],
    ['Graphsignalsonsensornetworks', 'Asurveyfor2020', 'JaneRoe, JohnDoe', 'Abstract', 'We study.', SHORT_DOI_LINE],
  ]) {
    await reasonOf(lines);
  }
  // The refusal is the PDF's, not a request that failed.
  const reason = await reasonOf(page('A survey for 2020'));
  assert.match(reason, /Crossref has no work titled "Graph signals on sensor networks"/);
  assert.doesNotMatch(reason, /could not be searched/);
});

// Pass 3 reads an open-access PDF a registry lists for the work, and reads a
// title that goes on the same way: the PDF of the longer work is not
// confirmed as the earlier one's, though it is still read when no copy is.
test('a PDF whose title goes on in the next line is in doubt as the work titled by its first line alone, and one whose title is whole is confirmed', () => {
  for (const lines of [
    page('A survey for 2020'),
    ['Graphsignalsonsensornetworks', 'Asurveyfor2020', 'JaneRoe, JohnDoe', 'Abstract', 'We study.'],
  ]) {
    const r = pdfIdentity(lines.join('\n'), WORK);
    assert.equal(r.kind, 'uncertain', lines.join(' / '));
    assert.match(r.kind === 'uncertain' ? r.why : '', /title goes on in the next line/);
  }
  for (const between of [[], ['Original Article'], ['January 21, 2022'], ['1,2*']]) {
    const lines = page(...between);
    assert.equal(pdfIdentity(lines.join('\n'), WORK).kind, 'confirmed', lines.join(' / '));
  }
  // A work with no personal author is read as it was: its title is the first title line, and a corporate byline may follow it.
  assert.equal(pdfIdentity(['Graph signals on sensor networks', 'The Sensor Network Consortium', 'Abstract', 'We study.'].join('\n'), { title: WORK.title, names: [] }).kind, 'confirmed');
});

test('the work whose title goes on in the next line is the one found, when Crossref holds it with the work titled by the first line alone', async () => {
  const lines = ['Wavelet frames on irregular domains', 'A survey for 2021', SHORT_BYLINE, 'Abstract', 'We study.'];
  const found = await foundOf(lines);
  assert.equal(found.doi, '10.0000/pensmith-two-line-wavelet-survey');
  assert.equal(found.title, 'Wavelet frames on irregular domains: A survey for 2021');
  // Without the second line it is the earlier work, which has the title the page prints, and the longer work does not.
  assert.equal((await foundOf([lines[0]!, ...lines.slice(2)])).doi, '10.0000/pensmith-two-line-wavelet-short');
});

test('a title is the first line alone when what follows is the byline, a label, a date, a journal\'s line or the abstract', async () => {
  for (const between of [
    [],
    ['Original Article'],
    ['January 21, 2022'],
    ['21 January 2022'],
    ['Received: 2 March 2020; Accepted: 5 May 2020'],
    ['Journal of Test Fixtures 12 (2020) 1-10'],
    ['doi:10.0000/pensmith-two-line-short'],
    ['1,2*'],
    ['Department of Physics, University of Somewhere'],
    ['Keywords: graphs, sensors'],
    ['jane.roe@example.org'],
  ]) {
    const lines = page(...between);
    const found = await foundOf(lines);
    assert.equal(found.doi, '10.0000/pensmith-two-line-short', lines.join(' / '));
  }
  // The byline, or the abstract, right under the title.
  assert.equal((await foundOf(['Graph signals on sensor networks', 'Jane Roe', 'Abstract', 'We study.'])).doi, '10.0000/pensmith-two-line-short');
  assert.equal((await foundOf(['Graph signals on sensor networks', 'Abstract', 'We study graph signals. Jane Roe and John Doe.'])).doi, '10.0000/pensmith-two-line-short');
  // And the byline printed above the title.
  assert.equal((await foundOf([SHORT_BYLINE, 'Graph signals on sensor networks', 'Abstract', 'We study.'])).doi, '10.0000/pensmith-two-line-short');
});

// What goes on a title is not always a subtitle of some length: a part's
// marker ("Part II"), a volume's, an edition's year ("2020") or a word of one
// ("Redux") sets a longer title or another work under the first line, and a
// line that names one of the authors but is no byline ("A reply to Roe") is
// the title's own text. Marks of a byline's affiliations are none of them.
const GOES_ON = [
  'Part II', 'Part 2', 'II', 'Redux', '2020', 'Volume 2', 'Vol. 2', 'A reply to Roe', 'Current Trends and Directions',
  // Subtitles that hold what a contact line holds: an "at" before a number, a word of a field before a number.
  'Pb-Pb collisions at 5.02 TeV', 'Results at 13.6 TeV', 'Mobile 5G Networks',
];

test('a short, numeric or part-marking line under the title is its continuation, through a title search and a printed DOI', async () => {
  for (const second of GOES_ON) {
    for (const extra of [[], [SHORT_DOI_LINE]]) {
      const lines = [...page(second), ...extra];
      const reason = await reasonOf(lines);
      // The refusal is the PDF's, not a request that failed.
      assert.match(reason, /Crossref has no work titled "Graph signals on sensor networks"/, lines.join(' / '));
      assert.doesNotMatch(reason, /could not be searched/, lines.join(' / '));
    }
  }
});

test('a PDF whose title goes on in a short, numeric or part-marking line is in doubt as the work titled by its first line alone', () => {
  for (const second of GOES_ON) {
    const lines = page(second);
    const r = pdfIdentity(lines.join('\n'), WORK);
    assert.equal(r.kind, 'uncertain', lines.join(' / '));
    assert.match(r.kind === 'uncertain' ? r.why : '', /title goes on in the next line/, lines.join(' / '));
  }
});

test('a title that runs together goes on in a part marker or a year as well', async () => {
  for (const second of ['PartII', 'Part2', '2020']) {
    const lines = ['Graphsignalsonsensornetworks', second, 'JaneRoe, JohnDoe', 'Abstract', 'We study.'];
    await reasonOf(lines);
    assert.equal(pdfIdentity(lines.join('\n'), WORK).kind, 'uncertain', lines.join(' / '));
  }
});

// What stays under a title as the title's own, or is none of it: a byline (set
// "by", with marks, or run together), the marks of its affiliations, a series'
// label, a report's number, a letter's heading, a date set in a bracket.
const NOT_GOING_ON = [
  ['a,b'], ['a'], ['3*'], ['†'], ['1,2*'], ['by'], ['and'],
  ['Jane Roe'], ['J. Roe'], ['Roe, J.'], ['Jane Roe 1,2*'], ['Jane Roe and John Doe'],
  ['Working Paper'], ['Working Paper No. 12'], ['Working Paper 12345'], ['Extended Abstract'],
  ['Technical Report No. 12'], ['Letter to the Editor'], ['(Dated: January 21, 2022)'],
  ['Original Article'], ['Review Article'], ['Vol. 12, No. 3'],
];

test('a title is the first line alone when what follows is a mark, a byline, a label or a notice\'s heading, a report\'s number or a date in a bracket', async () => {
  for (const between of NOT_GOING_ON) {
    const lines = page(...between);
    assert.equal((await foundOf(lines)).doi, '10.0000/pensmith-two-line-short', lines.join(' / '));
    assert.equal(pdfIdentity(lines.join('\n'), WORK).kind, 'confirmed', lines.join(' / '));
  }
  // The same under a title that runs together, with the author's name run together too.
  for (const between of [['a,b'], ['by'], ['JaneRoe'], ['Working Paper']]) {
    const lines = ['Graphsignalsonsensornetworks', ...between, 'JaneRoe, JohnDoe', 'Abstract', 'We study.'];
    assert.equal((await foundOf(lines)).doi, '10.0000/pensmith-two-line-short', lines.join(' / '));
  }
});

// A byline prints more than names: whom the authors write for, that others
// wrote it too, who edited it, or another language's "and". Each of these is the
// only line that names the authors, or is followed by a plain byline.
const BYLINES = [
  'J. Roe on behalf of the ATLAS Collaboration', 'J. Roe, J. Doe, for the XYZ Collaboration', 'J. ROE ON BEHALF OF THE ATLAS COLLABORATION',
  'Jane Roe und John Doe', 'JANE ROE UND JOHN DOE', 'Jane Roe en John Doe', 'Jane Roe och John Doe', 'Jane Roe og John Doe', 'Jane Roe ve John Doe',
  'Jane Roe with John Doe', 'J. Roe et al. on behalf of the ATLAS Collaboration', 'par Jane Roe', 'por Jane Roe', 'written by Jane Roe',
  'Jane Roe and John Doe (eds.)', 'Jane Roe, John Doe (editors)', 'Jane Roe, John Doe, and others', 'Jane Roe, John Doe and colleagues',
  'Jane Roe, corresponding author', 'Jane Roe, supervised by John Doe',
  'Jane Roe 1, John Doe 2 and the XYZ team', 'The Roe Collaboration',
];

test('a byline that holds more than names is a byline, through a title search, a printed DOI and the reading of an open-access PDF', async () => {
  for (const byline of BYLINES) {
    for (const lines of [[WORK.title, byline, 'Abstract', 'We study.'], page(byline)]) {
      assert.equal((await foundOf(lines)).doi, '10.0000/pensmith-two-line-short', lines.join(' / '));
      const printed = await foundOf([...lines, SHORT_DOI_LINE]);
      assert.equal(printed.via, 'the DOI printed in the PDF (10.0000/pensmith-two-line-short)', lines.join(' / '));
      assert.equal(pdfIdentity(lines.join('\n'), WORK).kind, 'confirmed', lines.join(' / '));
    }
  }
});

// The names must be the line's subject and what follows them a byline's: words
// of a title after an author's name, or before it, are the title's own.
test('a line under the title that names an author and goes on in a title\'s words is its continuation', async () => {
  for (const second of [
    'Roe and Doe revisited', 'Jane Roe versus the world', 'Jane Roe and John Doe on graph signals', 'Roe with applications', 'Roe with Applications',
    'Roe Theorem for the Plane', 'Roe Theorem for the Study Group', 'Roe and Doe for the win', 'Revisiting Roe and others', 'Revisiting Roe and colleagues',
    'Jane Roe with Deep Graphs', 'Jane Roe en Nueva York', 'Jane Roe and the history of the XYZ team', 'Comment on Roe et al.', 'A note for the Roe Collaboration', 'The history of the Roe Collaboration', 'The Failed Roe Collaboration',
    'Lessons from Jane Roe and others',
  ]) {
    const lines = page(second);
    assert.equal(pdfIdentity(lines.join('\n'), WORK).kind, 'uncertain', lines.join(' / '));
    for (const pdf of [lines, [...lines, SHORT_DOI_LINE]]) assert.doesNotMatch(await reasonOf(pdf), /could not be searched/, pdf.join(' / '));
  }
});

// A byline's tail names a group, or a supervisor: other words after "for the", "on behalf of" or "supervised by" are a title's.
test('a line under the title that names an author and then no named group and no supervisor does not confirm the title above it', () => {
  for (const second of [
    'Jane Roe and the Bloomsbury Group', 'Jane Roe and the Study of Society', 'Jane Roe for the Royal Society', 'Jane Roe and the Committee', 'Jane Roe and the Team',
    'Jane Roe on behalf of science and its future', 'Jane Roe, supervised by The Machine',
  ]) {
    assert.equal(pdfIdentity(page(second).join('\n'), WORK).kind, 'uncertain', second);
  }
  for (const byline of [
    'Jane Roe for the XYZ Study Group', 'Jane Roe and the XYZ Investigators', 'Jane Roe for the XYZ Consortium', 'Jane Roe on behalf of all authors', 'Jane Roe on behalf of all the authors',
    'JANE ROE ON BEHALF OF THE XYZ STUDY GROUP', 'Jane Roe, supervised by Dr. John Doe', 'Jane Roe, supervised by J. Doe',
  ]) {
    assert.equal(pdfIdentity(page(byline).join('\n'), WORK).kind, 'confirmed', byline);
  }
});

// A line longer than a mark that goes on, or that is no label, still does.
test('a subtitle, a longer edition or a version under the title is its continuation', async () => {
  for (const second of ['2020 Edition', 'Part II: Theory', 'A Survey', 'Extended Version', 'Revisited', 'A reply to Roe and Doe']) {
    const lines = page(second);
    await reasonOf(lines);
    assert.equal(pdfIdentity(lines.join('\n'), WORK).kind, 'uncertain', lines.join(' / '));
  }
});

// A label is read alone only when none of its words, as the PDF's text prints
// them, is a joining word. A combining mark set apart from its letter ("A" and
// "rticle") leaves the joining word "A" in a label word, so the line is not
// read as a lone label and the title is in doubt, as it is for a joining word.
// Putting the mark back first would read "Árticle" as a label and confirm.
test('a decomposed label word that starts with a joining word does not confirm the title above it', () => {
  const decomposed = page('Original A\u0301rticle');
  const r = pdfIdentity(decomposed.join('\n'), WORK);
  assert.equal(r.kind, 'uncertain', decomposed.join(' / '));
  assert.match(r.kind === 'uncertain' ? r.why : '', /title goes on in the next line/);
  // The same word, set whole, is the label it is.
  assert.equal(pdfIdentity(page('Original \u00c1rticle').join('\n'), WORK).kind, 'confirmed');
});

// The lines of a title search are the PDF's own text. The line under one that
// runs on ("... Methods for", "Jane Roe, John Doe,") is joined to it only when
// it could start a title of its own: a contact address, a sidebar's field or an
// affiliation under it is not part of the title, and is not sent.
test('a title that runs on is not joined to a contact address, a sidebar field or an affiliation under it', () => {
  assert.deepEqual(
    titleSearches(['Jane Roe, John Doe,', 'jane.roe@example.org', 'A study of something interesting'].join('\n')),
    ['Jane Roe, John Doe,', 'A study of something interesting'],
  );
  assert.deepEqual(titleSearches(['A Careful Study of Methods for', 'Keywords: alpha, beta', 'Jane Roe'].join('\n')), ['A Careful Study of Methods for']);
  assert.deepEqual(
    titleSearches(['A Careful Study of Methods and', 'Department of Physics, University of Somewhere', 'Jane Roe'].join('\n')),
    ['A Careful Study of Methods and'],
  );
  for (const under of [
    'Correspondence: jane.roe@example.org',
    'Corresponding author: Jane Roe',
    'Received: 12 May 2014',
    'RESEARCH ARTICLE',
    'Jane Roe, John Doe',
    'Example Research Laboratory',
    'doi:10.0000/pensmith-two-line-short',
    'https://example.org/paper',
  ]) {
    const searched = titleSearches(['A Careful Study of Methods for', under, 'Jane Roe'].join('\n'));
    assert.ok(searched.every((t) => !t.includes(under)), `${under}: ${JSON.stringify(searched)}`);
    assert.equal(searched[0], 'A Careful Study of Methods for', under);
  }
});

// A contact line, a funding line or a title of address is no part of a title
// either: what leaves the machine is the title's own words.
test('a title that runs on is not joined to a telephone number, an ORCID iD, an address, a funding line, a title of address or a masked e-mail address', () => {
  for (const under of [
    'Tel: +1 555 0100',
    'Phone +1 555 0100',
    'Fax: +1 555 0101',
    'ORCID: 0000-0002-1825-0097',
    'Address: 12 Main street',
    'Funding: none',
    'Dr. Jane Roe',
    'Jane Roe 1',
    'Jane Roe1,2',
    'Jane Roe 1,2',
    'Jane Roe 2,',
    'Jane Roe²',
    'Jane Roe 1 John Doe 2',
    'Dr. Roe',
    'Dr. Roe 1',
    'Dr. Roe and Dr. Doe',
    'Dr. Jane Roe Physics',
    'Funding: Siemens and Philips',
    'Funding: WHO Europe',
    'Funding: Office for Policy Studies',
    'Prof. Dr. Jane Roe',
    'Mr. Jane Roe',
    'Funding: Swiss National Science Foundation',
    'Funding: A grant from the Swiss National Science Foundation',
    'Funding: WHO',
    'Address: Paris and London',
    'Affiliation: Example Company',
    'Acknowledgments: The authors thank Jane Roe',
    'Acknowledgment: A Roe',
    // A field's sentence that holds a word of a subtitle, or ends in one.
    'Funding: The sponsors had no role in the design of the study',
    'Funding: No sponsor took part in the analysis',
    'Funding: Jane Roe was paid for this study',
    'Funding: Private donation from Jane Roe for the study',
    'Funding: Paid by Jane Roe for a review of the study',
    'Funding: Jane Roe Review',
    'Acknowledgments: Jane Roe helped with the analysis',
    'Acknowledgments: I am indebted to Jane Roe for the model',
    'Acknowledgments: Our colleagues in Basel improved the analysis',
    'Acknowledgments: Jane Roe for the review',
    'Address: Jane Roe Practice',
    'Address: Roe Lane Surgery Practice',
    // The same set as a subtitle's phrase or as a question.
    'FUNDING: JANE ROE PAID FOR THE STUDY',
    'Funding: A Review by Jane Roe',
    'Funding: Study for Jane Roe',
    'Funding: The Study of Roe and Doe',
    'Funding: A Review of the work of J. Roe',
    'Funding: The study of streets was paid by Roe',
    'Funding: A Review: Jane Roe',
    'Address: Practice in Basel',
    'Acknowledgments: How Jane Roe Helped',
    'Acknowledgments: How Roe helped',
    'Funding: Who Paid Jane Roe?',
    'Funding: Is Jane Roe a Sponsor?',
    'Funding: What J. Roe Paid',
    'Funding: Is pending',
    'please look at jane.roe at example.org',
    'write to roe at example.org for the data',
    'Jane Roe (jane.roe at example.org)',
    'jane.roe [at] example.org',
  ]) {
    const searched = titleSearches(['A Careful Study of Methods for', under, 'Abstract'].join('\n'));
    assert.equal(searched[0], 'A Careful Study of Methods for', `${under}: ${JSON.stringify(searched)}`);
    // Nor is the line asked about under the title, as a title of its own.
    assert.deepEqual(searched, ['A Careful Study of Methods for'], `${under}: ${JSON.stringify(searched)}`);
  }
  // A name after an honorific with other words after it is not joined either.
  for (const under of ['Dr. Jane Roe, supervisor of the work', 'Dr. JANE ROE AND JOHN DOE, editors', 'Dr. Roe on behalf of the ATLAS Collaboration']) {
    assert.equal(titleSearches(['A Careful Study of Methods for', under, 'Abstract'].join('\n'))[0], 'A Careful Study of Methods for', under);
  }
});

// A bare word of those fields can be a title's last line.
test('a title that runs on is still joined to a last line that begins with the word of a field', () => {
  assert.deepEqual(titleSearches(['Reflections on the Nature of', 'Address Terms in Spanish', 'Abstract'].join('\n')), ['Reflections on the Nature of Address Terms in Spanish']);
  assert.deepEqual(titleSearches(['Lessons from the Cost of', 'Funding Science', 'Abstract'].join('\n')), ['Lessons from the Cost of Funding Science']);
  assert.deepEqual(titleSearches(['A Study of the Role of', 'Phone Use in Class', 'Abstract'].join('\n')), ['A Study of the Role of Phone Use in Class']);
  // A subtitle with an "at" before a number, or the word of a field before one, is no address.
  assert.deepEqual(titleSearches(['Studies of heavy ion production in', 'Pb-Pb collisions at 5.02 TeV', 'Abstract'].join('\n')), ['Studies of heavy ion production in Pb-Pb collisions at 5.02 TeV']);
  assert.deepEqual(titleSearches(['Privacy and Security in', 'Mobile 5G Networks', 'Abstract'].join('\n')), ['Privacy and Security in Mobile 5G Networks']);
  assert.deepEqual(titleSearches(['Practical Debugging for', 'A Look at Node.js', 'Abstract'].join('\n')), ['Practical Debugging for A Look at Node.js']);
  // A number with a word after it, or one that no affiliation list starts with, is the title's; so is an honorific or a field's word before a title's words.
  for (const last of [
    'Type 2 Diabetes', 'Windows 10 Users', 'Phase 3 Trials', 'World War 2', 'Sars Cov 2', 'Figure 1 Captions', 'Jane Austen 200 Years On',
    'Dr. Strangelove Revisited', 'Mr. Robot',
    'Funding: A Review', 'Address: Forms and Functions', 'Affiliation: Does It Matter?', 'Acknowledgment: A Theory',
    'Funding: How Science Pays', 'Funding: Review of Policies', 'FUNDING: A REVIEW', 'Address: A History of Streets', 'Funding: A Systematic Review', 'Funding: Theory and Practice',
    'users look at example.org pages',
  ]) {
    assert.deepEqual(titleSearches(['A Careful Study of Methods for', last, 'Abstract'].join('\n')), [`A Careful Study of Methods for ${last}`]);
  }
  // A name or a title with a star after it reads alike, and the last line is the title's.
  assert.deepEqual(titleSearches(['Efficient Methods for', 'Deep Learning*', 'Abstract'].join('\n')), ['Efficient Methods for Deep Learning*']);
});

// The whole wrapped title is what Crossref holds the work by: cut at its first line, it is another title and finds nothing.
test('a work whose wrapped title ends in a number and a word is found by its whole title', async () => {
  const found = await foundOf(['Effects of sleep loss in patients with', 'Type 2 Diabetes', SHORT_BYLINE, 'Abstract', 'We study.']);
  assert.equal(found.doi, '10.0000/pensmith-wrapped-number');
});

test('a title that wraps is still one search, whatever its last line holds', () => {
  assert.deepEqual(
    titleSearches(['Dropout: A Simple Way to Prevent Neural Networks from', 'Overfitting', 'Jane Roe'].join('\n')),
    ['Dropout: A Simple Way to Prevent Neural Networks from Overfitting'],
  );
  assert.deepEqual(
    titleSearches(['Foundations of Care and', 'Deep Learning in Primary School Children with Autism', 'Jane Roe'].join('\n')),
    ['Foundations of Care and Deep Learning in Primary School Children with Autism'],
  );
  assert.deepEqual(
    titleSearches(['Spectral Sampling Methods for', 'Irregular Graph Signals', 'Abstract We study.'].join('\n')),
    ['Spectral Sampling Methods for Irregular Graph Signals'],
  );
  // The last line of a wrapped title can be one short word, or made of the words a label is made of.
  assert.deepEqual(titleSearches(['Spectral Sampling Methods for', 'Graphs', 'Jane Roe'].join('\n')), ['Spectral Sampling Methods for Graphs']);
  assert.deepEqual(titleSearches(['Pruning Filters for', 'Neural Networks', 'Jane Roe'].join('\n')), ['Pruning Filters for Neural Networks']);
  // A last line of two words in title case reads as a lone name, and is the rest of the title.
  assert.deepEqual(titleSearches(['Efficient Methods for', 'Deep Learning', 'Jane Roe'].join('\n')), ['Efficient Methods for Deep Learning']);
  assert.deepEqual(titleSearches(['Efficient Methods for', 'Graph Signals', 'Jane Roe'].join('\n')), ['Efficient Methods for Graph Signals']);
  // Names set as a byline are not: two names, or a name with initials.
  assert.deepEqual(titleSearches(['Efficient Methods for', 'Jane Roe and John Doe', 'Abstract'].join('\n')), ['Efficient Methods for']);
  assert.deepEqual(titleSearches(['Efficient Methods for', 'J. Roe', 'Abstract'].join('\n')), ['Efficient Methods for']);
});
