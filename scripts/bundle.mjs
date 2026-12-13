#!/usr/bin/env node
// scripts/bundle.mjs — build the plugin payload: write plugin/dist/* and copy
// the runtime assets into plugin/.
//
// The plugin is installed by copying plugin/ as-is: Claude Code never runs
// npm install for it, so the CLI and the hooks are esbuild bundles with every
// dependency inlined, and the runtime assets the CLI reads (prompt templates,
// CSL styles, presets, reference copy) are copied next to them. Everything
// written here is generated and gitignored: `npm run check` and CI rebuild it
// before the tests, and a release publishes it on the release branch (see
// scripts/release.mjs). Edit the sources, then re-run this script.

import { build } from 'esbuild';
import { chmodSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILD_OPTIONS, readableOptions } from './bundle-options.mjs';
import { ASSET_DIRS, ASSET_FILES, BUILT_FILES, BUNDLES, filesUnder } from './release-tree.mjs';
import { NOTICES_FILE, thirdPartyNotices } from './third-party-notices.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginDir = path.join(repoRoot, 'plugin');

/** Every generated file: payload-relative path → contents. */
async function generate() {
  const files = new Map();
  const built = [];
  for (const b of BUNDLES) {
    const options = b.readable ? { ...BUILD_OPTIONS, ...readableOptions(b.entry) } : BUILD_OPTIONS;
    const result = await build({ ...options, entryPoints: [b.entry], outfile: path.join(pluginDir, b.out) });
    const [output] = result.outputFiles;
    if (output.text.includes('new Buffer(')) {
      throw new Error(`${b.out} calls new Buffer(), which prints DEP0005 for users; patch it in BUFFER_PATCHES in scripts/bundle-options.mjs`);
    }
    files.set(b.out, Buffer.from(output.contents));
    built.push({ out: b.out, metafile: result.metafile });
  }
  // The licences of the packages esbuild inlined, read from what it reports it read.
  files.set(NOTICES_FILE, Buffer.from(thirdPartyNotices(repoRoot, built)));
  for (const dir of ASSET_DIRS) {
    for (const rel of filesUnder(path.join(repoRoot, dir))) {
      files.set(path.posix.join(dir, rel), readFileSync(path.join(repoRoot, dir, rel)));
    }
  }
  for (const f of ASSET_FILES) files.set(f, readFileSync(path.join(repoRoot, f)));
  return files;
}

const files = await generate();

// Everything under these payload paths is generated. Clear them only once the
// build has succeeded, so files whose source is gone are dropped, then write
// the fresh set.
for (const top of new Set([...BUILT_FILES.map((f) => f.split('/')[0]), ...ASSET_DIRS, ...ASSET_FILES])) {
  rmSync(path.join(pluginDir, top), { recursive: true, force: true });
}
for (const [rel, contents] of files) {
  const p = path.join(pluginDir, rel);
  mkdirSync(path.dirname(p), { recursive: true });
  writeFileSync(p, contents);
}
for (const b of BUNDLES) {
  if (b.executable && process.platform !== 'win32') chmodSync(path.join(pluginDir, b.out), 0o755);
}
const sizes = BUNDLES.map((b) => `${b.out} ${(statSync(path.join(pluginDir, b.out)).size / 1024 / 1024).toFixed(1)} MB`);
console.log(`bundled ${sizes.join(', ')}; wrote ${NOTICES_FILE}; copied ${files.size - BUILT_FILES.length} asset files`);
