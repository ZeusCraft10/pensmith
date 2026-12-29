// tests/lib/retracted-section.ts — a verified section that cites a retracted work.
//
// What a user is asked about when they ask to keep it, so it is made by the
// real verify and not built by hand: the question binds the bibliography entry
// verify read. Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { citingDraft, verifySection, WAKEFIELD_BIB } from './verify-cli.js';

/** A section whose verify found one RETRACTED work, and the file an acknowledgement would add. */
export function retractedSection(): { root: string; ackFile: string } {
  const verified = verifySection(citingDraft(['wakefield1998']), WAKEFIELD_BIB, { PENSMITH_OFFLINE: '0' });
  assert.equal(verified.record.citations.find((c) => c.citekey === 'wakefield1998')?.verdict, 'RETRACTED', verified.out);
  // The mark of a paper that the hooks find it by.
  writeFileSync(join(verified.root, '.paper', 'STATE.json'), JSON.stringify({ $schemaVersion: 2, paperId: 'retracted', createdAt: new Date().toISOString(), sections: [{ n: 1, slug: 'intro' }] }));
  return { root: verified.root, ackFile: join(verified.root, '.paper', 'sections', '01-intro', 'ACKNOWLEDGEMENTS.json') };
}
