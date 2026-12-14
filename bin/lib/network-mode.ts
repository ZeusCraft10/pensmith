// bin/lib/network-mode.ts — which network the process is allowed to use.
//
// Three modes, decided from the environment on every call (tests flip them):
//
//   offline   PENSMITH_OFFLINE=1 (set by --offline and --dry-run). http.ts refuses
//             every request with OfflineEgressError before touching the cache,
//             DNS or a socket. Callers report "skipped (offline)"; verification
//             reports UNRESOLVED, because "not checked" is neither OK nor
//             FABRICATED.
//   cassette  PENSMITH_TEST_CASSETTES=1, set only by the test runner. http.ts
//             answers from the committed cassettes matched by request; a request
//             with no recording fails instead of borrowing another record.
//   live      everything else. Real users always get the real registries.
//
// Offline wins over cassettes so the offline behaviour can be tested under the
// test runner exactly as a user would see it.

export type NetworkMode = 'live' | 'cassette' | 'offline';

/** Where requests go when the network is on: the committed recordings under the test runner, else the real registries. */
function modeWhenOnline(): Exclude<NetworkMode, 'offline'> {
  return process.env['PENSMITH_TEST_CASSETTES'] === '1' ? 'cassette' : 'live';
}

export function networkMode(): NetworkMode {
  return process.env['PENSMITH_OFFLINE'] === '1' ? 'offline' : modeWhenOnline();
}

/** True when every outbound request must be refused (--offline / --dry-run). */
export function isOfflineMode(): boolean {
  return networkMode() === 'offline';
}

/** True once a dry run has turned PENSMITH_OFFLINE on itself. */
let offlineSetForDryRun = false;

/**
 * Turn the network off for a dry run, so nothing it reads can make a request,
 * remembering whether the person had turned it off already.
 */
export function offlineForDryRun(): void {
  if (!isOfflineMode()) offlineSetForDryRun = true;
  process.env['PENSMITH_OFFLINE'] = '1';
}

/**
 * The network mode of the run being described: networkMode(), without the
 * offline a dry run turned on itself. A dry run says what the real run's next
 * step is, and the real run has whatever network the person left it.
 */
export function realRunNetworkMode(): NetworkMode {
  return offlineSetForDryRun ? modeWhenOnline() : networkMode();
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
