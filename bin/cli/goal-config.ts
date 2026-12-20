// bin/cli/goal-config.ts — the paper's goal, and what it means for routing.
//
// The CLI tier owns the goal (the router stays goal-unaware): every caller that
// asks the router for the next step does so through routeNext here, the
// SessionStart hook included, so `pensmith next`, `status`, bare `pensmith` and
// the hook make the same decision. Kept apart from goal.ts so the hook's bundle does not take
// in the tutorial and library code the learning end-state needs.

import type { ProjectSettingRules } from '../lib/intake-pending.js';
import { configTableAfterMove } from '../lib/migrations/layout.js';
import { readProjectConfig } from '../lib/project-config.js';
import { resolveNextAction, type RouterDecision } from '../lib/router.js';

/** The goals a paper can be set to: a draft, learning the topic, or both. */
export const GOALS = ['draft', 'learning', 'both'] as const;
export type Goal = (typeof GOALS)[number];

/**
 * The settings of config.toml's [project] table that this tier owns, besides
 * the ones intake treats itself, each with the values it takes. Intake
 * (a library that stays goal-unaware) writes a kept setting only if these
 * name it and list its value.
 */
export const PROJECT_SETTING_RULES: ProjectSettingRules = { goal: GOALS };

/**
 * Read the educator-mode `goal` from .paper/config.toml `[project] goal`. Best-effort:
 * a missing/malformed config.toml or an unrecognized value defaults to 'draft'.
 * Never throws, except to refuse a config.toml linked out of .paper/
 * (PaperLinkError, from readProjectConfig).
 *
 * In a project an older pensmith laid out, config.toml is in the project root
 * until the first real command moves it into .paper/. A caller that only
 * looks (a dry run, the SessionStart hook) moves nothing and still names that
 * command's step, so the goal is the one the move will bring: a paper set to
 * stop after research is not sent on to an outline it never gets.
 */
export function readGoalFromConfig(paperRoot: string): Goal {
  const g = (configTableAfterMove(paperRoot, 'project') ?? readProjectConfig(paperRoot))['goal'];
  return (GOALS as readonly unknown[]).includes(g) ? (g as Goal) : 'draft';
}

/**
 * The ONLY goal→behavior mapping: goal=learning hard-stops after research
 * (PRD §7.13); draft/both route through outline unchanged. The result is fed
 * to resolveNextAction's goal-AGNOSTIC `stopAfterResearch` param.
 */
export function stopAfterResearchFor(goal: Goal): boolean {
  return goal === 'learning';
}

/**
 * The router's next step for the paper, with its goal's stop after research
 * applied. A decision that is that stop says so itself (`stopped_after_research`).
 */
export async function routeNext(paperRoot: string): Promise<RouterDecision> {
  return resolveNextAction(paperRoot, { stopAfterResearch: stopAfterResearchFor(readGoalFromConfig(paperRoot)) });
}
