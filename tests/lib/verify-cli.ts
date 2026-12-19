// tests/lib/verify-cli.ts — one section verified by the real `pensmith verify`,
// on the recorded registry answers, and what it recorded.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from './export-fixture.js';
import { outlineTable } from './outline-fixture.js';
import { citedKeys, findCitations } from '../../bin/lib/citation-grammar.js';
import type { VerificationRecord } from '../../bin/lib/verify/verification-record.js';

export interface VerifiedSection {
  /** The paper's folder. */
  root: string;
  status: number | null;
  /** stdout then stderr. */
  out: string;
  /** The section's VERIFICATION.json. */
  record: VerificationRecord;
}

/**
 * A one-section paper ('01-intro'), written and not yet verified: its DRAFT.md
 * is `draft` and its CITATIONS.bib is `bib`, and its outline and plan assign
 * every key the draft cites. The paper's folder and the section's.
 */
export function writtenSection(draft: string, bib: string): { root: string; section: string } {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-verify-cli-'));
  const section = join(root, '.paper', 'sections', '01-intro');
  mkdirSync(section, { recursive: true });
  const keys = citedKeys(findCitations(draft));
  writeFileSync(join(root, '.paper', 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'intro', title: 'Introduction', sources: keys }], 'Verified Section'));
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), bib);
  writeFileSync(join(section, 'PLAN.md'), `---\nsection: 1\nslug: intro\ntitle: Introduction\nstatus: written\nassigned_sources: [${keys.join(', ')}]\n---\n# Introduction\n`);
  writeFileSync(join(section, 'DRAFT.md'), draft);
  return { root, section };
}

/**
 * A written section (writtenSection) run through `pensmith verify 1` in the
 * real CLI. A test that puts another draft in the section first, one citing
 * keys the first was assigned, calls this itself.
 */
export function verifyWritten({ root, section }: { root: string; section: string }, env: Record<string, string> = {}): VerifiedSection {
  const r = runCli(['verify', '1'], root, env);
  const record = JSON.parse(readFileSync(join(section, 'VERIFICATION.json'), 'utf8')) as VerificationRecord;
  return { root, status: r.status, out: r.stdout + r.stderr, record };
}

/** writtenSection(draft, bib) run through `pensmith verify 1` in the real CLI. */
export function verifySection(draft: string, bib: string, env: Record<string, string> = {}): VerifiedSection {
  return verifyWritten(writtenSection(draft, bib), env);
}

/** A section's draft with one sentence citing each of `keys`. */
export function citingDraft(keys: readonly string[]): string {
  return `# Introduction\n\n${keys.map((k) => `One claim here rests on this work [@${k}].`).join('\n')}\n`;
}

/** The keys of the rows of `v` for citations typed as text. */
export function rawKeys(v: VerifiedSection): string[] {
  return v.record.citations.filter((c) => c.verdict === 'RAW_CITATION').map((c) => c.citekey);
}

/** Each citekey's Pass 1 verdict, from the record. */
export function citationVerdicts(record: VerificationRecord): Record<string, string> {
  return Object.fromEntries(record.citations.map((c) => [c.citekey, c.verdict]));
}

/** An entry of the known-bad citation corpus (tests/fixtures/known-bad-citations.json). */
export interface KnownBadCitation {
  citekey: string;
  title: string;
  authors: string[];
  year: number;
  journal?: string;
  doi: string;
  expected_verdict: string;
  /** Why the entry earns its verdict. */
  why: string;
}

/** The known-bad citation corpus. */
export const KNOWN_BAD_CITATIONS: readonly KnownBadCitation[] = JSON.parse(
  readFileSync(new URL('../fixtures/known-bad-citations.json', import.meta.url), 'utf8'),
) as KnownBadCitation[];

/** A BibTeX `@article` from a corpus entry's fields. */
export function bibEntry(e: { citekey: string; title: string; authors: string[]; year: number; journal?: string; doi?: string }): string {
  return [
    `@article{${e.citekey},`,
    `  title = {${e.title}},`,
    `  author = {${e.authors.join(' and ')}},`,
    ...(e.journal ? [`  journal = {${e.journal}},`] : []),
    `  year = {${e.year}},`,
    ...(e.doi ? [`  doi = {${e.doi}}`] : []),
    '}',
    '',
  ].join('\n');
}

/** The known-good corpus's entries for `keys` (tests/fixtures/pass1-known-good.bib), as they are written there. */
export function corpusEntries(keys: readonly string[]): string {
  const corpus = readFileSync(new URL('../fixtures/pass1-known-good.bib', import.meta.url), 'utf8');
  return keys.map((k) => {
    const at = corpus.indexOf(`{${k},`);
    assert.ok(at > 0, k);
    const start = corpus.lastIndexOf('@', at);
    return corpus.slice(start, corpus.indexOf('\n}\n', at) + 3);
  }).join('\n');
}

/** `smith2024attention`, as a bibliography writes it: a work that does not exist, under a DOI no registry holds. */
export const FABRICATED_BIB =
  '@article{smith2024attention,\n  title = {Attention Mechanisms in Modern Transformer Architectures},\n  author = {Smith, A. B.},\n' +
  '  year = {2024},\n  doi = {10.99999/fake.001}\n}\n';

/**
 * S. Leuchtner, C. M. Nicolás and A. Suk, "A Note on Visible Islands" (2022),
 * as a bibliography writes it, under `key`. Its Crossref and OpenAlex records
 * and its open-access PDF (arXiv:2109.00022v3) are recorded, so Pass 3 checks
 * quotations of it against real text.
 */
export const VISIBLE_ISLANDS_BIB = (key: string): string =>
  `@article{${key},\n  title = {A Note on Visible Islands},\n  author = {Leuchtner, Sophie and Nicol{\\'a}s, Carlos M. and Suk, Andrew},\n` +
  '  journal = {Studia Scientiarum Mathematicarum Hungarica},\n  year = {2022},\n  doi = {10.1556/012.2022.01524}\n}\n';

/**
 * A quotation that reads as a finding of "A Note on Visible Islands" and is not
 * in it: Pass 3 gives it NOT_FOUND against that paper's text.
 */
export const FABRICATED_QUOTE = 'Visible islands of every size exist in every sufficiently large point set with no four collinear members';

/**
 * A JaLC article (`jslis`, DOI 10.20651/jslis.62.1_1) as a bibliography writes
 * it. Its text has no open-access copy, so a quotation cited to it has no
 * source to be read against: PDF_UNAVAILABLE.
 */
export const JSLIS_BIB =
  '@article{jslis,\n  title = {起業者の情報行動からみた公共図書館のビジネス支援サービス},\n  author = {滑川, 貴之},\n' +
  '  journal = {日本図書館情報学会誌},\n  year = {2016},\n  doi = {10.20651/jslis.62.1_1}\n}\n';

/**
 * The same work's title and authors as CSL-JSON, as citation-js reads them
 * from VISIBLE_ISLANDS_BIB: Pass 3 reads a PDF only as the work whose title
 * and byline head it.
 */
export const VISIBLE_ISLANDS_CSL = {
  title: 'A Note on Visible Islands',
  author: [{ family: 'Leuchtner', given: 'Sophie' }, { family: 'Nicolás', given: 'Carlos M.' }, { family: 'Suk', given: 'Andrew' }],
};
