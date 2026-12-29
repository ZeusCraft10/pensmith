// tests/lib/loop-recording.ts — recordings of the `loop` case for the checker
// of scripts/tier1-e2e.mjs to read. There are two, and the difference between
// them is the point of this file's header:
//
//   - the REAL one is tests/fixtures/loop-run/: the files a real
//     `--case loop` run saved (`--out`), reduced to what the checker reads and
//     cleaned of anything that names the run or the machine (the README there
//     says how). A real session wrote its stream (Claude Code 2.1.353, a
//     headless `claude -p`, an agent started in the background) and the real
//     engine wrote its two logs. `readLoopRun` reads it. It is frozen: a
//     change to the engine's log lines does not reach it.
//   - the SIMULATED one is made here, for what the real one cannot give. Its
//     PAPER half is real: ACTIONS.log and EGRESS.log are what the engine wrote
//     when tests/lib/tier1-sim.ts played the skill against the bundle the
//     plugin ships (the drafter issued, the worker's answer taken in through
//     the plugin's own guard, `verify` run; or, with `refusedFirst`, the first
//     answer refused and the action handed out again for a repair), so a
//     change to the engine's log lines shows in it. Its STREAM half is SYNTHETIC: written here from the
//     steps the simulator took, in the shape the recorded streams of Claude
//     Code 2.1.341 have (docs/plans/phase-2-inputs/): an Agent call that WAITS
//     for the worker (the real run's agent went to the background; the tests of
//     the other cases ask for that shape), the worker's own messages naming that call in `parent_tool_use_id`,
//     `system` `task_started` and `task_notification`, and a closing
//     `result`. No model wrote it. It is also the base of the Windows-shaped
//     paths, which no real run made.
//
// Not a test file (the runner collects only *.test.ts).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { paperEgressLog } from '../../bin/lib/paths.js';
import { PLUGIN_DIR } from './built-plugin.js';
import { draftAnswer, NOT_A_DRAFT, ONE_DRAFT, requestOf } from './draft-script.js';
import { actionLines } from './files.js';
import { newPaper, statusOf } from './planned-paper.js';
import { playTier1, type Tier1Run } from './tier1-sim.js';

/** A line of a stream or of a paper's log. */
export type Line = Record<string, unknown>;

/** The checker's part of scripts/tier1-e2e.mjs, as the test sees it. */
export interface E2eScript {
  PROVIDER_KEY_VARS: string[];
  checkLoop(input: { messages: Line[]; actions: Line[] | null; egress: Line[] | null }): { failures: string[]; warnings: string[]; facts: Record<string, unknown> };
  checkRecording(dir: string): { failures: string[]; warnings: string[]; facts: Record<string, unknown> };
  engineCommandFor(pluginDir: string): string;
  joinsCommands(command: string): boolean;
  shellWords(command: string): string[];
  looksLikeLostSignIn(streamText: string, stderr?: string): boolean;
  parseLog(text: string | null | undefined): Line[];
  plannedFixture(): Promise<string>;
  providerKeysSet(env: Record<string, string | undefined>): string[];
  runLoop(options: { env?: Record<string, string | undefined>; claudeBin?: string; fixture?: () => Promise<string>; outDir?: string; pluginDir?: string }): Promise<{ exitCode: number; report: string }>;
  refusal(caseName: string | undefined, env: Record<string, string | undefined>): string | null;
  reportOf(checked: { failures: string[]; warnings: string[]; facts: Record<string, unknown> }, notes?: string[]): string;
  withoutHostVariables(env: Record<string, string | undefined>): Record<string, string | undefined>;
}

export const E2E_SCRIPT = fileURLToPath(new URL('../../scripts/tier1-e2e.mjs', import.meta.url));

/** The script, loaded (it is a plain module with no types of its own). */
export const loadE2e = async (): Promise<E2eScript> => (await import(pathToFileURL(E2E_SCRIPT).href)) as E2eScript;

/** The lines of the JSON-lines log at `file`: it must be there, and a last line with no newline and a blank line are read. */
const jsonLines = (file: string): Line[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);

/** The paper's EGRESS.log in `root`, as the recording reads it: a paper with none is not a recording of no egress, so it throws. */
export const loopEgress = (root: string): Line[] => jsonLines(paperEgressLog(root));

/** A recording of the loop case: the paper's two logs, and a stream written to match them. */
export interface LoopRecording {
  root: string;
  played: Tier1Run;
  messages: Line[];
  actions: Line[];
  egress: Line[];
}

/** An `assistant` message holding one `tool_use` block; `parent` is the Agent call whose agent made it (null: the session itself). */
export const toolUse = (id: string, name: string, input: Record<string, unknown>, parent: string | null = null): Line =>
  ({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } });

/** The `user` message that carries the result of the tool call `id`. */
export const toolResult = (id: string, content: string, isError = false, parent: string | null = null): Line =>
  ({ type: 'user', parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });

/** The first line of a stream. */
export const INIT: Line = { type: 'system', subtype: 'init', model: 'haiku', tools: ['Bash', 'Agent', 'Read', 'Write'], agents: ['pensmith:worker'] };

/** The closing line of a stream. */
export const result = (over: Record<string, unknown> = {}): Line =>
  ({ type: 'result', subtype: 'success', is_error: false, num_turns: 3, total_cost_usd: 0.01, permission_denials: [], result: 'done', ...over });

/** A tool call and what it got back. */
export const call = (id: string, name: string, input: Record<string, unknown>, output = 'ok', isError = false, parent: string | null = null): Line[] =>
  [toolUse(id, name, input, parent), toolResult(id, output, isError, parent)];

/**
 * The stream a session would have written for `played`, by the shapes the
 * recorded streams have. The engine's own output is the envelope each
 * `next --json` printed, rebuilt from the action the simulator was handed, and
 * what was run after it is its `then`. A worker is started once for each
 * attempt of an action, those listed beside one (`parallel`) included. The call
 * waits for it, with the worker's own Read and Write; with `background` it goes
 * on beside the session, and nothing of its own is in the stream.
 */
export function syntheticStream(
  played: Tier1Run,
  root: string,
  command: string,
  { background = false, parallel }: { background?: boolean; parallel?: Map<string, Record<string, unknown>[]> } = {},
): Line[] {
  const messages: Line[] = [INIT];
  let n = 0;
  const nextId = (): string => `toolu_synthetic_${++n}`;
  const bash = (args: string, output: string): void => {
    messages.push(...call(nextId(), 'Bash', { command: `${command} ${args}`, description: 'pensmith' }, output));
  };
  const started = new Set<string>();
  const agent = (action: Record<string, unknown>): void => {
    const attempt = `${String(action['id'])} ${String(action['attempt'])}`;
    if (started.has(attempt)) return;
    started.add(attempt);
    const id = nextId();
    messages.push(toolUse(id, 'Agent', { description: 'worker', prompt: action['task'], subagent_type: action['agent'], run_in_background: background }));
    messages.push({ type: 'system', subtype: 'task_started', tool_use_id: id, task_type: 'local_agent', subagent_type: action['agent'], is_backgrounded: background, prompt: action['task'] });
    if (!background) {
      messages.push(...call(nextId(), 'Read', { file_path: action['brief'] }, '(the brief)', false, id));
      messages.push(...call(nextId(), 'Write', { file_path: action['output'] }, 'File created', false, id));
    }
    messages.push({ type: 'system', subtype: 'task_notification', tool_use_id: id, status: 'completed' });
    messages.push(toolResult(id, 'The answer is written.'));
  };
  for (const step of played.steps) {
    const action = step.action as unknown as Record<string, unknown>;
    const then = String(action['then']);
    const beside = parallel?.get(String(action['id'])) ?? [];
    bash('next --json', JSON.stringify({ protocol: 1, tier: 1, paper: root, yolo: false, action, parallel: beside }));
    if (step.action.type === 'agent' && 'submit' in step) {
      for (const one of [action, ...beside]) agent(one);
      bash(then, step.submit.stdout);
    } else if ('cli' in step) bash(then, step.cli.stdout);
    else if ('answered' in step) bash(then, step.answered.stdout);
  }
  messages.push(result({ num_turns: messages.length, total_cost_usd: 0, result: 'The paper is at the step the stream named.' }));
  return messages;
}

/**
 * Play the skill over a planned paper (the drafter, then `verify`) and write
 * the recording: the paper's logs are the engine's, the stream is synthetic.
 * With `refusedFirst` the worker's first answer is one the engine refuses, so
 * the stream holds a repair: the same action id again, attempt 2, with a task
 * of its own.
 */
export async function loopRecording({ refusedFirst = false }: { refusedFirst?: boolean } = {}): Promise<LoopRecording> {
  const root = await newPaper();
  let asked = 0;
  const played = playTier1(root, {
    model: (prompt) => draftAnswer(requestOf(prompt), asked++, refusedFirst ? [NOT_A_DRAFT, ...ONE_DRAFT] : ONE_DRAFT),
    until: (r) => statusOf(r, 1, 'arrays') === 'verified',
  });
  const { engineCommandFor } = await loadE2e();
  return {
    root,
    played,
    messages: syntheticStream(played, root, engineCommandFor(PLUGIN_DIR)),
    actions: actionLines(root),
    egress: loopEgress(root),
  };
}

/** The file names a recording is saved under (`--out`), for a test of `--check`. */
export const RECORDING_FILES = { stream: 'stream.jsonl', actions: 'ACTIONS.log', egress: 'EGRESS.log' } as const;

/** The committed recording of a real session: the folder `--check` reads. */
export const REAL_LOOP_DIR = fileURLToPath(new URL('../fixtures/loop-run', import.meta.url));

/**
 * What stands for the paper's folder in that recording, written as it is in its
 * files: the paths of the machine it was made on are not kept. The checker
 * reads a path as a string, so a test uses this as the root of a path. The
 * plugin's folder is `<plugin>` there, inside the quotes of an engine command
 * (outside them the angle brackets would read as a redirect).
 */
export const REAL_PAPER = '<paper>';

/** The recording saved in `dir` (`--out`): its stream's lines and the paper's two logs. A file that is not there throws. */
export function readLoopRun(dir: string): { messages: Line[]; actions: Line[]; egress: Line[] } {
  return {
    messages: jsonLines(join(dir, RECORDING_FILES.stream)),
    actions: jsonLines(join(dir, RECORDING_FILES.actions)),
    egress: jsonLines(join(dir, RECORDING_FILES.egress)),
  };
}

/** `lines` as the text of a JSON-lines file. */
export const asText = (lines: readonly Line[]): string => `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
