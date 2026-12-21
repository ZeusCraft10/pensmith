// bin/lib/research-request.ts — what research's two model steps are asked, built from the paper.
//
// Research asks a model twice: for the search scopes of the topic, and for
// which of the candidates found to keep. Both prompts are made here, from
// the paper's files, so that whoever asks (`pensmith research` in a terminal,
// or the action a worker answers inside Claude Code) sends the same words.
// The two fixed pieces of text that belong to the prompts, and are in no
// template, are here beside them: the disambiguator's system line and the
// evaluator's one user turn.

import { escapeTemplateTokens } from './intake-parse.js';
import { intakeFile, readIntake } from './intake-record.js';
import { interpolate, loadPrompt } from './prompt-loader.js';
import { paperProjectFile, researchCandidatesFile } from './paths.js';
import type { CandidatesFile } from './research-store.js';
import { plainAbstract } from './source-context.js';
import type { SourceCandidate } from './schemas/source-candidate.js';
import { fencedJson, promptText } from './untrusted-fence.js';
import { existsSync } from 'node:fs';

/** The disambiguator's system line: the template is its user turn. */
export const DISAMBIGUATOR_SYSTEM =
  'You are an academic research assistant. Your task is to disambiguate a ' +
  'research topic and propose search scopes. Return a JSON object in the ' +
  'exact format specified in the prompt. No prose outside the JSON object.';

/** What the paper's intake says that research's two prompts are made from; blank where there is no intake. */
export function researchContext(paperRoot: string): { topic: string; discipline: string; assignment: string } {
  return readIntake(paperRoot) ?? { topic: '', discipline: 'other', assignment: '' };
}

/** What the topic disambiguator is asked: the template, filled from the intake, as its one user turn. */
export function disambiguatorRequest(paperRoot: string): { system: string; user: string } {
  const { topic, discipline, assignment } = researchContext(paperRoot);
  // The intake's text is escaped before interpolation, so {{...}} in it
  // cannot expand as a template token.
  const user = interpolate(loadPrompt('topic-disambiguator'), {
    topic: escapeTemplateTokens(topic || '(unknown topic — run pensmith intake first)'),
    discipline: escapeTemplateTokens(discipline),
    assignment: escapeTemplateTokens(assignment || '(no assignment text — run pensmith intake first)'),
  });
  return { system: DISAMBIGUATOR_SYSTEM, user };
}

/** The files the disambiguator's prompt is made from that exist, as an action lists its inputs. */
export function disambiguatorInputs(paperRoot: string): string[] {
  const assignment = paperProjectFile(paperRoot);
  return [intakeFile(paperRoot), existsSync(assignment) ? assignment : undefined].filter((f): f is string => f !== undefined);
}

/** The files the evaluator's prompt is made from that exist: the candidates, and the intake. */
export function evaluatorInputs(paperRoot: string): string[] {
  const intake = intakeFile(paperRoot);
  return [researchCandidatesFile(paperRoot), ...(intake === undefined ? [] : [intake])];
}

/** How much of each abstract the evaluator is shown. */
const EVALUATOR_ABSTRACT_CHARS = 500;
/** How many authors of each candidate the evaluator is shown. */
const EVALUATOR_AUTHORS = 6;

/** A candidate found, under the id the evaluator answers by (c1, c2, ...). Two works can share a provisional citekey; an id cannot. */
export type IdentifiedCandidate = CandidatesFile['candidates'][number];

/** `candidates` under the ids c1, c2, ... in the order found. */
export function identified(candidates: readonly SourceCandidate[]): IdentifiedCandidate[] {
  return candidates.map((candidate, i) => ({ id: `c${i + 1}`, candidate }));
}

/**
 * What the source evaluator is asked: each candidate in fenced data, under
 * its id, the topic, the scope's label and the discipline in the template,
 * and one fixed user turn that names how many there are.
 */
export function evaluatorRequest(
  candidates: readonly IdentifiedCandidate[],
  opts: { topic: string; scope: string; discipline: string },
): { system: string; user: string } {
  const shown = candidates.map(({ id, candidate: c }) => ({
    id,
    title: c.title,
    authors: c.authors.slice(0, EVALUATOR_AUTHORS),
    ...(c.year !== undefined ? { year: c.year } : {}),
    ...(c.container_title ? { venue: c.container_title } : {}),
    ...(c.doi ? { doi: c.doi } : {}),
    source: c.source,
    ...(c.abstract ? { abstract: plainAbstract(c.abstract, EVALUATOR_ABSTRACT_CHARS) } : {}),
    ...(c.retracted ? { retracted: true } : {}),
  }));
  const system = interpolate(loadPrompt('source-evaluator'), {
    candidateSources: fencedJson(shown),
    topic: promptText(opts.topic),
    scope: promptText(opts.scope),
    discipline: promptText(opts.discipline),
  });
  return { system, user: `Judge the ${candidates.length} candidate sources.` };
}
