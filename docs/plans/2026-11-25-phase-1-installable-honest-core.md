# Phase 1 — Installable, honest core (v0.3.0-alpha) — Implementation Plan

> **For agentic workers:** execute task-by-task (subagent-driven: one implementer per task, then a task review, then a bounded fix loop). Each task is test-first: write the failing regression test, watch it fail, fix, watch it pass.

**Goal:** A plugin that installs from the owner's marketplace and a CLI that works through `npm link`. The full pipeline (intake through done) runs on live sources with no fixture data, no false verdicts and no trace leaks, and the docs say exactly what it does. In Phase 1, Tier-1 generation still goes through the Tier-2 generator and an API key, and is labelled alpha. Phase 2 removes the key requirement.

**Spec:** `docs/audit/2026-11-24/REPORT.md` §3 Phase 1, with `docs/audit/2026-11-24/JUDGE.md` for rationale and `docs/audit/2026-11-24/ISSUES.md` for the canonical issues. Each task below lists the issue keys it closes; the ISSUES.md row for a key is that task's detailed requirement. Raw evidence for every member finding is in the audit digest at `/tmp/claude-0/-home-user-pensmith/d215d403-59ed-5fd5-8322-103c08c7e93a/scratchpad/VERIFIED-FINDINGS-DIGEST.md`, if present (search for the finding id, e.g. `s5-verifier#4`).

## Owner decisions (2026-11-25) — binding

1. **Path:** hybrid rebuild. Keep the deterministic core, replace the integration layer. This document is Phase 1 of 7.
2. **Tier 1:** action stream (`pensmith next --json`) consumed by a plugin skill plus subagents, which is Phase 2. **No MCP server in v0.x**: it is removed in this phase (T14). The workflow bodies + `<capability_check>` are replaced in Phase 2 by the engine step graph plus `skills/pensmith/reference/*.md`.
3. **Process:** direct commits from this plan, no GSD. Practices: TDD, task review, verification before completion. `.planning/` is frozen history; do not edit it.
4. **Claim support:** auto-repair up to 2 rounds, then a per-claim acknowledgement bound to the claim's text hash blocks export. Compile stays allowed, and `--yolo` can never waive it. This lands in Phase 3; Phase 1 must not foreclose it.

Defaults (the owner may revise these later):
- GPTZero runs only with a configured key, after one-time consent that defaults to no.
- Plagiarism: a local source-overlap check first, DuckDuckGo best-effort, and a blocked check reports "incomplete", never "clean".
- RETRACTED is a distinct blocking verdict that can be acknowledged.
- Direct quotes only from sources with accessible text (Phase 3).
- Approvals are captured from real user answers (Phase 2).
- Distribution order: own marketplace, then npm, then the Anthropic directory.
- `.planning/` is archived in Phase 7.

## Global Constraints (every task)

- **Non-negotiables (CLAUDE.md):**
  - section-as-phase isolation;
  - the verifier blocks compile AND export;
  - no pensmith trace in exported documents;
  - honest detection framing;
  - approval gates default-on (only a user-typed `--yolo` skips outline approval and export confirmation, and `--yolo` never waives integrity verdicts).
- **Chokepoints stay:**
  - all HTTP through `bin/lib/http.ts`;
  - DOI normalization through `bin/lib/doi.ts`;
  - state writes through `bin/lib/atomic-write.ts`;
  - paths through `bin/lib/paths.ts`.
  - The ESLint chokepoint rules must keep passing. Add rules rather than disabling them.
- **Network mode contract:**
  - Production is live by default.
  - Cassette replay happens only when `PENSMITH_TEST_CASSETTES=1`, which only the test runner sets.
  - A cassette miss returns `null` or not-found. It never substitutes another record.
  - `--offline` / `--dry-run` make `http.ts` refuse all egress with a typed error. Callers then report `skipped (offline)`. Verification under offline yields `UNRESOLVED`, never `OK` and never `FABRICATED`.
- **Exit codes:** 0 ok · 1 unexpected error · 2 blocked or refused (verifier, gate refusal, unknown verb, invalid input) · 3 approval or answers needed (non-TTY pending decision). Every refusal is non-zero.
- **Verdicts:**
  - Blocking: `FABRICATED`, `MIS-CITED`, `NOT_FOUND` (quote), `RETRACTED` (unless acknowledged), `UNRESOLVED` (registry unreachable; retry), `RAW_CITATION` / `UNPARSEABLE`.
  - Advisory: Pass 2 and Pass 4 (until Phase 3).
  - `UNVERIFIABLE` (no OA text for a quote) does not block in Phase 1, but must surface loudly.
  - `UNATTRIBUTED` (a quotation of ten or more words with no citation) does not block in Phase 1 either: it may be the author's own data or an epigraph, which no source can confirm. The section is `unverifiable`, verify, compile and done each warn, and GATE-04 blocks a quotation the humanizer separated from its citation or reworded. Owner to rule whether it should block, with a per-quote acknowledgement (as for claim support and RETRACTED) as the way out.
- **Tests:**
  - Write a failing regression test first, from the ISSUES.md failure scenario.
  - Prefer behavioural tests that drive the real CLI or real functions over structure or hash pins.
  - Never weaken a correct existing test. If an existing test pins the wrong behaviour, fix it and say so in the report.
  - No new skip-when-missing guards.
  - Run tests with isolated global state: `export HOME=$(mktemp -d) XDG_DATA_HOME=$(mktemp -d) XDG_CONFIG_HOME=$(mktemp -d) XDG_CACHE_HOME=$(mktemp -d) LOCALAPPDATA=$(mktemp -d)`. T15 makes the runner do this itself.
  - `tests/atomic-write.test.ts`'s chmod test fails only as root (environmental); T15 fixes it.
- **Before every commit:** `npm run check` (isolated env) must be green. It runs prebuild, lint, typecheck, build, `npm run bundle` and the tests. A change to the CLI or its runtime assets also needs `node scripts/plugin-smoke.mjs` green.
- **Dependencies:** no new runtime dependencies unless the task names them. Allowed new dev dependency: `esbuild` (T14). `@anthropic-ai/sdk` and `undici` are already present.
- **Model IDs:** model IDs appear only as functional configuration values. Never add comments or prose stating which AI model wrote the code.
- **Commits:** small, imperative conventional-commit subjects (`fix(verify): …`). Every commit message ends with exactly the two attribution lines (`Co-Authored-By:` and `Claude-Session:`) that the task brief gives. The first line changed during the phase, so earlier commits carry the line that was current when they were made; they are not rewritten.
  Commit only on the current branch `akhil/intelligent-franklin-vvn8rx`. Never push; the controller pushes after verification.
- **Comments:** write comments that explain *why* in plain words. Do not add decision IDs, plan numbers or reviewer names to new comments. When you touch a comment full of process history, trim it.

## Tasks

Order: T01 → T13 and T15 run sequentially on the branch, with the controller follow-ups A2F (after T09), A3F (after T13) and A4F (after T15), then the hardening tasks H1–H10 from the whole-branch review, with the follow-ups H1F, H2F, H1G, H2G, H4F, H5F, H5G, H1H, H7F, H8F, H1I, H11, H12, H13 and H14. T14 (packaging) runs in a parallel worktree and is merged before T15. In wave HC the verifier and export follow-ups (H4F, H1G, H2G, H5F, then H5G and H1H) run in a second worktree, in parallel with H6–H10, and are merged before the delta review. H1I runs in the second worktree while the delta review reads the merged tree.

### T01 — Live network by default; cassettes are test-only
**Issues:** `cassette-replay-production-default`, `http-ignores-proxy-env`, `cassette-committed-personal-email`
- Change `isOfflineMode()` semantics:
  - `PENSMITH_TEST_CASSETTES=1` → cassette replay;
  - `--offline` / `--dry-run` / `PENSMITH_OFFLINE=1` → egress refused;
  - otherwise → live.
  - Make `scripts/run-tests.mjs` and the test helpers set `PENSMITH_TEST_CASSETTES=1`.
  - Keep `PENSMITH_NETWORK_TESTS=1` as the opt-in for live test lanes.
- Delete every first-record or arbitrary-record fallback in the source adapters (`bin/lib/sources/*`). A cassette miss returns null.
- `add <doi>` must reject a result whose normalized DOI differs from the requested one.
- Remove canned GPTZero scores and DuckDuckGo hits from production paths. Offline, they report "skipped (offline)".
- Make `http.ts` honour `HTTPS_PROXY`/`HTTP_PROXY`/`NO_PROXY` (undici `EnvHttpProxyAgent`) without weakening the SSRF guard.
- Scrub the personal email from the committed cassettes.
- **Exit:**
  - With no env vars set, `isOfflineMode()` is false.
  - In live mode, a research query for a novel topic hits OpenAlex (verify with a live smoke you run manually in the sandbox and quote in the report).
  - An unknown DOI under cassettes returns null.
  - Under `--offline`, research and verify make zero HTTP requests and report skipped/UNRESOLVED.

### T02 — CLI safety: entry guard, real dry-run, verbs, exit codes
**Issues:** `cli-entry-guard-symlink`, `dry-run-overwrites-artifacts`, `unknown-verb-falls-through-to-router`, `gate-refusals-exit-zero`, `export-confirm-fails-open`, `no-llm-placeholders-exported`
- Make the entry-point check realpath-safe, so the CLI works through npm-link, `-g`, npx and `.bin` symlinks. Add a test that runs the built CLI through a symlink.
- `--dry-run`: no egress (T01 offline) and no writes to real artifacts. It prints the planned actions and may write only under `.paper/.dry-run/`. A hash snapshot of `.paper/` must be unchanged afterwards.
- Unknown or misspelled verbs exit 2 with a suggestion. Explicit aliases: `intake`→`new`, `export`→`done`.
- Apply the exit-code convention across verify, compile and done.
- Export confirmation defaults to no. Non-TTY returns exit 3 (pending) and never auto-approves on garbage input.
- `PENSMITH_NO_LLM` output is marked as placeholder (frontmatter flag). verify, compile and done refuse placeholder artifacts with exit 2.

### T03 — Export integrity: zero trace and a real manuscript
**Issues:** `docx-custom-xml-path-leak`, `export-ris-unverified`, `compile-no-headings-or-title`, `export-failures-swallowed`, `offline-citation-render-wrong`, `latex-export-not-standalone`, `citation-style-choice-ignored`
- Run pandoc from `.paper/` with relative `--csl`/`--bibliography` paths.
- Rebuild DOCX docProps from an allowlist. Drop `custom.xml`.
- Add a blocking trace scanner over every export format (docx/pdf/tex/md/bib/ris). It fails on `pensmith`, `$HOME`, absolute paths, `.paper` and generator stamps.
- Generate exported BIB/RIS from the cited, verified keys only. Never export `last_verified` or `note` fields.
- Compile emits the paper title and section headings.
- Export failures report the real error. No silent `.md` fallback presented as success.
- Offline/markdown rendering uses document-level citeproc (citation-js): numeric styles number by first appearance, and references follow the style's order.
- LaTeX export uses `--standalone`.
- The user's chosen citation style is honoured.

### T04 — One citation grammar everywhere
**Issues:** `narrow-citekey-regex-residual-sites`, `pass1-misses-non-bracket-citations`, `verify-empty-bib-shortcut`, `quote-extractor-misses-standard-forms`, `revise-narrow-regex-noop`
- Create one module, `bin/lib/citation-grammar.ts`. It parses Pandoc citation clusters `[see @a, p. 3; -@B:2020]` (key charset per Pandoc), narrative `@key`, and prefix, suffix and locator.
- It detects raw DOIs, doi.org URLs, arXiv IDs, PMIDs and bare author-year prose citations as `RAW_CITATION` (blocking).
- It attributes direct quotes (inline straight, curly and single quotes; block quotes) to the nearest enclosing or following cluster, including locator forms.
- Every consumer switches to it: Pass 1/2/3/4, compile bib regen, the done/GATE-04 diff, smoother masking, verify's empty-bib shortcut, the verdict-row parser and revise.
- Delete the narrow regexes. Add an ESLint rule or test that fails if a new `\[@` regex appears outside the grammar module.
- **Exit:**
  - A property test (fast-check): every key the exporter would render is extracted by the grammar.
  - When pandoc is available, a parity test against `pandoc -t json` Cite nodes on a corpus.
  - Fabricated citations in locator, uppercase, multi-cite, narrative and suppress-author forms all produce blocking verdicts through the real `pensmith verify`.

### T05 — Pass 1 resolver chain and matching
**Issues:** `pass1-crossref-only-resolution`, `transient-errors-reported-fabricated`, `pass1-doi-case-sensitive`, `pass1-matching-false-verdicts`, `pass1-ignores-year-venue-coauthors`, verifier half of `doi-less-sources-unciteable`
- Resolve DOIs through Crossref (polite pool, mailto only when configured). On a definitive 404, try the DataCite API, then doi.org content negotiation (CSL-JSON).
- Resolve arXiv IDs through the arXiv API (https, rate limit 1 request per 3 s), PMIDs through E-utilities esummary, and ISBNs through Open Library.
- Each resolver returns `found | not_found | unavailable`:
  - `FABRICATED` only if every applicable registry gives a definitive not-found;
  - `unavailable` (429/5xx/timeouts) gives `UNRESOLVED` (blocking, retryable).
- DOI comparison is case-insensitive and normalized.
- Title matching: strip HTML/MathML tags and entities; compare with and without the subtitle; numbers and roman numerals must match (so "Part I" vs "Part II" is MIS-CITED).
- Author matching: particle-aware surnames ("van der", "de la"), structured names, corporate or consortium authors.
- Year within ±1, else `MIS-CITED`.
- Record real registry responses as new cassettes with live calls in the sandbox (polite, ≤40 requests, mailto scrubbed). Cases:
  - arXiv `10.48550/arXiv.1706.03762`;
  - a Crossref title containing markup;
  - a particle surname;
  - a corporate author;
  - a book by ISBN;
  - a fabricated DOI.

### T06 — Retraction detection that works
**Issues:** `retraction-check-dead`
- Read retraction from Crossref `updated-by` / `update-to` (retraction, withdrawal, removal; also expression_of_concern as a warning) and the "RETRACTED:" title prefix, using the record Pass 1 already fetched.
- Cross-check OpenAlex `is_retracted` when it is available.
- Delete the `api.labs.crossref.org` adapter and its tests.
- Add a distinct `RETRACTED` verdict. It blocks unless acknowledged with `pensmith ack <section> <citekey> --reason "<text>"`. The acknowledgement is bound to the citekey plus the DOI hash and recorded in the section folder.
- **Exit:** a recorded cassette of Wakefield 1998 (`10.1016/S0140-6736(97)11096-0`) yields `RETRACTED` through the real verify.

### T07 — Pass 3 quote verification that can fail
**Issues:** `pass3-pdf-bytes-corrupted`, `pass3-threshold-accepts-misquotes`, `pass3-matcher-slow-false-notfound`, `revise-remove-launders-quote`
- Fetch PDFs as binary (`bodyBytes`, content-type check, never cached as text).
- Get OA locations from OpenAlex `best_oa_location` first (no email needed). Use Unpaywall only with a configured contact email; otherwise say "set contact email" rather than fail silently.
- Matcher:
  - normalize: NFKC, de-hyphenate line breaks, ligatures, smart quotes, whitespace;
  - exact substring first;
  - ellipsis splits the quote into segments that must appear in order;
  - bracketed insertions are allowed;
  - bounded word-level alignment, where any changed content word gives `NOT_FOUND`;
  - roughly linear time on long PDFs.
- revise `remove` deletes the quotation text itself, then requires re-verification.
- **Exit:**
  - Fabricated and one-word-altered quotes give `NOT_FOUND`.
  - A legitimate elided quote gives `OK`.
  - A 400-page text matches in under 1 s.

### T08 — Verdicts as data; compile manifest; export bound to exact bytes
**Issues:** `export-gate-not-bound-to-exported-bytes`, `verify-toctou-hash`, `compile-gate-verdict-row-parse`, `empty-or-uncited-draft-verified`
- `VERIFICATION.json` (zod) becomes the source of truth. It holds:
  - per-citation and per-quote verdicts;
  - the draft sha256;
  - the cited bib-entry hashes;
  - the verifier version;
  - the network mode.
- `VERIFICATION.md` is rendered from it.
- verify computes the verdicts and the hash from one read.
- compile refuses any section that is not clean. It writes `.paper/COMPILE-MANIFEST.json` (section draft and verification hashes, bib entry hashes, DRAFT.md sha).
- done/export checks the manifest against the current files, re-runs deterministic Pass 1 and Pass 3 on the exact text being exported (HTTP cache makes this cheap), and exits 2 on any mismatch or blocking verdict.
- A draft with zero citations when sources were assigned is not verified.

### T09 — Canonical bibliographic store
**Issues:** `compile-overwrites-canonical-bib`, `add-rewrites-bib-lossy`, store half of `doi-less-sources-unciteable`, `author-names-unstructured`, `citekeys-unstable-across-research`, `add-citekey-suffix-and-dedup`, `add-pdf-hydration-unchecked`
- `LIBRARY.json` v2 holds CSL-JSON items:
  - structured `{family, given}` names (from each API's own fields);
  - identifiers (DOI, arXiv, PMID, ISBN);
  - abstract, OA URL, provenance, retraction status;
  - a citekey assigned once and persisted.
- Add a migration from v1.
- `CITATIONS.bib`/`.ris` become derived views. Compile writes its export bibliography separately and never overwrites the canonical store.
- research and add merge by normalized identifier, and citekeys stay stable across re-runs.
- add hydrates a PDF from a DOI or arXiv ID found in its text first. Otherwise it accepts a title search hit only above the similarity threshold with author overlap.
- Carry-overs from T03:
  - Write the derived `CITATIONS.bib` through `formatBibtex` in `bin/lib/citations.ts`. The research-time writer (`bin/lib/bibtex-write.ts`) still uses citation-js's ASCII-only BibTeX output, which drops Chinese, Cyrillic and Arabic text and turns Greek into math mode. The export path already uses `formatBibtex`.
  - Wire `sourcePreference` from `templates/presets/disciplines.json` into research's merge-by-identifier ordering, or delete it from the presets and the disciplines schema. It is still unread.

### A2F — A2 review follow-ups (controller follow-up to T04–T09)
**Issues:** the minor review findings from T04–T09 that no later task owns. Re-check each against the current code first; T07 rewrote the quote matcher after T04's review.
- Usage errors exit 2. A missing required argument (`pensmith ack 1`, `pensmith add`) exits 1 today, while an unknown verb exits 2. Map every citty usage error to `EXIT_REFUSED` in one place in `bin/pensmith.ts`, with the usage text on stderr. Test two verbs through the real CLI.
- Ack advice that cannot work. A stored `note = {RETRACTED}` on an entry with no identifier gives RETRACTED with advice to run `pensmith ack`, which refuses an entry with no identifier. Say what will work instead: add the DOI, PMID or arXiv ID, or remove the citation.
- A record from another verifier is stale. VERIFICATION.json records `verifier_version` but nothing reads it, so a section verified by an older, more lenient verifier still compiles and exports. `verificationStaleness` treats a different `verifier_version` as stale, so compile re-verifies the section.
- Make the retraction note visible. When OpenAlex could not be asked, the OK reason says so only in VERIFICATION.md. verify's summary should also say how many citations had their retraction status checked from the record alone.
- Sentence ends in source text. Pass 3's sentence detection misses a full stop followed by a numeric reference marker (`[12]`, `12,13`) and a paragraph break between a heading and the next paragraph. So within the 150-character bound, an ellipsis can join two sentences. Probes that must give NOT_FOUND: 'the treatment ... was ineffective' against 'We found the treatment effective.[12] The placebo was ineffective.', against the same text with `effective.12,13 The placebo`, and against 'effective\n\nResults\n\nThe placebo was ineffective'. If the quadratic rescan in the short-quote matcher is still there, bound it.
- Missing tests (T06, T09 reviews):
  - the PMID acknowledgement binding;
  - a stored note together with an acknowledgement;
  - a PubMed expression of concern;
  - the word-for-word title check on both `add <pdf>` paths, through the CLI;
  - the v1→v2 migration's `researched_at` stamp.
  Fix any defect they find, in scope.
- Cleanup:
  - rename `READ_ONLY_VERBS` in `bin/pensmith.ts` to `NO_COST_VERBS`: it lists the verbs the cost-cap pre-flight skips, and `ack` writes a file;
  - fix the comments and docs that still describe the old verdict set, the Retraction Watch Labs adapter or the MCP server (`bin/cli/verify.ts`, `verifyDoi` in `bin/lib/doi.ts`, a grep for `retraction-watch`, `Labs` and `MCP`).
  Leave the dormant hash-pinned prompts in `templates/prompts/` alone; Phase 3 rewrites them.

### T10 — LLM transport on the official SDK
**Issues:** `anthropic-response-parse-thinking`, `pricing-table-and-model-ids`, `llm-stop-reason-max-tokens`, `llm-timeout-no-streaming`, `budget-scope-cap-lifetime`, `no-session-cost-cap`, `yolo-preflight-whole-paper-estimate`, `openai-reasoning-params`
- Rebuild `bin/lib/anthropic.ts` as a `Generator` interface. The Anthropic implementation uses `@anthropic-ai/sdk` with `fetch` routed through the `http.ts` chokepoint:
  - streaming plus `finalMessage()`;
  - read text blocks by type (thinking blocks come first on current models);
  - `stop_reason` handling: `max_tokens` gives a typed truncation error (never saved as a section) and `refusal` gives a typed error;
  - SDK retries for 429/529;
  - no `temperature`/`top_p`/`top_k`, no prefill;
  - structured outputs via `output_config.format` when a schema is given.
- Default model: `claude-opus-5-5`, with per-role `effort` and per-role model overrides in runtime config. Send `fallbacks: "default"` with beta `server-side-fallback-2026-07-01`.
- Price table keyed by provider name, with current models: opus-5-5 $4/$20, sonnet-5-5 $2/$10, haiku-5-5 $0.10/$0.50, fable-5-2 $8/$40, plus older valid IDs. An unknown model warns and uses the highest rate; it never throws.
- Budget: remove the lifetime $0.50 per-scope cap. Enforce a per-paper aggregate `cost_cap_usd` (config/env, default $5) at run time, with a clear refusal. The estimator counts only remaining work.
- OpenAI-compatible path: `max_completion_tokens`, check `finish_reason`, configurable `base_url`.
- Tests use a mocked transport, including thinking-first responses, max_tokens, refusal and 529.
- Carry-over from T07: `http.ts` reads a whole response body into memory with no size cap. `extractPdfText`'s 50 MB cap applies only after the read, and `add <url>` has the same problem. Routing the SDK's `fetch` through `http.ts` needs streamed bodies anyway: add a per-request maximum body size there, past which the request fails with a typed error.

### T11 — Intake, outline and plan contracts
**Issues:** `intake-discards-assignment`, `intake-clobbers-config-toml`, `outline-format-mismatch`, `planner-output-schema-mismatch`, `planned-status-overloaded`, `section-registry-diverges`, `state-config-at-project-root`
- Intake persists the assignment verbatim (`.paper/PROJECT.md` `## Assignment`) and structured answers (`.paper/INTAKE.json`). It auto-detects `assignment.*` in the cwd.
  - Clarifying questions are asked on a TTY.
  - Non-TTY: exit 3 with a pending-questions JSON, answered via `--answers <file|json>`.
  - Never rewrite an existing `config.toml` lossily.
- Outline and plan come from structured outputs (zod → JSON Schema), validated in code: slugs, an acyclic `depends_on`, the counterargument rule, and assigned sources that exist in LIBRARY.json.
  - Code renders `OUTLINE.md` and writes `OUTLINE.json`, which is the single section list. STATE and the folders derive from it.
  - Code writes the PLAN.md frontmatter (section/slug/title/status); the model supplies the body and the sources.
  - The status enum is disambiguated (`stub` vs `planned`).
- `STATE.json` and `config.toml` move into `.paper/`, with a migration from the root locations.
- Prompts in `templates/prompts/` are updated to match the schemas. Trim their process-history cruft.
- Carry-over from T03: when intake records the clarifier's "Which citation style?" answer, write it as `citation_style` under `[project]` in `.paper/config.toml` (normalized with `normalizeStyleName`). `done` reads that key first (`bin/lib/citation-style.ts`). Today the choice is honoured only through `pensmith new --citation-style`, a hand edit of config.toml, or a `Citation style:` line in INTAKE.md.
- Carry-over from T08: compile adds the outline titles as headings, and done re-checks them, but verify never sees them. So a title that reads like an author-year citation gives RAW_CITATION only at done. Check titles with `citation-grammar` when the outline is validated, and refuse one that holds a citation.
- Carry-over from T09: `pensmith add <pdf>` keeps the PDF's full text in `.paper/sources/<key>.txt`, but the `.paper/.gitignore` that intake writes ignores only `*.local`. Add `sources/` to it, and to an existing project's `.paper/.gitignore` when it is migrated.

### T12 — Minimal source feed and drafter contract
**Issues:** `feed-gap-llm-gets-no-sources`, `write-wave-overwrites-verified`, `source-evaluator-unfenced-fail-open`, `revise-swap-prompt-blind`, drafter side of `empty-or-uncited-draft-verified`
- Add `bin/lib/source-context.ts`. It builds the section's assigned sources only (citekey, title, authors, year, venue, abstract), fenced as untrusted data with breakout stripping.
- Planner, drafter and revise-swap receive it.
- write rejects drafts that cite keys outside `assigned_sources` (one repair attempt, then fail). An empty source pool gives a clear WARN and skip, never an invented key.
- The drafter-input contract validates the real payload.
- Wave `write` drafts only sections with status planned or writing, unless `--force`.
- source-evaluator input is fenced, and it fails closed on parse errors.
- **Exit:** a 2-section paper with disjoint sources shows zero cross-section citekey bleed. Use a fake Generator in tests.
- Carry-over from T04/T09: read a draft's keys only through `bin/lib/citation-grammar.ts` (`citedKeys`); an AST test fails on any citation regex outside it. Build the source context from LIBRARY.json v2 (`loadLibrary` in `bin/lib/library.ts`), not from CITATIONS.bib, which is a derived view.

### T13 — Router and approval gates
**Issues:** `router-failed-unverifiable-loop`, `router-stale-compile-and-final`, `approval-gates-unusable-non-tty`, `gptzero-consent-flow`, `plagiarism-check-false-assurance`
- Table-driven router (keep the pure, never-throw design):
  - `failed` → `plan <N> --revise` (with the blocking keys in the reason);
  - `unverifiable` → compile-eligible with a warning;
  - compile freshness is derived from the manifest (recompile after any section changes);
  - compile invalidates FINAL.
  - Every decision carries a human-readable reason.
- Two-phase gates:
  - Non-TTY → exit 3 with pending-decision JSON `{gate, ref, summary, options}`.
  - Answered via `pensmith gate answer <ref> <option>`.
  - Error text never suggests `--yolo`. Export confirmation defaults to no.
- GPTZero: consent once, default no, only with a configured key.
- Plagiarism: a DuckDuckGo challenge or blocked response gives "incomplete", never "clean". Phrases are sent quoted.
- Carry-over from T03: on the humanizer path (a wired TaskRunner, which only tests wire in Phase 1), `runHumanizer` writes `.paper/FINAL.md`, the router's done marker, before the export gate and `exportDraft` run. A cancelled, refused or failed export then still leaves the marker. Write the humanized text under a staging name and make it FINAL.md only after a successful export.
- Carry-over from T08: the FINAL.md re-check (`recheckExportText`, `pass3: false`) blocks a changed quotation only when its source text can be read. If the humanizer changes a cited quotation whose source is PDF_UNAVAILABLE or TEXT_UNAVAILABLE at that check, the changed quotation is exported unblocked. Humanize runs on protected text (owner decision), so make export refuse (exit 2) when any citation or quotation in the humanized text differs from the compiled DRAFT.md, whether or not its source can be read. Compare the spans `citation-grammar` and `extractQuotes` find.
- Carry-over from T08: in cassette mode, plagiarism reads a cassette miss as "no matches". The "incomplete, never clean" rule covers every lookup that did not get an answer, including a cassette miss and `OfflineEgressError`.
- Carry-over from T06: when a section fails only on RETRACTED, the router's reason names `pensmith ack <n> <key> --reason "..."` as well as revising. The ack action itself is Phase 2's.
- Carry-over (T06/T14): `pensmith gate` makes the 18th verb. Add it to `UX02_VERBS` (`bin/lib/verbs.ts`) with a `workflows/gate.md`, and update the verb-count pins (cli-verbs, nl-triggers, tier-contract). Every backticked `pensmith <verb>` in SKILL.md must be one of them.

### A3F — A3 review follow-ups (controller follow-up to A2F and T10–T13)
**Issues:** the parked finding and the minor review findings from A2F and T10–T13, plus the real bugs their simplify passes flagged and left for a fix round. The A2F–T13 reports in `/tmp/claude-0/-home-user-pensmith/d215d403-59ed-5fd5-8322-103c08c7e93a/scratchpad/phase1/reports/` hold the evidence. Re-check each item against the current code first.
- **A kept thesis must never replace the kept assignment.** This is important; T11 parked it. The repro at HEAD, with `PENSMITH_NO_LLM=1` and no terminal:
  - Run 1: `new --thesis 'SM raises anxiety.' --answers '{"assignment":"PSYC 210 …","topic":"…"}'` exits 3. PROJECT.md holds the assignment and the thesis.
  - Run 2: `new --answers '{the other five}'` exits 3 again. PROJECT.md's Assignment section now holds only `Thesis: SM raises anxiety.`, and `topic` is asked again.
  - The same loss happens with `--from brief.txt --thesis T` followed by an answering run without `--from`.
  - It also happens on sketch's three-run path: `new --thesis X`, then `new --answers '{"assignment":A}'`, then `new --answers '{all six}'`.

  Required behaviour:
  - A run that brings no assignment text starts from the kept one.
  - A thesis, given now or kept, is added to it at most once.
  - An assignment kept earlier is never dropped.
  - Adding a thesis on a later run (`new --answers '{"assignment":A}'`, then `new --thesis T --answers '{rest}'`) gives A plus `Thesis: T`, and the answers already given survive it.
  - An explicit `--thesis ''` clears a kept thesis.

  Write a CLI regression test for each path.
- **Model failures.** The OpenAI-compatible generator (`bin/lib/generators/openai.ts`) reports a missed deadline as `ProviderError('connection')`. Give it the `timeout` kind that the Anthropic path gives; T10's simplify flagged this.
  - Check the bodyless-response rule in `bin/lib/http.ts` too. `chokepointFetch` refuses a HEAD or a 304 that declares a large Content-Length, and `fetch()` skips the declared-length check for 204 and 304. Use one shared rule, with tests.
- **OpenAI output caps.**
  - Add the common OpenAI chat models to `MODEL_OUTPUT_LIMITS.openai` (`bin/lib/llm-config.ts`): 32768 for the gpt-4.1 family, 4096 for gpt-4-turbo and gpt-3.5-turbo.
  - When a provider answers 400 because the output limit is too large, the error names `roles.<role>.maxTokens` in runtime.json.
- **Empty model turn.** `pensmith new` must never send an empty user message, which the Messages API rejects with a 400. Check whether any path still can (a whitespace-only assignment, for example), and refuse it or skip the clarifier.
- **Years in prompts.**
  - A hand-edited non-integer year (`issued [[2019.5]]`) makes `pensmith write N` exit 1 with a ZodError before any model call.
  - String date-parts (`[["2019","3"]]`, as Zotero exports write them) show no year.
  - Accept any integer year, including pre-1500 and negative ones, and a leading numeric string. Drop a non-integer, and never throw. Test with 1265, -350, "2019" and 2019.5.
- **Placeholder plans.** `write` drafts from a placeholder PLAN.md (written under `PENSMITH_NO_LLM`) when a real model is configured. Refuse it with exit 2 and the advice `pensmith plan N --force`, as verify, compile and done refuse placeholders.
- **`add <pdf>` identity** (A2F concern, T09 minor).
  - On the DOI path, a hit whose title appears anywhere in the first 30 lines is accepted when no line starts with `Abstract` (for example `Summary` or `a b s t r a c t`).
  - `REFERENCES_HEADING` (`bin/lib/source-hydrate.ts`) misses `References and Notes`, `Notes`, `Endnotes`, `Literatur` and `Références`.
  - The T09 reviewer's P3 and P4 probes still store the wrong work.
  - A PDF whose identity cannot be confirmed is refused with exit 2. It is never stored as another work.
- **Gates (T12/T13 minors).**
  - `ExportAuditSchema.honestySkip` (`bin/cli/done.ts`) is required. An audit kept by an earlier build therefore fails the strict parse, done says the confirmation "was for another draft, bibliography or format", and it audits again. Make the field optional, with a missing value meaning unknown, or give a schema mismatch its own message.
  - `outline --yolo` closes an answered but unapplied kept proposal, and a `--force` replacement is then lost silently. Apply an answered kept proposal before the `--yolo` skip, and drop only an unanswered one.
  - The refusal for a stale outline answer always advises `--force`. Advise it only when the proposal was made with `--force`.
  - `plan --revise` requires an API key even when it only applies a kept, answered proposal, which needs no model call.
  - research's non-TTY refusal says the evaluator "kept none" when it gave no usable answer. Word it from the actual cause.
- **Estimator.** `--estimate` prices a failed section as verify, but the router sends it to `plan --revise` or `write --force`. Price the step the router will run.
- **Docs and comments** (A2F minors).
  - `workflows/*.md` still describe pensmith's removed MCP server (`MCP state.read`, `MCP library.read`, `MCP state.update`, "keep the MCP stdio frame clean", "if no MCP tools: …"), and `verifyDoi` running at add time. Drop or reword those lines. Phase 2 replaces these bodies, but until then they must not describe code that is gone.
  - Trim the stale verb-count comments ("locked UX-02 16 verbs", "No 17th verb", "15 of the 16 verbs") in `bin/cli/done.ts`, `compile.ts`, `stubs.ts`, `plan.ts`, `sketch.ts` and `bin/lib/sources/zotero-mcp.ts`. There are 18 verbs.
  - README's Pass 3 row says a heading ends a sentence, but only a heading set off by a blank line does. Say exactly that, or name the single-newline heading as a known gap.
  - Drop the decision IDs from the comments A2F rewrote (`bin/lib/state.ts`, `bin/lib/outline.ts`, `bin/lib/write-orchestrator.ts`), and rewrap the long goal comment in `bin/cli/intake.ts`.

### A4F — A4 review follow-ups (controller follow-up to A3F and T15)
**Issues:** the finding A3F parked, the A3F and T15 review minors, and the concerns those tasks left for a fix round. The evidence is in the A3F and T15 reports in `/tmp/claude-0/-home-user-pensmith/d215d403-59ed-5fd5-8322-103c08c7e93a/scratchpad/phase1/reports/` and in `scratchpad/phase1/a4-digest.md`. Re-check each item against the current code first.
- **`add <pdf>` must never store a work the PDF is not.** This is important; A3F parked it, as a regression from 37cc76b. `anotherWorkAbove()` in `bin/lib/source-hydrate.ts` refuses only when it finds positive evidence of another work. That evidence is a NOTICE line, or a title-like line whose next lines `bylineNames()` reads as names outside the hit's authors. Many ordinary bylines do not parse, so a cited work's title and DOI printed below the PDF's own title and byline are accepted as the PDF's identity. Bylines that do not parse:
  - `J. Roe`;
  - `John Roe, University of Somewhere`, or an affiliation in parentheses;
  - `John Roe∗ Google Brain jroe@google.com`;
  - `by John Roe`;
  - `John Roe, Ph.D.`;
  - non-Latin names;
  - several names separated only by spaces;
  - an editorial byline with affiliations.

  A sentence heading also gets through, for example "A comment on the paper by van der Walt and colleagues in this issue".

  Make the check fail closed. A title-like line above the hit's title counts as a competing title unless it is recognisably furniture (NOT_A_TITLE, a NOTICE, or a line whose words are all in NOT_A_NAME) or prose (it starts lower-case, continues a sentence, or ends in a full stop). Tests that expect refusal cover each probe in the A3F report. The Attention, svjour3, AASTeX, running-head, special-issue and RETRACTED-stamp tests must keep passing.

  The same task fixes the A3F review minors:
  - an affiliation letter after a family name of three letters or fewer (`Wei Liua,∗`): match exact family names before letter-stripped ones;
  - a label such as `Research Article` or `Open Access` above a byline that comes before the title;
  - two Crossref hits with the same title and a tied name score (Hanna/Hann, Dutta/Dutt): refuse instead of taking the first;
  - NOTICE missing `Author Correction`, `Publisher Correction`, `Editor's Note`, `Review of` and `Withdrawal Notice`.

  Whenever the identity is in doubt, refuse with exit 2 and name `pensmith add <doi>`.
- **Quotations from arXiv works.** A work kept under its arXiv record (the preferred source for computer-science) prints only its arXiv identifiers. Pass 3 (`bin/lib/verify/source-text.ts`) finds text only through a DOI, so every quotation of such a work is PDF_UNAVAILABLE. Find an arXiv-identified work's text at its arXiv PDF (`https://arxiv.org/pdf/<id>`, through `http.ts`, with its SSRF checks and the body cap). A quotation of it can then be OK or NOT_FOUND. Add cassette tests for both, and one through the real verify CLI with discipline `computer-science`.
- **`plan N --revise --yolo` drops an answered kept change.** `bin/lib/revise.ts` (around line 715) skips an answered kept revise change under `--yolo`. This is the same class as the outline case A3F fixed. Apply an answered kept change before the `--yolo` skip.
- **The estimator's wave write counts stub sections**, which the wave write never drafts. Price only the sections it will draft.
- **`--thesis ''`** removes a PROJECT.md that held only the thesis, but leaves INTAKE.raw.local, the raw text that PII redaction kept, in place. Remove it as well, or rewrite it to match.
- **Stale comments (T15 minor).** `bin/cli/write.ts` and `verify.ts` still say "an explicit --slug wins", and `bin/cli/plan.ts` says "even when --slug names it differently". Since ee3bb56 a `--slug` must match the outline's. Fix the comments. Also re-check that `add --remap --section N --slug X` names the outline's slug when they conflict.

### T14 — Packaging: installable plugin + bundled CLI (parallel worktree)
**Issues:** `plugin-manifest-uninstallable`, Phase-1 part of `tier1-no-executable-path`, `root-mcp-json-project-scope`, `sessionstart-context-not-delivered`, `hooks-write-into-every-project`, `hooks-no-entrypoint-wrong-state`, `stop-hook-useless`, `handoff-size-bound-rejects`, `mcp-verbs-write-stdout`, `mcp-surface-noop-and-unwired`, `mcp-resources-wrong-root`, `mcp-tools-expose-yolo-and-paperroot`, `skill-descriptions-overtrigger`, `ci-gates-pin-invalid-plugin-format`, `build-ships-compiled-tests`, `package-deps-engines-hygiene`, `ecosystem-presence-wrong-paths`, `docs-inaccurate`
- `plugin/` is the only installed payload. Root `.claude-plugin/marketplace.json` uses `"source": "./plugin"`; remove the root `plugin.json`. `plugin/` contains:
  - `.claude-plugin/plugin.json`: name, version `0.3.0-alpha.1`, description, author, homepage, repository, license, keywords;
  - `skills/pensmith/SKILL.md`: a "Use when…" description scoped to academic-paper work, `allowed-tools: Bash(pensmith:*)`. The body drives the CLI's `--json` outputs and the exit-3 pending-decision protocol with AskUserQuestion, and states plainly that Phase-1 generation needs an API key;
  - `hooks/hooks.json`: spec format, one SessionStart hook (exec form `node` + args). It emits `hookSpecificOutput.additionalContext` only when `.paper/` exists in the session cwd;
  - `bin/pensmith` (POSIX sh shim, plus `bin/pensmith.cmd`), executable, calling `dist/pensmith.mjs`;
  - `dist/`: committed esbuild bundles (`pensmith.mjs`, `hook.mjs`) with dependencies inlined;
  - runtime assets: templates, CSL, presets, references.
  - No `package.json` or lockfile, so Claude Code never runs npm install.
- Delete the MCP server (`mcp/`, `.mcp.json`, the MCP SDK dependency, the MCP tests, the MCP-spawning parts of `tests/tier-contract.test.ts`; Phase 2 replaces tier parity with action-trace equivalence).
- Delete the PreCompact, PostToolUse and Stop hooks, `checkpoint.ts` if it becomes unused, `scripts/validate-plugin-manifest.cjs`, and the tests that pin the old formats.
- Build:
  - `npm run bundle` (esbuild);
  - `tsconfig.build.json` excludes tests;
  - CI fails if `plugin/dist` is stale.
- CI:
  - install the Claude Code CLI;
  - `claude plugin validate plugin --strict` and `claude plugin validate .`;
  - an isolated-install smoke: `CLAUDE_CONFIG_DIR`/`HOME` temp → `claude plugin marketplace add <checkout>` → `claude plugin install pensmith@pensmith` → `claude plugin details` shows 1 skill and 1 hook;
  - run `plugin/bin/pensmith --version` through a symlink;
  - Node 22 and 24 on 3 OSes.
- Dependency hygiene:
  - remove unused deps (`doi-regex`, `p-retry`, and anything else unused);
  - move type-only deps to dev;
  - `engines.node >= 22`.
- Rewrite README and PRIVACY honestly: alpha status, Phase-1 API-key need, a network host table, install steps that work.
- Update `CLAUDE.md` with the owner decisions above.

### T14b — Keep the built bundle out of source history; publish via a release branch (controller follow-up to T14)
**Why:** committing the ~9 MB `plugin/dist` bundle and failing CI whenever it is stale would add megabytes to git history on every source change, and every marketplace install clones that history. The controller removed `plugin/dist` from the unpushed T14 commits; this task finishes the model.
- `.gitignore` `/plugin/dist/`. `npm run bundle` builds it locally and in CI; nothing in source history contains it.
- Minify the bundles (esbuild `minify: true`, `keepNames: true`) and keep the legal comments; report the before/after sizes. Everything that passes today must still pass against the minified bundle.
- Replace `bundle:check` (the stale-committed-bundle gate) with build-then-test: `check` runs `npm run bundle` before the tests. Tests that need the bundle fail loudly if it is missing ("run `npm run bundle`"). They never skip.
- `.claude-plugin/marketplace.json`: the plugin source becomes `{"source": "github", "repo": "ZeusCraft10/pensmith", "ref": "release"}`, so users always install the last published release. `claude plugin validate . --strict` must still pass.
- `scripts/plugin-smoke.mjs`:
  - validate `plugin/` (after the bundle is built) and the root marketplace;
  - for the isolated install, generate a throwaway local marketplace in a temp dir whose entry uses `"source": "./plugin"`, pointing at a copy of the built `plugin/` payload, so the install exercises exactly what a release ships;
  - all other checks stay as they are (1 skill, 1 hook, 0 MCP, `--version` installed, through a symlink and through npm link).
- New `.github/workflows/release.yml`:
  - triggers on tags `v*`, with `permissions: contents: write`;
  - fails unless tag == `plugin/.claude-plugin/plugin.json` version == `package.json` version;
  - runs `npm ci && npm run check`, then `node scripts/plugin-smoke.mjs` (Claude Code CLI pinned as in ci.yml);
  - then publishes the built `plugin/` payload as the root of the `release` branch: check out or create `release` in a separate worktree, replace its contents with `plugin/` (including `dist/`), and commit `release <tag>` on top of the previous release commit (history kept; no force-push). Push `release`. Optionally create a GitHub Release for the tag.
- `ci.yml`: drop the committed-bundle step; build the bundle before the tests and the smoke.
- Docs:
  - README install: in Claude Code, `/plugin marketplace add ZeusCraft10/pensmith` then `/plugin install pensmith@pensmith` (the latest release). Until the first tag exists, install from a checkout: `npm ci && npm run bundle && claude --plugin-dir plugin`.
  - CONTRIBUTING: the release steps (bump the version in package.json and plugin.json, tag, push the tag).
- **Exit:**
  - `git ls-files plugin/dist` is empty;
  - `npm run check` is green;
  - `node scripts/plugin-smoke.mjs` passes;
  - `claude plugin validate . --strict` passes;
  - running release.yml's publish step locally into a scratch clone produces a `release`-shaped tree that `claude plugin validate --strict` accepts.

### T15 — Journey e2e and honest test gates
**Issues:** Phase-1 part of `no-e2e-or-real-tier-parity-test`, `known-bad-corpus-tests-vacuous`, `vacuous-red-by-skip-tests` (touched areas), `test-env-isolation-leaks`, `section-isolation-tests-vacuous`
- Journey test: a scripted fake Generator plus HTTP cassettes keyed by request. It drives bare `pensmith` from an empty dir containing `assignment.txt` to an exported docx. It asserts:
  - each router transition;
  - the assignment is preserved;
  - sections register from a prompt-compliant outline;
  - each section cites only its own assigned keys;
  - a post-compile hand edit, or a bib swap, makes export exit 2;
  - `--dry-run` leaves the `.paper/` hash unchanged.
- The known-bad citation and quote corpora run through the real verify pipeline (no test-only twin) and give 10/10 blocking verdicts.
- `scripts/run-tests.mjs` isolates HOME/XDG/LOCALAPPDATA/tmp itself and sets `PENSMITH_TEST_CASSETTES=1`.
- Fix the root-only chmod test so it skips when uid is 0.
- Carry-over (controller, after the T14 merge): in-process tests write `.paper/SESSION.log` and `.paper/COSTS.jsonl` into the repository root, because `paperDir()` defaults to `process.cwd()`. Examples are the state race tests (`paper-rt`, `paper-race`) and the GPTZero cost record (`honesty-gptzero`). Make every such test pass an explicit temp paper root, or chdir into one. Make the runner fail any test that creates `<repo>/.paper`. Check that production writes the session log and the cost ledger under the paper root it was given, not under the cwd.
- Carry-over from T05: exit criterion 3's 10/10 fabricated DOIs must go through the real verify CLI. T05 recorded one fabricated DOI (Crossref, DataCite and doi.org all answer not-found). Record nine more for the known-bad corpus (about 27 live requests, no contact email sent), and run that corpus through `pensmith verify`, not `runPass1Unit`.
- Carry-over from T06: record OpenAlex answers for the corpora, so their OK reasons no longer end with "OpenAlex could not be asked (PENSMITH_CASSETTE_MISS)".
- Carry-over from T05: the research-side cassettes (the Crossref `works-attention` search entry, Semantic Scholar, OpenAlex) claim Crossref holds arXiv DOIs. Correct them, or re-record them.
- Carry-over from T07: tests leave about 30 `pensmith-bib-fixture-*` temp folders behind (`tests/lib/bib-fixture.ts`). Remove each in the test's teardown; the runner's tmp isolation should catch any others.
- Carry-over from the T10–T13 simplify passes (test hygiene they could not do):
  - Share one Messages-API SSE helper (`tests/lib/messages-stream.ts`) across `write-truncated` and the other hand-built SSE fixtures.
  - Share one `outlineTable()` helper across the estimator and section-status-stub tests.
- Carry-over from T12: one full-suite gate lost a TAP line from a passing file (the "PRODUCER (2)" line; the file passed 3/3 when run alone). Make the runner's pass and fail counts and its exit status independent of interleaved TAP output, so that a lost line can never hide a failing test.

## Phase 1 hardening (whole-branch review, 2026-11-27)

The controller ran an independent whole-branch review at 2d5817f. Sixteen finders covered eight areas, each under two lenses: correctness, and security/privacy/truthfulness. Every finding was then reproduced by one to three verifiers, and a completeness critic ran a second round. 76 findings were confirmed: 9 critical, 33 important and 34 minor.

The canonical list is `/tmp/claude-0/-home-user-pensmith/d215d403-59ed-5fd5-8322-103c08c7e93a/scratchpad/phase1/review-findings.md`. For each finding `R<n>` it gives the failure scenario, the repro, a suggested fix and the verifiers' notes. The repros use the frozen worktree at 2d5817f.

The controller's own live probes add C1–C4 (`scratchpad/phase1/controller-findings.md`). A4F's review adds V1: `LABEL_WORDS` lacks common venue and publisher acronyms such as SAGE, FEBS, AIAA, MIT Press, CMAJ, TMLR, TPAMI and CHI, so real PDFs are refused.

Rules for every H task:
- Re-check each finding against HEAD first, because A4F changed source-hydrate, source-text, revise and the estimator after the review. If a finding does not reproduce at HEAD, record the evidence and move on.
- Each fix starts with a regression test that reproduces the finding's failure scenario.
- Where a finding's suggested fix conflicts with a non-negotiable or an owner decision, the non-negotiable wins; record it as a Ruling.
- Integrity holes fail closed. If pensmith cannot tell, it blocks or refuses with advice. It never passes.

### H1 — Citation grammar parity with Pandoc
**Findings:** R1, R2, R3, R8, R30.
- R1: `codeRanges()` must match Pandoc markdown. An inline code span ends at a blank line, an escaped backtick opens nothing, and an unclosed fence is text. A stray backtick or a TeX ``quote'' must not hide later citations or quotations.
- R2: `findQuotes` must find a quotation however it is wrapped:
  - in emphasis: `*"…"*`, `**"…"**`;
  - after a colon or other punctuation;
  - in guillemets `«…»` or low-high quotes `„…“` and `‚…‘`;
  - as a block quote inside a list item.
- R3: raw citations and quotations inside a cluster's prefix or suffix (`[see "…" p. 4; @k]`) are checked like any other text.
- R8: a typed reference list (a "References" section of entries written as text) and numeric markers (`[1]`, `[2-4]`) in a draft are RAW_CITATION and block.
- R30: an `@` inside an indented code block or a URL is not a citation.
- Extend `tests/citation-grammar-pandoc-parity.test.ts`, and its generator, with every case above. Where Pandoc is present (the export lane), assert that the grammar and `pandoc -t json` find the same citations.

### H2 — Quote matcher and the Pass 3 source
**Findings:** R4, R9, R13, R57.
- R4: the word-spacing allowance must never accept a changed word. "atypical" against "a typical", or "maybe" against "may be", is NOT_FOUND.
- R13: a bracketed insertion at the start or end of a quotation (`"[Not] all …"`) is checked like one in the middle, so a meaning-reversing insertion fails.
- R9: Pass 3 uses a fetched open-access PDF only when it is the cited work. Check the work's title, its authors, or both against the PDF's opening. Another work's PDF, a supplement or a neighbouring letter gives PDF_UNAVAILABLE with a reason, never OK and never NOT_FOUND.
- R57: the FINAL.md re-check fails when the humanized text drops a citation occurrence, including a trailing occurrence of a key that is cited earlier.

### H3 — Identifiers and the resolver chain
**Findings:** R10, R12, R14, R16, R17, R43, R47, R49, C1.
- R10: real old-style arXiv IDs (legacy archives, subclasses, version suffixes) normalise and resolve.
- R14: a DOI ending in a balanced `)`, such as legacy ASCE DOIs, keeps it.
- R47: a DOI with dot segments must not verify OK through doi.org's URL normalisation to a different DOI.
- R12: a DOI whose registration agency offers no content negotiation is not a retryable UNRESOLVED, so the router does not send verify again forever. Say what the user can do.
- R16: a chapter's book ISBN is not an identity key for the chapter, so different chapters of one volume do not merge.
- R17: Pass 1 does not compare an @incollection or @inbook chapter against its book's ISBN record. Resolve the chapter by its own identifier, or give UNRESOLVED with advice.
- R43: `pensmith ack` binds the acknowledgement to the work that verify found RETRACTED (its identifier as resolved), not to whatever the bibliography entry says now.
- R49 and C1: `pensmith add <doi>` uses verify's resolver chain (Crossref, DataCite, doi.org). It adds Zenodo and other DataCite DOIs, accepts Crossref records with editors but no authors, and tells an unreachable registry apart from "no record".

### H4 — Work matching and registry adapters
**Findings:** R5, R11, R18, R21, R36, R38, R46.
- R5 and R18 together. An arXiv record keeps the journal version's DOI as a related identifier, used for the retraction check (OpenAlex). It is never printed as the preprint's own `doi`, so a source pensmith adds itself is not MIS-CITED. A retracted work cited by its arXiv ID is checked through its journal DOI.
- R11: `<sub>`/`<sup>` markup and TeX `$_2$` compare equal to plain text (CO<sub>2</sub> = CO2 = CO$_2$).
- R21: for PubMed articles not in English, the original title is stored and matched, not the bracketed English translation.
- R36: a DataCite concept DOI, whose year is that of its latest release, is not a false MIS-CITED. Fix the tests that hide this by using the record's own year.
- R38: a corporate or collaboration first author matches when the registry lists only the people.
- R46: a Crossref chapter's booktitle is the volume's title, not the series name.

### H5 — Compile and export integrity
**Findings:** R7, R25, R29, R42 with R56, R44, R45, R53, R58, R59, R60, R61, R72.
- R7: a YAML metadata block in a section draft (`references:`, `nocite:`, `bibliography:` and the like) can never add to or override CITATIONS.bib in an export. Refuse such a block in a draft, or strip it, and test it through real Pandoc in the export lane.
- R25: the trace scan never excuses a match because it appears in the model-written text. "pensmith" and the fence marker in the manuscript block the export.
- R29: Pandoc runs with `--sandbox` (or the equivalent), and raw TeX or HTML in a draft cannot embed local files or fetch URLs outside http.ts.
- R42 and R56: a re-export writes into a staging folder and swaps it in only on success. A locked file never leaves the export half-deleted, and files the user added to `.paper/export` are not deleted silently.
- R44: an unparseable CITATIONS.bib gives a clear refusal (exit 2) and marks the earlier "verified" record stale. It never crashes.
- R45: verify fails a draft that cites none of its assigned sources, even when it cites some other key. Fix the comments too.
- R53: a draft that opens with a subheading keeps its section title.
- R58: the humanizer does not run in production in Phase 1. Help text, the README table, the intake disclaimer and the honesty report must say so plainly, and `--raw` must not blame a missing humanizer.
- R59: citation density uses the paper's discipline, with keys that match the intake discipline names.
- R60: when Pass 2 judged no claim (all UNCLEAR), the export confirmation says that. It never says "No advisory issues were found".
- R61: `done --format pdf` with no TeX engine is refused before the audit, any egress and the confirmation.
- R72: citation-js's network input plugins are not bundled or reachable. A CSL item with `entities` never fetches Wikidata.

### H6 — Drafting, revise and the router
**Findings:** R6, R24, R26, R27, R28, R39, R51, R52 with R65, R54, R55, R63, R76.
- R6: a revise swap changes only the occurrence the gate showed, or the gate shows every occurrence it will change.
- R24: the router never sends a failed section with no blocking verdict to `write N --force`, and never loops. Bare `pensmith` must not replace a user's draft. Give attention with the reason.
- R26: the drafter's no-URL rule is enforced. A web link used as a source is sent back, then refused.
- R27: re-outlining keeps every existing section's folder. A section matched by slug keeps its id and folder, and an inserted section gets a letter-suffixed id (`03b-…`) as the owner decided. Written and verified sections are never orphaned.
- R28: `new --pii-redact` never prints the raw redacted values to stdout, which in Tier 1 goes to the model. Print the kinds and counts.
- R39: `pensmith new` on an existing paper refuses (exit 2) unless the user explicitly asks to start over. It never silently replaces the assignment, the answers or the style.
- R51: `plan N --research` either runs research or is refused. It never says it applied research it did not run, and never writes a RESEARCH.md the router reads as done.
- R52 and R65: usage errors in plan, write, scheduler and section-slug (`plan 0`, `plan abc`, a bad wave override, `new --answers <dir>`, an invalid `--slug`) exit 2 with a message and no stack trace. One bad PLAN.md does not abort the other sections of a wave.
- R54 and R55: the `write --max-parallel` help and `--show-prompts` describe what the code does, or the option is removed.
- R63: the SessionStart hook routes as the CLI does, `stopAfterResearch` for goal=learning included.
- R76: an image-only assignment.pdf gives one clear message.
- From H5: `templates/prompts/revise-swap.md`, `outline-author.md` and `section-planner.md` still name the tool. The export's trace scan now refuses a draft that says "pensmith", so no prompt a model reads may name it, and a test pins that for every prompt template.

### H7 — CLI dispatch, the paper root and local safety
**Findings:** R31, R32, R33, R37, R40, R41, R64, R71, C2, C3, C4.
- R41: verbs find the paper root by searching upward for a `.paper/` that holds pensmith's STATE.json, as git does. The search stops at the filesystem root and never crosses into HOME's parent. A verb run from a subfolder works on that paper and never starts a nested one; one that starts a new paper says where.
- R40: running any verb from inside `.paper/` never migrates the paper's own STATE.json and config.toml into `.paper/.paper/`.
- R33: no pensmith write follows a symlink out of `.paper/`. This covers SESSION.log, COSTS.jsonl, the lock files and every atomic write and append. A symlinked target refuses and is logged nowhere else.
- R37: the PyMuPDF fallback runs Python isolated (`-I`) from a neutral cwd, so a `fitz.py` in the paper folder never runs.
- R31: a cost-cap refusal or a model failure reached through bare `pensmith`, `next`, `resume` or `gate answer` exits 2 (refused) or 1 (error) with the same message the verb gives, not "dispatch failed".
- R32: global flags are honoured in every form citty accepts (`--dry-run=true`, `--dryRun`, before or after the verb), and an explicit verb refuses an unknown flag (exit 2). `--dry-run` and `--offline` can never be silently ignored.
- R64 and C2: doctor's probes and fix texts describe what the code does. Delete the http-crossref-ping stub, and do not let PENSMITH_PAPER_ROOT silence the sync-folder probe with a false PASS.
- C3: no user-facing message carries a decision or plan ID, for example "(D-16)". Grep `bin/` for the pattern and fix every one.
- C4: under PENSMITH_NO_LLM, research says no model ran; it does not say a response "is not valid JSON".
- R71: the no-key error does not promise key-free operation inside Claude Code, which Phase 1 does not have.

### H8 — Network, privacy and cost
**Findings:** R15, R34, R35, R66, R67, R68, R69.
- R15: PENSMITH_CONTACT_EMAIL goes only to the registries whose polite pools ask for it (Crossref, OpenAlex, Unpaywall, NCBI), never to DuckDuckGo, GPTZero, publisher or PDF hosts, or `add <url>` pages. PRIVACY.md lists exactly where it goes, and a test pins it host by host.
- R35: the SSRF check and the connection use the same DNS answer. Pin the checked address in the connect lookup, so a rebinding host cannot reach loopback, link-local or private addresses.
- R69: on a proxy-only network, the SSRF pre-flight does not block every untrusted fetch. Literal and well-known local hosts are still refused. Pass 3 never reports a private address it did not see.
- R34: the cost cap reserves each in-flight call's expected cost, so a parallel wave cannot all pass against the same total and spend past the cap.
- R66: http.ts never re-sends a non-idempotent model POST. The SDK's own retry is the only one, and every attempt the provider bills is in the cost ledger.
- R67: a stream that fails partway is charged its real usage so far, and its error says what happened.
- R68: a config.toml that cannot be parsed refuses with the parse error. It never silently falls back to the $5 default cap.

### H9 — Library, add and research
**Findings:** R19, R20, R22, R23, R48, R50, V1.
- R20 (security): a citekey is validated before it is used in any path. `sources/<key>.txt` can never leave `.paper/sources/`. Also check every other place that builds a path from a key or slug.
- R19 and R48: `add <url>` follows redirects through http.ts, with SSRF checks at each hop. It takes a DOI only when the page's own metadata names it (`citation_doi`, `dc.identifier` or JSON-LD), never the first DOI-shaped string, and refuses when it is unsure.
- R22: when every registry is unreachable, research says so, exits non-zero and is not recorded as done. Adapters report a transport error as an error, not as "found none".
- R23: importing a .bib whose `@string` macro is already defined with another value refuses or renames it. It never silently changes existing entries.
- R50: `research --queries` is read, or it is removed from the help.
- V1: add the common venue and publisher acronyms to `LABEL_WORDS`, each pinned by a header case in tests/source-hydrate.test.ts.
- From H3: `add arXiv:<id>` reports a 429, 5xx or timeout as "arXiv could not be reached", never "arXiv has no record". The cleanest fix runs add's arXiv lookups through verify's resolver chain, as H3 did for DOIs (`hydrateDoi` generalised to any identifier `resolveId` reads). Start with a failing test: an arXiv 503 on `add arXiv:<id>`.
- From H3: `add <pdf>` also reads an old-style arXiv ID (`hep-th/9711200`) printed on the PDF.
- From H3 (minor): citekeys for a non-Latin or corporate first author are readable (not `anon2016`, `team2026` or `centre2017`).

### H10 — Packaging and test honesty
**Findings:** R70, R73, R74, R75. R62 (`open`'s unread pointer and `resume`'s HANDOFF.json) is deferred to Phase 6 with the rest of the breadth restore; the README must not advertise them as working.
- R70: the release bundle carries every third-party licence notice. Generate THIRD-PARTY-NOTICES from the bundle's inputs, ship it in plugin/, and test that every inlined package is listed.
- R73: the SessionStart hook works on the Claude Code versions the README says it supports. Do not rely on a hooks.json field older versions strip, and test the hook command as Claude Code would run it.
- R74: Pass 2 and Pass 4 use the shared fence stripper (untrusted-fence.ts), and the injection test checks the production function, not a copy of it.
- R75: the weekly cassette-refresh workflow either really re-records, through the recorder, with contact emails scrubbed, or it is removed.

### H1F — Citation grammar follow-ups, and a Pandoc cross-check
**Findings:** H1's three parked findings and its two minors. Their full text, with repros, is in `/tmp/claude-0/-home-user-pensmith/d215d403-59ed-5fd5-8322-103c08c7e93a/scratchpad/phase1/ha-results.json` (results[0].parked and .minors).
- Critical: a single-quoted quotation that starts with a bracket, an ellipsis, a digit, emphasis or a link (`‘[e]very …’`, `'...every …'`, `‘40 per cent …’`, `'*every* …'`) is never checked. Open a `'` or `‘` before these as Pandoc does, and keep it only when a closer is found. Decades (`'90s`) and the clipped words stay apostrophes.
- The apostrophe rule after emphasis, an abbreviation or math fails open inside a single quotation that Pandoc opened (`As 'the *survey' put it*'…' [@k]`). Read the `'` as an apostrophe only when Pandoc cannot be inside an open single quotation there; otherwise let it open.
- `$…$` spans that cross list items, definition items, line blocks or table cells hide typed citations and quotations. End math spans at those boundaries. Inside math, keep flagging prefixed identifiers, author-year with a capitalised surname, and the arguments of `\operatorname`, `\mathtt`, `\mathsf` and the commands texmath cannot convert.
- The two minors: author-date entries without list markers under a "Sources" heading, and a volume and pages typed as a parenthetical citation.
- **Pandoc cross-check (the class fix).** Every gap so far is a place where the grammar reads markdown differently from Pandoc. So wherever Pandoc is available, take Pandoc's own reading as a second source of truth:
  - `done` always has Pandoc for docx, pdf and tex. It parses the exact exported text with `pandoc -f markdown -t json`, using the exporter's reader options, and collects every `Cite` key and every `Quoted` span.
  - `verify` does the same when Pandoc is on PATH. Without Pandoc it says once that the cross-check did not run.
  - A `Cite` key the grammar did not find is checked by Pass 1.
  - A `Quoted` span of the length Pass 3 checks that no grammar quotation covers blocks the section or export. Use UNPARSEABLE, or a new verdict that says the grammar and Pandoc disagree, and quote the span and its line. It never passes unchecked.
  - Test it with every parked form above, through the real verify CLI in the export lane, and through done with a docx export.
  - Document in the README that the full check needs Pandoc.

### H2F — Pass 3 source identity follow-ups
**Findings:** H2's parked finding and its two minors, in `scratchpad/phase1/ha-results.json` (results[1]).
- A heading line that ends in "to" ("Online Appendix to", "Supplement to", "Appendix to", "Supplementary Material to"), set above a reprinted title, must refute the PDF as the work, as before. "Supplement to Food Policy" and "Supplement to Volume 106" stay journal banners. Test with pass3-pdf-identity cases and a source-hydrate refusal.
- Commentary layouts outside NOTICE (`Discussion of`, `Invited commentary on`, `Authors' reply to`, `Re:`) are never confirmed as the work they discuss.
- A work's own PDF with a `Running head:` line, or a citation line naming its own authors above the title, stays confirmed.

### H1G — Citation grammar follow-ups, round two
**Findings:** H1F's parked finding and its two minors, in `scratchpad/phase1/hb-results.json` (results[1].parked and .minors).
- Important (a regression from H1F): math in a tight definition list now ends at any line that `mayEndMath` accepts (`+`, `-`, `*`, `1.`, `|`, rules, fences), but inside a definition Pandoc reads those lines as continuation text and carries math across them. The early end turns the closing `$` into an opener, which then hides a citation and a quotation that Pandoc prints. Without Pandoc, a known-bad quotation verifies. Pandoc splits a definition list into definitions, and a list into items, before it parses inlines. So math ends only at the line that opens the next sibling:
  - in a definition list, whether it starts at the term or at a `:`/`~` line, at a definition line (`:`/`~` at indent 0–3);
  - in a list, at a marker at the item's own indentation or less, never at a deeper `+`/`-` line;
  - the line-block rule stays.
  Check each rule against Pandoc 3.1.3. Add the repros (keys and quotation), the `|x| \le 10.0001/n` display-math case (no RAW_CITATION), and the loose-definition and indented-marker variants, which already failed open, to the prose test and the parity corpus. Add a verify-without-Pandoc end-to-end test of the Glossary draft that expects NOT_FOUND.
- Minor (performance): the cross-check's place search is cubic in the length of an unprinted run such as a fenced code block (36.9 s for one real `verify`). The nearest unprinted match dominates any later one, so `optionsAt` needs at most two options. Share the failure memo across start positions in `placesOf` and in each `inContext` direction. Add a regression test: a 4000-word repetitive fenced block and five quotations, with compareReadings well under 1 s.
- Minor: a lone opener (`However`, `Finally`, `Specifically`) that starts a hard-wrapped line after a sentence ending in a capitalised word, a number, a citation or a bracket now gives a blocking RAW_CITATION for a following `vol. N, p. M`. A stop after `]`, `)` or a digit ends a sentence, as does a stop after a capitalised word unless the line ends in a byline shape (`Surname, G.`, `et al.`), and an opener after `:` starts one. Add the repros as `raws(md) == []`.
- Minor: named HTML entities that Pandoc decodes are decoded on the grammar's side too, so the cross-check does not report a quotation the grammar found as UNPARSEABLE.

### H2G — Pass 3 source identity follow-ups, round two
**Findings:** H2F's parked finding and its three minors, in `scratchpad/phase1/hb-results.json` (results[2].parked and .minors), and two items its simplify pass skipped (results[2].simplify.skipped).
- Important: a labelled citation line (`Citation: Doe J, Roe K (2014) <title>. …`) under a short Title Case or capitals commentary title ('Rhythmic Attention Revisited', 'TIME CELLS RECONSIDERED') is still confirmed as the work, so the commentary's sentence verifies OK as the cited work's. In referenceAt's labelled branch, do not use mayBeTitle with its surelyNames veto. The reference is not the work's own when the line above is title-like, is not a label, heading, affiliation, name field or sidebar field, and does not surely hold names in the othersByline sense (two or more names, initials, or a trailing full stop); or when aboutAWork() holds for it. Test aboutAWork on the NFC form. Guards: PDF_UNAVAILABLE "could not confirm" for both titles, over a one-line and a two-line citation.
- Minor: a short Title Case or capitals title over a one-name byline is still confirmed, and README line 77 and workflows/verify.md line 103 claim it is covered. Stacked lone names are rare in a work's own opening, so do not take a 3–4-word line without initials as surely a name when the line under it is itself a lone name. Add the 'Rhythmic Attention Revisited' / 'John Smith' guard, and make the docs say exactly what is covered.
- Minor (a regression): supplementToHeads refutes the work's own PDF under a broken footnote ('Supplementary material to' / 'this article may be found online.') or a 'Supplement to' / journal-citation banner. Accept the middle line only on positive evidence that it continues a heading: it names the work's authors, or is 'the article' / 'the paper', or is a citation that names the authors. Guards expect confirmed and NOT_FOUND.
- Minor (a regression): NAME_FIELD misses 'Correspondence to:' and 'Reprint requests to:', and ABOUT_A_WORK's bare-colon arm catches 'DOI:' and 'Specialty section:', so the work's own citation line becomes uncertain. Fix both and add own-PDF guards.
- From H2F's simplify pass: a byline written 'By John Smith and Ann Other', or with an email on the line, above the title is read as a byline by both bylineUnderTitle and othersByline (one shared bylineOf), so the commentary is uncertain. The one-line footnote 'Supplementary material for this article can be found online.' at the top of a work's own PDF is a footnote, not a supplement heading. Each change needs a failing test first.

### H4F — Corporate authors: the title-words hole
**Finding:** H4's parked finding, in `scratchpad/phase1/hb-results.json` (results[3].parked).
- Important: `printsName` lets a made-up group built from capitalised title words pass as the author of a people-only record. Live: {Image Recognition Consortium} on 10.1109/CVPR.2016.90 and {Go Collaboration} on 10.1038/nature16961 go from MIS-CITED to OK. So do {Sun Collaboration}, {European Consortium} and {Bayesian Network Consortium} ('Network' is not in the title).
- Ruling (fail closed, per the non-negotiables): keep the strong-evidence paths (two or more capitals, an acronym of three or more title words). The printsName path then needs both of these:
  1. Only collective words (COLLECTIVE_WORDS, and 'group' after 'study', 'research' or 'collaborative') are dropped from the end of the name. Every other word of the name, including ORG_WORDS such as 'network', 'society', 'university' and 'project', must be in the printed run.
  2. A corroborator that a made-up attribution cannot supply. Either the run holds at least two capitalised content words that are not the first word of the title or of a sentence, in a title that is not in Title Case (in a Title Case title, capitals are no evidence); or the record lists a consortium-sized group of people (50 or more). The Daya Bay PRL title is in Title Case, so it passes on the second leg (271 people); ResNet (4) and AlphaGo (20) do not.
- The cassettes for these tests keep the full author list, so the count is the registry's. If the 50 KB budget needs it, trim each author entry to its name fields, never the list, and say so in the test.
- Live-recorded RED tests (no contact email): the two live repros are MIS-CITED, while Daya Bay (10.1103/PhysRevLett.108.171803) and GBD 2013 (10.1016/S0140-6736(15)60692-4) stay OK. Add the matchWork probes above as a table.
- The MIS-CITED reason for a people-only record says that the record lists people, not the group, and that the entry can cite the people it lists. The README says exactly which group names count. A single-word name such as {Planck Collaboration} on a people-only record stays MIS-CITED, and the README says so.

### H5F — Export follow-up: TeX commands in math
**Finding:** H5's minor, in `scratchpad/phase1/hb-results.json` (results[4].minors).
- The pdf and latex math gate still depends on texmath accepting a formula, and texmath reads some argument positions character by character where TeX reads one control sequence. Add a second, independent gate: tokenize each pdf/latex formula as TeX does (a control word is a backslash plus a maximal run of letters; a control symbol is a backslash plus one non-letter) and refuse any control word that is not on an explicit allowlist of math commands, `\text`-family commands and environment names. Build the allowlist from the commands texmath converts, and keep the texmath MathML check. Regression test in tests/export-sandbox.test.ts: a formula where texmath reads a control word's letters as separate arguments is refused for pdf and latex, and the export-lane corpus of real math still exports.

### H5G — Math that the grammar and Pandoc read differently
**Findings:** H5F's parked finding, and the UNCONVERTED_COMMAND concern, in `scratchpad/phase1/hca-results.json` (results[3].parked, .impl_concerns and .simplify.behaviour.fix.not_addressed).
- Important: Pandoc's "cannot convert" answer is matched to the draft's math span by exact TeX string. A formula that wraps inside a block quote keeps the `> ` markers in the draft slice, and the delimiter strip cuts a trailing `\$`, so the lookup misses. A bare DOI in that math then gets no RAW_CITATION, verify passes, and the docx prints the DOI. Repros through the real CLI: `> A bound $\right\n> 10.9999/right$ holds.`, `> $$\n> \left 10.9999/left\n> $$` and `$\right 10.9999/gg \$$`. Fix:
  - normalise the body before the lookup: drop block-quote markers after each line break, and strip exactly one delimiter pair (`$$…$$` when the span opens with `$$`, else `$…$`); or match the grammar's math spans to Pandoc's Math nodes by order and position;
  - add a fail-closed backstop in check-text and Pass 1: any formula in Pandoc's unread set that holds a DOI-like or volume/page token gives RAW_CITATION from Pandoc's own TeX when no grammar row names that token, so a future mismatch blocks instead of passing.
  Test each repro through the real verify and through `done --format docx`.
- From H5F's concerns: `citation-grammar.ts` UNCONVERTED_COMMAND is a denylist, so `A model $\jobname 10.1234/abcd$ here.` gives no RAW_CITATION without Pandoc, yet Pandoc prints that math as typed. Read math as typed text wherever it holds a command that is not on the generated MATH_COMMANDS list (the list H5F built from Pandoc's math reader). That fails closed. Pin the `\\ref` inside `aligned` case either way, with a comment saying which way it goes and why.

### H1H — Grammar containers and typed-entry residuals
**Findings:** H1G's minor and concerns, and H4F's minor, in `scratchpad/phase1/hca-results.json` (results[1] and results[0]).
- Block quotes are containers. Inside one, math ends where Pandoc splits the quote's list items, definitions and paragraphs (`> - a $x\n> - b y$`, and a `>` line with nothing after it: `> A bound $x \big\n>\n> 10.9999/b8$ holds.`), just as at top level.
- After a blank line, an indented code block inside a list item is code, so a `$` in it opens no math (`- a\n\n      code $x\n  y$, and [@k] for n$ more`).
  Both of these fail open without Pandoc. They failed open with Pandoc too: Pandoc reads no Math node there, so its math answer has nothing to say, and at b420f52 `pensmith verify` passed `> A bound $x \big\n>\n> 10.9999/b8$ holds.` and `done --format docx` printed the DOI. H5G fix r1 added a Pass 1 backstop that reads the text Pandoc prints as prose for a bare DOI, so with Pandoc a DOI there now blocks. A volume and its pages (`12(3), 45-67`) or a numeric marker (`[1]`) in the same shapes still passes verify with Pandoc (probed after H5G fix r1); the backstop does not read those, because they need context or may be escaped (`3\(2), 1-10`, `\[1]`), and Pandoc's printed text keeps neither. Check each rule against Pandoc 3.1.3 and add the cases to the parity corpus. Test each shape through `pensmith verify` without Pandoc and through `verify` and `done --format docx` with real Pandoc, with a DOI, a volume and its pages, and a numeric marker in the hidden text.
- Typed-entry shapes that still give no RAW_CITATION on a wrapped line: a year in square brackets (`Ghost, G. [2020].`), a bracket of title words (`[Internet]`, `[Review]`), an editor marker before the date (`(ed.) 2020.`), initials joined with a no-break or narrow space, and `(in press).`. Widen DATE_END and the bracket rule to `[…]`, read `(ed.)`/`(eds.)` like a name before a date, and allow U+00A0/U+202F between initials. Failing-first cases go next to the `Ghost, G.\nMonthly` guards.
- Pass 3 compares a named entity in a quotation as typed (`caf&eacute;` reads as `caf eacute`), which gives a false NOT_FOUND. Decode entities in the quotation as Pandoc does, using the same decoder as the cross-check.
- From H4F: the participial prepositions (regarding, concerning, including, excluding, following, considering, notwithstanding, pending, barring, save) count neither way in the Title Case vote. Add matchWork probe rows for each ({Image Recognition Consortium} on 'Questions regarding Image Recognition' with 2 people is MIS-CITED). Make the README sentence about which small words do not vote list exactly the words the code uses.

### H7F — Local safety and CLI follow-ups
**Findings:** concerns and minors from H6 and H7, in `scratchpad/phase1/hcb-results.json` (results[0] and results[2]: minors, impl_concerns, simplify.skipped and simplify.behaviour.fix.not_addressed).
- Security: reads that follow a symlink inside `.paper/` are not refused (H7 covered writes only). A `DRAFT.md`, `PLAN.md`, source text or library file linked to a file outside `.paper/` would be read and sent to the model. Every read of a paper file whose real path leaves `.paper/` refuses (exit 2) and names the file, through one shared helper next to the write guard.
- Security: the exporter and the verifier's Pandoc cross-check run `pandoc` (and pdflatex) by name, so an empty or relative PATH entry can run a planted binary from the working folder. Run the absolute path the doctor's probe finds (findProgram), for Pandoc and the PDF engine both, and refuse when PATH offers only a relative one.
- `new --force` with a folder at an intake file's name exits 1 with an EISDIR stack trace. Refuse it with exit 2 and a message.
- An OUTLINE.json with a duplicate slug, or any other structure problem, is refused when it is read, not re-saved.
- `verify --research=foo` (the `=` form) and every other unknown-flag form on an explicit verb exit 2, as R32 asks. Add the `=` forms to the flag tests.
- A pending intake (started, answers outstanding, no STATE.json yet) is found from a subfolder.
- From H6 (minor, R26): `webLinks` misses bare two-label addresses on country domains that are also code endings (`gazeta.pl/raport`, `notion.so/x`, `docs.rs/serde`, `bun.sh/install`) and an upper-case TLD (`Example.COM/about`). Fold the TLD's case. Take a two-label code ending as a file name only when the first label looks like one (`main.py/utils.py`), or drop the real country domains pl, so, sh, rs, md, cc and ml from CODE_ENDINGS. Add those cases as tests.

### H8F — Network, cost and packaging follow-ups
**Findings:** H8's and H10's minors and concerns, in `scratchpad/phase1/hcb-results.json` (results[3] and results[4]).
- The SSRF pre-flight runs before the request deadline starts, so a slow or hanging resolver pushes an untrusted request past `timeoutMs`. Start the deadline before the pre-flight, send nothing once it has passed, and word HttpDeadlineError for a lookup that ran out of time. Test with a resolver that hangs.
- With a cost cap of 0, a free call (a local model priced at 0) is refused once COSTS.jsonl holds any spending, and the message calls it a paid call. A call that adds no cost runs under any cap. Use the cap-0 message only for a call that would add cost, and make the README sentence match. Test: cap 0, earlier spending, a zero-price call.
- THIRD-PARTY-NOTICES: a package with no licence file also gets the README copyright lines that are outside its licence section, and `third-party-licenses`/`third-party-notices` style files are read as licence files, in bundle.mjs and in the test's copy of the pattern. Add a unit fixture for each.

### H1I — Typed citations Pandoc prints: one backstop for every kind
**Findings:** H5G's and H1H's parked findings, and their concerns, in `scratchpad/phase1/hda-results.json` (results[0] and results[1]: parked, minors, impl_concerns).
Each grammar fix in H1–H1H matched one more Pandoc shape, and two of the last ones reopened a hole the round before had closed. Fix those two, then close the class with Pandoc's own reading.
- Important (H1H regression): a list-marker line that continues a note or a definition without a blank line (a lazy line) closes the note or definition, so a later paragraph of it, indented 4, is read as an indented code block. Citations and typed citations in it are hidden, and `done --format docx` prints them even with Pandoc installed (`[^1]: - b\n10.  a\n\n    More [@k2] text.\n\nText[^1]`, and the definition variant `Term\n:   - b\n10.  a\n\n    More …`). A lazy line never closes the enclosing note or definition; it can end only the list items above it.
- Important (H5G regression): a `%` comment that runs to the end of a formula, after a command whose unbraced argument is still due (`\frac a`, `\frac1`, `\binom a`, `\overset a`, `\text 5`, a stray `&`), lets a typed DOI through without Pandoc (`A bound $\frac a % \\ 10.9999/frac$ holds.`: verify exits 0 and `done --format md` exports it). Fail closed: when a comment runs to the formula's end and hides non-blank text, read the formula as typed, without asking which command is waiting for an argument. Fix the README sentence and the doc comment to match.
- The class (with Pandoc installed): today only a bare DOI has a backstop that reads the prose Pandoc prints (H5G). A volume and its pages (`12(3), 45-67`), a numeric marker (`[1]`, `[2-4]`) or a typed reference entry that the grammar and Pandoc read differently still reaches a docx. Read every raw-citation kind findRawCitations reports from Pandoc's own prose as well (outside code, math Pandoc converts, and the quotations the quotation rule exempts, judged from Pandoc's BlockQuote and Quoted nodes). Any such token that no grammar row names gives RAW_CITATION in verify (check-text and Pass 1) and in done's re-check, so a future grammar mismatch blocks instead of passing. Reuse the H5G backstop and pandoc-reading.ts; do not build a second reader.
- Tests: each repro above through the real verify, without Pandoc where it applies, and with Pandoc through verify plus `done --format docx`. Add the shapes to the parity corpus. For the class, at least one shape per kind (volume and pages, numeric marker, typed entry) in a container the grammar misreads (a lazy note paragraph, an indented code block inside a block quote) must block with Pandoc.
- Without Pandoc the grammar stays the only reader, and some contrived shapes still fail open there (README "Known limits"). Keep that README list exact. Whether `done` should require Pandoc for every format, so the export re-check always reads Pandoc's AST, is an owner question; record it in the report, do not change it.

### H11 — Minors carried from waves HD-A and HD-B
**Findings:** H7F's and H8F's minors, in `scratchpad/phase1/hdb-results.json` (results[0] and results[1]: `minors`), each with its probe and suggested fix. None touches the citation grammar.
- A linked `.paper/config.toml` met inside the research source evaluator becomes a WARN and the candidate gate opens. The evaluator's catch rethrows only a cost-cap refusal (`bin/lib/research-orchestrator.ts`, near line 212), and since H7F the cost-cap read throws `PaperLinkError` unwrapped. Rethrow `PaperLinkError` there too. Test through the real CLI: open the scope gate, link `config.toml` out of `.paper/`, answer the gate, and get exit 2 with a message that names `config.toml` and no candidate gate.
- The drafter's no-URL rule passes a capitalised domain with a capitalised path (`Example.Com/Report`, `Nature.Com/Articles/s41586`, `Arxiv.Org/Abs/2101.00001`, `Example.COM/About`, `GitHub.Com/Owner/Repo`): the capitalised-names exception in `webLikeDomain` (`bin/lib/drafter-input.ts`) runs before the other checks. Narrow it to the shapes it was written for (`Socket.IO/Redis`, `Microsoft.NET/Mono`, `Phys.Rev/Lett` stay prose): two labels, one path segment, and an ending that is not a generic web ending, compared without case. Test each listed link as a web link and each framework name as prose.
- An invalid or unreadable cost cap refuses every model call, a free one too, and that is the ruling. The README (the cost paragraph and the environment table) and the `CostCapConfigError` doc comment say "every paid call". Make them say what the code does, and add the missing test: a zero-price provider with an invalid `cost_cap_usd` is refused with `CostCapConfigError`.
- THIRD-PARTY-NOTICES: a root file such as `LICENSE-THIRD-PARTY` or `NOTICE-THIRD-PARTY` counts as the package's own licence, because the third-party pattern is anchored at the start of the name. Match "third-party" anywhere in the name, in `scripts/third-party-notices.mjs` and in the test's copy of the pattern, and add a fixture: a package whose only root licence file is `LICENSE-THIRD-PARTY`.
- `tests/ssrf-pinned.test.ts` `withSlowDns` repeats the DNS mocking of `withDns` in `tests/lib/mock-registries.ts`. Let `withDns` take an answer that is late or never comes, build the deadline tests on it, and delete the copy.
- On a direct untrusted route, a hang in the second (pinned) lookup is reported as stage `response`, with "no response from <host>" and `mayHaveReachedServer` true, though nothing was sent. Have the pinned lookup mark the attempt as still looking up until it answers, so the deadline reports `lookup`. Test with a resolver that answers the pre-flight and hangs on the pinned lookup.

### H12 — Plugin layout: nothing in a top-level `bin/`
**Finding (controller, 2026-12-10):** Claude Code 2.1.336 (3 December) added a `claude plugin validate` warning for a plugin with files in its `bin/` folder, and `--strict` fails on it: claude.ai and Cowork refuse to install such a plugin, though Claude Code loads it. With the current CLI (2.1.341), `claude plugin validate plugin --strict` and `node scripts/plugin-smoke.mjs` fail on every branch, so exit criterion 1 is not met. The documented layout keeps executables in another folder and runs them by path (`${CLAUDE_PLUGIN_ROOT}/scripts/<name>`). Claude Code substitutes `${CLAUDE_PLUGIN_ROOT}` in a plugin skill's body and in the Bash rules of its `allowed-tools`; the variable is not in the Bash tool's environment.

This changes how the owner decision "Claude reaches the engine through the bundled `pensmith` CLI on the plugin's `bin/` PATH" is carried out: still the bundled CLI and still no MCP server, but run by path, not as a bare command. **Default unless the owner says otherwise.** The alternative is to keep `bin/` for Claude Code only and stop running the validator with `--strict`.

- Move `plugin/bin/pensmith` and `plugin/bin/pensmith.cmd` to `plugin/scripts/`. No file is left under `plugin/bin/`, and a test fails if the release tree holds one.
- `plugin/skills/pensmith/SKILL.md` runs the CLI by path, `node "${CLAUDE_PLUGIN_ROOT}/dist/pensmith.mjs" <verb>`, and its `allowed-tools` approves that command and nothing wider. Every command the skill shows must run as written once the variable is substituted: no bare `pensmith` that would only work with the old PATH entry. A test substitutes the install path into the skill's command and runs `--version` with it.
- Follow the move through `scripts/release-tree.mjs` (the executable list), `scripts/plugin-smoke.mjs` (the installed shim, the symlink check), `tests/release.test.ts`, `tests/plugin-package.test.ts`, the doctor install probe if it names the PATH entry, both READMEs, `README-DEV.md` and `CLAUDE.md` (repo layout, and the owner-decision sentence about the `bin/` PATH). The npm `bin` entry already points at `plugin/dist/pensmith.mjs` and does not change.
- Declare `network.hosts` in `plugin.json`: the registries and services `bin/lib/http.ts` reaches by name, taken from the code. The field allows and blocks nothing; it tells a reader what the plugin reaches. `add <url>` and open-access PDFs reach hosts that cannot be listed, and PRIVACY.md says so.
- Exit: with Claude Code 2.1.336 or newer, `claude plugin validate plugin --strict` passes and `node scripts/plugin-smoke.mjs` is green: 1 skill, 1 SessionStart hook, no `bin` entries, `pensmith --version` through the installed `scripts/pensmith`, through a symlink and through `npm link`.
- Recorded for the distribution phase, not changed here: the plugin has no icon (the owner supplies the art: a square PNG, 512 to 2048 px, under 2 MB, at `.claude-plugin/icon.png`); the Anthropic directory holds for a human reviewer any non-image file over 256 KiB, minified code its scan cannot read, and a hook that runs a non-shell file. `dist/pensmith.mjs` (4.1 MiB, minified) and `dist/hook.mjs` (0.36 MiB, minified, run by the SessionStart hook) meet all three.

### H13 — Integrity bugs from the second review: compile and export
**Finding (second review, 2026-12-10):** `docs/audit/2026-12-10/second-review-raw.json` holds the review's raw findings. They are unverified, so each item below starts with a failing test that reproduces it through the real CLI on the current head. An item that does not reproduce is reported as such and no code changes for it.

- **Footnote labels are per section.** Sections are drafted and verified one at a time, so each numbers its notes from `[^1]`. `compile` joins the drafts as they are, Pandoc keeps the last `[^1]:` definition for every `[^1]`, and the export footnotes one section's claim to another section's source and drops a verified work from the reference list; every step exits 0. Link reference labels (`[src]: url`) collide the same way. Give each section's footnote and link-reference labels their own form when joining (outside code), and make the export refuse on Pandoc's `Duplicate note reference` and `Duplicate link reference` warnings as a backstop. Test: two verified sections that both use `[^1]` export a docx that holds both notes and both works.
- **A retracted work cited by its arXiv DOI is RETRACTED.** With `doi = {10.48550/arXiv.1606.05712}` the retraction check asks OpenAlex only about the arXiv DOI and stops; the published version (`10.1126/science.aag2792`) is retracted. The same work cited by its arXiv ID alone is caught. Ask about the entry's own DOI and every related DOI the record gives (DataCite's `IsVersionOf` and `IsPreviousVersionOf` among them, or arXiv's own record for a `10.48550/arXiv.*` DOI), and do not stop at the first DOI OpenAlex holds.
- **A `#refs` container in a draft blocks.** Pandoc's citeproc fills every element whose id is `refs`, so `::: {#refs}` or `<div id="refs">` in a section prints typed text in the bibliography's style and a second copy of the reference list. Block it beside the metadata-block check (`verify`, `compile`'s re-check, `done`'s re-check), with its line.
- **The trace scan reads the text a PDF is made from.** `done --format pdf` exports a body that names pensmith, the prompt data marker or a `.paper/` path, which md, docx and LaTeX refuse: the scan reads the PDF's dictionaries and raw bytes, and pdflatex compresses the page text. Check pensmith's own marks on the text the export is made from, before any format is produced. Add a PDF case to the trace regression test in the export lane.
- **`[@a, @b]` does not pass verify and then fail export.** The verifier reads one key, Pandoc's reading supplies the other, verify and compile pass, and then `done --format docx` fails on a key missing from the export's bibliography while `--format md` prints a raw `@b`. One reading must hold from verify to export: either the cluster is refused at verify with the advice to write `[@a; @b]`, or the export takes the same keys verify did.
- **Export keeps each entry's own key.** A key with `-`, `.`, `:`, `/` or `+` (Paperpile, DBLP, INSPIRE and ADS keys) verifies, and then docx, pdf and tex export are refused for "citations with no bibliography entry" because the export's `.bib` renames the key. The export's bibliography carries the paper's own keys. Test: a hyphen, a colon and a dot key go through Pandoc to a docx.

### H14 — Integrity bugs from the second review: revise and release, and carried minors
Same source and the same rule as H13: a failing test first, through the real CLI where the behaviour is the CLI's.

- **A swap never re-attributes a quotation.** When the flagged key failed Pass 1 (FABRICATED, MIS-CITED or RETRACTED) its quotation's Pass 3 row is PDF_UNAVAILABLE, not NOT_FOUND, so the guard against swapping a misquoted key does not fire: `revise` moves the quotation under another assigned source, and with `--yolo` nothing asks. Refuse a swap, leaving remove, whenever the sentence that would change holds a quotation attributed to the flagged key, whatever that quotation's Pass 3 verdict.
- **Registry text is fenced in the revise prompt.** A MIS-CITED reason quotes the registry's title and journal, which whoever deposited the record controls. It reaches the revise prompt outside the untrusted-data fence. Render it fenced, as the claim's context is.
- **The release runs the export lane.** `release.yml` says it runs every gate CI runs, but it installs no Pandoc or TeX, so the trace and cross-check tests skip and a tag can publish a build they would fail. Run the export-lane files with `PENSMITH_REQUIRE_EXPORT_TOOLS=1` before publishing, refuse a tag whose commit is not on `main`, and tie `release.yml` to `export.yml`'s file list in `tests/release-workflow.test.ts`.
- **`--help` says what `--yolo` skips.** It names only the outline and export gates; `--yolo` also takes the research scope, keeps every candidate source, applies a revise repair and settles an `add` remap. List every gate it settles, from the gate table, and test the two against each other.
- **Carried from H11:** `done` reads `config.toml` for the citation style only after the audit and the export confirmation, so a `config.toml` linked out of `.paper/` asks the user to confirm an export and then refuses it. Read it before the audit.
- **Carried from H12:** raise the Claude Code version CI and the release pin to one that has the validator's `bin/` check (2.1.336 or newer), with the README minimum and the tests tied to it. In `SKILL.md`, say the by-path spelling runs without a permission prompt *while the skill is active*: a live session showed the grant ends with the turn that invoked the skill. Drop the two interim-status pins on `CLAUDE.md` from `tests/docs.test.ts`.

## Phase 1 exit criteria (controller verifies before declaring done)

1. `claude plugin validate plugin --strict` passes. An isolated marketplace add + install shows 1 skill, 1 hook and 0 errors. `pensmith --version` works through an npm-link symlink.
2. No production code path can read `tests/fixtures`. With no env vars set, a novel topic returns live OpenAlex results, and an unknown DOI is UNRESOLVED or null, never a substituted record.
3. Through the real verify CLI:
   - 10/10 fabricated DOIs → FABRICATED;
   - arXiv `10.48550/*` and Zenodo DOIs → OK;
   - 429/5xx → UNRESOLVED with 0 FABRICATED;
   - Wakefield 1998 → RETRACTED;
   - fabricated quotes in locator, uppercase and multi-cite form → NOT_FOUND.
4. The journey test (T15) is green.
5. The trace scanner finds nothing on real pandoc docx/pdf/tex/md output.
6. Every refusal exits non-zero, and `--dry-run` leaves `.paper/` unchanged.
7. `npm run check` is green.
