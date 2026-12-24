// bin/lib/generators/anthropic.ts — the Anthropic Messages API through the
// official SDK, with the SDK's fetch routed through bin/lib/http.ts.
//
// This is the only file that imports @anthropic-ai/sdk as a value. The client
// is built per request with chokepointFetch, so a model call gets the same
// proxy handling, rate bucket, deadline, offline refusal and response size
// limit as every registry request, and the API key reaches only the request
// header.
//
// Every request streams and waits for finalMessage(): a long draft on a
// thinking model takes minutes, and a non-streaming request sends nothing
// until it is done. Current models put thinking blocks before the text, so
// the answer is the text blocks, read by type. The SDK retries 429 and 529
// answers, honouring retry-after; http.ts refuses to hand it back a request
// that may have reached the API with no answer, or that the API (or a gateway
// before it) answered with another 5xx, which may have come after the model
// worked on it. A request that never left (a refused certificate or tunnel)
// is neither sent again nor charged. A stream that fails after its head arrived
// is charged the usage it reported, its output raised to what it had streamed
// (its total arrives only in its last event), and to the step's expected output
// when the model was thinking, which is billed and not streamed; one that
// reported nothing is charged the call's estimate.
//
// No temperature, top_p or top_k is sent (current models refuse them), and the
// last turn is always the user's (no prefill). Thinking is left at the
// model's default where that is adaptive (the 5.x models); Opus 4.6 to 4.8
// and Sonnet 4.6 run without thinking unless asked, so they are sent
// `thinking: adaptive`. Where the model supports it, a request opts into
// server-side fallbacks, so a safety decline is retried on the model
// Anthropic recommends for it.

import Anthropic from '@anthropic-ai/sdk';
import { causeChain, chokepointFetch, mayFollowWork, mayHaveReachedServer, missedDeadline } from '../http.js';
import {
  EFFORTS,
  GenerationError,
  ProviderError,
  brokenConnectionError,
  failureText,
  serverStatusError,
  timeoutError,
  unansweredError,
  withStreamedOutput,
  type Effort,
  type GenerateRequest,
  type GenerateResult,
  type Generator,
  type StopKind,
  type UsageRow,
} from '../generator.js';

/** The beta that turns on server-side fallbacks with `fallbacks: "default"`. */
const SERVER_FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** What a model takes beyond the basic request. */
interface ModelCaps {
  /** The `output_config.effort` levels it takes; absent, no effort is sent. */
  effort?: readonly Effort[];
  /** It runs without thinking unless `thinking: adaptive` is sent. */
  adaptiveOnRequest?: true;
  /** It accepts `fallbacks: "default"`. */
  fallbacks?: true;
}

/**
 * Each model's capabilities, by model ID. A model not listed (Claude Haiku
 * 4.5, which refuses effort, or one released after this table) gets none of
 * them. Claude Haiku 5.5 has no fallback, and the others without `fallbacks`
 * refuse the field.
 */
const MODELS: ReadonlyMap<string, ModelCaps> = new Map<string, ModelCaps>([
  ['claude-opus-5-5', { effort: EFFORTS, fallbacks: true }],
  ['claude-opus-5', { effort: EFFORTS, fallbacks: true }],
  ['claude-sonnet-5-5', { effort: EFFORTS, fallbacks: true }],
  ['claude-fable-5-2', { effort: EFFORTS, fallbacks: true }],
  ['claude-fable-5-1', { effort: EFFORTS, fallbacks: true }],
  ['claude-fable-5', { effort: EFFORTS, fallbacks: true }],
  ['claude-mythos-5-2', { effort: EFFORTS, fallbacks: true }],
  ['claude-mythos-5-1', { effort: EFFORTS, fallbacks: true }],
  ['claude-mythos-5', { effort: EFFORTS }],
  ['claude-haiku-5-5', { effort: EFFORTS }],
  ['claude-sonnet-5', { effort: EFFORTS }],
  ['claude-opus-4-8', { effort: EFFORTS, adaptiveOnRequest: true }],
  ['claude-opus-4-7', { effort: EFFORTS, adaptiveOnRequest: true }],
  ['claude-opus-4-6', { effort: ['low', 'medium', 'high', 'max'], adaptiveOnRequest: true }],
  ['claude-sonnet-4-6', { effort: ['low', 'medium', 'high', 'max'], adaptiveOnRequest: true }],
  ['claude-opus-4-5', { effort: ['low', 'medium', 'high'] }],
]);

/** `effort`, or the highest level below it in `levels` (another is a 400). */
function effortFor(levels: readonly Effort[], effort: Effort): Effort {
  for (let i = EFFORTS.indexOf(effort); i >= 0; i -= 1) {
    if (levels.includes(EFFORTS[i]!)) return EFFORTS[i]!;
  }
  return levels[0]!;
}

/** How long the response head may take, and how long the stream may then go quiet. */
const STREAM_TIMEOUT_MS = 300_000;
/** The SDK's own limit on one attempt. */
const SDK_TIMEOUT_MS = 600_000;
/** A streamed answer of the largest output is a few MB of events; this is far past it. */
const MAX_STREAM_BYTES = 32 * 1024 * 1024;

export interface AnthropicGeneratorOptions {
  apiKey: string;
  /** Another endpoint for the Messages API; the SDK's default (or ANTHROPIC_BASE_URL) when absent. */
  baseUrl?: string;
  /** How long the response head may take, and the stream may then go quiet (5 minutes when absent). */
  timeoutMs?: number;
}

type Params = Anthropic.Beta.Messages.MessageCreateParamsStreaming;

/** The request body for `req`, as the SDK takes it. */
function anthropicParams(req: GenerateRequest): Params {
  const caps = MODELS.get(req.model);
  const params: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.maxTokens,
    messages: req.messages.map((m) => ({ role: m.role, content: m.content })),
    stream: true,
  };
  if (req.system) params['system'] = req.system;
  if (caps?.adaptiveOnRequest) params['thinking'] = { type: 'adaptive' };
  const outputConfig: Record<string, unknown> = {};
  if (req.effort && caps?.effort) outputConfig['effort'] = effortFor(caps.effort, req.effort);
  if (req.jsonSchema) outputConfig['format'] = { type: 'json_schema', schema: req.jsonSchema };
  if (Object.keys(outputConfig).length > 0) params['output_config'] = outputConfig;
  if (caps?.fallbacks) {
    params['betas'] = [SERVER_FALLBACK_BETA];
    // Newer than this SDK's types; the SDK sends a field it does not know as given.
    params['fallbacks'] = 'default';
  }
  return params as unknown as Params;
}

interface StopDetails {
  category?: string | null;
  explanation?: string | null;
}

function stopKind(reason: string | null | undefined): StopKind {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'complete';
    case 'max_tokens':
    case 'model_context_window_exceeded':
      return 'truncated';
    case 'refusal':
      return 'refused';
    default:
      return 'incomplete';
  }
}

interface RawUsage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  iterations?: Array<RawUsage & { type?: string; model?: string }> | null;
}

function row(model: string, u: RawUsage): UsageRow {
  return {
    model,
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
  };
}

/**
 * The tokens each model used. With a fallback, `usage.iterations` lists every
 * attempt (the declined ones on the requested model, the one that answered on
 * the fallback model) and the top-level usage covers only the last, so the
 * attempts are counted instead.
 */
function usageRows(
  message: { model?: string; usage?: RawUsage | null } | undefined,
  requestedModel: string,
): UsageRow[] {
  const usage = message?.usage;
  if (!usage) return [];
  const served = message?.model || requestedModel;
  const iterations = Array.isArray(usage.iterations) ? usage.iterations : [];
  if (iterations.length > 0) {
    return iterations.map((it) => row(
      typeof it.model === 'string' && it.model ? it.model : it.type === 'fallback_message' ? served : requestedModel,
      it,
    ));
  }
  return [row(served, usage)];
}

/**
 * The answer and thinking characters in the SDK's snapshot of a message that
 * was still streaming. A server can put text in a block's start event rather
 * than in its deltas, and the snapshot holds it; a block that left the field
 * out counts nothing.
 */
function snapshotChars(message: { content?: ReadonlyArray<{ type: string }> } | undefined): number {
  let n = 0;
  for (const block of message?.content ?? []) {
    const { text, thinking } = block as { text?: unknown; thinking?: unknown };
    const part = block.type === 'text' ? text : block.type === 'thinking' ? thinking : undefined;
    if (typeof part === 'string') n += part.length;
  }
  return n;
}

/** The message of the innermost error `err` was caused by: what actually failed under the SDK's wrapping. */
function firstFailure(err: unknown): string {
  return failureText(causeChain(err).at(-1)?.message ?? String(err));
}

/** The error for an answer whose head arrived and that then stopped before it was whole (`detail` says how). */
function stoppedPartwayError(model: string, detail: string, cause: unknown): ProviderError {
  return unansweredError(
    mayHaveReachedServer(cause) ? 'connection' : 'server',
    `the Anthropic API's answer from ${model} stopped partway (${detail}); nothing was saved. The request was not sent again, ` +
    'because it may still be billed; what it used so far, or failing that its estimated cost, is counted in .paper/COSTS.jsonl. Run the step again.',
    cause,
  );
}

/** How far a stream had got when it failed. */
interface Reached {
  /** The response head arrived, so the request reached the API. */
  head: boolean;
  /** message_start arrived and reported what the call used so far. */
  started: boolean;
}

/** A pensmith error for what the SDK threw. */
function providerError(err: unknown, model: string, timeoutMs: number, reached: Reached): GenerationError {
  if (err instanceof GenerationError) return err;
  const missed = missedDeadline(err);
  if (missed) return timeoutError(missed, model, timeoutMs, err);
  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new ProviderError('timeout', null, `the request to the Anthropic API timed out (${model})`, { cause: err });
  }
  if (err instanceof Anthropic.APIConnectionError) {
    if (mayHaveReachedServer(err)) return brokenConnectionError('the Anthropic API', firstFailure(err), err);
    return new ProviderError('connection', null, `could not reach the Anthropic API: ${firstFailure(err)}`, { cause: err });
  }
  if (err instanceof Anthropic.APIError) {
    const status = typeof err.status === 'number' ? err.status : null;
    const apiType = (err.error as { error?: { type?: string } } | undefined)?.error?.type;
    const overloaded = apiType === 'overloaded_error';
    const detail = err.message.replace(/[\r\n]+/g, ' ').slice(0, 300);
    if (status === 401) return new ProviderError('auth', status, 'the Anthropic API rejected the API key (HTTP 401). Check ANTHROPIC_API_KEY, or the apiKeyEnv the provider names in runtime.json.', { cause: err });
    if (status === 403) return new ProviderError('permission', status, `the API key may not use ${model} (HTTP 403): ${detail}`, { cause: err });
    if (status === 404) return new ProviderError('not_found', status, `the Anthropic API does not know the model "${model}" (HTTP 404). Check defaultModel and the role models in runtime.json.`, { cause: err });
    if (status === 429) return new ProviderError('rate_limited', status, `the Anthropic API is rate limiting this key and kept refusing after retries (HTTP 429): ${detail}`, { cause: err });
    if (status === null) {
      // An error event in a stream whose head had arrived: the SDK does not retry it. Before message_start
      // an overloaded_error says the API was too busy to begin, as a 529 does; any other error may have
      // come after the model worked, so its estimate is charged where the stream reported nothing.
      const counted = reached.started ? 'what it used so far is counted in .paper/COSTS.jsonl'
        : overloaded ? 'as it had not started its answer, nothing is charged'
          : 'as it had not reported what it used, its estimated cost is counted in .paper/COSTS.jsonl';
      return new ProviderError(overloaded ? 'overloaded' : 'server', null,
        `the Anthropic API stopped ${model}'s answer partway with ${apiType ?? 'an error'}${overloaded ? ' (it is overloaded)' : ''}; ` +
        `nothing was saved, and ${counted}. ` +
        `Run the step again${overloaded ? ' in a few minutes' : ''}.`, { cause: err, mayHaveBilled: !reached.started && !overloaded });
    }
    // The status decides: only a 529 is the API too busy to start. Any other 5xx may have come after the model worked, whatever its body says.
    if (mayFollowWork(status)) return serverStatusError(status, 'the Anthropic API', detail, err);
    if (status === 529 || overloaded) return new ProviderError('overloaded', status, `the Anthropic API is overloaded and kept refusing after retries (HTTP ${status}). Try again in a few minutes.`, { cause: err });
    return new ProviderError('bad_request', status, `the Anthropic API refused the request${status ? ` (HTTP ${status})` : ''}: ${detail}`, { cause: err });
  }
  // Whatever else fails once the head has arrived (the body ends before message_stop, or breaks) stopped an
  // answer the API had begun. One that breaks before any head may still have been sent.
  if (reached.head) return stoppedPartwayError(model, firstFailure(err), err);
  if (mayHaveReachedServer(err)) return brokenConnectionError('the Anthropic API', firstFailure(err), err);
  return new GenerationError('LLM_FAILED', `the Anthropic request failed: ${err instanceof Error ? err.message : String(err)}`, 1, { cause: err });
}

export function anthropicGenerator(opts: AnthropicGeneratorOptions): Generator {
  return {
    async generate(req: GenerateRequest): Promise<GenerateResult> {
      const timeoutMs = opts.timeoutMs ?? STREAM_TIMEOUT_MS;
      const client = new Anthropic({
        apiKey: opts.apiKey,
        authToken: null,
        ...(opts.baseUrl ? { baseURL: opts.baseUrl } : {}),
        fetch: chokepointFetch({ source: 'generic', purpose: 'model', timeoutMs, maxBodyBytes: MAX_STREAM_BYTES, untrusted: false }),
        maxRetries: 2,
        timeout: SDK_TIMEOUT_MS,
        logLevel: 'warn',
      });
      const stream = client.beta.messages.stream(anthropicParams(req));
      // This SDK's stream does not keep stop_details, which says why a refusal happened.
      const seen: {
        stopDetails: StopDetails | null;
        streamedChars: number;
        /** The SDK's running snapshot of the message, as the last event left it. */
        snapshot: { model?: string; usage?: RawUsage | null; content?: ReadonlyArray<{ type: string }> } | undefined;
        headArrived: boolean;
        thinking: boolean;
        outputReported: boolean;
      } = { stopDetails: null, streamedChars: 0, snapshot: undefined, headArrived: false, thinking: false, outputReported: false };
      stream.on('connect', () => { seen.headArrived = true; });
      stream.on('streamEvent', (event, snapshot) => {
        const { delta, usage, content_block: block } = event as {
          delta?: { stop_details?: StopDetails | null; text?: unknown; thinking?: unknown };
          usage?: unknown;
          content_block?: { type?: string };
        };
        // The SDK drops its snapshot when a body ends without a message_stop, and this keeps the last one.
        seen.snapshot = snapshot;
        if (event.type === 'message_delta') {
          if (delta?.stop_details) seen.stopDetails = delta.stop_details;
          if (usage) seen.outputReported = true;
        }
        if (event.type === 'content_block_start' && (block?.type === 'thinking' || block?.type === 'redacted_thinking')) seen.thinking = true;
        if (event.type === 'content_block_delta') {
          // A stream reports its output total only at the end; a failed one is charged what it sent.
          // Counted as it arrives: the snapshot is the SDK's, and a server may leave its fields out.
          for (const part of [delta?.text, delta?.thinking]) if (typeof part === 'string') seen.streamedChars += part.length;
        }
      });

      let message;
      try {
        message = await stream.finalMessage();
      } catch (err) {
        const partial = stream.currentMessage ?? seen.snapshot;
        const failure = providerError(err, req.model, timeoutMs, { head: seen.headArrived, started: Boolean(partial?.usage) });
        const chars = Math.max(seen.streamedChars, snapshotChars(partial));
        failure.usage = withStreamedOutput(usageRows(partial, req.model), chars, partial?.model || req.model);
        // Thinking is billed, and a stream sends none of it by default, so until a message_delta reports
        // the output total the output charged is short of what was used.
        failure.outputUncounted = seen.thinking && !seen.outputReported;
        throw failure;
      }

      const text = message.content
        .filter((b): b is Extract<typeof b, { type: 'text' }> => b.type === 'text')
        .map((b) => b.text)
        .join('');
      const details = seen.stopDetails ?? (message as { stop_details?: StopDetails | null }).stop_details ?? null;
      const stop = stopKind(message.stop_reason);
      return {
        text,
        model: message.model || req.model,
        stop,
        stopReason: message.stop_reason ?? null,
        ...(stop === 'refused' ? { refusal: { category: details?.category ?? null, explanation: details?.explanation ?? null } } : {}),
        usage: usageRows(message, req.model),
      };
    },
  };
}
