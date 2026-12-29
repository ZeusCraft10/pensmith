// tests/tier-trace.test.ts — one journey, run twice: in a terminal and inside
// Claude Code, and the paper is the same.
//
// Pensmith has two tiers and one set of steps. In a terminal it asks the model
// itself, through the provider; inside Claude Code it asks no one, and the
// user's own session does the model's part: the skill follows `next --json`,
// the worker agent answers the brief, and `submit` takes the answer. The two
// must reach the same paper, so each is run on a copy of one paper, with one
// scripted model giving the same answer to the same prompt, and what they hand
// out, what they accept and what they leave in .paper/ is compared.
//
//   Tier 2  the real CLI as a terminal runs it: bare `pensmith`, which takes step
//           after step, and `gate answer` for each question it stops for.
//   Tier 1  tests/lib/tier1-sim.ts plays the skill against the real CLI with
//           CLAUDECODE=1 and no key. The worker's write goes through the
//           plugin's own guard, and no model is called.
//
// The two differ where they must, and each difference is named below with its
// reason, in the test and nowhere else: the files that are not compared, the
// fields and sections dropped from those that are, and, where Claude Code works
// on several sections at once, the order of the lines and the hand-ins only it
// writes.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptedCli, type Cli } from './lib/cli-env.js';
import { assertSamePaper, assertSameTrace, traceOf, type LeftOut, type TraceLine } from './lib/assert-tier-equivalent.js';
import { approvalTuples } from './lib/approvals-log.js';
import { costRows } from './lib/cost-ledger.js';
import { egressLines, egressLogOf, untimed } from './lib/egress-log.js';
import { lastCheckedOutline } from '../bin/lib/outline-read.js';
import { parseFrontmatter } from '../bin/lib/frontmatter.js';
import { renderPlan, sectionEntry } from '../bin/lib/plan-store.js';
import { draftAnswer, ONE_DRAFT, requestOf } from './lib/draft-script.js';
import { actionLines } from './lib/files.js';
import { flaggedPaper, swapAnswer } from './lib/repair-script.js';
import { readGate } from '../bin/lib/gates.js';
import { outlineAnswer } from './lib/outline-script.js';
import { planAnswer, planFor } from './lib/plan-script.js';
import { evaluationAnswer, RESEARCH_INTAKE, scopesAnswer } from './lib/research-script.js';
import { INTAKE_ANSWERS } from './lib/intake-answers.js';
import { clarifierAnswer } from './lib/intake-script.js';
import { emptyFolder, started } from './lib/paper-stages.js';
import { newPaper, ONE, planOf, researchedPaper, sectionDir, statusOf, THREE } from './lib/planned-paper.js';
import { playTier1 } from './lib/tier1-sim.js';
import { capture } from './lib/dialog.js';
import { hookPayload } from './lib/hook-payload.js';
import { sessionWithHooks } from './lib/hooks-session.js';

const GENERATOR = fileURLToPath(new URL('./lib/draft-generator.ts', import.meta.url));
const REVISE_GENERATOR = fileURLToPath(new URL('./lib/redo-generator.ts', import.meta.url));
const RESEARCH_GENERATOR = fileURLToPath(new URL('./lib/research-steps-generator.ts', import.meta.url));

/** The section the scripted drafter's answer (ONE_DRAFT) comes to once `{key}` is the first work's citekey. */
const DRAFT = 'Array programming is the common ground of scientific Python [@numpy-braced].\n';

/**
 * What the two papers may differ in, and why. Nothing else may: a name here
 * for something that did not differ fails the comparison too.
 */
const LEFT_OUT: LeftOut = {
  files: {
    'ACTIONS.log': 'compared as a trace, below',
    'SESSION.log': 'each process\'s own diary: run ids and times, and the key lookup only a terminal that asks a model makes',
    'COSTS.jsonl': 'the ledger of what a model was asked: a terminal asks one, Claude Code\'s pensmith asks none (asserted below)',
  },
  fields: [
    { name: 'time', topLevel: true, in: 'EGRESS.log', why: 'when a request was made' },
    { name: 'verified_at', topLevel: true, in: 'sections/', why: 'when the section was verified' },
    { name: 'issued_at', topLevel: true, in: 'actions/', why: 'when the action was issued' },
    { name: 'closed_at', topLevel: true, in: 'actions/', why: 'when the action was closed' },
    { name: 'id', topLevel: true, in: 'actions/', why: 'the action\'s own random id' },
    { name: 'token', topLevel: true, in: 'actions/', why: 'the random name of the action\'s work folder' },
    { name: 'nonce_sha256', topLevel: true, in: 'actions/', why: 'the hash of a random nonce' },
    { name: 'brief_sha256', topLevel: true, in: 'actions/', why: 'the hash of a brief that holds the action\'s id, its nonce and its output path' },
    { name: 'output_sha256', topLevel: true, in: 'actions/', why: 'the hash of an answer that holds the action\'s id and its nonce' },
  ],
  sections: [
    { name: 'Pass-2', in: 'sections/', why: 'claim support: a terminal asks a model, Claude Code\'s pensmith says "not judged" (asserted below)' },
    { name: 'Pass-4', in: 'sections/', why: 'orphan labels: the same' },
  ],
  ids: 'an action\'s record is named by its random id',
};

/**
 * The terminal's run of the paper in `root`: bare `pensmith`, and at each
 * question it stops for the user's answer typed as `gate answer`, the approving
 * one, until a run ends without a question.
 */
function playTerminal(terminal: Cli, root: string, env: Record<string, string>): void {
  for (let i = 0; i < 5; i++) {
    const r = terminal(root, [], env);
    if (r.status !== 3) {
      assert.equal(r.status, 0, r.stdout + r.stderr);
      return;
    }
    const kept = JSON.parse(r.stdout.trim().split('\n').at(-1)!) as { ref: string; options: string[] };
    const answered = terminal(root, ['gate', 'answer', kept.ref, kept.options[0]!], env);
    assert.equal(answered.status, 0, answered.stdout + answered.stderr);
  }
  assert.fail('the terminal did not come to an end');
}

/**
 * What a journey that goes on to the export differs in besides: its approvals, given by the dialog's hook in Claude Code and
 * typed in the terminal, and what is made from the time a section was verified or from claim support.
 */
const EXPORTED_FIELDS: LeftOut['fields'] = [
  { name: 'time', topLevel: true, in: 'APPROVALS.log', why: 'when the approval was given' },
  { name: 'ref', topLevel: true, in: 'APPROVALS.log', why: 'the decision\'s own reference, a hash of when it was kept' },
  { name: 'captured_by', topLevel: true, in: 'APPROVALS.log', why: 'who gave the answer: the dialog\'s hook in Claude Code, and the user\'s own command in the terminal' },
  { name: 'compiled_at', topLevel: true, in: 'COMPILE-MANIFEST.json', why: 'when the paper was compiled' },
  { name: 'exported_at', topLevel: true, in: 'EXPORT.json', why: 'when the paper was exported' },
  { name: 'verification_sha256', in: 'COMPILE-MANIFEST.json', why: 'the hash of a verification that holds its own time and the claim support only one tier judges' },
];

/** The same for a whole file: the compile report writes its time into its text. It is compared apart, without that line. */
function exportedAlike(tier1: string, tier2: string, label: string): void {
  const report = (root: string): string => readFileSync(join(root, '.paper', 'COMPILE-REPORT.md'), 'utf8').replace(/^compiled_at: .*$/m, '');
  assert.equal(report(tier1), report(tier2), `${label}: the compile reports differ in more than their time`);
  assertSamePaper(tier1, tier2, {
    ...LEFT_OUT,
    files: { ...LEFT_OUT.files, 'COMPILE-REPORT.md': 'holds the time it was compiled; compared above without it' },
    fields: [...LEFT_OUT.fields, ...EXPORTED_FIELDS],
    sections: [...LEFT_OUT.sections, { name: 'Pass-4', in: 'VERIFICATION.md', why: 'orphan labels again, in the whole paper\'s report' }],
  }, label);
}

/** A trace line's words as a test lists them. */
const said = (l: TraceLine): string =>
  [l['event'], l['type'], l['role'] ?? l['verb'] ?? l['id'] ?? l['code'], ...((l['args'] ?? []) as string[])].join(' ');

/** One advisory block of section 1's verification (`Pass-2`, `Pass-4`), heading included. */
function advisoryBlock(root: string, pass: string): string {
  const record = JSON.parse(readFileSync(join(sectionDir(root, 1, 'arrays'), 'VERIFICATION.json'), 'utf8')) as { advisory_markdown: string };
  return record.advisory_markdown.split(/(?=^## )/m).find((part) => part.startsWith(`## ${pass}`)) ?? '';
}

/** The claim-support rows of a section's verification: citekey, verdict and rationale. */
function claimSupport(root: string): Array<{ key: string; verdict: string; rationale: string }> {
  const block = advisoryBlock(root, 'Pass-2');
  return [...block.matchAll(/^\| (\S+) \| .* \| \*\*([A-Z_]+)\*\* \| (.*) \|$/gm)].map((m) => ({ key: m[1]!, verdict: m[2]!, rationale: m[3]! }));
}

test('drafting section 1: the Tier-1 simulator and the Tier-2 runner give the same trace and the same paper', async () => {
  const start = await newPaper();
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });

  // Tier 2: a terminal. The host variables are removed from the CLI's environment (isolatedCliEnv), which the trace shows below.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  const draftsEnv = { PENSMITH_TEST_DRAFTS: JSON.stringify(ONE_DRAFT) };
  playTerminal(terminal, tier2, draftsEnv);

  // Tier 1: the skill's loop, with the scripted model's answer to the prompt the brief holds.
  let asked = 0;
  const played = playTier1(tier1, {
    session: sessionWithHooks(),
    model: (prompt) => draftAnswer(requestOf(prompt), asked++, ONE_DRAFT),
  });

  // The stream handed out the drafter, verify, compile and the export, asked the user, and ended.
  assert.equal(played.end, 'stop');
  assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ')}` : s.action.type)), [
    'agent section-drafter',
    'run verify 1',
    'run compile ',
    'run done ',
    'gate',
    'stop',
  ]);
  const [agent, run] = played.steps;
  assert.ok(agent && agent.action.type === 'agent' && 'submit' in agent, 'the first step is the drafter');
  assert.equal(agent.guard, 'allow', 'the plugin\'s guard let the worker write its answer before it was submitted');
  assert.deepEqual(JSON.parse(agent.submit.stdout), { accepted: true, gaps: 0 }, agent.submit.stdout + agent.submit.stderr);
  assert.ok(run && 'cli' in run && run.cli.status === 0, 'verify ran');
  assert.equal(asked, 1, 'the model was asked once');

  // What the skill ran, and from which CLI: the stream and `submit` from the bundle the plugin ships, a step that reads registry answers from source.
  assert.deepEqual(played.calls.slice(0, 4), [
    { entry: 'bundle', args: ['next', '--json'] },
    { entry: 'bundle', args: ['submit', agent.action.id] },
    { entry: 'bundle', args: ['next', '--json'] },
    { entry: 'source', args: ['verify', '1'] },
  ]);

  // Each side ran in its own tier: the line says which, and Claude Code's had no key.
  const trace1 = actionLines(tier1);
  const trace2 = actionLines(tier2);
  assert.ok(trace2.length > 0 && trace2.every((l) => l['tier'] === 2), 'a terminal\'s lines are Tier 2: none of Claude Code\'s variables reached it');
  assert.ok(trace1.length > 0 && trace1.every((l) => l['tier'] === 1), 'Claude Code\'s lines are Tier 1');
  assert.ok(trace1.filter((l) => l['event'] === 'issued').every((l) => l['key_in_env'] === false), 'and none was handed out with a key in the environment');

  // The same trace, line for line: what was handed out, asked and accepted.
  assert.deepEqual(trace1.map(said), [
    'issued agent section-drafter', 'accepted agent section-drafter', 'issued run verify 1', 'issued run compile', 'issued run done',
    'issued gate export', 'issued stop exported',
  ]);
  assert.match(String(trace1[1]!['prompt_sha256']), /^[0-9a-f]{64}$/, 'the accepted line names the prompt it answered');
  assertSameTrace(trace1, trace2, 'drafting to export');

  // The same paper.
  assert.equal(readFileSync(join(sectionDir(tier1, 1, 'arrays'), 'DRAFT.md'), 'utf8'), DRAFT);
  assert.equal(statusOf(tier2, 1, 'arrays'), 'verified');
  exportedAlike(tier1, tier2, 'drafting section 1');

  // Where they differ by design: a terminal asks a model and keeps its costs, and Claude Code's pensmith asks none.
  assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 has no cost ledger: it called no model');
  assert.ok(costRows(tier2).length >= 1, 'Tier 2 has a ledger of its model calls');
  const egress = readFileSync(join(tier1, '.paper', 'EGRESS.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
  assert.ok(egress.length > 0, 'verify made requests, so the check below has lines to look at');
  assert.deepEqual(egress.filter((l) => l['purpose'] === 'model' || l['host'] === 'api.anthropic.com'), [], 'Tier 1 sent no request to a model');

  // Claim support is not judged in Tier 1 and is judged in Tier 2, and neither is a section with no row.
  const notJudged = claimSupport(tier1);
  assert.ok(notJudged.length >= 1, 'Tier 1 has a claim-support row');
  for (const row of notJudged) {
    assert.equal(row.verdict, 'UNCLEAR', row.key);
    assert.match(row.rationale, /^not judged/, row.key);
  }
  const judged = claimSupport(tier2);
  assert.deepEqual(judged.map((r) => r.key), notJudged.map((r) => r.key), 'both judge the same citations');
  assert.ok(judged.length >= 1 && judged.every((r) => r.verdict === 'SUPPORTED'), 'Tier 2 holds the verdicts the scripted judge gave');

  // The orphan-label judge is left out of the comparison too, so each side's block is read for what it says.
  assert.match(advisoryBlock(tier1, 'Pass-4'), /not judged: no model is called inside Claude Code/, 'Tier 1 does not judge the orphan labels');
  const orphans = advisoryBlock(tier2, 'Pass-4');
  assert.match(orphans, /^\| Paragraph \| Sentences \| Claims \| Orphans \|$/m, 'Tier 2 has the orphan table');
  assert.doesNotMatch(orphans, /not judged/, 'and nothing in it is left unjudged');
});

test('planning then drafting section 1 is the same in both tiers', async () => {
  // Section 1 is in the outline and not planned: its PLAN.md is the stub the outline wrote.
  const start = await newPaper([{ ...ONE[0]!, assigned: null }]);
  assert.equal(statusOf(start, 1, 'arrays'), 'stub');
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });

  // Tier 2: a terminal plans, drafts and verifies the section, one verb after the other.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  const draftsEnv = { PENSMITH_TEST_DRAFTS: JSON.stringify(ONE_DRAFT) };
  playTerminal(terminal, tier2, draftsEnv);

  // Tier 1: the skill's loop, the scripted model answering each brief with what it gives a terminal's request.
  let drafted = 0;
  const played = playTier1(tier1, {
    session: sessionWithHooks(),
    model: (prompt, action) => (action.role === 'section-planner' ? planAnswer(requestOf(prompt)) : draftAnswer(requestOf(prompt), drafted++, ONE_DRAFT)),
  });

  // The stream handed out the planner, then the drafter, then verify, and went on to the export.
  assert.equal(played.end, 'stop');
  assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ')}` : s.action.type)), [
    'agent section-planner',
    'agent section-drafter',
    'run verify 1',
    'run compile ',
    'run done ',
    'gate',
    'stop',
  ]);
  const [planner, drafter] = played.steps;
  assert.ok(planner && planner.action.type === 'agent' && 'submit' in planner && drafter && drafter.action.type === 'agent' && 'submit' in drafter, 'the first two steps are agents');
  for (const [name, step] of [['planner', planner], ['drafter', drafter]] as const) {
    assert.equal(step.guard, 'allow', `the plugin's guard let the ${name} write its answer before it was submitted`);
  }
  assert.equal(planner.action.section?.folder, '01-arrays');
  assert.equal(planner.action.max_attempts, 2);
  assert.match(planner.submit.stdout, /^\{"accepted":true,/, planner.submit.stdout + planner.submit.stderr);
  assert.deepEqual(JSON.parse(drafter.submit.stdout), { accepted: true, gaps: 0 }, drafter.submit.stdout + drafter.submit.stderr);
  assert.deepEqual(played.calls.slice(0, 6).map((c) => c.args.join(' ').replace(/ [a-z-]+-\d\d-[a-z-]+-[0-9a-f]{8}$/, ' <id>')), [
    'next --json', 'submit <id>', 'next --json', 'submit <id>', 'next --json', 'verify 1',
  ]);

  // The same trace, whole: each action issued and accepted once, the planner's first.
  const trace1 = actionLines(tier1);
  const trace2 = actionLines(tier2);
  assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
  assert.deepEqual(trace1.slice(0, 4).map((l) => [l['event'], l['role'], l['attempt']]), [
    ['issued', 'section-planner', 1], ['accepted', 'section-planner', 1], ['issued', 'section-drafter', 1], ['accepted', 'section-drafter', 1],
  ]);
  assertSameTrace(trace1, trace2, 'planning and drafting');

  // The same paper, and its plan is what the planner's own renderer makes of the scripted answer (verify has since set the status line).
  const expected = parseFrontmatter(renderPlan(sectionEntry(lastCheckedOutline(start), 1, 'arrays'), planFor(['numpy-braced'])));
  for (const root of [tier1, tier2]) {
    const plan = parseFrontmatter(readFileSync(planOf(root, 1, 'arrays'), 'utf8'));
    assert.equal(plan.body, expected.body, 'the body of PLAN.md is the rendered plan');
    assert.deepEqual(plan.frontmatter['assigned_sources'], ['numpy-braced']);
    assert.equal(plan.frontmatter['title'], 'Array Computing');
  }
  assert.equal(readFileSync(join(sectionDir(tier1, 1, 'arrays'), 'DRAFT.md'), 'utf8'), DRAFT);
  exportedAlike(tier1, tier2, 'planning and drafting section 1');
  assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
});

test('proposing and approving the outline, then planning and drafting section 1, is the same in both tiers', async () => {
  // A researched paper with no outline, and no section yet.
  const start = await researchedPaper();
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });

  // Tier 2: a terminal's loop; the user approves the outline and the export as each is asked.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  const draftsEnv = { PENSMITH_TEST_DRAFTS: JSON.stringify(ONE_DRAFT) };
  playTerminal(terminal, tier2, draftsEnv);

  // Tier 1: the skill's loop; the user approves the outline when the question is asked.
  let drafted = 0;
  const played = playTier1(tier1, {
    session: sessionWithHooks(),
    maxSteps: 30,
    model: (prompt, action) => {
      const req = requestOf(prompt);
      return action.role === 'outline-author' ? outlineAnswer(req) : action.role === 'section-planner' ? planAnswer(req) : draftAnswer(req, drafted++, ONE_DRAFT);
    },
  });

  // The stream asked for the outline, asked the user about it, and went on: nothing is planned before the answer.
  assert.equal(played.end, 'stop');
  assert.deepEqual(played.steps.slice(0, 5).map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ')}` : s.action.type)), [
    'agent outline-author',
    'gate',
    'agent section-planner',
    'agent section-drafter',
    'run verify 1',
  ]);
  const [author, gate] = played.steps;
  assert.ok(author && author.action.type === 'agent' && 'submit' in author && author.guard === 'allow', 'the outline author wrote its answer through the guard');
  assert.equal(author.action.section, null, 'the outline is the paper\'s own work, not a section\'s');
  assert.deepEqual(JSON.parse(author.submit.stdout), { accepted: true, sections: 2 }, author.submit.stdout + author.submit.stderr);
  assert.ok(gate && 'answered' in gate && gate.label === 'Approve' && gate.answered.status === 0, 'the question was answered and the answer applied');
  assert.deepEqual(played.calls.slice(0, 10).map((c) => c.args.join(' ').replace(/ [a-z-]+-(paper|\d\d-[a-z-]+)-[0-9a-f]{8}$/, ' <id>').replace(/ outline-[0-9a-f]{12}$/, ' <ref>')), [
    'next --json', 'submit <id>', 'next --json', 'gate answer <ref>', 'next --json', 'submit <id>', 'next --json', 'submit <id>', 'next --json', 'verify 1',
  ]);

  // The same trace, whole. A paper of two sections takes both through the same steps.
  const trace1 = actionLines(tier1);
  const trace2 = actionLines(tier2);
  assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
  assert.deepEqual(trace1.filter((l) => l['type'] === 'agent' && l['section'] !== null).slice(0, 4).map((l) => [l['event'], l['role'], l['attempt']]), [
    ['issued', 'section-planner', 1], ['accepted', 'section-planner', 1], ['issued', 'section-drafter', 1], ['accepted', 'section-drafter', 1],
  ]);
  assert.deepEqual(trace1.slice(0, 3).map(said), ['issued agent outline-author', 'accepted agent outline-author', 'issued gate outline']);
  assertSameTrace(trace1, trace2, 'outline to export');

  // The same paper: the outline the user approved is the one the proposal rendered, in both.
  const outline = readFileSync(join(tier1, '.paper', 'OUTLINE.md'), 'utf8');
  assert.equal(outline, readFileSync(join(tier2, '.paper', 'OUTLINE.md'), 'utf8'));
  assert.match(outline, /\| 1 \| arrays \| Array Computing \|/);
  assert.equal(readFileSync(join(sectionDir(tier1, 1, 'arrays'), 'DRAFT.md'), 'utf8'), DRAFT);
  // The approval is logged in both, by whoever gave it, and with the decision's own reference: these are what differ.
  assert.deepEqual(approvalTuples(tier1), [['outline', ['approve'], 'hook'], ['export', ['export'], 'hook']]);
  assert.deepEqual(approvalTuples(tier2).map(([gate, answer]) => [gate, answer]), [['outline', ['approve']], ['export', ['export']]]);
  exportedAlike(tier1, tier2, 'outline, plan and draft');
  assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
  // One call for the outline, then one for the plan and one for the draft of section 1 (verify's two advisory judges come after).
  assert.deepEqual(costRows(tier2).slice(0, 3).map((row) => row['scopeId']), ['outline', 'plan-1', 'write-1'], 'Tier 2 asked a model once for each of the three');
});

test('proposing the outline with a --yolo the user typed is the same in both tiers', async () => {
  const start = await researchedPaper();
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });

  // Tier 2: a terminal's loop with the --yolo the user typed.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  const draftsEnv = { PENSMITH_TEST_DRAFTS: JSON.stringify(ONE_DRAFT) };
  const all = terminal(tier2, ['--yolo'], draftsEnv);
  assert.equal(all.status, 0, all.stdout + all.stderr);

  // Tier 1: the user types `/pensmith --yolo`, which the plugin's hook records, and the loop asks no question.
  const session = sessionWithHooks();
  const typed = { ...hookPayload('userpromptexpansion-slash-yolo-leading.json', { project: tier1, sessionId: session.session }), command_args: '--yolo' };
  assert.equal(capture(typed, { session }).status, 0);
  let drafted = 0;
  const played = playTier1(tier1, {
    session,
    maxSteps: 30,
    model: (prompt, action) => {
      const req = requestOf(prompt);
      return action.role === 'outline-author' ? outlineAnswer(req) : action.role === 'section-planner' ? planAnswer(req) : draftAnswer(req, drafted++, ONE_DRAFT);
    },
  });
  assert.equal(played.end, 'stop');
  assert.ok(!played.steps.some((s) => s.action.type === 'gate'), 'no question was asked');

  const trace1 = actionLines(tier1);
  assert.deepEqual(trace1.slice(0, 3).map(said).map((l) => l.replace(/ outline-[0-9a-f]{12}$/, ' <ref>')), [
    'issued agent outline-author', 'accepted agent outline-author', 'issued run gate answer <ref>',
  ]);
  assertSameTrace(trace1, actionLines(tier2), 'the whole run with --yolo');
  assert.equal(readFileSync(join(tier1, '.paper', 'OUTLINE.md'), 'utf8'), readFileSync(join(tier2, '.paper', 'OUTLINE.md'), 'utf8'));
  // The same approvals, by the same means: each user typed --yolo.
  assert.deepEqual(approvalTuples(tier1), [['outline', ['approve'], 'yolo'], ['export', ['export'], 'yolo']]);
  assert.deepEqual(approvalTuples(tier2), [['outline', ['approve'], 'yolo'], ['export', ['export'], 'yolo']]);
});

test('starting a paper in an empty folder is the same in both tiers', () => {
  const ASSIGNMENT = 'Discuss attention in neural networks.\n\nRequirements: 2000 words, five sources.';
  // Both folders are named alike, because the paper's title is made from the folder's name.
  const inFolderNamed = (): string => { const folder = join(emptyFolder(), 'tidal-paper'); mkdirSync(folder); return folder; };
  const tier1 = inFolderNamed();
  const tier2 = inFolderNamed();

  // Tier 2: a terminal. The loop asks for the assignment and stops (exit 3); it is given with `new --answers`, which runs
  // the clarifier; the loop asks the six questions and stops again, and they are answered the same way.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  for (const [args, status] of [
    [[], 3],
    [['new', '--answers', JSON.stringify({ assignment: ASSIGNMENT })], 3],
    [[], 3],
    [['new', '--answers', JSON.stringify(INTAKE_ANSWERS)], 0],
  ] as const) {
    const r = terminal(tier2, args);
    assert.equal(r.status, status, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }

  // Tier 1: the skill's loop; the user says the assignment, the worker writes the clarifier's suggestions, and the user then gives their own answers.
  let said = 0;
  const played = playTier1(tier1, {
    model: () => clarifierAnswer(),
    say: () => (said++ === 0 ? { assignment: ASSIGNMENT } : { ...INTAKE_ANSWERS }),
    until: (root) => existsSync(join(root, '.paper', 'STATE.json')),
  });
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type)), ['converse', 'agent intake-clarifier', 'converse']);
  const [first, clarifier, second] = played.steps;
  assert.ok(first && first.action.type === 'converse' && 'written' in first, 'the first step asks the assignment');
  assert.deepEqual(first.action.questions.map((q) => q.id), ['assignment']);
  assert.ok(clarifier && clarifier.action.type === 'agent' && 'submit' in clarifier && clarifier.guard === 'allow', 'the clarifier\'s answer went through the guard');
  assert.ok(second && second.action.type === 'converse' && 'written' in second, 'the second asks the six questions');
  assert.deepEqual(second.action.questions.map((q) => q.id), ['topic', 'discipline', 'length_words', 'citation_style', 'audience', 'counterargument']);
  // The guard approves the main session's write of each answers file.
  for (const step of [first, second]) {
    assert.equal(step.guard, 'allow', 'the plugin\'s guard approves the main session\'s write of an answers file');
    assert.ok(step.written && step.submitted && (JSON.parse(step.submitted.stdout) as { accepted?: boolean }).accepted === true, step.submitted?.stdout);
  }
  assert.deepEqual(played.calls.map((c) => c.args.join(' ').replace(/ [a-z-]+-paper-[0-9a-f]{8}$/, ' <id>')), [
    'next --json', 'submit <id>', 'next --json', 'submit <id>', 'next --json', 'submit <id>',
  ]);

  // The same trace, whole (the first question leaves no line of being issued, as there is no .paper/ to keep it in until
  // it is accepted).
  const trace1 = actionLines(tier1);
  const trace2 = actionLines(tier2);
  assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
  assert.deepEqual(trace1.map((l) => `${String(l['event'])} ${String(l['type'])}`), [
    'accepted converse', 'issued agent', 'accepted agent', 'issued converse', 'accepted converse',
  ]);
  assertSameTrace(trace1, trace2, 'starting a paper');

  // The same paper. What the user said is in none of the logs of Claude Code's side.
  assert.equal(readFileSync(join(tier1, '.paper', 'PROJECT.md'), 'utf8'), readFileSync(join(tier2, '.paper', 'PROJECT.md'), 'utf8'));
  assert.ok(readFileSync(join(tier1, '.paper', 'PROJECT.md'), 'utf8').includes(ASSIGNMENT), 'the assignment is kept word for word');
  assertSamePaper(tier1, tier2, {
    ...LEFT_OUT,
    // A paper being started has no request to a registry, and no section to verify.
    sections: [],
    fields: [
      ...LEFT_OUT.fields.filter((f) => f.in !== 'EGRESS.log' && f.in !== 'sections/'),
      { name: 'paperId', topLevel: true, in: 'STATE.json', why: 'the paper\'s own random id, made when it is started' },
      { name: 'createdAt', topLevel: true, in: 'STATE.json', why: 'when the paper was started' },
    ],
  }, 'starting a paper');
  for (const file of ['ACTIONS.log', 'SESSION.log']) assert.ok(!readFileSync(join(tier1, '.paper', file), 'utf8').includes(INTAKE_ANSWERS.topic), `${file} holds no answer of the user's`);
  assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
  assert.deepEqual(costRows(tier2).map((row) => row['scopeId']), ['intake'], 'Tier 2 asked a model once, for the clarifier');
});

/** A started paper with an intake whose topic has a recorded answer, and the goal in its config; research is the next step. */
const unresearched = (goal: 'draft' | 'learning'): string =>
  started({ 'INTAKE.md': RESEARCH_INTAKE, 'config.toml': `[project]\ngoal = "${goal}"\n` });

/** What research may differ in between the tiers, beyond what every journey does. */
const RESEARCH_LEFT_OUT: LeftOut = {
  ...LEFT_OUT,
  files: { ...LEFT_OUT.files, 'EGRESS.log': 'the five registries are asked together, so their lines come in no fixed order; the same requests are compared below, as a set' },
  // The fields of a drafted section (when it was verified) and the advisory passes are not in a researched paper.
  sections: [],
  fields: [
    ...LEFT_OUT.fields.filter((f) => f.in !== 'EGRESS.log' && f.in !== 'sections/'),
    { name: 'time', topLevel: true, in: 'APPROVALS.log', why: 'when the approval was given' },
    { name: 'ref', topLevel: true, in: 'APPROVALS.log', why: 'the decision\'s own reference, a hash of when it was kept' },
    { name: 'captured_by', topLevel: true, in: 'APPROVALS.log', why: 'who gave the answer: Claude relays the user\'s in Claude Code, and the user typed --yolo in the terminal' },
    { name: 'researched_at', topLevel: true, in: 'LIBRARY.json', why: 'when research ran' },
    { name: 'added_at', in: 'LIBRARY.json', why: 'when each work was added to the library' },
    { name: 'at', in: 'LIBRARY.json', why: 'when each record of a work was made' },
    { name: 'candidates', in: 'actions/', why: 'the hash of the candidates file, which holds when each registry was asked' },
  ],
};

for (const goal of ['draft', 'learning'] as const) {
  test(`researching a paper whose goal is ${goal} is the same in both tiers`, () => {
    const start = unresearched(goal);
    const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
    const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
    cpSync(start, tier1, { recursive: true });
    cpSync(start, tier2, { recursive: true });

    // Tier 2: a terminal's loop with --yolo: the first scope, and what the evaluator kept. A paper whose goal is draft
    // goes on to the outline, which this model does not write, so that run fails there.
    const terminal = scriptedCli(RESEARCH_GENERATOR, { PENSMITH_DRY_RUN: undefined });
    const r = terminal(tier2, ['--yolo']);
    if (goal === 'learning') {
      assert.equal(r.status, 0, r.stdout + r.stderr);
      assert.equal(r.stdout.split('Learning mode').length - 1, 1, `the end state of a learning paper is said once\n${r.stdout}`);
    }

    // Tier 1: the skill's loop, for a user who typed `/pensmith --yolo`.
    const session = sessionWithHooks();
    const typed = { ...hookPayload('userpromptexpansion-slash-yolo-leading.json', { project: tier1, sessionId: session.session }), command_args: '--yolo' };
    assert.equal(capture(typed, { session }).status, 0);
    const played = playTier1(tier1, {
      session,
      model: (prompt, action) => (action.role === 'topic-disambiguator' ? scopesAnswer() : evaluationAnswer(requestOf(prompt))),
      until: (root) => goal === 'draft' && existsSync(join(root, '.paper', 'LIBRARY.json')),
    });
    assert.equal(played.end, goal === 'draft' ? 'until' : 'stop');
    assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb}` : s.action.type)), [
      'agent topic-disambiguator',
      'run gate',
      'run research',
      'agent source-evaluator',
      'run gate',
      ...(goal === 'draft' ? [] : ['stop']),
    ]);
    for (const step of played.steps) if ('guard' in step) assert.equal(step.guard, 'allow', 'the plugin\'s guard let the worker write its answer before it was submitted');

    // The same trace: the whole of Claude Code's, and the terminal's up to where research ends.
    const trace1 = actionLines(tier1);
    const all = actionLines(tier2);
    const trace2 = all.slice(0, trace1.length);
    if (goal === 'learning') assert.equal(all.length, trace1.length, 'the terminal stopped where Claude Code did');
    else assert.equal(said(all[trace1.length]!), 'issued agent outline-author', 'the terminal went on to the outline');
    assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
    assertSameTrace(trace1, trace2, 'research');

    // The same paper: the library the two kept, the tutorial of a paper whose goal is learning, and the approvals, by whoever gave them.
    assert.deepEqual(approvalTuples(tier1), [['research-scope', ['scope 1'], 'yolo'], ['research-candidates', ['wu2017', 'roe2019'], 'yolo']]);
    assert.deepEqual(approvalTuples(tier2), [['research-scope', ['scope 1'], 'yolo'], ['research-candidates', ['wu2017', 'roe2019'], 'yolo']]);
    assert.equal(existsSync(join(tier1, '.paper', 'TUTORIAL.md')), goal === 'learning');
    // The one step the terminal took past research: the outline author's record and its brief.
    if (goal === 'draft') {
      rmSync(join(tier2, '.paper', 'work'), { recursive: true, force: true });
      rmSync(join(tier1, '.paper', 'work'), { recursive: true, force: true });
      for (const f of readdirSync(join(tier2, '.paper', 'actions', 'paper'))) if (f.startsWith('outline-author-')) rmSync(join(tier2, '.paper', 'actions', 'paper', f));
    }
    assertSamePaper(tier1, tier2, RESEARCH_LEFT_OUT, `researching a paper whose goal is ${goal}`);
    const requests = (root: string): string[] => untimed(egressLines(egressLogOf(root))).map((l) => JSON.stringify(l)).sort();
    assert.ok(requests(tier1).length >= 5, 'every registry was asked');
    assert.deepEqual(requests(tier1), requests(tier2), 'the same requests were made');
    assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
    assert.deepEqual(costRows(tier2).map((row) => row['scopeId']).slice(0, 2), ['research', 'research-evaluator'], 'Tier 2 asked a model once for the scopes and once for the screening');
  });
}

test('a wave of three sections drafted side by side gives each section the same trace and the same paper in both tiers', async () => {
  const start = await newPaper(THREE, ['numpy-braced', 'encode-doi', 'salmonella']);
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });
  // A terminal takes the wave's sections one after the other; Claude Code drafts them side by side.
  const draftsEnv = { PENSMITH_TEST_DRAFTS: JSON.stringify(ONE_DRAFT) };
  playTerminal(scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined }), tier2, draftsEnv);
  const played = playTier1(tier1, { session: sessionWithHooks(), maxSteps: 30, model: (prompt) => draftAnswer(requestOf(prompt), 0, ONE_DRAFT) });
  assert.equal(played.end, 'stop');
  assert.deepEqual(played.steps.slice(0, 3).map((s) => s.action.type), ['agent', 'run', 'run'], 'one hand-out of three drafts, then the other two hand-ins');

  // The order the lines come in between sections is not fixed, so the two traces are compared as sets with repeats. The
  // one kind of line only Claude Code writes is the hand-in of the further answers of a hand-out of several.
  const handIn = (l: TraceLine): boolean => l['type'] === 'run' && l['verb'] === 'submit';
  assert.equal(actionLines(tier1).filter(handIn).length, 2);
  const asSet = (lines: TraceLine[]): string[] => traceOf(lines).map((l) => JSON.stringify(l)).sort();
  assert.deepEqual(asSet(actionLines(tier1).filter((l) => !handIn(l))), asSet(actionLines(tier2)));
  // Each section's lines are the same and in the same order: issued, then accepted, for the same prompt.
  const lines = (root: string, n: number): TraceLine[] => actionLines(root).filter((l) => l['type'] === 'agent' && l['section'] === `0${n}-${THREE[n - 1]!.slug}`);
  for (const [i, s] of THREE.entries()) {
    assert.deepEqual(lines(tier1, i + 1).map((l) => l['event']), ['issued', 'accepted'], s.slug);
    assertSameTrace(lines(tier1, i + 1), lines(tier2, i + 1), `the drafter of ${s.slug}`);
    assert.equal(readFileSync(join(sectionDir(tier1, i + 1, s.slug), 'DRAFT.md'), 'utf8'), readFileSync(join(sectionDir(tier2, i + 1, s.slug), 'DRAFT.md'), 'utf8'));
  }
});

test('repairing a flagged citation is the same in both tiers: the same work, the same proposal kept, the same draft', () => {
  const start = flaggedPaper();
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });
  const draftFile = (root: string): string => join(root, '.paper', 'sections', '01-intro', 'DRAFT.md');

  // Tier 2: a terminal with no one to ask: the loop keeps the proposal, and the user answers it.
  const terminal = scriptedCli(REVISE_GENERATOR, { PENSMITH_DRY_RUN: undefined, PENSMITH_TEST_REVISE: 'swap:b2021' });
  const proposed = terminal(tier2, []);
  assert.equal(proposed.status, 3, proposed.stdout + proposed.stderr);
  const kept = readGate(tier2, 'revise', 1);
  assert.ok(kept, 'the proposal waits');
  const applied = terminal(tier2, ['gate', 'answer', kept.ref, 'approve']);
  assert.equal(applied.status, 0, applied.stdout + applied.stderr);

  // Tier 1: the skill's loop, with the same answer to the prompt the brief holds, and the user's "Apply".
  const prompts: string[] = [];
  const played = playTier1(tier1, {
    model: (prompt) => { prompts.push(prompt.user); return swapAnswer('b2021'); },
    answer: () => 'Apply',
    until: (root) => readFileSync(draftFile(root), 'utf8').includes('[@b2021]'),
  });
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map((s) => s.action.type), ['agent', 'gate']);
  assert.equal(prompts.length, 1, 'the model was asked once');

  const trace1 = actionLines(tier1);
  assert.deepEqual(trace1.map((l) => `${String(l['event'])} ${String(l['type'])}`), ['issued agent', 'accepted agent', 'issued gate'], 'the repair was issued once, accepted once and asked about');
  assertSameTrace(trace1, actionLines(tier2), 'the repair');
  assert.equal(readFileSync(draftFile(tier1), 'utf8'), 'Section 1 rests on prior work [@b2021].\n');
  assert.deepEqual(approvalTuples(tier1).map(([gate, options]) => [gate, options]), approvalTuples(tier2).map(([gate, options]) => [gate, options]));
  assertSamePaper(tier1, tier2, {
    ...LEFT_OUT,
    files: { ...LEFT_OUT.files, 'APPROVALS.log': 'how the answer was captured differs, and is compared as tuples above' },
    fields: LEFT_OUT.fields.filter((f) => f.in === 'actions/'),
    sections: [],
  }, 'repairing a citation');
  assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
});
