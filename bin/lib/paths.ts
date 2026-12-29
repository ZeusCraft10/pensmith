// bin/lib/paths.ts — cross-platform path-resolution chokepoint (D-40, D-41).
//
// Rule: this is the ONLY file in the repo allowed to call os.homedir() (or a
// bare imported homedir()) or read process.env.LOCALAPPDATA / APPDATA /
// XDG_DATA_HOME. Claude Code's config locations (claudeConfigDir,
// claudeJsonPath) are home-directory logic too, so they live here. The eslint
// chokepoint at eslint.config.js (D-41) enforces it. The forward-declared
// per-file exemption block in eslint.config.js permits these calls here.
// The install root the runtime assets resolve against (packageRoot) is
// computed here too, once for every module that needs it.
//
// Platform layout (per D-40, D-43, RESEARCH §RQ-7):
//   Windows:  %LOCALAPPDATA%\pensmith\
//             (NOT %APPDATA% — APPDATA is roaming; locks roaming = corruption.
//              Pitfall 4 — see lint message on the APPDATA selector.)
//   macOS:    ~/Library/Application Support/pensmith/
//   Linux/POSIX: $XDG_DATA_HOME/pensmith/  (fallback ~/.local/share/pensmith/)
//
// Why outside the project tree (D-40):
//   Users develop in OneDrive/iCloud/Dropbox/Google Drive. Sync clients
//   eat lock files and SQLite DBs (file pinning, partial writes, conflict
//   copies). State must live in a platform-local data dir that the sync
//   clients don't touch. isInsideSyncFolder() is the Phase 2 doctor's
//   detector for warning a user that their `.paper/` is itself inside
//   one of these sync roots.

import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync, statSync } from 'node:fs';
import { PaperLinkError, readFileGuardedSync, readFileOrNullSync, readRegularFileOrNullSync } from './atomic-write.js';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Bare-slug validation (Phase 3 Plan 03-03 Task 3.3 / T-3-12 mitigation).
//
// Two distinct conventions live in this codebase (slug-vs-directory-basename
// lock per CYCLE-3 Codex MEDIUM #11):
//   - "slug" (bare, e.g. 'attention-mechanism'): used in PlanFrontmatter.slug,
//     PlanFrontmatter.depends_on[], HANDOFF.current_section, --section CLI
//     args, logger messages naming a section.
//   - "directory basename" (NN-slug, e.g. '02-attention-mechanism'): computed
//     by sectionDir(n, slug) and never round-tripped — callers always have
//     the (n, slug) pair from PlanFrontmatter or HANDOFF.
//
// validateSlug is the single source of truth for "is this a bare slug?".
// /^[a-z0-9-]+$/ matches PlanFrontmatterSchema.slug (zod) and the runtime
// regex used by HandoffSchema.section_pointers[].slug.
// ---------------------------------------------------------------------------

export const SLUG_RE = /^[a-z0-9-]+$/;

/** The longest slug the engine makes: slugify cuts at it, and an outline's schema takes none longer. */
export const SLUG_MAX = 64;

/**
 * Throw if `slug` is not a bare lowercase kebab-case slug. This is the path-
 * traversal mitigation for any helper that joins a slug into a filesystem
 * path (T-3-12). Used by sectionPlan / sectionDraft / sectionVerification /
 * sectionResearch — NOT by the legacy sectionDir (which slugifies its input
 * for the free-form-section-name convenience case; test 120 in paths.test.ts
 * is the regression gate).
 */
export function validateSlug(slug: string): void {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) {
    throw new Error(
      `Invalid slug ${JSON.stringify(slug)}: must match /^[a-z0-9-]+$/ ` +
        `(a slug names a folder, so it may hold nothing that leaves it)`,
    );
  }
}

function pad2(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n > 99) {
    throw new Error(`section number must be integer in [0,99]; got ${n}`);
  }
  return String(n).padStart(2, '0');
}

/**
 * Returns the platform-appropriate user-local data directory (the parent
 * of the per-app `pensmith/` subdirectory).
 *
 * Injection points (`platform`, `env`) exist for testability — production
 * callers should use the no-arg form which reads `process.platform` and
 * `process.env`.
 *
 * Throws on win32 if LOCALAPPDATA is unset (per D-40 / Pitfall 4 — we never
 * silently fall back to APPDATA, since APPDATA is the roaming profile and
 * pensmith state must NOT roam).
 */
export function localDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA;
    if (!localAppData) {
      throw new Error(
        'LOCALAPPDATA is unset on Windows; set it explicitly or run from a logged-in user account',
      );
    }
    return localAppData;
  }
  if (platform === 'darwin') {
    const home = env.HOME ?? os.homedir();
    return path.join(home, 'Library', 'Application Support');
  }
  // POSIX-like (linux, freebsd, openbsd, aix, sunos, etc.):
  // XDG_DATA_HOME if set, else ~/.local/share per XDG Base Directory Spec.
  const xdg = env.XDG_DATA_HOME;
  if (xdg) return xdg;
  const home = env.HOME ?? os.homedir();
  return path.join(home, '.local', 'share');
}

/**
 * Every spelling of the user's home folder: $HOME and USERPROFILE when set,
 * the OS answer, and the account's home from the user database. The export
 * trace scanner looks for each one in exported files. They differ under Git
 * Bash ($HOME is /c/Users/name) and when HOME is set to something else or
 * left empty.
 */
export function homeDirs(env: NodeJS.ProcessEnv = process.env): string[] {
  const out = new Set<string>();
  for (const h of [env.HOME, env.USERPROFILE, os.homedir()]) if (h) out.add(h);
  try {
    const account = os.userInfo().homedir;
    if (account) out.add(account);
  } catch {
    // no user database entry for this uid
  }
  return [...out];
}

/**
 * `p` made absolute and resolved through symlinks. It throws where `p` cannot
 * be resolved, which a caller that trusts the answer must not mistake for a
 * path that stays where it is (realPath gives that).
 */
export function realPathStrict(p: string): string {
  return realpathSync.native(path.resolve(p));
}

/**
 * `p` made absolute and, where it exists, resolved through symlinks, so two
 * spellings of one file or folder compare equal. A path that does not exist
 * comes back absolute only.
 */
export function realPath(p: string): string {
  try {
    return realPathStrict(p);
  } catch {
    return path.resolve(p);
  }
}

/**
 * Whether `p` is `root` or lies beneath it, both absolute and already real,
 * by the path rules of `api` (the platform's own; a test names the other
 * one). It asks what `p` is relative to `root`, so a root that ends in its
 * separator (`/`, `D:\\`) holds every path on it, and `..hidden` is a name.
 */
export function isWithin(root: string, p: string, api: Pick<typeof path, 'relative' | 'isAbsolute' | 'sep'> = path): boolean {
  const rel = api.relative(root, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${api.sep}`) && !api.isAbsolute(rel));
}

/** Whether `p` is a folder (or a link to one). */
export function isFolder(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Returns the pensmith app data directory: `<localDataDir>/pensmith`.
 * This is the root for `locks/`, `http-cache/`, `library.json`,
 * checkpoints, session logs, etc.
 */
export function pensmithDataDir(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(localDataDir(platform, env), 'pensmith');
}

/**
 * Returns `<pensmithDataDir>/locks` — concurrent-run lock root (Plan 03,
 * proper-lockfile). Always uses the live process env/platform.
 */
export function pensmithLockDir(): string {
  return path.join(pensmithDataDir(), 'locks');
}

/**
 * Returns `<pensmithDataDir>/sessions`. What the global session log spills
 * from a record too long for one line is kept there, as `<run id>/<n>.json`
 * (bin/lib/session-log.ts). So are the hooks' records, one `<session id>.json`
 * per Claude Code session (hooks/session-record.ts). Both are written by
 * pensmith's own code only: the file-tool guard denies every write to the
 * folder by Claude's file tools.
 */
export function pensmithSessionsDir(): string {
  return path.join(pensmithDataDir(), 'sessions');
}

// Names Windows keeps for devices, whatever the extension.
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/i;

/**
 * Whether `id` can name a session's record. A session id is text from
 * outside, and it becomes a file name: letters, digits, `-` and `_` only,
 * so that it can leave no folder, and no name Windows keeps for a device.
 */
export function isSessionId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id) && !WINDOWS_DEVICE.test(id);
}

/** `<pensmithDataDir>/sessions/<id>.json`: where the hooks keep their record of the Claude Code session whose id is `id`. */
export function pensmithSessionRecord(id: string): string {
  if (!isSessionId(id)) throw new Error('not a Claude Code session id');
  return path.join(pensmithSessionsDir(), `${id}.json`);
}

/**
 * Returns `<pensmithDataDir>/http-cache` — HTTP response cache root
 * (Plan 05, undici cache for OpenAlex/Crossref).
 */
export function pensmithHttpCacheDir(): string {
  return path.join(pensmithDataDir(), 'http-cache');
}

/**
 * Returns `<pensmithDataDir>/library/index.json` — the GLOBAL PAPER registry
 * (LIB-01). One entry per paper across all projects. This is SEPARATE from the
 * per-paper `.paper/LIBRARY.json` (D-59 source/citation store) AND from the
 * path-free `style-fingerprints.json` registry. LIB-01: it lives in
 * pensmithDataDir(), NEVER inside a sync-folder-risk `.paper/`.
 */
export function pensmithGlobalLibraryIndexPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(pensmithDataDir(platform, env), 'library', 'index.json');
}

/**
 * Returns `<pensmithDataDir>/active.json`, the active-paper pointer `open`
 * records. No verb reads it yet: each works on the paper in the current
 * folder. Lives in pensmithDataDir(), never inside a `.paper/`.
 */
export function pensmithActivePointerPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(pensmithDataDir(platform, env), 'active.json');
}

/**
 * Returns `<pensmithDataDir>/style-fingerprints.json` — the cross-paper style
 * reuse-detection registry (STYL-02, wired in 08-02). It stores fingerprint →
 * paper-identity ONLY and is DELIBERATELY path-free (no folderPath / prose
 * features) — distinct from the PAPER registry above, which retains folderPath.
 */
export function pensmithStyleFingerprintsPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return path.join(pensmithDataDir(platform, env), 'style-fingerprints.json');
}

/**
 * Claude Code's config directory: `$CLAUDE_CONFIG_DIR` when set and non-empty,
 * else `~/.claude`. Installed plugins (`plugins/installed_plugins.json`) and
 * user skills (`skills/`) live under it.
 */
export function claudeConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['CLAUDE_CONFIG_DIR'];
  return dir && dir.length > 0 ? dir : path.join(os.homedir(), '.claude');
}

/**
 * Claude Code's user config file, which holds user- and local-scope MCP
 * servers: `$CLAUDE_CONFIG_DIR/.claude.json` when that is set, else
 * `~/.claude.json` (next to `~/.claude/`, not inside it).
 */
export function claudeJsonPath(env: NodeJS.ProcessEnv = process.env): string {
  const dir = env['CLAUDE_CONFIG_DIR'];
  return dir && dir.length > 0 ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json');
}

// package.json marks a source checkout; .claude-plugin/plugin.json marks the
// installed plugin, which ships no package.json.
const PACKAGE_ROOT_MARKERS = ['package.json', path.join('.claude-plugin', 'plugin.json')];

function findPkgRoot(start: string): string {
  let cur = start;
  for (let i = 0; i < 8; i++) {
    for (const marker of PACKAGE_ROOT_MARKERS) {
      try {
        if (statSync(path.join(cur, marker), { throwIfNoEntry: false })?.isFile()) return cur;
      } catch {
        // unreadable: try the next marker, then the parent directory
      }
    }
    const next = path.dirname(cur);
    if (next === cur) break;
    cur = next;
  }
  return start;
}

let pkgRoot: string | undefined;

/**
 * The directory pensmith is installed in: the source checkout, or the
 * installed plugin. Runtime assets (templates/, references/) and the CLI entry
 * resolve against it, never against process.cwd(), which is the user's paper
 * directory. It is found by walking up from this module, not with a fixed
 * number of `..`, because this module runs at different depths: bin/lib/
 * under tsx, dist/bin/lib/ after a build, and plugin/dist/ inside the bundle.
 */
export function packageRoot(): string {
  return (pkgRoot ??= findPkgRoot(path.dirname(fileURLToPath(import.meta.url))));
}

/**
 * For the JSON pensmith wrote as STATE.json (a $schemaVersion, a paperId and
 * a createdAt), the paper's identity: its paperId and createdAt. Null for any
 * other text, such as another tool's STATE.json.
 */
export function pensmithStateId(text: string): string | null {
  try {
    const v = JSON.parse(text) as Record<string, unknown> | null;
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return null;
    const { $schemaVersion, paperId, createdAt } = v;
    return typeof $schemaVersion === 'number' && typeof paperId === 'string' && typeof createdAt === 'string'
      ? `${paperId} ${createdAt}`
      : null;
  } catch {
    return null;
  }
}

/**
 * Where a STATE.json is kept: in the paper's own `.paper/` folder (`paper`), or
 * beside it, in the project root (`root`: the layout before v0.3).
 */
export type StateRole = 'paper' | 'root';

/**
 * The identity of the STATE.json pensmith wrote at `file`; null for any other
 * file, or none. One in the paper's own .paper/ folder is read as every paper
 * file is (a link out of it or a pipe in it is refused by name). The root
 * STATE.json of the layout before v0.3 is beside .paper/, in a folder whose
 * owner may be anyone, and is read without following a link or waiting on a
 * pipe, which a plain open does (readRegularFileOrNullSync). The caller says
 * which it is: a project kept below another `.paper` folder has one in its
 * path either way.
 */
export function pensmithStateIdAt(file: string, role: StateRole): string | null {
  const text = role === 'paper' ? readFileOrNullSync(file, 'utf8') : readRegularFileOrNullSync(file);
  return text === null ? null : pensmithStateId(text);
}

/** Whether this system's file names ignore letter case by default, as those of Windows and macOS do. */
export function systemFoldsCase(): boolean {
  return process.platform === 'win32' || process.platform === 'darwin';
}

/** Whether `name` is the paper folder's name where letter case is ignored (`foldsCase`) or tells names apart. */
export function spellsPaperFolder(name: string, foldsCase: boolean): boolean {
  return (foldsCase ? name.toLowerCase() : name) === '.paper';
}

/**
 * Whether a part of a path names a paper folder: `.paper`, or on Windows and
 * macOS any spelling of it (`.Paper` is the same folder there).
 */
export function isPaperFolderName(name: string): boolean {
  return spellsPaperFolder(name, systemFoldsCase());
}

/** Whether `p` is a folder named .paper (pensmith's or not) or anything in one. */
export function isInPaperFolder(p: string): boolean {
  return path.resolve(p).split(path.sep).some(isPaperFolderName);
}

/**
 * Files only pensmith keeps in a paper folder, there while an intake is under
 * way too. PROJECT.md is the first one `pensmith new` keeps: a first run that
 * stops at its model step (no key) leaves it and nothing else of the intake,
 * and that folder is a paper all the same.
 */
const PAPER_FILES = ['INTAKE.json', 'INTAKE.pending.json', 'PROJECT.md', 'OUTLINE.json', 'LIBRARY.json'];

/**
 * Where pensmith's STATE.json may be for `dotPaper`, a folder named .paper:
 * in it, or (the layout before v0.3) beside it.
 */
function stateFiles(dotPaper: string): { file: string; role: StateRole }[] {
  return [
    { file: path.join(dotPaper, 'STATE.json'), role: 'paper' },
    { file: path.join(path.dirname(dotPaper), 'STATE.json'), role: 'root' },
  ];
}

/** Whether pensmith's STATE.json is in one of `dotPaper`'s stateFiles. */
function hasPensmithState(dotPaper: string): boolean {
  return stateFiles(dotPaper).some(({ file, role }) => pensmithStateIdAt(file, role) !== null);
}

/**
 * Whether `dotPaper`, a folder named .paper, is a pensmith paper's: it holds
 * pensmith's STATE.json (or, in the layout before v0.3, has it beside it) or
 * a file only pensmith keeps there. Another tool's .paper folder is not.
 */
function isPensmithPaperFolder(dotPaper: string): boolean {
  return hasPensmithState(dotPaper) || PAPER_FILES.some((f) => existsSync(path.join(dotPaper, f)));
}

/**
 * `p` with any pensmith paper folder on it and everything below cut off: the
 * folder that holds the outermost one, or `p` itself when it is not inside
 * one. A paper's own folders (.paper/, a section folder) are never a paper's
 * root; a folder inside another tool's `.paper` folder can be.
 */
function outsidePaperFolder(p: string): string {
  let out = p;
  for (let dir = p; ; dir = path.dirname(dir)) {
    if (isPaperFolderName(path.basename(dir)) && isPensmithPaperFolder(dir)) out = path.dirname(dir);
    if (path.dirname(dir) === dir) return out;
  }
}

/** The same folder, however it is spelled, compares equal (case too on Windows). */
function folderKey(p: string): string {
  const abs = path.resolve(p);
  return process.platform === 'win32' ? abs.toLowerCase() : abs;
}

/**
 * Whether `dir`, the folder the search starts in, is a paper's folder: its
 * .paper/ is pensmith's (isPensmithPaperFolder: pensmith's STATE.json in it
 * or, in the layout before v0.3, beside it, or a file only pensmith keeps
 * there, such as the INTAKE.pending.json of an intake under way, which has no
 * STATE.json yet). It is taken whoever owns it, and even as a link, so that
 * the command refuses the link by name.
 */
function holdsPaper(dir: string): boolean {
  return isFolder(path.join(dir, '.paper')) && isPensmithPaperFolder(path.join(dir, '.paper'));
}

/** Whether `file` is a regular file, told without following a link or opening it. */
function isRegularFile(file: string): boolean {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/**
 * Whether `dotPaper`, the .paper/ of a folder the search does not take (the
 * home folder seen from below it, the filesystem's top folder, or a folder
 * whose .paper/ belongs to another user), is a pensmith paper's. Anyone may
 * own such a folder, so it is told by the files inside that .paper/ alone,
 * without following a link, without waiting on a pipe (readRegularFileOrNullSync),
 * and without throwing: what is planted there neither stops the search nor
 * names a paper. The root STATE.json of the layout before v0.3 sits in the
 * folder that holds .paper/, outside what its owner keeps, and is not read.
 */
function isPassedOverPaperFolder(dotPaper: string): boolean {
  if (PAPER_FILES.some((f) => isRegularFile(path.join(dotPaper, f)))) return true;
  const state = readRegularFileOrNullSync(path.join(dotPaper, 'STATE.json'));
  return state !== null && pensmithStateId(state) !== null;
}

/**
 * A pensmith paper above the current folder that the search did not take:
 * the home folder's own (`home`), the filesystem's top folder's (`top`), or
 * one whose .paper/ belongs to another user (`owner`).
 */
export interface PassedOver {
  dir: string;
  why: 'home' | 'top' | 'owner';
}

/** Why a paper was passed over, as a command says it. */
const PASSED_OVER_WHY: Readonly<Record<PassedOver['why'], string>> = {
  home: 'it is the home folder’s own',
  top: 'it is the filesystem’s top folder’s own',
  owner: 'it belongs to another user',
};

/** The paper `p` names and why it is not used, as one clause a command's message holds. */
export function passedOverWords(p: PassedOver): string {
  return `the paper in ${p.dir} is not used from folders below it (${PASSED_OVER_WHY[p.why]})`;
}

/** What the search for a paper found: its root, or null, and the nearest pensmith paper it passed over on the way. */
export interface PaperSearch {
  root: string | null;
  passedOver: PassedOver | null;
}

/** The home folders the search for a paper ends at, and the user a .paper/ above the start must belong to. */
export interface PaperSearchOptions {
  homes?: readonly string[];
  uid?: number | null;
}

/**
 * The paper a command run in `start` works on, found as git finds a
 * repository: the nearest folder at or above `start` (leaving out any
 * `.paper` folder on the way) whose `.paper/` is pensmith's: it holds
 * pensmith's STATE.json, or the files of an intake still under way. The root
 * is null when there is none.
 *
 * The search ends at the user's home folder or the filesystem's top folder,
 * so a paper above home never claims a project in it, and a paper in either
 * of those is taken only when `start` is that folder: it is the paper of the
 * home folder, not of every project below it. A folder above `start` counts
 * only when its .paper/ is a real folder (not a symbolic link) that belongs
 * to the user running pensmith (on systems with user ids), so a .paper/
 * someone else left in a shared folder such as /tmp is never picked up.
 *
 * `passedOver` is the nearest pensmith paper above `start` that was not
 * taken, at home, at the top or for its owner, so that a command that finds
 * no paper can say which one it did not use and why, rather than work on a
 * second paper in the folder it runs in. A .paper above that is a link is
 * passed over in silence: anyone who can write to a shared folder could
 * leave one there, and naming it would put that paper in front of every
 * command run below.
 */
export function searchPaperRoot(start: string = process.cwd(), opts: PaperSearchOptions = {}): PaperSearch {
  const first = outsidePaperFolder(path.resolve(start));
  if (holdsPaper(first)) return { root: first, passedOver: null };
  const homes = new Set((opts.homes ?? homeDirs()).flatMap((h) => [folderKey(h), folderKey(realPath(h))]));
  const uid = opts.uid !== undefined ? opts.uid : typeof process.getuid === 'function' ? process.getuid() : null;
  const isEnd = (dir: string): boolean => homes.has(folderKey(dir)) || path.dirname(dir) === dir;
  let passedOver: PassedOver | null = null;
  for (let dir = first; !isEnd(dir); ) {
    dir = path.dirname(dir);
    const dotPaper = path.join(dir, '.paper');
    let st;
    try {
      st = lstatSync(dotPaper);
    } catch {
      continue;
    }
    if (!st.isDirectory()) continue;
    // Why this folder's paper is not taken, or null when it is.
    const why: PassedOver['why'] | null =
      uid !== null && st.uid !== uid ? 'owner' : homes.has(folderKey(dir)) ? 'home' : path.dirname(dir) === dir ? 'top' : null;
    if (why === null) {
      if (isPensmithPaperFolder(dotPaper)) return { root: dir, passedOver };
    } else if (passedOver === null && isPassedOverPaperFolder(dotPaper)) {
      passedOver = { dir, why };
    }
  }
  return { root: null, passedOver };
}

/** The paper a command run in `start` works on (searchPaperRoot), or null when there is none. */
export function findPaperRoot(start?: string, opts?: PaperSearchOptions): string | null {
  return searchPaperRoot(start, opts).root;
}

/**
 * The paper of the folder a hook's input names (`cwd`): the one the engine
 * works on from there, for every hook. The engine stands in the real folder,
 * so links are resolved first: read as written, a link inside one paper's
 * folder that leads into another's would name the wrong paper. (A folder
 * that is itself under a linked one, as a temporary folder is on macOS,
 * resolves to the same paper.) Null when `cwd` is not an absolute path,
 * cannot be resolved, or is in no paper: a folder that cannot be resolved is
 * one the engine cannot stand in.
 */
export function paperOfHookFolder(cwd: unknown): string | null {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return null;
  let real: string;
  try {
    // Not realPathStrict: it collapses `..` as text first, and a `..` after a link goes elsewhere on disk.
    real = realpathSync.native(cwd);
  } catch {
    return null;
  }
  return findPaperRoot(real);
}

/** What projectRoot() found, and the current and home folders it was found for. */
let foundRoot: { key: string; root: string; passedOver: PassedOver | null } | undefined;

/**
 * The project root as an absolute, normalized path: `root` when given.
 * Without one, the paper the current folder is in (findPaperRoot), else the
 * current folder itself, minus any `.paper` folder on it: where a new paper
 * would start. Used as the input to `projectHash` and as the base of
 * `paperDir` / `sectionDir`. It is searched for once per current folder: the
 * many calls one command makes skip the walk up the folders, and all of them
 * get the same root even if the paper is moved while the command runs.
 */
export function projectRoot(root?: string): string {
  if (root !== undefined) return path.resolve(root);
  return currentSearch().root;
}

/** The search projectRoot() made for the current folder, made now if it has not been. */
function currentSearch(): { root: string; passedOver: PassedOver | null } {
  const cwd = process.cwd();
  // The home folders findPaperRoot stops at change only with HOME or
  // USERPROFILE (the account's own is fixed for the process), so the key is
  // read from them without the user-database lookup homeDirs() makes.
  const key = [cwd, process.env['HOME'] ?? '', process.env['USERPROFILE'] ?? ''].join('\0');
  if (foundRoot?.key !== key) {
    const { root, passedOver } = searchPaperRoot(cwd);
    foundRoot = { key, root: root ?? outsidePaperFolder(cwd), passedOver: root === null ? passedOver : null };
  }
  return foundRoot;
}

/**
 * The pensmith paper above the current folder that projectRoot() passed over
 * when it found no paper (searchPaperRoot), or null when it found one or
 * passed over none. It is read from the same search, so the two agree.
 */
export function paperPassedOver(): PassedOver | null {
  return currentSearch().passedOver;
}

/** Forget the root projectRoot() found, as a new command would. For tests that run several in one process. */
export function _resetProjectRootForTest(): void {
  foundRoot = undefined;
}

/**
 * The current folder minus any paper folder on it: where `pensmith new` run
 * here starts a paper. When projectRoot() is another folder, the current one
 * is inside the paper there.
 */
export function currentFolderRoot(): string {
  return outsidePaperFolder(process.cwd());
}

/**
 * Returns a 12-char lowercase hex slice of `sha256(absolute project root)`.
 * Used to disambiguate sibling pensmith projects in `pensmithDataDir`
 * (e.g. lock file names, library shards). Per D-09 / threat model
 * T-01-INFO-01, the slice is one-way and not used as a secret.
 */
export function projectHash(root: string = projectRoot()): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 12);
}

/**
 * Returns `<root>/.paper` — the per-project pensmith working directory
 * inside the user's repo. NOTE: `.paper/` is the OnlyDocuments-style root
 * users see; pensmith app state (locks, caches) lives OUTSIDE this in
 * `pensmithDataDir` precisely because `.paper/` may be inside a sync folder.
 */
export function paperDir(root: string = projectRoot()): string {
  return path.join(root, '.paper');
}

/** `<root>/.paper/STATE.json`: the paper's state (bin/lib/state.ts). */
export function paperStateFile(root: string = projectRoot()): string {
  return path.join(paperDir(path.resolve(root)), 'STATE.json');
}

/** `<root>/.paper/config.toml`: the paper's settings (PRD §10). */
export function paperConfigFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'config.toml');
}

/**
 * Where pensmith up to v0.2 kept STATE.json and config.toml: the project root,
 * which is the user's own folder. They are read only to move them into
 * `.paper/` (bin/lib/migrations/layout.ts).
 */
export function legacyStateFile(root: string = projectRoot()): string {
  return path.join(path.resolve(root), 'STATE.json');
}

/** See legacyStateFile. */
export function legacyConfigFile(root: string = projectRoot()): string {
  return path.join(path.resolve(root), 'config.toml');
}

/** `<root>/.paper/OUTLINE.json`: the paper's section list (bin/lib/outline-store.ts). */
export function paperOutlineFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'OUTLINE.json');
}

/** `<root>/.paper/research/`: what research keeps between its steps (bin/lib/research-store.ts). */
export function researchStepsDir(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'research');
}

/** `<root>/.paper/research/SCOPES.json`: the search scopes proposed, and the one chosen. */
export function researchScopesFile(root: string = projectRoot()): string {
  return path.join(researchStepsDir(root), 'SCOPES.json');
}

/** `<root>/.paper/research/CANDIDATES.json`: what the chosen scope's searches found, each under an id of its own. */
export function researchCandidatesFile(root: string = projectRoot()): string {
  return path.join(researchStepsDir(root), 'CANDIDATES.json');
}

/** `<root>/.paper/research/EVALUATION.json`: which candidates the source evaluator kept. Only the engine writes it. */
export function researchEvaluationFile(root: string = projectRoot()): string {
  return path.join(researchStepsDir(root), 'EVALUATION.json');
}

/** `<root>/.paper/INTAKE.json`: the answers intake collected (bin/lib/intake-record.ts). */
export function paperIntakeFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'INTAKE.json');
}

/**
 * `<root>/.paper/INTAKE.pending.json`: where intake (bin/cli/intake.ts) keeps
 * what a run without a terminal left open: the options it was given, the
 * questions it is waiting on and the answers already given, the last two
 * keyed on the assignment. The answering run then asks the model nothing,
 * need not repeat the options, and a client can answer the questions a few at
 * a time. It is there before STATE.json is.
 */
export function paperIntakePendingFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'INTAKE.pending.json');
}

/** `<root>/.paper/.gitignore`: what keeps the paper's private and per-copy files out of git (bin/lib/paper-gitignore.ts). */
export function paperGitignoreFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), '.gitignore');
}

/** `<root>/.paper/PROJECT.md`: the assignment intake keeps, word for word (bin/lib/intake-record.ts). */
export function paperProjectFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'PROJECT.md');
}

// A citekey a .bib file brings can be any text BibTeX reads as a key: one that
// climbs out of the folder (`../../notes`), names folders (DBLP's
// `DBLP:journals/cse/WaltCV11`) or is no valid file name on Windows. Only a
// plain key is used as a file name as it is; any other is spelled in safe
// characters, with a hash of the key itself after an `@` (which no plain key
// has), so two keys that spell alike keep files of their own.
const PLAIN_FILE_KEY = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;

/**
 * The file under `<root>/.paper/sources/` that holds the text of the PDF added
 * for `citekey`: `rel` as LIBRARY.json records it (relative to .paper/) and
 * `abs`. It is always a file directly in that folder, whatever the key holds.
 */
export function paperSourceText(citekey: string, root: string = projectRoot()): { rel: string; abs: string } {
  let name = citekey;
  if (!PLAIN_FILE_KEY.test(citekey) || WINDOWS_DEVICE.test(citekey)) {
    const spelled = citekey.normalize('NFKD').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    name = `${spelled || 'source'}@${createHash('sha256').update(citekey).digest('hex').slice(0, 12)}`;
  }
  const dir = path.join(paperDir(root), 'sources');
  const abs = path.join(dir, `${name}.txt`);
  if (path.dirname(abs) !== dir) throw new Error(`paperSourceText: ${JSON.stringify(citekey)} does not name a file in ${dir}`);
  return { rel: `sources/${name}.txt`, abs };
}

/** Options bag for sectionDir (ARCH-20 / D-15 letter-suffix reservation). */
export interface SectionDirOpts {
  /**
   * A single lowercase letter inserted between the zero-padded number and the
   * slug (e.g. `letterSuffix: 'b'` → `03b-slug`). Phase 4 does NOT emit
   * suffixed paths (D-15); this is the reserved insertion-path hook that
   * Phase 8's `/pensmith add` will use. When omitted, the legacy `NN-slug`
   * form is produced and existing callers are unchanged.
   */
  letterSuffix?: string;
}

/**
 * Returns `<root>/.paper/sections/{NN[letter]-slug}` for a section index `n` in
 * `[0, 99]` and a free-form section name. The name is run through `slugify`,
 * which strips diacritics, lowercases, kebab-cases, truncates to 64 chars, and
 * rejects path-traversal patterns.
 *
 * The 3rd argument is overloaded for backward compatibility:
 *   - `sectionDir(n, slug)`                       → uses projectRoot()
 *   - `sectionDir(n, slug, root)`                 → explicit root (legacy 3-arg)
 *   - `sectionDir(n, slug, { letterSuffix })`     → projectRoot() + suffix
 *   - `sectionDir(n, slug, root, { letterSuffix })` → explicit root + suffix
 *
 * When `letterSuffix` is provided it must be a single lowercase letter
 * (ARCH-20 / D-15). Existing 3-arg `(n, slug, root)` callers are unchanged.
 *
 * Throws if `n` is not a non-negative integer ≤ 99 or `letterSuffix` is invalid.
 */
export function sectionDir(
  n: number,
  slug: string,
  rootOrOpts?: string | SectionDirOpts,
  maybeOpts?: SectionDirOpts,
): string {
  if (!Number.isInteger(n) || n < 0 || n > 99) {
    throw new Error(`sectionDir: n must be an integer in [0,99]; got ${n}`);
  }
  let root: string;
  let opts: SectionDirOpts | undefined;
  if (typeof rootOrOpts === 'string') {
    root = rootOrOpts;
    opts = maybeOpts;
  } else {
    root = projectRoot();
    opts = rootOrOpts;
  }
  const padded = String(n).padStart(2, '0');
  let suffix = '';
  if (opts?.letterSuffix !== undefined) {
    if (!/^[a-z]$/.test(opts.letterSuffix)) {
      throw new Error(
        `sectionDir: letterSuffix must be a single lowercase letter; got ${JSON.stringify(opts.letterSuffix)}`,
      );
    }
    suffix = opts.letterSuffix;
  }
  const safeSlug = slugify(slug);
  return path.join(paperDir(root), 'sections', `${padded}${suffix}-${safeSlug}`);
}

/**
 * Defensive parser for a section directory BASENAME (`NN[letter]-slug`).
 * Returns the parsed components, or `null` when the basename does not match
 * the canonical shape or contains a path-traversal / null-byte payload.
 *
 * ARCH-20 / D-15: Phase 4 path-walking code must TOLERATE letter-suffix
 * directories (`03b-...`) without error. This parser is the cheap insurance
 * the research recommended (Research §K) — it exists even though Phase 4 has
 * no caller yet, so the future `/pensmith add` command and any `fs.readdir`
 * over the sections directory inherit traversal-safe parsing.
 *
 * Rejection rules (V12 ASVS path-traversal mitigation, T-04-06):
 *   - contains a null byte
 *   - contains a path separator (`/` or `\`) — basenames only
 *   - is `.` or `..` or contains a `..` segment
 *   - looks like an absolute path (leading `/` or a Windows drive `C:`)
 *   - does not match `^(\d{2})([a-z])?-([a-z0-9-]+)$`
 */
export function parseSectionDirName(
  basename: string,
): { n: number; letterSuffix: string | undefined; slug: string } | null {
  if (typeof basename !== 'string' || basename.length === 0) return null;
  // Reject any path-ish / unsafe payload outright.
  if (basename.includes('\0')) return null;
  if (basename.includes('/') || basename.includes('\\')) return null;
  if (basename === '.' || basename === '..') return null;
  if (basename.includes('..')) return null;
  if (/^[a-zA-Z]:/.test(basename)) return null; // Windows drive prefix
  const m = /^(\d{2})([a-z])?-([a-z0-9-]+)$/.exec(basename);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < 0 || n > 99) return null;
  const slug = m[3] as string;
  // Slug must survive the bare-slug contract (no leading/trailing/double dash
  // would already be admitted by the regex, but validate to stay aligned).
  if (!SLUG_RE.test(slug)) return null;
  return { n, letterSuffix: m[2], slug };
}

// Sync-folder detection patterns, per D-43.
// Used by Phase 2 doctor to warn if a user is developing inside OneDrive /
// iCloud / Dropbox / Google Drive (which corrupts active lock files and
// SQLite DBs). NOT used to redirect anything — pensmith state already lives
// outside the project tree per `pensmithDataDir`.
const SYNC_FOLDER_PATTERNS: RegExp[] = [
  // Windows
  /\\OneDrive(\\| - )/i,
  /\\Dropbox\\/i,
  /\\Google Drive\\/i,
  // macOS
  /\/Library\/CloudStorage\/OneDrive-/i,
  /\/Library\/Mobile Documents\/com~apple~CloudDocs\//i,
  /\/Dropbox\//i,
  /\/Google Drive\//i,
  // Linux + generic POSIX-style
  /\/OneDrive\//i,
];

/**
 * Returns true if `absPath` is inside a known cloud-sync folder (OneDrive
 * variants, iCloud Drive, Dropbox, Google Drive). Phase 2 doctor uses this
 * to warn users; Phase 1 callers do not need to act on the result.
 */
export function isInsideSyncFolder(absPath: string): boolean {
  return SYNC_FOLDER_PATTERNS.some((re) => re.test(absPath));
}

/**
 * Deterministic ASCII kebab-case slug. Strips diacritics via NFKD, lowercases,
 * collapses non-`[a-z0-9]` runs to a single `-`, trims leading/trailing `-`,
 * truncates to 64 chars.
 *
 * Throws on:
 *  - empty input or input that produces an empty slug after normalization
 *    (e.g. all-whitespace, all-punctuation)
 *  - input that produces a `..` path-traversal candidate after normalization
 *    (defense-in-depth — the regex collapse should already drop `.` chars,
 *    but the explicit guard documents intent and survives future regex tweaks).
 *
 * Threat model T-01-09: this is the ONLY sanitization between user-supplied
 * section names and `path.join` in `sectionDir`. Tests exercise `..`,
 * `../foo`, `/etc/passwd`, empty, whitespace-only, all-punctuation.
 */
export function slugify(s: string): string {
  // 1. NFKD normalize and strip combining diacritics (Unicode block
  //    U+0300..U+036F). This converts e.g. 'é' → 'e' + U+0301 → 'e'.
  const ascii = s.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  // 2. lowercase, replace non-[a-z0-9] runs with '-' (single hyphen).
  //    The `+` quantifier is greedy-linear; no quadratic regex risk.
  const kebab = ascii.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  // 3. trim leading/trailing '-'
  const trimmed = kebab.replace(/^-+|-+$/g, '');
  // 4. truncate to 64 chars; re-trim trailing '-' in case truncation
  //    landed mid-run.
  const truncated = trimmed.slice(0, SLUG_MAX).replace(/-+$/, '');
  // 5. defensive guards
  if (!truncated) {
    throw new Error(`slugify produced empty string for input: ${JSON.stringify(s)}`);
  }
  if (truncated.includes('..')) {
    throw new Error(
      `slugify produced path-traversal candidate '..' for input: ${JSON.stringify(s)}`,
    );
  }
  return truncated;
}

// ---------------------------------------------------------------------------
// Section file helpers (Phase 3 Plan 03-03 Task 3.3).
//
// Each helper accepts (n, slug, root?) where slug is a BARE slug (validated
// strictly by validateSlug — NO slugify pass; callers MUST already have a
// regex-clean slug from PlanFrontmatter or HANDOFF). The returned path is
// `<root>/.paper/sections/NN-slug/<FILE>.md`.
//
// These are the canonical accessors for a section's four artifacts:
//   - PLAN.md         (D-08 — section state source of truth)
//   - DRAFT.md
//   - VERIFICATION.md
//   - RESEARCH.md
//
// Why a separate strict-slug entry point (not reuse sectionDir):
//   sectionDir(n, name) is the legacy free-form-name convenience for the
//   doctor / outline-render path, slugifying e.g. 'Results & Discussion'
//   for human-typed names. The new section/* helpers are the post-plan
//   access path where slug is already kebab-case from PlanFrontmatter —
//   passing a free-form name here would silently bypass slug normalization
//   contract and create a second source of truth (T-3-12 hardening).
// ---------------------------------------------------------------------------

/**
 * A section folder's name, `NN-slug` (or `NNb-slug` with a letter), for a
 * STRICTLY-validated bare slug (no slugify pass).
 */
export function sectionDirName(n: number, slug: string, letter?: string): string {
  validateSlug(slug);
  if (letter !== undefined && !/^[a-z]$/.test(letter)) {
    throw new Error(`section folder letter must be a single lowercase letter; got ${JSON.stringify(letter)}`);
  }
  return `${pad2(n)}${letter ?? ''}-${slug}`;
}

// A section keeps its folder when a new outline renumbers it, so the folder
// is not always `NN-slug` of its number in the outline: OUTLINE.json records
// each section's folder (`dir`), and a section's files are found through it.
// The record is read here, the one place every section path comes from,
// and cached until OUTLINE.json is replaced (an atomic write gives it a new
// inode). A folder the record names must parse as a section folder of that
// very slug, so the record can never point a path outside .paper/sections/.
interface OutlineRecord {
  /** Each section's recorded folder, by slug. */
  folders: Map<string, string>;
  /** Each section listed with a number and a valid slug, in order. */
  sections: Array<{ n: number; slug: string }>;
}

const outlineRecordCache = new Map<string, { key: string; record: OutlineRecord }>();

/** The sections and folders OUTLINE.json under `root` records; empty when it records none. */
function outlineRecord(root: string): OutlineRecord {
  const file = paperOutlineFile(root);
  let key: string;
  try {
    const st = statSync(file);
    key = `${st.ino}:${st.size}:${st.mtimeMs}`;
  } catch {
    return { folders: new Map(), sections: [] };
  }
  const hit = outlineRecordCache.get(file);
  if (hit?.key === key) return hit.record;
  const record: OutlineRecord = { folders: new Map(), sections: [] };
  try {
    const sections = (JSON.parse(readFileGuardedSync(file, 'utf8')) as { sections?: unknown }).sections;
    for (const s of Array.isArray(sections) ? sections : []) {
      const { n, slug, dir } = (s ?? {}) as { n?: unknown; slug?: unknown; dir?: unknown };
      if (typeof slug === 'string' && typeof dir === 'string' && parseSectionDirName(dir)?.slug === slug) record.folders.set(slug, dir);
      if (typeof n === 'number' && typeof slug === 'string' && SLUG_RE.test(slug)) record.sections.push({ n, slug });
    }
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    // An unreadable OUTLINE.json records no folder; readers report it themselves.
  }
  outlineRecordCache.set(file, { key, record });
  return record;
}

/**
 * Each section OUTLINE.json under `root` lists, as its number and slug there,
 * read as leniently as the folders are: a section's folder is
 * sectionFolderName of these.
 */
export function recordedSections(root: string = projectRoot()): ReadonlyArray<{ n: number; slug: string }> {
  return outlineRecord(root).sections;
}

/**
 * The name of section (n, slug)'s folder under `root`: the one OUTLINE.json
 * records for the slug, or `NN-slug` of its number.
 */
export function sectionFolderName(n: number, slug: string, root: string = projectRoot()): string {
  validateSlug(slug);
  return outlineRecord(root).folders.get(slug) ?? sectionDirName(n, slug);
}

/**
 * Returns the bare section directory `<root>/.paper/sections/<folder>` using
 * a STRICTLY-validated bare slug (no slugify pass). Distinct from the legacy
 * `sectionDir` which slugifies its input. New code (post-plan, with slug
 * pulled from PlanFrontmatter) SHOULD call this helper.
 */
function strictSectionDir(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(paperDir(root), 'sections', sectionFolderName(n, slug, root));
}

export function sectionPlan(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'PLAN.md');
}

export function sectionDraft(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'DRAFT.md');
}

/**
 * A section's GAPS.md: the claims its drafter left out of the draft because no
 * assigned source supports them (bin/lib/actions/roles.ts).
 */
export function sectionGaps(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'GAPS.md');
}

export function sectionVerification(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'VERIFICATION.md');
}

/**
 * A section's recorded verdicts (bin/lib/verify/verification-record.ts), the
 * data compile and done gate on. VERIFICATION.md is rendered from it.
 */
export function sectionVerificationRecord(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'VERIFICATION.json');
}

/** What the last compile was built from (bin/lib/compile-manifest.ts). */
export function compileManifestPath(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'COMPILE-MANIFEST.json');
}

/**
 * `<root>/.paper/COMPILE-REFUSAL.json`: the verified sections whose re-check
 * the last compile refused (bin/lib/compile-refusal.ts).
 */
export function compileRefusalPath(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'COMPILE-REFUSAL.json');
}

/** `<root>/.paper/FINAL.md`: the text the last export shipped, written only once it succeeded. */
export function paperFinalFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'FINAL.md');
}

/** `<root>/.paper/FINAL.staged.md`: humanized text waiting for its export to succeed. */
export function paperFinalStagedFile(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'FINAL.staged.md');
}

/** `<root>/.paper/EGRESS.log`: one line for each request the paper's commands made (bin/lib/egress-log.ts). */
export function paperEgressLog(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'EGRESS.log');
}

/**
 * `<root>/.paper/ACTIONS.log`: one line for each action the engine handed out
 * and each result it took (bin/lib/actions/trace.ts).
 */
export function paperActionsLog(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'ACTIONS.log');
}

/**
 * `<root>/.paper/APPROVALS.log`: one line for each answer to an approval
 * gate that was applied, and how it was given (bin/lib/approvals.ts).
 */
export function paperApprovalsLog(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'APPROVALS.log');
}

// An action is for the paper as a whole or for one section. Its record and
// its work folder sit under that section's own folder name, mirroring
// `.paper/sections/`, so redoing one section touches nothing of another's.
const WORK_TOKEN = /^[0-9a-f]{32}$/;
/** The folder of a section's records and work, below the folder of the paper-wide ones (`paper`). */
const SECTION_SCOPE = 'sections';

/**
 * The names of an action's scope: `paper`, or `sections/<folder>` for the
 * section whose folder is named `sectionFolder`. Null when that is not a
 * section folder's name.
 */
function actionScopeNames(sectionFolder: string | null): string[] | null {
  if (sectionFolder === null) return ['paper'];
  return parseSectionDirName(sectionFolder) === null ? null : [SECTION_SCOPE, sectionFolder];
}

// An id is `<role>-<scope>-<8 hex>`. A role is words of letters only, and
// the scope is `paper` or a section's folder name, which opens with its two
// digits and may hold a hyphen anywhere in its slug. A role cannot run on
// into a word with a digit, so at most one place where it ends can start a
// folder name, and an id is judged in time that grows with its length. (A
// role that took digits would let every hyphen start the scope, and a long
// id from the command line would take time that grows with its square.)
// Nothing in an id leaves a folder.
const ACTION_ID = /^([a-z]+(?:-[a-z]+)*)-(paper|\d{2}[a-z]?-[a-z0-9-]+)-[0-9a-f]{8}$/;

/**
 * The longest section folder name an id carries as it is: the engine's own
 * are no longer (two digits, a letter, a hyphen and a slug of SLUG_MAX).
 */
const ACTION_SCOPE_MAX = 4 + SLUG_MAX;

/**
 * What an action's id names a section folder by. A record is a file named for
 * its id, and a file name holds 255 bytes, less the 17 that atomicWriteFile's
 * temporary file adds, so a folder an author gave a long slug (the outline
 * takes any) cannot be written into every id. Such a name is replaced by
 * its number and a digest of the whole name, which the id then holds in its
 * place; every other folder name is returned as it is, so the ids and paths
 * of an ordinary paper do not change. Only the id is shortened: the folders of
 * the records and of the work keep the section's own name, which a folder
 * name's own length already allows. Not a section folder's name: `sectionFolder`
 * is returned as it was.
 */
export function actionScopeKey(sectionFolder: string): string {
  const parsed = parseSectionDirName(sectionFolder);
  if (parsed === null || sectionFolder.length <= ACTION_SCOPE_MAX) return sectionFolder;
  return `${pad2(parsed.n)}${parsed.letterSuffix ?? ''}-${createHash('sha256').update(sectionFolder).digest('hex').slice(0, 24)}`;
}

/** The id of a new action of `role` for the section folder `sectionFolder` (null: the paper), ending in `suffix` (8 hex). */
export function actionId(role: string, sectionFolder: string | null, suffix: string): string {
  return `${role}-${sectionFolder === null ? 'paper' : actionScopeKey(sectionFolder)}-${suffix}`;
}

/**
 * What an action id says: its role, and its scope: null for the paper's own,
 * otherwise what the id names a section folder by (actionScopeKey of the
 * folder its record is under). Null when `id` is not one.
 */
export function parseActionId(id: string): { role: string; scope: string | null } | null {
  const m = ACTION_ID.exec(id);
  if (m === null) return null;
  const role = m[1]!;
  const scope = m[2]!;
  if (scope === 'paper') return { role, scope: null };
  return parseSectionDirName(scope) === null ? null : { role, scope };
}

/** `base/paper`, or `base/sections/<folder>` for the section whose folder is named `sectionFolder`. */
function actionScopeDir(base: string, sectionFolder: string | null): string {
  const scope = actionScopeNames(sectionFolder);
  if (scope === null) throw new Error(`${JSON.stringify(sectionFolder)} is not a section folder name`);
  return path.join(base, ...scope);
}

/** Whether `s` is a work folder's token: 32 lowercase hex characters, which the engine draws at random. */
export function isWorkToken(s: string): boolean {
  return WORK_TOKEN.test(s);
}

/**
 * Where an action's work folder is, said once: its names below `.paper/`,
 * or null when the token or the section's folder name is not one.
 * actionWorkDir() joins these names and workFolderFile() reads a path by
 * them, so the engine that makes the folder and the file-tool guard that
 * lets a worker write in it cannot come to differ about its shape. The
 * action stream names the text it shows before a question by them too.
 */
export function workFolderNames(token: string, sectionFolder: string | null): string[] | null {
  const scope = isWorkToken(token) ? actionScopeNames(sectionFolder) : null;
  return scope === null ? null : ['work', ...scope, token];
}

/**
 * The brief in an action's work folder: the engine writes it, the worker
 * reads it, and the file-tool guard looks for it before it lets the worker
 * write beside it.
 */
export const WORK_BRIEF = 'BRIEF.md';

/**
 * The file the user's answers to a `converse` action are written to, in the
 * action's work folder: the engine names it, the session writes it, and the
 * file-tool guard lets the main session write that file and no other there.
 */
export const WORK_ANSWERS = 'ANSWERS.json';

/**
 * The most answers one action takes. The file-tool guard lets a worker write
 * the answer file of these attempts and of no later one.
 */
export const MAX_WORK_ATTEMPTS = 3;

/** How many names answer files have: the guard lets a worker write those and no other. */
const WORK_OUTPUT_FILES = 2;

/** The answer file name number `index`, from 0: OUTPUT.json, then the numbered one. */
const outputNameAt = (index: number): string => (index === 0 ? 'OUTPUT.json' : `OUTPUT-${index + 1}.json`);

/**
 * The file attempt `attempt` of an action is answered in: OUTPUT.json, then
 * OUTPUT-2.json, then OUTPUT.json again (whatever stands at an attempt's
 * name is removed when the attempt is written).
 */
export function workOutputName(attempt: number): string {
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > MAX_WORK_ATTEMPTS) throw new Error(`no action has an attempt ${attempt}`);
  return outputNameAt((attempt - 1) % WORK_OUTPUT_FILES);
}

/** The names an answer file of an action can have, in the order they are first used. */
export function workOutputNames(): string[] {
  return Array.from({ length: WORK_OUTPUT_FILES }, (_, i) => outputNameAt(i));
}

/** Whether `name` is the answer file of an attempt an action can have. */
export function isWorkOutputName(name: string): boolean {
  return workOutputNames().includes(name);
}

/**
 * The file's name and whose work folder it is in (a section's folder name, or
 * null for the paper's own), when `below` (a path's names under a `.paper`
 * folder) is a file directly in an action's work folder; null for every other
 * path. The folder is one exactly when workFolderNames() gives it: for the
 * token that names it, and for the paper or for the section whose folder it
 * stands in. Exact spelling only.
 */
export function workFolderFile(below: readonly string[]): { file: string; sectionFolder: string | null } | null {
  const folder = below.slice(0, -1);
  const token = folder.at(-1);
  if (token === undefined) return null;
  for (const sectionFolder of [null, folder.at(-2) ?? null]) {
    const names = workFolderNames(token, sectionFolder);
    if (names !== null && names.length === folder.length && names.every((name, i) => name === folder[i])) return { file: below.at(-1)!, sectionFolder };
  }
  return null;
}

/** `<root>/.paper/actions/`: where the engine keeps its records of the actions it issued. */
function actionsDir(root: string): string {
  return path.join(paperDir(root), 'actions');
}

/**
 * `<root>/.paper/actions/sections/`: the folder that holds a folder of
 * records for each section that has any (each named by actionRecordsDir).
 */
export function actionSectionScopesDir(root: string = projectRoot()): string {
  return path.join(actionsDir(root), SECTION_SCOPE);
}

/**
 * `<root>/.paper/actions/paper/`, or `<root>/.paper/actions/sections/<folder>/`:
 * the folder the engine's records of one scope's actions are in.
 */
export function actionRecordsDir(sectionFolder: string | null, root: string = projectRoot()): string {
  return actionScopeDir(actionsDir(root), sectionFolder);
}

/**
 * `<root>/.paper/actions/paper/<id>.json`, or
 * `<root>/.paper/actions/sections/<folder>/<id>.json`: the engine's record of
 * one issued action. `id` is `<role>-<scope>-<8 hex>` (parseActionId).
 */
export function actionRecordFile(id: string, sectionFolder: string | null, root: string = projectRoot()): string {
  if (parseActionId(id) === null) throw new Error(`${JSON.stringify(id)} is not an action id`);
  return path.join(actionRecordsDir(sectionFolder, root), `${id}.json`);
}

/**
 * `<root>/.paper/work/paper/<token>/`, or
 * `<root>/.paper/work/sections/<folder>/<token>/`: the folder one action's
 * brief is written in and its answer comes back in. `token` is 32 hex
 * characters, known only to that action, so it is never put in an error.
 */
export function actionWorkDir(token: string, sectionFolder: string | null, root: string = projectRoot()): string {
  if (!isWorkToken(token)) throw new Error('not a work-folder token: 32 lowercase hex characters are expected');
  const names = workFolderNames(token, sectionFolder);
  if (names === null) throw new Error(`${JSON.stringify(sectionFolder)} is not a section folder name`);
  return path.join(paperDir(root), ...names);
}

/**
 * A work folder's token for asking the guard about the folder's shape: the
 * guard reads the path alone, so any token gives the same answer. Both probes
 * (store.ts for a worker, converse.ts for the session) use this one.
 */
export const PROBE_TOKEN = '0'.repeat(32);

/** `<root>/.paper/gates/`: decisions waiting for a person's answer (bin/lib/gates.ts). */
export function paperGatesDir(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'gates');
}

/** `<root>/.paper/EXPORT.json`: which compiled draft the last export came from (bin/lib/export-record.ts). */
export function exportRecordPath(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'EXPORT.json');
}

/**
 * `<root>/.paper/export-replaced/`: files a re-export moved out of the export
 * folder because pensmith did not write them, or they changed since it did
 * (bin/lib/exporter.ts), one folder per export.
 */
export function exportReplacedDir(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'export-replaced');
}

/** A section's acknowledged verdicts (bin/lib/verify/acknowledgements.ts). */
export function sectionAcknowledgements(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'ACKNOWLEDGEMENTS.json');
}

/**
 * Why the last `plan N --revise` of a section left its draft as it was
 * (bin/lib/revise-outcome.ts), so the router does not send the section back
 * to the same repair.
 */
export function sectionReviseOutcome(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'REVISE.json');
}

export function sectionResearch(
  n: number,
  slug: string,
  root: string = projectRoot(),
): string {
  return path.join(strictSectionDir(n, slug, root), 'RESEARCH.md');
}
