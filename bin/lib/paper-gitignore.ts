// bin/lib/paper-gitignore.ts — the .paper/.gitignore pensmith needs.
//
// Two kinds of file in .paper/ must never be committed:
//   - INTAKE.raw.local (any *.local): the unredacted assignment and answers
//     when PII redaction is on;
//   - sources/: the full text of every PDF `pensmith add` read, which is
//     usually someone else's copyrighted work.
// Two folders are the engine's working state and belong to one working copy:
//   - work/: the brief and the answer of each step a model takes, and the
//     text shown to the user before a question, each in a folder whose name
//     only that step or question is told;
//   - actions/: the engine's record of each such step. A record names its work
//     folder and quotes a refused answer, and it means nothing in a copy that
//     lacks the folder. What was issued and accepted stays in ACTIONS.log,
//     which is not ignored.
// A missing .gitignore is written whole. An existing one is the user's: the
// lines it lacks are appended and nothing else in it changes. A paper begun
// before a line was needed gets it when the thing it covers is first made
// (a work folder, by whichever writer makes it: bin/lib/work-file.ts).
// A line that was taken out is a line the file lacks, so it comes back, at
// the end. Whoever wants the records in git all the same leaves `actions/`
// in and puts `!actions/` below it: nothing is appended then, and git goes
// by the later line.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, PaperLinkError, readFileGuardedSync } from './atomic-write.js';
import { paperDir, projectRoot } from './paths.js';

const REQUIRED_LINES = ['INTAKE.raw.local', '*.local', 'sources/', 'work/', 'actions/'];

const NEW_FILE = [
  '# Written by pensmith: keep these out of git.',
  '# INTAKE.raw.local holds the unredacted assignment and answers when PII redaction is on.',
  'INTAKE.raw.local',
  '*.local',
  '# sources/ holds the full text of the PDFs you added.',
  'sources/',
  '# work/ and actions/ hold the briefs, the answers and the records of the steps a model takes, and the text shown before a question.',
  'work/',
  'actions/',
  '',
].join('\n');

/**
 * Make `<root>/.paper/.gitignore` ignore the files above. Best-effort: a
 * .paper/ that cannot be written must not stop the verb that called it. A
 * .gitignore that is a link out of .paper/ does: it is refused, as every
 * read and write through such a link is.
 */
export async function ensurePaperGitignore(root: string = projectRoot()): Promise<void> {
  const file = path.join(paperDir(root), '.gitignore');
  try {
    if (!existsSync(file)) {
      await atomicWriteFile(file, NEW_FILE);
      return;
    }
    const text = readFileGuardedSync(file, 'utf8');
    const have = new Set(text.split(/\r?\n/).map((l) => l.trim()));
    const missing = REQUIRED_LINES.filter((l) => !have.has(l));
    if (missing.length === 0) return;
    const sep = text === '' || text.endsWith('\n') ? '' : '\n';
    await atomicWriteFile(file, `${text}${sep}${missing.join('\n')}\n`);
  } catch (err) {
    if (err instanceof PaperLinkError) throw err;
    // best-effort, see above
  }
}
