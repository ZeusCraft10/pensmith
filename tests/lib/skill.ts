// tests/lib/skill.ts — the plugin's one skill, read as Claude is given it.
//
// The plugin keeps no file in a top-level bin/ (claude.ai refuses a plugin
// that has one), so no `pensmith` command is on the Bash tool's PATH. The
// skill runs the bundled CLI by path instead. Claude Code replaces
// ${CLAUDE_PLUGIN_ROOT} with the plugin's install path in the skill's text and
// in the Bash rules of its `allowed-tools`, and does not put the variable in
// the Bash tool's environment, so a command works only when it is written out
// in the one spelling the rule approves. Not a test file (the runner collects
// only *.test.ts).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const SKILL_PATH = fileURLToPath(new URL('../../plugin/skills/pensmith/SKILL.md', import.meta.url));

/** The variable Claude Code replaces with the plugin's install path. */
export const PLUGIN_ROOT_VARIABLE = '${CLAUDE_PLUGIN_ROOT}';

/**
 * The one spelling the skill runs the CLI by. The double quotes keep an
 * install path with a space in it one argument.
 */
export const SKILL_COMMAND = `node "${PLUGIN_ROOT_VARIABLE}/dist/pensmith.mjs"`;

interface Skill {
  data: Record<string, unknown>;
  body: string;
}

/**
 * A strict parse, not the engine's error-tolerant frontmatter reader: invalid
 * YAML in the shipped skill must fail the test, because Claude Code rejects it.
 */
function parseSkill(md: string): Skill {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(md);
  assert.ok(m, 'SKILL.md must start with YAML frontmatter');
  const data = (parseYaml(m[1]!) ?? {}) as Record<string, unknown>;
  assert.ok(Object.keys(data).length > 0, 'SKILL.md frontmatter must not be empty');
  return { data, body: m[2]! };
}

export const readSkill = (): Skill => parseSkill(readFileSync(SKILL_PATH, 'utf8'));

/**
 * The text of every code span and every line of a fenced code block in `md`.
 * A span must open and close on one line: Claude copies a command as it is
 * written, and a line break inside one would be copied too.
 */
export function codeSpans(md: string): string[] {
  const spans: string[] = [];
  let fenced = false;
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
    } else if (fenced) {
      if (line.trim()) spans.push(line.trim());
    } else {
      assert.equal((line.match(/`/g) ?? []).length % 2, 0, `a code span runs across a line break in SKILL.md: ${line}`);
      spans.push(...[...line.matchAll(/`([^`]+)`/g)].map((s) => s[1]!));
    }
  }
  assert.ok(!fenced, 'SKILL.md has a code fence that never closes');
  return spans;
}

/**
 * What follows the skill's command in each code span of `body` that runs it:
 * the verb and its arguments. `body` is the shipped skill's unless given.
 */
export function skillCommands(body: string = readSkill().body): string[] {
  return codeSpans(body)
    .filter((s) => s === SKILL_COMMAND || s.startsWith(`${SKILL_COMMAND} `))
    .map((s) => s.slice(SKILL_COMMAND.length).trim());
}

/** The verbs of the commands the skill shows: the first word after the command. */
export const skillVerbs = (body?: string): Set<string> =>
  new Set(skillCommands(body).map((a) => a.split(/\s+/)[0]!).filter(Boolean));
