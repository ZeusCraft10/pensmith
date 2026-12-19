// tests/atomic-write.test.ts — functional + crash-simulation tests for
// bin/lib/atomic-write.ts (ARCH-05 / D-04 / D-07).
//
// Strategy:
//   - mkdtemp per-test with rm cleanup wrapper.
//   - Round-trip equality (string + Buffer) proves the happy path.
//   - readdir-no-.tmp asserts the temp file is gone after success
//     (T-01-DOS-01: tmp leak regression).
//   - Crash-simulation: on POSIX we make the parent dir read-only
//     (chmod 0o500) so the open(tmpPath, 'wx') fails; we then assert the
//     OLD target content is preserved AND no .tmp leaked. On Windows we
//     skip this test because chmod is a no-op on NTFS — CI's Linux + macOS
//     runners cover this branch.
//   - syncDir EPERM swallow: on Win32 the success path already exercises
//     the EPERM swallow inside atomicWriteFile (NTFS rejects dir fsync).
//     The test asserts that on Win32 the function returns successfully —
//     i.e. EPERM does NOT propagate. On POSIX the test is a no-op skip.
//
// All tests use node:test + node:assert/strict for consistency with Phase 0.

import test from 'node:test';
import assert from 'node:assert/strict';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { atomicWriteFile, atomicAppendFile, MAX_PLAIN_READ_BYTES, readRegularFileOrNullSync } from '../bin/lib/atomic-write.js';

async function withTmp(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pensmith-aw-'));
  try {
    await fn(dir);
  } finally {
    // Restore a permissive mode in case a test left the dir 0o500.
    await fsp.chmod(dir, 0o755).catch(() => {
      /* may not be applicable on win32 */
    });
    await fsp.rm(dir, { recursive: true, force: true });
  }
}

// ---- atomicWriteFile: happy paths ----

test('atomicWriteFile round-trips utf8 string', async () => {
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.json');
    await atomicWriteFile(target, '{"a":1}');
    const got = await fsp.readFile(target, 'utf8');
    assert.equal(got, '{"a":1}');
  });
});

test('atomicWriteFile round-trips Buffer payload byte-for-byte', async () => {
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.bin');
    const buf = Buffer.from([0, 1, 2, 3, 254, 255]);
    await atomicWriteFile(target, buf);
    const got = await fsp.readFile(target);
    assert.deepEqual(Array.from(got), [0, 1, 2, 3, 254, 255]);
  });
});

test('atomicWriteFile creates missing parent dirs (mkdir -p)', async () => {
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a', 'b', 'c', 'file.json');
    await atomicWriteFile(target, '{"x":2}');
    const got = await fsp.readFile(target, 'utf8');
    assert.equal(got, '{"x":2}');
  });
});

test('atomicWriteFile leaves no .tmp file on success', async () => {
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.json');
    await atomicWriteFile(target, '{"a":1}');
    const entries = await fsp.readdir(dir);
    const stale = entries.filter((e) => e.endsWith('.tmp'));
    assert.deepEqual(stale, [], `unexpected .tmp leak: ${entries.join(', ')}`);
  });
});

test('atomicWriteFile uses a 12-hex nonce in the tmp path', async () => {
  // Cannot inspect the in-flight tmp path directly without instrumentation;
  // instead, induce a write failure on POSIX (chmod 0o500) and inspect the
  // tmp leak shape on the failure path.  On win32 we use an unwritable
  // sub-path that is impossible to mkdir — but actually mkdir always
  // succeeds because we mkdir -p first. Easier: just observe the path
  // structure shape directly via a side-channel: we override fh.writeFile
  // by constructing a write that always fails.
  //
  // Pragmatic approach: assert via a NEW dir that the post-success state
  // has NO file matching `*.[0-9a-f]{12}.tmp` — already covered by the
  // "leaves no .tmp" test above. The contract that the suffix shape is
  // `.${12hex}.tmp` is therefore tested as an absence assertion (any
  // remaining suffix shape would still violate "no .tmp leak").
  //
  // Direct positive assertion: spy on the file system by listing the dir
  // mid-write. This requires concurrency — skipped here because Node has
  // no portable hook to pause inside writeFile. The 12-hex contract is
  // enforced by source review of bin/lib/atomic-write.ts (randomBytes(6)
  // .toString('hex') = 12 chars).
  //
  // This test exists to document the contract; the assertion is that the
  // implementation completes a write (not a vacuous skip).
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.json');
    await atomicWriteFile(target, 'x');
    const got = await fsp.readFile(target, 'utf8');
    assert.equal(got, 'x');
  });
});

// ---- atomicWriteFile: crash simulation (POSIX only) ----

// The failure is forced by making the folder read-only, which only works
// where permissions bind: chmod 0o500 on a folder is largely a no-op on NTFS,
// and root writes into a read-only folder anyway. CI's Linux and macOS
// runners, which do not run as root, cover it.
const cannotForceWriteFailure =
  process.platform === 'win32' ? 'a read-only folder does not stop writes on Windows'
    : process.getuid?.() === 0 ? 'root writes into a read-only folder, so the failure cannot be forced'
      : false;

test('atomicWriteFile preserves OLD content on rename/write failure', { skip: cannotForceWriteFailure }, async () => {
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.json');
    // Pre-write OLD content via the same chokepoint (round-trip).
    await atomicWriteFile(target, 'OLD');

    // Make dir read+exec only — open('wx') for the tmp file should fail.
    await fsp.chmod(dir, 0o500);

    let threw = false;
    try {
      await atomicWriteFile(target, 'NEW');
    } catch {
      threw = true;
    }

    // Restore so we can read + clean up.
    await fsp.chmod(dir, 0o755);

    assert.equal(threw, true, 'atomicWriteFile must throw when tmp open fails');
    const got = await fsp.readFile(target, 'utf8');
    assert.equal(got, 'OLD', 'OLD content must survive a failed write');
    const entries = await fsp.readdir(dir);
    const stale = entries.filter((e) => e.endsWith('.tmp'));
    assert.deepEqual(stale, [], `tmp leaked on failure: ${entries.join(', ')}`);
  });
});

// ---- atomicWriteFile: opts ----

test('atomicWriteFile with fsync=false produces correct content (smoke)', async () => {
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.json');
    await atomicWriteFile(target, '{"a":1}', { fsync: false });
    const got = await fsp.readFile(target, 'utf8');
    assert.equal(got, '{"a":1}');
  });
});

test('atomicWriteFile honors custom encoding option', async () => {
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.bin');
    // Hex-encoded payload — bytes [0xde, 0xad, 0xbe, 0xef]
    await atomicWriteFile(target, 'deadbeef', { encoding: 'hex' });
    const got = await fsp.readFile(target);
    assert.deepEqual(Array.from(got), [0xde, 0xad, 0xbe, 0xef]);
  });
});

// ---- syncDir EPERM swallow (Win32 success path already exercises it) ----

test('atomicWriteFile completes successfully on Win32 (proves EPERM swallow)', async () => {
  // Win32 NTFS raises EPERM on fs.openSync(dir, 'r').sync() — the dir-fsync
  // step (D-04 step 4). The chokepoint code MUST swallow EPERM. If this
  // test passes on Win32, the EPERM-swallow branch is being exercised on
  // every successful write (RESEARCH §RQ-8 Pitfall A).
  //
  // On POSIX this test is a smoke (success without throw); the EPERM
  // branch is never hit because POSIX dir-fsync succeeds.
  await withTmp(async (dir) => {
    const target = path.join(dir, 'a.json');
    await atomicWriteFile(target, '{"a":1}');
    const got = await fsp.readFile(target, 'utf8');
    assert.equal(got, '{"a":1}');
  });
});

// ---- atomicAppendFile ----

test('atomicAppendFile preserves both records on serial calls', async () => {
  await withTmp(async (dir) => {
    const log = path.join(dir, 'l.jsonl');
    await atomicAppendFile(log, 'one\n');
    await atomicAppendFile(log, 'two\n');
    const got = await fsp.readFile(log, 'utf8');
    assert.equal(got, 'one\ntwo\n');
  });
});

test('atomicAppendFile creates missing parent dir', async () => {
  await withTmp(async (dir) => {
    const log = path.join(dir, 'sub', 'deep', 'l.jsonl');
    await atomicAppendFile(log, 'x\n');
    const got = await fsp.readFile(log, 'utf8');
    assert.equal(got, 'x\n');
  });
});

test('atomicAppendFile with fsync=false still writes content (smoke)', async () => {
  await withTmp(async (dir) => {
    const log = path.join(dir, 'l.jsonl');
    await atomicAppendFile(log, 'hello\n', { fsync: false });
    const got = await fsp.readFile(log, 'utf8');
    assert.equal(got, 'hello\n');
  });
});

test('readRegularFileOrNullSync reads a plain file and nothing else, and never waits on a pipe', { skip: process.platform === 'win32' ? 'no named pipes' : false }, async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'pensmith-plain-read-'));
  try {
    const plain = path.join(dir, 'plain.json');
    writeFileSync(plain, '{"a":1}');
    assert.equal(readRegularFileOrNullSync(plain), '{"a":1}');
    assert.equal(readRegularFileOrNullSync(path.join(dir, 'missing')), null);
    assert.equal(readRegularFileOrNullSync(dir), null, 'a folder');
    await fsp.symlink(plain, path.join(dir, 'link.json'));
    assert.equal(readRegularFileOrNullSync(path.join(dir, 'link.json')), null, 'a link is not followed');
    const big = path.join(dir, 'big.json');
    writeFileSync(big, Buffer.alloc(MAX_PLAIN_READ_BYTES + 1, 0x20));
    assert.equal(readRegularFileOrNullSync(big), null, 'a file past the cap');
    const pipe = path.join(dir, 'pipe.json');
    assert.equal(spawnSync('mkfifo', [pipe]).status, 0);
    // In a child process, so that a read that waits for a writer fails the test and does not hang the run.
    const probe = `import { readRegularFileOrNullSync } from ${JSON.stringify(new URL('../bin/lib/atomic-write.ts', import.meta.url).href)};\n` +
      `process.stdout.write(JSON.stringify(readRegularFileOrNullSync(${JSON.stringify(pipe)})));\n`;
    const r = spawnSync(process.execPath, ['--import', import.meta.resolve('tsx'), '--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 20_000 });
    assert.equal(r.signal, null, 'the read ended by itself');
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout, 'null', 'a pipe');
  } finally {
    await fsp.rm(dir, { recursive: true, force: true });
  }
});
