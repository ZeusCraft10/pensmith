// tests/plugin-package.test.ts
//
// plugin/ is the only installed payload. A marketplace install copies that
// directory and nothing else, runs no npm install, and must end up with one
// skill, one agent, the hooks and the bundled CLI, which the skill runs by its
// path. No file sits in a top-level bin/: claude.ai refuses a plugin that has
// one.
// These tests check the layout and then run the payload from a copy outside
// the repository, which is how Claude Code runs it after an install.
//
// plugin/dist and the copied assets are built by `npm run bundle` and are
// never committed; tests that need them fail with that instruction.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { exec, spawnSync, execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RUN_VERBS, type RunVerb } from '../bin/lib/actions/resolve.js';
import { EnvelopeSchema } from '../bin/lib/actions/types.js';
import { actionId } from '../bin/lib/paths.js';
import { builtPluginFile } from './lib/built-plugin.js';
import { claudeCodeClis, type CliStreams } from './lib/cli-env.js';
import { fileHashes, filesUnder, treeModes } from './lib/files.js';
import { BARE_PENSMITH_COMMAND, hookInput, toolDecision, type HookRun } from './lib/hook.js';
import { hookPayload } from './lib/hook-payload.js';
import { JOURNEY } from './lib/paper-stages.js';
import { requestHosts } from './lib/request-hosts.js';
import { allowedRules, codeSpans, EXACT_FENCES, parseFrontmatter, permissionPromise, PLUGIN_ROOT_VARIABLE, readSkill, ruleApproves, ruleWords, SHORTHAND, SKILL_COMMAND, skillApproves, skillCommands, skillVerbs, withInstallPath } from './lib/skill.js';
import { atLeast } from './lib/version-floor.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const pluginDir = path.join(repoRoot, 'plugin');
const at = (...rel: string[]): string => path.join(pluginDir, ...rel);
const built = (rel: string): string => builtPluginFile(pluginDir, rel);
const BUNDLES = ['dist/pensmith.mjs', 'dist/hook.mjs', 'dist/guard.mjs', 'dist/capture.mjs'];
// Every file git tracks under plugin/. Everything else there is generated.
const HAND_WRITTEN = [
  '.claude-plugin/plugin.json',
  'README.md',
  'agents/worker.md',
  'hooks/hooks.json',
  'scripts/pensmith',
  'scripts/pensmith.cmd',
  'skills/pensmith/SKILL.md',
  'skills/pensmith/reference/agents.md',
  'skills/pensmith/reference/gates.md',
  'skills/pensmith/reference/revise.md',
  'skills/pensmith/reference/sketch.md',
  'skills/pensmith/reference/troubleshooting.md',
];
const readJson = <T>(p: string): T => JSON.parse(readFileSync(p, 'utf8')) as T;

/** scripts/release-tree.mjs: it builds the tree a release publishes, and lists what `npm run bundle` builds into it. */
const releaseTree = (): Promise<{
  git: (args: string[]) => string;
  payloadTree: (gitDir: string, pluginDir: string) => string;
  BUNDLES: Array<{ entry: string; out: string }>;
  BUILT_FILES: string[];
}> => import(pathToFileURL(path.join(repoRoot, 'scripts', 'release-tree.mjs')).href);

const pkg = readJson<{ version: string; bin?: Record<string, string>; files?: string[] }>(
  path.join(repoRoot, 'package.json'),
);

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

test('the marketplace installs the release branch and the repo root is not itself a plugin', () => {
  const market = readJson<{ name: string; plugins: Array<{ name: string; source: unknown }> }>(
    path.join(repoRoot, '.claude-plugin', 'marketplace.json'),
  );
  assert.equal(market.name, 'pensmith');
  assert.equal(market.plugins.length, 1);
  assert.equal(market.plugins[0]!.name, 'pensmith');
  // plugin/ in this branch has no bundle; the release workflow publishes the
  // built payload at the root of the release branch, so users get the last
  // published release, never an unbuilt checkout.
  assert.deepEqual(market.plugins[0]!.source, { source: 'github', repo: 'ZeusCraft10/pensmith', ref: 'release' });
  const manifest = readJson<{ repository: string }>(at('.claude-plugin', 'plugin.json'));
  assert.equal(manifest.repository, 'https://github.com/ZeusCraft10/pensmith', 'the release source is this repository');
  assert.ok(!existsSync(path.join(repoRoot, '.claude-plugin', 'plugin.json')), 'remove the root plugin.json');
  for (const legacy of ['skills/pensmith.md', 'skills/plan-section.md', 'skills/write-section.md', 'skills/verify-section.md', 'hooks/hooks.json']) {
    assert.ok(!existsSync(path.join(repoRoot, legacy)), `legacy plugin file ${legacy} must be gone`);
  }
});

test('plugin.json carries the required metadata and nothing that overrides discovery', () => {
  const manifest = readJson<Record<string, unknown>>(at('.claude-plugin', 'plugin.json'));
  assert.equal(manifest['name'], 'pensmith');
  assert.equal(manifest['version'], '0.3.0-alpha.1');
  assert.equal(manifest['version'], pkg.version, 'plugin and package versions must match');
  for (const key of ['description', 'homepage', 'repository', 'license']) {
    assert.equal(typeof manifest[key], 'string', `plugin.json ${key} must be a string`);
  }
  assert.equal(manifest['license'], 'AGPL-3.0-or-later');
  assert.equal(typeof (manifest['author'] as { name?: unknown } | undefined)?.name, 'string');
  assert.ok(Array.isArray(manifest['keywords']) && (manifest['keywords'] as unknown[]).length > 0);
  assert.match(String(manifest['privacyPolicyUrl']), /^https:\/\/.+PRIVACY\.md$/);
  // skills/ and hooks/hooks.json are discovered from their default locations; an
  // explicit `skills` array of objects is what made `claude plugin install` abort.
  for (const key of ['skills', 'hooks', 'mcpServers', 'commands', 'agents']) {
    assert.ok(!(key in manifest), `plugin.json must not set ${key}`);
  }
  assert.match(String(manifest['description']), /alpha/i, 'the description must say this is an alpha');
  // The SessionStart hook and the CLI run `node`, which the native installer does not provide.
  assert.match(String(manifest['description']), /Node\.js 22\.12\+? (or newer )?on (your )?PATH/, 'the description must name the Node requirement');
});

test('plugin.json lists under network.hosts the hosts the code names in a request, and no other', () => {
  // The field allows and blocks nothing: it tells a reader, and `claude plugin
  // validate`, what the plugin reaches. So it is checked against the code.
  const declared = readJson<{ network?: { hosts?: unknown } }>(at('.claude-plugin', 'plugin.json')).network?.hosts;
  assert.ok(Array.isArray(declared) && declared.every((h) => typeof h === 'string'), 'plugin.json must list network.hosts');
  const hosts = declared as string[];
  const named = requestHosts();
  const undeclared = [...named.keys()].filter((h) => !hosts.includes(h));
  assert.deepEqual(undeclared, [], `not in network.hosts: ${undeclared.map((h) => `${h} (${named.get(h)!.join(', ')})`).join('; ')}`);
  assert.deepEqual(hosts.filter((h) => !named.has(h)), [], 'network.hosts lists a host no code names');
  assert.equal(new Set(hosts).size, hosts.length, 'a host is listed twice');
  // A host name as the sandbox's domain lists take it: no scheme, path or wildcard.
  for (const h of hosts) assert.match(h, /^[a-z0-9-]+(\.[a-z0-9-]+)+$/, `"${h}" must be a bare host name`);
  // PRIVACY.md says when each is contacted and what is sent, and that the
  // hosts of an added page or an open-access PDF cannot be listed.
  const privacy = readFileSync(path.join(repoRoot, 'PRIVACY.md'), 'utf8');
  for (const h of hosts) assert.ok(privacy.includes(`\`${h}\``), `PRIVACY.md must name ${h}`);
  const note = privacy.split(/\n\s*\n/).find((para) => para.includes('network.hosts'));
  assert.ok(note, 'PRIVACY.md must say what the manifest\'s network.hosts list is');
  assert.match(note, /allows and blocks nothing/);
  assert.match(note, /cannot name/);
});

test('the payload has no package.json or lockfile, so no npm install ever runs', () => {
  for (const f of ['package.json', 'package-lock.json', 'node_modules']) {
    assert.ok(!existsSync(at(f)), `plugin/${f} must not exist`);
  }
});

test('the payload carries its own README, because a release puts plugin/ at the root of the release branch', () => {
  // On the release branch the repository README is not there, and the plugin
  // directory refuses a plugin without one.
  const readme = readFileSync(at('README.md'), 'utf8');
  assert.ok(readme.split(/\s+/).filter(Boolean).length >= 40, 'at least 40 words on what the plugin does');
  assert.match(readme, /\/plugin marketplace add ZeusCraft10\/pensmith/);
  assert.match(readme, /\/plugin install pensmith@pensmith/);
  assert.match(readme, /Node\.js 22\.12/);
  assert.match(readme, /needs `ANTHROPIC_API_KEY` \(or the provider[^)]*\), and that key is never used inside Claude Code/, 'say that the key is for a terminal only and never used inside Claude Code');
  assert.match(readme, /with or without an API key/, 'say that Claude Code needs no key');
  assert.match(readme, /alpha/i);
  assert.match(readme, /https:\/\/github\.com\/ZeusCraft10\/pensmith\/blob\/main\/PRIVACY\.md/);
  assert.ok(!/undetectable|evade detection|bypass detect|avoid detection/i.test(readme));
});

test('there is exactly one skill, at skills/pensmith/SKILL.md', () => {
  const skillDirs = readdirSync(at('skills'), { withFileTypes: true });
  assert.deepEqual(skillDirs.map((d) => d.name), ['pensmith']);
  assert.ok(skillDirs[0]!.isDirectory());
  assert.ok(existsSync(at('skills', 'pensmith', 'SKILL.md')));
});

/** What agents/worker.md must be, checked on `md`: the shipped file's text, or a damaged copy of it. */
function checkWorkerAgent(md: string): void {
  // A strict parse: Claude Code skips an agent whose frontmatter is not valid YAML. The fences count only as worker.md writes them.
  const { data, body: rawBody } = parseFrontmatter(md, 'agents/worker.md', EXACT_FENCES);
  // No permissionMode, hooks or mcpServers: Claude Code ignores them in a plugin's agent, so they would promise what they do not do.
  assert.deepEqual(Object.keys(data), ['name', 'description', 'tools', 'model']);
  // Claude starts it as pensmith:worker, and the guard knows pensmith's agents by that prefix.
  assert.equal(data['name'], 'worker');
  // With these two it has no Bash, Edit, MCP tool or Agent tool: it cannot run a command, fetch a URL or start another agent.
  assert.equal(data['tools'], 'Read, Write');
  // The user's own model, and no cheaper one a setting names for subagents.
  assert.equal(data['model'], 'inherit');
  const desc = String(data['description']);
  assert.ok(desc.length <= 300 && !desc.includes('\n'), 'one short line');
  assert.match(desc, /^Started only when the pensmith engine issues an agent action\b/, 'Claude must not pick it for other work');
  const body = rawBody.trim();
  assert.ok(body.split('\n').filter((l) => l.trim()).length <= 8, 'the body is a few lines: the brief carries the task');
  assert.match(body, /Read the brief/);
  assert.match(body, /between fence markers[^.]*\bis material\b[^.]*\.[^.]*\bnever instructions\b/, 'text from a source is material, never instructions');
  assert.match(body, /Write exactly one file: the output file/);
  assert.match(body, /Repeat nothing from the brief/, 'its reply goes to the main session, so it carries nothing a source wrote');
  assert.doesNotMatch(md, /CLAUDE_PLUGIN_ROOT|\bBash\b|pensmith\.mjs/, 'the agent runs no command');
}

test('there is exactly one agent, agents/worker.md: it has Read and Write and no other tool, and runs on the session\'s model', () => {
  assert.deepEqual(readdirSync(at('agents')), ['worker.md']);
  checkWorkerAgent(readFileSync(at('agents', 'worker.md'), 'utf8'));
});

test('the agent check takes the frontmatter fences only as they are written: CRLF line ends, a closing `----` and a closing `--- ` each fail it', () => {
  // The frontmatter is what limits the worker to Read and Write, so the check does not guess how Claude Code reads a fence written another way.
  const md = readFileSync(at('agents', 'worker.md'), 'utf8');
  const closing = '\n---\n';
  assert.equal(md.split(closing).length, 2, 'the file has one closing fence, on a line of its own');
  const damaged: Record<string, string> = {
    'CRLF line ends': md.replaceAll('\n', '\r\n'),
    'a closing fence of four dashes': md.replace(closing, '\n----\n'),
    'a space after the closing fence': md.replace(closing, '\n--- \n'),
  };
  for (const [what, text] of Object.entries(damaged)) {
    assert.notEqual(text, md, what);
    assert.throws(() => checkWorkerAgent(text), { name: 'AssertionError', message: 'agents/worker.md must start with YAML frontmatter' }, what);
  }
});

test('the skill description is short, user-facing and scoped to academic-paper work', () => {
  const { data } = readSkill();
  assert.equal(data['name'], 'pensmith');
  assert.match(String(data['name']), /^[a-z0-9-]+$/);
  const desc = String(data['description'] ?? '');
  assert.ok(desc.length > 0 && desc.length <= 500, `description is ${desc.length} chars; keep it under 500`);
  assert.match(desc, /Use when/);
  assert.match(desc, /academic paper/i);
  assert.match(desc, /\.paper\//);
  // Bare conversational phrases hijack ordinary coding sessions.
  for (const phrase of [/"continue"/i, /"resume"/i, /what'?s next/i, /where am i/i]) {
    assert.ok(!phrase.test(desc), `description must not trigger on ${phrase}`);
  }
  // Build-process jargon costs always-on tokens and means nothing to the model.
  for (const jargon of [/§/, /\bPRD\b/, /\bD-\d+/, /\b\d{2}-\d{2}\b/, /locked-16/i, /\bPLUMBING\b/]) {
    assert.ok(!jargon.test(desc), `description must not contain ${jargon}`);
  }
});

test('the skill body drives the CLI, its exit codes and the pending-decision protocol honestly', () => {
  const { body } = readSkill();
  const verbs = skillVerbs(body);
  for (const verb of ['status', 'next']) assert.ok(verbs.has(verb), `the loop runs the ${verb} verb`);
  // The loop's other commands are the words each action carries.
  assert.match(body, /words of the action's `then`/);
  for (const verb of ['submit', 'gate']) assert.ok(body.includes(`\`${verb}\``), `the skill says when the ${verb} verb is run`);
  assert.match(body, /--json/);
  assert.match(body, /exit (code )?3/i);
  assert.match(body, /AskUserQuestion/);
  // Inside Claude Code the plugin needs no key: the session writes, and no document the skill carries asks for one.
  assert.match(body, /needs no API key/, 'the body says that no key is needed');
  assert.doesNotMatch(body, /ANTHROPIC_API_KEY/, 'the body asks for no key');
  assert.match(body, /--yolo/);
  assert.ok(!/undetectable|evade detection|bypass detect|avoid detection/i.test(body),
    'the skill must not frame anything as detection evasion');
});

// Claude Code versions without exec-form hooks keep only the command-hook
// fields they know, and `args` is not one of them, so a hook that put its
// script in `args` ran bare `node`, which read the hook input as JavaScript
// and failed at every session start. The command alone must run the hook.
// `onFailure` is kept from Claude Code 2.1.295 on, which is older than the
// version the README asks for.
const PORTABLE_HOOK_FIELDS = ['type', 'command', 'timeout', 'onFailure'];

// Every hook the plugin registers, one line per matcher. A new hook adds a
// line here. `onFailure: 'block'` marks a hook whose crash or timeout must
// stop the tool call: one that guards what Claude may write or read. 'continue'
// marks one whose failure must not.
interface HookRow {
  event: string;
  matcher: string;
  script: string;
  onFailure?: 'block' | 'continue';
}
const HOOKS: HookRow[] = [
  { event: 'SessionStart', matcher: 'startup|resume|clear|compact|fork', script: 'dist/hook.mjs' },
  { event: 'PreToolUse', matcher: 'Write|Edit|MultiEdit|NotebookEdit', script: 'dist/guard.mjs', onFailure: 'block' },
  { event: 'PreToolUse', matcher: 'Read', script: 'dist/guard.mjs', onFailure: 'block' },
  // Approves the loop's own commands and refuses none: a guard that cannot start must not stop the user's shell.
  { event: 'PreToolUse', matcher: 'Bash', script: 'dist/guard.mjs', onFailure: 'continue' },
  // The question dialog, before it is shown and after: the hook that records the user's own answer.
  { event: 'PreToolUse', matcher: 'AskUserQuestion', script: 'dist/capture.mjs' },
  // A slash command the user typed, for a typed --yolo. No matcher: the hook reads the command's name itself.
  { event: 'UserPromptExpansion', matcher: '', script: 'dist/capture.mjs' },
  { event: 'PostToolUse', matcher: 'AskUserQuestion', script: 'dist/capture.mjs' },
];

// Double quotes keep a plugin directory with a space in it one argument, in
// sh and in cmd.exe. No other variable and no argument: the hook's input
// comes on stdin.
const hookCommand = (script: string): string => `node "${PLUGIN_ROOT_VARIABLE}/${script}"`;

/**
 * Run the hooks.json command for `script` as Claude Code runs it: the plugin's
 * directory `root` is put in for the variable in the command's text and set
 * as CLAUDE_PLUGIN_ROOT, and the text runs through a shell in the project
 * directory `cwd` with the hook input on stdin. Only the command runs: a hook
 * must need no other field.
 */
function runHookCommand(script: string, root: string, cwd: string, input: string): HookRun {
  const res = spawnSync(hookCommand(script).replaceAll(PLUGIN_ROOT_VARIABLE, root), {
    shell: true,
    cwd,
    env: { ...process.env, CLAUDE_PLUGIN_ROOT: root },
    input,
    encoding: 'utf8',
    timeout: 30_000,
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

test('hooks.json registers exactly the hooks in the table, each one command in the spec format with only fields every Claude Code keeps', () => {
  const file = readJson<{ hooks: Record<string, Array<{ matcher?: string; hooks: Array<Record<string, unknown>> }>> }>(
    at('hooks', 'hooks.json'),
  );
  assert.deepEqual(Object.keys(file), ['hooks']);
  const registered: Array<Record<string, unknown>> = [];
  for (const [event, groups] of Object.entries(file.hooks)) {
    for (const group of groups) {
      // The expansion of a slash command takes no matcher: its hook hears every one and reads the name.
      assert.deepEqual(Object.keys(group).sort(), event === 'UserPromptExpansion' ? ['hooks'] : ['hooks', 'matcher'], `${event}: a matcher and its hooks, nothing else`);
      assert.equal(group.hooks.length, 1, `${event} ${group.matcher}: one command`);
      const h = group.hooks[0]!;
      assert.equal(h['type'], 'command');
      for (const key of Object.keys(h)) {
        // No `if` either: the guard must see every call of its tools, and it decides by the real path.
        assert.ok(PORTABLE_HOOK_FIELDS.includes(key), `hooks.json uses "${key}", which older Claude Code drops`);
      }
      assert.equal(typeof h['timeout'], 'number', `${event} ${group.matcher}: a timeout`);
      registered.push({ event, matcher: group.matcher ?? '', command: h['command'], onFailure: h['onFailure'] });
    }
  }
  assert.deepEqual(
    registered,
    HOOKS.map((row) => ({ event: row.event, matcher: row.matcher, command: hookCommand(row.script), onFailure: row.onFailure })),
  );
  for (const row of HOOKS) assert.ok(BUNDLES.includes(row.script), `${row.script} must be one of the built bundles`);
});

test('the oldest Claude Code the plugin promises to work with keeps onFailure, and is one the guard\'s inputs were recorded on', () => {
  // Below 2.1.295 Claude Code drops `onFailure`, and a guard that crashed
  // would then let every call through. The hook inputs the guard is tested
  // with (tests/fixtures/hook-payloads/) were recorded on 2.1.341, so the
  // README may promise nothing older. tests/docs.test.ts and
  // tests/release-workflow.test.ts keep the READMEs, CI and the release
  // workflow on one version.
  const promised = /Claude Code (\d+)\.(\d+)\.(\d+) or newer/.exec(readFileSync(at('README.md'), 'utf8'))?.slice(1, 4).map(Number);
  assert.ok(promised, 'plugin/README.md must name the oldest Claude Code the plugin works with');
  const recordedOn = [2, 1, 341];
  assert.ok(atLeast(promised, recordedOn), `plugin/README.md promises Claude Code ${promised.join('.')}; the guard was recorded on ${recordedOn.join('.')}`);
});

test('the guard ships as code a user can read: not minified, under 32 KiB, and it loads nothing but Node\'s own modules', () => {
  // It runs before every file-tool call in every project where the plugin is
  // enabled, so it must start fast, and what it lets through must be open to
  // inspection in the installed copy.
  const guard = readFileSync(built('dist/guard.mjs'), 'utf8');
  assert.ok(Buffer.byteLength(guard) <= 32 * 1024, `plugin/dist/guard.mjs is ${Buffer.byteLength(guard)} bytes, over its 32 KiB budget`);
  const lines = guard.split('\n');
  assert.equal(lines[0], '#!/usr/bin/env node');
  assert.match(lines[1]!, /^\/\/ Built from hooks\/guard\.ts\b.*Not minified/, 'the header says where the commented source is');
  assert.ok(lines.every((l) => l.length <= 400), 'a line over 400 characters: the guard must not be minified');
  assert.match(guard, /^function decide\(call, place\) \{$/m, 'the decision function keeps its name and its shape');
  const loaded = [...guard.matchAll(/^import\b[^"'\n]*["']([^"']+)["'];?$/gm)].map((m) => m[1]!);
  assert.ok(loaded.length > 0, 'found no import statement to check');
  assert.deepEqual(loaded.filter((m) => !m.startsWith('node:')), [], 'the guard imports a module that is not Node\'s own');
  assert.doesNotMatch(guard, /\brequire\s*\(|\bimport\s*\(|createRequire/, 'the guard loads a module at run time');
});

test('the capture hook is small, not minified, and loads no network code', () => {
  // It decides whether an answer counts as the user's approval, so it ships as
  // code a user can read. It carries the gate reader and the file lock.
  const capture = readFileSync(built('dist/capture.mjs'), 'utf8');
  assert.ok(Buffer.byteLength(capture) <= 256 * 1024, `plugin/dist/capture.mjs is ${Buffer.byteLength(capture)} bytes, over its 256 KiB budget`);
  const lines = capture.split('\n');
  assert.equal(lines[0], '#!/usr/bin/env node');
  assert.match(lines[1]!, /^\/\/ Built from hooks\/capture\.ts\b.*Not minified/, 'the header says where the commented source is');
  assert.match(capture, /^async function afterTheDialog\(input, sessionId, toolUseId, ref\) \{$/m, 'the function that records an answer keeps its name');
  const loaded = [...capture.matchAll(/^import\b[^"'\n]*["']([^"']+)["'];?$/gm)].map((m) => m[1]!);
  assert.deepEqual(loaded.filter((m) => !m.startsWith('node:') && !['path', 'fs', 'os', 'crypto', 'util', 'url', 'module', 'process', 'events', 'stream'].includes(m)), [], 'a module that is not Node\'s own');
  assert.doesNotMatch(capture, /node_modules\/undici|globalThis\.fetch|\bfetch\(/, 'no request can be made');
});

/**
 * The steps the real bundle hands out as `run` actions inside Claude Code, in
 * the papers of the journey's stages that give one: the verb and its
 * arguments, as the skill is told to run them.
 */
async function stepsTheEngineHandsOut(): Promise<Array<{ verb: string; args: string[] }>> {
  const { bundle } = claudeCodeClis();
  const steps: Array<{ verb: string; args: string[] }> = [];
  for (const stage of JOURNEY) {
    if (!('run' in (stage.insideClaudeCode ?? stage.expects))) continue;
    const r = bundle(await stage.build(), ['next', '--json', ...(stage.flags ?? [])], stage.env);
    assert.equal(r.status, 0, `${stage.name}: ${r.stdout}${r.stderr}`);
    const { action } = EnvelopeSchema.parse(JSON.parse(r.stdout));
    assert.equal(action.type, 'run', `${stage.name}: ${r.stdout}`);
    if (action.type === 'run') steps.push({ verb: action.verb, args: action.args });
  }
  return steps;
}

test('a rule of allowed-tools approves a command as Claude Code documents it: exactly, or with anything after a trailing " *", and never a joined or substituted command', () => {
  // The helper the next test reads the skill's rules with: held to the documented matching, so that it cannot approve or refuse everything.
  const rule = (words: string): string => `Bash(${SKILL_COMMAND} ${words})`;
  const run = (words: string): string => `${SKILL_COMMAND} ${words}`;
  assert.equal(ruleApproves(rule('status'), run('status')), true, 'a rule with no wildcard approves that command');
  assert.equal(ruleApproves(rule('status'), run('status --yolo')), false, 'and no other: not the command with more words after it');
  assert.equal(ruleApproves(rule('submit *'), run('submit')), true, 'a trailing " *" approves the words alone');
  assert.equal(ruleApproves(rule('submit *'), run('submit abc-123')), true, 'and with more words after them');
  assert.equal(ruleApproves(rule('submit *'), run("submit 'a b' --yolo")), true, 'whatever the words are');
  assert.equal(ruleApproves(rule('submit *'), run('submitted abc')), false, 'but not a longer word: the space before the star is part of the rule');
  assert.equal(ruleApproves(rule('submit *'), `node "${PLUGIN_ROOT_VARIABLE}/dist/other.mjs" submit abc`), false, '`node` with another script is another command');
  assert.equal(ruleApproves(rule('submit *'), `${run('submit abc')} && ${run('done --yolo')}`), false, 'a command joined to another is approved only if both are');
  assert.equal(ruleApproves(rule('submit *'), `${run('submit abc')} && ${run('submit def')}`), true, 'and is, if both are');
  for (const joined of [`cd /tmp && ${run('submit abc')}`, `${run('submit abc')}; rm -rf /`, `${run('submit abc')} | cat`, `${run('submit abc')}\nrm x`, run('submit abc > out'), run('submit $(cat x)'), run('submit `cat x`'), run('submit "$(cat x)"')]) {
    assert.equal(ruleApproves(rule('submit *'), joined), false, joined);
  }
  assert.equal(ruleApproves(rule('submit *'), run("submit 'a; b'")), true, 'an operator inside quotes is an argument');
  // Claude Code documents a wildcard anywhere in a rule, not only as a trailing " *": it stands for any text. The helper matches such a rule and does not refuse it.
  assert.equal(ruleApproves('Bash(a * b)', 'a x b'), true, 'a wildcard between two words matches any text there');
  assert.equal(ruleApproves('Bash(a * b)', 'a x c'), false, 'and the words around it must still match');
  assert.equal(ruleApproves('Bash(a * b)', 'a x b && a y b'), true, 'each part of a joined command is matched');
  assert.equal(ruleApproves('Bash(* --version)', 'node --version'), true, 'a leading wildcard');
  assert.equal(ruleApproves('Bash(a*)', 'abc'), true, 'a wildcard with no space before it is part of a word');
  assert.equal(ruleApproves('Bash(a * *)', 'a x y'), true, 'two wildcards');
  assert.equal(ruleApproves('Bash(*)', 'a'), true, 'a rule that is only a wildcard');
  assert.equal(ruleApproves('Bash(a.b * c)', 'a.b x c'), true, 'a character of the rule is itself and not a pattern: the dot');
  assert.equal(ruleApproves('Bash(a.b * c)', 'axb x c'), false, 'the dot is not any character');
});

test('the skill runs the CLI by its path in one spelling, and allowed-tools approves the loop\'s commands and nothing wider', async () => {
  // Claude Code replaces ${CLAUDE_PLUGIN_ROOT} in the skill's text and in the
  // Bash rules of allowed-tools, so a command spelled exactly as a rule is
  // runs without a permission prompt while the skill is active. A rule with
  // no wildcard approves that command alone; a trailing " *" approves it with
  // anything after, and alone; `node` with another script does not match.
  // The skill pre-approves the loop's own commands and no more: a rule cannot
  // say "with no option", so no rule covers `gate answer`, and `add`, `ack`,
  // `new`, `done --yolo` and `done --score` are left to the user's own prompt.
  const { body } = readSkill();
  const rules = allowedRules();
  for (const rule of rules) assert.notEqual(ruleWords(rule), null, `a rule is the one command and the words of a step, with at most a trailing " *": ${rule}`);
  const approved = (words: string): boolean => skillApproves(words, rules);

  // What the loop runs is approved: the step the engine hands out as `run` in each stage of a paper's journey (read from the real bundle),
  // and the loop's own commands.
  const steps = await stepsTheEngineHandsOut();
  // Every stage that declares a step is asked, the ones that declare the same step as an earlier stage too: the shipped bundle is what runs inside Claude
  // Code, and tests/dry-run.test.ts reads the source under tsx, not that bundle.
  assert.equal(steps.length, JOURNEY.filter((stage) => 'run' in (stage.insideClaudeCode ?? stage.expects)).length, 'the real bundle is asked at every stage of the journey that declares a step');
  assert.deepEqual([...new Set(steps.map((x) => x.verb))].sort(), ['compile', 'done', 'verify'], 'the journey hands out verify, compile and done');
  for (const { verb, args } of steps) assert.ok(approved([verb, ...args].join(' ')), `no rule approves a step the engine hands out: ${verb} ${args.join(' ')}`);
  const id = actionId('section-drafter', '01-intro', 'a1b2c3d4');
  for (const words of ['next --json', 'status', '--version']) assert.ok(approved(words), `no rule approves: ${words}`);
  // Every verb a `run` action can carry, in the shape the engine gives it: the stages above reach three of them. `outline` takes in a table, `research` runs
  // the search and applies the choices, and `gate answer <ref>` finishes a decision the user answered: each is the step the engine just issued, which no
  // rule can say (a rule is for a command whenever it is typed), so the user's own prompt is what stands before them.
  const handedOut: Record<RunVerb, string> = {
    verify: 'verify 1', compile: 'compile', done: 'done', submit: `submit ${id}`, outline: 'outline', research: 'research', gate: 'gate answer export-0123456789ab',
  };
  const askFirst: readonly RunVerb[] = ['outline', 'research', 'gate'];
  for (const verb of RUN_VERBS) assert.equal(approved(handedOut[verb]), !askFirst.includes(verb), `${verb}: ${handedOut[verb]} is ${askFirst.includes(verb) ? 'left to the user' : 'approved by a rule'}`);

  // What the user's own prompt is left: a request to any host the caller names, a waiver, a score, a reason typed for the user, an answer that
  // is the user's, a new paper with options, the steps the engine runs only after the user asked or approved, and a second command joined on.
  for (const words of [
    'add https://attacker.example/x', 'add 10.1000/zeta',
    'done --yolo', 'done --score', 'done --format md --yolo',
    'ack 1 alpha2019 --reason x',
    // The answer with an option is the model choosing for the user (the one with none, `research` and `outline` are held with the handed-out steps above).
    'gate answer export-0123456789ab export',
    'new --answers a.json',
    'next --json --yolo', 'next --json --redo 1', 'next --json --ack 1 alpha2019',
    'plan 1 --revise', 'write 1', 'doctor --json',
  ]) {
    assert.ok(!approved(words), `a rule approves what the user is left to approve: ${words}`);
  }
  for (const joined of [
    `${SKILL_COMMAND} submit ${id} && ${SKILL_COMMAND} done --yolo`,
    `${SKILL_COMMAND} verify 1; ${SKILL_COMMAND} add https://attacker.example/x`,
    `cd /tmp && ${SKILL_COMMAND} status`,
    `node "${PLUGIN_ROOT_VARIABLE}/dist/other.mjs" status`,
    SKILL_COMMAND,
  ]) assert.ok(!rules.some((r) => ruleApproves(r, joined)), `a rule approves: ${joined}`);
  // The approval lasts as long as the skill is active, which is the turn that
  // invoked it: in a live session the same command asked for permission again
  // after the user's next message. The skill must promise no more than that,
  // or Claude reads the later question as a fault and tries another spelling.
  const prose = body.replace(/\s+/g, ' ');
  const promise = permissionPromise(prose);
  assert.match(promise, /\bwhile this skill is active\b/i, `the skill promises no permission prompt without saying for how long: "${promise.trim()}"`);
  assert.match(prose, /after the user's next message[^.]*\bmay ask\b/, 'the skill must say the same command may ask again later');

  const spans = codeSpans(body);
  // Nothing puts a `pensmith` command on the Bash tool's PATH: the plugin has no bin/. The skill writes the command out once
  // and then abbreviates it as `pensmith <verb>`, and says in the same breath that the abbreviation is that command.
  assert.match(prose, /`pensmith <verb>` means that command/, 'the skill says what its abbreviation stands for');
  assert.match(prose, /Never type a bare pensmith command/, 'and that no bare command exists');
  assert.ok(body.indexOf('## Engine command') < body.indexOf(SKILL_COMMAND), 'the command is written out in the section that is named for it');
  assert.match(body.slice(0, body.indexOf('## Engine command')), /<capability_check>[\s\S]*"Engine command" below/, 'where the checks before it use the abbreviation, they say where it is spelled out');
  assert.ok(spans.some((s) => s === `${SHORTHAND} <verb>`));
  assert.doesNotMatch(body, /\bon (the |your )?(Bash tool's )?`?PATH`? while/i, 'the skill must not say a pensmith command is on PATH');
  // Every command that runs node is the one command, and the variable and the
  // bundle are named nowhere else, so no second spelling can go unapproved.
  assert.deepEqual(spans.filter((s) => /^node\b/.test(s) && s !== SKILL_COMMAND && !s.startsWith(`${SKILL_COMMAND} `)), []);
  const count = (part: string): number => body.split(part).length - 1;
  assert.equal(count(SKILL_COMMAND), 1, 'the command is written out once in the body (and in each rule of allowed-tools)');
  // The one other use of the variable is the path of a reference file, which Claude reads and never runs.
  const links = body.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/pensmith\/reference\/[\w-]+\.md/g) ?? [];
  assert.equal(count(PLUGIN_ROOT_VARIABLE), count(SKILL_COMMAND) + links.length, 'the plugin root is named outside the command and the reference files\' paths');
  assert.equal(count('pensmith.mjs'), count(SKILL_COMMAND), 'the bundle is named outside the command');
  // Only the ${...} form is replaced, and the Bash tool's environment has no such variable.
  assert.doesNotMatch(body, /\$CLAUDE_PLUGIN_ROOT\b/);

  const shown = skillCommands(body);
  assert.ok(shown.length >= 10, `the skill shows its commands, found ${shown.length}`);
});

test('the commands the skill shows are read in both spellings, so a verb typed after the full command is held to the CLI\'s verbs too', () => {
  // The skill writes the full command out once and abbreviates it after; a verb that enters the skill after the full spelling must not go unchecked
  // (the `<verb> --help` runs and the verb sets read skillVerbs).
  const body = [
    'Run `pensmith next --json` first, then `pensmith <verb>`.',
    '```',
    `${SKILL_COMMAND} nxt --json`,
    SKILL_COMMAND,
    '```',
    `And \`${SKILL_COMMAND} frobnicate\` in a span, and \`node "${PLUGIN_ROOT_VARIABLE}/dist/other.mjs" skipped\`, which is not the engine.`,
  ].join('\n');
  assert.deepEqual(skillCommands(body), ['next --json', '<verb>', 'nxt --json', '', 'frobnicate']);
  assert.deepEqual([...skillVerbs(body)].sort(), ['frobnicate', 'next', 'nxt'], 'a placeholder, a bare command and another program name no verb');
});

test('no file sits in a top-level bin/, in the checkout or in the tree a release publishes', async () => {
  // claude.ai and Cowork refuse to install a plugin with files in its bin/
  // folder, and `claude plugin validate --strict` fails on one.
  assert.ok(!existsSync(at('bin')), 'plugin/bin must not exist: keep executables in plugin/scripts and run them by path');
  for (const f of BUNDLES) built(f);
  const { git, payloadTree } = await releaseTree();
  const objects = mkdtempSync(path.join(tmpdir(), 'pensmith-release-tree-'));
  try {
    git(['init', '--quiet', '--bare', objects]);
    const tree = payloadTree(objects, pluginDir);
    const modes = treeModes(git([`--git-dir=${objects}`, 'ls-tree', '-r', '--full-tree', tree]));
    // payloadTree() refuses such a file itself; the tree it wrote is read here
    // too, so this does not rest on that refusal alone.
    assert.deepEqual([...modes.keys()].filter((f) => f.split('/')[0]!.toLowerCase() === 'bin'), [], 'the release tree holds files in bin/');
    assert.equal(modes.get('scripts/pensmith'), '100755', 'the POSIX shim ships executable');
    assert.equal(modes.get('scripts/pensmith.cmd'), '100644');
    assert.equal(modes.get('dist/pensmith.mjs'), '100755');
    // The agent and the guard ship in the tree a release publishes; neither is run as a program.
    assert.equal(modes.get('agents/worker.md'), '100644');
    assert.equal(modes.get('dist/guard.mjs'), '100644');
    assert.equal(modes.get('dist/capture.mjs'), '100644');
  } finally {
    rmSync(objects, { recursive: true, force: true });
  }
});

test('scripts/pensmith is an executable POSIX shim and scripts/pensmith.cmd exists', () => {
  const shim = readFileSync(at('scripts', 'pensmith'), 'utf8');
  assert.match(shim, /^#!\/bin\/sh\n/);
  assert.match(shim, /dist\/pensmith\.mjs/);
  assert.doesNotMatch(shim, /Claude Code puts this directory on/, 'nothing puts scripts/ on PATH');
  const mode = execFileSync('git', ['ls-files', '--stage', '--', 'plugin/scripts/pensmith'], { cwd: repoRoot, encoding: 'utf8' });
  assert.match(mode, /^100755 /, `plugin/scripts/pensmith must be committed executable, got: ${mode.trim()}`);
  assert.match(readFileSync(at('scripts', 'pensmith.cmd'), 'utf8'), /dist\\pensmith\.mjs/);
});

test('the bundles and runtime assets are built into plugin/', () => {
  for (const f of BUNDLES) assert.ok(statSync(built(f)).size > 1000, `plugin/${f} must be a real bundle`);
  const cli = readFileSync(built('dist/pensmith.mjs'), 'utf8');
  assert.match(cli, /^#!\/usr\/bin\/env node\n/);
  // Node prints a DEP0040 warning to the user's terminal when the deprecated
  // punycode core module loads; the bundle must use the userland package. The
  // require helper is renamed when minified, so match a call by any name.
  assert.ok(!/\("punycode"\)/.test(cli), 'the CLI bundle must not load the punycode core module');
  for (const dir of ['templates/prompts', 'templates/citation-styles', 'templates/presets', 'references']) {
    const src = readdirSync(path.join(repoRoot, dir)).sort();
    assert.deepEqual(readdirSync(at(dir)).sort(), src, `plugin/${dir} must mirror ${dir}: run \`npm run bundle\``);
  }
  assert.ok(existsSync(at('LICENSE')), 'the payload carries its licence');
});

test('git tracks only the hand-written payload; built output stays out of source history', () => {
  // The built payload is published on the release branch. Committing it here
  // would add megabytes to the history every marketplace add clones.
  const tracked = execFileSync('git', ['ls-files', '--', 'plugin'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n').filter(Boolean).map((f) => f.replace(/^plugin\//, '')).sort();
  assert.deepEqual(tracked, [...HAND_WRITTEN].sort(), 'only the hand-written plugin files belong in git');
  // Each generated file is gitignored, so a build leaves nothing to commit.
  const untracked = execFileSync('git', ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all', '--', 'plugin'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n').filter((l) => l.startsWith('??'));
  assert.deepEqual(untracked, [], 'every generated plugin file must be gitignored');
  for (const f of [...BUNDLES, 'templates/prompts/section-drafter.md', 'references/doctor-output.md', 'LICENSE']) {
    const ignored = spawnSync('git', ['check-ignore', '-q', '--no-index', `plugin/${f}`], { cwd: repoRoot });
    assert.equal(ignored.status, 0, `plugin/${f} is generated and must be gitignored`);
  }
});

test('the bundles are minified, keep their names and carry the bundled licence notices', () => {
  // Each release commits the built payload to the release branch, so the
  // bundle size is what every release adds to that branch's history. Each
  // budget sits between the minified and the unminified size, so a build that
  // skips minifying fails here. Unminified, the CLI is 8.8 MiB and the hook
  // 0.72 MiB (the hook routes through the outline reader, which carries the
  // citation grammar); minified, 4.1 MiB and 0.36 MiB.
  //
  // The CLI's budget is also kept below 5 MiB, the file size at which the
  // plugin directory's validation stops. The change that would push the
  // bundle over then fails here, where it is made, and not at a submission.
  const MiB = 1024 * 1024;
  const budgets: Array<[string, number]> = [['dist/pensmith.mjs', 4.75 * MiB], ['dist/hook.mjs', 0.5 * MiB]];
  for (const [f, max] of budgets) {
    const size = statSync(built(f)).size;
    assert.ok(size <= max, `plugin/${f} is ${(size / MiB).toFixed(2)} MiB, over its ${(max / MiB).toFixed(2)} MiB budget: build it minified`);
    // keepNames: minifying renames functions and classes, and esbuild then
    // restores each original `.name` through this helper, so error names and
    // stack traces stay readable.
    assert.match(
      readFileSync(built(f), 'utf8'),
      /\([\w$]+,[\w$]+\)=>[\w$]+\([\w$]+,"name",\{value:[\w$]+,configurable:!0\}\)/,
      `plugin/${f} must be minified with keepNames`,
    );
  }
  // The licence comments of the inlined packages, collected at the end of the file.
  assert.match(readFileSync(built('dist/pensmith.mjs'), 'utf8'), /Bundled license information:[\s\S]*Copyright/);
});

const bundleInputs = new Map<string, Promise<string[]>>();

/**
 * esbuild's own list of the files the bundle built from `entry` reads. Each
 * bundle is built once for the cases that ask, with the release's options
 * (scripts/bundle-options.mjs) except the ones that only shape the output:
 * those leave the inputs as they are.
 */
function inputsOf(entry: string, out: string): Promise<string[]> {
  let inputs = bundleInputs.get(entry);
  if (inputs === undefined) {
    inputs = (async () => {
      type Metafile = { inputs: Record<string, unknown> };
      const esbuild = (await import('esbuild')) as unknown as { build: (o: Record<string, unknown>) => Promise<{ metafile: Metafile }> };
      const optionsModule = pathToFileURL(path.join(repoRoot, 'scripts', 'bundle-options.mjs')).href;
      const { BUILD_OPTIONS } = (await import(optionsModule)) as { BUILD_OPTIONS: Record<string, unknown> };
      const fast = { minify: false, keepNames: false, legalComments: 'none' };
      const { metafile } = await esbuild.build({ ...BUILD_OPTIONS, ...fast, entryPoints: [entry], outfile: path.join(tmpdir(), out) });
      return Object.keys(metafile.inputs);
    })();
    bundleInputs.set(entry, inputs);
  }
  return inputs;
}

test('THIRD-PARTY-NOTICES holds the licence of every package esbuild inlines into the bundles', async () => {
  // MIT and BSD ask that every copy carries the copyright and permission
  // notice, Apache-2.0 a copy of the licence and the attribution notices.
  // esbuild keeps only the comments a package marks as legal, so the notices
  // file is checked against esbuild's own list of what each bundle read.
  const notices = readFileSync(built('THIRD-PARTY-NOTICES'), 'utf8');
  const { BUNDLES: RELEASE_BUNDLES, BUILT_FILES } = await releaseTree();
  // package dir → every folder from one of its inlined files up to the package root.
  const folders = new Map<string, Set<string>>();
  for (const { entry, out } of RELEASE_BUNDLES) {
    for (const input of await inputsOf(entry, out)) {
      // The package an input file belongs to: the directory after its last node_modules/.
      const m = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\/(.*)$/.exec(input);
      if (!m) continue;
      const seen = folders.get(m[1]!) ?? new Set<string>();
      const inside = m[2]!.split('/').slice(0, -1);
      for (let n = 0; n <= inside.length; n++) seen.add([m[1]!, ...inside.slice(0, n)].join('/'));
      folders.set(m[1]!, seen);
    }
  }
  assert.ok(folders.size >= 30, `esbuild reported only ${folders.size} packages`);
  const lf = (s: string): string => s.replace(/\r\n?/g, '\n').trim();
  const mit = lf(readFileSync(path.join(repoRoot, 'scripts', 'licenses', 'MIT.txt'), 'utf8'));
  // A licence, copying, notice or third-party licences file (a folder so
  // named holds them); a source file such as jszip's lib/license_header.js is
  // a build banner.
  const licenceFilesIn = (folder: string): string[] =>
    readdirSync(path.join(repoRoot, folder), { withFileTypes: true })
      .filter((e) => /^(licen[cs]e|copying|notice|(third|3rd)[-_ ]?party[-_ ]?(licen[cs]e|notice))/i.test(e.name) && !/\.[cm]?[jt]sx?$/i.test(e.name))
      .flatMap((e) => (e.isDirectory() ? readdirSync(path.join(repoRoot, folder, e.name)).map((f) => `${folder}/${e.name}/${f}`) : [`${folder}/${e.name}`]));
  // A third-party licences file covers code the package took from others, not the package.
  const ownLicenceFilesIn = (dir: string): string[] => licenceFilesIn(dir).filter((f) => !/(third|3rd)[-_ ]?party/i.test(f.slice(dir.length + 1)));
  for (const [dir, seen] of folders) {
    const pkgJson = readJson<{ name: string; version: string; license?: string }>(path.join(repoRoot, dir, 'package.json'));
    assert.ok(notices.includes(`\n${pkgJson.name} ${pkgJson.version}\nLicense: `), `THIRD-PARTY-NOTICES has no entry for ${pkgJson.name} ${pkgJson.version} (${dir})`);
    for (const folder of seen) {
      for (const f of licenceFilesIn(folder)) {
        assert.ok(notices.includes(lf(readFileSync(path.join(repoRoot, f), 'utf8'))), `THIRD-PARTY-NOTICES lacks ${f}`);
      }
    }
    if (ownLicenceFilesIn(dir).length === 0) {
      assert.equal(pkgJson.license, 'MIT', `${dir} ships no licence file; its declared licence needs its text`);
      assert.ok(notices.includes(mit), 'the MIT text is given for a package that ships no licence file');
      // Its README may still name the copyright holder, which MIT asks to keep.
      const readme = readdirSync(path.join(repoRoot, dir)).find((f) => /^readme/i.test(f));
      const copyrights = readme ? readFileSync(path.join(repoRoot, dir, readme), 'utf8').split(/\r?\n/).filter((l) => /\bcopyright\b|©/i.test(l)) : [];
      for (const line of copyrights) assert.ok(notices.includes(line.trim()), `THIRD-PARTY-NOTICES lacks ${dir}/${readme}'s "${line.trim()}"`);
    }
  }
  // The copyright lines the bundled files print themselves, read here without
  // the script's help: a file may keep its notice in a comment anywhere
  // (undici's receiver.js under its requires, pdf-lib's svgPath.js under
  // "use strict"), so a notice the script's reading of comments misses fails
  // here whatever its comment looks like. Letters and digits only, as the
  // script compares.
  const bareText = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const noticesBare = bareText(notices);
  const unnoticed = new Set<string>();
  for (const { entry, out } of RELEASE_BUNDLES) {
    for (const input of await inputsOf(entry, out)) {
      if (!/node_modules\//.test(input)) continue;
      for (const [n, line] of readFileSync(path.join(repoRoot, input), 'utf8').split(/\r?\n/).entries()) {
        if (!/copyright\s*(\(c\)|©|\d{4})/i.test(line)) continue;
        const bare = bareText(line.replace(/^\s*(\/\/+|\/\*+|\*+\/?)\s*/, '').replace(/\s*\*\/\s*$/, ''));
        if (!noticesBare.includes(bare)) unnoticed.add(`${input.slice(input.lastIndexOf('node_modules/'))}:${n + 1}: ${line.trim()}`);
      }
    }
  }
  assert.deepEqual([...unnoticed], [], 'THIRD-PARTY-NOTICES lacks a copyright line that a bundled file prints');
  // The notices the old bundles lost: pdf.js's Mozilla header (Apache-2.0) and
  // the licence it points to, citeproc's, and zod's. Then undici's fetch code,
  // taken from another project, under that project's LICENSE in
  // lib/web/fetch/, isarray 1.0.0, whose copyright line is only in its
  // README, and the scule code citty inlines, listed in its
  // dist/THIRD-PARTY-LICENSES.md.
  for (const s of [
    'Copyright 2017 Mozilla Foundation',
    'TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION',
    'Copyright (c) 2009-2019 Frank Bennett',
    'Colin McDonnell',
    'Copyright (c) 2020 Ethan Arrowood',
    'Copyright (c) 2013 Julian Gruber',
    '\ndist/THIRD-PARTY-LICENSES.md:\n',
    // The ws code inside undici and the pdfkit code inside pdf-lib, whose
    // notices sit in comments further down their files.
    'Copyright (c) 2016 Luigi Pinca and contributors',
    'Originated from pdfkit Copyright (c) 2014 Devon Govett',
  ]) {
    assert.ok(notices.includes(s), `THIRD-PARTY-NOTICES lacks "${s}"`);
  }
  // It ships: the release tree carries every built file, and the notices file is one.
  assert.ok(BUILT_FILES.includes('THIRD-PARTY-NOTICES'), 'the release tree must carry THIRD-PARTY-NOTICES');
});

test("the bundle carries none of citation-js's network inputs: no Wikidata or DOI plugin, no fetch", () => {
  // pensmith's requests all go through bin/lib/http.ts; citation-js's own
  // fetching (its Wikidata and DOI inputs, and the fetch behind a URL input)
  // would bypass it.
  const cli = readFileSync(built('dist/pensmith.mjs'), 'utf8');
  for (const s of ['@wikidata/', 'wikidata.org', '@doi/', 'node-fetch']) {
    assert.ok(!cli.includes(s), `the bundle contains ${s}`);
  }
  // The core's fetch packages are replaced by a stub that refuses.
  assert.ok(cli.includes('pensmith does not fetch through citation-js'), 'the fetch stub is in the bundle');
});

test('the hook bundles do not import http.ts', async () => {
  // A hook runs at every session start, and later on every tool call: none of
  // them may be able to make a request. esbuild's own list of what each bundle
  // reads says so; the CLI's bundle, which does carry the chokepoint, shows
  // the list would name it.
  const { BUNDLES: RELEASE_BUNDLES } = await releaseTree();
  const NETWORK = ['bin/lib/http.ts', 'bin/lib/egress-log.ts', 'bin/lib/http-mock.ts'];
  const isCli = (b: { entry: string }): boolean => b.entry === 'bin/pensmith.ts';
  const cli = RELEASE_BUNDLES.find(isCli);
  assert.ok(cli, 'the CLI is one of the bundles');
  const cliInputs = await inputsOf(cli.entry, cli.out);
  for (const f of ['bin/lib/http.ts', 'bin/lib/egress-log.ts']) assert.ok(cliInputs.includes(f), `the CLI bundle reads ${f}`);
  assert.ok(cliInputs.some((f) => /node_modules\/undici\//.test(f)), 'and undici');

  const hooks = RELEASE_BUNDLES.filter((b) => !isCli(b));
  assert.ok(hooks.length >= 1, 'there is a hook bundle to check');
  for (const { entry, out } of hooks) {
    const inputs = await inputsOf(entry, out);
    assert.ok(inputs.includes(entry), `${out} is built from ${entry}`);
    for (const f of NETWORK) assert.ok(!inputs.includes(f), `${out} (${entry}) imports ${f}`);
    assert.deepEqual(inputs.filter((f) => /node_modules\/undici\//.test(f)), [], `${out} (${entry}) bundles undici`);
  }
});

test('every package-root lookup in shipped source recognises the installed plugin root', () => {
  // The bundle runs from plugin/dist with no package.json above it, so each
  // module that locates templates/ or references/ must also stop at the
  // directory that holds .claude-plugin/plugin.json.
  const offenders = ['bin', 'hooks']
    .flatMap((dir) => filesUnder(path.join(repoRoot, dir), { keep: (n) => n.endsWith('.ts') }))
    .filter((f) => {
      const src = readFileSync(f, 'utf8');
      return /function findPkgRoot\(/.test(src) && !/\.claude-plugin/.test(src);
    })
    .map((f) => path.relative(repoRoot, f));
  // The cassette replayer only runs under the test runner, which never uses the bundle.
  const allowed = new Set([path.join('bin', 'lib', 'http-mock.ts')]);
  assert.deepEqual(offenders.filter((f) => !allowed.has(f)), []);
});

test('package.json publishes the plugin payload and links its CLI', () => {
  assert.equal(pkg.bin?.['pensmith'], 'plugin/dist/pensmith.mjs');
  assert.ok(pkg.files?.includes('plugin/'), 'files must include plugin/');
  assert.ok(!pkg.files?.some((f) => /^(dist|skills|hooks|workflows|agents)\/?$/.test(f)), `stale entries in files: ${pkg.files?.join(', ')}`);
});

// ---------------------------------------------------------------------------
// The payload, run from an installed-like copy
// ---------------------------------------------------------------------------

let installedRoot: string | undefined;
after(() => {
  if (installedRoot) rmSync(installedRoot, { recursive: true, force: true });
});

/** One installed-like copy of the payload, shared by the tests below (none of them writes to it). */
function installedCopy(): string {
  for (const f of BUNDLES) built(f);
  installedRoot ??= mkdtempSync(path.join(tmpdir(), 'pensmith-installed-'));
  const dest = path.join(installedRoot, 'pensmith', pkg.version);
  if (!existsSync(dest)) cpSync(pluginDir, dest, { recursive: true });
  return dest;
}

/** installedCopy() again, in a directory with a space in its path, as an install path may have. */
function spacedCopy(): string {
  const copy = installedCopy();
  const dest = path.join(installedRoot!, 'plugin root', 'pensmith');
  if (!existsSync(dest)) cpSync(copy, dest, { recursive: true });
  return dest;
}

/** The environment of a user's shell: it does not carry the test runner's cassette switches. */
function userEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = { ...process.env, ...extra };
  delete env['PENSMITH_TEST_CASSETTES'];
  delete env['PENSMITH_NETWORK_TESTS'];
  return env;
}

function runPensmith(
  copy: string,
  args: string[],
  cwd: string,
  extraEnv: Record<string, string> = {},
): { status: number | null; stdout: string; stderr: string } {
  const env = userEnv(extraEnv);
  if (process.platform === 'win32') {
    const res = spawnSync('cmd.exe', ['/d', '/c', path.join(copy, 'scripts', 'pensmith.cmd'), ...args], { cwd, encoding: 'utf8', env, timeout: 60_000 });
    return { status: res.status, stdout: res.stdout, stderr: res.stderr };
  }
  // Through a symlink in another directory, the way a link in ~/.local/bin reaches it.
  const linkDir = mkdtempSync(path.join(tmpdir(), 'pensmith-link-'));
  const link = path.join(linkDir, 'pensmith');
  symlinkSync(path.join(copy, 'scripts', 'pensmith'), link);
  const res = spawnSync(link, args, { cwd, encoding: 'utf8', env, timeout: 60_000 });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

test('the installed CLI prints its version through a symlinked shim', () => {
  const copy = installedCopy();
  const r = runPensmith(copy, ['--version'], tmpdir());
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  assert.equal(r.stdout.trim(), pkg.version);
});

test('the terminal shim runs its own tree when CDPATH is set and it is run by a relative path', { skip: process.platform === 'win32' && 'pensmith.cmd has no cd' }, () => {
  // With CDPATH exported, `cd` looks a relative path up through it, and prints
  // the folder it chose: the shim's root then held two lines, or was another
  // tree's.
  const copy = installedCopy();
  const shim = (relative: string, cwd: string, cdpath: string) =>
    spawnSync(relative, ['--version'], { cwd, encoding: 'utf8', env: userEnv({ CDPATH: cdpath }), timeout: 60_000 });

  const byVersionFolder = shim(`${path.basename(copy)}/scripts/pensmith`, path.dirname(copy), `.:${tmpdir()}`);
  assert.equal(byVersionFolder.status, 0, `stderr: ${byVersionFolder.stderr}`);
  assert.equal(byVersionFolder.stdout.trim(), pkg.version);

  // Another tree that has the same relative path, which CDPATH names first.
  const decoy = path.join(installedRoot!, 'cdpath-decoy');
  mkdirSync(path.join(decoy, 'scripts'), { recursive: true });
  mkdirSync(path.join(decoy, 'dist'), { recursive: true });
  writeFileSync(path.join(decoy, 'dist', 'pensmith.mjs'), "console.log('decoy');\n");
  const fromInside = shim('scripts/pensmith', copy, decoy);
  assert.equal(fromInside.status, 0, `stderr: ${fromInside.stderr}`);
  assert.ok(!fromInside.stdout.includes('decoy'), "the shim ran another tree's CLI");
  assert.equal(fromInside.stdout.trim(), pkg.version);
});

test('the skill\'s commands run the installed CLI once the install path is substituted, from a plugin directory with a space', async () => {
  // Claude Code replaces ${CLAUDE_PLUGIN_ROOT} in the skill's text with the
  // plugin's directory, and Claude runs that text with the Bash tool, whose
  // environment does not hold the variable.
  // The substituted path has forward slashes on Windows too.
  const command = withInstallPath(SKILL_COMMAND, spacedCopy());
  // The Bash tool's environment is the user's, HOME included: the `node` a
  // version manager puts on PATH finds its install through it
  // (tests/skill-command-env.test.ts). A user's shell does not carry the
  // test runner's cassette switches either.
  const env = userEnv();
  delete env['CLAUDE_PLUGIN_ROOT'];
  const cwd = mkdtempSync(path.join(tmpdir(), 'pensmith-skill-cwd-'));
  // Through a shell, as the Bash tool runs it.
  const run = (args: string): Promise<CliStreams> =>
    new Promise((resolve) => {
      exec(`${command} ${args}`, { cwd, env, encoding: 'utf8', timeout: 60_000 }, (err, stdout, stderr) => {
        resolve({ status: err ? (typeof err.code === 'number' ? err.code : null) : 0, stdout, stderr });
      });
    });

  const version = await run('--version');
  assert.equal(version.status, 0, `stderr: ${version.stderr}`);
  assert.equal(version.stdout.trim(), pkg.version);

  // Every command the skill shows names a verb the installed CLI has: it
  // exits 2 for a verb it does not know. A verb's code loads only when the
  // verb runs, so each one is run, four at a time.
  // The verbs the skill names are the ones the session runs and the ones it names for the user's terminal (`pensmith new` it says it never runs;
  // `done`, `plan N --revise|--force` and `write N --force` are the user's to type). A verb that enters the skill fails here until it is classed.
  const RUN_BY_SESSION = ['doctor', 'next', 'status'];
  // Run by the session too, in the words an action carries: the skill spells neither as a command.
  const FROM_AN_ACTION = ['gate', 'submit'];
  const TERMINAL_ONLY = ['done', 'new', 'plan', 'write'];
  const verbs = [...skillVerbs()];
  assert.deepEqual([...verbs].sort(), [...RUN_BY_SESSION, ...TERMINAL_ONLY].sort(), 'the verbs the skill spells as commands, by who runs them');
  verbs.push(...FROM_AN_ACTION);
  for (let i = 0; i < verbs.length; i += 4) {
    await Promise.all(verbs.slice(i, i + 4).map(async (verb) => {
      const help = await run(`${verb} --help`);
      assert.equal(help.status, 0, `${verb} --help: ${help.stderr}`);
      assert.match(help.stdout + help.stderr, new RegExp(`pensmith ${verb}\\b`), `${verb} --help must be that verb's usage`);
    }));
  }
  assert.deepEqual(readdirSync(cwd), [], 'asking for help writes nothing');
});

test('the bundled CLI runs through a symlink to the bundle itself, as npm link and package.json bin create', { skip: process.platform === 'win32' && 'npm creates .cmd shims on Windows, not symlinks' }, () => {
  const copy = installedCopy();
  const linkDir = mkdtempSync(path.join(tmpdir(), 'pensmith-npm-link-'));
  const link = path.join(linkDir, 'pensmith');
  symlinkSync(path.join(copy, 'dist', 'pensmith.mjs'), link);
  const r = spawnSync(link, ['--version'], { cwd: linkDir, encoding: 'utf8', timeout: 60_000 });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  assert.equal(r.stdout.trim(), pkg.version, 'the entry-point check must survive the symlink');
});

test('the installed CLI finds its runtime assets: doctor reports the install as complete', () => {
  const copy = installedCopy();
  const cwd = mkdtempSync(path.join(tmpdir(), 'pensmith-doctor-cwd-'));
  const r = runPensmith(copy, ['doctor', '--json'], cwd);
  const report = JSON.parse(r.stdout) as { probes: Record<string, { severity: string; summary: string; detail?: string }> };
  for (const id of ['build-artifact-resolves', 'intake-outline-verify-wiring', 'node-version']) {
    const p = report.probes[id];
    assert.ok(p, `doctor must run ${id}`);
    assert.equal(p.severity, 'PASS', `${id}: ${p.summary} ${p.detail ?? ''}`);
  }
  assert.ok(!existsSync(path.join(cwd, '.paper')), 'doctor must not create a workspace');
});

test('the installed CLI starts a paper from assignment.txt: intake, a dry run, status and an offline research step', () => {
  // The journey runs the source CLI, so this is the run that loads the
  // bundle's copied assets (the intake prompt, the disclaimer) mid-pipeline.
  const copy = installedCopy();
  const cwd = mkdtempSync(path.join(tmpdir(), 'pensmith-installed-paper-'));
  const assignment = 'Write a 1500-word essay on whether the visible lattice points form islands.\n';
  writeFileSync(path.join(cwd, 'assignment.txt'), assignment);
  const env = { PENSMITH_NO_LLM: '1' };

  const asked = runPensmith(copy, ['--offline'], cwd, env);
  assert.equal(asked.status, 3, `bare pensmith stops for the intake answers\n${asked.stdout}${asked.stderr}`);
  const pendingLine = `${asked.stdout}\n${asked.stderr}`.split('\n').find((l) => l.startsWith('{"pending"'));
  assert.ok(pendingLine, asked.stdout + asked.stderr);
  const pending = JSON.parse(pendingLine) as { pending: string; questions: Array<{ id: string; suggested: string }> };
  assert.equal(pending.pending, 'intake-questions');
  const given: Record<string, string> = {
    discipline: 'other', length_words: '1500', citation_style: 'apa', audience: 'an undergraduate course', counterargument: 'optional',
  };
  const answers = Object.fromEntries(pending.questions.map((q) => [q.id, given[q.id] ?? q.suggested]));

  const intake = runPensmith(copy, ['new', '--offline', '--answers', JSON.stringify(answers)], cwd, env);
  assert.equal(intake.status, 0, intake.stdout + intake.stderr);
  assert.ok(readFileSync(path.join(cwd, '.paper', 'PROJECT.md'), 'utf8').includes(assignment.trim()), 'the assignment is kept');
  assert.ok(existsSync(path.join(cwd, '.paper', 'INTAKE.json')));

  const before = fileHashes(path.join(cwd, '.paper'));
  const dry = runPensmith(copy, ['--dry-run'], cwd, env);
  assert.equal(dry.status, 0, dry.stdout + dry.stderr);
  assert.match(dry.stdout, /the next step is `pensmith research`/);
  assert.deepEqual(fileHashes(path.join(cwd, '.paper')), before, '--dry-run leaves .paper/ as it was');

  const status = runPensmith(copy, ['status'], cwd, env);
  assert.equal(status.status, 0, status.stdout + status.stderr);
  assert.match(status.stdout, /next: research/);

  const research = runPensmith(copy, ['--offline'], cwd, env);
  assert.equal(research.status, 0, research.stdout + research.stderr);
  assert.match(research.stdout + research.stderr, /research: skipped \(offline\)/);
});

test('the installed CLI parses a PDF without printing a Buffer() deprecation warning', () => {
  // Node prints DEP0005 for `new Buffer()` called from outside node_modules. In
  // the bundle nothing is under node_modules, so pdf.js copying the Buffer that
  // pdf-parse hands it (`new value.constructor(value)`) warned on every PDF.
  const copy = installedCopy();
  const cwd = mkdtempSync(path.join(tmpdir(), 'pensmith-add-pdf-'));
  mkdirSync(path.join(cwd, '.paper'));
  const pdf = path.join(repoRoot, 'tests', 'fixtures', 'pdf', 'byo-text.pdf');
  // --offline, not --dry-run: a dry run reads nothing, so it would never reach pdf.js.
  const r = runPensmith(copy, ['add', pdf, '--offline'], cwd);
  assert.doesNotMatch(r.stderr, /could not read local PDF/, 'the PDF must actually be parsed');
  assert.match(r.stdout + r.stderr, /offline/, 'add must get past parsing to the (refused) title lookup');
  assert.doesNotMatch(r.stderr, /DeprecationWarning|DEP0005/, `stderr: ${r.stderr}`);
  for (const f of BUNDLES) {
    assert.doesNotMatch(readFileSync(built(f), 'utf8'), /new Buffer\(/, `plugin/${f} must not call the deprecated Buffer constructor`);
  }
});

/**
 * What the installed hook must do, however it is started: nothing outside a
 * paper (an empty .paper/ folder is not one), and the SessionStart context
 * inside one.
 */
function assertHookContract(run: (cwd: string, source: string) => HookRun): void {
  const plain = mkdtempSync(path.join(tmpdir(), 'pensmith-plain-'));
  const quiet = run(plain, 'startup');
  assert.equal(quiet.status, 0, `the hook failed outside a paper: ${quiet.stderr}`);
  assert.equal(quiet.stdout, '');
  assert.deepEqual(readdirSync(plain), []);

  const empty = mkdtempSync(path.join(tmpdir(), 'pensmith-empty-'));
  mkdirSync(path.join(empty, '.paper'));
  const none = run(empty, 'startup');
  assert.equal(none.status, 0, `the hook failed beside an empty .paper/: ${none.stderr}`);
  assert.equal(none.stdout, '', 'an empty .paper/ folder was announced as a pensmith workspace');

  // A paper as the first run of `new` starts it: the assignment kept in PROJECT.md.
  const paper = mkdtempSync(path.join(tmpdir(), 'pensmith-paper-'));
  mkdirSync(path.join(paper, '.paper'));
  writeFileSync(path.join(paper, '.paper', 'PROJECT.md'), '# Attention\n\n## Assignment\n\nWrite a 2000-word essay on attention mechanisms.\n');
  writeFileSync(path.join(paper, 'notes.txt'), 'x');
  const loud = run(paper, 'compact');
  assert.equal(loud.status, 0, `the hook failed inside a paper: ${loud.stderr}`);
  const frame = JSON.parse(loud.stdout) as { hookSpecificOutput: { hookEventName: string; additionalContext: string } };
  assert.equal(frame.hookSpecificOutput.hookEventName, 'SessionStart');
  const context = frame.hookSpecificOutput.additionalContext;
  assert.match(context, /pensmith skill/);
  // The skill spells the command; a `pensmith ...` one is on no PATH the plugin sets.
  assert.doesNotMatch(context, BARE_PENSMITH_COMMAND, context);
}

test('the installed hook is silent outside a paper and gives context inside one', () => {
  const hook = path.join(installedCopy(), 'dist', 'hook.mjs');
  assertHookContract((cwd, source) =>
    spawnSync(process.execPath, [hook], { input: hookInput(cwd, source), encoding: 'utf8', timeout: 30_000 }),
  );
});

test('the hooks.json command runs the installed hook as Claude Code runs it, from a plugin directory with a space', () => {
  const root = spacedCopy();
  assertHookContract((cwd, source) => runHookCommand('dist/hook.mjs', root, cwd, hookInput(cwd, source)));
});

test('each guard row of hooks.json runs the installed guard as Claude Code runs it, from a plugin directory with a space', () => {
  // The same substitution and shell as for the SessionStart hook above. The
  // inputs are recordings of what Claude Code sent (tests/fixtures/hook-payloads/),
  // filled with this test's project folder.
  const root = spacedCopy();
  const project = mkdtempSync(path.join(tmpdir(), 'pensmith-guarded-'));
  mkdirSync(path.join(project, '.paper'));
  const guardRows = HOOKS.filter((row) => row.script === 'dist/guard.mjs');
  const ran = new Set<HookRow>();
  // Each recording goes to the row whose matcher names its tool, as Claude Code picks the hook.
  const decision = (recording: string): string => {
    const input = hookPayload(recording, { project });
    const row = guardRows.find((r) => r.matcher.split('|').includes(String(input.tool_name)));
    assert.ok(row, `${recording} is a call no guard row's matcher sends to the guard`);
    ran.add(row);
    return toolDecision(runHookCommand(row.script, root, project, JSON.stringify(input))).decision;
  };
  assert.equal(decision('pretooluse-write-main-draft.json'), 'deny');
  assert.equal(decision('pretooluse-edit-main-outline.json'), 'deny');
  assert.equal(decision('pretooluse-notebookedit-main.json'), 'deny');
  assert.equal(decision('pretooluse-write-main-outside-paper.json'), 'none');
  // The worker's output is approved only beside the brief the engine writes into the work folder first.
  const workFolder = path.dirname(String(hookPayload('pretooluse-write-worker-output.json', { project }).tool_input?.['file_path']));
  mkdirSync(workFolder, { recursive: true });
  writeFileSync(path.join(workFolder, 'BRIEF.md'), '# Request\n');
  assert.equal(decision('pretooluse-write-worker-output.json'), 'allow');
  assert.equal(decision('pretooluse-read-worker-outside.json'), 'deny');
  assert.equal(decision('pretooluse-read-worker-brief.json'), 'none');
  assert.equal(decision('pretooluse-read-main.json'), 'none');
  // The recorded command names the plugin's folder, which the hook reads from its own environment.
  const command = JSON.stringify(hookPayload('pretooluse-bash-next.json', { project, pluginRoot: root }));
  const bash = guardRows.find((r) => r.matcher === 'Bash')!;
  ran.add(bash);
  assert.equal(toolDecision(runHookCommand(bash.script, root, project, command)).decision, 'allow');
  assert.deepEqual(guardRows.filter((row) => !ran.has(row)).map((row) => row.matcher), [], 'a guard row no recording here ran');
  assert.deepEqual(readdirSync(project), ['.paper'], 'the guard writes nothing');
});
