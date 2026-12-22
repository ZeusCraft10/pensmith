// scripts/skill-command.mjs — the one spelling the plugin's skill runs the CLI by.
//
// The plugin keeps no file in a top-level bin/ (claude.ai refuses a plugin
// that has one), so no `pensmith` command is on the Bash tool's PATH and the
// skill runs the bundled CLI by path. Claude Code replaces ${CLAUDE_PLUGIN_ROOT}
// with the plugin's install path in the skill's text and in the Bash rules of
// its `allowed-tools`, and does not put the variable in the Bash tool's
// environment, so a command works only when it is written out in the one
// spelling the rules approve.
//
// A plain script so that the plugin smoke (scripts/plugin-smoke.mjs), the
// tier-1 end-to-end script (scripts/tier1-e2e.mjs) and the tests
// (tests/lib/skill.ts) read one constant, the one way the skill's `allowed-tools`
// are read and a rule is told to be for it, and the one way an install path is
// put in for the variable, and cannot drift apart.

import { createRequire } from 'node:module';
import path from 'node:path';

/** The variable Claude Code replaces with the plugin's install path. */
export const PLUGIN_ROOT_VARIABLE = '${CLAUDE_PLUGIN_ROOT}';

/** The command the skill runs, in the spelling its `allowed-tools` rules approve. The double quotes keep an install path with a space in it one argument. */
export const SKILL_COMMAND = `node "${PLUGIN_ROOT_VARIABLE}/dist/pensmith.mjs"`;

/** The `allowed-tools` value of the frontmatter of `skillText`, as YAML reads it; undefined where there is none. Throws where the frontmatter is not YAML, or holds nothing. */
export function skillAllowedRules(skillText) {
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(skillText);
  if (front === null) return undefined;
  // `yaml` is loaded here and not at the top of the file: scripts/tier1-e2e.mjs imports this file for the command alone, and is run by hand where nothing
  // may be installed, to check a recording it was given.
  const { parse: parseYaml } = createRequire(import.meta.url)('yaml');
  return parseYaml(front[1])['allowed-tools'];
}

/**
 * The words of `rule`, a rule of the skill's `allowed-tools` for the one command and a step of it (`submit *` or `status`, with the trailing " *" left
 * off), or null where the rule is for anything else: another script, the whole command with no words (`Bash(<command> *)`), or no Bash rule at all.
 */
export function ruleWords(rule) {
  const prefix = `Bash(${SKILL_COMMAND} `;
  if (typeof rule !== 'string' || !rule.startsWith(prefix) || !rule.endsWith(')')) return null;
  const words = rule.slice(prefix.length, -1).replace(/ \*$/, '');
  return /^[^*()]+$/.test(words) ? words : null;
}

/** Whether `rule` (see ruleWords) ends in " *", so that it approves its command followed by arguments and not only the command alone. */
export const ruleTakesArguments = (rule) => ruleWords(rule) !== null && rule.endsWith(' *)');

/** `text` as Claude Code runs it: the install path, with forward slashes on Windows too, put in for ${CLAUDE_PLUGIN_ROOT}. */
export const withInstallPath = (text, installPath) => text.replaceAll(PLUGIN_ROOT_VARIABLE, installPath.split(path.sep).join('/'));
