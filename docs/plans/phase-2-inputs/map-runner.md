# Map of the generation layer as it is today (the Tier-2 runner)

Repo `<repo>`, branch `akhil/intelligent-franklin-vvn8rx`, HEAD `98fa94b`, read on 2026-12-10.
Written for the people planning Phase 2, "No-key Tier 1 (engine action protocol)"
(`docs/audit/2026-11-24/REPORT.md:187-217`). Nothing in the repo was changed.

How to read the evidence marks:

- **[R]** verified by reading the source at the line given.
- **[X]** verified by running the CLI from source (`tsx`), with no model key, an isolated home,
  `PENSMITH_TEST_CASSETTES=1`, no terminal. Harness and outputs are in
  `<scratch>/nokey/`.
- **[I]** inferred, not verified. Treat as a lead, not a finding.

All paths below are relative to `<repo>` unless they start with `/`.

---

## 0. The ten facts to carry into planning

1. One interface, one method: `Generator.generate(req)` (`bin/lib/generator.ts:73-75`). Two production
   implementations. Every model call in the product goes through one function, `complete()`
   (`bin/lib/anthropic.ts:231-314`). [R]
2. There are **nine live model call sites** in six verb files: `new` (1), `research` (2), `outline` (1),
   `plan` (1), `write` (1), `plan N --revise` (1), `verify` (2), and `done` re-runs one of verify's (Pass 4). [R]
3. Only **four** calls use the shared structured wrapper `completeChecked` (evaluate, outline, plan, write).
   The other five validate at their own call site with their own rules and their own failure policy. [R]
4. `pensmith next` has no `--json`. It picks a verb and **runs it in the same process**
   (`bin/cli/next.ts:49-56`). There is no action object, no nonce, no `submit` verb, no `.paper/work/`. [R]
5. There is **no `CLAUDECODE` check anywhere in `bin/`** (grep, 0 hits). [R]
6. There is **no EGRESS.log**. `bin/lib/http.ts` writes no request log. The string exists only in three
   audit documents. Phase 2 exit criterion 2 needs the log built first. [R]
7. The key check is done twice: in the verb (`keyMissing()` before any work) and in `complete()`
   (`getProviderApiKey`). A no-key Tier 1 must get past both. [R]
8. With no key: `new` (no answers), `research`, `outline` (no outline yet), `plan N`, `write`,
   `plan N --revise` and bare `pensmith` all exit 1 with a message that says a key is needed
   "in Claude Code as well". `verify` runs and marks claim support UNCLEAR. [X]
9. The cost cap, ledger, estimator and `--yolo` pre-flight all price API tokens. None of it has an
   input when the user's own session generates. [R]
10. `tests/tier-contract.test.ts` does not compare two tiers. It runs the same CLI under
    `PENSMITH_NO_LLM=1` and checks exit codes, that files exist, and that the CLI agrees with itself. [R]

---

## 1. The generator interface

### 1.1 Types (`bin/lib/generator.ts`) [R]

| Item | Lines | Content |
|---|---|---|
| `LlmRole` | 11-22 | `intake, research, evaluate, outline, plan, write, revise, verify, task` |
| `GenerateRequest` | 28-40 | `model, system, messages, maxTokens, effort?, jsonSchema?` |
| `UsageRow` | 43-49 | per-model token counts (input, output, cache read, cache write) |
| `GenerateResult` | 61-71 | `text, model, stop, stopReason, refusal?, usage[]` |
| `Generator` | 73-75 | one method: `generate(req): Promise<GenerateResult>` |
| `GenerationError` | 86-103 | `code`, `exitCode` (default 1), `usage`, `mayHaveBilled` |
| `TruncatedError` | 106-117 | `LLM_TRUNCATED`, exit 1 |
| `RefusalError` | 120-133 | `LLM_REFUSED`, exit 2 |
| `ProviderError` | 135-156 | `LLM_PROVIDER`, exit 1 |

The interface carries nothing about steps, templates or validation. A generator sees a system string,
messages and an optional JSON schema. That is why a "session generator" cannot be added as a third
`Generator`: the user's Claude session is not callable from the pensmith process. The seam Phase 2
needs is one level up, at the step.

### 1.2 Implementations [R]

| Implementation | File | Notes |
|---|---|---|
| Anthropic | `bin/lib/generators/anthropic.ts:249` `anthropicGenerator({apiKey, baseUrl?, timeoutMs?})` | Only file that imports `@anthropic-ai/sdk`. Streams (`client.beta.messages.stream`). Sends `output_config.format = {type:'json_schema', schema}` when `jsonSchema` is given (:120). HTTP goes through `chokepointFetch` (:253-261). |
| OpenAI-compatible | `bin/lib/generators/openai.ts:74` `openAiGenerator({apiKey, baseUrl?, timeoutMs?})` | Non-streaming POST to `<base>/chat/completions` through `http.ts fetch`. `response_format` json_schema strict (:89-91). Default base `https://api.openai.com/v1` (:25). |
| Test override | `bin/lib/anthropic.ts:122-124` `_setGeneratorForTest(gen \| null)` | Replaces both for every `complete()` call in the process. Needs no key inside `complete()` (:127). |
| No-model stub | `bin/lib/anthropic.ts:234-241` | Not a `Generator`. Under `PENSMITH_NO_LLM=1` `complete()` returns `{placeholder: true}` before a provider is resolved. |

Scripted generators that tests preload (all call `_setGeneratorForTest`):

| File | What it does |
|---|---|
| `tests/lib/scripted-model.ts` (109 lines) | `installScriptedModel(answer)`. `stepOf(req)` (:38-52) guesses the step from the JSON schema's property names or the prompt text. Logs to `PENSMITH_JOURNEY_LOG`. Loaded into the real CLI with `node --import`. |
| `tests/lib/redo-generator.ts` | Scripted plan / write / revise answers (`PENSMITH_TEST_REVISE` = `swap:<key>` or `remove`). |
| `tests/lib/journey-generator.ts`, `tests/lib/research-queries-generator.ts` | Other preloaded scripts. |
| `tests/lib/failing-generator.ts` | Every call throws `GenerationError('LLM_FAILED', ..., 1)`. |
| `tests/lib/cli-env.ts` `scriptedCli(...)` | Sets cassette mode and a dummy value in `ANTHROPIC_API_KEY`. The comment at :57 says why: the verbs' own key probe needs a key even though `complete()` with an override does not. |

Note for Phase 2: `stepOf` recognises a step by the *shape of the request*, because a request does not
name its step. An action stream would give each step a name; the scripted models could then key on it.

### 1.3 How one is chosen at run time [R]

There is no flag and no environment variable that selects a provider.

1. `_setGeneratorForTest` override, if set (`bin/lib/anthropic.ts:127`).
2. Otherwise the provider is **the first key of `providers` in the global `runtime.json`**, or `anthropic`
   (`bin/lib/llm-config.ts:112-114`). `name: 'openai'` gives the OpenAI adapter, anything else Anthropic
   (`bin/lib/anthropic.ts:131`).
3. Model: caller's `model` → `roles.<role>.model` → provider `defaultModel` → built-in default
   (`bin/lib/llm-config.ts:133`). Per-role effort and token limits: `ROLE_DEFAULTS` (`llm-config.ts:41-51`).
4. Key: `process.env[provider.apiKeyEnv]` (`bin/lib/runtime.ts:402-429`); the default config uses
   `ANTHROPIC_API_KEY` (`runtime.ts:189-196`).

A per-paper `runtime.json` overlay exists in `loadRuntimeConfig` (`runtime.ts:300-322`) but no caller in
`bin/` passes `paperRoot` (grep: `capabilities.ts:62,75`, `llm-config.ts:121,126`). So model selection is
global only. [R]

Environment switches that change what `complete()` does:

| Variable | Effect | Where |
|---|---|---|
| `PENSMITH_NO_LLM=1` | Placeholder result, no provider, no key, no cost | `anthropic.ts:234-241`, `placeholder.ts:13-15` |
| `PENSMITH_OFFLINE=1` (or `--offline`, `--dry-run`) | `OfflineEgressError` unless a test override is set | `anthropic.ts:250` |
| `PENSMITH_TEST_CASSETTES=1` | HTTP replay for registries; does not affect model selection | `network-mode.ts` |
| `--show-prompts` | Prompt echoed to stderr before sending | `anthropic.ts:266`, `session-log.ts:91-102` |

### 1.4 `complete()` in order (`bin/lib/anthropic.ts:231-314`) [R]

1. `assertMessages` (:232).
2. No-model mode → placeholder (:234-241).
3. `resolveCall` (:243), offline refusal (:250), `generatorFor` → key read (:251).
4. Estimate from character count, then `withinCostCap` holds the estimate (:253-285).
5. `generator.generate(...)`; cost rows are written to `.paper/COSTS.jsonl` on success and on a failure
   that may have billed (:277-284).
6. Post-checks, each a `GenerationError`: truncated (:287), refused (:288-290), not complete (:291-293),
   empty text (:294-296), and, only when `jsonSchema` was given, `JSON.parse` failure → `LLM_BAD_JSON`
   (:297-304).

`complete()` never checks the JSON against the schema. It parses it. Schema checking is the caller's job.

### 1.5 `completeChecked()` (`bin/lib/structured-call.ts:23-42`) [R]

Takes `CompleteOptions` plus `schema`, `problemsOf(value) → string[]`, `noun`. Returns
`{placeholder} | {value} | {problems}`.

- Loop `attempt < 2` (:30). Each round: `complete()` with `modelJsonSchema(schema)`, then
  `checkModelJson(schema, json)`, then `problemsOf`.
- On problems it appends the model's answer and a user turn
  "This <noun> cannot be used: ... Return the corrected <noun>." (:36-39) and asks once more.
- After the second failure it returns `{problems}` (:41). The caller decides the exit code.

`modelJsonSchema` strips JSON-schema keywords a provider rejects; `checkModelJson` enforces the full
Zod schema in code (`bin/lib/schemas/model-json.ts:42-51`).

---

## 2. Every model call

### 2.1 Summary table [R]

Exit codes: 0 ok, 1 error, 2 refused, 3 needs an answer (`bin/lib/exit-codes.ts`).

| # | Step (verb) | Template | Call site | Role / scopeId | Output | Validator | On failure | Validated result goes to |
|---|---|---|---|---|---|---|---|---|
| 1 | Intake clarifier (`new`) | `intake-clarifier` | `bin/cli/intake.ts:456-475` | intake / `intake` | JSON, schema sent | `checkModelJson(ClarifierSchema)` `intake.ts:469`; schema `intake-record.ts:44-51` | No retry. WARN, default questions asked (:470-473). Exit unaffected. | Question suggestions only. `buildQuestions` (`intake-record.ts:147-160`) drops bad suggestions; kept in the pending file (`intake.ts:400`) or asked at the terminal. Never stored as an answer. |
| 2 | Topic scopes (`research`) | `topic-disambiguator` | `bin/cli/research.ts:101-145` | research / `research` | JSON as free text, no schema sent | `ScopesSchema.safeParse(JSON.parse(text))` `research.ts:131`; schema :56-62 | No retry. WARN, falls back to one scope whose query is the topic (:119, :129-144). | Scope gate payload under `.paper/gates/` (`openScopeGate` :184-195), or used directly. |
| 3 | Source evaluator (`research`) | `source-evaluator` | `bin/lib/research-orchestrator.ts:173-229` | evaluate / `research-evaluator` | JSON, schema sent | `completeChecked` with `EvaluationSchema` (:82-84) and `evaluationProblems(e, ids)` (:88-100) | 1 repair. Then `SourceEvaluationError`: all candidates go to the author with none selected; under `--yolo` exit 2 (`research.ts:406-414`). | Candidate gate, then `.paper/LIBRARY.json`, `CITATIONS.bib`, `.ris` (`research.ts:457-462`). |
| 4 | Outline author (`outline`) | `outline-author` | `bin/cli/outline.ts:281-299` | outline / `outline` | JSON, schema sent | `completeChecked` with `ProposedOutlineSchema` (`outline-store.ts:55-59`) and `outlineProblems(numberOutline(p), rules)` (`outline-store.ts:78-85`) | 1 repair. Then exit 2, nothing written (`outline.ts:308`). | Approval gate; `decide` re-checks (`outline.ts:344`); `writeOutline` (`outline-store.ts:231-261`) → `OUTLINE.md`, `OUTLINE.json`, STATE sections, stub PLANs. |
| 5 | Section planner (`plan N`) | `section-planner` | `bin/cli/plan.ts:199-220` | plan / `plan-N` | JSON, schema sent | `completeChecked` with `SectionPlanSchema` (`plan-store.ts:17-22`) and `planProblems(plan, libraryKeys)` (`plan-store.ts:26-37`) | 1 repair. Then exit 2, nothing written (`plan.ts:228-233`). | `sections/<N>/PLAN.md` via `renderPlan` (`plan-store.ts:70-97`), written at `plan.ts:235`. |
| 6 | Section drafter (`write [N]`) | `section-drafter` | `bin/cli/write.ts:268-277` | write / `write-N` | JSON `{draft, gaps}`, schema sent | `completeChecked` with `SectionDraftSchema` (`drafter-input.ts:86-89`) and `draftProblems(d, sourceKeys)` (`drafter-input.ts:188-242`) | 1 repair. Then `DraftRefusedError`, exit 2, nothing saved (`write.ts:278-283`). | `sections/<N>/DRAFT.md` (`write.ts:292`); old draft to `.bak` (:288); PLAN status → `written` (:299). `gaps` go to stderr only (`reportGaps` :199-206). |
| 7 | Citation repair (`plan N --revise`) | `revise-swap` | `bin/lib/revise-swap.ts:54-98` | revise / `revise-<key>` | JSON, schema sent | `validateProposal` → `checkProposal` (`bin/lib/revise.ts:581-629`), schema `ReviseSwapSchema` (:95-104) | Attempts: 1, or 3 under `--yolo` (:983). Invalid without yolo → rejected, exit 2. Under yolo, "retry exhausted" appended to VERIFICATION.md (:789-799). | Gate `revise` (:1004-1014); on approval `patchFor` (:648-694) builds the edit and `applyProposal` (:705) writes DRAFT.md. The model's own `patch` text is never applied. |
| 8 | Claim support, Pass 2 (`verify N`) | `claim-support` | `bin/lib/verify/pass2.ts:164-230` | verify / `N-pass2` | JSON as free text, no schema sent | `parsePass2Response` (`pass2.ts:125-153`): verdict enum, rationale ≤ 200 chars, evidence must be a substring of the abstract | No retry. Any error, including no key and cost cap, → `UNCLEAR` with the error in the rationale (:215-227). Advisory; exit unaffected. | Advisory section of `VERIFICATION.md` (`renderPass2Section` :238-255). One call per unique cited key. |
| 9 | Orphan label, Pass 4 (`verify N`, `done`) | `orphan-label` | `bin/lib/verify/pass4.ts:347-438` | verify / `N-pass4` (`0-pass4` from done) | one label as free text | `parseOrphanLabel` (`pass4.ts:317-328`) | No retry. Error → `UNCLEAR`. Never changes the orphan count. | Advisory section of `VERIFICATION.md` (`renderPass4Section` :450). `done` calls it through `runWholePaperPass4` (`bin/cli/done.ts:219-229`), all errors swallowed. |

Call sites were found by grep for `complete(`, `completeChecked(` and `loadPrompt(` over `bin/`. The only
other hit is the wrapper itself (`structured-call.ts:31`).

### 2.2 Variables, their source, and fencing [R]

"Fenced" means wrapped in the untrusted-data markers (`bin/lib/untrusted-fence.ts:20-45`: `promptFenced`,
`fencedJson`). `promptText` only strips marker strings. `escapeTemplateTokens` only stops `{{...}}`
from expanding. Neither of the last two is a fence.

| # | Where the template goes | Variable → source | Fenced? |
|---|---|---|---|
| 1 | system = template; user turn = the assignment | none (the template has no `{{vars}}`) | Assignment **not fenced**; PII-redacted when that is on. The template only says to treat it as data. |
| 2 | hardcoded system (:110-113); user turn = interpolated template | `topic`, `discipline`, `assignment` ← `readIntake(root)` | **Not fenced** (`escapeTemplateTokens` only). |
| 3 | system = template; user "Judge the N candidate sources." | `candidateSources` ← in-memory search results, ids `c1..cN`, abstracts ≤ 500 chars; `topic`, `scope`, `discipline` ← intake and chosen scope | `candidateSources` **fenced** (`fencedJson`); the rest `promptText`. |
| 4 | system = template; user = assignment or topic | `topic`, `discipline`, `length` ← intake; `counterargument` ← `rulesFor` (`outline.ts:118-128`); `candidateSources` ← `renderLibraryContext(library)` (`source-context.ts:126-129`, abstracts ≤ 600) | `candidateSources` **fenced**. Assignment in the user turn not fenced. |
| 5 | system = template; user "Plan section N, ..." | `section` ← outline entry JSON (`sectionEntry`); `topic`, `discipline` ← intake; `upstreamPlans` ← briefs of planned dependencies, ≤ 2000 chars each (`plan.ts:41-57`); `candidateSources` ← library | `candidateSources` **fenced**. `upstreamPlans` **not fenced** (it is earlier model output). |
| 6 | system = template; user "Write section N, ..." | `section`, `paper` ← outline + intake; `brief` ← PLAN.md body ≤ 12,000 chars; `voice` ← `resolveVoiceHint` (`write.ts:100-108`); `sources` ← `sectionSources` (`write.ts:161-196`), assigned sources only, abstracts ≤ 2000 | `sources` **fenced** (`renderSourceContext`). `brief` is `promptText` only. Built by `renderDrafterPrompt` (`drafter-input.ts:74-83`) after `assertDrafterInput` (:59-68). |
| 7 | hardcoded system (`revise-swap.ts:36-39`); user turn = interpolated template | `flagged_citekey`, `voice_hint` ← VERIFICATION.md / PLAN.md; `verifier_reason`, `claim_context` ← VERIFICATION.md and DRAFT.md; `available_sources` ← assigned sources | `verifier_reason`, `claim_context`, `available_sources` **fenced**. |
| 8 | system empty; user turn = interpolated template | `citekey`; `claim_sentence` ← DRAFT.md; `source_abstract`, `source_title`, `source_authors` ← bibliographic record | All but `citekey` **fenced**. |
| 9 | system empty; user turn = interpolated template | `sentence`, `paragraph_context` (≤ 500 chars) ← DRAFT.md | Both **fenced**. |

Consequence for "5 agents ... generated from the shared prompt templates" (`REPORT.md:195`): the nine
templates are used in three different layouts (template as system; template as user turn under a
hardcoded system; template as user turn with no system). The hardcoded system strings at
`research.ts:110-113` and `revise-swap.ts:36-39` are not in `templates/prompts/` and are not hash-pinned.

### 2.3 Template loading [R]

- `loadPrompt(name)` (`bin/lib/prompt-loader.ts:140-177`) reads `templates/prompts/<name>.md` under
  `packageRoot()`, strips frontmatter, and throws if its SHA-256 is not the one in
  `EXPECTED_PROMPT_HASHES` (:64-106, 14 slugs).
- `interpolate` (:190-197) throws on a missing variable.
- Each active template embeds the literal fence marker strings and tells the model that fenced content is data.

### 2.4 Templates with no runtime model call [R]

| Template | State |
|---|---|
| `smoother` | Seam exists: `RunCompileOpts.smoothBoundary?` (`bin/lib/compile.ts:135-141`) with deterministic checks (:549-597). `bin/cli/compile.ts:91-98` passes none, so status is `skipped`. |
| `pass1-fuzzy-judge`, `pass3-quote-checker` | Dormant. `bin/cli/verify.ts:6-10` forbids the prompt loader there. |
| `tutorial-research-rationale`, `tutorial-section-provenance` | `bin/lib/tutorial.ts` renders without a model (no call found by grep). |
| humanizer (no template) | `bin/lib/exporter.ts:114-139` `runHumanizer`: the task runner is null in production (:84), prints "not run". |
| `sketch` | No model call (`bin/cli/sketch.ts`). |

So `compile` makes no model call today, and `done` makes only the advisory Pass 4 calls.

---

## 3. Structured calls and prose calls

| Kind | Calls | What "validated" means |
|---|---|---|
| A. Schema-validated JSON with one repair round (`completeChecked`) | 3 evaluate, 4 outline, 5 plan, 6 write | Zod schema, then a step-specific `problemsOf` with on-disk context, one "send it back with the problems" round, then refusal. |
| B. JSON with a schema sent, validated at the call site, own policy | 1 intake clarifier (no retry, falls back), 7 revise-swap (retry only under `--yolo`) | Same parse path in `complete()`, different retry and failure rules. |
| C. JSON asked for in prose, no schema sent, parsed defensively | 2 topic scopes, 8 claim support | `JSON.parse` plus a private schema or parser; failure becomes a fallback value, not an error. |
| D. One word | 9 orphan label | Enum match or `UNCLEAR`. |

No call returns prose that is stored as prose. The draft is the `draft` string field of a JSON object
(call 6), and `draftProblems` then checks that string in code (cited keys must be assigned sources, etc.,
`drafter-input.ts:188-242`). The smoother, if wired, would be the first prose-returning call.

One thing to weigh in Phase 2 **[I]**: kinds A and B rely on the provider's constrained JSON output
(`anthropic.ts:120`, `openai.ts:89-91`). A subagent that writes a JSON file with the Write tool has no
such constraint, so schema failures that are rare today may be common in Tier 1. I did not measure this.

---

## 4. Cost and budget

### 4.1 What exists [R]

| Piece | Where | What it does |
|---|---|---|
| Cap value | `bin/lib/budget.ts:256-274` `resolveCostCap` | `PENSMITH_COST_CAP_USD` → `[budget] cost_cap_usd` in `.paper/config.toml` → 5 USD (:164). A bad value is `CostCapConfigError`, exit 2 (:197-229). |
| Reservation | `budget.ts:344-378` `reserveWithinCostCap`, `:387-394` `withinCostCap` | Per-paper lock. Refuses when `spent + held + estimate > cap` and the estimate is > 0 (`CostCapExceededError`, exit 2, :286-316). Warns once at `warn_at_usd`. |
| Ledger | `budget.ts:156-159` `appendCost`, `:92-120` `totalCost` | `.paper/COSTS.jsonl`, one row per call, written by `complete()` (`anthropic.ts:277-284`). |
| Prices | `bin/lib/pricing.ts` `MODEL_PRICES`, `estimateCost` (:135-156) | Unknown model is priced at the provider's highest rate with a warning (:102-116). |
| Estimate | `complete()` `anthropic.ts:253-262` | Input tokens = characters / 3.5 (`generator.ts:56`); output = the role's `expectedOutputTokens`. |
| `--estimate` | `bin/pensmith.ts:576-597`, `bin/lib/estimator.ts:47-56` | Static per-step token heuristics priced by role. Prints a table, runs nothing. |
| `--yolo` pre-flight | `bin/pensmith.ts:303-312, 566-574` | Hard exit 2 when the projection is over 50% of the cap. Skipped under `PENSMITH_NO_LLM`, offline, dry run, and for `status, list, doctor, open, ack` (:295). |
| Concurrency | `budget.ts:430-474` `Semaphore` | Wave parallelism for `write`. |
| GPTZero | `bin/lib/honesty.ts:373-380` | Paid non-model call. Uses `assertBudget` (`budget.ts:138-143`) and `withinCostCap`. Needs `GPTZERO_API_KEY` and consent. |

### 4.2 What still means anything when the user's Claude session generates

- **Means nothing in Tier 1:** the per-call estimate, the hold, the ledger rows, the price table, the
  `--estimate` table, and the `--yolo` 50% pre-flight. All of them take tokens sent by the pensmith
  process as input. In Tier 1 that number is zero, and pensmith cannot see the session's usage. [R for
  the mechanism; the conclusion is mine]
- **A real hazard:** the `--yolo` pre-flight is not tied to whether a call will be made. In Tier 1,
  `pensmith next --yolo` on a long paper could be refused over "cost" that pensmith will never incur.
  The skip list at `bin/pensmith.ts:307` needs a Tier-1 case. [I: I read the code path, I did not run it]
- **Still meaningful:** GPTZero spend (same cap, same ledger); every Tier-2 run, unchanged; `Semaphore`
  as a limit on how many section agents run at once, if the planner wants one; and the per-role
  `maxTokens` only as a size hint.
- **Not a cost control but currently bundled with it:** the cap is the only thing that stops a
  runaway repair loop from costing money. In Tier 1 the bound on rounds has to be an explicit count
  kept by the engine (today it is the literal `2` at `structured-call.ts:30` and `YOLO_RETRY_CAP` in
  `revise.ts:983`).

---

## 5. The API key

### 5.1 Where it is read [R]

- Read in one place: `getProviderApiKey(providerId)` → `process.env[provider.apiKeyEnv]`
  (`bin/lib/runtime.ts:402-429`). Throws `MissingApiKeyError`.
- Passed only to the generator constructor (`bin/lib/anthropic.ts:129-131`).
- `capabilities.ts:47-54` reports presence only, for `doctor`.

### 5.2 Where it is required [R]

Two layers:

1. **Verb pre-check**, before any work: `keyMissing()` / `requireKey()` / `refuseNoKey()`
   (`bin/lib/anthropic.ts:139-160`). `refuseNoKey` prints `noKeyMessage` (`runtime.ts:115-122`) and sets exit 1.
   `requireKey` is a no-op under `PENSMITH_NO_LLM=1`.
2. **Inside `complete()`** through `generatorFor` (`anthropic.ts:129`), unless a test override is set.

| Verb | Pre-check at | When it fires |
|---|---|---|
| `new` | `bin/cli/intake.ts:763-764` | Only when questions are still missing and none are kept. `--answers` with all six avoids it. |
| `research` | `bin/cli/research.ts:321-322` | Before proposing scopes. |
| `outline` | `bin/cli/outline.ts:278-279` | Only when a new outline must be proposed. Adopting a hand-written `OUTLINE.md` table comes earlier and needs no key. |
| `plan N` | `bin/cli/plan.ts:162-163` | Before the existing-plan and library checks. |
| `plan N --revise` | `bin/cli/plan.ts:122-124`, `:134-137` | Skipped when a kept gate answer is being applied. |
| `write` | `bin/cli/write.ts:350-351` | Before looking at any section. |
| `verify` | none | Pass 2 and Pass 4 call `complete()` and turn the missing key into `UNCLEAR`. |
| `done` | none | Pass 4 errors are swallowed (`done.ts:224-228`). |

`bin/cli/revise.ts:72-73` has the same check, but that file is not a dispatchable verb: `revise` is in
`NOT_A_VERB_HINTS` (`bin/lib/verbs.ts:56`) and absent from the loader table (`bin/pensmith.ts:100-119`). [R]

The no-key message itself says: "This step asks the model, which needs a key, in Claude Code as well."
(`runtime.ts:115-122`). That sentence is the current product position and is what Phase 2 reverses.

### 5.3 What happens with no key, verb by verb [X]

Run with `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GPTZERO_API_KEY`, `PENSMITH_NO_LLM`, `PENSMITH_OFFLINE`
and `PENSMITH_COST_CAP_USD` all unset, no terminal.

| Command | Exit | What happened |
|---|---|---|
| `pensmith new` (assignment file present, no answers) | 1 | No-key message plus "Or give every answer with --answers (...)". `.paper/PROJECT.md`, `.gitignore`, `SESSION.log` were already written: the assignment is kept. |
| `pensmith new --answers '{all six}'` | 0 | No model needed. `INTAKE.json`, `INTAKE.md`, `STATE.json`, `config.toml` written. |
| `pensmith research` | 1 | No-key message. |
| `pensmith outline` (no outline, no library) | 1 | No-key message. |
| bare `pensmith` | 1 | Prints "→ pensmith research — no research has run for this paper yet", then research's no-key message. |
| `pensmith outline` with a hand-written `OUTLINE.md` table | 0 | "took in the 1 section(s) of OUTLINE.md as the paper's outline." |
| `pensmith plan 1` | 1 | No-key message. |
| `pensmith write 1`, `pensmith write` | 1 | No-key message, before any section is looked at. |
| `pensmith verify 1` (draft citing one key) | 2 | Verification ran and wrote a failed `VERIFICATION.md`. Pass-2 row: `UNCLEAR`, rationale "LLM error: MissingApiKeyError: env var ANTHROPIC_API_KEY is not set ...". Pass-4 table rendered with no error shown. The exit 2 is the citation verdict, not the key. |
| `pensmith plan 1 --revise` | 1 | No-key message. |
| after all of these | | No `.paper/COSTS.jsonl` exists: nothing was sent. |

Not run **[I, from reading only]**: `compile`, `done`, `status`, `doctor`, `add`, `ack`, `gate`, `list`,
`open`, `sketch` should need no model key. I also could not run `research` to completion without a key
(under `PENSMITH_NO_LLM=1` with cassettes it exited 2 on cassette misses), so the candidate gate path was
read, not run.

---

## 6. `tests/tier-contract.test.ts` today

1246 lines. [R]

- Header (:1-9): the MCP-vs-CLI cases are gone; "Tier 1 now drives this same CLI; the action-trace
  equivalence that replaces tier parity arrives with the action stream."
- It runs the built CLI `dist/bin/pensmith.js` (:28) with `PENSMITH_NO_LLM=1` (:173). No model output is
  ever involved.
- `PHASE_3_CASES` (:66-163): intake, research, outline, plan-section, write-section, write-wave,
  verify-section, revise, compile, done. The generic loop (:288-351) asserts, per case: the verb file
  exists, the exit code (0; 2 for verify-section), and the named artifact exists and is non-empty.
  verify-section also asserts the `## Pass-2` and `## Pass-4` headings and `**UNCLEAR**`.
- "Parity" cases compare **the same CLI with itself**:
  - write-wave: `--max-parallel 1` against the default, identical last DRAFT.md (:436-473);
  - a 3-section dependency wave (:631 onward);
  - compile run twice, length within ±20%, same Transitions block (:724-755);
  - list / open run twice, ±20% (:1013-1066).
- Static text checks: `workflows/sketch.md` and `workflows/add.md` mention AskUserQuestion (:1069-1125);
  `workflows/done.md` exists (:829); `UX02_VERBS` has 18 entries (:1172); `skillCommands()` includes
  status, resume, next (:1160-1170).
- Helper `tests/lib/assert-tier-equivalent.ts` (59 lines): fact key/value equality and ±20% length.

So "tier parity" today means: placeholder-mode smoke of each verb, same-CLI determinism, and a few
string checks on workflow bodies. There is no Tier-1 simulator, no action trace, and no second tier.
The rewrite Phase 2 asks for (`REPORT.md:205`) starts from nothing reusable except the case list and the
helper's length check. Note also that the `workflows/*.md` files these tests read are the ones Phase 2
replaces (`REPORT.md:202`), so those assertions go with them.

Where real validator behaviour *is* tested today (in-process, `_setGeneratorForTest`):
`tests/intake-contract.test.ts` (20 tests), `tests/outline-contract.test.ts` (15),
`tests/plan-contract.test.ts` (10), `tests/drafter-input.test.ts` (9), plus source-evaluator,
write-refusals, revise-* and pass2-injection tests. I read their names and outlines, not every body.
These are the tests a `submit` verb should be made to pass through a second door.

---

## 7. What `pensmith submit` would have to reuse

The goal in the plan is that out-of-process output "runs the same validators the Tier-2 runner uses"
(`REPORT.md:194`). Today a validator is three things in one place: (a) the schema, (b) a `problemsOf`
that needs context from disk, (c) the write that follows. Below, per step, which parts can be called now.

### 7.1 Shared, cleanly callable now [R]

| Function | Where | Note |
|---|---|---|
| `checkModelJson(schema, value)` | `bin/lib/schemas/model-json.ts:47` | Pure. The schema half of every structured check. |
| `modelJsonSchema(schema)` | `model-json.ts:42` | Pure. Can be printed into an action as the output contract. |
| `loadPrompt`, `interpolate` | `bin/lib/prompt-loader.ts:140, 190` | Pure apart from a file read and the hash check. |
| `promptFenced`, `fencedJson`, `promptText`, `stripFenceMarkers` | `bin/lib/untrusted-fence.ts:25-45` | Pure. |
| `sourceContext`, `renderSourceContext`, `renderLibraryContext` | `bin/lib/source-context.ts:97-129` | Pure given the library. |
| Gate store: `openGate`, `readGate`, `readGateByRef`, `answerGate`, `closeGate`, `gateStillApplies` | `bin/lib/gates.ts:124-199` | Already a cross-process hand-off (see 7.4). |

### 7.2 Per step

| # | Step | Callable now (exported, no model call inside) | Tangled into the call site (private or inline) | Context `submit` must rebuild |
|---|---|---|---|---|
| 1 | Intake clarifier | `ClarifierSchema` (`intake-record.ts:44`), `buildQuestions` (:147), `checkAnswer` (:107), `intakeFromAnswers` (:168), `IntakeSchema` (:32) | `askClarifier` (`intake.ts:456`), `writePending` (:400), the whole question flow inside `intakeCommand.run` | The assignment text. Low stakes: a bad clarifier answer already degrades to default questions. |
| 2 | Topic scopes | nothing | `ScopesSchema` (`research.ts:60`), the fallback (:119), `openScopeGate` (:184), all inside `proposeScopes` / `researchCommand.run` | Topic from intake. |
| 3 | Source evaluator | `SourceEvaluationError` (`research-orchestrator.ts:108`) | `EvaluationSchema` (:82), `evaluationProblems` (:88), `evaluateCandidates` (:173) incl. the keep-set and "kept none" rule (:225-227) | **The candidate list and its `c1..cN` ids exist only in memory** between the registry search and the call (:177-189). An out-of-process evaluator needs them written to disk and bound to the submit. |
| 4 | Outline | `ProposedOutlineSchema` (`outline-store.ts:55`), `numberOutline` (:66), `outlineProblems` (:78), `renderOutlineMd` (:88), `writeOutline` (:231) | `rulesFor` (`outline.ts:118`), `decide` (:330), `save` (:159), `awaitApproval` (:84) | `OutlineRules` from intake + library. |
| 5 | Section plan | `SectionPlanSchema` (`plan-store.ts:17`), `planProblems` (:26), `sectionEntry` (:55), `renderPlan` (:70) | Prompt assembly and `upstreamPlans` (`plan.ts:41, 199-210`), the library-key set, the write at :235 | Library keys; the outline entry. |
| 6 | Section draft | `SectionDraftSchema` (`drafter-input.ts:86`), `draftProblems` (:188), `DrafterInputSchema` (:36), `assertDrafterInput` (:59), `renderDrafterPrompt` (:74), `resolveVoiceHint` (`write.ts:100`), `DraftRefusedError` (`write.ts:46`) | `writeOneSection` (`write.ts:215-306`): input building, `sectionSources` (:161), PLAN status `planned → writing → written` (:261-265, :299), `.bak` (:288), `reportGaps` (:199) | The assigned source keys for the section. |
| 7 | Citation repair | `ReviseSwapSchema` (`revise.ts:95`), `runRevise` (:805) with the injectable `proposeSwap` option (:155), `gateNote` (:543) | `validateProposal` (:581), `checkProposal` (:597), `patchFor` (:648), `applyProposal` (:705); the prompt variables are computed inside `reviseOnce` (:822-983) | Flagged key, assigned sources, failed works, the no-swap rule: all derived from VERIFICATION.md + DRAFT.md + PLAN.md. |
| 8 | Claim support | `renderPass2Section` (`pass2.ts:238`) | `parsePass2Response` (:125), pair collection and the call loop inside `runPass2` (:164-230); no transport seam | The claim/key pairs and each source's abstract (the evidence-substring check needs it). |
| 9 | Orphan label | `extractClaimsFromParagraph` (`pass4.ts:217`), `renderPass4Section` (:450) | `parseOrphanLabel` (:317), the call loop inside `runPass4` (:347-438); no transport seam | The ambiguous sentences from the draft. |

### 7.3 The three structural tangles

1. **The repair round is welded to the transport.** `completeChecked` (`structured-call.ts:23-42`) owns
   "check, then send the problems back once, then give up". The check half (`checkModelJson` +
   `problemsOf`) has no form that takes an answer from a file. A `submit` needs: check → on problems
   return them as the next action's input with a round counter → refuse after the same number of rounds.
   The repair message wording (:36-39) should come from the same place for both tiers.
2. **`problemsOf` closes over call-site state.** Each of the four is built inline from values the verb
   just computed (`rules` at `outline.ts:297`, `libraryKeys` in `plan.ts`, `sourceKeys` at `write.ts:267`,
   `ids` at `research-orchestrator.ts:207`). `submit` runs in a later process, so each needs a
   "rebuild the check context from disk for step S" function. For 4, 5, 6 that is straightforward
   (intake, library, outline are on disk). For 3 it is not (see the table).
3. **Side effects sit between the prompt and the write.** `writeOneSection` flips PLAN status to
   `writing` before the call and to `written` after (`write.ts:261-265, 299`). In a split
   emit/submit flow the first half happens when the action is issued and the second at submit, so a
   crashed or abandoned agent leaves a section in `writing`. The comment at `write.ts:256-260` shows the
   current design already expects that state to mean "draft again".

Also in `complete()` and therefore skipped by any path that does not call it
(`anthropic.ts:287-304`): the empty-answer check, the JSON parse error, and the truncated / refused
handling. `submit` needs its own equivalents for an empty or cut-off file.

### 7.4 Existing patterns that already do half of this [R, X]

- **Gates keep model output on disk and a later process re-validates it.** `outline` without a terminal
  stores the checked proposal in the gate payload (`outline.ts:84-100`, record schema `gates.ts:69-95`
  with a `ref` and a `binding` of file hashes). `pensmith gate answer` re-dispatches the owning verb
  (`bin/cli/gate.ts:83`), which checks the binding and runs `outlineProblems` again in `decide`
  (`outline.ts:344`). `ref` + `binding` is close to the "nonce" the plan asks for (`REPORT.md:193`).
- **`outline` already ingests an outline no model call produced.** A hand-written `OUTLINE.md` table goes
  through `outlineFromTable` (`outline.ts:137`) and the same `outlineProblems`, with no key [X, exit 0].
- **`runRevise` already takes its model answer as a function argument** (`revise.ts:155`), and
  `runCompile` takes its smoother the same way (`compile.ts:135-141`). These are the two places where
  the engine and the transport are already separate.
- **`new --answers`** completes intake with no model [X, exit 0].

### 7.5 What does not exist at all [R]

- `pensmith submit`, `pensmith next --json`, an action type, a nonce, `.paper/work/`
  (`bin/lib/verbs.ts:17-36`; `bin/cli/next.ts` flags are dry-run, estimate, yolo, show-prompts only).
- Any `CLAUDECODE` or `CLAUDE_PLUGIN_ROOT` reference in `bin/**/*.ts` (grep, 0 hits).
- An egress log. `http.ts` is the only egress and is the right place for one
  (`fetch` :1240-1372, `chokepointFetch` :1497-1543), but it writes only its cache file and a one-time
  warning. `tests/lib/request-hosts.ts` derives the host list by reading source, not by recording
  requests. The plugin manifest's `network.hosts` lists `api.anthropic.com` and `api.openai.com`
  (`plugin/.claude-plugin/plugin.json`).
- A persisted record of the drafter's `gaps` (stderr only, `write.ts:199-206`).

---

## 8. Things I did not verify

- Whether `compile`, `done` and the read-only verbs run clean with no key (read, not run).
- The research candidate gate end to end without a key (blocked by cassette misses).
- Failure rates of structured output without provider-side constrained decoding (section 3).
- The `--yolo` pre-flight's behaviour in a Tier-1 session (read, not run).
- Full bodies of the contract tests listed in section 6 (names and structure only).
- `plugin/skills/pensmith/SKILL.md` (139 lines) and the hooks were outside this map's scope. I only grepped the
  skill: its `allowed-tools` rule is the one by-path command (:4), and :38-39 tell the user that the
  generative steps make their own model calls and need `ANTHROPIC_API_KEY` in the environment Claude Code
  was started from. That text changes with Phase 2 too.
