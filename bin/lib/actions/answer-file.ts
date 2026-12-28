// bin/lib/actions/answer-file.ts — read the file an answer was written to, or say why it is no answer.
//
// Two kinds of answer come back in a file the engine named: a worker's answer
// to an agent action (OUTPUT.json) and a user's answers to the questions of a
// `converse` action (ANSWERS.json). Either is read the same way and by the same
// checks, before any word of it is looked at: a real file reached through no
// link, not empty, at most 2 MiB, and UTF-8. Only the words of the refusal
// differ, since the first is a model's output and the second the user's own.

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { PaperLinkError, readFileGuardedSync } from '../atomic-write.js';
import { paperDir, realPath } from '../paths.js';

/** The largest answer file that is read. */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export type SubmitRefusalCode =
  | 'unknown_action'
  | 'closed'
  | 'superseded'
  | 'brief_changed'
  | 'output_missing'
  | 'output_unreadable'
  | 'output_link'
  | 'output_not_file'
  | 'output_empty'
  | 'output_too_large'
  | 'output_not_utf8'
  /** Answers to a `converse` action that cannot be used (a question left out, an answer refused, a key that is no question). */
  | 'answers_refused';

/** The way on `submit` names after a refusal; it means nothing to a terminal's `write`, which strips it. */
export const ASK_AGAIN = 'Ask for the next action again.';

/** A refusal's message as a terminal's own verb says it: without the way on that `submit` names. */
export const withoutAskAgain = (message: string): string => (message.endsWith(ASK_AGAIN) ? message.slice(0, -ASK_AGAIN.length).trimEnd() : message);

export type OutputRead = { ok: true; bytes: Buffer; text: string } | { ok: false; code: SubmitRefusalCode; message: string };

/** What each way a file can be no answer is called. */
export interface FileWords {
  missing: string;
  link: string;
  notFile: string;
  empty: string;
  tooLarge: string;
  unreadable: string;
  notUtf8: string;
}

/** A worker's answer to an agent action. */
export const OUTPUT_WORDS: FileWords = {
  missing: 'the answer to this action is not written yet: its output file is not there',
  link: 'the output file of this action is a link, or is reached through one; an answer is taken only from a file written in the action\'s own folder',
  notFile: 'the output path of this action is not a file',
  empty: 'the output file of this action is empty',
  tooLarge: 'the output file of this action is larger than 2 MiB, which no answer is',
  unreadable: 'the output file of this action cannot be read',
  notUtf8: 'the output file of this action is not UTF-8 text',
};

/** The user's answers to a `converse` action. */
export const ANSWERS_WORDS: FileWords = {
  missing: 'your answers are not written yet: the answers file is not there',
  link: 'the answers file is a link, or is reached through one; answers are taken only from a file written in the action\'s own folder',
  notFile: 'the answers path is not a file',
  empty: 'the answers file is empty',
  tooLarge: 'the answers file is larger than 2 MiB, which no answers are',
  unreadable: 'the answers file cannot be read',
  notUtf8: 'the answers file is not UTF-8 text',
};

/**
 * The file `file` of the paper at `paperRoot`, read whole. These checks stand
 * where a provider's empty or cut-off reply was refused.
 */
export function readAnswerFile(paperRoot: string, file: string, words: FileWords): OutputRead {
  const no = (code: SubmitRefusalCode, message: string): OutputRead => ({ ok: false, code, message });
  let stat;
  try {
    stat = lstatSync(file);
  } catch {
    return no('output_missing', words.missing);
  }
  if (stat.isSymbolicLink()) return no('output_link', words.link);
  if (!stat.isFile()) return no('output_not_file', words.notFile);
  // No link anywhere between the paper's folder and the file either.
  const paper = paperDir(paperRoot);
  if (realPath(file) !== path.join(realPath(paper), path.relative(paper, file))) return no('output_link', words.link);
  // Empty when looked at is refused without opening it: a worker may still be writing it.
  if (stat.size === 0) return no('output_empty', words.empty);
  if (stat.size > MAX_OUTPUT_BYTES) return no('output_too_large', words.tooLarge);
  let bytes: Buffer;
  try {
    bytes = readFileGuardedSync(file);
  } catch (e) {
    if (e instanceof PaperLinkError) return no('output_link', words.link);
    return no('output_unreadable', words.unreadable);
  }
  if (bytes.length === 0) return no('output_empty', words.empty);
  if (bytes.length > MAX_OUTPUT_BYTES) return no('output_too_large', words.tooLarge);
  try {
    // The bytes as they are: a byte-order mark is not dropped, and the JSON parser then refuses it.
    return { ok: true, bytes, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return no('output_not_utf8', words.notUtf8);
  }
}
