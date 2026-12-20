// bin/lib/actions/submit.ts — take the answer to an agent action, or refuse it.
//
// Text a model wrote becomes part of the paper here and nowhere else. The
// checks run in one order, and each is what stood in its place when the
// engine called the model itself:
//
//   1. The action. Its record exists and is open. An accepted one answers
//      "already" and changes nothing; a closed one takes no answer.
//   2. Still current. The role reads the paper again: its refusals still
//      pass, what the prompt was made from still has the recorded hashes, and
//      the first attempt's prompt rendered now is the one it was issued with.
//      Otherwise the action is superseded and its answer is dropped unread.
//   3. The brief is the file the engine wrote.
//   4. The file. The answer is at the recorded path, a real file reached
//      through no link, not empty, at most 2 MiB, and UTF-8.
//   5. The envelope. The whole text is one JSON object, parsed as it stands;
//      its `action` is this id and its `nonce` hashes to the recorded one.
//      A worker's `error` is a failed attempt.
//   6. `result` passes the role's schema.
//   7. `result` passes the role's own checks, against the paper as read in 2.
//   8. `result` repeats nothing only the engine and the worker know: the id,
//      the nonce, the work folder, the brief's path, the output's path.
//
// A failure in 1 to 4 uses up nothing: no answer was judged. A failure in 5
// to 8 is a refused answer. While attempts remain, the next one is issued: a
// new brief with the first prompt, the refused answer as data and its
// problems, under a new nonce, answered in a new file. When none remain the
// action has failed, and what issuing changed in the paper is put back.
//
// Nothing a model wrote is ever returned for printing as it is: a problem may
// quote the answer, so the problems go to the record and into the next brief,
// and the caller is given them only to count (or, in a terminal run of its
// own, to show its user).

import { lstatSync } from 'node:fs';
import path from 'node:path';
import { PaperLinkError, readFileGuardedSync, removePath } from '../atomic-write.js';
import { deepEqual } from '../deep-equal.js';
import { paperDir, realPath } from '../paths.js';
import { checkModelJson } from '../schemas/model-json.js';
import { sha256 } from '../verify/verification-record.js';
import { repairPrompt } from './brief.js';
import { roleNamed, type Role } from './roles.js';
import {
  bindingOf,
  briefFile,
  briefIntact,
  endAction,
  outputFile,
  readActionRecord,
  recordFile,
  requestOf,
  traced,
  withActionLock,
  workDir,
  writeActionRecord,
  writeAttempt,
  type ActionRecord,
} from './store.js';
import { recordResult } from './trace.js';

/** The largest answer file that is read. */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

export type SubmitRefusalCode =
  | 'unknown_action'
  | 'closed'
  | 'superseded'
  | 'brief_changed'
  | 'output_missing'
  | 'output_link'
  | 'output_not_file'
  | 'output_empty'
  | 'output_too_large'
  | 'output_not_utf8';

export type SubmitOutcome =
  /** The answer is part of the paper. `counts` is what the role says of it (a draft: how many gaps). */
  | { kind: 'accepted'; already: false; counts: Record<string, number> }
  /** It was accepted before, and nothing was done now. */
  | { kind: 'accepted'; already: true }
  /** The answer was refused and a further attempt is issued. `problems` may quote the answer. */
  | { kind: 'repair'; problems: string[] }
  /** The answer was refused and no attempt remains. `report` is the record, which holds every attempt's problems. */
  | { kind: 'failed'; problems: string[]; report: string }
  /** No answer was judged. `message` is the engine's own words and names no path. */
  | { kind: 'refused'; code: SubmitRefusalCode; message: string };

const refused = (code: SubmitRefusalCode, message: string): SubmitOutcome => ({ kind: 'refused', code, message });

/** The way on `submit` names after a refusal; it means nothing to a terminal's `write`, which strips it. */
export const ASK_AGAIN = 'Ask for the next action again.';

/** A refusal's message as a terminal's own verb says it: without the way on that `submit` names. */
export const withoutAskAgain = (message: string): string => (message.endsWith(ASK_AGAIN) ? message.slice(0, -ASK_AGAIN.length).trimEnd() : message);

// ---- step 4: the file ----

type OutputRead = { ok: true; bytes: Buffer; text: string } | { ok: false; code: SubmitRefusalCode; message: string };

/**
 * The answer file of the current attempt of `record`, read whole. These
 * checks stand where a provider's empty or cut-off reply was refused.
 */
export function readOutput(paperRoot: string, record: ActionRecord): OutputRead {
  const output = outputFile(paperRoot, record);
  const no = (code: SubmitRefusalCode, message: string): OutputRead => ({ ok: false, code, message });
  const LINK = 'the output file of this action is a link, or is reached through one; an answer is taken only from a file written in the action\'s own folder';
  let stat;
  try {
    stat = lstatSync(output);
  } catch {
    return no('output_missing', 'the answer to this action is not written yet: its output file is not there');
  }
  if (stat.isSymbolicLink()) return no('output_link', LINK);
  if (!stat.isFile()) return no('output_not_file', 'the output path of this action is not a file');
  // No link anywhere between the paper's folder and the file either.
  const paper = paperDir(paperRoot);
  if (realPath(output) !== path.join(realPath(paper), path.relative(paper, output))) return no('output_link', LINK);
  // Empty when looked at is refused without opening it: a worker may still be writing it.
  if (stat.size === 0) return no('output_empty', 'the output file of this action is empty');
  const TOO_LARGE = 'the output file of this action is larger than 2 MiB, which no answer is';
  if (stat.size > MAX_OUTPUT_BYTES) return no('output_too_large', TOO_LARGE);
  let bytes: Buffer;
  try {
    bytes = readFileGuardedSync(output);
  } catch (e) {
    if (e instanceof PaperLinkError) return no('output_link', LINK);
    return no('output_missing', 'the output file of this action cannot be read');
  }
  if (bytes.length === 0) return no('output_empty', 'the output file of this action is empty');
  if (bytes.length > MAX_OUTPUT_BYTES) return no('output_too_large', TOO_LARGE);
  try {
    // The bytes as they are: a byte-order mark is not dropped, and the JSON parser then refuses it.
    return { ok: true, bytes, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return no('output_not_utf8', 'the output file of this action is not UTF-8 text');
  }
}

// ---- steps 5 to 8: the answer ----

/** Every string anywhere in `value`. */
function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => [k, ...stringsIn(v)]);
  return [];
}

/** What only the engine and the worker of one attempt know, and no answer may repeat. */
function secretsOf(paperRoot: string, record: ActionRecord, nonce: string | null): string[] {
  const paths = [workDir(paperRoot, record), briefFile(paperRoot, record), outputFile(paperRoot, record)];
  return [
    record.id,
    record.token,
    ...(nonce === null ? [] : [nonce]),
    // A path is the same path with either slash.
    ...paths.flatMap((p) => [p, p.split(path.sep).join('/')]),
  ];
}

/**
 * `text` with none of `secrets` left in it, nor the attempt's nonce where it
 * was not known to be one: text that is kept (a problem, a refused answer
 * shown to the next attempt) must not carry them on.
 */
function scrubbed(text: string, secrets: readonly string[], record: ActionRecord): string {
  let out = text;
  // Longest first, so a path goes before the token inside it.
  for (const s of [...secrets].sort((a, b) => b.length - a.length)) out = out.split(s).join('[removed]');
  return out.replace(/[0-9a-f]{32}/g, (run) => (sha256(run) === record.nonce_sha256 ? '[removed]' : run));
}

interface Judged {
  /** The checked `result`, when there is no problem. */
  value?: unknown;
  problems: string[];
  /** The refused answer as the next attempt is shown it. */
  shown: string;
}

/**
 * Deeper than any answer a role asks for, and far shallower than what the
 * schema or JSON.stringify can walk before the stack runs out.
 */
const MAX_ANSWER_DEPTH = 256;

/** Whether `value` holds arrays or objects nested more than `limit` deep. Walked with a list, not by recursion, so any depth is safe. */
function nestedDeeperThan(value: unknown, limit: number): boolean {
  const stack: Array<[unknown, number]> = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (v === null || typeof v !== 'object') continue;
    if (depth >= limit) return true;
    for (const child of Object.values(v)) stack.push([child, depth + 1]);
  }
  return false;
}

/** Steps 5 to 8 for the answer `text` to `record` of `role`, with the role's `context` as read from the paper now. */
function judge(role: Role, paperRoot: string, record: ActionRecord, context: unknown, text: string): Judged {
  const fail = (problems: string | readonly string[], shown: string = text, nonce: string | null = null): Judged => {
    const secrets = secretsOf(paperRoot, record, nonce);
    const clean = (s: string): string => scrubbed(s, secrets, record);
    return { problems: (typeof problems === 'string' ? [problems] : problems).map(clean), shown: clean(shown) };
  };

  // 5. The envelope: parsed as it stands, nothing stripped or repaired first.
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return fail('the output file does not hold JSON: its whole text must be one JSON object, with nothing before or after it');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return fail('the output file holds JSON that is not an object: it must be the one object the brief describes');
  }
  // JSON nested thousands of levels deep parses, and nothing can then walk
  // it: not the schema, and not the code that shows it to the next attempt.
  // It is an answer that is not the one asked for, like any other. It is told
  // apart before anything walks it, so a fault of the engine is never taken
  // for one.
  if (nestedDeeperThan(parsed, MAX_ANSWER_DEPTH)) {
    return fail(
      'the output file holds JSON that is nested too deeply to be read: "result" must be the one object the instructions ask for',
      '(The answer is not shown: it is nested too deeply to be read.)',
    );
  }
  const envelope = parsed as Record<string, unknown>;
  // The refused answer as the next attempt is shown it: worked out only for an answer that is refused.
  const shown = (): string => ('result' in envelope ? JSON.stringify(envelope['result'], null, 2) : text);
  if (envelope['action'] !== record.id) return fail('its "action" is not the id of this action', shown());
  const nonce = envelope['nonce'];
  if (typeof nonce !== 'string' || sha256(nonce) !== record.nonce_sha256) {
    return fail('its "nonce" is not the one the brief of this attempt gives', shown());
  }
  if ('error' in envelope) {
    const said = String(typeof envelope['error'] === 'string' ? envelope['error'] : JSON.stringify(envelope['error'])).replace(/\s+/g, ' ').trim().slice(0, 200);
    return fail(`the worker answered that it could not do the task: "${said}"`, shown(), nonce);
  }
  if (!('result' in envelope)) return fail('it has no "result"', shown(), nonce);
  if (Object.keys(envelope).some((k) => !['action', 'nonce', 'result'].includes(k))) {
    return fail('it holds a member other than "action", "nonce" and "result"', shown(), nonce);
  }

  // 6. The schema, on the parsed value.
  const checked = checkModelJson(role.schema, envelope['result']);
  if (!checked.ok) return fail(checked.problems, shown(), nonce);

  // 7. The role's own checks, and 8. no echo.
  const problems = role.problems(checked.value, context);
  const secrets = secretsOf(paperRoot, record, nonce);
  const strings = stringsIn(checked.value);
  if (secrets.some((s) => strings.some((str) => str.includes(s)))) {
    problems.push('it repeats the id of this action, its nonce or one of its file paths; the answer is the work that was asked for and nothing else');
  }
  return problems.length > 0 ? fail(problems, shown(), nonce) : { value: checked.value, problems: [], shown: '' };
}

// ---- submit ----

/**
 * Take the answer written for the action `id` of the paper at `paperRoot`.
 * Two calls for one action run one after the other, and only the first can
 * apply.
 */
export async function submitAction(paperRoot: string, id: string): Promise<SubmitOutcome> {
  const root = path.resolve(paperRoot);
  const UNKNOWN = refused('unknown_action', `no action has this id. ${ASK_AGAIN}`);
  const found = readActionRecord(root, id);
  if (found === null) return UNKNOWN;

  return withActionLock(root, found, async (): Promise<SubmitOutcome> => {
    // 1. The action, read again now that no one else can change it.
    const record = readActionRecord(root, id);
    if (record === null) return UNKNOWN;
    if (record.status === 'accepted') return { kind: 'accepted', already: true };
    const role = roleNamed(record.role);
    if (record.status !== 'open' || role === null) {
      const how = record.status === 'failed' ? 'its attempts are used up' : record.status === 'superseded' ? 'the paper changed after it was issued' : 'its role is not one this version has';
      return refused('closed', `this action is closed (${how}), and takes no answer. ${ASK_AGAIN}`);
    }
    const request = requestOf(record);

    // 2. Still current.
    const prepared = await role.prepare(root, request);
    if (!prepared.ok || !deepEqual(bindingOf(prepared.prepared), record.binding)) {
      await endAction(root, record, role, 'superseded');
      return refused('superseded', `this action is no longer current: what it was made from changed after it was issued, so its answer was not used. ${ASK_AGAIN}`);
    }

    // 3. The brief.
    if (!briefIntact(root, record)) {
      return refused('brief_changed', `the brief of this action was changed after it was issued, or is gone, so no answer to it is taken. ${ASK_AGAIN}`);
    }

    // 4. The file.
    const output = readOutput(root, record);
    if (!output.ok) return refused(output.code, `${output.message}.`);

    // 5 to 8. The answer.
    const judged = judge(role, root, record, prepared.prepared.context, output.text);
    if (judged.problems.length > 0) {
      const problems = judged.problems;
      const refusedSoFar = [...record.refused, { attempt: record.attempt, problems }];
      if (record.attempt < record.max_attempts) {
        // The next attempt asks the first question again, with this answer and what was wrong with it.
        const prompt = repairPrompt(prepared.prepared.prompt, judged.shown, problems, role.noun);
        await writeActionRecord(root, { ...record, ...(await writeAttempt(root, record, record.attempt + 1, prompt)), refused: refusedSoFar });
        await removePath(outputFile(root, record));
        await recordResult(root, { event: 'refused', ...traced(record), problems: problems.length, next: 'repair' });
        return { kind: 'repair', problems };
      }
      await endAction(root, record, role, 'failed', { refused: refusedSoFar }, { problems: problems.length, next: 'stop' });
      // Work that goes on without its answer keeps what it goes on from.
      await role.exhausted?.(root, request, prepared.prepared.context);
      return { kind: 'failed', problems, report: recordFile(root, record) };
    }

    // 10. Apply, and 11. close.
    const counts = await role.apply(root, request, judged.value, prepared.prepared.context);
    await endAction(root, record, role, 'accepted', { output_sha256: sha256(output.bytes) }, { prompt_sha256: record.prompt_sha256 });
    return { kind: 'accepted', already: false, counts };
  });
}
