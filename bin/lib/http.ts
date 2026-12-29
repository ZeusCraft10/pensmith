// bin/lib/http.ts — HTTP client chokepoint per ARCH-12 / ARCH-13.
//
// SOLE call site for undici / node:http / node:https in the repo (D-06).
// The eslint chokepoint at eslint.config.js bans `import 'undici'` everywhere
// EXCEPT this file (per-file `no-restricted-imports: 'off'` exemption).
//
// =================================================================
//   Polite scholarly client (D-23, D-24)
// =================================================================
// User-Agent: pensmith/{version} ({PENSMITH_CONTACT_EMAIL || 'no-contact'})
// to the registries whose polite pools ask for a contact address
// (CONTACT_EMAIL_HOSTS), and plain pensmith/{version} to every other host.
// On missing PENSMITH_CONTACT_EMAIL, WARN-once stderr banner from
// references/http-warnings.md (locked string — Phase 2 doctor reuses it
// verbatim, so drift is a lint failure), the first time one of those
// registries is asked.
//
// =================================================================
//   Per-source TTL disk cache (D-30)
// =================================================================
// crossref / openalex / arxiv / pubmed: 7d
// unpaywall: 1d  (OA status flips faster than DOI metadata)
// generic:   24h
// Cache key:    sha256(method + ':' + url + ':' + sortedHeaders).slice(0,16)
// Cache file:   pensmithHttpCacheDir() + '/' + key + '.json'
// Cache write:  atomicWriteFile (W2 dependency) — never direct fs.writeFile.
// Cache short-circuits BEFORE network and BEFORE the per-source rate bucket
// (cache hits are free).
//
// =================================================================
//   Retry (D-31, D-32)
// =================================================================
// Retryable status codes: 429, 500, 502, 503, 504
// Retryable error codes:  ETIMEDOUT, ECONNRESET, ENOTFOUND, EAI_AGAIN, plus the
//                         undici socket/connect codes (see RETRYABLE_ERR_CODES)
// Missed deadline:        retried for GET and HEAD, and for any method whose
//                         proxy never opened the tunnel.
// A POST (a billed generation or score) is sent again only after a 429 or a
// failure that proves it never reached the server (no address, no connection,
// no tunnel): never after a 5xx, a broken connection or a missed deadline.
// Backoff:                full-jitter via bin/lib/retry.ts (NOT p-retry's
//                         bounded multiplicative jitter — see retry.ts header)
// 4xx OTHER than 429 are NOT retried (they are application errors).
// The retry's `fn` includes the pacing, so a retry is paced too — per ARCH-13.
// A paced request's 429 has no backoff of its own: the pause does the waiting.
//
// =================================================================
//   Size limit
// =================================================================
// A response body is read under a byte limit (maxBodyBytes, default
// DEFAULT_MAX_BODY_BYTES): past it the request fails with
// ResponseTooLargeError, and the rest is not read. chokepointFetch, the fetch
// the Anthropic SDK is given, streams its bodies under the same kind of limit.
//
// =================================================================
//   Pacing (ARCH-13)
// =================================================================
// A GET or HEAD to a registry is paced by bin/lib/pacing.ts: the published
// limit of the host it goes to, for its kind (lookup or search), and after a
// 429 a pause that every request of that registry and kind waits out.
// Everything else (a model's POST, a PDF on a publisher's host, a web search)
// takes a token from a bucket for its source: RPS_BY_SOURCE.
// Either is taken AFTER the cache short-circuit and INSIDE the retry's `fn`,
// so a retry pays again.
//
// =================================================================
//   Egress log
// =================================================================
// Every request asked of this file leaves one line in the paper's EGRESS.log
// (bin/lib/egress-log.ts): `sent` just before an attempt is handed to undici,
// `replayed` when a test recording answers it, `refused` when it is not made
// (offline, a link the SSRF guard blocks, a request with no recording, a POST
// that may not be sent twice). A request whose line cannot be written is not
// sent. An answer from the cache asks nobody and leaves no line.

import { request, getGlobalDispatcher, EnvHttpProxyAgent, Pool, type Dispatcher } from 'undici';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lookup as dnsLookup } from 'node:dns/promises';
import type { LookupFunction } from 'node:net';
import * as fsp from 'node:fs/promises';
import path from 'node:path';
import { packageRoot, pensmithHttpCacheDir } from './paths.js';
import { VERSION } from './version.generated.js';
import { atomicWriteFile, readdirGuarded, readFileGuarded, readFileGuardedSync } from './atomic-write.js';
import { retry, parseRetryAfter } from './retry.js';
import { _resetPacingForTest, pacingFor, RegistryPausedError, type Slot } from './pacing.js';
import { isOfflineMode, isCassetteMode, OfflineEgressError } from './network-mode.js';
import { EgressLogError, recordEgress, type EgressPurpose } from './egress-log.js';

// ============================================================
//   Proxy-aware dispatcher
// ============================================================
// undici's default dispatcher ignores HTTP_PROXY / HTTPS_PROXY / NO_PROXY, so on
// proxy-only university and corporate networks every registry call failed at
// connect and Pass 1 then called every citation FABRICATED. EnvHttpProxyAgent
// reads those variables (upper- or lower-case). It is rebuilt when they change.
//
// A dispatcher installed globally after this module loaded (a test MockAgent,
// or a host application's own agent) is used as-is instead.
//
// Links a registry record or a page names (untrusted) go through an agent of
// their own, whose direct connections look the host up in pinnedLookup: the
// SSRF guard checks the very answer the socket connects to, so a name that
// answers a public address to a check and 127.0.0.1 to the connection never
// reaches loopback. A proxy looks names up itself, so through a proxy the
// guard can only refuse what its own lookup sees (see refuseLocalAnswer).
const initialGlobalDispatcher: Dispatcher = getGlobalDispatcher();
let routes: { env: string; trusted: Dispatcher; untrusted: Dispatcher } | null = null;

function proxyEnvFingerprint(): string {
  const e = process.env;
  return [
    e['http_proxy'] ?? e['HTTP_PROXY'] ?? '',
    e['https_proxy'] ?? e['HTTPS_PROXY'] ?? '',
    e['no_proxy'] ?? e['NO_PROXY'] ?? '',
  ].join('\n');
}

/** A dispatcher someone installed globally after this module loaded, if any. */
function installedDispatcher(): Dispatcher | null {
  const installed = getGlobalDispatcher();
  return installed === initialGlobalDispatcher ? null : installed;
}

function dispatcherForRequest(untrusted: boolean): Dispatcher {
  const installed = installedDispatcher();
  if (installed) return installed;
  const env = proxyEnvFingerprint();
  if (!routes || routes.env !== env) {
    const previous = routes;
    routes = {
      env,
      trusted: new EnvHttpProxyAgent({ clientFactory: proxyClientFactory }),
      // A proxied request ignores `connect`: the proxy connection is made to
      // the configured proxy, and the tunnel to the host by the proxy.
      untrusted: new EnvHttpProxyAgent({ clientFactory: proxyClientFactory, connect: { lookup: pinnedLookup } }),
    };
    for (const agent of [previous?.trusted, previous?.untrusted]) void agent?.close().catch(() => { /* idle sockets only */ });
  }
  return untrusted ? routes.untrusted : routes.trusted;
}

/** The proxy closed or broke the connection while a tunnel was being opened. */
export class ProxyTunnelError extends Error {
  readonly code = 'PENSMITH_PROXY_TUNNEL';
  constructor(cause: unknown) {
    super(`proxy connection failed while opening a tunnel: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'ProxyTunnelError';
  }
}

/**
 * The proxy answered the CONNECT for a tunnel with a status other than 200
 * (403 and 407 refuse the user, 502 and 503 a proxy that cannot open it).
 * Nothing was sent through it: a tunnel is opened before the first byte of the
 * request, so the server never saw the request.
 */
export class ProxyRefusedError extends Error {
  readonly code = 'PENSMITH_PROXY_REFUSED';
  readonly status: number;
  constructor(tunnelTarget: string, status: number) {
    super(`the proxy refused to open a tunnel to ${tunnelTarget} (HTTP ${status})`);
    this.name = 'ProxyRefusedError';
    this.status = status;
  }
}

// undici treats a socket error during connection setup as recoverable and
// reconnects at once. When a proxy reads the CONNECT and then hangs up, that
// becomes a tight loop: thousands of connections a second to the proxy for as
// long as the request waits. Re-labelling the error makes undici fail the
// request instead, and fetch()'s own retry then applies its backoff.
const LOOPING_TUNNEL_ERROR_CODES: ReadonlySet<string> = new Set(['UND_ERR_SOCKET', 'UND_ERR_INFO']);

/** Whether `err` carries an error code that is one of `codes`. */
function hasCode(err: unknown, codes: ReadonlySet<string>): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === 'string' && codes.has(code);
}

function asTunnelError(err: unknown): unknown {
  return hasCode(err, LOOPING_TUNNEL_ERROR_CODES) ? new ProxyTunnelError(err) : err;
}

// undici's ProxyAgent only calls the promise form of connect().
type ConnectFn = (o: Dispatcher.ConnectOptions) => Promise<Dispatcher.ConnectData>;

/**
 * The connection pool to the proxy itself, which carries the CONNECT requests.
 *
 * A request waiting for its tunnel cannot be aborted on its own (undici only
 * aborts a request once it has a connection), so when one misses its deadline,
 * the CONNECT it is waiting on is aborted instead: each CONNECT the proxy has
 * not answered yet is kept on the attempt it was sent for (Attempt). That
 * touches nothing else: no other request is queued on a connection that is
 * still being opened, and tunnels that are already open are left as they are.
 */
function proxyClientFactory(origin: URL, opts: object): Dispatcher {
  const pool = new Pool(origin, opts as Pool.Options);
  const connect = pool.connect.bind(pool) as ConnectFn;
  const guarded: ConnectFn = async (o) => {
    // Everything before the first await runs synchronously when undici calls
    // this, so the attempt being dispatched is the one this CONNECT is for.
    const attempt = dispatching;
    const controller = new AbortController();
    attempt?.tunnelsOpening.add(controller);
    const signal = o.signal instanceof AbortSignal
      ? AbortSignal.any([o.signal, controller.signal])
      : controller.signal;
    try {
      const tunnel = await connect({ ...o, signal });
      if (tunnel.statusCode !== 200) {
        // undici would fail the request the same way, but it reports every
        // refusal as an aborted request, which says nothing of what the
        // proxy answered. An error listener goes on before the socket is
        // destroyed: one that breaks with none would end the process.
        tunnel.socket.on('error', () => { /* the refused tunnel's socket */ });
        tunnel.socket.destroy();
        throw new ProxyRefusedError(o.path, tunnel.statusCode);
      }
      return tunnel;
    } catch (err) {
      throw asTunnelError(err);
    } finally {
      attempt?.tunnelsOpening.delete(controller);
    }
  };
  Object.assign(pool, { connect: guarded });
  return pool;
}

/**
 * Where a request was when its deadline passed: its host was still being
 * looked up (by the SSRF guard before it was handed on, or by the direct
 * connection opened for it), the proxy had not opened its tunnel, or it had
 * been sent and no response head came back, or the head came and the body had
 * not finished arriving within the total the request was allowed.
 */
export type DeadlineStage = 'lookup' | 'tunnel' | 'response' | 'body';

const DEADLINE_TEXT: Record<DeadlineStage, (host: string, timeoutMs: number) => string> = {
  lookup: (host, ms) => `http: looking up ${host} took more than ${ms} ms, so nothing was sent (deadline exceeded)`,
  tunnel: (host, ms) => `http: the proxy did not open a tunnel to ${host} within ${ms} ms (deadline exceeded)`,
  response: (host, ms) => `http: no response from ${host} within ${ms} ms (deadline exceeded)`,
  body: (host, ms) => `http: ${host} was still sending its answer after ${ms} ms (deadline exceeded)`,
};

/** The response headers, or the whole body, did not arrive within the time the request was given. */
export class HttpDeadlineError extends Error {
  readonly code = 'PENSMITH_HTTP_DEADLINE';
  readonly stage: DeadlineStage;
  /**
   * False when the request was still being looked up, or still waiting for
   * the proxy to open its tunnel: none of it reached the server, and sending
   * it again is safe. A body that ran out of time was answered by the server,
   * which has done its work on the request.
   */
  readonly mayHaveReachedServer: boolean;
  constructor(url: string, timeoutMs: number, stage: DeadlineStage) {
    super(DEADLINE_TEXT[stage](new URL(url).host, timeoutMs));
    this.name = 'HttpDeadlineError';
    this.stage = stage;
    this.mayHaveReachedServer = stage === 'response' || stage === 'body';
  }
}

/**
 * A response was refused for its size: its head declared more than the request
 * allowed, or its body grew past it. The server answered, so a request that
 * is billed (a model's) may have been worked on (see mayHaveReachedServer).
 */
export class ResponseTooLargeError extends Error {
  readonly code = 'PENSMITH_HTTP_TOO_LARGE';
  readonly limitBytes: number;
  constructor(url: string, limitBytes: number) {
    super(`http: the response from ${new URL(url).host} is larger than ${limitBytes} bytes`);
    this.name = 'ResponseTooLargeError';
    this.limitBytes = limitBytes;
  }
}

/**
 * A request that may already have reached the server, unanswered, was asked
 * for again. An API SDK retries a failed fetch on its own; for a POST that
 * could start a second billed generation, so the retry is refused instead.
 * Its cause is how the first attempt failed.
 */
export class RequestNotResentError extends Error {
  readonly code = 'PENSMITH_HTTP_NOT_RESENT';
  constructor(url: string, first: unknown) {
    super(`http: not sending the request to ${new URL(url).host} again; the first attempt may have reached it`, { cause: first });
    this.name = 'RequestNotResentError';
  }
}

/**
 * A server answered a POST with a 5xx. It may have sent that after it worked
 * on the request (a gateway answers for the server behind it), so the request
 * is not asked for again: a retried POST could start a second billed
 * generation.
 */
export class ServerAnsweredError extends Error {
  readonly code = 'PENSMITH_HTTP_SERVER_ANSWERED';
  readonly status: number;
  constructor(url: string, status: number) {
    super(`http: ${new URL(url).host} answered HTTP ${status}; the request may have been worked on, so it is not sent again`);
    this.name = 'ServerAnsweredError';
    this.status = status;
  }
}

/**
 * Whether a server's answer with `status` may have been sent after it worked
 * on the request: any 5xx but 529, which says the server was too busy to
 * start. A POST so answered is not sent again, and a model call is charged.
 */
export function mayFollowWork(status: number): boolean {
  return status >= 500 && status !== 529;
}

/** `err` and the errors it was caused by, outermost first, at most six deep (an SDK wraps a fetch failure). */
export function causeChain(err: unknown): Error[] {
  const out: Error[] = [];
  let e: unknown = err;
  for (let depth = 0; e instanceof Error && depth < 6; depth += 1) {
    out.push(e);
    e = (e as { cause?: unknown }).cause;
  }
  return out;
}

/**
 * Which deadline `err`, or an error it was caused by, says was missed: the
 * answer did not start ('head', after a request that may have reached the
 * server) or it stopped arriving partway ('idle': a streamed body that went
 * quiet, from undici, or one that was still being sent when its total time
 * ran out). An SDK wraps both as a connection or generic error, which they
 * are not.
 */
export function missedDeadline(err: unknown): 'head' | 'idle' | null {
  for (const e of causeChain(err)) {
    if (e instanceof HttpDeadlineError && e.mayHaveReachedServer) return e.stage === 'body' ? 'idle' : 'head';
    if ((e as { code?: unknown }).code === 'UND_ERR_BODY_TIMEOUT') return 'idle';
  }
  return null;
}

/**
 * Failures that asking the same server again cannot change, and that end
 * before any byte of the request is written: the proxy refused the tunnel, or
 * the TLS handshake failed (the server's certificate was refused, or what
 * answered did not speak TLS). They are not retried, so an SDK that retries a
 * failed fetch on its own does not repeat them.
 */
const RESEND_CANNOT_HELP_CODES: ReadonlySet<string> = new Set([
  'PENSMITH_PROXY_REFUSED',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_SSL_WRONG_VERSION_NUMBER',
  'UND_ERR_PRX_TLS',
]);

/**
 * Error codes that prove a request never reached the server: its host name
 * did not resolve, no route, connection or proxy tunnel to it was opened, or
 * the TLS handshake with it failed.
 */
const NOT_SENT_CODES: ReadonlySet<string> = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'UND_ERR_CONNECT_TIMEOUT',
  'PENSMITH_PROXY_TUNNEL',
  ...RESEND_CANNOT_HELP_CODES,
]);

/** Whether `err` proves the request never reached the server, so sending it again cannot repeat its work. */
function provablyNotSent(err: unknown): boolean {
  if (err instanceof HttpDeadlineError) return !err.mayHaveReachedServer;
  if (err instanceof SsrfBlockedError || err instanceof OfflineEgressError || err instanceof EgressLogError) return true;
  return hasCode(err, NOT_SENT_CODES);
}

/**
 * Whether the request `err` ended may have reached the server with no answer
 * back that could be used: the connection broke or the deadline passed after
 * it was sent, a server answered with a 5xx it may have sent after working on
 * the request, or answered with more than was allowed (ResponseTooLargeError),
 * or a retry of such a request was refused. A provider may bill such a
 * request. Only callers whose request is billed ask: a registry lookup or a
 * PDF refused for its size is not charged. A retry that was refused
 * (RequestNotResentError) proves nothing by itself: it says what stopped the
 * first try, and that failure is judged as any other, so a request that never
 * left is not charged, and one that may have left, whatever the failure,
 * still is.
 */
export function mayHaveReachedServer(err: unknown): boolean {
  return causeChain(err).some((e) => {
    if (e instanceof RequestNotResentError) return !provablyNotSent(e.cause);
    return e instanceof ServerAnsweredError
      || e instanceof ResponseTooLargeError
      || (e instanceof HttpDeadlineError && e.mayHaveReachedServer)
      || hasCode(e, SENT_THEN_BROKEN_CODES);
  });
}

/** How far one attempt at a request has got, for the deadline to report. */
interface Attempt {
  /** False until the request has been handed to undici. */
  handedOver: boolean;
  /** The CONNECTs it started that the proxy has not answered yet (proxyClientFactory). */
  tunnelsOpening: Set<AbortController>;
  /**
   * True while the direct connection undici opened for it is looking its host
   * up (pinnedLookup). Until that answers there is no connection, so the
   * request cannot have been sent.
   */
  connectionLookingUp: boolean;
}

// The attempt whose request undici is being handed right now. undici
// dispatches a request with no body, a string body or a Buffer body
// synchronously: it opens the connection the request needs (a proxy CONNECT,
// or net.connect, which starts its lookup) before request() returns. So a
// CONNECT sent meanwhile is the tunnel that attempt waits on, and a
// pinnedLookup called meanwhile is its own. One started later (a kept-alive
// connection reopened for another request) is no attempt's: its request may
// already have been sent on the old connection.
let dispatching: Attempt | null = null;

/**
 * Wait for the response head, but never longer than `timeoutMs` in total,
 * counting the SSRF guard's lookup before the request is sent. getaddrinfo has
 * no timeout of its own, undici's headersTimeout starts only once a
 * connection exists, and through a proxy the CONNECT runs on the proxy pool's
 * own 300 s default, so a hanging resolver or a stalled proxy would otherwise
 * hold the request (and the CLI process) for minutes.
 *
 * `attempt` says how far the request has got. On expiry the request is
 * aborted, and so is any of the CONNECTs it started that the proxy has not
 * answered. Other requests are not touched.
 */
async function withDeadline<T>(
  pending: Promise<T>,
  url: string,
  timeoutMs: number,
  abort: AbortController,
  attempt: Attempt,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      const stuck = [...attempt.tunnelsOpening];
      const stage: DeadlineStage = !attempt.handedOver || attempt.connectionLookingUp ? 'lookup' : stuck.length > 0 ? 'tunnel' : 'response';
      const err = new HttpDeadlineError(url, timeoutMs, stage);
      abort.abort(err);
      for (const t of stuck) t.abort(err);
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([pending, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

// ============================================================
//   SSRF guard
// ============================================================
// A link a registry record or a page names may point anywhere, including the
// machine pensmith runs on and its local network. Such a link is refused when
// it names a local host or an address in a private or reserved range, or when
// its host's name looks up to one. A direct connection goes to the address the
// guard checked (pinnedLookup). Through a proxy the guard refuses what its own
// lookup sees; a lookup that fails there is no refusal, since on a network
// where only the proxy resolves names every lookup fails.
const SSRF_ALLOWED_SCHEMES: ReadonlySet<string> = new Set(['https:', 'http:']);

/** The four bytes of a dotted IPv4 address, or null. */
function ipv4Bytes(addr: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(addr);
  if (!m) return null;
  const bytes = m.slice(1).map(Number);
  return bytes.every((b) => b <= 255) ? bytes : null;
}

/** The eight 16-bit words of an IPv6 address, or null. */
function ipv6Words(addr: string): number[] | null {
  let s = addr.toLowerCase().replace(/%.*$/, '');
  // A trailing dotted IPv4 part (::ffff:127.0.0.1) is the last two words.
  let tail: number[] | null = null;
  const lastColon = s.lastIndexOf(':');
  if (lastColon >= 0 && s.slice(lastColon + 1).includes('.')) {
    const v4 = ipv4Bytes(s.slice(lastColon + 1));
    if (!v4) return null;
    tail = [(v4[0]! << 8) | v4[1]!, (v4[2]! << 8) | v4[3]!];
    s = `${s.slice(0, lastColon + 1)}0:0`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const groups = (h: string): string[] => (h === '' ? [] : h.split(':'));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  if (halves.length === 2 && head.length + rest.length > 7) return null;
  const all = halves.length === 2
    ? [...head, ...Array<string>(8 - head.length - rest.length).fill('0'), ...rest]
    : head;
  if (all.length !== 8 || !all.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  const words = all.map((g) => parseInt(g, 16));
  if (tail) words.splice(6, 2, ...tail);
  return words;
}

/**
 * IPv4 ranges no public host is at: this network (0/8), RFC 1918 (10/8,
 * 172.16/12, 192.168/16), shared address space (100.64/10), loopback (127/8),
 * link-local (169.254/16), IETF protocol assignments (192.0.0/24), the
 * documentation nets, the old 6to4 relay (192.88.99/24), benchmarking
 * (198.18/15), multicast (224/4), reserved (240/4) and broadcast.
 */
function isPrivateIpv4([a, b, c]: number[]): boolean {
  return a === 0 || a === 10 || a === 127 || a! >= 224 ||
    (a === 100 && b! >= 64 && b! <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b! >= 16 && b! <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113);
}

/** The IPv4 address in words `hi` and `lo`. */
const embeddedV4 = (hi: number, lo: number): number[] => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];

/**
 * IPv6 ranges no public host is at, and the forms that carry an IPv4 address
 * (mapped, translated, NAT64, 6to4), judged by the address they carry.
 */
function isPrivateIpv6(w: number[]): boolean {
  const zeros = (from: number, to: number): boolean => w.slice(from, to).every((x) => x === 0);
  // ::/96, IPv4-compatible (deprecated), with :: and ::1.
  if (zeros(0, 6)) return true;
  // ::ffff:0:0/96 mapped and ::ffff:0:0:0/96 translated.
  if (zeros(0, 5) && w[5] === 0xffff) return isPrivateIpv4(embeddedV4(w[6]!, w[7]!));
  if (zeros(0, 4) && w[4] === 0xffff && w[5] === 0) return isPrivateIpv4(embeddedV4(w[6]!, w[7]!));
  if (w[0] === 0x64 && w[1] === 0xff9b) {
    // 64:ff9b::/96 is NAT64 of the IPv4 address it ends in; 64:ff9b:1::/48 is local-use NAT64.
    if (zeros(2, 6)) return isPrivateIpv4(embeddedV4(w[6]!, w[7]!));
    if (w[2] === 1) return true;
  }
  if (w[0] === 0x2002) return isPrivateIpv4(embeddedV4(w[1]!, w[2]!)); // 6to4
  if (w[0] === 0x100 && zeros(1, 4)) return true; // 100::/64 discard-only
  if (w[0] === 0x2001 && (w[1]! < 0x200 || w[1] === 0xdb8)) return true; // IETF protocol assignments, documentation
  if (w[0] === 0x3fff && w[1]! < 0x1000) return true; // documentation (3fff::/20)
  const top = w[0]!;
  return (top & 0xfe00) === 0xfc00 || // fc00::/7 unique local
    (top & 0xffc0) === 0xfe80 || // fe80::/10 link-local
    (top & 0xffc0) === 0xfec0 || // fec0::/10 site-local (deprecated)
    (top & 0xff00) === 0xff00; // ff00::/8 multicast
}

/**
 * Whether `addr` is an address no public host is at. Anything that is not an
 * IP address counts as one: the guard fails closed.
 */
function isPrivateIp(addr: string): boolean {
  const v4 = ipv4Bytes(addr);
  if (v4) return isPrivateIpv4(v4);
  const v6 = ipv6Words(addr);
  return v6 ? isPrivateIpv6(v6) : true;
}

/**
 * Names that are local by definition: a name with no dot (looked up in the
 * local network's search domains), localhost and *.localhost (RFC 6761),
 * *.local (multicast DNS), *.home.arpa (home networks) and *.internal (private
 * use, as cloud metadata hosts are named).
 */
function isLocalName(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h.includes('.')) return true;
  return h === 'localhost.localdomain' || /\.(?:localhost|local|home\.arpa|internal)$/.test(h);
}

/** Why the SSRF guard refused a URL. */
export type SsrfBlockReason = 'invalid_url' | 'bad_scheme' | 'local_name' | 'private_address' | 'dns_failed';

/**
 * The SSRF guard refused a URL before any of the request was sent. Callers
 * tell it apart with instanceof and read `reason`, which lives on the
 * prototype: the error keeps Error's name and has no code, so it prints and
 * serialises as the plain Error it always was.
 */
export class SsrfBlockedError extends Error {
  readonly #reason: SsrfBlockReason;
  constructor(reason: SsrfBlockReason, message: string) {
    super(message);
    this.#reason = reason;
  }
  get reason(): SsrfBlockReason {
    return this.#reason;
  }
}

/**
 * The checks that need no lookup: an http(s) URL, not a local name, and not a
 * private or reserved address written as a literal. Returns the host as a
 * lookup takes it (an IPv6 literal without its brackets).
 */
function refuseLocalTarget(url: string): { host: string; literal: boolean } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new SsrfBlockedError('invalid_url', `SSRF guard: invalid URL "${url}"`);
  }
  if (!SSRF_ALLOWED_SCHEMES.has(parsed.protocol)) {
    throw new SsrfBlockedError('bad_scheme', `SSRF guard: scheme "${parsed.protocol}" not allowed — only http/https permitted`);
  }
  const host = parsed.hostname.replace(/^\[(.*)\]$/, '$1');
  const literal = ipv4Bytes(host) !== null || host.includes(':');
  if (literal && isPrivateIp(host)) {
    throw new SsrfBlockedError('private_address', `SSRF guard: ${host} is a private or reserved address — blocked`);
  }
  if (!literal && isLocalName(host)) {
    throw new SsrfBlockedError('local_name', `SSRF guard: "${host}" is a local host name — blocked`);
  }
  return { host, literal };
}

/** Throw if any address `host` looked up to is private or reserved. */
function refusePrivateAnswer(host: string, addrs: ReadonlyArray<{ address: string }>): void {
  for (const { address } of addrs) {
    if (isPrivateIp(address)) {
      throw new SsrfBlockedError(
        'private_address',
        `SSRF guard: "${host}" resolves to private/reserved IP ${address} — blocked (RFC1918/loopback/link-local)`,
      );
    }
  }
}

/**
 * Before a request the guard's own dispatcher carries: refuse a host whose
 * lookup answers a private address. A failed lookup is no refusal. Through a
 * proxy, which looks the name up itself, it may be the only answer there is;
 * a direct connection looks the name up again in pinnedLookup, which fails
 * closed.
 */
async function refuseLocalAnswer(host: string): Promise<void> {
  let addrs: Array<{ address: string }>;
  try {
    addrs = await dnsLookup(host, { all: true });
  } catch {
    return;
  }
  refusePrivateAnswer(host, addrs);
}

/**
 * The lookup an untrusted direct connection makes (net.connect's `lookup`).
 * It checks every address the name looks up to and hands the socket those
 * same addresses, so the guard and the connection see one answer. While it
 * runs for the request being dispatched, that attempt is marked as still
 * looking its host up, so a deadline that passes meanwhile says so.
 */
const pinnedLookup: LookupFunction = (hostname, options, callback) => {
  const attempt = dispatching;
  if (attempt) attempt.connectionLookingUp = true;
  dnsLookup(hostname, { ...options, all: true }).finally(() => {
    if (attempt) attempt.connectionLookingUp = false;
  }).then(
    (addrs) => {
      try {
        refusePrivateAnswer(hostname, addrs);
      } catch (err) {
        callback(err as NodeJS.ErrnoException, '');
        return;
      }
      const first = addrs[0];
      if (!first) callback(Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND', hostname }), '');
      else if (options.all) callback(null, addrs);
      else callback(null, first.address, first.family);
    },
    (err: NodeJS.ErrnoException) => callback(err, ''),
  );
};

/**
 * The SSRF check of `url` on its own, failing closed: a host whose lookup
 * fails is refused as well. Used before a request a dispatcher installed by
 * someone else carries, since pensmith cannot see where that one connects.
 *
 * @param url       The URL to check (must be valid http/https).
 * @param resolveFn Injectable DNS resolver — defaults to node:dns/promises
 *                  lookup with {all:true}. Override in tests to avoid real DNS.
 */
export async function checkSsrf(
  url: string,
  resolveFn: (hostname: string) => Promise<Array<{ address: string; family: number }>> = (h) =>
    dnsLookup(h, { all: true }),
): Promise<void> {
  const { host, literal } = refuseLocalTarget(url);
  if (literal) return;
  let addrs: Array<{ address: string; family: number }>;
  try {
    addrs = await resolveFn(host);
  } catch (e) {
    throw new SsrfBlockedError('dns_failed', `SSRF guard: DNS lookup failed for "${host}" (blocked, fail-closed): ${String(e)}`);
  }
  refusePrivateAnswer(host, addrs);
}

// IN-03: resolve references/ against the install root (paths.ts
// packageRoot), not a fixed-depth `..` × N, which lands in the wrong dir
// after a build and silently degrades the WARN banner to the short fallback.
const PKG_ROOT = packageRoot();

// ============================================================
//   WARN-once for missing contact email
// ============================================================
const WARN_FILE = path.join(PKG_ROOT, 'references', 'http-warnings.md');

let warnString: string | null = null;
let warnedNoEmail = false;

function loadWarnString(): string {
  if (warnString !== null) return warnString;
  let md: string;
  try {
    md = readFileGuardedSync(WARN_FILE, 'utf8');
  } catch {
    // Defensive fallback if the references file is missing — should never
    // happen in shipped builds because references/ is in package.json files[].
    warnString = 'pensmith: PENSMITH_CONTACT_EMAIL is not set.';
    return warnString;
  }
  const lines = md.split(/\r?\n/);
  let inSection = false;
  for (const line of lines) {
    if (line.startsWith('## PENSMITH_CONTACT_EMAIL not set')) {
      inSection = true;
      continue;
    }
    if (inSection && line.startsWith('> ')) {
      warnString = line.slice(2).trim();
      return warnString;
    }
  }
  warnString = 'pensmith: PENSMITH_CONTACT_EMAIL is not set.';
  return warnString;
}

function warnNoEmailOnce(): void {
  if (warnedNoEmail) return;
  warnedNoEmail = true;
  process.stderr.write(loadWarnString() + '\n');
}

/**
 * Test-only — reset the WARN-once gate so a second test run can observe
 * the banner again. NEVER call from production code.
 */
export function _resetWarnedForTest(): void {
  warnedNoEmail = false;
}

// ============================================================
//   User-Agent
// ============================================================
/**
 * The hosts whose polite-use policies ask for a contact address: Crossref,
 * OpenAlex, Unpaywall and NCBI's E-utilities (PubMed). Only these are sent
 * PENSMITH_CONTACT_EMAIL. It is decided by the host a request goes to, not by
 * the caller, so a link a registry hands over (a publisher's PDF, a redirect)
 * never carries it. PRIVACY.md lists the same hosts.
 */
export const CONTACT_EMAIL_HOSTS: readonly string[] = ['api.crossref.org', 'api.openalex.org', 'api.unpaywall.org', 'eutils.ncbi.nlm.nih.gov'];

function asksForContact(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && CONTACT_EMAIL_HOSTS.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** The User-Agent for a request to `url`: with the contact address only for a host that asks for one. */
function userAgent(url: string): string {
  if (!asksForContact(url)) return `pensmith/${VERSION}`;
  const email = process.env.PENSMITH_CONTACT_EMAIL?.trim();
  if (!email) {
    warnNoEmailOnce();
    return `pensmith/${VERSION} (no-contact)`;
  }
  return `pensmith/${VERSION} (${email})`;
}

// ============================================================
//   Public types
// ============================================================
export type HttpSource =
  | 'crossref'
  | 'datacite'
  | 'doi'
  | 'openalex'
  | 'unpaywall'
  | 'arxiv'
  | 'pubmed'
  | 'openlibrary'
  | 'semanticscholar'
  | 'generic';

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  // Raw response bytes, byte-faithful (audit #29). `body` is the UTF-8 decode of
  // these bytes and is LOSSY for binary content (e.g. a fetched PDF), so binary
  // consumers (add.ts URL-PDF ingestion) MUST use bodyBytes — `Buffer.from(body,
  // 'binary')` cannot recover bytes already mangled by the UTF-8 decode. Present
  // only on a LIVE fetch (callOnce); a cached response is text-only and omits it.
  // A binary response is never written to the cache, and binary fetches pass
  // noCache:true so an old text entry is never read back either.
  bodyBytes?: Buffer;
  cached: boolean;
  cachedAt?: string; // ISO8601
}

export interface FetchOptions {
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string | Buffer;
  source?: HttpSource;
  /**
   * What the request is for, as the egress log records it. Left out, it is
   * worked out from `source` and the method (see purposeOf).
   */
  purpose?: EgressPurpose;
  /** Override the auto-derived cache key (sha256-derived). */
  cacheKey?: string;
  /** Override the per-source TTL. */
  cacheTtlMs?: number;
  /**
   * The answer carries a work's retraction status (Crossref's `updated-by`,
   * PubMed's publication type, a "RETRACTED:" title). Inside
   * withFreshRetractionStatus such an answer is read from the cache only when
   * this process saved it; earlierRunAnswer gives the one it skipped.
   */
  carriesRetractionStatus?: boolean;
  /**
   * Per-attempt timeout, default 30_000. The response headers must arrive within
   * it, counting connection and proxy tunnel setup, and the body may not go
   * quiet for longer than it.
   */
  timeoutMs?: number;
  /**
   * How long one attempt may take in all, from the request to the last byte of
   * the body. `timeoutMs` alone cannot say: a host that sends one byte every
   * few seconds is never quiet for that long. Default four times `timeoutMs`,
   * and never less than it. Past it the request fails with an HttpDeadlineError
   * of stage 'body', which is not sent again. Pass more for a document that is
   * large and is read whole (a PDF).
   */
  totalTimeoutMs?: number;
  /** Skip the cache entirely (read AND write). */
  noCache?: boolean;
  /**
   * The most bytes the response body may have, default DEFAULT_MAX_BODY_BYTES.
   * Past it the request fails with ResponseTooLargeError, without reading on.
   */
  maxBodyBytes?: number;
  /** Skip the retry wrapper (fire-and-fail). */
  noRetry?: boolean;
  /**
   * Override the SSRF guard's trust decision.
   *   - undefined (default): trust inferred from `source` (generic → untrusted).
   *   - true:  force SSRF guard ON even for non-generic sources.
   *   - false: bypass SSRF guard for hardcoded trusted URLs (IN-02).
   *            NEVER set to false for user-supplied URLs.
   */
  untrusted?: boolean;
}

// ============================================================
//   TTL table (D-30)
// ============================================================
const ONE_DAY_MS = 24 * 3_600_000;
const ONE_HOUR_MS = 3_600_000;
const TTL_MS_BY_SOURCE: Record<HttpSource, number> = {
  crossref: 7 * ONE_DAY_MS,
  datacite: 7 * ONE_DAY_MS,
  doi: 7 * ONE_DAY_MS,
  openalex: 7 * ONE_DAY_MS,
  arxiv: 7 * ONE_DAY_MS,
  pubmed: 7 * ONE_DAY_MS,
  openlibrary: 7 * ONE_DAY_MS,
  unpaywall: 1 * ONE_DAY_MS,
  semanticscholar: 7 * ONE_DAY_MS,
  generic: 1 * ONE_DAY_MS,
};

/** How long an answer to this request stays in the cache: the caller's TTL, else its source's. */
const requestTtlMs = (opts: FetchOptions): number => opts.cacheTtlMs ?? TTL_MS_BY_SOURCE[opts.source ?? 'generic'];

// Set while the check before an export runs (withFreshRetractionStatus).
const freshRetractionStatus = new AsyncLocalStorage<true>();

/**
 * Run `fn` with the requests that carry a work's retraction status
 * (FetchOptions.carriesRetractionStatus) asked of the registry again, whatever
 * the cache holds from an earlier run. The registry's answer is still saved, so
 * a second check in the same run reuses it, and the rate limits are spent once
 * per work. Verify does not run in this scope: it keeps the short cache, and
 * only the last check before an export reads status fresh. A request that gets
 * no answer there can fall back on earlierRunAnswer.
 */
export function withFreshRetractionStatus<T>(fn: () => Promise<T>): Promise<T> {
  return freshRetractionStatus.run(true, fn);
}

/** Whether `opts` asks for an answer that carries retraction status while withFreshRetractionStatus is running. */
const readsFreshRetractionStatus = (opts: FetchOptions): boolean => opts.carriesRetractionStatus === true && freshRetractionStatus.getStore() === true;

/** Whether this process saved the cached answer `r`, not an earlier run. */
const savedByThisProcess = (r: HttpResponse): boolean => Date.parse(r.cachedAt ?? '') >= performance.timeOrigin;

/**
 * Inside withFreshRetractionStatus, the cached answer an earlier run saved for
 * this request, still within its TTL, which fetch() skipped to ask the registry
 * again: null for a request that does not carry retraction status, outside the
 * scope, offline, and for an answer this process saved itself (fetch() reuses
 * that one). It is for a caller whose fresh ask got no answer and that must not
 * forget a retraction the earlier answer held. It is never an answer to serve
 * in place of the registry's.
 */
export async function earlierRunAnswer(url: string, opts: FetchOptions): Promise<HttpResponse | null> {
  const method = opts.method ?? 'GET';
  if (method !== 'GET' || opts.noCache || !readsFreshRetractionStatus(opts) || isOfflineMode() || isCassetteMode()) return null;
  const cached = await readCache(requestCacheKey(method, url, opts), requestTtlMs(opts));
  return cached && !savedByThisProcess(cached) ? cached : null;
}

// WR-07 (cross-AI review): 404 responses are cached so the verifier doesn't
// re-fetch obvious negatives on every pass. But a "not found" verdict at
// crossref/openalex can flip to "found" as soon as the publisher's
// metadata pipeline indexes the record — a 7-day TTL would cause the
// verifier to keep emitting FABRICATED on a DOI that just landed.
// 1 hour is short enough to recover from publisher-side indexing latency
// (typically minutes) but long enough that a stuck verifier pass doesn't
// re-hit the origin every second.
const NEGATIVE_RESPONSE_TTL_MS = ONE_HOUR_MS;

// ============================================================
//   Per-source TokenBucket (ARCH-13): requests no registry limit covers
// ============================================================
const RPS_BY_SOURCE: Record<HttpSource, number> = {
  crossref: 5,
  datacite: 10,
  // The agency metadata hosts doi.org redirects to that publish no limit.
  doi: 5,
  openalex: 10,
  unpaywall: 10,
  arxiv: 1 / 3,
  pubmed: 3,
  openlibrary: 1,
  semanticscholar: 1,
  generic: 5,
};

// HARD-06 (T-15-06): FIFO-fair TokenBucket.
//
// Design: single grant timer + explicit waiter queue (Array<()=>void>).
// Fast-path: if tokens>=1 AND no waiters, consume immediately (no queuing).
// Slow-path: push resolver onto waiters, kick _scheduleGrant() if no timer
//   is already pending. _scheduleGrant() fires once, shifts the oldest waiter
//   (FIFO), grants it one token, then reschedules if more waiters remain.
//   This eliminates the per-waiter-setTimeout race (Pitfall 7 from RESEARCH).
//
// Semantic note: tokens are consumed permanently and refill over time (rate
// bucket, not semaphore). There is NO release()/return-token path — that is
// intentional. Token return-on-exception is the Semaphore's concern (budget.ts),
// not the rate bucket's. See RESEARCH A5.
class TokenBucket {
  private tokens: number;
  private lastRefillMs: number;
  // FIFO waiter queue — each entry is the resolve() of a queued acquire() Promise.
  private waiters: Array<() => void> = [];
  // Guard: only one _scheduleGrant timer runs at a time (no timer storm).
  private timerPending = false;

  constructor(
    private readonly capacity: number,
    private readonly refillPerSec: number,
  ) {
    this.tokens = capacity;
    this.lastRefillMs = Date.now();
  }

  private refill(): void {
    const now = Date.now();
    const elapsedSec = (now - this.lastRefillMs) / 1000;
    if (elapsedSec <= 0) return;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
    this.lastRefillMs = now;
  }

  async acquire(): Promise<void> {
    this.refill();
    // Fast-path: tokens available AND no one waiting ahead of us.
    if (this.tokens >= 1 && this.waiters.length === 0) {
      this.tokens -= 1;
      return;
    }
    // Slow-path: enqueue and wait for the single grant timer to fire.
    return new Promise<void>((resolve) => {
      this.waiters.push(resolve);
      if (!this.timerPending) this._scheduleGrant();
    });
  }

  private _scheduleGrant(): void {
    this.timerPending = true;
    const deficit = Math.max(0, 1 - this.tokens);
    const waitMs = Math.max(1, Math.ceil((deficit / this.refillPerSec) * 1000));
    setTimeout(() => {
      this.timerPending = false;
      this.refill();
      const next = this.waiters.shift(); // FIFO: oldest waiter first
      if (next) {
        this.tokens -= 1;
        next(); // resolve the waiting Promise
        if (this.waiters.length > 0) this._scheduleGrant(); // chain for remaining waiters
      }
    }, waitMs);
  }
}

/**
 * Test-only seam — exports the TokenBucket class so FIFO-fairness tests
 * can construct controlled instances. NEVER use in production code.
 * Wave-0 scaffold (token-bucket-fairness.test.ts) probes for this export.
 */
export { TokenBucket as __TokenBucketForTest };

const BUCKETS: Partial<Record<HttpSource, TokenBucket>> = {};
function bucketFor(src: HttpSource): TokenBucket {
  let b = BUCKETS[src];
  if (!b) {
    const rps = RPS_BY_SOURCE[src];
    // At least one token of capacity: a source slower than one request a
    // second (arXiv) would otherwise never hold a whole token.
    b = new TokenBucket(Math.max(1, rps), rps);
    BUCKETS[src] = b;
  }
  return b;
}

/**
 * Test-only — reset every per-source bucket and everything pacing has learned,
 * so test ordering doesn't leak rate-limit state. NEVER call from production code.
 */
export function _resetBucketsForTest(): void {
  _resetPacingForTest();
  for (const k of Object.keys(BUCKETS) as HttpSource[]) {
    delete BUCKETS[k];
  }
}

// ============================================================
//   Cache key + I/O
// ============================================================
function cacheKey(method: string, url: string, headers: Record<string, string>): string {
  // We exclude User-Agent from the cache key on purpose — otherwise version
  // bumps and PENSMITH_CONTACT_EMAIL changes would invalidate every cached
  // body. The body is API-supplied and does not depend on those headers.
  const filtered: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase();
    if (lk === 'user-agent') continue;
    filtered.push([lk, v]);
  }
  filtered.sort(([a], [b]) => a.localeCompare(b));
  const headerStr = filtered.map(([k, v]) => `${k}:${v}`).join('|');
  return createHash('sha256').update(`${method}:${url}:${headerStr}`).digest('hex').slice(0, 16);
}

/** The headers a request carries beside its User-Agent: JSON is accepted unless the caller says otherwise. */
const requestHeaders = (opts: FetchOptions): Record<string, string> => ({ accept: 'application/json', ...opts.headers });

/**
 * The cache key fetch() reads and writes for a request: the caller's own key,
 * else the method, URL and headers (not the User-Agent, which cacheKey leaves
 * out).
 */
function requestCacheKey(method: string, url: string, opts: FetchOptions): string {
  return opts.cacheKey ?? cacheKey(method, url, requestHeaders(opts));
}

interface CacheEnvelope {
  savedAt: string;
  response: Omit<HttpResponse, 'cached' | 'cachedAt'>;
}

/**
 * Structural validator for a cache envelope. Returns true iff the parsed
 * JSON has the full expected shape; corrupt-but-parseable JSON (wrong
 * type, missing fields, null nested objects) reads as false and the
 * caller treats it as a cache miss.
 *
 * Defense-in-depth alongside state/library/checkpoint/runtime — those
 * schema-validate via zod; the cache is small + on the hot path, so we
 * keep it to a hand-rolled type-guard instead of paying for a zod parse
 * on every readCache. The fields validated below are exactly those that
 * downstream callers (and writeCache) treat as load-bearing.
 */
function isValidCacheEnvelope(parsed: unknown): parsed is CacheEnvelope {
  if (!parsed || typeof parsed !== 'object') return false;
  const p = parsed as Record<string, unknown>;
  if (typeof p.savedAt !== 'string') return false;
  const r = p.response;
  if (!r || typeof r !== 'object') return false;
  const resp = r as Record<string, unknown>;
  if (typeof resp.status !== 'number') return false;
  if (typeof resp.body !== 'string') return false;
  if (!resp.headers || typeof resp.headers !== 'object') return false;
  return true;
}

async function readCache(key: string, ttlMs: number): Promise<HttpResponse | null> {
  const file = path.join(pensmithHttpCacheDir(), `${key}.json`);
  let raw: string;
  try {
    raw = await readFileGuarded(file, 'utf8');
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  // FLAG-01 fix: structurally validate the cache envelope BEFORE treating
  // it as a CacheEnvelope. A type assertion is not a runtime check; a file
  // that parses as JSON but has the wrong shape (e.g. {savedAt:'x',
  // response:null}, or an old envelope format from a previous build)
  // would otherwise return an HttpResponse with status:undefined / body:
  // undefined / headers:undefined — crashing downstream JSON.parse(r.body)
  // calls. Corrupt cache is transparently a cache MISS, never an exception.
  if (!isValidCacheEnvelope(parsed)) return null;
  const envelope: CacheEnvelope = parsed;
  const ageMs = Date.now() - new Date(envelope.savedAt).getTime();
  // WR-07: clamp the effective TTL down to NEGATIVE_RESPONSE_TTL_MS for 404s.
  // 404 means "this URL did not resolve at fetch time" — a verdict that
  // can flip when the upstream catalog indexes a freshly-deposited record.
  // Positive responses (200) keep the per-source TTL (7d for crossref, etc.).
  const effectiveTtlMs =
    envelope.response.status === 404 ? Math.min(ttlMs, NEGATIVE_RESPONSE_TTL_MS) : ttlMs;
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > effectiveTtlMs) return null;
  const out: HttpResponse = {
    status: envelope.response.status,
    headers: envelope.response.headers,
    body: envelope.response.body,
    cached: true,
    cachedAt: envelope.savedAt,
  };
  return out;
}

// FLAG-06 / CR-03: cache files persist for up to 7 days and may be tailed
// by debugging tools / log shippers / cloud-sync clients. Raw response
// headers commonly carry sensitive material (Set-Cookie session tokens,
// Authorization echoes for some misconfigured proxies, vendor-specific
// debug headers like x-amz-* / x-aws-* / x-azure-*). We MUST persist only
// the small set of headers needed for cache-replay semantics.
//
// Allowlist sources: HTTP/1.1 caching primitives (etag, last-modified,
// cache-control, date, retry-after) + content negotiation (content-type) +
// rate-limit budget hints the verifier consumes on cache replay
// (x-ratelimit-remaining, x-ratelimit-reset). Anything else gets dropped.
const CACHE_HEADER_ALLOWLIST: ReadonlySet<string> = new Set([
  'content-type',
  'etag',
  'last-modified',
  'cache-control',
  'date',
  'retry-after',
  'x-ratelimit-remaining',
  'x-ratelimit-reset',
]);

function filterHeadersForCache(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    if (CACHE_HEADER_ALLOWLIST.has(k.toLowerCase())) out[k] = v;
  }
  return out;
}

async function writeCache(key: string, response: HttpResponse): Promise<void> {
  const file = path.join(pensmithHttpCacheDir(), `${key}.json`);
  const envelope: CacheEnvelope = {
    savedAt: new Date().toISOString(),
    response: {
      status: response.status,
      // CR-03: ONLY allowlisted headers go to disk. Set-Cookie / Authorization /
      // x-amz-* / opaque session tokens are dropped here, not after the fact.
      headers: filterHeadersForCache(response.headers),
      body: response.body,
    },
  };
  await atomicWriteFile(file, JSON.stringify(envelope));
}

// ============================================================
//   Constants
// ============================================================
const DEFAULT_TIMEOUT_MS = 30_000;
/** How many times `timeoutMs` one attempt may take in all, when a caller does not say. */
const TOTAL_TIMEOUT_FACTOR = 4;

/** The default limit on one response body: far above any registry answer. */
const DEFAULT_MAX_BODY_BYTES = 64 * 1024 * 1024;

/** Statuses whose response cannot carry a body (the Response constructor refuses one). */
const NULL_BODY_STATUSES: ReadonlySet<number> = new Set([101, 204, 205, 304]);

/**
 * True when the response to `method` with `status` has no body, whatever its
 * content-length says: the answer to a HEAD, or a 101, 204, 205 or 304. Its
 * content-length then gives the size of what a GET would return, so it is not
 * checked against the size limit, and nothing is read.
 */
function bodyless(method: string, status: number): boolean {
  return method === 'HEAD' || NULL_BODY_STATUSES.has(status);
}

/**
 * Destroy a body nobody will read. Destroying an unread body aborts it: undici
 * emits an 'error' event on the next tick, and with no listener Node ends the
 * process, after the caller has already handled the refusal that led here.
 */
function discardBody(body: Dispatcher.ResponseData['body']): void {
  body.on('error', () => { /* the abort is the point */ });
  body.destroy();
}

/**
 * Refuse a response whose declared length is already past `limit`, destroying
 * its unread body first.
 */
function assertDeclaredLength(
  rh: Dispatcher.ResponseData['headers'],
  body: Dispatcher.ResponseData['body'],
  url: string,
  limit: number,
): void {
  const v = rh['content-length'];
  const declared = Number(Array.isArray(v) ? v[0] : v);
  if (Number.isFinite(declared) && declared > limit) {
    discardBody(body);
    throw new ResponseTooLargeError(url, limit);
  }
}

/** Read `body` whole, failing as soon as it passes `limit` bytes. */
async function readCapped(body: Dispatcher.ResponseData['body'], url: string, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let received = 0;
  for await (const chunk of body) {
    const buf = chunk as Buffer;
    received += buf.length;
    if (received > limit) {
      body.destroy();
      throw new ResponseTooLargeError(url, limit);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks, received);
}

const RETRYABLE_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);

// Audit #22: the Retry-After value is server-controlled, so it MUST be bounded.
// Without a cap a hostile or misconfigured endpoint can send `Retry-After: 86400`
// and stall the CLI for hours on a single attempt. Clamp to the same 30s ceiling
// the fullJitter backoff uses (the retry capMs below) — a server may ask us to
// back off, but never to hang.
export const RETRY_AFTER_CAP_MS = 30_000;

/** Parse a Retry-After header and clamp it to RETRY_AFTER_CAP_MS (audit #22). */
export function cappedRetryAfterMs(rawHeader: string | undefined, nowMs: number): number {
  return Math.min(parseRetryAfter(rawHeader, nowMs), RETRY_AFTER_CAP_MS);
}
/** Socket failures that can come after the request was written: the server may have read it. */
const SENT_THEN_BROKEN_CODES: ReadonlySet<string> = new Set(['ETIMEDOUT', 'ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET']);

const RETRYABLE_ERR_CODES: ReadonlySet<string> = new Set([
  'ETIMEDOUT',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  // The proxy hung up before the tunnel opened, so nothing reached the server.
  'PENSMITH_PROXY_TUNNEL',
]);

// Methods that are safe to send twice. Anything else (a POST to a model
// provider is a billed generation, the GPTZero POST is a billed score) is
// sent again only after a failure that proves the server did no work on it.
const IDEMPOTENT_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

/**
 * True when the request `err` ended may have reached the server, and `method`
 * is not safe to send twice: the request must not be sent again.
 */
function mustNotResend(err: unknown, method: string): boolean {
  return !IDEMPOTENT_METHODS.has(method) && !provablyNotSent(err);
}

/**
 * What a request is for when its caller does not say. A named registry's
 * requests are lookups, and an untyped GET or HEAD reads a document someone
 * named. An untyped POST is taken for a model call: that is the label a check
 * for "no model was called" counts, so a POST nobody labelled cannot pass one.
 */
function purposeOf(purpose: EgressPurpose | undefined, source: HttpSource, method: string): EgressPurpose {
  if (purpose) return purpose;
  if (source !== 'generic') return 'registry';
  return IDEMPOTENT_METHODS.has(method) ? 'document' : 'model';
}

function isRetryable(err: unknown, method: string): boolean {
  const e = err as { status?: number; code?: string } | null;
  if (!e) return false;
  if (typeof e.status === 'number') {
    // A 429 is refused before any work. A 5xx may come after the server (or
    // the model behind a gateway) worked on the request, possibly billed.
    if (e.status === 429) return true;
    return RETRYABLE_STATUSES.has(e.status) && IDEMPOTENT_METHODS.has(method);
  }
  // A host that kept sending past the total it was given would only be given the whole time again.
  if (err instanceof HttpDeadlineError) return err.stage !== 'body' && !mustNotResend(err, method);
  return typeof e.code === 'string' && RETRYABLE_ERR_CODES.has(e.code) && !mustNotResend(err, method);
}

/**
 * Send one request and wait for its response head under the deadline (see
 * withDeadline). When `untrusted`, the SSRF guard refuses a local target
 * first; a direct connection is then checked again on the answer it connects
 * to (pinnedLookup). A dispatcher someone else installed connects where
 * pensmith cannot see, so before one of those the check fails closed
 * (checkSsrf). A caller's `signal` aborts the request too.
 *
 * Each call is one attempt on the wire and one line in the egress log:
 * `refused` for a target the guard blocks, `sent` otherwise, written before
 * undici is handed the request. With no line there is no request.
 */
async function openResponse(url: string, o: {
  method: Dispatcher.HttpMethod;
  headers: Record<string, string>;
  body?: string | Buffer;
  timeoutMs: number;
  untrusted: boolean;
  purpose: EgressPurpose;
  signal?: AbortSignal;
}): Promise<Dispatcher.ResponseData<unknown>> {
  const abort = new AbortController();
  const attempt: Attempt = { handedOver: false, tunnelsOpening: new Set(), connectionLookingUp: false };
  const asked = { url, method: o.method, purpose: o.purpose };
  const send = async (): Promise<Dispatcher.ResponseData<unknown>> => {
    const signal = o.signal ? AbortSignal.any([o.signal, abort.signal]) : abort.signal;
    if (o.untrusted) {
      try {
        if (installedDispatcher()) await checkSsrf(url);
        else {
          const target = refuseLocalTarget(url);
          if (!target.literal) await refuseLocalAnswer(target.host);
        }
      } catch (e) {
        if (e instanceof SsrfBlockedError) await recordEgress(asked, 'refused');
        throw e;
      }
    }
    // The lookup can answer after the deadline (or the caller) has failed the
    // request; a request that has already failed is never sent. That covers a
    // caller's signal aborted before the call, too: undici would still open
    // the connection (a TLS handshake naming the host, or a proxy CONNECT) and
    // only then abort, and a stalled connect would report the caller's cancel
    // as a deadline that may have reached the server.
    signal.throwIfAborted();
    await recordEgress(asked, 'sent');
    // Writing the line took a moment, in which the request may have failed.
    signal.throwIfAborted();
    const reqInit: Parameters<typeof request>[1] = {
      method: o.method,
      headers: o.headers,
      headersTimeout: o.timeoutMs,
      bodyTimeout: o.timeoutMs,
      dispatcher: dispatcherForRequest(o.untrusted),
      signal,
    };
    if (o.body !== undefined) reqInit.body = o.body;
    // What undici starts while request() runs is this attempt's (dispatching).
    dispatching = attempt;
    try {
      return request(url, reqInit);
    } finally {
      dispatching = null;
      attempt.handedOver = true;
    }
  };
  return withDeadline(send(), url, o.timeoutMs, abort, attempt);
}

// A body the cache can keep as text: no content type (the registries' plain
// answers), text/*, or a JSON or XML type such as application/vnd.api+json.
const TEXT_CONTENT_TYPE = /^\s*(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml)\b|application\/(?:javascript|x-bibtex|x-research-info-systems)\b)/i;

function isTextContent(contentType: string | undefined): boolean {
  return !contentType || TEXT_CONTENT_TYPE.test(contentType);
}

// ============================================================
//   Public: fetch
// ============================================================
/**
 * Issue an HTTP request through the chokepoint. Handles polite UA,
 * per-source rate gating, full-jitter retry, and per-source TTL caching.
 *
 * Cache semantics:
 *   - GET requests: read cache → return on hit; on miss, dispatch network
 *     and write cache for 200 OR 404 (404 caches a "definitely-not-found"
 *     verdict so the verifier doesn't retry every section)
 *   - POST / HEAD: cache is skipped entirely (no read, no write)
 *   - opts.noCache = true: skip read AND write; force network dispatch
 *
 * Retry semantics:
 *   - 429 / 5xx → throw to trigger retry
 *   - 4xx (other) → return as-is (application error, not transport)
 *   - network errors with retryable codes → throw to trigger retry
 *   - opts.noRetry = true: single dispatch, no wrap
 */
export async function fetch(url: string, opts: FetchOptions = {}): Promise<HttpResponse> {
  const method: 'GET' | 'POST' | 'HEAD' = opts.method ?? 'GET';
  const source: HttpSource = opts.source ?? 'generic';
  const asked = { url, method, purpose: purposeOf(opts.purpose, source, method) };

  // --- 0. Network mode ---
  // Offline refuses before the cache, DNS or a socket: nothing leaves the
  // machine, and nothing cached is served as if it had just been checked.
  if (isOfflineMode()) {
    await recordEgress(asked, 'refused');
    throw new OfflineEgressError(url);
  }
  const maxBodyBytes = opts.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  // Test runs answer from committed cassettes and never touch the network.
  if (isCassetteMode()) return replayFromCassette(asked, maxBodyBytes);

  const headers: Record<string, string> = { 'user-agent': userAgent(url), ...requestHeaders(opts) };
  const ttlMs = requestTtlMs(opts);
  const key = requestCacheKey(method, url, opts);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const totalTimeoutMs = Math.max(opts.totalTimeoutMs ?? timeoutMs * TOTAL_TIMEOUT_FACTOR, timeoutMs);

  // --- 1. Cache short-circuit (GET only, opt-in) ---
  if (method === 'GET' && !opts.noCache) {
    // Before an export a retraction status is read from an answer this process
    // saved, never from an earlier run's: a work can be retracted in between.
    const cached = await readCache(key, ttlMs);
    if (cached && (!readsFreshRetractionStatus(opts) || savedByThisProcess(cached))) return cached;
  }

  // --- 2. Single dispatch helper (excluding bucket / retry) ---
  // Untrusted (source==='generic') URLs go through the SSRF guard (see
  // openResponse). Trusted hardcoded API hosts (crossref/openalex/
  // arxiv/pubmed/s2/unpaywall/gptzero/ddg) skip it because their URLs are
  // built from constants, not user input.
  //
  // An explicit `untrusted: false` in opts overrides the source==='generic'
  // default. This lets callers that use source='generic' for rate-bucket purposes
  // but have a hardcoded trusted URL (e.g. honesty.ts → GPTZERO_URL), or the
  // model endpoint the user configured, skip the guard. NEVER set
  // untrusted:false for user-supplied URLs.
  //
  // Redirect handling: undici request() does NOT auto-follow redirects by default
  // (confirmed: it returns 301/302 as normal responses). Any redirect-following
  // done by callers routes back through fetch() → callOnce, so the guard runs
  // again on each hop URL. maxRedirections is NOT set here — the existing
  // behavior (callers handle 3xx manually) is the correct approach.
  const untrusted = opts.untrusted === false ? false
    : (source === 'generic' || opts.untrusted === true);
  const callOnce = async (): Promise<HttpResponse> => {
    const started = Date.now();
    const { statusCode, headers: rh, body } = await openResponse(url, {
      method,
      headers,
      ...(opts.body !== undefined ? { body: opts.body } : {}),
      timeoutMs,
      untrusted,
      purpose: asked.purpose,
    });
    // undici gives up on a body that is quiet for timeoutMs, and a host that
    // sends a byte every so often is never quiet. The whole attempt has a
    // total of its own, counted from the request; it is armed once the head is
    // in, because until then the head's deadline rules.
    const bodyTimer = setTimeout(() => {
      body.destroy(new HttpDeadlineError(url, totalTimeoutMs, 'body'));
    }, Math.max(0, started + totalTimeoutMs - Date.now()));
    // Read the raw bytes once, stopping at the size limit. `text`
    // is the UTF-8 decode for text consumers; `bodyBytes` preserves the exact
    // bytes for binary content (PDFs fetched by URL).
    let bodyBytes: Buffer;
    try {
      if (bodyless(method, statusCode)) {
        await body.dump();
        bodyBytes = Buffer.alloc(0);
      } else {
        assertDeclaredLength(rh, body, url, maxBodyBytes);
        bodyBytes = await readCapped(body, url, maxBodyBytes);
      }
    } finally {
      clearTimeout(bodyTimer);
    }
    const text = bodyBytes.toString('utf8');
    const flatHeaders: Record<string, string> = {};
    for (const [k, v] of Object.entries(rh)) {
      const lk = k.toLowerCase();
      if (Array.isArray(v)) flatHeaders[lk] = v.join(', ');
      else if (typeof v === 'string') flatHeaders[lk] = v;
      else if (v == null) flatHeaders[lk] = '';
      else flatHeaders[lk] = String(v);
    }
    return { status: statusCode, headers: flatHeaders, body: text, bodyBytes, cached: false };
  };

  // --- 3. One paced attempt ---
  // A registry is paced by its published limits (pacing.ts), keyed by the host
  // this URL names, so a redirect a caller follows counts against its target.
  // A POST keeps its own rules.
  const pacing = IDEMPOTENT_METHODS.has(method)
    ? pacingFor(url, asksForContact(url) && Boolean(process.env.PENSMITH_CONTACT_EMAIL?.trim()))
    : null;
  // What the pacing said to do about the last 429 ('ok' for any other answer).
  let verdict: ReturnType<Slot['answered']> = 'ok';
  const dispatch = async (): Promise<HttpResponse> => {
    if (!pacing) {
      await bucketFor(source).acquire();
      return callOnce();
    }
    let slot: Slot;
    try {
      slot = await pacing.acquire();
    } catch (e) {
      if (e instanceof RegistryPausedError) await recordEgress(asked, 'refused');
      throw e;
    }
    try {
      const r = await callOnce();
      verdict = slot.answered(r.status, r.headers, r.body);
      if (verdict instanceof RegistryPausedError) throw verdict;
      return r;
    } finally {
      slot.release();
    }
  };

  // --- 4. Optional retry wrap ---
  // serverRetryDelay captures the parsed Retry-After header from the most-recent
  // retryable response. On the next attempt, we sleep for this duration BEFORE
  // re-acquiring the rate bucket + dispatching — honoring the server's request
  // on top of the existing fullJitter backoff (per ARCH-13 / D-01).
  let serverRetryDelay = 0;
  const wrapped = async (): Promise<HttpResponse> => {
    if (serverRetryDelay > 0) {
      // Server asked us to wait — honor it (already capped, audit #22) before the
      // next attempt.
      const delay = serverRetryDelay;
      serverRetryDelay = 0;
      await new Promise<void>((r) => setTimeout(r, delay));
    }
    const r = await dispatch();
    if (RETRYABLE_STATUSES.has(r.status)) {
      const paced = pacing !== null && r.status === 429;
      const ra = r.headers['retry-after'];
      serverRetryDelay = paced ? 0 : cappedRetryAfterMs(typeof ra === 'string' ? ra : undefined, Date.now());
      const err = new Error(`HTTP ${r.status}`) as Error & {
        status?: number;
        response?: HttpResponse;
        final?: boolean;
      };
      // The registry's pauses are used up: this answer stands.
      if (paced && verdict === 'stand') err.final = true;
      err.status = r.status;
      err.response = r;
      throw err;
    }
    return r;
  };
  const response: HttpResponse = opts.noRetry
    ? await dispatch()
    : await retry(wrapped, {
        maxAttempts: 5,
        baseMs: 200,
        capMs: 30_000,
        retryOn: (err) => !(err as { final?: boolean }).final && isRetryable(err, method),
        // The wait after a registry's 429 is its pause, which the next attempt sits out.
        delayFor: (err) => (pacing !== null && (err as { status?: number }).status === 429 ? 0 : undefined),
      });

  // --- 5. Cache write (GET, success or definite 404, text only) ---
  // The cache keeps the UTF-8 text body, which loses the bytes of a binary
  // response such as a PDF, so a binary response is never written.
  if (method === 'GET' && !opts.noCache && (response.status === 200 || response.status === 404)
    && isTextContent(response.headers['content-type'])) {
    await writeCache(key, response).catch(() => {
      // Cache write failures are non-fatal — the response is still returned
      // to the caller. Disk full / read-only FS would otherwise break every
      // request, which is unacceptable.
    });
  }
  return response;
}

// ============================================================
//   Public: fetchFollowingRedirects (a page a user names)
// ============================================================

/** Redirects fetchFollowingRedirects follows from one URL. */
const MAX_REDIRECTS = 5;

/** A redirect that could not be followed: no location, one that cannot be read or leaves http(s), or too many. */
export class RedirectNotFollowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RedirectNotFollowedError';
  }
}

/**
 * GET `url` and follow its redirects, at most MAX_REDIRECTS. undici follows
 * none, so each hop is a fetch() of its own as an untrusted URL: the SSRF guard
 * checks every one before it is asked. The final answer, whatever its status,
 * and the URL that gave it.
 */
export async function fetchFollowingRedirects(url: string, opts: Omit<FetchOptions, 'method' | 'body' | 'untrusted'> = {}): Promise<{ response: HttpResponse; url: string }> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const response = await fetch(current, { ...opts, untrusted: true });
    if (response.status < 300 || response.status >= 400 || response.status === 304) return { response, url: current };
    const location = response.headers['location'];
    const from = new URL(current).host;
    if (!location) throw new RedirectNotFollowedError(`${from} answered HTTP ${response.status} with no location`);
    let next: string;
    try {
      next = new URL(location, current).toString();
    } catch {
      throw new RedirectNotFollowedError(`${from} redirected to a location that cannot be read`);
    }
    if (!/^https?:/i.test(next)) throw new RedirectNotFollowedError(`${from} redirected away from http(s)`);
    current = next;
  }
  throw new RedirectNotFollowedError(`more than ${MAX_REDIRECTS} redirects`);
}

// ============================================================
//   Public: chokepointFetch (a WHATWG fetch for API SDKs)
// ============================================================

export interface ChokepointFetchOptions {
  /** The rate bucket the requests take. */
  source: HttpSource;
  /**
   * How long the response head may take, counting connection and proxy tunnel
   * setup, and how long the body may then go quiet between chunks.
   */
  timeoutMs: number;
  /** The most bytes one response body may have (ResponseTooLargeError past it). */
  maxBodyBytes: number;
  /**
   * Run the SSRF guard. An SDK talks to the endpoint the user configured
   * (a local model server is a valid one), so callers pass false.
   */
  untrusted: boolean;
  /** What the requests are for, as the egress log records them. An SDK's are a model's unless said otherwise. */
  purpose?: EgressPurpose;
}

function requestBody(body: RequestInit['body']): string | Buffer | undefined {
  if (body == null) return undefined;
  if (typeof body === 'string') return body;
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  throw new TypeError('chokepointFetch: only string and byte request bodies are supported');
}

function responseHeaders(raw: Record<string, string | string[] | undefined>): Headers {
  const out = new Headers();
  for (const [k, v] of Object.entries(raw)) {
    if (Array.isArray(v)) for (const item of v) out.append(k, item);
    else if (v !== undefined) out.append(k, v);
  }
  return out;
}

/** A stream of `body` that errors with ResponseTooLargeError once it passes `limit` bytes. */
function cappedStream(body: Dispatcher.ResponseData['body'], url: string, limit: number): ReadableStream<Uint8Array> {
  const chunks = body[Symbol.asyncIterator]();
  let received = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await chunks.next();
        if (done) {
          controller.close();
          return;
        }
        const buf = value as Buffer;
        received += buf.length;
        if (received > limit) {
          body.destroy();
          controller.error(new ResponseTooLargeError(url, limit));
          return;
        }
        controller.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      } catch (e) {
        controller.error(e);
      }
    },
    cancel() {
      body.destroy();
    },
  });
}

/**
 * A `fetch` for an API SDK (the Anthropic SDK takes one), routed through this
 * chokepoint: offline refusal, cassette replay in tests, the proxy-aware
 * dispatcher, the rate bucket and the per-attempt deadline all apply, and the
 * response body is streamed, never buffered, under a size limit.
 *
 * It does not retry or cache: the SDK retries 429, 529 and connection
 * failures itself, honouring retry-after. What it adds is the rule fetch()
 * applies to a POST: once a request may have reached the server and got no
 * answer (its deadline passed, or the connection broke after it was sent), or
 * a server answered it with a 5xx (the SDK would send it again, and the server
 * may have worked on it) or with a head that declares more than the size limit,
 * this fetch refuses to send it again
 * (RequestNotResentError, and `x-should-retry: false` on the answer, which the
 * SDK obeys before its status rules), so an SDK retry cannot start a second
 * billed generation. A 529 says the server was too busy to start, so it keeps
 * the SDK's retry. A failure that sending again cannot change (the proxy
 * refused the tunnel, the server's certificate was refused) is given back
 * unchanged to a second ask of the same server, which is not made. Make one
 * per logical request, so that these rules cover exactly that request's
 * retries.
 */
export function chokepointFetch(opts: ChokepointFetchOptions): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
  // How the request failed or was answered when the server may have worked on it, once a POST of it is not to be sent again.
  let unanswered: { failure: unknown } | null = null;
  // A failure that asking the same server again cannot change, kept for its origin.
  let refused: { origin: string; failure: unknown } | null = null;
  return async (input, init = {}) => {
    if (typeof input !== 'string' && !(input instanceof URL)) {
      throw new TypeError('chokepointFetch: pass the URL and a RequestInit, not a Request');
    }
    const url = input.toString();
    const method = (init.method ?? 'GET').toUpperCase();
    const asked = { url, method, purpose: opts.purpose ?? 'model' };
    if (isOfflineMode()) {
      await recordEgress(asked, 'refused');
      throw new OfflineEgressError(url);
    }
    if (unanswered && !IDEMPOTENT_METHODS.has(method)) {
      await recordEgress(asked, 'refused');
      throw new RequestNotResentError(url, unanswered.failure);
    }
    if (refused && refused.origin === new URL(url).origin) {
      await recordEgress(asked, 'refused');
      throw refused.failure;
    }

    if (isCassetteMode()) {
      const r = await replayFromCassette(asked, opts.maxBodyBytes);
      return new Response(bodyless(method, r.status) ? null : r.bodyBytes, { status: r.status, headers: r.headers });
    }

    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => { headers[key] = value; });
    const body = requestBody(init.body);

    await bucketFor(opts.source).acquire();
    let head: Dispatcher.ResponseData<unknown>;
    try {
      head = await openResponse(url, {
        method: method as Dispatcher.HttpMethod,
        headers,
        ...(body !== undefined ? { body } : {}),
        timeoutMs: opts.timeoutMs,
        untrusted: opts.untrusted,
        purpose: asked.purpose,
        ...(init.signal ? { signal: init.signal } : {}),
      });
    } catch (e) {
      if (mustNotResend(e, method)) unanswered = { failure: e };
      else if (hasCode(e, RESEND_CANNOT_HELP_CODES)) refused = { origin: new URL(url).origin, failure: e };
      throw e;
    }
    const { statusCode, headers: rh, body: resBody } = head;
    const responseHead = responseHeaders(rh);
    if (!IDEMPOTENT_METHODS.has(method) && mayFollowWork(statusCode)) {
      // The SDK would send it again, and the server may have worked on it.
      unanswered = { failure: new ServerAnsweredError(url, statusCode) };
      responseHead.set('x-should-retry', 'false');
    }
    if (bodyless(method, statusCode)) {
      // Not dump(): llhttp reads the body a 205 declares, and nothing here ends
      // that wait but the body going quiet, which a trickle never does.
      discardBody(resBody);
      return new Response(null, { status: statusCode, headers: responseHead });
    }
    try {
      assertDeclaredLength(rh, resBody, url, opts.maxBodyBytes);
    } catch (e) {
      // The server answered, so a POST of it may have been worked on: it is not sent again.
      if (mustNotResend(e, method)) unanswered = { failure: e };
      throw e;
    }
    return new Response(cappedStream(resBody, url, opts.maxBodyBytes), {
      status: statusCode,
      headers: responseHead,
    });
  };
}

/**
 * Answer a request from the committed test cassettes (PENSMITH_TEST_CASSETTES=1
 * only). The module is loaded lazily so a production run never reads
 * tests/fixtures. A request with no recording rejects with CassetteMissError,
 * which adapters treat like any transport failure (null / no results).
 *
 * The egress log gets `replayed` for a request a recording answers and
 * `refused` for one with none.
 */
async function replayFromCassette(
  asked: { url: string; method: string; purpose: EgressPurpose },
  maxBodyBytes: number,
): Promise<HttpResponse & { bodyBytes: Buffer }> {
  const { url, method } = asked;
  const { replayCassette } = await import('./http-mock.js');
  let r: ReturnType<typeof replayCassette>;
  try {
    r = replayCassette(method, url);
  } catch (e) {
    await recordEgress(asked, 'refused');
    throw e;
  }
  await recordEgress(asked, 'replayed');
  const none = bodyless(method, r.status);
  const body = none ? '' : r.body;
  const bodyBytes = none ? Buffer.alloc(0) : (r.bytes ?? Buffer.from(body, 'utf8'));
  if (bodyBytes.length > maxBodyBytes) throw new ResponseTooLargeError(url, maxBodyBytes);
  return { status: r.status, headers: r.headers, body, bodyBytes, cached: false };
}

// ============================================================
//   Public: clearCache
// ============================================================
/**
 * Remove every cache file under `pensmithHttpCacheDir()`. Called by tests
 * that need a known empty state (no command clears the cache yet).
 *
 * Best-effort: missing dir, missing files, and permission errors are
 * swallowed — the post-condition is "no readable cache files remain", not
 * "every disk operation succeeded".
 */
export async function clearCache(): Promise<void> {
  const dir = pensmithHttpCacheDir();
  let entries: string[];
  try {
    entries = await readdirGuarded(dir);
  } catch {
    return;
  }
  await Promise.all(
    entries.map((f) =>
      fsp.unlink(path.join(dir, f)).catch(() => {
        /* best-effort */
      }),
    ),
  );
}
