# pensmith resume

> Run the next step for the paper in the current folder, as `pensmith next` does. It would first print the
> handoff summary from `.paper/HANDOFF.json`, but nothing writes that file yet.

<capability_check>
required:
  - (none required)

degrade_if_missing:
  - (no degradation needed — `pensmith resume` reads .paper/HANDOFF.json and .paper/STATE.json from disk)
</capability_check>

## Overview

`pensmith resume` follows the H4 lifecycle: it reads HANDOFF.json for the SUMMARY only
(never routes from it — no resume→resume loop), then calls `resolveNextAction()` to
compute the next WORK verb (HANDOFF-blind), dispatches via `dispatchVerb()`, then
clears HANDOFF.json (best-effort `rmSync` — stale pointer must not re-trigger resume).

The resume verb MUST NEVER dispatch to itself (H4). `resolveNextAction()` is
structurally incapable of returning `{ verb:'resume' }`.

## Outputs

- Delegates entirely to the dispatched verb. HANDOFF.json cleared after dispatch.

## Body

1. **Read HANDOFF.json** (summary only, via `safeReadHandoff()` — `existsSync` + `JSON.parse` + `HandoffSchema.safeParse`, never throws). Print to stderr: `pensmith resume: last at phase='X', section='Y'. Next: Z`. If HANDOFF absent or done, skip the summary print. Nothing writes HANDOFF.json yet, so the summary is skipped.

2. **Read the paper mode** via `readGoalFromConfig(paperRoot)` + `stopAfterResearchFor(config)`.

3. **Call `resolveNextAction(paperRoot, { stopAfterResearch })`** (HANDOFF-blind resolver — C3-HIGH-1 totality guaranteed). Returns the concrete next WORK verb.

4. **Mode-specific end-state check**: if `stopAfterResearch` is active and the resolved action is `{ verb:'status', reason:'done' }`, call the mode end-state renderer → writes `TUTORIAL.md`. Then consume HANDOFF.json (best-effort rmSync) and return.

5. **Dispatch** via `dispatchVerb(decision.verb, verbArgs)` forwarding `--dry-run`, `--estimate`, `--yolo`, `--show-prompts` flags (C3-HIGH-2).

6. **Consume HANDOFF.json** (best-effort `rmSync` in finally — stale pointer must not re-trigger a resume loop).

7. Shell fallback (TIER-06): `pensmith resume [--dry-run] [--estimate] [--yolo] [--show-prompts]`.
