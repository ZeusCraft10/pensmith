// tests/freshness-probe.test.ts — RSCH-10 source-freshness probe (D-10, WARN-only).
//
// RED-first (Plan 04-02 Task 1). Production code lives in
// bin/lib/verify/freshness.ts (probeFreshness + FreshnessResult). This suite
// exercises the locked WARN-only policy:
//   - DOI HEAD 200            → no WARN
//   - DOI HEAD 4xx/5xx        → WARN row, advisory only (never blocking)
//   - transport error (ECONNREFUSED) → SILENT (network noise, not staleness)
//
// The probes answer from the committed cassettes under
// tests/fixtures/cassettes/doi-head/. Retraction is not a freshness probe any
// more: Pass 1 reads it from the registry record, and it blocks
// (tests/retraction.test.ts).
//
// "ok" in the table means doi.org answered the HEAD below 400. A DOI that never
// answered, a request that was refused, and an entry with no DOI to ask about
// read "not checked", with the reason: an empty list of warnings is not an
// answer.

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeFreshness, renderFreshnessTable } from '../bin/lib/verify/freshness.js';
import { withEnv } from './lib/env.js';
import { egressLines, egressLogOf, untimed } from './lib/egress-log.js';
import { useMockRegistries } from './lib/mock-registries.js';
import { citingDraft, VISIBLE_ISLANDS_BIB, verifySection } from './lib/verify-cli.js';

// A clean DOI whose HEAD cassette returns 200.
const OK_DOI = '10.1038/s41586-021-03819-2';
// A DOI whose HEAD cassette returns 404.
const STALE_DOI = '10.0000/does-not-resolve';
// A DOI with no matching cassette → simulates a transport error / no response.
const NO_CASSETTE_DOI = '10.0000/no-cassette-at-all';

test('freshness: returns a FreshnessResult tagged with the citekey', async () => {
  const r = await probeFreshness('smith2020', OK_DOI);
  assert.equal(r.citekey, 'smith2020');
  assert.ok(Array.isArray(r.warnings), 'warnings must be an array');
});

test('freshness: DOI HEAD 200 produces NO warning', async () => {
  const r = await probeFreshness('smith2020', OK_DOI);
  const doiWarn = r.warnings[0];
  assert.equal(doiWarn, undefined, 'a resolving DOI must not warn');
});

test('freshness: DOI HEAD 404 produces a WARN row (advisory, not blocking)', async () => {
  const r = await probeFreshness('jones2019', STALE_DOI);
  const doiWarn = r.warnings[0];
  assert.ok(doiWarn, 'a 404 DOI HEAD must emit a WARN');
  assert.equal(doiWarn?.status, 'WARN');
  // RSCH-10 / D-10 — freshness is advisory: never escalates to a hard block.
  assert.notEqual(doiWarn?.status, 'FABRICATED');
  assert.notEqual(doiWarn?.status, 'MIS-CITED');
});

test('freshness: transport error (no cassette / ECONNREFUSED) is SILENT — no WARN', async () => {
  // No cassette for this DOI and no live network in offline mode → the probe
  // must treat the absence of a real HTTP status as network noise, not
  // staleness (D-10 / RESEARCH §J). No DOI HEAD warning is emitted.
  const r = await probeFreshness('ghost2099', NO_CASSETTE_DOI);
  const doiWarn = r.warnings[0];
  assert.equal(doiWarn, undefined, 'transport noise must NOT produce a WARN');
});

test('freshness: a null DOI skips the HEAD probe without throwing', async () => {
  const r = await probeFreshness('nodoi2021', null);
  const doiWarn = r.warnings[0];
  assert.equal(doiWarn, undefined, 'no DOI → no HEAD probe, no warning');
});

test('freshness: a HEAD answered below 400 reads ok in the table', async () => {
  const r = await probeFreshness('smith2020', OK_DOI);
  assert.equal(r.skipped, undefined);
  assert.equal(renderFreshnessTable([r]).split('\n').at(-1), '| smith2020 | DOI HEAD | ok | |');
});

test('freshness: a HEAD the recordings refuse reads not checked, and the egress log says refused', async () => {
  // No recording answers this DOI, so the request is refused before it is made.
  const log = join(mkdtempSync(join(tmpdir(), 'pensmith-freshness-log-')), 'EGRESS.log');
  const r = await withEnv({ PENSMITH_EGRESS_LOG: log }, () => probeFreshness('ghost2099', NO_CASSETTE_DOI));
  assert.deepEqual(r.warnings, [], 'no warning: nothing was seen of the source');
  assert.equal(r.skipped, 'no-answer');
  assert.equal(renderFreshnessTable([r]).split('\n').at(-1), '| ghost2099 | DOI HEAD | not checked | no answer from doi.org |');
  assert.deepEqual(
    untimed(egressLines(log)).map((l) => [l.host, l.method, l.mode, l.outcome]),
    [['doi.org', 'HEAD', 'cassette', 'refused']],
  );
});

test('freshness: an entry with no DOI reads not checked, never ok', async () => {
  const r = await probeFreshness('wakefield1998', null);
  assert.deepEqual(r.warnings, []);
  assert.equal(r.skipped, 'no-doi');
  assert.equal(renderFreshnessTable([r]).split('\n').at(-1), '| wakefield1998 | DOI HEAD | not checked | no DOI |');
});

test('freshness: a DOI that is not one is not probed, and reads not checked', async () => {
  const log = join(mkdtempSync(join(tmpdir(), 'pensmith-freshness-log-')), 'EGRESS.log');
  const r = await withEnv({ PENSMITH_EGRESS_LOG: log }, () => probeFreshness('typo2020', 'https://example.org/not-a-doi'));
  assert.equal(r.skipped, 'no-doi');
  assert.equal(renderFreshnessTable([r]).split('\n').at(-1), '| typo2020 | DOI HEAD | not checked | no DOI |');
  assert.deepEqual(egressLines(log), [], 'nothing was asked');
});

describe('freshness: answers from a registry that is reached', () => {
  const agent = useMockRegistries('pensmith-freshness-');
  const DOI = '10.1038/nature14539';

  test('a DOI whose HEAD never gets an answer reads not checked, with no warning', async () => {
    // A transport failure http.ts does not retry; persisted, so a retry would fail too.
    agent().get('https://doi.org').intercept({ path: () => true, method: 'HEAD' })
      .replyWithError(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })).persist();
    const r = await probeFreshness('lecun2015', DOI);
    assert.deepEqual(r.warnings, [], 'network noise is not a stale source');
    assert.equal(r.skipped, 'no-answer');
    assert.equal(r.doi, DOI);
    assert.equal(
      renderFreshnessTable([r]).split('\n').at(-1),
      '| lecun2015 | DOI HEAD | not checked | no answer from doi.org |',
    );
  });

  test('a DOI whose HEAD is answered 503 until the retries run out reads not checked, not ok', async () => {
    agent().get('https://doi.org').intercept({ path: () => true, method: 'HEAD' }).reply(503, '').persist();
    const r = await probeFreshness('lecun2015', DOI);
    assert.deepEqual(r.warnings, []);
    assert.equal(r.skipped, 'no-answer');
  });

  test('a HEAD answered 200 is ok, and one answered 404 is still a warning', async () => {
    agent().get('https://doi.org').intercept({ path: `/${DOI}`, method: 'HEAD' }).reply(200, '').persist();
    agent().get('https://doi.org').intercept({ path: '/10.5555/moved', method: 'HEAD' }).reply(404, '').persist();
    const ok = await probeFreshness('lecun2015', DOI);
    const gone = await probeFreshness('moved2020', '10.5555/moved');
    assert.equal(ok.skipped, undefined);
    assert.deepEqual(renderFreshnessTable([ok, gone]).split('\n').slice(-2), [
      '| lecun2015 | DOI HEAD | ok | |',
      '| moved2020 | DOI HEAD | WARN | DOI HEAD returned 404 — source may be stale or moved |',
    ]);
  });
});

test('verify: the freshness table says not checked for a DOI whose HEAD the recordings refused, and EGRESS.log says refused', () => {
  // The work's Crossref and OpenAlex records are recorded; a HEAD to doi.org is not.
  const v = verifySection(citingDraft(['islands']), VISIBLE_ISLANDS_BIB('islands'));
  assert.equal(v.status, 0, v.out);
  const rows = v.record.advisory_markdown.split('\n').filter((l) => l.startsWith('| islands | DOI HEAD |'));
  assert.deepEqual(rows, ['| islands | DOI HEAD | not checked | no answer from doi.org |'], v.record.advisory_markdown);
  const heads = egressLines(egressLogOf(v.root)).filter((l) => l.host === 'doi.org' && l.method === 'HEAD');
  assert.deepEqual(heads.map((l) => [l.outcome, l.purpose, l.verb]), [['refused', 'registry', 'verify']]);
});
