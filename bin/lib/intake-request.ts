// bin/lib/intake-request.ts — what intake reads and keeps of the assignment, and the clarifier's prompt.
//
// One copy for every way a paper is started: `pensmith new` in a terminal and
// the action stream inside Claude Code. The assignment comes from a file, the
// standard input, the kept PROJECT.md or the user's own words; it is kept
// word for word in .paper/PROJECT.md before any model sees it, redacted first
// when PII redaction is on (the raw text then goes only to
// .paper/INTAKE.raw.local, which .paper/.gitignore keeps out of git). The
// clarifier's prompt is made from the stored assignment alone, so what leaves
// for a model is always the redacted text.

import { lstatSync, realpathSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, readdirGuardedSync, readFileGuardedSync, readFileOrNullSync } from './atomic-write.js';
import { ensurePaperGitignore } from './paper-gitignore.js';
import { loadPrompt, interpolate } from './prompt-loader.js';
import { diffPii, redactPii } from './pii.js';
import { extractPdfText } from './pdf-text.js';
import { readProjectConfig } from './project-config.js';
import { readAssignment, renderProjectMd, splitThesis } from './intake-record.js';
import { readKeptSettings, type Answers } from './intake-pending.js';
import { isWithin, paperDir, paperProjectFile, realPath } from './paths.js';

// Every model-bound interpolate goes through this seam, so a test can see the
// exact text that leaves for the model (tests/intake-pii-egress.test.ts). An
// ES module's exports cannot be replaced from outside, so the seam is here.
let _interpolate: (template: string, vars: Record<string, string>) => string = interpolate;

/** Test-only seam: override the model-bound interpolate to capture egress. */
export function __setInterpolateForTest(
  fn: (template: string, vars: Record<string, string>) => string,
): () => void {
  const prev = _interpolate;
  _interpolate = fn;
  return () => {
    _interpolate = prev;
  };
}

/** A refusal of one of the run's inputs, which the caller turns into exit 2. */
export class IntakeInputError extends Error {}

const ASSIGNMENT_FILE = /^assignment\.(txt|md|markdown|pdf)$/i;

/**
 * Refuse `file` (the assignment.* found in `cwd`) unless it can be read as
 * the project's own file. A folder someone shared can link assignment.md to
 * ~/.aws/credentials, and what intake reads goes to .paper/ and, inside
 * Claude Code, to the model. A pipe nobody writes to would never finish being
 * read. `--from` names a file on purpose and is not checked here. Reads
 * nothing: it only asks what the file is. A link whose real path cannot be
 * resolved (`resolve` throws) is refused as unreadable, not taken for one
 * that stays inside. The default resolver hands `file` to the OS as it is
 * (not realPathStrict, which collapses `..` as text first): a `..` after a
 * link then goes where lstat and stat went, so the real path checked is the
 * file's own.
 */
export function assertAssignmentFileIsMeant(cwd: string, file: string, resolve: (p: string) => string = realpathSync.native): void {
  const name = path.basename(file);
  let st: Stats;
  let real: string | null = null;
  try {
    st = lstatSync(file);
    if (st.isSymbolicLink()) {
      real = resolve(file);
      st = statSync(file);
    }
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new IntakeInputError(`${name} cannot be read${code ? ` (${code})` : ''}, so it was not used. Pass the file you mean with --from.`);
  }
  if (real !== null && !isWithin(realPath(cwd), real)) {
    throw new IntakeInputError(
      `${name} is a symbolic link that leads out of the project folder, so pensmith did not read it (a link could point at any of your files). ` +
        'Pass the file you mean with --from, or replace the link with the real file.',
    );
  }
  if (!st.isFile()) {
    throw new IntakeInputError(
      `${name} is not a regular file (it is a ${st.isDirectory() ? 'folder' : 'pipe, socket or device'}), so pensmith did not read it. ` +
        'Put the assignment in a .txt, .md or .pdf file, or pass the file you mean with --from.',
    );
  }
}

/** Whether `file` is read as a PDF. */
export function isPdfFile(file: string): boolean {
  return file.toLowerCase().endsWith('.pdf');
}

/** An assignment.* file in `cwd`, text before PDF, or null. Throws IntakeInputError for one that cannot be used. */
export function findAssignmentFile(cwd: string): string | null {
  let names: string[];
  try {
    names = readdirGuardedSync(cwd).filter((n) => ASSIGNMENT_FILE.test(n));
  } catch {
    return null;
  }
  names.sort((a, b) => Number(isPdfFile(a)) - Number(isPdfFile(b)) || a.localeCompare(b));
  if (!names[0]) return null;
  // The file that would be read, not the next one: skipping a planted link
  // would quietly use another file than the one that sorts first.
  const file = path.join(cwd, names[0]);
  assertAssignmentFileIsMeant(cwd, file);
  return file;
}

/** The first bytes of a file that is not text, and what to call it. */
const BINARY_HEADS: ReadonlyArray<readonly [Buffer, string]> = [
  [Buffer.from([0x50, 0x4b, 0x03, 0x04]), 'a zip archive, which is what a Word, OpenDocument or Pages file is'],
  [Buffer.from([0xd0, 0xcf, 0x11, 0xe0]), 'an old Word file'],
  [Buffer.from('{\\rtf'), 'a Rich Text file'],
];

/**
 * An assignment that is not a PDF, as text. A Word file's zip bytes, a Rich
 * Text file, a file with NUL bytes (binary, or text in a two-byte encoding) and bytes that are not
 * UTF-8 were kept as the assignment, and the questions asked as if it had one.
 * Throws IntakeInputError.
 */
function assignmentText(bytes: Buffer): string {
  const kind =
    BINARY_HEADS.find(([head]) => bytes.subarray(0, head.length).equals(head))?.[1] ??
    (bytes.includes(0) ? 'binary, or text in a two-byte encoding (it has NUL bytes)' : null);
  const problem = (why: string): IntakeInputError =>
    new IntakeInputError(`it is not a text file (${why}). Save the assignment as a .txt, .md or .pdf file (text in UTF-8) and pass that with --from.`);
  if (kind !== null) throw problem(`it is ${kind}`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw problem('it holds bytes that are not UTF-8');
  }
}

/** The text of the assignment file `file` (`-`: the standard input), a PDF's by its text layer. */
export async function readAssignmentFile(file: string): Promise<string> {
  const bytes = readFileGuardedSync(file === '-' ? 0 : file);
  // A scanned assignment is reported by intake itself, as an assignment.
  return isPdfFile(file) ? extractPdfText(bytes, { warnImageOnly: false }) : assignmentText(bytes);
}

/** Where the raw assignment is kept when PII redaction is on (.paper/.gitignore keeps it out of git). */
export function rawAssignmentFile(cwd: string): string {
  return path.join(paperDir(cwd), 'INTAKE.raw.local');
}

/**
 * Resolve the paper's display name + class: [project] title and class in
 * .paper/config.toml, else the folder's name and 'Unfiled'. Never throws,
 * except to refuse a config.toml linked out of .paper/ (PaperLinkError).
 */
export function resolvePaperMeta(cwd: string): { name: string; class: string } {
  const name = path.basename(cwd) || 'Untitled paper';
  const project = readProjectConfig(cwd);
  const c = project['class'];
  const klass = typeof c === 'string' && c.trim() ? c.trim() : 'Unfiled';
  const t = project['title'];
  return { name: typeof t === 'string' && t.trim() ? t.trim() : name, class: klass };
}

/** PII redaction is opt-in: the --pii-redact argument, else [project] pii_redaction. */
export function resolvePiiRedact(cwd: string, argValue: boolean | undefined): boolean {
  if (typeof argValue === 'boolean') return argValue;
  return readProjectConfig(cwd)['pii_redaction'] === true;
}

/** With PII redaction on, the free-text answers as they may be stored. */
export function storableAnswers(answers: Answers, piiRedact: boolean): Answers {
  if (!piiRedact) return answers;
  const out: Answers = { ...answers };
  for (const id of ['topic', 'audience'] as const) if (out[id] !== undefined) out[id] = redactPii(String(out[id]));
  return out;
}

/**
 * The assignment as it may be stored: with PII redaction on, `raw` redacted
 * (each redaction listed through `report`, when it is given), its raw text
 * written only to INTAKE.raw.local; else `raw`.
 */
export async function keepAssignment(cwd: string, raw: string, piiRedact: boolean, report?: (line: string) => void): Promise<string> {
  if (!piiRedact) return raw;
  const redacted = redactPii(raw);
  if (report !== undefined) {
    // Kinds and counts only: the values are what the user asked to keep from the model.
    const diffs = diffPii(raw, redacted);
    const counts = new Map<string, number>();
    for (const d of diffs) counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);
    if (diffs.length > 0) {
      report(
        `pensmith new: redacted ${diffs.length} item(s) of personal information from the assignment ` +
          `(${[...counts].map(([kind, n]) => `${n} ${kind}`).join(', ')}); the original is only in .paper/INTAKE.raw.local, which is kept out of git.\n`,
      );
    }
  }
  await atomicWriteFile(rawAssignmentFile(cwd), raw + '\n');
  return redacted;
}

/**
 * The kept assignment's raw text, for redacting it again with what this run
 * adds: INTAKE.raw.local when its redaction is what PROJECT.md holds, else
 * PROJECT.md's own text.
 */
function keptRawAssignment(cwd: string, stored: string): string {
  // None kept: PROJECT.md's text is the one there is.
  const raw = readFileOrNullSync(rawAssignmentFile(cwd), 'utf8')?.trim();
  return raw && redactPii(raw).trim() === stored ? raw : stored;
}

/** The assignment kept in PROJECT.md: as stored, its raw text, and that text split from its thesis. */
export interface KeptAssignment {
  stored: string;
  raw: string;
  parts: ReturnType<typeof splitThesis>;
}

/** The kept assignment as it is now, or null when none is kept. */
export function readKeptAssignment(cwd: string, piiRedact: boolean): KeptAssignment | null {
  const stored = readAssignment(cwd);
  if (stored === null) return null;
  const raw = piiRedact ? keptRawAssignment(cwd, stored) : stored;
  return { stored, raw, parts: splitThesis(raw) };
}

/** The assignment `raw` as it is stored: redacted when PII redaction is on, and trimmed as PROJECT.md holds it. */
export function storedForm(raw: string, piiRedact: boolean): string {
  return (piiRedact ? redactPii(raw) : raw).trim();
}

/**
 * Keep an assignment that starts a paper, as the action stream does: the
 * folder's .paper/.gitignore first (the raw-PII file and the source texts stay
 * out of git), then PROJECT.md, with the options an earlier run kept. Prints
 * nothing. Returns the assignment as stored.
 */
export async function keepStartingAssignment(root: string, raw: string, title: string): Promise<string> {
  await ensurePaperGitignore(root);
  const piiRedact = resolvePiiRedact(root, readKeptSettings(root).pii_redaction);
  const stored = (await keepAssignment(root, raw.trim(), piiRedact)).trim();
  await atomicWriteFile(paperProjectFile(root), renderProjectMd(title, stored));
  return stored;
}

/**
 * The clarifier's request for `assignment` (as stored, without the thesis
 * mark): its system prompt with the assignment in it, and the assignment as
 * the user turn. The assignment is the redacted one when PII redaction is on.
 * Made the same way for a terminal's call and for the action's brief.
 */
export function clarifierRequest(assignment: string): { system: string; user: string } {
  const prompt = loadPrompt('intake-clarifier');
  return { system: _interpolate(prompt, { assignment }), user: assignment };
}
