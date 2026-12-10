#!/usr/bin/env node
// scripts/export-lane.mjs — run the Export workflow's tests, with Pandoc and
// TeX required.
//
//   node scripts/export-lane.mjs          run them
//   node scripts/export-lane.mjs --list   print the test files, one per line
//
// .github/workflows/export.yml names the tests that drive real Pandoc and
// pdflatex. `npm run check` runs the same files, but each skips where its
// tool is missing, so a green check says nothing about them on a machine
// without the tools. The release workflow runs this script before it
// publishes: the tests that guard the trace-free export must pass, not skip,
// on the commit that is released.
//
// The list is read from export.yml each time, so a test added there runs at
// the next release with no second list to keep in step. Finding no list is a
// failure: zero tests would otherwise pass.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WORKFLOW = '.github/workflows/export.yml';
const REQUIRE_TOOLS = 'PENSMITH_REQUIRE_EXPORT_TOOLS';

/** What makes a missing Pandoc or pdflatex fail a test instead of skipping it. */
export const EXPORT_LANE_ENV = { [REQUIRE_TOOLS]: '1' };

/**
 * The test files export.yml runs with the tools required, in its order.
 * Throws unless exactly one step does that, it names at least one test file,
 * and every file it names exists.
 */
export function exportLaneFiles(workflowYaml) {
  const doc = parseYaml(workflowYaml);
  const jobs = doc && typeof doc === 'object' && doc.jobs && typeof doc.jobs === 'object' ? Object.values(doc.jobs) : [];
  const steps = jobs
    .flatMap((job) => (Array.isArray(job?.steps) ? job.steps : []))
    .filter((step) => String(step?.env?.[REQUIRE_TOOLS]) === '1' && typeof step.run === 'string');
  if (steps.length !== 1) {
    throw new Error(`${WORKFLOW} must have exactly one step that runs tests with ${REQUIRE_TOOLS}=1; found ${steps.length}`);
  }
  const files = steps[0].run.split(/\s+/).filter((word) => word.endsWith('.test.ts'));
  if (files.length === 0) throw new Error(`the ${REQUIRE_TOOLS}=1 step in ${WORKFLOW} names no test file`);
  const missing = files.filter((f) => !existsSync(path.join(repoRoot, f)));
  if (missing.length > 0) throw new Error(`${WORKFLOW} names test files that do not exist: ${missing.join(', ')}`);
  return files;
}

function main(argv) {
  if (argv.length > 1 || (argv.length === 1 && argv[0] !== '--list')) {
    console.error('usage: node scripts/export-lane.mjs [--list]');
    return 2;
  }
  let files;
  try {
    files = exportLaneFiles(readFileSync(path.join(repoRoot, WORKFLOW), 'utf8'));
  } catch (err) {
    console.error(`export-lane: ${err.message}`);
    return 1;
  }
  if (argv[0] === '--list') {
    console.log(files.join('\n'));
    return 0;
  }
  const run = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'run-tests.mjs'), ...files], {
    cwd: repoRoot,
    env: { ...process.env, ...EXPORT_LANE_ENV },
    stdio: 'inherit',
  });
  if (run.error) {
    console.error(`export-lane: ${run.error.message}`);
    return 1;
  }
  // Killed by a signal is a failure too, not a missing status.
  return run.status ?? 1;
}

// Only when run as a script: the workflow test imports exportLaneFiles.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
