// bin/lib/actions/converse.ts — questions put to the user in conversation, and their answers.
//
// Inside Claude Code pensmith asks no one: the user's own session does, in the
// words of a `converse` action, and writes what the user said to the action's
// answers file. `submit` then decides whether those answers are the paper's,
// by the checks `pensmith new` runs on the same answers in a terminal.
//
// Which questions are asked is not recorded anywhere: it is the next step of
// intake (bin/lib/intake-stage.ts) worked out from what intake has kept, so
// asking again gives the same action, with the same id and the same file, and
// asking for it writes nothing, not even a `.paper/` folder in an empty
// folder. The id and the folder of the answers file are drawn from what is
// asked, so a question that changed is another action, and answers written
// for the earlier one are refused as no longer current.
//
// The user's answers are their own words: the assignment itself is one. They
// are kept as given (outer blanks trimmed, as `--answers` trims them) and
// never repeated in anything `submit` prints or logs. An answer that
// cannot be used is named by its question, with the reason intake gives, and
// not quoted. Nothing is taken unless every question of the action is
// answered and each answer passes: the paper is never left half answered by
// a file that is.

import path from 'node:path';
import { decide, guardPlace, resolveToolPath } from '../../../hooks/guard-rules.js';
import { assertWayToFile, readFileOrNullSync, removePath } from '../atomic-write.js';
import {
  ASSIGNMENT_QUESTION_TEXT,
  checkAnswer,
  DEFAULT_QUESTIONS,
  QUESTION_IDS,
  questionOptions,
  type Question,
  type QuestionId,
} from '../intake-record.js';
import { readKeptSettings, readPending, type Answers, type ProjectSettingRules } from '../intake-pending.js';
import { keepStartingAssignment, resolvePaperMeta, resolvePiiRedact } from '../intake-request.js';
import { saveIntake, type Io } from '../intake-save.js';
import { intakeStage, type IntakeStage } from '../intake-stage.js';
import { withLock } from '../lock.js';
import { ensurePaperGitignore } from '../paper-gitignore.js';
import { actionId, actionWorkDir, paperGitignoreFile, parseActionId, paperIntakePendingFile, PROBE_TOKEN, WORK_ANSWERS } from '../paths.js';
import { sha256 } from '../verify/verification-record.js';
import { ANSWERS_WORDS, ASK_AGAIN, readAnswerFile, type SubmitRefusalCode } from './answer-file.js';
import { recordAnswered } from './trace.js';
import type { ConverseAction } from './types.js';

/** The role part of a `converse` action's id. */
export const CONVERSE_ROLE = 'intake-converse';

/** Whether `id` is the id of a `converse` action (a paper's own, never a section's). */
export function isConverseId(id: string): boolean {
  const parsed = parseActionId(id);
  return parsed !== null && parsed.role === CONVERSE_ROLE && parsed.scope === null;
}

/** The step of intake that is put to the user. */
type Asked = Exclude<IntakeStage, { kind: 'clarify' }>;

type ConverseQuestion = ConverseAction['questions'][number];

/** The one question that asks for the assignment, in the words `new` has always used for it. */
const ASSIGNMENT_QUESTION: ConverseQuestion = { id: 'assignment', text: ASSIGNMENT_QUESTION_TEXT, kind: 'text' };

/** The longest suggestion for a topic or an audience that is offered. */
const SUGGESTION_MAX = 200;

/**
 * `text` as it is when it is one plain line of at most `max` characters, else
 * null. No control, format or line-separating character is plain: those are
 * how a line comes to look like several, or to hold what nobody sees.
 */
function plainLine(text: string, max: number): string | null {
  return text !== '' && text.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text) ? text : null;
}

/**
 * The suggestion the clarifier made for question `id`, as the action offers
 * it, or null when none can be. The clarifier read the assignment, which is
 * someone else's text, and its reply is a model's, so nothing of it is the
 * engine's own words: a choice or a number is offered as the value pensmith
 * read from the suggestion (what follows it is not part of the answer), and
 * the free text of a topic or an audience only as one plain line. It is an
 * offer and never an answer.
 */
function suggestionFor(id: QuestionId, suggested: string): string | null {
  const answer = checkAnswer(id, suggested);
  if (!answer.ok) return null;
  return id === 'topic' || id === 'audience' ? plainLine(suggested.trim(), SUGGESTION_MAX) : String(answer.value);
}

/**
 * `q` as the action asks it: in pensmith's own words, whatever the clarifier
 * worded the question as (a question's text is what the session reads as the
 * engine's), with the suggestion the clarifier made for it.
 */
function asked(q: Question): ConverseQuestion {
  const id = q.id as QuestionId;
  // The engine's own list, not `q.options`: those are read from a file in the user's folder.
  const options = questionOptions(id);
  const suggestion = suggestionFor(id, q.suggested);
  return { id, text: DEFAULT_QUESTIONS[id], kind: options === undefined ? 'text' : 'choice', ...(options === undefined ? {} : { options: [...options] }), ...(suggestion === null ? {} : { suggestion }) };
}

/**
 * Refuse, as the write of a brief is refused, questions whose answers could
 * not be taken: the file they go in cannot be written, because a link, or a
 * file, a pipe or a device, stands where a folder of its way belongs
 * (`.paper/work` that is a file); or the `.gitignore` that `submit` reads
 * before the answers is a pipe or a link out of `.paper/`. The user's session
 * writes the file, so nothing else would find that out before it asked the
 * user and `submit` then refused or said the answers were not written. Nothing
 * is written, and no file is opened but through the readers that refuse a pipe.
 * `submit` needs only the first check: `ensurePaperGitignore` makes the second.
 */
export async function assertAnswersCanBeTaken(root: string, answersFile: string): Promise<void> {
  await assertWayToFile(answersFile);
  readFileOrNullSync(paperGitignoreFile(root));
}

/** The file the answers to the action whose work folder is named by `token` are written to. */
function answersFile(root: string, token: string): string {
  return path.join(actionWorkDir(token, null, root), WORK_ANSWERS);
}

/**
 * The `converse` action for `stage` in the paper at `root`. Its id and the
 * folder of its answers file are drawn from the questions and the assignment
 * they are about, so the same questions are the same action, and writes
 * nothing.
 */
export function converseFor(root: string, stage: Asked): ConverseAction {
  const questions = stage.kind === 'assignment' ? [ASSIGNMENT_QUESTION] : stage.waiting.map(asked);
  const digest = sha256(JSON.stringify({ stage: stage.kind, assignment: stage.kind === 'questions' ? sha256(stage.assignment) : null, questions }));
  return {
    type: 'converse',
    id: actionId(CONVERSE_ROLE, null, digest.slice(32, 40)),
    topic: 'intake',
    questions,
    answers_file: answersFile(path.resolve(root), digest.slice(0, 32)),
  };
}

/** The `converse` action the paper's intake is at, with the step it asks; null when the step is not one the user is asked. */
export function currentConverse(root: string): { action: ConverseAction; stage: Asked } | null {
  const stage = intakeStage(root);
  return stage.kind === 'clarify' ? null : { action: converseFor(root, stage), stage };
}

/**
 * Whether the plugin's guard would refuse the session the answers file in
 * this paper's folder, as guardRefusesWork asks it of a worker (store.ts): in
 * a paper kept in one of the unusual layouts it names. The guard is asked by
 * its own rule (hooks/guard-rules.ts), so the engine and the guard cannot
 * disagree. Reads no file of the paper's.
 */
export function guardRefusesAnswers(root: string): boolean {
  const file = answersFile(path.resolve(root), PROBE_TOKEN);
  return decide({ tool: 'write', caller: 'main', ...resolveToolPath(file), brief: false, ownFile: true }, guardPlace()).decision === 'deny';
}

// ---- the answers ----

type ConverseOutcome =
  | { kind: 'accepted'; already: false; counts: Record<string, number> }
  | { kind: 'refused'; code: SubmitRefusalCode; message: string };

const refused = (code: SubmitRefusalCode, message: string): ConverseOutcome => ({ kind: 'refused', code, message });

/** What a refusal of the answers says last: the action is as it was, and takes the file again. */
const TRY_AGAIN = 'Nothing was saved, and the action is still open: write the answers file again with every question answered, and hand it in again.';

/** Nothing of intake's own is printed by `submit`. Where intake would warn, it says so on stderr, as it does in a terminal. */
const quietIo: Io = { out: () => undefined, err: (text) => void process.stderr.write(text) };

/**
 * The answers in the file of the action `id`, taken in or refused. Only the
 * action the paper is at now takes answers: one that was handed out for
 * questions since answered or changed is superseded. Nothing is taken unless
 * every question of the action is answered and each answer is one `new`
 * would take. `projectRules` are the [project] settings the CLI tier owns,
 * which are written to config.toml if an earlier run kept them.
 */
export async function submitConverse(root: string, id: string, projectRules: ProjectSettingRules): Promise<ConverseOutcome> {
  return withLock(paperIntakePendingFile(root), async () => {
    const now = currentConverse(root);
    if (now === null || now.action.id !== id) {
      return refused('superseded', `this action is no longer current: the questions it asks are not the next step of the paper. ${ASK_AGAIN}`);
    }
    const { action, stage } = now;
    // Before ensurePaperGitignore, which writes: a way to the answers that cannot hold them is refused with nothing changed.
    await assertWayToFile(action.answers_file);
    // What the user wrote must not be left where git could take it: the folder it is in is out of git before it is read.
    await ensurePaperGitignore(root);
    const read = readAnswerFile(root, action.answers_file, ANSWERS_WORDS);
    if (!read.ok) return refused(read.code, `${read.message}.`);

    let parsed: unknown;
    try {
      parsed = JSON.parse(read.text);
    } catch {
      return refused('answers_refused', `the answers file does not hold JSON: its whole text must be one JSON object of question id to answer. ${TRY_AGAIN}`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return refused('answers_refused', `the answers file holds JSON that is not an object: it must be one JSON object of question id to answer. ${TRY_AGAIN}`);
    }
    const given = parsed as Record<string, unknown>;

    // Every question is answered, and nothing else is in the file. A key that is no question is counted, not named.
    const ids = action.questions.map((q) => q.id);
    const problems: string[] = [];
    const extra = Object.keys(given).filter((k) => !ids.includes(k)).length;
    if (extra > 0) problems.push(`it holds ${extra} ${extra === 1 ? 'key that is not a question' : 'keys that are not questions'} of this action`);
    const left = ids.filter((q) => given[q] === undefined);
    if (left.length > 0) problems.push(`it has no answer to ${left.join(', ')}`);
    const checked: Answers = {};
    let assignment = '';
    for (const q of ids.filter((x) => !left.includes(x))) {
      if (q === 'assignment') {
        const text = given[q];
        if (typeof text === 'string' && text.trim() !== '') assignment = text.trim();
        else problems.push('the assignment answer cannot be used: it must be the assignment, as text');
        continue;
      }
      const c = checkAnswer(q as QuestionId, given[q]);
      if (c.ok) checked[q as QuestionId] = c.value;
      else problems.push(`the ${q} answer cannot be used: ${c.plain ?? c.why}`);
    }
    if (problems.length > 0) return refused('answers_refused', `the answers were not taken: ${problems.join('; ')}. ${TRY_AGAIN}`);

    const counts = await apply(root, stage, assignment, checked, projectRules);
    // The answers are the paper's now, and the user's words do not stay in the work folder.
    await removePath(path.dirname(action.answers_file), { recursive: true });
    await recordAnswered(root, { id: action.id, topic: action.topic });
    return { kind: 'accepted', already: false, counts };
  });
}

/** Make the answers part of the paper, as `new` does; the counts `submit` prints. */
async function apply(root: string, stage: Asked, assignment: string, checked: Answers, projectRules: ProjectSettingRules): Promise<Record<string, number>> {
  if (stage.kind === 'assignment') {
    await keepStartingAssignment(root, assignment, resolvePaperMeta(root).name);
    const kept = readPending(root, null)?.answers ?? {};
    return { answered: 1, open: QUESTION_IDS.filter((q) => kept[q] === undefined).length };
  }
  // The answers kept for this assignment by an earlier run stand, and the ones just given are added.
  const answers: Answers = { ...readPending(root, stage.assignment)?.answers, ...checked };
  const settings = readKeptSettings(root);
  await saveIntake(root, { answers, settings, projectRules, piiRedact: resolvePiiRedact(root, settings.pii_redaction), keepsPaper: false }, quietIo);
  return { answered: Object.keys(checked).length, open: 0 };
}
