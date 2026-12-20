// bin/lib/actions/attention.ts — the words of a stop, for each case the router asks for the user's attention.
//
// The router explains an attention decision in `why`, for a terminal: "run
// `pensmith plan 2 --force`", "edit that citation, then run `pensmith verify
// 2`". Inside Claude Code that text is wrong twice over. The commands it names
// are not how anything is run there, and it quotes whatever stopped the paper:
// a parse error, an outline title, a registry's answer, a model's refusal.
// Printed by `next --json`, all of it would be read by the session that holds
// the shell.
//
// So nothing of `why` is used here. Each code has its own message, written
// from what the engine itself knows (the section, the verdict names, the
// citation keys), and its own ways forward as verbs with argument arrays. The
// switch below is exhaustive over the router's codes: a case the router gains
// does not compile until it has words.
//
// A stop that asks for a change to one of the paper's own files names the
// file and says that the user makes the change ("by hand", "yourself"). The
// plugin's guard refuses that edit to Claude, so the reader has to be told
// that it is theirs, in their own editor.

import type { Ux02Verb } from '../verbs.js';
import { SLUG_MAX } from '../paths.js';
import { andList, TEXT_VERDICTS } from '../verify/verdict-rows.js';
import type { AttentionDecision } from '../router.js';
import type { StopAction, StopReason, UserCan } from './types.js';

/** What the words need that the decision does not carry. */
export interface AttentionContext {
  /** The section's verification report, when the decision is about a section that has one on disk. */
  report: string | null;
}

// A citation key is whatever a .bib file or a braced citation holds, so it
// can be a sentence. Only a key of plain characters is repeated in a message
// or offered as an argument; any other is counted.
const PLAIN_KEY = /^[A-Za-z0-9][A-Za-z0-9_:.+/-]{0,79}$/;

/** Whether `key` can be repeated as it is: plain characters, 80 at most, nothing a shell or a reader could take for more than a name. */
export function isPlainKey(key: string): boolean {
  return PLAIN_KEY.test(key);
}

/**
 * Whether `slug` is one the engine could have made, and so may be repeated
 * where only the engine's own words go. A proposed outline's slug is SLUG_MAX
 * characters at most; a hand-written outline can hold one of any length, and
 * a long one reads as a sentence.
 */
export function isEngineSlug(slug: string): boolean {
  return slug.length <= SLUG_MAX;
}

/** Section `n` as a sentence names it: with its slug, or by number alone when the slug is longer than any the engine makes. */
export function sectionWords(n: number, slug: string): string {
  return isEngineSlug(slug) ? `section ${n} (${slug})` : `section ${n}`;
}

/** Where work is, as a sentence names it: the section (sectionWords), or the paper as a whole for no section. */
export function workWhere(section: { n: number; slug: string } | null): string {
  return section === null ? 'the paper' : sectionWords(section.n, section.slug);
}

/** How many keys a message names before it only counts the rest. */
const KEYS_SHOWN = 5;

/** `keys` for a sentence: each plain one once, written as its citation, and how many more there are. */
function cited(keys: readonly string[]): string {
  const unique = [...new Set(keys)];
  const shown = unique.filter(isPlainKey).slice(0, KEYS_SHOWN).map((k) => `[@${k}]`);
  const more = unique.length - shown.length;
  if (shown.length === 0) return more === 1 ? 'one citation' : `${more} citations`;
  return andList([...shown, ...(more > 0 ? [`${more} more`] : [])]);
}

// ---- what the user can ask for ----

/** Ask for the next action again: after the user changed something, the router reads the paper as it is then. */
export function continueOn(): UserCan {
  return { say: 'continue', verb: 'next', args: ['--json'], where: 'here' };
}

/** A step for a terminal, as a stop offers it. */
export function inTerminal(verb: Ux02Verb, args: string[], say = 'run this step in a terminal'): UserCan {
  return { say, verb, args, where: 'terminal' };
}

/** The paper's status, in the engine's terminal words. */
export function whereAmI(): UserCan {
  return { say: 'where am I', verb: 'status', args: [], where: 'here' };
}

/** Ask for section `n` to be drafted again. */
export function redo(n: number): UserCan {
  return { say: `redo section ${n}`, verb: 'next', args: ['--json', '--redo', String(n)], where: 'here' };
}

/** Ask for section `n` to be planned again. */
export function replan(n: number): UserCan {
  return { say: `plan section ${n} again`, verb: 'next', args: ['--json', '--replan', String(n)], where: 'here' };
}

/** Ask for work that failed to be tried again, from its first attempt. */
export function retry(): UserCan {
  return { say: 'try again', verb: 'next', args: ['--json', '--retry'], where: 'here' };
}

function keepRetracted(n: number, key: string): UserCan {
  return { say: `keep the retracted source [@${key}]`, verb: 'next', args: ['--json', '--ack', String(n), key], where: 'here' };
}

function checkAgain(n: number): UserCan {
  return { say: `check section ${n} again`, verb: 'verify', args: [String(n)], where: 'here' };
}

function compileAgain(): UserCan {
  return { say: 'compile again', verb: 'compile', args: [], where: 'here' };
}

interface Words {
  reason: StopReason;
  message: string;
  userCan: UserCan[];
  /** Whether the section's verification report holds the details. */
  report?: true;
}

function wordsFor(d: AttentionDecision): Words {
  const n = d.section?.n;
  const named = d.section ? sectionWords(d.section.n, d.section.slug) : 'a section';
  // As a sentence opens.
  const section = named.charAt(0).toUpperCase() + named.slice(1);
  /** The ways forward that are about the decision's section. */
  const forSection = (...make: Array<(n: number) => UserCan>): UserCan[] => (n === undefined ? [] : make.map((m) => m(n)));
  const flagged = d.flagged ?? [];
  // A citation typed as text has no key: its row carries the text itself.
  const keyed = flagged.filter((f) => !TEXT_VERDICTS.has(f.verdict));
  const keys = keyed.map((f) => f.key);

  switch (d.code) {
    case 'state_unreadable':
      return {
        reason: 'needs_user',
        message:
          "The paper's state file (.paper/STATE.json) cannot be read, so the next step cannot be worked out. " +
          'Put the file back yourself, from a backup or from version control, then continue.',
        userCan: [continueOn()],
      };
    case 'library_unreadable':
      return {
        reason: 'needs_user',
        message:
          'The library file (.paper/LIBRARY.json) cannot be read, so it cannot be told whether research has run. ' +
          'Put the file back yourself, from a backup or from version control, then continue.',
        userCan: [continueOn()],
      };
    case 'outline_invalid':
      return {
        reason: 'needs_user',
        message:
          'The outline cannot be used as it is: its list of sections (.paper/OUTLINE.md, or the stored .paper/OUTLINE.json) ' +
          "has a problem that has to be corrected by hand. The paper's status names the problem. Correct it, then continue.",
        userCan: [whereAmI(), continueOn()],
      };
    case 'plan_unreadable':
      return {
        reason: 'needs_user',
        message:
          `${section} has a plan (PLAN.md in its folder) that cannot be read. ` +
          'Repair the file by hand and continue, or have the section planned again, which replaces the plan.',
        userCan: [...forSection(replan), continueOn()],
      };
    case 'plan_status_unknown':
      return {
        reason: 'needs_user',
        message:
          `${section} has a plan (PLAN.md in its folder) whose status is not one this version knows, so its next step cannot be told. ` +
          'Correct the status by hand and continue, or have the section planned again, which replaces the plan.',
        userCan: [...forSection(replan), continueOn()],
      };
    case 'placeholder_draft_no_model':
      return {
        reason: 'blocked',
        message:
          `${section} holds placeholder text, not a draft, and this run cannot replace it: the no-model test setting (PENSMITH_NO_LLM) is on, ` +
          'so a new draft would be another placeholder. Turn that setting off, then have the section drafted again.',
        userCan: forSection(redo),
      };
    case 'verify_could_not_check':
      return {
        reason: 'blocked',
        message:
          `${section} could not be verified: the check stopped before it looked at a single citation. ` +
          "The section's verification report gives the reason. Once that is dealt with, have the section checked again.",
        userCan: [...forSection(checkAgain), whereAmI()],
        report: true,
      };
    case 'draft_cites_no_assigned_source':
      return {
        reason: 'blocked',
        message:
          `${section} failed verification because its draft cites none of the sources assigned to it. ` +
          "A draft is never replaced unasked, so this one is left as it is. Cite an assigned source in the draft yourself (DRAFT.md in the section's folder), where it supports a claim, and continue, " +
          'or have the section planned again with other sources, or have it drafted again, which keeps the current draft as a backup copy.',
        userCan: [...forSection(redo, replan), continueOn()],
        report: true,
      };
    case 'revise_left_draft_unchanged': {
      const retracted = [...new Set(keyed.filter((f) => f.verdict === 'RETRACTED').map((f) => f.key))];
      // Only a plain key can be passed back as an argument, so only those are
      // said to be keepable from here; the others are kept from a terminal.
      const offered = retracted.filter(isPlainKey);
      const elsewhere = retracted.length - offered.length;
      const other = offered.length > 0 ? 'other ' : '';
      const keep =
        retracted.length === 0 ? '' :
          ' A retracted work the paper has to cite, because it discusses the retraction, can be kept instead with your reason on record' +
          `${offered.length > 0 ? `: ${cited(offered)}` : ''}.` +
          (elsewhere === 0 ? '' :
            ` ${elsewhere === 1 ? `One ${other}retracted citation has a key` : `${elsewhere} ${other}retracted citations have keys`} ` +
            `that cannot be passed on from here, so keeping ${elsewhere === 1 ? 'it' : 'them'} is recorded in a terminal.`);
      return {
        reason: 'blocked',
        message:
          `${section} failed verification on ${cited(keys)}, and the last repair left the draft unchanged, ` +
          `so the same repair is not proposed again. Change the flagged citations in the draft yourself (DRAFT.md in the section's folder) and continue, or have the section drafted again.${keep}`,
        userCan: [...forSection(redo, ...offered.map((key) => (m: number) => keepRetracted(m, key))), continueOn()],
        report: true,
      };
    }
    case 'unresolved_entry':
      return {
        reason: 'blocked',
        message:
          `${section} cites ${cited(keys)}, which no registry could confirm, ` +
          "and checking again would give the same answer until the bibliography entry changes. The section's verification report says what each entry lacks. " +
          'Correct the entry in the bibliography (.paper/CITATIONS.bib) by hand, or add the source again, then have the section checked again.',
        userCan: forSection(checkAgain),
        report: true,
      };
    case 'unresolved_offline':
      return {
        reason: 'blocked',
        message:
          `${section} cites ${cited(keys)}, which could not be checked: the network is turned off for this run, so no registry was asked. ` +
          'Continue with the network on, and the section is checked again.',
        userCan: [continueOn()],
        report: true,
      };
    case 'citation_typed_as_text': {
      const typed = flagged.length - keyed.length;
      const one = typed === 1;
      return {
        reason: 'blocked',
        message:
          `${section} failed verification: ${one ? 'one citation' : `${typed} citations`} in its draft ${one ? 'is' : 'are'} typed as plain text, ` +
          `or in a bracket that cannot be read, so ${one ? 'it' : 'they'} cannot be checked.` +
          (keyed.length > 0 ? ` No registry could confirm ${cited(keys)} either.` : '') +
          " The section's verification report shows where. Write each one yourself as a [@key] citation of a work in the library, in the draft (DRAFT.md in the section's folder), and continue, or have the section drafted again.",
        userCan: [...forSection(redo), continueOn()],
        report: true,
      };
    }
    case 'compiled_draft_edited':
      return {
        reason: 'needs_user',
        message:
          'The compiled draft (.paper/DRAFT.md) was edited after it was compiled, and an edit made there is never verified. ' +
          "Make the change yourself in its section instead (DRAFT.md in that section's folder), where it is checked. Compiling again writes the compiled draft from the sections and replaces the edit, so it is not done unasked.",
        userCan: [compileAgain()],
      };
    case 'router_error':
      return {
        reason: 'needs_user',
        message:
          "The next step could not be worked out: reading the paper's files failed in a way that was not expected. Nothing was changed. " +
          "Asking again may be enough; if it is not, the paper's status may show which file is at fault.",
        userCan: [continueOn(), whereAmI()],
      };
    default: {
      const unknown: never = d.code;
      throw new Error(`no words for the attention code ${String(unknown)}`);
    }
  }
}

/** The stop for the attention decision `d`: its own message, no command, and what the user can ask for. */
export function attentionStop(d: AttentionDecision, ctx: AttentionContext): StopAction {
  const words = wordsFor(d);
  return {
    type: 'stop',
    reason: words.reason,
    code: d.code,
    message: words.message,
    report: words.report ? ctx.report : null,
    user_can: words.userCan,
  };
}
