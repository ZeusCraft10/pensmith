// tests/outline-json-structure.test.ts — an OUTLINE.json that cannot be walked is refused when it is read.
//
// An OUTLINE.md table was checked for its structure when read, but
// .paper/OUTLINE.json was taken as it stood: one holding a slug twice (two
// sections sharing a folder), a number twice, a dependency on no section or
// a cycle was used by every verb, and `pensmith outline` saved it again as
// the paper's outline. Now the list gets the same structure and heading
// checks when it is read, and is refused with the reason until it is fixed
// or replaced with `pensmith outline --force`.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initState } from '../bin/lib/state.js';
import { outlineMdHash, readOutline } from '../bin/lib/outline-read.js';
import { runCli } from './lib/export-fixture.js';

const MD = '# Deep Learning in Vision\n\n| # | Section | Depends on |\n|---|---|---|\n| 1 | Background | |\n| 2 | Background again | |\n';

const section = (n: number, slug: string, title: string, depends_on: string[] = []): Record<string, unknown> => ({
  n, slug, title, purpose: `${title}.`, depends_on, word_target: 400, assigned_sources: ['lecun2015'], counterargument: false,
});

/** A paper whose OUTLINE.json holds `sections`; with OUTLINE.md (bound to it by its hash) when `withMd`. */
async function paperWith(sections: Record<string, unknown>[], withMd: boolean): Promise<{ root: string; json: string; md: string }> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-outline-json-'));
  const pdir = join(root, '.paper');
  mkdirSync(pdir, { recursive: true });
  await initState(root);
  writeFileSync(join(pdir, 'PROJECT.md'), '# p\n\n## Assignment\n\nWrite a literature review on deep learning in vision.\n');
  writeFileSync(join(pdir, 'INTAKE.json'), JSON.stringify({
    $schemaVersion: 1, topic: 'deep learning in vision', discipline: 'computer-science', length_words: 1500,
    citation_style: 'apa', audience: 'undergraduates', counterargument: 'optional',
  }));
  writeFileSync(join(pdir, 'LIBRARY.json'), JSON.stringify({
    $schemaVersion: 2, researched_at: '2026-11-01T00:00:00.000Z',
    entries: [{
      id: 'lecun2015', type: 'article-journal', title: 'Deep learning', author: [{ family: 'LeCun', given: 'Yann' }], issued: { 'date-parts': [[2015]] },
      DOI: '10.1038/nature14539', custom: { identities: ['doi:10.1038/nature14539'], added_at: '2026-11-01T00:00:00.000Z' },
    }],
  }));
  const json = join(pdir, 'OUTLINE.json');
  const md = join(pdir, 'OUTLINE.md');
  writeFileSync(json, `${JSON.stringify({ $schemaVersion: 1, title: 'Deep Learning in Vision', thesis: 'It works.', sections, outline_md_sha256: outlineMdHash(MD) }, null, 2)}\n`);
  if (withMd) writeFileSync(md, MD);
  return { root, json, md };
}

const CASES: { name: string; sections: Record<string, unknown>[]; reason: RegExp }[] = [
  { name: 'a slug used twice', sections: [section(1, 'background', 'Background'), section(2, 'background', 'Background again')], reason: /the slug background is used twice/ },
  { name: 'a number used twice', sections: [section(1, 'background', 'Background'), section(1, 'methods', 'Methods')], reason: /the number 1 is used twice/ },
  { name: 'a dependency on no section', sections: [section(1, 'background', 'Background', ['missing'])], reason: /depends on missing, which is not a section/ },
  { name: 'a dependency cycle', sections: [section(1, 'a', 'A', ['b']), section(2, 'b', 'B', ['a'])], reason: /in a cycle/ },
  { name: 'a References section', sections: [section(1, 'background', 'Background'), section(2, 'references', 'References')], reason: /names a reference list/ },
];

for (const c of CASES) {
  test(`outline refuses (exit 2) an OUTLINE.json with ${c.name}, names it, and saves nothing`, async () => {
    for (const withMd of [false, true]) {
      const { root, json, md } = await paperWith(c.sections, withMd);
      const jsonBefore = readFileSync(json, 'utf8');
      const r = runCli(['outline'], root);
      const out = r.stdout + r.stderr;
      assert.equal(r.status, 2, out);
      assert.match(out, /OUTLINE\.json/, out);
      assert.match(out, c.reason, out);
      assert.doesNotMatch(out, /already has \d+ section/, out);
      assert.equal(readFileSync(json, 'utf8'), jsonBefore, 'OUTLINE.json is not saved again');
      if (withMd) assert.equal(readFileSync(md, 'utf8'), MD, 'OUTLINE.md is left as it is');
      else assert.ok(!existsSync(md), 'no OUTLINE.md is rendered from it');
    }
  });
}

test('every verb that walks the sections sees such an OUTLINE.json as invalid, with the reason', async () => {
  const { root } = await paperWith([section(1, 'background', 'Background'), section(2, 'background', 'Background again')], false);
  const read = readOutline(root);
  assert.equal(read.ok, false);
  assert.ok(!read.ok && read.problem === 'invalid', JSON.stringify(read));
  assert.match(read.detail, /^\.paper\/OUTLINE\.json: .*the slug background is used twice/);
  const status = runCli(['status'], root);
  assert.match(status.stdout + status.stderr, /used twice/, status.stdout + status.stderr);
});

test('a sound OUTLINE.json is still read and kept', async () => {
  const { root, json } = await paperWith([section(1, 'background', 'Background'), section(2, 'methods', 'Methods', ['background'])], false);
  const read = readOutline(root);
  assert.ok(read.ok, JSON.stringify(read));
  const r = runCli(['outline'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /already has 2 section/);
  assert.ok(existsSync(json));
});
