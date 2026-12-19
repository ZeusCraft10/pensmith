// tests/lib/fake-uid.mjs — a preload that runs the CLI as another user id.
//
// The search for a paper takes a .paper/ above the current folder only when
// it belongs to the user running pensmith (bin/lib/paths.ts). A test cannot
// give a folder to someone else without being root, so it runs the CLI as
// someone else instead: loaded through NODE_OPTIONS (`--import <file URL>`)
// with PENSMITH_TEST_FAKE_UID set, every folder the test made belongs to a
// user other than the one the CLI takes itself for.
//
// Not a test file (the runner collects only *.test.ts).

const fake = Number(process.env.PENSMITH_TEST_FAKE_UID);
if (process.env.PENSMITH_TEST_FAKE_UID && Number.isInteger(fake)) process.getuid = () => fake;
