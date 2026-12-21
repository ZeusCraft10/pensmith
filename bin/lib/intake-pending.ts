// bin/lib/intake-pending.ts — what an intake that has not finished keeps: .paper/INTAKE.pending.json.
//
// `pensmith new` keeps the options it was given, the questions the clarifier
// worded and the answers given so far, so that the run that goes on (a later
// `new`, or the conversation inside Claude Code) sends only what is still
// open. The file is in the user's folder, so every read of it checks again
// what it holds.

import { atomicWriteFile, readFileOrNullSync } from './atomic-write.js';
import { buildQuestions, checkAnswer, QUESTION_IDS, readAssignment, splitThesis, withoutThesisMark, type ClarifierAnswer, type Question, type QuestionId } from './intake-record.js';
import { paperIntakePendingFile } from './paths.js';
import { sha256 } from './verify/verification-record.js';

export type Answers = Partial<Record<QuestionId, string | number>>;

/**
 * The options of a run besides its answers. They shape what is kept (the
 * assignment, its redaction) and what intake saves when it completes, so an
 * answering run that leaves them out must not lose them.
 *
 * Any other string entry is a setting the CLI took (see `ProjectSettingRules`).
 * The file is in the user's folder, so it is kept only if it is a plain word
 * under a plain name, and it reaches config.toml only through the rules.
 */
export interface RunSettings {
  pii_redaction?: boolean;
  style_samples?: string;
  [project: string]: string | boolean | undefined;
}

/**
 * The settings of config.toml's [project] table that the CLI tier owns, each
 * with the values it takes. The library names none of them: the verb that
 * took a setting, and `submit`, hand the rules in, and intake writes only what
 * they allow. A caller that hands in none writes none.
 */
export type ProjectSettingRules = Readonly<Record<string, readonly string[]>>;

/** Settings the intake treats itself, so they are not entries kept as they came. */
const OWN_SETTINGS: ReadonlySet<string> = new Set(['pii_redaction', 'style_samples', 'citation_style']);
const SETTING_KEY = /^[a-z][a-z0-9_]{0,31}$/;
const SETTING_VALUE = /^[a-z][a-z0-9_-]{0,31}$/;

/** The entries among the settings that can be kept for the CLI's rules: plain words under plain names, none that intake sets itself. */
function plainEntries(settings: RunSettings): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (OWN_SETTINGS.has(k) || !SETTING_KEY.test(k)) continue;
    if (typeof v === 'string' && SETTING_VALUE.test(v)) out[k] = v;
  }
  return out;
}

/** The [project] entries `settings` gives that `rules` allow: a setting they name, with a value they list. */
export function projectEntries(settings: RunSettings, rules: ProjectSettingRules): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, values] of Object.entries(rules)) {
    const v = settings[name];
    if (typeof v === 'string' && values.includes(v)) out[name] = v;
  }
  return out;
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
export function readKeptSettings(cwd: string): RunSettings {
  const v = readPendingJson(cwd)?.['settings'];
  if (v === null || typeof v !== 'object') return {};
  const s = v as Record<string, unknown>;
  const out: RunSettings = plainEntries(s as RunSettings);
  if (typeof s['pii_redaction'] === 'boolean') out.pii_redaction = s['pii_redaction'];
  if (typeof s['style_samples'] === 'string' && s['style_samples'].trim()) out.style_samples = s['style_samples'].trim();
  return out;
}

export interface Pending {
  /** The questions kept for this assignment; null when none were (the run before had no assignment). */
  questions: Question[] | null;
  answers: Answers;
}

/**
 * The key the answers are kept under: the assignment without its thesis, so a
 * thesis added or changed later keeps them. null while there is no assignment
 * text besides a thesis.
 */
export function answersKey(assignment: string): string | null {
  const { base } = splitThesis(assignment);
  return base ? sha256(base) : null;
}

/** The question `v` is when it is one of the six as pensmith keeps it. The file is in the user's folder, so each entry is checked again. */
function keptQuestion(v: unknown): Question | null {
  if (v === null || typeof v !== 'object') return null;
  const q = v as Record<string, unknown>;
  const id = QUESTION_IDS.find((x) => x === q['id']);
  if (id === undefined || typeof q['question'] !== 'string' || typeof q['suggested'] !== 'string') return null;
  const options = Array.isArray(q['options']) && q['options'].every((o) => typeof o === 'string') ? { options: q['options'] as string[] } : {};
  return { id, question: q['question'], suggested: q['suggested'], ...options };
}

/** The six questions among the entries `v` holds, one for each, in order; null when one of them is missing or unusable. An entry that is no question is left out. */
function keptQuestions(v: unknown): Question[] | null {
  if (!Array.isArray(v)) return null;
  const found = v.map(keptQuestion).filter((q): q is Question => q !== null);
  const six = QUESTION_IDS.map((id) => found.find((q) => q.id === id));
  return six.every((q): q is Question => q !== undefined) ? six : null;
}

/**
 * What an earlier run kept for `assignment` (null: no assignment yet), or null
 * (none, another assignment, or a file pensmith cannot use). The questions are
 * reused only for the same assignment and thesis. The answers count for the
 * same assignment whatever its thesis, and answers kept by a run that had no
 * assignment yet count for the one given next.
 */
export function readPending(cwd: string, assignment: string | null): Pending | null {
  const v = readPendingJson(cwd);
  if (v === null) return null;
  const questions = assignment !== null && v['assignment_sha256'] === sha256(assignment) ? keptQuestions(v['questions']) : null;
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

export async function writePending(
  cwd: string,
  kept: { assignment_sha256?: string; answers_key?: string | null; questions?: Question[]; answers: Answers; settings: RunSettings },
): Promise<void> {
  await atomicWriteFile(paperIntakePendingFile(cwd), JSON.stringify(kept, null, 2) + '\n');
}

/**
 * Keep the questions to ask about the assignment kept in PROJECT.md: worded
 * by the clarifier's answer, or, with none (`null`: no model ran, or none of
 * its answers could be used), as pensmith words them, with no suggestion but
 * the topic read from the assignment. The answers and options kept so far stay.
 * Returns the questions.
 */
export async function keepQuestions(cwd: string, clarifier: ClarifierAnswer | null): Promise<Question[]> {
  const assignment = readAssignment(cwd);
  if (assignment === null) throw new Error('the questions are kept for the assignment in PROJECT.md, and none is kept');
  const questions = buildQuestions(withoutThesisMark(assignment), clarifier);
  await writePending(cwd, {
    assignment_sha256: sha256(assignment),
    answers_key: answersKey(assignment),
    questions,
    answers: readPending(cwd, assignment)?.answers ?? {},
    settings: readKeptSettings(cwd),
  });
  return questions;
}
