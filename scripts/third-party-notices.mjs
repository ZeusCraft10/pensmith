// scripts/third-party-notices.mjs — the licence notices of every package
// esbuild inlines into the plugin bundles.
//
// The bundles carry other people's code, and their licences ask that each
// copy carries their notices: MIT and BSD the copyright and permission text,
// Apache-2.0 the licence itself and the attribution notices. esbuild keeps
// only the comments a package marks as legal (`/*!`, @license, @preserve),
// which few packages do, so scripts/bundle.mjs writes THIRD-PARTY-NOTICES
// next to the bundles from esbuild's own list of the files it read. For each
// package that list touches, it holds:
// - the licence, copying and notice files in the package root and in every
//   folder between a bundled file and that root (undici keeps the fetch code
//   it took from another project under that project's LICENSE, in
//   lib/web/fetch/), third-party licence and notice files among them (citty
//   lists the scule code it inlines in dist/THIRD-PARTY-LICENSES.md);
// - any copyright or licence comment that opens one of its bundled files, and
//   any other comment of one that holds a copyright line, when the licence
//   files above do not already hold it (pdf.js, inside pdf-parse, is
//   Mozilla's Apache-2.0 code with only such a header; undici keeps the
//   copyright lines of the ws code it took in `//` lines under its requires,
//   and pdf-lib those of pdfkit's under "use strict");
// - for a package with no licence file of its own at its root, the licence
//   its package.json declares, its README's licence section and every
//   copyright line it gives (isarray 1.0.0 names its copyright holder only
//   there), and that licence's text from scripts/licenses/ when the README
//   does not already hold it. A declared licence with no text there stops
//   the build, so a new dependency is never shipped without its notice.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

/** The payload path of the notices file. */
export const NOTICES_FILE = 'THIRD-PARTY-NOTICES';

// A licence file whose path in the package says "third party" or "3rd party"
// anywhere, the words joined or set apart by a hyphen, an underscore or a
// space (`THIRD-PARTY-LICENSES.md`, `LICENSE-3RD-PARTY`, `Third Party
// Notices.txt`, `licenses/ThirdParty.txt`), lists the licences of code the
// package took from others. At the package root it is not the package's own
// licence.
const ABOUT_THIRD_PARTY = /(third|3rd)[-_ ]?party/i;
// The names of licence files. One that starts with the third-party words is
// found by the same spelling that keeps it from being the package's own.
const LICENCE_FILE = new RegExp(`^(licen[cs]e|copying|notice|${ABOUT_THIRD_PARTY.source}[-_ ]?(licen[cs]e|notice))`, 'i');
// A source file named like one, such as jszip's lib/license_header.js, is a
// build banner, not a licence file.
const SOURCE_FILE = /\.[cm]?[jt]sx?$/i;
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

// A line that gives a copyright: "Copyright (c) 2013 …", "Copyright © …", "Copyright 2019 …".
const COPYRIGHT_LINE = /copyright\s*(\(c\)|©|\d{4})/i;

/**
 * The comments of a source file that carry a copyright or licence notice, each
 * as written (comment marks and all), in file order:
 * - the comment that opens it (after a shebang or "use strict"), when it is
 *   about copyright or a licence;
 * - every other block comment, and every run of consecutive `//` lines, that
 *   holds a copyright line.
 * A comment is read only where it starts a line (after spaces), so a `//`
 * inside a string or a URL is never taken for one. A notice kept in any other
 * position is left to the check in tests/plugin-package.test.ts, which reads
 * the bundled files without this reading.
 */
export function copyrightNotices(src) {
  const notices = [];
  const add = (text) => {
    if (!notices.includes(text)) notices.push(text);
  };
  const opening = /^(?:#![^\n]*\n)?\s*(?:(['"])use strict\1;?\s*)?(\/\*[\s\S]*?\*\/)/.exec(src);
  if (opening && /copyright|licen[cs]e/i.test(opening[2])) add(tidy(opening[2]));

  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; ) {
    const line = lines[i].trimStart();
    if (line.startsWith('/*')) {
      // Up to the first "*/" after the opening mark, with the indent of the
      // mark taken off the lines after it; a mark that is never closed is
      // not a comment.
      const indent = lines[i].slice(0, lines[i].length - line.length);
      let end = i;
      let text = line;
      let close = text.indexOf('*/', 2);
      while (close < 0 && ++end < lines.length) {
        text += `\n${lines[end].startsWith(indent) ? lines[end].slice(indent.length) : lines[end]}`;
        close = text.indexOf('*/', 2);
      }
      if (close < 0) {
        i++;
        continue;
      }
      const comment = text.slice(0, close + 2);
      if (COPYRIGHT_LINE.test(comment)) add(tidy(comment));
      i = end + 1;
    } else if (line.startsWith('//')) {
      const run = [];
      for (; i < lines.length && lines[i].trimStart().startsWith('//'); i++) run.push(lines[i].trim());
      if (run.some((l) => COPYRIGHT_LINE.test(l))) add(run.join('\n'));
    } else {
      i++;
    }
  }
  return notices;
}

/**
 * The licence files that cover a package's bundled `inputs`: those in its
 * root `dir` and in each folder between an input and the root, as paths
 * relative to `dir`, root ones first. A folder named like a licence file
 * (`licenses/`) stands for the files in it. Texts found twice are kept once.
 * `own` marks the package's own licence: at its root, and not a third-party one.
 */
function licenceFiles(repoRoot, dir, inputs) {
  const folders = new Set();
  for (const input of inputs) {
    for (let d = path.posix.dirname(input); !folders.has(d); d = path.posix.dirname(d)) {
      folders.add(d);
      if (d === dir || !d.startsWith(`${dir}/`)) break;
    }
  }
  const found = [];
  for (const folder of folders) {
    for (const name of readdirSync(path.join(repoRoot, folder))) {
      if (!LICENCE_FILE.test(name) || SOURCE_FILE.test(name)) continue;
      const at = path.posix.join(folder, name);
      const files = statSync(path.join(repoRoot, at)).isDirectory()
        ? readdirSync(path.join(repoRoot, at)).map((f) => path.posix.join(at, f))
        : [at];
      for (const f of files) {
        if (statSync(path.join(repoRoot, f)).isFile()) {
          const rel = path.posix.relative(dir, f);
          found.push({ rel, own: folder === dir && !ABOUT_THIRD_PARTY.test(rel) });
        }
      }
    }
  }
  found.sort((a, b) => a.rel.split('/').length - b.rel.split('/').length || (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const texts = [];
  for (const { rel, own } of found) {
    const text = tidy(readFileSync(path.join(repoRoot, dir, rel), 'utf8'));
    if (!texts.some((t) => t.text === text)) texts.push({ heading: `${rel}:`, text, own });
  }
  return texts;
}

/** A markdown heading at `lines[i]`: its level and text, or null. */
function headingAt(lines, i) {
  const atx = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]);
  if (atx) return { level: atx[1].length, text: atx[2] };
  const underline = /^ {0,3}(=+|-+)\s*$/.exec(lines[i + 1] ?? '');
  if (underline && lines[i].trim() !== '' && !/^ {0,3}(=+|-+)\s*$/.test(lines[i])) {
    return { level: underline[1][0] === '=' ? 1 : 2, text: lines[i].trim(), setext: true };
  }
  return null;
}

/**
 * What a package's README says about its licence: the section headed
 * "License" (or "Copyright"), and every line naming a copyright that the
 * section does not hold (MIT asks that the holder's line goes with every
 * copy, and a README may put it under another heading).
 */
function readmeLicence(repoRoot, dir) {
  const readme = readdirSync(path.join(repoRoot, dir)).find((f) => /^readme/i.test(f));
  if (readme === undefined) return [];
  const lines = tidy(readFileSync(path.join(repoRoot, dir, readme), 'utf8')).split('\n');
  let section = null;
  for (let i = 0; i < lines.length; i++) {
    const h = headingAt(lines, i);
    if (h === null || !/licen[cs]e|copyright/i.test(h.text)) continue;
    let end = i + (h.setext ? 2 : 1);
    for (; end < lines.length; end++) {
      const next = headingAt(lines, end);
      if (next !== null && next.level <= h.level) break;
    }
    section = tidy(lines.slice(i, end).join('\n'));
    break;
  }
  const out = [];
  let copyrights = [...new Set(lines.filter((l) => /\bcopyright\b|©/i.test(l)).map((l) => l.trim()))];
  if (section !== null) {
    out.push({ heading: `The licence section of ${readme}:`, text: section });
    const inSection = bare(section);
    copyrights = copyrights.filter((l) => !inSection.includes(bare(l)));
  }
  if (copyrights.length > 0) {
    out.push({ heading: `The ${section === null ? '' : 'other '}copyright lines of ${readme}:`, text: copyrights.join('\n') });
  }
  return out;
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
    const texts = licenceFiles(repoRoot, dir, inputs);
    const inFiles = bare(texts.map((t) => t.text).join('\n'));
    const comments = [];
    for (const input of [...inputs].sort()) {
      if (!/\.[cm]?js$/.test(input)) continue;
      for (const notice of copyrightNotices(readFileSync(path.join(repoRoot, input), 'utf8'))) {
        if (inFiles.includes(bare(notice)) || comments.some((c) => c.notice === notice)) continue;
        comments.push({ input: path.posix.relative(dir, input), notice });
      }
    }
    const declared = typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? null);
    const author = typeof pkg.author === 'string' ? pkg.author : pkg.author?.name;
    const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
    let note = null;
    if (!texts.some((t) => t.own)) {
      // No licence of its own: what the package says about it elsewhere, then the declared licence's text.
      let fallback;
      try {
        fallback = tidy(licenceText(repoRoot, declared));
      } catch {
        throw new Error(
          `${pkg.name}@${pkg.version} (${dir}) is bundled, ships no licence file and declares "${declared}", ` +
            `which has no text in scripts/licenses/: add it there before bundling the package`,
        );
      }
      note =
        `The package ships no licence file. Its package.json declares the ${declared} licence` +
        `${author ? `, with ${author} as its author` : ''}${repository ? `, and its source is at ${repository}` : ''}.`;
      // The licence files found are a vendored part's, not the package's own.
      const readme = readmeLicence(repoRoot, dir);
      texts.unshift(...readme);
      if (!bare(readme.map((t) => t.text).join('\n')).includes(bare(fallback))) {
        texts.push({ heading: `The ${declared} licence reads:`, text: fallback });
      }
    }
    return { name: pkg.name, version: pkg.version, declared, outs: [...outs].sort(), note, texts, comments };
  });
  packages.sort((a, b) => (a.name === b.name ? a.version.localeCompare(b.version) : a.name < b.name ? -1 : 1));

  const outs = [...new Set(bundles.map((b) => b.out))].join(' and ');
  const lines = [
    'THIRD-PARTY NOTICES',
    '',
    `pensmith's plugin bundles, ${outs}, contain code`,
    'from the npm packages listed below, each under its own licence. Each entry',
    'gives the licence its package.json declares, the bundles that hold it, the',
    'licence and notice files that cover its bundled code (named by their path in',
    'the package), and any copyright or licence notice in a comment of one of its',
    'bundled files that those files do not already hold.',
    "pensmith's own licence, the GNU AGPL version 3 or later, is in LICENSE.",
    '',
    `Packages (${packages.length}):`,
    ...packages.map((p) => `  ${p.name} ${p.version}: ${p.declared}`),
  ];
  for (const p of packages) {
    lines.push('', RULE, `${p.name} ${p.version}`, `License: ${p.declared}`, `Bundled in: ${p.outs.join(', ')}`, THIN_RULE);
    if (p.note !== null) lines.push('', p.note);
    for (const { heading, text } of p.texts) lines.push('', heading, '', text);
    for (const { input, notice } of p.comments) lines.push('', `Notice in ${input}:`, '', notice);
  }
  // The Apache licence itself, when a text or notice cites it and no licence text above holds it.
  const licenceTexts = packages.flatMap((p) => p.texts.map((t) => t.text));
  const commentTexts = packages.flatMap((p) => p.comments.map((c) => c.notice));
  if (
    [...licenceTexts, ...commentTexts].some((t) => /Apache License|Apache 2\.0/i.test(t)) &&
    !licenceTexts.some((t) => /TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION/.test(t))
  ) {
    lines.push('', RULE, 'The Apache License, Version 2.0, which notices above refer to', THIN_RULE, '', tidy(licenceText(repoRoot, 'Apache-2.0')));
  }
  return `${lines.join('\n')}\n`;
}
