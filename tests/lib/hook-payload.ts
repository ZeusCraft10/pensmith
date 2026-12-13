// tests/lib/hook-payload.ts — a recorded hook input, filled with a test's own paths.
//
// The files in tests/fixtures/hook-payloads/ are what Claude Code gave a hook
// on stdin, with the recording machine's paths and ids replaced by
// placeholders (that folder's README.md lists them). A test fills them here.
//
// The file is parsed first and each placeholder is replaced inside the parsed
// string values, never in the file's text: a Windows path holds backslashes,
// and put into the raw text it would break the JSON or be read as an escape.
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FIXTURES = fileURLToPath(new URL('../fixtures/hook-payloads/', import.meta.url));

/** The paths and ids a test puts into a recording. Only `project` has no default. */
export interface PayloadFill {
  /** The folder the session was started in. */
  project: string;
  /** The plugin's root folder. It appears only inside a Bash command. */
  pluginRoot?: string;
  /** The user's home folder. */
  home?: string;
  /** `scratchpad_dir`, which only the terminal UI sends. */
  scratchpad?: string;
  sessionId?: string;
  promptId?: string;
  toolUseId?: string;
  agentId?: string;
}

/** A hook input as the hook script parses it. */
export type HookPayload = Record<string, unknown> & { tool_input?: Record<string, unknown> };

/**
 * A string that may be one path: a placeholder, then a suffix with `/`
 * separators and nothing a path lacks. It is one when the placeholder is a
 * folder's (`roots` in hookPayload).
 */
const WHOLE_PATH = /^\{\{([A-Z_]+)\}\}((?:\/[^\s"'{}/]+)*)$/;

/**
 * The recording `file` (a name in tests/fixtures/hook-payloads/), parsed, with
 * every placeholder filled. A value that is one path comes back in the running
 * system's form (backslashes on Windows); a placeholder inside a longer string
 * (a command, a prompt, a file's content) is replaced where it stands.
 */
export function hookPayload(file: string, fill: PayloadFill): HookPayload {
  const project = fill.project;
  const roots: Record<string, string> = {
    PROJECT: project,
    PLUGIN_ROOT: fill.pluginRoot ?? path.join(path.dirname(project), 'plugin-root'),
    HOME: fill.home ?? path.join(path.dirname(project), 'home'),
    SCRATCHPAD: fill.scratchpad ?? path.join(path.dirname(project), 'scratchpad'),
  };
  const ids: Record<string, string> = {
    SESSION_ID: fill.sessionId ?? '11111111-2222-4333-8444-555555555555',
    PROMPT_ID: fill.promptId ?? '66666666-7777-4888-9999-000000000000',
    TOOL_USE_ID: fill.toolUseId ?? 'toolu_test0000000000000000001',
    AGENT_ID: fill.agentId ?? 'a0000000000000001',
    // Claude Code names the project's transcript folder after its path.
    PROJECT_SLUG: project.replace(/[^A-Za-z0-9]/g, '-'),
    // A payload may carry the model's id. No hook reads it, and no test names a real one.
    MODEL: 'test-model',
  };
  const fillString = (s: string): string => {
    // The ids first: a path may hold one (the transcript's file is named after the session).
    const withIds = s.replace(/\{\{([A-Z_]+)\}\}/g, (all, name: string) => ids[name] ?? all);
    const whole = WHOLE_PATH.exec(withIds);
    const root = whole === null ? undefined : roots[whole[1]!];
    if (whole !== null && root !== undefined) return path.join(root, ...whole[2]!.split('/').filter(Boolean));
    const out = withIds.replace(/\{\{([A-Z_]+)\}\}/g, (all, name: string) => roots[name] ?? all);
    assert.doesNotMatch(out, /\{\{[A-Z_]+\}\}/, `${file}: a placeholder this helper does not know is left in ${JSON.stringify(s)}`);
    return out;
  };
  const fillValue = (v: unknown): unknown => {
    if (typeof v === 'string') return fillString(v);
    if (Array.isArray(v)) return v.map(fillValue);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fillValue(x)]));
    return v;
  };
  const parsed: unknown = JSON.parse(readFileSync(path.join(FIXTURES, file), 'utf8'));
  assert.ok(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed), `${file} must hold one JSON object`);
  return fillValue(parsed) as HookPayload;
}

/**
 * `payload` with its tool's path replaced by `target`: `notebook_path` for a
 * recording that carries one, `file_path` otherwise. The cases no recording
 * exists for are built this way, from a recording of the same tool and caller.
 */
export function withToolPath(payload: HookPayload, target: string): HookPayload {
  const input = payload.tool_input;
  assert.ok(input, 'the recording has no tool_input');
  const key = 'notebook_path' in input ? 'notebook_path' : 'file_path';
  assert.equal(typeof input[key], 'string', `the recording has no ${key}`);
  return { ...payload, tool_input: { ...input, [key]: target } };
}
