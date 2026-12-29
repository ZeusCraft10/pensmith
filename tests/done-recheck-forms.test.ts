// tests/done-recheck-forms.test.ts — the humanizer gate (GATE-04) compares
// every citation, not only bare `[@key]` tokens.
//
// reCheckFinalMd built both key sets with a bare-lowercase `[@key]` regex, so a
// humanizer that added a key to a cluster, cited a new work in running text or
// typed an author-year citation passed the gate unseen.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reCheckFinalMd } from '../bin/cli/done.js';

function bibPath(): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-gate04-forms-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  return join(root, '.paper', 'CITATIONS.bib');
}

const DRAFT = 'Coherence lasts [@smith2020, p. 4], as @Jones2019 agrees [-@doe2021].';

const CHANGES: Array<[string, string, RegExp]> = [
  ['a key added to a cluster', 'Coherence lasts [@smith2020, p. 4; @ghost2099], as @Jones2019 agrees [-@doe2021].', /added: \[ghost2099\]/],
  ['a narrative citation added', 'Coherence lasts [@smith2020, p. 4], as @Jones2019 and @ghost2099 agree [-@doe2021].', /added: \[ghost2099\]/],
  ['an uppercase key dropped', 'Coherence lasts [@smith2020, p. 4], as many agree [-@doe2021].', /dropped: \[Jones2019\]/],
  ['a suppress-author key swapped', 'Coherence lasts [@smith2020, p. 4], as @Jones2019 agrees [-@ghost2099].', /added: \[ghost2099\].*dropped: \[doe2021\]/],
  ['an author-year citation typed in', 'Coherence lasts [@smith2020, p. 4] (Ghost, 2099), as @Jones2019 agrees [-@doe2021].', /\(Ghost, 2099\)/],
];

for (const [what, finalMd, reason] of CHANGES) {
  test(`GATE-04: ${what} after humanization blocks export`, async () => {
    const r = await reCheckFinalMd(finalMd, DRAFT, bibPath());
    assert.equal(r.passed, false, `${what} must block`);
    assert.match(r.reason, reason);
  });
}

test('GATE-04: two citations swapped between claims block export, though the same citations are there', async () => {
  const draft = 'Vaccines are safe [@b]. Masks reduce spread [@a].';
  const r = await reCheckFinalMd('Vaccines are safe [@a]. Masks reduce spread [@b].', draft, bibPath());
  assert.equal(r.passed, false, 'a swapped citation is a mis-citation');
  assert.match(r.reason, /not in the order/);
});

// The order check walked FINAL.md's own citations only, so a FINAL.md whose
// citations were DRAFT.md's with the last ones cut off passed, as long as each
// key was still cited somewhere: the claim that lost its citation shipped
// with no source.
test('GATE-04: a citation occurrence the humanizer dropped blocks export, though its key is cited earlier', async () => {
  const draft = 'Random sets matter [@a]. Holes are common [@b]. The bound is tight for n > 10 [@a].';
  for (const finalMd of [
    'Random sets matter [@a]. Holes are common [@b]. The bound is tight for n > 10.',
    'Random sets matter [@a]. Holes are common [@b]. The bound is tight for n > 10, as random sets matter.',
  ]) {
    const r = await reCheckFinalMd(finalMd, draft, bibPath());
    assert.equal(r.passed, false, finalMd);
    assert.match(r.reason, /dropped \[@a\]/, r.reason);
  }
  // Dropped from the middle, or added as a second occurrence: blocked too.
  assert.equal((await reCheckFinalMd('Random sets matter. Holes are common [@b]. The bound is tight for n > 10 [@a].', draft, bibPath())).passed, false);
  assert.equal((await reCheckFinalMd(`${draft} So it holds [@b].`, draft, bibPath())).passed, false);
});

test('GATE-04: reworded prose with the same citations passes', async () => {
  const r = await reCheckFinalMd('Coherence persists [@smith2020, p. 4], and @Jones2019 concurs [-@doe2021].', DRAFT, bibPath());
  assert.deepEqual(r, { passed: true, reason: '' });
});

test('GATE-04: a long quotation the humanizer left without its citation blocks, even with no CITATIONS.bib', async () => {
  const quote = 'coherence plays no role whatsoever in any photosynthetic energy transfer process observed to date';
  const draft = `They wrote "${quote}" [@smith2020, p. 4].`;
  const finalMd = `They wrote "${quote}". Smith agrees [@smith2020, p. 4].`;
  const r = await reCheckFinalMd(finalMd, draft, bibPath());
  assert.equal(r.passed, false);
  assert.match(r.reason, /UNATTRIBUTED|no citation/);
});

const PARTICIPANT = 'I just did not feel like the system cared about me or my family at all';

test('GATE-04: a quotation with no citation that the humanizer left word for word passes', async () => {
  const draft = `Participants often said "${PARTICIPANT}" in interviews.`;
  const finalMd = `In interviews, participants often said "${PARTICIPANT}".`;
  assert.deepEqual(await reCheckFinalMd(finalMd, draft, bibPath()), { passed: true, reason: '' });
});

test('GATE-04: a quotation with no citation whose words the humanizer changed blocks', async () => {
  const draft = `Participants often said "${PARTICIPANT}" in interviews.`;
  const finalMd = `Participants often said "${PARTICIPANT.replace('cared about', 'cared for')}" in interviews.`;
  const r = await reCheckFinalMd(finalMd, draft, bibPath());
  assert.equal(r.passed, false);
  assert.match(r.reason, /no citation/);
});

test('GATE-04: a citation the humanizer moved to the sentence before its quotation blocks, at any length', async () => {
  const draft = 'They wrote "islands are everywhere" [@smith2020, p. 4].';
  const finalMd = 'Smith is blunt about it [@smith2020, p. 4]. "Islands are everywhere."';
  const r = await reCheckFinalMd(finalMd, draft, bibPath());
  assert.equal(r.passed, false);
  assert.match(r.reason, /not a \[@key\] citation: \[Islands are everywhere/);
});

test('GATE-04: a quotation the humanizer changed under its footnote blocks', async () => {
  const draft = `They wrote "${PARTICIPANT}"[^1].\n\n[^1]: @smith2020, p. 4.`;
  const finalMd = draft.replace('cared about', 'cared for');
  assert.equal((await reCheckFinalMd(finalMd, draft, bibPath())).passed, false);
});
