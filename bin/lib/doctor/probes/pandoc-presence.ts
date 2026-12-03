// bin/lib/doctor/probes/pandoc-presence.ts
//
// Pandoc binary on PATH probe: PASS when pandoc --version exits 0; WARN when
// missing, saying what is lost without it.
// D-19 read-only: spawns read-only binary query only.
// Pitfall 8: NEVER exec() (shell-interpolation risk) — always execFileSync with argv array.

import type { Probe, ProbeResult } from '../probes.js';
import { isPandocPresent } from '../../ecosystem-presence.js';

export const pandocPresenceProbe: Probe = {
  id: 'pandoc-presence',
  async run(): Promise<ProbeResult> {
    // CR-01: share the detection algorithm with bin/lib/capabilities.ts via
    // ecosystem-presence.ts. Both tiers MUST converge on the same boolean
    // so the tier-contract Case D fact equivalence holds across hosts.
    if (isPandocPresent()) {
      return {
        id: 'pandoc-presence',
        severity: 'PASS',
        summary: 'pandoc on PATH',
      };
    }
    return {
      id: 'pandoc-presence',
      severity: 'WARN',
      summary: 'pandoc not found on PATH: `pensmith done` can export Markdown only (no .docx, .pdf or LaTeX), and the verifier cannot compare its reading of the citations with the one Pandoc prints.',
      fix: 'Install pandoc: https://pandoc.org/installing.html',
    };
  },
};
