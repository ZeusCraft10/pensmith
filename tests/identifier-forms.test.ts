// tests/identifier-forms.test.ts — identifiers as real reference lists write
// them, through the real `pensmith verify` (and `pensmith add`) on recordings
// of the real registries (tests/fixtures/cassettes):
//
//   - a DOI that ends in a bracket it opened, as ASCE's did before about
//     2010, keeps it, so Crossref is asked for the DOI the entry prints;
//   - an arXiv ID from before April 2007 resolves: a retired archive
//     (q-alg), a subject class arXiv's API does not take (math.DG, cs.CL),
//     and a version suffix;
//   - an arxiv.org link that ends in a slash names its ID;
//   - Google Scholar's arXiv entry, which keeps the ID only in `journal`, is
//     looked up by it (and `note` and `howpublished` are read the same way);
//   - a book Open Library lists under its series is OK cited without it, and
//     cited as another volume or edition of the title it is MIS-CITED.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';
import { cli } from './lib/export-fixture.js';
import { workBinding } from '../bin/lib/verify/acknowledgements.js';
import { workIdentifiers } from '../bin/lib/verify/resolve.js';

test('a DOI ending in a bracket it opened (ASCE, 1983) is the DOI Crossref holds, and the citation is OK', () => {
  const bib =
    '@article{wrzecioniarz1983,\n  author = {Wrzecioniarz, Piotr A.},\n  title = {Stability Investigations of Variable Core Sandwich},\n' +
    '  journal = {Journal of Engineering Mechanics},\n  year = {1983},\n  doi = {10.1061/(ASCE)0733-9399(1983)109:6(1460)}\n}\n';
  const v = verifySection(citingDraft(['wrzecioniarz1983']), bib);
  assert.equal(v.status, 0, v.out);
  assert.deepEqual(citationVerdicts(v.record), { wrzecioniarz1983: 'OK' }, JSON.stringify(v.record.citations));
  assert.match(v.record.citations[0]!.reason, /Crossref record for DOI 10\.1061\/\(ASCE\)0733-9399\(1983\)109:6\(1460\)/);
});

/** An arXiv-only entry (no DOI), as reference lists give pre-2007 preprints. */
const eprint = (key: string, id: string, title: string, author: string, year: number): string =>
  `@article{${key},\n  title = {${title}},\n  author = {${author}},\n  year = {${year}},\n  eprint = {${id}},\n  archivePrefix = {arXiv}\n}\n`;

const OLD_STYLE = [
  // A retired archive.
  eprint('kontsevich1997', 'q-alg/9709040', 'Deformation quantization of Poisson manifolds, I', 'Kontsevich, Maxim', 1997),
  // A subject class, which is not part of the ID.
  eprint('perelman2002', 'math.DG/0211159', 'The entropy formula for the Ricci flow and its geometric applications', 'Perelman, Grisha', 2002),
  // A version suffix.
  eprint('maldacena1997', 'hep-th/9711200v3', 'The Large N Limit of Superconformal Field Theories and Supergravity', 'Maldacena, Juan M.', 1997),
  // A subject class arXiv's API answers with an empty feed when sent as written.
  eprint('androutsopoulos2000', 'cs.CL/0008019',
    'An Experimental Comparison of Naive Bayesian and Keyword-Based Anti-Spam Filtering with Personal E-mail Messages',
    'Androutsopoulos, Ion and Koutsias, John and Chandrinos, Konstantinos V. and Spyropoulos, Constantine D.', 2000),
  // An arxiv.org link.
  '@article{kontsevichurl,\n  title = {Deformation quantization of Poisson manifolds, I},\n  author = {Kontsevich, Maxim},\n  year = {1997},\n' +
    '  url = {https://arxiv.org/abs/q-alg/9709040}\n}\n',
].join('\n');

test('arXiv IDs from before 2007 resolve: a retired archive, a subject class, a version, an arxiv.org link', () => {
  const keys = ['kontsevich1997', 'perelman2002', 'maldacena1997', 'androutsopoulos2000', 'kontsevichurl'];
  const v = verifySection(citingDraft(keys), OLD_STYLE);
  assert.deepEqual(citationVerdicts(v.record), Object.fromEntries(keys.map((k) => [k, 'OK'])), JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 0, v.out);
  const reason = (k: string): string => v.record.citations.find((c) => c.citekey === k)!.reason;
  assert.match(reason('perelman2002'), /arXiv record for arXiv:math\/0211159/);
  assert.match(reason('maldacena1997'), /arXiv:hep-th\/9711200v3/);
});

test('pensmith add takes an arXiv ID from a retired archive, and the bibliography prints it', () => {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-add-old-arxiv-'));
  mkdirSync(join(root, '.paper'));
  const r = cli(root, ['add', 'q-alg/9709040']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /added kontsevich1997/);
  const bib = readFileSync(join(root, '.paper', 'CITATIONS.bib'), 'utf8');
  assert.match(bib, /eprint = \{q-alg\/9709040\}/, bib);
});

test('an arXiv link that ends in a slash names the work: the abstract and PDF links of Attention, and an old-style ID, are not "not a valid arXiv ID"', () => {
  const entry = (key: string, url: string): string =>
    `@article{${key},\n  title = {Attention Is All You Need},\n  author = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki},\n  year = {2017},\n  url = {${url}}\n}\n`;
  const bib = [
    entry('abstract', 'https://arxiv.org/abs/1706.03762/'),
    entry('pdf', 'https://arxiv.org/pdf/1706.03762/'),
    entry('doubled', 'https://arxiv.org/abs/1706.03762//'),
  ].join('\n');
  const v = verifySection(citingDraft(['abstract', 'pdf', 'doubled']), bib);
  assert.deepEqual(citationVerdicts(v.record), { abstract: 'OK', pdf: 'OK', doubled: 'OK' }, JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 0, v.out);
  assert.match(v.record.citations[0]!.reason, /arXiv record for arXiv:1706\.03762/);
});

test('an old-style arXiv link that ends in a slash is the ID it names', () => {
  const bib =
    '@article{maldacena1997,\n  title = {The Large N Limit of Superconformal Field Theories and Supergravity},\n  author = {Maldacena, Juan M.},\n  year = {1997},\n' +
    '  url = {https://arxiv.org/abs/hep-th/9711200v3/}\n}\n';
  const v = verifySection(citingDraft(['maldacena1997']), bib);
  assert.deepEqual(citationVerdicts(v.record), { maldacena1997: 'OK' }, JSON.stringify(v.record.citations, null, 1));
  assert.match(v.record.citations[0]!.reason, /arXiv record for arXiv:hep-th\/9711200v3/);
});

/** Google Scholar's BibTeX for Adam: the arXiv ID is in `journal`, and the entry has no `eprint`. */
const scholar = (extra: Record<string, string> = {}): string => {
  const f = {
    title: 'Adam: A method for stochastic optimization',
    author: 'Kingma, Diederik P and Ba, Jimmy',
    journal: 'arXiv preprint arXiv:1412.6980',
    year: '2014',
    ...extra,
  };
  return `@article{kingma2014adam,\n${Object.entries(f).map(([k, v]) => `  ${k}={${v}}`).join(',\n')}\n}\n`;
};

test('Google Scholar\'s arXiv entry (the ID only in its journal field) is compared with the arXiv record', () => {
  const v = verifySection(citingDraft(['kingma2014adam']), scholar());
  assert.deepEqual(citationVerdicts(v.record), { kingma2014adam: 'OK' }, JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 0, v.out);
  assert.match(v.record.citations[0]!.reason, /the arXiv record for arXiv:1412\.6980/);
  assert.doesNotMatch(v.record.citations[0]!.reason, /could not be asked/, 'OpenAlex was asked about the work\'s DOI');
  assert.match(v.record.citations[0]!.reason, /arXiv:1412\.6980 was read from its journal field/);
});

test('a verdict on an entry whose arXiv ID was read from its text says which field, and one with an identifier field of its own does not', () => {
  // A note that only mentions a preprint: the entry is compared with it, and the reason says where the ID came from.
  const noted = verifySection(citingDraft(['kingma2014adam']), scholar({ journal: 'Physics Letters B', note: 'Extends arXiv:1412.6980', title: 'A theory of something else entirely' }));
  assert.deepEqual(citationVerdicts(noted.record), { kingma2014adam: 'MIS-CITED' }, JSON.stringify(noted.record.citations, null, 1));
  assert.match(noted.record.citations[0]!.reason, /arXiv:1412\.6980 was read from its note field/);
  const own = verifySection(citingDraft(['kingma2014adam']), scholar({ eprint: '1412.6980', archiveprefix: 'arXiv' }));
  assert.deepEqual(citationVerdicts(own.record), { kingma2014adam: 'OK' }, JSON.stringify(own.record.citations, null, 1));
  assert.doesNotMatch(own.record.citations[0]!.reason, /was read from/);
});

test('an entry whose arXiv ID sits in its journal field is still compared: a wrong title or year is MIS-CITED', () => {
  const wrongTitle = verifySection(citingDraft(['kingma2014adam']), scholar({ title: 'Adam: A method for stochastic regularization' }));
  assert.deepEqual(citationVerdicts(wrongTitle.record), { kingma2014adam: 'MIS-CITED' }, JSON.stringify(wrongTitle.record.citations, null, 1));
  const wrongYear = verifySection(citingDraft(['kingma2014adam']), scholar({ year: '2019' }));
  assert.deepEqual(citationVerdicts(wrongYear.record), { kingma2014adam: 'MIS-CITED' }, JSON.stringify(wrongYear.record.citations, null, 1));
  assert.notEqual(wrongTitle.status, 0);
});

/** Bishop's book by ISBN, which Open Library lists as "Pattern Recognition and Machine Learning (Information Science and Statistics)", dated 2008. */
const bishop = (key: string, title: string): string =>
  `@book{${key},\n  title = {${title}},\n  author = {Bishop, Christopher M.},\n  year = {2006},\n  publisher = {Springer},\n  isbn = {9780387310732}\n}\n`;

test('a book cited as another volume or edition of the title Open Library prints is MIS-CITED, through the real verify; the title alone and with its series are OK', () => {
  const title = 'Pattern Recognition and Machine Learning';
  const bib = [
    bishop('plain', title),
    bishop('withseries', `${title} (Information Science and Statistics)`),
    bishop('reworded', `${title}: A Course in Statistical Learning`),
    bishop('volume', `${title}: Volume 2`),
    bishop('edition', `${title}: Second Edition`),
  ].join('\n');
  const v = verifySection(citingDraft(['plain', 'withseries', 'reworded', 'volume', 'edition']), bib);
  assert.deepEqual(
    citationVerdicts(v.record),
    { plain: 'OK', withseries: 'OK', reworded: 'OK', volume: 'MIS-CITED', edition: 'MIS-CITED' },
    JSON.stringify(v.record.citations, null, 1),
  );
  for (const key of ['volume', 'edition']) {
    assert.match(v.record.citations.find((c) => c.citekey === key)!.reason, /the title is not the one Open Library gives/, key);
  }
});

/** What workIdentifiers finds in an entry whose raw BibTeX fields are `fields`, as `kind:value`. */
const idsOf = (fields: Record<string, string>, csl: Record<string, unknown> = {}): string[] =>
  workIdentifiers(csl, fields).map((i) => `${i.kind}:${i.value}`);

test('workIdentifiers reads one arXiv ID from journal, note or howpublished, only when the entry has no other identifier', () => {
  assert.deepEqual(idsOf({ journal: 'arXiv preprint arXiv:1412.6980' }), ['arxiv:1412.6980']);
  assert.deepEqual(idsOf({ note: 'arXiv:1412.6980' }), ['arxiv:1412.6980']);
  assert.deepEqual(idsOf({ howpublished: 'arXiv preprint arXiv:1412.6980v9' }), ['arxiv:1412.6980']);
  assert.deepEqual(idsOf({ journal: 'arXiv preprint hep-th/9711200' }), ['arxiv:hep-th/9711200']);
  assert.deepEqual(idsOf({ journal: 'CoRR, abs/1412.6980' }), [], 'a bare new-style number is any number');
  // The same ID in two of the fields is one ID.
  assert.deepEqual(idsOf({ journal: 'arXiv preprint arXiv:1412.6980', note: 'arXiv:1412.6980v9' }), ['arxiv:1412.6980']);
  // The ID says which fields printed it; one that came from an identifier field has none to say.
  assert.deepEqual(workIdentifiers({}, { journal: 'arXiv preprint arXiv:1412.6980', note: 'arXiv:1412.6980v9' }).map((i) => i.printedIn), [['journal', 'note']]);
  assert.deepEqual(workIdentifiers({}, { eprint: '1412.6980', archiveprefix: 'arXiv' }).map((i) => i.printedIn), [undefined]);
});

test('workIdentifiers: a field that names two arXiv IDs, or fields that name two, give none', () => {
  assert.deepEqual(idsOf({ note: 'arXiv:1412.6980 and arXiv:1706.03762' }), []);
  assert.deepEqual(idsOf({ journal: 'arXiv preprint arXiv:1412.6980', note: 'arXiv:1706.03762' }), []);
  // One field with a single ID does not make the other's two read as one.
  assert.deepEqual(idsOf({ journal: 'arXiv preprint arXiv:1412.6980', note: 'arXiv:1706.03762 and arXiv:1810.04805' }), []);
  assert.deepEqual(idsOf({ journal: 'Nature', note: 'Reprinted in a collection' }), []);
});

test('workIdentifiers: an arXiv ID printed in journal, note or howpublished is read only when the entry has no other identifier', () => {
  const journal = 'arXiv preprint arXiv:1412.6980';
  // An eprint, an arxiv field or a link keep their ID, whatever the journal says.
  assert.deepEqual(idsOf({ journal, eprint: '1706.03762', archiveprefix: 'arXiv' }), ['arxiv:1706.03762']);
  assert.deepEqual(idsOf({ journal, arxiv: '1810.04805' }), ['arxiv:1810.04805']);
  assert.deepEqual(idsOf({ journal }, { URL: 'https://arxiv.org/abs/1706.03762' }), ['arxiv:1706.03762']);
  // An entry with a DOI, a PMID or an ISBN is looked up by that and by nothing the text mentions.
  assert.deepEqual(idsOf({ journal, doi: '10.1000/xyz123' }), ['doi:10.1000/xyz123']);
  assert.deepEqual(idsOf({ note: 'arXiv:1412.6980', pmid: '12345' }), ['pmid:12345']);
  assert.deepEqual(idsOf({ howpublished: 'arXiv:1412.6980', isbn: '978-0-262-03384-8' }), ['isbn:9780262033848']);
  assert.deepEqual(idsOf({ journal, eprint: '12345', archiveprefix: 'pubmed' }), ['pmid:12345']);
  // An ISBN that is not valid is still the entry's identifier, and the entry is corrected, not looked up by a preprint.
  assert.deepEqual(idsOf({ journal, isbn: '978-0-262-03384-9' }), ['isbn:null']);
  // A chapter's ISBN is its book's and is no identifier of the chapter: nothing else is, so the text's is read.
  assert.deepEqual(idsOf({ journal, isbn: '978-0-262-03384-8' }, { type: 'chapter' }), ['arxiv:1412.6980']);
});

test('an acknowledgement binds the identifier an entry is looked up by, and an arXiv ID in its note does not change it', () => {
  const bound = (fields: Record<string, string>): string | undefined => workBinding({}, fields)?.work;
  assert.equal(bound({ pmid: '12345', note: 'arXiv:1412.6980' }), 'pmid:12345');
  assert.equal(bound({ isbn: '978-0-262-03384-8', journal: 'arXiv preprint arXiv:1412.6980' }), 'isbn:9780262033848');
  assert.equal(bound({ doi: '10.1000/xyz123', note: 'arXiv:1412.6980' }), 'doi:10.1000/xyz123');
  // An entry that has no other identifier is bound to the one its text prints.
  assert.equal(bound({ journal: 'arXiv preprint arXiv:1412.6980' }), 'arxiv:1412.6980');
});
