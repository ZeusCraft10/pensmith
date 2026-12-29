# Settings, models and cost

## Flags

These work on any command where they apply. They can come before or after the command, as `--dry-run`, `--dry-run=true` or `--dryRun`, and `--no-dry-run` or `--dry-run=false` turns one off. A flag the command does not take, or a value other than true or false, is refused with exit 2 rather than ignored.

- `--dry-run`: print what a step would do and run nothing: no model call, no registry lookup, no file written. A command the real one would refuse as typed (a bad section number, `--slug` or `--max-parallel`, a section that is not in the outline, `plan <n> --research`) is described as refused, with the line the real command prints.
- `--offline`: make no network request. A lookup reports that it was skipped, and a citation that needs one stays UNRESOLVED.
- `--estimate`: print the projected token use and cost of what the command would still run, priced with the configured model, and run nothing. Inside Claude Code pensmith sends no tokens to a model, so it says that instead; `pensmith status` shows how many times Claude Code's agent was asked for the paper.
- `--show-prompts`: echo every model prompt to stderr.
- `--yolo`: skip the approval gates. It approves the outline, takes research's first search scope and keeps the sources its evaluator kept, applies a proposed citation repair to the draft (`pensmith plan N --revise`) and confirms the export. `pensmith sketch` goes on to intake with its thesis, and `pensmith add` does not ask about a remap. It never waives a citation verdict, never sends your paper to GPTZero and never keeps a retracted source. In a terminal it refuses to start when the estimated cost of what it would run is more than half of the cost cap.
  - **In Claude Code** you turn it on by typing `/pensmith --yolo`. What counts and how long it lasts is under [`--yolo` in Claude Code](claude-code.md#--yolo-in-claude-code).
- `pensmith done --score` / `--no-score`: give consent to send the paper text to GPTZero for the AI-likelihood score (kept for this paper), or skip the score for this run. `--score` is for a terminal: inside Claude Code it is refused, and pensmith asks you in the question dialog instead.

## Environment variables

| Variable | Purpose |
|----------|---------|
| `ANTHROPIC_API_KEY` | Model provider key, used only when `pensmith` runs in a terminal. Needed there for intake questions, research, outlines, plans and drafts. Inside Claude Code it is never used. |
| `PENSMITH_CONTACT_EMAIL` | Contact address sent only to the registries whose polite-use policies ask for one (Crossref, OpenAlex, Unpaywall and NCBI's PubMed service), in the `User-Agent`, to Crossref and OpenAlex also as a `mailto` parameter, and to Unpaywall as an `email` parameter. No other host gets it ([PRIVACY.md](../../PRIVACY.md) lists where it goes). Research and verify also wait less with it (see [Busy registries](#busy-registries)). Unpaywall needs it: without it, Pass 3 finds open-access text through OpenAlex only. |
| `PENSMITH_COST_CAP_USD` | The paper's cost cap in USD, a plain number such as `0.10` (default 5; 0 allows no paid calls, while a call that costs nothing still runs; see [Models and cost](#models-and-cost)). It overrides `cost_cap_usd` in `.paper/config.toml`. A value that is not a plain number refuses every model call, one that costs nothing too. |
| `PENSMITH_S2_API_KEY` | *Optional.* Semantic Scholar API key. Without one, all callers share one pool, which often refuses a search. |
| `GPTZERO_API_KEY` | *Optional.* Enables the AI-likelihood score during `pensmith done`, once you consent: asked once per paper, at a terminal (the default is no) or in Claude Code's question dialog (`Do not send` first), or given with `pensmith done --score` in a terminal, and kept in `.paper/config.toml`. Without consent nothing is sent, and the score is shown for your own information, not as a promise about any detector. |
| `ZOTERO_API_KEY` | *Optional.* Doctor reports whether a Zotero MCP server is configured; research does not read from Zotero yet in this alpha. |
| `PENSMITH_NO_LLM=1` | Test stub mode: every model call returns placeholder text, which verify, compile and done refuse. A stub run can never be exported. |

[PRIVACY.md](../../PRIVACY.md) lists every host pensmith contacts, when, and what it sends.

## Busy registries

Pensmith asks each registry no faster than its published limit. With a contact address (`PENSMITH_CONTACT_EMAIL`), Crossref allows three requests at a time: ten lookups or three searches a second. Without one it allows one request at a time: five lookups or one search a second.

A registry may still answer "too many requests" (HTTP 429), or 503 with a time to come back. Then every request of that kind waits out one shared pause, and stderr says so. How long a command waits is limited:

- about two minutes for each registry
- 15 seconds for Semantic Scholar searches without `PENSMITH_S2_API_KEY`
- five minutes at most for all registries together, where pauses that run at the same time count once.

After that each request is sent once.

A wait of more than 75 seconds is not sat out: the step says when the registry will answer again. OpenAlex does this when its daily allowance for searches is used up. Every user behind one network address shares that allowance, but a lookup by DOI is free and is still sent.

A citation that could not be checked stays UNRESOLVED until you run the step again. A registry that research could not search is named, because its works are missing from the results.

## Models and cost

Pensmith makes model calls only in a terminal, with your API key. Inside Claude Code it makes none, and the writing uses your session's own usage. In a terminal, a call goes by default to Anthropic's `claude-opus-5-5`, with the effort and output limit each step needs: drafting and outlining get the most, classifying a source or a claim the least.

To choose other models, write a `runtime.json` in pensmith's data folder (`~/.local/share/pensmith/` on Linux, `~/Library/Application Support/pensmith/` on macOS, `%LOCALAPPDATA%\pensmith\` on Windows):

```json
{
  "$schemaVersion": 1,
  "providers": {
    "anthropic": {
      "name": "anthropic",
      "apiKeyEnv": "ANTHROPIC_API_KEY",
      "defaultModel": "claude-opus-5-5",
      "roles": {
        "verify": { "model": "claude-haiku-5-5" },
        "write": { "effort": "high", "maxTokens": 64000 }
      }
    }
  }
}
```

- The first provider listed is the one used. Its `defaultModel` applies to every step a role does not override.
- The roles are `intake`, `research`, `evaluate` (judging search results), `outline`, `plan`, `write`, `revise` and `verify` (the advisory verifier passes). Each takes `model`, `effort` (`low`, `medium`, `high`, `xhigh` or `max`), `maxTokens` (the output limit, thinking included) and `expectedOutputTokens` (what the cost check assumes a call uses).
- An OpenAI-compatible server works too: `"name": "openai"`, with `baseUrl` for one you run (for example `http://127.0.0.1:11434/v1` for Ollama) and `"pricePerMtok": { "input": 0, "output": 0 }` when it costs nothing. `apiKeyEnv` must still name a variable that is set; a local server ignores its value.

## Requests to a model

Anthropic answers are streamed, so a long draft does not time out, and busy (429/529) answers are retried. An OpenAI-compatible server is sent one request per step (again only after a 429, or a failure that shows the request never reached it) and given up to 10 minutes to answer.

A request may have reached the model and got no answer:

- the connection broke after it was sent
- no answer came in time
- the server answered with a 5xx other than 529, as a gateway does for the server behind it.

Such a request is never sent again. It is written to `.paper/COSTS.jsonl` at its estimate, marked `"estimated": true`. So is an answer that carries no token counts.

A failure can show that a request never left:

- the name did not resolve
- the host or the network was unreachable
- the connection or the TLS handshake failed
- the proxy refused the tunnel.

Such a request is not charged. An address that refused the tunnel or its certificate is not asked again by the retries of that call, so run the step again once that is put right.

A stream can stop partway:

- the connection closes or resets, or goes quiet, after the answer began
- the body ends before its last event
- the answer is larger than the 32 MiB pensmith reads.

Such a request is never sent again. It is charged what it had used by then, or its estimate where it had counted nothing. If the model was still thinking and had reported no output, it is charged at least the output the step expects.

A step's output limit is lowered to the model's own where that is smaller (16,384 tokens for `gpt-4o` and `gpt-4o-mini`); a `maxTokens` you set is sent as set. An answer cut off at its output limit, or declined by the model, is never saved: the step fails, says why, and can be run again.

## The cost cap

Each call's cost is written to `.paper/COSTS.jsonl`, priced from the tokens the provider reports. Before every call pensmith checks that what the paper has spent so far plus the call's estimate stays within the cost cap: `PENSMITH_COST_CAP_USD` if set, else `cost_cap_usd` under `[budget]` in `.paper/config.toml`, else $5. A call that would pass it is refused before anything is sent, with exit status 2.

These refuse every model call too, rather than falling back to $5:

- A `.paper/config.toml` that cannot be parsed. The line and column are named.
- A `cost_cap_usd`, `warn_at_usd` or `PENSMITH_COST_CAP_USD` that is not a plain number of dollars, such as `"$0.10"`, `"1,50"` or `-1`. The value is quoted.
- A cap or a warning level written where pensmith does not read it. One line names the key.

A key is written where pensmith does not read it when it is one of these:

- `cost_cap_usd` or `warn_at_usd` at the top level or in a table other than `[budget]`
- a `[Budget]` spelled otherwise, or a `budget` that is not a table
- a key under `[budget]` that is neither of the two
- any other key whose name starts with `cost_cap` or `warn_at`.

`PENSMITH_COST_CAP_USD` overrides a valid file, and does not hide a misplaced one.

A `runtime.json` that cannot be used refuses every model call the same way, with one line that names the file and what is wrong:

- It is not valid JSON. The line and column are given where they can be told.
- It does not fit the settings above.
- A newer pensmith wrote it: upgrade pensmith, or restore a file this version can read.

`pensmith doctor` shows such a file as a failed check. A missing file means the defaults. `pensmith done` also [refuses a `.paper/config.toml` it cannot parse](export.md#the-verdicts-are-data-and-the-export-is-bound-to-them). With `--yolo` the cost cap's check reads the same file first and refuses with the line about the cap.

A cap of 0 allows no paid calls. A call that costs nothing, such as one to a local model whose `pricePerMtok` in `runtime.json` is 0, adds nothing to the total. It runs under any cap that can be read. While the cap cannot be read, it is refused like every other call.

Calls that run at the same time share the cap:

- Each call running holds its output limit against the cap.
- A call that would pass it while others run waits, and is checked again as each of them finishes. It is refused if the paper then has no room. Calls made behind a waiting one are checked in turn.
- The call let in beside the running ones, like a lone call, is checked at its usual cost and not at its limit.
- So a wave of sections, too, can end up to one call's output limit, less its usual cost, past the cap and no further. The next call is then refused.

`warn_at_usd` in the same table prints the running total once spending passes it. A model pensmith has no price for is costed at the highest rate it lists, with a warning.

```toml
[budget]
cost_cap_usd = 5.00
warn_at_usd = 2.00
```

## Style Match

Style Match is an **opt-in** feature. Point Pensmith at a folder of your own past writing (`--style-samples <dir>`). It builds a private, per-paper statistical profile of how you write: typical sentence length, vocabulary density, paragraph shape and common sentence openers. It uses that to help new sections **match your own established voice**.

It is dual-use, and we are direct about that:

- It **improves prose so it reads like your own past writing.** The profile is built from plain statistics — no external model, no network call — and stays inside your paper as `.paper/STYLE.json`.
- It **does not claim to make AI authorship invisible to detectors.** The separate AI-likelihood check reports a score as transparency; Style Match neither changes what that score means nor promises any particular result.
- It is intended for **matching your own voice** — not for passing off someone else's work as your own. The samples you provide should be your own writing.

To keep this honest at the tool level, Pensmith surfaces a transparency notice whenever the same writing samples were already used to style a different paper. That notice always prints; no flag can silence it.

## Personal details and secrets

- **Text you give pensmith goes to the model provider**. Intake's opt-in `--pii-redact` redacts these in the assignment and the saved intake answers: email addresses, phone numbers, US social security numbers, labelled ID numbers, personal names, full dates, IP addresses and IBAN bank account numbers. It reports what it redacted by kind and count, never by value. Anything else is stored and sent as written. It is best effort, not a promise that no personal detail is sent: a detail written in another shape, or run together with other digits, can be missed. The session log redacts keys and the same kinds of personal detail. See [PRIVACY.md](../../PRIVACY.md) for what each kind covers and what it does not.
- **Secrets are never logged**, only whether they are set.
