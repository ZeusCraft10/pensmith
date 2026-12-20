// bin/lib/actions/store.ts — the engine's records of the agent actions it issued.
//
// Issuing an agent action makes two things, both under the name of the
// section the action is for (or `paper`), so that one section's work never
// sits among another's:
//
//   .paper/work/sections/<NN-slug>/<token>/BRIEF.md     what the model reads
//   .paper/actions/sections/<NN-slug>/<id>.json         what the engine remembers
//
// The record is what an answer is later held to. It keeps the hash of the
// brief, the hash of the prompt, the hashes of what the prompt was made from
// and of the first attempt's prompt (`binding`), the attempt, and the SHA-256
// of the attempt's nonce. The nonce
// itself is written in the brief and nowhere else: not here, not in the action
// that is printed, not in a log. The work folder's name is a token for the
// same reason a nonce is one: nothing but this action is told it.
//
//   id      <role>-<scope>-<8 hex>, e.g. section-drafter-03-methods-1f9c2ab4.
//           It is in the trace, so it says nothing but what the action is.
//   token   32 hex. The work folder's name.
//   nonce   32 hex, new for every attempt.
//
// An action is `open` from issue until it is `accepted`, has `failed` (its
// attempts are used up) or is `superseded` (the paper changed under it). Only
// an open one takes an answer, and its work folder is removed when it closes.
//
// Issuing is asked for again and again by a loop: while an open action still
// fits the paper it is handed out as it is, with the same paths.

import { randomBytes } from 'node:crypto';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { decide, guardPlace, resolveToolPath } from '../../../hooks/guard-rules.js';
import { readdirOrNullSync, removePath } from '../atomic-write.js';
import { deepEqual } from '../deep-equal.js';
import { insideClaudeCode } from '../host.js';
import { readJsonRecord, writeJsonRecord } from '../json-record.js';
import { withLock } from '../lock.js';
import {
  WORK_BRIEF,
  actionId,
  actionRecordFile,
  actionRecordsDir,
  actionScopeKey,
  actionSectionScopesDir,
  actionWorkDir,
  parseActionId,
  parseSectionDirName,
  sectionFolderName,
  workOutputName,
  workOutputNames,
} from '../paths.js';
import { fileSha256, HEX64, sha256 } from '../verify/verification-record.js';
import { writeWorkFile } from '../work-file.js';
import { agentTask, promptSha256, promptShape, renderBrief, type PromptParts } from './brief.js';
import { roleNamed, type Prepared, type Role, type RoleName, type RoleRequest, type SectionRef } from './roles.js';
import { recordResult, type ActionResult } from './trace.js';
import { AgentActionSchema, type AgentAction } from './types.js';

export const ActionRecordSchema = z.object({
  $schemaVersion: z.literal(1),
  id: z.string().min(1),
  type: z.literal('agent'),
  role: z.string().min(1),
  /** The section the action is for; null for the paper as a whole. */
  section: z.object({ n: z.number().int().min(1), slug: z.string().min(1), folder: z.string().min(1) }).strict().nullable(),
  /** The name of the action's work folder. */
  token: z.string().regex(/^[0-9a-f]{32}$/),
  status: z.enum(['open', 'accepted', 'failed', 'superseded']),
  attempt: z.number().int().min(1),
  max_attempts: z.number().int().min(1),
  /** Of the nonce the current attempt's brief gives. */
  nonce_sha256: HEX64,
  /** Of BRIEF.md as the engine wrote it for the current attempt. */
  brief_sha256: HEX64,
  /** Of the current attempt's prompt: the JSON array of its system and user text. */
  prompt_sha256: HEX64,
  /** How long those two texts are, which is how they are read back out of the brief. */
  prompt: z.object({ system_chars: z.number().int().min(0).nullable(), user_chars: z.number().int().min(0) }).strict(),
  /**
   * Hashes of what the prompt was made from, and of the first attempt's
   * prompt itself (bindingOf); an answer is used only while they all still match.
   */
  binding: z.record(HEX64),
  /** The paper's files the prompt was made from, relative to the paper's folder. */
  inputs: z.array(z.string().min(1)),
  /** Whether the action does again what was already done. */
  force: z.boolean(),
  /** The outline author's: whether the counterargument section the intake asks for was waived. Absent for any other action. */
  no_counter: z.boolean().optional(),
  /** What the role put aside at issue, to put back if no answer is accepted. */
  restore: z.string().nullable(),
  /** The problems of each refused answer. They may quote the answer, so they are shown to nobody but the next attempt. */
  refused: z.array(z.object({ attempt: z.number().int().min(1), problems: z.array(z.string()) }).strict()),
  /** Of the answer that was accepted. */
  output_sha256: HEX64.nullable(),
  issued_at: z.string().min(1),
  closed_at: z.string().min(1).nullable(),
}).strict();

export type ActionRecord = z.infer<typeof ActionRecordSchema>;

const randomHex = (bytes: number): string => randomBytes(bytes).toString('hex');

/** A nonce for one attempt of one action. */
export const newNonce = (): string => randomHex(16);

// ---- where things are ----

const folderOf = (record: Pick<ActionRecord, 'section'>): string | null => record.section?.folder ?? null;

/** The file `record` is kept in. */
export function recordFile(paperRoot: string, record: Pick<ActionRecord, 'id' | 'section'>): string {
  return actionRecordFile(record.id, folderOf(record), paperRoot);
}

/** The action's work folder. */
export function workDir(paperRoot: string, record: Pick<ActionRecord, 'token' | 'section'>): string {
  return actionWorkDir(record.token, folderOf(record), paperRoot);
}

/** The brief of the action's current attempt. Every attempt's is written to this one name. */
export function briefFile(paperRoot: string, record: Pick<ActionRecord, 'token' | 'section'>): string {
  return path.join(workDir(paperRoot, record), WORK_BRIEF);
}

/** The file the action's current attempt is answered in. */
export function outputFile(paperRoot: string, record: Pick<ActionRecord, 'token' | 'section' | 'attempt'>): string {
  return path.join(workDir(paperRoot, record), workOutputName(record.attempt));
}

/**
 * Whether an answer is written at `output`, the output path of an action's
 * current attempt: a file, reached through no link, with something in it.
 * Whether it is an answer that can be used is submit's to say.
 */
export function answerWritten(output: string): boolean {
  try {
    const stat = lstatSync(output);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * The record of the action `id` in one scope's folder (a section's folder
 * name, or null for the paper's own), or null when there is none that can be
 * read there. A record is the action its file is named for, in the scope its
 * folder is named for.
 */
function recordIn(paperRoot: string, id: string, sectionFolder: string | null): ActionRecord | null {
  const parsed = parseActionId(id);
  if (parsed === null || parsed.scope !== (sectionFolder === null ? null : actionScopeKey(sectionFolder))) return null;
  const record = readJsonRecord(actionRecordFile(id, sectionFolder, paperRoot), ActionRecordSchema);
  return record !== null && record.id === id && folderOf(record) === sectionFolder ? record : null;
}

/** The record of the action with this id, or null when there is none that can be read. */
export function readActionRecord(paperRoot: string, id: string): ActionRecord | null {
  // An id says which scope its record is under: the paper's own, or the section whose folder it names (a long folder name by actionScopeKey).
  const parsed = parseActionId(id);
  if (parsed === null) return null;
  if (parsed.scope === null) return recordIn(paperRoot, id, null);
  for (const folder of sectionScopeFolders(paperRoot)) {
    if (actionScopeKey(folder) !== parsed.scope) continue;
    const record = recordIn(paperRoot, id, folder);
    if (record !== null) return record;
  }
  return null;
}

/** The folders of the sections that have records, by their own names. */
function sectionScopeFolders(paperRoot: string): string[] {
  return (readdirOrNullSync(actionSectionScopesDir(paperRoot)) ?? []).filter((name) => parseSectionDirName(name) !== null);
}

/** Every record of one scope: a section's folder name, or null for the paper's own. */
export function scopeRecords(paperRoot: string, sectionFolder: string | null): ActionRecord[] {
  const dir = actionRecordsDir(sectionFolder, paperRoot);
  return (readdirOrNullSync(dir) ?? [])
    .filter((name) => name.endsWith('.json'))
    .map((name) => recordIn(paperRoot, name.slice(0, -'.json'.length), sectionFolder))
    .filter((r): r is ActionRecord => r !== null);
}

/** Whether `record` was issued for work asked with `request`'s `force` and, for the outline author, its waiver. */
function sameRequest(record: ActionRecord, request: Pick<RoleRequest, 'force' | 'noCounter'>): boolean {
  return record.force === request.force && (record.no_counter === true) === (request.noCounter === true);
}

/**
 * Whether an action of `role`, asked with `force` and, for the outline
 * author, under the waiver `noCounter`, is open in one scope: a section's
 * folder name, or null for the paper's own.
 */
export function hasOpenAction(paperRoot: string, role: string, sectionFolder: string | null, force: boolean, noCounter = false): boolean {
  return scopeRecords(paperRoot, sectionFolder).some((r) => r.status === 'open' && r.role === role && sameRequest(r, { force, noCounter }));
}

/** Every record of the paper, of every scope: the paper's own, then each section's. */
export function allActionRecords(paperRoot: string): ActionRecord[] {
  return [null, ...sectionScopeFolders(paperRoot)].flatMap((folder) => scopeRecords(paperRoot, folder));
}

/** Oldest first, by when each was issued; two issued at the same moment by their ids. */
export const byIssue = (a: ActionRecord, b: ActionRecord): number => a.issued_at.localeCompare(b.issued_at) || a.id.localeCompare(b.id);

/** The records of the actions that are open, in the order they were issued. */
export const openActionRecords = (paperRoot: string): ActionRecord[] => allActionRecords(paperRoot).filter((r) => r.status === 'open').sort(byIssue);

export function writeActionRecord(paperRoot: string, record: ActionRecord): Promise<ActionRecord> {
  return writeJsonRecord(recordFile(paperRoot, record), ActionRecordSchema, record);
}

/** `record` as the action stream prints it: the paths, the task that names them, and no nonce. */
export function agentActionOf(paperRoot: string, record: ActionRecord): AgentAction {
  const brief = briefFile(paperRoot, record);
  const output = outputFile(paperRoot, record);
  return AgentActionSchema.parse({
    type: 'agent',
    id: record.id,
    role: record.role,
    agent: 'pensmith:worker',
    section: record.section === null ? null : { n: record.section.n, folder: record.section.folder },
    brief,
    output,
    inputs: record.inputs,
    attempt: record.attempt,
    max_attempts: record.max_attempts,
    task: agentTask(brief, output),
  });
}

/**
 * What an action is bound to: the hashes its role names, and the hash of the
 * prompt its first attempt asks, as the role renders it from the paper now
 * (before any repair text). So any change to what the model would be asked
 * supersedes the action, whether the role named its source or not: a
 * section's title, purpose or word target, the paper's title or thesis, the
 * voice, the template.
 */
export function bindingOf(prepared: Pick<Prepared<unknown>, 'binding' | 'prompt'>, promptHash = promptSha256(prepared.prompt)): Record<string, string> {
  return { ...prepared.binding, first_prompt: promptHash };
}

/** The request the action was issued for, as its role is asked again. */
export function requestOf(record: ActionRecord): RoleRequest {
  return { section: record.section, force: record.force, noCounter: record.no_counter === true };
}

/** Whether the brief of the action's current attempt is still the file the engine wrote. */
export function briefIntact(paperRoot: string, record: ActionRecord): boolean {
  return fileSha256(briefFile(paperRoot, record)) === record.brief_sha256;
}

// ---- one attempt ----

/** What names an action and its folders: all an attempt's brief is written from. */
type ActionPlace = Pick<ActionRecord, 'id' | 'token' | 'section'>;

/** The fields of a record that one attempt sets. */
type AttemptFields = Pick<ActionRecord, 'attempt' | 'nonce_sha256' | 'brief_sha256' | 'prompt_sha256' | 'prompt'>;

/**
 * Write the brief of attempt `attempt` of the action at `place` for
 * `prompt` (whose promptSha256 is `promptHash`), under a new nonce, and
 * return what the record says of that attempt from then on (not yet written).
 */
export async function writeAttempt(
  paperRoot: string,
  place: ActionPlace,
  attempt: number,
  prompt: PromptParts,
  promptHash = promptSha256(prompt),
): Promise<AttemptFields> {
  const nonce = newNonce();
  const brief = renderBrief(prompt, { id: place.id, nonce, output: outputFile(paperRoot, { ...place, attempt }) });
  // The brief it replaces is read first, as every work file is, so a link out of .paper/ there is refused as a read.
  await writeWorkFile(paperRoot, briefFile(paperRoot, place), brief);
  return {
    attempt,
    nonce_sha256: sha256(nonce),
    brief_sha256: sha256(brief),
    prompt_sha256: promptHash,
    prompt: promptShape(prompt),
  };
}

// ---- closing ----

/** What a trace line says of `record`. */
export const traced = (record: ActionRecord): Pick<ActionResult, 'id' | 'role' | 'attempt' | 'section'> =>
  ({ id: record.id, role: record.role, attempt: record.attempt, section: folderOf(record) });

/**
 * Close `record` as `status`: its work folder goes, with whatever answer is
 * in it, and the record says how it ended. Returns the closed record.
 */
export async function closeAction(
  paperRoot: string,
  record: ActionRecord,
  status: Exclude<ActionRecord['status'], 'open'>,
  fields: Partial<Pick<ActionRecord, 'refused' | 'output_sha256'>> = {},
): Promise<ActionRecord> {
  const closed = await writeActionRecord(paperRoot, { ...record, ...fields, status, closed_at: new Date().toISOString() });
  await removePath(workDir(paperRoot, record), { recursive: true });
  return closed;
}

/** The lock that makes the changes to one action's record happen one at a time. */
export function withActionLock<T>(paperRoot: string, record: Pick<ActionRecord, 'id' | 'section'>, fn: () => Promise<T>): Promise<T> {
  return withLock(recordFile(paperRoot, record), fn);
}

/**
 * End an open action as `status`, and trace it. One that ends without an
 * accepted answer (it has `failed`, or is `superseded` because the paper
 * changed under it) first has what its role changed at issue put back. The
 * caller holds the action's lock.
 */
export async function endAction(
  paperRoot: string,
  record: ActionRecord,
  role: Role,
  status: Exclude<ActionRecord['status'], 'open'>,
  fields: Partial<Pick<ActionRecord, 'refused' | 'output_sha256'>> = {},
  trace: Partial<Pick<ActionResult, 'prompt_sha256' | 'problems' | 'next'>> = {},
): Promise<void> {
  if (status !== 'accepted') await role.undo(paperRoot, requestOf(record), record.restore);
  await closeAction(paperRoot, record, status, fields);
  await recordResult(paperRoot, { event: status, ...traced(record), ...trace });
}

// ---- where the worker may write ----

/** A work folder's name for asking about its shape: the guard reads the path alone, and any token gives the same answer. */
const PROBE_TOKEN = '0'.repeat(32);

/**
 * Whether the plugin's guard would refuse a worker the work folder of an
 * action of this scope (a section's folder name, or null for the paper's
 * own) in the paper at `paperRoot`: its read of the brief, or its write of
 * the answer beside the brief the engine writes. The guard goes by the path
 * alone, and refuses a paper kept beneath another folder named .paper,
 * beneath one spelled like it (.Paper, .paper.), or in a folder whose name
 * holds a backslash where that is no separator. It is asked by its own rule
 * (hooks/guard-rules.ts), so the engine and the guard cannot disagree. Reads
 * no file of the paper's.
 */
export function guardRefusesWork(paperRoot: string, sectionFolder: string | null): boolean {
  const dir = actionWorkDir(PROBE_TOKEN, sectionFolder, path.resolve(paperRoot));
  const place = guardPlace();
  const asked = (tool: 'read' | 'write', file: string): boolean =>
    decide({ tool, pensmithAgent: true, ...resolveToolPath(path.join(dir, file)), brief: true }, place).decision !== (tool === 'write' ? 'allow' : 'none');
  return asked('read', WORK_BRIEF) || workOutputNames().some((file) => asked('write', file) || asked('read', file));
}

/** Why an action is not issued where the guard would refuse its worker, for a terminal's reader. */
const WORK_FOLDER_REFUSED =
  'the plugin\'s guard does not let the worker write in this paper\'s folder, so this work cannot be handed to it here: ' +
  'move the paper to a folder of its own, or do this step in a terminal';

// ---- issuing ----

export interface IssueRequest {
  role: RoleName;
  /** The section, by number and slug; null for a role of the paper as a whole. */
  section: { n: number; slug: string } | null;
  /** Do again what was already done (a section drafted before). */
  force?: boolean;
  /** The outline author's: waive the counterargument section the intake asks for. */
  noCounter?: boolean;
}

export type Issued =
  /** `reissued`: the action was already open and is handed out as it was. */
  | { ok: true; action: AgentAction; reissued: boolean }
  /** No action: `reason` is written for a terminal and may name a command; `code` is for everything else. */
  | { ok: false; code: string; reason: string };

/**
 * The agent action for `request` in the paper at `paperRoot`: the one already
 * open for it while that still fits the paper, or a new one, with its brief
 * and its record written. Runs the role's refusals first, and writes nothing
 * when one of them holds. Throws when the brief or the record cannot be
 * written, with the paper put back as it was.
 */
export async function issueAgentAction(paperRoot: string, request: IssueRequest): Promise<Issued> {
  const root = path.resolve(paperRoot);
  const role = roleNamed(request.role);
  if (role === null) throw new Error(`no role is named ${JSON.stringify(request.role)}`);
  if ((role.scope === 'section') !== (request.section !== null)) {
    throw new Error(`the role ${role.name} is for ${role.scope === 'section' ? 'one section' : 'the paper as a whole'}`);
  }
  const section: SectionRef | null = request.section === null
    ? null
    : { n: request.section.n, slug: request.section.slug, folder: sectionFolderName(request.section.n, request.section.slug, root) };
  const asked: RoleRequest = { section, force: request.force === true, noCounter: request.noCounter === true };
  const folder = section?.folder ?? null;

  // Inside Claude Code the worker writes its answer through the file tools,
  // which the plugin's guard decides on. Work it would refuse is not handed
  // out, nor an open action for it handed out again.
  if (insideClaudeCode() && guardRefusesWork(root, folder)) return { ok: false, code: 'work_folder_refused', reason: WORK_FOLDER_REFUSED };

  // One issue at a time for a scope, so a loop asked twice at once gets one action.
  return withLock(actionRecordsDir(folder, root), async () => {
    let prepared = await role.prepare(root, asked);
    const open = scopeRecords(root, folder).filter((r) => r.status === 'open' && r.role === role.name);

    // An open action is handed out again while it is what would be issued now.
    // One that is not is closed.
    const fits = (r: ActionRecord): boolean =>
      prepared.ok && sameRequest(r, asked) && deepEqual(r.binding, bindingOf(prepared.prepared)) && briefIntact(root, r);
    for (const { id } of open) {
      const kept = await withActionLock(root, { id, section }, async () => {
        const now = readActionRecord(root, id);
        if (now === null || now.status !== 'open') return null;
        if (fits(now)) return now;
        await endAction(root, now, role, 'superseded');
        return null;
      });
      if (kept !== null) return { ok: true, action: agentActionOf(root, kept), reissued: true };
    }
    // An action that was open and is not handed out has been closed: by this
    // call, or by another process while this one waited for it (a submit that
    // took its answer). Either changed the paper, so it is read again.
    if (open.length > 0) prepared = await role.prepare(root, asked);
    if (!prepared.ok) return prepared;

    const restore = await role.begin(root, asked, prepared.prepared.context);
    // The paper is now changed for an action that is not made yet. If it
    // cannot be made after all, none of it stays (abandon).
    let making: Omit<ActionRecord, keyof AttemptFields> | null = null;
    try {
      // The binding is of the paper as the action leaves it, so it is read after the role's own change.
      const after = restore === null ? prepared : await role.prepare(root, asked);
      if (!after.ok) {
        await role.undo(root, asked, restore);
        return after;
      }
      // The first attempt asks the prompt the action is bound to: it is hashed once for both.
      const firstPrompt = promptSha256(after.prepared.prompt);
      making = {
        $schemaVersion: 1,
        id: actionId(role.name, folder, randomHex(4)),
        type: 'agent',
        role: role.name,
        section,
        token: randomHex(16),
        status: 'open',
        max_attempts: role.maxAttempts,
        binding: bindingOf(after.prepared, firstPrompt),
        inputs: after.prepared.inputs,
        force: asked.force,
        ...(asked.noCounter === true ? { no_counter: true } : {}),
        restore,
        refused: [],
        output_sha256: null,
        issued_at: new Date().toISOString(),
        closed_at: null,
      };
      const record = await writeActionRecord(root, { ...making, ...(await writeAttempt(root, making, 1, after.prepared.prompt, firstPrompt)) });
      return { ok: true, action: agentActionOf(root, record), reissued: false };
    } catch (err) {
      await abandon(root, role, asked, restore, making);
      throw err;
    }
  });
}

/**
 * Take back an action that could not be made (its brief or its record could
 * not be written): what its role changed in the paper, its work folder and
 * its record. Without this a section stays `writing` with no action, and a
 * brief with source text stays in a folder no record names, once for every
 * time the action is asked for. Each part is tried whatever became of the
 * others, and the failure that stopped the action is the one the caller sees.
 */
async function abandon(paperRoot: string, role: Role, asked: RoleRequest, restore: string | null, record: ActionPlace | null): Promise<void> {
  const quietly = async (step: () => Promise<unknown>): Promise<void> => {
    try {
      await step();
    } catch {
      // the failure that stopped the action is reported, not this one
    }
  };
  await quietly(() => role.undo(paperRoot, asked, restore));
  if (record === null) return;
  await quietly(() => removePath(workDir(paperRoot, record), { recursive: true }));
  await quietly(() => removePath(recordFile(paperRoot, record), { recursive: false }));
}
