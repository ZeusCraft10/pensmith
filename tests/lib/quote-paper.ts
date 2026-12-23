// tests/lib/quote-paper.ts — a paper whose one quotation no source text could
// check, and a Claude Code session whose hooks keep a record.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pensmithDataDir } from '../../bin/lib/paths.js';
import { NO_PANDOC_WARNING } from '../../bin/lib/verify/pandoc-reading.js';
import { VerificationRecordSchema } from '../../bin/lib/verify/verification-record.js';
import { compiledPaper, hasTool, runCli } from './export-fixture.js';

// A quotation from a work with no open-access text: nothing can check it, so
// the section is "unverifiable" and the export is not blocked.
const QUOTE = 'The authors concluded that "barrages are entirely unrelated to estuaries and play no role in any known tidal system" [@alpha2019, p. 3].\n';
export const QUOTE_BIB = '@article{alpha2019, author = {Alpha, Al}, title = {Barrage Effects}, journal = {K}, year = {2019}, doi = {10.1000/alpha}}\n';

/** The warning that names the quotation, as compile and done word it. */
export const UNCHECKED_QUOTE_WARNING = /section 1 \(intro\) has 1 quotation that could not be checked against the source text/;

/**
 * The warnings every export question of a paper carries on this machine that
 * the paper did not earn: without Pandoc the verifier could not compare its
 * reading of the text with Pandoc's, and says so. A test that pins what a
 * question warns of adds these to what the paper itself earns, so that it holds
 * with and without Pandoc.
 */
export function pandocNotices(): string[] {
  return hasTool('pandoc') ? [] : [NO_PANDOC_WARNING];
}

/** Words of the author's own, so that the plagiarism check has a phrase to search. */
export const OWN_WORDS =
  'Tidal barrages hold back the incoming water at high tide and release it through turbines as the level falls again, which changes how sediment settles across the whole basin behind the wall.\n\n';

/** A paper whose one section holds the quotation (after `prose`, when there is some), verified and compiled by the real commands. */
export async function quotePaper(prose = ''): Promise<string> {
  const root = await compiledPaper({
    title: 'Quote',
    bib: QUOTE_BIB,
    sections: [{ slug: 'intro', title: 'Introduction', draft: `${prose}${QUOTE}`, sources: ['alpha2019'] }],
  });
  const verified = runCli(['verify', '1'], root);
  assert.equal(verified.status, 0, `${verified.stdout}\n${verified.stderr}`);
  const record = VerificationRecordSchema.parse(
    JSON.parse(readFileSync(join(root, '.paper', 'sections', '01-intro', 'VERIFICATION.json'), 'utf8')),
  );
  assert.equal(record.status, 'unverifiable');
  assert.deepEqual(record.quotes.map((q) => q.verdict), ['PDF_UNAVAILABLE']);
  // The reason is a recorded answer's, not a cassette miss that would pass for it.
  assert.match(record.quotes[0]!.reason, /No OA PDF available/);
  const compiled = runCli(['compile'], root);
  assert.equal(compiled.status, 0, `${compiled.stdout}\n${compiled.stderr}`);
  return root;
}

/**
 * The environment of a Claude Code session whose hooks keep their record: a
 * question about the export is then handed to the user's own dialog, as
 * `pensmith done` prints it and as the action stream hands it out.
 */
export function sessionWithHooks(): Record<string, string> {
  const data = mkdtempSync(join(tmpdir(), 'pensmith-data-'));
  const session = 'a1b2c3d4-0000-4000-8000-123456789abc';
  const env = { CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: session, HOME: data, USERPROFILE: data, XDG_DATA_HOME: data, LOCALAPPDATA: data };
  const sessions = join(pensmithDataDir(process.platform, { HOME: data, XDG_DATA_HOME: data, LOCALAPPDATA: data }), 'sessions');
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, `${session}.json`), '{"hooks":true}\n');
  return env;
}
