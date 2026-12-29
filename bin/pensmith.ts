#!/usr/bin/env node
/*
 * pensmith — structured academic paper writing with verified citations
 * Copyright (C) 2026 Akhil Achanta
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License
 * along with this program.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */
// bin/pensmith.ts — Tier 2 dispatcher.
//
// citty@^0.2.2 parses the command line.
// The verbs are the 16 of REQUIREMENTS.md UX-02, plus `ack` (acknowledge a
//   RETRACTED citation) and `gate` (answer a decision a step is waiting for). Words like `export`/`humanize`/`gpt-zero`/`plagiarism`
//   are aliases or parts of other verbs, not verbs of their own.
// No console.log here: stdout carries only what a verb prints.
//
// WR-03 + WR-06 (cross-AI review): the verb list is owned by
// bin/lib/verbs.ts (UX02_VERBS); this dispatcher builds subCommands by
// iterating that array, so a verb added there is auto-registered here.
// tests/cli-verbs.test.ts imports the exported `command` and introspects
// command.subCommands at runtime — no more regex-over-source.
//
// Phase 7 Plan 07-02 — Single-command UX layer:
//   - REAL_VERB_LOADERS gains next/status/resume and is EXPORTED so next/resume
//     reuse it (no circular static import — the loaders are dynamic import()).
//   - dispatchVerb is EXPORTED: the SHARED flag-forwarding dispatch helper used
//     by the bare path AND next/resume so a manually-dispatched verb receives
//     the parsed global flags (≥ yolo) exactly as if invoked explicitly
//     (C3-HIGH-2), wrapped in an OUTER try/catch backstop so the bare/next/
//     resume umbrella NEVER crashes with an uncaught exception (C6-HIGH).
//   - The five global flags (--dry-run/--offline/--estimate/--yolo/--show-prompts)
//     are applied in a PRE-DISPATCH argv pre-parse BEFORE citty runs (NOT a root
//     run() — citty falls through to a root run() after every verb, H2). The
//     root command keeps subCommands ONLY and NO run(). bin/lib/cli-flags.ts
//     reads them in every form citty accepts, before or after the verb.

import { realpathSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { defineCommand, parseArgs, renderUsage, runCommand, runMain, type ArgsDef, type CommandDef } from 'citty';
import { makeStub } from './cli/stubs.js';
import { VERSION } from './lib/version.generated.js';
import {
  LOOK_ONLY_VERBS,
  PLUMBING_VERBS,
  UX02_VERBS,
  canonicalVerb,
  dashWordMessage,
  optionBeforeVerbMessage,
  plumbingVerb,
  surplusWordMessage,
  typedTargetFlags,
  unknownOptionMessage,
  unknownVerbMessage,
  unknownVerbOptionMessage,
  type EngineVerb,
  type PlumbingVerb,
  type Ux02Verb,
} from './lib/verbs.js';
import { commandOptions, readFlags, type CommandOptions, type FlagProblem, type FlagsRead } from './lib/cli-flags.js';
import type { DryRunStep } from './lib/dry-run.js';
import type { ArgumentChecks } from './lib/section-slug.js';
import { setMirrorPromptsToStderr } from './lib/session-log.js';
import { setEgressVerb } from './lib/egress-log.js';
import { projectEstimate } from './lib/estimator.js';
import { decisionCommand, type RouterDecision } from './lib/router.js';
import { migrateLegacyLayout } from './lib/migrations/layout.js';
import { isDryRun, PaperLinkError } from './lib/atomic-write.js';
import { resolveNext } from './cli/goal.js';
import { EXIT_ERROR, EXIT_OK, EXIT_REFUSED } from './lib/exit-codes.js';
import { insideClaudeCode, refuseInsideClaudeCode, TAKES_NEXT_STEP, yoloEstablished, YOLO_NOT_CONFIRMED } from './lib/host.js';
import { OFFLINE_SKIP_NOTE, isOfflineMode, offlineForDryRun } from './lib/network-mode.js';
import { resolveCostCap } from './lib/budget.js';
import { reportFailure } from './lib/failure.js';
import { isNoLlmMode, noLlmForDryRun } from './lib/placeholder.js';
import { paperPassedOver, passedOverWords, projectRoot } from './lib/paths.js';
import { YOLO_HELP_ALL_COMMANDS } from './lib/gates.js';
import { actionWords, closeOutdated, parallelWork, stepOfResolved, wordsWithRetry, type Resolved } from './lib/actions/resolve.js';

// CommandDef<any> is intentional here: each real verb declares its own
// strongly-typed ArgsDef (e.g., doctor declares { json: BooleanArgDef }),
// but citty's subCommands map is parametric — every value must be a
// CommandDef of some args shape. Narrowing to a single concrete ArgsDef
// would force every verb to share the same args. The `any` is bounded:
// it appears only on the loader-function return type, never on user input.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyCommandDef = CommandDef<any>;

/**
 * Real verb loaders. Each entry is a function returning a citty CommandDef
 * (or a Promise of one). Verbs NOT in this map default to the Phase 2
 * `makeStub(verb)` placeholder. As real implementations land, add a
 * loader here — that is the ONLY edit point.
 *
 * EXPORTED (Phase 7 / M7): next.ts + resume.ts dispatch through this table via
 * dispatchVerb rather than re-importing verb modules — avoiding a circular-dep
 * risk while keeping ONE dispatch path that forwards global flags.
 */
/**
 * Whether a named step, run with its arguments, would ask a model, so that
 * a dry run inside Claude Code says what the run does there: write always
 * does, and new, research, plan and outline are asked with the function their
 * own run refuses by. A verb not listed asks none.
 */
const ASKS_MODEL: Partial<Record<Ux02Verb, () => Promise<(args: Record<string, unknown>, root: string) => boolean | Promise<boolean>>>> = {
  new: () => import('./cli/intake.js').then((m) => m.asksModel),
  research: () => import('./cli/research.js').then((m) => m.asksModel),
  outline: () => import('./cli/outline.js').then((m) => m.asksModel),
  plan: () => import('./cli/plan.js').then((m) => m.asksModel),
  write: async () => () => true,
};

/**
 * The words a verb refuses as typed (a section number that is none, an option
 * it does not take, a slug the outline does not have), which the real command
 * and its dry run both ask of the same functions. A verb not listed has none.
 */
const ARGUMENT_CHECKS: Partial<Record<Ux02Verb, () => Promise<ArgumentChecks>>> = {
  plan: () => import('./cli/plan.js').then((m) => m.argumentChecks),
  write: () => import('./cli/write.js').then((m) => m.argumentChecks),
  verify: () => import('./cli/verify.js').then((m) => m.argumentChecks),
  done: () => import('./cli/done.js').then((m) => m.argumentChecks),
  ack: () => import('./cli/ack.js').then((m) => m.argumentChecks),
};

export const REAL_VERB_LOADERS: Partial<Record<Ux02Verb, () => Promise<AnyCommandDef>>> = {
  doctor: () => import('./cli/doctor.js').then((m) => m.doctorCommand),
  // `new` is the verb (README quick start); its implementation is
  // ./cli/intake.ts, named for the intake step.
  new: () => import('./cli/intake.js').then((m) => m.intakeCommand),
  research: () => import('./cli/research.js').then((m) => m.researchCommand),
  outline: () => import('./cli/outline.js').then((m) => m.outlineCommand),
  plan: () => import('./cli/plan.js').then((m) => m.planCommand),
  write: () => import('./cli/write.js').then((m) => m.writeCommand),
  verify: () => import('./cli/verify.js').then((m) => m.verifyCommand),
  compile: () => import('./cli/compile.js').then((m) => m.compileCommand),
  done: () => import('./cli/done.js').then((m) => m.doneCommand),
  next: () => import('./cli/next.js').then((m) => m.nextCommand),
  status: () => import('./cli/status.js').then((m) => m.statusCommand),
  resume: () => import('./cli/resume.js').then((m) => m.resumeCommand),
  list: () => import('./cli/list.js').then((m) => m.listCommand),
  open: () => import('./cli/open.js').then((m) => m.openCommand),
  sketch: () => import('./cli/sketch.js').then((m) => m.sketchCommand),
  add: () => import('./cli/add.js').then((m) => m.addCommand),
  ack: () => import('./cli/ack.js').then((m) => m.ackCommand),
  gate: () => import('./cli/gate.js').then((m) => m.gateCommand),
};

/** The CommandDef for `verb`: its real loader, or the Phase 2 stub. */
const loadVerbCommand = (verb: Ux02Verb): Promise<AnyCommandDef> =>
  (REAL_VERB_LOADERS[verb] ?? (() => Promise.resolve(makeStub(verb))))();

/** The arguments `cmd` declares, as citty parses them. */
async function argsDefOf(cmd: AnyCommandDef): Promise<ArgsDef> {
  return (typeof cmd.args === 'function' ? await cmd.args() : await cmd.args) ?? {};
}

/** The arguments `verb` declares, as citty parses them. */
export async function verbArgsDef(verb: Ux02Verb): Promise<ArgsDef> {
  return argsDefOf(await loadVerbCommand(verb));
}

/** A plumbing command, and what a dry run says it would do. */
interface PlumbingCommand {
  command: AnyCommandDef;
  dryRun: Omit<DryRunStep, 'command'>;
}

/**
 * The plumbing commands (bin/lib/verbs.ts): the ones the loop runs between the
 * engine and a model. They are registered beside the verbs and reached only
 * by their own names, through dispatchPlumbing.
 */
const PLUMBING_LOADERS: Record<PlumbingVerb, () => Promise<PlumbingCommand>> = {
  submit: () => import('./cli/submit.js').then((m) => ({ command: m.submitCommand, dryRun: m.SUBMIT_DRY_RUN })),
};

/** Parsed global-flag bundle forwarded into a manually-dispatched verb. */
export interface GlobalFlags {
  yolo?: boolean;
  estimate?: boolean;
  showPrompts?: boolean;
}

/**
 * SHARED flag-forwarding dispatch helper (C3-HIGH-2 + C6-HIGH — load-bearing).
 *
 * Loads the CommandDef for `verb` via REAL_VERB_LOADERS (or the stub), MERGES the
 * forwarded global flags into the verb's args object — at minimum
 * `yolo: globalFlags.yolo === true` (the EXACT key compile.ts:90 + done.ts:436
 * read to skip their approval gate) — and invokes cmd.run({ args, rawArgs, cmd })
 * INSIDE AN OUTER try/catch BACKSTOP.
 *
 * KEY POINT (C3-HIGH-2): a verb reached via this manual loader-table path (bare /
 * next / resume) sees `yolo:true` in its args EXACTLY as if citty had parsed
 * `--yolo` on an explicit invocation — otherwise its own approval-gate-skip never
 * engages even though the cost-cap pre-flight ran.
 *
 * BACKSTOP INVARIANT (C6-HIGH): bare /pensmith never crashes with an uncaught
 * exception regardless of which verb it dispatches or what on-disk state exists.
 * Any throw becomes a one-line stderr diagnostic + a non-zero exit. SCOPE: this
 * backstop is specifically for the bare/next/resume umbrella dispatch — explicit
 * verbs run via citty's runCommand and surface their errors through dispatch.
 */
export async function dispatchVerb(
  verb: Ux02Verb,
  opts: { args?: Record<string, unknown>; globalFlags?: GlobalFlags } = {},
): Promise<unknown> {
  const cmd = await loadVerbCommand(verb);
  // The egress log names the step that runs, not the `next` or `gate` that chose it.
  const outerVerb = setEgressVerb(verb);

  const gf = opts.globalFlags ?? {};
  const mergedArgs: Record<string, unknown> = {
    ...(opts.args ?? {}),
    // Forward the global flags into the verb's args (≥ yolo — the exact gate-skip
    // key compile/done read). The dispatched verb sees these as if citty parsed
    // them on an explicit invocation (C3-HIGH-2).
    yolo: gf.yolo === true,
    estimate: gf.estimate === true,
    'show-prompts': gf.showPrompts === true,
  };

  try {
    // citty CommandDef.run may be undefined for a meta-only command; guard it.
    const run = cmd.run as
      | ((ctx: { args: Record<string, unknown>; rawArgs: string[]; cmd: AnyCommandDef }) => unknown)
      | undefined;
    if (typeof run !== 'function') return undefined;
    return await run({ args: mergedArgs, rawArgs: [], cmd });
  } catch (e) {
    // A failure the user can act on (a refusal over the cost cap, a model
    // call that failed, a write refused through a link) reads and exits
    // exactly as it does when the verb is typed.
    if (reportFailure(e)) return undefined;
    // Anything else is a bug: still never an uncaught crash out of the
    // bare/next/resume/gate umbrella.
    process.stderr.write(
      `[pensmith] dispatch of '${verb}' failed: ${(e as Error).message}\n`,
    );
    process.exitCode = EXIT_ERROR;
    return undefined;
  } finally {
    setEgressVerb(outerVerb);
  }
}

/**
 * Build the citty subCommands record from UX02_VERBS. Each verb is either a
 * real loader (above) or a stub. The returned shape is exactly what
 * defineCommand expects for subCommands: a Record<string, SubCommandsDef>.
 */
function buildSubCommands(): Record<string, () => Promise<AnyCommandDef>> {
  const out: Record<string, () => Promise<AnyCommandDef>> = {};
  for (const verb of UX02_VERBS) out[verb] = () => loadVerbCommand(verb);
  for (const verb of PLUMBING_VERBS) out[verb] = () => PLUMBING_LOADERS[verb]().then((p) => p.command);
  return out;
}

// Five global flags declared so `--help` documents them; the LOAD-BEARING
// application is the argv pre-parse below (NOT a root run() — H2).
const ROOT_ARGS = {
  'dry-run': { type: 'boolean', description: 'Show what the step would read, write and call; run nothing, write nothing, no network.', default: false },
  offline: { type: 'boolean', description: `Refuse every network request; lookups report "${OFFLINE_SKIP_NOTE}" and citations UNRESOLVED.`, default: false },
  estimate: { type: 'boolean', description: 'Project token + USD cost; do not execute.', default: false },
  yolo: { type: 'boolean', description: YOLO_HELP_ALL_COMMANDS, default: false },
  'show-prompts': { type: 'boolean', description: 'Echo every LLM prompt to stderr.', default: false },
} as const satisfies ArgsDef;

/** The global flags' names: every command takes them, before or after it. */
const GLOBAL_FLAGS: readonly string[] = Object.keys(ROOT_ARGS);

/** Every flag bare `pensmith` (no command word) accepts. */
const ROOT_OPTIONS: readonly string[] = [
  ...GLOBAL_FLAGS.map((k) => `--${k}`),
  '--version',
  '-v',
  '--help',
  '-h',
];

/** The flags every command takes, as the errors list them. */
const EVERY_COMMAND_OPTIONS: readonly string[] = [...GLOBAL_FLAGS.map((k) => `--${k}`), '--help', '--version'];

/** No options of a command's own: what may come before the command word. */
const NO_OPTIONS: CommandOptions = { switches: new Set(), valued: new Set(), shown: [], takes: [] };

/** The flags the dispatcher handles itself, before the command word (or with none). */
const DISPATCHER_FLAGS: ReadonlySet<string> = new Set(['help', 'h', 'version', 'v']);

/** The same after a command word, where `-v` is not taken. */
const DISPATCHER_FLAGS_AFTER_VERB: ReadonlySet<string> = new Set(['help', 'h', 'version']);

/** The global flags that are on, in the one form the rest of the dispatcher reads. */
function globalsOn(globals: Map<string, boolean>): string[] {
  return GLOBAL_FLAGS.filter((g) => globals.get(g) === true).map((g) => `--${g}`);
}

/** The dispatcher's own flags from words read before any command word, `-v` spelled `--version`. */
function dispatcherFlags(read: FlagsRead): string[] {
  return read.rest.map((tok) => (tok === '-v' ? '--version' : tok));
}

/** Write `text` (no trailing newline) as the refusal of what was typed; exit 2. */
function refuse(text: string): void {
  process.stderr.write(`${text}\n`);
  process.exitCode = EXIT_REFUSED;
}

/** Write the refusal for words readFlags would not take, from `subject` (`pensmith` or `pensmith <verb>`); exit 2. */
function refuseFlags(problem: FlagProblem, unknown: (flag: string) => string, subject = 'pensmith'): void {
  refuse(problem.kind === 'value' ? problem.message : problem.kind === 'dash' ? dashWordMessage(subject, problem.word) : unknown(problem.flag));
}

/**
 * Print the version and run nothing, when `--version` (or `-v`, which only
 * comes before a command) was typed as a flag and the usage was not asked for
 * (it wins, as it always has). It is read from what the flags were read as, so
 * a `--version` that is a word after `--` or the value of an option is not
 * one. Returns whether it printed.
 */
function printedVersion(typed: ReadonlyMap<string, boolean | string>, words: string[]): boolean {
  if (typed.get('version') !== true && typed.get('v') !== true) return false;
  if (wantsHelp(words)) return false;
  process.stdout.write(`${VERSION}\n`);
  return true;
}

/** What readCommandWords makes of the words around a command. */
interface CommandWords {
  globals: Map<string, boolean>;
  /** The words the command is run with: the dispatcher's own flags from before it, then its own words. */
  words: string[];
  /** What was typed of the command's options and of `--version` / `--help`, by name (cli-flags.ts). */
  typed: Map<string, boolean | string>;
  /** The words typed as arguments of the command, which the command's own arguments are counted against. */
  positionals: string[];
}

/**
 * The first word typed that the command has no argument for, or null. `next`
 * takes one more when `--ack` was typed: the citation key that goes with its
 * section number (the number is the flag's own value).
 */
function surplusWord(verb: EngineVerb, positionals: readonly string[], takes: readonly string[], typed: ReadonlyMap<string, boolean | string>): string | null {
  const allowed = takes.length + (verb === 'next' && typed.has('ack') ? 1 : 0);
  return positionals[allowed] ?? null;
}

/**
 * The words around `verb`, the command word at `wordAt`, read by the rules
 * every command is read by: the global flags that are on, before or after
 * it, and the words that are left (the dispatcher's own flags from before it,
 * `-v` spelled `--version`, then the command's own words). Null, after
 * refusing them, when one is a flag the command does not take, a word that
 * starts with a dash that only looks like `--`, or (unless the usage was
 * asked for, which prints and runs nothing) a word the command has no
 * argument for; and null, after printing it, when the version was asked for
 * (it prints and runs nothing wherever it is typed). `argsDef` gives the
 * command's own arguments, and is asked for only when the words before the
 * command word pass.
 */
async function readCommandWords(
  verb: EngineVerb,
  argv: string[],
  wordAt: number,
  argsDef: () => Promise<ArgsDef>,
): Promise<CommandWords | null> {
  const before = readFlags(argv.slice(0, wordAt), GLOBAL_FLAGS, NO_OPTIONS, DISPATCHER_FLAGS);
  if (!('rest' in before)) {
    refuseFlags(before, (flag) => optionBeforeVerbMessage(verb, flag, EVERY_COMMAND_OPTIONS));
    return null;
  }
  const options = commandOptions(await argsDef());
  const after = readFlags(argv.slice(wordAt + 1), GLOBAL_FLAGS, options, DISPATCHER_FLAGS_AFTER_VERB);
  if (!('rest' in after)) {
    refuseFlags(after, (flag) => unknownVerbOptionMessage(verb, flag, options.shown, EVERY_COMMAND_OPTIONS), `pensmith ${verb}`);
    return null;
  }
  const typed = new Map([...before.typed, ...after.typed]);
  const words = [...dispatcherFlags(before), ...after.rest];
  if (printedVersion(typed, words)) return null;
  // The usage prints and runs nothing, so a word the command would not take does not stop it.
  if (!wantsHelp(words)) {
    const surplus = surplusWord(verb, after.positionals, options.takes, typed);
    if (surplus !== null) {
      refuse(surplusWordMessage(verb, surplus, options.takes, after.positionals));
      return null;
    }
  }
  return { globals: new Map([...before.globals, ...after.globals]), words, typed, positionals: after.positionals };
}

export const command = defineCommand({
  meta: {
    name: 'pensmith',
    // WR-01: VERSION is derived from package.json#version at prebuild time
    // (scripts/prebuild.mjs writes bin/lib/version.generated.ts). NEVER
    // inline a literal here — it will drift from npm's view of the package.
    version: VERSION,
    description: 'Pensmith — Tier 2 portable CLI. Section-as-phase academic writing. With no command, takes the steps of the nearest paper at or above the current folder until it needs you.',
  },
  args: ROOT_ARGS,
  // NO run() — bare routing happens in the pre-dispatch wrapper below (H2).
  subCommands: buildSubCommands(),
});

// Back-compat alias for any prior consumer that imported `main`.
export const main = command;

// ---------------------------------------------------------------------------
// Pre-dispatch argv seam (Phase 7 / H2 / H1 / C2-H1 / C3-HIGH-2 / C4-HIGH).
// ---------------------------------------------------------------------------

/** True if `--<flag>` appears anywhere in argv (flags may appear post-verb). */
function hasFlag(argv: string[], flag: string): boolean {
  return argv.includes(`--${flag}`);
}

/** True if argv asks for the usage (`--help` or `-h`). */
function wantsHelp(argv: string[]): boolean {
  return hasFlag(argv, 'help') || argv.includes('-h');
}

/**
 * Verbs that incur NO model/network cost, which the --yolo cost-cap pre-flight
 * skips: inspecting status/library/health, opening a paper (the verbs that
 * only look) or recording an acknowledgement should work even over an
 * over-cap project.
 */
const NO_COST_VERBS: ReadonlySet<Ux02Verb> = new Set<Ux02Verb>([...LOOK_ONLY_VERBS, 'ack']);

/**
 * Whether the --yolo cost-cap pre-flight should run for this argv (audit #24).
 * It runs ONLY for cost-incurring execution: --yolo present, NOT a no-cost
 * preview (--estimate) or citty meta (--version/--help), and NOT an explicit
 * no-cost verb. A bare invocation (no verb) runs the pipeline, so it counts.
 * `versionAsked` is whether `--version` was typed as the flag; the dispatcher
 * says so itself, since by then a `--version` still in `argv` is a word (the
 * value of an option, or after `--`), or a flag that was turned off.
 */
export function shouldRunYoloCapPreflight(argv: string[], versionAsked: boolean = hasFlag(argv, 'version')): boolean {
  if (!hasFlag(argv, 'yolo')) return false;
  if (hasFlag(argv, 'estimate') || hasFlag(argv, 'dry-run') || isDryRun()) return false;
  // Inside Claude Code pensmith calls no model, so there is nothing to cap.
  if (insideClaudeCode()) return false;
  // Stub mode and offline make no paid call, so there is nothing to cap.
  if (isNoLlmMode() || isOfflineMode()) return false;
  if (wantsHelp(argv) || versionAsked) return false;
  const v = firstVerb(argv);
  if (v !== null && NO_COST_VERBS.has(v)) return false;
  return true;
}

/**
 * The paper's cost cap, as every model call checks it: PENSMITH_COST_CAP_USD,
 * then [budget] cost_cap_usd in config.toml, then $5.
 */
function configuredCapUsd(): number {
  return resolveCostCap(projectRoot()).capUsd;
}

/** The section number typed after a section verb (`write 3`), or null. */
function typedSectionNumber(argv: string[]): number | null {
  const i = commandWordIndex(argv);
  const tok = i === -1 ? undefined : argv.slice(i + 1).find((t) => !t.startsWith('-'));
  return tok !== undefined && /^\d+$/.test(tok) ? Number(tok) : null;
}

/** The --estimate / --yolo projection of what this argv would run. Rejects with PaperLinkError for a refused read. */
function estimateFor(argv: string[]): ReturnType<typeof projectEstimate> {
  return projectEstimate({
    paperRoot: projectRoot(),
    sessionCapUsd: configuredCapUsd(),
    verb: firstVerb(argv),
    n: typedSectionNumber(argv),
  });
}

/** Index of the first argv token that is not a flag (the command word), or -1. */
function commandWordIndex(argv: string[]): number {
  return argv.findIndex((tok) => !tok.startsWith('-'));
}

/** The verb the command word names (aliases resolved), or null when there is none. */
function firstVerb(argv: string[]): Ux02Verb | null {
  const i = commandWordIndex(argv);
  return i === -1 ? null : canonicalVerb(argv[i] ?? '');
}

/** The plumbing command the command word names (they have no alias, so it is spelled exactly), or null when it names none. */
function typedPlumbing(argv: string[]): PlumbingVerb | null {
  return plumbingVerb(argv[commandWordIndex(argv)] ?? '');
}

// Section-scoped verbs with a REQUIRED positional section number. When invoked
// with no number, they default to the router-resolved next pending section (the
// single-command UX, UX-01) rather than failing citty's required-positional gate.
// NOTE: `write` is deliberately EXCLUDED — its `n` is OPTIONAL (omit to write
// ALL sections wave-by-wave, the tier-contract write-wave surface), so a bare
// `pensmith write` must reach citty, not the single-section router path.
const SECTION_SCOPED_VERBS: readonly Ux02Verb[] = ['plan', 'verify'];

/**
 * True if `verb` is section-scoped AND no argument was typed for it.
 * `positionals` are the words read as the command's arguments (readFlags): any
 * of them counts, not only a number, so `plan abc` reaches the verb, which
 * refuses it, rather than running for the router's next section.
 */
function isSectionVerbWithoutNumber(verb: Ux02Verb, positionals: readonly string[]): boolean {
  return SECTION_SCOPED_VERBS.includes(verb) && positionals.length === 0;
}

/**
 * The options of a section verb that mean something only with the section a
 * number names: the section they check or change. Typed with no number the
 * verb runs for the router's next section, or (`write`) for every section in
 * waves, and the option is dropped. `write --force` and `--max-parallel` are
 * not here: a wave write takes them.
 */
const NEEDS_A_NUMBER: Partial<Record<Ux02Verb, readonly string[]>> = {
  plan: ['slug', 'revise', 'force', 'research'],
  verify: ['slug'],
  write: ['slug'],
};

/** The sections of the outline last read, for a suggestion; none when it cannot be read (the verb that is asked for will say why). */
async function outlineSections() {
  try {
    return (await import('./lib/outline-read.js')).lastCheckedOutline(projectRoot())?.sections ?? [];
  } catch {
    return [];
  }
}

/**
 * Refuse (exit 2, one line) `plan`, `verify` or `write` typed with an option
 * that goes with a section's number and no number, before anything runs or is
 * described. `--slug` checks the section a number names (it does not pick
 * one), so when the outline has the slug the line names the number it has.
 * Returns whether it refused.
 */
async function refuseDroppedOptions(verb: Ux02Verb, read: CommandWords): Promise<boolean> {
  const dropped = NEEDS_A_NUMBER[verb]?.find((name) => {
    const typed = read.typed.get(name);
    return typed === true || typeof typed === 'string';
  });
  if (dropped === undefined || read.positionals.length > 0 || wantsHelp(read.words)) return false;
  const slug = read.typed.get('slug');
  const named = dropped === 'slug' && typeof slug === 'string' ? (await outlineSections()).find((section) => section.slug === slug) : undefined;
  refuse(`pensmith ${verb}: ` + (dropped === 'slug'
    ? `--slug checks the section that a number names, so it goes with one: \`pensmith ${verb} ${named?.n ?? '<n>'} --slug ${named?.slug ?? '<slug>'}\`.`
    : `--${dropped} is for the section a number names, and no number was typed, so it would be dropped: \`pensmith ${verb} <n> --${dropped}\`.`));
  return true;
}

/**
 * `plan`/`verify` typed without a section number inside Claude Code: null
 * when the step `next --json` would hand out (`resolved`) is that verb's (a
 * question's step is the command that asks it at its prompt in a terminal).
 * Otherwise it is refused, and the exit code returned: the step that is next,
 * in the action stream's own words, with no command and none of the router's
 * text, which can quote a file or a model.
 */
function refuseSectionVerbInside(verb: Ux02Verb, resolved: Resolved): number | null {
  if (stepOfResolved(resolved)?.verb === verb) return null;
  process.stderr.write(`pensmith ${verb}: no section is ready to ${verb} right now. ${actionWords(resolved.action)}\n`);
  return EXIT_REFUSED;
}

/**
 * `plan`/`verify` typed without a section number run for the router's next
 * section only when the router's next step is that verb. Otherwise say what the
 * next step is instead of running a command the user did not ask for.
 */
function refuseSectionVerb(verb: Ux02Verb, resolved: Resolved): number {
  const { decision, action } = resolved;
  const step = stepOfResolved(resolved);
  // The router's own decision, while it is what comes next; a question, failed work or a step of the stream's own is said in the stream's words.
  const routed = decision !== null && (step === null ? action.type === 'stop' && action.reason !== 'failed' : decision.verb === step.verb || step.verb === 'submit');
  let next: string;
  if (routed) {
    const at = 'n' in decision && 'slug' in decision ? ` (section ${decision.n} ${decision.slug})` : '';
    next = `the next step is \`${decisionCommand(decision)}\`${at}${decision.why ? `, because ${decision.why}` : ''}`;
  } else if (step !== null) {
    next = `the next step is \`pensmith ${[step.verb, ...step.args].join(' ')}\`. ${actionWords(action)}`;
  } else {
    next = wordsWithRetry(action);
  }
  process.stderr.write(
    `pensmith ${verb}: no section is ready to ${verb} right now — ${next.replace(/\.$/, '')}. Pass a section number ` +
    `(e.g. \`pensmith ${verb} 2\`) to ${verb} a specific section.\n`,
  );
  return EXIT_REFUSED;
}

/**
 * The line that says which step the router chose and why, on stderr, so the
 * dispatched verb's stdout stays its own.
 */
export function nextStepLine(prefix: string, decision: RouterDecision): string {
  const step = decision.verb === 'status' ? `status (${decision.reason})` : decisionCommand(decision);
  return `${prefix}: → ${step}${decision.why ? ` — ${decision.why}` : ''}`;
}

/**
 * `--dry-run`: work out the step that would run and print what it would read,
 * write and call. That step is the named command with its arguments, or, for
 * bare `pensmith`, `next`, `resume` and a section verb typed without its
 * number, the next step as the action stream resolves it: the one
 * `next --json` would hand out. Never runs a verb. Returns the exit code.
 * `typedWords` are the words typed after the command word, without the
 * `--dry-run` that made the run a dry one.
 */
async function runDryRun(argv: string[], verb: Ux02Verb | null, positionals: readonly string[], typedWords: readonly string[]): Promise<number> {
  // Loaded here, not at startup: only a dry run needs it.
  const { describeNext, describeStep, refusedAtArguments, refusedHere, renderDryRun, DRY_RUN_TRAILER } = await import('./lib/dry-run.js');
  const paperRoot = projectRoot();
  const tier = insideClaudeCode() ? 1 : 2;
  const bareSectionVerb = verb !== null && isSectionVerbWithoutNumber(verb, positionals);

  if (verb !== null && verb !== 'next' && verb !== 'resume' && !bareSectionVerb) {
    const args = parseArgs(argv.slice(commandWordIndex(argv) + 1), await verbArgsDef(verb)) as Record<string, unknown>;
    // The verb's own refusals of the words typed come before anything else it does, a model's refusal included.
    const checks = await ARGUMENT_CHECKS[verb]?.();
    const refusedAtFirst = checks?.refusals(args, paperRoot) ?? null;
    if (refusedAtFirst !== null) {
      process.stdout.write(refusedAtArguments(verb, typedWords, refusedAtFirst));
      return EXIT_OK;
    }
    const step = describeStep({ verb, args }, paperRoot, tier);
    // Inside Claude Code a step that would ask a model is refused before it reads or writes anything. The verb says whether it would.
    const asks = ASKS_MODEL[verb];
    if (tier === 1 && asks !== undefined && (await (await asks())(args, paperRoot))) {
      process.stdout.write(`${refusedHere(step.command)}${DRY_RUN_TRAILER}\n`);
      return EXIT_OK;
    }
    await checks?.reads?.(args, paperRoot);
    process.stdout.write(renderDryRun(`pensmith --dry-run: would run \`${step.command}\`.`, step));
    return EXIT_OK;
  }

  // `next --retry` starts a terminal's run at the failed work, and a flag that goes with --json is refused.
  let request: { kind: 'retry' } | null = null;
  if (verb === 'next' && tier === 2) {
    const { terminalRequest } = await import('./cli/next.js');
    const asked = terminalRequest(parseArgs(argv.slice(commandWordIndex(argv) + 1), await verbArgsDef(verb)) as Record<string, unknown>);
    if (asked !== null && 'problem' in asked) {
      process.stdout.write(refusedAtArguments(verb, typedWords, `pensmith next: ${asked.problem}.`));
      return EXIT_OK;
    }
    request = asked;
  }
  // In a terminal the router says on stderr what it could not read, as it does for the run itself.
  const resolved = await resolveNext(paperRoot, { quiet: tier === 1, ...(request === null ? {} : { request }) });
  // A section verb typed without its number describes that verb's step only.
  if (bareSectionVerb && tier === 1) {
    const refused = refuseSectionVerbInside(verb, resolved);
    if (refused !== null) return refused;
  } else if (bareSectionVerb && stepOfResolved(resolved)?.verb !== verb) {
    return refuseSectionVerb(verb, resolved);
  }
  // What `next --json` would list beside a model's work, found without issuing any of it.
  const beside = tier === 1 && resolved.action.type === 'pending_agent'
    ? (await parallelWork(paperRoot, resolved.action)).map((work) => work.section!.n)
    : [];
  const described = describeNext(resolved, tier, beside);
  // Bare `pensmith` and `next` are a terminal's loop: what is described is the first step it takes, not all it does.
  const loops = tier === 2 && !bareSectionVerb && verb !== 'resume' && described.step !== null;
  const next = loops ? { ...described, lead: `${described.lead} It is the first step: the run goes on after it until it needs you.` } : described;
  // The account of what a step reads and writes is kept for the verbs a person can type.
  const stepVerb = next.step === null ? null : canonicalVerb(next.step.verb);
  if (next.step === null || stepVerb === null || stepVerb === 'next' || stepVerb === 'resume') {
    process.stdout.write(`${next.lead}\n${DRY_RUN_TRAILER}\n`);
    return EXIT_OK;
  }
  const def = await verbArgsDef(stepVerb);
  const args = parseArgs(next.step.args, def) as Record<string, unknown>;
  // A bare `pensmith --yolo` runs the step with --yolo, as the run hands it on (dispatchVerb).
  if (hasFlag(argv, 'yolo') && 'yolo' in def) args['yolo'] = true;
  process.stdout.write(renderDryRun(next.lead, describeStep({ verb: stepVerb, args }, paperRoot, tier)));
  return EXIT_OK;
}

/**
 * The words of `next --json`, read as citty reads them (`--json` in any
 * spelling); null for another command, or for `next` without --json.
 */
async function nextJsonArgs(argv: string[]): Promise<Record<string, unknown> | null> {
  if (firstVerb(argv) !== 'next') return null;
  const args = parseArgs(argv.slice(commandWordIndex(argv) + 1), await verbArgsDef('next')) as Record<string, unknown>;
  return args['json'] === true ? args : null;
}

/**
 * Why `next --json` cannot be answered as typed, or null when it can (or the
 * command is another). It hands out the next step as one JSON action and
 * records that it did. A dry run writes nothing, and --estimate runs no verb,
 * so with either the dispatcher's own text would go out where the action is
 * expected, the router's account of the paper with it. `--json` is read as
 * citty reads it, in any spelling. Asking for the usage beside a dry run is
 * answered with the usage, so that pair is let through; the cost projection
 * is printed before the usage is, so beside --estimate asking for the usage
 * changes nothing.
 */
async function actionStreamProblem(argv: string[]): Promise<string | null> {
  const typed = hasFlag(argv, 'estimate') ? '--estimate' : hasFlag(argv, 'dry-run') ? '--dry-run' : null;
  if (wantsHelp(argv) && typed !== '--estimate') return null;
  if (typed === null && !isDryRun()) return null;
  if ((await nextJsonArgs(argv)) === null) return null;
  if (typed === '--estimate') return '--json prints the next step as an action, and --estimate prints a cost projection in its place; give one of them';
  const dryRun = typed ?? 'the PENSMITH_DRY_RUN setting';
  return `--json hands out the next step and records that it did, and ${dryRun} lets nothing be written; ${typed ? 'give one of them' : 'turn it off'}`;
}

/** Whether `id`, the first word `submit` was given besides its flags, is the id of the questions that start a paper (a `converse` action). */
async function answersToStartPaper(id: string | undefined): Promise<boolean> {
  if (id === undefined) return false;
  const { isConverseId } = await import('./lib/actions/converse.js');
  return isConverseId(id);
}

/**
 * Below a paper the search did not take (the home folder's own, seen from a
 * folder in it, or one that belongs to another user), with no paper of its
 * own on the way, a command would work on a second paper in the folder it
 * runs in as if the one above were not there: `add` started one there and
 * said it had added the source, and bare `pensmith` started an intake or
 * compiled the home folder's paper. So every verb is refused there with exit
 * 2, naming that paper and why it is not used, except those that start a
 * paper or only look, a plain `next --json` (which hands out this folder's own
 * next step) and the usage. (The version is printed before this is asked, so
 * a `--version` still in `argv` is no flag: a word, or one turned off.) `next --json` with a flag that asks
 * for a step by name, and `submit`, which hands in the answer to an action of
 * the paper above, are about a paper and are refused like any other verb: run
 * here they would answer about a folder that is no paper. The exception is the
 * answers to the questions that start a paper here (`next --json` asks them,
 * and `submit` of their id hands them in), which are about this folder's own.
 * `new` and `sketch`
 * go on after one line that names the paper they do not use: starting a paper
 * is the only way to have one below a shared folder. `positionals` are the
 * words the command was given besides its flags, as readCommandWords found
 * them: `submit`'s id is the first, wherever its flags were typed. Returns
 * true when it refused.
 */
async function refuseBelowPassedOver(argv: string[], positionals: readonly string[]): Promise<boolean> {
  if (wantsHelp(argv)) return false;
  let passed;
  try {
    passed = paperPassedOver();
  } catch (e) {
    // A link in the folder's own .paper/: the command refuses it by name, as it always has.
    if (e instanceof PaperLinkError) return false;
    throw e;
  }
  if (passed === null) return false;
  const verb = firstVerb(argv);
  if (verb === 'new' || verb === 'sketch') {
    process.stderr.write(`pensmith ${verb}: ${passedOverWords(passed)}, so this run is for a separate paper in ${projectRoot()}.\n`);
    return false;
  }
  const nextArgs = await nextJsonArgs(argv);
  if ((verb !== null && LOOK_ONLY_VERBS.has(verb)) || (nextArgs !== null && typedTargetFlags(nextArgs).length === 0)) return false;
  // The command as typed: a verb, or the plumbing command that has no alias.
  const named = verb ?? typedPlumbing(argv);
  // The answers to the questions that start a paper here are handed in as the questions were asked: below a paper
  // the search passed over, `next --json` asks them (a plain one is let through above), and `submit` of their id
  // takes them in. They are about this folder's own paper.
  if (named === 'submit' && (await answersToStartPaper(positionals[0]))) return false;
  const remedy = insideClaudeCode()
    ? `Open Claude Code in ${passed.dir} to work on it, or type /pensmith here to start a separate paper.`
    : `Run pensmith in ${passed.dir} to work on it, or \`pensmith new\` here to start a separate paper.`;
  process.stderr.write(`pensmith${named === null ? '' : ` ${named}`}: there is no paper in this folder, and ${passedOverWords(passed)}. ${remedy}\n`);
  process.exitCode = EXIT_REFUSED;
  return true;
}

/** citty's error for a usage mistake: a required argument missing, a value it does not take. */
function isUsageError(e: unknown): e is Error {
  return e instanceof Error && e.name === 'CLIError';
}

/**
 * A usage mistake is a refusal, as an unknown verb is: the usage of the command
 * typed and the error go to stderr, and the exit is 2. citty's runMain printed
 * the usage on stdout and exited 1, the code for a crash.
 */
async function refuseUsage(argv: string[], e: Error): Promise<void> {
  // The usage of the command typed (a plumbing command or a verb), or of pensmith when none was.
  const plumbing = typedPlumbing(argv);
  const verb = firstVerb(argv);
  const cmd = plumbing !== null ? (await PLUMBING_LOADERS[plumbing]()).command : verb !== null ? await loadVerbCommand(verb) : null;
  const usage = cmd === null ? await renderUsage(command) : await renderUsage(cmd, command);
  process.stderr.write(`${usage}\n\n${e.message}\n`);
  process.exitCode = EXIT_REFUSED;
}

/**
 * The CLI entrypoint. Every usage error, whichever path parsed the arguments
 * (an explicit verb, a dry run), is reported here; anything else is an
 * unexpected error and exits 1.
 */
export async function dispatch(argv: string[] = process.argv.slice(2)): Promise<void> {
  try {
    await dispatchArgv(argv);
  } catch (e) {
    if (isUsageError(e)) {
      await refuseUsage(argv, e);
      return;
    }
    // A model call refused over the cost cap, one that gave no usable answer
    // (cut off, declined, the provider failing), or a write refused because it
    // would go through a link in .paper/, is reported in plain words, not as a
    // stack trace.
    if (reportFailure(e)) return;
    process.stderr.write(`${inspect(e)}\n`);
    process.exit(EXIT_ERROR);
  }
}

/**
 * Run a plumbing command. Its words are read by the rules every command is
 * read by (a flag it does not take is refused, the global flags may come
 * before or after it), and then it is run as it stands. It is the loop's own
 * step, taken wherever the loop runs, so nothing here routes to a next step,
 * projects a cost or moves an older paper's files. Below a paper the search
 * passed over it is refused as every verb is (the remedy's words are for the
 * host it runs in). `--help` prints its usage, a dry run says what it would
 * do and runs nothing, and `--estimate` is refused: there is no model call to
 * price.
 */
async function dispatchPlumbing(verb: PlumbingVerb, argv: string[], wordAt: number): Promise<void> {
  const { command: cmd, dryRun } = await PLUMBING_LOADERS[verb]();
  const argsDef = await argsDefOf(cmd);
  const read = await readCommandWords(verb, argv, wordAt, () => Promise.resolve(argsDef));
  if (read === null) return;
  // Below a paper the search passed over, as for every verb: before anything is read, written or described.
  if (await refuseBelowPassedOver(argv, read.positionals)) return;
  const { globals, words } = read;
  if (wantsHelp(words)) {
    process.stdout.write(`${await renderUsage(cmd, command)}\n`);
    return;
  }
  if (globals.get('estimate') === true) {
    process.stderr.write(`pensmith ${verb}: --estimate projects what a step's model calls would cost, and ${verb} calls no model; leave it out.\n`);
    process.exitCode = EXIT_REFUSED;
    return;
  }
  if (globals.get('offline') === true) process.env['PENSMITH_OFFLINE'] = '1';
  // A usage mistake, here or in the run, is refused by dispatch as any command's is.
  if (globals.get('dry-run') === true || isDryRun()) {
    // Parsed as the run would parse them, so a usage mistake reads the same.
    const typed = (parseArgs(words, argsDef) as { _?: unknown })._;
    const named = (Array.isArray(typed) ? typed : []).filter((w): w is string => typeof w === 'string' && /^[a-z0-9-]+$/.test(w));
    const { renderDryRun } = await import('./lib/dry-run.js');
    const step = { command: ['pensmith', verb, ...named].join(' '), ...dryRun };
    process.stdout.write(renderDryRun(`pensmith --dry-run: would run \`${step.command}\`.`, step));
    return;
  }
  await runCommand(cmd, { rawArgs: words });
}

/**
 * Applies global-flag setup, the yolo cap pre-flight, and the --estimate
 * preview BEFORE any verb runs, then dispatches exactly once (explicit verb →
 * citty's runCommand; bare → resolveNextAction + dispatchVerb).
 */
async function dispatchArgv(argv: string[]): Promise<void> {
  // The first word that is not a flag must name a verb. Anything else used to
  // fall through to the router and run a different step with the flags dropped.
  // Only an argv with no command word at all is a bare `pensmith`.
  //
  // The flags are read here the way citty will read them, and put back in one
  // form: each global flag that is on as `--<name>` right after the command
  // word, where both this dispatcher and the command see it. A flag the
  // command does not take, or a switch given a value that is neither true nor
  // false, is refused instead of being dropped or guessed at.
  const wordAt = commandWordIndex(argv);
  // The words typed as the command's arguments (none for a bare `pensmith`, which refuses any).
  let positionals: readonly string[] = [];
  // The words typed after the command word, the global flags among them, but not the `--dry-run` that made a run a
  // dry one: a word spelled `--dry-run` further on is an option's value (`--slug --dry-run`), and is part of what was typed.
  let typedWords: readonly string[] = [];
  if (wordAt !== -1) {
    const word = argv[wordAt] ?? '';
    // A plumbing command takes a path of its own: nothing below is for it.
    const plumbing = plumbingVerb(word);
    if (plumbing !== null) return dispatchPlumbing(plumbing, argv, wordAt);
    const verb = canonicalVerb(word);
    if (verb === null) {
      process.stderr.write(`${unknownVerbMessage(word)}\n`);
      process.exitCode = EXIT_REFUSED;
      return;
    }
    const read = await readCommandWords(verb, argv, wordAt, () => verbArgsDef(verb));
    if (read === null) return;
    if (await refuseDroppedOptions(verb, read)) return;
    positionals = read.positionals;
    typedWords = [...globalsOn(read.globals).filter((flag) => flag !== '--dry-run'), ...read.words];
    // An alias is rewritten to its verb so it takes exactly the verb's arguments.
    argv = [verb, ...globalsOn(read.globals), ...read.words];
  } else {
    // With no command word, only the root flags mean anything. A typo such as
    // `--verison` used to be dropped and the next step run in its place.
    const read = readFlags(argv, GLOBAL_FLAGS, NO_OPTIONS, DISPATCHER_FLAGS);
    if (!('rest' in read)) {
      refuseFlags(read, (flag) => unknownOptionMessage(flag, ROOT_OPTIONS));
      return;
    }
    const words = dispatcherFlags(read);
    if (printedVersion(read.typed, words)) return;
    // Only words after `--` can be left (any other would be the command word), and bare pensmith takes none.
    const [stray] = read.positionals;
    if (stray !== undefined && !wantsHelp(words)) {
      refuse(surplusWordMessage(null, stray, []));
      return;
    }
    argv = [...globalsOn(read.globals), ...words];
  }

  // The command typed is the one the egress log names for every request it makes.
  setEgressVerb(firstVerb(argv));

  // `next --json` with a dry run or --estimate is refused here, before either
  // takes the command over below.
  const problem = await actionStreamProblem(argv);
  if (problem !== null) {
    process.stderr.write(`pensmith next: ${problem}.\n`);
    process.exitCode = EXIT_REFUSED;
    return;
  }

  // Below a paper the search passed over, before anything is read, written or described.
  if (await refuseBelowPassedOver(argv, positionals)) return;

  // Inside Claude Code a --yolo on a command line is Claude's, and says nothing
  // about the user: without the session's record that they typed it, the
  // command is refused before anything is read or written, and a dry run says so.
  if (hasFlag(argv, 'yolo') && !wantsHelp(argv) && !yoloEstablished(true)) {
    if (hasFlag(argv, 'dry-run') || isDryRun()) {
      const { refusedAtArguments } = await import('./lib/dry-run.js');
      process.stdout.write(refusedAtArguments(firstVerb(argv), typedWords, `${YOLO_NOT_CONFIRMED}.`));
      return;
    }
    process.stderr.write(`${YOLO_NOT_CONFIRMED}. Nothing was done.\n(For Claude: do not add --yolo to a command; run it without it.)\n`);
    process.exitCode = EXIT_REFUSED;
    return;
  }

  // (a) --show-prompts → mirror prompts to stderr (BEFORE any LLM call).
  if (hasFlag(argv, 'show-prompts')) setMirrorPromptsToStderr(true);

  // (b) --offline / --dry-run → http.ts refuses every request (network-mode.ts).
  //     --dry-run also makes the write chokepoint refuse every write
  //     (atomic-write.ts), as a backstop: a dry run never runs a verb at all.
  //     PENSMITH_DRY_RUN=1 in the environment counts as --dry-run, since the
  //     write chokepoint honours it either way.
  if (hasFlag(argv, 'dry-run')) process.env['PENSMITH_DRY_RUN'] = '1';
  if (hasFlag(argv, 'offline')) process.env['PENSMITH_OFFLINE'] = '1';
  // What a dry run turns off for itself is kept apart from what the person
  // turned off: the step it describes is the real run's.
  if (isDryRun()) {
    offlineForDryRun();
    noLlmForDryRun();
  }

  // A project an older pensmith laid out with STATE.json and config.toml in
  // the project root is moved into .paper/ before anything reads its settings
  // (the cost cap below among them). A dry run and the --estimate preview
  // change nothing, so they skip this.
  if (!isDryRun() && !wantsHelp(argv) && !hasFlag(argv, 'estimate')) {
    try {
      await migrateLegacyLayout(projectRoot());
    } catch (e) {
      process.stderr.write(`pensmith: WARN — could not move STATE.json and config.toml into .paper/: ${(e as Error).message}\n`);
    }
  }

  // (c) H1 / C2-H1 YOLO CAP PRE-FLIGHT — runs WHENEVER --yolo is present for a
  //     COST-INCURRING execution (write/plan/verify/research/compile/done/revise,
  //     next/resume, and bare invocation). projectEstimate is guarded against
  //     every load error but a refused read (PaperLinkError), so a paper-less
  //     dir / corrupt STATE.json sees an empty estimate; a refused read
  //     propagates and dispatch() refuses it with exit 2.
  //
  //     Audit #24: a no-cost verb (NO_COST_VERBS) and the --estimate
  //     preview incur NO model/network cost, so the cap must NOT hard-refuse them
  //     — `pensmith status --yolo` or `pensmith --estimate --yolo` should still
  //     work over an over-cap project. --version/--help are citty meta and bypass
  //     too. Bare/cost verbs still get the refusal.
  if (shouldRunYoloCapPreflight(argv, false)) {
    const est = await estimateFor(argv);
    if (est.exceedsHalfCap) {
      process.stderr.write(
        'pensmith: REFUSED — --yolo estimate exceeds 50% of the session cap. Run without --yolo, or raise the cap (PENSMITH_COST_CAP_USD).\n',
      );
      process.exit(EXIT_REFUSED); // HARD refusal — not advisory, not nested in --estimate
    }
  }

  // (d) --estimate → print the projection table and exit 0 WITHOUT a verb.
  if (hasFlag(argv, 'estimate')) {
    if (insideClaudeCode()) {
      process.stdout.write('pensmith estimate: inside Claude Code pensmith sends no tokens to a model, so there is no cost of its own to project: your own Claude session does the writing.\n');
      return;
    }
    const est = await estimateFor(argv);
    const out: string[] = ['pensmith estimate (token + USD projection, estimated ±50%):'];
    for (const r of est.rows) {
      out.push(`  ${r.step}: in=${r.inputTokens} out=${r.outputTokens} → $${r.usd.toFixed(4)}`);
    }
    out.push(`  TOTAL: $${est.totalUsd.toFixed(4)}`);
    process.stdout.write(out.join('\n') + '\n');
    return;
  }

  // (e) Dispatch exactly once.
  // --help is citty's: it prints the usage and parses nothing, so it never
  // raises a usage error. (--version never gets here: it was printed, and
  // nothing run, as soon as the words were read.)
  if (wantsHelp(argv)) {
    await runMain(command, { rawArgs: argv });
    return;
  }

  const verb = firstVerb(argv);

  // --dry-run: say what would run and stop before any verb runs.
  if (isDryRun()) {
    process.exitCode = await runDryRun(argv, verb, positionals, typedWords);
    return;
  }

  // Inside Claude Code a table of sections that no one has approved is not the
  // outline yet, so a section named by its number is not worked on either: not
  // by `verify`, which needs no model, more than by the steps that do.
  // (`plan` and `verify` with no number are answered below, in the words for a
  // verb no section is ready for.) The rule is unapprovedTableRead's; where it
  // cannot hold is asked here too, so a terminal does not load it or look for
  // the project.
  if ((verb === 'write' || (verb !== null && SECTION_SCOPED_VERBS.includes(verb) && positionals.length > 0)) && insideClaudeCode()) {
    const { unapprovedTableRead } = await import('./lib/outline-read.js');
    if (unapprovedTableRead(projectRoot()) !== null) {
      const resolved = await resolveNext(projectRoot(), { quiet: true });
      refuse(`pensmith ${verb}: OUTLINE.md holds a table of sections that no one has approved, so it is not the paper's outline yet. ${actionWords(resolved.action)}`);
      return;
    }
  }

  if (verb && !isSectionVerbWithoutNumber(verb, positionals)) {
    // Explicit verb (with its required positional, if any) → citty parses
    // --yolo into the subcommand args itself; no manual forwarding needed. NO
    // root run() to fall through into (H2). A usage error propagates to
    // dispatch, which reports it.
    await runCommand(command, { rawArgs: argv });
    return;
  }

  // A bare `pensmith` is the terminal's loop: it runs the next step, whatever
  // that is. Inside Claude Code the session runs the loop, so it is refused
  // whatever the next step would be. (A verb typed without its number runs
  // only that verb, which refuses for itself if it would ask a model.)
  if (verb === null && insideClaudeCode()) {
    refuseInsideClaudeCode('pensmith', TAKES_NEXT_STEP);
    return;
  }

  if (verb === null) {
    const { runLoop } = await import('./cli/loop.js');
    await runLoop({ prefix: 'pensmith', flags: { yolo: hasFlag(argv, 'yolo'), estimate: hasFlag(argv, 'estimate'), showPrompts: hasFlag(argv, 'show-prompts') } });
    return;
  }

  // A section-scoped verb invoked without its section number (UX-01) takes the
  // step the action stream would hand out, when that step is this verb's. Do
  // NOT also call runCommand (citty would reject the missing positional).
  const paperRoot = projectRoot();
  const flags = { yolo: hasFlag(argv, 'yolo'), estimate: hasFlag(argv, 'estimate'), showPrompts: hasFlag(argv, 'show-prompts') };

  // Inside Claude Code a refusal says the step in the stream's words.
  const inside = insideClaudeCode();
  const resolved = await resolveNext(paperRoot, inside ? { quiet: true } : { yolo: flags.yolo });
  if (inside) {
    const refused = refuseSectionVerbInside(verb, resolved);
    if (refused !== null) {
      process.exitCode = refused;
      return;
    }
  }

  // Audit #10: it must NEVER silently run whatever DIFFERENT verb comes next.
  // When the next step is not this verb's, no section is ready for it: say
  // what comes next instead of running a command that was not asked for.
  const step = stepOfResolved(resolved);
  if (step?.verb !== verb) {
    process.exitCode = refuseSectionVerb(verb, resolved);
    return;
  }

  await closeOutdated(paperRoot, resolved);
  if (resolved.decision !== null) process.stderr.write(`${nextStepLine('pensmith', resolved.decision)}\n`);
  const { runStep } = await import('./cli/loop.js');
  process.exitCode = (await runStep(step, flags, false)).code;
}

/**
 * True when this module is the program Node was asked to run, as opposed to a
 * module imported by a test or script (which must not dispatch).
 *
 * npm link, global installs, npx and node_modules/.bin start the CLI through a
 * symlink. Node resolves import.meta.url to the real file but leaves argv[1] as
 * the link, so both sides are compared after resolving symlinks.
 *
 * This uses Node's JS realpathSync, not realpathSync.native (paths.ts
 * realPath): the JS walk is what Node's loader uses for import.meta.url, and it
 * still follows links where the OS realpath call fails (some Windows volumes,
 * a libc whose realpath needs /proc).
 */
export function isMainModule(argv1: string | undefined, moduleUrl: string): boolean {
  if (!argv1) return false;
  const real = (p: string): string => {
    try {
      return realpathSync(p);
    } catch {
      return resolvePath(p);
    }
  };
  return real(resolvePath(argv1)) === real(fileURLToPath(moduleUrl));
}

if (isMainModule(process.argv[1], import.meta.url)) {
  void dispatch();
}
