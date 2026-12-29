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
//      structured JSON. It is asked only when an answer is still missing, and
//      it is a model's work like any other: an action of the `intake-clarifier`
//      role (bin/lib/actions/roles.ts), which this terminal issues, runs and
//      hands in as the stream does.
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
//
// Inside Claude Code this verb asks no one and calls no model: a run that
// would come to the clarifier or to a question is refused there, and the
// action stream starts the paper instead, with the same steps (the
// `converse` action, bin/lib/actions/converse.ts). The files each step keeps
// and the checks of each answer are the library's (bin/lib/intake-*.ts), so
// the two cannot differ.

import { defineCommand } from 'citty';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ask, canAskInTerminal, PromptAbortedError, PromptTimeoutError, type AskOptions } from '../lib/prompts.js';
import { atomicWriteFile, PaperLinkError, readFileGuardedSync, removePath } from '../lib/atomic-write.js';
import { describeRecognisedPii, redactPii } from '../lib/pii.js';
import { modelUnavailable, refuseNoModel } from '../lib/anthropic.js';
import { GenerationError } from '../lib/generator.js';
import { insideClaudeCode, refuseInsideClaudeCode } from '../lib/host.js';
import { isNoLlmMode } from '../lib/placeholder.js';
import { SUPPORTED_STYLES } from '../lib/citations.js';
import { EXIT_NEEDS_ANSWER, EXIT_REFUSED } from '../lib/exit-codes.js';
import { currentFolderRoot, isFolder, paperDir, paperIntakeFile, paperIntakePendingFile, paperProjectFile, paperStateFile, projectRoot } from '../lib/paths.js';
import { ensurePaperGitignore } from '../lib/paper-gitignore.js';
import { currentConverse } from '../lib/actions/converse.js';
import { takesOneStep } from '../lib/actions/one-step.js';
import { closeRefusedWork, runToEnd } from '../lib/actions/run-agent.js';
import { recordAnswered } from '../lib/actions/trace.js';
import type { ConverseAction } from '../lib/actions/types.js';
import { withoutAskAgain } from '../lib/actions/answer-file.js';
import {
  ASSIGNMENT_QUESTION_TEXT,
  buildQuestions,
  checkAnswer,
  normalizeThesis,
  QUESTION_IDS,
  readAssignment,
  readIntake,
  renderProjectMd,
  splitThesis,
  withCounterargumentDefault,
  withoutThesisMark,
  withThesis,
  type Question,
  type QuestionId,
} from '../lib/intake-record.js';
import { answersKey, keepQuestions, readKeptSettings, readPending, writePending, type Answers, type RunSettings } from '../lib/intake-pending.js';
import {
  findAssignmentFile,
  IntakeInputError,
  isPdfFile,
  keepAssignment,
  rawAssignmentFile,
  readAssignmentFile,
  readKeptAssignment,
  resolvePaperMeta,
  resolvePiiRedact,
  storableAnswers,
  type KeptAssignment,
} from '../lib/intake-request.js';
import { saveIntake, terminalIo } from '../lib/intake-save.js';
import { clarifierNeeded } from '../lib/intake-stage.js';
import { sha256 } from '../lib/verify/verification-record.js';
import { GOALS, PROJECT_SETTING_RULES } from './goal-config.js';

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


/** The options a run that stops for answers keeps for the answering run (RunSettings, and the thesis in PROJECT.md). */
const KEPT_OPTIONS = '--goal, --pii-redact, --thesis, --style-samples';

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

/** The --answers argument (a JSON object, or the path of a JSON file) as id → answer. */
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

/** What a run was given to answer: the --answers and --citation-style arguments, as given and checked. */
type Given = { ok: true; given: Record<string, unknown>; answers: Answers } | { ok: false; message: string };

function readGiven(args: Record<string, unknown>): Given {
  let given: Record<string, unknown>;
  try {
    given = parseAnswersArg(args['answers']);
  } catch (e) {
    if (e instanceof IntakeInputError) return { ok: false, message: e.message };
    throw e;
  }
  const style = args['citation-style'];
  if (typeof style === 'string' && style.trim()) given['citation_style'] = style.trim();
  const answers: Answers = {};
  for (const id of QUESTION_IDS) {
    if (given[id] === undefined) continue;
    const c = checkAnswer(id, given[id]);
    if (!c.ok) return { ok: false, message: `the ${id} answer cannot be used: ${c.why}.` };
    answers[id] = c.value;
  }
  return { ok: true, given, answers };
}

/** What Claude does in place of the clarifier, in the words of the refusal given inside Claude Code. */
const ASKS = 'asks you the intake questions';

function refuse(message: string): { ok: false; mode: 'invalid-input' } {
  process.stderr.write(`pensmith new: ${message}\n`);
  process.exitCode = EXIT_REFUSED;
  return { ok: false, mode: 'invalid-input' };
}

/** The PRD's disclaimer, as `new` prints it before any question and as the skill shows it where `new` is not run. */
export const DISCLAIMER = [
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

/** The assignment a run brings: the file's text, then the one given with --answers. */
function withGiven(fromFile: string, given: Record<string, unknown>): string {
  const typed = given['assignment'];
  return typeof typed === 'string' && typed.trim() ? [fromFile, typed.trim()].filter(Boolean).join('\n\n') : fromFile;
}

/** The assignment a run works on: the one brought, else the kept one, with the thesis given now, else the kept one. */
function rawOf(brought: string, kept: KeptAssignment | null, thesisArg: string | undefined): string {
  return withThesis(brought || kept?.parts.base || '', thesisArg ?? kept?.parts.thesis ?? '');
}

/** What the look-ahead below needs of a run. */
interface LookAhead {
  root: string;
  given: Record<string, unknown>;
  answers: Answers;
  /** The assignment file the run reads (`--from`, or the one in the folder), or null. */
  file: string | null;
  /** Its text; null for one that is not read (a dry run's standard input). A text that cannot be read throws. */
  fromText: (file: string) => Promise<string | null>;
  startsOver: boolean;
  keepsPaper: boolean;
  settings: RunSettings;
  thesisArg: string | undefined;
}

/**
 * Whether the run would come to ask the clarifier: it reads what the steps
 * below read, and decides as they do; it asks nothing and writes nothing. A
 * run it lets through that reaches the clarifier all the same is refused
 * there.
 */
async function wouldAskClarifier(look: LookAhead): Promise<boolean> {
  const { root, answers } = look;
  // A paper already here keeps its answers, or the run is refused: nothing is asked.
  if (look.keepsPaper) return false;
  // Starting over moves what was kept aside first (or is refused over a folder in its place).
  if (look.startsOver && intakeFiles(root).some(isFolder)) return false;
  let fromFile = '';
  if (look.file !== null) {
    try {
      const text = await look.fromText(look.file);
      // Not read: a run that goes on from standard input knows its assignment only when it reads it.
      if (text === null) return clarifierNeeded(null, answers);
      fromFile = text;
    } catch {
      return false; // refused below, as unreadable
    }
  }
  const piiRedact = resolvePiiRedact(root, look.settings.pii_redaction);
  const rawAssignment = rawOf(withGiven(fromFile, look.given), look.startsOver ? null : readKeptAssignment(root, piiRedact), look.thesisArg);
  if (!rawAssignment) {
    // With no terminal the run stops for the assignment; in one, it is typed and the questions follow.
    return (_ask !== null || canAskInTerminal(process.stdout)) && clarifierNeeded(look.startsOver ? null : readPending(root, null), answers);
  }
  return clarifierNeeded(look.startsOver ? null : readPending(root, piiRedact ? redactPii(rawAssignment) : rawAssignment), answers);
}

/** The words of the options of `pensmith new` as they are in the arguments of a run. */
function thesisOf(args: Record<string, unknown>): string | undefined {
  return typeof args['thesis'] === 'string' ? normalizeThesis(args['thesis']) : undefined;
}

/** The `--from` argument as given (a path, or `-` for the standard input), or undefined. */
function fromArgOf(args: Record<string, unknown>): string | undefined {
  return typeof args['from'] === 'string' && args['from'].trim() ? args['from'].trim() : undefined;
}

/** What a paper already here means for a run: `--force` starts it over; without it its answers stand. */
function paperStateOf(root: string, args: Record<string, unknown>): { startsOver: boolean; keepsPaper: boolean } {
  const hasPaper = existsSync(paperIntakeFile(root));
  const startsOver = hasPaper && args['force'] === true;
  return { startsOver, keepsPaper: hasPaper && !startsOver };
}

/**
 * A run's arguments, read and checked: what the run starts from, with the
 * options an earlier run kept and the ones this run gives. `run` and the
 * look-ahead below (`asksModel`) both read them here, so the look-ahead sees
 * what the run sees. The refusal's `message` when an argument cannot be used,
 * in the order the run refuses them.
 */
function argumentsOf(
  args: Record<string, unknown>,
  root: string,
): { ok: true; look: Omit<LookAhead, 'fromText'>; fromArg: string | undefined } | { ok: false; message: string } {
  const typed = readGiven(args);
  if (!typed.ok) return typed;
  const { given, answers } = typed;
  const goalArg = typeof args['goal'] === 'string' && args['goal'].trim() ? args['goal'].trim().toLowerCase() : undefined;
  if (goalArg !== undefined && !(GOALS as readonly string[]).includes(goalArg)) {
    return { ok: false, message: `unknown goal '${String(args['goal'])}'. Use one of: ${GOALS.join(', ')}.` };
  }
  const piiArg =
    typeof args['pii-redact'] === 'boolean' ? args['pii-redact'] : typeof args['redactPii'] === 'boolean' ? args['redactPii'] : undefined;
  const fromArg = fromArgOf(args);
  if (fromArg !== undefined && fromArg !== '-' && !existsSync(fromArg)) return { ok: false, message: `no such assignment file: ${fromArg}` };
  // An option given now wins; else the one an earlier run of this intake kept.
  const settings: RunSettings = readKeptSettings(root);
  if (goalArg !== undefined) settings['goal'] = goalArg;
  if (piiArg !== undefined) settings.pii_redaction = piiArg;
  if (typeof args['styleSamples'] === 'string' && args['styleSamples'].trim()) settings.style_samples = args['styleSamples'].trim();
  // A thesis given now ('' clears it), else the one kept in PROJECT.md.
  const thesisArg = thesisOf(args);
  // The assignment file a run reads: `--from`, else the one in the folder.
  let file: string | null;
  try {
    file = fromArg ?? findAssignmentFile(root);
  } catch (e) {
    if (e instanceof IntakeInputError) return { ok: false, message: e.message };
    throw e;
  }
  return { ok: true, look: { root, given, answers, file, ...paperStateOf(root, args), settings, thesisArg }, fromArg };
}

/**
 * Whether `new` with `args`, run in `root`, would ask a model (the clarifier),
 * so that a dry run inside Claude Code says it is refused there. Reads files
 * and nothing else: a standard input named with `--from -` is not read. It
 * reads the run's arguments as the run does (`argumentsOf`): the options given
 * now over the ones kept, the kept options before the assignment file, so a
 * kept file the run refuses to read (a link leading out of .paper/) is refused
 * here too, and first. An argument the run refuses (an `--answers` that cannot
 * be used, a missing `--from`, an assignment file that cannot be used) asks none.
 */
export async function asksModel(args: Record<string, unknown>, root: string): Promise<boolean> {
  // The goal is left out. No question depends on it, and the dry run does not say a run is refused for its goal, in a
  // terminal or here: a goal the run refuses reads the same as no goal, as it did before the arguments were read once.
  const read = argumentsOf({ ...args, goal: undefined }, root);
  if (!read.ok) return false;
  return wouldAskClarifier({
    ...read.look,
    fromText: (file) => (file === '-' ? Promise.resolve(null) : readAssignmentFile(file).then((t) => t.trim())),
  });
}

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
      description: `Opt-in: redact ${describeRecognisedPii()} from the assignment and your answers before they are stored or sent to a model. It is best effort: a detail in another shape, or run together with other digits, can be missed. Anything else is stored and sent as written.`,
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
    const read = argumentsOf(args as Record<string, unknown>, root);
    if (!read.ok) return refuse(read.message);
    const { look, fromArg } = read;
    const { given, answers, file, startsOver, keepsPaper, settings, thesisArg } = look;

    // The assignment's text is read once (the standard input cannot be read
    // again), by whichever reader below comes to it first.
    let broughtText: Promise<string> | undefined;
    const readBrought = (file: string): Promise<string> => (broughtText ??= readAssignmentFile(file).then((t) => t.trim()));

    // Inside Claude Code the clarifier is not asked: the session puts the
    // questions itself, through the action stream. A run that would come to
    // ask it is refused here, before the disclaimer and before anything is
    // written.
    if (insideClaudeCode()) {
      const asks = await wouldAskClarifier({ ...look, fromText: readBrought });
      if (asks) return refuseInsideClaudeCode('pensmith new', ASKS);
    }

    // PRD §3 disclaimer, before any question or model call. A terminal's loop takes intake in several steps of one run, and says it once.
    if (!disclaimed) process.stdout.write(DISCLAIMER + '\n\n');
    disclaimed = takesOneStep(args);
    // The questions this run finds waiting, which the stream would hand out: each one answered here leaves its line in ACTIONS.log, as `submit` leaves one.
    const waitingFor = (): Waiting => (insideClaudeCode() ? null : currentConverse(root)?.action ?? null);
    const waitedAtStart = waitingFor();
    const answered = async (converse: Waiting): Promise<void> => {
      if (converse !== null) await recordAnswered(root, { id: converse.id, topic: converse.topic });
    };
    // Whether this run asked for the assignment at the terminal.
    let askedForIt = false;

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
    brought = withGiven(brought, given);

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

    const rawAssignment = rawOf(brought, keptAssignment, thesisArg);
    let assignment: string;
    const projectMd = paperProjectFile(root);
    if (rawAssignment) {
      announce();
      // The raw text goes only to INTAKE.raw.local; everything else sees the redacted text.
      const report = brought !== '' || rawAssignment !== keptAssignment?.raw ? terminalIo.out : undefined;
      assignment = await keepAssignment(root, rawAssignment, piiRedact, report);
    } else {
      // The kept text was only a thesis, and this run clears it, with the
      // raw text PII redaction kept of it.
      if (keptAssignment !== null) {
        await removePath(projectMd);
        await removePath(rawAssignmentFile(root));
      }
      if (_ask || canAskInTerminal(process.stdout)) {
        const typedAssignment = await (_ask ?? askInTerminal)({
          id: 'assignment',
          question: 'Paste the assignment prompt (or rerun with --from <file>):',
          suggested: '',
        });
        if (!typedAssignment?.trim()) return refuse('no assignment was given; nothing was saved.');
        announce();
        assignment = await keepAssignment(root, typedAssignment.trim(), piiRedact);
        askedForIt = true;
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
            questions: [{ id: 'assignment', question: ASSIGNMENT_QUESTION_TEXT, suggested: '' }],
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
    // The question that asks for the assignment is answered, whoever brought it.
    if (waitedAtStart?.questions[0]?.id === 'assignment') await answered(waitedAtStart);
    // In a terminal's loop the answer is that step: the clarifier's work is the next.
    if (askedForIt && takesOneStep(args)) return { ok: true, mode: 'step' };
    // The six questions as they wait, when an earlier step worded them.
    let asked: Waiting = waitedAtStart?.questions[0]?.id === 'assignment' ? null : waitedAtStart;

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
        const refusal = await askClarifier(root);
        if (refusal !== null) return refusal;
        // In a terminal's loop the clarifier's work is one step, and the questions it worded the next.
        if (takesOneStep(args)) return { ok: true, mode: 'step' };
        asked = waitingFor();
        questions = readPending(root, assignment)?.questions ?? buildQuestions(readable, null);
      }
      // The counterargument default is the discipline's, once the discipline is known.
      questions = withCounterargumentDefault(questions, answers['discipline']);

      // ── 3. The answers: asked on a terminal, else reported and left pending. ──
      const waiting = questions.filter((q) => missing.includes(q.id as QuestionId));
      const askUser = _ask ?? (canAskInTerminal(process.stdout) ? askInTerminal : null);
      if (askUser) {
        for (const q of waiting) {
          let why: string | undefined;
          for (;;) {
            const typedAnswer = await askUser(q, why);
            if (typedAnswer === null) return refuse('intake was cancelled; nothing more was saved.');
            const c = checkAnswer(q.id as QuestionId, typedAnswer);
            if (c.ok) {
              answers[q.id as QuestionId] = c.value;
              break;
            }
            why = c.why;
          }
        }
      } else {
        const keptNow = storableAnswers(answers, piiRedact);
        await writePending(root, { assignment_sha256: sha256(assignment), answers_key: answersKey(assignment), questions, answers: keptNow, settings });
        const keptIds = QUESTION_IDS.filter((id) => keptNow[id] !== undefined);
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
    const intake = await saveIntake(root, { answers, settings, projectRules: PROJECT_SETTING_RULES, piiRedact, keepsPaper }, terminalIo);
    await answered(asked);
    // The stream may have handed out the clarifier before this terminal was given every answer. With the intake saved that work
    // is refused, so its open action is closed here and `next --json` goes on to research, not to a stop about work nobody wants.
    await closeRefusedWork(root, CLARIFIER);
    return { ok: true, path: paperIntakeFile(root), mode: 'real', intake };
  },
});

/** The questions the stream would be asking the user, if any. */
type Waiting = ConverseAction | null;

/** The disclaimer has been said by an earlier step of the loop that is running. */
let disclaimed = false;

/** The clarifier's work as the stream and a terminal both ask for it: the paper's, with no section and no redo. */
const CLARIFIER = { role: 'intake-clarifier', section: null, force: false } as const;

/**
 * Ask the clarifier about the assignment kept in PROJECT.md, as a terminal does: the work is issued, sent to the model and handed in
 * through the one door a model's text comes into the paper by, the same
 * action the stream hands to the session inside Claude Code. The questions
 * it words are kept (INTAKE.pending.json). Returns null when they are kept,
 * which is also the case when the clarifier gave nothing usable (they are
 * then the ones pensmith words itself), or the refusal to return.
 */
async function askClarifier(root: string): Promise<{ ok: false; mode: 'invalid-input' } | null> {
  // The questions are asked as pensmith words them, with no suggestions. An action the stream left open for the
  // clarifier is closed: with the questions kept, issuing the work again meets the refusal that does it.
  const withoutSuggestions = async (): Promise<null> => {
    await keepQuestions(root, null);
    await closeRefusedWork(root, CLARIFIER);
    return null;
  };
  // Under PENSMITH_NO_LLM no model runs.
  if (isNoLlmMode()) return withoutSuggestions();
  let ran: Awaited<ReturnType<typeof runToEnd>>;
  try {
    ran = await runToEnd(root, CLARIFIER);
  } catch (e) {
    // A reply that is no JSON gives no suggestions. Anything else (the paper at its cost cap, a link, a call that
    // failed) is a refusal of its own, and stops here as it always did.
    if (!(e instanceof GenerationError && e.code === 'LLM_BAD_JSON')) throw e;
    process.stderr.write("pensmith new: WARN — the clarifier's reply was not JSON; asking without its suggestions.\n");
    return withoutSuggestions();
  }
  if (!ran.ok) return refuse(`the clarifier cannot be asked: ${ran.reason}`);
  switch (ran.outcome.kind) {
    case 'accepted':
      return null;
    case 'failed':
      // The role kept the questions without its suggestions; the problems are this terminal's to show.
      process.stderr.write(
        `pensmith new: WARN — the clarifier's suggestions were not usable (${ran.outcome.problems.join('; ').slice(0, 120)}); asking without them.\n`,
      );
      return null;
    case 'refused':
      // The paper changed under the action while the model wrote, or its brief did.
      return refuse(`${withoutAskAgain(ran.outcome.message)} Run \`pensmith new\` again.`);
  }
}

export default intakeCommand;
