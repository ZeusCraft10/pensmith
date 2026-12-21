// tests/lib/skill.ts — the plugin's one skill, read as Claude is given it.
//
// The plugin keeps no file in a top-level bin/ (claude.ai refuses a plugin
// that has one), so no `pensmith` command is on the Bash tool's PATH. The
// skill runs the bundled CLI by path instead, in one spelling
// (scripts/skill-command.mjs), which it writes out once and then abbreviates
// as `pensmith <verb>`: the skill's own words say that the abbreviation is that
// command and never a bare `pensmith`. Not a test file (the runner collects
// only *.test.ts).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { SKILL_COMMAND } from '../../scripts/skill-command.mjs';

const SKILL_PATH = fileURLToPath(new URL('../../plugin/skills/pensmith/SKILL.md', import.meta.url));

// The one spelling the skill runs the CLI by, the variable Claude Code
// replaces with the plugin's install path, the allow rule built from them and
// the way an install path is put in: one set of constants for the skill's tests
// and the plugin smoke.
export { PLUGIN_ROOT_VARIABLE, SKILL_ALLOW_RULE, SKILL_COMMAND, withInstallPath } from '../../scripts/skill-command.mjs';

interface Skill {
  data: Record<string, unknown>;
  body: string;
}

/** The fences SKILL.md is read with: either line end, and the file may end at the closing `---`. */
const FENCES = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

/**
 * The fences as the plugin's agent file must write them: LF line ends, and a
 * closing `---` alone on its line. CRLF, `----` and `--- ` do not match.
 */
export const EXACT_FENCES = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;

/**
 * The frontmatter and the body of `md`, one of the plugin's hand-written
 * Markdown files (`what` names it in a failure, and `fences` is the pattern
 * that splits it). A strict parse, not the engine's error-tolerant
 * frontmatter reader: invalid YAML in a shipped skill or agent must fail the
 * test, because Claude Code rejects or skips the file.
 */
export function parseFrontmatter(md: string, what = 'SKILL.md', fences: RegExp = FENCES): Skill {
  const m = fences.exec(md);
  assert.ok(m, `${what} must start with YAML frontmatter`);
  const data = (parseYaml(m[1]!) ?? {}) as Record<string, unknown>;
  assert.ok(Object.keys(data).length > 0, `${what} frontmatter must not be empty`);
  return { data, body: m[2]! };
}

export const readSkill = (): Skill => parseFrontmatter(readFileSync(SKILL_PATH, 'utf8'));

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

/** How the skill writes the command in the text that follows its one full spelling: `pensmith <verb>` stands for the command and then the verb. */
export const SHORTHAND = 'pensmith';

/**
 * What follows the engine command in each code span of `body` that runs it,
 * in either spelling (the command's full path, or `pensmith` as the skill
 * abbreviates it): the verb and its arguments. `body` is the shipped skill's
 * unless given.
 */
export function skillCommands(body: string = readSkill().body): string[] {
  const after = (span: string, command: string): string | null =>
    span === command ? '' : span.startsWith(`${command} `) ? span.slice(command.length).trim() : null;
  return codeSpans(body)
    .map((s) => after(s, SKILL_COMMAND) ?? after(s, SHORTHAND))
    .filter((s): s is string => s !== null);
}

/**
 * The verbs of the commands the skill shows: the first word after the
 * command. A placeholder (`pensmith <verb> <args>`) or a flag names none.
 */
export const skillVerbs = (body?: string): Set<string> =>
  new Set(skillCommands(body).map((a) => a.split(/\s+/)[0]!).filter((w) => /^[a-z]/.test(w)));

/**
 * The table of what the skill runs after each type of action: the rows of the
 * table headed `Action | What you do | Then you run`, as the type of action to
 * the engine command's arguments (the last cell's code span without
 * `pensmith`), or null where the cell says `nothing`.
 */
export function followUpTable(body: string = readSkill().body): Record<string, string | null> {
  const lines = body.split(/\r?\n/);
  const at = lines.findIndex((l) => /^\|\s*Action\s*\|\s*What you do\s*\|\s*Then you run\s*\|\s*$/.test(l));
  assert.ok(at >= 0, 'SKILL.md has the table of what to run after each action (Action | What you do | Then you run)');
  const rows: Record<string, string | null> = {};
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|')) break;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    assert.equal(cells.length, 3, `a row of the follow-up table has three cells: ${line}`);
    const type = /^`(\w+)`$/.exec(cells[0]!)?.[1];
    assert.ok(type, `the first cell of a follow-up row names a type of action in a code span: ${line}`);
    assert.ok(!(type in rows), `the follow-up table gives ${type} twice`);
    const last = cells[2]!;
    const command = /^`pensmith ([^`]+)`$/.exec(last)?.[1];
    assert.ok(command !== undefined || /^nothing$/i.test(last), `the last cell of the ${type} row is a pensmith command in a code span, or "nothing": ${last}`);
    rows[type] = command ?? null;
  }
  return rows;
}

/**
 * How the skill writes the option the user chose in the command that answers a
 * question: the example command it shows (one option, in single quotes) and
 * the spelling it gives for an apostrophe inside the quotes. Both are read from
 * the skill's own code spans, so a skill that stops saying how fails the
 * tests that build the command from it.
 */
export function gateLabelRule(body: string = readSkill().body): { example: string; apostrophe: string } {
  const spans = codeSpans(body);
  const example = spans.find((s) => /^pensmith gate answer <ref> '[^']+'$/.test(s));
  assert.ok(example, "SKILL.md shows the command that answers a question with the option as one argument in single quotes, as `pensmith gate answer <ref> 'Keep recommended'`");
  const apostrophe = spans.find((s) => s === "'\\''");
  assert.ok(apostrophe, "SKILL.md spells an apostrophe inside the quotes as `'\\''`");
  return { example, apostrophe };
}

/** The command line, as text, that the skill writes to answer the question `ref` with the option `label`: its example with the ref and the label put in. */
export function gateAnswerText(ref: string, label: string, body?: string): string {
  const { example, apostrophe } = gateLabelRule(body);
  return example.replace('<ref>', () => ref).replace(/'[^']+'$/, () => `'${label.split("'").join(apostrophe)}'`);
}

/** The arguments a POSIX shell makes of `text` (what follows the command's name), by running it as the argument words of `printf`. */
export function shellSplit(text: string): string[] {
  const out = execFileSync('sh', ['-c', `printf '%s\\000' ${text}`], { encoding: 'utf8' });
  return out.split('\0').slice(0, -1);
}

/**
 * The arguments of `args`, a command the skill runs, as the shell hands them to
 * the engine: an answer to a question (`gate answer <ref> <label>`) is written
 * as text the way the skill says and split by a shell, and anything else is
 * as it is.
 */
export function throughTheShell(args: string[], body?: string): string[] {
  if (args.length !== 4 || args[0] !== 'gate' || args[1] !== 'answer') return args;
  return shellSplit(gateAnswerText(args[2]!, args[3]!, body).slice(`${SHORTHAND} `.length));
}
