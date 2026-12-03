// bin/lib/doctor/probes/sync-folder-detection.ts
//
// Cloud sync folder detection: WARN when the paper's .paper/ folder is inside
// a OneDrive, iCloud Drive, Dropbox or Google Drive folder (a path match),
// PASS otherwise. Read-only: pure path functions, no writes.

import type { Probe, ProbeResult } from '../probes.js';
import { detectSyncFolder } from '../../ecosystem-presence.js';

export const syncFolderDetectionProbe: Probe = {
  id: 'sync-folder-detection',
  async run(): Promise<ProbeResult> {
    // CR-01: share the detection algorithm with bin/lib/capabilities.ts via
    // ecosystem-presence.ts so both tiers agree on `onedrive_detected`.
    // The paper is the one the current folder belongs to, as for every verb.
    const { detected, dir } = detectSyncFolder();
    if (detected) {
      return {
        id: 'sync-folder-detection',
        severity: 'WARN',
        summary: `The paper folder ${dir} is inside a cloud-sync folder: the sync client can copy, lock or roll back pensmith's files (lock files, STATE.json, drafts) while a step writes them.`,
        fix: 'Move the paper project out of OneDrive, Dropbox, Google Drive and iCloud Drive, or pause syncing while pensmith runs.',
      };
    }
    return {
      id: 'sync-folder-detection',
      severity: 'PASS',
      summary: `The paper folder ${dir} is not inside a known sync folder.`,
    };
  },
};
