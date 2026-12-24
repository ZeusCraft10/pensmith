// bin/lib/budget.ts — budget assertion + cost ledger + concurrency primitive.
//
// Pre-call gates:
//   Every model call takes a hold with reserveWithinCostCap before anything is
//   sent. The paper's whole spend (every COSTS.jsonl row) plus this call's
//   estimate must stay within the cost cap (PENSMITH_COST_CAP_USD, then
//   [budget] cost_cap_usd in config.toml, then $5), or CostCapExceededError
//   refuses it. While other calls of the paper are running, each of them also
//   counts at its output limit, which it may use all of: a call that would
//   pass the cap beside them waits until one has finished and is then checked
//   again. The hold is released once the call's cost is in the ledger, so
//   sections drafted in parallel cannot together pass the cap. complete() in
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
import { quotedText } from './printable.js';
import { ConfigFileError, readPaperConfigDocumentStrict } from './project-config.js';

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
  const text = typeof v === 'number' ? String(v) : quotedText(v);
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** A key as it was written: bare when it is a plain name, quoted when it holds anything else. */
function keyShown(key: string): string {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : shown(key);
}

/**
 * The paper's cost cap cannot be known, so every model call is refused (exit
 * 2) until it can, a call that costs nothing too: .paper/config.toml exists
 * but cannot be parsed, a cap or a warning level is written where pensmith
 * does not read it, or the cap it or PENSMITH_COST_CAP_USD sets is not an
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

  /** The ending every misplaced setting shares: the cap is unknown, nothing was sent, and where it is read. */
  private static readonly SO = "so the paper's cost cap is unknown and nothing was sent. Write cost_cap_usd (and warn_at_usd) under [budget] and run the step again.";

  /** `budget` is there, but it is not one `[budget]` table. */
  static budgetNotTable(value: unknown): CostCapConfigError {
    const isTables = Array.isArray(value) && value.length > 0 && value.every(isTable);
    return new CostCapConfigError(
      `budget in .paper/config.toml is ${isTables ? 'a list of tables ([[budget]]), not one [budget] table' : `${shown(value)}, not a [budget] table`}, ${CostCapConfigError.SO}`,
    );
  }

  /** A table is named `name`, which is `budget` in other letters. */
  static budgetSpelling(name: string): CostCapConfigError {
    return new CostCapConfigError(
      `[${keyShown(name)}] in .paper/config.toml is not [budget] (the table's name is read in lower case), ${CostCapConfigError.SO}`,
    );
  }

  /** [budget] holds `key`, which pensmith does not read. */
  static unreadKey(key: string): CostCapConfigError {
    return new CostCapConfigError(
      `[budget] in .paper/config.toml holds ${keyShown(key)}, which pensmith does not read (only cost_cap_usd and warn_at_usd), ${CostCapConfigError.SO}`,
    );
  }

  /** `key` looks like a cap or a warning level and is set outside [budget]; `where` says where. */
  static outsideBudget(key: string, where: string): CostCapConfigError {
    return new CostCapConfigError(
      `${keyShown(key)} is set outside [budget] in .paper/config.toml (${where}), ${CostCapConfigError.SO}`,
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

/** Whether `v` is a table of a TOML document (an array of tables is not one). */
function isTable(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** A key as the cap's settings are matched: lower case, with `-` as `_`. */
const normalizedKey = (key: string): string => key.toLowerCase().replace(/-/g, '_');

/** Whether `key` is spelt like one of the cap's two settings, in any case or with dashes. */
const looksLikeCapSetting = (key: string): boolean => /^(?:cost_cap|warn_at)/.test(normalizedKey(key));

/** Where `trail` (table names from the top) is, as a reader of the file would say it. */
function placeOf(trail: readonly string[], inList: boolean): string {
  if (trail.length === 0) return 'at the top level';
  const name = trail.map(keyShown).join('.');
  return `under ${inList ? `[[${name}]]` : `[${name}]`}`;
}

/**
 * The refusal for a cap or a warning level written where it is not read: in
 * `table`, which is at `trail` in the document (a list of tables when
 * `inList`), or in a table below it, a key whose name starts with `cost_cap`
 * or `warn_at` (in any case, with `-` or `_`). The `[budget]` table itself is
 * checked on its own.
 */
function misplacedSetting(table: Record<string, unknown>, trail: readonly string[], inList: boolean): CostCapConfigError | null {
  for (const [key, value] of Object.entries(table)) {
    if (trail.length === 0 && key === 'budget') continue;
    if (looksLikeCapSetting(key)) return CostCapConfigError.outsideBudget(key, placeOf(trail, inList));
    const below: Array<[Record<string, unknown>, boolean]> = isTable(value)
      ? [[value, false]]
      : Array.isArray(value) ? value.filter(isTable).map((t): [Record<string, unknown>, boolean] => [t, true]) : [];
    for (const [inner, innerInList] of below) {
      const found = misplacedSetting(inner, [...trail, key], innerInList);
      if (found) return found;
    }
  }
  return null;
}

/**
 * Refuse a document that holds the cap or the warning level anywhere but in
 * the one `[budget]` table: `budget` is not a table, a table is named
 * `budget` in other letters, `[budget]` holds a key that is neither
 * `cost_cap_usd` nor `warn_at_usd`, or a key spelt like one of them is
 * elsewhere. Each used to be ignored without a word, which ran the paper under
 * the default cap.
 */
function refuseMisplacedSettings(doc: Record<string, unknown>): void {
  if ('budget' in doc && !isTable(doc['budget'])) throw CostCapConfigError.budgetNotTable(doc['budget']);
  for (const name of Object.keys(doc)) {
    if (name !== 'budget' && name.toLowerCase() === 'budget') throw CostCapConfigError.budgetSpelling(name);
  }
  const budget = doc['budget'];
  if (isTable(budget)) {
    for (const key of Object.keys(budget)) {
      if (key !== 'cost_cap_usd' && key !== 'warn_at_usd') throw CostCapConfigError.unreadKey(key);
    }
  }
  const elsewhere = misplacedSetting(doc, [], false);
  if (elsewhere) throw elsewhere;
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
 *   holds a cap or a warning level where it is not read (see
 *   refuseMisplacedSettings), or `cost_cap_usd`, `warn_at_usd` or
 *   PENSMITH_COST_CAP_USD is set to something that is not an amount in
 *   dollars (a mistake in the file is reported whatever the variable says:
 *   the file's other values are unread or wrong too)
 */
export function resolveCostCap(root: string = projectRoot()): CostCap {
  let doc: Record<string, unknown>;
  try {
    doc = readPaperConfigDocumentStrict(root);
  } catch (e) {
    if (e instanceof ConfigFileError) throw CostCapConfigError.unreadable(e);
    throw e;
  }
  refuseMisplacedSettings(doc);
  const table = isTable(doc['budget']) ? doc['budget'] : {};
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
  /**
   * Always false: a call that only the calls running stand in the way of
   * waits for them instead of being refused, so every refusal is the paper's
   * own spending. The wave writer still reads it.
   */
  readonly byHolds: boolean = false;
  constructor(cap: CostCap, spent: number, estimatedAdd: number) {
    super({ scope: 'paper', scopeId: 'cost-cap', cap: cap.capUsd }, spent, estimatedAdd);
    this.name = 'CostCapExceededError';
    this.source = cap.source;
    const raise = 'raise PENSMITH_COST_CAP_USD, or cost_cap_usd under [budget] in .paper/config.toml; ' +
      '.paper/COSTS.jsonl lists what was spent.';
    if (cap.capUsd === 0 && estimatedAdd > 0) {
      this.message = `this step makes a paid call, and the paper's cost cap is $0.00 (${CAP_SOURCE_TEXT[cap.source]}), ` +
        `which allows no paid calls. Nothing was sent. To allow them, ${raise}`;
      return;
    }
    this.message =
      `this step could take the paper past its cost cap: $${spent.toFixed(4)} spent so far plus about ` +
      `$${estimatedAdd.toFixed(4)} for this call is more than the $${cap.capUsd.toFixed(2)} cap (${CAP_SOURCE_TEXT[cap.source]}). ` +
      `Nothing was sent. To allow more, ${raise}`;
  }
}

let warnedAtUsd: number | null = null;

/** What one running call holds against its cost cap. */
interface HeldCall {
  /** What the call is expected to cost. */
  estimate: number;
  /** What it costs if it uses all of its output limit. */
  limit: number;
}

/** A promise, and the function that settles it. */
interface Latch {
  promise: Promise<void>;
  settle: () => void;
}

function latch(): Latch {
  let settle!: () => void;
  const promise = new Promise<void>((resolve) => { settle = resolve; });
  return { promise, settle };
}

/** What one paper's running calls hold against its cost cap, and the latch the checks that wait for them hang on. */
interface PaperHolds {
  /** The checks on this paper take turns, in the order the calls were made: each reads the ledger, then holds or refuses, as one step. */
  turn: Semaphore;
  /** The calls running. Their number, not a sum of dollars, says that none is: a sum can be a crumb left by rounding. */
  held: Set<HeldCall>;
  /** What the running calls are expected to cost together: a running total, each hold adding to it and each release taking off, and 0 when none runs. */
  estimates: number;
  /** What they cost together if each uses all of its output limit, kept the same way. */
  limits: number;
  /** Settled when the next running call gives its hold back, and then replaced by a new one. */
  release: Latch;
}

/** Per paper (its resolved root): the holds of its running calls. */
const holdsByPaper = new Map<string, PaperHolds>();

/** Give back a cost-cap hold. Call it once the call's cost is in the ledger, or the call has failed. */
export type CostCapHold = () => void;

/**
 * Decide whether a call may start, and take its hold when it may. It is
 * refused when what the paper has spent plus the call's estimate is over the
 * cap. Otherwise, while other calls run, it waits as long as each of those
 * counted at its output limit and the call at its estimate would pass the
 * cap, and is checked again as each finishes. With none running a call is
 * checked at its estimate alone: it may use more, and the paper then ends
 * past the cap by at most the call's limit less its estimate, as a run one
 * call at a time may. A call estimated at nothing is never refused, and never
 * waits.
 *
 * A wait always ends: what the call waits for is calls of this process that
 * are running, and each gives its hold back when it settles.
 *
 * The checks on a paper take turns, and a call that waits keeps its turn, so
 * the calls made after it are checked in the order they were made. The cost
 * is delay only: a later call that the paper has no room for at all is
 * refused when its turn comes, not before the waiting call is let through, and
 * a small one that would fit beside the running calls does not go ahead of it.
 */
async function admit(paper: PaperHolds, root: string, estimateUsd: number, limitUsd: number): Promise<HeldCall> {
  for (;;) {
    const cap = resolveCostCap(root);
    // What is held, and the latch of the next release, are read before the
    // ledger: a call that finishes in between has its row written before its
    // hold is given back, so it is counted twice, which is safe, and not at
    // all, which is not. Its release also settles the latch read here, so a
    // wait for it ends at once.
    const running = paper.held.size;
    const { estimates, limits } = paper;
    const released = paper.release.promise;
    const spent = await totalCost({}, root);
    if (estimateUsd > 0) {
      if (spent + estimateUsd > cap.capUsd) throw new CostCapExceededError(cap, spent, estimateUsd);
      if (running > 0 && spent + limits + estimateUsd > cap.capUsd) {
        // Only the calls running stand in the way.
        await released;
        continue;
      }
    }
    const hold: HeldCall = { estimate: estimateUsd, limit: limitUsd };
    paper.held.add(hold);
    paper.estimates += estimateUsd;
    paper.limits += limitUsd;
    if (cap.warnAtUsd !== null && spent + estimates + estimateUsd > cap.warnAtUsd && warnedAtUsd !== cap.warnAtUsd) {
      warnedAtUsd = cap.warnAtUsd;
      process.stderr.write(
        `pensmith: WARN — this paper has spent $${spent.toFixed(2)} of the $${cap.capUsd.toFixed(2)} cost cap ` +
        `(warn_at_usd is $${cap.warnAtUsd.toFixed(2)}).\n`,
      );
    }
    return hold;
  }
}

/**
 * Refuse a paid call that, with everything the paper has spent (every row of
 * .paper/COSTS.jsonl, whatever step it was for), could pass the cost cap;
 * otherwise hold this call against the cap until the returned function is
 * called. A call that the calls running now would take past the cap waits for
 * them instead (see admit). A call estimated at nothing is never refused by a
 * cap that can be read; one that cannot (CostCapConfigError) refuses it like
 * any other. Call it before the request is sent, and release the hold only
 * after the call's cost row is written (a moment counted twice is safe; a
 * moment counted nowhere is not).
 *
 * `estimateUsd` is what the call is expected to cost, and what it is checked
 * at when nothing else is running. `limitUsd` is what it costs if it uses all
 * of its output limit, which is what the calls beside it are held at; it
 * defaults to the estimate and is never less.
 *
 * Holds are kept in this process, which is where a wave write drafts its
 * sections in parallel.
 */
export async function reserveWithinCostCap(estimateUsd: number, root: string = projectRoot(), limitUsd: number = estimateUsd): Promise<CostCapHold> {
  const key = path.resolve(root);
  let paper = holdsByPaper.get(key);
  if (!paper) {
    paper = { turn: new Semaphore(1), held: new Set(), estimates: 0, limits: 0, release: latch() };
    holdsByPaper.set(key, paper);
  }
  const holds = paper;
  const limit = Math.max(limitUsd, estimateUsd);
  // The ledger read is async, so the checks on a paper take turns, in the order
  // the calls were made. A call that adds no cost (a local model priced at 0)
  // cannot take the paper past any cap, not even one it has already passed, and
  // has no room to wait for: it does not queue behind a call that does.
  const hold = estimateUsd > 0
    ? await holds.turn.withLock(() => admit(holds, root, estimateUsd, limit))
    : await admit(holds, root, estimateUsd, limit);
  return () => {
    // Giving a hold back twice does nothing the second time.
    if (!holds.held.delete(hold)) return;
    if (holds.held.size === 0) {
      // Sums of the same amounts can leave a crumb behind.
      holds.estimates = 0;
      holds.limits = 0;
    } else {
      holds.estimates -= hold.estimate;
      holds.limits -= hold.limit;
    }
    const settled = holds.release;
    holds.release = latch();
    settled.settle();
  };
}

/**
 * Run the paid call `call` under a cost-cap hold: `estimateUsd` for the call
 * itself, and `limitUsd` (see reserveWithinCostCap) for the calls beside it.
 * The hold is released when `call` settles, so `call` must write its cost row,
 * on failure too, before it returns or throws.
 *
 * @throws CostCapExceededError / CostCapConfigError — refused; `call` never runs
 */
export async function withinCostCap<T>(estimateUsd: number, root: string | undefined, call: () => Promise<T>, limitUsd: number = estimateUsd): Promise<T> {
  const release = await reserveWithinCostCap(estimateUsd, root, limitUsd);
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
