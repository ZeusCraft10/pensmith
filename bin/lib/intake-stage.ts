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
// assignment file cannot be read): it carries the `refusal`, so a stop
// explains it in words of its own, and the clarifier's role (clarifierSource)
// reads the reason off the same decision.

import { existsSync } from 'node:fs';
import { QUESTION_IDS, readAssignment, withCounterargumentDefault, type Question, type QuestionId } from './intake-record.js';
import { readKeptSettings, readPending, type Answers, type Pending } from './intake-pending.js';
import { findAssignmentFile, IntakeInputError, readAssignmentFile, resolvePiiRedact, storedForm } from './intake-request.js';
import { paperIntakeFile } from './paths.js';

/** Whether the clarifier would be asked: an answer is still missing, and no questions are kept for the assignment. */
export function clarifierNeeded(kept: Pending | null, given: Answers): boolean {
  return QUESTION_IDS.some((id) => given[id] === undefined && kept?.answers[id] === undefined) && !kept?.questions;
}

/** Why the clarifier is not asked. */
export type ClarifierRefusalCode = 'intake_saved' | 'no_assignment' | 'assignment_unreadable' | 'questions_kept' | 'nothing_to_ask';

/** Why the clarifier is not asked, with the reason as it is told to a terminal. */
export interface ClarifierRefusal {
  code: ClarifierRefusalCode;
  reason: string;
}

/** What the clarifier is asked about: the assignment PROJECT.md keeps, or the file in the folder, which is kept when the action is issued. */
export type ClarifierReads = { assignment: string } | { file: string };

/** The step intake comes to. */
export type IntakeStage =
  | { kind: 'assignment' }
  /** The clarifier's step, which cannot be taken: `refusal` is why. */
  | { kind: 'clarify'; refusal: ClarifierRefusal; reads?: undefined }
  /** The clarifier's step, which can be taken: `reads` is what it is asked about. */
  | { kind: 'clarify'; refusal: null; reads: ClarifierReads }
  | {
      kind: 'questions';
      /** The assignment as stored; what the questions are kept for. */
      assignment: string;
      /** The questions still to answer, in the order they are asked. */
      waiting: Question[];
    };

/** The clarifier's step, which it refuses for `code`. */
const refused = (code: ClarifierRefusalCode, reason: string): IntakeStage => ({ kind: 'clarify', refusal: { code, reason } });

/** The clarifier's step, taken on `reads`. */
const asks = (reads: ClarifierReads): IntakeStage => ({ kind: 'clarify', refusal: null, reads });

/** The questions that have no answer yet, with the counterargument default of a discipline that is known. */
function unanswered(questions: Question[], answers: Answers): Question[] {
  return withCounterargumentDefault(
    questions.filter((q) => answers[q.id as QuestionId] === undefined),
    answers['discipline'],
  );
}

/** Which step of intake the paper at `root` is at. Reads the files intake keeps; writes nothing. */
export function intakeStage(root: string): IntakeStage {
  // A saved intake, or one whose answers are all kept, is the clarifier's to refuse in its own words.
  if (existsSync(paperIntakeFile(root))) return refused('intake_saved', 'the intake is already saved for this paper.');
  const assignment = readAssignment(root);
  if (assignment === null) {
    try {
      const file = findAssignmentFile(root);
      if (file !== null) return asks({ file });
      // What a run with no assignment kept counts for the assignment given next, and `submit` reads it then: a pipe or a
      // link there is refused now, not after the question was asked and the answer written.
      readPending(root, null);
      return { kind: 'assignment' };
    } catch (e) {
      if (e instanceof IntakeInputError) return refused('assignment_unreadable', e.message);
      throw e;
    }
  }
  const pending = readPending(root, assignment);
  if (QUESTION_IDS.every((id) => pending?.answers[id] !== undefined)) return refused('nothing_to_ask', 'every answer to the intake questions is already kept.');
  if (!pending?.questions) return asks({ assignment });
  // Kept questions are the six, one for each, and an answer is missing, so one of them is still waiting.
  return { kind: 'questions', assignment, waiting: unanswered(pending.questions, pending.answers) };
}

/** What the clarifier is asked about, or why it is not asked. */
export type ClarifierSource =
  | {
      ok: true;
      /** The assignment as stored. */
      assignment: string;
      /** The assignment file in the folder, with its raw text, which issuing the action keeps; null when PROJECT.md already holds the assignment. */
      file: { path: string; text: string } | null;
    }
  | ({ ok: false } & ClarifierRefusal);

/**
 * The assignment the clarifier is asked about, read as intake would read it:
 * the one kept in PROJECT.md or, when none is, the file in the folder (read
 * here, kept when the action is issued). Whether it is asked at all is
 * intakeStage's decision; `reason` is written for a terminal.
 */
export async function clarifierSource(root: string): Promise<ClarifierSource> {
  const no = (code: ClarifierRefusalCode, reason: string): ClarifierSource => ({ ok: false, code, reason });
  const stage = intakeStage(root);
  if (stage.kind === 'assignment') return no('no_assignment', 'there is no assignment to ask about yet.');
  if (stage.kind === 'questions') return no('questions_kept', 'the intake questions are already kept for this assignment.');
  if (stage.refusal !== null) return no(stage.refusal.code, stage.refusal.reason);
  if ('assignment' in stage.reads) return { ok: true, assignment: stage.reads.assignment, file: null };
  const file = stage.reads.file;
  let text: string;
  try {
    text = (await readAssignmentFile(file)).trim();
  } catch (e) {
    return no('assignment_unreadable', `the assignment file cannot be read: ${(e as Error).message}`);
  }
  if (text === '') return no('assignment_unreadable', 'the assignment file holds no text.');
  const piiRedact = resolvePiiRedact(root, readKeptSettings(root).pii_redaction);
  return { ok: true, assignment: storedForm(text, piiRedact), file: { path: file, text } };
}
