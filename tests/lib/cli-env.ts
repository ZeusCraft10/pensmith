// tests/lib/cli-env.ts — the environment for a spawned pensmith CLI, shared by
// the CLI tests, and the real CLI run with a scripted model (journey,
// section-isolation).
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_ENV_VARS } from '../../bin/lib/host.js';
import { builtPluginFile, PLUGIN_DIR } from './built-plugin.js';

/** The CLI's entry point, and the loader (a `node --import` module) that runs its TypeScript. */
export const PENSMITH_TS = fileURLToPath(new URL('../../bin/pensmith.ts', import.meta.url));
export const TSX = import.meta.resolve('tsx');

/**
 * Environment for a spawned CLI: a copy of this process's without the
 * variables that say "inside Claude Code" (the CLI calls no model there, and
 * a test must not get that from the shell it happens to be run from), with
 * HOME, the XDG directories and LOCALAPPDATA pointed at one fresh temp
 * directory, then `overrides` applied (undefined deletes the variable). A
 * test of the CLI inside Claude Code names the variable in `overrides`.
 */
export function isolatedCliEnv(
  overrides: Record<string, string | undefined>,
  homePrefix = 'pensmith-cli-home-',
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  for (const k of HOST_ENV_VARS) delete env[k];
  const home = mkdtempSync(join(tmpdir(), homePrefix));
  for (const k of ['HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'LOCALAPPDATA']) env[k] = home;
  for (const [k, v] of Object.entries(overrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

/** The setting that runs a spawned CLI as inside Claude Code (isolatedCliEnv removes the variables that say so). */
export const INSIDE_CLAUDE_CODE: Readonly<Record<string, string>> = { CLAUDECODE: '1' };

/** The two tiers a CLI test runs a case in: a label and the environment that sets the tier. */
export const TIERS = [['in a terminal', {}], ['inside Claude Code', INSIDE_CLAUDE_CODE]] as const;

/** A spawned CLI's exit status and output. */
export interface CliStreams { status: number | null; stdout: string; stderr: string }

/** The decision an exit 3 leaves: the last JSON line the command printed. */
export function pendingDecision(r: CliStreams): Record<string, unknown> {
  const line = r.stdout.trim().split('\n').reverse().find((l) => l.startsWith('{'));
  assert.ok(line, `a pending decision is printed\n${r.stdout}${r.stderr}`);
  return JSON.parse(line) as Record<string, unknown>;
}

/** A way to run a CLI in `cwd`; a run's own `env` is added to the environment. */
export type Cli = (cwd: string, args: readonly string[], env?: Record<string, string>) => CliStreams;

/** The environment of a spawned CLI: isolatedCliEnv's, with the Windows spellings of the home folder set to the same one. */
export function spawnedEnv(overrides: Record<string, string | undefined>, homePrefix: string): Record<string, string> {
  const env = isolatedCliEnv(overrides, homePrefix);
  env['USERPROFILE'] = env['APPDATA'] = env['HOME']!;
  return env;
}

/** `script` run by node with `preload` modules loaded (`node --import`), on `env`. */
function cliOn(env: Record<string, string>, script: string, preload: readonly string[]): Cli {
  return (cwd, args, own = {}) => {
    const r = spawnSync(process.execPath, [...preload.flatMap((m) => ['--import', m]), script, ...args], {
      cwd,
      env: { ...env, ...own },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
  };
}

/**
 * The real CLI (bin/pensmith.ts under tsx) in `cwd`, on isolatedCliEnv's
 * environment with `overrides` applied, without blocking this process (a
 * server of the test answers it meanwhile).
 */
export function cliAsync(cwd: string, args: readonly string[], overrides: Record<string, string | undefined>, onStderr?: (soFar: string) => void): Promise<CliStreams> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', TSX, PENSMITH_TS, ...args], {
      cwd,
      env: isolatedCliEnv(overrides),
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 120_000,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); onStderr?.(stderr); });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

/** What a CLI that replays recorded registry answers does not inherit from the shell that started it (its switches, provider keys, contact address and cost cap), and the cassettes switched on. */
const RECORDED_ANSWERS: Record<string, string | undefined> = {
  PENSMITH_NO_LLM: undefined,
  PENSMITH_OFFLINE: undefined,
  OPENAI_API_KEY: undefined,
  GPTZERO_API_KEY: undefined,
  PENSMITH_CONTACT_EMAIL: undefined,
  PENSMITH_COST_CAP_USD: undefined,
  PENSMITH_TEST_CASSETTES: '1',
};

/**
 * The real CLI (bin/pensmith.ts under tsx) with the scripted model that
 * `generator` installs (a preload module, tests/lib/scripted-model.ts), on the
 * recorded registry answers. Its environment is made by isolatedCliEnv from
 * `overrides`: every run shares one isolated home, and a run's own `env` is
 * added to that one's (inside Claude Code: `{ CLAUDECODE: '1' }`).
 */
export function scriptedCli(
  generator: string,
  overrides: Record<string, string | undefined> = {},
): Cli {
  const env = spawnedEnv({
    ...RECORDED_ANSWERS,
    // complete() asks for a key before any model call; the scripted model never sends it.
    ANTHROPIC_API_KEY: 'sk-ant-scripted-not-sent',
    ...overrides,
  }, 'pensmith-scripted-home-');
  return cliOn(env, PENSMITH_TS, [TSX, generator]);
}

/** What Claude Code's environment is for a spawned CLI: `CLAUDECODE=1`, no model provider's key, no scripted model, the recorded registry answers. */
const CLAUDE_CODE_ENV: Record<string, string | undefined> = {
  ...RECORDED_ANSWERS,
  CLAUDECODE: '1',
  PENSMITH_DRY_RUN: undefined,
  ANTHROPIC_API_KEY: undefined,
};

/**
 * The real CLI as the skill runs it inside Claude Code, in the two forms it
 * exists in, on one environment and one home: `source` (bin/pensmith.ts under
 * tsx, as every CLI test runs it) and `bundle` (plugin/dist/pensmith.mjs, the
 * file the plugin ships and the skill's command runs). The cassettes of
 * recorded registry answers are found from the source's package root and not
 * from the plugin's, so a step that reads registry answers in a test (verify,
 * compile) runs from `source`; whatever asks no registry can run from `bundle`.
 */
export function claudeCodeClis(overrides: Record<string, string | undefined> = {}): { source: Cli; bundle: Cli } {
  const env = spawnedEnv({ ...CLAUDE_CODE_ENV, ...overrides }, 'pensmith-claude-code-home-');
  const bundle = builtPluginFile(PLUGIN_DIR, 'dist/pensmith.mjs');
  return { source: cliOn(env, PENSMITH_TS, [TSX]), bundle: cliOn(env, bundle, []) };
}
