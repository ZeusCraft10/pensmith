// bin/lib/sources/doi-content.ts — DOI content negotiation through doi.org.
//
// Endpoint: GET https://doi.org/<doi> with Accept: application/vnd.citationstyles.csl+json
//
// doi.org is the DOI system itself, so it knows every registered DOI whatever
// agency holds it (Crossref, DataCite, mEDRA, JaLC, KISTI and others). It
// answers 404 for a DOI that was never registered, and otherwise redirects to
// the agency's metadata service, which returns CSL-JSON. Pass 1 asks it last,
// for the DOIs neither Crossref nor DataCite holds.
//
// http.ts does not follow redirects, so this module does, and only to the
// agencies' own metadata hosts below, over https. An agency without content
// negotiation redirects to the publisher's landing page instead (Airiti and
// ISTIC send it to plain-http hosts); that proves the DOI is registered but
// gives no metadata to check. The lookup is then "no_metadata": never "found",
// never "not found", and not "unavailable" either, since asking again gives
// the same answer.

import { fetch as httpFetch } from '../http.js';
import { isGone, recordFromCsl, RETRACTION_STATUS_FETCH, unavailable, unavailableDetail, type Lookup, type WorkRecord } from './work-record.js';

/**
 * The DOI is registered, but no metadata can be read for it: asking again
 * changes nothing. `detail` says why, as what follows "the DOI is registered,
 * but".
 */
const noMetadata = (detail: string): Lookup => ({ kind: 'no_metadata', registry: 'doi.org', detail });

const CSL_JSON = 'application/vnd.citationstyles.csl+json';

/** Metadata services doi.org redirects content-negotiation requests to. */
export const AGENCY_METADATA_HOSTS: ReadonlySet<string> = new Set([
  'api.crossref.org',     // Crossref
  'data.crosscite.org',   // DataCite
  'api.datacite.org',     // DataCite
  'japanlinkcenter.org',  // JaLC
  'data.medra.org',       // mEDRA
  'ra.publications.europa.eu', // the EU Publications Office (OP)
]);

const MAX_HOPS = 3;

/** `doi` as a doi.org path: each part encoded, the `/` after the prefix kept. */
function doiPath(doi: string): string {
  return doi.split('/').map(encodeURIComponent).join('/');
}

/** Ask doi.org for `doi`'s metadata: found, not_found (404), no_metadata or unavailable. */
export async function lookupDoi(doi: string): Promise<Lookup> {
  let url = `https://doi.org/${doiPath(doi)}`;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    let res;
    try {
      res = await httpFetch(url, { source: 'doi', headers: { accept: CSL_JSON }, ...RETRACTION_STATUS_FETCH });
    } catch (err) {
      return unavailable('doi.org', unavailableDetail(err));
    }
    if (isGone(res.status)) {
      // doi.org itself: the DOI was never registered. An agency's 404 after
      // doi.org redirected there is only a gap in that agency's metadata.
      return hop === 0
        ? { kind: 'not_found', registry: 'doi.org', authoritative: true }
        : noMetadata('its registration agency has no metadata for it');
    }
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers['location'];
      let target: URL;
      try {
        target = new URL(next ?? '', url);
      } catch {
        return unavailable('doi.org', 'redirect without a usable location');
      }
      if (target.protocol !== 'https:' || !AGENCY_METADATA_HOSTS.has(target.hostname)) {
        return noMetadata('its agency offers no metadata pensmith can read');
      }
      url = target.href;
      continue;
    }
    if (res.status !== 200) return unavailable('doi.org', `HTTP ${res.status}`);
    let record: WorkRecord | null = null;
    try {
      const item = JSON.parse(res.body) as unknown;
      record = item && typeof item === 'object' && !Array.isArray(item)
        ? recordFromCsl('doi.org', item as Record<string, unknown>)
        : null;
    } catch {
      record = null;
    }
    return record ? { kind: 'found', registry: 'doi.org', record } : unavailable('doi.org', 'unreadable response');
  }
  return unavailable('doi.org', 'too many redirects');
}
