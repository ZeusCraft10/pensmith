// bin/lib/dry-run.ts — what a step would do, for `--dry-run`.
//
// A dry run never runs the verb. It says which step would run and what that
// step reads, writes, and which model and network calls it makes. The write
// chokepoint (atomic-write.ts) also refuses every write during a dry run, so a
// path that slips past the dispatcher still cannot change a file.
//
// Which step is next is not decided here or in the dispatcher. It is the
// action `pensmith next --json` would hand out (actions/resolve.ts), and
// describeNext puts that action into a line, so one piece of code names the
// step for both. It names the same step only while it is asked about the same
// paper and the same run, and a dry run differs from the run it describes in
// what it turns off or leaves undone for itself. Each such difference is
// kept out of the decision where it is made: the dry run's own offline and
// no-model settings are not the run's (network-mode.ts, placeholder.ts), and
// the settings of a paper an older pensmith laid out, which the run moves
// into .paper/ and the dry run does not, are read where they are
// (cli/goal-config.ts).
//
// Where the line's words come from depends on who reads it. In a terminal the
// reason is the router's, which names the commands a person there can type.
// Inside Claude Code the reader is a session with a shell, so the reason is
// the action's own (its `why` or its `message`), which holds no command and
// nothing a file, a model or a registry wrote, and a step that needs a model
// is not called the next step: pensmith calls no model there, and the action
// stream says so with a stop. What this file adds to those words there is the
// step as the engine names it (`pensmith <verb> <args>`, from the action's
// verb and arguments) and the account below.
//
// What a step reads and writes is not in the action, so describeStep keeps
// that account by verb, for a named command and for the next step alike. It
// names files by the section's folder. Inside Claude Code a folder name
// longer than any the engine makes is not repeated here: a hand-written
// outline can hold a slug that reads as a sentence, and the section is then
// named by its number. The action stream's own words do not repeat one either,
// but an agent action does carry it, in its id, its section, its paths and its
// task, where the folder's name is what names the work.

import { existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { isEngineSlug, workWhere } from './actions/attention.js';
import { actionStep, modelWork, stepOf, stepOfResolved, type EngineStep, type Resolved } from './actions/resolve.js';
import type { Envelope } from './actions/types.js';
import { styleProfileFile } from './drafter-request.js';
import { outlineUnderWay } from './gate-unfinished.js';
import { readGate } from './gates.js';
import { gptzeroConsentStage } from './honesty.js';
import { dialogCaptureRunning, yoloEstablished } from './host.js';
import { intakeFile } from './intake-record.js';
import { realRunNetworkMode } from './network-mode.js';
import { lastCheckedOutline, outlineListFile, readOutline, tableKind } from './outline-read.js';
import { outlineInputs } from './outline-request.js';
import { paperInputs } from './paper-inputs.js';
import { paperDir, paperOutlineFile, researchCandidatesFile, researchEvaluationFile, researchScopesFile, sectionAcknowledgements, sectionDraft, sectionGaps, sectionPlan, sectionVerification, sectionVerificationRecord } from './paths.js';
import { researchStage } from './research-gate.js';
import { disambiguatorInputs } from './research-request.js';
import { printableLine, shellQuote } from './printable.js';
import { RESEARCH_STAGES, type ResearchStep } from './research-store.js';
import { parseSectionNumber, resolveSectionSlug } from './section-slug.js';
import { sessionLogTarget } from './session-log.js';
import { classifySource } from './source-kind.js';
import { AGENCY_METADATA_HOSTS } from './sources/doi-content.js';
import { contactEmail } from './sources/work-record.js';
import { andList } from './verify/verdict-rows.js';
import type { Ux02Verb } from './verbs.js';

/** 1 inside Claude Code, where pensmith calls no model; 2 in a terminal. The action stream's own numbering. */
export type Tier = Envelope['tier'];

// The engine's steps are named in the action stream's terms (actions/resolve.ts).
export { stepOf, type EngineStep };

/** `step` as a person types it, in backticks. */
export const typedStep = (step: EngineStep): string => `\`pensmith ${[step.verb, ...step.args].join(' ')}\``;

/** The sentence that names the sections handed out beside the next step, or nothing when there is none. */
function alsoHanded(beside: readonly number[]): string {
  if (beside.length === 0) return '';
  const named = `${beside.length === 1 ? 'section' : 'sections'} ${andList(beside.map(String))}`;
  return ` The same step for ${named} is handed out beside it.`;
}

/** The first line of a dry run for the next step, and the step whose account follows it (null: nothing runs). */
export interface DryRunNext {
  lead: string;
  step: EngineStep | null;
}

const LEAD = 'pensmith --dry-run:';

/**
 * The next step of the paper, as a dry run says it: `resolved` is what
 * `next --json` would hand out. Every type of action is worded here, so a
 * type the stream starts to issue is already described. `beside` are the
 * numbers of the sections the stream would list beside a model's work for
 * whoever runs the loop (`parallel`).
 */
export function describeNext(resolved: Pick<Resolved, 'action' | 'decision' | 'question'>, tier: Tier, beside: readonly number[] = []): DryRunNext {
  const { action } = resolved;
  const nothing = (what: string): DryRunNext => ({ lead: `${LEAD} nothing to run: the next step is ${what}`, step: null });
  const loopHolds = (work: { role: string; section: { n: number } | null }): DryRunNext =>
    nothing(`work for a model (${modelWork(work.role, work.section?.n)}), which the engine hands to whoever runs the loop.${alsoHanded(beside)}`);
  switch (action.type) {
    case 'run':
    case 'stop': {
      const step = stepOf(action);
      // The router's reason is for a terminal only, and there is none for a step asked for by name.
      const why = tier === 2 ? resolved.decision?.why : undefined;
      if (why !== undefined) {
        if (step) return { lead: `${LEAD} the next step is ${typedStep(step)}, because ${why}.`, step };
        const state = action.type === 'stop' && action.reason === 'done'
          ? `the paper is finished (${why})`
          : `the paper needs attention (run \`pensmith status\`)${why ? `: ${why}` : ''}`;
        return { lead: `${LEAD} nothing to run — ${state}.`, step: null };
      }
      if (action.type === 'run') return { lead: `${LEAD} the next step is ${typedStep(action)}. ${action.why}`, step };
      // A step sent to a terminal is not one that runs where this is read.
      if (step) return { lead: `${LEAD} nothing to run here. ${action.message} In a terminal it is ${typedStep(step)}.`, step: null };
      return { lead: `${LEAD} nothing to run. ${action.message}`, step: null };
    }
    // A model's work. In a terminal the command that does it is the step, as
    // it always was; inside Claude Code the session does it, and no command
    // is named.
    case 'pending_agent': {
      const step = stepOf(action);
      if (tier === 2 && step) {
        const why = resolved.decision?.why ?? `work for a model on ${workWhere(action.section)} was handed out and is not answered yet`;
        return { lead: `${LEAD} the next step is ${typedStep(step)}, because ${why}.`, step };
      }
      return loopHolds(action);
    }
    // None of these is a step the engine runs: whoever runs the loop does the
    // work or asks the question. Only what the engine itself named is
    // repeated: not a question's text, and not a path.
    case 'agent':
      return loopHolds(action);
    case 'gate': {
      // In a terminal the question is asked at the prompt of the step that owns it, so that step is the one to type.
      const asks = tier === 2 ? stepOfResolved(resolved) : null;
      if (asks) return { lead: `${LEAD} the next step is ${typedStep(asks)}, because a decision is waiting for your answer (${action.id}).`, step: asks };
      return nothing(`${actionStep(action)}, which whoever runs the loop asks you for.`);
    }
    case 'ack':
      return nothing(`your own reason for keeping a retracted source in section ${action.subject.section}, which whoever runs the loop asks you for.`);
    case 'converse': {
      // In a terminal the questions are asked at the prompt of the step that owns them, so that step is the one to type.
      const asks = tier === 2 ? stepOf(action) : null;
      if (asks) return { lead: `${LEAD} the next step is ${typedStep(asks)}, because ${resolved.decision?.why ?? `questions for you are waiting (${action.topic})`}.`, step: asks };
      return nothing(`questions for you to answer in conversation (${action.topic}), which whoever runs the loop asks you.`);
    }
    default: {
      const unknown: never = action;
      throw new Error(`a dry run has no words for the action ${JSON.stringify(unknown)}`);
    }
  }
}

export interface DryRunStep {
  /** The command that would run, e.g. "pensmith write 1". */
  command: string;
  /** One line on what it does. */
  summary: string;
  reads: string[];
  writes: string[];
  model: string;
  network: string;
  /** A question the user would be asked, if any. */
  asks?: string;
}

export interface DryRunTarget {
  /** The verb that would run. `next` and `resume` are never one: they run whatever step is next. */
  verb: Exclude<Ux02Verb, 'next' | 'resume'>;
  /** Parsed arguments of the command (n, slug, revise, from, format, ...). */
  args: Record<string, unknown>;
}

/** The files of a section folder a step reads or writes, and where each lives. */
const SECTION_FILES = {
  'PLAN.md': sectionPlan,
  'DRAFT.md': sectionDraft,
  'GAPS.md': sectionGaps,
  'VERIFICATION.md': sectionVerification,
  'VERIFICATION.json': sectionVerificationRecord,
  'ACKNOWLEDGEMENTS.json': sectionAcknowledgements,
} as const;

const NO_MODEL = 'none';
const MODEL_PROVIDER = 'the model provider';

/**
 * The name an account prints for each host a registry request goes to. PRIVACY.md
 * is the document of these hosts, and a test holds each name here to a host it
 * lists and to the hosts a real run asks (the EGRESS.log of `verify`), so an
 * account cannot name fewer than the step asks.
 */
export const REGISTRY_NAMES: Readonly<Record<string, string>> = {
  'api.crossref.org': 'Crossref',
  'api.datacite.org': 'DataCite',
  'data.crosscite.org': 'DataCite',
  'doi.org': 'doi.org',
  'japanlinkcenter.org': 'JaLC',
  'data.medra.org': 'mEDRA',
  'ra.publications.europa.eu': 'the EU Publications Office',
  'export.arxiv.org': 'arXiv',
  'eutils.ncbi.nlm.nih.gov': 'PubMed',
  'openlibrary.org': 'Open Library',
  'api.openalex.org': 'OpenAlex',
  'api.unpaywall.org': 'Unpaywall',
};

/** The hosts Pass 1 asks for a cited work, whichever way the entry names it: a DOI, an arXiv ID, a PubMed ID or an ISBN. */
const PASS1_HOSTS = ['api.crossref.org', 'api.datacite.org', 'doi.org', 'export.arxiv.org', 'eutils.ncbi.nlm.nih.gov', 'openlibrary.org', 'api.openalex.org'] as const;

/**
 * The agencies doi.org sends a DOI's request on to, besides Crossref and DataCite, which Pass 1 asks itself: those
 * the lookup may follow a redirect to (AGENCY_METADATA_HOSTS), by name, so an agency added there is named here.
 */
const PASS1_NAMES = PASS1_HOSTS.map((host) => REGISTRY_NAMES[host]!);
const AGENCY_NAMES = [...new Set([...AGENCY_METADATA_HOSTS].map((host) => REGISTRY_NAMES[host] ?? host))].filter((name) => !PASS1_NAMES.includes(name));

/**
 * Who `verify` contacts: Pass 1's registries, the agency a DOI is registered
 * with (doi.org sends the request on to it), and the open-access PDFs of the
 * works it quotes, which OpenAlex points to, and Unpaywall too when a contact
 * address is set (Unpaywall needs one).
 */
const verifyNetwork = (): string[] => [
  andList(PASS1_NAMES),
  `the agency a DOI is registered with, where doi.org sends it on (${andList(AGENCY_NAMES, 'or')})`,
  `open-access PDFs for quotes, found through OpenAlex${contactEmail() === '' ? '' : ` and ${REGISTRY_NAMES['api.unpaywall.org']}`}`,
];

// What `add` asks for a DOI: the registries Pass 1 asks, in turn, until one holds it.
const DOI_REGISTRIES = 'Crossref, then DataCite and doi.org if Crossref does not return the work';

/**
 * Who `add` contacts for `source`, by what it is (classifySource reads it as
 * add does). A page is fetched from its own host and wherever it redirects to,
 * and the DOI its metadata names is then looked up; a PDF it serves is read
 * as a local PDF is: the registries of the identifier it prints, and a
 * Crossref search for its title line (the only text that leaves the machine; a
 * title that wraps is one line, and when no work answers to it the next line
 * that can be a title, three searches at most) when it prints none or the
 * identifier it prints does not lead to the work the PDF is.
 */
function addNetwork(source: string | undefined): string[] {
  if (source === undefined) return ['by what the source is: Crossref, DataCite and doi.org for a DOI, arXiv for an arXiv ID, the page\'s host for a link, no one for a .bib or CSL-JSON file'];
  const what = classifySource(source);
  switch (what.kind) {
    case 'doi':
      return what.arxiv ? ['arXiv, which holds the DOIs it registers'] : [DOI_REGISTRIES];
    case 'arxiv':
      return ['arXiv'];
    case 'url':
      return [
        `${what.host === null ? 'the page\'s host' : printableLine(what.host)}, and any host it redirects to`,
        `for the DOI the page names: ${DOI_REGISTRIES}, or arXiv for a DOI arXiv registers`,
        'for a PDF it serves: the registries of a DOI it prints, arXiv for an arXiv ID it prints, and a Crossref search for its title line when it prints none, or the identifier it prints does not lead to the PDF\'s own work (and, when that finds no work, for the next line that can be its title, three searches at most)',
      ];
    case 'pdf':
      return [
        `for a DOI it prints: ${DOI_REGISTRIES}`,
        'for an arXiv ID it prints: arXiv',
        'when it prints neither, or the identifier it prints does not lead to the PDF\'s own work: a Crossref search for its title line, and when that finds no work, for the next line that can be its title (three searches at most)',
      ];
    case 'bib':
    case 'csl':
    case 'unknown':
      return [];
  }
}

/** Where a role's brief and its record are written, as the dry run names them for the role `who` ("the planner"). */
const briefAndRecord = (who: string): string => `${who}'s brief and its record (.paper/work/, .paper/actions/)`;

/** A step's account as a terminal run makes it; `network` lists who it reaches, the model provider among them. */
type StepAccount = Omit<DryRunStep, 'network'> & { network: string[] };

/**
 * Describe `target` as it would run in `paperRoot`. Reads files only.
 *
 * Inside Claude Code (`tier` 1) pensmith calls no model, so the calls a
 * terminal run would make are named as a terminal's, and the model provider
 * is not among what the step reaches.
 */
export function describeStep(target: DryRunTarget, paperRoot: string, tier: Tier): DryRunStep {
  const step = accountOf(target, paperRoot, tier);
  const reached = tier === 1 ? step.network.filter((who) => who !== MODEL_PROVIDER) : step.network;
  return {
    ...step,
    model: tier === 1 && step.model !== NO_MODEL ? `none inside Claude Code, where pensmith calls no model (in a terminal: ${step.model})` : step.model,
    network: reached.length > 0 ? reached.join('; ') : 'none',
  };
}

function consentAskedWhere(tier: Tier): string {
  if (tier === 2) return '; --score gives it and --no-score skips the score';
  return dialogCaptureRunning() ? ', in the question dialog' : ', in a terminal that Claude Code did not start';
}

/**
 * What `done` asks of the person: whether to send the paper text to GPTZero,
 * when a key is set and no answer is kept (a terminal asks, once per paper;
 * `--score` is the answer and `--no-score` skips the score; nothing is asked
 * offline), and then to confirm the export. A `--yolo` the user typed skips the
 * confirmation and never answers the consent question. Inside Claude Code no
 * terminal asks anything: the consent and the export's confirmation are asked
 * in the question dialog or, with no hook to record it, in a terminal.
 */
function doneAsks(args: Record<string, unknown>, paperRoot: string, tier: Tier): { asks: string } | Record<string, never> {
  const asksConsent =
    gptzeroConsentStage(paperRoot, { score: typeof args['score'] === 'boolean' ? args['score'] : undefined, offline: realRunNetworkMode() === 'offline' }) === 'ask';
  const asks = [
    ...(asksConsent
      ? [`whether to send the paper text to GPTZero (asked once per paper${consentAskedWhere(tier)})`]
      : []),
    ...(yoloEstablished(args['yolo'] === true) ? [] : ['confirm the export']),
  ];
  return asks.length === 0 ? {} : { asks: asks.join('; then ') };
}

function accountOf(target: DryRunTarget, paperRoot: string, tier: Tier): StepAccount {
  // Paths are shown relative to the paper folder, with forward slashes on every OS.
  const rel = (p: string): string => (relative(paperRoot, p) || p).split(sep).join('/');
  const paper = (name: string): string => rel(join(paperDir(paperRoot), name));
  const { verb, args } = target;
  const n = parseSectionNumber(args['n']);
  const slugArg = typeof args['slug'] === 'string' ? args['slug'] : undefined;
  // The outline is read only for a step that names a section.
  const outline = n === null ? null : lastCheckedOutline(paperRoot);
  const slug = n === null ? null : resolveSectionSlug(paperRoot, n, slugArg, outline);
  // A file of section `of`. Inside Claude Code the folder is named only when the engine could have named it.
  const inSection = (of: { n: number; slug: string }, file: keyof typeof SECTION_FILES): string =>
    tier === 1 && !isEngineSlug(of.slug) ? `.paper/sections/<section ${of.n}>/${file}` : rel(SECTION_FILES[file](of.n, of.slug, paperRoot));
  const sec = (file: keyof typeof SECTION_FILES): string =>
    n === null || slug === null ? `.paper/sections/<N>/${file}` : inSection({ n, slug }, file);
  const command = ['pensmith', verb, ...(n === null ? [] : [String(n)])].join(' ');
  // The planner is given the plan of every section this one depends on.
  const upstreamPlans = (): string[] => {
    const dependsOn = outline?.sections.find((s) => s.n === n)?.depends_on ?? [];
    return (outline?.sections ?? [])
      .filter((s) => dependsOn.includes(s.slug))
      .map((s) => `${inSection(s, 'PLAN.md')} (a section it depends on)`);
  };

  switch (verb) {
    case 'new':
      return {
        command,
        summary: 'Start a paper: keep the assignment, ask the intake questions, save the answers.',
        reads: [typeof args['from'] === 'string' ? args['from'] : 'the assignment (assignment.* in this folder, or asked for)', paper('INTAKE.pending.json')],
        writes: [
          paper('PROJECT.md'), paper('INTAKE.json'), paper('INTAKE.md'), paper('STATE.json'),
          paper('config.toml'), paper('.gitignore'), 'the global list of papers',
          // What a run that stops for answers keeps, what a redaction of personal information sets aside, the style profile
          // of a run given writing samples (and the global record of them), and what a start over moves.
          `${paper('INTAKE.pending.json')} (the questions and the answers given so far, until the intake is saved)`,
          `${paper('INTAKE.raw.local')} (with --pii-redact: the assignment as it was, kept out of git)`,
          `${paper('STYLE.json')} (with --style-samples) and the global record of the writing samples`,
          `${paper('intake-replaced')}/ (with --force: the intake it replaces)`,
          briefAndRecord('the intake clarifier'),
        ],
        model: '1 call (intake clarifier), unless every answer is given',
        network: [MODEL_PROVIDER],
        asks: 'the intake questions (topic, discipline, length, citation style, audience, counterargument)',
      };
    case 'research': {
      // Research is five steps, each of which leaves what the next one reads: a terminal does the ones that are left,
      // and inside Claude Code the one that needs no model is done (the others are refused before this account is made).
      const scopesFile = rel(researchScopesFile(paperRoot));
      const candidatesFile = rel(researchCandidatesFile(paperRoot));
      const evaluationFile = rel(researchEvaluationFile(paperRoot));
      const files = [scopesFile, candidatesFile, evaluationFile].filter((f) => existsSync(join(paperRoot, f)));
      const finished = [paper('APPROVALS.log'), paper('LIBRARY.json'), paper('CITATIONS.bib'), paper('CITATIONS.ris'), `${paper('TUTORIAL.md')} (a paper that stops after research)`];
      // Each step's account, by the step: what it writes, and what it asks of a model and of the registries.
      const stages: Record<ResearchStep['step'], { writes: string[]; model?: string; registries?: boolean }> = {
        scopes: { writes: [briefAndRecord('the topic disambiguator'), scopesFile, `${paper('gates/research-scope.json')} (several scopes, kept until one is chosen)`], model: '1 call (topic disambiguator)' },
        'choose-scope': { writes: [`${scopesFile} (the scope chosen)`, paper('APPROVALS.log')] },
        search: { writes: [candidatesFile, ...finished.map((f) => `${f} (when no source is found)`)], registries: true },
        evaluate: { writes: [briefAndRecord('the source evaluator'), evaluationFile, `${paper('gates/research-candidates.json')} (kept until the sources are chosen)`], model: '1 call (source evaluator)' },
        'choose-sources': { writes: finished },
      };
      const at = RESEARCH_STAGES.indexOf(researchStage(paperRoot));
      const todo = RESEARCH_STAGES.slice(at, tier === 1 ? at + 1 : undefined).map((step) => stages[step]);
      const models = todo.flatMap((st) => (st.model === undefined ? [] : [st.model]));
      return {
        command,
        summary: 'Find sources for the topic and screen them into the library.',
        reads: [...new Set([...disambiguatorInputs(paperRoot).map(rel), ...files, paper('LIBRARY.json'), paper('CITATIONS.bib')])],
        writes: [...new Set(todo.flatMap((st) => st.writes))],
        model: models.length > 0 ? models.join(' and ') : NO_MODEL,
        network: [...(models.length > 0 ? [MODEL_PROVIDER] : []), ...(todo.some((st) => st.registries) ? ['OpenAlex, Crossref, DataCite, doi.org, arXiv, PubMed and Semantic Scholar'] : [])],
        asks: 'approve the search scope and the candidate sources',
      };
    }
    case 'outline': {
      // What the paper's own steps write once an outline is approved. The paper's logs are left out, as for every account.
      const onceApproved = [`${paper('STATE.json')} (sections; once approved)`, '.paper/sections/<NN>-<slug>/PLAN.md (stubs; once approved)'];
      // One approved that a killed run left partly written is finished from what was kept. The half of it in
      // OUTLINE.md alone would otherwise read as a table of the user's.
      const kept = readGate(paperRoot, 'outline');
      if (kept !== null && outlineUnderWay(paperRoot, kept) !== null) {
        return {
          command,
          summary: 'Finish writing the approved outline from the kept answer: no model is asked and nothing is asked again.',
          reads: [paper('gates/outline.json'), paper('APPROVALS.log')],
          writes: [`${paper('OUTLINE.json')} and ${paper('OUTLINE.md')}`, `${paper('STATE.json')} (sections)`, '.paper/sections/<NN>-<slug>/PLAN.md (stubs)'],
          model: NO_MODEL,
          network: [],
        };
      }
      // A table the user wrote, or edited since the outline was written, is not proposed: it is checked as a
      // proposal is and taken in, with no model. In a terminal that is done at once; inside Claude Code the
      // decision is kept, and nothing is the outline until the user has answered it. --force asks for a
      // proposal in the table's place.
      if (args['force'] !== true && tableKind(readOutline(paperRoot)) !== null) {
        // What a table's account shares in both tiers: the table, the outline it replaces when it was edited, the
        // intake and the library it is checked against, and that no model, no network and no brief is involved.
        const table = { command, reads: [...new Set([paper('OUTLINE.md'), ...paperInputs(paperRoot).map(rel)])], model: NO_MODEL, network: [] };
        if (tier === 1) {
          return {
            ...table,
            summary: 'Keep the table of sections in OUTLINE.md for your approval, checked as a proposal is (a table that fails the checks is refused and nothing is kept). It is not the paper\'s outline until you approve it, and nothing is planned from it before.',
            writes: [
              `${paper('gates/outline.json')} (the table, kept until it is answered)`, `${paper('APPROVALS.log')} (once approved)`,
              `${paper('OUTLINE.json')} (once approved)`, ...onceApproved,
            ],
            asks: 'approve taking in the table as the outline',
          };
        }
        return {
          ...table,
          summary: 'Take in the table of sections in OUTLINE.md as the paper\'s outline, checked as a proposal is (a table that fails the checks is refused and nothing is written). No model is asked and no approval.',
          writes: [paper('OUTLINE.json'), `${paper('STATE.json')} (sections)`, '.paper/sections/<NN>-<slug>/PLAN.md (stubs, for sections with no plan)'],
        };
      }
      // A proposal, kept for approval, is what a run writes first, and --yolo (or an answer) applies it as it stands.
      return {
        command,
        summary: 'Propose a section outline from the intake and the library, checked before it is shown, and keep it for approval.',
        reads: outlineInputs(paperRoot).map(rel),
        writes: [
          briefAndRecord('the outline author'), '.paper/gates/outline.json (the proposal, kept until it is answered)', paper('APPROVALS.log'),
          `${paper('OUTLINE.json')} and ${paper('OUTLINE.md')} (once approved)`, ...onceApproved,
        ],
        // A proposal kept for approval is shown or applied as it is; before an answer, --force asks for a new one.
        model: args['force'] === true ? '1 call (outline author)' : '1 call (outline author); none to show, take in or apply an outline already there or a proposal already kept',
        network: [MODEL_PROVIDER],
        asks: 'approve the outline',
      };
    }
    case 'plan':
      if (args['revise'] === true || typeof args['research'] === 'string') {
        return {
          command: `${command} --revise`,
          summary: 'Repair a citation the verifier flagged in this section.',
          reads: [sec('VERIFICATION.md'), sec('DRAFT.md'), sec('PLAN.md'), paper('CITATIONS.bib')],
          writes: [sec('DRAFT.md'), sec('PLAN.md'), sec('VERIFICATION.md')],
          // One proposal is asked for. Only --yolo asks again when a proposal cannot be used, twice at most.
          model: '1 call (citation swap); up to 3 with --yolo; none to settle a change already proposed',
          network: [MODEL_PROVIDER],
          asks: 'approve the proposed change',
        };
      }
      // What the planner's action is made from (its `inputs`), and what issuing, running and handing it in write.
      // The paper's logs, and the one line .gitignore gains the first time, are left out, as for every account.
      // The intake is named when the paper has one, as the action names it; an INTAKE.json that cannot be read
      // falls back to INTAKE.md, which neither names.
      const intake = intakeFile(paperRoot);
      return {
        command,
        summary: 'Plan this section: its claims and the sources it may cite.',
        reads: [
          rel(outlineListFile(paperRoot) ?? paperOutlineFile(paperRoot)),
          ...(intake === undefined ? [] : [rel(intake)]),
          paper('LIBRARY.json'), sec('PLAN.md'), ...upstreamPlans(),
        ],
        writes: [sec('PLAN.md'), briefAndRecord('the planner')],
        model: '1 call (section planner)',
        network: [MODEL_PROVIDER],
      };
    case 'write': {
      // What the drafter's action is made from (its `inputs`), and what issuing, running and handing it in write.
      // The paper's logs, and the one line .gitignore gains the first time, are left out, as every account leaves out
      // the bookkeeping any command does.
      const outlineRead = rel(outlineListFile(paperRoot) ?? paperOutlineFile(paperRoot));
      const styleRead = existsSync(styleProfileFile(paperRoot)) ? [rel(styleProfileFile(paperRoot))] : [];
      const actionFiles = briefAndRecord('the drafter');
      if (n === null) {
        return {
          command,
          summary: 'Draft every planned section, wave by wave in dependency order (with --force, drafted sections too).',
          reads: ['.paper/sections/*/PLAN.md', outlineRead, paper('LIBRARY.json'), ...styleRead],
          writes: [
            '.paper/sections/*/DRAFT.md', '.paper/sections/*/DRAFT.md.bak (when it replaces a draft)', '.paper/sections/*/GAPS.md',
            '.paper/sections/*/PLAN.md (status)', actionFiles,
          ],
          model: '1 call per section (section drafter)',
          network: [MODEL_PROVIDER],
        };
      }
      return {
        command,
        summary: 'Draft this section from its plan and the sources it assigns (a section already drafted needs --force).',
        reads: [sec('PLAN.md'), outlineRead, paper('LIBRARY.json'), ...styleRead],
        writes: [sec('DRAFT.md'), `${sec('DRAFT.md')}.bak (when it replaces a draft)`, sec('GAPS.md'), `${sec('PLAN.md')} (status)`, actionFiles],
        model: '1 call (section drafter)',
        network: [MODEL_PROVIDER],
      };
    }
    case 'verify':
      return {
        command,
        summary: 'Check every citation and quote in this section against its source.',
        reads: [sec('DRAFT.md'), paper('CITATIONS.bib'), sec('PLAN.md'), sec('ACKNOWLEDGEMENTS.json')],
        writes: [sec('VERIFICATION.json'), sec('VERIFICATION.md'), `${sec('PLAN.md')} (status)`],
        model: 'claim-support and orphan-claim checks (advisory)',
        network: [MODEL_PROVIDER, ...verifyNetwork()],
      };
    case 'compile':
      return {
        command,
        summary: 'Assemble the verified sections into one draft (refused if any section is blocked).',
        reads: [paper('OUTLINE.md'), '.paper/sections/*/{PLAN,DRAFT}.md', '.paper/sections/*/VERIFICATION.json', paper('CITATIONS.bib')],
        writes: [paper('DRAFT.md'), paper('COMPILE-REPORT.md'), paper('COMPILE-MANIFEST.json')],
        model: NO_MODEL,
        network: ['registry re-checks for any section changed since it was verified'],
      };
    case 'done':
      return {
        command,
        summary: 'Final audit and export of the compiled draft.',
        reads: [paper('DRAFT.md'), paper('COMPILE-MANIFEST.json'), '.paper/sections/*/{DRAFT.md,VERIFICATION.json}', paper('CITATIONS.bib')],
        writes: [`${paper('export')}/ (the exported paper)`, paper('VERIFICATION.md'), paper('FINAL.md')],
        model: 'whole-paper orphan-claim check (advisory)',
        network: [
          'Crossref and the other registries (every citation is checked again)', 'open-access PDFs for quotes', MODEL_PROVIDER,
          'DuckDuckGo phrase search', 'GPTZero only with a key and your consent',
        ],
        ...doneAsks(args, paperRoot, tier),
      };
    case 'add': {
      const source = typeof args['source'] === 'string' ? args['source'] : undefined;
      return {
        command,
        summary: 'Add a source (DOI, arXiv ID, PDF, URL, .bib or CSL-JSON file) to the library.',
        reads: [source === undefined ? 'the source' : printableLine(source), paper('LIBRARY.json'), paper('CITATIONS.bib')],
        writes: [paper('LIBRARY.json'), paper('CITATIONS.bib'), paper('CITATIONS.ris'), `${paper('sources')}/ (a PDF's text)`, 'section PLAN.md files, if remapped'],
        model: NO_MODEL,
        network: addNetwork(source),
        asks: 'remap sections to the new source',
      };
    }
    case 'ack':
      return {
        command: typeof args['citekey'] === 'string' ? `${command} ${args['citekey']}` : command,
        summary: 'Record that this section cites a RETRACTED work knowingly, with your reason.',
        reads: [paper('CITATIONS.bib'), sec('VERIFICATION.json'), sec('ACKNOWLEDGEMENTS.json')],
        writes: [sec('ACKNOWLEDGEMENTS.json')],
        model: NO_MODEL,
        network: [],
      };
    case 'sketch':
      return {
        command,
        summary: 'Explore a thesis, then start a paper from it once you confirm.',
        reads: [],
        writes: ['the same files as `pensmith new`, after you confirm'],
        // The sketch asks its questions itself. The one call is the intake's, in the `new` it starts once the thesis is confirmed.
        model: 'none for the sketch; once you confirm, the 1 call `pensmith new` makes (intake clarifier), unless every answer is given',
        network: [MODEL_PROVIDER],
        // A thesis given with --thesis is confirmed as it is; with none, the sketch asks its questions first.
        asks: `${typeof args['thesis'] === 'string' && args['thesis'].trim() ? '' : '4 questions (what interests you, a view you disagree with, your audience, your claim), then '}whether to proceed to intake with the thesis`,
      };
    case 'gate':
      return {
        command: [command, ...['action', 'ref', 'option'].flatMap((k) => (typeof args[k] === 'string' ? [args[k] as string] : []))].join(' '),
        summary: 'Record your answer to a decision a step is waiting for, then finish that step; or list the waiting decisions.',
        reads: [paper('gates')],
        writes: [`${paper('gates')}/ (the answer), and what the step that asked writes`],
        model: 'none to take the answer; the step that asked may make its own calls (research scope: the searches and screening)',
        network: ['what the step that asked uses'],
      };
    case 'open':
      return {
        command: typeof args['name'] === 'string' ? `${command} ${args['name']}` : command,
        summary: 'Record the active-paper pointer (no other verb reads it yet).',
        reads: ['the global list of papers'],
        writes: ['the active-paper pointer'],
        model: NO_MODEL,
        network: [],
      };
    case 'status':
    case 'list':
    case 'doctor': {
      // The three look and change no file of the paper, but each adds a line to the session log: the paper's own
      // when the project root has a `.paper/` folder, else the global one. `status` logs only the paper it reads, so
      // with no `.paper/` folder it writes nothing. `list` also makes the global list of papers when there is none.
      // A doctor with a probe that fails exits before it logs, which a dry run cannot know the result of.
      const log = sessionLogTarget(paperRoot);
      const writes: string[] = [];
      if (!log.global) writes.push(rel(log.file));
      else if (verb !== 'status') writes.push('the global session log');
      if (verb === 'list') writes.push('the global list of papers (made when there is none)');
      return {
        command,
        summary: writes.length === 0
          ? 'Report state only.'
          : `Report state only: the paper itself is not changed, and a line is added to the session log${verb === 'doctor' ? ' unless a probe fails' : ''}.`,
        reads: [paper('STATE.json'), ...(verb === 'status' ? [paper('ACTIONS.log')] : []), '.paper/'],
        writes,
        model: NO_MODEL,
        network: verb === 'doctor' ? ['health probes'] : [],
      };
    }
  }
}

/**
 * What a dry run says of a command whose words the real command refuses (exit
 * 2, with `line`, the one line it prints): `verb` and `words` as typed, without
 * the `--dry-run`. The verb never runs, so it reads and writes nothing and
 * asks no model, no registry and no one.
 */
export function refusedAtArguments(verb: string | null, words: readonly string[], line: string): string {
  const command = ['pensmith', ...(verb === null ? [] : [verb]), ...words].map(shellQuote).join(' ');
  const refused: DryRunStep = { command, summary: `Refused: ${line}`, reads: [], writes: [], model: NO_MODEL, network: 'none' };
  return renderDryRun(`${LEAD} \`${command}\` would be refused with exit 2 as typed, so it reads, writes and asks nothing.`, refused);
}

/** What a dry run says of a named step that would ask a model, inside Claude Code: it is refused there, and reads and writes nothing. */
export function refusedHere(command: string): string {
  return `${LEAD} \`${command}\` would be refused here: inside Claude Code pensmith calls no model, and this step needs one, so it reads and writes nothing. ` +
    'Type /pensmith and Claude does this step in your own session.\n';
}

/** The last line of every dry-run report. */
export const DRY_RUN_TRAILER = 'Dry run: nothing was written and no network request was made.';

/** The dry-run report. `lead` is the first line (what would run and why). */
export function renderDryRun(lead: string, step: DryRunStep): string {
  const list = (xs: string[]): string => (xs.length > 0 ? xs.join(', ') : 'nothing');
  const lines = [
    lead,
    `  ${step.summary}`,
    `  Reads:   ${list(step.reads)}`,
    `  Writes:  ${list(step.writes)}`,
    `  Model:   ${step.model}`,
    `  Network: ${step.network}`,
  ];
  if (step.asks) lines.push(`  Asks:    ${step.asks}`);
  lines.push(DRY_RUN_TRAILER);
  return `${lines.join('\n')}\n`;
}
