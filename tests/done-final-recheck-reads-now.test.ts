// tests/done-final-recheck-reads-now.test.ts — done checks a humanized
// FINAL.md against its sources and sections as they are when it checks it.
//
// done checks the compiled draft again before any audit work, runs Pass 4,
// the plagiarism check, the honesty score and the humanizer, and then checks
// the FINAL.md it is about to export. That last check reads what it checks
// against itself, rather than reusing what the earlier check read: Pass 3
// downloads each open-access PDF again, and the citation re-check reads each
// section's DRAFT.md again to see which acknowledgements apply to the paper.
// So a source that no longer holds a quotation, or a section edited while
// done ran so that it cites a retracted work it never acknowledged, blocks
// the export. done runs in this process, with the humanizer injected through
// the exporter's test seam, on the live request path against an undici
// MockAgent.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { doneCommand } from '../bin/cli/done.js';
import { __setTaskRunnerForTest } from '../bin/lib/exporter.js';
import { recheckExportText } from '../bin/lib/export-gate.js';
import { answerGate, readGate } from '../bin/lib/gates.js';
import { sha256 } from '../bin/lib/verify/verification-record.js';
import { compiledPaper } from './lib/export-fixture.js';
import { ageHttpCache, BEFORE_THIS_RUN_MS } from './lib/http-cache-age.js';
import { JSON_HEADERS, useMockRegistries } from './lib/mock-registries.js';
import { textPdf } from './lib/pdf-fixture.js';

const agent = useMockRegistries('pensmith-done-final-recheck-');

// A public address written as an IP literal, so the SSRF guard needs no DNS.
const OA = 'https://93.184.215.14';
const PDF_URL = `${OA}/paper.pdf`;
const PDF_A = readFileSync(fileURLToPath(new URL('./fixtures/cassettes/oa-pdf/arxiv-2109.00022.pdf', import.meta.url)));

/** The PDF at the link once it was replaced by a version of the work that no longer holds the quotation. */
const REPLACED_PDF = textPdf([
  'A Note on Visible Islands',
  'Sophie Leuchtner',
  'Withdrawn version. This file replaces the earlier preprint, and the result quoted from it is no longer stated.',
]);

interface CrossrefWork {
  doi: string;
  title: string;
  family: string;
  given: string;
  year: number;
  updatedBy?: Array<Record<string, unknown>>;
}

/**
 * What the registries answer, which a test may change once `registries` has
 * been called: OpenAlex's status and `is_retracted` (with the number of its
 * retraction requests), and a status Crossref answers every work with in place
 * of its record.
 */
interface RegistryState {
  openAlex: { status: number; retracted: boolean; asked: number };
  crossrefStatus: number | null;
}
const registryState = (): RegistryState => ({ openAlex: { status: 200, retracted: false, asked: 0 }, crossrefStatus: null });

const NO_ANSWER = { 'content-type': 'text/plain' };

/**
 * Crossref holds `works`, OpenAlex lists none of them as retracted, and the
 * plagiarism search finds nothing, unless `state` says otherwise. Each Crossref
 * request for a work is added to `asked` as its DOI.
 */
function registries(works: CrossrefWork[], oaPdf?: string, asked: string[] = [], state: RegistryState = registryState()): void {
  agent().get('https://api.crossref.org').intercept({ path: () => true, method: 'GET' }).reply((opts) => {
    const path = decodeURIComponent(String(opts.path)).toLowerCase();
    const w = works.find((x) => path.startsWith(`/works/${x.doi.toLowerCase()}`));
    if (w) asked.push(w.doi);
    if (w && state.crossrefStatus !== null) return { statusCode: state.crossrefStatus, data: '', responseOptions: { headers: NO_ANSWER } };
    if (!w) return { statusCode: 404, data: 'Resource not found.', responseOptions: { headers: NO_ANSWER } };
    return {
      statusCode: 200,
      data: JSON.stringify({
        status: 'ok',
        message: {
          DOI: w.doi, type: 'journal-article', title: [w.title], author: [{ family: w.family, given: w.given }],
          'container-title': ['Journal of Fixtures'], issued: { 'date-parts': [[w.year]] },
          ...(w.updatedBy ? { 'updated-by': w.updatedBy } : {}),
        },
      }),
      responseOptions: { headers: JSON_HEADERS },
    };
  }).persist();
  agent().get('https://api.openalex.org').intercept({ path: (p) => p.startsWith('/works/doi:'), method: 'GET' }).reply((opts) => {
    const pdfQuery = String(opts.path).includes('best_oa_location');
    if (!pdfQuery) state.openAlex.asked += 1;
    if (state.openAlex.status !== 200) return { statusCode: state.openAlex.status, data: '', responseOptions: { headers: NO_ANSWER } };
    const body = pdfQuery
      ? { id: 'https://openalex.org/W1', best_oa_location: oaPdf ? { is_oa: true, pdf_url: oaPdf } : null, locations: [] }
      : { id: 'https://openalex.org/W1', is_retracted: state.openAlex.retracted };
    return { statusCode: 200, data: JSON.stringify(body), responseOptions: { headers: JSON_HEADERS } };
  }).persist();
  agent().get('https://html.duckduckgo.com').intercept({ path: () => true, method: () => true })
    .reply(200, '<html><body></body></html>', { headers: { 'content-type': 'text/html' } }).persist();
}

interface DoneRun { exitCode: number | undefined; out: string }

/**
 * Run `done --yolo --format md` (or `args`) in `root`. The humanizer runs
 * `during`, then returns `humanize(draft)`.
 */
async function runDone(
  root: string,
  humanize: (draft: string) => string,
  during: () => void = () => {},
  args: Record<string, unknown> = { yolo: true, raw: false, format: 'md' },
): Promise<DoneRun> {
  const prevCwd = process.cwd();
  const prevNoLlm = process.env['PENSMITH_NO_LLM'];
  const prevExit = process.exitCode;
  const realOut = process.stdout.write.bind(process.stdout);
  const realErr = process.stderr.write.bind(process.stderr);
  let out = '';
  const capture = (real: typeof realOut) => ((chunk: string | Uint8Array, ...rest: unknown[]): boolean => {
    out += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    return (real as (c: string | Uint8Array, ...r: unknown[]) => boolean)(chunk, ...rest);
  }) as typeof process.stdout.write;
  process.chdir(root);
  process.env['PENSMITH_NO_LLM'] = '1';
  process.exitCode = undefined;
  __setTaskRunnerForTest((_skill, input) => {
    during();
    return Promise.resolve({ output: humanize(input['draft'] ?? '') });
  });
  process.stdout.write = capture(realOut);
  process.stderr.write = capture(realErr);
  try {
    const run = doneCommand.run as (ctx: { args: Record<string, unknown> }) => Promise<unknown>;
    await run({ args });
    return { exitCode: process.exitCode as number | undefined, out };
  } finally {
    process.stdout.write = realOut;
    process.stderr.write = realErr;
    __setTaskRunnerForTest(null);
    process.exitCode = prevExit;
    process.chdir(prevCwd);
    if (prevNoLlm === undefined) delete process.env['PENSMITH_NO_LLM'];
    else process.env['PENSMITH_NO_LLM'] = prevNoLlm;
  }
}

// ---- the quotation's source, read again for FINAL.md ----

const QUOTE = 'In this paper, we study a relaxed version of this question by replacing holes with visible islands';
// The work the served PDF is, so Pass 3 reads it as the cited work's text.
const K: CrossrefWork = { doi: '10.1234/abc', title: 'A Note on Visible Islands', family: 'Leuchtner', given: 'Sophie', year: 2021 };
const K_BIB = `@article{k,\n  title = {${K.title}},\n  author = {Leuchtner, Sophie},\n  journal = {Journal of Fixtures},\n  year = {2021},\n  doi = {${K.doi}}\n}\n`;

/** A paper quoting k, whose open-access PDF answers `pdf(n)` to the n-th download. */
async function quotingPaper(pdf: (n: number) => Buffer): Promise<{ root: string; downloads: () => number }> {
  const root = await compiledPaper({
    sections: [{ slug: 'results', title: 'Results', draft: `As the authors write, "${QUOTE}" [@k, p. 1].\n`, sources: ['k'] }],
    bib: K_BIB,
  });
  registries([K], PDF_URL);
  let n = 0;
  agent().get(OA).intercept({ path: '/paper.pdf', method: 'GET' }).reply(() => {
    n += 1;
    return { statusCode: 200, data: pdf(n), responseOptions: { headers: { 'content-type': 'application/pdf' } } };
  }).persist();
  return { root, downloads: () => n };
}

// FINAL.md keeps the quotation word for word; only the sentence around it changes.
const keepQuotation = (draft: string): string => draft.replace('As the authors write,', 'The authors put it this way:');

test('done: the quotations in FINAL.md are checked against the source as it is served then, so a source that no longer holds one blocks the export', async () => {
  const { root, downloads } = await quotingPaper((n) => (n === 1 ? PDF_A : REPLACED_PDF));
  const r = await runDone(root, keepQuotation);
  assert.equal(downloads(), 2, `the source is downloaded for each check:\n${r.out}`);
  assert.equal(r.exitCode, 2, r.out);
  assert.match(r.out, /pensmith done: BLOCKED — FINAL\.md failed re-verification: Pass-3 quote NOT_FOUND in humanized FINAL\.md: \[@k\]/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing may be exported');
});

test('done: a FINAL.md whose quotations its source still holds exports', async () => {
  // The guard for the refusal above: the seam and fixture can export, and
  // the source is still read once for each check.
  const { root, downloads } = await quotingPaper(() => PDF_A);
  const r = await runDone(root, keepQuotation);
  assert.equal(r.exitCode, undefined, r.out);
  assert.match(r.out, /pensmith done: exported /);
  assert.equal(downloads(), 2, r.out);
  assert.ok(existsSync(join(root, '.paper', 'export', 'FINAL.md')));
});

// ---- the export confirmation, kept for the FINAL.md text done checked ----

// No terminal and no --yolo: done keeps the audit for the user's answer.
const NO_TERMINAL = { yolo: false, raw: false, format: 'md' };

test('done without a terminal: the export confirmation is kept for the FINAL.md text done checked, so a text changed while it was checked is audited again', async () => {
  const seen: { staged?: string; checked?: Buffer } = {};
  const { root } = await quotingPaper((n) => {
    // The second download is the check of the humanized text, which done has read already.
    if (n === 2 && seen.staged) {
      seen.checked = readFileSync(seen.staged);
      writeFileSync(seen.staged, `${seen.checked.toString('utf8')}\nA sentence added to the staged text while done was checking it.\n`);
    }
    return PDF_A;
  });
  seen.staged = join(root, '.paper', 'FINAL.staged.md');
  const first = await runDone(root, keepQuotation, () => {}, NO_TERMINAL);
  assert.equal(first.exitCode, 3, first.out);
  const gate = readGate(root, 'export');
  assert.ok(gate && seen.checked, first.out);
  assert.equal(gate.binding['staged_sha256'], sha256(seen.checked), 'the confirmation is bound to the text that was checked');
  assert.notEqual(gate.binding['staged_sha256'], sha256(readFileSync(seen.staged)));

  // The user says "export": the answer is not applied to the text nobody checked or was shown.
  await answerGate(root, gate, ['export'], 'command_line');
  const second = await runDone(root, keepQuotation, () => {}, NO_TERMINAL);
  assert.match(second.out, /the export confirmation kept earlier was for another draft, bibliography or format; the audit runs again/);
  assert.equal(second.exitCode, 3, second.out);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing is exported on the earlier answer');
});

test('done without a terminal: a staged text removed while it was checked still stops for the answer, bound to the text checked', async () => {
  const seen: { staged?: string; checked?: Buffer } = {};
  const { root } = await quotingPaper((n) => {
    if (n === 2 && seen.staged) {
      seen.checked = readFileSync(seen.staged);
      rmSync(seen.staged);
    }
    return PDF_A;
  });
  seen.staged = join(root, '.paper', 'FINAL.staged.md');
  const r = await runDone(root, keepQuotation, () => {}, NO_TERMINAL);
  assert.equal(r.exitCode, 3, r.out);
  const gate = readGate(root, 'export');
  assert.ok(gate && seen.checked, r.out);
  assert.equal(gate.binding['staged_sha256'], sha256(seen.checked));
});

// ---- the sections, read again for FINAL.md ----

const W: CrossrefWork = {
  doi: '10.5555/retracted.1', title: 'Tidal Heating in Icy Moons', family: 'Roe', given: 'Jane', year: 2019,
  updatedBy: [{
    DOI: '10.5555/retracted.notice', type: 'retraction', label: 'Retraction', source: 'retraction-watch',
    updated: { 'date-parts': [[2021, 3, 4]], 'date-time': '2021-03-04T00:00:00Z', timestamp: 1614816000000 },
  }],
};
const V: CrossrefWork = { doi: '10.5555/sound.1', title: 'Sediment Transport in Estuaries', family: 'Doe', given: 'John', year: 2020 };
const WV_BIB =
  `@article{w2019,\n  title = {${W.title}},\n  author = {Roe, Jane},\n  journal = {Journal of Fixtures},\n  year = {2019},\n  doi = {${W.doi}}\n}\n` +
  `@article{v2020,\n  title = {${V.title}},\n  author = {Doe, John},\n  journal = {Journal of Fixtures},\n  year = {2020},\n  doi = {${V.doi}}\n}\n`;

/** Section 1 cites the retracted w2019 knowingly (acknowledged); section 2 cites only v2020. */
async function retractionPaper(): Promise<{ root: string; bodyDraft: string }> {
  const root = await compiledPaper({
    sections: [
      { slug: 'intro', title: 'Intro', draft: 'The retracted study claimed a warm ocean [@w2019].\n', sources: ['w2019'], acknowledge: ['w2019'] },
      { slug: 'body', title: 'Body', draft: 'Sediment moves with the tide [@v2020].\n', sources: ['v2020'] },
    ],
    bib: WV_BIB,
  });
  registries([W, V]);
  return { root, bodyDraft: join(root, '.paper', 'sections', '02-body', 'DRAFT.md') };
}

const reword = (draft: string): string => draft.replace('claimed a warm ocean', 'asserted a warm ocean');

test('done: a section edited while done runs to cite a retracted work it never acknowledged blocks the FINAL.md export', async () => {
  const { root, bodyDraft } = await retractionPaper();
  const r = await runDone(root, reword, () => {
    writeFileSync(bodyDraft, 'Sediment moves with the tide [@v2020], unlike the warm ocean of [@w2019].\n');
  });
  assert.equal(r.exitCode, 2, r.out);
  assert.match(r.out, /BLOCKED — export refused \(a citation in the humanized FINAL\.md does not pass when checked again\)/);
  assert.match(r.out, /\.paper\/FINAL\.md: citation \[@w2019\] is RETRACTED/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing may be exported');
});

test('done: a retracted work every citing section acknowledged exports from FINAL.md', async () => {
  // The guard for the refusal above: with no edit, the same paper exports.
  const { root } = await retractionPaper();
  const r = await runDone(root, reword);
  assert.equal(r.exitCode, undefined, r.out);
  assert.match(r.out, /pensmith done: exported /);
  assert.ok(existsSync(join(root, '.paper', 'export', 'FINAL.md')));
});

// ---- a retraction filed after an earlier check's answers were cached ----

const R_DOI = '10.5555/filed.later';
const R_BIB = `@article{roe2020,\n  title = {Reef Growth Under Warming},\n  author = {Roe, Jane},\n  journal = {Journal of Fixtures},\n  year = {2020},\n  doi = {${R_DOI}}\n}\n`;
const RETRACTION_NOTICE = {
  DOI: '10.5555/filed.later.notice', type: 'retraction', label: 'Retraction', source: 'retraction-watch',
  updated: { 'date-parts': [[2026, 12, 18]], 'date-time': '2026-12-18T00:00:00Z', timestamp: 1797552000000 },
};

/**
 * A paper that cites one Crossref work, which Crossref lists as not retracted,
 * and a check of its compiled text that an earlier run made, an hour before
 * this process started: the answers of Crossref and OpenAlex are in the cache.
 */
async function citingPaperChecked(): Promise<{ root: string; work: CrossrefWork; asked: string[] }> {
  const work: CrossrefWork = { doi: R_DOI, title: 'Reef Growth Under Warming', family: 'Roe', given: 'Jane', year: 2020 };
  const root = await compiledPaper({
    sections: [{ slug: 'results', title: 'Results', draft: 'Reef growth slowed under warming [@roe2020].\n', sources: ['roe2020'] }],
    bib: R_BIB,
  });
  const asked: string[] = [];
  registries([work], undefined, asked);
  const compiled = readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8');
  const earlier = await recheckExportText(root, compiled, { label: '.paper/DRAFT.md' });
  assert.equal(earlier.blocked, false, earlier.reasons.join('\n'));
  assert.deepEqual(asked, [R_DOI], 'the earlier check asked Crossref');
  assert.ok(await ageHttpCache(BEFORE_THIS_RUN_MS()) > 0, 'the earlier check left answers in the cache');
  asked.length = 0;
  return { root, work, asked };
}

const keepText = (draft: string): string => draft;

test('done: a retraction Crossref filed after the earlier check\'s answer was cached, an hour before, blocks the export', async () => {
  const { root, work } = await citingPaperChecked();
  work.updatedBy = [RETRACTION_NOTICE];
  const r = await runDone(root, keepText);
  assert.equal(r.exitCode, 2, r.out);
  assert.match(r.out, /BLOCKED — export refused \(a citation or quotation in the text being exported does not pass when checked again\)/);
  assert.match(r.out, /\.paper\/DRAFT\.md: citation \[@roe2020\] is RETRACTED/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing may be exported');
});

test('done: a cited work read fresh at the export is asked of Crossref once in the run, for the compiled text and again for FINAL.md', async () => {
  const { root, asked } = await citingPaperChecked();
  const r = await runDone(root, (draft) => draft.replace('slowed', 'fell'));
  assert.equal(r.exitCode, undefined, r.out);
  assert.match(r.out, /pensmith done: exported /);
  assert.deepEqual(asked, [R_DOI], 'one request for the work, from the check of the compiled text; the check of FINAL.md reuses it');
  assert.match(readFileSync(join(root, '.paper', 'export', 'FINAL.md'), 'utf8'), /Reef growth fell under warming/, 'the humanized text was checked and exported');
});

test('done: a work cited only by its PubMed ID, which PubMed marks as retracted after the earlier check\'s answer was cached, blocks the export', async () => {
  const pmid = '31000009';
  const esummary = (pubtype: string[]): string => JSON.stringify({
    result: { uids: [pmid], [pmid]: {
      uid: pmid, title: 'Tidal Heating in Icy Moons.', pubdate: '2019 Mar', source: 'Icarus', fulljournalname: 'Icarus',
      authors: [{ name: 'Roe J', authtype: 'Author' }], pubtype, articleids: [{ idtype: 'pubmed', idtypen: 1, value: pmid }],
    } },
  });
  const root = await compiledPaper({
    sections: [{ slug: 'results', title: 'Results', draft: 'Heating in icy moons is tidal [@roe2019].\n', sources: ['roe2019'] }],
    bib: `@article{roe2019,\n  title = {Tidal Heating in Icy Moons},\n  author = {Roe, Jane},\n  journal = {Icarus},\n  year = {2019},\n  pmid = {${pmid}}\n}\n`,
  });
  registries([]);
  let pubtype = ['Journal Article'];
  agent().get('https://eutils.ncbi.nlm.nih.gov')
    .intercept({ path: (p) => p.startsWith('/entrez/eutils/esummary.fcgi?') && p.includes(`id=${pmid}&`), method: 'GET' })
    .reply(() => ({ statusCode: 200, data: esummary(pubtype), responseOptions: { headers: JSON_HEADERS } }))
    .persist();
  const compiled = readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8');
  const earlier = await recheckExportText(root, compiled, { label: '.paper/DRAFT.md' });
  assert.equal(earlier.blocked, false, earlier.reasons.join('\n'));
  assert.ok(await ageHttpCache(BEFORE_THIS_RUN_MS()) > 0, 'the earlier check left PubMed\'s answer in the cache');
  pubtype = ['Journal Article', 'Retracted Publication'];
  const r = await runDone(root, keepText);
  assert.equal(r.exitCode, 2, r.out);
  assert.match(r.out, /\.paper\/DRAFT\.md: citation \[@roe2019\] is RETRACTED/);
  assert.match(r.out, /a Retracted Publication \(per PubMed\)/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing may be exported');
});

// ---- a retraction an earlier check saw, and a registry that cannot be asked now ----

/** `work` as a DataCite-less CSL answer from doi.org, which Crossref's outage leaves as the one registry that answers. */
function doiOrgHoldsClean(work: CrossrefWork): void {
  const named = (p: string): boolean => p.toLowerCase().includes(encodeURIComponent(work.doi).toLowerCase()) || p.toLowerCase().includes(work.doi.toLowerCase());
  agent().get('https://api.datacite.org').intercept({ path: named, method: 'GET' }).reply(404, '{"errors":[{"status":"404"}]}', { headers: JSON_HEADERS }).persist();
  agent().get('https://doi.org').intercept({ path: named, method: 'GET' })
    .reply(302, '', { headers: { location: `https://data.crosscite.org/${encodeURIComponent(work.doi)}` } }).persist();
  agent().get('https://data.crosscite.org').intercept({ path: named, method: 'GET' })
    .reply(200, JSON.stringify({
      type: 'article-journal', DOI: work.doi, title: work.title, 'container-title': 'Journal of Fixtures',
      author: [{ family: work.family, given: work.given }], issued: { 'date-parts': [[work.year]] },
    }), { headers: { 'content-type': 'application/vnd.citationstyles.csl+json' } }).persist();
}

/**
 * A compiled paper citing one Crossref work, and an earlier run's check of its
 * text, which left the registries' answers in the cache an hour before this
 * process started. `blocked` says whether that check refused the text.
 */
async function paperCheckedBefore(work: CrossrefWork, state: RegistryState, blocked: boolean): Promise<{ root: string; reasons: string }> {
  const root = await compiledPaper({
    sections: [{ slug: 'results', title: 'Results', draft: 'Reef growth slowed under warming [@roe2020].\n', sources: ['roe2020'] }],
    bib: R_BIB,
  });
  registries([work], undefined, [], state);
  const earlier = await recheckExportText(root, readFileSync(join(root, '.paper', 'DRAFT.md'), 'utf8'), { label: '.paper/DRAFT.md' });
  assert.equal(earlier.blocked, blocked, earlier.reasons.join('\n'));
  assert.ok(await ageHttpCache(BEFORE_THIS_RUN_MS()) > 0, 'the earlier check left answers in the cache');
  return { root, reasons: earlier.reasons.join('\n') };
}

test('done: a retraction OpenAlex reported to an earlier check still blocks the export when OpenAlex cannot be asked again', async () => {
  const work: CrossrefWork = { doi: R_DOI, title: 'Reef Growth Under Warming', family: 'Roe', given: 'Jane', year: 2020 };
  const state = registryState();
  state.openAlex.retracted = true;
  const { root, reasons } = await paperCheckedBefore(work, state, true);
  assert.match(reasons, /RETRACTED/);
  assert.match(reasons, /\(per OpenAlex\)/);

  state.openAlex.status = 503;
  const askedBefore = state.openAlex.asked;
  const r = await runDone(root, keepText);
  assert.ok(state.openAlex.asked > askedBefore, 'done asked OpenAlex again, which did not answer');
  assert.equal(r.exitCode, 2, r.out);
  assert.match(r.out, /\.paper\/DRAFT\.md: citation \[@roe2020\] is RETRACTED/);
  assert.match(r.out, /\(per OpenAlex\)/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing may be exported');
});

test('done: a retraction Crossref listed to an earlier check still blocks the export when Crossref cannot be asked and doi.org answers without it', async () => {
  const work: CrossrefWork = { doi: R_DOI, title: 'Reef Growth Under Warming', family: 'Roe', given: 'Jane', year: 2020, updatedBy: [RETRACTION_NOTICE] };
  const state = registryState();
  const { root, reasons } = await paperCheckedBefore(work, state, true);
  assert.match(reasons, /RETRACTED/);

  state.crossrefStatus = 503;
  doiOrgHoldsClean(work);
  const r = await runDone(root, keepText);
  assert.equal(r.exitCode, 2, r.out);
  assert.match(r.out, /\.paper\/DRAFT\.md: citation \[@roe2020\] is RETRACTED/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing may be exported');
});

test('done: a work Crossref listed as not retracted to an earlier check is UNRESOLVED when Crossref cannot be asked now, so the day-old answer does not stand in for the registry', async () => {
  const work: CrossrefWork = { doi: R_DOI, title: 'Reef Growth Under Warming', family: 'Roe', given: 'Jane', year: 2020 };
  const state = registryState();
  const { root } = await paperCheckedBefore(work, state, false);

  state.crossrefStatus = 503;
  const r = await runDone(root, keepText);
  assert.equal(r.exitCode, 2, r.out);
  assert.match(r.out, /\.paper\/DRAFT\.md: citation \[@roe2020\] is UNRESOLVED/);
  assert.ok(!existsSync(join(root, '.paper', 'export')), 'nothing may be exported');
});
