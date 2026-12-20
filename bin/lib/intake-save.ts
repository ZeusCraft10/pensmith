// bin/lib/intake-save.ts — the last step of intake: save the answers and start the paper.
//
// Every way of finishing an intake comes here: `pensmith new` in a terminal,
// where its own lines go to the terminal, and the conversation inside Claude
// Code, where `submit` is the one that speaks and nothing else is printed.
// What is written is the same in both: INTAKE.json and INTAKE.md, the state
// of the paper, the settings given to this intake in config.toml, the paper's
// place in the global list, and, when the user asked for it, the style profile.

import path from 'node:path';
import { atomicWriteFile, removePath } from './atomic-write.js';
import { configuredStyle } from './citation-style.js';
import { setConfigValues } from './config-edit.js';
import { registerPaperInGlobalLibrary } from './global-library.js';
import { resolvePaperMeta, storableAnswers } from './intake-request.js';
import { projectEntries, type Answers, type ProjectSettingRules, type RunSettings } from './intake-pending.js';
import { intakeFromAnswers, renderIntakeMd, type Intake, type QuestionId } from './intake-record.js';
import { paperConfigFile, paperDir, paperIntakeFile, paperIntakePendingFile } from './paths.js';
import { initState, loadState, StateAlreadyExistsError } from './state.js';
import { buildStyleProfile, checkAndRegisterFingerprint, writeStyleProfile } from './style-match.js';

/** Where intake's own lines go: a terminal's two streams, or nowhere inside Claude Code, where the caller says what it has to. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
}

/** A terminal's own streams. */
export const terminalIo: Io = {
  out: (text) => void process.stdout.write(text),
  err: (text) => void process.stderr.write(text),
};

/** The paperId in .paper/STATE.json, or null when there is none yet. */
async function resolvePaperId(cwd: string): Promise<string | null> {
  try {
    return (await loadState(cwd)).paperId;
  } catch {
    return null;
  }
}

/**
 * Add the paper to the global list of papers (`list`, `open`). Its status
 * there is worked out from the paper's own files whenever it is shown, so
 * intake records only 'intake'. Never fails the verb.
 */
async function registerPaperNonFatal(cwd: string, paperId: string | null, meta: { name: string; class: string }, io: Io): Promise<void> {
  try {
    if (!paperId) {
      io.err('pensmith new: WARN — no paperId yet (STATE.json absent); not added to the list of papers.\n');
      return;
    }
    const now = new Date().toISOString();
    await registerPaperInGlobalLibrary({
      id: paperId,
      name: meta.name,
      folderPath: path.resolve(cwd),
      class: meta.class,
      status: 'intake',
      createdAt: now,
      updatedAt: now,
    });
  } catch (e) {
    io.err(`pensmith new: WARN — could not add the paper to the list of papers: ${(e as Error).message}\n`);
  }
}

/**
 * The opt-in style match: build .paper/STYLE.json from the user's writing
 * samples. Reuse of the same samples for another paper is always reported,
 * before the profile is written. Never fails the verb.
 */
async function runStyleProducerNonFatal(cwd: string, samplesDir: string, paperId: string | null, name: string, io: Io): Promise<void> {
  try {
    const fpPaperId = paperId ?? `unregistered:${path.resolve(cwd)}`;
    const profile = await buildStyleProfile(samplesDir);
    const { priorPapers } = await checkAndRegisterFingerprint(profile.fingerprint, fpPaperId, name);
    if (priorPapers.length > 0) {
      const names = priorPapers.map((p) => p.paperName || p.paperId).join(', ');
      io.out(
        `pensmith new: NOTICE — these writing samples were already used to style a prior paper: ${names}. ` +
          `Style Match mirrors your own voice; reuse across papers is surfaced here for transparency.\n`,
      );
    }
    await writeStyleProfile(paperDir(cwd), profile);
    io.out(`pensmith new: wrote style profile to ${path.join(paperDir(cwd), 'STYLE.json')}\n`);
  } catch (e) {
    io.err(`pensmith new: WARN — style-match producer failed (non-fatal): ${(e as Error).message}\n`);
  }
}

/** What saving an intake needs of the run. */
export interface SaveInput {
  /** All six answers, checked. */
  answers: Answers;
  /** The options an earlier run kept, and the ones this run was given. */
  settings: RunSettings;
  /** The [project] settings of `settings` that are written, as the CLI tier names them; an entry they do not allow is dropped. */
  projectRules: ProjectSettingRules;
  piiRedact: boolean;
  /** A paper already here that this run does not start over: its citation style is only written where config.toml holds none. */
  keepsPaper: boolean;
}

/**
 * Save the intake: the answers (free text redacted when PII redaction is on),
 * the paper's state, the settings given to this intake, the paper's place in
 * the global list, and the style profile when it was asked for.
 */
export async function saveIntake(root: string, input: SaveInput, io: Io): Promise<{ intake: Intake; intakeMd: string }> {
  const { answers, settings, projectRules, piiRedact, keepsPaper } = input;
  const intake = intakeFromAnswers(storableAnswers(answers, piiRedact) as Record<QuestionId, string | number>);
  await atomicWriteFile(paperIntakeFile(root), JSON.stringify(intake, null, 2) + '\n');
  const intakeMd = path.join(paperDir(root), 'INTAKE.md');
  await atomicWriteFile(intakeMd, renderIntakeMd(intake));
  await removePath(paperIntakePendingFile(root));

  try {
    await initState(root);
  } catch (e) {
    if (!(e instanceof StateAlreadyExistsError)) throw e;
  }

  // Only the settings given to this intake (on this run or one that stopped
  // for answers) are written, and the file is edited in place. The style is
  // the intake's answer, so a run that only keeps the paper's answers does
  // not write it back over one set by hand in config.toml (which the export
  // reads first), unless config.toml holds none.
  const project: Record<string, string | boolean> = {};
  if (!keepsPaper || configuredStyle(root) === null) project['citation_style'] = intake.citation_style;
  Object.assign(project, projectEntries(settings, projectRules));
  if (settings.pii_redaction !== undefined) project['pii_redaction'] = settings.pii_redaction;
  const configFile = paperConfigFile(root);
  const notWritten = await setConfigValues(configFile, 'project', project);
  if (notWritten) {
    io.err(
      `pensmith new: WARN — ${configFile} was left as it is because ${notWritten}. ` +
        `Set these under [project] yourself: ${Object.entries(project).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join(', ')}.\n`,
    );
  }

  io.out(`pensmith new: wrote ${paperIntakeFile(root)} and ${intakeMd}\n`);
  const meta = resolvePaperMeta(root);
  const paperId = await resolvePaperId(root);
  await registerPaperNonFatal(root, paperId, meta, io);
  if (settings.style_samples) await runStyleProducerNonFatal(root, settings.style_samples, paperId, meta.name, io);
  return { intake, intakeMd };
}
