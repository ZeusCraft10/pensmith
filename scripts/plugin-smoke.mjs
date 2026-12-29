#!/usr/bin/env node
// scripts/plugin-smoke.mjs — install the plugin the way a user does and check
// what Claude Code ends up with. Needs the Claude Code CLI (`claude`) on PATH
// and the built bundle (`npm run bundle`).
//
//   1. `claude plugin validate plugin --strict` and `claude plugin validate . --strict`
//   2. build the tree a release commits to the release branch (the same
//      payloadTree() scripts/release.mjs publishes), write it out, and
//      `claude plugin validate --strict` it, with no plugin-directory refusals
//      and nothing in bin/ (claude.ai refuses a plugin with files there)
//   3. in a throwaway CLAUDE_CONFIG_DIR/HOME: marketplace add a throwaway local
//      marketplace whose one entry is "./plugin" (that tree), install
//      pensmith@pensmith, and read `claude plugin details`: it must list
//      exactly 1 skill, 1 agent, a hook on each event hooks.json names and no
//      MCP servers
//   4. run `--version` four ways: with the command the installed skill runs
//      (the bundled CLI by its path, the install path put in as Claude Code
//      puts it), through the installed scripts/pensmith shim, on POSIX through
//      that shim by a relative path with CDPATH naming another tree, and on
//      POSIX through a symlink to the checkout's plugin/scripts/pensmith, the
//      way a link in ~/.local/bin reaches it; and run the installed guard with
//      the command hooks.json starts it by: it must deny a write under .paper/
//   5. commit that tree as the `release` branch of a throwaway repository and
//      install it again through a git source, the way the real entry is
//      installed, with core.autocrlf=true (the Windows default): every file
//      must arrive byte for byte, and the skill's command and the shim run
//   6. `npm link` the checkout into a throwaway prefix and run the linked bin
//
// The real marketplace installs the release branch from GitHub, which holds
// the last published release; the local marketplace makes the install test
// this build instead. Exits 1 on the first failed check.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assertBuilt, checkoutTree, filesUnder, git, payloadTree } from './release-tree.mjs';
import { ruleWords, SKILL_COMMAND, skillAllowedRules, withInstallPath } from './skill-command.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(repoRoot, 'plugin');
const version = JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')).version;
const marketplace = JSON.parse(readFileSync(path.join(repoRoot, '.claude-plugin', 'marketplace.json'), 'utf8'));
const isWindows = process.platform === 'win32';

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, {
    encoding: 'utf8',
    timeout: 180_000,
    // `claude` is a .cmd shim on Windows; the arguments here are fixed strings.
    shell: isWindows && cmd === 'claude',
    ...opts,
  });
  return { status: res.status, out: `${res.stdout ?? ''}${res.stderr ?? ''}`, stdout: res.stdout ?? '', error: res.error };
}

/** Run a pensmith executable; a .cmd shim on Windows runs through cmd.exe. */
const runBin = (bin, args, opts) => (isWindows ? run('cmd.exe', ['/d', '/c', bin, ...args], opts) : run(bin, args, opts));

function check(label, ok, detail = '') {
  if (!ok) {
    console.error(`FAIL ${label}${detail ? `\n${detail}` : ''}`);
    process.exit(1);
  }
  console.log(`ok   ${label}`);
}

/** Check that `bin --version` exits 0 and prints package.json's version. */
function checkVersion(label, bin, opts) {
  const r = runBin(bin, ['--version'], opts);
  check(label, r.status === 0 && r.stdout.trim() === version, r.out);
}

/** Where `claude plugin install` put pensmith@pensmith for the config dir `configDir`. */
function installPathOf(configDir) {
  const installed = JSON.parse(readFileSync(path.join(configDir, 'plugins', 'installed_plugins.json'), 'utf8'));
  return installed.plugins['pensmith@pensmith'][0].installPath;
}

/** The shim an installed plugin carries for a terminal (pensmith.cmd on Windows). Nothing puts it on PATH. */
const installedShim = (installPath) => path.join(installPath, 'scripts', isWindows ? 'pensmith.cmd' : 'pensmith');

/** The hooks a plugin folder registers, by event. */
const hooksOf = (dir) => JSON.parse(readFileSync(path.join(dir, 'hooks', 'hooks.json'), 'utf8')).hooks;

/**
 * Check that the shim runs its own tree when CDPATH is set and it is run by a
 * relative path: `cd` would look that path up through CDPATH, print the
 * folder it chose and, when CDPATH names a tree with the same layout, land in
 * it. The decoy here is one, and it prints "decoy". Skipped on Windows, where
 * pensmith.cmd has no `cd`.
 */
function checkShimWithCdpath(label, installPath) {
  if (isWindows) return;
  const decoy = mkdtempSync(path.join(tmpdir(), 'pensmith-decoy-'));
  try {
    mkdirSync(path.join(decoy, 'scripts'));
    mkdirSync(path.join(decoy, 'dist'));
    writeFileSync(path.join(decoy, 'dist', 'pensmith.mjs'), "console.log('decoy');\n");
    const r = run('scripts/pensmith', ['--version'], { cwd: installPath, env: { ...process.env, CDPATH: decoy } });
    check(label, r.status === 0 && r.stdout.trim() === version, r.out);
  } finally {
    rmSync(decoy, { recursive: true, force: true });
  }
}

/**
 * Check that the command the installed skill runs prints the version. Claude
 * Code replaces ${CLAUDE_PLUGIN_ROOT} with the install path in the skill's
 * text and in its allowed-tools rules, and Claude runs that text with the Bash
 * tool, whose environment does not hold the variable. The rules are a YAML
 * list, one to a line, and each is for that one command: a rule for another
 * script would approve a command the skill never tells Claude to run.
 */
function checkSkillCommand(label, installPath) {
  const skill = readFileSync(path.join(installPath, 'skills', 'pensmith', 'SKILL.md'), 'utf8');
  let rules;
  try {
    rules = skillAllowedRules(skill);
  } catch (err) {
    rules = `the frontmatter does not parse: ${err.message}`;
  }
  // The one reading the skill's tests use: a rule that is not for one step of that command (another script, or the command with any arguments as one rule) fails.
  check(`${label}: every allowed-tools rule is for the one command the skill runs`, Array.isArray(rules) && rules.length > 0 && rules.every((r) => ruleWords(r) !== null), JSON.stringify(rules) ?? skill.slice(0, 600));
  const command = withInstallPath(SKILL_COMMAND, installPath);
  const env = { ...process.env };
  delete env.CLAUDE_PLUGIN_ROOT;
  const r = run(`${command} --version`, [], { shell: true, env });
  check(label, r.status === 0 && r.stdout.trim() === version, `${command} --version\n${r.out}`);
}

/** The skill's reference files, which SKILL.md links. */
const REFERENCE_FILES = ['agents.md', 'gates.md', 'revise.md', 'sketch.md', 'troubleshooting.md'];

/** Check that the installed plugin has the reference files, and no other file in their folder. */
function checkReferenceFiles(label, installPath) {
  const found = filesUnder(path.join(installPath, 'skills', 'pensmith', 'reference')).sort();
  check(label, found.join() === REFERENCE_FILES.join(), found.join(', '));
}

/** Run the installed hook for the tool `matcher` on `call`, as Claude Code runs it. */
function runInstalledHook(installPath, matcher, call) {
  const group = (hooksOf(installPath).PreToolUse ?? []).find((g) => g.matcher.split('|').includes(matcher));
  check(`hooks.json has a hook on ${matcher}`, group !== undefined, JSON.stringify(hooksOf(installPath), null, 2));
  const command = withInstallPath(group.hooks[0].command, installPath);
  return { command, ...run(command, [], { shell: true, input: JSON.stringify(call), env: { ...process.env, CLAUDE_PLUGIN_ROOT: installPath } }) };
}

/** Check that the installed guard approves the main session's Read of a reference file. */
function checkReferenceRead(label, installPath) {
  const call = { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: path.join(installPath, 'skills', 'pensmith', 'reference', REFERENCE_FILES[0]) } };
  const r = runInstalledHook(installPath, 'Read', call);
  check(label, r.status === 0 && r.stdout.includes('"permissionDecision":"allow"'), `${r.command}\n${r.out}`);
}

/**
 * Check that the installed guard refuses a write under .paper/. Claude Code
 * runs a hook's command through a shell, with the install path put in for
 * ${CLAUDE_PLUGIN_ROOT} and the tool call as JSON on stdin.
 */
function checkGuard(label, installPath) {
  const hooks = hooksOf(installPath);
  const onWrite = (hooks.PreToolUse ?? []).find((group) => group.matcher.split('|').includes('Write'));
  check(`${label}: hooks.json has a hook on Write`, onWrite !== undefined, JSON.stringify(hooks, null, 2));
  const command = withInstallPath(onWrite.hooks[0].command, installPath);
  const call = { hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path: path.join(sandbox, 'project', '.paper', 'OUTLINE.md'), content: '' } };
  const r = run(command, [], { shell: true, input: JSON.stringify(call), env: { ...process.env, CLAUDE_PLUGIN_ROOT: installPath } });
  check(label, r.status === 0 && r.stdout.includes('"permissionDecision":"deny"'), `${command}\n${r.out}`);
}

const unbuilt = (() => {
  try {
    assertBuilt(pluginDir);
    return '';
  } catch (err) {
    return err.message;
  }
})();
check('the plugin bundle is built', !unbuilt, unbuilt);

// 1. Validation
for (const target of ['plugin', '.']) {
  const r = run('claude', ['plugin', 'validate', target, '--strict'], { cwd: repoRoot });
  check(`claude plugin validate ${target} --strict`, r.status === 0, r.out);
}

const sandbox = mkdtempSync(path.join(tmpdir(), 'pensmith-plugin-smoke-'));

/** An environment with its own Claude Code config dir and home under the sandbox. */
function sandboxEnv(name) {
  const home = path.join(sandbox, `${name}-home`);
  const env = { ...process.env, CLAUDE_CONFIG_DIR: path.join(sandbox, `${name}-config`), HOME: home, USERPROFILE: home };
  mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
  mkdirSync(home, { recursive: true });
  return env;
}

/**
 * Write a throwaway marketplace in `dir` holding the real marketplace entries
 * with their source replaced by `source`, then add it and install
 * pensmith@pensmith from it with `env`.
 */
function installFrom({ dir, source, env, what }) {
  const manifest = { ...marketplace, plugins: marketplace.plugins.map((p) => ({ ...p, source })) };
  mkdirSync(path.join(dir, '.claude-plugin'), { recursive: true });
  writeFileSync(path.join(dir, '.claude-plugin', 'marketplace.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  const add = run('claude', ['plugin', 'marketplace', 'add', dir], { cwd: sandbox, env });
  check(`claude plugin marketplace add <local marketplace ${what}>`, add.status === 0, add.out);
  const install = run('claude', ['plugin', 'install', 'pensmith@pensmith'], { cwd: sandbox, env });
  check(`claude plugin install pensmith@pensmith ${what}`, install.status === 0, install.out);
}

try {
  // 2. The release-shaped tree, built in a throwaway object store so this
  // checkout's .git is left alone.
  const objects = path.join(sandbox, 'objects.git');
  git(['init', '--quiet', '--bare', objects]);
  const tree = payloadTree(objects, pluginDir);
  const market = path.join(sandbox, 'marketplace');
  const releaseDir = path.join(market, 'plugin');
  mkdirSync(releaseDir, { recursive: true });
  checkoutTree(objects, tree, releaseDir);
  const env = sandboxEnv('local');
  const validated = run('claude', ['plugin', 'validate', releaseDir, '--strict'], { cwd: sandbox, env });
  check('claude plugin validate <release tree> --strict', validated.status === 0, validated.out);
  // On the release branch this tree is the whole repository, so nothing
  // outside it (such as the root README) can satisfy the plugin directory.
  check('the plugin directory would not refuse the release tree', !/the plugin directory refuses/.test(validated.out), validated.out);
  // claude.ai and Cowork do not install a plugin with files in its bin/ folder.
  // The tree is listed here as well, so the check does not rest on what the
  // installed validator prints (tests/plugin-smoke.test.ts).
  const inBin = filesUnder(releaseDir).filter((f) => f.split('/')[0].toLowerCase() === 'bin');
  check('no bin entries in the release tree', inBin.length === 0 && !/^\s*> bin:/m.test(validated.out), `${inBin.join(', ')}\n${validated.out}`);

  // 3. Isolated install from a local marketplace: the real entry, pointed at that tree.
  installFrom({ dir: market, source: './plugin', env, what: 'of the release tree' });
  const details = run('claude', ['plugin', 'details', 'pensmith@pensmith'], { cwd: sandbox, env });
  check('claude plugin details pensmith@pensmith', details.status === 0, details.out);
  check('installed version matches package.json', details.out.includes(`pensmith ${version}`), details.out);
  check('exactly 1 skill', /Skills \(1\)\s+pensmith/.test(details.out), details.out);
  check('exactly 1 agent (worker)', /Agents \(1\)\s+worker\b/.test(details.out), details.out);
  // `details` lists the events that have a hook, not the commands on each.
  const events = Object.keys(hooksOf(releaseDir));
  const listed = /Hooks \((\d+)\)[ \t]+(\w+(?:, \w+)*)/.exec(details.out);
  check(
    `hooks on ${events.join(', ')} and on no other event`,
    listed !== null && Number(listed[1]) === events.length && listed[2].split(', ').sort().join() === [...events].sort().join(),
    details.out,
  );
  check('no MCP servers', /MCP servers \(0\)/.test(details.out), details.out);

  const installed = installPathOf(env.CLAUDE_CONFIG_DIR);
  checkSkillCommand("the installed skill's command prints the version", installed);
  checkVersion('installed scripts/pensmith --version', installedShim(installed));
  checkShimWithCdpath('installed scripts/pensmith --version by a relative path with CDPATH set', installed);
  checkGuard('the installed guard denies a write under .paper/', installed);
  checkReferenceFiles('the installed skill has its five reference files', installed);
  checkReferenceRead('the installed guard approves a Read of a reference file', installed);

  // 5. The same tree through a git source. Claude Code clones a git source
  // with the user's git config, as it does the real github entry, so set the
  // Windows default core.autocrlf=true in a throwaway global config.
  const commitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'pensmith smoke',
    GIT_AUTHOR_EMAIL: 'smoke@example.invalid',
    GIT_COMMITTER_NAME: 'pensmith smoke',
    GIT_COMMITTER_EMAIL: 'smoke@example.invalid',
  };
  const commit = git([`--git-dir=${objects}`, 'commit-tree', tree, '-m', 'release smoke'], { env: commitEnv });
  git([`--git-dir=${objects}`, 'update-ref', 'refs/heads/release', commit]);
  const gitEnv = sandboxEnv('git');
  gitEnv.GIT_CONFIG_GLOBAL = path.join(gitEnv.HOME, '.gitconfig');
  writeFileSync(gitEnv.GIT_CONFIG_GLOBAL, '[core]\n\tautocrlf = true\n');
  installFrom({
    dir: path.join(sandbox, 'git-marketplace'),
    source: { source: 'url', url: pathToFileURL(objects).href, ref: 'release' },
    env: gitEnv,
    what: 'with a git source (core.autocrlf=true)',
  });
  const cloned = installPathOf(gitEnv.CLAUDE_CONFIG_DIR);
  const changed = filesUnder(releaseDir).filter((f) => {
    try {
      return !readFileSync(path.join(cloned, f)).equals(readFileSync(path.join(releaseDir, f)));
    } catch {
      return true;
    }
  });
  check('the git-installed plugin has every file byte for byte', changed.length === 0, `changed or missing: ${changed.join(', ')}`);
  checkSkillCommand("the git-installed skill's command prints the version", cloned);
  checkVersion('git-installed scripts/pensmith --version', installedShim(cloned));
  checkGuard('the git-installed guard denies a write under .paper/', cloned);
  checkReferenceRead('the git-installed guard approves a Read of a reference file', cloned);
} finally {
  rmSync(sandbox, { recursive: true, force: true });
}

// 4. The checkout's shim through a symlink (POSIX; Windows uses pensmith.cmd above)
if (!isWindows) {
  const linkDir = mkdtempSync(path.join(tmpdir(), 'pensmith-link-'));
  const link = path.join(linkDir, 'pensmith');
  symlinkSync(path.join(repoRoot, 'plugin', 'scripts', 'pensmith'), link);
  checkVersion('plugin/scripts/pensmith --version through a symlink', link, { cwd: linkDir });
  rmSync(linkDir, { recursive: true, force: true });
}

// 6. `npm link` from the checkout into a throwaway prefix, then run the linked bin.
{
  const prefix = mkdtempSync(path.join(tmpdir(), 'pensmith-npm-prefix-'));
  const npmEnv = { ...process.env, npm_config_prefix: prefix };
  const link = run('npm', ['link', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repoRoot, env: npmEnv, shell: isWindows });
  check('npm link into a temporary prefix', link.status === 0, link.out);
  const bin = isWindows ? path.join(prefix, 'pensmith.cmd') : path.join(prefix, 'bin', 'pensmith');
  checkVersion('pensmith --version through the npm link', bin);
  rmSync(prefix, { recursive: true, force: true });
}

console.log('plugin smoke passed');
