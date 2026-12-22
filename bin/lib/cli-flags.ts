// bin/lib/cli-flags.ts — read a command line's flags the way citty will read them.
//
// citty takes a flag in several spellings (`--dry-run`, `--dryRun`,
// `--dry-run=true`, `--no-dry-run`), turns any value but "false" into true for
// a switch (`--yolo=0` is on), hands a command only the words typed after it
// (`pensmith --yolo done` never reaches done), and quietly ignores a flag the
// command does not declare (`--dryrun`). The dispatcher applies the global
// flags itself, before citty runs, so every one of those forms used to slip
// past it: `research --dry-run=true` ran research, and `add <doi>
// --offline=true` went to the network.
//
// readFlags walks the words the way citty's parser does. It takes the global
// flags out in whatever form they were typed, so the caller can put them back
// in one form, and it refuses (rather than guesses) a flag the command does
// not take and a switch given a value other than true or false. It also sorts
// the other words out: the ones a command takes as its arguments (positionals)
// are told from a flag's value, so the caller can count them, and a word that
// starts with a dash that only looks like `--` (an en or em dash, a minus
// sign: a word processor's or a phone's spelling of a flag) is refused rather
// than passed on, which dropped the flag and ran the step without it.

import type { ArgsDef } from 'citty';

/** `dryRun` → `dry-run`: citty reads a declared name in kebab-case too. */
function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
}

/** `dry-run` → `dryRun`: and in camelCase. */
function camel(name: string): string {
  return name.replace(/-([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/** Every spelling citty accepts for a declared name. */
function spellings(name: string): string[] {
  return [...new Set([name, camel(name), kebab(name)])];
}

/** The options a command declares, in every spelling citty reads them. */
export interface CommandOptions {
  /** Switches (`--force`), which take no value or true / false. */
  switches: ReadonlySet<string>;
  /** Options that take a value (`--slug intro`, `--slug=intro`). */
  valued: ReadonlySet<string>;
  /** Each option as `--help` shows it, for the error that lists them. */
  shown: readonly string[];
  /** The command's positional arguments, as the usage shows them: `<source>` when it is needed, `[n]` when it is not. */
  takes: readonly string[];
}

/** The options `def` declares, and apart from them the positional arguments it takes. */
export function commandOptions(def: ArgsDef): CommandOptions {
  const switches = new Set<string>();
  const valued = new Set<string>();
  const shown: string[] = [];
  const takes: string[] = [];
  for (const [name, arg] of Object.entries(def)) {
    if (arg.type === 'positional') {
      takes.push(arg.required === false ? `[${name}]` : `<${name}>`);
      continue;
    }
    const aliases = 'alias' in arg && arg.alias !== undefined ? [arg.alias].flat() : [];
    const names = [name, ...aliases].flatMap(spellings);
    for (const n of names) (arg.type === 'boolean' ? switches : valued).add(n);
    // A switch that is on unless turned off is typed as --no-<name>.
    shown.push(arg.type === 'boolean' && arg.default === true ? `--no-${kebab(name)}` : `--${kebab(name)}`);
  }
  return { switches, valued, shown, takes };
}

/** What a typed switch value means: on, off, or null for a value that is neither. */
function switchValue(value: string | undefined): boolean | null {
  if (value === undefined || value === 'true') return true;
  if (value === 'false') return false;
  return null;
}

/** The words read: the global flags found (on or off), and every other word, in order. */
export interface FlagsRead {
  globals: Map<string, boolean>;
  rest: string[];
  /**
   * The words that are neither a flag nor an option's value, and every word
   * after `--` (which is not one of them), in order: the command's arguments.
   */
  positionals: string[];
  /**
   * What was typed of the command's own options and of the dispatcher's flags
   * (`help`, `version`), by name in kebab-case: a switch as on or off, an
   * option that takes a value as that value ('' when none came).
   */
  typed: Map<string, boolean | string>;
}

/**
 * Why the words were refused: a flag the command does not take, a switch with
 * a value it cannot mean, or a word that starts with a dash that only looks
 * like `--` (lookalikeFlag gives the flag it looks like).
 */
export type FlagProblem =
  | { kind: 'unknown'; flag: string }
  | { kind: 'value'; message: string }
  | { kind: 'dash'; word: string };

/** The dashes of a word processor or a phone: hyphens, dashes, the horizontal bar, the minus sign, the small and full-width hyphens. */
const DASHES = '\\u2010-\\u2015\\u2212\\uFE58\\uFE63\\uFF0D';

/** A word that starts with one of them. */
const DASH_LOOKALIKE = new RegExp(`^[${DASHES}]`);

/** The hyphens and look-alikes a flag's name is cut from. */
const LEADING_DASHES = new RegExp(`^[-${DASHES}]+`);

/**
 * The flag a word typed with a dash that only looks like `--` was meant to be,
 * spelled with ASCII hyphens (`—dry-run` is `--dry-run`); null for a word that
 * does not start with such a dash, and for a word of dashes alone.
 */
export function lookalikeFlag(word: string): string | null {
  if (!DASH_LOOKALIKE.test(word)) return null;
  const name = word.replace(LEADING_DASHES, '');
  return name === '' ? null : `--${name}`;
}

/**
 * Read `words` (what follows the command, or what precedes it) as citty will.
 *
 * `globals` are the global flags' names; they are taken out of the words in
 * any spelling. `options` are the command's own options, which stay in place.
 * `extra` are further long and short flags the dispatcher itself handles
 * (`help`, `h`, `version`), accepted as they are. Words after `--` are
 * positional and are left alone.
 */
export function readFlags(
  words: readonly string[],
  globals: readonly string[],
  options: CommandOptions,
  extra: ReadonlySet<string>,
): FlagsRead | FlagProblem {
  const found = new Map<string, boolean>();
  const rest: string[] = [];
  const positionals: string[] = [];
  const typed = new Map<string, boolean | string>();
  const globalNamed = (name: string): string | undefined => globals.find((g) => g === kebab(name));
  const badValue = (flag: string, value: string): FlagProblem => ({
    kind: 'value',
    message: `pensmith: ${flag} is a switch: it takes no value, or true or false, not '${value}'.`,
  });

  for (let i = 0; i < words.length; i++) {
    const word = words[i] ?? '';
    if (word === '--') {
      rest.push(...words.slice(i));
      positionals.push(...words.slice(i + 1));
      break;
    }
    if (!word.startsWith('-') || word === '-') {
      // Not a flag, so not read as one: a dash that only looks like `--` is a
      // typo for a flag, and a word that is meant to start so goes after `--`.
      if (DASH_LOOKALIKE.test(word)) return { kind: 'dash', word };
      rest.push(word);
      positionals.push(word);
      continue;
    }
    if (!word.startsWith('--')) {
      // A short flag (`-h`). None but the dispatcher's own exist, and the
      // dispatcher reads each only on its own, never grouped (`-hv`).
      if (word.length !== 2 || !extra.has(word.slice(1))) return { kind: 'unknown', flag: word };
      rest.push(word);
      typed.set(word.slice(1), true);
      continue;
    }
    const eq = word.indexOf('=');
    const name = eq === -1 ? word.slice(2) : word.slice(2, eq);
    const value = eq === -1 ? undefined : word.slice(eq + 1);

    // citty reads every --no-<name> as <name> turned off, whatever <name> is.
    if (name.startsWith('no-')) {
      const base = name.slice(3);
      if (value !== undefined) return { kind: 'value', message: `pensmith: --${name} takes no value.` };
      const global = globalNamed(base);
      if (global !== undefined) found.set(global, false);
      else if (options.switches.has(base)) {
        rest.push(word);
        typed.set(kebab(base), false);
      } else return { kind: 'unknown', flag: word };
      continue;
    }

    const global = globalNamed(name);
    if (global !== undefined) {
      const on = switchValue(value);
      if (on === null) return badValue(`--${global}`, value ?? '');
      found.set(global, on);
      continue;
    }
    if (options.switches.has(name) || extra.has(name)) {
      if (value !== undefined && switchValue(value) === null) return badValue(`--${name}`, value);
      rest.push(word);
      typed.set(kebab(name), switchValue(value) === true);
      continue;
    }
    if (options.valued.has(name)) {
      rest.push(word);
      // `--slug intro`: the next word is the value, whatever it looks like.
      const next = words[i + 1];
      if (value === undefined && next !== undefined && next !== '--') {
        rest.push(next);
        typed.set(kebab(name), next);
        i++;
      } else {
        typed.set(kebab(name), value ?? '');
      }
      continue;
    }
    return { kind: 'unknown', flag: value === undefined ? word : `--${name}` };
  }
  return { globals: found, rest, positionals, typed };
}
