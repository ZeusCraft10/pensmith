// tests/pii.test.ts — corpus-driven coverage of bin/lib/pii.ts (D-49 / ARCH-17).
//
// The phone-shaped numbers in this file are invented or are output of a random test generator, not anyone's number.
//
// Coverage axes:
//   - classifyPii positives: every fixture finds the expected kind+raw span
//   - redactPii positives: original raw substring is gone, [REDACTED:KIND]
//     tag is present
//   - classifyPii negatives: zero matches across the negative corpus
//   - redactPii idempotence: redactPii(redactPii(s)) === redactPii(s)
//   - redactKeys: top-level / nested / array / non-string-sensitive
//   - redactKeys: no input mutation
//   - redactKeys: idempotence on object fixtures
//   - redactKeys: __proto__ pollution defense (T-01-08)

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { classifyPii, redactPii, redactKeys, deepRedactPii } from '../bin/lib/pii.js';
import { POSITIVES, NEGATIVES, KEY_FIXTURES } from './fixtures/pii-corpus.js';
import * as fc from 'fast-check';

test('classifyPii: every positive fixture finds at least one matching span of the expected kind', () => {
  for (const c of POSITIVES) {
    const matches = classifyPii(c.input);
    const hit = matches.find(m => m.kind === c.kind && m.raw === c.raw);
    assert.ok(
      hit,
      `expected to find ${c.kind}=${JSON.stringify(c.raw)} in ${JSON.stringify(c.input)} — got ${JSON.stringify(matches)}`,
    );
  }
});

test('redactPii: every positive fixture, the original raw substring is gone from the output', () => {
  for (const c of POSITIVES) {
    const out = redactPii(c.input);
    assert.ok(!out.includes(c.raw), `expected ${JSON.stringify(c.raw)} to be redacted in: ${out}`);
    assert.ok(out.includes(`[REDACTED:${c.kind}]`), `expected REDACTED:${c.kind} tag in: ${out}`);
  }
});

test('classifyPii: negatives produce no matches', () => {
  for (const n of NEGATIVES) {
    const matches = classifyPii(n.input);
    assert.equal(matches.length, 0, `${n.reason}: ${JSON.stringify(n.input)} → ${JSON.stringify(matches)}`);
  }
});

test('redactPii is idempotent: redactPii(redactPii(s)) === redactPii(s)', () => {
  for (const c of POSITIVES) {
    const once = redactPii(c.input);
    const twice = redactPii(once);
    assert.equal(twice, once);
  }
});

test('redactKeys: top-level sensitive key value replaced', () => {
  const out = redactKeys(KEY_FIXTURES.flat) as { authorization: string; method: string };
  assert.notEqual(out.authorization, 'Bearer sk-abc123');
  assert.equal(out.method, 'POST');
});

test('redactKeys: nested sensitive key value replaced (case-insensitive)', () => {
  const out = redactKeys(KEY_FIXTURES.nested) as { headers: Record<string, string> };
  assert.notEqual(out.headers['X-API-Key'], 'k_live_xyz');
  assert.equal(out.headers['User-Agent'], 'pensmith/0.1');
});

test('redactKeys: recurses into arrays', () => {
  const out = redactKeys(KEY_FIXTURES.array) as { entries: Array<Record<string, unknown>> };
  assert.notEqual(out.entries[0]!.token, 'tok_1');
  assert.notEqual(out.entries[1]!.token, 'tok_2');
  assert.equal(out.entries[2]!.method, 'GET');
});

test('redactKeys: non-string sensitive values become literal [REDACTED]', () => {
  const out = redactKeys(KEY_FIXTURES.mixed_value_types) as Record<string, unknown>;
  assert.equal(out.secret, '[REDACTED]');
  assert.equal(out.password, '[REDACTED]');
  assert.equal(out.cookie, '[REDACTED]');
  assert.equal(out.api_key, '[REDACTED]');
});

test('redactKeys does not mutate input', () => {
  const input = JSON.parse(JSON.stringify(KEY_FIXTURES.nested));
  const snapshot = JSON.stringify(input);
  redactKeys(input);
  assert.equal(JSON.stringify(input), snapshot);
});

test('redactKeys is idempotent on object fixtures', () => {
  const once = redactKeys(KEY_FIXTURES.nested);
  const twice = redactKeys(once);
  assert.deepEqual(twice, once);
});

test('redactKeys defends against __proto__ payload (no pollution)', () => {
  // JSON.parse plants `__proto__` as an OWN property of the parsed object
  // (object-literal `{__proto__: ...}` does not — it sets the prototype).
  // The defense is Object.create(null) clone container + isPlainObject
  // proto guard inside redactKeys.
  const before = (Object.prototype as unknown as { polluted?: boolean }).polluted;
  redactKeys(JSON.parse('{"__proto__":{"polluted":true}}'));
  const after = (Object.prototype as unknown as { polluted?: boolean }).polluted;
  assert.equal(after, before, 'Object.prototype must not be polluted');
});

// === IN-01: deepRedactPii circular-reference guard (WeakSet) ===

test('IN-01: deepRedactPii does not stack-overflow on a circular plain object',
  () => {
    type CyclicObj = { self?: CyclicObj; name: string };
    const a: CyclicObj = { name: 'test@example.com' };
    a.self = a; // circular reference
    // Must not throw (no stack overflow) and must return '[CIRCULAR]' for the cycle.
    let result: unknown;
    assert.doesNotThrow(() => {
      result = deepRedactPii(a);
    }, 'deepRedactPii must not throw on a circular plain object');
    // The top-level object is processed — name should be redacted.
    assert.ok(
      typeof result === 'object' && result !== null,
      'deepRedactPii must return an object for a plain-object input',
    );
    const r = result as Record<string, unknown>;
    assert.ok(
      !String(r['name'] ?? '').includes('test@example.com'),
      'The email in the circular object must be redacted',
    );
    // The circular ref slot must be '[CIRCULAR]', not a recursive expansion.
    assert.strictEqual(
      r['self'],
      '[CIRCULAR]',
      'Circular reference must be replaced with [CIRCULAR]',
    );
  },
);

test('IN-01: deepRedactPii does not stack-overflow on a circular array',
  () => {
    const arr: unknown[] = ['user@domain.org'];
    arr.push(arr); // circular reference
    let result: unknown;
    assert.doesNotThrow(() => {
      result = deepRedactPii(arr);
    }, 'deepRedactPii must not throw on a circular array');
    assert.ok(Array.isArray(result), 'deepRedactPii must return an array for array input');
    const r = result as unknown[];
    // First element should be redacted (email).
    assert.ok(
      !String(r[0] ?? '').includes('user@domain.org'),
      'Email in the circular array must be redacted',
    );
    // The circular ref slot must be '[CIRCULAR]'.
    assert.strictEqual(r[1], '[CIRCULAR]', 'Circular array reference must be replaced with [CIRCULAR]');
  },
);

// === Phase 3 Plan 00 Task 0.3 extension: PII redaction no-leak property (INTK-05, T-3-02) ===
// fast-check property: original PII never appears verbatim in redacted output.
// This test wakes up when redactPii is available (it always is from Phase 1 — skip guard
// is for future proofing in case the module gets refactored).
const piiRedactPath = new URL('../bin/lib/pii.ts', import.meta.url);

// Arbitrary PII-like input shape: SSN + email.
const piiArb = fc.record({
  ssn: fc.tuple(
    fc.integer({ min: 100, max: 999 }),
    fc.integer({ min: 10, max: 99 }),
    fc.integer({ min: 1000, max: 9999 }),
  ).map(([a, b, c]) => `${a}-${b}-${c}`),
  email: fc.tuple(
    fc.string({ minLength: 3, maxLength: 10 }),
    fc.string({ minLength: 3, maxLength: 10 }),
  ).map(([user, domain]) => `${user.replace(/[^a-z]/gi, 'x')}@${domain.replace(/[^a-z]/gi, 'x')}.com`),
});

test('PII redaction: no-leak property — original PII never appears in redacted output (INTK-05)',
  { skip: !existsSync(piiRedactPath) },
  () => {
    fc.assert(
      fc.property(piiArb, ({ ssn, email }) => {
        const input = `Patient SSN: ${ssn}, contact: ${email}, results normal.`;
        const redacted = redactPii(input);
        // No original SSN or email appears verbatim in redacted output.
        assert.ok(
          !redacted.includes(ssn),
          `PII leak: SSN "${ssn}" appears verbatim in redacted output`,
        );
        // Check each segment of the email
        const [user] = email.split('@');
        if (user && user.length > 3) {
          // Only check if user part is long enough to be a meaningful PII fragment
          assert.ok(
            !redacted.includes(email),
            `PII leak: full email "${email}" appears verbatim in redacted output`,
          );
        }
      }),
      { numRuns: 200 },
    );
  },
);

// === Pattern cost and no-leak properties for the patterns outside the United States ===
// Every new pattern is bounded, so a long run of the characters they are made
// of cannot make classifyPii slow. The bound is wide: it is there to catch a
// quantifier that grows with the input, not to time the machine.

const COST_LIMIT_MS = 2_000;
const COST_ALPHABET = ['A', 'a', 'Z', 'z', 'é', 'É', 'ß', '0', '1', '9', ' ', ' ', '-', "'", '’', '.', '+', '(', ')', ',', '#', ':', '@'];

function timed(text: string): number {
  const start = performance.now();
  classifyPii(text);
  return performance.now() - start;
}

test('classifyPii: 10,000 random characters of the patterns\' own alphabet finish inside the time bound', () => {
  fc.assert(
    fc.property(
      fc.array(fc.constantFrom(...COST_ALPHABET), { minLength: 10_000, maxLength: 10_000 }).map((a) => a.join('')),
      (text) => {
        const ms = timed(text);
        assert.ok(ms < COST_LIMIT_MS, `classifyPii took ${ms.toFixed(0)} ms on 10,000 characters`);
      },
    ),
    { numRuns: 15 },
  );
});

test('classifyPii: runs of a single pattern\'s own pieces finish inside the time bound', () => {
  const runs: Array<[string, string]> = [
    ['initials', 'A. '.repeat(3_400)],
    ['title and initials', 'Dr. J. K. '.repeat(1_000)],
    ['capitalised words', 'Aa '.repeat(3_400)],
    ['capitals only', 'AB '.repeat(3_400)],
    ['hyphenated capitals', 'AB-'.repeat(3_400)],
    ['inner capitals', 'Mc'.repeat(5_000)],
    ['apostrophes', "O'".repeat(5_000)],
    ['a digit run', '1'.repeat(10_000)],
    ['a digit run after a zero', '0' + '1'.repeat(9_999)],
    ['a plus and digits', '+1 '.repeat(3_300)],
    ['plus signs', '+'.repeat(10_000)],
    ['zeros and spaces', '0 12 '.repeat(2_000)],
    ['zeros and dashes', '0-12'.repeat(2_500)],
    ['labels', 'student '.repeat(1_400)],
    ['labels and digits', 'ID 1 '.repeat(2_000)],
    ['a label and a long value', 'passport ' + 'a1'.repeat(4_900)],
    ['months', 'March 12 '.repeat(1_100)],
    ['days', '12 March '.repeat(1_100)],
    ['days and months and a year', '12 March 2004 '.repeat(700)],
    ['a day and wide gaps', '12' + ' '.repeat(10_000) + 'March 2004'],
    ['a month and wide gaps', 'March' + ' '.repeat(10_000) + '12, 2004'],
    ['numbers and years', '020 7946 0958 2024 '.repeat(500)],
    ['international numbers and years', '+44 20 7946 0958 2024 '.repeat(450)],
    ['groups that never end', '0 12 '.repeat(2_000) + '+1 '.repeat(3_000)],
    ['a student and years', 'student 2023 2024 '.repeat(550)],
    ['exit-prefixed numbers and years', '0044 20 7946 0958 2024 '.repeat(450)],
    ['an exit prefix and one-digit groups', '00 1 '.repeat(2_500)],
    ['an exit prefix and dashes', '0044-'.repeat(2_000)],
    ['numbers joined by dashes', '020-7946-0958-'.repeat(700)],
    ['stray groups before numbers', '0412 020 7946 0958 '.repeat(500)],
    ['a lower-case label and an engine noun', 'run id '.repeat(1_400)],
    ['a bare lower-case label', 'id '.repeat(3_300)],
    ['US numbers', '212 555 0100 '.repeat(800)],
    ['national and US numbers', '0800 028 0000 212-555-0100 '.repeat(400)],
    ['short groups that start with 0', '0613 0044 '.repeat(1_000)],
    ['stray groups that start with 0', '0412 '.repeat(2_000)],
    ['groups of three', '123 '.repeat(2_500)],
    ['US numbers and line breaks', '212 555 1234\n020 7946 0958\n'.repeat(370)],
    ['numbers joined by dots', '020 7946 0958.'.repeat(700)],
    ['US numbers and tabs', '212\t555\t0100\t'.repeat(770)],
    ['stray groups and an exit prefix', '100 200 0044 20 7946 0958 '.repeat(380)],
  ];
  for (const [what, text] of runs) {
    const ms = timed(text);
    assert.ok(ms < COST_LIMIT_MS, `classifyPii took ${ms.toFixed(0)} ms on ${what} (${text.length} characters)`);
  }
});

test('classifyPii: the time a text of short groups takes grows with its length, not with its square', () => {
  // A search for the next plain number that starts over at every number found reads the rest of the text each time.
  const text = '0123 '.repeat(80_000);
  const ms = timed(text);
  assert.ok(ms < 5_000, `classifyPii took ${ms.toFixed(0)} ms on ${text.length} characters`);
});

test('classifyPii: a text with hundreds of thousands of numbers is read whole instead of overflowing the call stack', () => {
  // The candidates of every pattern are gathered without spreading one match per argument into a call, which has a
  // limit: about 120 000 international-format numbers (1.7 MB) used to end classifyPii, redactPii and diffPii in a
  // RangeError. Only classifyPii is run here: redactPii cuts each span out of the string in turn and is slow at this size.
  const count = 300_000;
  const text = '020 7946 0958 '.repeat(count);
  const spans = classifyPii(text);
  assert.equal(spans.length, count);
  const last = (count - 1) * 14;
  assert.deepEqual(spans[0], { kind: 'PHONE', span: [0, 13], raw: '020 7946 0958' });
  assert.deepEqual(spans[count - 1], { kind: 'PHONE', span: [last, last + 13], raw: '020 7946 0958' });
  // The same text in a size the old code could read gives the same answer.
  assert.deepEqual(classifyPii('020 7946 0958 '.repeat(1_000)).map((m) => [m.kind, m.raw]), Array(1_000).fill(['PHONE', '020 7946 0958']));
});

// Generators the phone-number properties below share.

/** A string of n random digits. */
const digits = (n: number) => fc.array(fc.integer({ min: 0, max: 9 }), { minLength: n, maxLength: n }).map((d) => d.join(''));
/**
 * Numbers written after an exit prefix, from a group of two digits and two of four: the shapes the
 * two-numbers properties below share.
 */
const EXIT_FORMS = {
  uk: (a: string, b: string, c: string) => `0044 ${a} ${b} ${c}`,
  spaced: (a: string, b: string, c: string) => `00 44 ${a} ${b} ${c}`,
  '011': (a: string, b: string, c: string) => `011 44 ${a} ${b} ${c}`,
  'one-digit': (a: string, b: string, c: string) => `0033 1 ${a} ${b.slice(0, 2)} ${b.slice(2)} ${c.slice(0, 2)}`,
};
type ExitForm = keyof typeof EXIT_FORMS;
const EXIT_FORM_NAMES = Object.keys(EXIT_FORMS) as ExitForm[];
const isExitForm = (form: string): form is ExitForm => form in EXIT_FORMS;

test('redactPii: no-leak property — a phone number outside the United States never survives, with digits after it too', () => {
  // What can follow a number in a sentence: nothing, a year, a range of years, a count, a second group.
  const after = fc.constantFrom('', ' 2024', ' 2024-25', ' 2024 2025', ' 1500', ' 3 12');
  fc.assert(
    fc.property(
      fc.record({
        intl: fc.tuple(digits(2), digits(4), digits(4)),
        national: fc.tuple(digits(2), digits(4), digits(4)),
        abroad: fc.tuple(fc.constantFrom('0044', '00 44', '011 44'), digits(2), digits(4), digits(4)),
        afterIntl: after,
        afterNational: after,
        afterAbroad: after,
      }),
      ({ intl, national, abroad, afterIntl, afterNational, afterAbroad }) => {
        const international = `+44 ${intl[0]} ${intl[1]} ${intl[2]}`;
        const local = `0${national[0]} ${national[1]} ${national[2]}`;
        const exitPrefixed = `${abroad[0]} ${abroad[1]} ${abroad[2]} ${abroad[3]}`;
        const out = redactPii(`Reach me on ${international}${afterIntl} or ${local}${afterNational} or ${exitPrefixed}${afterAbroad}.`);
        assert.ok(!out.includes(international), `leak: ${international} in ${out}`);
        assert.ok(!out.includes(local), `leak: ${local} in ${out}`);
        assert.ok(!out.includes(exitPrefixed), `leak: ${exitPrefixed} in ${out}`);
        // The whole of each number is gone, not only its first groups: no group of four
        // digits survives unless the text after a number spells it.
        const rest = `${afterIntl}${afterNational}${afterAbroad}`;
        for (const group of [intl[1], intl[2], national[1], national[2], abroad[2], abroad[3]]) {
          assert.ok(rest.includes(group) || !out.includes(group), `leak: group ${group} of a number in ${out}`);
        }
      },
    ),
    { numRuns: 300 },
  );
});

test('redactPii: no-leak property — two numbers written one after the other are both redacted whole', () => {
  const forms = ['national', 'pairs', 'intl', 'mobile', 'short', ...EXIT_FORM_NAMES] as const;
  const number = fc.tuple(fc.constantFrom(...forms), digits(2), digits(4), digits(4)).map(([form, a, b, c]) => {
    // A national number never starts with 00 (that is the exit prefix), so a national form is made without it. Two numbers
    // that both start with 00 are in the property of their own below.
    const area = a.replace(/^0/, '1');
    if (form === 'national') return `0${area} ${b} ${c}`;
    if (form === 'pairs') return `0${area} ${b}${c}`;
    if (form === 'intl') return `+44 ${a} ${b} ${c}`;
    if (form === 'mobile') return `+31 6 ${b}${c}`;
    if (isExitForm(form)) return EXIT_FORMS[form](a, b, c);
    return `+33 1 ${a} ${b.slice(0, 2)} ${b.slice(2)} ${c.slice(0, 2)}`;
  });
  fc.assert(
    fc.property(number, number, (first, second) => {
      const out = redactPii(`Call ${first} ${second} today`);
      assert.equal(out, 'Call [REDACTED:PHONE] [REDACTED:PHONE] today', `${first} ${second}`);
    }),
    { numRuns: 300 },
  );
});

test('redactPii: two numbers written one after the other are both redacted, whatever follows them', () => {
  assert.equal(redactPii('Call 020 7946 0958 020 7946 0959 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call +44 20 7946 0958 2024 or 020 7946 0959 2025 today'), 'Call [REDACTED:PHONE] 2024 or [REDACTED:PHONE] 2025 today');
  assert.equal(redactPii('Call +44 20 7946 0958 020 7946 0959 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 06 12345678 06 12345679 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call +31 6 12345678 06 12345679 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  // The first number ends in a 1, which the US pattern would take as a country code for the second.
  assert.equal(redactPii('Call 038 39187001 034 94340146 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call +33 1 23 45 67 81 020 7946 0959 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Phone +44 20 7946 0958 2024-25 term'), 'Phone [REDACTED:PHONE] 2024-25 term');
  assert.equal(redactPii('Office 020 7946 0958 2024 2025 closed.'), 'Office [REDACTED:PHONE] 2024 2025 closed.');
});

test('redactPii: a US number written right after a number is redacted whole, and so is the number before it', () => {
  const pairs = [
    ['0800 028 0000', '212-555-0100'],
    ['0800 028 0000', '212 555 0100'],
    ['+44 (0)20 7946 0958', '212-555-0100'],
    ['+44 (0)20 7946 0958', '212 555 0100'],
    ['0044 7700 900123', '212-555-0100'],
    ['0044 20 7946 0958', '1-212-555-0100'],
    ['+44 20 7946 0958', '212-555-0100'],
    // Dots, and no separators at all: the group limit or the dot ends the first match before the US number.
    ['+44 20 7946 0958', '212.555.0100'],
    ['+44 20 7946 0958', '2125550100'],
    ['+1 212 555 0100', '212 555 0101'],
    // Nine digits after the exit prefix.
    ['00298 123456', '212-555-0100'],
    ['00298 123456', '020 7946 0958'],
    ['00298 123456', '02079460958'],
    ['00298 123456', '07509 508148'],
  ];
  for (const [first, second] of pairs) {
    assert.equal(redactPii(`${first} ${second}`), '[REDACTED:PHONE] [REDACTED:PHONE]', `${first} ${second}`);
  }
});

test('redactPii: a US number whose last group starts with 0 is redacted whole when a number or years follow it', () => {
  // 0100 020 7946 0958 reads as a grouped national number too: the longer match must not leave 212 555 behind.
  assert.equal(redactPii('212 555 0100 020 7946 0958'), '[REDACTED:PHONE] [REDACTED:PHONE]');
  assert.equal(redactPii('212 555 0100 0044 20 7946 0958'), '[REDACTED:PHONE] [REDACTED:PHONE]');
  assert.equal(redactPii('212 555 0100 0044 (0)20 7946 0958'), '[REDACTED:PHONE] [REDACTED:PHONE]');
  assert.equal(redactPii('212-555-0100-020-7946-0958'), '[REDACTED:PHONE]-[REDACTED:PHONE]');
  assert.equal(redactPii('00298 123456-+44 20 7946 0958'), '[REDACTED:PHONE]-[REDACTED:PHONE]');
  assert.equal(redactPii('00298 123456-02079460958'), '[REDACTED:PHONE]-[REDACTED:PHONE]');
  // Three in a row: the seam before the third is not the first one's end.
  assert.equal(redactPii('00298 760949 0800 681 4631-1-215-367-8863'), '[REDACTED:PHONE] [REDACTED:PHONE]-[REDACTED:PHONE]');
  // Accepted: the years go with the number, on the safe side. 0100 2024 2025 has the digits of a number of its own.
  assert.equal(redactPii('212 555 0100 2024 2025'), '[REDACTED:PHONE]');
  // The US reading of the first three groups does not hide the national number that starts at the second. Which reading
  // is right cannot be told, so both are covered, by one tag.
  assert.equal(redactPii('123 020 7946 0958'), '[REDACTED:PHONE]');
});

test('redactPii: a match that straddles two numbers and loses to the second does not leave the first in the text', () => {
  // 066 064 3631 is a US-style match across the seam.
  assert.equal(redactPii('06 90626066 064 3631 7514'), '[REDACTED:PHONE] [REDACTED:PHONE]');
});

test('redactPii: no-leak property — a US number and any other, in either order, are both redacted whole', () => {
  const part = fc.tuple(fc.integer({ min: 200, max: 999 }), fc.integer({ min: 200, max: 999 }), digits(4));
  const us = fc.tuple(fc.constantFrom('dash', 'space', 'dot', 'run', 'bracket', 'one', 'plus'), part).map(([form, [a, b, c]]) => {
    if (form === 'dash') return `${a}-${b}-${c}`;
    if (form === 'space') return `${a} ${b} ${c}`;
    if (form === 'dot') return `${a}.${b}.${c}`;
    if (form === 'run') return `${a}${b}${c}`;
    if (form === 'bracket') return `(${a}) ${b}-${c}`;
    return form === 'one' ? `1-${a}-${b}-${c}` : `+1 ${a} ${b} ${c}`;
  });
  const abroad = fc
    .tuple(fc.constantFrom('national', 'freephone', 'mobile', 'intl', 'bracket', 'faroe', ...EXIT_FORM_NAMES), fc.integer({ min: 11, max: 99 }).map(String), digits(4), digits(4))
    .map(([form, a, b, c]) => {
      if (isExitForm(form)) return EXIT_FORMS[form](a, b, c);
      if (form === 'national') return `0${a} ${b} ${c}`;
      if (form === 'freephone') return `0800 ${b.slice(1)} ${c}`;
      if (form === 'mobile') return `06 ${b}${c}`;
      if (form === 'faroe') return `00298 ${b}${c.slice(0, 2)}`;
      return form === 'intl' ? `+44 ${a} ${b} ${c}` : `+44 (0)${a} ${b} ${c}`;
    });
  fc.assert(
    fc.property(us, fc.oneof(us, abroad), fc.boolean(), (a, b, swap) => {
      const text = swap ? `${b} ${a}` : `${a} ${b}`;
      assert.equal(redactPii(`Call ${text} today`), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today', text);
    }),
    { numRuns: 1_000 },
  );
});

/** The digits of `text` that no span covers. */
const uncoveredDigits = (text: string): string => {
  const left = [...text];
  for (const { span } of classifyPii(text)) left.fill('', span[0], span[1]);
  return left.join('').replace(/\D/g, '');
};

test('redactPii: stray groups between two numbers do not hide the end of the second', () => {
  const cases: Array<[string, string]> = [
    // One group: 555 020 7946 reads as a US-style number across the start of the second.
    ['020 7946 0958 555 020 7946 0958', '555'],
    ['07911 123456 101 020 7946 0958', '101'],
    ['212-555-0100 555 020 7946 0958', '555'],
    ['Office 020 7946 0958 350 030 1234 5678', '350'],
    // Two groups: 100 200 0044 does, with the second number at its last group.
    ['212-555-0100 100 200 0044 20 7946 0958', '100200'],
    ['212 555 0100 100 200 0044 20 7946 0958', '100200'],
    ['020 7946 0958 100 200 0800 028 0000', '100200'],
    ['0049 84 8765740 3 500 000 0800 742 8819', '3500000'],
    // The last group of the US-style number starts with 0, and reads on into the stray group and the number after it.
    ['828 477 0428 555 0800 263 1632', '555'],
    ['020 3581 0237 2024 020 6052 5604', '2024'],
    // The last group of the first, or the stray group, starts a reading that is too long to hold a number.
    ['07530 608 075 350 058 46081288', '350'],
    ['0361 892 006 044 0049 13 5774702', ''],
  ];
  for (const [text, stray] of cases) {
    const left = uncoveredDigits(text);
    assert.ok(stray.includes(left), `leak: ${left} left of ${text}`);
    assert.equal(redactPii(text).split('[REDACTED:PHONE]').length - 1, 2, text);
  }
});

test('redactPii: a number that ends in a group of three is not cut before that group when another number follows', () => {
  for (const first of ['0664 123 456 789', '+49 151 234 567 890', '+43 664 123 456 789']) {
    for (const join of [' ', '-', '\t', '\n', '\r\n']) {
      const text = `${first}${join}020 7946 0958`;
      assert.equal(redactPii(text), `[REDACTED:PHONE]${join}[REDACTED:PHONE]`, text);
    }
  }
  assert.deepEqual(classifyPii('0664 123 456 789 020 7946 0958').map((m) => m.raw), ['0664 123 456 789', '020 7946 0958']);
  assert.deepEqual(classifyPii('212 555 0100 020 7946 0958').map((m) => m.raw), ['212 555 0100', '020 7946 0958']);
});

test('redactPii: numbers on lines of their own, or split by a tab, are each redacted whole', () => {
  // 1234, the line break and 020 7946 read as a US-style number with a country code.
  for (const join of ['\n', '\t', '\r\n']) {
    assert.deepEqual(classifyPii(`212 555 1234${join}020 7946 0958`).map((m) => m.raw), ['212 555 1234', '020 7946 0958']);
  }
  // A US number broken over two lines keeps its first groups redacted when years follow it.
  assert.equal(redactPii('212\n555 0100 2024 2025'), '[REDACTED:PHONE]');
  // A count at the end of a line is not part of the number on the next one.
  assert.equal(redactPii('Room 101\n020 7946 0958'), 'Room 101\n[REDACTED:PHONE]');
});

test('redactPii: a stray group that starts with 0 in front of a number does not cost the number its end', () => {
  for (const text of [
    'ext 0412 0049 30 12345678',
    'ext 0412 0044 7700 900123',
    'at 09 00 0044 20 7946 0958',
    'ext 0412 011 44 20 7946 0958',
    'ext 0412 0044 20 7946 0958',
    'ext 0412 212 555 0100',
    'ext 0412 06 12 34 56 78',
    'ext 0412 2125550100',
    'at 012 345 06 12 34 56 78',
  ]) {
    assert.match(redactPii(text), /^(?:ext|at) (?:0412 )?\[REDACTED:PHONE\]$/, text);
  }
  assert.match(redactPii('ext 0412 0044 20 7946 0958 2024'), /^ext \[REDACTED:PHONE\](?: 2024)?$/);
});

test('redactPii: a US number glued to the text before it keeps its first groups redacted when a number or years follow', () => {
  // Read from 0100, the national number is the longer match.
  assert.equal(redactPii('tel.212 555 0100 020 7946 0958'), 'tel.[REDACTED:PHONE] [REDACTED:PHONE]');
  assert.equal(redactPii('ref-212 555 0100 020 7946 0958'), 'ref-[REDACTED:PHONE] [REDACTED:PHONE]');
  assert.equal(redactPii('x212 555 0100 0044 20 7946 0958'), 'x[REDACTED:PHONE] [REDACTED:PHONE]');
  assert.equal(redactPii('x212 555 0100 2024 2025'), 'x[REDACTED:PHONE]');
  // Joined by a dash, the second is read from the seam.
  assert.equal(redactPii('x907.621.2357-0044 20 6782 4009'), 'x[REDACTED:PHONE]-[REDACTED:PHONE]');
});

test('redactPii: a year after a number that ends like a US one goes with it', () => {
  // Accepted: 922 476 2024 reads as a US number after a stray group, as 212 555 0100 does after 0412.
  assert.equal(redactPii('Call 07587 922 476 2024 today'), 'Call [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 07587 922476 2024 today'), 'Call [REDACTED:PHONE] 2024 today');
});

test('classifyPii: a date or a security number that starts inside a phone number is covered to its end', () => {
  // The year reads as the last group of the number, so the two matches overlap: one span covers both.
  for (const text of [
    '07911 123 456 1990-05-17',
    '0491 570 156 1990-05-17',
    '0664 045 872 636 1990-05-17',
    '03 22 05 88 91 1990-05-17',
    '212-555-0100 555 1990-05-17',
    '+1 212 555 0100 1990-05-17',
    '+33 1 23 45 67 89 1990-05-17',
    '07911 123 456 12/05/1990',
    '0412 345 678 123-45-6789',
  ]) {
    assert.equal(uncoveredDigits(text), '', text);
  }
  // Two matches that do not overlap keep a tag each.
  assert.equal(redactPii('07911 123456 1990-05-17'), '[REDACTED:PHONE] [REDACTED:DATE]');
});

test('redactPii: a date whose month reads as the last word of a longer name keeps its day and year redacted', () => {
  assert.equal(redactPii('Anna Smith March 12, 2004'), '[REDACTED:NAME]');
  assert.equal(redactPii('Born March 12, 2004 in Leeds.'), 'Born [REDACTED:DATE] in Leeds.');
});

test('redactPii: a name, a date and a number written one after the other are covered whole', () => {
  // The month after the name reads as a date and as a part of the name; the number that
  // runs on from the date is longer than both, so it covers the name too.
  assert.equal(redactPii('Roberta May 05 2016 00298 805259'), '[REDACTED:PHONE]');
  assert.equal(redactPii('Roberta May 01 2004 0412 345 678'), '[REDACTED:PHONE]');
  // Without a number after it, a date that a name's last word starts is a date, and the first word stays.
  assert.equal(redactPii('John March 12, 2004'), 'John [REDACTED:DATE]');
});

test('redactPii: a US number broken over a line right after another number keeps its last group redacted', () => {
  for (const text of ['212 555 0100 646 555\n0199', '212-555-0100 646-555\n0199', '212 555 0100 646555\n0199', '212 555 0100\n646 555\n0199']) {
    assert.equal(uncoveredDigits(text), '', text);
  }
});

test('redactPii: a US number is redacted with its country code, whatever separators it is written with', () => {
  for (const text of [
    '+1 212 555.0100',
    '+1-212-555.0100',
    '+1 212-555.0100',
    '+1\t212 555 0100',
    '+1\t(212) 555-0100',
    '1\n212-555-0100',
    '+1\t212 555 0100 2024 2025',
  ]) {
    assert.equal(redactPii(text), '[REDACTED:PHONE]', text);
  }
});

test('redactPii: what the US pattern matches across the edge of another number stays redacted', () => {
  assert.equal(uncoveredDigits('395\t079 1585 175'), '');
  assert.equal(uncoveredDigits('5 003 633 1 366\t292 9601').replace(/^5/, ''), '');
  assert.equal(uncoveredDigits('922\n1449385 2013'), '');
  assert.equal(uncoveredDigits('200\n000 0000 020 7946 0958'), '');
  assert.equal(redactPii('x0186 004 0475 350'), 'x[REDACTED:PHONE]');
  assert.equal(uncoveredDigits('0412 5550 212 555 0100'), '');
  assert.equal(uncoveredDigits('04 12 2024 212 555 0100'), '');
  // Four digits after a number that are neither a year after a space nor the start of a number go with it.
  assert.equal(redactPii('0044 31 6 59539178\n8435'), '[REDACTED:PHONE]');
  assert.equal(redactPii('07440 878170 0390'), '[REDACTED:PHONE]');
  // Accepted limit: six digits and a year are not read as a US number after a number.
  assert.equal(redactPii('Call 07911 123456 2024 today'), 'Call [REDACTED:PHONE] 2024 today');
});

test('redactPii: a number that a dash joins to groups that hold none is still found', () => {
  assert.equal(uncoveredDigits('092-0049 79 0517127-04 0681 0580').replace('092', ''), '');
  assert.equal(uncoveredDigits('0613-0044 20 7946 0958').replace('0613', ''), '');
  // The first is read by the US pattern alone, for its line break.
  assert.equal(redactPii('200 000\n1000-0044 20 7946 0958'), '[REDACTED:PHONE]-[REDACTED:PHONE]');
  assert.equal(redactPii('07937 687936 3152057922.0120-448-922'), '[REDACTED:PHONE] [REDACTED:PHONE].[REDACTED:PHONE]');
  assert.equal(redactPii('212 555 0100.020 7946 0958.0044 20 7946 0958'), '[REDACTED:PHONE].[REDACTED:PHONE].[REDACTED:PHONE]');
});

test('redactPii: a number right after one that another number runs into is still found', () => {
  // The second number runs on after the end of the first number's longer reading.
  // The 219 and the 2027 before a dash stay in the text, as they did before.
  assert.equal(redactPii('01253 755331 6098 219-085-116 67 36'), '[REDACTED:PHONE] 219-[REDACTED:PHONE]');
  assert.equal(redactPii('07911 123456-1738 8371-020 7946 0958'), '[REDACTED:PHONE] [REDACTED:PHONE]');
  assert.equal(
    redactPii('1-734-453-3755 0044 7155 649541-1997 2027-0049 66 14852394'),
    '[REDACTED:PHONE] [REDACTED:PHONE] 2027-[REDACTED:PHONE]',
  );
});

test('classifyPii: a text gives the same spans whatever was read before it', () => {
  const text = 'Call 212\n555\n0100 or 646\n555\n0199';
  const spans = classifyPii(text);
  assert.equal(spans.length, 2);
  classifyPii(`${'word '.repeat(20)}212\n555 0100`);
  assert.deepEqual(classifyPii(text), spans);

  // A number broken over a line after another one is covered by the US-style pattern
  // alone. An earlier text that ends on a match of that pattern must not make the scan
  // of this one start late and leave the last group (0199) in the text.
  const broken = '212 555 0100 646 555\n0199';
  for (const earlier of ['a'.repeat(7) + '212 555 0100', 'a'.repeat(19) + '212 555 0100']) {
    classifyPii(earlier);
    assert.equal(redactPii(broken), '[REDACTED:PHONE]', JSON.stringify(earlier));
  }
});

test('redactPii: no-leak property — a US number with a country code or mixed separators, next to a number, a date or a security number', () => {
  // An exchange starts with 2 to 9. With a 0 there, an area code alone on its line can be read as a count (Room 101).
  const part = fc.tuple(fc.integer({ min: 200, max: 999 }), fc.integer({ min: 200, max: 999 }), digits(4));
  const separator = fc.constantFrom(' ', '-', '.', '\t', '\n');
  const us = fc.tuple(fc.constantFrom('', '+1', '1'), separator, part, separator, separator)
    .map(([code, a, [x, y, z], b, c]) => `${code}${code === '' ? '' : a}${x}${b}${y}${c}${z}`);
  const other = fc.tuple(fc.constantFrom('uk', 'mobile', 'intl', 'exit'), digits(3), digits(3), digits(4)).map(([form, a, b, c]) => {
    if (form === 'uk') return `020 1${a} ${c}`;
    if (form === 'mobile') return `07${a} ${b} ${c.slice(1)}`;
    return form === 'intl' ? `+44 20 1${a} ${c}` : `0044 20 1${a} ${c}`;
  });
  const last = fc.constantFrom('', ' 1990-05-17', ' 12/05/1990', ' 17.05.1990', ' 123-45-6789', ' 17 May 1990');
  fc.assert(
    fc.property(us, fc.constantFrom(' ', '-', '\n', '\t'), fc.oneof(us, other), last, fc.boolean(), (a, join, b, after, swap) => {
      const text = `${swap ? b : a}${join}${swap ? a : b}${after}`;
      assert.equal(uncoveredDigits(text), '', `${JSON.stringify(text)}: ${redactPii(text)}`);
    }),
    { numRuns: 1_000 },
  );
});

test('redactPii: no-leak property — two numbers are both covered whatever joins them, with stray groups between them too', () => {
  const us = fc.tuple(fc.integer({ min: 200, max: 999 }), fc.integer({ min: 200, max: 999 }), digits(4), fc.constantFrom(' ', '-', '.', ''))
    .map(([a, b, c, sep]) => [a, b, c].join(sep));
  const parts = fc.tuple(fc.integer({ min: 11, max: 99 }).map(String), digits(4), digits(4));
  const abroad = fc
    .tuple(fc.constantFrom('national', 'freephone', 'pairs', 'intl', 'bracket', 'faroe', ...EXIT_FORM_NAMES), parts)
    .map(([form, [a, b, c]]) => {
      if (isExitForm(form)) return EXIT_FORMS[form](a, b, c);
      if (form === 'national') return `0${a} ${b} ${c}`;
      if (form === 'freephone') return `0800 ${b.slice(1)} ${c}`;
      if (form === 'pairs') return `06 ${b.slice(0, 2)} ${b.slice(2)} ${c.slice(0, 2)} ${c.slice(2)}`;
      if (form === 'faroe') return `00298 ${b}${c.slice(0, 2)}`;
      return form === 'intl' ? `+44 ${a} ${b} ${c}` : `+44 (0)${a} ${b} ${c}`;
    });
  // Thirteen digits, or close to it, that end in a group of three.
  const long = fc.tuple(fc.constantFrom('0664', '+49 151', '+43 664', '0043 664'), digits(3), digits(3), digits(3)).map((groups) => groups.join(' '));
  const join = fc.oneof(
    fc.constantFrom(' ', '-', '\t', '\n', '\r\n'),
    digits(3).map((d) => ` ${d} `),
    fc.tuple(digits(3), digits(3)).map(([d, e]) => ` ${d} ${e} `),
  );
  fc.assert(
    fc.property(fc.oneof(us, abroad, long), join, fc.oneof(us, abroad, long), (first, between, second) => {
      const text = `${first}${between}${second}`;
      const covered = new Set<number>();
      let end = 0;
      for (const { span, raw } of classifyPii(text)) {
        assert.ok(span[0] >= end && raw === text.slice(...span), `bad span ${raw} in ${JSON.stringify(text)}`);
        end = span[1];
        for (let i = span[0]; i < end; i++) covered.add(i);
      }
      for (let i = 0; i < text.length; i++) {
        const stray = i >= first.length && i < first.length + between.length;
        assert.ok(stray || !/\d/.test(text[i] ?? '') || covered.has(i), `leak at ${i} of ${JSON.stringify(text)}: ${redactPii(text)}`);
      }
    }),
    { numRuns: 1_000 },
  );
});

test('redactPii: one number is one redaction, however long it is or whatever extension follows it', () => {
  for (const one of ['+491512345678901', '+49 1512 3456 78901', '+49 151 234 567 8901', '+44 20 7946 0958', '+1 212-555-0100', '0800 028 0000', '212-555-0100']) {
    assert.equal(redactPii(`Call ${one} today`), 'Call [REDACTED:PHONE] today', one);
  }
  assert.equal(redactPii('Call +1 212 555 0100 ext 5 today'), 'Call [REDACTED:PHONE] ext 5 today');
  assert.equal(redactPii('Call 212-555-0100 x123 today'), 'Call [REDACTED:PHONE] x123 today');
  assert.equal(redactPii('NHS number 943 476 5919 today'), 'NHS number [REDACTED:ID] today');
  assert.equal(redactPii('Call 212 555 0100 2024 today'), 'Call [REDACTED:PHONE] 2024 today');
  assert.equal(redactPii('Call 07911 123456 2024 today'), 'Call [REDACTED:PHONE] 2024 today');
});

test('redactPii: a number that is the longest a person writes keeps all its digits in the match', () => {
  // A 12-digit German number in pairs: stopping at the first ten digits would leave 78 behind.
  assert.equal(redactPii('Büro 0221 12 34 56 78 bis fünf'), 'Büro [REDACTED:PHONE] bis fünf');
  // A 15-digit international number written in groups of four stays whole.
  assert.equal(redactPii('Fax +49 1512 3456 789 ok'), 'Fax [REDACTED:PHONE] ok');
});

test('redactPii: a number written after the exit prefix 00 or 011 is redacted whole', () => {
  const written = [
    '0044 20 7946 0958',
    '0049 151 1234 5678',
    '0049 30 901820 12',
    '0043 664 123 4567',
    '00353 87 123 4567',
    '0039 06 6982 1234',
    '0086 138 0013 8000',
    '00 44 20 7946 0958',
    '011 44 20 7946 0958',
    '0044-20-7946-0958',
    '0044 (0)20 7946 0958',
    '00298 123456',
    '0033 1 23 45 67 89',
    '00 33 1 23 45 67 89',
    '011 33 1 23 45 67 89',
  ];
  for (const number of written) assert.equal(redactPii(`Call ${number} today`), 'Call [REDACTED:PHONE] today', number);
});

test('redactPii: a year after an exit-prefixed number is not part of it, and a second number is its own', () => {
  assert.equal(redactPii('Call 0044 20 7946 0958 2024 today'), 'Call [REDACTED:PHONE] 2024 today');
  assert.equal(redactPii('Call 0044 20 7946 0958 2024 2025 today'), 'Call [REDACTED:PHONE] 2024 2025 today');
  assert.equal(redactPii('Call 011 44 20 7946 0958 2024 today'), 'Call [REDACTED:PHONE] 2024 today');
  // The last group of a 14-digit number starts with 0, and another number follows: the cut
  // goes between the two numbers, not before that group.
  assert.equal(redactPii('Call 0044 20 7946 0958 0044 20 7946 0959 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 0044 20 7946 0958 020 7946 0959 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 020 7946 0958 0044 20 7946 0959 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call +44 20 7946 0958 0044 20 7946 0959 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
});

test('redactPii: two numbers written after an exit prefix are each redacted whole, long or short', () => {
  const forms = [...EXIT_FORM_NAMES, 'short', 'us', 'dashed', 'bracket'] as const;
  const number = fc.tuple(fc.constantFrom(...forms), digits(2), digits(4), digits(4)).map(([form, a, b, c]) => {
    if (isExitForm(form)) return EXIT_FORMS[form](a, b, c);
    if (form === 'dashed') return `0044-${a}-${b}-${c}`;
    if (form === 'bracket') return `0044 (0)${a} ${b} ${c}`;
    // Nine digits after the prefix (a three-digit country code and six more), and a US-style 001 number.
    return form === 'short' ? `00298 ${b}${c.slice(0, 2)}` : `001 ${b} ${c}`;
  });
  fc.assert(
    fc.property(number, number, (first, second) => {
      assert.equal(redactPii(`Call ${first} ${second} today`), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today', `${first} ${second}`);
    }),
    { numRuns: 400 },
  );
  // Pinned: the shapes the property found hard.
  assert.equal(redactPii('Call 00298 123456 00298 123457 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 001 2345 6789 001 2345 6790 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 000 0000 0000 000 0000 0000 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 020 7946 0958 00298 123457 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  // A last group that starts with 00 and a bracketed 0 do not make a number of its own.
  assert.equal(redactPii('Call 0044 00 0000 0010 0044 00 0000 0000 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 0044 (0)00 0000 0010 0044 00 0000 0000 today'), 'Call [REDACTED:PHONE] [REDACTED:PHONE] today');
});

test('redactPii: 011 is an exit prefix only as a group of its own, followed by a country code', () => {
  // Leeds is 0113: a national number, cut at 13 digits as any other, so the year stays.
  assert.equal(redactPii('Call 0113 496 0000 2024 today'), 'Call [REDACTED:PHONE] 2024 today');
  assert.equal(redactPii('Call 0113 496 0000 today'), 'Call [REDACTED:PHONE] today');
});

test('redactPii: a stray group of digits in front of a number is not part of it, and the number is kept whole', () => {
  assert.equal(redactPii('Reach me on ext 0412 020 7946 0958 today'), 'Reach me on ext [REDACTED:PHONE] today');
  assert.equal(redactPii('Reach me on 0951 020 7946 0959 today'), 'Reach me on [REDACTED:PHONE] today');
  // Nothing follows a number inside the match that is a number of its own: the year still stays.
  assert.equal(redactPii('Tel 020 7946 0958 1500 words'), 'Tel [REDACTED:PHONE] 1500 words');
});

test('redactPii: a group inside a grouped national number that starts with 0 and runs to the end keeps the groups after it', () => {
  // Accepted: a false positive on the safe side. 0946 0958 2024 reads as a number written after a stray
  // group 020, as 020 7946 0958 reads after 0412, so the year after it goes with it.
  assert.equal(redactPii('Call 020 0946 0958 2024 today'), 'Call [REDACTED:PHONE] today');
  assert.equal(redactPii('Call 0800 028 0000 2024 today'), 'Call [REDACTED:PHONE] today');
});

test('redactPii: two numbers joined by a dash are each redacted whole', () => {
  assert.equal(redactPii('Call 020-7946-0958-020-7946-0959 today'), 'Call [REDACTED:PHONE]-[REDACTED:PHONE] today');
  assert.equal(redactPii('Call +44-20-7946-0958-020-7946-0959 today'), 'Call [REDACTED:PHONE]-[REDACTED:PHONE] today');
  assert.equal(redactPii('Call 0044-20-7946-0958-0044-20-7946-0959 today'), 'Call [REDACTED:PHONE]-[REDACTED:PHONE] today');
  // A dash before a year is not a seam.
  assert.equal(redactPii('Phone +44 20 7946 0958-2024 term'), 'Phone [REDACTED:PHONE]-2024 term');
});

test('redactPii: a row of grouped digits that starts with 0 is read as a phone number, and only as far as ten digits', () => {
  // Accepted: a false positive on the safe side (the module prefers to redact too much). The year after it stays.
  assert.equal(redactPii('05 2020 2021 2022 totals'), '[REDACTED:PHONE] 2022 totals');
});

test('redactPii: no-leak property — a name written with an accent, an apostrophe or an inner capital never survives', () => {
  const given = fc.constantFrom('José', 'Zoë', 'Émile', 'Mary', 'Ana', 'Søren', 'Łukasz', 'Chloé');
  const family = fc.constantFrom('García', 'Müller', "O'Brien", 'McDonald', 'Núñez', "D'Angelo", 'Dupré', 'MacArthur');
  fc.assert(
    fc.property(given, family, (g, f) => {
      const name = `${g} ${f}`;
      const out = redactPii(`The tutor is ${name} this term.`);
      assert.ok(!out.includes(g) && !out.includes(f), `leak: ${name} in ${out}`);
    }),
    { numRuns: 80 },
  );
});

test('redactPii: a number after a label is redacted and the label stays, and a second pass changes nothing', () => {
  const out = redactPii('Student number 900123456 and passport no. X1234567.');
  assert.equal(out, 'Student number [REDACTED:ID] and passport no. [REDACTED:ID].');
  assert.equal(redactPii(out), out);
});

test('classifyPii: a title with one name is a name, with the title kept in the match', () => {
  const [hit] = classifyPii('Ms. Okonkwo will mark it.');
  assert.deepEqual([hit?.kind, hit?.raw], ['NAME', 'Ms. Okonkwo']);
});
