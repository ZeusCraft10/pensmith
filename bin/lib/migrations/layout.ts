// bin/lib/migrations/layout.ts — move a project laid out the old way.
//
// Up to v0.2 pensmith kept STATE.json and config.toml in the project root,
// which is the user's own folder: a thesis repo, a Hugo site or a Python
// package may have a config.toml of its own. Both files now live in .paper/.
// A project still laid out the old way is moved the first time pensmith runs
// in it:
//   - STATE.json moves when it is pensmith's (a $schemaVersion, a paperId and
//     a createdAt); any other STATE.json is someone else's and is left alone;
//   - config.toml moves as it is (comments kept) when it holds only the tables
//     pensmith documents (PRD §10). Otherwise only those tables are copied
//     into .paper/config.toml and the user's file is not changed;
//   - .paper/.gitignore gains the lines pensmith needs (paper-gitignore.ts).
// The move runs once: it is keyed on the root STATE.json, which goes last.
//
// Both files sit in the user's own folder, so either can be a link to any file
// the user has (a credentials file among them): a root file that is not a
// regular file is never read, and nothing of a file that cannot be read is
// printed beyond the parser's one-line reason.

import { existsSync, lstatSync } from 'node:fs';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import { atomicWriteFile, isDryRun, readFileGuardedSync, removePath } from '../atomic-write.js';
import { withLock } from '../lock.js';
import { ensurePaperGitignore } from '../paper-gitignore.js';
import { parseDetail } from '../project-config.js';
import {
  isInPaperFolder,
  legacyConfigFile,
  legacyStateFile,
  paperConfigFile,
  paperDir,
  paperStateFile,
  pensmithStateId,
  pensmithStateIdAt,
} from '../paths.js';

/** The top-level keys of a config.toml that PRD §10 documents. */
const PENSMITH_CONFIG_KEYS = new Set([
  'schema_version', 'project', 'sources', 'verification', 'humanizer', 'style', 'runtime', 'budget', 'network',
]);

function isTable(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

/** What the move takes from a config.toml in the project root. */
interface LegacyConfig {
  /** The settings .paper/config.toml holds once the move has run. */
  settings: Record<string, unknown>;
  /** The file's own text, when it is moved as it is; null when only pensmith's tables are copied out of it. */
  text: string | null;
  /** The top-level keys of the file that are pensmith's. */
  ours: string[];
}

/**
 * Whether `file` in the project root is a regular file. A link is not one,
 * whatever it points at: it is the user's, and may lead to any of their files.
 * A file that is not there, or cannot be looked at, is `absent`.
 *
 * The name is looked at and then read, so a file swapped for a link between
 * the two would be followed. What this guards against is a link planted in a
 * folder that is shared with the user (a clone, a zip), which is there before
 * pensmith starts; a second process racing this one in the user's own folder
 * is not a threat it takes on. The readers in .paper/ do check the descriptor
 * they opened, because that folder is the one that travels.
 */
function rootEntry(file: string): 'absent' | 'file' | 'other' {
  try {
    return lstatSync(file).isFile() ? 'file' : 'other';
  } catch {
    return 'absent';
  }
}

/**
 * What the move takes from the config.toml in the project root at `root`, or
 * null when it takes nothing: there is no such file, a .paper/config.toml is
 * already there, or the file holds nothing of pensmith's. `left-alone` when
 * the file is a link or not a regular file, which the move never reads.
 * Reads only.
 *
 * @throws when the file cannot be read or is not TOML
 */
function legacyConfig(root: string): LegacyConfig | 'left-alone' | null {
  const from = legacyConfigFile(root);
  if (existsSync(paperConfigFile(root))) return null;
  const entry = rootEntry(from);
  if (entry === 'absent') return null;
  if (entry === 'other') return 'left-alone';
  const text = readFileGuardedSync(from, 'utf8');
  const doc = parseToml(text) as Record<string, unknown>;
  const keys = Object.keys(doc);
  const ours = keys.filter((k) => PENSMITH_CONFIG_KEYS.has(k));
  if (ours.length === 0) return null;
  if (ours.length === keys.length) return { settings: doc, text, ours };
  const settings: Record<string, unknown> = {};
  for (const k of ours) if (k === 'schema_version' || isTable(doc[k])) settings[k] = doc[k];
  return { settings, text: null, ours };
}

async function moveLegacyConfig(root: string): Promise<void> {
  let taken: LegacyConfig | 'left-alone' | null;
  try {
    taken = legacyConfig(root);
  } catch (e) {
    // The parser's message quotes lines of the file around the mistake; of
    // those only the place and the reason are said.
    process.stderr.write(
      `pensmith: config.toml in the project root could not be read (${parseDetail(e)}); ` +
        'it was left as it is, and pensmith now reads its settings from .paper/config.toml only.\n',
    );
    return;
  }
  if (taken === 'left-alone') {
    process.stderr.write(
      'pensmith: config.toml in the project root is a link (or not a regular file), so it was left as it is; ' +
        'pensmith reads its settings from .paper/config.toml only.\n',
    );
    return;
  }
  if (taken === null) return;
  const to = paperConfigFile(root);
  if (taken.text !== null) {
    await atomicWriteFile(to, taken.text);
    await removePath(legacyConfigFile(root));
    process.stderr.write('pensmith: moved config.toml into .paper/.\n');
    return;
  }
  await atomicWriteFile(to, stringifyToml(taken.settings) + '\n');
  process.stderr.write(
    `pensmith: copied the [${taken.ours.join('], [')}] settings from config.toml into .paper/config.toml; ` +
      'config.toml in the project root was not changed, and pensmith no longer reads it.\n',
  );
}

/** The root STATE.json files this run has already said it left alone. */
const toldLeftAlone = new Set<string>();

/**
 * Say, once per run, that the STATE.json in the project root at `root` is a
 * link (or not a regular file) and was left as it is. A paper's own folder is
 * there and holds no state, so without this the user would see only "no active
 * paper" for a folder that holds research. A folder with no .paper/ is not a
 * paper, and a STATE.json link in it is the user's own business.
 */
function noteStateLeftAlone(root: string, legacy: string): void {
  if (toldLeftAlone.has(legacy) || existsSync(paperStateFile(root)) || !existsSync(paperDir(root))) return;
  toldLeftAlone.add(legacy);
  process.stderr.write(
    'pensmith: STATE.json in the project root is a link (or not a regular file), so it was left as it is; ' +
      "pensmith keeps a paper's state in .paper/STATE.json only.\n",
  );
}

/**
 * True when the project at `root` is still laid out the old way: a pensmith
 * STATE.json in the project root and none in .paper/.
 */
export function hasLegacyLayout(root: string): boolean {
  if (isInPaperFolder(root)) return false;
  const legacy = legacyStateFile(root);
  if (rootEntry(legacy) !== 'file' || existsSync(paperStateFile(root))) return false;
  return pensmithStateIdAt(legacy) !== null;
}

/**
 * The `[table]` settings the move will put in .paper/config.toml for the
 * project at `root`. Null when there is no move to make, or a
 * .paper/config.toml is already there: the move leaves that file alone, and
 * it is the one to read.
 *
 * Reads only. A caller that must not move the layout (a dry run, the
 * SessionStart hook) asks this for a setting that decides what the next real
 * command does, since that command moves the layout before it reads anything.
 */
export function configTableAfterMove(root: string, table: string): Record<string, unknown> | null {
  if (!hasLegacyLayout(root) || existsSync(paperConfigFile(root))) return null;
  try {
    const taken = legacyConfig(root);
    const value = taken === null || taken === 'left-alone' ? undefined : taken.settings[table];
    return isTable(value) ? value : {};
  } catch {
    // The move leaves a file it cannot read where it is, and nothing is configured.
    return {};
  }
}

/**
 * Remove a root STATE.json that a move stopped before its last step left
 * behind: the same paper (paperId and createdAt) as .paper/STATE.json.
 */
async function removeLeftoverState(legacy: string, target: string): Promise<void> {
  await withLock(target, async () => {
    if (rootEntry(legacy) !== 'file') return;
    const left = pensmithStateIdAt(legacy);
    if (left !== null && left === pensmithStateIdAt(target)) await removePath(legacy);
  });
}

/**
 * Move STATE.json and config.toml from the project root at `root` into
 * .paper/, when the project is still laid out the old way. Does nothing in a
 * dry run (which writes nothing), or when the root STATE.json is not
 * pensmith's; when .paper/STATE.json already exists, it only removes a root
 * copy of the same paper that an interrupted move left. Readers do not call
 * it (they read an old layout in place); the dispatcher and the state
 * writers do.
 */
export async function migrateLegacyLayout(root: string): Promise<boolean> {
  // A folder in a paper's .paper/ is never a project root: the STATE.json in
  // .paper/ is the paper's own, already where it belongs.
  if (isInPaperFolder(root)) return false;
  const legacy = legacyStateFile(root);
  const target = paperStateFile(root);
  const entry = rootEntry(legacy);
  if (entry === 'other' && !isDryRun()) noteStateLeftAlone(root, legacy);
  if (entry !== 'file' || isDryRun()) return false;
  if (existsSync(target)) {
    await removeLeftoverState(legacy, target);
    return false;
  }
  let moved = false;
  await withLock(target, async () => {
    if (rootEntry(legacy) !== 'file' || existsSync(target)) return; // another process moved it
    const text = readFileGuardedSync(legacy, 'utf8');
    if (pensmithStateId(text) === null) return;
    await moveLegacyConfig(root);
    await ensurePaperGitignore(root);
    await atomicWriteFile(target, text);
    await removePath(legacy);
    moved = true;
  });
  if (moved) process.stderr.write('pensmith: moved STATE.json into .paper/, where pensmith now keeps it.\n');
  return moved;
}
