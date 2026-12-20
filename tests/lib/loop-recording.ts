// tests/lib/loop-recording.ts — a recording of the `loop` case for the checker
// of scripts/tier1-e2e.mjs to read, made without a model.
//
// The two halves are not alike, and the difference is the point of this file's
// header:
//
//   - the PAPER half is real: ACTIONS.log and EGRESS.log are what the
//     engine wrote when tests/lib/tier1-sim.ts played the skill against the
//     bundle the plugin ships (the drafter issued, the worker's answer taken
//     in through the plugin's own guard, `verify` run);
//   - the STREAM half is SYNTHETIC: a session's transcript is written here from
//     the steps the simulator took, in the shape the recorded streams of
//     Claude Code 2.1.341 have (docs/plans/phase-2-inputs/): `assistant` and
//     `user` messages with `tool_use` and `tool_result` blocks, an agent's
//     messages naming the Agent call in `parent_tool_use_id`, `system`
//     `task_started` and `task_notification`, and a closing `result`. No
//     model wrote it. Replace it with the stream a real `--case loop` run
//     saves (`--out`) when there is one.
//
// Not a test file (the runner collects only *.test.ts).

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { PromptParts } from '../../bin/lib/actions/brief.js';
import { paperEgressLog } from '../../bin/lib/paths.js';
import { draftAnswer } from './draft-script.js';
import { actionLines } from './files.js';
import { newPaper, statusOf } from './planned-paper.js';
import { playTier1, type Tier1Run } from './tier1-sim.js';

/** A line of a stream or of a paper's log. */
export type Line = Record<string, unknown>;

/** The checker's part of scripts/tier1-e2e.mjs, as the test sees it. */
export interface E2eScript {
  CASES: string[];
  LATER_CASES: string[];
  PROVIDER_KEY_VARS: string[];
  checkLoop(input: { messages: Line[]; actions: Line[] | null; egress: Line[] | null }): { failures: string[]; warnings: string[]; facts: Record<string, unknown> };
  checkRecording(dir: string): { failures: string[]; warnings: string[]; facts: Record<string, unknown> };
  claudeArgs(options: { pluginDir: string; model: string; budget: number; settingSources?: boolean }): string[];
  engineCommandFor(pluginDir: string): string;
  joinsCommands(command: string): boolean;
  looksLikeLostSignIn(streamText: string, stderr?: string): boolean;
  providerKeysSet(env: Record<string, string | undefined>): string[];
  runLoop(options: { env?: Record<string, string | undefined>; claudeBin?: string; fixture?: () => Promise<string>; pluginDir?: string }): Promise<{ exitCode: number; report: string }>;
  refusal(caseName: string | undefined, env: Record<string, string | undefined>): string | null;
  reportOf(checked: { failures: string[]; warnings: string[]; facts: Record<string, unknown> }, notes?: string[]): string;
  withoutHostVariables(env: Record<string, string | undefined>): Record<string, string | undefined>;
}

export const E2E_SCRIPT = fileURLToPath(new URL('../../scripts/tier1-e2e.mjs', import.meta.url));
export const PLUGIN_DIR = fileURLToPath(new URL('../../plugin', import.meta.url));

/** The script, loaded (it is a plain module with no types of its own). */
export const loadE2e = async (): Promise<E2eScript> => (await import(pathToFileURL(E2E_SCRIPT).href)) as E2eScript;

/** What the scripted drafter answers: one draft that cites the first work its brief shows. */
const DRAFTS = [{ draft: 'Array programming is the common ground of scientific Python [@{key}].\n', gaps: [] }];

const requestOf = (prompt: PromptParts): { system: string; messages: Array<{ role: 'user'; content: string }> } =>
  ({ system: prompt.system ?? '', messages: [{ role: 'user', content: prompt.user }] });

/** A recording of the loop case: the paper's two logs, and a stream written to match them. */
export interface LoopRecording {
  root: string;
  played: Tier1Run;
  messages: Line[];
  actions: Line[];
  egress: Line[];
}

const jsonLines = (file: string): Line[] => readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Line);

/**
 * The stream a session would have written for `played`, by the shapes the
 * recorded streams have. The engine's own output is the envelope each
 * `next --json` printed, rebuilt from the action the simulator was handed.
 */
export function syntheticStream(played: Tier1Run, root: string, command: string): Line[] {
  const messages: Line[] = [{ type: 'system', subtype: 'init', model: 'haiku', tools: ['Bash', 'Agent', 'Read', 'Write'], agents: ['pensmith:worker'] }];
  let n = 0;
  const nextId = (): string => `toolu_synthetic_${++n}`;
  const tool = (name: string, input: Record<string, unknown>, result: string, parent: string | null = null, id = nextId()): string => {
    messages.push({ type: 'assistant', parent_tool_use_id: parent, message: { content: [{ type: 'tool_use', id, name, input }] } });
    messages.push({ type: 'user', parent_tool_use_id: parent, message: { content: [{ type: 'tool_result', tool_use_id: id, content: result }] } });
    return id;
  };
  const bash = (args: string, result: string): string => tool('Bash', { command: `${command} ${args}`, description: 'pensmith' }, result);
  const steps = [...played.steps];
  for (const step of steps) {
    const action = step.action;
    bash('next --json', JSON.stringify({ protocol: 1, tier: 1, paper: root, yolo: false, action, parallel: [] }));
    if (action.type === 'agent' && 'submit' in step) {
      // The agent: started with the action's task, it reads its brief and writes its answer, and the call returns when it is done.
      const id = nextId();
      messages.push({ type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id, name: 'Agent', input: { description: `Draft section ${action.section?.folder ?? ''}`, prompt: action.task, subagent_type: action.agent, run_in_background: false } }] } });
      messages.push({ type: 'system', subtype: 'task_started', tool_use_id: id, subagent_type: action.agent, is_backgrounded: false, prompt: action.task });
      tool('Read', { file_path: action.brief }, '(the brief)', id);
      tool('Write', { file_path: action.output }, 'File created', id);
      messages.push({ type: 'system', subtype: 'task_notification', tool_use_id: id, status: 'completed' });
      messages.push({ type: 'user', parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'The answer is written.' }] } });
      bash(`submit ${action.id}`, step.submit.stdout);
    } else if (action.type === 'run' && 'cli' in step) {
      bash([action.verb, ...action.args].join(' '), step.cli.stdout);
    }
  }
  messages.push({ type: 'result', subtype: 'success', is_error: false, num_turns: messages.length, total_cost_usd: 0, permission_denials: [], result: 'Section 1 is drafted and verified.' });
  return messages;
}

/**
 * Play the skill over a planned paper (the drafter, then `verify`) and write
 * the recording: the paper's logs are the engine's, the stream is synthetic.
 */
export async function loopRecording(): Promise<LoopRecording> {
  const root = await newPaper();
  let asked = 0;
  const played = playTier1(root, {
    model: (prompt) => draftAnswer(requestOf(prompt), asked++, DRAFTS),
    until: (r) => statusOf(r, 1, 'arrays') === 'verified',
  });
  const { engineCommandFor } = await loadE2e();
  return {
    root,
    played,
    messages: syntheticStream(played, root, engineCommandFor(PLUGIN_DIR)),
    actions: actionLines(root),
    egress: jsonLines(paperEgressLog(root)),
  };
}

/** The file names a recording is saved under (`--out`), for a test of `--check`. */
export const RECORDING_FILES = { stream: 'stream.jsonl', actions: 'ACTIONS.log', egress: 'EGRESS.log' } as const;

/** `lines` as the text of a JSON-lines file. */
export const asText = (lines: readonly Line[]): string => `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;

export const pathIn = (dir: string, name: string): string => join(dir, name);
