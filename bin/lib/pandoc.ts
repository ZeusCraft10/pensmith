// bin/lib/pandoc.ts — every Pandoc run.
//
// The export renders the paper with Pandoc, and the verifier asks Pandoc how
// it reads a draft (bin/lib/verify/pandoc-reading.ts). Both spawn it here,
// with the same reader options, so what the verifier compares against is how
// the export reads the text.

import { execFile } from 'node:child_process';

/** How Pandoc reads a draft: the export and the verifier's cross-check alike. */
export const PANDOC_READER: readonly string[] = ['--from', 'markdown'];

/** Why a Pandoc run gave no output. */
export type PandocFailureKind = 'missing' | 'timeout' | 'failed';

export class PandocError extends Error {
  constructor(
    /** missing: no `pandoc` on PATH; timeout: it did not finish; failed: it exited with an error or wrote too much. */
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
}

/** Run `pandoc` with `args`; its stdout and stderr, or a PandocError. */
export function runPandoc(args: readonly string[], opts: PandocRunOptions): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'pandoc',
      [...args],
      { cwd: opts.cwd, timeout: opts.timeoutMs ?? 180_000, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ stdout: String(stdout), stderr: String(stderr ?? '') });
          return;
        }
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null; stderr?: string };
        const errText = String(stderr ?? e.stderr ?? '');
        if (e.code === 'ENOENT') reject(new PandocError('missing', undefined, errText));
        else if (e.killed || e.signal) reject(new PandocError('timeout', undefined, errText));
        else reject(new PandocError('failed', e.code ?? undefined, errText));
      },
    );
    // A Pandoc that is missing or exits early closes its stdin; the callback
    // reports that, so a write that fails is not an error of its own.
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(opts.input ?? '');
  });
}
