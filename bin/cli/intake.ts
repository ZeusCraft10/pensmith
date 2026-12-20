// bin/cli/intake.ts — `pensmith new`: start a paper.
//
// Intake keeps the assignment and the user's answers (bin/lib/intake-record.ts):
//   1. The assignment comes from --from <file> (`-` for stdin), else an
//      assignment.txt / .md / .pdf in the folder, else the one kept from an
//      earlier run, else it is asked for. A thesis (--thesis, from `sketch`,
//      or the one kept) is added to it once, as its last paragraph, marked as
//      the one intake added, and stands alone when there is no assignment;
//      `--thesis ''` clears it. It is kept word for word in .paper/PROJECT.md
//      before any model sees it. The file found in the folder must be the
//      project's own regular file (a link that leaves the folder, a folder
//      and a pipe are refused; --from names a file on purpose), and one that
//      is not a PDF must be UTF-8 text, not a Word, Rich Text or other binary
//      file.
//   2. The intake clarifier suggests answers to six questions (topic,
//      discipline, length, citation style, audience, counterargument) as
//      structured JSON. It is asked only when an answer is still missing.
//   3. The answers come from --answers <file|json> and --citation-style, and on
//      a terminal from the user. Without a terminal, intake stops with exit 3
//      and prints the questions as one JSON line; nothing is guessed. The
//      answers and options given so far are kept in .paper/INTAKE.pending.json
//      for the answering run, which sends only what is still open.
//   4. The checked answers are written to .paper/INTAKE.json (and readable in
//      INTAKE.md); the citation style goes to [project] citation_style in
//      .paper/config.toml, edited in place, together with --goal and
//      --pii-redact when this intake was given them. A run that only keeps the
//      paper's answers leaves a style set by hand there alone.
// With PII redaction on, the assignment and the free-text answers are redacted
// before they are stored in .paper/ or sent to a model; the raw text goes only
// to .paper/INTAKE.raw.local, which .paper/.gitignore keeps out of git. What
// was redacted is reported by kind and count, never by value: in Claude Code
// the verb's output goes to the model.
//
// A paper whose intake is complete (INTAKE.json) is never replaced in
// passing: a run that would change its assignment or an answer (the citation
// style among them) refuses with exit 2. `--force` starts over: the kept
// assignment and answers move to .paper/intake-replaced/<time>/ first. A run
// that only adds, changes or clears the thesis, or changes nothing, goes
// ahead, with the stored answers as the paper's answers.

import { defineCommand } from 'citty';
import { existsSync, lstatSync, realpathSync, statSync, type Stats } from 'node:fs';
import path from 'node:path';
import { loadPrompt, interpolate } from '../lib/prompt-loader.js';
import { ask, canAskInTerminal, PromptAbortedError, PromptTimeoutError, type AskOptions } from '../lib/prompts.js';
import { atomicWriteFile, PaperLinkError, readdirGuardedSync, readFileGuardedSync, readFileOrNullSync, removePath } from '../lib/atomic-write.js';
import { redactPii, diffPii } from '../lib/pii.js';
import { complete, modelUnavailable, refuseNoModel } from '../lib/anthropic.js';
import { insideClaudeCode, refuseInsideClaudeCode } from '../lib/host.js';
import { SUPPORTED_STYLES } from '../lib/citations.js';
import { configuredStyle } from '../lib/citation-style.js';
import { EXIT_NEEDS_ANSWER, EXIT_REFUSED } from '../lib/exit-codes.js';
import { currentFolderRoot, isFolder, isWithin, paperConfigFile, paperDir, paperIntakeFile, paperIntakePendingFile, paperProjectFile, paperStateFile, projectRoot, realPath } from '../lib/paths.js';
import { ensurePaperGitignore } from '../lib/paper-gitignore.js';
import { readProjectConfig } from '../lib/project-config.js';
import { setConfigValues } from '../lib/config-edit.js';
import { initState, loadState, StateAlreadyExistsError } from '../lib/state.js';
import { registerPaperInGlobalLibrary } from '../lib/global-library.js';
import { extractPdfText } from '../lib/pdf-text.js';
import { checkModelJson, modelJsonSchema } from '../lib/schemas/model-json.js';
import { sha256 } from '../lib/verify/verification-record.js';
import {
  buildQuestions,
  checkAnswer,
  ClarifierSchema,
  intakeFromAnswers,
  normalizeThesis,
  presetCounterargument,
  QUESTION_IDS,
  readAssignment,
  readIntake,
  renderIntakeMd,
  renderProjectMd,
  splitThesis,
  withoutThesisMark,
  withThesis,
  type ClarifierAnswer,
  type Question,
  type QuestionId,
} from '../lib/intake-record.js';
import {
  buildStyleProfile,
  checkAndRegisterFingerprint,
  writeStyleProfile,
} from '../lib/style-match.js';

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

/** Ask one question; null when the user cancels. */
type Asker = (q: Question, invalid?: string) => Promise<string | null>;
let _ask: Asker | null = null;

/** Test-only seam: answer the questions as a terminal user would. */
export function __setAskForTest(fn: Asker | null): () => void {
  const prev = _ask;
  _ask = fn;
  return () => {
    _ask = prev;
  };
}

/** Ask one question in the terminal; null when the user cancels or does not answer in time. `opts` is for tests. */
export async function askInTerminal(q: Question, invalid?: string, opts: AskOptions = {}): Promise<string | null> {
  try {
    const a = await ask(
      {
        id: q.id,
        kind: 'text',
        label: invalid ? `${q.question} (${invalid})` : q.question,
        ...(q.suggested ? { default: q.suggested } : {}),
      },
      opts,
    );
    return typeof a.value === 'string' ? a.value : null;
  } catch (e) {
    // A cancelled or unanswered prompt ends intake as a refusal, with the state left as it was.
    if (e instanceof PromptAbortedError || e instanceof PromptTimeoutError) return null;
    throw e;
  }
}

/**
 * Resolve the paper's display name + class: [project] title and class in
 * .paper/config.toml, else the folder's name and 'Unfiled'. Never throws,
 * except to refuse a config.toml linked out of .paper/ (PaperLinkError).
 */
function resolvePaperMeta(cwd: string): { name: string; class: string } {
  const name = path.basename(cwd) || 'Untitled paper';
  const project = readProjectConfig(cwd);
  const c = project['class'];
  const klass = typeof c === 'string' && c.trim() ? c.trim() : 'Unfiled';
  const t = project['title'];
  return { name: typeof t === 'string' && t.trim() ? t.trim() : name, class: klass };
}

const GOALS = ['draft', 'learning', 'both'] as const;

/** The options a run that stops for answers keeps for the answering run (RunSettings, and the thesis in PROJECT.md). */
const KEPT_OPTIONS = '--goal, --pii-redact, --thesis, --style-samples';

/** PII redaction is opt-in: the --pii-redact argument, else [project] pii_redaction. */
function resolvePiiRedact(cwd: string, argValue: boolean | undefined): boolean {
  if (typeof argValue === 'boolean') return argValue;
  return readProjectConfig(cwd)['pii_redaction'] === true;
}

/** The paperId in .paper/STATE.json, or null when there is none yet. */
async function resolvePaperId(cwd: string): Promise<string | null> {
  try {
    return (await loadState(cwd)).paperId;
  } catch {
    return null;
  }
}

/**
 * Add the paper to the global list of papers (`list`, `open`). Its status
 * there is worked out from the paper's own files whenever it is shown, so
 * intake records only 'intake'. Never fails the verb.
 */
async function registerPaperNonFatal(
  cwd: string,
  paperId: string | null,
  meta: { name: string; class: string },
): Promise<void> {
  try {
    if (!paperId) {
      process.stderr.write('pensmith new: WARN — no paperId yet (STATE.json absent); not added to the list of papers.\n');
      return;
    }
    const now = new Date().toISOString();
    await registerPaperInGlobalLibrary({
      id: paperId,
      name: meta.name,
      folderPath: path.resolve(cwd),
      class: meta.class,
      status: 'intake',
      createdAt: now,
      updatedAt: now,
    });
  } catch (e) {
    process.stderr.write(`pensmith new: WARN — could not add the paper to the list of papers: ${(e as Error).message}\n`);
  }
}

/**
 * The opt-in style match: build .paper/STYLE.json from the user's writing
 * samples. Reuse of the same samples for another paper is always reported,
 * before the profile is written. Never fails the verb.
 */
async function runStyleProducerNonFatal(
  cwd: string,
  samplesDir: string,
  paperId: string | null,
  name: string,
): Promise<void> {
  try {
    const fpPaperId = paperId ?? `unregistered:${path.resolve(cwd)}`;
    const profile = await buildStyleProfile(samplesDir);
    const { priorPapers } = await checkAndRegisterFingerprint(profile.fingerprint, fpPaperId, name);
    if (priorPapers.length > 0) {
      const names = priorPapers.map((p) => p.paperName || p.paperId).join(', ');
      process.stdout.write(
        `pensmith new: NOTICE — these writing samples were already used to style a prior paper: ${names}. ` +
          `Style Match mirrors your own voice; reuse across papers is surfaced here for transparency.\n`,
      );
    }
    await writeStyleProfile(paperDir(cwd), profile);
    process.stdout.write(`pensmith new: wrote style profile to ${path.join(paperDir(cwd), 'STYLE.json')}\n`);
  } catch (e) {
    process.stderr.write(`pensmith new: WARN — style-match producer failed (non-fatal): ${(e as Error).message}\n`);
  }
}

const ASSIGNMENT_FILE = /^assignment\.(txt|md|markdown|pdf)$/i;

/** A refusal of one of the run's inputs, which the caller turns into exit 2. */
class IntakeInputError extends Error {}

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

/** An assignment.* file in `cwd`, text before PDF, or null. Throws IntakeInputError for one that cannot be used. */
function findAssignmentFile(cwd: string): string | null {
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

async function readAssignmentFile(file: string): Promise<string> {
  const bytes = readFileGuardedSync(file === '-' ? 0 : file);
  // A scanned assignment is reported by intake itself, as an assignment.
  return isPdfFile(file) ? extractPdfText(bytes, { warnImageOnly: false }) : assignmentText(bytes);
}

/** Whether `file` is read as a PDF. */
function isPdfFile(file: string): boolean {
  return file.toLowerCase().endsWith('.pdf');
}

/** Where a started-over intake's files are kept: .paper/intake-replaced/<time>/. */
function intakeReplacedDir(cwd: string): string {
  return path.join(paperDir(cwd), 'intake-replaced', new Date().toISOString().replace(/[:.]/g, '-'));
}

/** The intake files `--force` moves aside before starting over. */
function intakeFiles(cwd: string): string[] {
  return [paperProjectFile(cwd), paperIntakeFile(cwd), path.join(paperDir(cwd), 'INTAKE.md'), rawAssignmentFile(cwd), paperIntakePendingFile(cwd)];
}

/**
 * Start over: move the paper's intake files into .paper/intake-replaced/<time>/
 * (copied, then removed, so nothing is lost if a step fails). Each is copied
 * as the bytes it holds, through atomicWriteFile: a file linked to another
 * inside .paper/ keeps its content, one linked out of .paper/ is refused
 * before anything is removed, a copy works across devices, and a dry run
 * creates nothing. The caller refuses a folder in an intake file's place
 * first. Returns the folder, or null when there was nothing to move.
 */
async function moveIntakeAside(cwd: string): Promise<string | null> {
  const present = intakeFiles(cwd).filter((f) => existsSync(f));
  if (present.length === 0) return null;
  const dir = intakeReplacedDir(cwd);
  for (const f of present) await atomicWriteFile(path.join(dir, path.basename(f)), readFileGuardedSync(f));
  for (const f of present) await removePath(f);
  return dir;
}

/** The --answers argument (a JSON object, or the path of a file holding one) as id → answer. */
function parseAnswersArg(raw: unknown): Record<string, unknown> {
  if (raw === undefined || raw === null || raw === '') return {};
  let text: string;
  if (typeof raw === 'object' && !Array.isArray(raw)) text = JSON.stringify(raw); // a dispatched verb's own args
  else if (typeof raw === 'string') text = raw.trim();
  else throw new IntakeInputError('--answers takes a JSON object or the path of a JSON file');
  if (!text.startsWith('{')) {
    if (!existsSync(text)) throw new IntakeInputError(`--answers: no such file ${JSON.stringify(text)}, and it is not a JSON object`);
    try {
      text = readFileGuardedSync(text, 'utf8');
    } catch (e) {
      if (e instanceof PaperLinkError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      throw new IntakeInputError(`--answers: ${JSON.stringify(text)} cannot be read as a file${code === 'EISDIR' ? ' (it is a folder)' : code ? ` (${code})` : ''}`);
    }
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    throw new IntakeInputError(`--answers is not valid JSON (${(e as Error).message})`);
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new IntakeInputError('--answers must be a JSON object of question id to answer');
  }
  const known = new Set<string>([...QUESTION_IDS, 'assignment']);
  const unknown = Object.keys(value).filter((k) => !known.has(k));
  if (unknown.length > 0) {
    throw new IntakeInputError(`--answers has unknown question id(s): ${unknown.join(', ')}. Known: ${[...known].join(', ')}`);
  }
  return value as Record<string, unknown>;
}

type Answers = Partial<Record<QuestionId, string | number>>;

/**
 * The options of a run besides its answers. They shape what is kept (the
 * assignment, its redaction) and what intake saves when it completes, so an
 * answering run that leaves them out must not lose them.
 */
interface RunSettings {
  goal?: string;
  pii_redaction?: boolean;
  style_samples?: string;
}

/** The pending file as JSON, or null (none, or a file pensmith cannot use). */
function readPendingJson(cwd: string): Record<string, unknown> | null {
  const text = readFileOrNullSync(paperIntakePendingFile(cwd), 'utf8');
  if (text === null) return null;
  try {
    const v: unknown = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The options an earlier run of this intake kept, checked again (the file is in the user's folder). */
function readKeptSettings(cwd: string): RunSettings {
  const v = readPendingJson(cwd)?.['settings'];
  if (v === null || typeof v !== 'object') return {};
  const s = v as Record<string, unknown>;
  const out: RunSettings = {};
  if (typeof s['goal'] === 'string' && (GOALS as readonly string[]).includes(s['goal'])) out.goal = s['goal'];
  if (typeof s['pii_redaction'] === 'boolean') out.pii_redaction = s['pii_redaction'];
  if (typeof s['style_samples'] === 'string' && s['style_samples'].trim()) out.style_samples = s['style_samples'].trim();
  return out;
}

interface Pending {
  /** The questions kept for this assignment; null when none were (the run before had no assignment). */
  questions: Question[] | null;
  answers: Answers;
}

/**
 * The key the answers are kept under: the assignment without its thesis, so a
 * thesis added or changed later keeps them. null while there is no assignment
 * text besides a thesis.
 */
function answersKey(assignment: string): string | null {
  const { base } = splitThesis(assignment);
  return base ? sha256(base) : null;
}

/**
 * What an earlier run kept for `assignment` (null: no assignment yet), or null
 * (none, another assignment, or a file pensmith cannot use). The questions are
 * reused only for the same assignment and thesis. The answers count for the
 * same assignment whatever its thesis, and answers kept by a run that had no
 * assignment yet count for the one given next.
 */
function readPending(cwd: string, assignment: string | null): Pending | null {
  const v = readPendingJson(cwd);
  if (v === null) return null;
  let questions: Question[] | null = null;
  if (assignment !== null && v['assignment_sha256'] === sha256(assignment) && Array.isArray(v['questions'])) {
    const kept = v['questions'] as Question[];
    if (QUESTION_IDS.every((id) => kept.some((q) => q?.id === id))) questions = kept;
  }
  const answersCount =
    'answers_key' in v
      ? v['answers_key'] === null || (assignment !== null && v['answers_key'] === answersKey(assignment))
      : v['assignment_sha256'] === undefined || (assignment !== null && v['assignment_sha256'] === sha256(assignment));
  if (!answersCount) return null;
  const answers: Answers = {};
  const kept = v['answers'] !== null && typeof v['answers'] === 'object' ? (v['answers'] as Record<string, unknown>) : {};
  for (const id of QUESTION_IDS) {
    if (kept[id] === undefined) continue;
    // Checked again: the file is in the user's folder.
    const c = checkAnswer(id, kept[id]);
    if (c.ok) answers[id] = c.value;
  }
  return { questions, answers };
}

async function writePending(
  cwd: string,
  kept: { assignment_sha256?: string; answers_key?: string | null; questions?: Question[]; answers: Answers; settings: RunSettings },
): Promise<void> {
  await atomicWriteFile(paperIntakePendingFile(cwd), JSON.stringify(kept, null, 2) + '\n');
}

/** Where the raw assignment is kept when PII redaction is on (.paper/.gitignore keeps it out of git). */
function rawAssignmentFile(cwd: string): string {
  return path.join(paperDir(cwd), 'INTAKE.raw.local');
}

/** With PII redaction on, the free-text answers as they may be stored. */
function storableAnswers(answers: Answers, piiRedact: boolean): Answers {
  if (!piiRedact) return answers;
  const out: Answers = { ...answers };
  for (const id of ['topic', 'audience'] as const) if (out[id] !== undefined) out[id] = redactPii(String(out[id]));
  return out;
}

/**
 * The assignment as it may be stored: with PII redaction on, `raw` redacted
 * (each redaction listed when `reportDiff`), its raw text written only to
 * INTAKE.raw.local; else `raw`.
 */
async function keepAssignment(cwd: string, raw: string, piiRedact: boolean, reportDiff: boolean): Promise<string> {
  if (!piiRedact) return raw;
  const redacted = redactPii(raw);
  if (reportDiff) {
    // Kinds and counts only: the values are what the user asked to keep from the model.
    const diffs = diffPii(raw, redacted);
    const counts = new Map<string, number>();
    for (const d of diffs) counts.set(d.kind, (counts.get(d.kind) ?? 0) + 1);
    if (diffs.length > 0) {
      process.stdout.write(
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
interface KeptAssignment {
  stored: string;
  raw: string;
  parts: ReturnType<typeof splitThesis>;
}

/** The kept assignment as it is now, or null when none is kept. */
function readKeptAssignment(cwd: string, piiRedact: boolean): KeptAssignment | null {
  const stored = readAssignment(cwd);
  if (stored === null) return null;
  const raw = piiRedact ? keptRawAssignment(cwd, stored) : stored;
  return { stored, raw, parts: splitThesis(raw) };
}

/** The clarifier's answer for `assignment`, or null when no model ran. */
async function askClarifier(assignment: string): Promise<ClarifierAnswer | null> {
  const prompt = loadPrompt('intake-clarifier');
  // The assignment (redacted when PII redaction is on) is the user turn.
  const system = _interpolate(prompt, { assignment });
  const result = await complete({
    system,
    messages: [{ role: 'user', content: assignment }],
    role: 'intake',
    scope: 'task',
    scopeId: 'intake',
    jsonSchema: modelJsonSchema(ClarifierSchema),
  });
  if (result.placeholder) return null;
  const checked = checkModelJson(ClarifierSchema, result.json);
  if (!checked.ok) {
    process.stderr.write(`pensmith new: WARN — the clarifier's suggestions were not usable (${checked.problems.join('; ')}); asking without them.\n`);
    return null;
  }
  return checked.value;
}

/** What Claude does in place of the clarifier, in the words of the refusal given inside Claude Code. */
const ASKS = 'asks you the intake questions';

function refuse(message: string): { ok: false; mode: 'invalid-input' } {
  process.stderr.write(`pensmith new: ${message}\n`);
  process.exitCode = EXIT_REFUSED;
  return { ok: false, mode: 'invalid-input' };
}

const DISCLAIMER = [
  'pensmith is a structured research-and-drafting assistant for academic writing.',
  'It helps you turn an assignment prompt into a sourced outline or, optionally, a full draft,',
  'using only verifiable peer-reviewed and configurable academic sources. It includes a citation',
  'verifier that re-fetches every cited DOI and flags unsupported claims for human review.',
  'A humanizer pass that improves readability is planned, but this version does not run it.',
  '',
  'This tool is for your own writing, research, and learning. It is not a guarantee against AI detectors',
  'and it is not a substitute for doing the reading. Submitting fully tool-generated',
  'work as your own is, in many institutions, a violation of academic integrity policy.',
  'You are responsible for the work you submit.',
].join('\n');

export const intakeCommand = defineCommand({
  meta: {
    name: 'new',
    description: 'Start a new paper: keep the assignment and answer the clarifying questions.',
  },
  args: {
    from: {
      type: 'string',
      description: 'The assignment file (.txt, .md or .pdf; - for stdin). Default: assignment.* in this folder.',
    },
    answers: {
      type: 'string',
      description: `Answers to the intake questions: a JSON object of ${QUESTION_IDS.join(', ')}, or the path of a JSON file.`,
    },
    // `sketch` dispatches `new` with the thesis the user confirmed.
    thesis: {
      type: 'string',
      description: 'A candidate thesis to start from (optional; supplied by `sketch`).',
    },
    // Opt-in: no flag, no profiling.
    styleSamples: {
      type: 'string',
      description: 'Opt-in: path to a folder of your writing samples to match your voice (.md/.txt/.docx).',
    },
    // Saved only when given (no default), so a rerun never resets it.
    goal: {
      type: 'string',
      description: 'Workflow goal: draft (the default), learning, or both.',
    },
    'pii-redact': {
      type: 'boolean',
      description: 'Opt-in: redact PII from the assignment and your answers before they are stored or sent to a model.',
    },
    'citation-style': {
      type: 'string',
      description: `Citation style for the export (answers that question): ${SUPPORTED_STYLES.join(', ')}.`,
    },
    yolo: {
      type: 'boolean',
      description: 'Has no effect on intake: the questions are always answered by you.',
      default: false,
    },
    force: {
      type: 'boolean',
      description: 'Start the paper over in this folder: the kept assignment and answers move to .paper/intake-replaced/ first.',
      default: false,
    },
  },
  async run({ args }) {
    const root = projectRoot();
    // Run in a folder inside a paper, intake would take that paper for the
    // one meant here, read its assignment and change its answers: it names
    // the paper and stops instead.
    const here = currentFolderRoot();
    if (here !== root) {
      return refuse(
        `${here} is inside the paper in ${root}, so nothing was started or changed. ` +
          `To start a separate paper, run \`pensmith new\` in a folder outside ${root}; to change that paper's intake, run it in ${root}.`,
      );
    }

    // ── Check the arguments before anything is written. ──
    let given: Record<string, unknown>;
    try {
      given = parseAnswersArg(args.answers);
    } catch (e) {
      if (e instanceof IntakeInputError) return refuse(e.message);
      throw e;
    }
    if (typeof args['citation-style'] === 'string' && args['citation-style'].trim()) {
      given['citation_style'] = args['citation-style'].trim();
    }
    const answers: Answers = {};
    for (const id of QUESTION_IDS) {
      if (given[id] === undefined) continue;
      const c = checkAnswer(id, given[id]);
      if (!c.ok) return refuse(`the ${id} answer cannot be used: ${c.why}.`);
      answers[id] = c.value;
    }
    const goalArg = typeof args.goal === 'string' && args.goal.trim() ? args.goal.trim().toLowerCase() : undefined;
    if (goalArg !== undefined && !(GOALS as readonly string[]).includes(goalArg)) {
      return refuse(`unknown goal '${args.goal}'. Use one of: ${GOALS.join(', ')}.`);
    }
    const piiArg =
      typeof args['pii-redact'] === 'boolean'
        ? (args['pii-redact'] as boolean)
        : typeof (args as Record<string, unknown>)['redactPii'] === 'boolean'
          ? ((args as Record<string, unknown>)['redactPii'] as boolean)
          : undefined;
    const fromArg = typeof args.from === 'string' && args.from.trim() ? args.from.trim() : undefined;
    if (fromArg !== undefined && fromArg !== '-' && !existsSync(fromArg)) {
      return refuse(`no such assignment file: ${fromArg}`);
    }
    // An option given now wins; else the one an earlier run of this intake kept.
    const settings: RunSettings = readKeptSettings(root);
    if (goalArg !== undefined) settings.goal = goalArg;
    if (piiArg !== undefined) settings.pii_redaction = piiArg;
    // A thesis given now ('' clears it), else the one kept in PROJECT.md.
    const thesisArg = typeof args.thesis === 'string' ? normalizeThesis(args.thesis) : undefined;
    if (typeof args.styleSamples === 'string' && args.styleSamples.trim()) settings.style_samples = args.styleSamples.trim();

    // The assignment's text is read once (the standard input cannot be read
    // again), by whichever reader below comes to it first.
    let broughtText: Promise<string> | undefined;
    const readBrought = (file: string): Promise<string> => (broughtText ??= readAssignmentFile(file).then((t) => t.trim()));

    // What the run starts from. The look-ahead made inside Claude Code and
    // steps 1 and 2 below both work it out with these, so they cannot differ.
    let file: string | null;
    try {
      file = fromArg ?? findAssignmentFile(root);
    } catch (e) {
      if (e instanceof IntakeInputError) return refuse(e.message);
      throw e;
    }
    const hasPaper = existsSync(paperIntakeFile(root));
    // `--force` on a paper already here moves its intake aside and starts over.
    const startsOver = hasPaper && args.force === true;
    // A paper already here that this run does not start over: its answers stand.
    const keepsPaper = hasPaper && !startsOver;
    /** The assignment the run brings: the file's text, then the one given with --answers. */
    const withGiven = (fromFile: string): string =>
      typeof given['assignment'] === 'string' && given['assignment'].trim() ? [fromFile, given['assignment'].trim()].filter(Boolean).join('\n\n') : fromFile;
    /** The assignment the run works on: the one brought, else the kept one, with the thesis given now, else the kept one. */
    const rawOf = (brought: string, kept: KeptAssignment | null): string =>
      withThesis(brought || kept?.parts.base || '', thesisArg ?? kept?.parts.thesis ?? '');

    // Inside Claude Code the clarifier is not asked: the session puts the
    // questions itself. A run that would come to ask it is refused here,
    // before the disclaimer and before anything is written. This only reads,
    // and decides as the steps below do; a run it lets through that reaches
    // the clarifier all the same is refused there.
    const wouldAskClarifier = async (): Promise<boolean> => {
      // A paper already here keeps its answers, or the run is refused: nothing is asked.
      if (keepsPaper) return false;
      // Starting over moves what was kept aside first (or is refused over a folder in its place).
      if (startsOver && intakeFiles(root).some(isFolder)) return false;
      let fromFile = '';
      if (file !== null) {
        try {
          fromFile = await readBrought(file);
        } catch {
          return false; // refused below, as unreadable
        }
      }
      const piiRedact = resolvePiiRedact(root, settings.pii_redaction);
      const rawAssignment = rawOf(withGiven(fromFile), startsOver ? null : readKeptAssignment(root, piiRedact));
      const unanswered = (kept: Pending | null): boolean => QUESTION_IDS.some((id) => answers[id] === undefined && kept?.answers[id] === undefined);
      if (!rawAssignment) {
        // With no terminal the run stops for the assignment; in one, it is typed and the questions follow.
        return (_ask !== null || canAskInTerminal(process.stdout)) && unanswered(startsOver ? null : readPending(root, null));
      }
      const pending = startsOver ? null : readPending(root, piiRedact ? redactPii(rawAssignment) : rawAssignment);
      return unanswered(pending) && !pending?.questions;
    };
    if (insideClaudeCode() && (await wouldAskClarifier())) return refuseInsideClaudeCode('pensmith new', ASKS);

    // PRD §3 disclaimer, before any question or model call.
    process.stdout.write(DISCLAIMER + '\n\n');

    // The file is read, and must be text, before anything is written: one
    // refused here leaves no .paper/ behind.
    let brought = '';
    if (file !== null) {
      try {
        brought = await readBrought(file);
      } catch (e) {
        return refuse(`could not read the assignment from ${file === '-' ? 'the standard input' : file}: ${(e as Error).message}`);
      }
    }

    // Where a new paper goes, said once by the run that keeps its first part
    // (the assignment, or answers waiting for it), so one started in the
    // wrong folder is seen at once.
    const startsNew = ![paperStateFile(root), paperIntakeFile(root), paperProjectFile(root), paperIntakePendingFile(root)].some((f) => existsSync(f));
    const announce = (): void => {
      if (startsNew) process.stdout.write(`pensmith new: starting a new paper in ${root}\n`);
    };

    // The raw-PII file and the source texts are kept out of git before anything is written.
    await ensurePaperGitignore(root);

    // ── 1. The assignment. ──
    // A file found or named that holds no text (a scanned PDF, or nothing): said as such.
    let unreadable: string | null = null;
    // Only a PDF is scanned; a text file or the standard input with no text is empty.
    const scanned = file !== null && isPdfFile(file);
    if (file !== null) {
      if (brought === '') {
        unreadable = `${file === '-' ? 'the standard input' : path.basename(file)} ${scanned ? 'has no readable text' : 'is empty'}`;
        process.stderr.write(
          `pensmith new: ${unreadable}${scanned ? ' (it looks like a scanned or image-only PDF)' : ''}, ` +
            'so it was not used as the assignment.\n',
        );
      } else if (fromArg === undefined) {
        process.stdout.write(`pensmith new: using the assignment in ${path.basename(file)}\n`);
      }
    }
    brought = withGiven(brought);

    // Resolved before the assignment is redacted and hashed, so an answering run finds what was kept for it.
    const piiRedact = resolvePiiRedact(root, settings.pii_redaction);

    // ── A paper already here: never replaced in passing. ──
    if (startsOver) {
      // A folder can only be moved aside by a person: pensmith keeps files there.
      const folder = intakeFiles(root).find(isFolder);
      if (folder) {
        return refuse(
          `${path.relative(root, folder)} is a folder, not the file pensmith keeps there, so the paper cannot be started over; nothing was moved. ` +
            'Move the folder out of .paper/, then run `pensmith new --force` again.',
        );
      }
      const moved = await moveIntakeAside(root);
      process.stderr.write(
        `pensmith new: starting the paper over${moved ? `; the earlier assignment and answers are kept in ${moved}` : ''}. ` +
          'Its outline, sections and library stay as they are, made for the earlier assignment: once this intake is done, ' +
          'run `pensmith outline --force` to outline the new one.\n',
      );
    }

    // The kept assignment (none once --force has moved it aside): a run that
    // brings no assignment text starts from it, and a kept thesis stays unless
    // this run gives another or clears it.
    const keptAssignment = readKeptAssignment(root, piiRedact);

    if (keepsPaper) {
      const stored = readIntake(root)?.intake ?? null;
      const changes: string[] = [];
      if (stored === null) changes.push('.paper/INTAKE.json cannot be read, so what this run would change cannot be told');
      if (
        brought &&
        brought !== (keptAssignment?.parts.base ?? '') &&
        !(piiRedact && keptAssignment !== null && redactPii(brought).trim() === splitThesis(keptAssignment.stored).base)
      ) {
        changes.push('the assignment (this run brings another)');
      }
      const storable = storableAnswers(answers, piiRedact);
      for (const id of QUESTION_IDS) {
        const now = storable[id];
        if (stored !== null && now !== undefined && String(now) !== String(stored[id])) changes.push(`${id} (${String(stored[id])} → ${String(now)})`);
      }
      if (changes.length > 0) {
        const style = changes.some((c) => c.startsWith('citation_style'))
          ? ' To change only the citation style, set citation_style under [project] in .paper/config.toml, which the export reads first.'
          : '';
        return refuse(
          `a paper is already started in ${root} (.paper/INTAKE.json), and this run would replace its ${changes.join('; ')}. ` +
            'Nothing was changed. To start a different paper, use another folder; to start this one over, run ' +
            `\`pensmith new --force\` in ${root}, which keeps the current assignment and answers in .paper/intake-replaced/.${style}`,
        );
      }
      // The paper's answers stand: nothing is asked again.
      if (stored !== null) for (const id of QUESTION_IDS) if (answers[id] === undefined) answers[id] = stored[id];
    }

    const rawAssignment = rawOf(brought, keptAssignment);
    let assignment: string;
    const projectMd = paperProjectFile(root);
    if (rawAssignment) {
      announce();
      // The raw text goes only to INTAKE.raw.local; everything else sees the redacted text.
      assignment = await keepAssignment(root, rawAssignment, piiRedact, brought !== '' || rawAssignment !== keptAssignment?.raw);
    } else {
      // The kept text was only a thesis, and this run clears it, with the
      // raw text PII redaction kept of it.
      if (keptAssignment !== null) {
        await removePath(projectMd);
        await removePath(rawAssignmentFile(root));
      }
      if (_ask || canAskInTerminal(process.stdout)) {
        const typed = await (_ask ?? askInTerminal)({
          id: 'assignment',
          question: 'Paste the assignment prompt (or rerun with --from <file>):',
          suggested: '',
        });
        if (!typed?.trim()) return refuse('no assignment was given; nothing was saved.');
        announce();
        assignment = await keepAssignment(root, typed.trim(), piiRedact, false);
      } else {
        // The options and answers given so far are kept for the run that brings the assignment.
        const keptAnswers: Answers = { ...readPending(root, null)?.answers, ...storableAnswers(answers, piiRedact) };
        if (Object.keys(keptAnswers).length > 0 || Object.keys(settings).length > 0) {
          announce();
          await writePending(root, { answers: keptAnswers, settings });
        }
        process.stderr.write(unreadable
          ? `pensmith new: there is no assignment to start from: ${unreadable}. Save the prompt as text ` +
              '(assignment.txt or .md), or answer "assignment" with --answers.\n'
          : 'pensmith new: there is no assignment to start from. Pass --from <file>, put an assignment.txt, .md or .pdf in this folder, ' +
              'or answer "assignment" with --answers.\n');
        process.stdout.write(
          `${JSON.stringify({
            pending: 'intake-questions',
            gate: 'intake',
            summary: unreadable
              ? `${unreadable}${scanned ? ' (a scanned or image-only file)' : ''}; the assignment prompt is needed as text to start the paper.`
              : 'pensmith needs the assignment prompt to start the paper.',
            questions: [{ id: 'assignment', question: 'What is the assignment prompt? (paste it in full)', suggested: '' }],
            answered: QUESTION_IDS.filter((id) => keptAnswers[id] !== undefined),
            how_to_answer:
              "Run `pensmith new --from <file>`, or `pensmith new --answers '{\"assignment\": \"...\"}'`. " +
              `The answers and options given so far (${KEPT_OPTIONS}) are kept until intake completes.`,
          })}\n`,
        );
        process.exitCode = EXIT_NEEDS_ANSWER;
        return { ok: false, mode: 'pending', pending: ['assignment'] };
      }
    }
    const meta = resolvePaperMeta(root);
    if (readAssignment(root) !== assignment) {
      await atomicWriteFile(projectMd, renderProjectMd(meta.name, assignment));
      process.stdout.write(`pensmith new: kept the assignment in ${projectMd}\n`);
    }

    // ── 2. The questions still to answer, with the clarifier's suggestions. ──
    // Answers an earlier run kept for this assignment count; one given now wins.
    const pending = readPending(root, assignment);
    for (const id of QUESTION_IDS) {
      const kept = pending?.answers[id];
      if (answers[id] === undefined && kept !== undefined) answers[id] = kept;
    }
    const missing = QUESTION_IDS.filter((id) => answers[id] === undefined);
    if (missing.length > 0) {
      let questions: Question[];
      if (pending?.questions) {
        questions = pending.questions;
      } else {
        // Inside Claude Code this was refused before anything was written,
        // above; a run that got here all the same is refused now. In a
        // terminal with no key there is no model to ask, and intake says so.
        const noModel = await modelUnavailable();
        if (noModel) return refuseNoModel('new', noModel, ASKS, `Or give every answer with --answers (${QUESTION_IDS.join(', ')}).`);
        // A reader is given the assignment without the thesis mark.
        const readable = withoutThesisMark(assignment);
        questions = buildQuestions(readable, await askClarifier(readable));
      }
      // The counterargument default is the discipline's, once the discipline is known.
      const discipline = answers['discipline'];
      questions = questions.map((q) =>
        q.id === 'counterargument' && !q.suggested && typeof discipline === 'string' ? { ...q, suggested: presetCounterargument(discipline) } : q,
      );

      // ── 3. The answers: asked on a terminal, else reported and left pending. ──
      const waiting = questions.filter((q) => missing.includes(q.id as QuestionId));
      const ask = _ask ?? (canAskInTerminal(process.stdout) ? askInTerminal : null);
      if (ask) {
        for (const q of waiting) {
          let why: string | undefined;
          for (;;) {
            const typed = await ask(q, why);
            if (typed === null) return refuse('intake was cancelled; nothing more was saved.');
            const c = checkAnswer(q.id as QuestionId, typed);
            if (c.ok) {
              answers[q.id as QuestionId] = c.value;
              break;
            }
            why = c.why;
          }
        }
      } else {
        const given = storableAnswers(answers, piiRedact);
        await writePending(root, { assignment_sha256: sha256(assignment), answers_key: answersKey(assignment), questions, answers: given, settings });
        const keptIds = QUESTION_IDS.filter((id) => given[id] !== undefined);
        process.stderr.write(
          `pensmith new: ${waiting.length} intake question(s) need your answers and there is no terminal to ask in. ` +
            `The assignment${keptIds.length > 0 ? ' and the answers given so far are' : ' is'} kept until intake completes.\n`,
        );
        process.stdout.write(
          `${JSON.stringify({
            pending: 'intake-questions',
            gate: 'intake',
            summary: `Answer ${waiting.length} question(s) about the paper.`,
            questions: waiting,
            answered: keptIds,
            how_to_answer:
              "Ask the user each question, then run `pensmith new --answers '<JSON object of question id to answer>'` (or the path of a JSON file). " +
              'Answers already given (answered) are kept; send only the questions listed, or resend one to change it. ' +
              `The options given so far (${KEPT_OPTIONS}) are kept too.`,
          })}\n`,
        );
        process.exitCode = EXIT_NEEDS_ANSWER;
        return { ok: false, mode: 'pending', pending: waiting.map((q) => q.id), questions: waiting };
      }
    }

    // ── 4. Save. ──
    const intake = intakeFromAnswers(storableAnswers(answers, piiRedact) as Record<QuestionId, string | number>);
    await atomicWriteFile(paperIntakeFile(root), JSON.stringify(intake, null, 2) + '\n');
    const intakeMd = path.join(paperDir(root), 'INTAKE.md');
    await atomicWriteFile(intakeMd, renderIntakeMd(intake));
    await removePath(paperIntakePendingFile(root));

    try {
      await initState(root);
    } catch (e) {
      if (!(e instanceof StateAlreadyExistsError)) throw e;
    }

    // Only the settings given to this intake (on this run or one that stopped
    // for answers) are written, and the file is edited in place. The style is
    // the intake's answer, so a run that only keeps the paper's answers does
    // not write it back over one set by hand in config.toml (which the export
    // reads first), unless config.toml holds none.
    const project: Record<string, string | boolean> = {};
    if (!keepsPaper || configuredStyle(root) === null) project['citation_style'] = intake.citation_style;
    if (settings.goal !== undefined) project['goal'] = settings.goal;
    if (settings.pii_redaction !== undefined) project['pii_redaction'] = settings.pii_redaction;
    const configFile = paperConfigFile(root);
    const notWritten = await setConfigValues(configFile, 'project', project);
    if (notWritten) {
      process.stderr.write(
        `pensmith new: WARN — ${configFile} was left as it is because ${notWritten}. ` +
          `Set these under [project] yourself: ${Object.entries(project).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')}.\n`,
      );
    }

    process.stdout.write(`pensmith new: wrote ${paperIntakeFile(root)} and ${intakeMd}\n`);
    const paperId = await resolvePaperId(root);
    await registerPaperNonFatal(root, paperId, meta);
    if (settings.style_samples) await runStyleProducerNonFatal(root, settings.style_samples, paperId, meta.name);
    return { ok: true, path: paperIntakeFile(root), mode: 'real', intake };
  },
});

export default intakeCommand;
