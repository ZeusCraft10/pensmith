// tests/lib/e2e-cases.ts — what the tests of scripts/tier1-e2e.mjs share for the
// cases that are not `loop`.
//
// No model is run. A stand-in `claude` prints a stream written here, and, where
// a case needs the paper to change while the session runs, runs the commands a
// test gives it. Everything else is real: the papers are built by the engine's
// stores and played through the CLI the plugin ships (tests/lib/tier1-sim.ts),
// the refusals come from the built guard hook, and the script saves and checks
// the run by the same code a real one goes through.
//
// Not a test file (the runner collects only *.test.ts).

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Line } from './loop-recording.js';
import { PLUGIN_DIR } from './built-plugin.js';

/** One result of a case, as the script names it. */
export type CaseResult = 'pass' | 'fail' | 'inconclusive-registry' | 'inconclusive-draft-refused' | 'answers-denied' | 'information';

export interface Checked {
  case?: string;
  result?: CaseResult;
  failures: string[];
  warnings: string[];
  notes?: string[];
  facts: Record<string, unknown>;
}

export interface CaseOptions {
  env?: Record<string, string | undefined>;
  claudeBin?: string;
  fixture?: () => Promise<string>;
  outDir?: string;
  pluginDir?: string;
  withBash?: boolean;
  acceptEdits?: boolean;
  quietMs?: number;
}

export interface E2eCases {
  CASES: string[];
  BLOCKING_VERDICTS: string[];
  JOURNEY_ASSIGNMENT: string;
  JOURNEY_REPLY: string;
  WRITE_PROMPT: string;
  claudeArgs(options: Record<string, unknown>): string[];
  runCase(name: string, options: CaseOptions): Promise<{ exitCode: number; report: string; result?: CaseResult }>;
  checkRecording(dir: string): Checked;
  reportOf(checked: Checked, notes?: string[]): string;
  refusal(caseName: string | undefined, env: Record<string, string | undefined>, flags?: { withBash?: boolean; acceptEdits?: boolean }): string | null;
  redact(bytes: Buffer, env: Record<string, string | undefined>): Buffer;
  fixtureFor(name: string, pluginDir: string): Promise<string>;
}

/** The environment a case is run with: the caller's, without the provider keys the script refuses to start on. */
export function caseEnv(over: Record<string, string> = {}): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env, ...over };
  delete env['ANTHROPIC_API_KEY'];
  delete env['OPENAI_API_KEY'];
  return env;
}

export interface Stub {
  bin: string;
  /** What each start of the stub was given. */
  invocations: () => Array<{ argv: string[]; cwd: string; stdin: string[]; evalFiles: string[] }>;
}

export interface StubScript {
  /** The stream printed for a prompt given as an argument. */
  stream?: Line[];
  /** With `--input-format stream-json`: what is printed after each user message, in turn; a chunk may be split by a pause in milliseconds. */
  turns?: Array<Array<Line | { pause: number }>>;
  /** Commands run in the session's folder before anything is printed. */
  run?: Array<{ argv: string[]; env?: Record<string, string> }>;
  status?: number;
  stdout?: string;
  stderr?: string;
}

/** A stand-in `claude` in a new folder. */
export function stubClaude(script: StubScript): Stub {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-e2e-stub-'));
  const bin = join(dir, 'claude');
  const log = join(dir, 'invocations.jsonl');
  writeFileSync(join(dir, 'script.json'), JSON.stringify(script));
  writeFileSync(bin, `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const script = JSON.parse(fs.readFileSync(${JSON.stringify(join(dir, 'script.json'))}, 'utf8'));
const argv = process.argv.slice(2);
const stdin = [];
const evalFiles = [];
if (argv[0] === 'plugin' && argv[1] === 'eval') {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else evalFiles.push(path.relative(argv[2], p).split(path.sep).join('/')); });
  walk(argv[2]);
}
const record = () => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ argv, cwd: process.cwd(), stdin, evalFiles }) + '\\n');
for (const step of script.run ?? []) {
  const r = spawnSync(process.execPath, step.argv, { encoding: 'utf8', env: { ...process.env, ...step.env } });
  if (r.status !== 0) { process.stderr.write('the stub command failed: ' + r.stdout + r.stderr); process.exit(9); }
}
const print = (lines) => lines.reduce((chain, line) => chain.then(() => new Promise((done) => {
  if (line.pause !== undefined) return setTimeout(done, line.pause);
  process.stdout.write(JSON.stringify(line) + '\\n', done);
})), Promise.resolve());
if (script.stderr) process.stderr.write(script.stderr);
if (script.stdout) process.stdout.write(script.stdout);
if (argv.includes('--input-format')) {
  let buffer = '';
  let turn = 0;
  let queue = Promise.resolve();
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf('\\n')) >= 0) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      stdin.push(JSON.parse(line).message.content);
      const lines = script.turns[turn++] ?? [];
      queue = queue.then(() => print(lines));
    }
  });
  process.stdin.on('end', () => queue.then(() => { record(); process.exit(script.status ?? 0); }));
} else {
  record();
  print(script.stream ?? []).then(() => process.exit(script.status ?? 0));
}
`);
  chmodSync(bin, 0o755);
  return {
    bin,
    invocations: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []),
  };
}

/** A folder for one run's recording. */
export const recordingDir = (): string => join(mkdtempSync(join(tmpdir(), 'pensmith-e2e-rec-')), 'recording');

/** `dir/paper/.paper/<rel>`, a file of the paper a run saved. */
export const saved = (dir: string, rel: string): string => join(dir, 'paper', '.paper', ...rel.split('/'));

/** `file`'s JSON, changed by `change` and written back. */
export function editJson<T>(file: string, change: (value: T) => void): void {
  const value = JSON.parse(readFileSync(file, 'utf8')) as T;
  change(value);
  writeFileSync(file, JSON.stringify(value));
}

/** A folder holding `files` (paths below it). */
export function folderWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-e2e-folder-'));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

export const BUNDLE = join(PLUGIN_DIR, 'dist', 'pensmith.mjs');
