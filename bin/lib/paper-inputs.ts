// bin/lib/paper-inputs.ts — the files every action on the paper is made from.
//
// The outline author, the section planner and the dry run's account of both
// list the files an action reads as its inputs, and all of them start from the
// same three: the outline, the intake and the library. They are named once
// here, in a module that reaches no request or router code, so that one role's
// request layer does not have to import another's to say what it shares.

import { existsSync } from 'node:fs';
import { intakeFile } from './intake-record.js';
import { libraryFile } from './library.js';
import { outlineListFile } from './outline-read.js';

/** The files an action on the paper is made from that exist, as an action lists its inputs: the outline, the intake, and the library. */
export function paperInputs(paperRoot: string): string[] {
  return [
    outlineListFile(paperRoot),
    intakeFile(paperRoot),
    existsSync(libraryFile(paperRoot)) ? libraryFile(paperRoot) : undefined,
  ].filter((f): f is string => f !== undefined);
}
