// tests/lib/paper-layouts.ts — the places a paper can be kept, and the folder
// a command is run from in each.
//
// findPaperRoot takes the nearest paper at or above the current folder
// (bin/lib/paths.ts), except that a paper in the home folder is taken only
// from the home folder itself, and one whose .paper/ belongs to another user
// only when it is the start folder's own. tests/find-paper-root.test.ts holds the search to every
// layout listed here, and the tests of the worker's work folder walk the same
// list for each role's work (tests/lib/worker-layouts.ts, called from
// tests/write-action.test.ts, tests/plan-action.test.ts and
// tests/outline-action.test.ts): the plugin's guard decides by the path alone,
// and in some of these layouts it will not let a worker write where the
// engine would put the work. A layout the search learns, or stops supporting,
// is added here or taken out, and every one of those tests follows.
//
// Each layout lays the folders out around a paper. What makes the paper is
// the caller's (`fill`, given the project folder); by default it is
// pensmith's STATE.json alone, which is all the search looks for.
//
// Not a test file (the runner collects only *.test.ts).

import { existsSync, mkdirSync, mkdtempSync, renameSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import type { PaperSearchOptions } from '../../bin/lib/paths.js';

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
  /** What the search needs to see the layout as the CLI does (the home folder, the user), for the project folder `root`. By default nothing. */
  search?(root: string): PaperSearchOptions;
  /** Settings the CLI is run with in the layout, for the project folder `root`. By default none. */
  env?(root: string): Record<string, string>;
}

/**
 * Settings that run the CLI as another user, so that every folder a test made
 * belongs to someone else: tests/lib/fake-uid.mjs, loaded as a preload. A test
 * cannot give a folder away without being root.
 */
export function asAnotherUser(): Record<string, string> {
  const preload = new URL('./fake-uid.mjs', import.meta.url).href;
  return {
    NODE_OPTIONS: [process.env['NODE_OPTIONS'], `--import ${preload}`].filter(Boolean).join(' '),
    PENSMITH_TEST_FAKE_UID: String(process.getuid!() + 1),
  };
}

const scratch = (): string => mkdtempSync(join(tmpdir(), 'pensmith-layout-'));

/** A layout whose project folder is `at(scratch)`, run from `from(root)` (made after the paper, so it may be inside .paper/). */
function layout(
  name: string,
  at: (base: string) => string,
  from: (root: string) => string,
  around?: (base: string, root: string) => void,
  how: Pick<PaperLayout, 'search' | 'env'> = {},
): PaperLayout {
  return {
    name,
    ...how,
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
  // The home folder's own paper is the paper of the home folder itself (and of nothing below it).
  layout('run in the home folder, whose paper is its own', (base) => base, (root) => root, undefined, {
    search: (root) => ({ homes: [root] }),
    env: (root) => ({ HOME: root, USERPROFILE: root }),
  }),
  // The start folder's own .paper/ is used whoever owns it (only where the system has user ids: a test cannot chown without being root).
  ...(typeof process.getuid === 'function'
    ? [
        layout('run in a folder whose .paper belongs to another user', (base) => base, (root) => root, undefined, {
          search: (root) => ({ homes: [], uid: statSync(join(root, '.paper')).uid + 1 }),
          env: () => asAnotherUser(),
        }),
      ]
    : []),
  ...GUARD_REFUSED_LAYOUTS,
];
