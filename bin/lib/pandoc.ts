// bin/lib/pandoc.ts — every Pandoc reading and export.
//
// The export renders the paper with Pandoc, and the verifier asks Pandoc how
// it reads a draft (bin/lib/verify/pandoc-reading.ts). Both spawn it here,
// with the same reader options, so what the verifier compares against is how
// the export reads the text. (The presence checks that ask `pandoc
// --version` run it on their own.) It runs the pandoc of the first absolute
// PATH folder, never one a relative PATH entry finds in the folder it runs
// in, and gives it a PATH of absolute folders only.

import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { absolutePathEnv, programToRun } from './ecosystem-presence.js';
import { realPathStrict } from './paths.js';

/**
 * How Pandoc reads a draft: the export and the verifier's cross-check alike.
 * The text is model-written or hand-edited, so nothing in it is passed on as
 * a command:
 *   - no YAML block is read as document metadata, where `references:` would
 *     replace the checked bibliography (the verifier blocks such a block
 *     too: metadata-block.ts); the title comes from the outline;
 *   - raw TeX (`\input{…}`) and raw-format blocks (```{=latex}) are read as
 *     the text they are, so TeX never runs a command from the draft.
 */
export const PANDOC_READER: readonly string[] = ['--from', 'markdown-yaml_metadata_block-raw_tex-raw_attribute'];

/**
 * The TeX engine's environment for a PDF export: kpathsea reads and writes
 * only files in TeX's own working folder (no absolute path, no `..`, no dot
 * file), and no shell command runs. TeX math is passed to TeX as written; the
 * exporter refuses math Pandoc's math reader does not read before TeX runs
 * (pandocRefusal), and this keeps `$\input{/a/file}$` from putting a local
 * file in the PDF should anything pass that. MiKTeX does not read these
 * variables, so on MiKTeX that refusal is the only guard.
 *
 * `openin_any=p` also refuses any path with a part that starts with a dot, and
 * Pandoc writes TeX's input in a folder of the system temporary folder, so a
 * temporary folder under a dot folder (~/.cache/tmp) makes every PDF fail
 * before TeX reads a word: texTempRoot finds one TeX may read.
 */
export const TEX_SANDBOX_ENV: Readonly<Record<string, string>> = { openin_any: 'p', openout_any: 'p', shell_escape: 'f' };

/** What kpathsea prints when it refuses a file under TEX_SANDBOX_ENV. */
export const TEX_REFUSED_READ = /Not (?:reading from|writing to) (.+?) \(open(?:in|out)_any = p\)/;

/**
 * What pdflatex prints for a character it has no definition for: the
 * character as printed (group 1) and its code point in hex (group 2). Its
 * message wraps after the code point, and an older LaTeX words it as an
 * inputenc error with the package's tag at the start of the next line.
 */
export const TEX_UNSET_CHARACTER = /Unicode character (\S*?)\s*\(U\+([0-9A-F]{4,6})\)\s+(?:\(inputenc\)\s+)?not set up for use with LaTeX/;

/**
 * The folder for TeX's temporary files that a PDF export uses: the real path
 * of the first of `candidates` that is a writable folder with no part of its
 * path starting with a dot, which is what TeX's sandbox (TEX_SANDBOX_ENV)
 * will open a file in; null when there is none. The real path is the one
 * returned, as it is the one TeX is given and a link can hide a dot folder.
 * Windows has only its own temporary folder to offer.
 */
export function texTempRoot(
  candidates: readonly string[] = process.platform === 'win32' ? [tmpdir()] : [tmpdir(), '/tmp', '/var/tmp'],
): string | null {
  for (const candidate of candidates) {
    let real: string;
    try {
      real = realPathStrict(candidate);
      if (!statSync(real).isDirectory()) continue;
      accessSync(real, constants.W_OK | constants.X_OK);
    } catch {
      continue;
    }
    if (!real.split(/[\\/]/).some((part) => part.startsWith('.'))) return real;
  }
  return null;
}

/** Why a Pandoc run gave no output. */
export type PandocFailureKind = 'missing' | 'timeout' | 'failed';

export class PandocError extends Error {
  constructor(
    /** missing: no `pandoc` in an absolute PATH folder; timeout: it did not finish; failed: it exited with an error or wrote too much. */
    readonly kind: PandocFailureKind,
    /** Its exit code, when it exited with one. */
    readonly code: number | string | undefined,
    /** What it wrote to stderr. */
    readonly stderr: string,
  ) {
    super(kind === 'missing' ? 'Pandoc is not installed.' : kind === 'timeout' ? 'Pandoc did not finish in time.' : `Pandoc failed (exit ${String(code ?? '?')}).`);
    this.name = 'PandocError';
  }
}

export interface PandocRunOptions {
  cwd: string;
  /** Text for its stdin; none closes stdin at once. */
  input?: string;
  /** Default 3 minutes. */
  timeoutMs?: number;
  /** The most it may write to stdout or stderr, in bytes; default 64 MiB. */
  maxBuffer?: number;
  /** Variables added to the inherited environment. */
  env?: Readonly<Record<string, string>>;
}

const MAX_OUTPUT = 64 * 1024 * 1024;

/** The last `n` lines of Pandoc's stderr `s`. */
export function lastLines(s: string, n = 12): string {
  return s.trim().split(/\r?\n/).slice(-n).join('\n');
}

/**
 * Run `pandoc` with `args`; its stdout and stderr, or a PandocError. A
 * RelativeProgramPathError (exit 2) when PATH offers pandoc only through a
 * relative entry.
 */
export function runPandoc(args: readonly string[], opts: PandocRunOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const program = programToRun('pandoc', opts.cwd);
    if (program === null) {
      reject(new PandocError('missing', undefined, ''));
      return;
    }
    const maxBuffer = opts.maxBuffer ?? MAX_OUTPUT;
    const child = execFile(
      program,
      args,
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 180_000, maxBuffer, env: absolutePathEnv({ ...process.env, ...opts.env }) },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ stdout: String(stdout), stderr: String(stderr ?? '') });
          return;
        }
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; stderr?: string };
        const errText = String(stderr ?? e.stderr ?? '');
        if (e.code === 'ENOENT') reject(new PandocError('missing', undefined, errText));
        // Node kills a child that writes past maxBuffer, so this comes before
        // the check for a kill: it failed, it did not run out of time.
        else if (e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          reject(new PandocError('failed', undefined, `${errText}\nPandoc wrote more output than the ${maxBuffer} bytes allowed.`));
        } else if (e.killed || e.signal) reject(new PandocError('timeout', undefined, errText));
        else reject(new PandocError('failed', e.code ?? undefined, errText));
      },
    );
    // A Pandoc that is missing or exits early closes its stdin; the callback
    // reports that, so a write that fails is not an error of its own.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(opts.input ?? '');
  });
}
