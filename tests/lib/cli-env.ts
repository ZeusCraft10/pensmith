// tests/lib/cli-env.ts — the environment for a spawned pensmith CLI, shared by
// the CLI tests, and the real CLI run with a scripted model (journey,
// section-isolation).
//
// Not a test file (the runner collects only *.test.ts).

import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_ENV_VARS } from '../../bin/lib/host.js';
import { builtPluginFile } from './built-plugin.js';

const PENSMITH_TS = fileURLToPath(new URL('../../bin/pensmith.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');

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

/** A spawned CLI's exit status and output. */
export interface CliStreams { status: number | null; stdout: string; stderr: string }

/** A run of a `Cli`: its streams, and the signal that ended it (set when the time limit killed it). */
export interface CliResult extends CliStreams { signal: NodeJS.Signals | null }

/** A way to run a CLI in `cwd`; a run's own `env` is added to the environment. */
export type Cli = (cwd: string, args: readonly string[], env?: Record<string, string>) => CliResult;

/** The environment of a spawned CLI: isolatedCliEnv's, with the Windows spellings of the home folder set to the same one. */
function spawnedEnv(overrides: Record<string, string | undefined>, homePrefix: string): Record<string, string> {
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
      // A process stuck in a blocking open (a pipe where a file belongs) does not act on SIGTERM.
      killSignal: 'SIGKILL',
    });
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', signal: r.signal };
  };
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
  const bundle = builtPluginFile(fileURLToPath(new URL('../../plugin', import.meta.url)), 'dist/pensmith.mjs');
  return { source: cliOn(env, PENSMITH_TS, [TSX]), bundle: cliOn(env, bundle, []) };
}
