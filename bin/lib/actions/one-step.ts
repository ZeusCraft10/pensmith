// bin/lib/actions/one-step.ts — a verb that is taking one step of the loop.
//
// A verb typed by name in a terminal goes as far as it can: it asks its own
// questions and runs on to what follows them. When the terminal's loop
// (bin/cli/loop.ts) runs a verb, it runs the one action the stream named and
// no more, so that each step the loop takes is one line of ACTIONS.log and the
// questions come from the stream, in the same order as inside Claude Code.
// The loop says so with this key in the arguments it dispatches the verb
// with. No command line can say it: no verb declares it.

/** The key of the argument. */
export const ONE_STEP = 'oneStep';

/** Whether the verb was started by the loop, to take one step. */
export function takesOneStep(args: Record<string, unknown>): boolean {
  return args[ONE_STEP] === true;
}
