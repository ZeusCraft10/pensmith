// bin/lib/network-mode.ts — which network the process is allowed to use.
//
// Three modes, decided from the environment on every call (tests flip them):
//
//   offline   PENSMITH_OFFLINE=1 (set by --offline), and every dry run
//             (PENSMITH_DRY_RUN=1, set by --dry-run). http.ts refuses every
//             request with OfflineEgressError before touching the cache, DNS
//             or a socket. Callers report "skipped (offline)"; verification
//             reports UNRESOLVED, because "not checked" is neither OK nor
//             FABRICATED.
//   cassette  PENSMITH_TEST_CASSETTES=1, set only by the test runner. http.ts
//             answers from the committed cassettes matched by request; a request
//             with no recording fails instead of borrowing another record.
//   live      everything else. Real users always get the real registries.
//
// Offline wins over cassettes so the offline behaviour can be tested under the
// test runner exactly as a user would see it.

import { isDryRun } from './atomic-write.js';

export type NetworkMode = 'live' | 'cassette' | 'offline';

/** Where requests go when the network is on: the committed recordings under the test runner, else the real registries. */
function modeWhenOnline(): Exclude<NetworkMode, 'offline'> {
  return process.env['PENSMITH_TEST_CASSETTES'] === '1' ? 'cassette' : 'live';
}

/**
 * The network mode of the run being described: the person's own setting,
 * without the offline of a dry run. A dry run says what the real run's next
 * step is, and the real run has whatever network the person left it.
 */
export function realRunNetworkMode(): NetworkMode {
  return process.env['PENSMITH_OFFLINE'] === '1' ? 'offline' : modeWhenOnline();
}

/** The mode this process runs in: a dry run is offline, whatever the person set. */
export function networkMode(): NetworkMode {
  return isDryRun() ? 'offline' : realRunNetworkMode();
}

/** True when every outbound request must be refused (--offline / --dry-run). */
export function isOfflineMode(): boolean {
  return networkMode() === 'offline';
}

/** True when requests are answered from committed test cassettes. */
export function isCassetteMode(): boolean {
  return networkMode() === 'cassette';
}

/** The wording every caller uses when it skipped work because it is offline. */
export const OFFLINE_SKIP_NOTE = 'skipped (offline)';

/**
 * Thrown by http.ts for any request made while offline. Callers that can carry
 * on (research, advisory checks) catch it and report OFFLINE_SKIP_NOTE.
 */
export class OfflineEgressError extends Error {
  readonly code = 'PENSMITH_OFFLINE';
  constructor(url: string) {
    super(`network access is disabled (offline / --dry-run): refused request to ${safeOrigin(url)}`);
    this.name = 'OfflineEgressError';
  }
}

/** Origin only, so a refused URL never echoes query strings (which may hold keys). */
function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '(invalid URL)';
  }
}
