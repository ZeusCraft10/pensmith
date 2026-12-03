// bin/cli/open.ts — `pensmith open <name>` verb. Records a paper as
// the active one. No other verb reads the pointer yet; each works on the paper
// in the current folder.
//
// loadGlobalLibrary() → find the entry by name → if its folderPath exists on
// disk, write the pointer via atomicWriteFile and say where the paper is.
// stdout-only (no console.*).
//
// The pointer write goes through atomicWriteFile, never a raw fs.writeFile, and
// lives in pensmithDataDir(), never inside a `.paper/`. A missing or relocated
// folderPath is checked with fs.existsSync before anything is recorded: a clear
// message and exit 2, never a crash.
//
// The untrusted `<name>` arg is used only for an exact-match lookup against the
// registry — it never reaches path.join, so no traversal surface.

import { defineCommand } from 'citty';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { loadGlobalLibrary } from '../lib/global-library.js';
import { pensmithActivePointerPath } from '../lib/paths.js';
import { atomicWriteFile } from '../lib/atomic-write.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';

export const openCommand = defineCommand({
  meta: {
    name: 'open',
    description: 'Record a paper as the active one. No other verb reads that yet: each works on the paper in the current folder, so cd to it.',
  },
  args: {
    name: {
      type: 'positional',
      description: 'Paper name (as shown by `pensmith list`).',
      required: true,
    },
  },
  async run({ args }) {
    const name = String(args.name);

    const lib = await loadGlobalLibrary();
    const entry = lib.entries.find((e) => e.name === name);
    if (!entry) {
      process.stdout.write(
        `pensmith open: no paper named "${name}". Run \`pensmith list\` to see papers.\n`,
      );
      process.exitCode = EXIT_REFUSED;
      return { ok: false, reason: 'not-found' };
    }

    // Never record a missing or relocated folder. existsSync never throws
    // (returns false on any error).
    if (!fs.existsSync(entry.folderPath)) {
      process.stdout.write(
        `pensmith open: folder not found for "${entry.name}": ${entry.folderPath}\n`,
      );
      process.exitCode = EXIT_REFUSED;
      return { ok: false, reason: 'folder-missing' };
    }

    // Through atomicWriteFile, never a raw fs.writeFile. pensmithDataDir() may
    // not exist yet.
    const activePtr = pensmithActivePointerPath();
    await fs.promises.mkdir(path.dirname(activePtr), { recursive: true });
    await atomicWriteFile(
      activePtr,
      JSON.stringify(
        {
          paperId: entry.id,
          folderPath: entry.folderPath,
          openedAt: new Date().toISOString(),
        },
        null,
        2,
      ) + '\n',
    );

    // No verb reads the pointer yet, so say where the paper is rather than
    // that pensmith now works on it.
    process.stdout.write(
      `pensmith open: recorded "${entry.name}" as the active paper. ` +
        `Other pensmith commands still work on the paper in the current folder; run them in ${entry.folderPath}\n`,
    );
    return { ok: true, folderPath: entry.folderPath };
  },
});

export default openCommand;
