// bin/lib/verbs.ts
//
// WR-03: single source of truth for the verb list. Imported by:
//   - bin/pensmith.ts                (citty subCommands keys)
//   - scripts/verb-table.ts          (the README command table, one row per verb)
//   - tests/cli-verbs.test.ts        (assertion against runtime introspection)
//
// The first sixteen are REQUIREMENTS.md UX-02 (PRD §5.2). `ack` is the
// seventeenth: the only way to let a RETRACTED citation the paper must cite
// pass, with the author's reason (bin/cli/ack.ts). `gate` is the eighteenth:
// it takes back the person's answer to a decision a step stopped for when
// there was no terminal to ask in (bin/cli/gate.ts). Keep the list in step
// with the workflows/*.md filenames.

import { lookalikeFlag } from './cli-flags.js';
import { levenshtein } from './fuzzy.js';

export const UX02_VERBS = [
  'doctor',
  'new',
  'next',
  'status',
  'research',
  'outline',
  'plan',
  'write',
  'verify',
  'compile',
  'done',
  'resume',
  'list',
  'open',
  'sketch',
  'add',
  'ack',
  'gate',
] as const;

export type Ux02Verb = (typeof UX02_VERBS)[number];

/**
 * The verbs that only look: they read the paper, the library or the setup and
 * change nothing. They make no model call, and they run below a paper the
 * search for one passed over (bin/pensmith.ts).
 */
export const LOOK_ONLY_VERBS: ReadonlySet<Ux02Verb> = new Set<Ux02Verb>(['status', 'list', 'doctor', 'open']);

/**
 * The flags of `next --json` that ask for a step by name, in place of the one
 * the paper is at. Each is about the paper it is run in, so the dispatcher
 * treats them as it treats a verb (bin/pensmith.ts).
 */
export const TARGETED_FLAGS = ['redo', 'replan', 'ack', 'retry'] as const;

/** The flags of TARGETED_FLAGS that were typed: given, and not switched off (`--no-retry`). */
export function typedTargetFlags(args: Record<string, unknown>): Array<(typeof TARGETED_FLAGS)[number]> {
  return TARGETED_FLAGS.filter((name) => args[name] !== undefined && args[name] !== false);
}

/**
 * Words users type for a verb under another name. The dispatcher rewrites the
 * alias to its verb before parsing, so the alias takes exactly the verb's
 * arguments and the command table stays unchanged.
 */
export const VERB_ALIASES: Readonly<Record<string, Ux02Verb>> = {
  intake: 'new',
  export: 'done',
};

/**
 * Words that look like verbs but are not, with where that work actually lives.
 * They used to fall through to the router, which ran a different step.
 */
const GPTZERO_HINT = 'The GPTZero score runs inside `pensmith done`';
const NOT_A_VERB_HINTS: Readonly<Record<string, string>> = {
  revise: 'To repair a flagged citation, run `pensmith plan <N> --revise`',
  humanize: 'The humanizer does not run in this version of pensmith; `pensmith done` exports the compiled draft as it is',
  score: GPTZERO_HINT,
  'gpt-zero': GPTZERO_HINT,
  gptzero: GPTZERO_HINT,
  plagiarism: 'The plagiarism check runs inside `pensmith done`',
};

function isVerb(word: string): word is Ux02Verb {
  return (UX02_VERBS as readonly string[]).includes(word);
}

/**
 * The verb a typed word names, through an alias if needed; null when it names
 * none. A plumbing command (below) is not a verb: it has no alias, the error
 * for an unknown command neither lists nor suggests it, and a dry run keeps
 * its account of a step for the verbs here.
 */
export function canonicalVerb(word: string): Ux02Verb | null {
  if (isVerb(word)) return word;
  return Object.hasOwn(VERB_ALIASES, word) ? (VERB_ALIASES[word] ?? null) : null;
}

/**
 * Plumbing: commands the loop runs between the engine and a model, which no
 * person types and no README lists. `submit` hands the engine the answer a
 * worker wrote for an action (bin/cli/submit.ts). They are kept apart from
 * the eighteen verbs so that the verb list stays what a person can ask for:
 * the dispatcher registers both lists, and its usage shows only the verbs.
 */
export const PLUMBING_VERBS = ['submit'] as const;

export type PlumbingVerb = (typeof PLUMBING_VERBS)[number];

/** Every command word the dispatcher registers. */
export type EngineVerb = Ux02Verb | PlumbingVerb;

/** The plumbing command `word` names, spelled exactly; null when it names none. */
export function plumbingVerb(word: string): PlumbingVerb | null {
  return (PLUMBING_VERBS as readonly string[]).includes(word) ? (word as PlumbingVerb) : null;
}

/** The names close enough to `word` to be what the user meant, closest first. */
function closeNames(word: string, names: readonly string[]): string[] {
  const lower = word.toLowerCase();
  return names
    .map((name) => ({ name, d: levenshtein(lower, name) }))
    .filter(({ name, d }) => d <= 2 && d < Math.max(name.length, lower.length) / 2)
    .sort((x, y) => x.d - y.d || x.name.localeCompare(y.name))
    .map(({ name }) => name);
}

/** The "Did you mean" line for a mistyped flag, when one of `names` is close; none otherwise. */
function didYouMean(flag: string, names: readonly string[]): string[] {
  const close = closeNames(flag, names);
  return close.length > 0 ? [`  Did you mean ${close.map((o) => `\`${o}\``).join(' or ')}?`] : [];
}

/** A typed word as an error shows it: on one line, and no longer than a line is. */
function shownWord(word: string): string {
  const one = JSON.stringify(word).slice(1, -1);
  if (one.length <= 60) return one;
  // The first 57 characters and three dots. A character outside the Basic Multilingual Plane (an
  // emoji) is two code units, and a cut between them would show half of one as a broken character.
  const end = /[\uD800-\uDBFF]/.test(one.charAt(56)) ? 56 : 57;
  return `${one.slice(0, end)}...`;
}

/**
 * The sentence that says a word starts with a dash that is not the hyphen of a
 * flag, and the flag it looks like when it names one. `why` follows the first
 * clause, before the full stop.
 */
function lookalikeHint(word: string, flag: string | null, why = ''): string {
  const meant = flag === null ? '' : ` Did you mean \`${shownWord(flag)}\`?`;
  return `'${shownWord(word)}' starts with a dash that is not the hyphen of a flag${why}.${meant}`;
}

/**
 * The text for a word that starts with a dash that only looks like `--` (an
 * en or em dash, a minus sign), with the flag it looks like when it names one
 * (no trailing newline). `subject` is what refuses it: `pensmith`, or
 * `pensmith <verb>`.
 */
export function dashWordMessage(subject: string, word: string): string {
  return `${subject}: ${lookalikeHint(word, lookalikeFlag(word), ', so it is a word, not a flag')} ` +
    'Type a flag with two hyphens from the keyboard, or put `--` before a word that has to start with a dash.';
}

/**
 * What a word left over after the arguments of a verb most likely is, for the
 * verbs where there is a likely answer: from the words typed besides the
 * flags, the sentence that says so, or undefined for any other typing.
 */
const SURPLUS_HINTS: Readonly<Partial<Record<EngineVerb, (positionals: readonly string[]) => string | undefined>>> = {
  // `gate answer <ref> <option>`: a word left over is most likely the rest of a label typed without quotes
  // (`Keep recommended`, `Scope 2`), which reaches the command as several words where it takes one.
  gate: (positionals) =>
    positionals[0] === 'answer'
      ? "The option is one word to the command, so a label with spaces has to be quoted: `pensmith gate answer <ref> 'Keep recommended'`."
      : undefined,
};

/**
 * The text for a word `pensmith <verb>` does not take (no trailing newline),
 * or bare `pensmith` when `verb` is null: `takes` lists the arguments it does
 * take, in the order it takes them (empty for none). `positionals` are the
 * words typed besides the flags, which a verb with a likely meaning for the
 * surplus word (SURPLUS_HINTS) says before the pointer to the usage. It is the
 * one line of a refusal, so a wrapper script can show it.
 */
export function surplusWordMessage(verb: EngineVerb | null, word: string, takes: readonly string[], positionals: readonly string[] = []): string {
  const own = takes.length === 0 ? 'it takes no word besides its flags' : `it takes ${takes.join(' ')} besides its flags`;
  const subject = verb === null ? 'pensmith' : `pensmith ${verb}`;
  const hint = verb === null ? undefined : SURPLUS_HINTS[verb]?.(positionals);
  return `${subject}: '${shownWord(word)}' is not a word ${verb ?? 'pensmith'} takes; ${own}. ${hint === undefined ? '' : `${hint} `}Run \`${subject} --help\` for its usage.`;
}

/** The error text for a first word that is not a verb (no trailing newline). */
export function unknownVerbMessage(word: string): string {
  const shown = shownWord(word);
  const lines = [`pensmith: unknown command '${shown}'.`];
  const hint = Object.hasOwn(NOT_A_VERB_HINTS, word) ? NOT_A_VERB_HINTS[word] : undefined;
  const flag = lookalikeFlag(word);
  if (hint) {
    lines.push(`  ${hint}.`);
  } else if (flag !== null) {
    lines.push(`  ${lookalikeHint(word, flag)} A flag starts with two hyphens from the keyboard.`);
  } else {
    const close = closeNames(word, [...UX02_VERBS, ...Object.keys(VERB_ALIASES)]);
    if (close.length > 0) lines.push(`  Did you mean ${close.map((v) => `\`pensmith ${v}\``).join(' or ')}?`);
  }
  const aliases = Object.entries(VERB_ALIASES).map(([alias, verb]) => `${alias} = ${verb}`).join(', ');
  lines.push(`  Commands: ${UX02_VERBS.join(', ')} (aliases: ${aliases}).`);
  lines.push('  Run `pensmith` with no command to take the next step, or `pensmith --help` for usage.');
  return lines.join('\n');
}

/**
 * The error text for a flag that bare `pensmith` does not take (no trailing
 * newline). `options` are the flags it does take.
 */
export function unknownOptionMessage(flag: string, options: readonly string[]): string {
  const lines = [`pensmith: unknown option '${flag}'.`];
  lines.push(...didYouMean(flag, options));
  lines.push(`  Without a command, pensmith takes only: ${options.join(', ')}.`);
  lines.push('  Run `pensmith --help` for usage.');
  return lines.join('\n');
}

/**
 * The error text for a flag `pensmith <verb>` does not take (no trailing
 * newline). `options` are its own options; `globals` the flags every command takes.
 */
export function unknownVerbOptionMessage(verb: EngineVerb, flag: string, options: readonly string[], globals: readonly string[]): string {
  const lines = [`pensmith ${verb}: unknown option '${flag}'.`];
  lines.push(...didYouMean(flag, [...options, ...globals]));
  if (options.length > 0) lines.push(`  \`pensmith ${verb}\` takes: ${options.join(', ')}.`);
  lines.push(`  Every command also takes: ${globals.join(', ')}.`);
  lines.push(`  Run \`pensmith ${verb} --help\` for usage.`);
  return lines.join('\n');
}

/**
 * The error text for a flag typed before the command that only the command
 * itself could take (no trailing newline): pensmith reads only the global
 * flags there.
 */
export function optionBeforeVerbMessage(verb: EngineVerb, flag: string, globals: readonly string[]): string {
  return [
    `pensmith: '${flag}' is not one of the flags every command takes, so it cannot come before \`${verb}\`.`,
    `  Put it after the command: \`pensmith ${verb} … ${flag}\`.`,
    `  The flags that can come first: ${globals.join(', ')}.`,
  ].join('\n');
}
