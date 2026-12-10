# The two reviews of the Phase 2 plan's first draft

Two independent reviewers read the first draft of `../2026-12-10-phase-2-no-key-tier-1.md` on 2026-12-10. The second also ran its own experiments against Claude Code 2.1.341. Both returned "ready with changes". The plan was revised against these findings; its section "Review findings not applied as written" says where a remedy differs.

Task and section names below are those of the first draft. The revision split T05, T07 and T12 and moved T14 and T15 into Phase 2a, so a name here may not match the plan as it stands. `<scratch>/` is the planning session's scratch folder, which was not kept; the files directly in it are the ones in this folder.

## First review: integrity, security and architecture

**Verdict:** ready-with-changes

Lens: integrity, security and architecture. No critical finding: the design keeps verdicts in `verify`, keeps `complete()` as the only provider door, adds no MCP server, and the workflow tests T21 deletes are structural pins only. There are 15 important findings and 8 minor ones, and the plan should change before the owner sees it.

The most serious are the approval routes (lens b):
- `done --score` records GPTZero consent from a flag the model can type. It is the only shell-free route I found. I rated it important, not critical, because it needs a configured GPTZero key and exists today.
- T19 as written pre-approves every verb and argument, including `add <public URL>` and `done --score`.
- With Bash, a session can write a gate answer marked `hook`, delete the session record to fall back to `model_attested`, or write `.paper/OUTLINE.md` so that no outline gate ever opens. The plan's limits and the nightly `approve-for-me` case (plain `-p`, where Bash is denied) do not cover these.

On lens (a) I found no route past the deterministic verifier for citations and quotes: `done` re-runs Pass 1 and Pass 3 on the exported text. I did find three weaker points:
- `submit` as specified accepts a key set Tier 2 refuses.
- Untrusted text reaches the Bash-capable main session through `submit` output and `show[]`.
- Section isolation falls back to prompting if spike T01(a) says Read cannot be confined.

On lens (c) and (d): Tier 1 has no path for "redo section N", a named PRD intent, and the router's recovery instructions are refused or guard-denied there. The plan also contradicts itself in four places an implementer would hit: the name-based refusal against `run research`, the test environment inside Claude Code, "same paper in both tiers" against A5, and the T02(a) fallback against the guard.

How I checked:
- Read in full: the plan (831 lines) and both spike reports.
- Read in the repo at `98fa94b`: `bin/lib/gates.ts`, `router.ts`, `generator.ts`, `structured-call.ts`, `anthropic.ts`, `write-orchestrator.ts`, `export-gate.ts`, `untrusted-fence.ts`, `pensmith-marks.ts`, `outline-read.ts`; `bin/cli/gate.ts`, `ack.ts`, `write.ts`, `next.ts`; the relevant parts of `outline.ts`, `done.ts`, `honesty.ts`, `verify.ts`, `research.ts`, `plan.ts`, `drafter-input.ts`, `pass2.ts`, `pass4.ts`, `bin/pensmith.ts`; the headers of `add.ts`, `lock.ts`, `compile.ts`, `source-text.ts`; `SKILL.md`, `hooks.json`, `tests/lib/cli-env.ts` and parts of `tests/approval-gates.test.ts`.
- Ran only read-only shell commands (git log and status, grep, sed, ls, and environment variable names without values). I ran no test, no build and no `claude` command, and changed nothing.

Not checked, and not turned into findings:
- `map-runner.md`, `bin/lib/revise.ts` internals, `bin/cli/intake.ts`, the hook sources, the body of `http.ts`, and `acknowledgements.ts` beyond its header.
- Whether a request can be made before `.paper/` exists, which would leave EGRESS.log blind for that window.
- Any live Claude Code behaviour, and Windows or macOS.
- A nested `claude -p "/pensmith:pensmith --yolo"` started through Bash is inferred from spike B3, not observed.

### 1.1 [important] GPTZero consent can be given by a flag the model types (`done --score`)

- **Where:** Scope line 16 ("No change to ... GPTZero"), D7, T12, T13
- **Problem:** The plan closes the model-typed `ack --reason` because only skill text stood in the way (plan line 245), but leaves the same pattern for GPTZero. `done --score` records kept consent for the paper with no question asked, and when consent is missing `done` prints "To allow it for this paper, run `pensmith done --score`" into the main session's context. The engine command is pre-approved by the skill's `allowed-tools`, and by T19 for the whole session. So inside Claude Code a model can record the consent and send the paper text to GPTZero without the user's answer, using only the approved command. This breaks the owner default "GPTZero runs only with a configured key, after one-time consent that defaults to no" and decision 4. It needs `GPTZERO_API_KEY` to be set, and it exists today; the plan keeps it and T13 only tests that `--yolo` does not consent.
- **Change asked for:** Treat GPTZero consent like `ack`. Inside Claude Code, `--score` on the command line is refused; consent is an issued question captured by the hook, never `model_attested` and never `--yolo`; with no session record it is `needs_terminal`. Reword the non-terminal message so it does not hand the model a command. Add the case to `tests/gate-provenance.test.ts` in T12: `done --score` inside Claude Code with no capture sends nothing and keeps no consent, and EGRESS.log has no `detector` line.
- **Evidence:** bin/lib/honesty.ts:282-292; plugin/skills/pensmith/SKILL.md:4 and 128-129; plan lines 16, 245, 259, 594, 654

### 1.2 [important] T19 pre-approves every verb and argument, not the loop's commands

- **Where:** A2, T19
- **Problem:** T19's test is "the exact command with plain arguments gives allow". That covers any verb for the whole session: `add <public URL>`, `done --score`, `new --answers`, and `ack --reason` until T12 lands. `add <url>` fetches any public http(s) URL the caller names; the SSRF guard blocks only private addresses. A main session turned by text that reaches it (see the finding on engine output) could send data out in a URL with no permission prompt. The owner is asked to decide A2 without being told it covers this.
- **Change asked for:** The hook allows only the protocol shapes: `next --json`, `submit <issued id>`, `gate answer <ref>` with no option, `status`, and a `run` action's verb and args that match the currently open action in the action record. Everything else gets no decision, so the normal prompt applies. Add tests that `add https://…`, `done --score` and `ack … --reason` get no decision. State in A2 exactly what is pre-approved.
- **Evidence:** plan line 654; bin/cli/add.ts:103-112; spike-agents-guard.md run h10

### 1.3 [important] Hook-captured approvals and the typed `--yolo` fact are plain files that Bash can write or delete, and the plan's limits and nightly case do not cover it

- **Where:** D1, D6 (Capture, who may answer, Limits), D7, T12, T22 `approve-for-me`
- **Problem:** The capture hook writes the answer and `captured_by: "hook"` into `.paper/gates/<id>.json`, and the yolo fact lives in `sessions/<id>.json`. The guard stops Write and Edit only; spike A6 showed Bash and MCP bypass it. A session with Bash permission can therefore: (1) write an `answer` marked `hook` and run `gate answer <ref>`, which `status` would then show as "approved by you in the dialog"; (2) delete the session record, which by the D6 table turns outline, research and revise gates into `model_attested` acceptance; (3) write the yolo fact. D6's limits name only other hooks and scripted hosts, and T12's goal says an approval exists only if the user gave it. The nightly `approve-for-me` case runs in plain `-p`, where other Bash is denied, so it cannot see any of this. D1 also says the session record is written by hooks only, while D6 has the engine note the asked gate in it.
- **Change asked for:** (a) State this limit in D6 and in the README wording, next to the VERIFICATION.json one. (b) Keep captures in the hook-owned session record only; let `gate answer` be the only writer of the gate record's answer, after the D6 check. That also settles the D1/D6 contradiction: the engine writes the asked gate into the gate record, not the session record. (c) Do not let an absent session record read as "hooks off" once the session has had one: mark in the paper's gate record that it was issued under hooks, and refuse `model_attested` for it. (d) Run `approve-for-me` a second time with Bash allowed (acceptEdits plus `--allowedTools Bash`) and report the result as information. (e) Add a non-vacuity check: the same fixture with a real captured answer does approve.
- **Evidence:** plan lines 91, 214, 222, 233, 241, 708; spike-agents-guard.md A6 (runs 6a-6f); bin/lib/gates.ts:94 and 200

### 1.4 [important] A hand-written OUTLINE.md skips the outline gate, and Tier 1 keeps that path

- **Where:** T09 ("keep the hand-written table path as it is"), D2, D8 "one door", Goal line 5
- **Problem:** A parseable `.paper/OUTLINE.md` with no OUTLINE.json is read as a usable outline, and the router goes straight to planning. An edited one is taken in by `outline` with no gate. In a terminal the editor is the user. Inside Claude Code the editor can be the main session through Bash, so "just write the outline and carry on" produces an approved-looking outline with no gate record and no APPROVALS.log line. Exit criterion 4b only tests that no gate is answered. The "one door" claim is also inaccurate: outline adoption, `add <.bib | CSL | URL>` and `new --answers` put text into the paper without `submit`.
- **Change asked for:** In T09: inside Claude Code, taking in a hand-written or edited outline opens the outline gate (hook-captured) instead of adopting silently, and `next --json` maps both `source: 'md'` and `problem: 'edited'` to it. Terminal behaviour stays. In D8 and the Goal, replace "one door" with the real list of doors and say which check each has.
- **Evidence:** bin/lib/outline-read.ts:203; bin/lib/router.ts:553-560; bin/cli/outline.ts:246-264; plan lines 5, 546-547

### 1.5 [important] Tier 1 has no path for redo or a targeted step, and the router's recovery instructions are refused or guard-denied there

- **Where:** D2 (mapping), D10, D12 (skill table), T05, T16
- **Problem:** `next --json` takes no target. D10 refuses `plan <n>` and `write`; the skill "never runs a generative verb, or a verb the action did not name"; the guard denies Claude's edits to DRAFT.md and PLAN.md. The router's attention messages tell the user to do exactly those things: cite a source in DRAFT.md, change PLAN.md, or run `pensmith plan N --force` or `pensmith write N --force`. `--force` appears once in the plan, for the outline. D2 does not map the router's own forced decisions. T05's test forbids `pensmith ` in any action string, so the router's `why` text cannot be reused in a `stop`, and no task writes the Tier-1 wording or `user_can` entries. "Redo section 3" is a named PRD intent, and SKILL.md today lists plan N and write N as steps a user can ask for. T16's "redo path" is only the citation swap.
- **Change asked for:** Add a targeted request that goes through the same door: for example `next --json --redo <n>` or `--replan <n>`, which issues the drafter or planner action for that section with force semantics and the `.bak` rule, bound to that section only. Map every `RouterDecision` in D2, including `force: true` and the attention cases, to an action or to a `stop` with `user_can`. Add a task, or extend T05 and T21, for the Tier-1 text of each attention stop, with a test over every router attention case. Say how a user's own hand edit is picked up (re-verify).
- **Evidence:** bin/lib/router.ts:307, 362, 386-392, 571; plan lines 121, 328, 365, 498, 547; PRD.md lines 64, 139, 160, 757

### 1.6 [important] The name-based refusal in D10/T03 contradicts steps the plan issues later

- **Where:** D10, T03, D2, T09, T14, T15, T16
- **Problem:** T03's test pins `research`, `outline` and `plan 1 --revise` to exit 2 inside Claude Code. But D2 issues `run research` for the search step, T09 keeps the model-free outline adoption, and `gate answer` re-dispatches the owning verb (`outline`, `research`, `plan --revise`, `done`) in the same process inside Claude Code. T09 and T14-T16 do not list `tests/tier1-refusal.test.ts` or `bin/pensmith.ts` among their files. An implementer will either break the loop or loosen the refusal ad hoc.
- **Change asked for:** Define the first refusal as "this invocation would need a model" and not by verb name: each verb's Tier-1 entry runs its model-free steps and refuses at the point it would call a model. Keep the check inside `complete()` and `generatorFor` as the backstop. Rewrite T03's test as "no generator is called and no model-written file appears", and list that test in T09 and T14-T16 with the cases that change.
- **Evidence:** plan lines 134, 328, 482, 546; bin/cli/gate.ts:83

### 1.7 [important] T03 makes the test suite fail when it is run inside Claude Code, which is how tasks are implemented

- **Where:** T03, A6, Global constraints
- **Problem:** `isolatedCliEnv` copies the whole of `process.env` into every spawned CLI. Twenty-one test files drive `complete()` in-process through `_setGeneratorForTest`. An implementer's shell inside Claude Code has both `CLAUDECODE` and `CLAUDE_CODE_CHILD_SESSION` set; both names are present in this session's environment. After T03 every Tier-2 test that reaches a generator would hit the new refusal, so `npm run check` goes red for the implementer while CI stays green. A6 says there is no override; the pressure will be to add one in production code.
- **Change asked for:** T03 adds, as a named step with its own test: the test runner bootstrap and `isolatedCliEnv` remove both variables, and Tier-1 tests set them explicitly. State that no production override exists and that the scrub lives only under `tests/` and `scripts/run-tests.mjs`.
- **Evidence:** tests/lib/cli-env.ts:26; 21 files under tests/ call `_setGeneratorForTest`; plan lines 52, 482-483

### 1.8 [important] "Same paper in both tiers" cannot hold together with A5

- **Where:** A5, D11 (trace equivalence), T07, T08, T18
- **Problem:** The equality test removes only timestamps, ids, nonces and `captured_by`. In Tier 2 `verify` runs the claim-support and orphan-label judges through `complete()` and writes their output into VERIFICATION.md. In Tier 1 they do not run, so every claim reads UNCLEAR, and by today's catch its rationale would be `LLM error: <the refusal text>`. The verification files differ, and so does every hash derived from them. The test fails, or the implementer strips the verification files from the comparison and a real tier difference disappears from view.
- **Change asked for:** In D11, name the difference instead of hiding it: the comparison leaves out the advisory blocks of VERIFICATION and nothing else, and a separate assertion states that Tier 1 has all claim support UNCLEAR and Tier 2 has the scripted verdicts. In D10, give the judges a clean "not judged in Claude Code" result so the refusal text is not written into the paper's files. Tell the owner in A5 that Tier 1's export confirmation never shows UNSUPPORTED claims in Phase 2.
- **Evidence:** plan lines 51, 352-355, 524, 644; bin/cli/verify.ts:202-204; bin/lib/verify/pass2.ts:169-173 and 224

### 1.9 [important] Untrusted text reaches the Bash-capable main session through engine output and `show[]`

- **Where:** D4 step 8, D9 (last row and closing sentence), D6 (`show[]`), D12
- **Problem:** D9 says the main session never reads an output, so untrusted text stays out of the context that has Bash. But `submit` prints `problems`, and those strings quote the model's text (80 characters of a raw citation or a URL). An `error` member's sentence is reported as the reason. The drafter's gaps are printed as `claim (reason)`. `show[]` has the main session display the proposed outline and the research candidates, whose titles come from registries. A worker turned by source text can therefore put chosen text in front of the session that has Bash and the pre-approved command.
- **Change asked for:** `submit` prints codes, counts and the path of a problems file the next brief uses; it never prints agent free text. The `error` sentence and gaps go to a file. Items in `show[]` are rendered by the engine with a fixed header saying they are material, and are capped in length. Correct D9's claim, and add to T07 a test that a draft carrying an instruction-like string in a raw citation does not appear in `submit`'s stdout or stderr.
- **Evidence:** plan lines 180, 319-321, 366; bin/lib/drafter-input.ts:93 and 213-227; bin/cli/write.ts:199-206 and 293

### 1.10 [important] Section isolation in Tier 1 rests on prompting if T01(a) says Read cannot be confined

- **Where:** D3 (nonce), D5 (Section isolation), D8 guard table row 1, T01(a), R3
- **Problem:** If the Read hook does not fire for a plugin subagent, "T06 ships without it". The drafter for section N can then read every other section's files, and the PRD §7.6 guarantee holds only through `draftProblems` on keys. It can also reach another open action: ACTIONS.log is at a fixed path and holds action ids; the action record holds the plain nonce; the other action's BRIEF.md holds it too; and the guard lets any pensmith agent write any `OUTPUT*.json` under `.paper/work/`. In a parallel wave (T17), a section 2 agent could write section 3's answer with the right nonce. That last step is inferred from D1, D3 and D8. The Read hook row is also set to continue on failure, so it fails open.
- **Change asked for:** Treat Read confinement as a gate with an owner decision if T01(a) fails (add it to the assumptions), not a silent downgrade. Independently: name work folders with a random token that is never logged and is separate from the trace id; store only a hash of the nonce in the action record; and have the guard allow a pensmith agent to write only the exact path shape `work/(paper|sections/<slug>)/<token>/OUTPUT(-n).json`. Set the Read row to block on failure for pensmith agents.
- **Evidence:** plan lines 88-89, 166, 209, 269, 279, 451, 819

### 1.11 [important] `--yolo` detection is too loose and its lifetime is not specified

- **Where:** D7, D13, T11, T13
- **Problem:** The fact is set when `command_args` has `--yolo` "as a whole word" anywhere, and the arguments carry free text (the journey passes intake text after the flag). So `/pensmith what does --yolo do?` or a pasted brief containing the token turns it on. It then lasts until the user next types `/pensmith` without it. D13 says SessionStart "writes the session record" for every source without saying whether that merges or overwrites: overwrite drops yolo after a compaction in the middle of an unattended run, and merge keeps a flag typed days ago alive across `--resume`, where it can approve an export.
- **Change asked for:** Count the flag only as a leading token of the arguments (the flags before the first non-flag word). Specify the lifetime: kept across compact, cleared on startup and resume, or put that choice to the owner as an extension of A10. SessionStart merges the hooks-running mark and applies that rule explicitly. The skill tells the user at the start of each turn when `yolo: true`. Add the three cases to `tests/yolo-provenance.test.ts`.
- **Evidence:** plan lines 254-255, 378, 594, 706; spike-gates-session.md B3

### 1.12 [important] D4 step 7 checks a draft against a different key set than Tier 2 does

- **Where:** D4 step 7, D5 drafter row, T07
- **Problem:** D4 says `draftProblems(draft, <keys of the sources assigned to this section in PLAN.md>)`. Tier 2 uses the keys of the assigned sources that are present in LIBRARY.json, and refuses before the call when the plan is unusable, the library is unreadable or none of the assigned sources is in it. As written, `submit` accepts a draft citing an assigned key that is not in the library, which Tier 2 sends back for repair. Verify would still block it, so this is a tier difference and a wasted round, not an escape. It is the case lens (a) asks about, and trace fixtures with complete libraries will not catch it.
- **Change asked for:** Step 7 rebuilds the context with the same function Tier 2 uses, `sourceContext(library, assigned).sources`. Issue runs the same pre-call refusals as `writeOneSection`, and `submit` runs them again in case the library changed. Add a T07 case with one assigned key missing from the library, in both tiers.
- **Evidence:** bin/cli/write.ts:180 and 267; plan line 179

### 1.13 [important] The T02(a) fallback format is refused by the guard and is not bound by the nonce

- **Where:** T02(a), D3, D4 steps 4-5, D8, T06, T07
- **Problem:** If two or more of ten runs fail, the drafter writes `DRAFT.md` as plain text plus a small `OUTPUT.json`. The guard allows a pensmith agent only an `OUTPUT*.json`, so the text file is denied. A text file carries no nonce, so a draft left by attempt 1 can be paired with attempt 2's envelope. A truncated text file has nothing like a JSON parse failure to reveal it. T06 builds the guard without depending on T02.
- **Change asked for:** Specify the fallback now: the text file is `OUTPUT.txt` or `OUTPUT-2.txt` in the action folder; the envelope carries its sha256 and length; the nonce is on its last line as an end marker that `submit` strips and requires. Add the name to the guard row. Make T06 depend on T02(a), or have the guard allow both names from the start.
- **Evidence:** plan lines 166-167, 176-177, 279-280, 470

### 1.14 [important] RETRACTED matches two D2 rows with no precedence, and a proactive `ack` makes acknowledging the default

- **Where:** D2 mapping, D6 `ack`, T12, T16
- **Problem:** The router treats RETRACTED as repairable: the next step is the swap, and acknowledging is named only as the user's alternative. D2 has both "repairable citation gives revise-swap" and "a RETRACTED citation is not acknowledged gives `ack`". If the `ack` row wins, pensmith's first move on a retracted source is to ask the user to accept it, which approval fatigue turns into a click. If the swap row wins, nothing says when `ack` is ever issued.
- **Change asked for:** State the order: swap first. `ack` is issued only when the user asks for it (through the targeted request in the redo finding) or when no swap candidate exists, and the question names the retraction notice. Add the precedence case to `tests/next-json.test.ts`.
- **Evidence:** bin/lib/router.ts:396-419; plan lines 137-138, 245

### 1.15 [important] The approval promise relies on AskUserQuestion behaviour in bypassPermissions and auto modes that the spike did not test

- **Where:** D6, spike results table, T02(b), T12
- **Problem:** Spike B says it did not test these two modes and that their effect on AskUserQuestion is from docs only. The plan's table of unknowns does not list it, and T02(b) measures only option and header limits. If either mode answers or skips the question without the user, the capture hook would record `hook`. I do not know that it does; the plan does not either.
- **Change asked for:** Add a row to the unknowns table and a question to T02(b): in bypassPermissions and in auto, does AskUserQuestion still wait for the user, and what does PostToolUse carry? T12 depends on the answer. If a mode auto-answers, the capture hook refuses to record in that mode and the gate is `needs_terminal`.
- **Evidence:** spike-gates-session.md "Not tested" section (line 16 onward); plan lines 241, 468-471

### 1.16 [minor] D8 misstates what export already re-checks

- **Where:** D8 "What actually protects the paper", R1
- **Problem:** The plan says a forged VERIFICATION.json is not closed, and that whether export should re-run the deterministic passes is a question for H13/H14 (marked inferred, compile's checks unread). `done` already re-runs Pass 1 and Pass 3 on the exact exported text, on DRAFT.md and again on FINAL.md, against CITATIONS.bib and the acknowledgements. A forged record gets through compile, not export. What shell access can still forge is the acknowledgement store and gate answers; I did not read `acknowledgements.ts` beyond its header.
- **Change asked for:** Correct the paragraph and any README wording drawn from it: export re-checks citations and quotes itself; compile trusts the record; acknowledgements and approvals are the files shell access can forge.
- **Evidence:** bin/lib/export-gate.ts:224-247; bin/cli/done.ts:753-758 and 918; plan line 303

### 1.17 [minor] Guard table: writes inside `work/` and which `.paper` segment decides

- **Where:** D8 guard table, T06
- **Problem:** The last row leaves the main session and other agents free, under normal permissions, to write any other file inside `.paper/work/`, including BRIEF.md (step 3 catches a changed brief, not one changed and restored around the agent's read). The rows match on path segments without saying which `.paper` decides in a nested path such as `.paper/sections/01/.paper/work/OUTPUT.json`. Spike A4 asked for anchoring on the project folder, not `cwd`.
- **Change asked for:** Deny by default inside `.paper/work/` for everyone except the two allow rows. State that the outermost `.paper` segment decides. Add both cases to `tests/hooks/guard.test.ts`.
- **Evidence:** plan lines 278-286; spike-agents-guard.md line 106

### 1.18 [minor] `submit` does not refuse a result that contains its own action id or nonce

- **Where:** D4, T07 (no-trace rule)
- **Problem:** The agent reads the id and nonce in the brief. `pensmithMark` catches the tool name, the fence id and `.paper/` paths, but not `section-drafter-03-methods-1f9c2ab4` or a 32-hex nonce. A draft that echoes either would carry a pensmith fingerprint into DRAFT.md and on to export.
- **Change asked for:** Add a `submit` check for every role: the result's text must not contain the action id, the nonce or the brief or output path. Add a T07 test.
- **Evidence:** bin/lib/pensmith-marks.ts (TOOL_NAME, DATA_MARKER, PAPER_PATH); plan lines 97, 166

### 1.19 [minor] What `next --json` returns after a failed action is not specified

- **Where:** D4 step 8, D2, D5, T14, T13
- **Problem:** After attempts are used up the action is failed and the section status goes back. The router would then issue the same step again, with no bound under an established `--yolo`. For the source evaluator, today's behaviour after a failure is that the candidates gate still opens with nothing kept and the user chooses, and `--yolo` refuses; D5 gives a fallback only for the scope role.
- **Change asked for:** Specify it: a failed action gives a `stop` with reason `failed` and a `user_can` entry to retry, and a new action is issued only on that request. For the evaluator, keep today's two paths (the gate opens unevaluated; `--yolo` refuses and research is not marked done) and name them in T14's tests.
- **Evidence:** plan lines 180, 197-198; bin/cli/research.ts:400-415

### 1.20 [minor] `needs_terminal` can dead-end, the `terminal` label over-claims, and its message conflicts with T05's string rule

- **Where:** D6 table rows 1 and 4, A7, T05, T12
- **Problem:** A7 accepts that an IDE's integrated terminal counts as inside Claude Code, so the instruction to type the command in a terminal is refused there too. Any `gate answer` run outside Claude Code is recorded `terminal` and shown as "approved by you in a terminal", though the code's own header says the non-TTY path serves agents, CI and pipes. The `needs_terminal` stop carries a command to type, while T05's test forbids `pensmith ` in any action string.
- **Change asked for:** Record `terminal` only for an answer given at a TTY prompt and `command_line` otherwise, with matching `status` wording. Have the `needs_terminal` message say "a terminal outside your editor", and exempt it from the T05 string rule or name the verb in `user_can`.
- **Evidence:** plan lines 53, 230, 233, 498; bin/lib/gates.ts header

### 1.21 [minor] Binding whole files supersedes an action for unrelated changes

- **Where:** D3 (`binding`), D4 step 2, T07, T17
- **Problem:** `binding` is the hashes of the files the brief was rendered from. T07 moves the status change into issue, and that rewrites PLAN.md's frontmatter; a hash taken before it makes every `submit` "superseded". LIBRARY.json is one of those files, so adding a source for section 5 during a wave would discard section 3's open draft.
- **Change asked for:** Bind to content, not files: the plan's body and assigned keys, and the library records of the assigned sources. Take the hashes after the status write. Add a T17 test that adding an unrelated source does not supersede.
- **Evidence:** plan lines 169, 174, 527; bin/lib/write-orchestrator.ts (status set to `writing` before the call)

### 1.22 [minor] The hook-verified question binds only a count; what the user saw is relayed by the model

- **Where:** D6 (Issue, Capture), T05, T12
- **Problem:** The hook checks the question text and labels. The outline question is "Approve this outline of N section(s) and write OUTLINE.md?". The outline itself reaches the user through `show[]`, which the main session displays. An approval is therefore tied to the kept proposal by hash, but nothing ties what was on screen to that proposal.
- **Change asked for:** Put the deciding facts in text the hook checks, within the limits T02(b) measures: section titles for the outline, the kept keys or count for candidates, and format plus blocking and warning counts for export, in the question or the option descriptions.
- **Evidence:** bin/cli/outline.ts:90-92; plan lines 118, 221-222

### 1.23 [minor] Two `submit` runs for the same action are not serialised

- **Where:** D4 steps 1 and 9-10, D2 row 2, T07, T17
- **Problem:** D2 issues `run submit <id>` whenever an open action has a readable output, and the skill also runs `submit` on the agent's completion notice, so a second `/pensmith` during a background run gives two submits. D4 has no claim step, and drafting takes no lock today. Both would pass step 1 and apply; the second apply's backup would overwrite `DRAFT.md.bak` with the new draft and lose the user's previous one. That consequence is inferred from D4 plus the backup line in `write.ts`. T17 tests two sections at once, not one action twice.
- **Change asked for:** `submit` claims the action with an exclusive create before step 9. A second `submit` exits 0 with `{"accepted": true, "already": true}` and writes nothing. Add the test to T07.
- **Evidence:** bin/cli/write.ts:288; bin/lib/lock.ts header; plan lines 131, 173, 181-182, 634

## Second review: feasibility, sizing and test pins

**Verdict:** ready-with-changes

The design holds up under the spikes I ran, but the plan should not go to the owner until the two critical findings are fixed: T03 breaks the local test run, and Phase 2a does not deliver what the cut table says.

**What I ran** (Claude Code 2.1.341, Linux, small model, plain `claude -p`, throwaway plugin with a fake engine; all files under <scratch>/spikes/critic/):
- **Action loop:** 5 of 5 runs reached `stop` through three agent actions, in 34 to 37 s at about $0.011 each. 45 of 46 engine calls used the exact by-path spelling.
- **No pre-approval:** the loop stopped after the first agent. An `--allowedTools` rule for the engine command fixed it.
- **Read confinement (T01(a)):** an unconfined worker copied a project file into its output. A PreToolUse deny on `Read` for `agent_type` `pensmith:worker` stopped it.
- **Marketplace install (T01(d)):** agent, hooks, allow and deny behaved the same from a local marketplace install.
- **Real question dialog:** typed text arrives as the answer; a multi-select answer arrives as one comma-joined string.
- **Version pin:** the planned `hooks.json` shape passes `claude plugin validate --strict`, and `plugin details` prints the same inventory, on 2.1.336 and 2.1.341.
- **Journey command:** `--output-format stream-json` without `--verbose` exits 1.

**What I read:** the plan, both spike digests, the three maps, and the repo files cited in the findings. Repo line numbers were re-read at `98fa94b`.

**What I only infer:** every "this test goes red at task N" statement. I could not run `npm run check`, the bundle or the smoke, because they write in the repo. Size figures are my estimates.

**Answers by lens:**
- **(a) Claude Code claims:** two unknowns are now answered (T01 rows a and d), one table row cites the wrong evidence, and two docs-only facts have no task.
- **(b) Order:** T03, T04, T05, T07, T10 and T11 to T13 each leave a named test red; T07 is three tasks.
- **(c) Tests:** T10's first test is a text pin. No test without Claude credentials can catch a broken skill. The cheapest real check is a loop run of about 35 s and one cent (measured on a skeleton only).
- **(d) Unnamed pins:** listed per finding.
- **(e) The 2a cut:** not real as written.
- **(f) Size:** nearer 26 to 28 days than 21.

**Not checked:**
- T01 rows b, c, e and f.
- T02(a), the failure rate of JSON written to a file.
- A GitHub-source install.
- Hook behaviour at run time on 2.1.336.
- `CLAUDE_CODE_OAUTH_TOKEN` on a GitHub runner.
- The cost of a real journey.
- Windows and macOS.
- Any model other than the small one.

The repo is unchanged (`git status --short` prints nothing).

### 2.1 [critical] T03 makes `npm run check` fail whenever it is run from inside Claude Code

- **Where:** P2-T03; also T05, T07, T12, T13, T22 and the global constraint 'Before every commit'
- **Problem:** T03 refuses on `CLAUDECODE=1` or `CLAUDE_CODE_CHILD_SESSION=1`, before dispatch and inside `complete()` and `generatorFor`. The test harness hands the caller's whole environment to every test file and every spawned CLI, and nothing removes those variables. Implementers and the controller run `npm run check` from Claude Code's Bash tool, where both are set. From T03 on, every test that drafts through the real CLI or calls `complete()` with a test generator is refused locally, while CI (no such variables) stays green. T05 (`model_attested` or `terminal`), T12 and T13 add more behaviour on the same variables. The plan has no step for this, and T03's exit line ('with neither variable behave as before') cannot be observed where the task is built.
- **Change asked for:** Make this the first step of T03, with its own failing test. `scripts/run-tests.mjs` and `isolatedCliEnv` in `tests/lib/cli-env.ts` remove `CLAUDECODE`, `CLAUDE_CODE_CHILD_SESSION` and `CLAUDE_CODE_SESSION_ID` (and anything else `bin/lib/host.ts` comes to read) from what they pass on. A harness test sets them in the parent and asserts that a test file and a spawned CLI see none. Tests that mean 'inside Claude Code' set them explicitly; the Tier-2 side of the trace test asserts they are absent. Add a global constraint: no test depends on the caller's Claude Code variables. In T22, say the script clears them before starting the nested `claude`. Add no override variable (A6 stays).
- **Evidence:** Read: scripts/run-tests.mjs:98 (`const env = { ...process.env }`); tests/lib/cli-env.ts:26 (copies `process.env`; `scriptedCli` unsets six other variables only). A grep for the three names under tests, scripts, bin, hooks and .github gives 0 hits. All three names are set in this session's Bash. 8 test files use `scriptedCli`, 22 use `isolatedCliEnv`, 21 use `_setGeneratorForTest`. Not run: T03 does not exist yet, so the failure is inferred from this code.

### 2.2 [critical] Phase 2a does not give a user no-key drafting: the router stops at research, which moves in 2b

- **Where:** Size and the 2a/2b cut; P2-T10 exit; P2-T05 (`role_not_migrated`); global constraint 'No release tag between T03 and T10'
- **Problem:** 2a's stated result is: intake given as answers, sources added by DOI, then outline, plan, draft and verify with no key. The router puts research before the outline and counts research as done only when `LIBRARY.json` carries `researched_at`, which only `research` writes; the code comment says `add` is not enough. Research's two model calls move to the stream in T14 (2b). So after T10, `next --json` answers `stop role_not_migrated` at research, T03 refuses `research` inside Claude Code, and in a terminal `research` needs a provider key. Starting a paper has the same gap: `new` without answers is refused from T03 and moves in T15 (2b), and nothing in the D12 loop lets the skill run `new --answers` or `add`. From T03 until T14 and T15 land, a plugin user in Claude Code cannot start or research a paper, so a tag ban that ends at T10 is too short.
- **Change asked for:** Pick one and state it in the cut table. (1) Move T15 and T14 into 2a after T09, drop T14's dependency on T12 (its two gates are `model_attested` in 2a, as the outline gate is) and re-total: by the plan's own sizes 2a becomes about 11.5 days and 2b about 9.5. (2) Keep the cut and describe 2a truthfully as an engine-and-skill milestone shown from a prepared fixture that already has an approved research record; delete 'No-key drafting of one section in Claude Code' from the Gives column and the by-hand sentence from T10's exit. Either way, extend the no-release-tag window to the task that migrates the last of intake and research. Do not add a way to mark research done without the research step unless the owner asks: that changes the workflow.
- **Evidence:** Read: bin/lib/router.ts:205-221 (`researchDone`); bin/cli/research.ts:458 (the only writer of `researched_at` besides the migration at bin/lib/migrations/library/v1_to_v2.ts:95). Plan: T05's failing test ('a step that needs a model gives `stop` with reason `role_not_migrated`'), and the placement of T14 and T15 in 2b.

### 2.3 [important] A dispatchable `submit` breaks two dispatcher pins at T07, and the constraint that says the pins do not move is wrong

- **Where:** P2-T07; global constraint '`submit` is a plumbing verb'; P2-T10 test item 6
- **Problem:** The dispatcher builds its sub-commands from the 18 user verbs. Two tests require the registered keys to equal that list exactly, and one of them also requires one `workflows/*.md` file per registered verb. `canonicalVerb` knows only those verbs. A `submit` that answers `--help` (T10's test needs that) either changes the registered keys, which turns both tests red at T07 (they are deleted only in T21), or needs a second dispatch route the plan does not describe.
- **Change asked for:** In T07, say how plumbing verbs are dispatched and name the tests. Either a separate plumbing table consulted before the user-verb table, with `--help`, unknown-verb and dry-run behaviour tested for it; or register `submit` and change `tests/cli-verbs.test.ts` and `tests/workflows-keyequal.test.ts` in T07 to compare against the user verbs plus the plumbing list. Add both test files to T07's file list and correct the constraint's sentence about the pins.
- **Evidence:** Read: tests/cli-verbs.test.ts:25-39; tests/workflows-keyequal.test.ts:63-70; bin/pensmith.ts:270 (`subCommands: buildSubCommands()`) and :498 (`canonicalVerb`).

### 2.4 [important] T10's skill rewrite breaks three tests it does not name, and one of them demands a `--yolo` bullet that D12 forbids

- **Where:** P2-T10
- **Problem:** With the command spelled once and `pensmith <verb>` as shorthand, `skillCommands()` and `skillVerbs()` (which collect code spans that start with the by-path command) return almost nothing. Three tests outside T10's file list then fail. The tier contract requires the skill to run `status`, `resume` and `next`. `nl-triggers` requires at least 8 skill verbs, all among the 18, so `submit` fails it too. `help-says-what-it-does` requires a SKILL.md bullet starting '- Only add `--yolo`' that names every gate, which contradicts D12's 'never use `--yolo` to get past a gate'. T10 says only 'flip the wording pins the map lists'.
- **Change asked for:** Name `tests/tier-contract.test.ts`, `tests/nl-triggers.test.ts` and `tests/help-says-what-it-does.test.ts` in T10's files and say what replaces each: `skillVerbs()` reads the shorthand; the verb-subset check allows the plumbing list; and decide whether SKILL.md keeps a `--yolo` sentence at all. If only the user ever types the flag, the bullet becomes 'tell the user they can type `/pensmith --yolo`' and the test pins that.
- **Evidence:** Read: tests/tier-contract.test.ts:1160-1170; tests/nl-triggers.test.ts:49-62; tests/help-says-what-it-does.test.ts:97-107; tests/lib/skill.ts (`skillCommands`, `skillVerbs`).

### 2.5 [important] The new logs and action records turn the section-isolation test red, and a flat records folder weakens isolation by directory

- **Where:** D1; P2-T04, P2-T05, P2-T07
- **Problem:** The existing isolation test hashes every file under `.paper/` outside section 3's folder, excluding only `COSTS.jsonl` and `SESSION.log`, while section 3 is verified, revised, redrafted and verified again. `EGRESS.log` (T04), `APPROVALS.log` and `ACTIONS.log` (T05) and `.paper/actions/<id>.json` (T07) all change during those steps. The test goes red at T04 and again later; T04 and T05 do not name it, and T07 names it only for a new case. Beyond the test, D1 keeps every section's action records in one flat paper-level folder, so re-doing section 3 adds and rewrites files beside every other section's records.
- **Change asked for:** D1: store a section action's record under a path that mirrors the work folder, `.paper/actions/sections/<NN-slug>/<id>.json`, and paper-level actions under `.paper/actions/paper/`. T04, T05 and T07 each add `tests/section-isolation.test.ts` to their files: the three append-only logs join the named log set, and the test also asserts that re-doing section 3 adds records only under section 3's actions folder and work folder.
- **Evidence:** Read: tests/section-isolation.test.ts:130-175 (the log set at :160, the redo steps at :166-171). CLAUDE.md: 'State isolation is enforced by directory structure, not careful prompting' and 'If a question or change request would weaken it, push back'. Not run.

### 2.6 [important] Nothing says which command applies a typed `--yolo` approval in Tier 1, and the nightly depends on it at three gates

- **Where:** D2 table; D6 'Rules for who may answer'; D7; D12 capability check; P2-T13
- **Problem:** A `gate` action carries `yolo: may_approve`. Its follow-up is `gate answer <ref>`, which inside Claude Code with hooks running is refused without a captured dialog answer. The skill 'never uses `--yolo` to get past a gate'. Plain `claude -p` has no AskUserQuestion. T13's test says a waiting gate 'is approved as `yolo`' without naming the caller. The nightly journey passes three such gates (scope, candidates, outline). The capability check also stops when AskUserQuestion is missing, which is the nightly's normal state.
- **Change asked for:** Write the mechanism into D2: with typed `--yolo` established, a waiting gate that yolo may approve resolves to a `run` action (verb `gate`, args `answer`, `<ref>`), and the engine applies it as `captured_by: yolo` after checking the session record. A gate yolo may not approve still comes out as `gate` or `ack`. `next --json` applies nothing itself, so it stays idempotent. Add the terminal `--yolo` path to the trace test so both tiers log the same line. Capability check: a missing AskUserQuestion is a stop only when a `gate` or `ack` action arrives. Add these cases to T13's failing tests and to the simulator.
- **Evidence:** Plan: D6 table rows 3 and 5, D12 'never' column, T13 failing tests. Spike B1 in <scratch>/spike-gates-session.md (plain `-p` has no AskUserQuestion). Read: bin/cli/research.ts:362 and :421 (two research gates before the outline).

### 2.7 [important] T15's first test contradicts the engine, and the plan never says how text typed after `/pensmith` reaches it

- **Where:** D2 row 'No paper, or intake unanswered'; P2-T15 first failing test; P2-T22 `journey`
- **Problem:** T15 expects the clarifier agent action in an empty folder. The clarifier's prompt is built from the assignment, and an empty folder has none: the engine's first pending question is the assignment itself. The nightly passes '<fixture intake text>' with the slash command, but actions carry no free arguments and the skill may not run a verb an action did not name, so that text has no route in.
- **Change asked for:** Reorder D2's row and T15's test: an empty folder gives `converse` with the single assignment question; after `submit`, the clarifier agent action when it would run today; then a second `converse` with the remaining questions and suggestions. State in D12 that text the user typed with the slash command may be written, verbatim, as the answer to the assignment question and nothing else. Add a T15 test that the stored assignment equals the answers file byte for byte.
- **Evidence:** <scratch>/map-engine.md:61-64 (pending intake holds one question, id `assignment`) and :269 (the clarifier's input is the assignment; it is skipped when every answer is given). Taken from the map, not re-read in bin/cli/intake.ts.

### 2.8 [important] D12 and D13 say the SessionStart hook prints the absolute command today; it does not

- **Where:** D12 'Command spelling in one place'; D13; P2-T10 files; P2-T11
- **Problem:** D13 says the hook 'prints the absolute command, as `hooks/session-context.ts` does today', and D12 says the same string 'lives in' that file. Neither is true: the hook names steps by verb and sends Claude to the skill. T10's 'make those read one constant' has nothing to change there, and T11's 'prints the command to continue' is new behaviour presented as existing. It matters because after a compaction the skill text with the expanded path may be gone, and the injected text is the only way back.
- **Change asked for:** Correct both sentences. In T11, decide it explicitly: the hook builds the command from its own `CLAUDE_PLUGIN_ROOT` (spike A8 shows hooks receive it) and prints it for `compact` and `resume`. The failing test runs the printed command as given, expects a `next --json` envelope, and checks it is the exact string T19 would pre-approve. Remove `hooks/session-context.ts` from T10's shared-constant list.
- **Evidence:** Read: hooks/session-context.ts and hooks/session-start.ts (a grep for `CLAUDE_PLUGIN_ROOT`, `pensmith.mjs` and `node "` gives 0 hits in both). tests/hooks/session-start.test.ts:76, :109 and :207 forbid only a bare `pensmith` code span.

### 2.9 [important] T10's first failing test is a text pin, and no real session runs the skill until the last task

- **Where:** P2-T10 failing test; P2-T22; D15; also the tests of P2-T20 and P2-T21
- **Problem:** Items 1, 2, 4 and 5 of `tests/skill-loop.test.ts` assert text in SKILL.md: a string count, a heading per type, a sentence, a list. The plan's own constraint and CLAUDE.md rule out structure pins, and these would pass on a skill Claude cannot follow. The Tier-1 simulator plays the skill from a table, so it catches a wrong follow-up verb and nothing else. The first real run of the skill is T22; the 2a exit is 'by hand'. No test that runs without Claude credentials can catch a broken skill, and D15 does not say so.
- **Change asked for:** Add a real case to T10, split out of T22: `scripts/tier1-e2e.mjs --case loop` on a fixture with section 1 planned, plain `claude -p "/pensmith:pensmith"` on the small model. It passes when `ACTIONS.log` shows the drafter action issued, `submit` accepted and `run verify` issued, with no model line in `EGRESS.log`; it does not require a 'verified' verdict. The controller runs it at T10's exit and after each later task that touches SKILL.md or the hooks. In CI it runs on push when the token secret exists and is skipped, not failed, when it does not. Keep items 3 and 6 of the unit test and move 1, 2, 4 and 5 to the docs test. State in D15 that the every-commit tests do not cover the skill text.
- **Evidence:** Ran (2.1.341, small model, plain `-p`, fake engine, D12-style skill): 5 of 5 runs reached `stop` through three agent actions in 34 to 37 s at $0.0109 to $0.0117 each (from the result line); 45 of 46 engine calls used the exact by-path spelling. Example stream: <scratch>/spikes/critic/loop/runs/L1.stream.jsonl. Real briefs and the real engine were not measured. CLAUDE.md: 'a failing regression test that drives real behaviour, not structure or hash pins'.

### 2.10 [important] T22's journey command fails as written, has no cost or time limit, and its pass rule counts an honest refusal as a failure

- **Where:** P2-T22; exit criteria 1 and 4a; D15
- **Problem:** (1) The `journey` command exits 1: with `-p`, `--output-format stream-json` requires `--verbose`. (2) It sets no model, turn limit, budget or time limit. (3) 'Section 1 is verified' fails when the model writes a draft that honestly fails verification; the only non-failure class is 'inconclusive: registry', so pensmith refusing a bad citation is reported as pensmith failing. (4) `claude plugin eval` reads cases from a folder below the plugin and writes results there, so the case sits in tracked `plugin/`, which the release tree ships and the hand-written-files pin lists. T22 says 'excluded from the release tree' but names neither file, and exit criterion 4a gives no command. (5) The first failing test needs recorded streams from a system that does not work until the task is nearly done.
- **Change asked for:** Command: add `--verbose`, `--model <configured>`, `--max-turns`, `--max-budget-usd`, `--no-session-persistence` and a wall-clock limit. Result classes: pass; `inconclusive: registry`; `inconclusive: draft refused` (the loop ran, `verify` gave a blocking verdict, nothing escaped; retried once, a failure only if it repeats); fail (no verify reached, a model line in the egress log, an approval that is not `yolo`). A permission denial followed by recovery is a warning. Evals: put the case in `plugin/evals/`, add `scripts/release-tree.mjs`, `tests/plugin-package.test.ts` and `.gitignore` (results folder) to the files, and write the exact command with `--trust-plugin`, `--threshold` and `--max-cost-usd` into criterion 4a as a fourth script case. Write the script test first against streams from the spikes, then replace them with recorded ones. Size L.
- **Evidence:** Ran (2.1.341): `claude -p hi --output-format stream-json` prints 'Error: When using --print, --output-format=stream-json requires --verbose', exit 1. `claude --help` lists `--max-budget-usd`. `claude plugin eval --help`: '--eval-dir <dir>  Directory name (below the plugin) that holds the eval cases; results go to <plugin>/<dir>/results/'. Read: scripts/release-tree.mjs:103 (payload is `git ls-files` of plugin/); tests/plugin-package.test.ts:44-51 (`HAND_WRITTEN`).

### 2.11 [important] Claude sometimes prefixes `cd` or chains engine commands; those forms are denied headless and are not covered by T19

- **Where:** D12; P2-T10; P2-T19; P2-T22 notes
- **Problem:** With no pre-approval, the first call was `cd "<project>" && node "<plugin>/dist/pensmith.mjs" next --json`. After the first agent's notice, both that form and the plain command were denied, and the run ended after one agent. With an exact-match pre-approval hook, one of 46 calls chained two engine commands with `&&` and was denied before the model retried. T19's rule (any shell operator gives no decision) is right, but it means these forms prompt, or are denied headless. D12's table does not mention them.
- **Change asked for:** Add to D12 and T10: one engine command per Bash call, written exactly as the Engine command block gives it, with no `cd`, `&&`, pipe or redirection; the paper folder is the session's working folder. `next --json` run outside a paper's project should fail with a clear message, not invite a `cd`. In T19, add test rows for the `cd … &&` prefix and for two chained engine commands (both: no decision). In T22, keep `--allowedTools 'Bash(node "<plugin>/dist/pensmith.mjs" *)'` as the fallback.
- **Evidence:** Ran: <scratch>/spikes/critic/loop/runs/N1.stream.jsonl (no hook: 'contains multiple operations … requires approval' and 'This command requires approval'; stopped after one agent); <scratch>/spikes/critic/loop/runs/L5.stream.jsonl (one chained call denied, then recovery); <scratch>/spikes/critic/loop/runs/N2.stream.jsonl (`--allowedTools` rule: completed, 0 denials, 26 s).

### 2.12 [important] The question-dialog facts are misattributed, T02(b)'s method cannot see the real dialog, and a multi-select answer arrives comma-joined

- **Where:** P2-T02(b); D6 'Limits'; spike table row 'Text typed in the Other row arrives as the answer'; P2-T05; P2-T12
- **Problem:** The table marks free text as verified by run `b1d-host-freetext`, but there a scripted permission host supplied the string and no dialog was shown. T02(b) plans the same method. In the real dialog, a single-select question returns the typed text as the answer. A multi-select question returns one string: the ticked labels joined with ', ' and the typed text appended ('smith2020, kim2019,  also jones2018'). D6's capture rule has no case for a joined answer, and a label containing a comma would be ambiguous. The tool's own description says 2 to 4 options with Other added automatically; the plan states the maximum only, and research scopes have no upper bound. T05 issues `ask` objects but does not depend on T02(b).
- **Change asked for:** Correct the table row's status and evidence. T02(b): use a terminal-driven run of the real dialog for header length and over-limit behaviour, and save the payloads as fixtures. D6: every issued gate has 2 to 4 options and comma-free labels. State whether the candidates gate is single-select with a typed list or multi-select; if multi-select, the capture hook splits on ', ' and requires every part to be an issued label or text the parser accepts. Fold more than four scopes into three plus the typed row. Add 'Depends on T02(b)' to T05 and a multi-select payload case to T12's capture test.
- **Evidence:** Ran (real UI in tmux, 2.1.341): <scratch>/spikes/critic/ui/logs/u1.jsonl (PostToolUse payloads) and <scratch>/spikes/critic/ui/runs/u1.pane.txt (dialog with the 'Type something else' row). Read: <scratch>/spikes/b/runs/b1d-host-freetext.cmd ('host policy: AskUserQuestion=text:…'); the tool description strings in the 2.1.341 binary (not tested by sending one option or five); bin/cli/research.ts:52-64 (scopes: minimum 1, no maximum).

### 2.13 [important] T01 rows a and d are answered: Read confinement works and the leak it prevents is real, so it should not be conditional

- **Where:** P2-T01 rows a and d; D5 point 3; D8 `Read` row; D9; R3; P2-T06
- **Problem:** The plan treats Read confinement as conditional and R3 as possibly open. Without confinement, a `pensmith:worker` agent whose brief told it to read a file in the project root read it and copied its content into its output file; as schema-valid prose that would pass `draftProblems` and land in `DRAFT.md`. With a hook that denies a `pensmith:` agent's Read outside `.paper/work/`, PreToolUse fired for the subagent's Read with `agent_type` `pensmith:worker`, the deny held and the content did not appear. The same held with the plugin installed from a local marketplace.
- **Change asked for:** Mark T01(a) and T01(d) verified with these runs and copy the payloads into the fixtures. Make the Read row in D8 unconditional, and state its `onFailure` choice: `continue` means a crashing guard silently removes the confinement. Remove 'if T01(a) confirms' from D5, D9 and T06, and reword R3 as closed for Claude's Read tool on 2.1.341 Linux. T01 keeps rows b, c, e and f. A GitHub-source install (copied into the plugin cache) is still untested.
- **Evidence:** Ran: <scratch>/spikes/critic/loop/runs/R0.stream.jsonl (marker from `secret.txt` in the agent's output); <scratch>/spikes/critic/loop/logs/R1.jsonl (Read denied, `agent_type` recorded); <scratch>/spikes/critic/mkt/logs/M2.jsonl (local marketplace install: Agent call `pensmith:worker`, Read denied, Write allowed, no marker in the stream, 21 s).

### 2.14 [important] T07 is three tasks, and the one-path test cannot pass as specified when it is introduced

- **Where:** P2-T07; D11 last bullet
- **Problem:** T07 holds three pieces that can each be reviewed alone: the action store, brief and `submit` with its 14 cases; the Tier-2 `runAgentAction` and the move of `write <n>` onto it; and the Tier-1 simulator, the trace harness, the one-path test and the isolation case. At L (two days with review) it is the plan's largest under-estimate. Separately, `tests/one-path.test.ts` allows only `runAgentAction` and the two judges, but at T07 six other call sites (plan, outline, two in research, intake, revise) still call `completeChecked` until T08 to T16.
- **Change asked for:** Split into T07a (records, nonce, binding, brief, `submitAction` and `submit`, driven by output files the test writes; no hook, no provider), T07b (`runAgentAction`; `write <n>` through issue, run, submit; the journey test stays green) and T07c (simulator, trace test, isolation case, one-path test). In T07c, the one-path test carries an explicit exception list naming each unmigrated call site. T08, T09, T14, T15 and T16 each get 'remove its entry' in their exit line, and T18 asserts the list is the two judges. About four days in total (my estimate).
- **Evidence:** Plan: T07's file list (five new engine files, one new command, three new test files, one test helper, plus edits) and D5's role table (seven call sites). The size is my estimate.

### 2.15 [important] The fix for '`--yolo` regenerates before approving' covers the outline only; research does the same and no task takes it

- **Where:** D7 ('T09 fixes that for both tiers'); P2-T09, P2-T14, P2-T16
- **Problem:** T09 stops `--yolo` from discarding the kept outline proposal and calling the model again. Research does the same for both of its kept records: a kept candidate list and a kept scope are used only when `--yolo` is absent (the comment says '--yolo starts afresh'). The engine map reports the same for revise. T14 and T16 have no test or step for it. After Phase 2, `--yolo` would still approve research text nobody saw, and the two tiers' traces would differ in model-call count.
- **Change asked for:** Add to T14's failing tests: 'with a kept scope list and a kept candidate evaluation, `--yolo` approves the kept ones with no further model call' (generator call count). Add the same for T16's kept swap proposal. Change D7's sentence to name T09, T14 and T16.
- **Evidence:** Read: bin/cli/research.ts:292-296 (`if (keptList && !yolo)`) and :337 (`if (keptScope && !yolo)`). Revise: from <scratch>/map-engine.md, not re-read.

### 2.16 [important] Hook tests run on CI's three operating systems, and recorded Linux payloads cannot be used verbatim

- **Where:** Global constraint 'Hook tests use recorded payloads'; P2-T06, P2-T11, P2-T12; 'What Phase 2 does NOT do' (Windows)
- **Problem:** CI runs `npm run check` on Ubuntu, macOS and Windows, so the guard, capture and session tests run on all three, although the plan puts Windows out of scope. The recorded payloads hold absolute Linux paths from the spike folders and session ids. A test in a temporary project cannot use them unchanged on any system, and on Windows the path form, directory links and the `.Paper` case differ. 'Never written by hand' leaves no room for the substitution that is needed, so T06's test cannot be written as specified.
- **Change asked for:** Reword the constraint: fixtures are recorded payloads with the path, id and time fields replaced by placeholders, filled per test by one helper in `tests/lib/hook.ts`; no other field is edited, and personal paths are scrubbed when recording. In T06, state what the guard test asserts on Windows and macOS (real-path containment with the platform's separator, any letter case of `.paper`, a directory link or junction where the platform allows one), and that a live Claude Code run on Windows stays unverified.
- **Evidence:** Read: .github/workflows/ci.yml:13-16 (matrix `ubuntu-latest, macos-latest, windows-latest`); tests/lib/hook.ts (`hookInput` is built by hand today). My recorded rows in <scratch>/spikes/critic/loop/logs/R1.jsonl carry absolute scratch paths. The CI failure is inferred.

### 2.17 [important] Five more estimates are clearly low; the total is nearer 26 to 28 days than 21

- **Where:** Size and the 2a/2b cut; P2-T05, P2-T14, P2-T18, P2-T22, P2-T23; R15
- **Problem:** These are my estimates. T05 (M) is three jobs: the resolver for 15 situations with six schemas and the trace; approval provenance (`captured_by`, `APPROVALS.log`, `status`); and a rewrite of `dry-run.ts`, whose test file is not in the list. Its test forbids `pensmith ` in any string, and the router has 19 lines of bare command text, so `why` and stop messages cannot reuse today's strings. T14 (L) splits research into three resumable steps with two roles, two gates and a router change, in both tiers. T18 (M) rewrites a 1246-line test file and makes bare `pensmith` loop, while the journey test reads one step per run from a stderr line and is not named. T23 (S) covers five PRD sections, five documents, pins in four files and a budget.
- **Change asked for:** Split T05 into the stream (types, resolve, trace, `next --json`), approval provenance, and the dry-run rewrite with `tests/dry-run.test.ts` named. Resize T14 to about three days. Make T18 L, add `tests/journey.test.ts` to its files and say what bare `pensmith` prints per consumed action. Make T22 L and T23 M. Restate the total and R15's sentence, and re-do the 2a figure after the cut is fixed.
- **Evidence:** Read: tests/tier-contract.test.ts (1246 lines); tests/journey.test.ts:84-86 (parses `pensmith: → <step> — <why>`); bin/lib/router.ts (19 lines contain `pensmith `); tests/dry-run.test.ts (ten or more cases, including 'bare `pensmith`, `next` and `resume` name the step the router would take' at :240).

### 2.18 [minor] The `hooks.json` and smoke pins also move in T11, T12 and T13, which do not name them

- **Where:** P2-T11, P2-T12, P2-T13
- **Problem:** `tests/plugin-package.test.ts` pins the event list of `hooks.json` to exactly `SessionStart`, one group, matcher `startup|resume|compact`. The smoke pins `Hooks (1)  SessionStart` in `claude plugin details`, which counts events, not handlers. T06 names these. T11 (adds `clear`) does not name `tests/plugin-package.test.ts`. T12 (adds PostToolUse) does not name the smoke. T13 (adds UserPromptExpansion) names neither.
- **Change asked for:** Add `tests/plugin-package.test.ts` to T11 and T13, and `scripts/plugin-smoke.mjs` with `tests/plugin-smoke.test.ts` to T12 and T13. In T06, replace the fixed-shape pin with one table of expected events and matchers that each later task extends by a line.
- **Evidence:** Read: tests/plugin-package.test.ts:199-211; scripts/plugin-smoke.mjs:167-168. Ran: `claude plugin details` on a throwaway plugin with two PreToolUse groups prints 'Agents (1)  worker' and 'Hooks (1)  PreToolUse' (<scratch>/spikes/critic/mkt-details.txt); 2.1.336 printed the same.

### 2.19 [minor] The Claude Code version pin lives in four files tied by two tests; T23 names one, and it moves too late

- **Where:** P2-T23; A9; P2-T06
- **Problem:** The pin is in `ci.yml`, `release.yml`, the README's Install section and `plugin/README.md`. One test ties both READMEs to `ci.yml` and another ties `release.yml` to it. T23 lists `ci.yml` only. From T06 to T23, the hook fixtures are recorded on 2.1.341 while CI's smoke runs 2.1.336.
- **Change asked for:** Move the pin in T06, in all four files, and name `tests/release-workflow.test.ts` and `tests/docs.test.ts` there. T23 keeps only the README wording about the minimum version.
- **Evidence:** Read: .github/workflows/ci.yml:61; .github/workflows/release.yml:75; README.md:102; plugin/README.md:16; tests/docs.test.ts:82-92; tests/release-workflow.test.ts:130-135. Ran: the planned `hooks.json` shape passes `claude plugin validate --strict` on 2.1.336 and 2.1.341. Hook behaviour at run time on 2.1.336 was not tested.

### 2.20 [minor] T04's second test case cannot be built as written: there is no provider cassette

- **Where:** P2-T04 failing test, second case
- **Problem:** The case reads 'a provider request under a cassette leaves a line with purpose `model`'. No fixture file names the provider host; provider transport tests use a local stream harness.
- **Change asked for:** Build the case with `tests/lib/messages-stream.ts` and `tests/lib/net-harness.ts`, as `tests/llm-transport.test.ts` does, and assert purpose `model` with whatever mode and outcome that path gives.
- **Evidence:** Read: a grep for `api.anthropic.com` under tests/fixtures matches 0 files; tests/lib/messages-stream.ts and tests/lib/net-harness.ts exist and serve the provider tests.

### 2.21 [minor] `prompt_sha256` is defined over 'instructions and material', but the templates do not split that way

- **Where:** D3; D11 trace equivalence; P2-T07
- **Problem:** The runner map says templates are used in three layouts (as system, as a user turn, user only) with fenced data interpolated inline. A hash 'over the instructions and material' of the brief has no defined counterpart in what Tier 2 sends, so the cross-tier hash test could pass or fail for reasons unrelated to the prompt.
- **Change asked for:** Define one function per role that returns the parts (`system` or null, `user`). `prompt_sha256` is the hash of a fixed serialisation of those parts. The brief prints the parts under fixed headings. T07's test compares the hash with the bytes the scripted generator received in Tier 2.
- **Evidence:** <scratch>/map-runner.md:184 ('templates are used in three different layouts'). Taken from the map.

### 2.22 [minor] The CLI bundle budget is lowered in the last task, after all the code that grows it

- **Where:** P2-T23; R9
- **Problem:** T23 drops the budget from 7 MiB to 4.75 MiB. The minified CLI is 4.1 MiB today, and T05 to T18 add the action core and seven role entries. If the bundle is over by T23, no task owns the fix.
- **Change asked for:** Lower the budget in T05, so the task that pushes the bundle over sees it.
- **Evidence:** Read: tests/plugin-package.test.ts:322-331 (budgets, and the comment giving 4.1 MiB minified).

### 2.23 [minor] Two docs-only facts have no task: `CLAUDECODE` in IDE terminals, and user rules beating a hook's allow

- **Where:** A7; spike table rows marked FROM DOCS ONLY; A1; P2-T01
- **Problem:** A7's refusal message and README wording rest on the docs saying an IDE's integrated terminal sets `CLAUDECODE`. A1 rests on the docs saying a user's deny or ask rule beats the guard's allow, which decides whether an agent write prompts. Neither has a check or a planned outcome for 'the docs are wrong'.
- **Change asked for:** Add two by-hand rows to T01. (g) In an editor's integrated terminal, print whether the two variables are set. If set, the refusal message says to use a terminal outside the editor; if not, drop A7. (h) With a user ask rule on Write, run one agent write and record whether it prompts. If it does, the README says so and the nightly sets its own permission settings.
- **Evidence:** Plan spike table: 'CLAUDECODE is also set in IDE terminals: FROM DOCS ONLY' and 'user deny and ask rules beat a hook's allow: FROM DOCS ONLY'. I did not test either.
