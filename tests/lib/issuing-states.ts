// tests/lib/issuing-states.ts — every state of a paper in which the action
// stream hands out a step that ends in a command, inside Claude Code.
//
// An action says in `then` which words end its step. Two tests hold that: the
// words say what the action's other fields say (tests/next-json.test.ts), and
// the built guard approves them in the state in which they are printed
// (tests/hooks/guard-bash.test.ts). Both walk this list, so a kind of action
// that joins the journey is held by both.
//
// Not a test file (the runner collects only *.test.ts).

import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EnvelopeSchema, type Envelope } from '../../bin/lib/actions/types.js';
import { claudeCodeClis, type Cli } from './cli-env.js';
import { sessionWithHooks } from './hooks-session.js';
import { emptyFolder, exportWaiting, JOURNEY, outlineWaiting } from './paper-stages.js';
import { paperIn, THREE } from './planned-paper.js';
import { retractedSection } from './retracted-section.js';

/** One state, built: the paper, and how `next --json` is asked about it. */
interface Built {
  root: string;
  flags?: readonly string[];
  env?: Record<string, string | undefined>;
  /** Run before the call that is looked at, with the CLI that call uses. */
  first?: (cli: Cli, root: string) => void;
}

export interface IssuingState {
  name: string;
  build: () => Built | Promise<Built>;
}

/** A session whose hooks record the dialog, so that a question only it may take is asked there. */
const hooked = (over: Record<string, unknown> = {}): Record<string, string> => sessionWithHooks({ record: { dialog_capture: true, ...over } }).env;

/** `next --json` as `cli` runs it in `root`: the whole envelope, held to the schema. */
function envelopeOf(cli: Cli, root: string, flags: readonly string[] = []): Envelope {
  const r = cli(root, ['next', '--json', ...flags]);
  assert.equal(r.status, 0, `next --json ${flags.join(' ')}\n${r.stdout}${r.stderr}`);
  return EnvelopeSchema.parse(JSON.parse(r.stdout));
}

const STATES: readonly IssuingState[] = [
  ...JOURNEY.map((s): IssuingState => ({
    name: s.name,
    build: async () => ({ root: await s.build(), flags: s.flags ?? [], env: s.env ?? {} }),
  })),
  // A folder whose name a shell would read: no command names the paper's folder, so the words stay as they are.
  {
    name: 'a paper in a folder with quotes and a dollar in its name',
    build: () => ({ root: mkdtempSync(join(tmpdir(), `pensmith it's "my" $HOME paper-`)) }),
  },
  {
    name: 'an export waiting, in a session whose hooks record the dialog',
    build: async () => ({ root: (await exportWaiting()).root, env: hooked() }),
  },
  {
    name: 'a retracted source the user asks to keep',
    build: () => ({ root: retractedSection().root, flags: ['--ack', '1', 'wakefield1998'], env: hooked() }),
  },
  {
    name: 'a decision a typed --yolo settles',
    build: async () => ({ root: (await outlineWaiting()).root, env: hooked({ yolo: true }) }),
  },
  {
    name: 'an answer a worker wrote and nobody handed in',
    build: async () => ({
      root: await JOURNEY.find((s) => s.name === 'a section planned')!.build(),
      first: (cli, root) => {
        const { action } = envelopeOf(cli, root);
        assert.equal(action.type, 'agent', JSON.stringify(action));
        writeFileSync((action as Extract<typeof action, { type: 'agent' }>).output, '{}');
      },
    }),
  },
  {
    name: 'three sections of one wave to draft',
    build: async () => ({ root: await paperIn(emptyFolder(), THREE, ['numpy-braced', 'encode-doi', 'salmonella']) }),
  },
];

export interface Issued {
  name: string;
  root: string;
  envelope: Envelope;
}

/** Build each state and ask it for its next action inside Claude Code, with the bundle the plugin ships. */
export async function* issuedEverywhere(): AsyncGenerator<Issued> {
  for (const state of STATES) {
    const built = await state.build();
    const { bundle } = claudeCodeClis(built.env ?? {});
    built.first?.(bundle, built.root);
    yield { name: state.name, root: built.root, envelope: envelopeOf(bundle, built.root, built.flags) };
  }
}
