// tests/export-replace-order.test.ts — a re-export that cannot move or write
// one file stops at that file.
//
// The previous export is moved aside one file at a time, and the first file
// that cannot be moved (open in another program on Windows) ends it: the files
// after it are never touched, so the refusal's "The previous export was left as
// it was" holds even when a file just moved could not be put back. The new
// files are written one at a time the same way, and a file that cannot be
// written (a full disk) ends the export before the next is started.
//
// A simplify pass once ran each step on every file at once. A refused export
// then moved every other file aside and back, and one that could not be put
// back (a virus scanner holding it) was left in a hidden holding folder,
// missing from the export folder.
//
// The faults are injected into node:fs/promises in this process, so the cases
// run for any user on any system.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { exportDraft, ExportError, type ExportResult } from '../bin/lib/exporter.js';
import { fileHashes } from './lib/files.js';

const BIB = '@article{zeta2020, author = {Zeta, Zed}, title = {Tidal Sediment Transport}, journal = {J}, year = {2020}, doi = {10.1000/zeta}}\n';

/** A paper exported once as Markdown: its root, manuscript, export folder and that export's result. */
async function exportedPaper(): Promise<{ root: string; inputPath: string; exportDir: string; first: ExportResult }> {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-export-order-'));
  mkdirSync(join(root, '.paper'), { recursive: true });
  const inputPath = join(root, '.paper', 'DRAFT.md');
  writeFileSync(inputPath, '# Tidal Barrages\n\nBarrages trap sediment [@zeta2020].\n');
  writeFileSync(join(root, '.paper', 'CITATIONS.bib'), BIB);
  const first = await exportDraft({ inputPath, format: 'md', paperRoot: root, pandocPresent: false });
  const exportDir = join(root, '.paper', 'export');
  assert.deepEqual([...fileHashes(exportDir).keys()].sort(), ['CITATIONS.bib', 'CITATIONS.ris', 'DRAFT.md']);
  return { root, inputPath, exportDir, first };
}

const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(`${code}: injected`), { code });

interface Faults {
  /** The error a rename from `from` to `to` fails with, or null to run it. */
  rename?: (from: string, to: string) => NodeJS.ErrnoException | null;
  /** The error an open of `file` with `flags` fails with, or null to run it. */
  open?: (file: string, flags: unknown) => NodeJS.ErrnoException | null;
}

/** `run` with node:fs/promises' rename and open failing where `faults` say; what `run` threw. */
async function thrownWith(faults: Faults, run: () => Promise<unknown>): Promise<unknown> {
  const { rename, open } = fs.promises;
  Object.assign(fs.promises, {
    rename: async (from: fs.PathLike, to: fs.PathLike) => {
      const err = faults.rename?.(String(from), String(to));
      if (err) throw err;
      return rename(from, to);
    },
    open: async (file: fs.PathLike, flags?: string | number, mode?: fs.Mode) => {
      const err = faults.open?.(String(file), flags);
      if (err) throw err;
      return open(file, flags, mode);
    },
  });
  syncBuiltinESMExports();
  try {
    await run();
    return null;
  } catch (err) {
    return err;
  } finally {
    Object.assign(fs.promises, { rename, open });
    syncBuiltinESMExports();
  }
}

const inExport = (p: string): boolean => basename(dirname(p)) === 'export';
const inHold = (p: string): boolean => basename(dirname(p)).startsWith('.export-old-');
const leftBeside = (root: string): string[] => readdirSync(join(root, '.paper')).filter((n) => n.startsWith('.export'));

test('re-export: the first file of the previous export that cannot be moved ends the replacement, and the files after it are never moved', async () => {
  const { root, inputPath, exportDir, first } = await exportedPaper();
  const before = fileHashes(exportDir);
  const tried: string[] = [];
  const err = await thrownWith(
    {
      rename: (from, to) => {
        if (inExport(from) && inHold(to)) {
          tried.push(basename(from));
          // The first is open in another program.
          return tried.length === 1 ? failure('EBUSY') : null;
        }
        // A file moved aside is then held by a virus scanner, so it cannot go back.
        if (inHold(from) && inExport(to)) return failure('EBUSY');
        return null;
      },
    },
    () => exportDraft({ inputPath, format: 'md', paperRoot: root, pandocPresent: false, previousFiles: first.files }),
  );
  assert.ok(err instanceof ExportError && err.kind === 'output-locked', String(err));
  assert.equal(tried.length, 1, `only the first file is tried: ${tried.join(', ')}`);
  assert.match(err.message, new RegExp(`${tried[0]!.replace('.', '\\.')} could not be replaced \\(EBUSY\\)`));
  assert.match(err.message, /The previous export was left as it was\./);
  assert.deepEqual(fileHashes(exportDir), before, 'the previous export is byte for byte as it was');
  assert.deepEqual(leftBeside(root), [], 'no holding or staging folder is left');
});

test('re-export: the first new file that cannot be written ends the export, and no later file is started', async () => {
  const { root, inputPath, exportDir, first } = await exportedPaper();
  const before = fileHashes(exportDir);
  const started: string[] = [];
  const err = await thrownWith(
    {
      open: (file, flags) => {
        if (flags !== 'wx' || !inExport(file)) return null;
        started.push(basename(file));
        // The disk is full.
        return started.length === 1 ? failure('ENOSPC') : null;
      },
    },
    () => exportDraft({ inputPath, format: 'md', paperRoot: root, pandocPresent: false, previousFiles: first.files }),
  );
  assert.ok(err instanceof ExportError && err.kind === 'output-locked', String(err));
  assert.equal(started.length, 1, `only the first file is started: ${started.join(', ')}`);
  const name = started[0]!.replace(/\.[0-9a-f]+\.tmp$/, '');
  assert.match(err.message, new RegExp(`${name.replace('.', '\\.')} could not be replaced \\(ENOSPC\\)`));
  assert.match(err.message, /The previous export was left as it was\./);
  assert.deepEqual(fileHashes(exportDir), before, 'the previous export is byte for byte as it was');
  assert.deepEqual(leftBeside(root), [], 'no holding or staging folder is left');
});
