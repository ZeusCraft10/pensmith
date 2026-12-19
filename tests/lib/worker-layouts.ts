// tests/lib/worker-layouts.ts — every role's work, in every place a paper can be kept.
//
// The plugin's guard decides by the path alone where the worker agent may
// write, and the engine must not hand out work whose answer the guard would
// refuse: inside Claude Code it gives a stop of its own there, and in a
// terminal, where no guard runs, the work is issued as anywhere else.
// Whichever role the work is for (the drafter, the planner, the outline
// author) goes through one check of the engine and one of the guard, but the
// work folders differ: a section's is under `.paper/work/sections/<folder>/`,
// and the paper's own, which the outline author works in, under
// `.paper/work/paper/`. A change that treated one role, or one of those
// folders, as the others are not treated would be seen only by a test that
// asks for that role's work, so each role's test file walks the same layouts
// (tests/lib/paper-layouts.ts) with its own paper through the two checks here.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { actionWorkDir, paperDir, WORK_BRIEF, workOutputName } from '../../bin/lib/paths.js';
import { INSIDE_CLAUDE_CODE, type Cli } from './cli-env.js';
import { changedFiles, fileHashes } from './files.js';
import { workerGuardDecision } from './hook.js';
import { asAgent, asStop, nextAction } from './next-action.js';
import { GUARD_REFUSED_LAYOUTS, PAPER_LAYOUTS, type PaperFill } from './paper-layouts.js';

/** What a role's walk needs to know of the role. */
export interface RoleWalk {
  /** The role the stream hands the work out as. */
  role: string;
  /** Lays the paper out in the project folder it is given, with this role's work the next step. */
  fill: PaperFill;
  /** The folder name of the section the role's work is on (`01-arrays`), or null for the work on the paper's own, which the outline author does. */
  section: string | null;
  /** The step a terminal does this work with, as the stop's `user_can` lists it. */
  terminal: { verb: string; args: readonly string[] };
  /** Asserts that what the role's own work would have changed in the paper at `root` is as it was before the work was refused. */
  unchanged?: (root: string) => void;
}

/** The token of the work folder asked about: the shape of one the engine draws (32 hex characters), which no action has. */
const WOULD_BE_TOKEN = '0123456789abcdef0123456789abcdef';

/**
 * What the guard answers a write at the path an action on `section` (or on
 * the paper's own, for null) would give its output, with the brief beside it
 * as the engine writes it. The folder is made, by the names the engine and
 * the guard share (bin/lib/paths.ts), for the question and taken away after.
 */
function guardOnWouldBeOutput(root: string, section: string | null): string {
  const dir = actionWorkDir(WOULD_BE_TOKEN, section, root);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, WORK_BRIEF), '# System\n');
  try {
    return workerGuardDecision(root, 'write', join(dir, workOutputName(1)));
  } finally {
    rmSync(join(paperDir(root), 'work'), { recursive: true, force: true });
  }
}

/**
 * Where the guard will not let the worker write the role's answer, inside
 * Claude Code the work is not handed out: a stop of its own, with no action,
 * no work folder and no record, and nothing of the paper changed but its logs.
 * In a terminal the same work is issued as anywhere else.
 */
export async function assertStoppedWhereGuardRefuses(walk: RoleWalk, cli: Cli): Promise<void> {
  // A paper laid out the way an older pensmith did gets the dispatcher's one line, which says it moved the paper's files.
  const next = nextAction(cli, { movedLine: true });
  assert.ok(GUARD_REFUSED_LAYOUTS.length >= 2, 'there are layouts the guard refuses');
  for (const layout of GUARD_REFUSED_LAYOUTS) {
    const label = `${walk.role}, ${layout.name}`;
    const { root, cwd } = await layout.build(walk.fill);
    const before = fileHashes(join(root, '.paper'));
    const stop = asStop(next(cwd));
    assert.deepEqual([stop.reason, stop.code], ['needs_terminal', 'work_folder_refused'], label);
    assert.match(stop.message, /guard/, label);
    assert.match(stop.message, /move the paper/i, label);
    assert.match(stop.message, /terminal/, label);
    assert.doesNotMatch(stop.message, /pensmith [a-z]|`|[\\/]/, `${label}: names no command and no path`);
    assert.ok(
      stop.user_can.some((c) => c.where === 'terminal' && c.verb === walk.terminal.verb && c.args.join(' ') === walk.terminal.args.join(' ')),
      `${label}: ${JSON.stringify(stop.user_can)}`,
    );
    assert.ok(!existsSync(join(root, '.paper', 'work')), `${label}: no work folder`);
    assert.ok(!existsSync(join(root, '.paper', 'actions')), `${label}: no record`);
    walk.unchanged?.(root);
    assert.deepEqual(changedFiles(before, fileHashes(join(root, '.paper'))), ['ACTIONS.log', 'SESSION.log'], `${label}: only the paper's own logs changed`);
    // The engine says so because the guard as it ships would refuse the worker there.
    assert.equal(guardOnWouldBeOutput(root, walk.section), 'deny', label);

    // In a terminal no guard runs, and the work is issued as anywhere else.
    assert.equal(asAgent(next(cwd, [], {})).role, walk.role, `${label}, in a terminal`);
  }
}

/**
 * For every layout the paper search supports, the work the engine hands out
 * is work whose answer the guard lets the worker write (and whose brief it
 * lets the worker read); where the engine does not hand it out, the guard
 * would have refused it.
 */
export async function assertIssuedWhereGuardAllows(walk: RoleWalk, cli: Cli): Promise<void> {
  const next = nextAction(cli, { movedLine: true });
  let issued = 0;
  let refused = 0;
  for (const layout of PAPER_LAYOUTS) {
    const label = `${walk.role}, ${layout.name}`;
    const { root, cwd } = await layout.build(walk.fill);
    const action = next(cwd, [], { ...INSIDE_CLAUDE_CODE, ...layout.env?.(root) });
    if (action.type === 'agent') {
      issued++;
      assert.equal(action.role, walk.role, label);
      assert.equal(workerGuardDecision(root, 'write', action.output), 'allow', `${label}: the worker may write its answer`);
      assert.equal(workerGuardDecision(root, 'read', action.brief), 'none', `${label}: and read its brief`);
      continue;
    }
    // Where the engine will not hand the work out, the guard would have refused it.
    assert.equal(asStop(action).code, 'work_folder_refused', label);
    assert.equal(guardOnWouldBeOutput(root, walk.section), 'deny', label);
    refused++;
  }
  assert.ok(issued >= 6 && refused >= 2, `${walk.role}: issued in ${issued} layouts, refused in ${refused}`);
}
