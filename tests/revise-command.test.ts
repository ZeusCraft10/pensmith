// tests/revise-command.test.ts — the standalone revise command, inside Claude Code and without a key.
//
// bin/cli/revise.ts is the command `pensmith plan <N> --revise` shares
// runRevise with. No verb dispatches it, so these cases run it as a process of
// its own (tests/lib/run-revise-command.ts). Before runRevise it makes one
// check: is a model key configured.
//
// A refactor once gave it the check a verb's step makes, which also asks
// whether Claude Code started the process. Inside Claude Code the command then
// stopped before runRevise on every run: with nothing to revise, with a repair
// kept for the user's answer, and with one the user had approved. None of
// those asks a model, and `plan <N> --revise` runs the last two there. The
// first case holds them in place.
//
// That check had also closed a gap, and the second case keeps it closed. A new
// repair is a proposal, and inside Claude Code pensmith makes none: complete()
// refuses a model call, but with PENSMITH_NO_LLM=1 the proposal came from the
// placeholder, before complete() was reached. It was kept for approval as if a
// model had made it, and applied unasked under --yolo. The shared proposeSwap
// (bin/lib/revise-swap.ts) now refuses first.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { answerGate, readGate } from '../bin/lib/gates.js';
import { renderPass1VerdictRow } from '../bin/lib/verify/verdict-rows.js';
import { isolatedCliEnv, scriptedCli, type CliStreams } from './lib/cli-env.js';
import { fileHashes } from './lib/files.js';
import { draftOf, seed } from './lib/revise-fixture.js';

const MAIN = fileURLToPath(new URL('./lib/run-revise-command.ts', import.meta.url));
const TRAP = fileURLToPath(new URL('./lib/trap-generator.ts', import.meta.url));
const TSX = import.meta.resolve('tsx');

/** A key in the environment, which the key check finds and no request carries. */
const KEY = { ANTHROPIC_API_KEY: 'sk-ant-test-not-sent' };
/** No key, and the placeholder in the model's place: its proposal is to remove the flagged citation. */
const PLACEHOLDER = { PENSMITH_NO_LLM: '1' };
/** As Claude Code's Bash tool runs a command. */
const CLAUDE_CODE = { CLAUDECODE: '1' };

const DRAFT = 'Broadcasting removes most explicit loops [@ghost2099, p. 9]. Arrays share one memory model [@numpy-braced, p. 4].\n';

/** A paper whose section 1 (`01-arrays`, no outline) failed verify on a work no registry holds. */
const flagged = (): string => seed(DRAFT, [renderPass1VerdictRow('ghost2099', 'FABRICATED', 0, 0, 'DOI did not resolve')]);

/** The section, as a command is told of it where there is no outline. */
const SECTION = ['1', '--slug', 'arrays'];

interface Run extends CliStreams {
  /** True when the model was asked: the trap generator stands where the provider would. */
  asked: boolean;
}

/** The standalone revise command on that section of the paper at `root`, with `env` on top of an isolated environment that has no key. */
function reviseCommand(root: string, env: Record<string, string>, flags: string[] = []): Run {
  const trapLog = join(mkdtempSync(join(tmpdir(), 'pensmith-revise-command-trap-')), 'calls.jsonl');
  const r = spawnSync(process.execPath, ['--import', TSX, '--import', TRAP, MAIN, ...SECTION, ...flags], {
    cwd: root,
    env: isolatedCliEnv({
      ANTHROPIC_API_KEY: undefined,
      OPENAI_API_KEY: undefined,
      PENSMITH_NO_LLM: undefined,
      PENSMITH_OFFLINE: undefined,
      PENSMITH_TEST_CASSETTES: '1',
      PENSMITH_TRAP_LOG: trapLog,
      ...env,
    }),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 120_000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', asked: existsSync(trapLog) };
}

const said = (r: CliStreams): string => `${r.stdout}${r.stderr}`;

/**
 * Every file of the paper → its SHA-256. SESSION.log is left out: the key
 * check reads the runtime settings, and the log notes each read.
 */
function paperFiles(root: string): Map<string, string> {
  const files = fileHashes(join(root, '.paper'));
  files.delete('SESSION.log');
  return files;
}

/** The run ended as a command that did its work: exit 0, nothing refused, no model asked. */
function ran(r: Run): void {
  assert.equal(r.status, 0, said(r));
  assert.equal(r.stderr, '', said(r));
  assert.equal(r.asked, false, `the model was asked:\n${said(r)}`);
}

test('inside Claude Code the standalone revise command still runs what asks no model', async () => {
  const inside = { ...CLAUDE_CODE, ...KEY };

  // Nothing verified yet: there is nothing to revise, and the command says so.
  const unverified = flagged();
  rmSync(join(unverified, '.paper', 'sections', '01-arrays', 'VERIFICATION.md'));
  for (const env of [inside, { ...CLAUDE_CODE, ...PLACEHOLDER }]) {
    const nothing = reviseCommand(unverified, env);
    ran(nothing);
    assert.equal(nothing.stdout, 'pensmith revise: No VERIFICATION.md at section 1 — nothing to revise.\n', JSON.stringify(env));
  }

  // A terminal with no one to ask keeps the proposed repair for the user's answer.
  const root = flagged();
  const kept = reviseCommand(root, PLACEHOLDER);
  ran(kept);
  assert.equal(kept.stdout, "pensmith revise: The proposed remove for [@ghost2099] waits for the user's approval.\n");
  const gate = readGate(root, 'revise', 1);
  assert.ok(gate, 'the repair is kept');

  // Showing the kept repair again asks no model, and changes nothing.
  const before = paperFiles(root);
  const shown = reviseCommand(root, inside);
  ran(shown);
  assert.equal(shown.stdout, kept.stdout, 'the same repair is shown');
  assert.deepEqual(paperFiles(root), before, 'showing it changed the paper');

  // The user approves it. Applying their answer asks no model either.
  await answerGate(root, gate, ['approve'], 'command_line');
  // The same paper, for `plan 1 --revise` to work on below.
  const twin = mkdtempSync(join(tmpdir(), 'pensmith-revise-command-twin-'));
  cpSync(root, twin, { recursive: true });

  const applied = reviseCommand(root, inside);
  ran(applied);
  assert.match(applied.stdout, /^pensmith revise: Applied remove for \[@ghost2099\]\. Verification hash reset — re-run verify\.$/m, said(applied));
  assert.equal(draftOf(root), DRAFT.replace(' [@ghost2099, p. 9]', ''), 'only the flagged citation is gone');
  assert.equal(readGate(root, 'revise', 1), null, 'the answered repair is closed');

  // `plan 1 --revise` makes the same repair of the same paper there: one runRevise behind both.
  const plan = scriptedCli(TRAP, CLAUDE_CODE)(twin, ['plan', ...SECTION, '--revise']);
  assert.equal(plan.status, 0, said(plan));
  assert.equal(draftOf(twin), draftOf(root), 'plan --revise and the standalone command made different repairs');
});

test('inside Claude Code the standalone revise command proposes no repair, from a model or from the placeholder', () => {
  // A flagged citation and nothing kept: the repair would be a new proposal.
  const hosts = [CLAUDE_CODE, { CLAUDE_CODE_CHILD_SESSION: '1' }];
  for (const host of hosts) {
    for (const model of [KEY, PLACEHOLDER]) {
      for (const flags of [[], ['--yolo']]) {
        const label = `${JSON.stringify({ ...host, ...model })} ${flags.join(' ')}`.trim();
        const root = flagged();
        const before = paperFiles(root);
        const r = reviseCommand(root, { ...host, ...model }, flags);
        assert.equal(r.asked, false, `${label}: the model was asked\n${said(r)}`);
        assert.equal(r.status, 2, `${label}\n${said(r)}`);
        assert.match(r.stderr, /inside Claude Code pensmith does not call a model, with or without an API key\./, `${label}\n${said(r)}`);
        assert.match(r.stderr, /\/pensmith\b/, `${label}: stderr says what the user types\n${said(r)}`);
        assert.doesNotMatch(r.stderr, /\n\s+at .*\.ts:\d+/, `${label}: a stack trace\n${said(r)}`);
        assert.equal(r.stdout, '', `${label}\n${said(r)}`);
        assert.deepEqual(paperFiles(root), before, `${label}: the paper changed`);
        assert.equal(draftOf(root), DRAFT, label);
        assert.equal(readGate(root, 'revise', 1), null, `${label}: no repair is kept`);
      }
    }
  }
});

test('in a terminal the standalone revise command needs a key before it asks for a repair', () => {
  const root = flagged();
  const before = paperFiles(root);
  const r = reviseCommand(root, {});
  assert.equal(r.status, 1, said(r));
  assert.match(r.stderr, /^pensmith revise: ERROR — no LLM key configured: .*ANTHROPIC_API_KEY is not set/m, said(r));
  assert.equal(r.stdout, '', said(r));
  assert.equal(r.asked, false, said(r));
  assert.deepEqual(paperFiles(root), before, 'the paper changed');

  // With a key the model is asked. (The trap answers with a failure, so nothing is applied.)
  const withKey = reviseCommand(root, KEY);
  assert.equal(withKey.asked, true, said(withKey));
  assert.equal(draftOf(root), DRAFT);
});
