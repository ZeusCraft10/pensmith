// tests/registry-fields.test.ts — a work with its DOI registry's record.
//
// The people, the type and the container are the registry's as a set (a type
// with another work's container is neither), so a field the registry does not
// give is removed from the work and not kept from the source's record. The
// year, volume, issue, pages and publisher are the registry's where it has
// them and the work's own where it does not.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withRegistryFields } from '../bin/lib/sources/registry-fields.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';

const base = { retracted: false, last_verified: '2026-12-21T00:00:00.000Z', raw: {} } as const;

test('a type, container and collection the registry does not give are not kept from the source, and the year and pages are', () => {
  const work: SourceCandidate = {
    ...base, source: 'openalex', id: 'W1', doi: '10.0000/x', title: 'The work as OpenAlex has it', authors: ['Roe, J.'], names: [{ family: 'Roe', given: 'J.' }], year: 2020,
    csl_type: 'article-journal', container_title: 'Journal of Things', collection_title: 'A Series', volume: '3', page: '1-9', publisher: 'A Press', citekey: 'roe2020',
  };
  const record: SourceCandidate = { ...base, source: 'doi.org', id: '10.0000/x', doi: '10.0000/x', title: 'The work as the registry has it', authors: ['Roe, Jane'], names: [{ family: 'Roe', given: 'Jane' }], citekey: 'roe2020' };
  const out = withRegistryFields(work, record);
  assert.equal(out.title, 'The work as the registry has it');
  assert.deepEqual(out.authors, ['Roe, Jane']);
  assert.equal(out.csl_type, undefined, 'a type is not kept beside a container that was removed');
  assert.equal(out.container_title, undefined);
  assert.equal(out.collection_title, undefined);
  assert.equal(out.year, 2020, 'the registry gave none');
  assert.equal(out.volume, '3');
  assert.equal(out.page, '1-9');
  assert.equal(out.publisher, 'A Press');
});
