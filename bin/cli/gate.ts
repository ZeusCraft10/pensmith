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
//   inside Claude Code, the question handed out
//     with pensmith's hooks running                 refused: it is answered in the dialog
//   inside Claude Code, with no hooks               model_attested, for a decision whose
//                                                   relayed answer may be taken; refused
//                                                   for the export
//
// `gate answer <ref>` with no option finishes a decision already answered.

import { defineCommand } from 'citty';
import { answerGate, GATE_VERBS, listGates, parseAnswer, pendingDecision, readGateByRef, takesRelayedAnswer, yoloAnswer, type CapturedBy, type GateRecord } from '../lib/gates.js';
import { EXIT_REFUSED } from '../lib/exit-codes.js';
import { hooksRunning, insideClaudeCode } from '../lib/host.js';
import { canAskInTerminal } from '../lib/prompts.js';
import { dispatchVerb } from '../pensmith.js';
import { projectRoot } from '../lib/paths.js';

/** Refuse with `message` on stderr, exit 2; the decision stays as it is. */
function refuse(message: string): { ok: false } {
  process.stderr.write(`pensmith gate: ${message}\n`);
  process.exitCode = EXIT_REFUSED;
  return { ok: false };
}

/**
 * How an answer given to this command now reaches the engine, or why none
 * given here is taken for `record`. `typedYolo` is a --yolo on the command
 * line, which counts only in a terminal.
 */
function captureHere(record: GateRecord, typedYolo: boolean): CapturedBy | { refused: string } {
  if (!insideClaudeCode()) {
    if (typedYolo) return 'yolo';
    return canAskInTerminal(process.stdout) ? 'terminal' : 'command_line';
  }
  // Inside Claude Code the session holds this command line, so what it says is Claude's word for the user's answer.
  if (record.issued_to?.hooks === true || hooksRunning()) {
    return { refused: 'this question is answered in the dialog, where the user chooses an option; an answer given on the command line is not taken. The decision is still waiting.' };
  }
  if (!takesRelayedAnswer(record)) {
    return {
      refused:
        `this decision (${record.id}) is one only the user can confirm, and nothing in this session can show that an answer came from them, so none is taken here. ` +
        'The user confirms it in a terminal that Claude Code did not start, where the step that asked shows the question at its prompt. The decision is still waiting.',
    };
  }
  return 'model_attested';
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
      const gates = listGates(root);
      // The same line the step printed when it stopped, and the answer once given.
      for (const g of gates) {
        const extra = { ...(g.shown?.extra ?? {}), ...(g.answer ? { answered: g.answer.options } : {}) };
        process.stdout.write(`${JSON.stringify(pendingDecision(g, g.shown?.pending ?? g.gate, extra))}\n`);
      }
      if (gates.length === 0) process.stderr.write('pensmith gate: no decision is waiting.\n');
      return { ok: true, gates: gates.map((g) => g.ref) };
    }
    if (action !== 'answer') {
      process.stderr.write(`pensmith gate: unknown action '${action}' — use \`pensmith gate answer <ref> <option>\` or \`pensmith gate list\`.\n`);
      process.exitCode = EXIT_REFUSED;
      return { ok: false };
    }

    const ref = typeof args.ref === 'string' ? args.ref : '';
    const typed = typeof args.option === 'string' ? args.option : '';
    const record = readGateByRef(root, ref);
    if (!record) {
      return refuse(
        `no decision with ref '${ref}' is waiting (it was answered, or the files it was about changed and it was dropped). ` +
          'Run `pensmith gate list` to see what is waiting, or run the step again.',
      );
    }
    const finish = (): Promise<unknown> => {
      process.stderr.write(`pensmith gate: finishing \`pensmith ${GATE_VERBS[record.gate]}\` with the answer recorded for ${record.ref}.\n`);
      return dispatchVerb(GATE_VERBS[record.gate], { args: record.args });
    };
    // An answer already recorded, and nothing new given: finish the step it decides.
    if (typed === '' && record.answer !== undefined) return finish();

    const capture = captureHere(record, args.yolo === true && typed === '');
    if (typeof capture !== 'string') return refuse(capture.refused);
    let options: string[];
    if (capture === 'yolo') {
      const approved = yoloAnswer(record);
      if (approved === null) return refuse(`--yolo approves nothing here: the source evaluator recommended none of the sources, so the choice is the user's. The options are: ${record.options.join(', ')} (or all / none).`);
      options = approved;
    } else {
      const answer = parseAnswer(record, typed);
      if ('error' in answer) {
        return refuse(`${answer.error}. The options are: ${record.options.join(', ')}${record.multiple ? ' (or all / none)' : ''}.`);
      }
      options = answer.options;
    }
    await answerGate(root, record, options, capture);
    process.stderr.write(`pensmith gate: recorded ${options.length > 0 ? options.join(', ') : 'none'} for ${record.ref}; finishing \`pensmith ${GATE_VERBS[record.gate]}\`.\n`);
    return dispatchVerb(GATE_VERBS[record.gate], { args: record.args });
  },
});

export default gateCommand;
