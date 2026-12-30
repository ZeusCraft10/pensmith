// bin/cli/gate.ts — `pensmith gate`: answer a decision a verb is waiting for.
//
// With no terminal to ask in, outline, research, `plan N --revise` and done
// stop with exit 3 and one line of JSON naming the decision (bin/lib/gates.ts).
// The caller shows it to the person, and passes the person's choice back:
//
//   pensmith gate answer <ref> <option>    record the answer and finish the step
//   pensmith gate list                     every decision still waiting, as JSON lines
//
// `gate answer` runs the step that asked again, which applies exactly what
// it proposed (checked again against the files as they are now), so the
// answer and the step it completes are one command. An answer only ever
// comes from the person: Claude asks them (AskUserQuestion) and never picks.
//
// An answer is recorded with how it reached the engine (`captured_by`):
//
//   outside Claude Code, at a terminal's prompt     terminal
//   outside Claude Code, from a script or a pipe    command_line
//   with --yolo, in a terminal, and no option       yolo: what the flag approves (gates.ts)
//   inside Claude Code, the user's typed --yolo,
//     no option and no answer of theirs from the
//     dialog                                        yolo, the same
//   inside Claude Code, the question handed out
//     with a hook that records dialog answers       hook: what the hook saw the user
//                                                   choose in the dialog, and nothing
//                                                   else; refused when it saw nothing
//   inside Claude Code, with no such hook           model_attested, for a decision whose
//                                                   relayed answer may be taken; refused
//                                                   for the export
//
// Sending the text to GPTZero and keeping a retracted source are decided only
// by the user: from the dialog inside Claude Code, never relayed, never --yolo.
// A retracted source is kept by the reason they type; a label, or a dialog
// they dismiss, keeps nothing, and the question is not put again unasked.
//
// `gate answer <ref>` with no option finishes a decision already answered, or,
// inside Claude Code, takes the answer the user gave in the dialog.
//
// `gate list` inside Claude Code names each waiting decision and nothing of
// what it is about: its question is the `gate` action's, and what a registry
// or a model wrote is read only from the files that action shows.

import { defineCommand } from 'citty';
import { THEIR_ANSWER } from '../lib/actions/types.js';
import { capturedByOf } from '../lib/approvals.js';
import { deepEqual } from '../lib/deep-equal.js';
import { keptInstead, partlyApplied } from '../lib/gate-unfinished.js';
import { answerGate, askedHere, askedUnasked, chosenInDialog, DIALOG_ANSWER_CHARS, GATE_VERBS, insideCapture, listGates, parseAnswer, pendingDecision, readGateByRef, yoloAnswer, type CapturedBy, type GateRecord } from '../lib/gates.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { insideClaudeCode, yoloEstablished } from '../lib/host.js';
import { canAskInTerminal } from '../lib/prompts.js';
import { ONE_STEP, takesOneStep } from '../lib/actions/one-step.js';
import { dispatchVerb } from '../pensmith.js';
import { projectRoot } from '../lib/paths.js';

/** Refuse with `message` on stderr, exit 2; the decision stays as it is. */
function refuse(message: string): { ok: false } {
  process.stderr.write(`pensmith gate: ${message}\n`);
  process.exitCode = EXIT_REFUSED;
  return { ok: false };
}

/** What every refusal of an answer the dialog did not give ends with: the decision is kept, and a terminal always answers it. */
const STILL_WAITING =
  'If it is refused again, or this session has no dialog, the user answers in a terminal that Claude Code did not start, where `pensmith status` names the command. ' +
  'The decision is still waiting.';

/** What a refusal ends with for a retracted source: a question left unanswered is a no. */
const NOT_ASKED_AGAIN = 'Nothing is acknowledged, and the question is not asked again unless the user asks for it.';

/** An answer and how it reached the engine, or why none given here is taken. */
type Taken = { capturedBy: CapturedBy; options: string[] } | { refused: string };

/**
 * The answer the user gave to `record`'s question in the dialog, as
 * pensmith's hook kept it for this session; `typed`, when the command line
 * names one too, has to say the same.
 */
function fromTheDialog(record: GateRecord, typed: string): Taken {
  const ending = record.gate === 'ack' ? NOT_ASKED_AGAIN : STILL_WAITING;
  if (!askedHere(record)) {
    return { refused: `this question has not been handed to this session: run \`next --json\`, and ask the user the question it prints. ${ending}` };
  }
  const options = chosenInDialog(record);
  if (options === null && record.gate === 'ack') {
    return {
      refused:
        'no choice and no reason of the user\'s from the dialog is recorded for this question. Only an answer typed there that begins with `keep because`, followed by the reason, keeps the source. ' +
        `A dismissed dialog is no answer, the reason is one line with no control, invisible or direction-changing character, the answer is at most ${DIALOG_ANSWER_CHARS.toLocaleString('en-US')} characters, ` +
        `and nothing is recorded in a permission mode other than default, acceptEdits, plan, bypassPermissions or auto. ${NOT_ASKED_AGAIN}`,
    };
  }
  if (options === null) {
    return {
      refused:
        'no answer from the dialog is recorded for this question, so nothing was approved. Ask it again with the question dialog, in exactly the words `next --json` prints, ' +
        'and have the user choose one of the options. Typed words approve nothing, a dismissed dialog is no answer, and nothing is recorded in a permission mode ' +
        `other than default, acceptEdits, plan, bypassPermissions or auto. ${STILL_WAITING}`,
    };
  }
  if (typed !== '') {
    const said = parseAnswer(record, typed);
    if ('error' in said || !deepEqual(said.options, options)) {
      return { refused: `the option given here is not the one chosen in the dialog, so nothing was recorded. Run \`gate answer ${record.ref}\` with no option. ${ending}` };
    }
  }
  return { capturedBy: 'hook', options };
}

/**
 * The answer this run of `gate answer` takes for `record`: from the command
 * line; from a --yolo the user typed, on this command line in a terminal and
 * as the session's record holds it inside Claude Code; or, inside Claude Code
 * where the dialog's answers are recorded, from that record.
 */
function answerHere(root: string, record: GateRecord, typed: string, typedYolo: boolean): Taken {
  // The other decisions refuse the placeholder as an option they do not offer; a retracted source's refusals from the
  // dialog say neither that nor that it waits, which is what a caller goes by to write the command again.
  if (record.gate === 'ack' && typed.trim() === THEIR_ANSWER) {
    return { refused: `not an option here: ${THEIR_ANSWER} stands in a command for the user's answer and is none. ${NOT_ASKED_AGAIN}` };
  }
  // Inside Claude Code the session holds this command line, so what it says is Claude's word for the user's answer.
  const inside = insideClaudeCode() ? insideCapture(record) : null;
  // A --yolo the user typed there settles what it approves, unless they answered
  // this very question in the dialog, which says more than the flag.
  if (inside !== null && typed === '' && yoloEstablished()) {
    // Not a repair that would take out a source the user has just given their reason to keep.
    const approved = keptInstead(root, record) ? null : yoloAnswer(record);
    if (approved !== null) {
      const answered = inside === 'hook' ? fromTheDialog(record, typed) : null;
      return answered !== null && !('refused' in answered) ? answered : { capturedBy: 'yolo', options: approved };
    }
  }
  if (inside === 'hook') return fromTheDialog(record, typed);
  if (inside === 'terminal_only') {
    return {
      refused:
        `this decision (${record.id}) is one only the user can confirm, and nothing in this session can show that an answer came from them, so none is taken here. ` +
        'The user confirms it in a terminal that Claude Code did not start, where the step that asked shows the question at its prompt. The decision is still waiting.',
    };
  }
  const capturedBy: CapturedBy = inside ?? (typedYolo ? 'yolo' : canAskInTerminal(process.stdout) ? 'terminal' : 'command_line');
  if (capturedBy === 'yolo') {
    const approved = yoloAnswer(record);
    if (approved !== null) return { capturedBy, options: approved };
    if (record.gate !== 'research-candidates') return { refused: '--yolo approves nothing here: sending the text to GPTZero and keeping a retracted source are decided only by you.' };
    return { refused: `--yolo approves nothing here: the source evaluator recommended none of the sources, so the choice is the user's. The options are: ${record.options.join(', ')} (or all / none).` };
  }
  const answer = parseAnswer(record, typed);
  if ('error' in answer) return { refused: `${answer.error}. The options are: ${record.options.join(', ')}${record.multiple ? ' (or all / none)' : ''}.` };
  return { capturedBy, options: answer.options };
}

export const gateCommand = defineCommand({
  meta: {
    name: 'gate',
    description: 'Answer a decision a step is waiting for (`gate answer <ref> <option>`), or list them (`gate list`).',
  },
  args: {
    action: {
      type: 'positional',
      description: '`answer` or `list` (default: list).',
      required: false,
      valueHint: 'answer',
    },
    ref: {
      type: 'positional',
      description: 'The `ref` of the decision, from its JSON line.',
      required: false,
    },
    option: {
      type: 'positional',
      description: 'The option the person chose (several, comma-separated, where the decision allows it).',
      required: false,
    },
    yolo: {
      type: 'boolean',
      description: 'In a terminal, with no option: answer as --yolo approves (the kept proposal, the first scope, the recommended sources). Never a citation verdict.',
      default: false,
    },
  },
  async run({ args }) {
    const root = projectRoot();
    const action = typeof args.action === 'string' && args.action.length > 0 ? args.action : 'list';

    if (action === 'list') {
      // A retracted source's question that was left unanswered is not waiting for anyone.
      const gates = listGates(root).filter(askedUnasked);
      if (insideClaudeCode()) {
        for (const g of gates) process.stdout.write(`${JSON.stringify({ gate: g.gate, ref: g.ref, answered: g.answer !== undefined, ...(g.answer ? { captured_by: capturedByOf(g) } : {}) })}\n`);
        process.stderr.write(gates.length === 0 ? 'pensmith gate: no decision is waiting.\n' : 'pensmith gate: `next --json` prints the question of the decision that is waiting.\n');
        return { ok: true, gates: gates.map((g) => g.ref) };
      }
      // The same line the step printed when it stopped, and the answer once given.
      for (const g of gates) {
        const extra = { ...(g.shown?.extra ?? {}), ...(g.answer ? { answered: g.answer.options, captured_by: capturedByOf(g) } : {}) };
        process.stdout.write(`${JSON.stringify(pendingDecision(g, g.shown?.pending ?? g.gate, extra))}\n`);
      }
      if (gates.length === 0) process.stderr.write('pensmith gate: no decision is waiting.\n');
      return { ok: true, gates: gates.map((g) => g.ref) };
    }
    if (action !== 'answer') return refuse(`unknown action '${action}' — use \`pensmith gate answer <ref> <option>\` or \`pensmith gate list\`.`);

    const ref = typeof args.ref === 'string' ? args.ref : '';
    const typed = typeof args.option === 'string' ? args.option : '';
    const record = readGateByRef(root, ref);
    if (!record) {
      return refuse(
        `no decision with ref '${ref}' is waiting (it was answered, or the files it was about changed and it was dropped). ` +
          'Run `pensmith gate list` to see what is waiting, or run the step again.',
      );
    }
    // Run the step the decision is for again, which applies the answer recorded for it; `note` says so first.
    const finish = (note: string): Promise<unknown> => {
      process.stderr.write(`pensmith gate: ${note}\n`);
      return dispatchVerb(GATE_VERBS[record.gate], { args: { ...record.args, ...(takesOneStep(args) ? { [ONE_STEP]: true } : {}) } });
    };
    // An answer already recorded, and nothing new given: finish the step it decides.
    if (typed === '' && record.answer !== undefined) return finish(`finishing \`pensmith ${GATE_VERBS[record.gate]}\` with the answer recorded for ${record.ref}.`);

    // Another answer now would be recorded over an approval the paper already shows, and undo none of it.
    if (typed !== '' && partlyApplied(root, record)) {
      const given = parseAnswer(record, typed);
      if ('error' in given || !deepEqual(given.options, record.answer?.options)) {
        return refuse(`this is already approved and being written, so no other answer is taken; \`pensmith gate answer ${record.ref}\` finishes it.`);
      }
    }

    const taken = answerHere(root, record, typed, args.yolo === true && typed === '');
    if ('refused' in taken) return refuse(taken.refused);
    const { options } = taken;
    await answerGate(root, record, options, taken.capturedBy);
    // A typed reason is the user's own text, up to thousands of characters: it is not printed back.
    // `ack` may yet refuse a reason (the draft no longer cites the source), so nothing here reads as recorded.
    if (record.gate === 'ack' && options[0] === 'reason') return finish(`took your reason for ${record.ref} from the dialog; checking it.`);
    return finish(`recorded ${options.length > 0 ? options.join(', ') : 'none'} for ${record.ref}; finishing \`pensmith ${GATE_VERBS[record.gate]}\`.`);
  },
});

export default gateCommand;
