// tests/source-hydrate-subtitle.test.ts — a Crossref work's whole title, as add compares it with a PDF or a page.
//
// Crossref keeps a subtitle in a field of its own, and sends it with its
// character references ("Bullying &amp; Health"). The candidate holds the
// whole, decoded title ("Teasing and the school: Bullying & Health"), the title
// Pass 1 compares the entry with. hydrate used to join the raw subtitle to that
// title again, so a PDF printed under the title as the work has it was matched
// against "...Bullying & Health: Bullying &amp; Health", found to print no such
// title, and refused; a page's refusal named that doubled title too. The work
// is a synthetic one, answered by a mocked Crossref.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hydrateFromPage, hydrateFromText } from '../bin/lib/source-hydrate.js';
import { JSON_HEADERS, useMockRegistries } from './lib/mock-registries.js';

const agent = useMockRegistries('pensmith-hydrate-subtitle-');

const DOI = '10.1234/pensmith-entity-subtitle';
const WHOLE = 'Teasing and the school: Bullying & Health';

function crossrefHolds(): void {
  const message = {
    DOI,
    title: ['Teasing and the school'],
    subtitle: ['Bullying &amp; Health'],
    author: [{ family: 'Roe', given: 'Jane' }, { family: 'Doe', given: 'John' }],
    issued: { 'date-parts': [[2020]] },
  };
  agent().get('https://api.crossref.org')
    .intercept({ path: (p) => p.startsWith(`/works/${encodeURIComponent(DOI)}`), method: 'GET' })
    .reply(200, JSON.stringify({ status: 'ok', message }), { headers: JSON_HEADERS })
    .persist();
}

test('a PDF printed under a work\'s whole title is that work, when Crossref sends the subtitle with a character reference', async () => {
  crossrefHolds();
  const h = await hydrateFromText([WHOLE, 'Jane Roe and John Doe', `doi:${DOI}`].join('\n'));
  assert.equal(h.kind, 'found', h.kind === 'none' ? h.reason : '');
  assert.equal(h.kind === 'found' ? h.candidate.title : '', WHOLE);
});

test('a page whose title is another work\'s is refused with the work\'s whole title named once', async () => {
  crossrefHolds();
  const html = `<html><head><meta name="citation_doi" content="${DOI}"><meta name="citation_title" content="Another work entirely"></head></html>`;
  const h = await hydrateFromPage(html);
  assert.equal(h.kind, 'none');
  assert.match(h.kind === 'none' ? h.reason : '', new RegExp(`the record of "${WHOLE}", but the page is titled "Another work entirely"`));
  const own = `<html><head><meta name="citation_doi" content="${DOI}"><meta name="citation_title" content="${WHOLE.replace('&', '&amp;')}"></head></html>`;
  assert.equal((await hydrateFromPage(own)).kind, 'found');
});

// The title search compares a hit's whole title with the PDF's, as the printed
// DOI does: a PDF that prints no DOI is still that work when Crossref's hit
// for its title is the work, subtitle sent with a character reference.
test('a PDF with no DOI is the Crossref hit whose whole title it prints, when the subtitle is sent with a character reference', async () => {
  const message = {
    DOI,
    title: ['Teasing and the school'],
    subtitle: ['Bullying &amp; Health'],
    author: [{ family: 'Roe', given: 'Jane' }, { family: 'Doe', given: 'John' }],
    issued: { 'date-parts': [[2020]] },
  };
  agent().get('https://api.crossref.org')
    .intercept({ path: (p) => p.startsWith('/works?query='), method: 'GET' })
    .reply(200, JSON.stringify({ status: 'ok', message: { items: [message] } }), { headers: JSON_HEADERS })
    .persist();
  const h = await hydrateFromText([WHOLE, 'Jane Roe and John Doe'].join('\n'));
  assert.equal(h.kind, 'found', h.kind === 'none' ? h.reason : '');
  assert.equal(h.kind === 'found' ? h.candidate.title : '', WHOLE);
  assert.match(h.kind === 'found' ? h.via : '', /a Crossref title search/);
});

// The gate is the whole title as Pass 1 holds it: a page that prints the doubled
// title the join used to make is not the work's page.
test('a page titled with the subtitle twice is not the work\'s page', async () => {
  crossrefHolds();
  const doubled = `${WHOLE.replace('&', '&amp;')}: Bullying &amp;amp; Health`;
  const html = `<html><head><meta name="citation_doi" content="${DOI}"><meta name="citation_title" content="${doubled}"></head></html>`;
  assert.equal((await hydrateFromPage(html)).kind, 'none');
});

// The page may print the work's main title alone: the record's title is the
// whole one, and a page title that is the main title or the whole title is the
// work's page. A title that adds another subtitle, or is another work's, is not.
test('a page titled with the work\'s main title only is the work\'s page, and one with another subtitle is not', async () => {
  crossrefHolds();
  const titled = (title: string): string =>
    `<html><head><meta name="citation_doi" content="${DOI}"><meta name="citation_title" content="${title}"></head></html>`;
  const main = await hydrateFromPage(titled('Teasing and the school'));
  assert.equal(main.kind, 'found', main.kind === 'none' ? main.reason : '');
  assert.equal(main.kind === 'found' ? main.candidate.title : '', WHOLE);
  assert.equal((await hydrateFromPage(titled('Teasing and the school: Another subtitle'))).kind, 'none');
  assert.equal((await hydrateFromPage(titled('Teasing'))).kind, 'none');
});

// A work only doi.org can describe (neither Crossref nor DataCite holds its
// DOI) comes as a CSL item, whose `title` is the main title and whose
// `subtitle` is a field of its own: the same pages are the work's page.
test('a page titled with the main title of a work only doi.org describes is its page, and one with another subtitle is not', async () => {
  const doi = '10.1234/pensmith-csl-subtitle';
  agent().get('https://api.crossref.org')
    .intercept({ path: (p) => p.startsWith(`/works/${encodeURIComponent(doi)}`), method: 'GET' })
    .reply(404, 'Resource not found.', { headers: { 'content-type': 'text/plain' } })
    .persist();
  agent().get('https://api.datacite.org')
    .intercept({ path: (p) => p.startsWith(`/dois/${encodeURIComponent(doi)}`), method: 'GET' })
    .reply(404, JSON.stringify({ errors: [{ status: '404' }] }), { headers: JSON_HEADERS })
    .persist();
  const item = {
    DOI: doi,
    type: 'article-journal',
    title: 'Teasing and the school',
    subtitle: 'Bullying and Health',
    author: [{ family: 'Roe', given: 'Jane' }, { family: 'Doe', given: 'John' }],
    issued: { 'date-parts': [[2020]] },
  };
  agent().get('https://doi.org')
    .intercept({ path: (p) => p.startsWith('/10.'), method: 'GET' })
    .reply(200, JSON.stringify(item), { headers: { 'content-type': 'application/vnd.citationstyles.csl+json' } })
    .persist();
  const titled = (title: string): string =>
    `<html><head><meta name="citation_doi" content="${doi}"><meta name="citation_title" content="${title}"></head></html>`;
  for (const title of ['Teasing and the school', 'Teasing and the school: Bullying and Health']) {
    const h = await hydrateFromPage(titled(title));
    assert.equal(h.kind, 'found', h.kind === 'none' ? h.reason : '');
    assert.equal(h.kind === 'found' ? h.candidate.title : '', 'Teasing and the school: Bullying and Health');
  }
  assert.equal((await hydrateFromPage(titled('Teasing and the school: Another subtitle'))).kind, 'none');
});
