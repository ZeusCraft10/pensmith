// bin/lib/pacing.ts — how often each registry is asked, and what happens when
// it says "too often".
//
// http.ts sends every request; this file only decides when. It keeps one table
// of published limits, keyed by the host a request goes to (a redirect counts
// against the host it is sent to) and by kind (a lookup of one work, or a
// search). Three rules, the same for every registry:
//
//   - pace: at most `max` requests start in any `perMs`, and at most
//     `concurrency` are open at once. An answer's own rate-limit headers can
//     lower either for the rest of the process, never raise it;
//   - pause: after a 429, or a 503 that says when to come back, every request
//     of that registry and kind waits out the same pause, for a bounded time
//     for that registry and for all of them together;
//   - give way: a Retry-After longer than the longest that is waited for is
//     not, and no further request of that kind is made until it has passed.
//
// All of it lasts one process: a command starts with nothing remembered.

import { Semaphore } from './budget.js';
import { parseRetryAfter, sleep } from './retry.js';

/** A lookup of one work by its identifier, or a search (a query or a filter). */
type RequestKind = 'lookup' | 'search';

interface Limit {
  /** Requests that may start within `perMs`. 1 means evenly spaced, with no burst. */
  max: number;
  perMs: number;
  /** Requests open at once; absent when the registry publishes no such limit. */
  concurrency?: number;
}

interface Registry {
  /** The registry as a message names it. */
  name: string;
  lookup: Limit;
  /** The same object as `lookup` where both kinds draw on one limit; otherwise each kind has its own. */
  search: Limit;
  /** The limits when the request carries the user's contact address. */
  polite?: { lookup: Limit; search: Limit };
  /** Its 429 says `daily_budget` when a free daily allowance is used up. */
  dailyBudget?: true;
  /** The pauses searches sent without a key get in one command, where that is less than every registry gets. */
  searchBudgetMs?: number;
}

const each = (perSecond: number, concurrency?: number): Limit => ({
  max: 1,
  perMs: Math.ceil(1000 / perSecond),
  ...(concurrency !== undefined ? { concurrency } : {}),
});

const one = (name: string, limit: Limit): Registry => ({ name, lookup: limit, search: limit });

const FIVE_MINUTES_MS = 5 * 60_000;
const DAY_MS = 24 * 3_600_000;

/** The published limits, each with the page it is from and the day it was read. */
const REGISTRIES: Readonly<Record<string, Registry>> = {
  // https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/ (2026-12-29):
  // anonymous, a DOI lookup 5/s and a query 1/s, one at a time; with a contact address 10/s and 3/s, three at a time.
  // The rates are for each kind, the number open at once for both together.
  'api.crossref.org': {
    name: 'Crossref',
    lookup: each(5, 1),
    search: each(1, 1),
    polite: { lookup: each(10, 3), search: each(3, 3) },
  },
  // https://help.openalex.org/api/authentication/ (updated 2026-12-25, read 2026-12-29): 10/s without a key.
  'api.openalex.org': { ...one('OpenAlex', each(10)), dailyBudget: true },
  // https://support.datacite.org/docs/rate-limit (2026-12-29): anonymous, 500 requests in 5 minutes from one address;
  // content negotiation for DataCite DOIs, 1000 in 5 minutes.
  'api.datacite.org': one('DataCite', { max: 500, perMs: FIVE_MINUTES_MS }),
  'data.crosscite.org': one('DataCite', { max: 1000, perMs: FIVE_MINUTES_MS }),
  // No limit is published for doi.org itself (read 2026-12-29); five a second is pensmith's own restraint.
  'doi.org': one('doi.org', each(5)),
  // https://info.arxiv.org/help/api/tou.html (2026-12-29): one request every three seconds, one connection at a time.
  'export.arxiv.org': one('arXiv', { max: 1, perMs: 3000, concurrency: 1 }),
  // https://www.ncbi.nlm.nih.gov/books/NBK25497/ (not re-read for this table): 3/s without an API key, which pensmith does not send.
  'eutils.ncbi.nlm.nih.gov': one('PubMed', each(3)),
  // https://openlibrary.org/developers/api (2026-12-29): 1/s for a caller that does not identify itself.
  'openlibrary.org': one('Open Library', each(1)),
  // https://www.semanticscholar.org/product/api (2026-12-29): without a key, one pool shared by every caller.
  // In real sessions on 2026-12-29 its searches without a key got 1 answer in 13 for about 30 seconds of waiting, so
  // research waits 15 seconds for it in all; a request with PENSMITH_S2_API_KEY has a limit of its own and waits as any.
  'api.semanticscholar.org': { ...one('Semantic Scholar', each(1)), searchBudgetMs: 15_000 },
  // https://unpaywall.org/products/api (not re-read for this table): a daily figure only; ten a second is what pensmith asked at before.
  'api.unpaywall.org': one('Unpaywall', each(10)),
};

/** The longest pause pensmith chooses itself, after a refusal that names no time. */
const MAX_PAUSE_MS = 30_000;
/**
 * The longest Retry-After that is waited for. OpenAlex, which finds most of
 * research's works, asked for more than 30 and less than 90 seconds in real
 * sessions on 2026-12-29, and giving way lost most of its searches.
 */
const MAX_RETRY_AFTER_MS = 75_000;
/**
 * The pauses one registry gets in one command; past this, each request is sent
 * once. Room for one wait of the longest kind and some more.
 */
const PAUSE_BUDGET_MS = 120_000;
/**
 * The time one command spends in pauses, of all registries together; those that
 * run at the same time count once. A command may ask one registry after
 * another, so their own budgets alone let it wait past the ten minutes after
 * which Claude Code cuts it off, and it then says nothing. Five minutes leaves
 * as much again for the requests themselves.
 */
const COMMAND_PAUSE_MS = 300_000;
/** A pause longer than this is said on stderr, once for each registry, so that a waiting command does not look hung. */
const ANNOUNCE_ABOVE_MS = 2_000;
/** A registry already named is named again only for a pause longer than this. */
const ANNOUNCE_AGAIN_ABOVE_MS = 15_000;
/** The widest spacing an answer's headers can ask for: below one request in ten seconds no published limit goes. */
const MAX_HEADER_GAP_MS = 10_000;

/** A registry's answer to earlier requests is that it will not take this one yet. No request was made. */
export class RegistryPausedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryPausedError';
  }
}

// ---- one queue of requests under one limit ----

/** The requests open at one host, of every kind: a host counts them together, whatever rate each kind has. */
class Open {
  private active = 0;
  private waiting: Array<() => void> = [];
  /** What an answer's header has lowered the table to. */
  private slots = Infinity;

  lower(slots: number): void {
    this.slots = Math.min(this.slots, slots);
  }

  full(concurrency = Infinity): boolean {
    return this.active >= Math.min(concurrency, this.slots);
  }

  /** Until one of them is over. */
  freed(): Promise<void> {
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  enter(): () => void {
    this.active += 1;
    return () => {
      this.active -= 1;
      for (const wake of this.waiting.splice(0)) wake();
    };
  }
}

class Lane {
  private readonly starts: number[] = [];
  private readonly turn = new Semaphore(1);
  /** What an answer's headers have widened the table's spacing to. */
  private gapMs = 0;

  constructor(private readonly host: Open) {}

  lower(gapMs: number, slots: number): void {
    this.gapMs = Math.max(this.gapMs, gapMs);
    this.host.lower(slots);
  }

  private waitMs(limit: Limit): number {
    const now = Date.now();
    while (this.starts.length > limit.max) this.starts.shift();
    const last = this.starts.at(-1);
    const oldest = this.starts.length >= limit.max ? this.starts[this.starts.length - limit.max] : undefined;
    return Math.max(
      oldest === undefined ? 0 : oldest + limit.perMs - now,
      last === undefined ? 0 : last + this.gapMs - now,
    );
  }

  /**
   * Wait, first come first served, until a request may start, and count it.
   * Gives back the release to call when its answer is in, or null when `open`
   * says it may no longer go (a pause began while it queued).
   */
  async enter(limit: Limit, open: () => boolean): Promise<(() => void) | null> {
    return this.turn.withLock(async () => {
      for (;;) {
        if (!open()) return null;
        if (this.host.full(limit.concurrency)) {
          await this.host.freed();
          continue;
        }
        const wait = this.waitMs(limit);
        if (wait <= 0) break;
        await sleep(wait);
      }
      this.starts.push(Date.now());
      return this.host.enter();
    });
  }
}

// ---- what a registry has told this process ----

interface Gate {
  /** Nothing of this registry and kind starts before this. */
  pausedUntil: number;
  /** Pauses in a row, which the next unbidden pause doubles for. */
  step: number;
  /** Counts the pauses, so that several refusals of requests already sent are one pause. */
  pauses: number;
  /** Nothing is sent before this, and `why` says so. */
  blockedUntil: number;
  why: string;
}

const hosts = new Map<string, Open>();
const lanes = new Map<string, Lane>();
const gates = new Map<string, Gate>();
interface Budget { ms: number; readonly max: number; over: boolean }

// ---- what this command has waited ----

const nothingWaited = () => ({
  /** Pause time each registry has had, and whether it is used up. */
  budgets: new Map<string, Budget>(),
  /** The registries whose pause has been said. */
  said: new Set<string>(),
  /** The time the pauses cover so far, all registries together, and when the latest of them ends. */
  covered: { ms: 0, until: 0 },
});
let command = nothingWaited();

/** Test-only: forget everything this process has learned and counted. */
export function _resetPacingForTest(): void {
  hosts.clear();
  lanes.clear();
  gates.clear();
  command = nothingWaited();
}

/** "about 3 hours", for a wait a Retry-After gave. It is data from outside, so past a day its figure is not repeated. */
function about(ms: number): string {
  if (ms > DAY_MS) return 'more than a day';
  const minutes = Math.round(ms / 60_000);
  const count = (n: number, unit: string): string => `about ${n} ${unit}${n === 1 ? '' : 's'}`;
  return minutes < 60 ? count(Math.max(1, minutes), 'minute') : count(Math.round(minutes / 60), 'hour');
}

/** The queries and filters of the registries, as against a lookup by identifier. */
function kindOf(url: URL): RequestKind {
  const q = url.searchParams;
  const isQuery = ['query', 'search', 'filter', 'term', 'search_query'].some((p) => q.has(p));
  return isQuery ? 'search' : 'lookup';
}

/** A header as a whole number from 1 up, or null: data from outside, read only in this shape. */
function count(value: string | undefined): number | null {
  if (value === undefined || !/^\d{1,7}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return n >= 1 ? n : null;
}

/** An interval header ("1s", "60s", "500ms") in milliseconds, or null. */
function interval(value: string | undefined): number | null {
  const m = /^(\d{1,5})(ms|s|m)?$/.exec(value?.trim() ?? '');
  if (!m) return null;
  const ms = Number(m[1]) * (m[2] === 'ms' ? 1 : m[2] === 'm' ? 60_000 : 1000);
  return ms >= 1 ? ms : null;
}

/** One request's turn at a registry. */
export interface Slot {
  /** The request is over, however it ended. */
  release(): void;
  /**
   * The registry answered. For a refusal (a 429, or a 503 that says when to
   * come back): 'paused' when the pause is set, so ask again and wait it out;
   * 'stands' once the pauses are used up, so this answer is the request's.
   * Null for any other answer. Throws, with the time it will answer, when
   * nothing of this kind is to be sent.
   */
  answered(status: number, headers: Readonly<Record<string, string>>, body: string): Refusal | null;
}

export type Refusal = 'paused' | 'stands';

/**
 * The pacing of a GET or HEAD to `url`, or null when the host is no registry
 * this table knows. `polite` says the request carries the contact address,
 * `keyed` an API key.
 */
export function pacingFor(url: string, polite: boolean, keyed = false): { acquire(): Promise<Slot> } | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!Object.hasOwn(REGISTRIES, host)) return null;
  const registry = REGISTRIES[host]!;
  const kind = kindOf(parsed);
  const limit = ((polite && registry.polite) || registry)[kind];

  const laneKey = registry.lookup === registry.search ? host : `${host} ${kind}`;
  let open = hosts.get(host);
  if (!open) hosts.set(host, (open = new Open()));
  let lane = lanes.get(laneKey);
  if (!lane) lanes.set(laneKey, (lane = new Lane(open)));
  const gateKey = `${registry.name} ${kind}`;
  let gate = gates.get(gateKey);
  if (!gate) gates.set(gateKey, (gate = { pausedUntil: 0, step: 0, pauses: 0, blockedUntil: 0, why: '' }));
  const own = kind === 'search' && !keyed ? registry.searchBudgetMs : undefined;
  const budgetKey = own === undefined ? registry.name : gateKey;
  let budget = command.budgets.get(budgetKey);
  if (!budget) command.budgets.set(budgetKey, (budget = { ms: 0, max: own ?? PAUSE_BUDGET_MS, over: false }));
  return { acquire: () => turn(registry, lane!, limit, gate!, budget!) };
}

async function turn(registry: Registry, lane: Lane, limit: Limit, gate: Gate, budget: Budget): Promise<Slot> {
  for (;;) {
    if (Date.now() < gate.blockedUntil) throw new RegistryPausedError(gate.why);
    const pause = gate.pausedUntil - Date.now();
    if (pause > 0) {
      await sleep(pause);
      continue;
    }
    const release = await lane.enter(limit, () => Date.now() >= gate.blockedUntil && Date.now() >= gate.pausedUntil);
    if (release === null) continue;
    const sentAfter = gate.pauses;
    return {
      release,
      answered: (status, headers, body) => {
        const rate = count(headers['x-rate-limit-limit']);
        const per = interval(headers['x-rate-limit-interval']);
        lane.lower(
          rate !== null && per !== null ? Math.min(Math.ceil(per / rate), MAX_HEADER_GAP_MS) : 0,
          count(headers['x-concurrency-limit']) ?? Infinity,
        );
        const asked = retryAfterMs(headers['retry-after']);
        // A 503 without a time is a fault like any 5xx, and holds no other request.
        if (status !== 429 && !(status === 503 && asked !== null)) {
          if (sentAfter === gate.pauses) gate.step = 0;
          return null;
        }
        return refused(registry, gate, budget, sentAfter, status, asked, body);
      },
    };
  }
}

/** A Retry-After header in milliseconds from now, or null when it is absent, in neither of its two forms, or over already. */
function retryAfterMs(value: string | undefined): number | null {
  if (value === undefined || !/^\s*(?:\d+\s*$|[A-Z][a-z]{2},)/.test(value)) return null;
  return parseRetryAfter(value, Date.now()) || null;
}

/** A refusal (429 or 503) of a request sent after `sentAfter` pauses, with the wait it asked for. */
function refused(
  { name, dailyBudget }: Registry,
  gate: Gate,
  budget: Budget,
  sentAfter: number,
  status: number,
  asked: number | null,
  body: string,
): Refusal {
  const now = Date.now();
  const daily = dailyBudget === true && status === 429 && /\bdaily_budget\b/.test(body.slice(0, 4096));
  if ((asked !== null && asked > MAX_RETRY_AFTER_MS) || (daily && asked === null)) {
    // Without a time, the allowance is good for the rest of this command.
    const wait = asked ?? DAY_MS;
    gate.blockedUntil = now + wait;
    gate.why = daily
      ? `${name}'s free allowance for today is used up on this network; it refills ${asked === null ? 'within a day' : `in ${about(asked)}`}`
      : `it asks for a longer wait and will answer again in ${about(wait)}`;
    throw new RegistryPausedError(gate.why);
  }
  if (budget.over) return 'stands';
  // A request sent before the latest pause began is part of the same refusal.
  if (sentAfter !== gate.pauses) return 'paused';
  const base = asked ?? Math.min(MAX_PAUSE_MS, 1000 * 2 ** Math.min(gate.step, 10));
  if (budget.ms + base > budget.max) {
    budget.over = true;
    return 'stands';
  }
  // A little jitter on a pause pensmith chose, so that two commands do not return together.
  const pause = asked ?? Math.min(MAX_PAUSE_MS, Math.round(base * (1 + Math.random() * 0.2)));
  // What this pause adds to the time already covered: every pause starts now,
  // so only what reaches past the latest end is new.
  const { covered, said } = command;
  const until = Math.max(covered.until, now + pause);
  const added = until - Math.max(now, covered.until);
  if (covered.ms + added > COMMAND_PAUSE_MS) return 'stands';
  covered.ms += added;
  covered.until = until;
  budget.ms += base;
  gate.pausedUntil = now + pause;
  gate.step += 1;
  gate.pauses += 1;
  if (pause > (said.has(name) ? ANNOUNCE_AGAIN_ABOVE_MS : ANNOUNCE_ABOVE_MS)) {
    said.add(name);
    const what = status === 429 ? 'asked for fewer requests' : 'cannot answer yet';
    process.stderr.write(`pensmith: ${name} ${what} (HTTP ${status}); waiting ${Math.round(pause / 1000)} s before asking it again.\n`);
  }
  return 'paused';
}
