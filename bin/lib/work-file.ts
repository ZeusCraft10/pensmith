// bin/lib/work-file.ts — the one way a file is written into a work folder.
//
// A work folder (.paper/work/<scope>/<token>/, paths.ts) holds what the
// engine hands someone to read: an action's brief, with the source text it
// was made from, and the text shown to the user before a question. Neither
// belongs in git. A paper begun before its .gitignore named work/ gets the
// line here, before the first such folder is made, whichever of the two makes
// it: the action store (actions/store.ts) or the question handed out
// (gates.ts).

import path from 'node:path';
import { atomicWriteFile, readFileOrNullSync } from './atomic-write.js';
import { ensurePaperGitignore } from './paper-gitignore.js';
import { paperDir, workFolderFile } from './paths.js';

/**
 * Write `text` to `file`, a file directly in a work folder of the paper at
 * `paperRoot`, once the paper's .gitignore keeps work folders out of git. A
 * file that already holds `text` is not written again, unless `skipIfSame`
 * is false: a text that is new every time (a brief, with its fresh nonce)
 * is written without reading what it replaces. Throws for a path that is not
 * in a work folder: nothing else is written this way.
 */
export async function writeWorkFile(paperRoot: string, file: string, text: string, { skipIfSame = true }: { skipIfSame?: boolean } = {}): Promise<void> {
  if (workFolderFile(path.relative(paperDir(paperRoot), file).split(path.sep)) === null) {
    throw new Error('only a file directly in a work folder of its own is written as one');
  }
  await ensurePaperGitignore(paperRoot);
  if (!skipIfSame || readFileOrNullSync(file, 'utf8') !== text) await atomicWriteFile(file, text);
}
