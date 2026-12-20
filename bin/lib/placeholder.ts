// bin/lib/placeholder.ts — recognise text that no model wrote.
//
// PENSMITH_NO_LLM=1 replaces every generation with a fixed placeholder so the
// pipeline can run without a key (tests, demos). That text must never be
// verified, compiled or exported as if it were a paper. Verbs that save a
// placeholder flag the file with `placeholder: true` frontmatter; the gates
// also recognise the placeholder text itself, because older runs saved it
// without the flag.

import { parseFrontmatter, updateFrontmatter } from './frontmatter.js';

/** True when PENSMITH_NO_LLM=1: every model call returns a placeholder. */
export function isNoLlmMode(): boolean {
  return process.env['PENSMITH_NO_LLM'] === '1';
}

/** True once a dry run has turned PENSMITH_NO_LLM on itself. */
let setForDryRun = false;

/**
 * Turn PENSMITH_NO_LLM on for a dry run, so nothing it reads can call a
 * model, remembering whether the person had set it already.
 */
export function noLlmForDryRun(): void {
  if (!isNoLlmMode()) setForDryRun = true;
  process.env['PENSMITH_NO_LLM'] = '1';
}

/**
 * Whether the run being described has no model: PENSMITH_NO_LLM as the person
 * set it. A dry run describes the real run's step, so the setting it turned
 * on itself does not count.
 */
export function noModelInRealRun(): boolean {
  return isNoLlmMode() && !setForDryRun;
}

/** How every PENSMITH_NO_LLM placeholder starts. */
export const NO_LLM_PLACEHOLDER_PREFIX = '[PENSMITH_NO_LLM placeholder';

/** The placeholder complete() returns for a prompt under PENSMITH_NO_LLM. */
export function noLlmPlaceholderText(lastUserMessage: string): string {
  return `${NO_LLM_PLACEHOLDER_PREFIX} — ${lastUserMessage.slice(0, 80)}]`;
}

/** `text` with `placeholder: true` added to its frontmatter (created if absent). */
export function markPlaceholder(text: string): string {
  return updateFrontmatter(text, (fm) => {
    fm['placeholder'] = true;
  });
}

/** True when `text` is placeholder output: flagged, or containing placeholder text. */
export function isPlaceholderText(text: string): boolean {
  if (text.includes(NO_LLM_PLACEHOLDER_PREFIX)) return true;
  try {
    return isPlaceholderParsed(text, parseFrontmatter(text).frontmatter);
  } catch {
    // A body that merely starts with a `---` rule is not frontmatter.
    return false;
  }
}

/**
 * True when `text` (a section's DRAFT.md, or null when there is none) is
 * words someone may have written: not absent, not blank, not placeholder
 * text. Such a draft is replaced only when the author asks for it.
 */
export function isAuthorDraft(text: string | null): boolean {
  return text !== null && text.trim() !== '' && !isPlaceholderText(text);
}

/** isPlaceholderText for `text` whose frontmatter the caller has already parsed. */
export function isPlaceholderParsed(text: string, frontmatter: { placeholder?: unknown }): boolean {
  return text.includes(NO_LLM_PLACEHOLDER_PREFIX) || frontmatter.placeholder === true;
}

/** Text for a saved artifact: flagged when it came from the placeholder path. */
export function artifactText(result: { text: string; placeholder?: boolean }): string {
  return result.placeholder === true ? markPlaceholder(result.text) : result.text;
}
