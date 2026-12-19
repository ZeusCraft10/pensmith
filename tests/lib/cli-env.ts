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

/** A spawned CLI's exit status and output. */
export interface CliStreams { status: number | null; stdout: string; stderr: string }

/**
 * The real CLI (bin/pensmith.ts under tsx) started in `cwd` with `preload`
 * modules loaded into its process (`node --import`), on an environment made
 * by isolatedCliEnv from `overrides`: every run shares one isolated home, and
 * a run's own `env` is added to that one's (inside Claude Code:
 * `{ CLAUDECODE: '1' }`).
 */
export function spawnedCli(
  preload: readonly string[],
  overrides: Record<string, string | undefined>,
  homePrefix: string,
): (cwd: string, args: readonly string[], env?: Record<string, string>) => CliStreams {
  const env = isolatedCliEnv(overrides, homePrefix);
  env['USERPROFILE'] = env['APPDATA'] = env['HOME']!;
  return (cwd, args, own = {}) => {
    const r = spawnSync(process.execPath, [...preload.flatMap((m) => ['--import', m]), PENSMITH_TS, ...args], {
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
 * The real CLI with the scripted model that `generator` installs (a preload
 * module, tests/lib/scripted-model.ts), on the recorded registry answers.
 * `overrides` are applied to its environment as in isolatedCliEnv.
 */
export function scriptedCli(
  generator: string,
  overrides: Record<string, string | undefined> = {},
): (cwd: string, args: readonly string[], env?: Record<string, string>) => CliStreams {
  return spawnedCli([TSX, generator], {
    PENSMITH_NO_LLM: undefined,
    PENSMITH_OFFLINE: undefined,
    OPENAI_API_KEY: undefined,
    GPTZERO_API_KEY: undefined,
    PENSMITH_CONTACT_EMAIL: undefined,
    PENSMITH_COST_CAP_USD: undefined,
    PENSMITH_TEST_CASSETTES: '1',
    // complete() asks for a key before any model call; the scripted model never sends it.
    ANTHROPIC_API_KEY: 'sk-ant-scripted-not-sent',
    ...overrides,
  }, 'pensmith-scripted-home-');
}

/**
 * The real CLI as the skill runs it inside Claude Code: `CLAUDECODE=1`, no
 * model provider's key, no scripted model, on the recorded registry answers.
 * Whatever it would need a model for, it refuses.
 */
export function claudeCodeCli(
  overrides: Record<string, string | undefined> = {},
): (cwd: string, args: readonly string[]) => CliStreams {
  return spawnedCli([TSX], {
    CLAUDECODE: '1',
    PENSMITH_NO_LLM: undefined,
    PENSMITH_OFFLINE: undefined,
    PENSMITH_DRY_RUN: undefined,
    ANTHROPIC_API_KEY: undefined,
    OPENAI_API_KEY: undefined,
    GPTZERO_API_KEY: undefined,
    PENSMITH_CONTACT_EMAIL: undefined,
    PENSMITH_COST_CAP_USD: undefined,
    PENSMITH_TEST_CASSETTES: '1',
    ...overrides,
  }, 'pensmith-claude-code-home-');
}
