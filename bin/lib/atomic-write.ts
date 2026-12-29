// bin/lib/atomic-write.ts — atomic-write chokepoint per ARCH-05 / D-07 / D-04.
//
// Crash-safe write contract (D-04):
//   1. write to {target}.{nonce}.tmp via O_WRONLY|O_CREAT|O_EXCL ('wx')
//   2. fsync(tmp_fd)
//   3. rename(tmp, target)        ← POSIX/NTFS rename is atomic
//   4. fsync(dir_fd)              ← durability across power-loss
//
// Windows quirk (RESEARCH §RQ-8 Pitfall A, D-04):
//   Step 4 raises EPERM on Windows. We swallow EPERM (rename is sufficient
//   for atomicity on NTFS — the dir-fsync is the durability cherry-on-top,
//   not a correctness requirement). All other fsync errors re-throw.
//
// Linux/9p/tmpfs quirk: ENOSYS from fsync — also swallow.
// EISDIR can fire on some VFS layers when fsync'ing a dirfd — also swallow.
//
// Cross-device fallback (EXDEV): rename across mount points fails with
// EXDEV. We fall back to copyFile + unlink(tmp). The rename() and copy
// are both crash-safe in the sense that the target is either fully old
// or fully new — partial-target is impossible.
//
// This is the SOLE file in the repo allowed to call fs.writeFile-family
// methods (fs.writeFile, fs.promises.writeFile, FileHandle#writeFile).
// The eslint chokepoint at eslint.config.js (D-07) enforces it via a
// per-file exemption forward-declared in W0.
//
// It is also the sole production file that calls the node:fs readers: every
// read goes through readFileGuarded(Sync) and readdirGuarded(Sync), which
// refuse a path under .paper/ whose real path leaves the paper folder, so a
// link in a shared paper can never put one of the user's own files in a
// prompt or an export. eslint.config.js bans the readers everywhere else.
// readFileOrNullSync and readdirOrNullSync are their best-effort forms: null
// for what cannot be read, while a link out of .paper/ is still refused, so a
// caller's fallback never turns the refusal into a missing file.
//
// Inside .paper/ a file is opened without waiting (O_NONBLOCK) and what was
// opened is asked what it is before a byte moves: a named pipe, a socket or a
// device there is refused (PaperNotAFileError), because opening a pipe waits
// for the other end and would stop the command for good. Asking the opened
// descriptor, not the name, leaves no moment in which the file can be swapped
// for a pipe between the check and the open.

import type { FileHandle } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { closeSync, constants as fsConstants, fstatSync, lstatSync, openSync, readdirSync, readFileSync, realpathSync, statSync, type Dirent, type Stats } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { EXIT_ERROR, EXIT_REFUSED } from './exit-codes.js';
import { isFolder, isInPaperFolder, isPaperFolderName } from './paths.js';

export interface AtomicWriteOptions {
  encoding?: BufferEncoding;
  mode?: number;
  fsync?: boolean;
}

const DEFAULT_MODE = 0o644;

/** True during `--dry-run`, which may not change any file. */
export function isDryRun(): boolean {
  return process.env['PENSMITH_DRY_RUN'] === '1';
}

/** Thrown for a write attempted during a dry run. */
export class DryRunWriteError extends Error {
  readonly code = 'PENSMITH_DRY_RUN';
  // An error and not a refusal of what was typed: no step runs in a dry run, so one that tried to write is the engine's.
  readonly exitCode = EXIT_ERROR;
  constructor(readonly targetPath: string) {
    super(`dry run: refused to write ${targetPath} (a dry run changes nothing)`);
    this.name = 'DryRunWriteError';
  }
}

/**
 * What a refused write or read of a paper file through the link `link` says.
 * Two returns and not one choice: the guard's bundle ships readable, and
 * esbuild would print the two messages on one line.
 */
function linkRefusal(targetPath: string, link: string, op: 'write' | 'read'): string {
  if (op === 'write') {
    return (
      `refused to write ${targetPath}: ${link} is a symbolic link, and pensmith never writes through a link ` +
      'in .paper/ (it could point at any file). Replace the link with the real file or folder.'
    );
  }
  return (
    `refused to read ${targetPath}: ${link} is a symbolic link that leads out of .paper/, and pensmith never ` +
    'reads a paper file from outside its .paper/ folder (the link could point at any of your files, and what ' +
    'pensmith reads can go to the model or into an export). Replace the link with the real file or folder.'
  );
}

/**
 * Thrown for a write under `.paper/` that would go through a symbolic link
 * (the paper folder itself, a folder in it, or the file written), or for a
 * read of a file under `.paper/` whose real path leaves the paper folder.
 */
export class PaperLinkError extends Error {
  readonly code = 'PENSMITH_PAPER_LINK';
  readonly exitCode = EXIT_REFUSED;
  constructor(readonly targetPath: string, readonly link: string, readonly op: 'write' | 'read' = 'write', message?: string) {
    super(message ?? linkRefusal(targetPath, link, op));
    this.name = 'PaperLinkError';
  }
}

/**
 * Refuses a folder where pensmith keeps the file `file`, as a link is refused:
 * nothing can be read from it, and what belongs there could not be saved.
 * `kept` is what that is, in the words of the refusal ("draft").
 */
export function refuseFolderAt(file: string, kept: string): void {
  if (!isFolder(file)) return;
  throw new PaperLinkError(file, file, 'read', `refused to read ${file}: it is a folder, not a file, so no ${kept} can be kept there. Move or remove it.`);
}

/**
 * Thrown for a read or write of a file in `.paper/` that is not a regular
 * file: a named pipe, a socket or a device. Opening a pipe blocks until
 * something is on its other end, so a pipe left in a shared paper folder in
 * place of SESSION.log or STATE.json would stop every command. It is a
 * PaperLinkError so that everything that refuses a link refuses this the same
 * way, with exit 2 and one line.
 */
export class PaperNotAFileError extends PaperLinkError {
  constructor(targetPath: string, op: 'write' | 'read') {
    super(
      targetPath,
      targetPath,
      op,
      `refused to ${op} ${targetPath}: it is not a regular file (a named pipe, socket or device), and pensmith ` +
        'never opens one in .paper/ (it could stop every command). Remove it.',
    );
    this.name = 'PaperNotAFileError';
  }
}

/**
 * Thrown for a write under `.paper/` whose way leads through a file, a named
 * pipe or a device where pensmith keeps a folder (`.paper/work` that is a
 * file). Nothing can be kept below it, and lstat answers the path below it
 * with ENOTDIR, which reached the person as a stack trace. It is a
 * PaperLinkError so that everything that refuses a link refuses this the same
 * way, with exit 2 and one line.
 */
export class PaperNotAFolderError extends PaperLinkError {
  constructor(targetPath: string, notFolder: string) {
    super(
      targetPath,
      notFolder,
      'write',
      `refused to write ${targetPath}: ${notFolder} is not a folder (it is a file, a named pipe or a device), ` +
        'so nothing can be kept in it. Move or remove it.',
    );
    this.name = 'PaperNotAFolderError';
  }
}

/**
 * Refuse a write to `targetPath` when a symbolic link stands between the
 * paper folder and it: `.paper` itself, any folder under it on the way, and,
 * with `checkTarget`, the file itself. A paper folder can be shared (a
 * cloned repo, a zip) with a link such as `.paper/SESSION.log -> ~/.bashrc`;
 * following it would let a stranger's folder choose which of the user's files
 * pensmith appends to. Paths with no `.paper` component (the user's own
 * folders, pensmith's data folder) are not checked: links there are the
 * user's. A part of the path that does not exist yet is not a link, and
 * nothing below it can be either.
 */
async function assertNoLinkInPaper(targetPath: string, checkTarget = true): Promise<void> {
  const parts = path.resolve(targetPath).split(path.sep);
  const start = parts.findIndex(isPaperFolderName);
  if (start < 0) return;
  const last = checkTarget ? parts.length : parts.length - 1;
  for (let i = start + 1; i <= last; i++) {
    const at = parts.slice(0, i).join(path.sep) || path.sep;
    let entry: Stats;
    try {
      entry = await fsp.lstat(at);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      if (code === 'ENOENT') return;
      // An entry from `.paper` down that is no folder is refused below before the one under it is looked at,
      // so only `.paper` itself gets here: the entry above it, which nothing looked at, is what is not a folder.
      if (code === 'ENOTDIR') throw new PaperNotAFolderError(targetPath, parts.slice(0, i - 1).join(path.sep) || path.sep);
      throw err;
    }
    if (entry.isSymbolicLink()) throw new PaperLinkError(targetPath, at);
    // Something is to be kept below this entry, so it has to be a folder. A POSIX system says so by
    // answering ENOTDIR for the entry below it; Windows answers that one with ENOENT, which reads as
    // "not made yet", so the entry itself is what is looked at.
    if (i < parts.length && !entry.isDirectory()) throw new PaperNotAFolderError(targetPath, at);
  }
}

/**
 * Refuse, as a write of `file` would, when the way to it cannot hold it: a
 * link, or an entry that is no folder, between `.paper` and the folder `file`
 * is to be in. For a file that somebody else writes, which has to be
 * possible before it is asked for. Neither `file` nor anything below `.paper`
 * is written, opened or read; only what each entry on the way is.
 */
export function assertWayToFile(file: string): Promise<void> {
  return assertNoLinkInPaper(file, false);
}

/**
 * Refuse a read of `target` when its real path leaves the `.paper` folder it
 * is in: the paper folder is itself a link, or a link in it (a folder on the
 * way, or the file) leads outside it. A shared paper folder can carry
 * `.paper/sections/01-x/DRAFT.md -> ~/.netrc`; following it would put one of
 * the user's own files in a model's prompt or in an export. A link that stays
 * inside the paper folder is read as usual, and so is any path with no
 * `.paper` part (the user's own files, pensmith's data and package folders).
 * A path that does not exist is left for the read to report.
 */
function assertReadInPaper(target: string): void {
  const abs = path.resolve(target);
  const parts = abs.split(path.sep);
  let at = -1;
  for (let i = parts.length - 1; i >= 0 && at < 0; i--) if (isPaperFolderName(parts[i]!)) at = i;
  if (at < 0) return;
  // The first link from the paper folder down to the file, which is what the
  // user has to replace. With none, the real path is the paper folder's plus
  // the rest, which cannot leave it, so no real path is worked out.
  let link: string | null = null;
  try {
    for (let i = at + 1; i <= parts.length && link === null; i++) {
      const p = parts.slice(0, i).join(path.sep) || path.sep;
      if (lstatSync(p).isSymbolicLink()) link = p;
    }
  } catch {
    return; // Missing: the read itself says so.
  }
  if (link === null) return;
  const paper = parts.slice(0, at + 1).join(path.sep) || path.sep;
  if (link === paper) throw new PaperLinkError(target, paper, 'read');
  let paperReal: string;
  let real: string;
  try {
    paperReal = realpathSync(paper);
    real = realpathSync(abs);
  } catch {
    return; // A link to nothing: the read itself says so.
  }
  if (real === paperReal || real.startsWith(paperReal + path.sep)) return;
  throw new PaperLinkError(target, link, 'read');
}

/**
 * The file `file` as bytes, or as text in `encoding`. Every read of a file
 * goes through these readers, so none follows a link out of `.paper/`
 * (assertReadInPaper). A file descriptor (0 for stdin) is read as it is.
 */
export function readFileGuardedSync(file: string | number): Buffer;
export function readFileGuardedSync(file: string | number, encoding: BufferEncoding): string;
export function readFileGuardedSync(file: string | number, encoding?: BufferEncoding): string | Buffer {
  if (typeof file !== 'string' || !isInPaperFolder(file)) return readFileSync(file, encoding);
  assertReadInPaper(file);
  const fd = openInPaperSync(file);
  try {
    return readFileSync(fd, encoding);
  } finally {
    closeSync(fd);
  }
}

/** readFileGuardedSync, asynchronously. */
export async function readFileGuarded(file: string): Promise<Buffer>;
export async function readFileGuarded(file: string, encoding: BufferEncoding): Promise<string>;
export async function readFileGuarded(file: string, encoding?: BufferEncoding): Promise<string | Buffer> {
  if (!isInPaperFolder(file)) return fsp.readFile(file, encoding);
  assertReadInPaper(file);
  const fh = await openInPaper(file);
  try {
    return await fh.readFile(encoding);
  } finally {
    await fh.close().catch(() => {
      /* best-effort close */
    });
  }
}

/** The flags that open `file` in .paper/ for reading without waiting for a writer. */
const READ_IN_PAPER = fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0);

/** What opened descriptor `st` describes can be read: a regular file, or a folder (whose read says EISDIR as it always did). */
const isReadable = (st: { isFile(): boolean; isDirectory(): boolean }): boolean => st.isFile() || st.isDirectory();

/**
 * Whether an open of `file`, which is in .paper/, failed because the file is
 * not a regular file or a folder: a socket, a pipe with no reader opened for
 * writing, or a device that is not there. Linux answers all three with ENXIO,
 * and that answer is trusted as it is: the path can be swapped for a regular
 * file, or taken away, between the failed open and the stat below, and the
 * open's answer must not then turn into a raw ENXIO (or, for the best-effort
 * reader, into "nothing there"). Other systems answer a socket with another
 * error (macOS and the BSDs say EOPNOTSUPP), under a name Node may not carry,
 * so a failure that is not ENXIO is decided by the file itself. Nothing is read
 * from it, only what it is.
 */
function isNotAFile(err: unknown, file: string): boolean {
  if ((err as NodeJS.ErrnoException | null)?.code === 'ENXIO') return true;
  try {
    // A file that is not there is the common miss: asked without an error made.
    const st = statSync(file, { throwIfNoEntry: false });
    return st !== undefined && !isReadable(st);
  } catch {
    return false; // Out of reach: the open's own error says so.
  }
}

/** Open `file`, which is in .paper/, for reading, refusing it when it is not a regular file or a folder. The caller closes the descriptor returned. */
function openInPaperSync(file: string): number {
  let fd: number;
  try {
    fd = openSync(file, READ_IN_PAPER);
  } catch (err) {
    if (isNotAFile(err, file)) throw new PaperNotAFileError(file, 'read');
    throw err;
  }
  try {
    if (!isReadable(fstatSync(fd))) throw new PaperNotAFileError(file, 'read');
  } catch (err) {
    closeSync(fd);
    throw err;
  }
  return fd;
}

/** openInPaperSync, asynchronously. The caller closes the handle returned. */
async function openInPaper(file: string): Promise<FileHandle> {
  let fh: FileHandle;
  try {
    fh = await fsp.open(file, READ_IN_PAPER);
  } catch (err) {
    if (isNotAFile(err, file)) throw new PaperNotAFileError(file, 'read');
    throw err;
  }
  try {
    if (!isReadable(await fh.stat())) throw new PaperNotAFileError(file, 'read');
  } catch (err) {
    await fh.close().catch(() => {
      /* best-effort close */
    });
    throw err;
  }
  return fh;
}

/**
 * The names in folder `dir` (or its entries, with `withFileTypes`), never
 * listed through a link out of `.paper/`.
 */
export function readdirGuardedSync(dir: string): string[];
export function readdirGuardedSync(dir: string, options: { withFileTypes: true }): Dirent[];
export function readdirGuardedSync(dir: string, options?: { withFileTypes: true }): string[] | Dirent[] {
  assertReadInPaper(dir);
  return options ? readdirSync(dir, options) : readdirSync(dir);
}

/** readdirGuardedSync, asynchronously. */
export async function readdirGuarded(dir: string): Promise<string[]>;
export async function readdirGuarded(dir: string, options: { withFileTypes: true }): Promise<Dirent[]>;
export async function readdirGuarded(dir: string, options?: { withFileTypes: true }): Promise<string[] | Dirent[]> {
  assertReadInPaper(dir);
  return options ? fsp.readdir(dir, options) : fsp.readdir(dir);
}

/**
 * readFileGuardedSync for a read that may find nothing: null when the file
 * cannot be read (missing, a folder, no permission). A link out of `.paper/`
 * is still refused (PaperLinkError), never read as a missing file.
 */
export function readFileOrNullSync(file: string): Buffer | null;
export function readFileOrNullSync(file: string, encoding: BufferEncoding): string | null;
export function readFileOrNullSync(file: string, encoding?: BufferEncoding): string | Buffer | null {
  try {
    return encoding ? readFileGuardedSync(file, encoding) : readFileGuardedSync(file);
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    return null;
  }
}

/** The most `readRegularFileOrNullSync` reads of a file: a file pensmith keeps in a paper folder is far smaller. */
export const MAX_PLAIN_READ_BYTES = 256 * 1024;

/**
 * The text of the regular file at `file`, or null for anything else: a link,
 * a pipe, a folder, a file larger than `maxBytes` (MAX_PLAIN_READ_BYTES
 * unless given), one that cannot be read, or, with `oneName`, a file that has
 * a second name (a hard link). For a file somebody else may own, where nothing may stop the
 * reader: it is opened without following a link or waiting for a writer, and
 * its kind and size are read from what was opened, so a file swapped for a
 * pipe after it was looked at cannot hold it up. It never throws.
 */
export function readRegularFileOrNullSync(file: string, opts: { maxBytes?: number; oneName?: boolean } = {}): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0) | (fsConstants.O_NOFOLLOW ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > (opts.maxBytes ?? MAX_PLAIN_READ_BYTES) || (opts.oneName === true && stat.nlink !== 1)) return null;
    return readFileSync(fd, 'utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** readdirGuardedSync, or null when folder `dir` cannot be listed; a link out of `.paper/` is still refused. */
export function readdirOrNullSync(dir: string): string[] | null {
  try {
    return readdirGuardedSync(dir);
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    return null;
  }
}

/** Create folder `dir` and any missing parents, never through a link in `.paper/`. */
export async function ensureDir(dir: string): Promise<void> {
  assertWritable(dir);
  await assertNoLinkInPaper(dir);
  await fsp.mkdir(dir, { recursive: true });
}

/**
 * A dry run may write only inside a `.dry-run` folder (a scratch overlay such
 * as `.paper/.dry-run/`). Every write in this module checks here first, so a
 * code path that forgets about dry runs still cannot change a real artifact.
 */
function assertWritable(targetPath: string): void {
  if (!isDryRun()) return;
  if (path.resolve(targetPath).split(path.sep).includes('.dry-run')) return;
  throw new DryRunWriteError(targetPath);
}

/**
 * fsync a directory fd to flush the new directory entry to disk.
 * Swallows the errors that are platform-expected and not correctness bugs:
 *   - EPERM   on Windows (NTFS rejects directory fsync; rename is already
 *             atomic on NTFS, so this is a best-effort no-op)
 *   - ENOSYS  on tmpfs / 9p / overlayfs / WSL drvfs (filesystem says "I
 *             don't implement fsync on dirs")
 *   - EISDIR  on some VFS layers
 * Re-throws all other errors (EBADF, EACCES, ENOSPC, ...).
 */
async function syncDir(dir: string): Promise<void> {
  let dirFd: FileHandle | undefined;
  try {
    dirFd = await fsp.open(dir, 'r');
    await dirFd.sync();
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === 'EPERM' || code === 'ENOSYS' || code === 'EISDIR') {
      return;
    }
    throw err;
  } finally {
    if (dirFd) {
      await dirFd.close().catch(() => {
        /* best-effort close */
      });
    }
  }
}

/**
 * Crash-safe write of `data` to `targetPath`.
 *
 * Algorithm (per D-04):
 *   1. mkdir -p dirname(targetPath)
 *   2. tmpPath = `${targetPath}.${12hex-nonce}.tmp`
 *   3. open tmpPath with O_WRONLY|O_CREAT|O_EXCL, mode 0o644 (or opts.mode)
 *   4. writeFile(data); fsync(tmp_fd); close
 *   5. rename(tmpPath, targetPath)
 *   6. fsync(dirFd) — best-effort on Windows (EPERM swallowed)
 *
 * On any error before rename: best-effort unlink(tmpPath); re-throw.
 * On EXDEV from rename: copyFile + unlink fallback.
 *
 * `opts.fsync = false` skips both the file fsync and the dir fsync (used
 * by hot tests where durability across power-loss is irrelevant).
 */
export async function atomicWriteFile(
  targetPath: string,
  data: string | Buffer,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  assertWritable(targetPath);
  await assertNoLinkInPaper(targetPath);
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });

  const nonce = randomBytes(6).toString('hex');
  const tmpPath = `${targetPath}.${nonce}.tmp`;
  const mode = opts.mode ?? DEFAULT_MODE;
  const doFsync = opts.fsync !== false;
  const encoding = opts.encoding ?? 'utf8';

  let fh: FileHandle | undefined;
  try {
    // 'wx' = O_WRONLY|O_CREAT|O_EXCL — fails if tmpPath already exists.
    // The 12-hex nonce makes a collision astronomically unlikely; if it
    // does happen, the EEXIST surfaces as a write error and the caller
    // can retry.
    fh = await fsp.open(tmpPath, 'wx', mode);
    if (typeof data === 'string') {
      await fh.writeFile(data, { encoding });
    } else {
      await fh.writeFile(data);
    }
    if (doFsync) {
      await fh.sync();
    }
    await fh.close();
    fh = undefined;

    try {
      await fsp.rename(tmpPath, targetPath);
    } catch (renameErr) {
      const code = (renameErr as NodeJS.ErrnoException | null)?.code;
      if (code === 'EXDEV') {
        // Cross-device rename: copy then unlink. Both target states
        // (old / new) remain consistent — partial-target is impossible
        // because copyFile writes a full new file.
        await fsp.copyFile(tmpPath, targetPath);
        await fsp.unlink(tmpPath).catch(() => {
          /* best-effort tmp cleanup */
        });
      } else {
        throw renameErr;
      }
    }

    if (doFsync) {
      await syncDir(dir);
    }
  } catch (err) {
    // Best-effort cleanup of the partially-written tmp file. If the
    // rename already moved tmp→target, the unlink will fail with ENOENT,
    // which is fine.
    if (fh) {
      await fh.close().catch(() => {
        /* best-effort close */
      });
    }
    await fsp.unlink(tmpPath).catch(() => {
      /* best-effort tmp cleanup */
    });
    throw err;
  }
}

/**
 * Rename `fromPath` to `toPath` (replacing any file there), then fsync the
 * directory so the new name survives a crash. Used to move an artifact aside
 * instead of deleting it.
 */
export async function atomicRename(fromPath: string, toPath: string): Promise<void> {
  assertWritable(fromPath);
  assertWritable(toPath);
  // rename moves a link itself rather than what it points at, so only the
  // folders on the way to each name need checking.
  await assertNoLinkInPaper(fromPath, false);
  await assertNoLinkInPaper(toPath, false);
  await fsp.rename(fromPath, toPath);
  await syncDir(path.dirname(toPath));
}

/**
 * Delete a file or folder (recursively); a missing path is not an error.
 * With `recursive: false` only a file or link is deleted: a folder is refused
 * (ERR_FS_EISDIR) and left as it is.
 * Lives here so a dry run cannot delete anything either.
 */
export async function removePath(targetPath: string, opts: { recursive?: boolean } = {}): Promise<void> {
  assertWritable(targetPath);
  // rm deletes a link itself, not what it points at.
  await assertNoLinkInPaper(targetPath, false);
  await fsp.rm(targetPath, { recursive: opts.recursive ?? true, force: true });
}

/** Create a new, empty, uniquely named folder inside `parent`. */
export async function makeTempDir(parent: string, prefix: string): Promise<string> {
  assertWritable(path.join(parent, prefix));
  await ensureDir(parent);
  return fsp.mkdtemp(path.join(parent, prefix));
}

/** The system's error code of a failed write (`EISDIR`, `EACCES`), or null when `err` carries none. */
export function errnoOf(err: unknown): string | null {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^E[A-Z0-9]+$/.test(code) ? code : null;
}

/**
 * Append `line` to `targetPath` using O_APPEND. POSIX guarantees writes
 * <= PIPE_BUF bytes (4096 on Linux) are atomic under concurrent O_APPEND.
 * Caller is responsible for keeping line size under PIPE_BUF and including
 * the trailing newline.
 *
 * Used by the session log (D-46), which writes one JSONL record per line.
 *
 * `opts.fsync = false` skips the post-write fsync (hot tests).
 *
 * Note: this function bypasses the tmp-then-rename dance because append
 * semantics don't compose with rename. The fsync after each append is
 * the durability guarantee.
 */
export async function atomicAppendFile(
  targetPath: string,
  line: string,
  opts: AtomicWriteOptions = {},
): Promise<void> {
  assertWritable(targetPath);
  await assertNoLinkInPaper(targetPath);
  const dir = path.dirname(targetPath);
  await fsp.mkdir(dir, { recursive: true });

  const mode = opts.mode ?? DEFAULT_MODE;
  const doFsync = opts.fsync !== false;
  const encoding = opts.encoding ?? 'utf8';

  // O_WRONLY | O_CREAT | O_APPEND; in `.paper/` also O_NOFOLLOW where the
  // platform has it, so a link put in place after the check above is still
  // not followed, and O_NONBLOCK, so that a pipe with no reader fails to open
  // (ENXIO) instead of waiting for one.
  const inPaper = isInPaperFolder(targetPath);
  const guard = inPaper ? (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0) : 0;
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | guard;
  let fh: FileHandle;
  try {
    fh = await fsp.open(targetPath, flags, mode);
  } catch (err) {
    if ((err as NodeJS.ErrnoException | null)?.code === 'ELOOP') throw new PaperLinkError(targetPath, targetPath);
    if (inPaper && isNotAFile(err, targetPath)) throw new PaperNotAFileError(targetPath, 'write');
    throw err;
  }
  try {
    // A pipe that something reads opens at once: only what was opened says it is one.
    if (inPaper && !(await fh.stat()).isFile()) throw new PaperNotAFileError(targetPath, 'write');
    await fh.writeFile(line, { encoding });
    if (doFsync) {
      await fh.sync();
    }
  } finally {
    await fh.close().catch(() => {
      /* best-effort close */
    });
  }
}
