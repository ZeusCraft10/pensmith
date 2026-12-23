export const PLUGIN_ROOT_VARIABLE: string;
export const SKILL_COMMAND: string;
export function skillAllowedRules(skillText: string): unknown;
export function ruleWords(rule: unknown): string | null;
export function ruleTakesArguments(rule: unknown): boolean;
export function withInstallPath(text: string, installPath: string): string;
