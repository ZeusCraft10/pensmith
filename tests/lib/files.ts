// tests/lib/files.ts
//
// The one recursive file walker the tests share. Callers differ only in which
// files they keep and which directories they skip. The one reader of a
// `git ls-tree` listing is here too, and the one question to git of whether
// it ignores a file.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { paperActionsLog } from '../../bin/lib/paths.js';

export interface FilesUnderOptions {
  /** Keep a file when this returns true for its name. Default: every file. */
  keep?: (name: string) => boolean;
  /** Names of directories not to descend into, at any depth. */
  skipDirs?: readonly string[];
  /** Also list each directory that is descended into, before what is in it. `keep` is for files only. Default: files only. */
  includeDirs?: boolean;
}

/** Absolute paths of the files under `dir`, at any depth. A link or a pipe is a file here: it is listed, never followed or opened. */
export function filesUnder(dir: string, opts: FilesUnderOptions = {}): string[] {
  const { keep = () => true, skipDirs = [], includeDirs = false } = opts;
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (skipDirs.includes(entry.name)) continue;
      if (includeDirs) out.push(full);
      out.push(...filesUnder(full, opts));
    } else if (keep(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Every file under `dir`, by its path relative to `dir`, mapped to the SHA-256 of its bytes. */
export function fileHashes(dir: string): Map<string, string> {
  return new Map(filesUnder(dir).map((f) => [path.relative(dir, f), createHash('sha256').update(readFileSync(f)).digest('hex')]));
}

/** The paths in `after` (a `fileHashes` map) that are new or whose bytes differ from `before`'s, with forward slashes, sorted. */
export function changedFiles(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  return [...after].filter(([p, h]) => before.get(p) !== h).map(([p]) => p.split(path.sep).join('/')).sort();
}

/** `changedFiles`, without the session log, which every command that reads a paper adds a line to. */
export function changedBesidesSessionLog(before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): string[] {
  return changedFiles(before, after).filter((f) => !f.endsWith('SESSION.log'));
}

/** The output of `git ls-tree -r`, as each file's path mapped to its mode (`100755`). */
export function treeModes(listing: string): Map<string, string> {
  return new Map(listing.split('\n').map((line) => {
    const [meta, file] = line.split('\t');
    return [file!, meta!.split(' ')[0]!];
  }));
}

/** Whether git ignores `file` under `root`, which is made a repository first when it is not one. */
export function gitIgnored(root: string, file: string): boolean {
  if (!existsSync(path.join(root, '.git'))) {
    const init = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' });
    if (init.status !== 0) throw new Error(`git init failed in ${root}: ${init.stderr}`);
  }
  // check-ignore exits 0 for a path that is ignored and 1 for one that is not.
  const r = spawnSync('git', ['check-ignore', '-q', '--no-index', path.relative(root, file)], { cwd: root, encoding: 'utf8' });
  if (r.status !== 0 && r.status !== 1) throw new Error(`git check-ignore failed (${r.status}): ${r.stderr}`);
  return r.status === 0;
}

/** The lines of the paper's ACTIONS.log at `root`, parsed; none when there is no log. */
export function actionLines(root: string): Array<Record<string, unknown>> {
  const file = paperActionsLog(root);
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>) : [];
}
