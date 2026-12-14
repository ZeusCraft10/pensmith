// tests/cli-verbs.test.ts
//
// TIER-04: the 16 UX-02 verbs plus `ack` dispatchable + workflow-key-equal preflight.
//
// WR-03 + WR-06 (cross-AI review): the canonical verb list lives in
// bin/lib/verbs.ts — the SINGLE source of truth imported by both
// bin/pensmith.ts (citty subCommands keys) and this test. The previous
// regex-over-source assertion is fragile: it scanned bin/pensmith.ts for
// `'verb': () =>` patterns, which could miss a verb that uses different
// quoting (e.g., backticks) or be fooled by a `verb:` substring inside a
// comment. WR-06 replaces it with a RUNTIME introspection of the exported
// `command.subCommands` object — the actual citty CommandDef the binary
// will execute. Tests now fail iff the runtime dispatcher would.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, existsSync } from 'node:fs';
import { PLUMBING_VERBS, UX02_VERBS } from '../bin/lib/verbs.js';
import { command } from '../bin/pensmith.js';

// WR-03: derived from the single-source-of-truth list. Length-locked to 18
// here (UX-02's 16 plus `ack` and `gate`) so a new verb is a deliberate change.
const EXPECTED_VERBS: readonly string[] = UX02_VERBS;

// The dispatcher also registers the plumbing commands: the ones the session's
// loop runs and no person types. They are no part of the 18.
const REGISTERED: readonly string[] = [...UX02_VERBS, ...PLUMBING_VERBS];

test('TIER-04: dispatcher registers exactly the 18 verbs (UX-02 canonical 16 plus ack and gate) and the plumbing commands (runtime introspection)', () => {
  // WR-06: introspect the actual citty CommandDef instead of regex-scanning
  // the source. command.subCommands is the Resolvable<SubCommandsDef> citty
  // will dispatch from — its keys are the verbs the user can actually invoke.
  const subCommands = command.subCommands;
  assert.ok(
    subCommands && typeof subCommands === 'object' && !Array.isArray(subCommands),
    `command.subCommands must be a Record, got ${typeof subCommands}`,
  );
  const registeredVerbs = Object.keys(subCommands as Record<string, unknown>).sort();
  const expectedSorted = [...REGISTERED].sort();
  assert.deepEqual(
    registeredVerbs,
    expectedSorted,
    `dispatcher verbs must equal the canonical 18 plus the plumbing commands — got ${JSON.stringify(registeredVerbs)}, expected ${JSON.stringify(expectedSorted)}`,
  );
  assert.equal(
    EXPECTED_VERBS.length,
    18,
    `the verbs a person types must stay exactly 18 (UX-02's 16 plus ack and gate), got ${EXPECTED_VERBS.length}`,
  );
  assert.deepEqual([...PLUMBING_VERBS], ['submit'], 'a new plumbing command is a deliberate change');
  for (const verb of PLUMBING_VERBS) assert.ok(!EXPECTED_VERBS.includes(verb), `${verb} is plumbing, not one of the 18`);
  // Each value must be a loader function — citty's subCommands entries are
  // Resolvable<CommandDef>, i.e. CommandDef | (() => CommandDef | Promise<CommandDef>).
  // bin/pensmith.ts uses the function form for every verb (lazy-load).
  const subCommandsMap = subCommands as Record<string, unknown>;
  for (const verb of registeredVerbs) {
    const entry: unknown = subCommandsMap[verb];
    assert.equal(
      typeof entry,
      'function',
      `subCommands[${verb}] must be a loader function (lazy import); got ${typeof entry}`,
    );
  }
});

test('TIER-04 preflight: workflows/*.md keys match dispatcher verbs', () => {
  const workflowsDir = 'workflows';
  if (!existsSync(workflowsDir)) {
    // Workflows ship in 02-06; this preflight is a no-op until then.
    return;
  }
  const files = readdirSync(workflowsDir).filter((f) => f.endsWith('.md'));
  if (files.length === 0) {
    // No workflow .md files yet — 02-06 lands them; skip the preflight for now.
    return;
  }
  const workflowVerbs = files.map((f) => f.replace(/\.md$/, '')).sort();
  const dispatcherVerbs = [...EXPECTED_VERBS].sort();
  assert.deepEqual(
    workflowVerbs,
    dispatcherVerbs,
    `workflow files ${JSON.stringify(workflowVerbs)} must equal dispatcher verbs ${JSON.stringify(dispatcherVerbs)}`,
  );
});
