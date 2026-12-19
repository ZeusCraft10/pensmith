// tests/lib/paper-layouts.ts — the places a paper can be kept, and the folder
// a command is run from in each.
//
// findPaperRoot takes the nearest paper at or above the current folder
// (bin/lib/paths.ts). tests/find-paper-root.test.ts holds the search to every
// layout listed here, and the tests of the worker's work folder
// (tests/write-action.test.ts) walk the same list: the plugin's guard decides
// by the path alone, and in some of these layouts it will not let a worker
// write where the engine would put the work. A layout the search learns, or
// stops supporting, is added here or taken out, and both tests follow.
//
// Each layout lays the folders out around a paper. What makes the paper is
// the caller's (`fill`, given the project folder); by default it is
// pensmith's STATE.json alone, which is all the search looks for.
//
// Not a test file (the runner collects only *.test.ts).

import { existsSync, mkdirSync, mkdtempSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';

export const STATE = JSON.stringify({ $schemaVersion: 2, paperId: 'p', createdAt: '2026-01-01T00:00:00.000Z' });

/** Makes a paper in the project folder it is given. */
export type PaperFill = (root: string) => unknown;

/** The least that is a paper: pensmith's STATE.json in .paper/. */
export const statePaper: PaperFill = (root) => {
  mkdirSync(join(root, '.paper'), { recursive: true });
  writeFileSync(join(root, '.paper', 'STATE.json'), STATE);
};

export interface PaperLayout {
  name: string;
  /** Lays the layout out, with `fill` making the paper. `root` is the paper's project folder; `cwd` is where a command is run. */
  build(fill?: PaperFill): Promise<{ root: string; cwd: string }>;
}

const scratch = (): string => mkdtempSync(join(tmpdir(), 'pensmith-layout-'));

/** A layout whose project folder is `at(scratch)`, run from `from(root)` (made after the paper, so it may be inside .paper/). */
function layout(name: string, at: (base: string) => string, from: (root: string) => string, around?: (base: string, root: string) => void): PaperLayout {
  return {
    name,
    async build(fill = statePaper) {
      const base = scratch();
      const root = at(base);
      mkdirSync(root, { recursive: true });
      await fill(root);
      around?.(base, root);
      const cwd = from(root);
      mkdirSync(cwd, { recursive: true });
      return { root, cwd };
    },
  };
}

/** A paper kept inside a folder named .paper that is another tool's, not a paper of pensmith's. */
const INSIDE_ANOTHER_TOOLS_PAPER_FOLDER = layout(
  'a project inside another tool\'s .paper folder',
  (base) => join(base, '.paper', 'proj'),
  (root) => root,
  (base) => writeFileSync(join(base, '.paper', 'settings.json'), '{"theme":"dark"}'),
);

/** A paper kept beneath a folder whose name is .paper in another letter case. */
const BENEATH_A_CAPITALISED_PAPER_FOLDER = layout('a project beneath a folder named .Paper', (base) => join(base, '.Paper', 'proj'), (root) => root);

/** A paper kept beneath a folder named .paper with a dot after it. Not on Windows, which drops the dot. */
const BENEATH_A_DOTTED_PAPER_FOLDER = layout('a project beneath a folder named .paper.', (base) => join(base, '.paper.', 'proj'), (root) => root);

/** A paper kept in a folder whose name holds a backslash. Only where a backslash can be in a name. */
const IN_A_FOLDER_NAMED_WITH_A_BACKSLASH = layout('a project in a folder whose name holds a backslash', (base) => join(base, 'back\\slash', 'proj'), (root) => root);

/**
 * The layouts in which the plugin's guard will not let a worker write where
 * the engine would put its work (it goes by the path alone), on the system the
 * tests run on.
 */
export const GUARD_REFUSED_LAYOUTS: readonly PaperLayout[] = [
  INSIDE_ANOTHER_TOOLS_PAPER_FOLDER,
  BENEATH_A_CAPITALISED_PAPER_FOLDER,
  ...(sep === '/' ? [BENEATH_A_DOTTED_PAPER_FOLDER, IN_A_FOLDER_NAMED_WITH_A_BACKSLASH] : []),
];

/** Every layout findPaperRoot supports on the system the tests run on. */
export const PAPER_LAYOUTS: readonly PaperLayout[] = [
  layout('run in the project folder', (base) => base, (root) => root),
  layout('run several folders below the project folder', (base) => base, (root) => join(root, 'a', 'b', 'c')),
  layout('run inside .paper/', (base) => base, (root) => join(root, '.paper', 'notes')),
  // The layout before v0.3: STATE.json beside .paper/, which the first real command moves in.
  layout('laid out the old way, with STATE.json beside .paper/', (base) => base, (root) => join(root, 'a'), (_base, root) => {
    const inside = join(root, '.paper', 'STATE.json');
    if (existsSync(inside)) renameSync(inside, join(root, 'STATE.json'));
    else writeFileSync(join(root, 'STATE.json'), STATE);
  }),
  // A link named .paper in a folder above is passed over, and the real paper further up is found.
  layout('run below a .paper link, beneath the real paper', (base) => base, (root) => join(root, 'shared', 'mywork'), (base) => {
    const elsewhere = scratch();
    writeFileSync(join(elsewhere, 'STATE.json'), STATE);
    mkdirSync(join(base, 'shared'), { recursive: true });
    symlinkSync(elsewhere, join(base, 'shared', '.paper'), 'dir');
  }),
  ...GUARD_REFUSED_LAYOUTS,
];
