// bin/lib/doctor/probes/runtime-config-presence.ts
//
// DOCT-07: Runtime config provider API-key resolvability probe.
// D-12 / T-01-07 / cross-AI cycle-2 HIGH #2:
//   - Delegates to loadProviderCapabilities() in bin/lib/capabilities.ts (the
//     SINGLE authorised composition site for runtime config + process.env
//     presence checks).
//   - Only boolean `present` and env-var NAME escape this probe.
//   - The resolved API key value NEVER appears in any probe output, log line,
//     error message, or detail string.
// Severity: WARN if no provider has its env-var set (and says which steps then
// stop), PASS if at least one does, FAIL if runtime.json cannot be read (it
// names the file and where the mistake is, from the loader's own refusal).
// Inside Claude Code no key is needed, so a runtime.json that reads is a PASS.
// D-19 read-only: no filesystem writes.
//
// Acceptable env-check pattern (the ONLY one the lint permits):
//   const v = process.env[provider.apiKeyEnv];
//   const present = typeof v === 'string' && v.length > 0;
//   // `v` is out of scope. Only `present` (boolean) is used onward.
// This probe does NOT use that pattern directly — it delegates to
// bin/lib/capabilities.ts, which applies the pattern internally.

import type { Probe, ProbeResult } from '../probes.js';
import { loadProviderCapabilities, type ProviderCapability } from '../../capabilities.js';
import { RuntimeConfigError } from '../../runtime.js';
import { insideClaudeCode } from '../../host.js';

export const runtimeConfigPresenceProbe: Probe = {
  id: 'runtime-config-presence',
  async run(): Promise<ProbeResult> {
    // D-12 / T-01-07 / cross-AI cycle-2 HIGH #2: this probe MUST delegate
    // to bin/lib/capabilities.ts. Re-implementing env presence here would
    // create a second composition site for runtime config + process.env[...].
    // The helper returns CapabilityFacts.providers' shape, a readonly array
    // of { name, api_key_env, present }, and nothing else: the ecosystem
    // facts loadCapabilityFacts() adds are doctor probes of their own. A
    // runtime.json it cannot read is a row of its own, not a crashed probe.
    let capabilities: readonly ProviderCapability[];
    try {
      capabilities = await loadProviderCapabilities();
    } catch (e) {
      if (!(e instanceof RuntimeConfigError)) throw e;
      return {
        id: 'runtime-config-presence',
        severity: 'FAIL',
        summary: 'runtime.json cannot be read',
        detail: e.problem,
        fix: `${e.remedy}.`,
      };
    }
    // Re-key from snake_case (the capability-fact shape) to the doctor's
    // historical detail shape { name, apiKeyEnv, present }: a JSON array of
    // objects, so a reader needs no regex parsing.
    const providers = capabilities.map((p) => ({
      name: p.name,
      apiKeyEnv: p.api_key_env,
      present: p.present,
    }));
    const anyPresent = providers.some((p) => p.present);
    const detail = JSON.stringify(providers); // only {name, apiKeyEnv, present}
    // Inside Claude Code pensmith calls no model, with a key or without one, so
    // a missing key is nothing to set right there.
    if (insideClaudeCode()) {
      return {
        id: 'runtime-config-presence',
        severity: 'PASS',
        summary: 'No model provider key is needed inside Claude Code, where the session does the writing. A key matters only in a terminal, for the steps that ask a model there.',
        detail,
      };
    }
    return anyPresent
      ? {
          id: 'runtime-config-presence',
          severity: 'PASS',
          summary: `At least one provider key resolvable (${providers.filter((p) => p.present).length}/${providers.length}).`,
          detail,
        }
      : {
          id: 'runtime-config-presence',
          severity: 'WARN',
          summary: 'No model provider key is set, so the steps that ask the model (the questions `new` asks, research, outline, plan, write and a `plan --revise` repair) stop with an error until one is.',
          detail,
          fix: `Set ${providers.map((p) => p.apiKeyEnv).join(' or ')}, or name another provider in runtime.json.`,
        };
  },
};
