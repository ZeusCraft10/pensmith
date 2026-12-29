// bin/cli/submit.ts — `pensmith submit <id>`: hand the engine the answer written for an action.
//
// `next --json` hands out an agent action: a brief to read and a file to
// answer in. Whoever ran the model (a worker agent inside Claude Code, a
// runner in a terminal) then runs this, and the engine decides whether the
// file becomes part of the paper (bin/lib/actions/submit.ts). It is plumbing:
// the loop runs it, no person types it, and the usage of `pensmith` does not
// list it.
//
// It prints one line of JSON, and that line holds counts, the engine's own
// words and paths. It never holds a word of the answer: the session that
// reads it has a shell, and what a model wrote must not reach it as text to
// act on.
//
//   {"accepted": true, "gaps": 2, "gaps_file": "/abs/…/GAPS.md"}  exit 0  the answer is in the paper
//   {"accepted": true, "already": true}                        exit 0  it was accepted before; nothing was done
//   {"accepted": false, "problems": 3, "next": "repair"}       exit 0  refused; a further attempt is issued
//   {"accepted": false, "problems": 1, "next": "stop",
//    "report": "/abs/.paper/actions/…/<id>.json"}              exit 1  refused; no attempt remains
//
// Exit 2, with one sentence on stderr and nothing on stdout, when no answer
// was judged: no such action, a closed one, one the paper changed under, a
// changed brief, or no usable answer file.

import { defineCommand } from 'citty';
import { isConverseId, submitConverse } from '../lib/actions/converse.js';
import { submitAction } from '../lib/actions/submit.js';
import { ActionLogError } from '../lib/actions/trace.js';
import type { DryRunStep } from '../lib/dry-run.js';
import { EXIT_ERROR, EXIT_REFUSED } from '../lib/exit-codes.js';
import { projectRoot } from '../lib/paths.js';
import { PROJECT_SETTING_RULES } from './goal-config.js';

const SUMMARY = 'Check the answer written for an action the engine issued and, when it passes every check, make it part of the paper.';

/** What `--dry-run` says a submit would do: it reads the action's files, and writes only what the action's role may. */
export const SUBMIT_DRY_RUN: Omit<DryRunStep, 'command'> = {
  summary: SUMMARY,
  reads: ['.paper/actions/ (the record of the action)', '.paper/work/ (its brief and the answer)', 'the files of the paper the action was made from'],
  writes: [
    'what the role of the action writes (for a draft: DRAFT.md, DRAFT.md.bak, GAPS.md and the status line of PLAN.md in its section)',
    'the record of the action',
    '.paper/ACTIONS.log',
  ],
  model: 'none',
  network: 'none',
};

export const submitCommand = defineCommand({
  meta: {
    name: 'submit',
    description: `${SUMMARY} The loop that runs the steps calls this; it is not a command to type.`,
    hidden: true,
  },
  args: {
    id: {
      type: 'positional',
      description: 'The id of the action, as `next --json` gave it.',
      required: true,
      valueHint: 'section-drafter-03-methods-1f9c2ab4',
    },
  },
  async run({ args }) {
    const print = (line: Record<string, unknown>): void => {
      process.stdout.write(`${JSON.stringify(line)}\n`);
    };
    let outcome;
    try {
      const root = projectRoot();
      const id = String(args.id);
      // The answers to a question put to the user are not a model's answer, and take no record: the paper says what is asked.
      outcome = isConverseId(id) ? await submitConverse(root, id, PROJECT_SETTING_RULES) : await submitAction(root, id);
    } catch (e) {
      // The trace line is the last thing written, so the answer itself was dealt with.
      if (!(e instanceof ActionLogError)) throw e;
      process.stderr.write(`pensmith submit: the answer was dealt with, but ${e.message}.\n`);
      process.exitCode = EXIT_ERROR;
      return { ok: false, outcome: 'not_logged' };
    }
    switch (outcome.kind) {
      case 'accepted':
        print(outcome.already ? { accepted: true, already: true } : { accepted: true, ...outcome.counts });
        break;
      case 'repair':
        print({ accepted: false, problems: outcome.problems.length, next: 'repair' });
        break;
      case 'failed':
        print({ accepted: false, problems: outcome.problems.length, next: 'stop', report: outcome.report });
        process.exitCode = EXIT_ERROR;
        break;
      case 'refused':
        process.stderr.write(`pensmith submit: ${outcome.message}\n`);
        process.exitCode = EXIT_REFUSED;
        break;
    }
    return { ok: outcome.kind === 'accepted', outcome: outcome.kind };
  },
});
