import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { PLUMBING_VERBS, UX02_VERBS } from '../bin/lib/verbs.js';
import { command } from '../bin/pensmith.js';

// WR-03 + WR-06 (cross-AI review): derived from the single source of truth
// (bin/lib/verbs.ts), not a local copy. ARCH-01 below also introspects the
// runtime command.subCommands instead of regex-scanning bin/pensmith.ts.
const EXPECTED_VERBS = [...UX02_VERBS].sort();

// W4: closed vocabulary for ARCH-03 `required:` tokens.
// Workflows that need nothing emit `(none required)`.
const ALLOWED_REQUIRED_TOKENS = [
  'Task',
  'AskUserQuestion',
  'Pandoc',
  'Zotero MCP',
  'humanizer skill',
  '(none required)',
  // MCP tools are matched by the prefix `MCP ` — see vocabulary check below.
];

test('ARCH-01 / UX-02: workflows/ contains exactly one markdown body per verb (18)', () => {
  assert.ok(existsSync('workflows'), 'workflows/ directory missing');
  const files = readdirSync('workflows').filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(
    files.map((f) => f.replace(/\.md$/, '')),
    EXPECTED_VERBS,
    `workflows/ files must equal the canonical verb list`,
  );
});

test('ARCH-03: every workflow body has a <capability_check> block with required + degrade lists', () => {
  for (const verb of EXPECTED_VERBS) {
    const src = readFileSync(`workflows/${verb}.md`, 'utf8');
    assert.match(src, /<capability_check>[\s\S]+?<\/capability_check>/, `${verb}.md: missing <capability_check>`);
    assert.match(src, /required:\s*\n/, `${verb}.md: <capability_check> must have a required: list`);
    assert.match(src, /degrade_if_missing:\s*\n/, `${verb}.md: <capability_check> must have a degrade_if_missing: list`);
  }
});

test('ARCH-03 W4: every required: token is in the closed Phase 2 vocabulary', () => {
  for (const verb of EXPECTED_VERBS) {
    const src = readFileSync(`workflows/${verb}.md`, 'utf8');
    const blockMatch = src.match(/<capability_check>([\s\S]+?)<\/capability_check>/);
    assert.ok(blockMatch, `${verb}.md: <capability_check> not found`);
    const blockInner = blockMatch[1] ?? '';
    const required = blockInner.match(/required:\s*\n([\s\S]*?)\n\s*degrade_if_missing:/);
    assert.ok(required, `${verb}.md: required: section not parseable`);
    const requiredSection = required[1] ?? '';
    const tokens = requiredSection
      .split('\n')
      .map((l) => l.replace(/^\s*-\s*/, '').trim())
      .filter((l) => l.length > 0);
    for (const tok of tokens) {
      const ok = ALLOWED_REQUIRED_TOKENS.includes(tok) || /^MCP\s+\S+/.test(tok);
      assert.ok(ok, `${verb}.md: required: token '${tok}' is not in the W4 closed vocabulary {Task, AskUserQuestion, MCP <name>, Pandoc, Zotero MCP, humanizer skill, (none required)}`);
    }
  }
});

test('ARCH-01: workflow filenames are bijective with dispatcher verbs (runtime introspection)', () => {
  // WR-06: introspect the actual citty CommandDef instead of regex-scanning
  // bin/pensmith.ts source. command.subCommands is the live dispatcher map;
  // its keys are the verbs the user can actually invoke. Failure here means
  // a workflow file has no matching subCommand at runtime (or vice versa),
  // regardless of how the dispatcher source happens to be formatted.
  // The dispatcher also registers the plumbing commands, which the session's
  // loop runs and no person types: they have no workflow file.
  const subCommands = command.subCommands as Record<string, unknown>;
  const registered = Object.keys(subCommands).sort();
  assert.deepEqual(registered, [...UX02_VERBS, ...PLUMBING_VERBS].sort(), 'the dispatcher registers the user verbs and the plumbing commands, and nothing else');
  const dispatcherVerbs = registered.filter((v) => !(PLUMBING_VERBS as readonly string[]).includes(v));
  const fileVerbs = readdirSync('workflows')
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.replace(/\.md$/, ''))
    .sort();
  assert.deepEqual(
    fileVerbs,
    dispatcherVerbs,
    `workflow files and dispatcher subCommands must be bijective (ARCH-01) — files: ${JSON.stringify(fileVerbs)}, dispatcher: ${JSON.stringify(dispatcherVerbs)}`,
  );
});
