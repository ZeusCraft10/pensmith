// tests/pass3-pdf-identity.test.ts — Pass 3 reads an open-access PDF as a
// work's text only when the PDF is that work.
//
// A registry can list for a DOI a PDF that is another work. OpenAlex's only
// open-access PDF for the Elsevier chapter 10.1016/B978-0-12-819178-1.00052-6
// (Pesapane et al., "Regulatory issues for artificial intelligence in
// radiology") is Ryan Calo's law review essay "Artificial Intelligence Policy:
// A Primer and Roadmap"; a 1921 Nature letter's PDF is the whole page, which
// it shares with its neighbours; a Food Policy article's best link is its
// online appendix. Pass 3 matched quotations against whatever PDF came back,
// so Calo's sentence cited to Pesapane verified OK and was exported, a
// neighbouring letter's sentence verified as Jeffreys's, and a real quotation
// from the article was refused as NOT_FOUND against the appendix.
//
// A PDF whose opening does not print the cited work's title at all, or prints
// it under a notice's or a supplement's heading, is not taken for the work: no
// quotation is checked against it, and with no other copy the quotation is
// unverifiable (PDF_UNAVAILABLE). One that prints the title with an author
// named next to it, and no other work above it, is the work. Anything between
// is still read, since refusing it would let a made-up quotation pass as
// unverifiable: a quotation found there is unverifiable, not OK, and one not
// found is NOT_FOUND.
//
// The PDFs for Calo, Nature and the appendix are built from the title blocks
// of those real PDFs and the sentences quoted from them (the PDFs themselves
// are not freely licensed). The real first pages in fixtures/pdf-openings are
// pdf.js's text of freely licensed PDFs. The registries answer on the live
// request path from an undici MockAgent; the last test runs the real
// `pensmith verify` on recorded answers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { printedWorkOf, runPass3, type Pass3Result } from '../bin/lib/verify/pass3.js';
import { parseBibForPass1 } from '../bin/lib/verify/pass1.js';
import { _resetWarnedForTest } from '../bin/lib/http.js';
import { escapeRe } from '../bin/lib/citation-grammar.js';
import { pdfIdentity, type PdfIdentity } from '../bin/lib/source-hydrate.js';
import { listOaPdfs, showPass3, useMockRegistries, withPublicDns } from './lib/mock-registries.js';
import { LABEL_HEADING, runTogether } from './lib/pdf-labels.js';
import { opening } from './lib/pdf-openings.js';
import { textPdf } from './lib/pdf-fixture.js';
import { VISIBLE_ISLANDS_CSL, verifySection } from './lib/verify-cli.js';

const mockAgent = useMockRegistries('pensmith-pass3-identity-');

// A public address written as an IP literal, so the SSRF guard needs no DNS.
const OA = 'https://93.184.215.14';

const PESAPANE_BIB =
  '@incollection{pesapane2020,\n  title = {Regulatory issues for artificial intelligence in radiology},\n' +
  '  author = {Pesapane, Filippo and Suter, Matteo B. and Codari, Marina and Patella, Francesca and Sardanelli, Francesco},\n' +
  '  booktitle = {Precision Medicine for Investigators, Practitioners and Providers},\n  year = {2020},\n' +
  '  doi = {10.1016/B978-0-12-819178-1.00052-6}\n}\n';
const CALO_PDF = textPdf([
  '399',
  'Artificial Intelligence Policy:',
  'A Primer and Roadmap',
  'Ryan Calo',
  'TABLE OF CONTENTS',
  'Many have noted that ethics as a construct is notoriously malleable and contested, and the field has',
  'not settled on a set of principles.',
]);
// The chapter's own PDF, as its publisher prints it.
const PESAPANE_PDF = textPdf([
  'CHAPTER 52',
  'Regulatory issues for artificial intelligence in radiology',
  'Filippo Pesapane, Matteo B. Suter, Marina Codari, Francesca Patella, Francesco Sardanelli',
  'Abstract',
  'We provide basic definitions of terms such as machine- and deep-learning, analyze the integration of AI into',
  'medicine and discuss the regulatory issues it raises.',
]);

const JEFFREYS_BIB =
  '@article{jeffreys1921,\n  title = {The Age of the Earth},\n  author = {Jeffreys, Harold},\n  journal = {Nature},\n' +
  '  volume = {108},\n  pages = {370},\n  year = {1921},\n  doi = {10.1038/108370e0}\n}\n';
// Nature's page 370 of 17 November 1921: Annandale's letter, then Jeffreys's.
const NATURE_PAGE_PDF = textPdf([
  '370 NATURE [NOVEMBER 17, 1921',
  'Applied Anthropology.',
  'I WAS, unfortunately, unable to take part in the discussion on a possible Anthropological Service at',
  'Edinburgh. Anthropology is fundamentally a branch of biology, not of literature or',
  'philosophy, except in so far as the latter is biological.',
  'N. ANNANDALE.',
  'The Age of the Earth.',
  'WITH regard to Lord Rayleigh s letter, I think my use of the word suggestion, instead of statement,',
  'sufficiently indicated that I appreciated the fact that he did not definitely assert that the earth was',
  'becoming hotter.',
  'HAROLD JEFFREYS.',
]);

const ARAGON_BIB =
  '@article{aragon2022,\n  title = {Are small farms really more productive than large farms?},\n' +
  '  author = {Arag{\\\'o}n, Fernando M. and Restuccia, Diego and Rud, Juan Pablo},\n  journal = {Food Policy},\n' +
  '  volume = {106},\n  pages = {102168},\n  year = {2022},\n  doi = {10.1016/j.foodpol.2021.102168}\n}\n';
const ARAGON_DRAFT =
  'Aragón and colleagues note that "yields pick up size-dependent market distortions and decreasing returns to scale" [@aragon2022, p. 1].\n';
const ARAGON_TITLE = 'Are small farms really more productive than large farms?';
const ARAGON_BYLINE = 'Fernando M. Aragón, Diego Restuccia, Juan Pablo Rud';
/** The article's own first page, under `above`. */
const aragonArticle = (above: readonly string[]): Buffer =>
  textPdf([...above, ARAGON_TITLE, ARAGON_BYLINE, 'Abstract', 'Farm size measures pick up size-dependent market distortions and decreasing returns to scale.']);
const APPENDIX_PDF = textPdf([
  'ONLINE APPENDIX - Not for publication',
  'A Additional figures and tables',
  'Figure A.1: Sample coverage',
  'Notes: Figure depicts the number of observations per county.',
]);

/**
 * Run Pass 3 on `draft` against `bib`, OpenAlex listing `links` (path to PDF)
 * for every DOI, in order, and arXiv serving `arxiv` (arXiv ID to PDF).
 */
async function pass3(draft: string, bib: string, links: Record<string, Buffer>, arxiv: Record<string, Buffer> = {}): Promise<Pass3Result[]> {
  _resetWarnedForTest();
  const agent = mockAgent();
  for (const [id, body] of Object.entries(arxiv)) {
    agent.get('https://arxiv.org').intercept({ path: `/pdf/${id}`, method: 'GET' }).reply(200, body, { headers: { 'content-type': 'application/pdf' } }).persist();
  }
  listOaPdfs(agent, Object.keys(links).map((p) => `${OA}${p}`));
  for (const [path, body] of Object.entries(links)) {
    agent.get(OA).intercept({ path, method: 'GET' }).reply(200, body, { headers: { 'content-type': 'application/pdf' } }).persist();
  }
  const parsed = await parseBibForPass1(bib);
  // arxiv.org is a host name, which the SSRF guard resolves.
  return await withPublicDns(() => runPass3(draft, parsed.entries, parsed.fields));
}

test('pass 3: another work\'s PDF listed for the DOI is not the cited work, so a sentence from it is not verified OK', async () => {
  const draft = 'As Pesapane and colleagues put it, "ethics as a construct is notoriously malleable and contested" [@pesapane2020, p. 536].\n';
  const results = await pass3(draft, PESAPANE_BIB, { '/51-2_Calo.pdf': CALO_PDF });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  // The essay does not print the chapter's title: nothing shows it is the chapter, though nothing proves it is not.
  assert.match(results[0]!.reason, /51-2_Calo\.pdf: could not be confirmed as the cited work: its opening does not print its title/);
  assert.match(results[0]!.reason, /Regulatory issues for artificial intelligence in radiology/);
});

test('pass 3: a page a letter shares with its neighbours is not confirmed as the letter, so a neighbour\'s sentence is not verified as it', async () => {
  const draft = [
    '# Background',
    '',
    'Jeffreys insisted that "anthropology is fundamentally a branch of biology, not of literature or philosophy" [@jeffreys1921, p. 370].',
    '',
    'He wrote that "he did not definitely assert that the earth was becoming hotter" [@jeffreys1921, p. 370].',
    '',
    'He also wrote that "the earth is certainly becoming hotter every year" [@jeffreys1921, p. 370].',
    '',
  ].join('\n');
  const results = await pass3(draft, JEFFREYS_BIB, { '/108370e0.pdf': NATURE_PAGE_PDF });
  // The page prints the letter's title, so it may be the letter, but another
  // letter's text and signature stand above it: a sentence found there is
  // not verified, and one found nowhere on it is still refused.
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'PDF_UNAVAILABLE', 'NOT_FOUND'], showPass3(results));
  for (const r of results) assert.match(r.reason, /108370e0\.pdf, which pensmith could not confirm is the cited work \(/);
  assert.match(results[0]!.reason, /^quote found word for word, but in /);
  assert.match(results[2]!.reason, /^quote not found word for word/);
  assert.match(results[2]!.reason, /paraphrase/);
});

test('pass 3: an online appendix is not the article, so a real quotation of the article is not refused as NOT_FOUND', async () => {
  const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/supp-data-foraragon_farmsize.pdf': APPENDIX_PDF });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.match(results[0]!.reason, /could not be confirmed as the cited work/);
});

// A supplement can reprint the article's title and byline under its heading:
// the heading shows it is not the article, so a real quotation of the article
// is not refused against it. LaTeX supplements often end the heading's line
// with "to" and set the title on the next ("Online Appendix to\\ ``Title''").
for (const heading of [
  'Online Supplement', 'Data Supplement', 'Supplementary Data', 'Supplementary Materials for', 'Supporting Information', 'SI Appendix',
  'Supplementary Online Content', 'Supplementary Figures and Tables',
  'Online Appendix to', 'Supplement to', 'Appendix to', 'Supplementary Material to', 'Online Appendix to Accompany',
]) {
  test(`pass 3: a supplement headed "${heading}" that reprints the article's title and byline is not the article`, async () => {
    const supplement = textPdf([
      heading,
      ARAGON_TITLE,
      ARAGON_BYLINE,
      'Table S1: Sample coverage',
      'Notes: counts of households per county.',
    ]);
    const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/supp.pdf': supplement });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, new RegExp(`supp\\.pdf: not the cited work: "${heading}" above its title is a supplement's or an appendix's heading`));
  });
}

// A heading that ends its line in "to" can set the article's authors, or its
// citation by them, or "the article" between it and the title.
for (const lines of [
  ['Online Appendix to', ARAGON_BYLINE, ARAGON_TITLE],
  ['Online Appendix to', 'Aragón, Restuccia and Rud (2022)', ARAGON_TITLE, ARAGON_BYLINE],
  ['Supplementary Information to', 'Aragón FM, Restuccia D, Rud JP. Food Policy 106, 102168 (2022)', ARAGON_TITLE, ARAGON_BYLINE],
  ['Online Appendix to', 'the article', `“${ARAGON_TITLE}”`, ARAGON_BYLINE],
  ['Online Appendix to', 'the paper', ARAGON_TITLE, ARAGON_BYLINE],
  ['Online Appendix to', 'the article entitled', ARAGON_TITLE, ARAGON_BYLINE],
  ['Online Appendix to', 'the paper titled', `“${ARAGON_TITLE}”`, ARAGON_BYLINE],
]) {
  test(`pass 3: a supplement headed "${lines.slice(0, 2).join(' / ')}" over the article's title is not the article`, async () => {
    const supplement = textPdf([...lines, 'Table S1: Sample coverage', 'Notes: counts of households per county.']);
    const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/supp.pdf': supplement });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, new RegExp(`supp\\.pdf: not the cited work: "${lines[0]}" above its title is a supplement's or an appendix's heading`));
  });
}

// JAMA's supplement cites the article under its heading, and NEJM's prints
// "Supplement to:" before the citation.
const ARAGON_CITE = 'Aragón FM, Restuccia D, Rud JP. Are small farms really more productive than large farms? Food Policy. 2022;106:102168.';
for (const head of [
  ['Supplementary Online Content', ARAGON_CITE], ['Supplementary Appendix', `Supplement to: ${ARAGON_CITE}`], [`Supplement to: ${ARAGON_CITE}`],
  // The title quoted on the heading's own line.
  [`Online Appendix to “${ARAGON_TITLE}”`, ARAGON_BYLINE],
]) {
  test(`pass 3: a supplement that cites the article under "${head[0]!.slice(0, 30)}" is not the article`, async () => {
    const supplement = textPdf([...head, 'eTable 1. Sample coverage', 'eFigure 1. Households per county']);
    const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/supp.pdf': supplement });
    // A real quotation of the article is not refused against its supplement.
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, /supp\.pdf: not the cited work: .*a supplement's or an appendix's heading/);
  });
}

// A supplement or a peer review file can also set its label under the
// article's title and byline, where nothing above the title shows it is not
// the article. The label is a line of its own, between the title and the
// abstract, or what the title's own line goes on with after a colon or a dash.
const ISLANDS_TITLE = VISIBLE_ISLANDS_CSL.title;
const ISLANDS_BYLINE = 'Sophie Leuchtner, Carlos M. Nicolás, Andrew Suk';
const ISLANDS_WORK = { title: ISLANDS_TITLE, names: VISIBLE_ISLANDS_CSL.author };
/** What a PDF whose opening is `lines` shows about the visible-islands work. */
const islands = (...lines: string[]): PdfIdentity => pdfIdentity(lines.join('\n'), ISLANDS_WORK);
/** The same, for an opening that prints the work's title and byline and then `lines`. */
const underIslands = (...lines: string[]): PdfIdentity => islands(ISLANDS_TITLE, ISLANDS_BYLINE, ...lines);
const expectKind = (identity: PdfIdentity, kind: PdfIdentity['kind'], what?: string): void =>
  assert.equal(identity.kind, kind, `${what === undefined ? '' : `${what}: `}${JSON.stringify(identity)}`);
// Only a line that is nothing but the label counts under the title, where a
// footnote, a contents list or an abstract can start with the same words.
const UNDER_LABELS = [
  'Supplementary Material', 'Online Appendix', 'Supporting Information', 'Peer Review File', 'Response to Reviewers',
  'Supplementary Information', 'Online Supplement', 'SUPPLEMENTARY MATERIALS', 'Peer Review Information', 'Reviewer comments', 'Peer review file.',
];

for (const label of UNDER_LABELS) {
  test(`pass 3: "${label}" under the article's title and byline shows the PDF is no article`, () => {
    const identity = underIslands(label, 'Abstract', 'A first sentence of the text follows.');
    expectKind(identity, 'refuted');
    assert.match((identity as { why: string }).why, new RegExp(`not the cited work: "${escapeRe(label)}" under its title is a ${LABEL_HEADING}`));
  });
}

test('pass 3: a label set between the title and the byline, or after affiliations, shows the PDF is no article too', () => {
  const where: Array<[string, string[]]> = [
    ['between the title and the byline', [ISLANDS_TITLE, 'Supplementary Material', ISLANDS_BYLINE, 'Abstract', 'Text follows.']],
    ['after the affiliations', [
      ISLANDS_TITLE, ISLANDS_BYLINE, 'Department of Mathematics, University of Somewhere, Somewhere, 75236, Sweden', 'Received: 29 January 2019',
      'Online Appendix', 'Abstract', 'Text follows.',
    ]],
    ['in a supplement that has no abstract', [ISLANDS_TITLE, ISLANDS_BYLINE, 'Peer Review File', 'Reviewer #1 (Remarks to the Author): The authors study visible islands.']],
  ];
  for (const [what, lines] of where) {
    const identity = islands(...lines);
    expectKind(identity, 'refuted', what);
    assert.match((identity as { why: string }).why, /under its title is a/, what);
  }
});

for (const [sep, label] of [[': ', 'Supplementary Material'], [' – ', 'Online Appendix'], [' - ', 'Supporting Information'], [': ', 'Peer Review File'], [' — ', 'Response to Reviewers']] as const) {
  test(`pass 3: a title line that goes on with "${sep.trim()} ${label}" shows the PDF is no article`, () => {
    const identity = islands(`${ISLANDS_TITLE}${sep}${label}`, ISLANDS_BYLINE, 'Abstract', 'A first sentence of the text follows.');
    expectKind(identity, 'refuted');
    assert.match((identity as { why: string }).why, new RegExp(`not the cited work: it prints its title followed by ".*", a ${LABEL_HEADING}`));
  });
}

// A line that prints the title and then a label is not the work's own title
// line, and the title printed again below it is not confirmed as the work's
// either: the page may be another work's.
test('pass 3: a title line that goes on with a label, over the title printed again, is not confirmed as the work', () => {
  const longer = 'A note on visible islands in the plane and their relation to lattice points';
  for (const line of [`${ISLANDS_TITLE}: Supplementary Material`, `${ISLANDS_TITLE} - Peer Review File`, `${longer}: Online Appendix`]) {
    const identity = islands(line, ISLANDS_TITLE, ISLANDS_BYLINE, 'Abstract', 'Text follows.');
    assert.notEqual(identity.kind, 'confirmed', `${line}: ${JSON.stringify(identity)}`);
  }
});

test('pass 3: a peer review file\'s heading above the work\'s title is a heading too', () => {
  const identity = islands('Peer Review File', ISLANDS_TITLE, ISLANDS_BYLINE, 'Abstract', 'Text follows.');
  expectKind(identity, 'refuted');
  assert.match((identity as { why: string }).why, /"Peer Review File" above its title is a peer review file's heading/);
});

// "Response to Reviewers" opens a notice (NOTICE) as well as labelling a peer
// review file: above the title it is called a notice's heading, as it was
// before the heading kinds were read from one function; under the title it is
// a peer review file's (UNDER_LABELS). The verdict is the same either way.
test('pass 3: "Response to Reviewers" above the work\'s title is a notice\'s heading, and refuses the PDF', () => {
  for (const line of ['Response to Reviewers', 'Response to Reviewers:', 'Response to Reviewer']) {
    const identity = islands(line, ISLANDS_TITLE, ISLANDS_BYLINE, 'Abstract', 'Text follows.');
    expectKind(identity, 'refuted', line);
    assert.match((identity as { why: string }).why, new RegExp(`not the cited work: "${escapeRe(line)}" above its title is a notice's heading`), line);
  }
});

// What a title's line goes on with inside angle brackets is no letters to the
// reading of titles (the `<i>` of a registry's title is dropped), but a label
// there is still read as one after a colon or a dash on the title's line.
test('pass 3: a peer review file\'s label inside angle brackets after the title\'s own line shows the PDF is no article', () => {
  for (const tail of ['<- Peer Review File>', '<: Peer Review File>']) {
    const identity = islands(`${ISLANDS_TITLE} ${tail}`, ISLANDS_BYLINE, 'Abstract', 'Text follows.');
    expectKind(identity, 'refuted', tail);
    assert.match((identity as { why: string }).why, /not the cited work: it prints its title followed by ".*Peer Review File.*", a peer review file's heading/, tail);
  }
});

// A heading that ends its line in "to" is one under the title too, unless the
// line only breaks a footnote ("Supplementary data to" / "this article can be
// found online at ...").
test('pass 3: "Online Appendix to" under the title is a heading, and a footnote broken after "to" is not', () => {
  expectKind(underIslands('Online Appendix to', 'Table S1: Sample coverage'), 'refuted');
  for (const rest of ['this article can be found online at https://doi.org/10.1016/j.example.2020.1', 'this article is available online.']) {
    expectKind(underIslands('Supplementary data to', rest, 'Abstract', 'Text follows.'), 'confirmed', rest);
  }
});

// What stays an article: a first page's footnote that its supplement is
// online, a sentence of the abstract that speaks of supporting information
// (with the abstract's label, or none), and a notice's word as an article-type
// label under the title, which NOTICE reads above the title only.
test('pass 3: a first page\'s footnote about its supplement, under the byline, does not make an article a supplement', () => {
  const SPRINGER = 'Supplementary Information The online version contains supplementary material available at https://doi.org/10.1007/s00000-021-00000-0.';
  const cases: Array<[string, string[]]> = [
    ['one line', [SPRINGER, 'Abstract', 'Text follows.']],
    ['two lines', ['Supplementary Information The online version contains', 'supplementary material available at https://doi.org/10.1007/s00000-021-00000-0.', 'Abstract', 'Text follows.']],
    ['Elsevier\'s', ['Supplementary data to this article can be found online at https://doi.org/10.1016/j.example.2020.1.', 'Abstract', 'Text follows.']],
    ['a first page\'s own words', ['Electronic supplementary material: The online version of this article contains supplementary material.', 'Abstract', 'Text follows.']],
    // The footnote's bold label can end a line of its own, with the footnote's words on the next.
    ['Springer\'s broken after its label', ['Supplementary Information', 'The online version contains supplementary material available at https://doi.org/10.1007/s00000-021-00000-0.', 'Abstract', 'Text follows.']],
    ['Elsevier\'s broken after "data"', ['Supplementary data', 'to this article can be found online at https://doi.org/10.1016/j.example.2020.1.', 'Abstract', 'Text follows.']],
  ];
  for (const [what, under] of cases) {
    expectKind(underIslands(...under), 'confirmed', what);
  }
});

// The same words start lines of a first page that is no supplement's, with no
// label for the abstract, so every line under the byline is in the title block.
test('pass 3: footnotes, notes and a contents list that start like a supplement\'s label do not make an article a supplement', () => {
  const under: Array<[string, string[]]> = [
    ['a footnote broken before its footnote words', ['Supporting information for this article is', 'available on the WWW under https://doi.org/10.1002/example']],
    ['a footnote broken at "can"', ['Supplementary material for this article can', 'be found online.']],
    ['RSC\'s footnote', ['† Electronic supplementary information (ESI) available: Additional figures and tables. See DOI: https://doi.org/10.1039/d0xx00000x']],
    ['ACS\'s marker', ['*S Supporting Information', 'Received: 12 May 2020']],
    ['ACS\'s marker with a dotless i', ['*sı Supporting Information', 'Received: 12 May 2020']],
    ['a contents list', ['Contents', '1 Introduction . . . . 3', 'Appendix . . . . 41', 'Appendix A: Proofs', 'Supplementary Material 45']],
    ['a peer review note', ['Peer review information: Nature Communications thanks Jane Roe for their contribution to the peer review of this work.']],
    ['a peer review history', ['Peer Review History: PLOS recognizes the benefits of transparency in the peer review process.']],
  ];
  for (const [what, lines] of under) {
    expectKind(underIslands(...lines), 'confirmed', what);
    expectKind(islands(RUN_TITLE, RUN_BYLINE, ...lines), 'confirmed', `${what}, under a run-together title`);
  }
});

test('pass 3: an abstract that speaks of supporting information does not make an article a supplement', () => {
  const sentence = 'Supporting information for the model comes from three sources and is given in the appendix of this paper.';
  expectKind(underIslands('Abstract', sentence), 'confirmed');
  // With no label for the abstract, its lines are in the title block: a line that is running text is no heading.
  expectKind(underIslands(sentence, 'We study visible islands in the plane.'), 'confirmed');
  expectKind(underIslands('Abstract', 'We read the supporting information and the online appendix.'), 'confirmed');
});

test('pass 3: a notice\'s word under the title, as an article-type label, does not make an article a notice', () => {
  for (const label of ['Correction', 'Comment']) {
    expectKind(underIslands(label, 'Abstract', 'Text follows.'), 'confirmed', label);
  }
});

// A label counts under the title only when it starts its line with a letter:
// ACS prints a marker glyph and "Supporting Information" between an article's
// affiliations and its abstract, and a PDF extractor sets the glyph before the
// words, on a line of its own, or split into two lines.
test('pass 3: a marker glyph before "Supporting Information", on its line or the line above, shows no supplement', () => {
  const cases: Array<[string, string[]]> = [
    ['a circled S', ['ⓢ Supporting Information']],
    ['an asterisk', ['* Supporting Information']],
    ['a square', ['■ Supporting Information']],
    ['a bullet', ['● Supporting Information']],
    ['a dagger before electronic supplementary information', ['† Electronic supplementary information']],
    ['the marker on a line of its own', ['*', 'Supporting Information']],
    ['the marker split into two lines', ['*', 'S', 'Supporting Information']],
    ['the marker as a letter and a glyph', ['*S', 'Supporting Information']],
  ];
  for (const [what, lines] of cases) {
    expectKind(underIslands(...lines, 'ABSTRACT: We study visible islands in the plane.'), 'confirmed', what);
  }
});

// A first page's footnote can break after its bold label in more places than
// the line right after it: its words can straddle the break, or be others than
// "is available" and "can be found" ("accompanies this paper"), or the footnote
// can go on with the page's address.
test('pass 3: a footnote broken after its label, whatever words it goes on with, does not make an article a supplement', () => {
  const cases: Array<[string, string[]]> = [
    ['the footnote\'s words straddle the break', ['Electronic supplementary material', 'The online', 'version of this article contains supplementary material.']],
    ['"accompanies"', ['Supporting Information', 'Additional Supporting Information accompanies this paper at the publisher website.']],
    ['"this paper" first', ['Supplementary Information', 'This paper has supplementary files hosted by the publisher.']],
    ['"this article" first', ['Supplementary Information', 'This article has a supplement hosted by the publisher.']],
    ['the address on the next line', ['Supplementary Information', 'https://doi.org/10.1007/s00000-021-00000-0']],
    ['a DOI on the next line', ['Supplementary Information', 'DOI: 10.1007/s00000-021-00000-0']],
  ];
  for (const [what, under] of cases) {
    expectKind(underIslands(...under, 'Abstract', 'Text follows.'), 'confirmed', what);
  }
});

// With no label for the abstract, the lines under the byline run into the
// article's text, which a label is not read in: a contents list's entry, a
// section's heading or a supplement's label after the text has started.
test('pass 3: with no abstract label, a label after the article\'s text has started is no label', () => {
  const text = Array.from({ length: 18 }, (_, i) => `The argument of this section develops the case of ${i + 1} visible islands in the plane.`);
  for (const label of ['Online Appendix', 'Supplementary Material', 'Peer Review File', 'Supporting Information']) {
    expectKind(underIslands(...text, label), 'confirmed', label);
  }
  // A contents list that puts the page numbers on lines of their own.
  for (const heading of ['Contents', 'Table of Contents']) {
    expectKind(underIslands(heading, 'Introduction', '3', 'Online Appendix', '41'), 'confirmed', heading);
  }
  // The label is still read where the text has not started, or an abstract's label ends the front matter.
  expectKind(underIslands('Online Appendix', ...text), 'refuted');
  const keywords = 'Keywords: visible islands, lattice points, convex sets and the combinatorics of the plane';
  expectKind(underIslands(keywords, 'Online Appendix', 'Abstract', 'Text follows.'), 'refuted');
});

// What follows a label is read only up to the abstract's label: the abstract's
// own sentences ("... is available at", "... can be found in") are no footnote.
test('pass 3: the abstract that follows a label is not read as the footnote that breaks after it', () => {
  const sentence = 'We show that such islands are available at every scale and can be found in the plane.';
  expectKind(underIslands('Supplementary Material', 'Abstract', sentence), 'refuted');
  expectKind(underIslands('Online Appendix', 'Received: 1 May 2020', 'Abstract', sentence), 'refuted');
  // Inside a block that no abstract's label ends, the lines after a label are the page's own.
  expectKind(underIslands('Supplementary Information', 'The online version contains supplementary material.'), 'confirmed');
});

// A page number after a label is a contents entry's only where a contents
// heading stands above it: a supplement's cover page, or the numbers a byline
// sets on lines of their own for its affiliations, are no contents list.
test('pass 3: a label followed by a number, with no contents heading above it, is a supplement\'s label', () => {
  const cases: Array<[string, string[]]> = [
    ['a cover page', [ISLANDS_TITLE, ISLANDS_BYLINE, 'Supplementary Material', '1', 'Table S1: Sample coverage']],
    ['between a byline and its affiliations', [ISLANDS_TITLE, ISLANDS_BYLINE, '2', 'Online Appendix', '1', 'Department of Mathematics, University of Somewhere, Somewhere, 75236, Sweden', 'Abstract', 'Text follows.']],
  ];
  for (const [what, lines] of cases) {
    expectKind(islands(...lines), 'refuted', what);
  }
});

// "Appendix", "Supplement" and "Supporting data" alone head a section, a
// contents entry or a journal's banner as often as a supplement.
test('pass 3: one generic word under the title, or after its colon, is no label, and a banner broken after "to" is not a heading', () => {
  for (const label of ['Appendix', 'Appendices', 'Supplement', 'Supplementary', 'Supporting data', 'Supporting text']) {
    expectKind(underIslands(label, 'Abstract', 'Text follows.'), 'confirmed', label);
  }
  for (const label of ['Appendix', 'Supplement', 'Supplementary']) {
    const identity = islands(`${ISLANDS_TITLE} - ${label}`, ISLANDS_BYLINE, 'Abstract', 'Text follows.');
    assert.notEqual(identity.kind, 'refuted', `${label}: ${JSON.stringify(identity)}`);
  }
  for (const banner of ['Food Policy', 'Volume 106']) {
    expectKind(underIslands('Supplement to', banner, 'Abstract', 'Text follows.'), 'confirmed', banner);
  }
});

// Whatever the title's line goes on with before the label, a colon or a dash
// later in the line counts: a part number or a subtitle can come between.
test('pass 3: a title line that goes on with a part and then a label is a label under the title', () => {
  const identity = islands(`${ISLANDS_TITLE} - Part II: Supplementary Material`, ISLANDS_BYLINE, 'Abstract', 'Text follows.');
  expectKind(identity, 'refuted');
  assert.match((identity as { why: string }).why, /it prints its title followed by "Supplementary Material"/);
});

// A text extraction can run a line's words together ("SupplementaryInformation",
// "PeerReviewFile"), which a PLOS ONE PDF's whole text is, and a title is found
// by its letters, so it is found whichever way it is set. A label is read the
// same way: whatever the spacing of the title and of the label, a supplement or
// a peer review file is not the article.
const RUN_LABELS = [
  ...new Set([
    ...UNDER_LABELS.map(runTogether),
    'SUPPLEMENTARYINFORMATION', 'SupplementaryInformation', 'PeerReviewFile', 'SupplementaryMaterial', 'OnlineAppendix', 'ResponsetoReviewers',
    // The "&" of a label is one of its words, as it is spaced ("Supplementary Figures & Tables").
    'SupplementaryFigures&Tables',
  ]),
];
const RUN_TITLE = runTogether(ISLANDS_TITLE);
const RUN_BYLINE = runTogether(ISLANDS_BYLINE);
// A page that prints its title and byline set as the extraction sets them: with
// their spaces, or run together, and the label under the byline or above the title.
const PAGE_SHAPES: Array<[string, (label: string | undefined) => string[]]> = [
  ['under a spaced title', (label) => [ISLANDS_TITLE, ISLANDS_BYLINE, ...(label ? [label] : []), 'Abstract', 'A first sentence of the text follows.']],
  ['above a spaced title', (label) => [...(label ? [label] : []), ISLANDS_TITLE, ISLANDS_BYLINE, 'Abstract', 'A first sentence of the text follows.']],
  ['under a run-together title', (label) => [RUN_TITLE, RUN_BYLINE, ...(label ? [label] : []), 'Abstract', 'Afirstsentenceofthetextfollows.']],
  ['above a run-together title', (label) => [...(label ? [label] : []), RUN_TITLE, RUN_BYLINE, 'Abstract', 'Afirstsentenceofthetextfollows.']],
];

for (const [where, page] of PAGE_SHAPES) {
  test(`pass 3: the page that prints no label ${where} is the article (the control of the run-together labels)`, () => {
    expectKind(islands(...page(undefined)), 'confirmed');
  });
  for (const label of RUN_LABELS) {
    test(`pass 3: a run-together "${label}" ${where} shows the PDF is no article`, () => {
      const identity = islands(...page(label));
      assert.notEqual(identity.kind, 'confirmed', JSON.stringify(identity));
      expectKind(identity, 'refuted');
      assert.match((identity as { why: string }).why, new RegExp(escapeRe(label)));
    });
  }
}

test('pass 3: a title line that goes on with a run-together label after a colon or a dash shows the PDF is no article', () => {
  for (const [sep, label] of [[':', 'SupplementaryMaterial'], [' - ', 'OnlineAppendix'], [': ', 'PeerReviewFile'], ['—', 'ResponsetoReviewers']] as const) {
    const identity = islands(`${ISLANDS_TITLE}${sep}${label}`, ISLANDS_BYLINE, 'Abstract', 'Text follows.');
    expectKind(identity, 'refuted', label);
    assert.match((identity as { why: string }).why, new RegExp(`it prints its title followed by ".*", a ${LABEL_HEADING}`), label);
  }
});

test('pass 3: a run-together label between the title and the byline, and one a footnote\'s words do not follow, shows the PDF is no article', () => {
  expectKind(islands(RUN_TITLE, 'SupplementaryMaterial', RUN_BYLINE, 'Abstract', 'Text follows.'), 'refuted');
  expectKind(underIslands('Online Appendix', 'Abstract', 'Text follows.'), 'refuted');
  expectKind(underIslands('OnlineAppendixto', 'Table S1: Sample coverage'), 'refuted');
});

// Only a line that is the label and nothing else is one, as spaced: the letters
// of a label inside running text, a contents entry's number, a section's
// heading and a footnote's marker are no label.
test('pass 3: run-together words that are no label under the title leave the article an article', () => {
  const under: Array<[string, string[]]> = [
    ['a contents entry', ['SupplementaryMaterial45', 'Abstract', 'Text follows.']],
    ['a section heading', ['AppendixAProofs', 'Abstract', 'Text follows.']],
    ['a generic word alone', ['Appendix', 'Abstract', 'Text follows.']],
    ['a marker before the label', ['*SSupportingInformation', 'Abstract', 'Text follows.']],
    // The ACS marker's dotless i is not an i: a line that holds one is read as it is printed, spaced or glued to the label.
    ['a marker with a dotless i glued to the label', ['sıSupportingInformation', 'Abstract', 'Text follows.']],
    ['a sentence of the abstract', ['Wereadthesupportinginformationandtheonlineappendix.', 'Abstract', 'Text follows.']],
    ['a sentence that starts with a label', ['SupplementaryMaterialisavailableforthesemodels', 'Abstract', 'Text follows.']],
    ['a spaced sentence that holds a label', ['The online appendix tables show the results of the supplementary material', 'Abstract', 'Text follows.']],
    ['a contents list with its page numbers', ['Contents', 'Introduction', '3', 'OnlineAppendix', '41']],
  ];
  for (const [what, lines] of under) {
    expectKind(underIslands(...lines), 'confirmed', what);
    expectKind(islands(RUN_TITLE, RUN_BYLINE, ...lines), 'confirmed', `${what}, under a run-together title`);
  }
});

// The run-together reading is for a line whose words have no white space
// between them. A line that has white space between its letters, or punctuation
// between its words, is read as it is spaced, whatever its letters spell: the
// spaced patterns turn those lines away on purpose (a contents entry's dot
// leader, a section's subtitle, a marker before a label), and the letters of
// the line are not a second chance.
// The lines that are headings above a title, spaced (a colon, a bracket or a dash after the label's words), as they always were...
const SPACED_HEADINGS_ABOVE_TITLE = [
  'Supplementary Material: Methods',
  'Supplementary Tables . . . .',
  'Supplementary material: online',
  'Supplementary Material (online)',
  'Supplementary (Online)',
  'Supplementary-Material',
];
// ...and the lines that are no heading above a title either.
const SPACED_UNREAD_ABOVE_TITLE = [
  'Supplementary/Online Material',
  'sı Supporting Information',
  'Supporting-Information', 'Web-Appendix', 'Peer-Review File', 'Response-to-Reviewers',
  // The label's words and then words of its own, and a label with only some of its words run together.
  'Supplementary Material Methods and Results',
  'Supplementary InformationOnline', 'Online SupplementaryMaterial',
];
test('pass 3: a line with white space or punctuation between its words that the spaced reading turns away is no label, under the title or on its line', () => {
  for (const line of [...SPACED_HEADINGS_ABOVE_TITLE, ...SPACED_UNREAD_ABOVE_TITLE]) {
    expectKind(underIslands(line, 'Abstract', 'Text follows.'), 'confirmed', `under the byline: ${line}`);
    assert.notEqual(islands(ISLANDS_TITLE, line, ISLANDS_BYLINE, 'Abstract', 'Text follows.').kind, 'refuted', `between the title and the byline: ${line}`);
    assert.notEqual(islands(`${ISLANDS_TITLE}: ${line}`, ISLANDS_BYLINE, 'Abstract', 'Text follows.').kind, 'refuted', `after the title's colon: ${line}`);
  }
  for (const line of SPACED_UNREAD_ABOVE_TITLE) {
    expectKind(islands(line, ISLANDS_TITLE, ISLANDS_BYLINE, 'Abstract', 'Text follows.'), 'confirmed', `above the title: ${line}`);
  }
});

// A label set with its words spaced is read as it always was, and a run-together
// one with a mark after it ("SupplementaryMaterial.") is the label still.
test('pass 3: the spaced label and the run-together label with a full stop or a colon after it show the PDF is no article', () => {
  for (const line of ['Supplementary Material', 'Supplementary Material.', 'SupplementaryMaterial.', 'PeerReviewFile:', 'Peerreviewfile.']) {
    expectKind(underIslands(line, 'Abstract', 'Text follows.'), 'refuted', line);
  }
});

// A word that only starts like a heading's words is no heading above a title.
// "Appendix A" and "Supplement 2" are headings, set as one word or as two.
test('pass 3: a run-together word that merely starts like a heading is no heading above the title; one that ends in a number or a section marker is', () => {
  for (const page of PAGE_SHAPES.filter(([where]) => where.startsWith('above'))) {
    for (const word of ['Supplements', 'Supplementa', 'Appendixa']) {
      expectKind(islands(...page[1](word)), 'confirmed', `${page[0]}: ${word}`);
    }
    for (const word of ['Appendix2', 'SupplementS1', 'Supplement 2', 'Appendix A']) {
      expectKind(islands(...page[1](word)), 'refuted', `${page[0]}: ${word}`);
    }
  }
});

// What stands between the title and the byline. "Appendix", "Supplement" and
// "Supporting data" alone head a section as often as a supplement, so a heading
// that is no qualified label ("Supplement 2", "Appendix 2", "Supporting Data")
// is no title text: spaced, the title does not go on in it and is confirmed.
// The same words run together are not read so: "Supplement2", "SupplementS1",
// "Appendix2", "SupportingData", "SupportingText" and "Supplementto" can be a
// title's own words, so the title is not confirmed (uncertain), and a quotation
// found in the PDF is only unverifiable. Only a qualified label run together
// ("SupplementaryMaterial") is read, and it shows the PDF is no article.
test('pass 3: a spaced heading that is no qualified label, between the title and the byline, leaves the title confirmed', () => {
  for (const word of ['Supplement 2', 'Appendix 2', 'Supporting Data', 'Supporting Text']) {
    expectKind(islands(ISLANDS_TITLE, word, ISLANDS_BYLINE, 'Abstract', 'Text follows.'), 'confirmed', word);
  }
});

const RUN_HEADINGS = ['Supplement2', 'SupplementS1', 'Appendix2', 'SupportingData', 'SupportingText', 'Supplementto', 'Appendixto'];
test('pass 3: a run-together heading that is no qualified label, between the title and the byline, leaves the title unconfirmed, as before', () => {
  // The last five only start like a heading ("Supplements", "AppendixA") or mark a part ("Part2"), and were read so before.
  for (const word of [...RUN_HEADINGS, 'Supplements', 'Supplementa', 'Appendixa', 'AppendixA', 'Part2']) {
    for (const [what, page] of [
      ['a spaced title', [ISLANDS_TITLE, word, ISLANDS_BYLINE]],
      ['a run-together title', [RUN_TITLE, word, RUN_BYLINE]],
    ] as const) {
      const identity = islands(...page, 'Abstract', 'Text follows.');
      expectKind(identity, 'uncertain', `${word}, ${what}`);
      assert.match((identity as { why: string }).why, /its title goes on in the next line/, `${word}, ${what}`);
    }
  }
});

// Under the byline only a qualified label is read, so these headings leave the
// article an article.
test('pass 3: the same run-together headings under the byline leave the article an article', () => {
  for (const word of RUN_HEADINGS) {
    expectKind(underIslands(word, 'Abstract', 'Text follows.'), 'confirmed', word);
  }
});

// A footnote that breaks after its label is the page's own, as it is spaced.
// A run-together page runs the footnote's words together too, so the words
// that tell it are read in the letters of the line.
test('pass 3: a run-together footnote under a label that breaks after it does not make an article a supplement', () => {
  const cases: Array<[string, string[]]> = [
    ['Springer\'s, with its link', ['SupplementaryInformation', 'Theonlineversioncontainssupplementarymaterialavailableathttps://doi.org/10.1007/s00000-021-00000-0.']],
    ['Springer\'s, without one', ['SupplementaryInformation', 'Theonlineversioncontainssupplementarymaterial.']],
    ['"is available"', ['SupportingInformation', 'Supportinginformationforthisarticleisavailableontheweb.']],
    ['"accompanies"', ['SupportingInformation', 'AdditionalSupportingInformationaccompaniesthispaperatthepublisherwebsite.']],
    ['"this article"', ['SupplementaryInformation', 'Thisarticlehasasupplementhostedbythepublisher.']],
    ['the footnote\'s words straddle the break', ['ElectronicSupplementaryMaterial', 'Theonline', 'versionofthisarticlecontainssupplementarymaterial.']],
  ];
  for (const [what, under] of cases) {
    expectKind(underIslands(...under, 'Abstract', 'Text follows.'), 'confirmed', what);
  }
});

// A line's words can be run together over the label's end too ("Supplementary
// data" broken from its footnote).
test('pass 3: a supplement\'s heading that ends in "to" is read run together too, and a banner broken after it is not one', () => {
  expectKind(underIslands('SupplementaryMaterialto', 'Foodpolicy'), 'refuted');
  for (const rest of ['thisarticlecanbefoundonlineathttps://doi.org/10.1016/j.example.2020.1', 'thisarticleisavailableonline.']) {
    expectKind(underIslands('Supplementarydatato', rest, 'Abstract', 'Text follows.'), 'confirmed', rest);
  }
});

// A page whose byline runs over more than the title block's 30 lines holds its
// label under the byline, before the abstract's label, past the block's end.
test('pass 3: a label printed before the abstract, past a byline of more than 30 lines, shows the PDF is no article', () => {
  const authors = Array.from({ length: 34 }, (_, i) => `Author ${String.fromCharCode(65 + (i % 26))}${i}, University of Somewhere`);
  const lines = [ISLANDS_TITLE, ISLANDS_BYLINE, ...authors, 'Received: 29 January 2019'];
  expectKind(islands(...lines, 'Abstract', 'Text follows.'), 'confirmed', 'the control, with no label');
  for (const label of ['Peer Review File', 'PeerReviewFile', 'Supplementary Material', 'SupplementaryMaterial']) {
    const identity = islands(...lines, label, 'Abstract', 'Text follows.');
    expectKind(identity, 'refuted', label);
    assert.match((identity as { why: string }).why, new RegExp(`"${escapeRe(label)}" under its title is a`), label);
  }
  // A label after the abstract's label is the article's text, which no label is read in.
  expectKind(islands(...lines, 'Abstract', 'Peer Review File', 'Text follows.'), 'confirmed', 'past the abstract');
  // Running text before the abstract's label ends the front matter, as it does where no abstract's label is printed.
  const text = Array.from({ length: 3 }, (_, i) => `The argument of this section develops the case of ${i + 1} visible islands in the plane.`);
  expectKind(islands(...lines, ...text, 'Peer Review File', 'Abstract', 'Text follows.'), 'confirmed', 'after running text');
});

// Through Pass 3: the cited work's real quotation is found in the article
// whichever copy OpenAlex lists first, and a supplement is not read as it. The
// supplement-first order is also run on the visible-islands work in
// pass3-pdf-fetch.test.ts; here it is the review's own probe (Aragón 2022,
// the review's probe), whose BibTeX author is TeX-escaped and whose title ends in "?".
const ARAGON_QUOTE = 'yields pick up size-dependent market distortions and decreasing returns to scale';
const aragonSupplement = (label: string): Buffer =>
  textPdf([ARAGON_TITLE, ARAGON_BYLINE, label, 'Table S1: Sample coverage', 'Notes: counts of households per county.']);
const ARAGON_ARTICLE = textPdf([ARAGON_TITLE, ARAGON_BYLINE, 'Abstract', `We find that ${ARAGON_QUOTE}.`]);

for (const label of ['Supplementary Material', 'Online Appendix', 'Supporting Information', 'Peer Review File']) {
  test(`pass 3: a supplement with "${label}" under its title, listed before the article, is passed over for the article`, async () => {
    const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/supp.pdf': aragonSupplement(label), '/article.pdf': ARAGON_ARTICLE });
    assert.deepEqual(results.map((r) => r.verdict), ['OK'], showPass3(results));
    assert.match(results[0]!.reason, /article\.pdf/);
  });
}

test('pass 3: the article listed before its supplement is read, as before', async () => {
  const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/article.pdf': ARAGON_ARTICLE, '/supp.pdf': aragonSupplement('Online Appendix') });
  assert.deepEqual(results.map((r) => r.verdict), ['OK'], showPass3(results));
});

test('pass 3: a supplement with its label under its title, and no article to read, leaves the quotation unverifiable, not NOT_FOUND', async () => {
  const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/supp.pdf': aragonSupplement('Supplementary Material') });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.match(results[0]!.reason, /supp\.pdf: not the cited work: "Supplementary Material" under its title is a supplement's or an appendix's heading/);
});

// Through Pass 3: a PDF whose only copy of a quotation is a page that prints
// such a heading between its title and its byline is not read as the article.
for (const word of ['Supplement2', 'SupplementS1', 'Appendix2', 'SupportingData']) {
  test(`pass 3: a quotation held only by a PDF with "${word}" between its title and byline is unverifiable, not OK`, async () => {
    const pdf = textPdf([ARAGON_TITLE, word, ARAGON_BYLINE, 'Abstract', `We find that ${ARAGON_QUOTE}.`]);
    const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/supp.pdf': pdf });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  });
}

// Each case is a test of its own: the mock registries answer a path with its
// first reply for the whole of a test.
for (const above of [
  'Supplementary Information The online version contains supplementary material available online.',
  'Supplement to Volume 106',
  // A journal's banner, and Springer Nature's footnotes with a colon.
  'Supplement to Food Policy',
  'Supplementary Information: The online version contains supplementary material available at',
  'Electronic supplementary material: The online version of this article contains supplementary material, which is available to authorized users.',
  // A footnote that says where its supplement "can be found".
  'Supplementary material for this article can be found online.',
  'Supplementary data for this article may be found online.',
  'Supporting information for this article can be accessed online.',
]) {
  test(`pass 3: "${above.slice(0, 64)}", which only starts like a supplement's heading, does not make an article a supplement`, async () => {
    const results = await pass3(ARAGON_DRAFT, ARAGON_BIB, { '/article.pdf': aragonArticle([above]) });
    // Checked against the article, so the made-up wording is refused.
    assert.deepEqual(results.map((r) => r.verdict), ['NOT_FOUND'], showPass3(results));
    assert.doesNotMatch(results[0]!.reason, /heading/);
  });
}

// The same footnote or banner, broken after "to" ("Supplementary material
// to" / "this article is available online."): pdf.js can read a first page's
// footnote before its title. What follows the "to" is not the title, nor the
// work's authors or "the article", so the line is no supplement's heading,
// and the article is still the article.
for (const above of [
  ['Supplementary material to', 'this article is available online.'], ['Supplementary data to', 'this article can be found online.'],
  ['Supplementary material to', 'this article may be found online.'], ['Supplementary data to', 'this article appears in the online edition.'],
  ['Supplement to', 'Food Policy'], ['Supplement to', 'Volume 106'], ['Supplement to', 'Food Policy 106 (2022) 102168'],
  ['Supplementary Information to', 'Food Policy 106, 102168 (2022)'],
]) {
  test(`pass 3: "${above.join(' / ')}" above an article's title does not make it a supplement`, async () => {
    const draft = [
      '# Results',
      '',
      'Farm size measures "pick up size-dependent market distortions and decreasing returns to scale" [@aragon2022, p. 1].',
      '',
      ARAGON_DRAFT,
    ].join('\n');
    const results = await pass3(draft, ARAGON_BIB, { '/article.pdf': aragonArticle(above) });
    assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
    for (const r of results) assert.doesNotMatch(r.reason, /heading|could not confirm/);
  });
}

// Only a footnote's rest ("this article ...") is let off after a line broken
// after "to": another work's running text there still may be that work's.
test('pass 3: running text under a line that ends in "to", above an article\'s title, still leaves the article unconfirmed', async () => {
  const draft = [
    '# Results',
    '',
    'Farm size measures "pick up size-dependent market distortions and decreasing returns to scale" [@aragon2022, p. 1].',
    '',
    ARAGON_DRAFT,
  ].join('\n');
  const above = ['Supplementary material to', 'In this reply we argue that the original authors overlooked a confound in their delay task.'];
  const results = await pass3(draft, ARAGON_BIB, { '/article.pdf': aragonArticle(above) });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'NOT_FOUND'], showPass3(results));
  assert.match(results[0]!.reason, new RegExp(`could not confirm is the cited work \\("${escapeRe(above[1]!)}" above the title may be another work's\\)`));
});

// A commentary or a reply prints the work it is about under its own title and
// byline: that work's title, then its authors as a reference names them.
// Frontiers' General Commentary also prints the work's title in its own
// ("Commentary: <title>").
const doeBib = (title: string): string =>
  `@article{doe2014,\n  title = {${title}},\n  author = {Doe, Jane and Roe, Kim},\n  journal = {Journal of Fixtures},\n` +
  '  volume = {5},\n  pages = {123},\n  year = {2014},\n  doi = {10.0000/pensmith-commentary-target}\n}\n';
const COMMENTARY_SAYS = 'This commentary argues that the authors overstate what rhythm does for attention in speech.';
const COMMENTARY_DRAFT = 'Doe and Roe concede that "the authors overstate what rhythm does for attention in speech" [@doe2014, p. 2].\n';
const commentaries = (title: string): Record<string, string[]> => ({
  'an opinion piece "A commentary on" the work': [
    'OPINION', 'Why rhythm is not attention', 'John Smith', 'University of Somewhere', 'A commentary on', title,
    'by Doe, J., and Roe, K. (2014). Journal of Fixtures 5:123.', COMMENTARY_SAYS,
  ],
  'a reply': ['Why rhythm is not attention', 'John Smith', 'A reply to', title, 'by Doe, J., and Roe, K.', COMMENTARY_SAYS],
  'a General Commentary': [
    'GENERAL COMMENTARY', `Commentary: ${title}`, 'John Smith*', 'Department of Psychology, University of Somewhere, Somewhere, UK',
    '*Correspondence: John Smith', 'Edited by: Jane Editor, University of Elsewhere, UK', 'A commentary on', title,
    'by Doe, J., and Roe, K. (2014). Journal of Fixtures 5:123.', COMMENTARY_SAYS,
  ],
});

for (const title of ['Time cells in the hippocampus', 'Attention is not unitary', 'Rhythmic entrainment and the temporal structure of attention in speech']) {
  for (const [kind, lines] of Object.entries(commentaries(title))) {
    test(`pass 3: ${kind} that reprints "${title}" and its authors is not that work, so its own sentence is not verified as the work's`, async () => {
      const results = await pass3(COMMENTARY_DRAFT, doeBib(title), { '/c.pdf': textPdf(lines) });
      assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
      assert.match(results[0]!.reason, /c\.pdf: not the cited work: .*a notice's heading/);
    });
  }
}

// Other journals open a commentary, a discussion or a reply with other words,
// on a line of their own between its own title and byline and the work's.
const TIME_CELLS = 'Time cells in the hippocampus';
// The work as a reference names it: as a journal club or a highlight prints
// it (DOE_REF), and as a Frontiers sidebar's citation line does (FRONTIERS_REF).
const DOE_REF = `Doe J, Roe K (2014) ${TIME_CELLS}. Brain Sci 5:123.`;
const FRONTIERS_REF = `Doe J and Roe K (2014) ${TIME_CELLS}. Front. Psychol. 5:123.`;
/** The work, as pdfIdentity is asked about it. */
const DOE_ROE_WORK = { title: TIME_CELLS, names: [{ family: 'Doe' }, { family: 'Roe' }] };
/** A piece about the work: `above`, then the work's title and authors as a reference names them, then the piece's own sentence. */
const overTimeCells = (above: readonly string[]): string[] => [...above, TIME_CELLS, 'by Doe, J., and Roe, K. (2014). Front. Psychol. 5:123.', COMMENTARY_SAYS];
const aboutTimeCells = (intro: readonly string[]): string[] => overTimeCells(['Why rhythm is not attention', 'John Smith', 'University of Somewhere', ...intro]);
/** The reason Pass 3 gives for a PDF it reads but could not confirm, as `line` above the title may be another work's. */
const anotherWorks = (line: string): RegExp =>
  new RegExp(`could not confirm is the cited work \\("${escapeRe(line)}" above the title may be another work's\\)`);
for (const intro of [
  ['Discussion of'], ['Invited commentary on'], ['Invited Commentary on'], ['Authors\' reply to'], ['Authors’ Response to'], ['Author\'s reply to'],
  ['Re:'], ['Commentary to'], ['A commentary to'], ['Commentary regarding'], ['Rejoinder to'],
]) {
  test(`pass 3: a commentary that opens "${intro[0]}" above the work's title and authors is not that work`, async () => {
    const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': textPdf(aboutTimeCells(intro)) });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, new RegExp(`c\\.pdf: not the cited work: "${intro[0]}" above its title is a notice's heading`));
  });
}

// The same openings with the work's title on their own line.
for (const line of [`Re: ${TIME_CELLS}`, `Discussion of “${TIME_CELLS}” by Doe and Roe`, `Authors’ reply to “${TIME_CELLS}”`]) {
  test(`pass 3: a commentary headed "${line}" is not the work it names`, async () => {
    const pdf = textPdf(['Why rhythm is not attention', 'John Smith', line, COMMENTARY_SAYS]);
    const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': pdf });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, /c\.pdf: not the cited work: it prints its title within .*, a notice's heading/);
  });
}

// A bare label ("Reply", "Rejoinder") is no notice: a reply's own PDF prints
// it above its own title. With it, or with no opening line at all, another
// work's title and its one-name byline above the work's title still mean the
// PDF may be that other work, so a sentence of it is not verified as the
// work's.
for (const intro of [['Rejoinder'], ['Reply'], ['Response'], []]) {
  test(`pass 3: another work's title and one-name byline above the work's title, with ${intro.length ? `"${intro[0]}"` : 'no opening line'}, is not confirmed as the work`, async () => {
    const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': textPdf(aboutTimeCells(intro)) });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, /^quote found word for word, but in the .*\/c\.pdf, which pensmith could not confirm is the cited work \("John Smith" above the title may be another work's\)/);
  });
}

test('pass 3: another work\'s title over a one-name byline with its affiliation on the same line is not confirmed as the work', async () => {
  const pdf = textPdf(['Why rhythm is not attention', 'John Smith, University of Somewhere', 'Reply', TIME_CELLS, 'by Doe, J., and Roe, K.', COMMENTARY_SAYS]);
  const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': pdf });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.match(results[0]!.reason, anotherWorks('John Smith, University of Somewhere'));
});

// Most journals set a title in title case or in capitals, which can read as a
// name of many words, and many give it a subtitle after a colon. Either way it
// is a title, and the one name under it is its byline.
for (const above of [
  ['Time Cells Revisited: Rhythm Not Attention', 'John Smith'],
  ['Time Cells Revisited: Rhythm Not Attention', 'John Smith', 'Reply'],
  ['TIME CELLS REVISITED: RHYTHM NOT ATTENTION', 'John Smith'],
  ['Time Cells Revisited: Rhythm Not Attention', 'John Smith, University of Somewhere'],
  ['Why Rhythm Is Not Attention', 'John Smith'],
  ['WHY RHYTHM IS NOT ATTENTION', 'John Smith'],
  ['Why Rhythm Is Not Attention', 'John Smith, University of Somewhere'],
  // A short title of three or four capitalised words reads as one name, but a
  // name stacked over another lone name is rare in a work's own opening.
  ['Rhythmic Attention Revisited', 'John Smith'],
  ['Time Cells Reconsidered', 'John Smith'],
  ['RHYTHMIC ATTENTION REVISITED', 'John Smith'],
  ['Hippocampal Timing Mechanisms Reconsidered', 'John Smith'],
  ['Rhythmic Attention Revisited', 'John Smith', 'Reply'],
]) {
  test(`pass 3: another work's title "${above[0]}" over the byline "${above[1]}" above the work's title is not confirmed as the work`, async () => {
    const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': textPdf(overTimeCells(above)) });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, anotherWorks(above[1]!));
  });
}

// Some journals set a commentary's byline "By" its author, or with the
// author's email on the same line.
for (const byline of ['By John Smith', 'BY JOHN SMITH', 'John Smith (john.smith@somewhere.edu)', 'John Smith john.smith@somewhere.edu']) {
  for (const intro of [['Reply'], []]) {
    test(`pass 3: another work's title over the byline "${byline}", with ${intro.length ? `"${intro[0]}"` : 'no opening line'}, is not confirmed as the work`, async () => {
      const pdf = textPdf(overTimeCells(['Why rhythm is not attention', byline, ...intro]));
      const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': pdf });
      assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
      assert.match(results[0]!.reason, anotherWorks(byline));
    });
  }
}

// A byline of two names or more is another work's under a label or with no
// title above it, also when set "By" its authors, with an email after them or
// with their affiliation on the same line.
for (const byline of [
  'By John Smith and Ann Other', 'BY JOHN SMITH AND ANN OTHER', 'John Smith and Ann Other (john.smith@somewhere.edu)',
  'John Smith and Ann Other john.smith@somewhere.edu', 'John Smith and Ann Other, University of Somewhere',
]) {
  for (const intro of [['Reply'], ['COMMENTARY'], []]) {
    test(`pass 3: the byline "${byline}"${intro.length ? ` under "${intro[0]}"` : ''} above the work's title is another work's`, async () => {
      const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': textPdf(overTimeCells([...intro, byline])) });
      assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
      assert.match(results[0]!.reason, anotherWorks(byline));
    });
  }
}

// Only a journal's editors and reviewers are listed under their field's
// label, not another work's authors: a byline under any other label, two
// names or a name with initials alone set below a reviewer, or a reviewer
// list with its own title above it, is still another work's.
for (const above of [
  ['Why rhythm is not attention', 'Written by:', 'John R. Smith, University of Somewhere'],
  ['Commentary by:', 'John R. Smith, University of Somewhere'],
  ['Why rhythm is not attention', '*Correspondence:', 'John R. Smith, University of Somewhere'],
  ['From the Editor:', 'John R. Smith, University of Somewhere'],
  ['Why rhythm is not attention', 'Reviewed by:', 'Maria R. Rossi, University of Elsewhere, Spain', 'John R. Smith and Ann Other'],
  ['Reply', 'Reviewed by:', 'Maria R. Rossi', 'John R. Smith'],
  ['Reviewed by:', 'Maria R. Rossi', 'Why Rhythm Is Not Attention', 'John R. Smith, University of Somewhere'],
  // One name with its affiliation or email set under a list whose names
  // above it have none, or under a label that gives its one name on its own
  // line with none: a list sets each of its names the same way, so this is a
  // byline set under a sidebar. And two names right under a label alone on
  // its line, whose value is elsewhere.
  ['Why rhythm is not attention', 'Reviewed by:', 'Maria R. Rossi', 'John R. Smith, University of Somewhere'],
  ['Why rhythm is not attention', 'Reviewed by:', 'Maria R. Rossi', 'John R. Smith (john.smith@somewhere.edu)'],
  ['COMMENTARY', 'Reviewed by:', 'Maria R. Rossi', 'John R. Smith, University of Somewhere'],
  ['Reviewed by:', 'Maria Rossi', 'John R. Smith, University of Somewhere'],
  ['Why rhythm is not attention', 'Edited by: Anna M. Verdi', 'John R. Smith, University of Somewhere'],
  ['Why rhythm is not attention', 'Editor:', 'John R. Smith and Ann Other'],
  ['Why rhythm is not attention', 'Reviewed by:', 'John Smith and Ann Other (john.smith@somewhere.edu)'],
]) {
  test(`pass 3: the byline "${above.at(-1)}" under "${above.slice(0, -1).join(' / ')}" above the work's title is not confirmed as the work`, async () => {
    const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/c.pdf': textPdf(overTimeCells(above)) });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, /could not confirm is the cited work \(".*" above the title may be another work's\)/);
  });
}

// The work's own PDF, with a real sentence of it and a made-up one.
const OWN_SAYS = 'Hippocampal neurons fire at successive moments of a delay between two events.';
const OWN_DRAFT = [
  '# Results',
  '',
  'Doe and Roe report that "hippocampal neurons fire at successive moments of a delay" [@doe2014, p. 1].',
  '',
  'They add that "hippocampal neurons never fire during a delay" [@doe2014, p. 1].',
  '',
].join('\n');

// A journal's sidebar, which pdf.js can read before the title, names its
// editors and reviewers one to a line, under a field's label or an
// affiliation, not under a title.
for (const reviewed of ['Reviewed by:', 'Reviewed by']) {
  test(`pass 3: a work's own PDF whose sidebar ("${reviewed}") is read above its title is the work`, async () => {
    const own = textPdf([
      'OPEN ACCESS', 'Edited by:', 'Jane Editor,', 'University of Elsewhere, UK', reviewed, 'John Reviewer,', 'University of Somewhere, UK',
      'Ann Other, Institute of Things, Germany', '*Correspondence:', 'Jane Doe', TIME_CELLS, 'Jane Doe and Kim Roe', 'Abstract', OWN_SAYS,
    ]);
    const results = await pass3(OWN_DRAFT, doeBib(TIME_CELLS), { '/own.pdf': own });
    assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
    for (const r of results) assert.doesNotMatch(r.reason, /could not confirm/);
  });
}

// A work's own PDF can print its title within a longer line above its title
// that is no other work's: a manuscript's running head, or the work's own
// citation line, which names its authors before the title as a reference
// does. Such a PDF is still the work.
for (const [title, above] of [
  ['Deep Learning', ['Running head: DEEP LEARNING']],
  [TIME_CELLS, ['Running head: TIME CELLS IN THE HIPPOCAMPUS']],
  ['Time Cells in the Hippocampus', ['Citation: Doe J, Roe K. Time Cells in the Hippocampus. Brain Sci. 2014, 5, 123.']],
  [TIME_CELLS, [`Citation: Doe J, Roe K. ${TIME_CELLS}. Brain Sci. 2014, 5, 123.`]],
  [TIME_CELLS, [`Doe, J., & Roe, K. (2014). ${TIME_CELLS}. Brain Sci., 5, 123.`]],
  [TIME_CELLS, [`Please cite this article as: J. Doe, K. Roe, ${TIME_CELLS}, Brain Sci. (2014)`]],
  [TIME_CELLS, [`To cite this article: Jane Doe & Kim Roe (2014) ${TIME_CELLS}, Brain Sci, 5:2, 123-145`]],
  // A citation line that wraps before or after the title.
  [TIME_CELLS, ['Citation: Doe J, Roe K.', `${TIME_CELLS}. Brain Sci. 2014, 5, 123.`]],
  [TIME_CELLS, [`Citation: Doe J, Roe K. ${TIME_CELLS}.`, 'Brain Sci. 2014, 5, 123.']],
  // Its label on a line of its own, under the dates of a journal's sidebar, as Frontiers sets them.
  [TIME_CELLS, ['Accepted: 8 May 2014', 'Published: 12 May 2014', 'Citation:', FRONTIERS_REF]],
  // Under the sidebar's other fields: an editor named under the field's label, keywords.
  [TIME_CELLS, ['Edited by:', 'Jane Editor', 'Citation:', FRONTIERS_REF]],
  [TIME_CELLS, ['Keywords: time cells, hippocampus, memory', `Citation: ${FRONTIERS_REF}`]],
  [TIME_CELLS, ['Research Article', `Cite this article as: Doe and Roe: ${TIME_CELLS}. BMC Neurosci 2014, 5:123.`]],
  [TIME_CELLS, ['Academic Editor: Jane Editor', `Citation: Doe, J.; Roe, K. ${TIME_CELLS}. Brain Sci. 2014, 5, 123.`]],
  [TIME_CELLS, ['Reviewed by: John Reviewer', `Citation: ${FRONTIERS_REF}`]],
  [TIME_CELLS, ['Correspondence: Jane Doe', `Citation: ${FRONTIERS_REF}`]],
  [TIME_CELLS, ['Correspondence to: Jane Doe', `Citation: ${FRONTIERS_REF}`]],
  [TIME_CELLS, ['Reprint requests to: Jane Doe', `Citation: ${FRONTIERS_REF}`]],
  // A field's label of the sidebar's own, with its value on the next line, is no heading that introduces another work.
  [TIME_CELLS, ['DOI:', `Citation: ${FRONTIERS_REF}`]],
  [TIME_CELLS, ['Specialty section:', `Citation: ${FRONTIERS_REF}`]],
  [TIME_CELLS, ['Funding:', 'Citation:', FRONTIERS_REF]],
  // Reviewers named one to a line under the field's label.
  [TIME_CELLS, ['Reviewed by:', 'Maria Rossi', 'Paolo Bianchi', 'Citation:', FRONTIERS_REF]],
  // ... and right above the title, a name of three words first.
  [TIME_CELLS, ['Reviewed by:', 'Maria Rossi', 'Paolo Bianchi']],
  [TIME_CELLS, ['Reviewed by:', 'Anna Maria Verdi', 'Paolo Bianchi']],
  // The work's own byline, set "By" its authors above its title, or with an email or an affiliation.
  [TIME_CELLS, ['Research Article', 'By Jane Doe and Kim Roe']],
  [TIME_CELLS, ['Research Article', 'By Jane Doe and Kim Roe (jane.doe@somewhere.edu)']],
  [TIME_CELLS, ['Jane Doe and Kim Roe, University of Somewhere']],
  // A sidebar's reviewer with an affiliation on the same line that ends in a full stop.
  [TIME_CELLS, ['Reviewed by:', 'Ann Other, Institute of Things, Germany.']],
  // Editors and reviewers with initials, and an affiliation or an email on
  // their line, or set "By"; in a list, one to a line.
  [TIME_CELLS, ['Reviewed by:', 'Maria R. Rossi, University of Elsewhere, Spain']],
  [TIME_CELLS, ['Academic Editor:', 'Paolo G. Bianchi (University of Pisa)']],
  [TIME_CELLS, ['Edited by:', 'Anna M. Verdi (anna.verdi@unimi.it)']],
  [TIME_CELLS, ['Edited by:', 'By Anna M. Verdi']],
  [TIME_CELLS, ['Reviewed by:', 'J. Reviewer']],
  [TIME_CELLS, [
    'OPEN ACCESS', 'Edited by:', 'Anna M. Verdi, University of Somewhere, Italy', 'Reviewed by:',
    'Maria R. Rossi, University of Elsewhere, Spain', 'Paolo G. Bianchi, University of Pisa, Italy',
  ]],
  [TIME_CELLS, [
    'Reviewed by:', 'Maria R. Rossi, University of Elsewhere', 'Paolo G. Bianchi, University of Pisa', 'Citation:',
    FRONTIERS_REF,
  ]],
  // Each name in the list set the same way: with an email, under a label
  // that gives its first name and affiliation on its line, or with an
  // affiliation that runs on to the next line.
  [TIME_CELLS, ['Reviewed by:', 'Maria R. Rossi (maria.rossi@elsewhere.es)', 'Paolo G. Bianchi (paolo.bianchi@unipi.it)']],
  [TIME_CELLS, ['Edited by: Anna M. Verdi, University of Somewhere', 'Maria R. Rossi, University of Elsewhere']],
  [TIME_CELLS, [
    'Reviewed by:', 'Maria R. Rossi, Department of Psychology,', 'University of Elsewhere, Spain', 'Paolo G. Bianchi, University of Pisa, Italy',
  ]],
] as const) {
  test(`pass 3: a work's own PDF with "${above.join(' / ').slice(0, 120)}" above its title is the work`, async () => {
    const own = textPdf([...above, title, 'Jane Doe and Kim Roe', 'Abstract', OWN_SAYS]);
    const results = await pass3(OWN_DRAFT, doeBib(title), { '/own.pdf': own });
    assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
    for (const r of results) assert.doesNotMatch(r.reason, /could not confirm/);
  });
}

// Two names on a line right under a reviewers' label alone on its line, or a
// reviewer with an affiliation listed under one without, read as a
// commentary's byline set under a sidebar does. The work's own PDF set that
// way is not confirmed: a real sentence of it is unverifiable, never OK, and
// a made-up one is still NOT_FOUND.
for (const above of [
  ['Reviewed by:', 'Maria Rossi and Paolo Bianchi (maria@x.edu)'],
  ['Reviewed by:', 'Maria Rossi', 'Paolo G. Bianchi, University of Pisa'],
]) {
  test(`pass 3: a work's own PDF with "${above.join(' / ')}" above its title is not confirmed, and a made-up quote is still NOT_FOUND`, async () => {
    const own = textPdf([...above, TIME_CELLS, 'Jane Doe and Kim Roe', 'Abstract', OWN_SAYS]);
    const results = await pass3(OWN_DRAFT, doeBib(TIME_CELLS), { '/own.pdf': own });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE', 'NOT_FOUND'], showPass3(results));
    assert.match(results[0]!.reason, new RegExp(`could not confirm is the cited work \\("${escapeRe(above.at(-1)!)}" above the title may be another work's\\)`));
  });
}

// A work about the cited one that names its authors before the title, as
// prose or as a reference does, is still not confirmed as the work. A
// journal club, a highlight or an evaluation prints a reference to the work
// under its own title or label, with no byline of its own above the work's.
for (const [above, below] of [
  [['Retrospective', `Doe and Roe’s “${TIME_CELLS}” revisited`, 'John Smith']],
  [[`Revisiting Doe J, Roe K. ${TIME_CELLS}`, 'John Smith, University of Somewhere']],
  [[`Revisiting Doe J, Roe K. ${TIME_CELLS}`, 'J. Smith']],
  [[`Revisiting Doe J, Roe K. ${TIME_CELLS}`]],
  [['Journal Club', 'Why rhythm is not attention', DOE_REF]],
  [['Journal Club', 'Why rhythm is not attention', `Citation: ${DOE_REF}`]],
  [['Evaluation of:', `Doe J, Roe K. ${TIME_CELLS}. Brain Sci 2014;5:123.`]],
  [['Research Highlight', 'Doe J, Roe K.', `${TIME_CELLS}. Brain Sci 2014;5:123.`]],
  // The same with a citation's label, which a sidebar's own citation line prints.
  [['Evaluation of:', `Citation: Doe J, Roe K. ${TIME_CELLS}. Brain Sci 2014;5:123.`]],
  [['Research Highlight', `Citation: ${DOE_REF}`]],
  // A reference no title rule reads as a line of its own ("5:123 (2014)").
  [['Why rhythm is not attention', `Doe J, Roe K. ${TIME_CELLS}. Brain Sci 5:123 (2014).`]],
  // The commentary's byline set below the work's.
  [['Why rhythm is not attention', DOE_REF], ['John Smith']],
  [[`Citation impact of Doe and Roe: ${TIME_CELLS}`]],
  // A labelled reference under another title in title case or capitals.
  [['Why Rhythm Is Not Attention', `Citation: ${DOE_REF}`]],
  [['WHY RHYTHM IS NOT ATTENTION', `Citation: ${DOE_REF}`]],
  [['Timing Without Time Cells', `Cite as: ${DOE_REF}`]],
  [['Why Rhythm Is Not Attention', 'Citation:', DOE_REF]],
  [['Time Cells Revisited: Rhythm Not Attention', `Citation: ${DOE_REF}`]],
  // A short title of a few capitalised words, which reads as one name, over a
  // citation line on one line or two, and a title that reads as two names.
  [['Rhythmic Attention Revisited', `Citation: ${DOE_REF}`]],
  [['TIME CELLS RECONSIDERED', `Citation: ${DOE_REF}`]],
  [['RHYTHMIC ATTENTION REVISITED', `Citation: ${DOE_REF}`]],
  [['Rhythmic Attention Revisited', 'Citation:', DOE_REF]],
  [['TIME CELLS RECONSIDERED', 'Citation:', DOE_REF]],
  [['Rhythm and Attention', `Citation: ${DOE_REF}`]],
  // A title that names the work's authors, which reads as two names ("Why Doe", "Roe Are Wrong").
  [['Why Doe and Roe Are Wrong', `Citation: ${DOE_REF}`]],
  [['What Doe and Roe Missed', 'Citation:', DOE_REF]],
  // ... or as one name that ends in a full stop, of more words than a name has.
  [["Doe's Hippocampal Clock Model Reconsidered.", `Citation: ${DOE_REF}`]],
  [["Doe's Hippocampal Clock Model Reconsidered.", 'Citation:', DOE_REF]],
  [["DOE'S HIPPOCAMPAL CLOCK MODEL RECONSIDERED.", `Citation: ${DOE_REF}`]],
  // A reference under a field's label that introduces it, or a précis's.
  [['Source:', DOE_REF]],
  [['Paper:', DOE_REF]],
  [['Précis', DOE_REF]],
  [['Target article:', `Citation: ${DOE_REF}`]],
] as Array<[string[], string[]?]>) {
  test(`pass 3: "${above.join(' / ').slice(0, 70)}"${below ? ` and "${below.join(' / ')}" below` : ''} over the work's title and byline is not confirmed as the work`, async () => {
    const pdf = textPdf([...above, TIME_CELLS, 'Jane Doe and Kim Roe', ...(below ?? []), COMMENTARY_SAYS]);
    const results = await pass3(COMMENTARY_DRAFT, doeBib(TIME_CELLS), { '/r.pdf': pdf });
    assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
    assert.match(results[0]!.reason, /^quote found word for word, but in the .*\/r\.pdf, which pensmith could not confirm is the cited work \(/);
  });
}

// pdf.js can give an accent as a letter and a combining mark ("Précis"),
// which the test PDF's font cannot print, so the PDF's text is read directly.
test('pass 3: a précis\'s heading with its accent as a combining mark, over a reference to the work, is not confirmed as the work', () => {
  const decomposed = 'Précis'.normalize('NFD');
  assert.notEqual(decomposed, 'Précis');
  for (const reference of [DOE_REF, `Citation: ${DOE_REF}`]) {
    const text = [decomposed, reference, TIME_CELLS, 'Jane Doe and Kim Roe', COMMENTARY_SAYS].join('\n');
    const identity = pdfIdentity(text, DOE_ROE_WORK);
    assert.equal(identity.kind, 'uncertain', reference);
  }
});

// A commentary's title can name the authors it answers, and then reads as
// two names ("Why Doe", "Roe Are Wrong"); a word that a title prints and a
// name does not shows it is a title, over a citation line on one line or two.
test('pass 3: a title in title case or capitals that names the work\'s authors, over a citation line, is not confirmed as the work', () => {
  const titles = [
    'Beyond Doe and Roe', 'Against Doe and Roe', 'Why Doe and Roe Are Wrong', 'Time Without Doe and Roe', 'After Doe and Roe',
    'Not So Fast, Doe and Roe', 'BEYOND DOE AND ROE', 'Beyond Time Cells, Doe and Roe', 'What Doe and Roe Missed',
  ];
  for (const title of titles) {
    for (const cite of [[`Citation: ${DOE_REF}`], ['Citation:', DOE_REF]]) {
      const text = [title, ...cite, TIME_CELLS, 'Jane Doe and Kim Roe', COMMENTARY_SAYS].join('\n');
      const identity = pdfIdentity(text, DOE_ROE_WORK);
      assert.equal(identity.kind, 'uncertain', [title, ...cite].join(' / '));
    }
  }
});

// A journal's citation line, the place and dates of a conference, "RESEARCH
// ARTICLE" and "Open access, freely available online" are page furniture when
// they are the whole line: the work's own PDF prints them above its title, and
// nothing in them is another work's. A line that holds the same words within a
// longer title is a title, whatever it starts with.
const FURNITURE_LINES = [
  'Atmos. Chem. Phys., 20, 1–13, 2020',
  'Minneapolis, Minnesota, June 2 - June 7, 2019.',
  'RESEARCH ARTICLE',
  'RESEARCHARTICLE',
  'Open access, freely available online',
];
// A work with no personal author has no byline to name: its title must be the first line that can be one.
const CORPORATE_WORK = { title: TIME_CELLS, names: [] };

test('pass 3: a line of page furniture of a journal or a conference above a work\'s title and byline is not another work\'s', () => {
  for (const line of FURNITURE_LINES) {
    assert.equal(pdfIdentity([line, TIME_CELLS, 'Jane Doe and Kim Roe', 'Abstract We study time.'].join('\n'), DOE_ROE_WORK).kind, 'confirmed', line);
    assert.equal(pdfIdentity([line, TIME_CELLS, 'Abstract We study time.'].join('\n'), CORPORATE_WORK).kind, 'confirmed', line);
  }
});

test('pass 3: a PDF of another work under such a line, or with that work\'s title above it, is still not the work', () => {
  for (const line of FURNITURE_LINES) {
    const other = ['Why rhythm is not attention', 'John Smith'];
    assert.notEqual(pdfIdentity([line, ...other, 'Abstract We study time.'].join('\n'), DOE_ROE_WORK).kind, 'confirmed', line);
    assert.notEqual(pdfIdentity([...other, line, TIME_CELLS, 'Jane Doe and Kim Roe', 'Abstract We study time.'].join('\n'), DOE_ROE_WORK).kind, 'confirmed', line);
    assert.notEqual(pdfIdentity([...other, line, TIME_CELLS, 'Abstract We study time.'].join('\n'), CORPORATE_WORK).kind, 'confirmed', line);
  }
});

test('pass 3: a line that holds such words only within a title is another work\'s title above the work\'s', () => {
  for (const above of [
    'Open access, freely available online data and their users',
    'Chem. Phys., 20, 1–13, 2020 and what came after',
    'Minneapolis, Minnesota, June 2 - June 7, 2019 and the Trouble with Footers',
  ]) {
    assert.equal(pdfIdentity([above, TIME_CELLS, 'Abstract We study time.'].join('\n'), CORPORATE_WORK).kind, 'uncertain', above);
  }
});

test('pass 3: a commentary listed after the work\'s own doubtful copy is not read in its place', async () => {
  const title = 'Time cells in the hippocampus';
  // pdf.js ran the label into the title, so the work's own copy is only suspected of being it.
  const own = textPdf([
    'ORIGINAL RESEARCH ARTICLE Time cells in the hippocampus',
    'Jane Doe1* and Kim Roe2',
    'Abstract',
    'Hippocampal neurons fire at successive moments of a delay between two events.',
  ]);
  const draft = 'Doe and Roe report that "hippocampal neurons fire at successive moments of a delay" [@doe2014, p. 1].\n';
  const results = await pass3(draft, doeBib(title), { '/own.pdf': own, '/c.pdf': textPdf(commentaries(title)['a General Commentary']!) });
  // Found in the work's own copy, which is not confirmed, rather than refused against the commentary.
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.match(results[0]!.reason, /^quote found word for word, but in the .*\/own\.pdf, which pensmith could not confirm/);
});

test('pass 3: a PDF that prints the work\'s title within a longer line above it is not confirmed as the work', async () => {
  const title = 'Time cells in the hippocampus';
  const retrospective = textPdf([
    'Retrospective', `Revisiting “${title}”`, 'John Smith', 'University of Somewhere', title, 'Jane Doe and Kim Roe', COMMENTARY_SAYS,
  ]);
  const results = await pass3(COMMENTARY_DRAFT, doeBib(title), { '/r.pdf': retrospective });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.match(results[0]!.reason, /^quote found word for word, but in the .*\/r\.pdf, which pensmith could not confirm is the cited work \(/);
});

test('pass 3: a commentary\'s own PDF is the commentary, though it reprints the title of the work it is about', async () => {
  const bib = '@article{smith2015,\n  title = {Commentary: Time cells in the hippocampus},\n  author = {Smith, John},\n  journal = {Journal of Fixtures},\n' +
    '  year = {2015},\n  doi = {10.0000/pensmith-commentary}\n}\n';
  const draft = [
    '# Results',
    '',
    'Smith argues that "the authors overstate what rhythm does for attention in speech" [@smith2015, p. 1].',
    '',
    'He adds that "time cells are found in every region of the cortex" [@smith2015, p. 1].',
    '',
  ].join('\n');
  const results = await pass3(draft, bib, { '/c.pdf': textPdf(commentaries('Time cells in the hippocampus')['a General Commentary']!) });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
  for (const r of results) assert.doesNotMatch(r.reason, /could not confirm/);
});

test('pass 3: when the first link is another work\'s PDF, the cited work\'s own copy is read', async () => {
  const draft = [
    '# Results',
    '',
    'They set out to "provide basic definitions of terms such as machine- and deep-learning" [@pesapane2020, p. 533].',
    '',
    'They also write that "ethics as a construct is notoriously malleable and contested" [@pesapane2020, p. 536].',
    '',
  ].join('\n');
  const results = await pass3(draft, PESAPANE_BIB, { '/51-2_Calo.pdf': CALO_PDF, '/pesapane.pdf': PESAPANE_PDF });
  assert.deepEqual(results.map((r) => r.verdict), ['OK', 'NOT_FOUND'], showPass3(results));
  assert.match(results[0]!.reason, /pesapane\.pdf$/);
  assert.match(results[1]!.reason, /pesapane\.pdf$/, 'checked against the chapter, not the essay that holds the sentence');
});

test('pass 3: a PDF only suspected of being the work is passed over for one that is confirmed', async () => {
  const draft = 'Jeffreys wrote that "he did not definitely assert that the earth was becoming hotter" [@jeffreys1921, p. 370].\n';
  const own = textPdf([
    'The Age of the Earth',
    'Harold Jeffreys',
    'WITH regard to Lord Rayleigh s letter, I think my use of the word suggestion, instead of statement,',
    'sufficiently indicated that I appreciated the fact that he did not definitely assert that the earth was',
    'becoming hotter.',
  ]);
  const results = await pass3(draft, JEFFREYS_BIB, { '/108370e0.pdf': NATURE_PAGE_PDF, '/jeffreys.pdf': own });
  assert.deepEqual(results.map((r) => r.verdict), ['OK'], showPass3(results));
  assert.match(results[0]!.reason, /jeffreys\.pdf$/);
});

// Real first pages, as pdf.js reads them (fixtures/pdf-openings): a journal's
// citation line above the title, a title over five lines, a label, a title
// and byline whose words pdf.js runs together, an ICLR header. Each is its
// own work's PDF, so a sentence of it is OK and a made-up one is NOT_FOUND.
const REAL_FIRST_PAGES: Array<{ name: string; says?: string; madeUp: string }> = [
  {
    name: 'acp-19-3515-2019',
    says: 'The Copernicus Atmosphere Monitoring Service (CAMS) reanalysis is the latest global reanalysis dataset of atmospheric composition',
    madeUp: 'the CAMS reanalysis is entirely free of biases in every region of the globe',
  },
  {
    name: 'se-10-1685-2019',
    says: 'The presence of potential quick clays is confirmed using geotechnical investigations',
    madeUp: 'the presence of quick clays cannot be confirmed by any geotechnical investigation',
  },
  {
    name: 'fphys-2022-982537',
    says: 'the imbalance of heartbeat classes is universal in most of the available ECG databases',
    madeUp: 'heartbeat classes are perfectly balanced in every available ECG database',
  },
  // pdf.js runs nearly every word of this PDF together ("microbessuchasbacteria"),
  // so a quotation of it is read letter for letter.
  {
    name: 'pone-0264556',
    says: 'Trillions of microbes such as bacteria, fungi, and viruses exist in the healthy human gut microbiome',
    madeUp: 'the gut mycobiome of patients with multiple sclerosis is the same as that of healthy controls',
  },
  {
    name: 's41598-021-84393-5',
    says: 'Nonmotor symptoms in patients with multiple system atrophy (MSA) have received an increasing amount of attention in recent years',
    madeUp: 'cognitive function is never affected in patients with multiple system atrophy',
  },
  {
    name: 'arxiv-1812.00332',
    says: 'Neural architecture search (NAS) has a great impact by automatically designing effective neural network architectures',
    madeUp: 'neural architecture search needs no GPU hours at all on large-scale tasks',
  },
];

/**
 * Pass 3 on each of `quotes`, cited to the work whose real first page `name` is, which is the only PDF the registries list for it,
 * with `extraLines` printed after the page's own.
 */
async function firstPagePass3(name: string, quotes: readonly string[], extraLines: readonly string[] = []): Promise<Pass3Result[]> {
  const { work, lines } = opening(name);
  const authors = work.families.map((f, i) => `{${f}}, ${String.fromCharCode(65 + (i % 26))}.`).join(' and ');
  const id = work.doi ? `  doi = {${work.doi}}` : `  eprint = {${work.arxiv}},\n  archiveprefix = {arXiv}`;
  const bib = `@article{w,\n  title = {${work.title}},\n  author = {${authors}},\n  year = {2020},\n${id}\n}\n`;
  const draft = ['# Results', '', ...quotes.flatMap((q, i) => [`They ${i > 0 ? 'also ' : ''}write that "${q}" [@w, p. 1].`, ''])].join('\n');
  // An affiliation mark the test PDF's font cannot print.
  const pdf = textPdf([...lines.map((l) => l.replace(/☯/g, '*')), ...extraLines]);
  return work.doi ? await pass3(draft, bib, { [`/${name}.pdf`]: pdf }) : await pass3(draft, bib, {}, { [work.arxiv!]: pdf });
}

for (const { name, says, madeUp } of REAL_FIRST_PAGES) {
  test(`pass 3: the real first page of ${name} is its work's PDF, so a made-up quotation of it is NOT_FOUND`, async () => {
    const { work } = opening(name);
    const results = await firstPagePass3(name, [...(says ? [says] : []), madeUp]);
    assert.deepEqual(results.map((r) => r.verdict), [...(says ? ['OK'] : []), 'NOT_FOUND'], showPass3(results));
    for (const r of results) {
      assert.doesNotMatch(r.reason, /could not confirm/, 'checked as the work\'s own PDF');
      assert.match(r.reason, work.doi ? new RegExp(`${name.replace(/\./g, '\\.')}\\.pdf$`) : /arxiv\.org\/pdf\/1812\.00332$/);
    }
  });
}

// pdf.js ran the words of a PLOS ONE PDF together, so a correct quotation of it
// had more word breaks the source lacks than a quotation may add, and was
// NOT_FOUND although every letter of it is there. The letters are what is
// checked there, and the row says so.
test('pass 3: a quotation of a PDF whose words run together is OK, and its row says the words ran together', async () => {
  const [row] = await firstPagePass3('pone-0264556', [
    'Trillions of microbes such as bacteria, fungi, and viruses exist in the healthy human gut microbiome',
  ]);
  assert.equal(row!.verdict, 'OK', showPass3([row!]));
  assert.match(row!.reason, /^quote found word for word/);
  assert.match(row!.reason, /the source text runs its words together; matched letter for letter/);
  assert.match(row!.reason, /pone-0264556\.pdf$/);
});

// Letter for letter is still every letter, in order, and no change of meaning.
test('pass 3: a quotation of a PDF whose words run together that changes a word, a negation or a letter is still NOT_FOUND', async () => {
  const quotes = [
    'Trillions of microbes such as bacteria, fungi, and viruses do not exist in the healthy human gut microbiome',
    'Trillions of microbe such as bacteria, fungi, and viruses exist in the healthy human gut microbiome',
    'Trillions of microbes such as bacteria, fungi, and many viruses exist in the healthy human gut microbiome',
    // The source prints "an" run into "altered": two words that make another when run together.
    'Our results demonstrate an altered mycobiome in RRMS patients compared with HC',
  ];
  const results = await firstPagePass3('pone-0264556', quotes);
  assert.deepEqual(results.map((r) => r.verdict), ['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND'], showPass3(results));
  for (const r of results) assert.match(r.reason, /checked against the OA PDF .*pone-0264556\.pdf$/, 'read as the work\'s PDF, and not found there');
  assert.match(results[3]!.reason, /"an altered"/, 'the row names the spacing it refused');
});

// What an ellipsis or a bracket stands for is read through the source's words, and in a PDF whose words run
// together a negation can be inside one ("wasnotfoundtobe"), so those quotations are not read there. Each of
// these was OK, and the first reverses what the source says.
test('pass 3: a quotation with an ellipsis or a bracket is NOT_FOUND against a PDF whose words run together, and the row says why', async () => {
  const quotes = [
    'The treatment ... safe and effective for most patients',
    'The treatment [was] safe and effective for most patients',
    'compare it to [the] healthy controls',
  ];
  const results = await firstPagePass3('pone-0264556', quotes, ['Thetreatment wasnotfoundtobe safeand effective formost patients.']);
  assert.deepEqual(results.map((r) => r.verdict), ['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND'], showPass3(results));
  for (const r of results) {
    assert.match(r.reason, /checked against the OA PDF .*pone-0264556\.pdf$/, 'read as the work\'s PDF, and not found there');
    assert.match(r.reason, /runs its words together, so what an ellipsis or a bracket stands for cannot be read there/);
  }
});

test('pass 3: an entry with no title cannot have its PDF confirmed, so its quotation is not checked against one', async () => {
  const bib = '@article{notitle2020,\n  author = {Leuchtner, Sophie},\n  year = {2022},\n  doi = {10.1556/012.2022.01524}\n}\n';
  const draft = 'They write that "In this paper, we study a relaxed version of this question by replacing holes with visible islands" [@notitle2020, p. 1].\n';
  const islands = readFileSync(fileURLToPath(new URL('./fixtures/cassettes/oa-pdf/arxiv-2109.00022.pdf', import.meta.url)));
  const results = await pass3(draft, bib, { '/islands.pdf': islands });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.match(results[0]!.reason, /no title/);
});

// The recorded registries answer for a made-up work under the 10.0000 test
// prefix whose only open-access PDF OpenAlex lists is another paper's: the
// arXiv PDF of "A Note on Visible Islands". Its sentence cited to the made-up
// work was verified OK.
test('pensmith verify does not verify a quotation against another work\'s PDF a registry lists for the DOI', () => {
  const bib = '@article{roe2021,\n  title = {Regulatory Issues for Imaginary Islands},\n  author = {Roe, Jane},\n' +
    '  journal = {Journal of Fixtures},\n  year = {2021},\n  doi = {10.0000/pensmith-oa-other-work}\n}\n';
  const draft = '# Introduction\n\nRoe writes that "In this paper, we study a relaxed version of this question by replacing holes with visible islands" [@roe2021, p. 2].\n';
  const v = verifySection(draft, bib);
  assert.deepEqual(v.record.citations.map((c) => [c.citekey, c.verdict]), [['roe2021', 'OK']], v.out);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), ['PDF_UNAVAILABLE'], v.out);
  assert.match(v.record.quotes[0]!.reason, /arxiv\.org\/pdf\/2109\.00022: could not be confirmed as the cited work/, v.out);
  assert.notEqual(v.record.status, 'verified', 'a quotation no source confirms leaves the section unverifiable');
});

// A title with TeX math in it is read two ways: Pass 1 compares the title with
// each formula as it prints, and with the formula as citation-js reads it, and
// the entry is the work under either. The PDF of the work prints the title as
// the paper does, so its opening has to be read against the same two. INSPIRE
// exports these titles with their formulas in dollars.
const LHCB_BIB =
  '@article{LHCb:2015yax,\n  title = {{Observation of $J/\\psi p$ Resonances Consistent with Pentaquark States in $\\Lambda_b^0 \\to J/\\psi K^- p$ Decays}},\n' +
  '  author = {Aaij, R. and Adeva, B. and Adinolfi, M. and others},\n  collaboration = {LHCb},\n  journal = {Phys. Rev. Lett.},\n' +
  '  year = {2015},\n  doi = {10.1103/PhysRevLett.115.072001}\n}\n';
const ATLAS_BIB =
  '@article{ATLAS:2011zrx,\n  title = {{Measurement of the Inelastic Proton-Proton Cross-Section at $\\sqrt{s}=7$ TeV with the ATLAS Detector}},\n' +
  '  author = {Aad, G. and Abbott, B. and Abdallah, J. and others},\n  collaboration = {ATLAS},\n  journal = {Nature Commun.},\n' +
  '  year = {2011},\n  doi = {10.1038/ncomms1472}\n}\n';

/** The work `bib`'s one entry names, as runPass3 asks a PDF about it. */
async function printedWork(bib: string) {
  const parsed = await parseBibForPass1(bib);
  const key = [...parsed.entries.keys()][0]!;
  const work = await printedWorkOf(parsed.entries.get(key)!, parsed.fields.get(key));
  assert.ok(work, `${key} has a title`);
  return work;
}

const TEX_PAPERS = [
  {
    bib: LHCB_BIB,
    title: 'Observation of J/ψp Resonances Consistent with Pentaquark States in Λ0b → J/ψK−p Decays',
    byline: 'R. Aaij, B. Adeva, M. Adinolfi et al. (LHCb Collaboration)',
    // The same opening for another paper in the series.
    other: 'Observation of J/ψp Resonances Consistent with Pentaquark States in Λ0b → J/ψπ−p Decays',
  },
  {
    bib: ATLAS_BIB,
    title: 'Measurement of the Inelastic Proton-Proton Cross-Section at √s = 7 TeV with the ATLAS Detector',
    byline: 'G. Aad, B. Abbott, J. Abdallah et al. (ATLAS Collaboration)',
    other: 'Measurement of the Inelastic Proton-Proton Cross-Section at √s = 7 TeV with the CMS Detector',
  },
] as const;

test('pass 3: the PDF of a work whose title holds TeX math is confirmed, as the title is printed there', async () => {
  for (const paper of TEX_PAPERS) {
    const work = await printedWork(paper.bib);
    const text = [paper.title, paper.byline, 'Abstract', 'A first sentence of the abstract follows the byline.'].join('\n');
    assert.equal(pdfIdentity(text, work).kind, 'confirmed', `${work.title}`);
  }
});

// The second reading is a field of the work only when the entry has one: a
// work with a plain title carries no `alsoTitle` at all (not one set to
// undefined), so that a copy or a check of its keys sees what it always did.
test('pass 3: the work of an entry with one reading of its title has no second reading, and a TeX-math title has one', async () => {
  const plain = '@article{smith2020,\n  title = {A plain title about cats},\n  author = {Smith, Jane},\n' +
    '  journal = {Invented Letters},\n  year = {2020},\n  doi = {10.0000/plain-title}\n}\n';
  const work = await printedWork(plain);
  assert.deepEqual(Object.keys(work).sort(), ['names', 'title']);
  assert.equal('alsoTitle' in work, false);
  assert.equal(work.title, 'A plain title about cats');
  for (const paper of TEX_PAPERS) {
    const tex = await printedWork(paper.bib);
    assert.deepEqual(Object.keys(tex).sort(), ['alsoTitle', 'names', 'title'], tex.title);
    assert.equal(typeof tex.alsoTitle, 'string', tex.title);
  }
});

test('pass 3: a PDF of another work in the series is still not the work whose title holds TeX math', async () => {
  for (const paper of TEX_PAPERS) {
    const work = await printedWork(paper.bib);
    const text = [paper.other, paper.byline, 'Abstract', 'A first sentence of the abstract follows the byline.'].join('\n');
    const identity = pdfIdentity(text, work);
    assert.equal(identity.kind, 'refuted', `${work.title}: ${JSON.stringify(identity)}`);
    assert.match((identity as { why: string }).why, /could not be confirmed as the cited work: its opening does not print its title/);
  }
});

// The same wiring through runPass3 and a PDF the test font can print: the
// formula's letters are what Pass 3 looks for in the opening.
const MU_BIB =
  '@article{aaij2015,\n  title = {Search for the rare decay $B^0_s\\to\\mu^+\\mu^-$ in proton collisions},\n  author = {Aaij, R. and Adeva, B.},\n' +
  '  journal = {Invented Letters},\n  year = {2015},\n  doi = {10.0000/tex-title}\n}\n';
const MU_DRAFT = 'Aaij and colleagues report that "the branching fraction is measured to be small compared to the standard model prediction" [@aaij2015, p. 2].\n';
const muPaper = (title: string): Buffer => textPdf([
  title, 'R. Aaij, B. Adeva', 'Abstract', 'The branching fraction is measured to be small compared to the standard model prediction.',
]);

test('pass 3: a quotation from the open-access PDF of a work whose title holds TeX math is checked against it', async () => {
  const results = await pass3(MU_DRAFT, MU_BIB, { '/mu.pdf': muPaper('Search for the rare decay Bs0 -> µ+µ- in proton collisions') });
  assert.deepEqual(results.map((r) => r.verdict), ['OK'], showPass3(results));
});

test('pass 3: a PDF of another work does not stand for a work whose title holds TeX math', async () => {
  const results = await pass3(MU_DRAFT, MU_BIB, { '/mu.pdf': muPaper('Search for the rare decay B0 -> e+e- in proton collisions') });
  assert.deepEqual(results.map((r) => r.verdict), ['PDF_UNAVAILABLE'], showPass3(results));
  assert.match(results[0]!.reason, /mu\.pdf: could not be confirmed as the cited work: its opening does not print its title/);
});

// Two dollars that are money are read as a formula by the TeX reader once a
// brace stands between them, and the formula has no spaces; citation-js's
// reading of the same title is the one the PDF prints.
test('pass 3: a quotation from the PDF of a work whose title has money in dollars and a brace is checked against it', async () => {
  const bib = '@article{aaij2015,\n  title = {The $100 {Laptop} \\& Müller in US$ terms},\n  author = {Aaij, R. and Adeva, B.},\n' +
    '  journal = {Invented Letters},\n  year = {2015},\n  doi = {10.0000/dollar-title}\n}\n';
  const results = await pass3(MU_DRAFT, bib, { '/laptop.pdf': muPaper('The $100 Laptop & Müller in US$ terms') });
  assert.deepEqual(results.map((r) => r.verdict), ['OK'], showPass3(results));
});
