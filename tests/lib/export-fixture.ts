// tests/lib/export-fixture.ts — a compiled, verified paper ready for `pensmith done`,
// and a runner for the real CLI with isolated global state.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeDraftHash } from '../../bin/lib/draft-hash.js';
import { paperGatesDir } from '../../bin/lib/paths.js';
import { fixtureBibHashes, writeCompileManifestFixture, writeVerificationFixture } from './verification-fixture.js';
import { parseBibForPass1 } from '../../bin/lib/verify/pass1.js';
import { readAcknowledgements, recordAcknowledgement, workBinding } from '../../bin/lib/verify/acknowledgements.js';
import { isolatedCliEnv } from './cli-env.js';
import { INTAKE_ANSWERS_JSON } from './intake-answers.js';

const PENSMITH_TS = fileURLToPath(new URL('../../bin/pensmith.ts', import.meta.url));
const TSX_LOADER = import.meta.resolve('tsx');

export interface SectionSpec {
  slug: string;
  title: string;
  draft: string;
  sources?: string[];
  /** Keys of retracted works this section cites knowingly (`pensmith ack`). */
  acknowledge?: string[];
}

export interface PaperSpec {
  title?: string;
  sections: SectionSpec[];
  bib: string;
  /** The compiled .paper/DRAFT.md; defaults to the title plus the drafts. */
  compiled?: string;
  ris?: string;
  intake?: string;
  configToml?: string;
}

/**
 * A folder of its own that holds a copy of the paper `build` makes, which is
 * made once for each `key` in `cache` (a test file's own map): building one
 * runs commands, copying it does not, and a test may change what it is given
 * since nothing in a paper's files names the folder it is in. A build that
 * failed fails the call that asked for it and is not kept, so the next call
 * builds again.
 */
export async function copyOfBuiltOnce(
  cache: Map<string, Promise<string>>,
  key: string,
  build: () => Promise<string>,
): Promise<string> {
  let template = cache.get(key);
  if (template === undefined) {
    template = build();
    cache.set(key, template);
  }
  let source: string;
  try {
    source = await template;
  } catch (error) {
    if (cache.get(key) === template) cache.delete(key);
    throw error;
  }
  const root = mkdtempSync(join(tmpdir(), 'pensmith-export-'));
  cpSync(source, root, { recursive: true });
  return root;
}

/**
 * A paper whose sections are verified against their current drafts and
 * compiled: each section's VERIFICATION.json records OK for every work it
 * cites, and COMPILE-MANIFEST.json binds the compiled draft to them. A
 * `compiled` manuscript other than the sections' is written after the
 * manifest, so done refuses it (exportDraft, called directly, does not check).
 */
export async function compiledPaper(spec: PaperSpec): Promise<string> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-export-'));
  const pdir = join(root, '.paper');
  mkdirSync(pdir, { recursive: true });
  writeFileSync(
    join(pdir, 'STATE.json'),
    JSON.stringify({
      $schemaVersion: 2,
      paperId: 'export-fixture',
      createdAt: new Date().toISOString(),
      sections: spec.sections.map((s, i) => ({ n: i + 1, slug: s.slug })),
    }),
  );
  writeFileSync(join(pdir, 'LIBRARY.json'), '{"$schemaVersion":1,"entries":[]}\n');
  writeFileSync(
    join(pdir, 'OUTLINE.md'),
    [
      `# ${spec.title ?? 'Export Fixture'}`,
      '',
      '| # | slug | title | depends_on | word target | assigned_sources |',
      '| --- | --- | --- | --- | --- | --- |',
      ...spec.sections.map((s, i) => `| ${i + 1} | ${s.slug} | ${s.title} | | 300 | ${(s.sources ?? []).join(', ')} |`),
      '',
    ].join('\n'),
  );
  writeFileSync(join(pdir, 'CITATIONS.bib'), spec.bib);
  if (spec.ris !== undefined) writeFileSync(join(pdir, 'CITATIONS.ris'), spec.ris);
  if (spec.intake !== undefined) writeFileSync(join(pdir, 'INTAKE.md'), spec.intake);
  if (spec.configToml !== undefined) writeFileSync(join(pdir, 'config.toml'), spec.configToml);
  const bib = await parseBibForPass1(spec.bib);
  for (const [i, s] of spec.sections.entries()) {
    const sdir = join(pdir, 'sections', `${String(i + 1).padStart(2, '0')}-${s.slug}`);
    mkdirSync(sdir, { recursive: true });
    writeFileSync(join(sdir, 'DRAFT.md'), s.draft);
    const sources = s.sources ?? [];
    writeFileSync(
      join(sdir, 'PLAN.md'),
      `---\nsection: ${i + 1}\nslug: ${s.slug}\ntitle: ${s.title}\nstatus: verified\nassigned_sources: [${sources.join(', ')}]\n` +
        `verified_against_draft_hash: ${computeDraftHash(Buffer.from(s.draft), sources)}\n---\n`,
    );
    const ackPath = join(sdir, 'ACKNOWLEDGEMENTS.json');
    for (const citekey of s.acknowledge ?? []) {
      const binding = workBinding(bib.entries.get(citekey) ?? {}, bib.fields.get(citekey));
      if (!binding) throw new Error(`compiledPaper: [@${citekey}] has no identifier to acknowledge`);
      await recordAcknowledgement(ackPath, {
        kind: 'retracted', citekey, work: binding.work, work_sha256: binding.sha256,
        reason: 'The fixture cites the retracted work knowingly.', acknowledged_at: new Date().toISOString(),
      });
    }
    writeVerificationFixture(sdir, {
      n: i + 1, slug: s.slug, draft: s.draft, assignedSources: sources, bibEntries: await fixtureBibHashes(spec.bib, s.draft),
      acknowledgementsSha256: readAcknowledgements(ackPath).sha256,
    });
  }
  const fromSections =
    [`# ${spec.title ?? 'Export Fixture'}`, ...spec.sections.map((s) => `## ${s.title}\n\n${s.draft.trim()}`)].join('\n\n') + '\n';
  writeFileSync(join(pdir, 'DRAFT.md'), fromSections);
  await writeCompileManifestFixture(root, spec.sections.map((s, i) => ({ n: i + 1, slug: s.slug })));
  if (spec.compiled !== undefined) writeFileSync(join(pdir, 'DRAFT.md'), spec.compiled);
  return root;
}

export interface CliRun {
  status: number | null;
  stdout: string;
  stderr: string;
  home: string;
  /** The signal that ended the run, which is SIGKILL when it outlived its time limit; null when it ended by itself. */
  signal: NodeJS.Signals | null;
}

/** What a run of the CLI may be given beyond its arguments. */
export interface CliRunOptions {
  /** How long the run may last before it is killed. Default 120 s. */
  timeoutMs?: number;
}

/** What runCli sets over the caller's environment: no key and no model, on the recorded registry answers. */
export const CLI_ON_CASSETTES: Readonly<Record<string, string | undefined>> = {
  ANTHROPIC_API_KEY: undefined,
  OPENAI_API_KEY: undefined,
  GPTZERO_API_KEY: undefined,
  PENSMITH_NO_LLM: '1',
  PENSMITH_OFFLINE: undefined,
  PENSMITH_TEST_CASSETTES: '1',
};

/**
 * Run the real CLI in `cwd` with its own HOME and data folders, no model, on
 * the recorded registry answers (tests/fixtures/cassettes): done checks every
 * citation it exports against the registries, so a fixture's works are
 * recorded there. Pass PENSMITH_OFFLINE: '1' to run offline, and CLAUDECODE:
 * '1' to run it as inside Claude Code (isolatedCliEnv removes the variables
 * that say so, whatever shell the test is run from).
 */
export function runCli(args: string[], cwd: string, extraEnv: Record<string, string> = {}, opts: CliRunOptions = {}): CliRun {
  const env = isolatedCliEnv(CLI_ON_CASSETTES, 'pensmith-export-home-');
  const home = env['HOME']!;
  env['USERPROFILE'] = home;
  Object.assign(env, extraEnv);
  const r = spawnSync(process.execPath, ['--import', TSX_LOADER, PENSMITH_TS, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: opts.timeoutMs ?? 120_000,
    // A process stuck in a blocking open does not act on SIGTERM.
    killSignal: 'SIGKILL',
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', home, signal: r.signal };
}

/**
 * What `done --yolo --raw --format <format>` prints, run with `env` in the
 * paper at `root`, once it is checked that done refused it (exit 2). A test
 * that runs done once per case passes the case's `label`, which opens the
 * failure's message. Whether anything was exported is nothingExported's
 * check, which a caller makes after its own checks of what done printed.
 */
export function refusedDone(root: string, format: 'md' | 'docx', env: Record<string, string> = {}, label?: string): string {
  const r = runCli(['done', '--yolo', '--raw', '--format', format], root, env);
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 2, label === undefined ? out : `${label}\n${out}`);
  return out;
}

/** Check that the paper at `root` holds no exported file. A failure's message opens with the case's `label`, when one is given. */
export function nothingExported(root: string, label?: string): void {
  const exportDir = join(root, '.paper', 'export');
  const message = label === undefined ? 'nothing is exported' : `${label}: nothing is exported`;
  assert.deepEqual(existsSync(exportDir) ? readdirSync(exportDir) : [], [], message);
}

/** The staging and holding folders of an export that are left in the paper's `.paper/` at `root`: none, once an export has ended. */
export function stagingFolders(root: string): string[] {
  return readdirSync(join(root, '.paper')).filter((n) => n.startsWith('.export-'));
}

/**
 * A new folder (named from `prefix`) holding a paper whose intake `pensmith
 * new` finished, from an assignment.txt and INTAKE_ANSWERS: its next step is
 * research.
 */
export function startedPaper(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  writeFileSync(join(root, 'assignment.txt'), 'Write a 2000-word essay on attention mechanisms.\n');
  const r = runCli(['new', '--answers', INTAKE_ANSWERS_JSON], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return root;
}

/** A new folder (named from `prefix`) holding an empty `.paper/` and `files` (name to text) beside it. */
export function projectWith(prefix: string, files: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(root, '.paper'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, name), text);
  return root;
}

/** The last decision line done printed when it needed an answer (`{"pending": …}`), parsed. */
export function pendingDecision(stdout: string): Record<string, unknown> {
  const line = stdout.split('\n').filter((l) => l.includes('{"pending":')).pop();
  if (line === undefined) throw new Error(`no decision line on stdout:\n${stdout}`);
  return JSON.parse(line.slice(line.indexOf('{"pending":'))) as Record<string, unknown>;
}

/** The confirmation `done` keeps for the answer of a paper in `root` (`.paper/gates/export.json`). */
export const keptGateFile = (root: string): string => join(paperGatesDir(root), 'export.json');

/** A CLI run as the CLI tests read it: the exit status, and stdout then stderr. */
export interface CliOutput { status: number | null; out: string }

/** runCli in `root` (on the recorded registry answers), as a CliOutput. */
export function cli(root: string, args: string[], env: Record<string, string> = {}): CliOutput {
  const r = runCli(args, root, env);
  return { status: r.status, out: r.stdout + r.stderr };
}

/** The entries `.paper/LIBRARY.json` in `root` holds, typed as the test reads them. */
export function storedEntries<T>(root: string): T[] {
  return (JSON.parse(readFileSync(join(root, '.paper', 'LIBRARY.json'), 'utf8')) as { entries: T[] }).entries;
}

/** True when `cmd --version` runs. */
export function hasTool(cmd: string): boolean {
  const r = spawnSync(cmd, ['--version'], { stdio: 'ignore', timeout: 10_000 });
  return r.status === 0;
}

/**
 * Skip option for a test that needs an external tool (pandoc, pdflatex).
 * PENSMITH_REQUIRE_EXPORT_TOOLS=1, set by the CI export lane, turns a missing
 * tool into a failure, so those tests cannot pass by skipping.
 */
export function needsTool(cmd: string): { skip: string | false } {
  if (hasTool(cmd)) return { skip: false };
  if (process.env['PENSMITH_REQUIRE_EXPORT_TOOLS'] === '1') {
    throw new Error(`${cmd} is required (PENSMITH_REQUIRE_EXPORT_TOOLS=1) but is not installed`);
  }
  return { skip: `${cmd} is not installed` };
}

/**
 * A PATH holding only a fake `pandoc` (a POSIX shell script) and node. The
 * script answers `--version` and otherwise runs `body`. Unless `readsJson` is
 * false, it also answers the verifier's read of a text into JSON (the Pandoc
 * cross-check) with an empty document, so `body` fakes only the export.
 */
export function fakePandocPath(body: string, { readsJson = true } = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'pensmith-fake-pandoc-'));
  const script = join(dir, 'pandoc');
  const json = readsJson
    ? `case " $* " in *" --to json "*) echo '{"pandoc-api-version":[1,23,1],"meta":{},"blocks":[]}'; exit 0;; esac\n`
    : '';
  writeFileSync(script, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "pandoc 3.1.3"; exit 0; fi\n${json}${body}\n`);
  chmodSync(script, 0o755);
  return [dir, dirname(process.execPath), '/bin', '/usr/bin'].join(delimiter);
}

/**
 * A PATH with no Pandoc and no TeX: one empty folder. The CLI runs from
 * process.execPath, so it needs nothing on PATH (and node may share a folder
 * with pandoc, so its own folder cannot be used).
 */
export function pathWithoutPandoc(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-no-pandoc-'));
}

/**
 * The two readings a test of a typed text runs in, each with its name, what
 * it adds to the environment and its test options: without Pandoc (a PATH
 * that has none) and with it. `pandoc` is the test file's own
 * needsTool('pandoc'), written there, where the export lane's guard looks.
 */
export function pandocLegs(pandoc: { skip: string | false }): ReadonlyArray<readonly [string, () => Record<string, string>, { skip?: string | false }]> {
  return [['without Pandoc', () => ({ PATH: pathWithoutPandoc() }), {}], ['with Pandoc', () => ({}), pandoc]];
}

/** A registrar of a test in both readings (pandocLegs), named `name, <reading>`. */
export function inBothReadings(pandoc: { skip: string | false }): (name: string, body: (env: Record<string, string>) => void | Promise<void>) => void {
  const legs = pandocLegs(pandoc);
  return (name, body) => {
    for (const [leg, env, opts] of legs) test(`${name}, ${leg}`, opts, () => body(env()));
  };
}
