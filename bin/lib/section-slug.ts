// bin/lib/section-slug.ts — resolve a section's slug for the per-section verbs
// (plan, write, verify, revise, ack).
//
// A section is a phase of the outline, so its folder is the one the outline
// names. With an outline, the slug comes from the outline's section N: a
// section the outline does not have is refused, and so is a --slug that names
// a different folder, since either would make a section folder no outline
// registered. Only with no usable outline does --slug name the folder (tests
// and power users work on a section that way); with neither, the verb is
// refused. These verbs used to fall back to a 'placeholder' slug and work in a
// new `.paper/sections/0N-placeholder/` folder, so the user's real section was
// never touched and the run looked like it had worked.

import { isEngineSlug } from './actions/attention.js';
import { EXIT_REFUSED } from './exit-codes.js';
import { checkedList, lastCheckedOutline, readOutline, unusableOutlineWhy, type OutlineRead } from './outline-read.js';
import { SLUG_MAX, SLUG_RE, projectRoot } from './paths.js';
import { quotedText } from './printable.js';

/** The highest section number: a section folder's number has two digits, as an outline's does. */
export const MAX_SECTION = 99;

/** `raw` as a section number (a positive integer up to 99), or null. */
export function parseSectionNumber(raw: unknown): number | null {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= MAX_SECTION ? n : null;
}

/**
 * `raw` as the section number of `pensmith <verb> <n>`, or the one line (no
 * final newline) that refuses it. The command prints the line, and a dry run
 * says it, so the two read the same.
 */
export function sectionNumberOrWhy(verb: string, raw: unknown): { n: number } | { n: null; why: string } {
  const n = parseSectionNumber(raw);
  return n === null ? { n, why: `pensmith ${verb}: <n> must be a positive integer up to ${MAX_SECTION}; got ${quotedText(raw)}` } : { n };
}

/**
 * Print `line` as a refusal (one line on stderr, exit code 2) when it is one,
 * and say whether it was: `line` is what an argument check found to refuse, or
 * null for nothing.
 */
export function printRefusal(line: string | null): boolean {
  if (line === null) return false;
  process.stderr.write(`${line}\n`);
  process.exitCode = EXIT_REFUSED;
  return true;
}

/**
 * `raw` as the section number of `pensmith <verb> <n>`. Anything else is
 * refused: one line on stderr, exit code 2, and null back.
 */
export function sectionNumberArg(verb: string, raw: unknown): number | null {
  const r = sectionNumberOrWhy(verb, raw);
  if (r.n === null) printRefusal(r.why);
  return r.n;
}

type OutlineList = { sections: ReadonlyArray<{ n: number; slug: string }> } | null;

/** A reader of the paper's section list, and why there is none where the outline is unusable. */
export type OutlineReader = (() => ReturnType<typeof lastCheckedOutline>) & { unusable: () => string | null };

/**
 * A reader of the paper's section list (lastCheckedOutline) that reads it once,
 * when first asked, and hands the same list to every later ask. A command that
 * checks its words against the list and then works on a section reads one list:
 * a list that changes in between cannot pass the check and then be found
 * without the section.
 */
export function outlineReadOnce(root: string): OutlineReader {
  let read: { outline: OutlineRead; list: ReturnType<typeof lastCheckedOutline> } | undefined;
  const once = (): NonNullable<typeof read> => {
    if (read === undefined) {
      const outline = readOutline(root);
      read = { outline, list: checkedList(outline) };
    }
    return read;
  };
  return Object.assign(() => once().list, { unusable: () => unusableOutlineWhy(once().outline) });
}

/**
 * Section `n`'s slug, as resolveSectionSlug finds it, or why it has none (one
 * sentence, without a final stop, for a refusal or a notice).
 */
export function sectionSlugOrWhy(
  paperRoot: string | undefined,
  n: number,
  explicitSlug?: unknown,
  outline?: OutlineList,
  /** Why `outline` is no list, where its reader knows (outlineReadOnce). */
  unusable?: () => string | null,
): { slug: string } | { slug: null; why: string } {
  const explicit = typeof explicitSlug === 'string' && explicitSlug.length > 0 ? explicitSlug : null;
  // A folder name is made from the slug, so one that is not a bare slug is
  // refused here, before any path is built from it.
  if (explicit !== null && !SLUG_RE.test(explicit)) {
    return { slug: null, why: `--slug ${quotedText(explicit)} is not a section slug: use lowercase letters, digits and hyphens` };
  }
  // The engine makes no slug that starts with a hyphen (slugify trims them), and one named here would make a
  // folder like `01---version` from a word the command line took for the slug's value.
  if (explicit !== null && !/^[a-z0-9]/.test(explicit)) {
    return { slug: null, why: `--slug ${quotedText(explicit)} is not a section slug: it must start with a letter or a digit` };
  }
  // The engine makes no longer slug, so a longer one names a folder no
  // proposed outline could register; long enough, it is a name the file
  // system refuses, and that refusal would come as a crash.
  if (explicit !== null && !isEngineSlug(explicit)) {
    return { slug: null, why: `--slug is longer than ${SLUG_MAX} characters (it has ${explicit.length}): use a shorter section slug` };
  }
  let list = outline;
  let why = unusable;
  if (list === undefined) {
    const read = readOutline(paperRoot ?? projectRoot());
    list = checkedList(read);
    why = () => unusableOutlineWhy(read);
  }
  if (list === null) {
    if (explicit !== null) return { slug: explicit };
    const problem = why?.() ?? null;
    if (problem !== null) return { slug: null, why: `section ${n}: ${problem}` };
    return {
      slug: null,
      why: `section ${n} is not in the outline, so there is no such section — ` +
        'run `pensmith outline` first (or `pensmith status` to see the sections), or name the section\'s folder with --slug',
    };
  }
  const registered = list.sections.find((s) => s.n === n)?.slug;
  if (registered === undefined) {
    const have = list.sections.map((s) => s.n).sort((a, b) => a - b).join(', ') || 'none';
    return {
      slug: null,
      why: `section ${n} is not in the outline (its sections are ${have}) — ` +
        'run `pensmith status` to see them, or `pensmith outline` to change the outline',
    };
  }
  if (explicit !== null && explicit !== registered) {
    return {
      slug: null,
      why: `--slug ${explicit} is not section ${n}'s folder: the outline names it '${registered}' — ` +
        'drop --slug, or change the outline with `pensmith outline`',
    };
  }
  return { slug: registered };
}

/**
 * Resolve the slug for section `n`:
 *   - with an outline (outline-read.ts; while a hand edit of OUTLINE.md waits
 *     to be checked, the list as last checked), section `n`'s slug there. An
 *     explicit slug must be that same slug.
 *   - with no usable outline, an explicit, non-empty string slug (--slug).
 * Null when neither gives one, or when an explicit slug is not the outline's.
 *
 * Never throws.
 */
export function resolveSectionSlug(
  paperRoot: string | undefined,
  n: number,
  explicitSlug?: unknown,
  /** The list as lastCheckedOutline read it, for a caller that already has it. */
  outline?: OutlineList,
): string | null {
  return sectionSlugOrWhy(paperRoot, n, explicitSlug, outline).slug;
}

/**
 * What a section verb (`plan`, `write`, `verify`) refuses in the words it was
 * typed with: the one line it prints (no final newline), or null for none. The
 * command and its dry run call the same function, so they say the same.
 */
export interface ArgumentChecks {
  /**
   * `outline` is the section list, for a command that goes on to work with the list it was checked against
   * (outlineReadOnce); asked only if the check gets as far as a slug. Left out, the check reads the list itself.
   */
  refusals: (args: Record<string, unknown>, root: string, outline?: OutlineReader) => string | null;
  /**
   * The reads the command makes of the paper's files before it asks a model for anything, which refuse one that
   * is not where it belongs (a folder, a link out of `.paper/`) by throwing, as the command's own read does. A dry
   * run makes them after the check for a model, as the command does.
   */
  reads?: (args: Record<string, unknown>, root: string) => Promise<void>;
}

/** The line that refuses a section's slug for `why`. */
const slugRefusal = (verb: string, why: string): string => `pensmith ${verb}: ${why}.`;

/**
 * The one line (no final newline) that refuses the slug of section `n` for
 * `pensmith <verb> <n>`, or null when there is one (sectionSlugOrWhy). The
 * command prints it, and a dry run says it.
 */
export function sectionSlugProblem(verb: string, paperRoot: string, n: number, explicitSlug?: unknown, outline?: OutlineReader): string | null {
  const r = sectionSlugOrWhy(paperRoot, n, explicitSlug, outline?.(), outline?.unusable);
  return r.slug === null ? slugRefusal(verb, r.why) : null;
}

/**
 * The slug of section `n` for `pensmith <verb> <n>` (resolveSectionSlug), or
 * null after refusing: one line on stderr and exit code 2.
 */
export function sectionSlugArg(verb: string, paperRoot: string, n: number, explicitSlug?: unknown): string | null {
  const r = sectionSlugOrWhy(paperRoot, n, explicitSlug);
  if (r.slug === null) printRefusal(slugRefusal(verb, r.why));
  return r.slug;
}
