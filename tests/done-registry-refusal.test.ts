// tests/done-registry-refusal.test.ts — what `done` says is the way on when it
// refuses an export.
//
// A registry that does not answer (HTTP 429 from Crossref is ordinary on a
// shared address) blocks the export, and nothing in the paper has to change:
// the way on is `done` again. A reader sent to `verify` instead runs a command
// that fixes nothing, on a section it has to guess. So the closing line says
// which of the two it is, and names the sections that do need work when the
// drafts make that certain. What blocks, and the exit status, do not depend on
// any of it.
//
// Every run is the real CLI on the recorded registry answers; 429 and 503 are
// recorded under the unregistered 10.0000 test prefix
// (tests/fixtures/cassettes/registry-errors/).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compiledPaper, nothingExported, runCli } from './lib/export-fixture.js';
import { corpusEntries } from './lib/verify-cli.js';
import { INSIDE_CLAUDE_CODE } from './lib/cli-env.js';

const DOWN_BIB =
  '@article{down2020,\n  title = {A Work the Registries Could Not Look Up},\n  author = {Doe, Jane},\n  year = {2020},\n  doi = {10.0000/pensmith-registry-down}\n}\n';

const CLEAN = { slug: 'arrays', title: 'Arrays', draft: 'Array programming underlies scientific Python [@numpy-braced].\n', sources: ['numpy-braced'] };
const DOWN = { slug: 'outage', title: 'Outage', draft: 'One claim rests on this work [@down2020].\n', sources: ['down2020'] };
// Cites a key the bibliography does not hold: only a change to the section clears it.
const MISSING = { slug: 'ghost', title: 'Ghost', draft: 'Another claim rests on a work no entry names [@ghost2020].\n', sources: ['ghost2020'] };
// A citation typed as text belongs to no key, so the refusal cannot say which section holds it.
const TYPED = { slug: 'typed', title: 'Typed', draft: 'A third claim is credited by hand (Smith, 2020).\n', sources: [] };

const paper = (...sections: Array<typeof CLEAN>): Promise<string> =>
  compiledPaper({ sections, bib: corpusEntries(['numpy-braced']) + DOWN_BIB });

/** `done` in `root`, checked to have refused with exit 2 and exported nothing: what it printed. */
function refused(root: string, env: Record<string, string> = {}): string {
  const r = runCli(['done', '--raw', '--format', 'md'], root, env);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  assert.match(r.stdout, /^pensmith done: BLOCKED — export refused \(a citation or quotation in the text being exported does not pass when checked again\):$/m);
  nothingExported(root);
  return r.stdout;
}

/** The last line of what was printed. */
const closing = (out: string): string => out.trimEnd().split('\n').at(-1)!;

test('done: when only a registry\'s silence blocks, it says nothing in the paper has to change and to run done again', async () => {
  const out = refused(await paper(CLEAN, DOWN));
  assert.match(out, /citation \[@down2020\] is UNRESOLVED — .*HTTP 429/);
  assert.doesNotMatch(out, /verify|compile|Fix the cited/, out);
  assert.equal(closing(out), "Nothing in the paper has to change: a registry did not answer. Run 'pensmith done' again in a few minutes.");
});

test('done: inside Claude Code the same refusal says how the step is asked for again', async () => {
  const out = refused(await paper(CLEAN, DOWN), { ...INSIDE_CLAUDE_CODE });
  assert.doesNotMatch(out, /verify|compile|Fix the cited/, out);
  assert.equal(closing(out),
    "Nothing in the paper has to change: a registry did not answer. In a few minutes, type /pensmith again or ask Claude for the next step, and 'pensmith done' runs again.");
});

test('done: a reason that needs a section fixed names that section, and no line sends the reader to verify the one a registry did not answer for', async () => {
  const out = refused(await paper(CLEAN, DOWN, MISSING));
  assert.match(out, /citation \[@down2020\] is UNRESOLVED/);
  assert.match(out, /citation \[@ghost2020\] is FABRICATED/);
  assert.doesNotMatch(out, /Nothing in the paper has to change|re-run verify/, out);
  assert.equal(closing(out), "Fix the cited section(s) — re-run 'pensmith verify 3' then 'pensmith compile' — and try again.");
});

test('done: with no registry silent, every section that cites the failing work is named', async () => {
  const again = { ...MISSING, slug: 'ghost-again', title: 'Ghost Again' };
  const out = refused(await paper(MISSING, CLEAN, again));
  assert.doesNotMatch(out, /Nothing in the paper has to change/, out);
  assert.equal(closing(out), "Fix the cited section(s) — re-run 'pensmith verify 1', 'pensmith verify 3' then 'pensmith compile' — and try again.");
});

test('done: a reason no key leads to a section leaves the number open', async () => {
  const out = refused(await paper(CLEAN, TYPED, MISSING));
  assert.match(out, /is RAW_CITATION/);
  assert.equal(closing(out), "Fix the cited section(s) — re-run 'pensmith verify <N>' then 'pensmith compile' — and try again.");
});

test('done: offline, the way on is network access, said once and not contradicted', async () => {
  const out = refused(await paper(CLEAN, DOWN), { PENSMITH_OFFLINE: '1' });
  assert.match(out, /citation \[@down2020\] is UNRESOLVED — registry not queried \(offline\)/);
  assert.equal([...out.matchAll(/network access/g)].length, 1, out);
  assert.doesNotMatch(out, /re-run verify|Fix the cited|did not answer|again in a few minutes/, out);
});
