// tests/pass1-record-lists-no-authors.test.ts — a record that lists no one
// gives Pass 1 nothing to compare an entry's authors with.
//
// Crossref's record of Nature's editorial "Community cleverness required"
// (10.1038/455001a, recorded 2026-12-21) has no author and no editor. Pass 1
// said so in its reason but printed `authorJW=1.00`, and an entry that names
// invented people got OK beside a score that claims every one of them matched.
// Now the score is "n/a", and Pass 1 asks a second registry for the people:
// OpenAlex (which lists none for this editorial, as the recording shows), and,
// where it lists some, compares the entry with them.
//
// The second pair of records is synthetic (an invented DOI, an invented
// journal, invented people), since no real work is known to have a Crossref
// record with no authors and an OpenAlex record with some.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseVerdictRowDetails } from '../bin/lib/verify/verdict-rows.js';
import { bibEntry, citationVerdicts, citingDraft, verifySection } from './lib/verify-cli.js';

const editorial = (key: string, authors: string[]): string => bibEntry({
  citekey: key, title: 'Community cleverness required', authors, journal: 'Nature', year: 2008, doi: '10.1038/455001a',
});
const moderation = (key: string, authors: string[], doi: string, title: string): string => bibEntry({
  citekey: key, title, authors, journal: 'Journal of Moderation Studies', year: 2008, doi,
});

test('a record that lists no one scores no author: the row reads authorJW=n/a, and every reader of the row reads it', () => {
  const v = verifySection(citingDraft(['smith2008']), editorial('smith2008', ['Smith, John', 'Doe, Jane', 'Rowe, Richard']));
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'OK', JSON.stringify(c));
  assert.equal(v.status, 0, v.out);
  assert.equal(c?.author_score, null, 'nothing was compared');
  assert.equal(c?.title_score, 1);
  assert.match(c?.reason ?? '', /Crossref lists no authors to compare, and OpenAlex lists none either/);
  assert.doesNotMatch(c?.reason ?? '', /could not be asked/, 'every lookup was recorded');
  const md = readFileSync(join(v.root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'), 'utf8');
  assert.match(md, /- smith2008: \*\*OK\*\* — titleJW=1\.00, authorJW=n\/a — matches the Crossref record/);
  assert.doesNotMatch(md, /authorJW=1\.00/);
  // The row reader (compile and done read VERIFICATION.md through it) keeps the reason apart from the scores.
  const [row] = parseVerdictRowDetails(md).filter((r) => r.citekey === 'smith2008');
  assert.equal(row?.verdict, 'OK');
  assert.equal(row?.blocking, false);
  assert.equal(row?.reason, c?.reason);
  assert.doesNotMatch(row?.reason ?? '', /authorJW/);
});

test('a record that lists no one is compared with the people OpenAlex lists, and the reason names OpenAlex', () => {
  const bib = [
    moderation('right', ['Doe, Jane', 'Roe, Richard'], '10.0000/unlisted-authors', 'A note on community moderation'),
    moderation('wrong', ['Smith, John', 'Roe, Richard'], '10.0000/unlisted-authors', 'A note on community moderation'),
    // A person OpenAlex does not list is not an author, whatever place the entry puts them in.
    moderation('invented', ['Doe, Jane', 'Smith, John'], '10.0000/unlisted-authors', 'A note on community moderation'),
  ].join('');
  const v = verifySection(citingDraft(['right', 'wrong', 'invented']), bib);
  assert.deepEqual(citationVerdicts(v.record), { right: 'OK', wrong: 'MIS-CITED', invented: 'MIS-CITED' }, JSON.stringify(v.record.citations, null, 1));
  assert.equal(v.status, 2, v.out);
  const row = (key: string) => v.record.citations.find((c) => c.citekey === key)!;
  assert.equal(row('right').author_score, 1, 'the people were compared with OpenAlex\'s');
  assert.match(row('right').reason, /Crossref lists no authors, so OpenAlex's were compared/);
  assert.match(row('wrong').reason, /first author Smith is not the first author OpenAlex lists \(Jane Doe\)/);
  assert.match(row('invented').reason, /Smith is not an author of this work in OpenAlex/);
  assert.doesNotMatch(row('wrong').reason, /Crossref lists/, 'Crossref listed no one, so it is not the registry the authors are checked against');
});

test('a record that lists no one, with OpenAlex unable to answer, keeps OK, scores no author, and says OpenAlex was not asked', () => {
  // No answer is recorded for this DOI's authors: the request fails as a
  // registry that is down does, and Pass 1 must neither refuse nor claim a match.
  const v = verifySection(citingDraft(['quiet']), moderation('quiet', ['Doe, Jane', 'Roe, Richard'], '10.0000/unlisted-and-unanswered', 'A note on thread moderation'));
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'OK', JSON.stringify(c));
  assert.equal(c?.author_score, null);
  assert.match(c?.reason ?? '', /Crossref lists no authors to compare, and OpenAlex could not be asked for them/);
});

// OpenAlex gives each person as one display name, given name first. A surname
// that is also a particle ("Quoc V. Le"), a single letter ("Weinan E"), a
// second surname the entry leaves out ("María García López") and an
// organisation whose name holds no collective word are the shapes that have
// gone wrong in reading a display name. The record is invented, as the others
// here are.
test('OpenAlex\'s people are read as the shapes it gives them: a surname that is a particle or one letter, a second surname, initials, an organisation', () => {
  const shapes = (key: string, authors: string[]): string =>
    moderation(key, authors, '10.0000/unlisted-name-shapes', 'A note on reading names');
  const people = ['Le, Quoc V.', 'García, María', 'van der Walt, Stéfan', 'E, Weinan', 'Doe, A. B.'];
  const groups = ['{Image Recognition Consortium}', '{Moderation Editorial Office}'];
  const bib = [
    shapes('exact', [...people, ...groups]),
    // The same people as another registry may write them.
    shapes('spelled', ['Le, Q. V.', 'García López, M.', 'Walt, Stéfan van der', 'E, W.', 'Doe, Alex B.']),
    // A first author the record does not list, whatever the others are.
    shapes('stranger', ['Smith, John', ...people.slice(1)]),
    shapes('wrongparticle', ['Li, Quoc V.', ...people.slice(1)]),
    shapes('invented', [...people, 'Smith, John']),
  ].join('');
  const v = verifySection(citingDraft(['exact', 'spelled', 'stranger', 'wrongparticle', 'invented']), bib);
  assert.deepEqual(citationVerdicts(v.record), {
    exact: 'OK', spelled: 'OK', stranger: 'MIS-CITED', wrongparticle: 'MIS-CITED', invented: 'MIS-CITED',
  }, JSON.stringify(v.record.citations, null, 1));
  const row = (key: string) => v.record.citations.find((c) => c.citekey === key)!;
  assert.equal(row('exact').author_score, 1);
  assert.match(row('exact').reason, /Crossref lists no authors, so OpenAlex's were compared/);
  assert.doesNotMatch(row('exact').reason, /could not be asked/, 'every lookup was recorded');
  assert.match(row('wrongparticle').reason, /first author Li is not the first author OpenAlex lists/);
});

test('OpenAlex answering with another work\'s DOI is not an answer about this one', () => {
  // OpenAlex merges duplicate works, so a DOI can be answered with the work it
  // was merged into, whose people are not this work's.
  const v = verifySection(citingDraft(['mine']), moderation('mine', ['Smith, John'], '10.0000/unlisted-merged', 'A note on merged records'));
  const [c] = v.record.citations;
  assert.equal(c?.verdict, 'OK', JSON.stringify(c));
  assert.equal(c?.author_score, null, 'nobody was compared');
  assert.match(c?.reason ?? '', /Crossref lists no authors to compare, and OpenAlex lists none either/);
  assert.doesNotMatch(c?.reason ?? '', /Mary Major|could not be asked/);
});
