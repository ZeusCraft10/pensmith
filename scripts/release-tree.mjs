// scripts/release-tree.mjs — the built plugin payload as a git tree.
//
// A release publishes the built plugin/ as the root of the `release` branch
// (scripts/release.mjs), and the plugin smoke installs exactly that tree
// (scripts/plugin-smoke.mjs). Both build it here, through a temporary index,
// so the repository's own index and working tree are never touched.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NOTICES_FILE } from './third-party-notices.mjs';

/**
 * The bundles `npm run bundle` builds (scripts/bundle.mjs), by entry point and
 * payload path. `executable` ones ship with mode 100755. A `readable` one is
 * not minified. An `esmYaml` one
 * is built with yaml's ES module build.
 */
export const BUNDLES = [
  // Executable so `npm link` / package.json `bin` can run it directly.
  { entry: 'bin/pensmith.ts', out: 'dist/pensmith.mjs', executable: true },
  // Runs at the start of every session and only reads, so it takes yaml's ES
  // module build (bundle-options.mjs), which is far smaller.
  { entry: 'hooks/session-start.ts', out: 'dist/hook.mjs', executable: false, esmYaml: true },
  // Runs before every file-tool call and decides what may be written, so it
  // ships as code a user can read.
  { entry: 'hooks/guard.ts', out: 'dist/guard.mjs', executable: false, readable: true },
  { entry: 'hooks/capture.ts', out: 'dist/capture.mjs', executable: false, readable: true, commonjs: true },
];

/**
 * Payload files `npm run bundle` builds: the bundles and the licence notices
 * of the packages inlined into them. They are gitignored, so they must be
 * built first.
 */
export const BUILT_FILES = [...BUNDLES.map((b) => b.out), NOTICES_FILE];

/** Root directories and files `npm run bundle` copies into the payload at the same path. */
export const ASSET_DIRS = ['templates', 'references'];
export const ASSET_FILES = ['LICENSE'];

/**
 * Payload files that must be executable once installed, whatever the
 * filesystem reports. The shims are in scripts/, never in bin/: claude.ai and
 * Cowork do not install a plugin that has files there.
 */
const EXECUTABLES = ['scripts/pensmith', ...BUNDLES.filter((b) => b.executable).map((b) => b.out)];

// Claude Code installs the release branch with a plain `git clone`, which
// follows the user's git config. Without this file, core.autocrlf=true (the
// Windows default) would check out CRLF copies: prompt templates whose hashes
// no longer match their pins, and a scripts/pensmith whose `#!/bin/sh\r`
// cannot run. The tree stores each file's exact bytes, CRLF .cmd shims
// included, so no file is converted.
const RELEASE_GITATTRIBUTES = [
  '# The release branch holds the built plugin byte for byte. Never convert',
  '# line endings on checkout.',
  '* -text',
  '',
].join('\n');

// Write the stored bytes out unchanged, with no line-ending conversion.
const RAW = ['-c', 'core.autocrlf=false', '-c', 'core.safecrlf=false'];

/** Run git; return its trimmed stdout, or throw with its stderr. */
export function git(args, opts = {}) {
  const res = spawnSync('git', args, { encoding: 'utf8', ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`git ${args.join(' ')} failed:\n${(res.stderr || res.stdout).trim()}`);
  return res.stdout.trim();
}

/** Files under `dir`, as posix paths relative to it; none when `dir` does not exist. */
export function filesUnder(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join('/'));
}

/** Throw unless `pluginDir` holds the built bundles. */
export function assertBuilt(pluginDir) {
  const missing = BUILT_FILES.filter((f) => !existsSync(path.join(pluginDir, f)));
  if (missing.length > 0) {
    throw new Error(`${missing.map((f) => `plugin/${f}`).join(' and ')} not built: run \`npm run bundle\` first`);
  }
}

/** Call `fn` with an environment whose GIT_INDEX_FILE is a fresh, throwaway index. */
function withTempIndex(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-index-'));
  try {
    return fn({ ...process.env, GIT_INDEX_FILE: path.join(dir, 'index') });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * The payload's files, as paths relative to `pluginDir`: the plugin files git
 * tracks, the bundles, and the copy of every tracked root asset. Nothing else
 * under plugin/ ships, so a local file git ignores there (.env, a .paper/
 * workspace, an unredacted intake) can never reach the release branch, even
 * though a clean-checkout check cannot see it. Throws if one is missing, or
 * if one is a file the release branch must not hold.
 */
function payloadFiles(pluginDir) {
  const work = path.resolve(pluginDir);
  const prefix = `${path.basename(work)}/`;
  const tracked = git(['ls-files', '-z', '--', path.basename(work), ...ASSET_DIRS, ...ASSET_FILES], { cwd: path.dirname(work) })
    .split('\0')
    .filter(Boolean)
    .map((f) => (f.startsWith(prefix) ? f.slice(prefix.length) : f));
  const files = [...new Set([...tracked, ...BUILT_FILES])].sort();
  // The release branch's root .gitattributes turns line-ending conversion off
  // for every file. A root one here would be replaced by it, and a nested one
  // would turn conversion back on for its directory.
  const attributes = files.filter((f) => path.posix.basename(f) === '.gitattributes');
  if (attributes.length > 0) {
    throw new Error(`${attributes.map((f) => `plugin/${f}`).join(', ')} would change how the release branch checks out its files; remove it from the payload`);
  }
  // Only the top-level bin/ is the folder Claude Code puts on PATH.
  const inBin = files.filter((f) => f.split('/')[0].toLowerCase() === 'bin');
  if (inBin.length > 0) {
    throw new Error(`${inBin.map((f) => `plugin/${f}`).join(', ')}: claude.ai refuses a plugin with files in its bin/ folder; keep executables in plugin/scripts/ and run them by path`);
  }
  const missing = files.filter((f) => !existsSync(path.join(work, f)));
  if (missing.length > 0) {
    throw new Error(`${missing.map((f) => `plugin/${f}`).join(', ')} missing from the payload: run \`npm run bundle\` first`);
  }
  return files;
}

/**
 * Write the payload (payloadFiles()) as a tree object in the repository at
 * `gitDir`, with the release branch's .gitattributes at its root, and return
 * the tree id.
 */
export function payloadTree(gitDir, pluginDir) {
  const files = payloadFiles(pluginDir);
  const work = path.resolve(pluginDir);
  const base = [`--git-dir=${path.resolve(gitDir)}`];
  // --no-filters: store the bytes on disk, whatever any attributes or
  // line-ending settings on this machine would do to them.
  const ids = git([...base, 'hash-object', '-w', '--no-filters', '--stdin-paths'], { cwd: work, input: `${files.join('\n')}\n` }).split('\n');
  if (ids.length !== files.length) throw new Error(`git hash-object returned ${ids.length} ids for ${files.length} files`);
  const attributes = git([...base, 'hash-object', '-w', '--stdin'], { input: RELEASE_GITATTRIBUTES });
  // Modes are set here rather than read from disk, so the tree is the same on
  // every filesystem, including ones with no executable bit.
  const entries = files.map((f, i) => `${EXECUTABLES.includes(f) ? '100755' : '100644'} ${ids[i]}\t${f}`);
  entries.push(`100644 ${attributes}\t.gitattributes`);
  return withTempIndex((env) => {
    git([...base, 'update-index', '-z', '--index-info'], { env, input: `${entries.join('\0')}\0` });
    return git([...base, 'write-tree'], { env });
  });
}

/** Write the files of `tree` (an object in `gitDir`) into the directory `dest`. */
export function checkoutTree(gitDir, tree, dest) {
  withTempIndex((env) => {
    const base = [...RAW, `--git-dir=${path.resolve(gitDir)}`, `--work-tree=${path.resolve(dest)}`];
    git([...base, 'read-tree', tree], { env });
    git([...base, 'checkout-index', '--all', '--force'], { env });
  });
}
