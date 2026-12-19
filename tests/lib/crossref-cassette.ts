// tests/lib/crossref-cassette.ts — the Crossref works a recorded cassette holds.
//
// A test of how the library or an adapter reads a registry's answer reads the
// recorded answer itself (tests/fixtures/cassettes/crossref/<name>.json), not
// a copy of it written into the test.

import { loadCassetteFile } from '../../bin/lib/http-mock.js';
import type { CrossrefItem } from '../../bin/lib/sources/crossref.js';

/** The work records of the Crossref cassette `name` (its file name without `.json`), in the order recorded. */
export function crossrefWorks(name: string): CrossrefItem[] {
  const cassette = loadCassetteFile('crossref', name);
  if (cassette === null) throw new Error(`no Crossref cassette named ${name}`);
  return cassette.map((c) => (c.response as { message: CrossrefItem }).message);
}
