#!/usr/bin/env node
// scripts/release.mjs — check a release tag and publish the release branch.
//
//   node scripts/release.mjs check <tag> [--remote origin]
//       exit 1 unless <tag> is v<version>, package.json and
//       plugin/.claude-plugin/plugin.json both carry that version, and the
//       commit <tag> points at is part of <remote>'s main branch
//   node scripts/release.mjs publish <tag> [--remote origin] [--branch release]
//       commit the built plugin/ payload as the whole tree of <branch>, on top
//       of the previous release commit, and push it (never forced). Refuses
//       what `check` refuses, and a version that is not newer than the one
//       <branch> already holds.
//
// The marketplace entry installs the plugin from the release branch, so that
// branch holds the built payload and nothing else, one commit per release.
// .github/workflows/release.yml runs this from the tagged checkout after
// `npm run check` (which builds the bundle), the export tests and the plugin
// smoke.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { assertBuilt, git, payloadTree } from './release-tree.mjs';

// The branch a release is cut from. Pull requests are reviewed into it and
// CI runs on it; a tag can be pushed on any commit at all.
const MAIN = 'main';

function fail(message) {
  console.error(`release: ${message}`);
  process.exit(1);
}

/** Problems that make `tag` the wrong tag for the versions in `root`; empty when it is right. */
function tagProblems(tag, root) {
  const read = (rel) => JSON.parse(readFileSync(path.join(root, rel), 'utf8')).version;
  const pkg = read('package.json');
  const plugin = read(path.join('plugin', '.claude-plugin', 'plugin.json'));
  const problems = [];
  if (plugin !== pkg) problems.push(`plugin/.claude-plugin/plugin.json has version ${plugin} but package.json has ${pkg}`);
  if (tag !== `v${pkg}`) problems.push(`tag ${tag} does not match package.json version ${pkg} (expected v${pkg})`);
  return problems;
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-.]+)?$/;

/** Negative, zero or positive as `a` has lower, equal or higher semver precedence than `b`. */
function compareVersions(a, b) {
  const [ma, mb] = [a, b].map((v) => {
    const m = SEMVER.exec(v);
    if (!m) throw new Error(`${v} is not a semver version`);
    return m;
  });
  for (let i = 1; i <= 3; i += 1) {
    const d = Number(ma[i]) - Number(mb[i]);
    if (d !== 0) return d;
  }
  // A release outranks its own pre-releases.
  if (!ma[4] || !mb[4]) return (ma[4] ? -1 : 0) - (mb[4] ? -1 : 0);
  const [pa, pb] = [ma[4].split('.'), mb[4].split('.')];
  for (let i = 0; i < Math.min(pa.length, pb.length); i += 1) {
    if (pa[i] === pb[i]) continue;
    const [na, nb] = [/^\d+$/.test(pa[i]), /^\d+$/.test(pb[i])];
    // Numeric identifiers compare as numbers and rank below alphanumeric ones.
    if (na && nb) return Number(pa[i]) - Number(pb[i]);
    if (na !== nb) return na ? -1 : 1;
    return pa[i] < pb[i] ? -1 : 1;
  }
  return pa.length - pb.length;
}

function parseArgs(argv) {
  const [command, tag, ...rest] = argv;
  const opts = { remote: 'origin', branch: 'release' };
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]?.replace(/^--/, '');
    if (!(key in opts) || rest[i + 1] === undefined) fail(`unknown or incomplete option ${rest[i]}`);
    opts[key] = rest[i + 1];
  }
  if (!['check', 'publish'].includes(command) || !tag) {
    fail('usage: release.mjs check <tag> [--remote <name>] | publish <tag> [--remote <name>] [--branch <name>]');
  }
  return { command, tag, ...opts };
}

/** The commit `tag` points at in the checkout at `root`; exits when there is no such tag. */
function taggedCommit(root, tag) {
  try {
    return git(['rev-parse', '--verify', '--quiet', `refs/tags/${tag}^{commit}`], { cwd: root });
  } catch {
    return fail(`there is no tag ${tag} in this checkout`);
  }
}

/**
 * Exit unless the commit `tag` points at is part of `remote`'s main branch.
 * Every install follows the release branch, so a tag pushed on a side branch,
 * with changes main never took, must not reach it.
 */
function assertOnMain({ root, tag, remote }) {
  const tagged = taggedCommit(root, tag);
  // Ask the remote for its main as it is now; a local main or an old
  // remote-tracking ref says nothing about what the remote holds. Fetched
  // without a depth, so that in CI's one-commit checkout of the tag the
  // history from main's tip down to that commit is present to be walked.
  let tip;
  try {
    git(['fetch', '--quiet', '--no-tags', remote, `refs/heads/${MAIN}`], { cwd: root });
    tip = git(['rev-parse', '--verify', '--quiet', 'FETCH_HEAD^{commit}'], { cwd: root });
  } catch (err) {
    fail(`cannot read ${remote}/${MAIN}, so nothing shows that tag ${tag} is on it:\n${err.message}`);
  }
  // Exit 0: the tagged commit is main's tip or one of its ancestors. Exit 1: it is not.
  const res = spawnSync('git', ['merge-base', '--is-ancestor', tagged, tip], { cwd: root, encoding: 'utf8' });
  if (res.status === 0) return;
  if (res.status !== 1) {
    fail(`cannot tell whether tag ${tag} is on ${remote}/${MAIN}:\n${(res.error?.message ?? res.stderr ?? '').trim()}`);
  }
  fail(
    `tag ${tag} points at ${tagged}, which is not on ${remote}/${MAIN}. `
    + `A release is cut from a commit ${MAIN} holds: merge it into ${MAIN}, then tag the commit on ${MAIN}.`,
  );
}

function publish({ root, tag, version, remote, branch }) {
  const pluginDir = path.join(root, 'plugin');
  // Name the missing build before any of the checks below.
  assertBuilt(pluginDir);
  // The payload is built from the working tree, so it must be the tagged
  // source, unmodified, for the release to be what the tag says.
  const head = git(['rev-parse', 'HEAD'], { cwd: root });
  if (taggedCommit(root, tag) !== head) fail(`HEAD is not the commit tag ${tag} points at; check out ${tag} first`);
  const dirty = git(['status', '--porcelain', '--untracked-files=all'], { cwd: root });
  if (dirty) fail(`the checkout has uncommitted changes, so the bundle would not match ${tag}:\n${dirty}`);
  assertOnMain({ root, tag, remote });

  const gitDir = git(['rev-parse', '--absolute-git-dir'], { cwd: root });
  const tree = payloadTree(gitDir, pluginDir);

  // The previous release, if there is one, is the parent. In CI's shallow
  // checkout fetch only its tip; a full clone fetches normally.
  let parent = null;
  if (git(['ls-remote', '--heads', remote, `refs/heads/${branch}`], { cwd: root })) {
    const shallow = git(['rev-parse', '--is-shallow-repository'], { cwd: root }) === 'true';
    git(['fetch', '--quiet', ...(shallow ? ['--depth=1'] : []), remote, `refs/heads/${branch}`], { cwd: root });
    parent = git(['rev-parse', 'FETCH_HEAD'], { cwd: root });
    if (git(['rev-parse', `${parent}^{tree}`], { cwd: root }) === tree) {
      console.log(`${remote}/${branch} already holds the ${tag} payload (${parent}); nothing to publish`);
      return;
    }
    // Every install follows this branch, so an older tag pushed late, or a
    // re-created tag, would move users to an older or different build.
    let released;
    try {
      released = JSON.parse(git(['show', `${parent}:.claude-plugin/plugin.json`], { cwd: root })).version;
    } catch (err) {
      fail(`cannot read the version of the last release on ${remote}/${branch} (${parent}):\n${err.message}`);
    }
    const order = compareVersions(version, released);
    if (order === 0) {
      fail(`${remote}/${branch} already holds ${released} with a different payload; a released version is never replaced. Bump the version and tag again.`);
    }
    if (order < 0) {
      fail(`${tag} is older than ${released}, which ${remote}/${branch} already holds; publishing it would move every install back.`);
    }
  }

  const commit = git(
    ['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `release ${tag}`, '-m', `Built from ${head}.`],
    { cwd: root },
  );
  // A plain push: it is refused unless it fast-forwards the release branch.
  git(['push', '--quiet', remote, `${commit}:refs/heads/${branch}`], { cwd: root });
  console.log(`published ${tag} to ${remote}/${branch} as ${commit}`);
}

const args = parseArgs(process.argv.slice(2));
const root = git(['rev-parse', '--show-toplevel']);
const problems = tagProblems(args.tag, root);
if (problems.length > 0) fail(problems.join('\n'));
if (args.command === 'check') {
  assertOnMain({ root, ...args });
  console.log(`${args.tag} matches package.json and plugin/.claude-plugin/plugin.json, and its commit is on ${args.remote}/${MAIN}`);
} else {
  try {
    publish({ root, version: args.tag.slice(1), ...args });
  } catch (err) {
    fail(err.message);
  }
}
