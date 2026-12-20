// bin/cli/research.ts — `pensmith research`: find and screen sources into the library.
//
// Research is three steps, each of which leaves a file under `.paper/research/`
// (bin/lib/research-store.ts) so that it can stop and be taken up again, in
// either tier:
//
//   1. Scopes. The topic disambiguator proposes search scopes (an agent
//      action, bin/lib/actions/roles.ts). One scope is the choice. Several
//      are kept in the scope decision (bin/lib/research-gate.ts) for the
//      user: a person at a terminal is asked, --yolo takes the first, and
//      without a terminal the decision is printed and this exits 3. An answer
//      that cannot be used falls back to the topic as the one query.
//   2. Search. The registries are searched under the scope chosen, which asks
//      no model. What is found is kept, each work under an id (c1, c2, ...).
//      When no registry answers, research refuses (exit 2): nothing is kept,
//      it is not recorded as done, since no answer is not "found none".
//   3. Evaluation. The source evaluator judges the candidates (an agent
//      action), and the sources decision is kept for the user: the ones it
//      kept, all chosen. When it gave no usable answer, or kept none, every
//      candidate is offered with none chosen, and --yolo adds nothing (exit 2,
//      research not marked done). Once the user has chosen, the sources are
//      merged into .paper/LIBRARY.json (bin/lib/library.ts), which writes
//      CITATIONS.bib and CITATIONS.ris from it. A work the library already
//      holds keeps its citekey, and nothing already in it (a source added with
//      `pensmith add`, an entry edited by hand) is removed or rewritten. A
//      paper whose goal is learning then gets its TUTORIAL.md.
//
// In a terminal one run goes as far as the user's answers allow, asking a
// model through the same actions a worker answers inside Claude Code. Inside
// Claude Code pensmith calls no model, so a run does the one step the files
// say is next if it needs none (apply a chosen scope or sources, or search)
// and refuses one that does; `next --json` hands the two model steps out as
// actions, and the search and the choices as steps of this verb.
//
// Without a terminal each decision keeps its proposal (.paper/gates/) and
// prints it as JSON with exit 3; `pensmith gate answer <ref> <option>`
// continues from there with the user's answer, under the --queries it was
// asked under.
//
// The key's value is never printed here; complete() alone puts it in a header.

import { defineCommand } from 'citty';
import path from 'node:path';
import type { z } from 'zod';
import { loadPrompt } from '../lib/prompt-loader.js';
import { mergeCandidates, updateLibrary } from '../lib/library.js';
import { paperDir, projectRoot } from '../lib/paths.js';
import type { SourceCandidate } from '../lib/schemas/source-candidate.js';
import { modelUnavailable, refuseNoModel } from '../lib/anthropic.js';
import { PaperLinkError } from '../lib/atomic-write.js';
import { isCostCapRefusal } from '../lib/budget.js';
import { GenerationError, InsideClaudeCodeError } from '../lib/generator.js';
import { insideClaudeCode, refuseInsideClaudeCode, typedByUser } from '../lib/host.js';
import { ask, canAskInTerminal } from '../lib/prompts.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { closeGate, readGate, stopForAnswer, type CapturedBy, type GateName, type GateRecord } from '../lib/gates.js';
import { capturedByOf, recordApproval } from '../lib/approvals.js';
import { readIntake } from '../lib/intake-record.js';
import { isNoLlmMode } from '../lib/placeholder.js';
import { RegistriesUnreachableError, runResearchOrchestrator } from '../lib/research-orchestrator.js';
import { identified } from '../lib/research-request.js';
import {
  askedUnder, asksAModel, candidatesShown, keepEvaluation, keepFallbackScope, keptCandidates, KeptCandidatesSchema, noneChosenBecause,
  openScopeGate, openSourcesGate, researchStage, SCOPE_PENDING, ScopesKeptSchema, SOURCES_PENDING, waitingDecision, type KeptCandidates,
} from '../lib/research-gate.js';
import { dropResearchFiles, readCandidates, researchStep, writeCandidates, writeScopes, type ResearchStep, type Scope } from '../lib/research-store.js';
import { isOfflineMode, OFFLINE_SKIP_NOTE } from '../lib/network-mode.js';
import { closeRefusedWork, runToEnd } from '../lib/actions/run-agent.js';
import { readGoalFromConfig, renderLearningEndState, stopAfterResearchFor } from './goal.js';

/** What Claude does in place of a new search, in the words of the refusal given inside Claude Code. */
const SCREENS = 'finds and screens the sources';

type Result = Record<string, unknown>;

/** What a step returns when it moved research on and the files say what is next: a terminal goes on from there, Claude Code stops. */
const MOVED = Symbol('moved');

/** The candidates whose citekeys are `keys`, in the order found. */
function candidatesNamed(candidates: SourceCandidate[], keys: readonly string[]): SourceCandidate[] {
  return candidates.filter((c) => keys.includes(c.citekey));
}

/** Ask the person at the terminal which scope to search; its place in `scopes`. */
async function askScope(scopes: Scope[]): Promise<number> {
  const answer = await ask({
    id: 'scope',
    kind: 'select',
    label: 'Which research scope should I use?',
    options: scopes.map((sc) => ({ value: sc.label, label: sc.label, hint: sc.queries.slice(0, 2).join(', ') })),
    default: scopes[0]!.label,
  });
  const value = (answer as { value: string }).value;
  const at = scopes.findIndex((sc) => sc.label === value);
  if (at === -1) {
    // Say so rather than silently falling through to the default.
    process.stderr.write(
      `pensmith research: WARN — scope selection returned unrecognised value "${value}"; falling back to first scope "${scopes[0]!.label}".\n`,
    );
  }
  return Math.max(0, at);
}

/** Ask the person at the terminal which candidates to keep; their citekeys. */
async function askCandidates(candidates: SourceCandidate[], evaluated: boolean): Promise<string[]> {
  const answer = await ask({
    id: 'candidates',
    kind: 'multiselect',
    label: `Select candidates to keep (${candidates.length} found):`,
    options: candidates.map((c) => ({
      value: c.citekey,
      label: `[${c.source}] ${c.title.slice(0, 60)}${c.title.length > 60 ? '…' : ''} (${c.year ?? '?'})`,
      hint: c.authors.slice(0, 2).join(', '),
    })),
    default: evaluated ? candidates.map((c) => c.citekey) : [],
  });
  const value = (answer as { value: unknown }).value;
  return Array.isArray(value) ? value.map(String) : [];
}

/** Print the kept scope choice (`scopes`, the ones an answer chooses from) and stop for the author's answer (exit 3). */
function showScopes(record: GateRecord, scopes: Scope[]): Result {
  return stopForAnswer(
    'pensmith research: choosing the search scope needs the user, and there is no terminal to ask in; the scopes are kept until they answer.',
    record,
    SCOPE_PENDING,
    { scopes },
  );
}

/** Print the kept candidates (`kept`, the ones an answer chooses from) and stop for the author's choice (exit 3). */
function showCandidates(record: GateRecord, kept: KeptCandidates): Result {
  const because = noneChosenBecause(kept);
  return stopForAnswer(
    'pensmith research: choosing which sources to keep needs the user, and there is no terminal to ask in; the candidates are kept until they answer.' +
      (because ? ` ${because}, so none is chosen for them.` : ''),
    record,
    SOURCES_PENDING,
    candidatesShown(kept),
  );
}

/**
 * The most queries `--queries` lets research search: every one when it is not
 * given, else the positive whole number it names; null when it names none.
 */
function queryLimit(raw: unknown): number | null {
  if (raw === undefined) return Infinity;
  const text = typeof raw === 'string' ? raw.trim() : '';
  return /^[1-9]\d*$/.test(text) ? Number(text) : null;
}

/** Refuse a --queries value that names no number of queries (exit 2). */
function refuseQueries(raw: unknown, kept: boolean): Result {
  process.stderr.write(
    `pensmith research: --queries takes a whole number of queries, 1 or more (got ${JSON.stringify(raw)}` +
      `${kept ? ', kept with the scope choice' : ''}). Nothing was searched.\n`,
  );
  process.exitCode = EXIT_REFUSED;
  return { ok: false, mode: 'usage' };
}

/** The decision kept for `gate` while it still applies (research-gate.ts); one that does not is dropped. */
async function keptDecision<S extends z.ZodTypeAny>(root: string, gate: GateName, schema: S): Promise<{ record: GateRecord; kept: z.infer<S> } | null> {
  const kept = waitingDecision(root, gate, schema);
  if (kept === null && readGate(root, gate) !== null) await closeGate(root, gate);
  return kept;
}

/**
 * Whether `research` would ask a model: only to propose the scopes, or to
 * judge what was found, and not where a decision is kept to apply, show or
 * answer. Inside Claude Code a step that asks one is refused; `--dry-run`
 * asks this of the verb.
 */
export function asksModel(_args: Record<string, unknown>, root: string): boolean {
  return asksAModel(researchStage(root));
}

export const researchCommand = defineCommand({
  meta: {
    name: 'research',
    description: 'Discover sources and build the working library.',
  },
  args: {
    queries: {
      type: 'string',
      description: 'Search at most this many of the chosen scope\'s queries (default: all of them).',
    },
    yolo: {
      type: 'boolean',
      description: 'Skip approval gates.',
      default: false,
    },
  },
  async run({ args }) {
    // A --yolo on the command line is the user's own only in a terminal. Inside
    // Claude Code the session holds the command line, and what it types is not
    // the user's word: the decisions stay kept for their answer.
    const yolo = typedByUser(args.yolo === true);
    const inside = insideClaudeCode();
    const root = projectRoot();
    // This run's --queries; a scope choice kept without a terminal brings its own.
    let queries: unknown = args.queries;
    let limit = queryLimit(queries);
    if (limit === null) return refuseQueries(queries, false);

    // Both prompts load first: one that drifted from its pinned hash stops the run here.
    loadPrompt('topic-disambiguator');
    loadPrompt('source-evaluator');

    const libraryPath = path.join(paperDir(), 'LIBRARY.json');
    const bibPath = path.join(paperDir(), 'CITATIONS.bib');
    const risPath = path.join(paperDir(), 'CITATIONS.ris');

    /**
     * Offline (--offline / --dry-run): searching is nothing but network
     * calls. Stop before the model and before any write, so an existing
     * library is never replaced by an empty one.
     */
    const offline = (): Result => {
      process.stdout.write(
        `pensmith research: ${OFFLINE_SKIP_NOTE} — no sources were queried; LIBRARY.json and CITATIONS.bib left unchanged.\n`,
      );
      return { ok: false, mode: 'offline' };
    };

    /**
     * Why a step that asks a model cannot be taken: inside Claude Code
     * pensmith calls none, and in a terminal a key must be configured first
     * (PENSMITH_NO_LLM answers from the offline mock inside complete(), so it
     * needs none). The key's value is never printed. Null when it can.
     */
    const noModelHere = async (): Promise<Result | null> => {
      if (inside) return refuseInsideClaudeCode('pensmith research', SCREENS);
      const noModel = await modelUnavailable();
      return noModel ? refuseNoModel('research', noModel, SCREENS) : null;
    };

    /** Stamp the --queries this run searches under on the decisions kept, so that the answer to one searches under it. */
    const stampQueries = async (): Promise<void> => {
      for (const gate of ['research-scope', 'research-candidates'] as const) {
        const record = readGate(root, gate);
        if (record !== null) await askedUnder(root, record, queries);
      }
    };

    /** Inside Claude Code a run takes one step, and says which. */
    const stepped = (what: string): Result => {
      process.stdout.write(`pensmith research: ${what}\n`);
      return { ok: true, mode: 'step' };
    };

    // ── The sources chosen: the merge into the library, and the end of research. ──
    const finish = async (offered: number, chosen: SourceCandidate[], how: { ref: string; capturedBy: CapturedBy } | null): Promise<Result> => {
      // The choice goes on record, with how it was given, before the library takes it. Keeping none is no approval.
      if (how && chosen.length > 0) {
        await recordApproval(root, { gate: 'research-candidates', ref: how.ref, options: chosen.map((c) => c.citekey), capturedBy: how.capturedBy });
      }
      if (chosen.length === 0) {
        process.stderr.write(
          `pensmith research: WARN — 0 candidates remain after discovery ` +
          `(${offered > 0 ? 'none chosen at the approval gate' : 'the searches that were answered found none'}); ` +
          `nothing added to LIBRARY.json.\n`,
        );
      }
      // The orchestrator marked each candidate its own record shows as
      // retracted; the library keeps the flag, and CITATIONS.bib carries it as
      // note = {RETRACTED}.
      // The run is recorded even when it found nothing: it is how the router
      // knows research is done (`pensmith add` writes the library too).
      const merged = await updateLibrary(root, (lib, at) => {
        lib.researched_at = at;
        // The orchestrator already merged each work's records under the
        // discipline's source preference, so these are one candidate per work.
        return mergeCandidates(lib, chosen, at);
      });
      // The decision is closed after what it decided is kept, and research starts from the topic next time.
      await dropResearchFiles(root);
      await closeGate(root, 'research-candidates');
      // A paper that stops after research has no section to carry its provenance: this is where it is written.
      if (stopAfterResearchFor(readGoalFromConfig(root))) await renderLearningEndState(root);
      const added = merged.works.filter((w) => w.status === 'added').length;
      process.stdout.write(
        `pensmith research: ${added} new, ${merged.works.length - added} already in the library; ` +
        `wrote ${libraryPath} and ${bibPath} / ${risPath}\n`,
      );
      return { ok: true, library: libraryPath, bib: bibPath, ris: risPath };
    };

    // ── The sources decision: the user's answer, --yolo, a prompt, or the same decision shown again. ──
    const settleSources = async (record: GateRecord, kept: KeptCandidates): Promise<Result> => {
      let keys: string[];
      let capturedBy: CapturedBy;
      if (record.answer) {
        keys = record.answer.options;
        capturedBy = capturedByOf(record);
      } else if (yolo) {
        if (!kept.evaluated) {
          // Nothing is recommended, so there is nothing for --yolo to keep. The decision stays for the user.
          process.stderr.write(
            `pensmith research: --yolo keeps the candidates the source evaluator keeps, and ${kept.kept_none === true ? 'it kept none' : 'it gave no usable answer'}, so nothing was added ` +
            `to LIBRARY.json and research is not marked done. Run \`pensmith research\` without --yolo to choose ` +
            `from the ${kept.candidates.length} candidates yourself.\n`,
          );
          process.exitCode = EXIT_REFUSED;
          return { ok: false, mode: 'evaluation-failed' };
        }
        keys = record.default;
        capturedBy = 'yolo';
      } else if (canAskInTerminal(process.stdout)) {
        keys = await askCandidates(kept.candidates, kept.evaluated);
        capturedBy = 'terminal';
      } else {
        return showCandidates(await askedUnder(root, record, args.queries), kept);
      }
      return finish(kept.candidates.length, candidatesNamed(kept.candidates, keys), { ref: record.ref, capturedBy });
    };

    // ── The scope decision: chosen as the sources are, and written as the scope the search is made under. ──
    const settleScope = async (record: GateRecord, scopes: Scope[]): Promise<Result | typeof MOVED> => {
      if (!record.answer && !yolo && !canAskInTerminal(process.stdout)) {
        // Asked again under another --queries: the answer searches under the one asked last.
        return showScopes(await askedUnder(root, record, args.queries), scopes);
      }
      // The choice is searched under the --queries it was asked under, unless this run names its own.
      queries ??= record.args['queries'];
      limit = queryLimit(queries);
      if (limit === null) return refuseQueries(queries, true);
      let at: number;
      let capturedBy: CapturedBy;
      if (record.answer) {
        const chosen = record.answer.options[0];
        at = Math.max(0, scopes.findIndex((sc) => sc.label === chosen));
        capturedBy = capturedByOf(record);
      } else if (yolo) {
        at = 0;
        capturedBy = 'yolo';
      } else {
        at = await askScope(scopes);
        capturedBy = 'terminal';
      }
      // The choice goes on record, with how it was given, before it is searched under. A
      // scope's label is a model's text, so the line names the scope by its place in the list.
      await recordApproval(root, { gate: 'research-scope', ref: record.ref, options: [`scope ${at + 1}`], capturedBy });
      await writeScopes(root, { scopes, chosen: at + 1, ...(typeof queries === 'string' ? { queries } : {}) });
      await closeGate(root, 'research-scope');
      return MOVED;
    };

    // ── The step that proposes the scopes. ──
    const proposeScopes = async (): Promise<Result | typeof MOVED> => {
      if (isOfflineMode()) return offline();
      const intake = readIntake(root);
      if (!intake) {
        process.stderr.write(
          'pensmith research: WARN — no intake found in .paper/; continuing with no assignment context (run `pensmith new` first).\n',
        );
      }
      // Under PENSMITH_NO_LLM no model ran, so there is no answer to read; saying
      // the answer was bad would report a model fault that never happened.
      if (isNoLlmMode()) {
        process.stderr.write(
          `pensmith research: WARN — no model ran (PENSMITH_NO_LLM), so no search scopes were proposed; ` +
          `searching the topic as one query.\n`,
        );
        await keepFallbackScope(root, intake?.topic ?? '');
        return MOVED;
      }
      const request = { role: 'topic-disambiguator', section: null, force: false } as const;
      let ran: Awaited<ReturnType<typeof runToEnd>>;
      try {
        ran = await runToEnd(root, request);
      } catch (e) {
        // A reply that is no JSON is no scope list: the topic stands as the one scope, as it always did. Anything
        // else (the paper at its cost cap, a link, no model inside Claude Code, a call that failed, an answer
        // that came to nothing) is a refusal of its own, and stops here as it always did.
        if (!(e instanceof GenerationError && e.code === 'LLM_BAD_JSON')) throw e;
        await keepFallbackScope(root, intake?.topic ?? '');
        // The action the call left open is closed: with the scopes kept, issuing the work again meets the refusal that does it.
        await closeRefusedWork(root, request);
        process.stderr.write('pensmith research: WARN — topic-disambiguator response is not valid JSON; falling back to single-scope with topic as query.\n');
        return MOVED;
      }
      if (!ran.ok) {
        process.stderr.write(`pensmith research: the search scopes cannot be proposed: ${ran.reason}\n`);
        process.exitCode = EXIT_REFUSED;
        return { ok: false, mode: 'refused' };
      }
      switch (ran.outcome.kind) {
        case 'accepted':
          return MOVED;
        case 'failed':
          // The topic stands as the one scope (the role kept it); the problems are this terminal's to show.
          process.stderr.write(
            `pensmith research: WARN — the topic disambiguator gave no usable answer (${ran.outcome.problems.join('; ').slice(0, 120)}); ` +
            `falling back to single-scope with topic as query.\n`,
          );
          return MOVED;
        case 'refused':
          // The paper changed under the action while the model wrote, or its brief did.
          process.stderr.write(`pensmith research: ${ran.outcome.message} Nothing was searched.\n`);
          process.exitCode = EXIT_REFUSED;
          return { ok: false, mode: 'refused' };
      }
    };

    // ── The search of the registries under the scope chosen. ──
    const search = async (at: Extract<ResearchStep, { step: 'search' }>): Promise<Result | typeof MOVED> => {
      if (isOfflineMode()) return offline();
      queries ??= at.scopes.queries;
      limit = queryLimit(queries);
      if (limit === null) return refuseQueries(queries, true);
      // A terminal goes on to a model after the search, so the key is looked for before the registries are asked.
      if (!inside) {
        const noModel = await modelUnavailable();
        if (noModel) return refuseNoModel('research', noModel, SCREENS);
      }
      const { topic, discipline, assignment } = readIntake(root) ?? { topic: '', discipline: 'other', assignment: '' };
      const searched = at.scope.queries.slice(0, limit);
      let found: SourceCandidate[];
      try {
        found = await runResearchOrchestrator(searched, { topic, discipline, assignment });
      } catch (e) {
        if (!(e instanceof RegistriesUnreachableError)) throw e;
        // No answer is not "found none": nothing is kept, and research is
        // left to run again, so the paper never goes on with an empty library.
        process.stderr.write(
          `pensmith research: ${e.message}. Nothing was found or added, LIBRARY.json is unchanged and research is not marked done. ` +
          `Check the network connection (and any proxy), then run \`pensmith research\` again.\n`,
        );
        process.exitCode = EXIT_REFUSED;
        return { ok: false, mode: 'registries-unreachable' };
      }
      // Nothing found is a result: research is done, with no source to judge.
      if (found.length === 0) return finish(0, [], null);
      await writeCandidates(root, { scope: at.scope.label, searched, candidates: identified(found) });
      return MOVED;
    };

    // ── The evaluation of what was found. ──
    const evaluate = async (at: Extract<ResearchStep, { step: 'evaluate' }>): Promise<Result | typeof MOVED> => {
      if (isOfflineMode()) return offline();
      const ids = at.found.candidates.map((c) => c.id);
      if (isNoLlmMode()) {
        process.stderr.write(`pensmith research: WARN — no source evaluator ran (PENSMITH_NO_LLM); all ${ids.length} candidates go on unjudged.\n`);
        await keepEvaluation(root, at.found, at.sha256, 'unjudged', ids);
        return MOVED;
      }
      const request = { role: 'source-evaluator', section: null, force: false } as const;
      let ran: Awaited<ReturnType<typeof runToEnd>>;
      try {
        ran = await runToEnd(root, request);
      } catch (e) {
        // The paper is at its cost cap, its cap cannot be read, config.toml
        // (where the cap is kept) is a link out of .paper/, or no model is called
        // inside Claude Code: each is a refusal of its own, not a bad answer.
        if (isCostCapRefusal(e) || e instanceof PaperLinkError || e instanceof InsideClaudeCodeError) throw e;
        // A call that failed gives no answer: nothing is kept on its own, and the action it left open is closed.
        await keepEvaluation(root, at.found, at.sha256, 'unusable', []);
        await closeRefusedWork(root, request);
        process.stderr.write(`pensmith research: WARN — the source evaluator gave no usable answer (${e instanceof Error ? e.message : String(e)}); no candidate is kept unless you choose it.\n`);
        return MOVED;
      }
      if (!ran.ok) {
        process.stderr.write(`pensmith research: the candidates cannot be judged: ${ran.reason}\n`);
        process.exitCode = EXIT_REFUSED;
        return { ok: false, mode: 'refused' };
      }
      switch (ran.outcome.kind) {
        case 'accepted': {
          const next = researchStep(root);
          if (next.step === 'choose-sources' && next.evaluation.outcome === 'kept_none') {
            process.stderr.write(`pensmith research: WARN — the source evaluator kept none of the ${ids.length} candidates; no candidate is kept unless you choose it.\n`);
          }
          return MOVED;
        }
        case 'failed':
          // Every answer was refused; the role kept every candidate for the user to choose from, none chosen.
          process.stderr.write(`pensmith research: WARN — the source evaluator gave no usable answer (${ran.outcome.problems.join('; ')}); no candidate is kept unless you choose it.\n`);
          return MOVED;
        case 'refused':
          process.stderr.write(`pensmith research: ${ran.outcome.message} Nothing was kept.\n`);
          process.exitCode = EXIT_REFUSED;
          return { ok: false, mode: 'refused' };
      }
    };

    // Each pass takes the step the kept decisions and files say is next. A terminal goes on to the one after it; inside Claude Code it is the only one this run takes.
    for (let pass = 0; pass < 12; pass++) {
      // 1. The sources decision kept for the user: nothing is searched or judged again, so this needs neither the network nor a key.
      const sources = await keptDecision(root, 'research-candidates', KeptCandidatesSchema);
      if (sources) return settleSources(sources.record, sources.kept);

      // 2. The scope decision kept for the user.
      const scope = await keptDecision(root, 'research-scope', ScopesKeptSchema);
      if (scope) {
        if (isOfflineMode()) return offline();
        // The scope chosen is searched under, and the run goes on to a model, so a terminal needs its key before it takes the choice.
        if (!inside) {
          const noModel = await modelUnavailable();
          if (noModel) return refuseNoModel('research', noModel, SCREENS);
        }
        const settled = await settleScope(scope.record, scope.kept.scopes);
        if (settled !== MOVED) return settled;
        if (inside) return stepped('the search scope is chosen; the registries are searched next.');
        continue;
      }

      // 3. The step the files say is next. One that asks a model is taken only where one can be asked.
      const at = researchStep(root);
      if (asksAModel(at.step) && !isOfflineMode()) {
        const refused = await noModelHere();
        if (refused) return refused;
      }
      let did: Result | typeof MOVED;
      switch (at.step) {
        case 'scopes':
          did = await proposeScopes();
          if (did === MOVED) await stampQueries();
          break;
        case 'search':
          did = await search(at);
          if (did === MOVED && inside) return stepped(`found ${readCandidates(root)?.file.candidates.length ?? 0} candidate sources for the scope; they are judged next.`);
          break;
        case 'evaluate':
          did = await evaluate(at);
          if (did === MOVED) await stampQueries();
          break;
        case 'choose-scope':
          // The decision these files wait on is not kept: it is kept again, for the user to answer.
          await openScopeGate(root, at.scopes.scopes, typeof queries === 'string' ? queries : at.scopes.queries);
          // Inside Claude Code the stream asks it next, as a question; this step has nothing of the scopes to print.
          if (inside) return stepped('the choice of search scope is kept again; it is asked next.');
          did = MOVED;
          break;
        case 'choose-sources':
          await openSourcesGate(root, keptCandidates(at.found, at.evaluation), typeof queries === 'string' ? queries : undefined);
          if (inside) return stepped('the choice of sources is kept again; it is asked next.');
          did = MOVED;
          break;
      }
      if (did !== MOVED) return did;
    }
    throw new Error('research went on through more steps than it has');
  },
});

export default researchCommand;
