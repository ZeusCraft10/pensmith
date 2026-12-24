// bin/lib/anthropic.ts — complete(), the one entry point for model calls.
//
// Every model call in pensmith goes through complete(). Inside Claude Code it
// makes none: there the user's own session does the writing, so complete()
// throws InsideClaudeCodeError before anything else, whatever key, placeholder
// mode or test generator is set (bin/lib/host.ts). A step refuses before it
// gets here; this is the backstop for one that does not.
//
// Everywhere else it applies the rules every call follows, in this order, and
// hands the request itself to a Generator (bin/lib/generator.ts):
//   1. PENSMITH_NO_LLM=1 returns a flagged placeholder, before any key or
//      network is touched (the test stub; verify, compile and done refuse it);
//   2. offline (--offline, --dry-run) refuses, since a model call is egress;
//   3. the provider, model, effort and token limits come from runtime.json
//      (bin/lib/llm-config.ts) and the role's defaults;
//   4. the API key is read from the provider's environment variable;
//   5. the paper's cost cap is checked against everything the paper has
//      spent plus this call's estimate before anything is sent, and, while
//      other calls of the paper run, those at their output limit too (a call
//      that would pass the cap beside them waits for them); the call is held
//      against the cap until its cost is in the ledger (bin/lib/budget.ts);
//   6. the generator runs: generators/anthropic.ts on the official SDK, or
//      generators/openai.ts for OpenAI-compatible servers, both through
//      bin/lib/http.ts;
//   7. the tokens the provider reports are priced and written to
//      .paper/COSTS.jsonl, also when the call failed after using some (a
//      stream that failed while the model was thinking is written with at
//      least the step's expected output, as thinking is billed and not
//      streamed); a call that may have been billed with nothing reported (the
//      connection broke, no answer came in time, or a server answered with a
//      5xx), or an answer that carries no token counts, is written at its
//      estimate;
//   8. only then is the answer checked: cut off at the token limit
//      (TruncatedError), declined (RefusalError), empty, or not the JSON a
//      schema asked for are typed errors, so nothing truncated or refused is
//      ever saved as a section.
//
// The API key is never logged or written anywhere; it reaches only the
// request header.

import { getProviderApiKey, MissingApiKeyError, noKeyMessage } from './runtime.js';
import { appendCost, withinCostCap } from './budget.js';
import type { BudgetSpec } from './budget.js';
import { isNoLlmMode, noLlmPlaceholderText } from './placeholder.js';
import { isOfflineMode, OfflineEgressError } from './network-mode.js';
import { callCost, resolveCall, resolveProviderId, type ResolvedCall } from './llm-config.js';
import { mirrorPrompt } from './session-log.js';
import { insideClaudeCode, refuseInsideClaudeCode, refuseModelStepInTerminal } from './host.js';
import {
  estimateTokens,
  GenerationError,
  InsideClaudeCodeError,
  ProviderError,
  RefusalError,
  TruncatedError,
  withOutputFloor,
  type Effort,
  type Generator,
  type LlmRole,
  type UsageRow,
} from './generator.js';
import { anthropicGenerator } from './generators/anthropic.js';
import { openAiGenerator } from './generators/openai.js';

export { MissingApiKeyError };
export { isNoLlmMode } from './placeholder.js';
export { resolveProviderId } from './llm-config.js';
export {
  GenerationError,
  InsideClaudeCodeError,
  ProviderError,
  RefusalError,
  TruncatedError,
  type Generator,
  type LlmRole,
} from './generator.js';

// ============================================================
//   Public types
// ============================================================

export interface CompleteOptions {
  /** The system prompt; empty for none. */
  system: string;
  /** Conversation turns. Must be non-empty; the last turn must be 'user' (no prefill). */
  messages: Array<{ role: 'user' | 'assistant'; content: string }>;
  /** The step the call is for; it picks the default effort and token limits. Defaults to 'task'. */
  role?: LlmRole;
  /** Use this model, whatever runtime.json says. */
  model?: string;
  /** The output limit, thinking included. Defaults to the role's. */
  maxTokens?: number;
  /** How many output tokens the call is expected to use, for the cost-cap check. Defaults to the role's. */
  expectedOutputTokens?: number;
  /** Defaults to the role's effort in runtime.json, then the role's default. */
  effort?: Effort;
  /** A JSON Schema the answer must follow; the parsed answer is returned as `json`. */
  jsonSchema?: Record<string, unknown>;
  /** Labels for the cost ledger row. */
  scope?: BudgetSpec['scope'];
  scopeId?: string;
  /**
   * The paper the call is for: its cost cap applies and its ledger gets the
   * row. Defaults to the cwd, which is the paper for every CLI verb.
   */
  paperRoot?: string;
}

export interface CompleteResult {
  /** The answer's text (thinking left out). */
  text: string;
  /** Input tokens the provider reported, over every model that ran. */
  inputTokens: number;
  /** Output tokens the provider reported, thinking included. */
  outputTokens: number;
  /** The model that produced the answer. */
  model?: string;
  /** What the call cost, as written to COSTS.jsonl. */
  costUsd?: number;
  /** The parsed answer, when a jsonSchema was given. */
  json?: unknown;
  /** True when no model ran (PENSMITH_NO_LLM): `text` is a placeholder, not content. */
  placeholder?: boolean;
}

// ============================================================
//   Generator selection
// ============================================================

let generatorOverride: Generator | null = null;

/**
 * Tests only: make every complete() call use `gen` (null restores the real
 * providers). No API key is needed while it is set; every other rule applies.
 */
export function _setGeneratorForTest(gen: Generator | null): void {
  generatorOverride = gen;
}

async function generatorFor(call: ResolvedCall): Promise<Generator> {
  // No generator is handed out inside Claude Code, and the key is not read.
  if (insideClaudeCode()) throw new InsideClaudeCodeError();
  if (generatorOverride) return generatorOverride;
  // The key value goes only to the generator, which puts it in a request header.
  const apiKey = await getProviderApiKey(call.providerId);
  const opts = { apiKey, ...(call.baseUrl ? { baseUrl: call.baseUrl } : {}) };
  return call.providerName === 'openai' ? openAiGenerator(opts) : anthropicGenerator(opts);
}

// ============================================================
//   The check a step makes before it asks the model
// ============================================================

/** Why a step may not ask a model: Claude Code started this process, or no model key is configured. */
export type NoModel = InsideClaudeCodeError | MissingApiKeyError;

/** Throws MissingApiKeyError when no model key is configured (PENSMITH_NO_LLM needs none). */
async function requireKey(): Promise<void> {
  if (isNoLlmMode()) return;
  await getProviderApiKey(await resolveProviderId());
}

/**
 * Throws when this process may not ask a model: InsideClaudeCodeError inside
 * Claude Code, checked first, so the key is not looked for there; else
 * MissingApiKeyError when no model key is configured (PENSMITH_NO_LLM needs
 * none).
 */
export async function requireModel(): Promise<void> {
  if (insideClaudeCode()) throw new InsideClaudeCodeError();
  await requireKey();
}

/** Why this process may not ask a model (as requireModel), or null when it may; any other failure is thrown. */
export async function modelUnavailable(): Promise<NoModel | null> {
  try {
    await requireModel();
    return null;
  } catch (e) {
    if (e instanceof InsideClaudeCodeError || e instanceof MissingApiKeyError) return e;
    throw e;
  }
}

/**
 * Why no model key is configured, or null when one is (or none is needed); any
 * other failure is thrown. The key and nothing else: who started the process
 * is not asked. For the standalone revise command (bin/cli/revise.ts), whose
 * runs that ask no model go ahead inside Claude Code; a new proposal is
 * refused there by runRevise and the shared proposeSwap. A verb's step asks
 * modelUnavailable().
 */
export async function keyMissing(): Promise<MissingApiKeyError | null> {
  try {
    await requireKey();
    return null;
  } catch (e) {
    if (e instanceof MissingApiKeyError) return e;
    throw e;
  }
}

/** Say that `verb`'s step has no model key (with the further line `also`), and stop with exit 1. */
export function refuseNoKey(verb: string, err: MissingApiKeyError, also?: string): { ok: false; mode: 'no-key-configured' } {
  process.stderr.write(noKeyMessage(verb, err, also));
  process.exitCode = 1;
  return { ok: false, mode: 'no-key-configured' };
}

/**
 * Refuse `verb`'s step, which may not ask a model because of `why`. Inside
 * Claude Code: what to type, with `claudeDoes` naming the step as Claude's
 * ("drafts this section"), and exit 2; for a step the action stream does not
 * hand out, `claudeDoes` is `{ what, typeIt }` instead, and the words send the
 * user to a terminal to run `typeIt` (refuseModelStepInTerminal). With no
 * model key: the terminal's no-key message (with the further line `also`), and
 * exit 1.
 */
export function refuseNoModel(
  verb: string,
  why: NoModel,
  claudeDoes: string | { what: string; typeIt: string },
  also?: string,
): { ok: false; mode: 'inside-claude-code' | 'no-key-configured' } {
  if (!(why instanceof InsideClaudeCodeError)) return refuseNoKey(verb, why, also);
  return typeof claudeDoes === 'string'
    ? refuseInsideClaudeCode(`pensmith ${verb}`, claudeDoes)
    : refuseModelStepInTerminal(`pensmith ${verb}`, claudeDoes.what, claudeDoes.typeIt);
}

// ============================================================
//   Cost
// ============================================================

/**
 * Write one COSTS.jsonl row per model the call used; returns the total.
 * `estimated` marks rows priced from pensmith's estimate, not the provider's count.
 */
async function recordCost(call: ResolvedCall, rows: readonly UsageRow[], scope: BudgetSpec['scope'], scopeId: string, paperRoot?: string, estimated = false): Promise<number> {
  let total = 0;
  for (const r of rows) {
    const costUsd = callCost(call, r);
    total += costUsd;
    await appendCost({
      ts: new Date().toISOString(),
      scope,
      scopeId,
      provider: call.providerName,
      model: r.model,
      inputTokens: r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens,
      outputTokens: r.outputTokens,
      costUsd,
      ...(estimated ? { estimated: true } : {}),
    }, paperRoot);
  }
  return total;
}

// ============================================================
//   complete()
// ============================================================

function assertMessages(messages: CompleteOptions['messages']): void {
  if (messages.length === 0) throw new Error('anthropic.ts: complete() requires at least one message');
  const last = messages[messages.length - 1];
  if (last?.role !== 'user') {
    throw new Error(`anthropic.ts: the last message must have role 'user'; got '${last?.role}'`);
  }
  // The Messages API answers an empty user turn with an HTTP 400, after the call was made.
  if (!last.content.trim()) throw new Error('anthropic.ts: complete() was given an empty user message');
}

/**
 * `err` with the runtime.json setting to change when the provider refused the
 * output limit sent for this role as too large (an HTTP 400 naming it).
 */
function withOutputLimitHint(err: unknown, role: LlmRole, maxTokens: number): unknown {
  if (!(err instanceof ProviderError) || err.kind !== 'bad_request') return err;
  if (!/\bmax_(?:completion_)?tokens\b/i.test(err.message)) return err;
  const hinted = new ProviderError(
    err.kind,
    err.status,
    `${err.message}\nThe model takes fewer output tokens than the ${maxTokens} sent for ${role}: ` +
      `set roles.${role}.maxTokens for this provider in runtime.json to the model's limit.`,
    { cause: err },
  );
  hinted.usage = err.usage;
  return hinted;
}

/**
 * Make one model call, under the rules in the file header.
 *
 * @throws InsideClaudeCodeError — Claude Code started this process: no call is made
 * @throws MissingApiKeyError — the provider's key variable is not set
 * @throws CostCapExceededError — the call could take the paper past its cost cap
 * @throws OfflineEgressError — offline, and the call would need the network
 * @throws TruncatedError / RefusalError / ProviderError / GenerationError —
 *   the call did not give a usable answer (its cost is still recorded)
 */
export async function complete(opts: CompleteOptions): Promise<CompleteResult> {
  if (insideClaudeCode()) throw new InsideClaudeCodeError();
  assertMessages(opts.messages);

  if (isNoLlmMode()) {
    return {
      text: noLlmPlaceholderText(opts.messages.at(-1)?.content ?? ''),
      inputTokens: 0,
      outputTokens: 0,
      placeholder: true,
    };
  }

  const call = await resolveCall({
    role: opts.role ?? 'task',
    ...(opts.model ? { model: opts.model } : {}),
    ...(opts.effort ? { effort: opts.effort } : {}),
    ...(opts.maxTokens ? { maxTokens: opts.maxTokens } : {}),
    ...(opts.expectedOutputTokens ? { expectedOutputTokens: opts.expectedOutputTokens } : {}),
  });
  if (isOfflineMode() && !generatorOverride) throw new OfflineEgressError(call.endpoint);
  const generator = await generatorFor(call);

  const chars = opts.system.length + opts.messages.reduce((n, m) => n + m.content.length, 0);
  const expected: UsageRow = {
    model: call.model,
    inputTokens: estimateTokens(chars),
    outputTokens: call.expectedOutputTokens,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  };
  const scope = opts.scope ?? 'task';
  const scopeId = opts.scopeId ?? call.role;
  // A call checked alone is priced at what it is expected to use. The calls
  // running beside it are held at their output limit, which each may use all of.
  const limit = callCost(call, { ...expected, outputTokens: call.maxTokens });
  // The hold ends once the call's cost is in the ledger, where the next check sees it.
  const { result, costUsd } = await withinCostCap(callCost(call, expected), opts.paperRoot, async () => {
    // --show-prompts: what is about to leave the machine, shown before it is sent.
    mirrorPrompt(call.role, call.model, opts.system, opts.messages);
    let result;
    try {
      result = await generator.generate({
        model: call.model,
        system: opts.system,
        messages: opts.messages,
        maxTokens: call.maxTokens,
        ...(call.effort ? { effort: call.effort } : {}),
        ...(opts.jsonSchema ? { jsonSchema: opts.jsonSchema } : {}),
      });
    } catch (err) {
      const failed = err instanceof GenerationError ? err : null;
      if (failed && failed.usage.length > 0) {
        // What a stream reported before it failed; if the model was thinking, at least what the step is expected to output.
        const rows = failed.outputUncounted ? withOutputFloor(failed.usage, call.expectedOutputTokens) : failed.usage;
        await recordCost(call, rows, scope, scopeId, opts.paperRoot, failed.outputUncounted);
      } else if (failed?.mayHaveBilled) {
        // Sent, maybe billed, nothing reported: the cap still has to see it.
        await recordCost(call, [expected], scope, scopeId, opts.paperRoot, true);
      }
      throw withOutputLimitHint(err, call.role, call.maxTokens);
    }
    // An answer with no token counts used something: charge what the call is estimated to have used.
    const counted = result.usage.length > 0;
    if (!counted) result = { ...result, usage: [{ ...expected, model: result.model, outputTokens: estimateTokens(result.text.length) }] };
    return { result, costUsd: await recordCost(call, result.usage, scope, scopeId, opts.paperRoot, !counted) };
  }, limit);

  if (result.stop === 'truncated') throw new TruncatedError(result.model, call.maxTokens);
  if (result.stop === 'refused') {
    throw new RefusalError(result.model, result.refusal?.category ?? null, result.refusal?.explanation ?? null);
  }
  if (result.stop !== 'complete') {
    throw new GenerationError('LLM_INCOMPLETE', `${result.model} stopped without finishing its answer (${result.stopReason ?? 'no stop reason'}); nothing was saved.`);
  }
  if (result.text.trim() === '') {
    throw new GenerationError('LLM_EMPTY', `${result.model} returned no text; nothing was saved.`);
  }
  let json: unknown;
  if (opts.jsonSchema) {
    try {
      json = JSON.parse(result.text);
    } catch {
      throw new GenerationError('LLM_BAD_JSON', `${result.model} did not return the JSON the step asked for; nothing was saved.`);
    }
  }

  return {
    text: result.text,
    inputTokens: result.usage.reduce((n, r) => n + r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens, 0),
    outputTokens: result.usage.reduce((n, r) => n + r.outputTokens, 0),
    model: result.model,
    costUsd,
    ...(opts.jsonSchema ? { json } : {}),
  };
}
