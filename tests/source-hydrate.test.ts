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
import { hydrateFromPage, hydrateFromText } from '../bin/lib/source-hydrate.js';
import { notText } from './lib/not-text.js';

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
