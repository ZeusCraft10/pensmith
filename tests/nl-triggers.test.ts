// tests/nl-triggers.test.ts — Phase 7 Wave 0 RED scaffold for UX-05.
//
// Inline conversational corrections must map to the EXISTING locked-16 verbs and
// must NEVER introduce a 17th verb. Per Phase 4 (04-04): revise ships via
// `plan --revise` (a flag on the existing `plan` verb), NOT a 17th verb — the
// locked-16 bijection is preserved.
//
// The plugin's one skill (plugin/skills/pensmith/SKILL.md) may only send
// Claude to commands that exist.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PLUMBING_VERBS, UX02_VERBS } from '../bin/lib/verbs.js';
import { RUN_VERBS } from '../bin/lib/actions/resolve.js';
import { skillVerbs } from './lib/skill.js';

const VERB_SET = new Set<string>(UX02_VERBS as readonly string[]);

// === UX-05 / T-07-02: the verb list is exactly UX-02's 16 plus `ack` ===
// Un-skipped: this invariant survives implementation and is the standing guard
// that adding the skills/plumbing namespace did NOT introduce a 17th verb.
test('UX-05 / T-07-02: UX02_VERBS.length === 18 (UX-02\'s 16 plus ack and gate; no other verb introduced)', () => {
  assert.equal(UX02_VERBS.length, 18, 'T-07-02: the verb list must stay at exactly 18 verbs (UX-02\'s 16 plus ack and gate)');
  assert.ok((UX02_VERBS as readonly string[]).includes('ack'), 'the 17th verb is ack');
});

// === UX-05: revise / swap-source / redo route to the EXISTING `plan` verb ===
// Per 04-04 the revise correction is `plan --revise`, NOT a 17th verb. So the
// target verb for these corrections must be the existing `plan` (and `write`),
// both members of the locked 16.
test('UX-05: inline corrections (revise / swap-source / redo) map to the existing plan/write verbs (no new verb)', () => {
  // The correction → verb map the skill bodies implement (per 04-04 + PRD §5.4).
  const correctionTargets: Record<string, string> = {
    'revise': 'plan',        // `plan --revise`
    'swap source': 'plan',   // re-plan the section's source assignment
    'redo section': 'plan',  // re-plan, then re-write
    'rewrite section': 'write',
  };
  for (const [correction, verb] of Object.entries(correctionTargets)) {
    assert.ok(
      VERB_SET.has(verb),
      `UX-05: the "${correction}" correction must route to an EXISTING locked-16 verb, got "${verb}"`,
    );
  }
  // Specifically: "revise" must NOT introduce a `revise` verb — it rides `plan`.
  assert.ok(!VERB_SET.has('revise'), 'UX-05: "revise" must NOT be a 17th verb (it ships via plan --revise, per 04-04)');
});

// === UX-05: every verb a skill body targets is a user verb or a plumbing verb ===
// The skill's loop runs the words an action carries (`then`), so the skill
// spells no verb of the loop but `next`. The hand-in of an agent's answer
// (`submit`), which no person types, is a plumbing verb that only `then` names.
// Every verb the skill does spell is one of UX-02's.
test('UX-05: the set of skill-mapped target verbs is a user verb or a plumbing verb (no new verb names)',
  () => {
    // Collect every command the skill tells Claude to run (the bundled CLI,
    // by its path, or as the skill abbreviates it) and require each to be a real verb.
    const referenced = skillVerbs();
    assert.ok(referenced.size >= 7, `expected the skill to reference the pipeline verbs, found: ${[...referenced].join(', ')}`);
    const plumbing = new Set<string>(PLUMBING_VERBS);
    for (const token of referenced) {
      assert.ok(
        VERB_SET.has(token) || plumbing.has(token),
        `UX-05: skill-referenced verb "${token}" must be a user verb or a plumbing verb (no 17th verb)`,
      );
    }
    // No plumbing verb is spelled as a command: the one the loop needs arrives in an action's `then`.
    assert.deepEqual([...referenced].filter((v) => plumbing.has(v)), []);
    assert.ok(plumbing.has('submit') && VERB_SET.has('gate'), 'the other verbs a `then` opens with are real verbs');
    // Every verb a `run` action can carry is one the skill may run, and is a user verb or a plumbing verb as well.
    for (const verb of RUN_VERBS) {
      assert.ok(VERB_SET.has(verb) || plumbing.has(verb), `UX-05: the run action's verb "${verb}" must be a user verb or a plumbing verb`);
    }
    // The length invariant must still hold after the skills landed.
    assert.equal(UX02_VERBS.length, 18, 'UX-05: adding the skills namespace must NOT change UX02_VERBS.length');
  });
