// tests/tier1-refusal.test.ts — inside Claude Code pensmith calls no model.
//
// There the user's own session does the writing, so the pensmith process must
// never reach a provider, with or without an API key in the environment. Each
// case runs the real CLI with the variable Claude Code sets, a dummy key, and a
// generator that records any call made to it (tests/lib/trap-generator.ts).
// One paper is taken from an empty folder to a verified section by a terminal
// run with a scripted model; at every stage the command that would need a
// model is first run "inside Claude Code", where it must exit 2, say what to
// do instead, print nothing on stdout and leave every file of .paper/ as it
// was. The steps that need no model still run there: an outline table the
// user wrote is put to them for their answer and taken in only once they
// approve it, and verify checks every citation, with its two advisory
// judges marked "not judged" instead of failing. A proposal or a repair kept
// for the user's answer is still there after a refused run.
// The paper's EGRESS.log, which has a line for every request pensmith made,
// shows the registries verify asked there and no request for a model.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { _setGeneratorForTest, complete } from '../bin/lib/anthropic.js';
import { readGate } from '../bin/lib/gates.js';
import { InsideClaudeCodeError } from '../bin/lib/generator.js';
import { importBibliography, updateLibrary } from '../bin/lib/library.js';
import { identified } from '../bin/lib/research-request.js';
import { readCandidates, readEvaluation, writeCandidates, writeScopes } from '../bin/lib/research-store.js';
import type { SourceCandidate } from '../bin/lib/schemas/source-candidate.js';
import { renderPass2Section, runPass2 } from '../bin/lib/verify/pass2.js';
import { extractClaimsFromParagraph, renderPass4Section, runPass4 } from '../bin/lib/verify/pass4.js';
import { scriptedCli, type CliStreams } from './lib/cli-env.js';
import { egressLines, egressLogOf } from './lib/egress-log.js';
import { withEnv } from './lib/env.js';
import { fileHashes } from './lib/files.js';
import { INTAKE_ANSWERS_JSON } from './lib/intake-answers.js';
import { sessionWithHooks } from './lib/hooks-session.js';
import { outlineTable } from './lib/outline-fixture.js';
import { corpusEntries, FABRICATED_BIB } from './lib/verify-cli.js';

const TRAP = fileURLToPath(new URL('./lib/trap-generator.ts', import.meta.url));
const SCRIPTED = fileURLToPath(new URL('./lib/redo-generator.ts', import.meta.url));
const JOURNEY = fileURLToPath(new URL('./lib/journey-generator.ts', import.meta.url));

type Cli = (cwd: string, args: readonly string[]) => CliStreams;

/** A paper's folder, the two CLIs that work on it, and where a model call made inside Claude Code would show. */
interface Bench {
  root: string;
  paper: string;
  /** The CLI as Claude Code's Bash tool runs it: `host` set, a key in the environment, the trap for a model. */
  inside: Cli;
  /** The CLI in a terminal, with the scripted model. */
  terminal: Cli;
  trapLog: string;
}

function bench(host: Record<string, string>, terminalModel = SCRIPTED): Bench {
  const root = mkdtempSync(join(tmpdir(), 'pensmith-tier1-refusal-'));
  const trapLog = join(mkdtempSync(join(tmpdir(), 'pensmith-tier1-trap-')), 'calls.jsonl');
  writeFileSync(join(root, 'assignment.txt'), 'Write a 1,500-word review of array computing in scientific Python.\n');
  return {
    root,
    paper: join(root, '.paper'),
    // scriptedCli puts a dummy key in ANTHROPIC_API_KEY: a key changes nothing.
    inside: scriptedCli(TRAP, { PENSMITH_TRAP_LOG: trapLog, ...host }),
    terminal: scriptedCli(terminalModel),
    trapLog,
  };
}

/** Every file under .paper/ → its SHA-256, or null when there is no .paper/. */
function snapshot(b: Bench): Map<string, string> | null {
  return existsSync(b.paper) ? fileHashes(b.paper) : null;
}

/** `args` inside Claude Code is refused: exit 2, what to do instead on stderr, nothing on stdout, no model call, .paper/ unchanged. */
function refusedInside(b: Bench, args: string[], inTerminal?: string): void {
  const what = `pensmith ${args.join(' ')}`.trim();
  const before = snapshot(b);
  const r = b.inside(b.root, args);
  const out = `${what}\n${r.stdout}${r.stderr}`;
  assert.equal(existsSync(b.trapLog), false, `${what} called the model inside Claude Code:\n${out}`);
  assert.equal(r.status, 2, out);
  assert.match(r.stderr, /inside Claude Code pensmith does not call a model, with or without an API key/, out);
  if (inTerminal === undefined) {
    assert.match(r.stderr, /\/pensmith\b/, `stderr says what the user types:\n${out}`);
    assert.match(r.stderr, /`next --json`/, `stderr says what Claude runs:\n${out}`);
  } else {
    // A step the stream does not hand out yet is not Claude's to do: the user makes it in a terminal, and Claude is told to say so and not to look for a way.
    assert.match(r.stderr, /in a terminal that Claude Code did not start/, `stderr says where the step is made:\n${out}`);
    assert.ok(r.stderr.includes(`\`${inTerminal}\``), `stderr names the command to type there, ${inTerminal}:\n${out}`);
    assert.doesNotMatch(r.stderr, /\/pensmith\b|`next --json`/, `stderr sends the user to no loop that does not make this step:\n${out}`);
  }
  assert.equal(r.stdout, '', out);
  // The key is not read, so nothing is said of it.
  assert.doesNotMatch(r.stderr, /ANTHROPIC_API_KEY|sk-ant|no LLM key/, out);
  assert.deepEqual(snapshot(b), before, `${what} changed .paper/ although it was refused`);
}

/** `args` in a terminal, or inside Claude Code for a step that needs no model, exits `status`. */
function runs(cli: Cli, b: Bench, args: string[], status = 0): CliStreams {
  const r = cli(b.root, args);
  assert.equal(r.status, status, `pensmith ${args.join(' ')}\n${r.stdout}${r.stderr}`);
  assert.equal(existsSync(b.trapLog), false, `pensmith ${args.join(' ')} called the model inside Claude Code`);
  return r;
}

/** The lines of the paper's egress log, once it is checked that none is a request for a model. */
function requestsWithNoModel(b: Bench): ReturnType<typeof egressLines> {
  const lines = egressLines(egressLogOf(b.root));
  for (const line of lines) {
    assert.notEqual(line.purpose, 'model', `a model was asked: ${JSON.stringify(line)}`);
    assert.notEqual(line.host, 'api.anthropic.com', `the Anthropic API was asked: ${JSON.stringify(line)}`);
  }
  return lines;
}

/** `verify 1` inside Claude Code exits `status`; the requests it made are logged, to registries and to no model. */
function verifiesInside(b: Bench, status = 0): void {
  const before = requestsWithNoModel(b).length;
  runs(b.inside, b, ['verify', '1'], status);
  const made = requestsWithNoModel(b).slice(before);
  assert.ok(made.some((l) => l.purpose === 'registry' && l.outcome === 'replayed'), `verify asked the registries: ${JSON.stringify(made)}`);
  for (const line of made) assert.equal(line.verb, 'verify', JSON.stringify(line));
}

const SECTION = join('sections', '01-arrays');

test('inside Claude Code no generator is called and no paper file changes', async () => {
  const b = bench({ CLAUDECODE: '1' });
  const verification = (): string => readFileSync(join(b.paper, SECTION, 'VERIFICATION.md'), 'utf8');

  // An empty folder with the assignment: intake would ask the clarifier.
  refusedInside(b, ['new']);
  // The loop a terminal runs is never run here, whatever its next step is.
  refusedInside(b, ['next']);
  refusedInside(b, []);
  assert.equal(existsSync(b.paper), false, 'nothing was started');

  // Intake with every answer given needs no model, and runs.
  runs(b.inside, b, ['new', '--answers', INTAKE_ANSWERS_JSON]);
  refusedInside(b, ['research']);
  // A --yolo on a command line there is not the user's word, and is refused before the step is looked at.
  const flagged = b.inside(b.root, ['research', '--yolo']);
  assert.equal(flagged.status, 2, flagged.stdout + flagged.stderr);
  assert.match(flagged.stderr, /could not confirm that you typed --yolo/);
  refusedInside(b, ['resume']);

  // A library, as `add` builds it: the outline can now be proposed, by a model.
  await updateLibrary(b.root, (lib, at) => importBibliography(lib, `${corpusEntries(['numpy-braced'])}\n${FABRICATED_BIB}`, at, 'refs.bib'));
  refusedInside(b, ['outline']);
  refusedInside(b, ['outline', '--force']);

  // A table the user wrote is not an outline until they approve it: no model is asked, and the question is theirs.
  writeFileSync(join(b.paper, 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'arrays', title: 'Array Computing', sources: ['numpy-braced', 'smith2024attention'] }], 'Array Computing in Python'));
  const asked = runs(b.inside, b, ['outline'], 3);
  const ref = /"ref":\s*"(outline-[0-9a-f]+)"/.exec(asked.stdout)?.[1];
  assert.ok(ref, asked.stdout + asked.stderr);
  assert.equal(existsSync(join(b.paper, 'OUTLINE.json')), false, 'the table is not taken in before it is approved');
  runs(b.inside, b, ['gate', 'answer', ref, 'Approve']);
  assert.equal(existsSync(join(b.paper, 'OUTLINE.json')), true, 'the approved table is taken in');

  refusedInside(b, ['plan', '1']);
  refusedInside(b, ['plan', '1', '--force']);
  refusedInside(b, []);
  runs(b.terminal, b, ['plan', '1', '--yolo']);

  // A planned section stays planned: write changes its status only once it may draft.
  refusedInside(b, ['write', '1']);
  refusedInside(b, ['write']);
  refusedInside(b, ['next']);
  runs(b.terminal, b, ['write', '1']);

  // The next step is verify, which needs no model: the terminal's loop is refused all the same.
  refusedInside(b, ['next']);
  refusedInside(b, []);
  refusedInside(b, ['write', '1', '--force']);

  // verify checks every citation with no model; its two judges say they did not run.
  verifiesInside(b);
  assert.match(verification(), /^Status: verified$/m, verification());
  assert.match(verification(), /\| numpy-braced \|[^\n]*\*\*UNCLEAR\*\* \| not judged: no model is called inside Claude Code \|/, verification());
  assert.doesNotMatch(verification(), /LLM error/, verification());
  // In a terminal the same judges run.
  runs(b.terminal, b, ['verify', '1']);
  assert.match(verification(), /\| numpy-braced \|[^\n]*\*\*SUPPORTED\*\*/, verification());
  assert.doesNotMatch(verification(), /not judged/, verification());

  // The author cites a work no registry holds: verify still blocks it here.
  const draft = join(b.paper, SECTION, 'DRAFT.md');
  writeFileSync(draft, `${readFileSync(draft, 'utf8').trimEnd()} A later study agrees [@smith2024attention].\n`);
  verifiesInside(b, 2);
  assert.match(verification(), /^Status: failed$/m, verification());
  assert.match(verification(), /smith2024attention: \*\*FABRICATED\*\*/, verification());
  assert.match(verification(), /not judged: no model is called inside Claude Code/, verification());
  assert.doesNotMatch(verification(), /LLM error/, verification());

  // The repair is a model's proposal.
  refusedInside(b, ['plan', '1', '--revise'], 'pensmith plan 1 --revise');
  // With the flag the user typed, too: it approves a proposal, and makes none.
  const typed: Bench = { ...b, inside: scriptedCli(TRAP, { PENSMITH_TRAP_LOG: b.trapLog, ...sessionWithHooks({ record: { dialog_capture: true, yolo: true } }).env }) };
  refusedInside(typed, ['plan', '1', '--revise', '--yolo'], 'pensmith plan 1 --revise');
  refusedInside(b, ['next']);

  // A terminal with no one to ask keeps the proposed repair for the user's answer.
  const kept = runs(b.terminal, b, ['plan', '1', '--revise'], 3);
  assert.match(kept.stdout, /"pending":\s*"revise-approval"/, kept.stdout + kept.stderr);
  // Showing the kept repair again asks no model, so it runs here too.
  const shown = runs(b.inside, b, ['plan', '1', '--revise'], 3);
  assert.match(shown.stdout, /"pending":\s*"revise-approval"/, shown.stdout + shown.stderr);
  // --yolo would put a new proposal in its place: refused, and the kept one stays.
  refusedInside(typed, ['plan', '1', '--revise', '--yolo'], 'pensmith plan 1 --revise');
  // The draft changes under it, so it no longer applies and a new one would be a model's.
  writeFileSync(draft, `${readFileSync(draft, 'utf8').trimEnd()} More follows.\n`);
  refusedInside(b, ['plan', '1', '--revise'], 'pensmith plan 1 --revise');
  // In a terminal the repair is made again and applied.
  runs(b.terminal, b, ['plan', '1', '--revise', '--yolo']);

  // From the empty folder to here, no request this paper's commands made was for a model.
  assert.ok(requestsWithNoModel(b).length > 0);
});

test('an outline kept for approval is still there after a refused run', async () => {
  const b = bench({ CLAUDECODE: '1' }, JOURNEY);
  runs(b.inside, b, ['new', '--answers', INTAKE_ANSWERS_JSON]);
  // The two works the scripted outline assigns, by title.
  const bib = [
    '@article{leuchtner2022visible, title={Visible Islands in Planar Point Sets}, author={Leuchtner, Sophie}, year={2022}, journal={Studia}, doi={10.1556/012.2022.01524}}',
    '@incollection{fabila2012covering, title={Covering Islands in Plane Point Sets}, author={Fabila-Monroy, Ruy}, year={2012}, booktitle={Computational Geometry}, doi={10.1007/978-3-642-34191-5_21}}',
  ].join('\n');
  await updateLibrary(b.root, (lib, at) => importBibliography(lib, bib, at, 'refs.bib'));

  // A terminal with no one to ask keeps the proposed outline for the user's answer.
  const kept = runs(b.terminal, b, ['outline'], 3);
  assert.match(kept.stdout, /"pending":\s*"outline-approval"/, kept.stdout + kept.stderr);
  // Showing it again asks no model.
  const shown = runs(b.inside, b, ['outline'], 3);
  assert.match(shown.stdout, /"pending":\s*"outline-approval"/, shown.stdout + shown.stderr);
  // --force asks for a new proposal in its place: refused, and the kept one stays.
  refusedInside(b, ['outline', '--force']);
  // A --yolo on a command line inside Claude Code is not the user's word: it is refused, and nothing is approved.
  const yolo = runs(b.inside, b, ['outline', '--yolo'], 2);
  assert.match(yolo.stderr, /could not confirm that you typed --yolo/);
  assert.equal(existsSync(join(b.paper, 'APPROVALS.log')), false, 'nothing was approved');
  assert.equal(existsSync(join(b.paper, 'OUTLINE.json')), false, 'no outline was written');
  const still = runs(b.inside, b, ['outline'], 3);
  assert.equal(still.stdout, shown.stdout, 'the same proposal is shown');
});

test('CLAUDE_CODE_CHILD_SESSION alone means inside Claude Code too', async () => {
  const b = bench({ CLAUDE_CODE_CHILD_SESSION: '1' });
  refusedInside(b, ['new']);
  refusedInside(b, []);
  refusedInside(b, ['next']);

  runs(b.inside, b, ['new', '--answers', INTAKE_ANSWERS_JSON]);
  await updateLibrary(b.root, (lib, at) => importBibliography(lib, corpusEntries(['numpy-braced']), at, 'refs.bib'));
  writeFileSync(join(b.paper, 'OUTLINE.md'), outlineTable([{ n: 1, slug: 'arrays', title: 'Array Computing', sources: ['numpy-braced'] }], 'Array Computing in Python'));
  const asked = runs(b.inside, b, ['outline'], 3);
  runs(b.inside, b, ['gate', 'answer', /"ref":\s*"(outline-[0-9a-f]+)"/.exec(asked.stdout)?.[1] ?? 'no-ref', 'Approve']);
  runs(b.terminal, b, ['plan', '1', '--yolo']);
  refusedInside(b, ['write', '1']);
  runs(b.terminal, b, ['write', '1']);

  verifiesInside(b);
  const verification = readFileSync(join(b.paper, SECTION, 'VERIFICATION.md'), 'utf8');
  assert.match(verification, /not judged: no model is called inside Claude Code/, verification);
  assert.doesNotMatch(verification, /LLM error/, verification);
});

// ---------------------------------------------------------------------------
// `new` decides before it writes anything whether it would come to ask the
// clarifier, with a look-ahead that only reads. The look-ahead repeats the
// command's own branching, so each branch is held to what the command then
// does. Inside Claude Code the action stream asks the questions as `converse`
// actions (tests/intake-converse.test.ts), but the verb typed there is still
// refused before it writes when it would ask a model, so these cases stay.
// ---------------------------------------------------------------------------

/** The decision a stopped `new` printed: the last JSON line of its stdout. */
function pendingIntake(r: CliStreams): { pending?: string; questions: Array<{ id: string; question: string }>; answered: string[] } {
  const line = r.stdout.split('\n').filter((l) => l.startsWith('{')).pop();
  assert.ok(line, `no JSON line on stdout:\n${r.stdout}${r.stderr}`);
  return JSON.parse(line) as ReturnType<typeof pendingIntake>;
}

test('inside Claude Code `new` shows the questions an earlier run kept again: no model is asked for them', () => {
  const b = bench({ CLAUDECODE: '1' }, JOURNEY);
  // A terminal with no one to ask: the clarifier writes the questions, and they are kept with the assignment.
  const asked = pendingIntake(runs(b.terminal, b, ['new'], 3));
  assert.equal(asked.pending, 'intake-questions');
  assert.ok(asked.questions.length > 1, JSON.stringify(asked));
  // Here the same questions come back, from the file: the trap generator is never asked.
  const shown = runs(b.inside, b, ['new'], 3);
  assert.deepEqual(pendingIntake(shown).questions, asked.questions);
  // One answer given here is kept, and the rest are shown once more.
  const one = pendingIntake(runs(b.inside, b, ['new', '--answers', JSON.stringify({ discipline: 'other' })], 3));
  assert.deepEqual(one.answered, ['discipline']);
  assert.deepEqual(one.questions, asked.questions.filter((q) => q.id !== 'discipline'));
});

test('inside Claude Code `new --force` on a paper already started is refused, and nothing is moved aside', () => {
  const b = bench({ CLAUDECODE: '1' });
  runs(b.inside, b, ['new', '--answers', INTAKE_ANSWERS_JSON]);
  const intake = readFileSync(join(b.paper, 'INTAKE.json'), 'utf8');
  // Starting over drops the kept answers, so the clarifier would be asked for new questions.
  refusedInside(b, ['new', '--force']);
  refusedInside(b, ['new', '--force', '--answers', JSON.stringify({ discipline: 'other' })]);
  assert.equal(existsSync(join(b.paper, 'intake-replaced')), false, 'nothing was moved aside');
  assert.equal(readFileSync(join(b.paper, 'INTAKE.json'), 'utf8'), intake, 'the paper keeps its answers');
});

test('inside Claude Code answers given with no assignment are kept for the run that brings one', () => {
  const b = bench({ CLAUDECODE: '1' });
  rmSync(join(b.root, 'assignment.txt'));
  // With no assignment there is nothing to ask the clarifier about: the run stops for the assignment and keeps what it was given.
  const first = pendingIntake(runs(b.inside, b, ['new', '--answers', JSON.stringify({ discipline: 'computer-science', length_words: 2000 })], 3));
  assert.deepEqual([first.pending, first.questions.map((q) => q.id), first.answered], ['intake-questions', ['assignment'], ['discipline', 'length_words']]);
  // A later run that brings nothing still has them, and adds its own.
  const second = pendingIntake(runs(b.inside, b, ['new', '--answers', JSON.stringify({ audience: 'a graduate seminar' })], 3));
  assert.deepEqual(second.answered, ['discipline', 'length_words', 'audience']);
  assert.deepEqual(second.questions.map((q) => q.id), ['assignment']);
});

/**
 * Put a generator in complete()'s place that fails every call made to it;
 * returns the count of those calls so far. The caller takes it out again
 * (`_setGeneratorForTest(null)`) when its case is over.
 */
function countingGenerator(): () => number {
  let asked = 0;
  _setGeneratorForTest({
    async generate() {
      asked += 1;
      throw new Error('a model call was made');
    },
  });
  return () => asked;
}

test('complete() throws the typed refusal inside Claude Code, before any generator, key or placeholder', async () => {
  const call = {
    system: 'You draft a section.',
    messages: [{ role: 'user' as const, content: 'Write section 1.' }],
    role: 'write' as const,
    // The call's cost cap and ledger are a paper's: not this repository's.
    paperRoot: mkdtempSync(join(tmpdir(), 'pensmith-tier1-complete-')),
  };
  const asked = countingGenerator();
  try {
    await withEnv({ CLAUDECODE: undefined, CLAUDE_CODE_CHILD_SESSION: undefined, ANTHROPIC_API_KEY: undefined, PENSMITH_NO_LLM: undefined }, async () => {
      // Outside Claude Code the same call reaches the generator.
      await assert.rejects(complete(call), /a model call was made/);
      assert.equal(asked(), 1);

      for (const host of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION'] as const) {
        for (const also of [{}, { ANTHROPIC_API_KEY: 'sk-ant-test-not-sent' }, { PENSMITH_NO_LLM: '1' }] as Array<Record<string, string>>) {
          const label = `${host}=1 ${JSON.stringify(also)}`;
          await withEnv({ [host]: '1', ...also }, () => assert.rejects(
            complete(call),
            (e: unknown) => {
              assert.ok(e instanceof InsideClaudeCodeError, `${label}: ${String(e)}`);
              assert.equal(e.exitCode, 2, label);
              assert.match(e.message, /inside Claude Code pensmith does not call a model/, label);
              assert.match(e.message, /\/pensmith\b/, label);
              assert.match(e.message, /`next --json`/, label);
              return true;
            },
            label,
          ));
        }
      }
      assert.equal(asked(), 1, 'no generator was asked inside Claude Code');
    });
  } finally {
    _setGeneratorForTest(null);
  }
});

/** A terminal with no placeholder mode and the network on, whatever the test is run from; a case sets what it means on top. */
const TERMINAL = { CLAUDECODE: undefined, CLAUDE_CODE_CHILD_SESSION: undefined, PENSMITH_NO_LLM: undefined, PENSMITH_OFFLINE: undefined };

test('inside Claude Code the two judges say "not judged" and ask no model', async () => {
  const cwd = process.cwd();
  const NOT_JUDGED = 'not judged: no model is called inside Claude Code';
  // One cited claim for the support judge, and one sentence with a single claim marker ("is") for the orphan judge.
  const ambiguous = 'Screen time before bed is common among adolescents today.';
  assert.equal(extractClaimsFromParagraph(ambiguous)[0]?.claimConfidence, 'AMBIGUOUS');
  const draft = `Screen time before bed shortens sleep in adolescents [@smith2024].\n\n${ambiguous}\n`;
  const bib = new Map([['smith2024', { title: 'Sleep and screens', abstract: 'We measured sleep in 400 adolescents.' }]]);
  const asked = countingGenerator();
  try {
    await withEnv(TERMINAL, async () => {
      // The judges' cost rows belong to a paper: not to this repository.
      process.chdir(mkdtempSync(join(tmpdir(), 'pensmith-tier1-judges-')));

      // In a terminal both judges ask the model.
      const asksSupport = await runPass2(draft, bib, { n: 1 });
      assert.equal(asked(), 1, 'the support judge asked');
      assert.match(asksSupport[0]!.rationale, /^LLM error: /);
      const asksOrphan = await runPass4(draft, { n: 1 });
      assert.ok(asked() > 1, 'the orphan judge asked');
      assert.doesNotMatch(renderPass4Section(asksOrphan), /not judged/);
      const askedInTerminal = asked();

      for (const host of ['CLAUDECODE', 'CLAUDE_CODE_CHILD_SESSION'] as const) {
        await withEnv({ [host]: '1' }, async () => {
          const support = await runPass2(draft, bib, { n: 1 });
          assert.deepEqual(
            support.map((r) => [r.citekey, r.verdict, r.rationale, r.evidence]),
            [['smith2024', 'UNCLEAR', NOT_JUDGED, '']],
            host,
          );
          assert.match(renderPass2Section(support), /\| smith2024 \|[^\n]*\*\*UNCLEAR\*\* \| not judged: no model is called inside Claude Code \|/, host);

          const orphan = await runPass4(draft, { n: 1 });
          const unlabelled = orphan.flatMap((r) => r.claims).filter((c) => c.confidence === 'AMBIGUOUS');
          assert.ok(unlabelled.length > 0, host);
          for (const c of unlabelled) assert.deepEqual([c.label, c.rationale], ['UNCLEAR', NOT_JUDGED], host);
          // What the deterministic count says is the same with and without the judge.
          assert.deepEqual(orphan.map((r) => r.orphanCount), asksOrphan.map((r) => r.orphanCount), host);
          assert.match(renderPass4Section(orphan), /not judged: no model is called inside Claude Code/, host);
        });
      }
      assert.equal(asked(), askedInTerminal, 'no model was asked inside Claude Code');
    });
  } finally {
    _setGeneratorForTest(null);
    process.chdir(cwd);
  }
});

test("the source evaluator's refusal inside Claude Code is not read as a bad answer", async () => {
  const candidate = {
    source: 'openalex', id: 'https://openalex.org/W1', title: 'Tidal Stream Energy Policy in Europe', authors: ['Doe, Jane'], year: 2020,
    doi: '10.0000/tier1-1', retracted: false, last_verified: '2026-11-25T00:00:00.000Z', citekey: 'doe2020a', raw: {},
  } as SourceCandidate;
  const paperRoot = mkdtempSync(join(tmpdir(), 'pensmith-tier1-evaluator-'));
  mkdirSync(join(paperRoot, '.paper'), { recursive: true });
  writeFileSync(join(paperRoot, '.paper', 'INTAKE.md'), '# Intake\n\nTopic: tidal energy policy\nDiscipline: other\n');
  // The scope is chosen and the search has found its candidates: the evaluator is the next step.
  await writeScopes(paperRoot, { scopes: [{ label: 'tidal energy', queries: ['tidal energy'] }], chosen: 1 });
  await writeCandidates(paperRoot, { scope: 'tidal energy', searched: ['tidal energy'], candidates: identified([candidate]) });
  const before = fileHashes(join(paperRoot, '.paper'));
  const asked = countingGenerator();
  const cwd = process.cwd();
  const { researchCommand } = await import('../bin/cli/research.js');
  try {
    await withEnv({ ...TERMINAL, CLAUDECODE: '1' }, async () => {
      process.chdir(paperRoot);
      process.exitCode = 0;
      // A failed evaluation hands the candidates to the author with a warning; a refusal to call a model is not one.
      await (researchCommand.run as (c: { args: Record<string, unknown> }) => Promise<unknown>)({ args: {} });
      assert.equal(process.exitCode, 2);
      assert.equal(asked(), 0);
      assert.equal(readEvaluation(paperRoot, readCandidates(paperRoot)!), null, 'nothing is judged');
      assert.equal(readGate(paperRoot, 'research-candidates'), null, 'no decision is put to the author');
      assert.deepEqual(fileHashes(join(paperRoot, '.paper')), before, 'the refusal changed nothing');
    });
  } finally {
    process.exitCode = 0;
    process.chdir(cwd);
    _setGeneratorForTest(null);
  }
});

