// tests/paper-layout.test.ts — STATE.json and config.toml live in .paper/.
//
// Up to v0.2 pensmith wrote STATE.json and config.toml into the project root,
// which is the user's own folder (often a thesis repo with its own
// config.toml), while the PRD, the workflow bodies and the hook said
// .paper/. Now both live in .paper/, and a project laid out the old way is
// moved on first use without touching files pensmith did not write.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initState, loadState, StateNotFoundError, updateState } from '../bin/lib/state.js';
import { readGoalFromConfig } from '../bin/cli/goal.js';
import { resolveCostCap } from '../bin/lib/budget.js';
import { resolveCitationStyle } from '../bin/lib/citation-style.js';
import { resolveNextAction } from '../bin/lib/router.js';
import { migrateLegacyLayout } from '../bin/lib/migrations/layout.js';
import { tryAcquire } from '../bin/lib/lock.js';
import { paperStateFile } from '../bin/lib/paths.js';
import { runCli, type CliRun } from './lib/export-fixture.js';
import { olderLayoutStoppingAfterResearch } from './lib/paper-stages.js';

function tmpRoot(): string {
  return mkdtempSync(join(tmpdir(), 'pensmith-layout-'));
}

const LEGACY_STATE = {
  $schemaVersion: 2,
  paperId: '11111111-2222-4333-8444-555555555555',
  createdAt: '2026-01-02T03:04:05.000Z',
  sections: [{ n: 1, slug: 'intro' }],
};

test('initState writes .paper/STATE.json and nothing in the project root', async () => {
  const root = tmpRoot();
  await initState(root);
  assert.ok(existsSync(join(root, '.paper', 'STATE.json')));
  assert.ok(!existsSync(join(root, 'STATE.json')), 'the project root is the user\'s folder');
  const state = await loadState(root);
  assert.equal(typeof state.paperId, 'string');
});

test('a project laid out the old way is moved into .paper/ on first use', async () => {
  const root = tmpRoot();
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, '.paper', '.gitignore'), '# mine\nINTAKE.raw.local\n*.local\n');
  writeFileSync(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE, null, 2) + '\n');
  // pensmith wrote this config.toml; the comment is the user's own edit.
  const config = '# my paper\n[project]\ngoal = "learning"   # keep\n\n[budget]\ncost_cap_usd = 9\n';
  writeFileSync(join(root, 'config.toml'), config);

  // What the dispatcher runs before any verb.
  assert.equal(await migrateLegacyLayout(root), true);
  const state = await loadState(root);
  assert.equal(state.paperId, LEGACY_STATE.paperId);
  assert.deepEqual(state.sections, LEGACY_STATE.sections);
  assert.ok(!existsSync(join(root, 'STATE.json')), 'the root STATE.json is moved, not copied');
  assert.ok(existsSync(join(root, '.paper', 'STATE.json')));

  // A config.toml with only pensmith's tables moves as it is, comments and all.
  assert.equal(readFileSync(join(root, '.paper', 'config.toml'), 'utf8'), config);
  assert.ok(!existsSync(join(root, 'config.toml')));
  assert.equal(readGoalFromConfig(root), 'learning');
  assert.equal(resolveCostCap(root).capUsd, 9);

  // The added PDF texts are kept out of git from now on; the user's lines stay.
  const gi = readFileSync(join(root, '.paper', '.gitignore'), 'utf8');
  assert.match(gi, /^# mine\nINTAKE\.raw\.local\n\*\.local\n/);
  assert.match(gi, /^sources\/$/m);
});

test('a shared root config.toml is left as it is; pensmith copies only its own tables', async () => {
  const root = tmpRoot();
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  // A Hugo site config that intake once added a [project] table to.
  const hugo = 'baseURL = "https://example.org/"\ntitle = "My site" # hugo\n\n[project]\ncitation_style = "mla"\n';
  writeFileSync(join(root, 'config.toml'), hugo);

  await migrateLegacyLayout(root);
  assert.equal(readFileSync(join(root, 'config.toml'), 'utf8'), hugo, 'never rewrite a file pensmith did not create');
  assert.match(readFileSync(join(root, '.paper', 'config.toml'), 'utf8'), /\[project\][\s\S]*citation_style = "mla"/);
  assert.doesNotMatch(readFileSync(join(root, '.paper', 'config.toml'), 'utf8'), /baseURL/);
  assert.equal(resolveCitationStyle(root).style, 'mla');
});

test('a root STATE.json that is not pensmith\'s is not touched, and the paper has no state', async () => {
  const root = tmpRoot();
  mkdirSync(join(root, '.paper'));
  const theirs = '{"build": 3}\n';
  writeFileSync(join(root, 'STATE.json'), theirs);
  await assert.rejects(loadState(root), StateNotFoundError);
  assert.equal(readFileSync(join(root, 'STATE.json'), 'utf8'), theirs);
  assert.equal((await resolveNextAction(root)).verb, 'new');
});

test('settings are read from .paper/config.toml only, not from a config.toml in the project root', async () => {
  const root = tmpRoot();
  await initState(root);
  writeFileSync(join(root, 'config.toml'), '[project]\ngoal = "learning"\ncitation_style = "ieee"\n[budget]\ncost_cap_usd = 1\n');
  assert.equal(readGoalFromConfig(root), 'draft');
  assert.equal(resolveCostCap(root).source, 'default');
  assert.notEqual(resolveCitationStyle(root).style, 'ieee');

  writeFileSync(join(root, '.paper', 'config.toml'), '[project]\ngoal = "both"\n');
  assert.equal(readGoalFromConfig(root), 'both');
});

test('updateState migrates too, so no writer recreates STATE.json in the project root', async () => {
  const root = tmpRoot();
  writeFileSync(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  await updateState(root, (s) => ({ ...s, sections: [] }));
  assert.ok(!existsSync(join(root, 'STATE.json')));
  assert.deepEqual((await loadState(root)).sections, []);
});

test('the CLI moves an old layout before it reads any setting, even for a verb that loads no state', async () => {
  const { spawnSync } = await import('node:child_process');
  const { isolatedCliEnv } = await import('./lib/cli-env.js');
  const root = tmpRoot();
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  writeFileSync(join(root, 'config.toml'), '[budget]\ncost_cap_usd = 0.01\n');
  // compile reads no STATE.json, so only the dispatcher can have moved it.
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, '..', 'bin', 'pensmith.ts'), 'compile'], {
    cwd: root,
    env: isolatedCliEnv({ PENSMITH_NO_LLM: '1' }),
    encoding: 'utf8',
  });
  assert.ok(!existsSync(join(root, 'STATE.json')), r.stderr);
  assert.ok(!existsSync(join(root, 'config.toml')), r.stderr);
  assert.equal(readFileSync(join(root, '.paper', 'config.toml'), 'utf8'), '[budget]\ncost_cap_usd = 0.01\n');
  assert.match(r.stderr, /moved STATE\.json into \.paper\//);
});

test('reading an old layout moves nothing: loadState, the router and the --estimate preview only look', async () => {
  const { spawnSync } = await import('node:child_process');
  const { isolatedCliEnv } = await import('./lib/cli-env.js');
  const root = tmpRoot();
  const legacy = JSON.stringify(LEGACY_STATE);
  writeFileSync(join(root, 'STATE.json'), legacy);
  writeFileSync(join(root, 'config.toml'), '[budget]\ncost_cap_usd = 4\n');

  assert.equal((await loadState(root)).paperId, LEGACY_STATE.paperId);
  assert.equal((await resolveNextAction(root)).verb, 'research');
  const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), join(import.meta.dirname, '..', 'bin', 'pensmith.ts'), '--estimate'], {
    cwd: root,
    env: isolatedCliEnv({ PENSMITH_NO_LLM: '1' }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(readFileSync(join(root, 'STATE.json'), 'utf8'), legacy);
  assert.ok(existsSync(join(root, 'config.toml')));
  assert.ok(!existsSync(join(root, '.paper', 'STATE.json')));
});

test('a root STATE.json that an interrupted move left behind is removed; another paper\'s is not', async () => {
  const root = tmpRoot();
  mkdirSync(join(root, '.paper'));
  // The move wrote .paper/STATE.json and stopped before removing the old file.
  writeFileSync(join(root, '.paper', 'STATE.json'), JSON.stringify(LEGACY_STATE, null, 2) + '\n');
  writeFileSync(join(root, 'STATE.json'), JSON.stringify({ ...LEGACY_STATE, sections: [] }));
  await migrateLegacyLayout(root);
  assert.ok(!existsSync(join(root, 'STATE.json')));

  const other = { ...LEGACY_STATE, paperId: '99999999-2222-4333-8444-555555555555' };
  writeFileSync(join(root, 'STATE.json'), JSON.stringify(other));
  await migrateLegacyLayout(root);
  assert.ok(existsSync(join(root, 'STATE.json')), 'not the same paper: left for the user');
});

test('the layout migration reads the root STATE.json only under the state lock, whoever\'s it is', async () => {
  // Another pensmith process holds the state lock: the migration waits for it
  // before it looks at the root STATE.json, even one that is not pensmith's or
  // is another paper's, and then leaves that file as it is.
  async function waitsForLock(root: string): Promise<void> {
    const release = await tryAcquire(paperStateFile(root));
    let settled = false;
    const run = migrateLegacyLayout(root).finally(() => {
      settled = true;
    });
    try {
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(settled, false, 'the root STATE.json is checked under the lock, not before it');
    } finally {
      await release();
    }
    assert.equal(await run, false);
  }

  const hugo = tmpRoot();
  const theirs = '{"build": {"publish": "public"}, "version": 3}\n';
  writeFileSync(join(hugo, 'STATE.json'), theirs);
  await waitsForLock(hugo);
  assert.equal(readFileSync(join(hugo, 'STATE.json'), 'utf8'), theirs);
  assert.ok(!existsSync(join(hugo, '.paper', 'STATE.json')));

  const twoPapers = tmpRoot();
  mkdirSync(join(twoPapers, '.paper'));
  const ours = JSON.stringify(LEGACY_STATE);
  const other = JSON.stringify({ ...LEGACY_STATE, paperId: '99999999-2222-4333-8444-555555555555' });
  writeFileSync(join(twoPapers, '.paper', 'STATE.json'), ours);
  writeFileSync(join(twoPapers, 'STATE.json'), other);
  await waitsForLock(twoPapers);
  assert.equal(readFileSync(join(twoPapers, 'STATE.json'), 'utf8'), other);
  assert.equal(readFileSync(join(twoPapers, '.paper', 'STATE.json'), 'utf8'), ours);
});

// A root config.toml or STATE.json that is a link is the user's own file in
// the user's own folder, and it can point at any file they have. The move that
// brings an old layout into .paper/ never reads through it, and never prints
// what it could not read: stderr is the Claude transcript in Tier 1.

/** Replace `file` with a link to a new file holding `text`, which sits in a folder of its own. */
function linkToFileHolding(file: string, text: string): string {
  const target = join(tmpRoot(), 'target');
  writeFileSync(target, text);
  rmSync(file, { force: true });
  symlinkSync(target, file);
  return target;
}

/** `status` in an old-layout paper whose root config.toml links to a file holding `text`. */
function statusWithLinkedConfig(text: string): { root: string; r: CliRun } {
  const root = olderLayoutStoppingAfterResearch();
  linkToFileHolding(join(root, 'config.toml'), text);
  return { root, r: runCli(['status'], root) };
}

function assertConfigLinkLeftAlone(root: string, r: CliRun, markers: string[]): void {
  const out = r.stdout + r.stderr;
  assert.equal(r.status, 0, out);
  for (const m of markers) assert.ok(!out.includes(m), `${m} was printed:\n${out}`);
  assert.match(r.stderr, /config\.toml in the project root is a link/, out);
  assert.match(r.stderr, /left as it is/, out);
  assert.ok(lstatSync(join(root, 'config.toml')).isSymbolicLink(), 'the link is kept');
  assert.ok(!existsSync(join(root, '.paper', 'config.toml')), 'nothing was copied out of the link');
  assert.ok(existsSync(join(root, '.paper', 'STATE.json')), 'the state still moves');
}

test('a root config.toml linked to a file that is not TOML prints none of that file and is left as it is', () => {
  const { root, r } = statusWithLinkedConfig('machine example.com login alice password SECRET-MARKER-NETRC\n');
  assertConfigLinkLeftAlone(root, r, ['SECRET-MARKER-NETRC']);
});

test('a root config.toml linked to TOML that is not pensmith\'s is left as it is, with the same note', () => {
  const { root, r } = statusWithLinkedConfig('[default]\naws_secret_access_key = "SECRET-MARKER-AWS"\n');
  assertConfigLinkLeftAlone(root, r, ['SECRET-MARKER-AWS']);
});

test('a root config.toml linked to pensmith\'s own tables is not copied and not unlinked', () => {
  const { root, r } = statusWithLinkedConfig('[project]\ngoal = "learning"  # PRIVATE-MARKER-PENSMITH\n');
  assertConfigLinkLeftAlone(root, r, ['PRIVATE-MARKER-PENSMITH']);
});

test('a root config.toml that is not TOML gives its line and column and none of the file\'s text', () => {
  const root = olderLayoutStoppingAfterResearch();
  // Line 1 is valid, so the parser's own message quotes it as context for line 2.
  writeFileSync(join(root, 'config.toml'), 'note = "SECRET-MARKER-CF"\n[[[broken\n');
  const r = runCli(['status'], root);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stderr, /config\.toml in the project root could not be read \(line 2, column \d+: /, r.stderr);
  assert.ok(!(r.stdout + r.stderr).includes('SECRET-MARKER-CF'), `the file's text was printed:\n${r.stderr}`);
  assert.doesNotMatch(r.stderr, /^\s*\d+:\s/m, 'no code frame');
  assert.ok(existsSync(join(root, 'config.toml')), 'the file is left where it is');
  assert.ok(!existsSync(join(root, '.paper', 'config.toml')));
});

test('a root config.toml linked to a file the move would have used is not read by the preview that names the next step', () => {
  // The dry run and the SessionStart hook ask for the settings the move will
  // bring, without moving anything; they read nothing through the link either.
  const root = olderLayoutStoppingAfterResearch();
  linkToFileHolding(join(root, 'config.toml'), '[project]\ngoal = "both"\n');
  assert.equal(readGoalFromConfig(root), 'draft', 'nothing is configured by a file the move leaves alone');
});

test('a root STATE.json that is a link is not the paper\'s state: nothing is copied from it and the link is kept', () => {
  const root = olderLayoutStoppingAfterResearch();
  const target = linkToFileHolding(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  const r = runCli(['status'], root);
  assert.ok(!(r.stdout + r.stderr).includes('moved STATE.json'), r.stdout + r.stderr);
  assert.ok(!existsSync(join(root, '.paper', 'STATE.json')), 'the linked state was copied into .paper/');
  assert.ok(lstatSync(join(root, 'STATE.json')).isSymbolicLink(), 'the link is kept');
  assert.equal(readFileSync(target, 'utf8'), JSON.stringify(LEGACY_STATE), 'what it points at is untouched');
  assert.ok(existsSync(join(root, 'config.toml')), 'the move is keyed on the state, so the config.toml stays too');
  assert.ok(!existsSync(join(root, '.paper', 'config.toml')));
});

test('a linked root STATE.json beside a paper\'s own is not removed as a leftover of an interrupted move', async () => {
  const root = tmpRoot();
  mkdirSync(join(root, '.paper'));
  writeFileSync(join(root, '.paper', 'STATE.json'), JSON.stringify(LEGACY_STATE, null, 2) + '\n');
  linkToFileHolding(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  assert.equal(await migrateLegacyLayout(root), false);
  assert.ok(lstatSync(join(root, 'STATE.json')).isSymbolicLink(), 'the user\'s link is theirs to remove');
});

// A paper whose root STATE.json is a link has no state to move, and nothing in
// .paper/ to read one from: without a word, "no active paper" would be all the
// user sees of a folder that holds research.

/** The lines of `r`'s output that name the root STATE.json as left alone. */
const stateLinkNotes = (r: CliRun): string[] =>
  (r.stdout + r.stderr).split('\n').filter((l) => /STATE\.json in the project root is a link/.test(l));

test('a root STATE.json that is a link, beside a .paper/ with no state of its own, is named in one note and left as it is', () => {
  const root = olderLayoutStoppingAfterResearch();
  linkToFileHolding(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  const r = runCli(['status'], root);
  assert.equal(r.status, 2, r.stdout + r.stderr);
  const notes = stateLinkNotes(r);
  assert.equal(notes.length, 1, `one note names the link:\n${r.stdout}${r.stderr}`);
  assert.match(notes[0]!, /left as it is/);
  assert.match(notes[0]!, /\.paper\/STATE\.json/, 'it says where the state is kept');
  assert.ok(lstatSync(join(root, 'STATE.json')).isSymbolicLink(), 'the link is kept');
  assert.ok(!existsSync(join(root, '.paper', 'STATE.json')));
});

test('the note about a linked root STATE.json is not said for a folder that holds no .paper/, nor for a paper that has its own state', () => {
  // Someone's own STATE.json link (a Hugo site's, say) is none of pensmith's business.
  const site = tmpRoot();
  linkToFileHolding(join(site, 'STATE.json'), 'whatever');
  const r = runCli(['status'], site);
  assert.deepEqual(stateLinkNotes(r), [], r.stdout + r.stderr);

  const root = olderLayoutStoppingAfterResearch();
  writeFileSync(join(root, '.paper', 'STATE.json'), JSON.stringify(LEGACY_STATE, null, 2) + '\n');
  linkToFileHolding(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  assert.deepEqual(stateLinkNotes(runCli(['status'], root)), []);
});

test('the note about a linked root STATE.json is said once however many times the layout is looked at in a run', async () => {
  const root = olderLayoutStoppingAfterResearch();
  linkToFileHolding(join(root, 'STATE.json'), JSON.stringify(LEGACY_STATE));
  const said: string[] = [];
  const write = process.stderr.write;
  process.stderr.write = ((chunk: string | Uint8Array): boolean => {
    said.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    assert.equal(await migrateLegacyLayout(root), false);
    assert.equal(await migrateLegacyLayout(root), false);
  } finally {
    process.stderr.write = write;
  }
  assert.equal(said.filter((l) => /STATE\.json in the project root is a link/.test(l)).length, 1, said.join(''));
});
