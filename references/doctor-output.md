# Doctor Output Strings (locked — D-18)

This file is the SINGLE source of truth for `/pensmith doctor` (DOCT-01..04, DOCT-07
+ DOCT-02 ecosystem probes) user-facing prose. Drift between the locked copy and
the rendered output is a regression — pinned by sha256 hash in
`tests/repo-files.test.ts`.

The Phase-3 wiring-smoke probe (intake-outline-verify-wiring, DOCT-05) lands
in Plan 03-09 Task 9.1 — its locked copy is the `intake-outline-verify-wiring
(DOCT-05)` section below.

## TTY render — header

> pensmith doctor — environment + capability probe

## TTY render — footer (PASS)

> All probes PASS or WARN. No FAIL. Exit 0.

## TTY render — footer (FAIL)

> One or more probes FAILed. Exit 1. See detail above.

## Probe summary copy (locked per-probe)

### node-version (DOCT-01)
> Node.js runtime version probe — pensmith requires >=22.12.0.

### contact-email-presence (DOCT-03)
> PENSMITH_CONTACT_EMAIL environment variable presence — see references/http-warnings.md for the full WARN copy. (Canonical probe id per 02-05 line 45.)

### sync-folder-detection (DOCT-04)
> The .paper/ folder of the paper the current folder belongs to (the one every verb writes to) inside a cloud sync folder (OneDrive / iCloud / Dropbox / Google Drive) — WARN if matched. No environment variable points it elsewhere.

### runtime-config-presence (DOCT-07)
> Runtime config provider API-key resolvability — WARN if no provider has its env-var set, naming the steps that stop without one; inside Claude Code, where no key is needed, a PASS that says a key matters only in a terminal. FAIL, in both, for a runtime.json that cannot be read. Per-provider `{name, apiKeyEnv, present:boolean}` shape only — the resolved value never leaves loadRuntimeConfig (symmetric to T-01-07 / D-12).

### zotero-mcp-presence (DOCT-02 ecosystem)
> Zotero MCP server configured where Claude Code reads MCP servers: ~/.claude.json (or $CLAUDE_CONFIG_DIR/.claude.json; user scope and the project's local scope), the project's .mcp.json, and installed plugins — WARN if not configured or if ZOTERO_API_KEY is unset. Optional: research does not read from Zotero yet in this alpha.

### pandoc-presence (DOCT-02 ecosystem)
> Pandoc binary on PATH — WARN if not found. Without it `pensmith done` exports Markdown only (no .docx, .pdf or LaTeX), and the verifier cannot compare its reading of the citations with the one Pandoc prints.

### humanizer-skill-presence (DOCT-02 ecosystem)
> Humanizer skill installed as a user skill (~/.claude/skills/humanizer/, or under $CLAUDE_CONFIG_DIR), a project skill (.claude/skills/humanizer/) or a plugin skill — WARN if missing. Optional.

### build-artifact-resolves (Phase 2 substitute for deferred DOCT-05)

> Install completeness probe — finds the CLI entry for the running layout (dist/pensmith.mjs in the plugin, dist/bin/pensmith.js in a source build), confirms `--version` exits 0, and confirms the runtime assets the CLI reads (prompt templates, CSL styles, reference copy) are present. FAIL names what is missing.

### intake-outline-verify-wiring (DOCT-05)

> Intake/outline/verify wiring smoke probe — confirms the 6 Phase-3 per-section verbs (new, research, outline, plan, write, verify) are wired in the dispatcher (bin/pensmith.ts subCommands) and that the drafter contract (bin/lib/drafter-input.ts assertDrafterInput export) is present. FAIL lists every missing piece in `detail` so a single `pensmith doctor` invocation tells the operator exactly which wiring regressed. Probe is READ-ONLY per D-19 — no .paper/ side effects.

## JSON shape

`pensmith doctor --json` emits:

```json
{
  "schemaVersion": 1,
  "probes": {
    "node-version":             { "id": "...", "severity": "PASS|WARN|FAIL|SKIP", "summary": "...", "detail": "...", "fix": "..." },
    "contact-email-presence":   { "..." : "..." },
    "sync-folder-detection":    { "..." : "..." },
    "runtime-config-presence":  { "..." : "..." },
    "zotero-mcp-presence":      { "..." : "..." },
    "pandoc-presence":          { "..." : "..." },
    "humanizer-skill-presence": { "..." : "..." },
    "build-artifact-resolves":  { "..." : "..." },
    "intake-outline-verify-wiring": { "..." : "..." }
  },
  "summary": { "pass": 0, "warn": 0, "fail": 0, "skip": 0 }
}
```

Keys under `probes` = `probe.id` (per D-20 — Record keyed by id, NOT an Array).

(Do NOT edit the wording above without also updating the SHA-256 hash pin in
tests/repo-files.test.ts. The hash pin is the canonical drift sentinel.)
