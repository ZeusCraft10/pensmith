// bin/lib/actions/types.ts — the action stream: what `pensmith next --json` prints.
//
// The engine works out the next step and hands it to whoever runs the loop:
// the Claude Code session through the plugin's skill, or a runner in a
// terminal. Both read the same object, so the step is described as data. An
// action names an engine verb and an argument array and never spells a command
// line: the consumer owns the spelling, and text the engine prints must not be
// something a session with a shell could be led to run.
//
// The next step is printed as one action, inside an envelope whose `parallel`
// lists further `agent` actions that may run beside it (the other sections of
// a wave):
//
//   { "protocol": 1, "tier": 1, "paper": "/abs/project", "yolo": false,
//     "action": { "type": "…" }, "parallel": [] }
//
//   run       an engine verb that needs no model; the consumer runs it.
//   agent     a prompt for a model: the brief to read and the file to answer in.
//   gate      a question only the user answers, asked exactly as given.
//   ack       a gate whose answer is the user's own typed reason.
//   converse  questions asked in conversation, the user's words written to a file.
//   stop      nothing to run: what the user is told, and what they can ask for.
//
// Every printed action but a stop also carries `then`: the words after
// `pensmith` that end the step. It names no program, so the consumer still
// spells the command. It is there because a session that composed those words
// from the other fields quoted an id, added an option or named the wrong id,
// and each of those made Claude Code ask the user for permission. The engine
// makes it from the fields (printedAction), and every word of it is one a
// shell reads as written.
//
// Every object is strict, so a field this file does not describe is a bug in
// the engine and not an extension a consumer has to guess at.

import { z } from 'zod';

/** The version of the envelope and the actions in it. */
export const PROTOCOL = 1;

const text = z.string().min(1);

/** An engine verb: one bare word, never a verb with its arguments. */
const verb = z.string().regex(/^[a-z][a-z-]*$/);

/** A count that starts at 1: a section number, an attempt. */
const count = z.number().int().min(1);

/** An engine verb that needs no model. The consumer runs it, then asks for the next action. */
export const RunActionSchema = z.object({
  type: z.literal('run'),
  verb,
  args: z.array(z.string()),
  /** Why this step is next, in the engine's own words. */
  why: text,
}).strict();

/** A prompt for a model. The consumer has the answer written to `output`, then submits the action by `id`. */
export const AgentActionSchema = z.object({
  type: z.literal('agent'),
  id: text,
  role: text,
  /** The agent that reads the brief inside Claude Code. */
  agent: z.literal('pensmith:worker'),
  /** The section the work is for, by number and folder name; null for the paper's own steps. */
  section: z.object({ n: count, folder: text }).strict().nullable(),
  /** Absolute path of the brief the engine wrote. */
  brief: text,
  /** Absolute path the answer is written to. */
  output: text,
  /** The paper's files the brief was made from, relative to the paper. */
  inputs: z.array(text),
  attempt: count,
  max_attempts: count,
  /** The exact text to hand the agent, and nothing else. */
  task: text,
}).strict();

/**
 * How many options a question has. The dialog refuses a question with one
 * option, with nothing shown and no hook called, and no gate needs four.
 */
export const QUESTION_OPTIONS = { min: 2, max: 3 } as const;

/**
 * A question for the user: its text, a header, and its options. The one
 * shape of a question, as it is built (show.ts), handed out (AskSchema
 * below) and written into its gate's record (gates.ts).
 */
export const QuestionSchema = z.object({
  question: text,
  header: text,
  options: z.array(z.object({ label: text, description: z.string() }).strict()).min(QUESTION_OPTIONS.min).max(QUESTION_OPTIONS.max),
}).strict();

/** The question a gate asks, as the consumer passes it on word for word. */
const AskSchema = QuestionSchema.extend({ multiSelect: z.literal(false) });

const gateFields = {
  id: text,
  /** What the answer is given back under. */
  ref: text,
  ask: AskSchema,
  /** Files the engine wrote for the user to read before answering, as absolute paths. */
  show: z.array(text),
};

/** A decision only the user makes. The consumer asks exactly `ask`, then gives the answer back under `ref`. */
export const GateActionSchema = z.object({
  type: z.literal('gate'),
  ...gateFields,
  /**
   * How the answer reaches the engine: recorded by a hook from the dialog,
   * reported by the model with nothing to confirm it, or given on the
   * command line of a terminal's own loop.
   */
  capture: z.enum(['hook', 'model_attested', 'command_line']),
  /** Whether a `--yolo` the user typed may settle it. */
  yolo: z.enum(['may_approve', 'never']),
}).strict();

/** A gate whose answer is the user's typed reason: nothing settles it but the user. */
export const AckActionSchema = z.object({
  type: z.literal('ack'),
  ...gateFields,
  capture: z.literal('hook'),
  yolo: z.literal('never'),
  kind: z.literal('retracted'),
  subject: z.object({ section: count, key: text }).strict(),
}).strict();

/** Questions asked in conversation. The consumer writes the user's own words to `answers_file`, then submits by `id`. */
export const ConverseActionSchema = z.object({
  type: z.literal('converse'),
  id: text,
  topic: z.literal('intake'),
  questions: z.array(z.object({
    id: text,
    text,
    kind: text,
    options: z.array(text).optional(),
    suggestion: text.optional(),
  }).strict()).min(1),
  /** Absolute path the answers are written to. */
  answers_file: text,
}).strict();

/** Why the stream stopped. */
export const STOP_REASONS = ['done', 'blocked', 'needs_user', 'needs_terminal', 'failed', 'unsupported_host'] as const;
export type StopReason = (typeof STOP_REASONS)[number];

/** Something the user can ask for at a stop: the words, and the engine verb and arguments that do it. */
const UserCanSchema = z.object({
  say: text,
  verb,
  args: z.array(z.string()),
  /** Whether the consumer can run it where it is, or the user runs it in a terminal. */
  where: z.enum(['here', 'terminal']),
}).strict();

/** Nothing to run. The consumer tells the user, and runs a `user_can` entry only when the user asks for it. */
export const StopActionSchema = z.object({
  type: z.literal('stop'),
  reason: z.enum(STOP_REASONS),
  /** Which stop this is, for a consumer or a test; never shown as it is. */
  code: z.string().regex(/^[a-z][a-z0-9_]*$/),
  /** What the user is told. It holds no command. */
  message: text,
  /** Absolute path of a file with the details, or null. */
  report: text.nullable(),
  user_can: z.array(UserCanSchema),
}).strict();

export const ActionSchema = z.discriminatedUnion('type', [
  RunActionSchema,
  AgentActionSchema,
  GateActionSchema,
  AckActionSchema,
  ConverseActionSchema,
  StopActionSchema,
]);

/**
 * One word of a `then`: letters, digits, dots, hyphens and underscores, opening
 * with a letter or a digit. A shell reads a line of these, one space apart, as
 * exactly these words, and none is a flag. The engine's ids, references,
 * numbers and verbs are all of this shape; an argument that is not could not be
 * printed without quotes a session might drop or add, so an envelope holding
 * one fails its schema and is not handed out. The one quoted word is
 * ANSWER_PLACE, at the end of a gate whose answer is relayed.
 */
const THEN_WORD = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

const thenField = { then: z.string() };

/** What stands for the user's answer in a command they have yet to fill. It is never an answer (bin/cli/gate.ts). */
export const THEIR_ANSWER = 'THEIR ANSWER';

/**
 * The end of a `then` where no hook recorded the answer: the option has to be in
 * the command, and a command shown without a place for it was run without it.
 * The quotes keep a label with spaces one argument.
 */
const ANSWER_PLACE = ` '${THEIR_ANSWER}'`;

/** Holds a `then` to the words the action's own fields make, each a THEN_WORD. */
function endsItsStep(action: Action & { then?: string }, ctx: z.RefinementCtx): void {
  if (action.type === 'stop' || (wordsThatEnd(action).every((w) => THEN_WORD.test(w)) && action.then === lineThatEnds(action))) return;
  ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['then'], message: 'not the plain words that end this action' });
}

const PrintedAgentActionSchema = AgentActionSchema.extend(thenField);

/** An action as `next --json` prints it: with the words that end its step, but for a stop, which ends in none. */
export const PrintedActionSchema = z.discriminatedUnion('type', [
  RunActionSchema.extend(thenField),
  PrintedAgentActionSchema,
  GateActionSchema.extend(thenField),
  AckActionSchema.extend(thenField),
  ConverseActionSchema.extend(thenField),
  StopActionSchema,
]).superRefine(endsItsStep);

/** What `next --json` prints: one action, and where and how it was issued. */
export const EnvelopeSchema = z.object({
  protocol: z.literal(PROTOCOL),
  /** 1 inside Claude Code, where the session does the model's part; 2 in a terminal. */
  tier: z.union([z.literal(1), z.literal(2)]),
  /** Absolute path of the folder the paper is in. */
  paper: text,
  /** Whether a `--yolo` the user typed is in force. */
  yolo: z.boolean(),
  action: PrintedActionSchema,
  /** Further agent actions that may run at the same time as `action`. */
  parallel: z.array(PrintedAgentActionSchema.superRefine(endsItsStep)),
}).strict();

export type RunAction = z.infer<typeof RunActionSchema>;
export type AgentAction = z.infer<typeof AgentActionSchema>;
export type GateAction = z.infer<typeof GateActionSchema>;
export type AckAction = z.infer<typeof AckActionSchema>;
export type ConverseAction = z.infer<typeof ConverseActionSchema>;
export type StopAction = z.infer<typeof StopActionSchema>;
export type UserCan = z.infer<typeof UserCanSchema>;
export type Action = z.infer<typeof ActionSchema>;
export type PrintedAgentAction = z.infer<typeof PrintedAgentActionSchema>;
export type PrintedAction = z.infer<typeof PrintedActionSchema>;
export type Envelope = z.infer<typeof EnvelopeSchema>;

const gateArgs = (ref: string): string[] => ['gate', 'answer', ref];

/** The words after `pensmith` that take in the answer to the question `ref`, with no option. */
export const gateWords = (ref: string): string => gateArgs(ref).join(' ');

/** The words after `pensmith` that end the step of `action`, from the fields that are there, but for ANSWER_PLACE. */
function wordsThatEnd(action: Exclude<Action, StopAction>): string[] {
  switch (action.type) {
    case 'run':
      return [action.verb, ...action.args];
    case 'agent':
    case 'converse':
      return ['submit', action.id];
    case 'gate':
    case 'ack':
      return gateArgs(action.ref);
  }
}

/** Those words as one line. A gate's names no option where the dialog's hook records it, or a person at a terminal types it. */
const lineThatEnds = (action: Exclude<Action, StopAction>): string =>
  wordsThatEnd(action).join(' ') + (action.type === 'gate' && action.capture === 'model_attested' ? ANSWER_PLACE : '');

/** `action` as it is printed: with its `then`, set right after its type where a reader looks first. */
export function printedAction(action: AgentAction): PrintedAgentAction;
export function printedAction(action: Action): PrintedAction;
export function printedAction(action: Action): PrintedAction {
  if (action.type === 'stop') return action;
  const { type, ...rest } = action;
  return { type, then: lineThatEnds(action), ...rest } as PrintedAction;
}
