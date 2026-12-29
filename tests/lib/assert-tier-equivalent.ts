// tests/lib/assert-tier-equivalent.ts
//
// TIER-07 helper — Tier 1 (MCP) ↔ Tier 2 (CLI) output equivalence with
// ±20% prose-length tolerance per the REQUIREMENTS.md TIER-07 clause.
//
// The helper is intentionally narrow: extract facts elsewhere, pass them in.
// This file owns ONLY the comparison + tolerance math + error-message shape.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { filesUnder } from './files.js';

export interface TierEquivalenceInput {
  mcpText: string;
  cliText: string;
  mcpFacts: Record<string, boolean | string | number>;
  cliFacts: Record<string, boolean | string | number>;
}

export interface TierEquivalenceOptions {
  tolerance?: number;       // 0.0–1.0; default 0.20 (TIER-07)
  label?: string;           // free-form context for the error message
}

export function assertEquivalent(
  input: TierEquivalenceInput,
  opts: TierEquivalenceOptions = {},
): void {
  const tolerance = opts.tolerance ?? 0.20;
  const label = opts.label ?? 'tier-equivalence';

  // Set-equality on keys.
  const mcpKeys = Object.keys(input.mcpFacts).sort();
  const cliKeys = Object.keys(input.cliFacts).sort();
  assert.deepEqual(
    mcpKeys,
    cliKeys,
    `[${label}] probe-id key set mismatch — mcp:${JSON.stringify(mcpKeys)} cli:${JSON.stringify(cliKeys)}`,
  );

  // Per-key value equality.
  const divergent: string[] = [];
  for (const k of mcpKeys) {
    if (input.mcpFacts[k] !== input.cliFacts[k]) {
      divergent.push(`${k}: mcp=${JSON.stringify(input.mcpFacts[k])} cli=${JSON.stringify(input.cliFacts[k])}`);
    }
  }
  assert.equal(divergent.length, 0, `[${label}] fact divergence:\n  ${divergent.join('\n  ')}`);

  // Body-length tolerance (TIER-07).
  // why intrinsically variable: JSON framing in MCP vs TTY prose in CLI adds
  // different amounts of overhead for the same logical content.
  const mLen = input.mcpText.length;
  const cLen = input.cliText.length;
  const denom = Math.max(mLen, cLen, 1); // guard zero-length inputs
  const ratio = Math.abs(mLen - cLen) / denom;
  assert.ok(
    ratio <= tolerance,
    `[${label}] prose-length tolerance exceeded — mcpLen=${mLen} cliLen=${cLen} ratio=${ratio.toFixed(3)} tolerance=${tolerance}`,
  );
}

// ---- the same journey in both tiers (D11) ----
//
// Tier 1 (the skill's loop inside Claude Code, tests/lib/tier1-sim.ts) and
// Tier 2 (a terminal) are run on copies of one paper, and must leave the same
// trace in ACTIONS.log and the same files in .paper/. What may differ is named
// by the caller, with the reason: a difference no one named is a failure, and
// so is a name for something that did not differ, so the list cannot grow
// quietly or outlive its reason.

/** A line of ACTIONS.log as parsed. */
export type TraceLine = Record<string, unknown>;

const KEPT = ['event', 'type', 'role', 'verb', 'args', 'section', 'attempt', 'prompt_sha256', 'problems', 'next', 'reason', 'code', 'option'];

/**
 * The part of a line two tiers must agree on: what was handed out or
 * answered, to what, and how often. A line's time, its tier, whether a key was
 * in the environment and an action's own id differ by nature. A gate's id is
 * its name, the same in both tiers, so it is kept.
 */
export function traceOf(lines: readonly TraceLine[]): TraceLine[] {
  return lines.map((line) => {
    const kept: TraceLine = {};
    for (const k of KEPT) if (k in line) kept[k] = line[k];
    if (line['type'] === 'gate' || line['type'] === 'ack' || line['type'] === 'converse') kept['id'] = line['id'];
    // A decision's reference is a hash of when it was kept, so two runs never give it the same one.
    if (line['verb'] === 'gate' && Array.isArray(kept['args'])) kept['args'] = (kept['args'] as string[]).map((w) => w.replace(/-[0-9a-f]{12}$/, '-<ref>'));
    return kept;
  });
}

/** Assert that `tier1` and `tier2` (lines of two ACTIONS.log files) are the same trace, line for line and in order. */
export function assertSameTrace(tier1: readonly TraceLine[], tier2: readonly TraceLine[], label = 'trace'): void {
  assert.deepEqual(traceOf(tier1), traceOf(tier2), `[${label}] the two tiers did not hand out and accept the same things`);
}

/** Something two papers may differ in, with where and why. */
export interface LeftOutName {
  /** A JSON field's name, or the start of a markdown section's `## ` heading. */
  name: string;
  /** The path under .paper/ it is left out in, or the start of it (a folder); everywhere when absent. */
  in?: string;
  /**
   * A field is left out of the file's own top-level object (of each line of a
   * log) only, so a field of that name nested deeper down is compared. Without
   * it a name such as `id` would also hide a meaningful `id` a later record nests.
   */
  topLevel?: boolean;
  why: string;
}

/** What two papers may differ in, each entry with the reason it may. */
export interface LeftOut {
  /** Files, by path under .paper/, not compared at all (a trace has its own comparison). */
  files: Record<string, string>;
  /** Fields of a JSON file or of a log's lines, dropped wherever they occur there (or at the top only, when the entry says so). */
  fields: LeftOutName[];
  /** Markdown sections, dropped from the .md files there and from the string fields of the .json files there. */
  sections: LeftOutName[];
  /** Why eight hex digits at the end of a .json file's name, which a random id puts there, are not compared: such files are paired by what comes before. */
  ids: string;
}

// What the two papers of a pensmith run in each tier differ in, shared by the
// tests that compare a journey (tests/tier-trace.test.ts, tests/tier-contract.test.ts).

/** An action's record holds its own ids, times and hashes of random text. */
export const ACTION_FIELDS: LeftOutName[] = [
  { name: 'verified_at', topLevel: true, in: 'sections/', why: 'when the section was verified' },
  { name: 'issued_at', topLevel: true, in: 'actions/', why: 'when the action was issued' },
  { name: 'closed_at', topLevel: true, in: 'actions/', why: 'when the action was closed' },
  { name: 'id', topLevel: true, in: 'actions/', why: 'the action\'s own random id' },
  { name: 'token', topLevel: true, in: 'actions/', why: 'the random name of the action\'s work folder' },
  { name: 'nonce_sha256', topLevel: true, in: 'actions/', why: 'the hash of a random nonce' },
  { name: 'brief_sha256', topLevel: true, in: 'actions/', why: 'the hash of a brief that holds the action\'s id, its nonce and its output path' },
  { name: 'output_sha256', topLevel: true, in: 'actions/', why: 'the hash of an answer that holds the action\'s id and its nonce' },
];

/**
 * What a journey that goes on to the export differs in besides: its approvals, given by the dialog's hook in Claude Code and
 * typed in the terminal, and what is made from the time a section was verified or from claim support.
 */
export const EXPORTED_FIELDS: LeftOutName[] = [
  { name: 'time', topLevel: true, in: 'APPROVALS.log', why: 'when the approval was given' },
  { name: 'ref', topLevel: true, in: 'APPROVALS.log', why: 'the decision\'s own reference, a hash of when it was kept' },
  { name: 'captured_by', topLevel: true, in: 'APPROVALS.log', why: 'who gave the answer: the dialog\'s hook in Claude Code, and the user\'s own command in the terminal' },
  { name: 'compiled_at', topLevel: true, in: 'COMPILE-MANIFEST.json', why: 'when the paper was compiled' },
  { name: 'exported_at', topLevel: true, in: 'EXPORT.json', why: 'when the paper was exported' },
  { name: 'verification_sha256', in: 'COMPILE-MANIFEST.json', why: 'the hash of a verification that holds its own time and the claim support only one tier judges' },
];

/** What a section's verification says of the two passes a model judges, which only a terminal asks one for. */
export const SECTION_PASSES: LeftOutName[] = [
  { name: 'Pass-2', in: 'sections/', why: 'claim support: a terminal asks a model, Claude Code\'s pensmith says "not judged"' },
  { name: 'Pass-4', in: 'sections/', why: 'orphan labels: the same' },
];

/** The same in the whole paper's report, once it is exported. */
export const PAPER_PASSES: LeftOutName[] = [{ name: 'Pass-4', in: 'VERIFICATION.md', why: 'orphan labels again, in the whole paper\'s report' }];

/** Why the ids in the names of actions' records are not compared. */
export const ACTION_IDS = 'an action\'s record is named by its random id';

/** The compile report of the paper at `root` without its time, which it writes into its text: it is compared apart. */
export const compileReport = (root: string): string => readFileSync(path.join(root, '.paper', 'COMPILE-REPORT.md'), 'utf8').replace(/^compiled_at: .*$/m, '');

const hexIdSuffix = /-[0-9a-f]{8}(\.json)$/;

/** What was left out while comparing. */
interface Dropped { fields: Set<LeftOutName>; sections: Set<LeftOutName> }

/** The entries of `names` that apply to the file `rel`. */
const applying = (names: readonly LeftOutName[], rel: string): LeftOutName[] => names.filter((n) => n.in === undefined || rel.startsWith(n.in));

/** `text` without its `## ` sections that `names` call for. */
function withoutSections(text: string, names: readonly LeftOutName[], dropped: Dropped): string {
  return text.split(/(?=^## )/m).filter((part) => {
    const name = names.find((n) => part.startsWith(`## ${n.name}`));
    if (name !== undefined) dropped.sections.add(name);
    return name === undefined;
  }).join('');
}

/** `value` without the fields, and its strings without the sections, that the entries of `left` for its file call for. */
function reduced(value: unknown, rel: string, left: LeftOut, dropped: Dropped): unknown {
  const fields = applying(left.fields, rel);
  const sections = applying(left.sections, rel);
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === 'string') return withoutSections(v, sections, dropped);
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (v !== null && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).flatMap(([k, x]): Array<[string, unknown]> => {
        const named = fields.find((f) => f.name === k && (f.topLevel !== true || depth === 0));
        if (named !== undefined) dropped.fields.add(named);
        return named === undefined ? [[k, walk(x, depth + 1)]] : [];
      }));
    }
    return v;
  };
  return walk(value, 0);
}

/** A file's content as compared: parsed JSON or JSON lines reduced, markdown without the named sections, else its text. */
function comparedForm(file: string, rel: string, left: LeftOut, dropped: Dropped): unknown {
  const text = readFileSync(file, 'utf8');
  if (file.endsWith('.json')) return reduced(JSON.parse(text), rel, left, dropped);
  if (file.endsWith('.log') || file.endsWith('.jsonl')) return text.split('\n').filter(Boolean).map((l) => reduced(JSON.parse(l), rel, left, dropped));
  if (file.endsWith('.md')) return withoutSections(text, applying(left.sections, rel), dropped);
  return text;
}

/** The files of the folder `.paper/` of the paper at `root`, by their path under it (an id's eight hex digits taken off). */
function paperFiles(root: string): Map<string, string> {
  const dir = path.join(root, '.paper');
  const out = new Map<string, string>();
  for (const f of filesUnder(dir)) {
    const name = path.relative(dir, f).split(path.sep).join('/').replace(hexIdSuffix, '$1');
    assert.ok(!out.has(name), `${name}: two files of ${root} are named alike once their ids are taken off, so they cannot be paired`);
    out.set(name, f);
  }
  return out;
}

/**
 * Assert that the folders `.paper/` of `tier1` and `tier2` hold the same
 * files with the same content, but for what `left` names. Each name in
 * `left` must be of something that was left out: a file one of the two has, a
 * field or a section that was found and dropped.
 */
export function assertSamePaper(tier1: string, tier2: string, left: LeftOut, label = 'paper'): void {
  const a = paperFiles(tier1);
  const b = paperFiles(tier2);
  const hadId = [...a.values(), ...b.values()].some((f) => hexIdSuffix.test(f));
  for (const name of Object.keys(left.files)) {
    assert.ok(a.has(name) || b.has(name), `[${label}] ${name} is left out and neither paper has it: ${left.files[name]}`);
    a.delete(name);
    b.delete(name);
  }
  assert.deepEqual([...a.keys()].sort(), [...b.keys()].sort(), `[${label}] the two papers do not hold the same files`);
  const dropped: Dropped = { fields: new Set(), sections: new Set() };
  for (const [rel, file] of a) {
    assert.deepEqual(comparedForm(file, rel, left, dropped), comparedForm(b.get(rel)!, rel, left, dropped), `[${label}] ${rel} differs`);
  }
  assert.ok(hadId, `[${label}] file names are paired without their ids and no file has one: ${left.ids}`);
  for (const f of left.fields) assert.ok(dropped.fields.has(f), `[${label}] the field ${f.name} is left out${f.in === undefined ? '' : ` of ${f.in}`} and no file there holds it: ${f.why}`);
  for (const sec of left.sections) assert.ok(dropped.sections.has(sec), `[${label}] the section "${sec.name}" is left out${sec.in === undefined ? '' : ` of ${sec.in}`} and no file there holds it: ${sec.why}`);
}
