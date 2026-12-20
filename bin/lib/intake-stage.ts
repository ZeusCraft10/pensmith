// bin/lib/intake-stage.ts — where an intake stands, and what it asks next.
//
// Intake is four steps (bin/cli/intake.ts): the assignment, the clarifier's
// suggestions, the six questions, and the save. A terminal runs them in one
// go, asking at its prompt. Inside Claude Code the action stream hands each
// one out in turn, and between two of its steps the paper holds only what
// the earlier steps kept (PROJECT.md, INTAKE.pending.json), so which step is
// next is worked out from those files, and from nothing else, in this file.
// The resolver, the clarifier's role and the terminal's look-ahead all ask it
// and so cannot differ.
//
//   nothing kept, no assignment file    assignment   the one question, answered in conversation
//   an assignment file, nothing kept    clarify      the clarifier reads the file and keeps it
//   assignment kept, no questions       clarify      the clarifier words the six questions
//   assignment and questions kept       questions    the questions still unanswered
//
// `clarify` is also what is said when the clarifier's own role is to decide
// that nothing can be asked (the intake is saved, every answer is kept, the
// assignment file cannot be read): it refuses in words of its own, so a
// stop explains it.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { presetCounterargument, QUESTION_IDS, readAssignment, type Question, type QuestionId } from './intake-record.js';
import { readKeptSettings, readPending, type Answers, type Pending } from './intake-pending.js';
import { findAssignmentFile, IntakeInputError, readAssignmentFile, resolvePiiRedact, storedForm } from './intake-request.js';
import { paperIntakeFile } from './paths.js';

/** Whether the clarifier would be asked: an answer is still missing, and no questions are kept for the assignment. */
export function clarifierNeeded(kept: Pending | null, given: Answers): boolean {
  return QUESTION_IDS.some((id) => given[id] === undefined && kept?.answers[id] === undefined) && !kept?.questions;
}

/** The step intake comes to. */
export type IntakeStage =
  | { kind: 'assignment' }
  | { kind: 'clarify' }
  | {
      kind: 'questions';
      /** The assignment as stored; what the questions are kept for. */
      assignment: string;
      /** The questions still to answer, in the order they are asked. */
      waiting: Question[];
    };

/** The questions of `pending` that have no answer yet, with the counterargument default of a discipline that is known. */
function unanswered(pending: Pending & { questions: Question[] }): Question[] {
  const discipline = pending.answers['discipline'];
  return pending.questions
    .filter((q) => !(QUESTION_IDS as readonly string[]).includes(q.id) || pending.answers[q.id as QuestionId] === undefined)
    .map((q) => (q.id === 'counterargument' && !q.suggested && typeof discipline === 'string' ? { ...q, suggested: presetCounterargument(discipline) } : q));
}

/** Which step of intake the paper at `root` is at. Reads the files intake keeps; writes nothing. */
export function intakeStage(root: string): IntakeStage {
  // A saved intake, or one whose answers are all kept, is the clarifier's to refuse in its own words.
  if (existsSync(paperIntakeFile(root))) return { kind: 'clarify' };
  const assignment = readAssignment(root);
  if (assignment === null) {
    try {
      return findAssignmentFile(root) === null ? { kind: 'assignment' } : { kind: 'clarify' };
    } catch (e) {
      if (e instanceof IntakeInputError) return { kind: 'clarify' };
      throw e;
    }
  }
  const pending = readPending(root, assignment);
  if (!pending?.questions) return { kind: 'clarify' };
  const waiting = unanswered({ ...pending, questions: pending.questions });
  return waiting.length === 0 ? { kind: 'clarify' } : { kind: 'questions', assignment, waiting };
}

/** What the clarifier is asked about, or why it is not asked. */
export type ClarifierSource =
  | {
      ok: true;
      /** The assignment as stored. */
      assignment: string;
      /** The raw text of an assignment file that is not kept yet: issuing the action keeps it. */
      keep: string | null;
      /** That file, relative to the paper's folder; null when the assignment is the one PROJECT.md holds. */
      from: string | null;
    }
  | { ok: false; code: ClarifierRefusalCode; reason: string };

/** Why the clarifier is not asked. */
export type ClarifierRefusalCode = 'intake_saved' | 'no_assignment' | 'assignment_unreadable' | 'questions_kept' | 'nothing_to_ask';

/**
 * The assignment the clarifier is asked about, read as intake would read it:
 * the one kept in PROJECT.md or, when none is, the file in the folder (read
 * here, kept when the action is issued). `reason` is written for a terminal.
 */
export async function clarifierSource(root: string): Promise<ClarifierSource> {
  const no = (code: ClarifierRefusalCode, reason: string): ClarifierSource => ({ ok: false, code, reason });
  if (existsSync(paperIntakeFile(root))) return no('intake_saved', 'the intake is already saved for this paper.');
  const kept = readAssignment(root);
  if (kept !== null) {
    const pending = readPending(root, kept);
    if (!QUESTION_IDS.some((id) => pending?.answers[id] === undefined)) return no('nothing_to_ask', 'every answer to the intake questions is already kept.');
    if (!clarifierNeeded(pending, {})) return no('questions_kept', 'the intake questions are already kept for this assignment.');
    return { ok: true, assignment: kept, keep: null, from: null };
  }
  let file: string | null;
  try {
    file = findAssignmentFile(root);
  } catch (e) {
    if (e instanceof IntakeInputError) return no('assignment_unreadable', e.message);
    throw e;
  }
  if (file === null) return no('no_assignment', 'there is no assignment to ask about yet.');
  let text: string;
  try {
    text = (await readAssignmentFile(file)).trim();
  } catch (e) {
    return no('assignment_unreadable', `the assignment file cannot be read: ${(e as Error).message}`);
  }
  if (text === '') return no('assignment_unreadable', 'the assignment file holds no text.');
  const piiRedact = resolvePiiRedact(root, readKeptSettings(root).pii_redaction);
  return { ok: true, assignment: storedForm(text, piiRedact), keep: text, from: path.relative(root, file).split(path.sep).join('/') };
}
