// bin/lib/revise-swap.ts — the revise-swap prompt: what the model that proposes a repair is asked.
//
// The repair of a flagged citation is an agent action (actions/roles.ts,
// `revise-swap`), asked of the worker inside Claude Code and of the provider
// in a terminal, and taken in by `submit` either way. This file renders its
// prompt. The answer is untrusted model output: bin/lib/revise.ts parses it
// with a strict schema and refuses any replacement outside the section's
// assigned sources before anything is shown or applied.

import type { PromptParts } from './actions/brief.js';
import { loadPrompt, interpolate } from './prompt-loader.js';
import type { ReviseSwapVars } from './revise.js';
import { promptFenced, promptText } from './untrusted-fence.js';

/**
 * System prompt for the revise-swap LLM call.
 * The revise-swap prompt already contains a detailed role, constraints, and
 * output format — the system prompt frames the model's overall posture.
 */
const REVISE_SWAP_SYSTEM =
  'You are an academic citation repair assistant. You will receive a ' +
  'verifier-flagged citation and the sources the section may cite, and you ' +
  'answer with the JSON object the prompt describes.';

/** The prompt for `vars`: the system text, and the hash-pinned 'revise-swap' template filled in. */
export function reviseSwapRequest(vars: ReviseSwapVars): PromptParts {
  // The citing sentence is the draft's text, written by a model that read
  // third-party abstracts, and the verifier's reason quotes a registry's
  // title and journal name and lines of a PDF, which whoever published them
  // wrote. Both go in fenced like the sources (which readRepair rendered
  // fenced already); the other values are stripped of anything that could
  // pass for a fence marker.
  const user = interpolate(loadPrompt('revise-swap'), {
    flagged_citekey: promptText(vars.flagged_citekey),
    verifier_reason: promptFenced(vars.verifier_reason),
    claim_context: promptFenced(vars.claim_context),
    available_sources: vars.available_sources,
    voice_hint: promptText(vars.voice_hint),
  });
  return { system: REVISE_SWAP_SYSTEM, user };
}
