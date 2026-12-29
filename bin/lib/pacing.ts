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
//   - pause: after a 429 every request of that registry and kind waits out the
//     same pause, for a bounded time in all;
//   - give way: a Retry-After longer than the longest pause is not waited for,
//     and no further request of that kind is made until it has passed.
//
// All of it lasts one process: a command starts with nothing remembered.

import { parseRetryAfter } from './retry.js';

/** A lookup of one work by its identifier, or a search (a query or a filter). */
export type RequestKind = 'lookup' | 'search';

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
  search: Limit;
  /** One limit that both kinds draw on; otherwise each kind has its own. */
  shared?: true;
  /** The limits when the request carries the user's contact address. */
  polite?: { lookup: Limit; search: Limit };
}

const each = (perSecond: number, concurrency?: number): Limit => ({
  max: 1,
  perMs: Math.ceil(1000 / perSecond),
  ...(concurrency !== undefined ? { concurrency } : {}),
});

const one = (name: string, limit: Limit): Registry => ({ name, lookup: limit, search: limit, shared: true });

const FIVE_MINUTES_MS = 5 * 60_000;

/** The published limits, each with the page it is from and the day it was read. */
const REGISTRIES: Readonly<Record<string, Registry>> = {
  // https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/ (2026-12-29):
  // anonymous, a DOI lookup 5/s and a query 1/s, one at a time; with a contact address 10/s and 3/s, three at a time.
  'api.crossref.org': {
    name: 'Crossref',
    lookup: each(5, 1),
    search: each(1, 1),
    polite: { lookup: each(10, 3), search: each(3, 3) },
  },
  // https://help.openalex.org/api/authentication/ (updated 2026-12-25, read 2026-12-29): 10/s without a key.
  'api.openalex.org': one('OpenAlex', each(10)),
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
  'api.semanticscholar.org': one('Semantic Scholar', each(1)),
  // https://unpaywall.org/products/api (not re-read for this table): a daily figure only; ten a second is what pensmith asked at before.
  'api.unpaywall.org': one('Unpaywall', each(10)),
};

/** The longest one pause may be, and the longest Retry-After that is waited for. */
export const MAX_PAUSE_MS = 30_000;
/** The pauses one registry gets in one command; past this, each request is sent once. */
export const PAUSE_BUDGET_MS = 60_000;
/** A pause longer than this is said on stderr, so that a waiting command does not look hung. */
const ANNOUNCE_ABOVE_MS = 2_000;
/** The widest spacing an answer's headers can ask for: below one request in ten seconds no published limit goes. */
const MAX_HEADER_GAP_MS = 10_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** A registry's answer to earlier requests is that it will not take this one yet. No request was made. */
export class RegistryPausedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RegistryPausedError';
  }
}

// ---- one queue of requests under one limit ----

class Lane {
  private readonly starts: number[] = [];
  private active = 0;
  private turn: Promise<void> = Promise.resolve();
  private freed: (() => void) | null = null;
  /** What answers' headers have lowered the table to. */
  private gapMs = 0;
  private slots = Infinity;

  lower(gapMs: number, slots: number): void {
    this.gapMs = Math.max(this.gapMs, gapMs);
    this.slots = Math.min(this.slots, slots);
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
    const before = this.turn;
    let done!: () => void;
    this.turn = new Promise<void>((resolve) => { done = resolve; });
    await before;
    try {
      for (;;) {
        if (!open()) return null;
        if (this.active >= Math.min(limit.concurrency ?? Infinity, this.slots)) {
          await new Promise<void>((resolve) => { this.freed = resolve; });
          continue;
        }
        const wait = this.waitMs(limit);
        if (wait <= 0) break;
        await sleep(wait);
      }
      this.starts.push(Date.now());
      this.active += 1;
    } finally {
      done();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      this.freed?.();
      this.freed = null;
    };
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

const lanes = new Map<string, Lane>();
const gates = new Map<string, Gate>();
/** Pause time each registry has had in this command, and whether it is used up. */
const spent = new Map<string, { ms: number; over: boolean }>();

/** Test-only: forget everything this process has learned and counted. */
export function _resetPacingForTest(): void {
  lanes.clear();
  gates.clear();
  spent.clear();
}

/** "about 3 hours", for a wait a Retry-After gave. */
function about(ms: number): string {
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
   * The registry answered. For a 429, what to do next: 'retry' (the pause is
   * set; ask again and wait it out), 'stand' (the pauses are used up: this
   * answer is the request's), or an error that says until when nothing of this
   * kind is sent. 'ok' for every other status.
   */
  answered(status: number, headers: Readonly<Record<string, string>>, body: string): 'ok' | 'retry' | 'stand' | RegistryPausedError;
}

/**
 * The pacing of a GET or HEAD to `url`, or null when the host is no registry
 * this table knows. `polite` says the request carries the contact address.
 */
export function pacingFor(url: string, polite: boolean): { acquire(): Promise<Slot> } | null {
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

  const laneKey = registry.shared ? host : `${host} ${kind}`;
  let lane = lanes.get(laneKey);
  if (!lane) lanes.set(laneKey, (lane = new Lane()));
  const gateKey = `${registry.name} ${kind}`;
  let gate = gates.get(gateKey);
  if (!gate) gates.set(gateKey, (gate = { pausedUntil: 0, step: 0, pauses: 0, blockedUntil: 0, why: '' }));
  let budget = spent.get(registry.name);
  if (!budget) spent.set(registry.name, (budget = { ms: 0, over: false }));
  return { acquire: () => turn(registry.name, lane!, limit, gate!, budget!) };
}

async function turn(name: string, lane: Lane, limit: Limit, gate: Gate, budget: { ms: number; over: boolean }): Promise<Slot> {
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
        if (status !== 429) {
          if (sentAfter === gate.pauses) gate.step = 0;
          return 'ok';
        }
        return refused(name, gate, budget, sentAfter, headers['retry-after'], body);
      },
    };
  }
}

/** A 429 to a request sent after `sentAfter` pauses. */
function refused(
  name: string,
  gate: Gate,
  budget: { ms: number; over: boolean },
  sentAfter: number,
  retryAfter: string | undefined,
  body: string,
): 'retry' | 'stand' | RegistryPausedError {
  const now = Date.now();
  const asked = retryAfter === undefined || !/^\s*(?:\d+\s*$|[A-Z][a-z]{2},)/.test(retryAfter) ? null : parseRetryAfter(retryAfter, now);
  // OpenAlex's free daily allowance: a 429 whose reason says so.
  const daily = /"daily_budget"|\bdaily_budget\b/.test(body.slice(0, 4096));
  if ((asked !== null && asked > MAX_PAUSE_MS) || (daily && asked === null)) {
    // Without a time, the allowance is good for the rest of this command.
    const wait = asked ?? 24 * 3_600_000;
    gate.blockedUntil = now + wait;
    gate.why = daily
      ? `${name}'s free allowance for today is used up on this network; it refills ${asked === null ? 'within a day' : `in ${about(asked)}`}`
      : `it asks for a longer wait and will answer again in ${about(wait)}`;
    return new RegistryPausedError(gate.why);
  }
  // A request sent before the latest pause began is part of the same refusal.
  if (sentAfter !== gate.pauses) return budget.over ? 'stand' : 'retry';
  if (budget.over) return 'stand';
  const base = asked ?? Math.min(MAX_PAUSE_MS, 1000 * 2 ** Math.min(gate.step, 10));
  if (budget.ms + base > PAUSE_BUDGET_MS) {
    budget.over = true;
    return 'stand';
  }
  // A little jitter on a pause pensmith chose, so that two commands do not return together.
  const pause = asked ?? Math.min(MAX_PAUSE_MS, Math.round(base * (1 + Math.random() * 0.2)));
  budget.ms += base;
  gate.pausedUntil = now + pause;
  gate.step += 1;
  gate.pauses += 1;
  if (pause > ANNOUNCE_ABOVE_MS) {
    process.stderr.write(`pensmith: ${name} asked for fewer requests (HTTP 429); waiting ${Math.round(pause / 1000)} s before asking it again.\n`);
  }
  return 'retry';
}
