// tests/reference-files.test.ts
//
// The skill's reference files: procedure detail Claude reads when it needs it,
// in plugin/skills/pensmith/reference/. SKILL.md links them and holds the
// loop; they replaced the per-verb notes in workflows/.
//
// Claude Code puts the install path in for the plugin root variable only in
// SKILL.md's own text, so a command written in a reference file would not run.
// The files name a verb in words and leave its spelling to SKILL.md.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STOP_REASONS, ActionSchema } from '../bin/lib/actions/types.js';
import { ROLE_NAMES } from '../bin/lib/actions/roles.js';
import { GATE_NAMES, GATE_LABELS } from '../bin/lib/gates.js';
import { PLUMBING_VERBS, UX02_VERBS } from '../bin/lib/verbs.js';
import { ATTENTION_CODES } from '../bin/lib/router.js';
import { codeSpans, readSkill, section, PLUGIN_ROOT_VARIABLE } from './lib/skill.js';

const repo = fileURLToPath(new URL('..', import.meta.url));
const FOLDER = path.join(repo, 'plugin', 'skills', 'pensmith', 'reference');
const NAMES = ['agents.md', 'gates.md', 'revise.md', 'sketch.md', 'troubleshooting.md'];
const read = (name: string): string => readFileSync(path.join(FOLDER, name), 'utf8');

const VERBS: readonly string[] = [...UX02_VERBS, ...PLUMBING_VERBS];

test('the reference folder holds the five files and nothing else', () => {
  assert.deepEqual(readdirSync(FOLDER).sort(), NAMES);
});

test('the per-verb notes and the empty root agents folder are gone', () => {
  assert.ok(!existsSync(path.join(repo, 'workflows')), 'workflows/ is replaced by the reference files');
  assert.ok(!existsSync(path.join(repo, 'agents')), 'the plugin\'s agents are in plugin/agents');
});

test('SKILL.md links every reference file by its path in the plugin, and no other, and says the hook lets Claude read them', () => {
  const { body } = readSkill();
  for (const name of NAMES) {
    assert.ok(body.includes(`${PLUGIN_ROOT_VARIABLE}/skills/pensmith/reference/${name}`), `SKILL.md does not link ${name}`);
  }
  const linked = [...body.matchAll(/reference\/([\w.-]+\.md)/g)].map((m) => m[1]!);
  assert.deepEqual([...new Set(linked)].sort(), NAMES);
  assert.match(section(body, 'Reference files').replace(/\s+/g, ' '), /guard hook approves your Read of (them|these files)/i);
});

test('no reference file holds a runnable command, a flag or the plugin root variable', () => {
  const invocation = new RegExp(`\\bpensmith\\s+(${VERBS.join('|')})\\b`);
  for (const name of NAMES) {
    const text = read(name);
    assert.doesNotMatch(text, /CLAUDE_|\$\{|\$CLAUDE/, `${name}: a variable is not replaced in a reference file`);
    assert.doesNotMatch(text, /pensmith\.mjs|\bnode\s+"/, `${name}: the engine command is spelled in SKILL.md only`);
    assert.doesNotMatch(text, /^\s*(```|~~~)/m, `${name}: no code block`);
    assert.doesNotMatch(text, /(^|[\s`("'])--[a-z]/m, `${name}: no flag, which only a command takes`);
    assert.doesNotMatch(text, invocation, `${name}: a verb is named in words, not as a command`);
  }
});

test('every command word a reference file sets as code is a verb the CLI has, or a word of the action stream', () => {
  const actionTypes = ActionSchema.options.map((o) => o.shape.type.value as string);
  // Fields of what `next --json` and a gate print, and the values of `capture`, which the files explain.
  const fields = ['ask', 'deny', 'action', 'parallel', 'id', 'ref', 'then', 'show', 'capture', 'reason', 'code', 'message', 'hook', 'model_attested', 'user_can'];
  const known = new Set<string>([...VERBS, ...actionTypes, ...STOP_REASONS, ...ROLE_NAMES, ...GATE_NAMES, ...fields]);
  // The stop codes of the troubleshooting table are held to the engine's by the next test.
  for (const [, code] of read('troubleshooting.md').matchAll(/^\| `([a-z_]+)` \|/gm)) known.add(code!);
  for (const name of NAMES) {
    for (const span of codeSpans(read(name), name)) {
      // A span with a capital, a digit, a dot, a slash or an underscore is a file, a field, a verdict or a code.
      if (!/^[a-z][a-z_ -]*$/.test(span)) continue;
      const [word, ...rest] = span.split(' ');
      if (span === 'gate answer' || span === 'claude -p') continue;
      assert.ok(known.has(word!) && rest.length === 0, `${name}: \`${span}\` is not a verb or a word of the stream`);
    }
  }
});

test('every stop code the troubleshooting file lists is one the engine gives, and every attention code is listed', () => {
  const sources = ['bin/lib/router.ts', 'bin/lib/actions/resolve.ts', 'bin/lib/actions/attention.ts',
    'bin/lib/actions/roles.ts', 'bin/lib/planner-request.ts', 'bin/lib/drafter-request.ts', 'bin/lib/outline-request.ts']
    .map((f) => readFileSync(path.join(repo, f), 'utf8')).join('\n');
  const codes = [...read('troubleshooting.md').matchAll(/^\| `([a-z][a-z0-9_]*_[a-z0-9_]+|exported)` \|/gm)].map((m) => m[1]!);
  assert.ok(codes.length >= 20, `the file lists the stop codes, found ${codes.length}`);
  for (const code of codes) assert.ok(sources.includes(`'${code}'`), `no stop has the code ${code}`);
  for (const code of ATTENTION_CODES) assert.ok(codes.includes(code), `the file has no row for the stop code ${code}`);
});

test('the gates file names each question\'s options as the engine words them', () => {
  const gates = read('gates.md');
  for (const [gate, labels] of Object.entries(GATE_LABELS)) {
    const row = gates.split('\n').find((l) => l.startsWith(`| \`${gate}\` |`)) ?? '';
    for (const label of labels) {
      assert.ok(row.includes(gate === 'research-scope' ? 'Scope' : label), `gates.md: the row of ${gate} lacks "${label}"`);
    }
  }
});

test('no statement of the old notes that was no longer true was carried over', () => {
  const stale: Array<[RegExp, string]> = [
    [/No LLM was invoked|per D-13/i, 'a verification footer that cites an old decision'],
    [/titleJW|authorJW/, 'the old row format of the verification table'],
    [/Pass 1 — Citation Integrity/, 'the old table headings'],
    [/wires the real MCP|MCP-backed Zotero/i, 'a Zotero client no code wires'],
    [/Task-parallel|smooth boundaries/i, 'boundary smoothing by parallel agents'],
    [/canonical user-facing verb is/i, 'the old naming note about intake'],
  ];
  for (const name of NAMES) {
    for (const [re, why] of stale) assert.doesNotMatch(read(name), re, `${name}: ${why}`);
  }
});
