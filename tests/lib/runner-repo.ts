// tests/lib/runner-repo.ts — a throwaway repository to run the test runner in.
//
// The runner's own tests copy scripts/run-tests.mjs (and the modules beside it
// that it loads) into a fresh folder with its own tests/, run it there on a
// few fixture test files, and read what it reports. The folder links
// node_modules from this repository, so tsx resolves as it does here.
//
// Not a test file (the runner collects only *.test.ts).

import type { TestContext } from 'node:test';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** This repository's root. */
export const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** What a run of the runner printed (stdout then stderr) and how it exited. */
export interface Run { status: number | null; out: string }

/** A temp folder that is removed when test `t` ends, whether it passed or not. */
export function tempDir(t: TestContext, prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  // The node_modules link is removed, not followed.
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  return dir;
}

/** A throwaway repository holding the runner and `files` (name → source) under tests/. */
export function fixtureRepo(t: TestContext, files: Record<string, string>): string {
  const repo = tempDir(t, 'pensmith-runner-repo-');
  mkdirSync(path.join(repo, 'scripts'));
  for (const f of readdirSync(path.join(REPO, 'scripts'))) {
    if (f === 'run-tests.mjs' || f.startsWith('test-')) cpSync(path.join(REPO, 'scripts', f), path.join(repo, 'scripts', f));
  }
  symlinkSync(path.join(REPO, 'node_modules'), path.join(repo, 'node_modules'), 'junction');
  mkdirSync(path.join(repo, 'tests'));
  for (const [name, src] of Object.entries(files)) writeFileSync(path.join(repo, 'tests', name), src);
  return repo;
}

/** Run the copy of the runner in `repo`, with `env` added to this process's environment. */
export function runRunner(repo: string, env: Record<string, string> = {}, args: string[] = []): Run {
  const r = spawnSync(process.execPath, [path.join(repo, 'scripts', 'run-tests.mjs'), ...args], {
    cwd: repo,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
