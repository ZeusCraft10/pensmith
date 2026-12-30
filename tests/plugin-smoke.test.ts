// tests/plugin-smoke.test.ts — the plugin smoke's own checks, run for real:
// the one for files in bin/, and the ones that read what Claude Code lists
// for the installed plugin.
//
// claude.ai and Cowork do not install a plugin with files in its bin/ folder.
// scripts/plugin-smoke.mjs checks the tree a release publishes for one in two
// ways: it lists the tree's files itself, and it reads what
// `claude plugin validate` printed. What the validator prints depends on the
// installed CLI: Claude Code 2.1.331 lists a bin/ folder only in that letter
// case and does not say claude.ai refuses it; from 2.1.336 it says so for
// Bin/ and BIN/ as well, and CI pins a newer one. The smoke's own listing is
// the half that does not depend on it.
//
// The smoke needs the Claude Code CLI, which the tests do not have. Up to the
// install it only runs `claude plugin validate`, so these cases run the real
// script with a stand-in `claude` first on PATH: it validates anything, lists
// nothing, and installs nothing, which stops the smoke at its next step.
//
// For the checks after the install, the stand-in can also "install" from the
// smoke's first marketplace: it names the release tree the smoke wrote out as
// the install path, and prints a given text for `claude plugin details`. The
// smoke's own steps then run for real on that tree (the skill's command, the
// shim, the guard). The stand-in refuses the second install, from a git
// source, so the smoke stops there.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtPluginFile } from './lib/built-plugin.js';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const SMOKE = path.join(repoRoot, 'scripts', 'plugin-smoke.mjs');
const POSIX_ONLY = { skip: process.platform === 'win32' ? 'the stand-in claude is a POSIX shell script' : false };

const version = (JSON.parse(readFileSync(path.join(repoRoot, 'package.json'), 'utf8')) as { version: string }).version;

/**
 * What `claude plugin details pensmith@pensmith` printed for this plugin,
 * installed from the smoke's local marketplace by Claude Code 2.1.346, down
 * to the end of its component list. The Hooks line counts the events that
 * have a hook, not the commands on each.
 */
const DETAILS = [
  `pensmith ${version}`,
  '  Description: Plans, drafts and verifies academic papers section by section, checking every citation against live scholarly registries (alpha).',
  '  Source: pensmith@pensmith',
  '',
  'Component inventory',
  '  Skills (1)  pensmith',
  '  Agents (1)  worker',
  '  Hooks (4)  SessionStart, PreToolUse, PostToolUse, UserPromptExpansion  (harness-only — no model context cost)',
  '  MCP servers (0)',
  '  LSP servers (0)',
  '',
].join('\n');

/**
 * Run the smoke with the stand-in `claude`. `validating` is shell the
 * stand-in runs when it is asked to validate the release tree, with the
 * tree's directory in `$3`. With `details`, the stand-in also installs from
 * the smoke's local marketplace and prints that text for `plugin details`.
 */
function runSmoke(t: TestContext, validating = ':', details?: string): { status: number | null; stdout: string; stderr: string } {
  builtPluginFile(path.join(repoRoot, 'plugin'), 'dist/pensmith.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-smoke-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'bin');
  // The smoke leaves its sandbox behind when a check fails; keep it in `dir`.
  const tmp = path.join(dir, 'tmp');
  mkdirSync(bin);
  mkdirSync(tmp);
  const detailsFile = path.join(dir, 'details.txt');
  if (details !== undefined) writeFileSync(detailsFile, details);
  // The smoke runs these three in its sandbox folder, where the release tree
  // is marketplace/plugin, with its first install's config folder named
  // local-config.
  const installing = [
    'case "$1 $2 $3" in',
    '  "plugin marketplace add") exit 0 ;;',
    '  "plugin install pensmith@pensmith")',
    '    case "$CLAUDE_CONFIG_DIR" in */local-config) ;; *) echo "stand-in claude: only the local install is supported" >&2; exit 1 ;; esac',
    '    mkdir -p "$CLAUDE_CONFIG_DIR/plugins"',
    '    printf \'{"plugins":{"pensmith@pensmith":[{"installPath":"%s"}]}}\' "$PWD/marketplace/plugin" > "$CLAUDE_CONFIG_DIR/plugins/installed_plugins.json"',
    '    exit 0 ;;',
    `  "plugin details pensmith@pensmith") cat "${detailsFile}"; exit 0 ;;`,
    'esac',
  ];
  writeFileSync(
    path.join(bin, 'claude'),
    [
      '#!/bin/sh',
      ...(details === undefined ? [] : installing),
      '[ "$1 $2" = "plugin validate" ] || { echo "stand-in claude: only plugin validate is supported" >&2; exit 1; }',
      // The smoke writes the release tree out as its throwaway marketplace's plugin/.
      `case "$3" in */marketplace/plugin) ${validating} ;; esac`,
      'exit 0',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env['PATH'] ?? ''}`, TMPDIR: tmp, TMP: tmp, TEMP: tmp };
  const r = spawnSync(process.execPath, [SMOKE], { cwd: repoRoot, env, encoding: 'utf8', timeout: 120_000 });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

test('the smoke checks the release tree for bin/ files, and this build has none', POSIX_ONLY, (t) => {
  const r = runSmoke(t);
  assert.match(r.stdout, /^ok {3}no bin entries in the release tree$/m, r.stdout + r.stderr);
  // The stand-in installs nothing, so the smoke stops at its next step.
  assert.match(r.stderr, /^FAIL claude plugin marketplace add /m, r.stdout + r.stderr);
  assert.equal(r.status, 1);
});

test('the smoke fails on a file in the release tree\'s bin/ that the validator does not list', POSIX_ONLY, (t) => {
  // payloadTree() refuses a payload file in a top-level bin/, in any letter
  // case, so no build puts one in the tree. The stand-in adds the file to the
  // written-out tree itself and lists nothing, as a Claude Code older than
  // the pinned one lists nothing for Bin/: the smoke's own look at the tree
  // is what must find it.
  const r = runSmoke(t, 'mkdir "$3/Bin" && : > "$3/Bin/tool"');
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^FAIL no bin entries in the release tree\nBin\/tool$/m, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok {3}the plugin directory would not refuse the release tree$/m, 'the smoke must get as far as the bin check');
  assert.doesNotMatch(r.stdout + r.stderr, /marketplace add/, 'the smoke must stop at the bin check');
});

test('the smoke accepts what Claude Code lists for this plugin: one skill, one agent, a hook on each event of hooks.json, no MCP server', POSIX_ONLY, (t) => {
  const r = runSmoke(t, ':', DETAILS);
  const said = r.stdout + r.stderr;
  for (const passed of [
    'exactly 1 skill',
    'exactly 1 agent (worker)',
    'hooks on SessionStart, PreToolUse, UserPromptExpansion, PostToolUse and on no other event',
    'no MCP servers',
    // Run for real on the tree the stand-in named as installed.
    'the installed skill\'s command prints the version',
    'installed scripts/pensmith --version',
    'installed scripts/pensmith --version by a relative path with CDPATH set',
    'the installed guard denies a write under .paper/',
    'the installed skill has its five reference files',
    'the installed guard approves a Read of a reference file',
  ]) {
    assert.ok(r.stdout.split('\n').includes(`ok   ${passed}`), `the smoke did not pass "${passed}":\n${said}`);
  }
  // The stand-in refuses the install from a git source, so the smoke stops there.
  assert.match(r.stderr, /^FAIL claude plugin install pensmith@pensmith with a git source/m, said);
  assert.equal(r.status, 1);
});

test('the smoke fails when a rule of the installed skill is for another command than the one the skill runs, is as wide as the command or has a wildcard or a parenthesis inside its words, or the rules are one line of text', POSIX_ONLY, (t) => {
  // The release tree's skill is rewritten while the stand-in validates it, as the bin/ test adds its file: the smoke reads the rules of the
  // skill it then installs. A second rule for another script approves a command the skill's text never tells Claude to run; a rule for the command
  // with any arguments approves every pensmith command, not the loop's, and so does one with a wildcard between its words (`a * b`) or a parenthesis in
  // them (`a (b)`), which is not one step; the old single line of rules is a form Claude Code reads as one rule and
  // the tests no longer read at all.
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-smoke-rewrite-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rewrite = path.join(dir, 'rewrite.mjs');
  writeFileSync(rewrite, [
    "import { readFileSync, writeFileSync } from 'node:fs';",
    "const file = `${process.argv[2]}/skills/pensmith/SKILL.md`;",
    "const text = readFileSync(file, 'utf8');",
    "const rules = /allowed-tools:\\n(  - .*\\n)+/;",
    "const other = '  - Bash(node \"${CLAUDE_PLUGIN_ROOT}/dist/other.mjs\" status)\\n';",
    "const wide = '  - Bash(node \"${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs\" *)\\n';",
    "const nested = '  - Bash(node \"${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs\" a (b))\\n';",
    "const inner = '  - Bash(node \"${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs\" a * b)\\n';",
    "const oneLine = 'allowed-tools: Bash(node \"${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs\" *)\\n';",
    "const changed = {",
    "  other: text.replace('allowed-tools:\\n', `allowed-tools:\\n${other}`),",
    "  wide: text.replace(rules, `allowed-tools:\\n${wide}`),",
    "  nested: text.replace(rules, `allowed-tools:\\n${nested}`),",
    "  inner: text.replace(rules, `allowed-tools:\\n${inner}`),",
    "  'one-line': text.replace(rules, oneLine),",
    "}[process.argv[3]];",
    "if (changed === text) throw new Error('the skill has no allowed-tools list to rewrite');",
    'writeFileSync(file, changed);',
    '',
  ].join('\n'));
  for (const how of ['other', 'wide', 'nested', 'inner', 'one-line']) {
    const r = runSmoke(t, `node "${rewrite}" "$3" ${how}`, DETAILS);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /^FAIL the installed skill's command prints the version: every allowed-tools rule is for the one command the skill runs$/m, `${how}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, /^ok {3}exactly 1 skill$/m, 'the smoke must get as far as the skill check');
  }
});

test('the smoke fails when the installed shim runs another tree by a relative path while CDPATH names one', POSIX_ONLY, (t) => {
  // `cd` looks a relative path up through CDPATH, so a shim that does not unset it can land in another tree that has the same layout. The release
  // tree's shim is rewritten while the stand-in validates it: it keeps its `cd`, drops the `unset CDPATH` and has `cd` print nothing, so a CDPATH that
  // names the installed tree itself still gets the right one. Only a CDPATH that names another tree, with its own dist/pensmith.mjs, shows it.
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-smoke-shim-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rewrite = path.join(dir, 'rewrite.mjs');
  writeFileSync(rewrite, [
    "import { readFileSync, writeFileSync } from 'node:fs';",
    'const file = `${process.argv[2]}/scripts/pensmith`;',
    "const text = readFileSync(file, 'utf8')",
    "  .replace(/^unset CDPATH\\n/m, '')",
    "  .replace('/..\" && pwd -P)', '/..\" >/dev/null && pwd -P)');",
    "if (/^unset CDPATH$/m.test(text) || !text.includes('>/dev/null && pwd -P)')) throw new Error('the shim is not the one this test rewrites');",
    'writeFileSync(file, text);',
    '',
  ].join('\n'));
  const r = runSmoke(t, `node "${rewrite}" "$3"`, DETAILS);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^FAIL installed scripts\/pensmith --version by a relative path with CDPATH set\ndecoy$/m, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok {3}installed scripts\/pensmith --version$/m, 'the rewritten shim must run its own tree when nothing is set');
});

test('the smoke names a skill whose frontmatter is not YAML, or holds nothing, as one that does not parse, in the detail it prints with the failure', POSIX_ONLY, (t) => {
  // The failure is the same check as for a wrong rule; what differs is the line under it, which is what a person reading a failed release looks at: the
  // message as one JSON string that starts with the reason, not the YAML error cut loose, and not the skill's first lines as if nothing had been read.
  const dir = mkdtempSync(path.join(tmpdir(), 'pensmith-smoke-frontmatter-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rewrite = path.join(dir, 'rewrite.mjs');
  writeFileSync(rewrite, [
    "import { writeFileSync } from 'node:fs';",
    'const frontmatter = {',
    "  'not-yaml': 'allowed-tools: [unclosed\\nname: x',",
    "  empty: '',",
    '}[process.argv[3]];',
    "writeFileSync(`${process.argv[2]}/skills/pensmith/SKILL.md`, `---\\n${frontmatter}\\n---\\nbody\\n`);",
    '',
  ].join('\n'));
  for (const how of ['not-yaml', 'empty']) {
    const r = runSmoke(t, `node "${rewrite}" "$3" ${how}`, DETAILS);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /^FAIL the installed skill's command prints the version: every allowed-tools rule is for the one command the skill runs\n"the frontmatter does not parse: /m, `${how}: ${r.stdout}${r.stderr}`);
  }
});

test('the smoke fails when the installed plugin has no agent, or another one', POSIX_ONLY, (t) => {
  for (const line of ['  Agents (0)', '  Agents (1)  drafter', '  Agents (2)  worker, drafter']) {
    const r = runSmoke(t, ':', DETAILS.replace('  Agents (1)  worker', line));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /^FAIL exactly 1 agent \(worker\)$/m, r.stdout + r.stderr);
    assert.match(r.stdout, /^ok {3}exactly 1 skill$/m, 'the smoke must get as far as the agent check');
  }
});

test('the smoke fails when the installed skill lacks a reference file, or has one more', POSIX_ONLY, (t) => {
  for (const change of ['rm "$3/skills/pensmith/reference/gates.md"', ': > "$3/skills/pensmith/reference/extra.md"']) {
    const r = runSmoke(t, change, DETAILS);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /^FAIL the installed skill has its five reference files$/m, r.stdout + r.stderr);
    assert.match(r.stdout, /^ok {3}the installed guard denies a write under \.paper\/$/m, 'the smoke must get as far as the reference check');
  }
});

test('the smoke fails when the installed guard does not approve a Read of a reference file', POSIX_ONLY, (t) => {
  // The guard of the written-out tree is replaced by one that refuses a Write, as the real one does, and says nothing of a Read.
  const change = [
    'cat > "$3/dist/guard.mjs" <<\'STUB\'',
    'let input = "";',
    'process.stdin.on("data", (d) => (input += d));',
    'process.stdin.on("end", () => { if (input.includes(\'"Write"\')) console.log(JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } })); });',
    'STUB',
    '',
  ].join('\n');
  const r = runSmoke(t, change, DETAILS);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /^FAIL the installed guard approves a Read of a reference file$/m, r.stdout + r.stderr);
  assert.match(r.stdout, /^ok {3}the installed skill has its five reference files$/m);
});

test('the smoke fails when Claude Code loaded a hook on fewer events than hooks.json names, or on another one', POSIX_ONLY, (t) => {
  for (const line of ['  Hooks (1)  SessionStart', '  Hooks (2)  SessionStart, PostToolUse', '  Hooks (2)  SessionStart, PreToolUse', '  Hooks (3)  SessionStart, PreToolUse, PostToolUse', '  Hooks (5)  SessionStart, PreToolUse, PostToolUse, UserPromptExpansion, Stop', '  Hooks (0)']) {
    const r = runSmoke(t, ':', DETAILS.replace(/^ {2}Hooks \(4\).*$/m, line));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /^FAIL hooks on SessionStart, PreToolUse, UserPromptExpansion, PostToolUse and on no other event$/m, r.stdout + r.stderr);
    assert.match(r.stdout, /^ok {3}exactly 1 agent \(worker\)$/m, 'the smoke must get as far as the hook check');
  }
});
