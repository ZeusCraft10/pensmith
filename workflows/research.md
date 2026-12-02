# pensmith research

> Survey existing literature for the paper topic — disambiguate the scope,
> generate queries, run all 7 source adapters in parallel, dedupe by DOI,
> mark retracted works from their own records, persist LIBRARY.json, and write the canonical
> `.paper/CITATIONS.bib` (D-20) that the verify verb reads at Pass-1 time.

<capability_check>
required:
  - Task
  - Zotero MCP

degrade_if_missing:
  - if no Task: run sequentially (slower)
  - if Zotero MCP present AND authenticated (ZOTERO_API_KEY set): wire the real MCP-backed Zotero client into the zotero-mcp adapter (setZoteroClientForTest) so its search() pulls + normalizes Zotero items into SourceCandidate[] — Zotero is USED AS A SOURCE alongside the other 7 adapters
  - if Zotero MCP absent OR configured-without-ZOTERO_API_KEY: SKIP the Zotero pull, note the skip in the research log, and continue on the other 7 adapters — research is NOT broken (RSCH-06 / ARCH-03 absence-non-breaking)
</capability_check>

## Overview

`pensmith research` is the second verb in the workflow (intake → **research** →
outline → ...). It consumes `.paper/INTAKE.md`, produces `.paper/LIBRARY.json`
and `.paper/CITATIONS.bib`, and is the only verb in Phase 3 that talks to
external HTTP APIs (through `bin/lib/http.ts`, with cassette-mocked
deterministic replay in CI per `bin/lib/http-mock.ts`).

The implementation lives in `bin/cli/research.ts` (created by Plan 07). The
workflow body below is the prompt that drives the verb under both Tier 1
(Task) and Tier 2 (shell).

## Steps

1. (see Body below)

## Outputs

- `.paper/LIBRARY.json` — deduped SourceCandidate[] with provenance + `retracted` flags
- `.paper/CITATIONS.bib` — canonical BibTeX, written through `bin/lib/bibtex-write.ts` (D-19 citation-js chokepoint, D-20 canonical BibTeX, D-07 atomic-write chokepoint)

## Body

1. **Read `.paper/INTAKE.md`** for topic + discipline + tone + citation style.

2. **Disambiguate topic + generate queries** (RSCH-02): invoke `templates/prompts/topic-disambiguator.md` (D-12 LOCKED slug per Plan 03 CONTEXT D-12) → `{scopes: [{label, queries}]}` JSON. In `--yolo` mode, pick scope #1; otherwise present to user for selection (via `AskUserQuestion` if available, else stdin via `@clack/prompts`). With no terminal, the scopes are kept in `.paper/gates/research-scope.json` and printed as one JSON line with exit 3; `pensmith gate answer <ref> <label>` searches the chosen scope, under the `--queries` research was run with. The candidate approval in step 6 works the same way (`research-candidates`, several keys comma-separated, or `all` / `none`), and approving a kept list searches and screens nothing again.

3. **Run adapters in parallel** (RSCH-03 / RSCH-04):
   - `import { sources } from 'bin/lib/sources/index.ts'` (the registry has 7 entries: `crossref`, `openalex`, `arxiv`, `pubmed`, `semanticscholar`, `unpaywall` and `zotero-mcp`).
   - For each `query × each adapter`, call `sources[adapter].search(query)`.
   - **Zotero as a source (RSCH-06):** the `zotero-mcp` adapter's `search()` returns `[]` UNLESS Zotero MCP is present AND authenticated (`ZOTERO_API_KEY` set) AND a client is wired. When present + authenticated, the Tier-1 workflow body wires the real MCP-backed Zotero client INTO the adapter via `setZoteroClientForTest(client)`; the adapter's `search()` then PULLS from that client and NORMALIZES the results to `SourceCandidate[]` (`source: 'zotero-mcp'`). Those candidates flow through the SAME dedup + scoring + retraction cross-check (Step 5) as every other adapter — i.e. Zotero is actually USED AS A SOURCE, not a documentation-only stub. In Tier 2 (no MCP transport) or when Zotero is absent / unauthenticated, `search()` returns `[]`, research leaves Zotero out and proceeds on the other adapters (the declared `capability_check` fallback above — research is never broken by Zotero's absence). A wired client that fails is reported like any other registry that did not answer: Zotero is named as not searched, never counted as having found nothing.
   - **Zotero is a SOURCE PROVIDER, not a verb.** It is an entry in the `sources` registry and a doctor presence probe; it adds no verb (`bin/lib/verbs.ts` UX02_VERBS is unchanged).
   - A search that gets no answer (a network or proxy failure, a 429 or 5xx after retries, a 403, an answer that cannot be read) is not "found none". Each registry that did not answer is named in a WARN, and research goes on with the others. When no registry answers any search, research refuses (exit 2): nothing is added, LIBRARY.json is unchanged and research is not marked done, so the router sends the paper back to research.
   - Deduplicate by DOI; preserve provenance (which adapter found it first).
   - Emit a UNION `SourceCandidate[]` (D-14).

4. **Evaluate candidates** (RSCH-02 second half): invoke `templates/prompts/source-evaluator.md` on the deduped `SourceCandidate[]`. Each candidate goes in under an id of its own (`c1`, `c2`, ...), as JSON inside the untrusted-data fence (titles and abstracts are third-party text), and the answer is structured JSON, `{verdicts: [{id, keep, reason}]}`, one verdict per id, checked in code and sent back once when it is not. Keep the candidates with `keep: true`. When the evaluator gives no usable answer (the call fails, or the second answer fails too), or keeps none of the candidates, nothing is kept on its own: the candidate approval gate offers every candidate with none selected, and `--yolo` adds nothing (exit 2; research is not marked done). Under `PENSMITH_NO_LLM` no evaluator runs and every candidate goes on unjudged. A retracted candidate is judged on relevance like any other, never dropped for the retraction alone (step 5).

5. **Cross-check retractions** (`bin/lib/sources/retraction-cross-check.ts`): mark each surviving candidate whose own record shows a retraction — Crossref `updated-by` with a retraction, partial retraction, withdrawal or removal notice (Retraction Watch's data among them), OpenAlex `is_retracted`, PubMed's "Retracted Publication" type, or a "RETRACTED:" / "WITHDRAWN:" title — with `retracted: true` and `retraction_details`. No request is made. Do **NOT** silently drop it: the library writes it into CITATIONS.bib with `note = {RETRACTED}`, and verify reports a citation of it as RETRACTED, which blocks until the author acknowledges it with `pensmith ack`.

   A retracted candidate is shown as `retracted: true` in the candidate approval gate, so the author sees it before choosing.

6. **Persist `.paper/LIBRARY.json`** (atomic via `bin/lib/atomic-write.ts`, D-07 chokepoint) with the dedup'd + filtered candidates (including any `retracted: true` survivors).

7. **`.paper/CITATIONS.bib` and `.paper/CITATIONS.ris`** are written from LIBRARY.json in the same update (`bin/lib/library.ts`, through `formatBibtex`): they are views of the library, never edited on their own. The verify verb reads CITATIONS.bib at Pass-1 time.

8. **Shell fallback** (TIER-06 equivalence path): `pensmith research [--queries <n>] [--yolo]`. `--queries <n>` searches at most the first n queries of the chosen scope (all of them by default); anything but a whole number of 1 or more is refused (exit 2) before anything is searched.
