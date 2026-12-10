# Engine step graph as it is today (for Phase 2 planning)

Repo `<repo>`, branch `akhil/intelligent-franklin-vvn8rx` at `98fa94b`, working tree clean before and after this work (`git status --short` printed nothing both times). Nothing in the repo was changed.

## 0. How each claim was checked

- **[R]** read in the source at the path and line given.
- **[X]** run: the CLI from source (`node --import tsx bin/pensmith.ts`), in throwaway projects under `<scratch>/engine-run/`, with fresh `HOME` and XDG folders and stdin not a terminal. Raw stdout and stderr of every run are in `engine-run/out/<label>.stdout|.stderr`; the label is given beside each capture.
- **[I]** inferred, not checked.

Two kinds of run:

- *No key, live mode* (`nokey/`, `empty/`, `pend/`): no model key variable set, `PENSMITH_TEST_CASSETTES` unset. Each of these runs stopped before any model or registry call as far as its output shows; this was not checked with a network trace (the engine keeps no egress log, see section 8).
- *Scripted model* (`proj/` and its copies): the repo's test preload `tests/lib/journey-generator.ts` answers model calls in-process, `PENSMITH_TEST_CASSETTES=1` replays recorded registries, and `ANTHROPIC_API_KEY` held a placeholder that is never sent. This is the same set-up as `tests/lib/cli-env.ts:44-60`. One capture used a 5-line scratch preload (`engine-run/revise-gen.ts`) to answer the revise step.

Not read, so anything said about them is [I]: bodies of `tests/pensmith-router.test.ts`, `tests/router-table.test.ts`, `tests/router-never-redrafts.test.ts`; most of `bin/cli/add.ts`; `bin/lib/exporter.ts` beyond the humanizer seam; `bin/lib/library.ts` beyond its lock.

---

## 1. `pensmith next` today

### 1.1 There is no `--json`, and `next` executes

- `next` takes four flags only: `--dry-run --estimate --yolo --show-prompts` (`bin/cli/next.ts:27-32`) [R].
- `pensmith next --json` is refused, exit 2, stderr `pensmith next: unknown option '--json'.` (message built in `bin/lib/verbs.ts:123`) [X `e-next-json`].
- `next` does not describe the step. It routes (`routeNext`, `bin/cli/next.ts:37`), prints one line to **stderr** (`nextStepLine`, `bin/cli/next.ts:47`, format in `bin/pensmith.ts:401-404`), then **runs the verb in the same process** (`dispatchVerb`, `bin/cli/next.ts:49-56`) [R]. stdout and the exit code are the dispatched verb's.
- Bare `pensmith` and `pensmith resume` do the same (`bin/pensmith.ts:485-658`, `bin/cli/resume.ts`) [R]. `resume` also prints and deletes `HANDOFF.json`; nothing in `bin/` or `hooks/` writes that file (grep: readers only) [R].
- The only verb with a `--json` flag is `doctor` (`bin/cli/doctor.ts:15`) [R]. `status` is plain text (`bin/cli/status.ts`) [R][X].

### 1.2 What is machine-readable today

| Surface | Where | Shape |
|---|---|---|
| Router line | stderr | `pensmith next: → pensmith <verb> [n] [flags] — <why>` (`bin/pensmith.ts:401-404`). Tests parse it with a regex (`tests/journey.test.ts:84-88`). |
| Pending decision | stdout, last line, exit 3 | one JSON object (`pendingDecision`, `bin/lib/gates.ts:218-230`) |
| Intake questions | stdout, exit 3 | `{pending:'intake-questions', gate:'intake', summary, questions[], answered[], how_to_answer}` (`bin/cli/intake.ts:725-740`, `800-814`) |
| Sketch questions | stdout | `{pending:'sketch-questions', gate:'sketch', summary, questions[], how_to_answer}` (`bin/cli/sketch.ts:82-89`) |
| Write-wave events | stdout, `pensmith write` with no number | JSON lines `section_start`, `section_done`, `wave_complete` (`bin/cli/write.ts:399`, `409`, `438`) |

Everything else is prose.

### 1.3 Is there anything like a typed action already?

Three partial ones, none exposed as JSON:

1. **`RouterDecision`** (`bin/lib/router.ts:97-111`) [R]. A union: `{verb:'new'|'research'|'outline'|'compile'|'done', why}`, `{verb:'plan', n, slug, why, revise?, force?}`, `{verb:'write', n, slug, why, force?}`, `{verb:'verify', n, slug, why}`, `{verb:'status', reason:'done'|'attention', why, section?}`, `{verb:'resume', handoff}` (never returned). It names a CLI verb, not who generates, not inputs or outputs, and has no nonce.
2. **`DryRunStep`** (`bin/lib/dry-run.ts:14-25`) [R]: `{command, summary, reads[], writes[], model, network, asks?}`. This is the nearest thing to "an action with input and output paths", and `next --dry-run` prints it as text (`bin/pensmith.ts:412-438`). It is **hand-written prose per verb, not derived from the code**, and it is already out of step in places: it says `sketch` makes "thesis sketch calls" (`bin/lib/dry-run.ts:179-188`) though `bin/cli/sketch.ts` makes no model call (no `complete(` call site in it); its `plan` reads omit the dependency sections' `PLAN.md` that `plan` does read (`bin/cli/plan.ts:41-57`). Do not treat its lists as a contract.
3. **The pending-decision line** (1.2). It is close to a `gate` action already: it has a ref, options, a default and the proposal to show.

### 1.4 Captured output per project state

Exit codes: 0 OK, 1 error, 2 refused, 3 needs answer (`bin/lib/exit-codes.ts`) [R].

**(a) No `.paper`** [X `e-next`, `e-next-dry`, `e-status`]

- `status`: stdout `pensmith status: no active paper — run \`pensmith new\` to start.`, exit 2.
- `next`: stderr `pensmith next: → pensmith new — no paper has been started here`; stdout is the 10-line disclaimer, then one JSON line; exit 3. It also leaves an empty `.paper/` folder behind.

```json
{"pending":"intake-questions","gate":"intake",
 "summary":"pensmith needs the assignment prompt to start the paper.",
 "questions":[{"id":"assignment","question":"What is the assignment prompt? (paste it in full)","suggested":""}],
 "answered":[],
 "how_to_answer":"Run `pensmith new --from <file>`, or `pensmith new --answers '{\"assignment\": \"...\"}'`. ..."}
```

- `next --dry-run`: exit 0, text: `the next step is \`pensmith new\`, because no paper has been started here.` then `Reads / Writes / Model / Network / Asks` lines.

**(b) Assignment present, intake questions open** [X `p1`, scripted model]

`next` → `new`, one model call (the clarifier), exit 3 with six questions, each `{id, question, suggested, options?}`; `how_to_answer` says to run `pensmith new --answers '<JSON>'`. Without a key the same step exits 1 instead: `no LLM key configured: env var ANTHROPIC_API_KEY is not set ... This step asks the model, which needs a key, in Claude Code as well.` [X `n-new`]. While intake is open there is no `STATE.json`, so `status` still says "no active paper" [X `q2`].

**(c) After intake** [X `n-status`, `n-next`, `n-next-dry`, no key]

```
pensmith status:
  paper: <uuid>
  sections:
    (none yet)
  next: research
  why: no research has run for this paper yet
```

`next`: stderr router line `→ pensmith research — no research has run for this paper yet`, then the no-key error, exit 1. Nothing on stdout.

**(d) Outline waiting for approval** [X `p5`, `p6-*`]

`next`: stderr `→ pensmith outline — there is no outline yet — run 'pensmith outline'`; stdout one line; exit 3:

```json
{"pending":"outline-approval","gate":"outline","ref":"outline-d89bd1874e98",
 "summary":"Approve this outline of 3 section(s) and write OUTLINE.md?",
 "options":["approve","reject"],"default":"reject",
 "outline":"# Visible Islands in Planar Point Sets\n\n...| # | slug | title | depends_on | word target | assigned_sources |...",
 "how_to_answer":"Show this to the user and ask them to choose; then run `pensmith gate answer outline-d89bd1874e98 <option>` with their choice. Never choose for them."}
```

- **`status` cannot see the waiting gate.** It prints `next: outline / why: there is no outline yet`, the same as before the proposal existed [X `p6-status`]. The router does not read `.paper/gates/` (no reference in `bin/lib/router.ts`) [R]. Only `gate list` shows it [X `p6-gates`].
- Running `next` again prints the same line with the same ref and makes no model call (model-call log stayed at 4 lines) [X `p6-again`]; code `bin/cli/outline.ts:205-217`.

**(e) A section to write** [X `p9-status`, `p9-dry`, `p9`]

```
  sections:
    §1 visible-islands: planned
    §2 covering-islands: stub
    §3 open-cases: stub
  next: write §1
  why: section 1 (visible-islands) is planned and not drafted yet
```

`next --dry-run` adds `Reads: .paper/sections/01-visible-islands/PLAN.md, .paper/OUTLINE.json, .paper/LIBRARY.json` and `Writes: .../DRAFT.md, .../PLAN.md (status)`. `next` itself: stdout `pensmith write: wrote DRAFT.md to <path>`, exit 0.

**(f) A blocked section** [X `b3`, `b4-status`, `b4`, `b4-dry`]

Made by adding `(Smith, 2020)` to section 2's draft by hand, then `next` (verify).

- The failing verify: stdout `pensmith verify: wrote failed VERIFICATION.md to <path>`, **exit 2** (`bin/cli/verify.ts:256`).
- `status` after it: `next: status (attention)` / `why: section 2 (covering-islands) failed verification: RAW_CITATION "(Smith, 2020)" — rewrite each as a [@key] citation ... then run \`pensmith verify 2\``.
- **`next` in the blocked state exits 0.** It dispatches `status`, which prints the block and returns OK. The only signal is the text `status (attention)`. A consumer cannot tell "blocked" from "finished" by exit code.
- Section 3 (a stub) is not offered while section 2 is blocked: the router returns the first section that is not through (`bin/lib/router.ts:562-593`).

**(g) A repairable failure → revise gate** [X `r1`, `r2`, `r4`, `r5-status`]

Made by changing a quotation in section 1's draft. `status` → `next: verify §1` ("DRAFT.md changed since it was verified"); verify fails (exit 2) with `NOT_FOUND`; `status` → `next: plan §1 --revise`; `next` makes the revise model call and stops, exit 3:

```json
{"pending":"revise-approval","gate":"revise","ref":"revise-1-879c5d41543a",
 "summary":"Apply this remove of [@leuchtner2022] in section 1?",
 "options":["approve","reject"],"default":"reject",
 "section":1,"flagged_citekey":"leuchtner2022",
 "change":"- Leuchtner, Nicolás and Suk frame the question directly: \"...\" [@leuchtner2022, p. 1].\n+ (deleted)",
 "how_to_answer":"... `pensmith gate answer revise-1-879c5d41543a <option>` ..."}
```

`gate answer <ref> reject` → exit 2, `DRAFT.md unchanged`; after it the router says `status (attention)` and does not propose again by itself (`bin/lib/router.ts:280-451`, REVISE.json branch) [X][R].

---

## 2. The state machine

The router is one pure function over files, `resolveNextAction` (`bin/lib/router.ts:520-607`), wrapped by `routeNext` which adds the goal (`bin/cli/goal-config.ts`). It never writes. It returns **exactly one** decision. There is no project-level "phase" field: `STATE.json` holds `{$schemaVersion, paperId, createdAt, sections:[{n,slug}]}` only (`bin/lib/state.ts`; [X] file content). A section's state is the `status` in its `PLAN.md` frontmatter (`readSectionState`, `bin/lib/router.ts:139-161`), cross-checked against `VERIFICATION.json`.

### 2.1 Paper level, checked in this order

| # | Condition the router tests | Decision | Verb that moves on | What that verb writes to leave the state |
|---|---|---|---|---|
| 1 | no `STATE.json` (`router.ts:527-531`) | `new` | `pensmith new` (`--from`, `--answers`) | `PROJECT.md`, then on completion `INTAKE.json`, `INTAKE.md`, `STATE.json`, `config.toml` |
| 2 | `STATE.json` unreadable (`router.ts:532-535`) | `status (attention)` | a person | — |
| 3 | `LIBRARY.json` unreadable (`router.ts:539-542`) | `status (attention)` | a person | — |
| 4 | not researched (`researchDone`, `router.ts:205-221`: no `RESEARCH.md`, and `LIBRARY.json` v2 has no `researched_at`) | `research` | `pensmith research` (+ `gate answer`) | `LIBRARY.json` with `researched_at`, `CITATIONS.bib`, `CITATIONS.ris` |
| 5 | goal is `learning` and researched (`stopAfterResearch`, `router.ts:546-548`) | `status (done)` | `next` renders `TUTORIAL.md` (`bin/cli/next.ts:42-45`) | — |
| 6 | outline missing (`router.ts:552-554`) | `outline` | `pensmith outline` (+ `gate answer`) | `OUTLINE.json`, `OUTLINE.md`, `STATE.json` sections, a stub `PLAN.md` per section (`bin/lib/outline-store.ts:237-250`) |
| 7 | outline invalid | `status (attention)` | a person, or `outline --force` | — |
| 8 | outline has no sections | `outline` | as 6 | — |
| 9 | section walk (2.2) | first section not through | | |
| 10 | every section through → `compileDue` (`router.ts:473-513`) | `compile`, `done`, `status (done)` or `status (attention)` | see 2.3 | |

### 2.2 Section level (`router.ts:562-593`, sections in number order, first one not through decides)

| PLAN.md state | Decision | Verb | Status the verb sets |
|---|---|---|---|
| no `PLAN.md` | `plan n` | `plan` | `planned` (`bin/lib/plan-store.ts:77`) |
| unreadable | `status (attention)` | person | |
| placeholder written under `PENSMITH_NO_LLM` (`needsRealPlan`, `router.ts:168-170`) | `plan n --force` | `plan` | `planned` |
| `stub` | `plan n` | `plan` | `planned` |
| `planned` | `write n` | `write` | `writing` before the model call (`bin/cli/write.ts:261-265`), `written` after the draft is saved (`write.ts:299`) |
| `writing` | `write n` ("draft did not finish") | `write` | `written` |
| `written`, `verifying` | `verify n` | `verify` | `verified`, `failed` or `unverifiable` (`bin/cli/verify.ts:227`) |
| `verified`, `failed`, `unverifiable` | `routeRecorded` (2.2.1) | | |
| any other value | `status (attention)` | person | |

Nothing writes `verifying`: it is in the schema (`bin/lib/schemas/plan-frontmatter.ts:47`) and the router (`router.ts:189`, `581`) only [R, grep].

#### 2.2.1 `routeRecorded` (`router.ts:280-451`): a recorded verdict is only trusted while it still matches the files

| What the router finds | Decision |
|---|---|
| no `VERIFICATION.json`, or its slug differs | `verify n` |
| no `DRAFT.md` | `write n --force` |
| `DRAFT.md` sha ≠ record's `draft_sha256` | `verify n` |
| verified and checked, nothing changed | through (continue) |
| verified but `COMPILE-REFUSAL.json` names it; or `draft_hash`, assigned sources, `ACKNOWLEDGEMENTS.json` or `verifier_version` changed | `verify n` |
| record has `checked:false`: placeholder draft and no model | `status (attention)`; placeholder or empty draft with a model | `write n --force` |
| `unverifiable` | through, with a WARN in `why` |
| failed with FABRICATED, MIS-CITED, quote NOT_FOUND or RETRACTED | `plan n --revise`, unless `REVISE.json` says the last revise changed nothing → `status (attention)` |
| failed, every blocker UNRESOLVED | `verify n` again if it can still help (network mode changed, retry allowed), else `status (attention)` |
| failed for anything else (RAW_CITATION, UNPARSEABLE), or no blocking verdict | `status (attention)`. The router never redrafts a failed section by itself. |

### 2.3 After the sections (`compileDue`, `router.ts:473-513`)

| Condition | Decision | Verb | Writes |
|---|---|---|---|
| no `.paper/DRAFT.md`, no or invalid `COMPILE-MANIFEST.json`, or section set, draft, verification or bib hashes differ from the manifest | `compile` | `pensmith compile` | `.paper/DRAFT.md`, `COMPILE-REPORT.md`, `COMPILE-MANIFEST.json`, or `COMPILE-REFUSAL.json` (`bin/lib/compile.ts`) |
| `DRAFT.md` sha ≠ manifest | `status (attention)` ("edited after compile") | person | |
| no `EXPORT.json` / `FINAL.md`, or they do not match | `done` | `pensmith done` (+ `gate answer`) | export folder, `.paper/VERIFICATION.md`, `FINAL.md`, `EXPORT.json` |
| all match | `status (done)` | — | |

### 2.4 Verbs outside the router

`add`, `ack`, `sketch`, `gate`, `list`, `open`, `doctor`, `status` are never a router decision (`bin/lib/verbs.ts`: 18 verbs; aliases `intake→new`, `export→done`). There is no `submit`, `revise`, `humanize` or `score` verb [R].

---

## 3. Gates

### 3.1 The gate table (`GATE_VERBS`, `bin/lib/gates.ts:29-35`)

| Gate (file id) | Owning verb | `pending` name | Options / default | Binding (what the approval is tied to) | Payload kept | What `--yolo` does |
|---|---|---|---|---|---|---|
| `research-scope` | `research` | `research-scope` | scope labels / first (`bin/cli/research.ts:184-195`) | `{intake_sha256}` (`research.ts:86-88`, `287`) | `{scopes}` | takes the first scope (`research.ts:359-362`) |
| `research-candidates` | `research` | `research-candidates` | citekeys, `multiple` / those the evaluator kept, or none (`research.ts:425-437`) | `{intake_sha256}` | `{candidates, evaluated, kept_none?, scope}` | keeps what the evaluator kept; if it kept none or gave no usable answer, adds nothing and research is not marked done (`research.ts:406-409`) |
| `outline` | `outline` | `outline-approval` | `approve`/`reject`, default `reject` (`bin/cli/outline.ts:87-98`) | `{intake_sha256, outline_json_sha256, outline_md_sha256}` (`outline.ts:72-78`) | `{proposal}` | approves (`outline.ts:314`) |
| `revise` (`revise-<n>`) | `plan` | `revise-approval` | `approve`/`reject`, default `reject` | `{draft_sha256, verification_sha256}`; the second is the hash of `VERIFICATION.md` (`bin/lib/revise.ts:909`) | `{proposal}` | applies the model's change to `DRAFT.md` unasked, up to 3 attempts (`revise.ts:983`, `1002`) |
| `export` | `done` | `export-confirmation` | `export`/`cancel`, default `cancel` (`bin/cli/done.ts:945-956`) | `{draft_sha256, bib_sha256, format, raw, staged_sha256}` (`done.ts:808`, `953`) | the audit | skips the confirmation only (`done.ts:937`) |

### 3.2 How an approval is asked for and recorded

1. The verb does its work first (including any model call) and validates the result.
2. If stdin and the verb's output stream are terminals (`canAskInTerminal`, `bin/lib/prompts.ts:79-81`; outline, research, intake and revise test `process.stdout`, done, add and sketch test `process.stderr`), it asks there and applies the answer in the same run. No record is kept.
3. Otherwise it keeps the proposal with `openGate` (`bin/lib/gates.ts:124-143`), prints a note on stderr and the JSON line on stdout, and sets exit 3 (`stopForAnswer`, `gates.ts:236-246`).
4. `pensmith gate answer <ref> <option>` (`bin/cli/gate.ts:60-84`): finds the record by ref (exit 2 if none), checks the option is one the record offers (`parseAnswer`, `gates.ts:184-196`), writes `answer:{options, answered_at}` into the record (`answerGate`, `gates.ts:199-201`), then **runs the owning verb again** with the kept `args` (`gate.ts:83`). The verb reads the answer, applies the kept payload and deletes the record (`closeGate`).
5. `pensmith gate list` prints each waiting record as the same JSON line (`gate.ts:48-57`).

### 3.3 Where the record lives and what it holds

- `.paper/gates/<id>.json`, one file per gate id, so one waiting decision per gate (per section for `revise`) (`gateId`, `gates.ts:119`; `paperGatesDir` in `bin/lib/paths.ts`).
- Schema `GateRecordSchema` (`gates.ts:69-95`): `$schemaVersion, gate, id, ref, args, summary, options, multiple, default, created_at, binding, payload, shown?, answer?`. A real record: [X] `engine-run/proj-revise/.paper/gates/revise-1.json`.
- **The record is deleted once applied.** After approval nothing on disk says an approval was given, by whom, or when: `.paper/gates/` is empty [X `p4`, `p7`], and `SESSION.log` after two approvals through `gate answer` (and, in the copy, one through `--yolo`) holds only `runtime.*`, `state.*` and `global-library.register` events [X `proj`, `proj-yolo`]. An answered-but-not-yet-applied record is the only form the answer ever takes.

### 3.4 What binds a record to the thing approved

- `ref = <id>-<first 12 hex of sha256(JSON{id, created_at, binding, payload})>` (`gates.ts:124-143`). It names one proposal; it is not a secret and `gate list` prints it.
- `binding` is a map of file hashes taken when the gate opened. `gateStillApplies` (`gates.ts:178-180`) requires every key to be equal now (missing file = `null`).
- When the binding no longer holds the verb drops the record and says so (`outline.ts:219-222`); an answer to a dropped proposal is not treated as a request for a new paid one (`outline.ts:223-224`).
- What the person is shown is rendered from the payload that an approval applies (`gates.ts:210-217` comment; `revise.ts:915-920` shows passages from the draft, never the model's own excerpt).

### 3.5 Exactly how `--yolo` is detected, and what it settles

- Detection is argv only. It is a citty boolean on the root (`ROOT_ARGS`, `bin/pensmith.ts:211-217`) and on each verb, merged into the dispatched verb's args (`dispatchVerb`, `pensmith.ts:159-196`); verbs test `args.yolo === true`. **Nothing distinguishes a flag the user typed from one Claude added.** The only guard is a sentence in the skill ("Only add `--yolo` if the user typed it", `plugin/skills/pensmith/SKILL.md:124`).
- It settles the five gates above and sketch's thesis confirm (`bin/cli/sketch.ts:107`). For `add` it only stops the remap question from being asked; nothing is remapped without `--remap` (`bin/cli/add.ts:296-302`; `YOLO_HELP_ALL_COMMANDS`, `gates.ts:61-62`).
- It never settles: the export blocking checks (`done.ts:729`, `885-886`), GPTZero consent (`bin/lib/honesty.ts:272`), a retraction acknowledgement (`bin/cli/ack.ts:14`).
- **With an unanswered kept gate, `--yolo` does not approve the kept proposal.** It discards it, asks the model for a new one and approves that one (`outline.ts:209`, `220`; `research.ts:296`, `337`; `revise.ts:958`). [X `y1`]: `next --yolo` on the waiting outline made a second `outline` model call (line 5 of `engine-run/out/model-calls.jsonl`) and wrote the outline, exit 0. So yolo approves text no person was shown.
- A `--yolo` run is refused up front (exit 2) if its cost estimate is over half the paper's cap (`pensmith.ts:303-312`, `566-574`).
- `compile --yolo` is accepted and does nothing: `yolo` is declared on `RunCompileOpts` (`bin/lib/compile.ts:131`) and not read anywhere else in that file [R, grep].

### 3.6 Approval-like things outside the gate table

| Thing | How asked | Where kept | Answered by |
|---|---|---|---|
| Intake questions | exit 3, `gate:'intake'` | `.paper/INTAKE.pending.json` (`bin/cli/intake.ts:17`) | `pensmith new --answers`, not `gate answer` |
| Sketch questions | pending JSON, `gate:'sketch'` (`sketch.ts:82-89`); tells Claude to "talk these questions through with the user" | nothing | `pensmith new --thesis` |
| Add remap | terminal confirm only; with no terminal the answer is no (`add.ts:296-303`) | nothing | `--remap` |
| GPTZero consent | terminal only | `config.toml` (`honesty.ts:11`) | — |
| Retraction acknowledgement | `pensmith ack <n> <citekey> --reason` | `sections/<N>/ACKNOWLEDGEMENTS.json`, bound to the citekey and the hash of the work's DOI (`ack.ts:1-14`) | the command itself |

`ack` covers RETRACTED only (`ack.ts:28`). The per-claim acknowledgement bound to a claim's text hash (owner decision 2026-11-25) is not in the code: Pass 2 is advisory and never changes a status (`bin/lib/verify/pass2.ts:157`, `207`).

---

## 4. Deterministic and generative verbs

One entry point for every model call: `complete()` (`bin/lib/anthropic.ts:231-314`). `completeChecked()` (`bin/lib/structured-call.ts:23-41`) wraps it with a schema, a list of problem checks and one repair round, and returns `{value}`, `{problems}` or `{placeholder}`. Grep for `complete(` and `completeChecked(` finds exactly the nine call sites below [R].

### 4.1 Generative verbs

| Verb | Call site | Prompt template | Reads | Writes | What checks the output before anything reaches `.paper/` |
|---|---|---|---|---|---|
| `new` | `bin/cli/intake.ts:460` `complete`, role `intake` | `intake-clarifier` | the assignment (redacted) | only *suggested answers* inside `INTAKE.pending.json`; the intake itself is the user's answers | `ClarifierSchema` via `checkModelJson` (`intake.ts:469`). Skipped when every answer is given (`intake.ts:763-764`) |
| `research` (scope) | `bin/cli/research.ts:109` `complete`, role `research` | `topic-disambiguator` | intake topic | nothing directly; picks the search scope | `ScopesSchema.safeParse`, falls back to one scope |
| `research` (screen) | `bin/lib/research-orchestrator.ts:199` `completeChecked`, role `evaluate` | `source-evaluator` | registry candidates | `LIBRARY.json`, `CITATIONS.bib/.ris` through `updateLibrary`, after the candidates gate | `EvaluationSchema` + `evaluationProblems`; the model only votes on candidates the registries returned |
| `outline` | `bin/cli/outline.ts:290` `completeChecked`, role `outline` | `outline-author` | `INTAKE.json`, `PROJECT.md`, `LIBRARY.json` | `OUTLINE.json`, `OUTLINE.md`, `STATE.json` sections, stub `PLAN.md`s, after the gate | `ProposedOutlineSchema` + `outlineProblems`; re-checked in `decide()` when the answer is applied (`outline.ts:330-349`) |
| `plan n` | `bin/cli/plan.ts:211` `completeChecked`, role `plan` | `section-planner` | outline entry, intake, whole library, briefs of `depends_on` sections' `PLAN.md` (`plan.ts:41-57`) | `sections/<N>/PLAN.md` (`plan.ts:235`) | `SectionPlanSchema` + `planProblems(plan, libraryKeys)` |
| `write n` | `bin/cli/write.ts:268` `completeChecked`, role `write` | `section-drafter` (the whole input is the **system** prompt, `write.ts:254`; the user turn is one line) | own `PLAN.md`, outline entry, the library records of its assigned sources only (`write.ts:161-190`) | `DRAFT.md` (+ `.bak`), `PLAN.md` status (`write.ts:287-299`) | `SectionDraftSchema` + `draftProblems(d, sourceKeys)` (`bin/lib/drafter-input.ts`): empty, keys outside the assigned sources, no citation, raw citations, web links, pensmith marks, metadata blocks. `assertDrafterInput` refuses an input holding a source the plan does not assign |
| `plan n --revise` | `bin/lib/revise-swap.ts:87` `complete`, role `revise` | `revise-swap` | `VERIFICATION.md`, `DRAFT.md`, `PLAN.md`, `CITATIONS.bib` | `DRAFT.md`, `PLAN.md` hash reset, `REVISE.json`, after the gate | `ReviseSwapSchema`, replacement must be an assigned source, and the patch is built mechanically from the draft (`bin/lib/revise.ts:805-1025`) |
| `verify n` | `bin/lib/verify/pass2.ts:207`, `pass4.ts:402` `complete`, role `verify` | `claim-support`, `orphan-label` | draft sentences, source text | advisory tables inside `VERIFICATION.json/.md` | Advisory only. A failure or no key gives UNCLEAR. They never change `status`. Verdicts that block are computed without a model |
| `done` | Pass 4 over the whole paper (`bin/cli/done.ts:841`) | `orphan-label` | compiled draft | advisory part of the audit | as `verify` |

Prompt templates are files in `templates/prompts/`, each pinned by SHA-256 in `EXPECTED_PROMPT_HASHES`; `loadPrompt` refuses a file whose hash differs (`bin/lib/prompt-loader.ts:64-78`, `140-160`). Editing a template for Phase 2 means re-pinning there and in `tests/repo-files.test.ts`.

### 4.2 Deterministic verbs (no model call)

`status`, `list`, `open`, `doctor`, `gate` (taking the answer), `ack`, `add`, `sketch`, `compile`, the routing in `next`/`resume`, and every blocking verdict in `verify` and `done`. `compile` has a smoother seam that is not wired (`bin/cli/compile.ts:14`, `97`). The humanizer never runs in `done` [R, exporter seam], GPTZero only with a key and consent, plagiarism through DuckDuckGo.

### 4.3 Key handling

Every generative verb asks `keyMissing()` first and stops with `refuseNoKey` (exit 1) before any work (`bin/lib/anthropic.ts:145-160`; call sites `outline.ts:278`, `research.ts:321`, `plan.ts:123`, `162`, `write.ts:350`, `intake.ts:763`). `verify` and `done` do not refuse; their advisory passes degrade. `PENSMITH_NO_LLM=1` makes `complete()` return a placeholder (`anthropic.ts:234-241`) which is written to disk marked `placeholder: true`, and which the router later treats as "not a plan" or "not a draft" (`router.ts:168-170`).

---

## 5. Section-as-phase isolation in code

### 5.1 The folder

`.paper/sections/<NN>-<slug>/` holds `PLAN.md`, `DRAFT.md` (+ `DRAFT.md.bak`), `VERIFICATION.json`, `VERIFICATION.md`, `ACKNOWLEDGEMENTS.json`, `REVISE.json`, `RESEARCH.md` (`bin/lib/paths.ts`, section path helpers). The folder name comes from the `dir` recorded in `OUTLINE.json`, so a renumbering keeps the folder. A section verb is refused for a number or slug the outline does not register; it never makes a folder up (`tests/section-isolation.test.ts:77`, `90`).

### 5.2 What a section-level step may read and write (from the code, not from a guard)

| Step | Reads outside its folder | Reads in other sections | Writes |
|---|---|---|---|
| `plan n` | `OUTLINE.json`, `INTAKE.json`, **all** of `LIBRARY.json` | the brief (first 2000 chars) of each `depends_on` section's `PLAN.md` | own `PLAN.md` |
| `write n` | `OUTLINE.json` (its entry, paper title, thesis), library records of its assigned sources, style profile | none | own `DRAFT.md`, `.bak`, `PLAN.md` status |
| `verify n` | `.paper/CITATIONS.bib`, registries, open-access PDFs | none | own `VERIFICATION.json/.md`, `PLAN.md` status and `verified_against_draft_hash` |
| `plan n --revise` | `CITATIONS.bib`, `LIBRARY.json` (`bin/lib/revise.ts:482-487`) | none | own `DRAFT.md`, `PLAN.md`, `REVISE.json`, and `.paper/gates/revise-<n>.json` |
| `ack n` | `CITATIONS.bib` | none | own `ACKNOWLEDGEMENTS.json` |
| `compile` | every section's `PLAN.md`, `DRAFT.md`, `VERIFICATION.json` | (reads all) | **nothing in a section folder**; only paper-level files |

All section verbs also append to the shared `.paper/SESSION.log` and (model calls) `.paper/COSTS.jsonl`.

### 5.3 How the isolation is enforced today

- By the path helpers and by which paths each verb's code happens to use. **There is no write guard**: no allow-list of paths per step, no `.paper/work/` area (no such path in `bin/lib/paths.ts`), no PreToolUse hook (`plugin/hooks/hooks.json` has SessionStart only).
- By a test: re-doing section 3 of 5 (verify, plan --revise, write --force, verify) changes no file outside section 3 (`tests/section-isolation.test.ts:130`).
- The drafter's input is closed: `DrafterInputSchema` is strict and `assertDrafterInput` refuses a source that is not assigned (`bin/lib/drafter-input.ts`). This is the per-§7.6 "drafter only sees its mapped sources" rule, and it holds because the CLI builds the prompt. A subagent with a Read tool is not bound by it.
- All reads and writes go through `bin/lib/atomic-write.ts`, which refuses any path that leaves `.paper/` through a link (`PaperLinkError`, exit 2).

---

## 6. Locks, atomic writes, and what two concurrent actors must respect

### 6.1 Locks (`bin/lib/lock.ts`)

`withLock(resource, fn)` uses proper-lockfile on a stub file in the user's data folder (`pensmithLockDir()`), named by the first 12 hex of the sha256 of the resource's canonical path. Stale after 45 s, gives up after 60 s. **No lock file is ever inside `.paper/`** [X: `engine-run/home/data/pensmith/locks/`]. A subagent editing files with Write cannot see or take these locks.

| Locked | Where |
|---|---|
| `STATE.json`, every read and write, including `loadState` | `bin/lib/state.ts:172`, `229`, `270`, `302` |
| `LIBRARY.json` update | `bin/lib/library.ts:190` |
| whole compile (`.paper/.compile.lock` as the resource name) | `bin/lib/compile.ts:366` |
| `PLAN.md`, for revise's hash reset and add's remap only | `bin/lib/revise.ts:709`, `bin/cli/add.ts:209` |
| global library, runtime, style profile, layout migration | their own modules |

**Not locked:** `plan`, `write` and `verify` writing a section's files; `updatePlanFrontmatter` (read, change, atomic write, `bin/lib/plan-status.ts:36-49`); gate records (`gates.ts:128`, `200`); `VERIFICATION.json` (`bin/lib/verify/verification-record.ts:273-274`). Two actors on one section race with last-writer-wins.

The cost-cap check is serialised by an **in-process** semaphore (`bin/lib/budget.ts:320-323`), so two CLI processes can both pass the cap.

### 6.2 Atomic writes (`bin/lib/atomic-write.ts`)

- `atomicWriteFile`: temp file `<target>.<12 hex>.tmp` opened `wx`, fsync, rename, fsync of the folder. A reader sees the old or the new file, never half.
- `atomicAppendFile` (O_APPEND, O_NOFOLLOW inside `.paper/`) for `SESSION.log` and `COSTS.jsonl`: one line per append.
- It is the only module allowed to call the fs write and read APIs (an ESLint rule), and it refuses every write in a dry run (`assertWritable`).
- Multi-file updates are not transactions: `verify` writes `VERIFICATION.json`, then `VERIFICATION.md`, then `PLAN.md`; `write` writes `DRAFT.md`, then `PLAN.md`. A crash between them is healed by the router's hash checks (2.2.1), not by a lock.

### 6.3 Other things a second actor must know

- **Hashes are the real consistency check.** Any byte change to `DRAFT.md` after verify sends the section back to `verify` (`draft_sha256`), and after compile to `status (attention)`. A subagent that "tidies" a verified draft invalidates it. [X `r1-status`]
- **Reads have side effects.** `status` and the SessionStart hook call the router, which takes the `STATE.json` lock (`state.ts:229`) and appends `state.load` events to `SESSION.log` [X]. The hook gives the router 3 s (`hooks/session-context.ts:20`).
- **`next` in an empty folder creates `.paper/`** before intake has anything to keep [X `e-next`].
- `projectRoot()` picks the nearest `.paper/` at or above the working folder and caches it per cwd (`bin/lib/paths.ts`): a subagent started in another folder addresses another paper, or none.
- One waiting decision per gate id: a second proposal for the same gate overwrites the first record.
- `write` with no number runs sections in parallel inside one process (`bin/lib/write-orchestrator.ts`, `--max-parallel`), in dependency waves from `bin/lib/scheduler.ts` (pure Kahn layering). `next` never uses it: the router offers one section at a time.

---

## 7. What assumes the CLI is the generator, and would break when generation moves out

1. **`next` runs the step.** There is no "describe the next step and stop" mode except `--dry-run`, which is prose (`bin/cli/next.ts:49-56`, `bin/lib/dry-run.ts`). Phase 2's `next --json` is a new behaviour, not a new output format of the old one.
2. **Every generative verb refuses without a key, before any work** (4.3), and the message says so on purpose: "needs a key, in Claude Code as well" (`bin/lib/runtime.ts:118`). No verb can accept a finished artifact instead of making it: there is no `submit` verb and no "validate this file" entry (`bin/lib/verbs.ts`).
3. **Validators are closed over the call.** `planProblems`, `draftProblems`, `outlineProblems`, `evaluationProblems` are passed as `problemsOf` into `completeChecked`, and the repair round is a second model turn in the same call (`bin/lib/structured-call.ts:23-41`). They are plain functions and reusable, but today nothing calls them on text that came from a file. The answer shape they check is the JSON schema (`{draft, gaps}`, `{brief, voice, claims, assigned_sources}`), not a Markdown file: a subagent that writes `DRAFT.md` directly skips the schema layer.
4. **The prompt is assembled in memory and sent as a system prompt** (`write.ts:254`, `outline.ts:282`, `plan.ts:201`). It is never written to disk, so today there is nothing to hand a subagent as its input. The drafter's "sees only its assigned sources" rule exists only inside that assembly (5.3).
5. **Section status is driven by the CLI's own call.** `planned → writing` is set just before the model call and `written` just after the save (`write.ts:261-265`, `299`); `verified_against_draft_hash` and `draft_sha256` are taken by verify from the file the CLI just read. With an outside writer there is no moment at which the engine knows a draft has "arrived" except a new verb that takes it in.
6. **Placeholder logic keys off `PENSMITH_NO_LLM`** (`anthropic.ts:234-241`, `router.ts:168-170`, `write.ts:236`). "No key in Tier 1" must not be mapped onto it: that mode writes placeholder artifacts to disk and the router then asks for `plan --force` / `write --force`.
7. **`gate answer` re-runs the owning verb** (`gate.ts:83`). When the kept proposal no longer applies, that verb goes on to make a new model call (`outline.ts:219-225` then `278-290`; `research.ts:305`, `354`). Out of process, "finish the verb" would have to become "emit a new generate action".
8. **`--yolo` regenerates before approving** (3.5), and under revise loops the model up to three times inside one verb (`revise.ts:983-1002`). Both are in-process generate-and-apply loops.
9. **Nothing proves who answered or who typed `--yolo`.** `gate answer` takes any caller (`gate.ts:60-84`); the ref is printed by `gate list`; the record vanishes once applied (3.3). The "captured from real user answers" and `model_attested` ideas have no place to be stored today: `GateRecordSchema.answer` is `{options, answered_at}` only (`gates.ts:69-95`).
10. **No check for Claude Code.** `CLAUDECODE` and `CLAUDE_PLUGIN_ROOT` appear nowhere in `bin/` or `hooks/` (grep) [R]. The planned refusal of generative verbs inside Claude Code has nothing to build on yet.
11. **Cost accounting assumes the CLI pays.** `complete()` records each call in `COSTS.jsonl`; the yolo pre-flight and `--estimate` project spend (`pensmith.ts:303-312`, `566-574`). In Tier 1 there are no priced calls, so these either go quiet or need a rule.
12. **Advisory passes inside `verify` and `done` call the model** (`pass2.ts:207`, `pass4.ts:402`, `done.ts:841`). They degrade to UNCLEAR without a key, so `verify` still works with no key, but the "claim support" result would then always be UNCLEAR in Tier 1 unless those two judgements also become actions. [I] With a key present in the environment, `verify` run inside Claude Code would still send those two judgements to the provider, which the Phase 2 exit criterion (zero calls to `api.anthropic.com`) forbids. Not run.
13. **The router's output is one sequential step.** It cannot say "sections 2 and 3 are both ready to write" (2.2), and it does not show a waiting gate (1.4 d). An action stream that hands several subagents work at once needs more than `RouterDecision` carries.
14. **Blocked and finished look alike to a caller**: both end in `status`, exit 0 (1.4 f).
15. **`revise` reads `VERIFICATION.md`** and binds its gate to that file's hash (`revise.ts:859-864`, `909`), while the router and compile trust `VERIFICATION.json`. An actor that rewrites the `.md` (it is the human-readable one) silently drops a waiting revise approval.
16. **Tests install the model in-process** (`_setGeneratorForTest`, `anthropic.ts:122`; preload modules in `tests/lib/`). The journey test (`tests/journey.test.ts`) drives bare `pensmith` and reads the router line from stderr. `tests/tier-contract.test.ts:1-9` says the action-trace equivalence "arrives with the action stream": it is not there yet.

---

## 8. What Phase 2 names that does not exist yet (checked by grep and by running)

| Phase 2 item (`docs/audit/2026-11-24/REPORT.md:187-217`) | Today |
|---|---|
| `next --json` typed actions (run, agent, gate, ack, converse, stop) with paths and a nonce | no flag; `RouterDecision` + `DryRunStep` + pending JSON are the raw material (1.3) |
| `pensmith submit` running the shared validators | no verb; validators exist as functions (7.3) |
| `.paper/work/` as the only model-writable area, guard-write hook | no path, no PreToolUse hook (5.3) |
| Gate capture hook, `model_attested` fallback | no PostToolUse hook; no field for provenance (7.9) |
| `--yolo` only if the user typed it | a sentence in the skill (3.5) |
| CLI refuses generative verbs when `CLAUDECODE=1` | no reference to the variable (7.10) |
| SessionStart(compact) injects the next step | **exists**: matcher `startup|resume|compact` (`plugin/hooks/hooks.json`), text from `describeNextStep` (`hooks/session-context.ts:45`, `93-104`) |
| `skills/pensmith/reference/*.md` replacing `workflows/*.md` | 18 files still in `workflows/`; the skill is one `SKILL.md` |
| Tier-2 runner consuming the same actions | Tier 2 today is the verbs calling `complete()` directly |
| Trace-equivalence test | not written (`tests/tier-contract.test.ts:1-9`) |
| `EGRESS.log` (exit criterion 2, `REPORT.md:211`) | no such log: no `EGRESS` in `bin/` or `hooks/` (grep). All egress goes through `bin/lib/http.ts`, and model calls through the provider SDK inside `complete()`, so there are two places a log would hook [I for the second] |
