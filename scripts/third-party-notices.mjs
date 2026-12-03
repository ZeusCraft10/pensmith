// scripts/third-party-notices.mjs — the licence notices of every package
// esbuild inlines into the plugin bundles.
//
// The bundles carry other people's code, and their licences ask that each
// copy carries their notices: MIT and BSD the copyright and permission text,
// Apache-2.0 the licence itself and the attribution notices. esbuild keeps
// only the comments a package marks as legal (`/*!`, @license, @preserve),
// which few packages do, so scripts/bundle.mjs writes THIRD-PARTY-NOTICES
// next to the bundles from esbuild's own list of the files it read. For each
// package that list touches, it holds the package's licence and notice
// files, and any copyright or licence comment that opens one of its bundled
// files and is not already in them (pdf.js, inside pdf-parse, is Mozilla's
// Apache-2.0 code with only such a header). A package that ships no licence
// file is listed with the licence its package.json declares, followed by
// that licence's text from scripts/licenses/; a licence with no text there
// stops the build, so a new dependency is never shipped without its notice.

import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

/** The payload path of the notices file. */
export const NOTICES_FILE = 'THIRD-PARTY-NOTICES';

const LICENCE_FILE = /^(licen[cs]e|copying|notice)/i;
const RULE = '='.repeat(80);
const THIN_RULE = '-'.repeat(80);

const licenceText = (repoRoot, spdx) => readFileSync(path.join(repoRoot, 'scripts', 'licenses', `${spdx}.txt`), 'utf8');

/** Text with LF line ends and no trailing blank lines. */
const tidy = (s) => s.replace(/\r\n?/g, '\n').replace(/\s+$/, '');

/** Letters and digits only, lower-cased: for "is this notice already in that file". */
const bare = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');

/**
 * The package directory a bundled input belongs to, relative to the build's
 * working directory, or null for a file of pensmith's own (or a stub).
 * `node_modules/a/node_modules/@s/b/lib/x.js` belongs to `node_modules/a/node_modules/@s/b`.
 */
export function packageDirOf(input) {
  const at = input.lastIndexOf('node_modules/');
  if (at < 0 || input.includes(':')) return null;
  const parts = input.slice(at + 'node_modules/'.length).split('/');
  const name = parts[0].startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  return `${input.slice(0, at)}node_modules/${name}`;
}

/** The comment that opens a source file (after a shebang or "use strict"), when it is about copyright or a licence. */
function headerNotice(src) {
  const m = /^(?:#![^\n]*\n)?\s*(?:(['"])use strict\1;?\s*)?(\/\*[\s\S]*?\*\/)/.exec(src);
  if (!m || !/copyright|licen[cs]e/i.test(m[2])) return null;
  return tidy(m[2]);
}

/**
 * THIRD-PARTY-NOTICES for `bundles`, each `{ out, metafile }` with the
 * esbuild metafile of the bundle written to payload path `out`.
 */
export function thirdPartyNotices(repoRoot, bundles) {
  /** package dir → { inputs, outs } */
  const found = new Map();
  for (const { out, metafile } of bundles) {
    for (const input of Object.keys(metafile.inputs)) {
      const dir = packageDirOf(input);
      if (dir === null) continue;
      const entry = found.get(dir) ?? { inputs: new Set(), outs: new Set() };
      entry.inputs.add(input);
      entry.outs.add(out);
      found.set(dir, entry);
    }
  }

  const packages = [...found].map(([dir, { inputs, outs }]) => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, dir, 'package.json'), 'utf8'));
    const files = readdirSync(path.join(repoRoot, dir)).filter((f) => LICENCE_FILE.test(f)).sort();
    const texts = files.map((f) => ({ file: f, text: tidy(readFileSync(path.join(repoRoot, dir, f), 'utf8')) }));
    const inFiles = bare(texts.map((t) => t.text).join('\n'));
    const headers = [];
    for (const input of [...inputs].sort()) {
      if (!/\.[cm]?js$/.test(input)) continue;
      const notice = headerNotice(readFileSync(path.join(repoRoot, input), 'utf8'));
      if (notice === null || inFiles.includes(bare(notice)) || headers.some((h) => h.notice === notice)) continue;
      headers.push({ input: path.posix.relative(dir, input), notice });
    }
    const declared = typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? null);
    if (texts.length === 0) {
      let fallback;
      try {
        fallback = licenceText(repoRoot, declared);
      } catch {
        throw new Error(
          `${pkg.name}@${pkg.version} (${dir}) is bundled, ships no licence file and declares "${declared}", ` +
            `which has no text in scripts/licenses/: add it there before bundling the package`,
        );
      }
      texts.push({ file: null, text: tidy(fallback) });
    }
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
    const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    return { name: pkg.name, version: pkg.version, declared, author, repository, outs: [...outs].sort(), texts, headers };
  });
  packages.sort((a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name < b.name ? -1 : 1));

  const lines = [
    'THIRD-PARTY NOTICES',
    '',
    "pensmith's plugin bundles, dist/pensmith.mjs and dist/hook.mjs, contain code",
    'from the npm packages listed below, each under its own licence. Each entry',
    'gives the licence its package.json declares, the bundles that hold it, its',
    'licence and notice files, and any copyright or licence notice printed at the',
    'top of one of its bundled files that those files do not already hold.',
    "pensmith's own licence, the GNU AGPL version 3 or later, is in LICENSE.",
    '',
    `Packages (${packages.length}):`,
    ...packages.map((p) => `  ${p.name} ${p.version}: ${p.declared}`),
  ];
  let apacheCited = false;
  let apacheIncluded = false;
  for (const p of packages) {
    lines.push('', RULE, `${p.name} ${p.version}`, `License: ${p.declared}`, `Bundled in: ${p.outs.join(', ')}`, THIN_RULE);
    for (const { file, text } of p.texts) {
      if (file === null) {
        lines.push(
          '',
          `The package ships no licence file. Its package.json declares the ${p.declared} licence` +
            `${p.author ? `, with ${p.author} as its author` : ''}${p.repository ? `, and its source is at ${p.repository}` : ''}.`,
          `The ${p.declared} licence reads:`,
        );
      } else {
        lines.push('', `${file}:`);
      }
      lines.push('', text);
      if (/TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/.test(text)) apacheIncluded = true;
      if (/Apache License|Apache 2\.0/i.test(text)) apacheCited = true;
    }
    for (const { input, notice } of p.headers) {
      lines.push('', `Notice at the top of ${input}:`, '', notice);
      if (/Apache License|Apache 2\.0/i.test(notice)) apacheCited = true;
    }
  }
  if (apacheCited && !apacheIncluded) {
    lines.push('', RULE, 'The Apache License, Version 2.0, which notices above refer to', THIN_RULE, '', tidy(licenceText(repoRoot, 'Apache-2.0')));
  }
  return `${lines.join('\n')}\n`;
}
