// bin/cli/doctor.ts
//
// D-13: doctor verb — calls runDoctor() and dispatches to render fn based on --json.
// D-15: exits 0 unless any probe severity is FAIL (then exits 1).
// D-16: human-first prose render; --json emits ProbeReport (D-18 locked shape).
// D-19: read-only. It changes no file of the paper and writes only the session
// log (the paper's .paper/SESSION.log, or the global log when there is no paper);
// `--dry-run` says so (bin/lib/dry-run.ts).

import { defineCommand } from 'citty';
import { runDoctor } from '../lib/doctor/probes.js';
import { renderTty, renderJson } from '../lib/doctor/render.js';

export const doctorCommand = defineCommand({
  meta: { name: 'doctor', description: 'Ecosystem self-check.' },
  args: {
    json: { type: 'boolean', description: 'Emit JSON instead of TTY output.' },
  },
  async run({ args }) {
    const results = await runDoctor();
    const output = args.json ? renderJson(results) : renderTty(results);
    process.stdout.write(output + '\n');
    const failed = Object.values(results).some((r) => r.severity === 'FAIL');
    if (failed) process.exit(1);
  },
});
