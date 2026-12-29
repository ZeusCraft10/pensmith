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
//   Tier 2  the real CLI as a terminal runs it: `write 1`, then `verify 1`.
//   Tier 1  tests/lib/tier1-sim.ts plays the skill against the real CLI with
//           CLAUDECODE=1 and no key. The worker's write goes through the
//           plugin's own guard, and no model is called.
//
// The two differ where they must, and each difference is named below with its
// reason, in the test and nowhere else: the files that are not compared, the
// fields and sections dropped from those that are, and the lines of a trace
// only one tier writes yet.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scriptedCli } from './lib/cli-env.js';
import { assertSamePaper, assertSameTrace, type LeftOut, type TraceLine } from './lib/assert-tier-equivalent.js';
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
 * The lines of its trace that only Tier 1 writes today: a `run` step handed out
 * by `next --json`. A terminal's verbs run their steps without the stream, so
 * `verify` leaves no line there. Bare `pensmith` follows the stream from the
 * task that makes it one runner, and these lines are then in both traces.
 */
const TIER_1_ONLY = [{ event: 'issued', type: 'run', verb: 'verify', args: ['1'], section: '01-arrays' }];

const isAgent = (line: TraceLine): boolean => line['type'] === 'agent';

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
  const write = terminal(tier2, ['write', '1'], draftsEnv);
  assert.equal(write.status, 0, write.stdout + write.stderr);
  const verify = terminal(tier2, ['verify', '1'], draftsEnv);
  assert.equal(verify.status, 0, verify.stdout + verify.stderr);

  // Tier 1: the skill's loop, with the scripted model's answer to the prompt the brief holds.
  let asked = 0;
  const played = playTier1(tier1, {
    model: (prompt) => draftAnswer(requestOf(prompt), asked++, ONE_DRAFT),
    until: (root) => statusOf(root, 1, 'arrays') === 'verified',
  });

  // The stream handed out the drafter, then verify, and nothing else.
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ')}` : s.action.type)), [
    'agent section-drafter',
    'run verify 1',
  ]);
  const [agent, run] = played.steps;
  assert.ok(agent && agent.action.type === 'agent' && 'submit' in agent, 'the first step is the drafter');
  assert.equal(agent.guard, 'allow', 'the plugin\'s guard let the worker write its answer before it was submitted');
  assert.deepEqual(JSON.parse(agent.submit.stdout), { accepted: true, gaps: 0 }, agent.submit.stdout + agent.submit.stderr);
  assert.ok(run && 'cli' in run && run.cli.status === 0, 'verify ran');
  assert.equal(asked, 1, 'the model was asked once');

  // What the skill ran, and from which CLI: the stream and `submit` from the bundle the plugin ships, a step that reads registry answers from source.
  assert.deepEqual(played.calls, [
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

  // The same trace: what was handed out and accepted, for the work the two share.
  const both = trace1.filter(isAgent);
  assert.equal(both.length, 2, 'the drafter was issued once and accepted once');
  assert.match(String(both[1]!['prompt_sha256']), /^[0-9a-f]{64}$/, 'the accepted line names the prompt it answered');
  assertSameTrace(both, trace2.filter(isAgent), 'the drafter');
  // What each side wrote beyond that is named, once.
  assert.deepEqual(trace2.filter((l) => !isAgent(l)), [], 'a terminal\'s verbs write no line for a step they run themselves');
  assert.deepEqual(trace1.filter((l) => !isAgent(l)).map(({ event, type, verb, args, section }) => ({ event, type, verb, args, section })), TIER_1_ONLY);

  // The same paper.
  assert.equal(readFileSync(join(sectionDir(tier1, 1, 'arrays'), 'DRAFT.md'), 'utf8'), DRAFT);
  assert.equal(statusOf(tier2, 1, 'arrays'), 'verified');
  assertSamePaper(tier1, tier2, LEFT_OUT, 'drafting section 1');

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
  for (const verb of ['plan', 'write', 'verify']) {
    const r = terminal(tier2, [verb, '1'], draftsEnv);
    assert.equal(r.status, 0, `${verb} 1\n${r.stdout}${r.stderr}`);
  }

  // Tier 1: the skill's loop, the scripted model answering each brief with what it gives a terminal's request.
  let drafted = 0;
  const played = playTier1(tier1, {
    model: (prompt, action) => (action.role === 'section-planner' ? planAnswer(requestOf(prompt)) : draftAnswer(requestOf(prompt), drafted++, ONE_DRAFT)),
    until: (root) => statusOf(root, 1, 'arrays') === 'verified',
  });

  // The stream handed out the planner, then the drafter, then verify, and nothing else.
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ')}` : s.action.type)), [
    'agent section-planner',
    'agent section-drafter',
    'run verify 1',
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
  assert.deepEqual(played.calls.map((c) => c.args.join(' ').replace(/ [a-z-]+-\d\d-[a-z-]+-[0-9a-f]{8}$/, ' <id>')), [
    'next --json', 'submit <id>', 'next --json', 'submit <id>', 'next --json', 'verify 1',
  ]);

  // The same trace: each action issued and accepted once, the planner's first.
  const trace1 = actionLines(tier1);
  const trace2 = actionLines(tier2);
  assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
  const both = trace1.filter(isAgent);
  assert.deepEqual(both.map((l) => [l['event'], l['role'], l['attempt']]), [
    ['issued', 'section-planner', 1], ['accepted', 'section-planner', 1], ['issued', 'section-drafter', 1], ['accepted', 'section-drafter', 1],
  ]);
  assertSameTrace(both, trace2.filter(isAgent), 'planning and drafting');
  assert.deepEqual(trace1.filter((l) => !isAgent(l)).map(({ event, type, verb, args, section }) => ({ event, type, verb, args, section })), TIER_1_ONLY);

  // The same paper, and its plan is what the planner's own renderer makes of the scripted answer (verify has since set the status line).
  const expected = parseFrontmatter(renderPlan(sectionEntry(lastCheckedOutline(start), 1, 'arrays'), planFor(['numpy-braced'])));
  for (const root of [tier1, tier2]) {
    const plan = parseFrontmatter(readFileSync(planOf(root, 1, 'arrays'), 'utf8'));
    assert.equal(plan.body, expected.body, 'the body of PLAN.md is the rendered plan');
    assert.deepEqual(plan.frontmatter['assigned_sources'], ['numpy-braced']);
    assert.equal(plan.frontmatter['title'], 'Array Computing');
  }
  assert.equal(readFileSync(join(sectionDir(tier1, 1, 'arrays'), 'DRAFT.md'), 'utf8'), DRAFT);
  assertSamePaper(tier1, tier2, LEFT_OUT, 'planning and drafting section 1');
  assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
});

test('proposing and approving the outline, then planning and drafting section 1, is the same in both tiers', async () => {
  // A researched paper with no outline, and no section yet.
  const start = await researchedPaper();
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });

  // Tier 2: a terminal asks for the outline and approves it with --yolo, then plans, drafts and verifies section 1.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  const draftsEnv = { PENSMITH_TEST_DRAFTS: JSON.stringify(ONE_DRAFT) };
  for (const args of [['outline', '--yolo'], ['plan', '1'], ['write', '1'], ['verify', '1']]) {
    const r = terminal(tier2, args, draftsEnv);
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }

  // Tier 1: the skill's loop; the user approves the outline when the question is asked.
  let drafted = 0;
  const played = playTier1(tier1, {
    model: (prompt, action) => {
      const req = requestOf(prompt);
      return action.role === 'outline-author' ? outlineAnswer(req) : action.role === 'section-planner' ? planAnswer(req) : draftAnswer(req, drafted++, ONE_DRAFT);
    },
    until: (root) => existsSync(planOf(root, 1, 'arrays')) && statusOf(root, 1, 'arrays') === 'verified',
  });

  // The stream asked for the outline, asked the user about it, and went on: nothing is planned before the answer.
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ')}` : s.action.type)), [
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
  assert.deepEqual(played.calls.map((c) => c.args.join(' ').replace(/ [a-z-]+-(paper|\d\d-[a-z-]+)-[0-9a-f]{8}$/, ' <id>').replace(/ outline-[0-9a-f]{12} /, ' <ref> ')), [
    'next --json', 'submit <id>', 'next --json', 'gate answer <ref> Approve', 'next --json', 'submit <id>', 'next --json', 'submit <id>', 'next --json', 'verify 1',
  ]);

  // The same trace: each action issued and accepted once; what only Claude Code writes is named, once.
  const trace1 = actionLines(tier1);
  const trace2 = actionLines(tier2);
  assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
  const both = trace1.filter(isAgent);
  assert.deepEqual(both.map((l) => [l['event'], l['role'], l['attempt']]), [
    ['issued', 'outline-author', 1], ['accepted', 'outline-author', 1],
    ['issued', 'section-planner', 1], ['accepted', 'section-planner', 1],
    ['issued', 'section-drafter', 1], ['accepted', 'section-drafter', 1],
  ]);
  assertSameTrace(both, trace2.filter(isAgent), 'outline, plan and draft');
  assert.deepEqual(trace1.filter((l) => !isAgent(l)).map(({ event, type, verb, args, id, section }) => ({ event, type, verb, args, id, section })), [
    { event: 'issued', type: 'gate', verb: undefined, args: undefined, id: 'outline', section: null },
    { event: 'issued', type: 'run', verb: 'verify', args: ['1'], id: undefined, section: '01-arrays' },
  ]);

  // The same paper: the outline the user approved is the one the proposal rendered, in both.
  const outline = readFileSync(join(tier1, '.paper', 'OUTLINE.md'), 'utf8');
  assert.equal(outline, readFileSync(join(tier2, '.paper', 'OUTLINE.md'), 'utf8'));
  assert.match(outline, /\| 1 \| arrays \| Array Computing \|/);
  assert.equal(readFileSync(join(sectionDir(tier1, 1, 'arrays'), 'DRAFT.md'), 'utf8'), DRAFT);
  // The approval is logged in both, by whoever gave it, and with the decision's own reference: these are what differ.
  assert.deepEqual(approvalTuples(tier1), [['outline', ['approve'], 'model_attested']]);
  assert.deepEqual(approvalTuples(tier2), [['outline', ['approve'], 'yolo']]);
  assertSamePaper(tier1, tier2, {
    ...LEFT_OUT,
    fields: [
      ...LEFT_OUT.fields,
      { name: 'time', topLevel: true, in: 'APPROVALS.log', why: 'when the approval was given' },
      { name: 'ref', topLevel: true, in: 'APPROVALS.log', why: 'the decision\'s own reference, a hash of when it was kept' },
      { name: 'captured_by', topLevel: true, in: 'APPROVALS.log', why: 'who gave the answer: Claude relays the user\'s in Claude Code, and the user typed --yolo in the terminal' },
    ],
  }, 'outline, plan and draft');
  assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
  // One call for the outline, then one for the plan and one for the draft (verify's two advisory judges come after).
  assert.deepEqual(costRows(tier2).slice(0, 3).map((row) => row['scopeId']), ['outline', 'plan-1', 'write-1'], 'Tier 2 asked a model once for each of the three');
});

test('proposing the outline with a --yolo the user typed is the same in both tiers', async () => {
  const start = await researchedPaper();
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });

  // Tier 2: a terminal asks for the outline, approves it with --yolo and plans section 1.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  for (const args of [['outline', '--yolo'], ['plan', '1']]) {
    const r = terminal(tier2, args);
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.stdout}${r.stderr}`);
  }

  // Tier 1: the user types `/pensmith --yolo`, which the plugin's hook records, and the loop asks no question.
  const session = sessionWithHooks();
  const typed = { ...hookPayload('userpromptexpansion-slash-yolo-leading.json', { project: tier1, sessionId: session.session }), command_args: '--yolo' };
  assert.equal(capture(typed, { session }).status, 0);
  const played = playTier1(tier1, {
    session,
    model: (prompt, action) => (action.role === 'outline-author' ? outlineAnswer(requestOf(prompt)) : planAnswer(requestOf(prompt))),
    until: (root) => existsSync(planOf(root, 1, 'arrays')) && statusOf(root, 1, 'arrays') === 'planned',
  });
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ').replace(/ outline-[0-9a-f]{12}$/, ' <ref>')}` : s.action.type)), [
    'agent outline-author',
    'run gate answer <ref>',
    'agent section-planner',
  ]);

  const trace1 = actionLines(tier1);
  assertSameTrace(trace1.filter(isAgent), actionLines(tier2).filter(isAgent), 'outline and plan with --yolo');
  assert.equal(readFileSync(join(tier1, '.paper', 'OUTLINE.md'), 'utf8'), readFileSync(join(tier2, '.paper', 'OUTLINE.md'), 'utf8'));
  // The same approval, by the same means: each user typed --yolo.
  assert.deepEqual(approvalTuples(tier1), [['outline', ['approve'], 'yolo']]);
  assert.deepEqual(approvalTuples(tier2), [['outline', ['approve'], 'yolo']]);
});

test('starting a paper in an empty folder is the same in both tiers', () => {
  const ASSIGNMENT = 'Discuss attention in neural networks.\n\nRequirements: 2000 words, five sources.';
  // Both folders are named alike, because the paper's title is made from the folder's name.
  const inFolderNamed = (): string => { const folder = join(emptyFolder(), 'tidal-paper'); mkdirSync(folder); return folder; };
  const tier1 = inFolderNamed();
  const tier2 = inFolderNamed();

  // Tier 2: a terminal. The first `new` is given the assignment alone, so the clarifier runs and the questions are kept (exit 3); the second answers them all.
  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  const asking = terminal(tier2, ['new', '--answers', JSON.stringify({ assignment: ASSIGNMENT })]);
  assert.equal(asking.status, 3, asking.stdout + asking.stderr);
  const finished = terminal(tier2, ['new', '--answers', JSON.stringify(INTAKE_ANSWERS)]);
  assert.equal(finished.status, 0, finished.stdout + finished.stderr);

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

  // The same trace: the clarifier issued and accepted once, in both. What only Claude Code writes is named, once: each `converse` is
  // accepted in its own line (the first leaves no line of being issued, as there is no .paper/ to keep it in until it is accepted).
  const trace1 = actionLines(tier1);
  const trace2 = actionLines(tier2);
  assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
  const both = trace1.filter(isAgent);
  assert.deepEqual(both.map((l) => [l['event'], l['role'], l['attempt']]), [['issued', 'intake-clarifier', 1], ['accepted', 'intake-clarifier', 1]]);
  assertSameTrace(both, trace2.filter(isAgent), 'the intake clarifier');
  assert.deepEqual(trace2.filter((l) => !isAgent(l)), [], 'a terminal\'s verb writes no line for the questions it asks itself');
  assert.deepEqual(trace1.filter((l) => !isAgent(l)).map(({ event, type }) => ({ event, type })), [
    { event: 'accepted', type: 'converse' },
    { event: 'issued', type: 'converse' },
    { event: 'accepted', type: 'converse' },
  ]);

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

    // Tier 2: a terminal researches with --yolo: the first scope, and what the evaluator kept.
    const terminal = scriptedCli(RESEARCH_GENERATOR, { PENSMITH_DRY_RUN: undefined });
    const r = terminal(tier2, ['research', '--yolo']);
    assert.equal(r.status, 0, r.stdout + r.stderr);

    // Tier 1: the skill's loop; the user chooses the first scope and keeps what the evaluator recommends.
    const played = playTier1(tier1, {
      model: (prompt, action) => (action.role === 'topic-disambiguator' ? scopesAnswer() : evaluationAnswer(requestOf(prompt))),
      until: (root) => existsSync(join(root, '.paper', 'LIBRARY.json')),
    });
    assert.equal(played.end, 'until');
    assert.deepEqual(played.steps.map((s) => (s.action.type === 'agent' ? `agent ${s.action.role}` : s.action.type === 'run' ? `run ${s.action.verb} ${s.action.args.join(' ')}` : s.action.type === 'gate' ? `gate ${s.action.id}` : s.action.type)), [
      'agent topic-disambiguator',
      'gate research-scope',
      'run research ',
      'agent source-evaluator',
      'gate research-candidates',
    ]);
    for (const step of played.steps) if ('guard' in step) assert.equal(step.guard, 'allow', 'the plugin\'s guard let the worker write its answer before it was submitted');
    assert.deepEqual(played.calls.map((c) => c.args.join(' ').replace(/ [a-z-]+-paper-[0-9a-f]{8}$/, ' <id>').replace(/ research-(scope|candidates)-[0-9a-f]{12} /, ' <ref> ')), [
      'next --json', 'submit <id>', 'next --json', 'gate answer <ref> Scope 1', 'next --json', 'research', 'next --json', 'submit <id>', 'next --json', 'gate answer <ref> Keep recommended',
    ]);
    assert.deepEqual(played.calls.map((c) => c.entry), ['bundle', 'bundle', 'bundle', 'bundle', 'bundle', 'source', 'bundle', 'bundle', 'bundle', 'bundle'], 'only the search, which reads recorded registry answers, runs from source');

    // The same trace: each action issued and accepted once; what only Claude Code writes is named, once.
    const trace1 = actionLines(tier1);
    const trace2 = actionLines(tier2);
    assert.ok(trace2.every((l) => l['tier'] === 2) && trace1.every((l) => l['tier'] === 1), 'each side ran in its own tier');
    const both = trace1.filter(isAgent);
    assert.deepEqual(both.map((l) => [l['event'], l['role'], l['attempt']]), [
      ['issued', 'topic-disambiguator', 1], ['accepted', 'topic-disambiguator', 1],
      ['issued', 'source-evaluator', 1], ['accepted', 'source-evaluator', 1],
    ]);
    assertSameTrace(both, trace2.filter(isAgent), 'research');
    assert.deepEqual(trace1.filter((l) => !isAgent(l)).map(({ event, type, verb, args, id }) => ({ event, type, verb, args, id })), [
      { event: 'issued', type: 'gate', verb: undefined, args: undefined, id: 'research-scope' },
      { event: 'issued', type: 'run', verb: 'research', args: [], id: undefined },
      { event: 'issued', type: 'gate', verb: undefined, args: undefined, id: 'research-candidates' },
    ]);

    // The same paper: the library the two kept, the tutorial of a paper whose goal is learning, and the approvals, by whoever gave them.
    assert.deepEqual(approvalTuples(tier1), [['research-scope', ['scope 1'], 'model_attested'], ['research-candidates', ['wu2017', 'roe2019'], 'model_attested']]);
    assert.deepEqual(approvalTuples(tier2), [['research-scope', ['scope 1'], 'yolo'], ['research-candidates', ['wu2017', 'roe2019'], 'yolo']]);
    assert.equal(existsSync(join(tier1, '.paper', 'TUTORIAL.md')), goal === 'learning');
    assertSamePaper(tier1, tier2, RESEARCH_LEFT_OUT, `researching a paper whose goal is ${goal}`);
    const requests = (root: string): string[] => untimed(egressLines(egressLogOf(root))).map((l) => JSON.stringify(l)).sort();
    assert.ok(requests(tier1).length >= 5, 'every registry was asked');
    assert.deepEqual(requests(tier1), requests(tier2), 'the same requests were made');
    assert.ok(!existsSync(join(tier1, '.paper', 'COSTS.jsonl')), 'Tier 1 called no model');
    assert.deepEqual(costRows(tier2).map((row) => row['scopeId']), ['research', 'research-evaluator'], 'Tier 2 asked a model once for the scopes and once for the screening');
  });
}

test('a wave of three sections drafted side by side gives each section the same trace and the same paper in both tiers', async () => {
  const start = await newPaper(THREE, ['numpy-braced', 'encode-doi', 'salmonella']);
  const tier1 = mkdtempSync(join(tmpdir(), 'pensmith-tier1-'));
  const tier2 = mkdtempSync(join(tmpdir(), 'pensmith-tier2-'));
  cpSync(start, tier1, { recursive: true });
  cpSync(start, tier2, { recursive: true });
  const written = (root: string): boolean => THREE.every((s, i) => statusOf(root, i + 1, s.slug) === 'written');

  const terminal = scriptedCli(GENERATOR, { PENSMITH_DRY_RUN: undefined });
  const write = terminal(tier2, ['write'], { PENSMITH_TEST_DRAFTS: JSON.stringify(ONE_DRAFT) });
  assert.equal(write.status, 0, write.stdout + write.stderr);
  const played = playTier1(tier1, { model: (prompt) => draftAnswer(requestOf(prompt), 0, ONE_DRAFT), until: written });
  assert.equal(played.end, 'until');
  assert.deepEqual(played.steps.map((s) => s.action.type), ['agent', 'run', 'run'], 'one hand-out of three drafts, then the other two hand-ins');

  // The order the tiers' lines come in between sections is not fixed: a wave's answers arrive as they arrive. For each
  // section the lines are the same, in the same order: issued, then accepted, for the same prompt.
  const lines = (root: string, n: number): TraceLine[] => actionLines(root).filter((l) => isAgent(l) && l['section'] === `0${n}-${THREE[n - 1]!.slug}`);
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

  // Tier 2: a terminal with no one to ask keeps the proposal, and the user answers it.
  const terminal = scriptedCli(REVISE_GENERATOR, { PENSMITH_DRY_RUN: undefined, PENSMITH_TEST_REVISE: 'swap:b2021' });
  const proposed = terminal(tier2, ['plan', '1', '--revise']);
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

  const agents = actionLines(tier1).filter(isAgent);
  assert.equal(agents.length, 2, 'the repair was issued once and accepted once');
  assertSameTrace(agents, actionLines(tier2).filter(isAgent), 'the repair');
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
