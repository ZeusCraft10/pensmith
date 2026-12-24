// tests/lib/verify-cli.ts — one section verified by the real `pensmith verify`,
// on the recorded registry answers, and what it recorded.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cliAsync } from './cli-env.js';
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

/** verifySection, without blocking this process: a test that verifies many drafts runs a few at a time (mapPool). */
export async function verifySectionAsync(draft: string, bib: string, env: Record<string, string> = {}): Promise<VerifiedSection> {
  const { root, section } = writtenSection(draft, bib);
  const r = await cliAsync(root, ['verify', '1'], {
    ANTHROPIC_API_KEY: undefined, OPENAI_API_KEY: undefined, GPTZERO_API_KEY: undefined, PENSMITH_OFFLINE: undefined,
    PENSMITH_NO_LLM: '1', PENSMITH_TEST_CASSETTES: '1', ...env,
  });
  const record = JSON.parse(readFileSync(join(section, 'VERIFICATION.json'), 'utf8')) as VerificationRecord;
  return { root, status: r.status, out: r.stdout + r.stderr, record };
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

/** The record's row for `key`'s citation. */
export function citationRow(record: VerificationRecord, key: string): VerificationRecord['citations'][number] {
  const row = record.citations.find((c) => c.citekey === key);
  assert.ok(row, key);
  return row;
}

/** The text of the section's VERIFICATION.md, as `pensmith verify` wrote it. */
export function verificationMd(v: VerifiedSection): string {
  return readFileSync(join(v.root, '.paper', 'sections', '01-intro', 'VERIFICATION.md'), 'utf8');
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

/** Wakefield et al. (1998), the retracted Lancet paper, as a bibliography writes it. Its registry records are among the cassettes (tests/retraction.test.ts), so verify finds it RETRACTED. */
export const WAKEFIELD_BIB =
  '@article{wakefield1998,\n  title = {Ileal-lymphoid-nodular hyperplasia, non-specific colitis, and pervasive developmental disorder in children},\n' +
  '  author = {Wakefield, A. J. and Murch, S. H. and Anthony, A. and Linnell, J. and Casson, D. M. and Malik, M. and ' +
  'Berelowitz, M. and Dhillon, A. P. and Thomson, M. A. and Harvey, P. and Valentine, A. and Davies, S. E. and Walker-Smith, J. A.},\n' +
  '  journal = {The Lancet},\n  volume = {351},\n  pages = {637--641},\n  year = {1998},\n  doi = {10.1016/S0140-6736(97)11096-0}\n}\n';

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
 * M. Wrochna, "A note on hardness of promise hypergraph colouring" (2022), as
 * CITATIONS.bib writes a work kept under its arXiv record. Its arXiv record
 * and PDF (arXiv:2205.14719) are recorded, so Pass 3 checks quotations of it
 * against real text.
 */
export const WROCHNA_NOTE_BIB =
  '@misc{wrochna2022,\n  title = {A note on hardness of promise hypergraph colouring},\n  author = {Wrochna, Marcin},\n' +
  '  year = {2022},\n  eprint = {2205.14719},\n  archiveprefix = {arXiv}\n}\n';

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
 * Each pair of quotation marks, typed as character references: named,
 * decimal and hexadecimal, double and single, guillemets set off with
 * spaces, and German low-high marks.
 */
export const REFERENCE_MARK_FORMS: ReadonlyArray<readonly [string, string]> = [
  ['&ldquo;', '&rdquo;'],
  ['&#8220;', '&#8221;'],
  ['&#x201C;', '&#x201D;'],
  ['&quot;', '&quot;'],
  ['&laquo; ', ' &raquo;'],
  ['&bdquo;', '&ldquo;'],
  ['&lsquo;', '&rsquo;'],
];

/**
 * `draft` as the body of a section ("# Introduction") whose citations are of
 * `key` (VISIBLE_ISLANDS_BIB), verified by the real `pensmith verify` with `env`.
 */
function verifyIslandsDraft(draft: string, key: string, env: Record<string, string> = {}): VerifiedSection {
  return verifySection(`# Introduction\n\n${draft}\n`, VISIBLE_ISLANDS_BIB(key), env);
}

/**
 * A section quoting, in each pair of REFERENCE_MARK_FORMS, a sentence of page
 * 1 of the work of VISIBLE_ISLANDS_BIB (cited as `key`) that holds the work's
 * own reference marker, verified by the real `pensmith verify`. It asserts
 * that the marker is the quotation's, no citation typed as text, and that
 * every quotation and the section verify.
 */
export function verifyMarkerInReferenceMarks(key: string): VerifiedSection {
  const said = 'However, a famous construction due to Horton [2] shows that this is false';
  const draft = REFERENCE_MARK_FORMS.map(([open, close]) => `The authors write ${open}${said}${close} [@${key}].`).join('\n\n');
  const v = verifyIslandsDraft(draft, key);
  assert.deepEqual(v.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${key}:OK`], v.out);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), REFERENCE_MARK_FORMS.map(() => 'OK'), JSON.stringify(v.record.quotes, null, 1));
  assert.equal(v.status, 0, v.out);
  assert.equal(v.record.status, 'verified');
  return v;
}

// A sentence of page 1 of the work of VISIBLE_ISLANDS_BIB, word for word.
export const FAITHFUL_SENTENCE = 'In this paper, we study a relaxed version of this question by replacing holes with visible islands';
// Not in that work.
export const INVENTED_SENTENCE = 'visible islands of every size exist in every large point set we tried';

/**
 * `paragraphs` as one section of the work of VISIBLE_ISLANDS_BIB (cited as
 * `key`), verified in one run by the real `pensmith verify` with `env`: no
 * quotation runs past its paragraph, so each is read as if it stood alone,
 * and a run is a process of its own. The quotations' verdicts, in order, must
 * be `verdicts`, and the section passes only if each is OK. `label` names the
 * cases in a failure.
 */
function verifyParagraphs(
  key: string,
  env: Record<string, string>,
  label: string,
  paragraphs: readonly string[],
  verdicts: readonly string[],
): VerifiedSection {
  const v = verifyIslandsDraft(paragraphs.join('\n\n'), key, env);
  assert.deepEqual(v.record.quotes.map((q) => q.verdict), verdicts, `${label}: ${JSON.stringify(v.record.quotes)} ${v.out}`);
  const passes = verdicts.every((verdict) => verdict === 'OK');
  assert.equal(v.status, passes ? 0 : 2, `${label}: ${v.out}`);
  assert.equal(v.record.status, passes ? 'verified' : 'failed', label);
  return v;
}

/**
 * A section cited as `key` (VISIBLE_ISLANDS_BIB) whose quotations open with a
 * `‘` typed as a reference before a clipped word (`&lsquo;Tis`, `&lsquo;em`,
 * `&lsquo;n`), verified by the real `pensmith verify` with `env` (a PATH
 * without Pandoc, or none). The grammar is the only reader there is without
 * Pandoc, so it must read from the mark to its closer: invented words after
 * the mark are NOT_FOUND, and so are real ones that follow a lead-in the work
 * does not hold. A quotation of the work that begins with the clipped word
 * verifies, and one that goes on past what the work says does not.
 */
export function verifyClippedWordMarks(key: string, env: Record<string, string> = {}): void {
  const cited = `[@${key}, p. 2]`;
  const check = (label: string, paragraphs: readonly string[], verdicts: readonly string[]): VerifiedSection =>
    verifyParagraphs(key, env, label, paragraphs, verdicts);
  // After a full stop, before emphasis and after emphasis.
  check('invented words after a clipped word', [
    `&lsquo;Tis said in the U.S.'${INVENTED_SENTENCE}' ${cited}.`,
    `He wrote &lsquo;em *first step*'${INVENTED_SENTENCE}' work ${cited}.`,
    `We met &lsquo;em at the fair, and *Nature*'${INVENTED_SENTENCE}' work ${cited}.`,
  ], ['NOT_FOUND', 'NOT_FOUND', 'NOT_FOUND']);
  // Page 1 of the work, from the word that is clipped when it follows a mark.
  const said = 'n(k, ℓ) exists by the result of Abel';
  const opens = ['&lsquo;', '&#8216;', '&#x2018;'];
  check('a quotation of the work', opens.map((open) => `The authors write ${open}${said}' ${cited}.`), opens.map(() => 'OK'));
  check('a quotation that goes on past the work', opens.map((open) => `The authors write ${open}${said} and nobody else' ${cited}.`), opens.map(() => 'NOT_FOUND'));
  // The quotation holds a citation whose suffix quotes words of its own: the
  // quotation's checked text leaves them out, so they are read, and checked,
  // as a quotation of that citation.
  const inside = (words: string): string[] => opens.map((open) => `The authors write ${open}n(k, ℓ) exists [@${key}, p. 2, "${words}"] by the result of Abel' here.`);
  check('made-up words in a suffix', inside(INVENTED_SENTENCE), opens.flatMap(() => ['OK', 'NOT_FOUND']));
  check('words of the work in a suffix', inside(FAITHFUL_SENTENCE), opens.flatMap(() => ['OK', 'OK']));
}

/**
 * Each way a quotation can stand in the suffix of a citation that stands in
 * a quotation: the outer quotation's marks, its words before and after the
 * citation, and the inner marks. Pandoc prints a straight `"` typed in a
 * double quotation it reads as a `”`, an opening one too, and reads a
 * quotation in the suffix of its own otherwise.
 */
export const QUOTATION_IN_QUOTATION: ReadonlyArray<readonly [where: string, open: string, lead: string, tail: string, close: string, innerOpen: string, innerClose: string]> = [
  ['curly marks around straight ones', '“', 'n(k, ℓ) exists', 'by the result of Abel', '”', '"', '"'],
  ['straight marks around straight ones', '"', 'n(k, ℓ) exists', 'by the result of Abel', '"', '"', '"'],
  ['straight marks around single ones', '"', 'n(k, ℓ) exists', 'by the result of Abel', '"', "'", "'"],
  ['curly marks around guillemets', '“', 'n(k, ℓ) exists', 'by the result of Abel', '”', '«', '»'],
  ['single curly marks around straight ones', '‘', 'result of Abel', 'et al.', '’', '"', '"'],
];

/** The paragraph of `row` of QUOTATION_IN_QUOTATION that cites `key` and quotes `words` in its suffix. */
export function quotationInQuotationDraft(
  [, open, lead, tail, close, innerOpen, innerClose]: (typeof QUOTATION_IN_QUOTATION)[number],
  key: string,
  words: string,
): string {
  return `The authors write ${open}${lead} [@${key}, p. 2, ${innerOpen}${words}${innerClose}] ${tail}${close} here.`;
}

/**
 * A quotation in the suffix of a citation inside a quotation, in each of
 * QUOTATION_IN_QUOTATION, verified by the real `pensmith verify` with `env`
 * (a PATH without Pandoc, or none) on the work of VISIBLE_ISLANDS_BIB (cited
 * as `key`). The outer quotation's checked text leaves out the citation's
 * own words, so the suffix's words must be read, and checked, as a quotation
 * of that citation: made-up ones are NOT_FOUND, and a sentence of the work
 * verifies with no quotation Pandoc prints left unread.
 */
export function verifyQuotationInCitationInQuotation(key: string, env: Record<string, string> = {}): void {
  const drafts = (words: string): string[] => QUOTATION_IN_QUOTATION.map((row) => quotationInQuotationDraft(row, key, words));
  const made = verifyParagraphs(key, env, 'made-up words in a suffix', drafts(INVENTED_SENTENCE), QUOTATION_IN_QUOTATION.flatMap(() => ['OK', 'NOT_FOUND']));
  QUOTATION_IN_QUOTATION.forEach(([where], k) => {
    const suffix = made.record.quotes[2 * k + 1]!.quote;
    assert.ok(INVENTED_SENTENCE.startsWith(suffix), `${where}: the suffix is the second quotation: ${suffix}`);
  });
  const real = verifyParagraphs(key, env, 'words of the work in a suffix', drafts(FAITHFUL_SENTENCE), QUOTATION_IN_QUOTATION.flatMap(() => ['OK', 'OK']));
  assert.deepEqual(real.record.citations.map((c) => `${c.citekey}:${c.verdict}`), [`${key}:OK`], real.out);
}

/**
 * The same work's title and authors as CSL-JSON, as citation-js reads them
 * from VISIBLE_ISLANDS_BIB: Pass 3 reads a PDF only as the work whose title
 * and byline head it.
 */
export const VISIBLE_ISLANDS_CSL = {
  title: 'A Note on Visible Islands',
  author: [{ family: 'Leuchtner', given: 'Sophie' }, { family: 'Nicolás', given: 'Carlos M.' }, { family: 'Suk', given: 'Andrew' }],
};
