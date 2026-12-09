// bin/lib/budget.ts — budget assertion + cost ledger + concurrency primitive.
//
// Pre-call gates:
//   Every model call takes a hold with reserveWithinCostCap before anything is
//   sent: the paper's whole spend (every COSTS.jsonl row), plus the estimates
//   still held by calls that are running, plus this call's estimate must stay
//   within the cost cap (PENSMITH_COST_CAP_USD, then [budget] cost_cap_usd in
//   config.toml, then $5), or CostCapExceededError refuses it. The hold is
//   released once the call's cost is in the ledger, so sections drafted in
//   parallel cannot all pass against the same total. complete() in
//   anthropic.ts does this for every model call.
//   assertBudget is the general form for one scope's own allowance (the
//   GPTZero score uses it as well as the paper cap). Either way the caller
//   never reaches the paid call when the gate throws; NO post-call gate exists.
//
// Ledger:
//   .paper/COSTS.jsonl is append-only via O_APPEND. atomicAppendFile
//   handles the file open/write/fsync/close. Concurrent appends from parallel
//   sections are atomic for line size <= PIPE_BUF (4KB on POSIX, similar on
//   NTFS). This is the SOLE write path — direct fs.writeFile is forbidden by
//   the eslint chokepoint.
//
// Semaphore:
//   Bounded-parallel primitive. No external dep. In-process only — does NOT
//   coordinate across processes (use proper-lockfile / lock.ts for that).
//   Used by Phase 2+ wave scheduler to bound parallel section drafting.

import path from 'node:path';
import { paperDir, projectRoot } from './paths.js';
import { atomicAppendFile, readFileGuarded } from './atomic-write.js';
import { ConfigFileError, readPaperConfigStrict } from './project-config.js';

export interface BudgetSpec {
  scope: 'paper' | 'section' | 'task';
  scopeId: string;
  cap: number;
}

export interface CostRecord {
  ts: string;
  scope: BudgetSpec['scope'];
  scopeId: string;
  provider: 'anthropic' | 'openai' | 'crossref' | 'openalex' | 'other';
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd: number;
  /**
   * Priced from pensmith's estimate: the request may have been billed, but
   * the provider reported no usage for it.
   */
  estimated?: boolean;
}

/**
 * Thrown by assertBudget when spent + estimatedAdd exceeds spec.cap.
 *
 * Exposes scope / cap / spent / estimatedAdd so callers can format
 * user-facing diagnostics (Phase 2+ TUI) without re-parsing the message.
 */
export class BudgetExceededError extends Error {
  scope: BudgetSpec['scope'];
  cap: number;
  spent: number;
  estimatedAdd: number;
  constructor(spec: BudgetSpec, spent: number, estimatedAdd: number) {
    super(
      `Budget exceeded for ${spec.scope}:${spec.scopeId} — cap=$${spec.cap.toFixed(2)} spent=$${spent.toFixed(4)} estimatedAdd=$${estimatedAdd.toFixed(4)}`,
    );
    this.name = 'BudgetExceededError';
    this.scope = spec.scope;
    this.cap = spec.cap;
    this.spent = spent;
    this.estimatedAdd = estimatedAdd;
  }
}

/** The paper's cost ledger: `<root>/.paper/COSTS.jsonl` (the CLI's cwd by default). */
function costsPath(root: string = projectRoot()): string {
  return path.join(paperDir(root), 'COSTS.jsonl');
}

/**
 * Sum costUsd across COSTS.jsonl, optionally filtered by scope/scopeId.
 *
 * Returns 0 if the file does not exist (a fresh paper has no ledger yet —
 * not an error condition). Malformed lines are skipped defensively;
 * atomicAppendFile guarantees per-line atomicity so this should never
 * happen in practice, but tolerating it costs nothing and protects against
 * manual edits that leave a partial line.
 */
export async function totalCost(
  filter: { scope?: BudgetSpec['scope']; scopeId?: string } = {},
  root: string = projectRoot(),
): Promise<number> {
  const file = costsPath(root);
  let raw: string;
  try {
    raw = await readFileGuarded(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw err;
  }
  let total = 0;
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    let rec: CostRecord;
    try {
      rec = JSON.parse(line) as CostRecord;
    } catch {
      // Defensive: skip malformed line. Per D-46 (O_APPEND atomicity) this
      // should be unreachable, but tolerate it for hand-edited ledgers.
      continue;
    }
    if (filter.scope && rec.scope !== filter.scope) continue;
    if (filter.scopeId && rec.scopeId !== filter.scopeId) continue;
    total += Number(rec.costUsd) || 0;
  }
  return total;
}

/**
 * Pre-call budget gate (D-44). MUST be called BEFORE any paid API request.
 *
 *   await assertBudget({scope, scopeId, cap}, estimateUsd);
 *   const result = await llm.call(...);
 *   await appendCost({...result.usage, scope, scopeId});
 *
 * If totalCost(filter) + estimateUsd > spec.cap, throws BudgetExceededError.
 * The caller's API call is never made — this is the financial-safety
 * boundary.
 *
 * Unlike the paper's cost cap (reserveWithinCostCap), it holds nothing for
 * calls still running: two concurrent calls can both pass before either's
 * appendCost lands. Its one caller (the GPTZero score) runs once per export
 * and also takes a cost-cap hold.
 */
export async function assertBudget(spec: BudgetSpec, estimateUsd: number, root: string = projectRoot()): Promise<void> {
  const spent = await totalCost({ scope: spec.scope, scopeId: spec.scopeId }, root);
  if (spent + estimateUsd > spec.cap) {
    throw new BudgetExceededError(spec, spent, estimateUsd);
  }
}

/**
 * Append a cost record to .paper/COSTS.jsonl via O_APPEND (D-45/D-46).
 *
 * Each record becomes one JSONL line. atomicAppendFile guarantees per-line
 * atomicity for size <= PIPE_BUF (4KB) — well above the ~200-byte typical
 * record size, so concurrent appends from parallel sections never tear.
 *
 * Throws on disk-write failure (D-45 chose hard-fail over silent loss to
 * prevent cost-leakage: if we can't record a cost, we shouldn't have
 * silently paid for it).
 */
export async function appendCost(record: CostRecord, root: string = projectRoot()): Promise<void> {
  const line = JSON.stringify(record) + '\n';
  await atomicAppendFile(costsPath(root), line);
}

// ---------- The paper's cost cap ----------

/** The cost cap when neither PENSMITH_COST_CAP_USD nor config.toml sets one. */
export const DEFAULT_COST_CAP_USD = 5;

export interface CostCap {
  capUsd: number;
  /** Past this total a running-cost warning is printed, once per run. */
  warnAtUsd: number | null;
  source: 'PENSMITH_COST_CAP_USD' | 'config.toml' | 'default';
}

/** A plain number of dollars, 0 or more: `2`, `0.10`, `.5`, quoted or not. Nothing else is read as one. */
const DOLLARS = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** `v` as an amount in dollars (0 or more), or null when it is not one. */
function dollars(v: unknown): number | null {
  // Math.abs turns a written -0 into 0.
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.abs(v) : null;
  if (typeof v === 'string' && DOLLARS.test(v.trim())) return Number(v.trim());
  return null;
}

/** `v` as it was written, quoted when it is text, and cut short when it is long. */
function shown(v: unknown): string {
  const text = typeof v === 'number' ? String(v) : (JSON.stringify(v) ?? String(v));
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/**
 * The paper's cost cap cannot be known, so every model call is refused (exit
 * 2) until it can, a call that costs nothing too: .paper/config.toml exists
 * but cannot be parsed, or the cap it or PENSMITH_COST_CAP_USD sets is not an
 * amount in dollars. Falling back to the default would lift a lower cap the
 * user set, and the mistake is reported whatever the call costs.
 */
export class CostCapConfigError extends Error {
  readonly exitCode = 2;
  private constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'CostCapConfigError';
  }

  /** .paper/config.toml exists but cannot be read or parsed. */
  static unreadable(err: ConfigFileError): CostCapConfigError {
    return new CostCapConfigError(
      `.paper/config.toml ${err.detail}, so the paper's cost cap is unknown and nothing ` +
      'was sent. Fix the file (the cap is cost_cap_usd under [budget]) and run the step again.',
      { cause: err },
    );
  }

  /** `key` under [budget] in .paper/config.toml is there, but is not an amount in dollars. */
  static badSetting(key: 'cost_cap_usd' | 'warn_at_usd', value: unknown): CostCapConfigError {
    const what = key === 'cost_cap_usd' ? "the paper's cost cap is unknown" : 'pensmith cannot tell when to warn about the cost cap';
    return new CostCapConfigError(
      `${key} under [budget] in .paper/config.toml is ${shown(value)}, not a plain number of dollars (0 or more), so ${what} and ` +
      `nothing was sent. Write it like ${key} = ${key === 'cost_cap_usd' ? '0.10 (0 allows no paid calls)' : '2.00'} and run the step again.`,
    );
  }

  /** PENSMITH_COST_CAP_USD is set, but is not an amount in dollars. */
  static badVariable(value: string): CostCapConfigError {
    return new CostCapConfigError(
      `PENSMITH_COST_CAP_USD is ${shown(value)}, not a plain number of dollars (0 or more), so the paper's cost cap is unknown ` +
      'and nothing was sent. Set it like PENSMITH_COST_CAP_USD=0.10 (0 allows no paid calls), or unset it, and run the step again.',
    );
  }
}

/** Whether `e` is a call refused over the cost cap: a paid call that would pass it, or any call while the cap cannot be read. */
export function isCostCapRefusal(e: unknown): e is CostCapExceededError | CostCapConfigError {
  return e instanceof CostCapExceededError || e instanceof CostCapConfigError;
}

/** `key` under [budget]: absent (null), or an amount in dollars; anything else refuses. */
function setting(table: Record<string, unknown>, key: 'cost_cap_usd' | 'warn_at_usd'): number | null {
  if (!(key in table)) return null;
  const usd = dollars(table[key]);
  if (usd === null) throw CostCapConfigError.badSetting(key, table[key]);
  return usd;
}

/**
 * The cost cap for the paper at `root`: PENSMITH_COST_CAP_USD, then
 * `cost_cap_usd` under `[budget]` in .paper/config.toml, then
 * DEFAULT_COST_CAP_USD. `warn_at_usd` comes from the same table. Each is a
 * plain number of dollars, quoted or not; a cap of 0 allows no paid calls.
 *
 * @throws CostCapConfigError — .paper/config.toml exists but does not parse,
 *   or `cost_cap_usd`, `warn_at_usd` or PENSMITH_COST_CAP_USD is set to
 *   something that is not an amount in dollars (a mistake in the file is
 *   reported whatever the variable says: the file's other values are unread
 *   or wrong too)
 */
export function resolveCostCap(root: string = projectRoot()): CostCap {
  let table: Record<string, unknown>;
  try {
    table = readPaperConfigStrict(root, 'budget');
  } catch (e) {
    if (e instanceof ConfigFileError) throw CostCapConfigError.unreadable(e);
    throw e;
  }
  const warnAtUsd = setting(table, 'warn_at_usd');
  const configured = setting(table, 'cost_cap_usd');
  const variable = process.env['PENSMITH_COST_CAP_USD'];
  if (variable !== undefined) {
    const env = dollars(variable);
    if (env === null) throw CostCapConfigError.badVariable(variable);
    return { capUsd: env, warnAtUsd, source: 'PENSMITH_COST_CAP_USD' };
  }
  if (configured !== null) return { capUsd: configured, warnAtUsd, source: 'config.toml' };
  return { capUsd: DEFAULT_COST_CAP_USD, warnAtUsd, source: 'default' };
}

const CAP_SOURCE_TEXT: Record<CostCap['source'], string> = {
  PENSMITH_COST_CAP_USD: 'set by PENSMITH_COST_CAP_USD',
  'config.toml': 'set in config.toml',
  default: 'the default',
};

/**
 * A paid call was refused because, with what the paper has spent, it could
 * take the paper past its cost cap. It is a refusal (exit 2), not an error.
 */
export class CostCapExceededError extends BudgetExceededError {
  readonly exitCode = 2;
  readonly source: CostCap['source'];
  /** The estimates held by this paper's calls that were still running. */
  readonly heldUsd: number;
  /**
   * Only the estimates held by calls still running stood in the way: what the
   * paper has spent, plus this call's estimate, fits under the cap. Once those
   * calls finish, the same call may fit.
   */
  readonly byHolds: boolean;
  constructor(cap: CostCap, spent: number, estimatedAdd: number, heldUsd = 0) {
    super({ scope: 'paper', scopeId: 'cost-cap', cap: cap.capUsd }, spent, estimatedAdd);
    this.name = 'CostCapExceededError';
    this.source = cap.source;
    this.heldUsd = heldUsd;
    this.byHolds = heldUsd > 0 && spent + estimatedAdd <= cap.capUsd;
    const raise = 'raise PENSMITH_COST_CAP_USD, or cost_cap_usd under [budget] in .paper/config.toml; ' +
      '.paper/COSTS.jsonl lists what was spent.';
    if (cap.capUsd === 0 && estimatedAdd > 0) {
      this.message = `this step makes a paid call, and the paper's cost cap is $0.00 (${CAP_SOURCE_TEXT[cap.source]}), ` +
        `which allows no paid calls. Nothing was sent. To allow them, ${raise}`;
      return;
    }
    const held = heldUsd > 0 ? `, about $${heldUsd.toFixed(4)} for calls still running,` : '';
    this.message =
      `this step could take the paper past its cost cap: $${spent.toFixed(4)} spent so far${held} plus about ` +
      `$${estimatedAdd.toFixed(4)} for this call is more than the $${cap.capUsd.toFixed(2)} cap (${CAP_SOURCE_TEXT[cap.source]}). ` +
      `Nothing was sent. ${this.byHolds ? 'Run the step again once the calls running now have finished. ' : ''}To allow more, ${raise}`;
  }
}

let warnedAtUsd: number | null = null;

/** Per paper (its resolved root): the estimates held by calls still running. */
const heldByPaper = new Map<string, number>();
/** Per paper: a lock around each cap check, so check and hold happen as one step, in call order. */
const checkLocks = new Map<string, Semaphore>();

/** Give back a cost-cap hold. Call it once the call's cost is in the ledger, or the call has failed. */
export type CostCapHold = () => void;

/**
 * Refuse a paid call that, with everything the paper has spent (every row of
 * .paper/COSTS.jsonl, whatever step it was for) and the estimates held by its
 * calls still running, could pass the cost cap; otherwise hold this call's
 * estimate against the cap until the returned function is called. A call
 * estimated at nothing is never refused by a cap that can be read; one that
 * cannot (CostCapConfigError) refuses it like any other. Call it
 * before the request is sent, and release the hold only after the call's cost
 * row is written (a moment counted twice is safe; a moment counted nowhere
 * is not).
 *
 * Holds are kept in this process, which is where a wave write drafts its
 * sections in parallel. The estimate is what the call is expected to use, not
 * its output limit, so a call can end a little past its estimate and the paper
 * a little past the cap; the next call is then refused.
 */
export async function reserveWithinCostCap(estimateUsd: number, root: string = projectRoot()): Promise<CostCapHold> {
  const key = path.resolve(root);
  // The ledger read is async; the checks on one paper take turns, in the order
  // they were made.
  let lock = checkLocks.get(key);
  if (!lock) {
    lock = new Semaphore(1);
    checkLocks.set(key, lock);
  }
  await lock.withLock(async () => {
    const cap = resolveCostCap(root);
    const spent = await totalCost({}, root);
    const held = heldByPaper.get(key) ?? 0;
    // A call that adds no cost (a local model priced at 0) cannot take the
    // paper past any cap, not even one it has already passed.
    if (estimateUsd > 0 && spent + held + estimateUsd > cap.capUsd) throw new CostCapExceededError(cap, spent, estimateUsd, held);
    heldByPaper.set(key, held + estimateUsd);
    if (cap.warnAtUsd !== null && spent + held + estimateUsd > cap.warnAtUsd && warnedAtUsd !== cap.warnAtUsd) {
      warnedAtUsd = cap.warnAtUsd;
      process.stderr.write(
        `pensmith: WARN — this paper has spent $${spent.toFixed(2)} of the $${cap.capUsd.toFixed(2)} cost cap ` +
        `(warn_at_usd is $${cap.warnAtUsd.toFixed(2)}).\n`,
      );
    }
  });
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (heldByPaper.get(key) ?? 0) - estimateUsd;
    // Float sums of the same estimates can leave a crumb short of zero.
    if (left > 1e-12) heldByPaper.set(key, left);
    else heldByPaper.delete(key);
  };
}

/**
 * Run the paid call `call` under a cost-cap hold of `estimateUsd` (see
 * reserveWithinCostCap). The hold is released when `call` settles, so `call`
 * must write its cost row, on failure too, before it returns or throws.
 *
 * @throws CostCapExceededError / CostCapConfigError — refused; `call` never runs
 */
export async function withinCostCap<T>(estimateUsd: number, root: string | undefined, call: () => Promise<T>): Promise<T> {
  const release = await reserveWithinCostCap(estimateUsd, root);
  try {
    return await call();
  } finally {
    release();
  }
}

// ---------- Semaphore (D-50) ----------

/**
 * In-process bounded-parallel primitive. Constructor validates that
 * maxConcurrency is a positive integer (rejects 0, negative, NaN, and
 * non-integer floats — these all indicate caller bugs).
 *
 * acquire() returns immediately if a slot is free, else queues a waiter
 * resolver. release() pops the next waiter (FIFO via waiters.shift()) and
 * grants its slot. release() throws if called more times than acquire —
 * this catches paired-call bugs early rather than silently letting
 * concurrency drift above max.
 *
 * withLock(fn) is the recommended call site: it pairs acquire+release in a
 * try/finally so an exception in fn cannot leak a slot (HARD-06 / T-15-06b).
 *
 * FIFO guarantee: waiters are resolved in strict FIFO order (waiters.shift()
 * pops the oldest waiter). No starvation under concurrent load.
 *
 * ── BARE-CALLER WARNING (T-15-06b) ──────────────────────────────────────────
 * If you call acquire()/release() directly (outside withLock), YOU MUST wrap
 * the held section in try/finally to avoid a permit leak on exception:
 *
 *   await sem.acquire();
 *   try {
 *     await doWork();          // any throw here …
 *   } finally {
 *     sem.release();           // … is caught; permit always returned
 *   }
 *
 * A leaked permit permanently reduces the pool below maxConcurrency.
 * withLock() already does this; prefer it over bare acquire/release.
 * ────────────────────────────────────────────────────────────────────────────
 */
export class Semaphore {
  private max: number;
  private current = 0;
  private waiters: Array<() => void> = [];

  constructor(maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1) {
      throw new Error(
        `Semaphore: maxConcurrency must be a positive integer; got ${maxConcurrency}`,
      );
    }
    this.max = maxConcurrency;
  }

  async acquire(): Promise<void> {
    if (this.current < this.max) {
      this.current += 1;
      return;
    }
    return new Promise<void>((resolve) => {
      this.waiters.push(() => {
        this.current += 1;
        resolve();
      });
    });
  }

  release(): void {
    if (this.current === 0) {
      throw new Error('Semaphore.release called more times than acquire');
    }
    this.current -= 1;
    const next = this.waiters.shift();
    if (next) next();
  }

  async withLock<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}
