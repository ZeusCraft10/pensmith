// bin/lib/pymupdf-shellout.ts — RSCH-05b graceful-absent PyMuPDF subprocess wrapper.
//
// =====================================================================
//   Graceful-absent is the DESIGNED path (not an error case)
// =====================================================================
// `pymupdfShellout` attempts to extract higher-fidelity PDF text by shelling
// out to a Python interpreter and using the `fitz` (PyMuPDF) module. It is the
// fallback that `bin/lib/pdf-text.ts` reaches for ONLY when `pdf-parse` returns
// near-empty text (the image-only / scanned-PDF heuristic).
//
// On THIS build machine `python3 -c "import fitz"` FAILS (the wheel is
// pip-installed at 1.27.2.3 but unimportable under Python 3.13 — a binary
// compatibility issue). So the absent-fitz path is the one CI exercises every
// run. The contract is therefore: on ANY subprocess failure — python3 absent
// (ENOENT), `fitz` unimportable (non-zero exit), or a 15s timeout — this
// function returns `null` and NEVER throws. The caller treats `null` as
// "PyMuPDF unavailable" and degrades to the near-empty pdf-parse text + a WARN;
// the PDF source stays usable (Pitfall 5).
//
// =====================================================================
//   No shell-injection surface (T-08-03-01)
// =====================================================================
// We use `execFile` with an ARGS ARRAY — NOT a shell string — so there is no
// shell to interpret metacharacters in the first place. The only path that
// reaches the interpreter is an INTERNALLY-generated file path (never user
// input), and it is embedded into the Python `-c` script via `JSON.stringify`,
// so it arrives as a properly-quoted Python string literal with no metacharacter
// injection surface. The untrusted PDF BYTES go to disk (a file in a fresh folder), never to
// the command line.
//
// =====================================================================
//   Resource hygiene (T-08-03-02 / T-08-03-06)
// =====================================================================
// - timeout 15s + maxBuffer 10MB bound a runaway/hung interpreter; either ->
//   caught -> null.
// - The PDF is written to a fresh folder of its own, which is ALWAYS removed in
//   a `finally` (errors ignored) so PDF bytes do not leak to disk.
//
// =====================================================================
//   No code from the paper folder
// =====================================================================
// Python run with `-c` puts its current folder first on the module path, and
// the CLI runs in the paper folder, which may have come from someone else: a
// `fitz.py` there would run as the user. So Python runs isolated (`-I`: no
// current folder, no PYTHON* variables, no user site-packages on the path)
// from that fresh, empty folder, which on Windows is also where a bare
// `python` would be looked for first. The user's own site-packages is then
// added back at the end of the path, since `pip install --user pymupdf` puts
// PyMuPDF there; only the user can write to it. Python is given only the
// variables it needs to run and find that folder, never the API keys or
// other settings pensmith itself was given.

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as os from 'node:os';
import * as path from 'node:path';
import { atomicWriteFile, makeTempDir, removePath } from './atomic-write.js';

const execFileAsync = promisify(execFile);

/** Hard ceiling on the PyMuPDF subprocess; a hung interpreter is caught -> null. */
const PYMUPDF_TIMEOUT_MS = 15_000;

/** Cap on captured stdout so an adversarial PDF cannot exhaust memory. */
const PYMUPDF_MAX_BUFFER = 10 * 1024 * 1024;

/**
 * Candidate Python interpreters to try, in order. `PENSMITH_PYTHON` (when set)
 * is the SOLE candidate — tests point it at a nonexistent path to force the
 * ENOENT/null degradation path; operators on exotic setups use it to pin one.
 *
 * Without an override we try the common interpreter names (audit #37): on
 * Windows `python3` is usually absent and the real interpreter is `python` or
 * the `py` launcher, so Windows tries those FIRST. The previous hardcoded
 * `python3` meant the PyMuPDF fallback never ran on a standard Windows install.
 */
export function pythonCandidates(): string[] {
  const override = process.env.PENSMITH_PYTHON;
  if (typeof override === 'string' && override.length > 0) return [override];
  return process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'];
}

/**
 * The variables Python needs to run, find the user's site-packages and write
 * text: the search path, the home and profile folders, the temp folder, the
 * locale and, on Windows, the system folder. Names are matched in any case,
 * as Windows does, and kept as spelled.
 */
const PYTHON_VARS = new Set([
  'PATH', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PYTHONUSERBASE',
  'SYSTEMROOT', 'WINDIR', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'LC_CTYPE',
]);

/** `env` cut down to the variables in PYTHON_VARS. */
export function pythonEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && PYTHON_VARS.has(k.toUpperCase())) out[k] = v;
  return out;
}

/**
 * Attempt a higher-fidelity PDF text extraction via the Python `fitz` (PyMuPDF)
 * module, used as a fallback when `pdf-parse` yields near-empty text.
 *
 * Contract:
 *   - Writes `buf` to an internally-generated file in a fresh folder (never a
 *     user-supplied path), shells out to `<python> -I -c "...import fitz..."`
 *     from that folder via execFile with an ARGS ARRAY and only the variables
 *     Python needs (pythonEnv), and returns the text.
 *   - Returns `null` (NEVER throws) on ANY failure: interpreter absent (ENOENT),
 *     `import fitz` failing (non-zero exit), timeout, or empty output.
 *   - The folder is ALWAYS removed in a `finally` (errors ignored).
 */
export async function pymupdfShellout(buf: Buffer): Promise<string | null> {
  let dir: string | undefined;
  try {
    // An internal path in a fresh folder, never derived from user input; the
    // folder is also Python's current folder, so it holds nothing to import.
    dir = await makeTempDir(os.tmpdir(), 'pensmith-pdf-');
    const pdf = path.join(dir, 'scan.pdf');
    // Write the untrusted PDF bytes through the atomic-write chokepoint
    // (direct fs.writeFile is banned outside bin/lib/atomic-write.ts). No
    // fsync: the file lives only as long as the Python run below.
    await atomicWriteFile(pdf, buf, { fsync: false });
    // The path is JSON.stringify-embedded into the Python source so it
    // arrives as a quoted Python string literal — no shell, no metacharacters.
    const script = [
      'import site, sys',
      'sys.path.append(site.getusersitepackages())',
      'import fitz',
      `doc = fitz.open(${JSON.stringify(pdf.replace(/\\/g, '/'))})`,
      'text = "".join(page.get_text() for page in doc)',
      'sys.stdout.write(text)',
    ].join('; ');
    // Try each candidate interpreter in order; the first that runs AND has
    // `fitz` wins (audit #37). An absent interpreter (ENOENT), one without fitz
    // (non-zero exit), or a timeout just advances to the next candidate. If none
    // succeed the loop falls through to null — graceful degradation, the caller
    // falls back to pdf-parse text.
    const env = pythonEnv();
    for (const bin of pythonCandidates()) {
      try {
        const { stdout } = await execFileAsync(bin, ['-I', '-c', script], {
          cwd: dir,
          env,
          timeout: PYMUPDF_TIMEOUT_MS,
          maxBuffer: PYMUPDF_MAX_BUFFER,
        });
        if (typeof stdout === 'string' && stdout.length > 0) return stdout;
      } catch {
        // This interpreter is absent or lacks fitz — try the next candidate.
      }
    }
    return null;
  } catch {
    // A failure OUTSIDE the per-interpreter loop (e.g. the PDF write).
    return null;
  } finally {
    if (dir !== undefined) await removePath(dir).catch(() => {});
  }
}
