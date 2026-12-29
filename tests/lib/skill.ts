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
import { SKILL_COMMAND, skillAllowedRules } from '../../scripts/skill-command.mjs';

const SKILL_PATH = fileURLToPath(new URL('../../plugin/skills/pensmith/SKILL.md', import.meta.url));

// The one spelling the skill runs the CLI by, the variable Claude Code
// replaces with the plugin's install path, the way an install path is put in
// and the way a rule of allowed-tools is told to be for that command: one set
// for the skill's tests and the plugin smoke.
export { PLUGIN_ROOT_VARIABLE, ruleTakesArguments, ruleWords, SKILL_COMMAND, withInstallPath } from '../../scripts/skill-command.mjs';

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
 * The rules of the skill's `allowed-tools`, one string each. They are a YAML
 * list, one rule to a line: a rule cannot say "with no option", so each
 * command the skill pre-approves is a rule of its own, and a one-line string
 * of rules is refused here because it could hide a wider one.
 */
export function allowedRules(): string[] {
  const rules = skillAllowedRules(readFileSync(SKILL_PATH, 'utf8'));
  assert.ok(Array.isArray(rules) && rules.length > 0, 'allowed-tools is a YAML list of rules, one to a line');
  assert.ok(rules.every((r) => typeof r === 'string'), 'every rule of allowed-tools is a string');
  return rules as string[];
}

/**
 * The commands a shell would run for `command`: split at an operator that is
 * not inside quotes (`&&`, `||`, `;`, `|`, `&` or a line break). Null where the
 * command has a substitution or a redirection outside quotes, which no rule
 * of the skill is read as approving.
 */
function simpleCommands(command: string): string[] | null {
  const parts: string[] = [];
  let part = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (quote !== null) {
      // A substitution still runs inside double quotes.
      if (quote === '"' && (c === '`' || (c === '$' && command[i + 1] === '('))) return null;
      if (c === '\\' && quote === '"') part += c + (command[++i] ?? '');
      else {
        part += c;
        if (c === quote) quote = null;
      }
    } else if (c === '"' || c === "'") {
      quote = c;
      part += c;
    } else if (c === '`' || c === '<' || c === '>' || (c === '$' && command[i + 1] === '(')) {
      return null;
    } else if (c === ';' || c === '|' || c === '&' || c === '\n') {
      if (part.trim()) parts.push(part.trim());
      part = '';
    } else {
      part += c;
    }
  }
  if (quote !== null) return null;
  if (part.trim()) parts.push(part.trim());
  return parts;
}

/**
 * Whether `rule`, a Bash rule of `allowed-tools`, approves `command`, as
 * Claude Code's documentation says it matches: a rule with no wildcard
 * approves exactly that command, and a trailing ` *` approves its words alone
 * or followed by a space and anything more. A command that joins others with
 * an operator is approved only if every one of them is (`safe *` does not
 * approve `safe && other`), and one with a substitution or a redirection is
 * not approved. This is the documented matching, held in code here, not
 * Claude Code itself: the live check is the behaviour.
 */
export function ruleApproves(rule: string, command: string): boolean {
  const pattern = /^Bash\(([\s\S]*)\)$/.exec(rule)?.[1];
  assert.ok(pattern !== undefined, `a Bash rule, as Bash(<command>): ${rule}`);
  const parts = simpleCommands(command);
  if (parts === null || parts.length === 0) return false;
  const matches = (part: string): boolean => {
    if (!pattern.includes('*')) return part === pattern;
    const words = pattern.endsWith(' *') ? pattern.slice(0, -2) : null;
    if (words !== null && !words.includes('*')) return part === words || part.startsWith(`${words} `);
    return new RegExp(`^${pattern.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`).test(part);
  };
  return parts.every(matches);
}

/** Whether any of `rules` (the skill's own unless given) approves the skill's command followed by `words`. */
export const skillApproves = (words: string, rules: string[] = allowedRules()): boolean => rules.some((r) => ruleApproves(r, `${SKILL_COMMAND} ${words}`));

/** The sentence of `prose` (whitespace made single) that says a command runs "without asking the user for permission", or '' where none does. */
export const permissionPromise = (prose: string): string => /[^.]*\bwithout asking the user for permission\b[^.]*\./.exec(prose)?.[0] ?? '';

/** The section of `md` under `## <heading>`, up to the next `## ` heading. */
export function section(md: string, heading: string): string {
  const start = md.indexOf(`\n## ${heading}\n`);
  assert.ok(start >= 0, `the document must have a "## ${heading}" section`);
  const rest = md.slice(start + 1);
  const end = rest.indexOf('\n## ', 1);
  return end < 0 ? rest : rest.slice(0, end);
}

/**
 * The text of every code span and every line of a fenced code block in `md`.
 * A span must open and close on one line: Claude copies a command as it is
 * written, and a line break inside one would be copied too.
 */
export function codeSpans(md: string, what = 'SKILL.md'): string[] {
  const spans: string[] = [];
  let fenced = false;
  for (const line of md.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      fenced = !fenced;
    } else if (fenced) {
      if (line.trim()) spans.push(line.trim());
    } else {
      assert.equal((line.match(/`/g) ?? []).length % 2, 0, `a code span runs across a line break in ${what}: ${line}`);
      spans.push(...[...line.matchAll(/`([^`]+)`/g)].map((s) => s[1]!));
    }
  }
  assert.ok(!fenced, `${what} has a code fence that never closes`);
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
 * The table of what the skill does before it runs an action's words: the rows
 * of the table headed `Action | What you do first`, as the type of action to
 * the last cell.
 */
export function actionTable(body: string = readSkill().body): Record<string, string> {
  const lines = body.split(/\r?\n/);
  const at = lines.findIndex((l) => /^\|\s*Action\s*\|\s*What you do first\s*\|\s*$/.test(l));
  assert.ok(at >= 0, 'SKILL.md has the table of what to do for each action (Action | What you do first)');
  const rows: Record<string, string> = {};
  for (const line of lines.slice(at + 2)) {
    if (!line.startsWith('|')) break;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    assert.equal(cells.length, 2, `a row of the action table has two cells: ${line}`);
    const type = /^`(\w+)`$/.exec(cells[0]!)?.[1];
    assert.ok(type, `the first cell of a row names a type of action in a code span: ${line}`);
    assert.ok(!(type in rows), `the action table gives ${type} twice`);
    rows[type] = cells[1]!;
  }
  return rows;
}

const GATES_PATH = fileURLToPath(new URL('../../plugin/skills/pensmith/reference/gates.md', import.meta.url));

/** The text of reference/gates.md. */
export const readGates = (): string => readFileSync(GATES_PATH, 'utf8');

/** The heading of reference/gates.md under which the label of an option is spelled. */
export const LABEL_HEADING = 'Where no hook recorded the answer';

/**
 * The command line, as text, that the skill writes to answer the question
 * `ref` with the option `label` where no hook recorded the answer: the words
 * of the action's `then` and after them the example of reference/gates.md (one
 * option, in single quotes) with the label put in, and an apostrophe in it
 * spelled as that file spells it. Both are read from the file's own code
 * spans, so a file that stops saying how fails the tests that build the
 * command from it.
 */
export function gateAnswerText(ref: string, label: string): string {
  const spans = codeSpans(section(readGates(), LABEL_HEADING), 'gates.md');
  const example = spans.find((s) => /^<then> '[^']+'$/.test(s));
  assert.ok(example, 'gates.md shows the option after the words of `then` as one argument in single quotes, as `<then> \'Keep recommended\'`');
  assert.ok(spans.includes("'\\''"), "gates.md spells an apostrophe inside the quotes as `'\\''`");
  const words = example.replace('<then>', () => `gate answer ${ref}`).replace(/'[^']+'$/, () => `'${label.split("'").join("'\\''")}'`);
  return `${SHORTHAND} ${words}`;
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
export function throughTheShell(args: string[]): string[] {
  if (args.length !== 4 || args[0] !== 'gate' || args[1] !== 'answer') return args;
  const text = gateAnswerText(args[2]!, args[3]!);
  // A POSIX shell is not assumed on a Windows runner: the text the skill writes is still checked there.
  if (process.platform === 'win32') return args;
  return shellSplit(text.slice(`${SHORTHAND} `.length));
}
