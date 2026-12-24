// bin/lib/generator.ts — what a model provider must do for pensmith, and the
// typed errors a generation can end in.
//
// complete() in anthropic.ts owns the rules every call follows (no-LLM stub,
// offline refusal, model choice, the paper's cost cap, the cost ledger). A
// Generator only turns one request into one answer from one provider:
// generators/anthropic.ts on the official SDK, generators/openai.ts for
// OpenAI-compatible servers. Tests can put a fake one in their place.

import { EXIT_REFUSED } from './exit-codes.js';
import { insideClaudeCodeRefusal } from './host.js';

/** The step a call is made for. Each has its own default effort and token limits. */
export type LlmRole =
  | 'intake'
  | 'research'
  | 'evaluate'
  | 'outline'
  | 'plan'
  | 'write'
  | 'revise'
  | 'verify'
  | 'task';

export const LLM_ROLES: readonly LlmRole[] = ['intake', 'research', 'evaluate', 'outline', 'plan', 'write', 'revise', 'verify', 'task'];

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export interface GenerateRequest {
  model: string;
  /** Empty for none. */
  system: string;
  /** Non-empty; the last turn is the user's (no prefill). */
  messages: ReadonlyArray<{ role: 'user' | 'assistant'; content: string }>;
  /** The output limit, thinking included. */
  maxTokens: number;
  /** How hard the model works; a provider that has no such setting ignores it. */
  effort?: Effort;
  /** A JSON Schema the answer must follow (structured output). */
  jsonSchema?: Record<string, unknown>;
}

/** Tokens one model used. A call that fell back to another model has one row per model. */
export interface UsageRow {
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

/**
 * Characters per token, for an estimate where no provider count exists: the
 * pre-call cost-cap check, and the output of a stream that failed before it
 * reported its total. Current tokenizers give a little under 4.
 */
export const CHARS_PER_TOKEN = 3.5;

/** What `chars` characters come to in tokens, by CHARS_PER_TOKEN. */
export const estimateTokens = (chars: number): number => Math.ceil(chars / CHARS_PER_TOKEN);

/** How the answer ended: in full, at the token limit, declined, or some other way. */
export type StopKind = 'complete' | 'truncated' | 'refused' | 'incomplete';

export interface GenerateResult {
  /** The answer's text blocks, joined; thinking and other blocks are left out. */
  text: string;
  /** The model that produced the answer. */
  model: string;
  stop: StopKind;
  /** The provider's own name for how it stopped (stop_reason, finish_reason). */
  stopReason: string | null;
  refusal?: { category: string | null; explanation: string | null };
  /** The tokens the provider reported; empty when its answer carried no counts, so complete() charges an estimate. */
  usage: UsageRow[];
}

export interface Generator {
  generate(req: GenerateRequest): Promise<GenerateResult>;
}

// ============================================================
//   Errors
// ============================================================

/**
 * A model call that did not give a usable answer. `exitCode` is what the CLI
 * exits with when nothing handles it; `usage` is what the attempt used, so its
 * cost is recorded even though it failed.
 */
export class GenerationError extends Error {
  readonly code: string;
  readonly exitCode: number;
  usage: UsageRow[] = [];
  /**
   * The request may have reached the provider, which may bill it, but no
   * usage came back (the connection broke, or no answer came in time). The
   * call is charged its estimate, so the cost cap still sees it.
   */
  readonly mayHaveBilled: boolean;
  /**
   * `usage` is short of what the call used: the stream failed while the model
   * was thinking, which a stream does not send, before it reported its output
   * total. complete() raises the output to what the step is expected to use.
   */
  outputUncounted = false;
  constructor(code: string, message: string, exitCode = 1, options?: { cause?: unknown; mayHaveBilled?: boolean }) {
    super(message, options);
    this.name = 'GenerationError';
    this.code = code;
    this.exitCode = exitCode;
    this.mayHaveBilled = options?.mayHaveBilled ?? false;
  }
}

/**
 * A model call asked for inside Claude Code, where pensmith makes none: the
 * user's own session does the writing. Nothing was sent and no key was read.
 */
export class InsideClaudeCodeError extends GenerationError {
  constructor() {
    super('LLM_INSIDE_CLAUDE_CODE', insideClaudeCodeRefusal('does this step'), EXIT_REFUSED);
    this.name = 'InsideClaudeCodeError';
  }
}

/** The answer hit its token limit, so it is cut off. It is never saved. */
export class TruncatedError extends GenerationError {
  readonly maxTokens: number;
  constructor(model: string, maxTokens: number) {
    super(
      'LLM_TRUNCATED',
      `${model} stopped at the ${maxTokens}-token output limit, so its answer is cut off; nothing was saved. ` +
      'Run the step again, or raise maxTokens for this role in runtime.json.',
    );
    this.name = 'TruncatedError';
    this.maxTokens = maxTokens;
  }
}

/** The model, or the provider's safety system, declined the request. */
export class RefusalError extends GenerationError {
  readonly category: string | null;
  readonly explanation: string | null;
  constructor(model: string, category: string | null, explanation: string | null) {
    super(
      'LLM_REFUSED',
      `${model} declined this request${category ? ` (category: ${category})` : ''}${explanation ? `: ${explanation}` : ''}. Nothing was saved.`,
      2,
    );
    this.name = 'RefusalError';
    this.category = category;
    this.explanation = explanation;
  }
}

export type ProviderErrorKind =
  | 'auth'
  | 'permission'
  | 'not_found'
  | 'bad_request'
  | 'rate_limited'
  | 'overloaded'
  | 'server'
  | 'timeout'
  | 'connection';

/** The provider answered with an error, or could not be reached. */
export class ProviderError extends GenerationError {
  readonly kind: ProviderErrorKind;
  readonly status: number | null;
  constructor(kind: ProviderErrorKind, status: number | null, message: string, options?: { cause?: unknown; mayHaveBilled?: boolean }) {
    super('LLM_PROVIDER', message, 1, options);
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = status;
  }
}

/**
 * What an error says of an answer that began and stopped partway: nothing was
 * saved, the request is not sent again, and complete() charges what the stream
 * reported or, failing that, its estimate.
 */
export const NOT_SENT_AGAIN_CHARGED =
  'nothing was saved. The request was not sent again, because it may still be billed; ' +
  'what it used so far, or failing that its estimated cost, is counted in .paper/COSTS.jsonl. Run the step again.';

/**
 * The error for a model that missed its deadline: the answer did not start
 * ('head'), or it stopped arriving partway ('idle'). Either way the request
 * may have reached the provider, so it is not sent again and complete() charges
 * what was reported, or its estimate where nothing was.
 */
export function timeoutError(missed: 'head' | 'idle', model: string, timeoutMs: number, cause: unknown): ProviderError {
  const seconds = timeoutMs >= 1000 ? `${Math.round(timeoutMs / 1000)} s` : `${timeoutMs} ms`;
  if (missed === 'idle') {
    return unansweredError('timeout', `${model} stopped sending for ${seconds} partway through its answer; ${NOT_SENT_AGAIN_CHARGED}`, cause);
  }
  return unansweredError(
    'timeout',
    `${model} did not answer within ${seconds}. The request was not sent again, because the ` +
    'first attempt may have reached the API and may still be billed; its estimated cost is counted in .paper/COSTS.jsonl. Run the step again.',
    cause,
  );
}

/**
 * The error for a request that may have reached the provider and got no
 * answer it could use: it is not sent again, and complete() charges what the
 * call reported using or, where it reported nothing, its estimate. `status` is
 * the HTTP status a gateway answered with, if any.
 */
export function unansweredError(kind: ProviderErrorKind, message: string, cause?: unknown, status: number | null = null): ProviderError {
  return new ProviderError(kind, status, message, { ...(cause === undefined ? {} : { cause }), mayHaveBilled: true });
}

/**
 * The error for a server's 5xx answer that mayFollowWork (every one but 529).
 * The server may have sent it after working on the request, as a gateway does
 * for the server behind it, so the request is not sent again and complete()
 * charges its estimate.
 */
export function serverStatusError(status: number, host: string, detail: string, cause?: unknown): ProviderError {
  return unansweredError('server', `${host} answered HTTP ${status}, which can come after the model worked on the request, so it may still be billed; ` +
    `it was not sent again, and its estimated cost is counted in .paper/COSTS.jsonl: ${detail}`, cause, status);
}

/**
 * What a failure says, on one line: the OpenSSL text that a TLS failure
 * carries has a process-specific prefix, a source location and a newline.
 */
export function failureText(message: string): string {
  return message
    .replace(/^[0-9A-F]{8,}:error:[0-9A-F]+:/i, '')
    .replace(/:\.\.\/deps\/openssl\/[^\s:]*:\d+:?/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The error for a connection to `where` that broke after the request was sent (`detail` says how). */
export function brokenConnectionError(where: string, detail: string, cause: unknown): ProviderError {
  return unansweredError('connection', `the connection to ${where} broke after the request was sent (${detail}). It was not sent again, ` +
    'because it may have reached the model and may still be billed; its estimated cost is counted in .paper/COSTS.jsonl. Run the step again.', cause);
}

/**
 * `rows` with the last row's output raised to `tokens`, where it is less: the
 * floor for a stream that failed while the model was thinking (see
 * GenerationError.outputUncounted).
 */
export function withOutputFloor(rows: readonly UsageRow[], tokens: number): UsageRow[] {
  if (rows.length === 0) return [];
  const last = rows[rows.length - 1]!;
  return [...rows.slice(0, -1), { ...last, outputTokens: Math.max(last.outputTokens, tokens) }];
}

/**
 * `rows` (what a failed stream reported) with the last row's output raised to
 * what `streamedChars` characters of answer and thinking come to. A stream
 * reports its output total only in its last event, so one that failed partway
 * reports about none of what it produced.
 */
export function withStreamedOutput(rows: readonly UsageRow[], streamedChars: number, model: string): UsageRow[] {
  if (streamedChars <= 0) return [...rows];
  const streamed = estimateTokens(streamedChars);
  if (rows.length === 0) return [{ model, inputTokens: 0, outputTokens: streamed, cacheReadTokens: 0, cacheWriteTokens: 0 }];
  return withOutputFloor(rows, streamed);
}
