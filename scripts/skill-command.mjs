// scripts/skill-command.mjs — the one spelling the plugin's skill runs the CLI by.
//
// The plugin keeps no file in a top-level bin/ (claude.ai refuses a plugin
// that has one), so no `pensmith` command is on the Bash tool's PATH and the
// skill runs the bundled CLI by path. Claude Code replaces ${CLAUDE_PLUGIN_ROOT}
// with the plugin's install path in the skill's text and in the Bash rules of
// its `allowed-tools`, and does not put the variable in the Bash tool's
// environment, so a command works only when it is written out in the one
// spelling the rule approves.
//
// A plain script so that the plugin smoke (scripts/plugin-smoke.mjs), the
// tier-1 end-to-end script (scripts/tier1-e2e.mjs) and the tests
// (tests/lib/skill.ts) read one constant and cannot drift apart.

/** The variable Claude Code replaces with the plugin's install path. */
export const PLUGIN_ROOT_VARIABLE = '${CLAUDE_PLUGIN_ROOT}';

/** The command the skill runs, in the spelling its `allowed-tools` rule approves. The double quotes keep an install path with a space in it one argument. */
export const SKILL_COMMAND = `node "${PLUGIN_ROOT_VARIABLE}/dist/pensmith.mjs"`;
