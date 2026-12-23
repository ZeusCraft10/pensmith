// tests/third-party-notices.test.ts
//
// scripts/third-party-notices.mjs writes plugin/THIRD-PARTY-NOTICES from the
// files esbuild reports it inlined. These tests run it on a throwaway
// node_modules, so each way a package can carry its notices is checked
// without depending on what today's dependencies happen to ship.
// tests/plugin-package.test.ts checks the real bundles.

import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
type Bundle = { out: string; metafile: { inputs: Record<string, unknown> } };
const { thirdPartyNotices } = (await import(pathToFileURL(path.join(repoRoot, 'scripts', 'third-party-notices.mjs')).href)) as {
  thirdPartyNotices: (root: string, bundles: Bundle[]) => string;
};

const MIT = readFileSync(path.join(repoRoot, 'scripts', 'licenses', 'MIT.txt'), 'utf8');
const roots: string[] = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

/** A repository root with the committed licence texts and the given files under it. */
function fakeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(tmpdir(), 'pensmith-notices-'));
  roots.push(root);
  mkdirSync(path.join(root, 'scripts', 'licenses'), { recursive: true });
  for (const t of ['MIT.txt', 'Apache-2.0.txt']) {
    copyFileSync(path.join(repoRoot, 'scripts', 'licenses', t), path.join(root, 'scripts', 'licenses', t));
  }
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), text);
  }
  return root;
}

const pkgJson = (name: string, license: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ name, version: '1.0.0', license, ...extra });

/** One bundle that inlined `inputs`. */
const bundle = (...inputs: string[]): Bundle[] => [{ out: 'dist/pensmith.mjs', metafile: { inputs: Object.fromEntries(inputs.map((i) => [i, {}])) } }];

/** The notices entry of one package: from its heading to the next package's. */
function entryOf(notices: string, name: string): string {
  const start = notices.indexOf(`\n${name} 1.0.0\nLicense: `);
  assert.ok(start >= 0, `no entry for ${name}`);
  const next = notices.indexOf(`\n${'='.repeat(80)}\n`, start);
  return notices.slice(start, next < 0 ? undefined : next);
}

const count = (s: string, sub: string): number => s.split(sub).length - 1;

test('a licence file in a folder between a bundled file and its package root is carried, as well as the root one', () => {
  // undici keeps the fetch code it took from another project, under that
  // project's own MIT licence, in lib/web/fetch/ with its own LICENSE.
  const root = fakeRepo({
    'node_modules/nested/package.json': pkgJson('nested', 'MIT'),
    'node_modules/nested/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/nested/index.js': 'module.exports = 1;\n',
    'node_modules/nested/lib/vendor/LICENSE': `MIT License\n\nCopyright (c) 2002 Vendor Author\n\n${MIT}`,
    'node_modules/nested/lib/vendor/a.js': 'module.exports = 2;\n',
    // The same text again in another folder is printed once.
    'node_modules/nested/lib/other/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/nested/lib/other/b.js': 'module.exports = 3;\n',
    // A build banner is code, not a licence file.
    'node_modules/nested/lib/license_header.js': '/*! banner v__VERSION__ */\n',
  });
  const notices = thirdPartyNotices(root, bundle('node_modules/nested/index.js', 'node_modules/nested/lib/vendor/a.js', 'node_modules/nested/lib/other/b.js'));
  const entry = entryOf(notices, 'nested');
  assert.match(entry, /\nLICENSE:\n\nCopyright \(c\) 2001 Root Author\n/);
  assert.match(entry, /\nlib\/vendor\/LICENSE:\n\nMIT License\n\nCopyright \(c\) 2002 Vendor Author\n/);
  assert.equal(count(entry, 'Copyright (c) 2001 Root Author'), 1, 'a licence text found twice is printed once');
  assert.ok(!entry.includes('license_header'), 'a source file named like a licence is not one');
  assert.ok(!entry.includes('ships no licence file'), 'the package has a licence file at its root');
});

test('a folder named like a licence file contributes the files in it, and does not stop the bundle', () => {
  const root = fakeRepo({
    'node_modules/licdir/package.json': pkgJson('licdir', 'MIT'),
    'node_modules/licdir/index.js': 'module.exports = 1;\n',
    'node_modules/licdir/licenses/MIT.txt': `Copyright (c) 2003 Folder Author\n\n${MIT}`,
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/licdir/index.js')), 'licdir');
  assert.match(entry, /\nlicenses\/MIT\.txt:\n\nCopyright \(c\) 2003 Folder Author\n/);
  assert.ok(!entry.includes('ships no licence file'), 'the licences folder at the root is its licence file');
});

test("a package with no licence file carries its README's licence section, copyright line included", () => {
  // isarray 1.0.0 ships no LICENSE; its README's License section holds its
  // copyright line and the MIT text, and MIT asks that the copyright line
  // goes with every copy.
  const root = fakeRepo({
    'node_modules/readme/package.json': pkgJson('readme', 'MIT', { author: 'Readme Author' }),
    'node_modules/readme/index.js': 'module.exports = 1;\n',
    'node_modules/readme/README.md': [
      '# readme',
      '',
      'Does one thing.',
      '',
      'License',
      '-------',
      '',
      '(MIT)',
      '',
      'Copyright (c) 2013 Readme Author &lt;readme@example.org&gt;',
      '',
      MIT,
      'Contributing',
      '------------',
      '',
      'Send patches.',
      '',
    ].join('\n'),
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/readme/index.js')), 'readme');
  assert.ok(entry.includes('Copyright (c) 2013 Readme Author &lt;readme@example.org&gt;'), entry);
  assert.match(entry, /ships no licence file/);
  assert.ok(!entry.includes('Send patches'), 'only the licence section is copied');
  assert.ok(!entry.includes('Does one thing'), 'only the licence section is copied');
  // The section already holds the MIT text, so it is not repeated.
  assert.equal(count(entry, 'Permission is hereby granted'), 1);
});

test('a package with no licence file at its root gets its declared licence text and any copyright line its README gives', () => {
  const root = fakeRepo({
    'node_modules/bare/package.json': pkgJson('bare', 'MIT'),
    'node_modules/bare/index.js': 'module.exports = 1;\n',
    'node_modules/bare/README.md': '# bare\n\nDoes one thing.\n\nCopyright 2005 Only Author\n',
    // A vendored file's licence is not the package's own.
    'node_modules/bare/lib/vendor/LICENSE': `Copyright (c) 2004 Vendored Author\n\n${MIT}`,
    'node_modules/bare/lib/vendor/a.js': 'module.exports = 2;\n',
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/bare/index.js', 'node_modules/bare/lib/vendor/a.js')), 'bare');
  assert.match(entry, /ships no licence file/);
  assert.ok(entry.includes('Copyright 2005 Only Author'), entry);
  assert.ok(!entry.includes('Does one thing'));
  assert.match(entry, /\nlib\/vendor\/LICENSE:\n\nCopyright \(c\) 2004 Vendored Author\n/);
  assert.equal(count(entry, 'Permission is hereby granted'), 2, 'the vendored licence and the declared MIT text');
});

test("a package with no licence file carries the README's copyright lines outside its licence section too", () => {
  // MIT asks that the copyright line goes with every copy, wherever the README
  // puts it: here the License section names only the licence, and the holder
  // is under Authors.
  const root = fakeRepo({
    'node_modules/footer/package.json': pkgJson('footer', 'MIT'),
    'node_modules/footer/index.js': 'module.exports = 1;\n',
    'node_modules/footer/README.md': [
      '# footer',
      '',
      'Does one thing.',
      '',
      '## License',
      '',
      'MIT. Copyright (c) 2014 Section Holder',
      '',
      '## Authors',
      '',
      'Copyright (c) 2015 Footer Holder',
      '',
      'Send patches.',
      '',
    ].join('\n'),
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/footer/index.js')), 'footer');
  assert.match(entry, /ships no licence file/);
  assert.ok(entry.includes('## License\n\nMIT. Copyright (c) 2014 Section Holder'), entry);
  assert.ok(entry.includes('Copyright (c) 2015 Footer Holder'), `the copyright line under Authors is dropped:\n${entry}`);
  assert.equal(count(entry, 'Copyright (c) 2014 Section Holder'), 1, 'a copyright line the section holds is printed once');
  assert.ok(!entry.includes('Send patches'), 'only copyright lines are taken from outside the section');
  assert.equal(count(entry, 'Permission is hereby granted'), 1, 'the declared MIT text, which the section does not hold');
});

test('third-party licence and notice files are licence files, whatever their spelling', () => {
  // citty inlines scule and lists scule's licence only in
  // dist/THIRD-PARTY-LICENSES.md, beside the bundled chunk.
  const root = fakeRepo({
    'node_modules/vendoring/package.json': pkgJson('vendoring', 'MIT'),
    'node_modules/vendoring/LICENSE': `Copyright (c) 2010 Vendoring Author\n\n${MIT}`,
    'node_modules/vendoring/dist/index.mjs': 'export default 1;\n',
    'node_modules/vendoring/dist/THIRD-PARTY-LICENSES.md': `# Licenses of bundled dependencies\n\n## scule\n\nCopyright (c) 2011 Other Holder\n\n${MIT}`,
    'node_modules/vendoring/dist/_chunks/libs/scule.mjs': 'export const x = 1;\n',
    'node_modules/vendoring/dist/_chunks/third_party_notices.txt': 'Portions Copyright 2012 Underscore Holder\n',
    'node_modules/vendoring/dist/_chunks/libs/ThirdPartyNotices.txt': 'Portions Copyright 2013 Camel Holder\n',
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/vendoring/dist/index.mjs', 'node_modules/vendoring/dist/_chunks/libs/scule.mjs')), 'vendoring');
  assert.match(entry, /\nLICENSE:\n\nCopyright \(c\) 2010 Vendoring Author\n/);
  assert.match(entry, /\ndist\/THIRD-PARTY-LICENSES\.md:\n\n# Licenses of bundled dependencies\n\n## scule\n\nCopyright \(c\) 2011 Other Holder\n/);
  assert.match(entry, /\ndist\/_chunks\/third_party_notices\.txt:\n\nPortions Copyright 2012 Underscore Holder\n/);
  assert.match(entry, /\ndist\/_chunks\/libs\/ThirdPartyNotices\.txt:\n\nPortions Copyright 2013 Camel Holder\n/);
  assert.ok(!entry.includes('ships no licence file'), 'the package has its own licence file');
});

test("a third-party licences file at a package's root is not the package's own licence", () => {
  // It covers code the package took from others, so the package's own
  // declared licence is still given.
  const root = fakeRepo({
    'node_modules/onlyvendor/package.json': pkgJson('onlyvendor', 'MIT', { author: 'Onlyvendor Author' }),
    'node_modules/onlyvendor/index.js': 'module.exports = 1;\n',
    'node_modules/onlyvendor/THIRD_PARTY_LICENSES': `Copyright (c) 2016 Taken From\n\n${MIT}`,
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/onlyvendor/index.js')), 'onlyvendor');
  assert.match(entry, /\nTHIRD_PARTY_LICENSES:\n\nCopyright \(c\) 2016 Taken From\n/);
  assert.match(entry, /ships no licence file\. Its package\.json declares the MIT licence, with Onlyvendor Author as its author/);
  assert.equal(count(entry, 'Permission is hereby granted'), 2, 'the vendored licence and the declared MIT text');
});

// The name can say so anywhere: LICENSE-THIRD-PARTY starts like the package's
// own licence file, and counted as one, so the package lost its declared
// licence text and its README's copyright line. "3rd" says it as well as
// "third", and the words may be set apart by a space: a name that opens with
// one ("Third Party Notices.txt") was not read as a licence file at all.
for (const name of [
  'LICENSE-THIRD-PARTY', 'NOTICE-THIRD-PARTY.txt', 'LICENSE.third_party.md', 'licenses/ThirdParty.txt',
  'LICENSE-3RD-PARTY', 'LICENSE.3rdparty.txt', 'Third Party Notices.txt', '3rd Party Licenses.txt',
]) {
  test(`a root ${name} covers code taken from others too, not the package itself`, () => {
    const root = fakeRepo({
      'node_modules/suffixed/package.json': pkgJson('suffixed', 'MIT', { author: 'Suffixed Author' }),
      'node_modules/suffixed/index.js': 'module.exports = 1;\n',
      'node_modules/suffixed/README.md': '# suffixed\n\nDoes one thing.\n\nCopyright 2018 Suffixed Author\n',
      [`node_modules/suffixed/${name}`]: `Copyright (c) 2017 Taken From\n\n${MIT}`,
    });
    const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/suffixed/index.js')), 'suffixed');
    assert.ok(entry.includes(`\n${name}:\n\nCopyright (c) 2017 Taken From\n`), entry);
    assert.match(entry, /ships no licence file\. Its package\.json declares the MIT licence, with Suffixed Author as its author/);
    assert.ok(entry.includes('Copyright 2018 Suffixed Author'), `the README's copyright line is dropped:\n${entry}`);
    assert.equal(count(entry, 'Permission is hereby granted'), 2, 'the vendored licence and the declared MIT text');
  });
}

test("a package's own licence file beside a LICENSE-THIRD-PARTY is still its own", () => {
  const root = fakeRepo({
    'node_modules/both/package.json': pkgJson('both', 'MIT'),
    'node_modules/both/index.js': 'module.exports = 1;\n',
    'node_modules/both/LICENSE': `Copyright (c) 2019 Both Author\n\n${MIT}`,
    'node_modules/both/LICENSE-THIRD-PARTY': 'Portions Copyright 2017 Taken From\n',
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/both/index.js')), 'both');
  assert.match(entry, /\nLICENSE:\n\nCopyright \(c\) 2019 Both Author\n/);
  assert.match(entry, /\nLICENSE-THIRD-PARTY:\n\nPortions Copyright 2017 Taken From\n/);
  assert.ok(!entry.includes('ships no licence file'), 'the package has its own licence file');
  assert.equal(count(entry, 'Permission is hereby granted'), 1, 'its own MIT text, once');
});

// A package may keep a copyright notice for code it took from another project
// in a comment anywhere in a file, not only the one that opens it: undici's
// receiver.js (ws's authors) under its requires, pdf-lib's svgPath.js
// (pdfkit's author) under "use strict".

test('a run of // lines holding a copyright line, after the requires, is carried', () => {
  const run = [
    '// This code was influenced by thing released under the MIT license.',
    '// Copyright (c) 2013 Someone and contributors',
    '// Copyright (c) 2016 Another and contributors',
  ].join('\n');
  const root = fakeRepo({
    'node_modules/inner/package.json': pkgJson('inner', 'MIT'),
    'node_modules/inner/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/inner/lib/a.js': `'use strict'\n\nconst a = require('node:assert')\nconst b = require('./b')\n\n${run}\n\nclass A {}\n`,
    'node_modules/inner/lib/b.js': 'module.exports = 1;\n',
  });
  const notices = thirdPartyNotices(root, bundle('node_modules/inner/lib/a.js', 'node_modules/inner/lib/b.js'));
  const entry = entryOf(notices, 'inner');
  assert.ok(entry.includes(`\nNotice in lib/a.js:\n\n${run}\n`), entry);
  assert.ok(!entry.includes('lib/b.js'), 'a file with no notice has none');
  assert.ok(!entry.includes('class A'), 'only the comment is carried');
});

test('a // line after "use strict" holding a copyright line is carried', () => {
  const root = fakeRepo({
    'node_modules/strict/package.json': pkgJson('strict', 'MIT'),
    'node_modules/strict/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/strict/lib/path.js': '"use strict";\n// Originated from x Copyright (c) 2014 Someone\n// Updated for y by Someone Else\nexports.p = 1;\n',
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/strict/lib/path.js')), 'strict');
  assert.ok(entry.includes('\nNotice in lib/path.js:\n\n// Originated from x Copyright (c) 2014 Someone\n// Updated for y by Someone Else\n'), entry);
});

test('a block comment in the middle of a file holding a copyright line is carried whole', () => {
  const block = ['/*', ' * Adapted from other code.', ' * Copyright 2019 Someone', ' * Use of this source code is governed by a BSD-style licence.', ' */'].join('\n');
  const root = fakeRepo({
    'node_modules/middle/package.json': pkgJson('middle', 'MIT'),
    'node_modules/middle/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/middle/lib/m.js': `const x = 1;\n\n  ${block.split('\n').join('\n  ')}\nfunction f() {}\nmodule.exports = { x, f };\n`,
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/middle/lib/m.js')), 'middle');
  assert.ok(entry.includes(`\nNotice in lib/m.js:\n\n${block}\n`), entry);
});

test('comments that hold no copyright line, a copyright text inside a string, and a notice the licence file holds are not carried', () => {
  const root = fakeRepo({
    'node_modules/quiet/package.json': pkgJson('quiet', 'MIT'),
    'node_modules/quiet/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/quiet/lib/q.js': [
      "const url = 'http://example.invalid/x'; // Copyright (c) 2020 Trailing Holder",
      "const text = 'Copyright (c) 2021 Quoted Holder';",
      '// Copyright law is a long story.',
      '// TODO: ask about copyright and licences.',
      '/* Copyright (c) 2001 Root Author */',
      'module.exports = {};',
    ].join('\n'),
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/quiet/lib/q.js')), 'quiet');
  assert.ok(!entry.includes('Notice in'), entry);
  for (const holder of ['Trailing Holder', 'Quoted Holder', 'Copyright law', 'ask about copyright']) assert.ok(!entry.includes(holder), `${holder} was carried:\n${entry}`);
  assert.equal(count(entry, 'Copyright (c) 2001 Root Author'), 1, 'a notice the licence file holds is not repeated');
});

test('a comment is read after any whitespace that is not a line end, not only after spaces and tabs', () => {
  // A bundled file may start with a byte order mark, and a tool may indent a
  // comment with a no-break space or a form feed. The notice is carried all the
  // same: dropping a holder's line is not something the build says.
  const nbsp = '\u00a0';
  const files: Record<string, string> = {
    'lib/bom.js': '\ufeff// Copyright (c) 2013 Bom Holder\n// Released under the MIT licence\nmodule.exports = 1;\n',
    'lib/nbsp-line.js': `x();\n${nbsp}${nbsp}// Copyright (c) 2014 Nbsp Holder\nmodule.exports = 1;\n`,
    'lib/form-feed.js': 'x();\n\f// Copyright (c) 2015 Feed Holder\nmodule.exports = 1;\n',
    'lib/nbsp-block.js': `x();\n${nbsp}/* Copyright (c) 2016 Block Holder\n${nbsp} * Released under the MIT licence */\nmodule.exports = 1;\n`,
    'lib/nbsp-run.js': `x();\n// Copyright (c) 2017 Run Holder\n${nbsp}// Released under the MIT licence\ny();\n`,
  };
  const root = fakeRepo({
    'node_modules/blank/package.json': pkgJson('blank', 'MIT'),
    'node_modules/blank/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    ...Object.fromEntries(Object.entries(files).map(([f, text]) => [`node_modules/blank/${f}`, text])),
  });
  const entry = entryOf(thirdPartyNotices(root, bundle(...Object.keys(files).map((f) => `node_modules/blank/${f}`))), 'blank');
  assert.ok(entry.includes('\nNotice in lib/bom.js:\n\n// Copyright (c) 2013 Bom Holder\n// Released under the MIT licence\n'), entry);
  assert.ok(entry.includes('\nNotice in lib/nbsp-line.js:\n\n// Copyright (c) 2014 Nbsp Holder\n'), entry);
  assert.ok(entry.includes('\nNotice in lib/form-feed.js:\n\n// Copyright (c) 2015 Feed Holder\n'), entry);
  assert.ok(entry.includes('\nNotice in lib/nbsp-block.js:\n\n'), entry);
  assert.ok(entry.includes('Copyright (c) 2016 Block Holder') && entry.includes('Released under the MIT licence */'), entry);
  // A run of // lines goes on past a line whose indent is not spaces or tabs.
  assert.ok(entry.includes('\nNotice in lib/nbsp-run.js:\n\n// Copyright (c) 2017 Run Holder\n// Released under the MIT licence\n'), entry);
});

test('a comment mark after a line separator inside a line is not the start of a comment', () => {
  // U+2028 and U+2029 are legal inside a string literal, and the files are
  // read by their \n line ends: a `//` after one is text of a string.
  const root = fakeRepo({
    'node_modules/sep/package.json': pkgJson('sep', 'MIT'),
    'node_modules/sep/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/sep/lib/a.js': 'var s = "a\u2028// Copyright (c) 2013 Line Holder";\nmodule.exports = s;\n',
    'node_modules/sep/lib/b.js': 'var s = "b\u2029// Copyright (c) 2014 Para Holder";\nmodule.exports = s;\n',
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/sep/lib/a.js', 'node_modules/sep/lib/b.js')), 'sep');
  assert.ok(!entry.includes('Notice in'), entry);
  assert.ok(!entry.includes('Line Holder') && !entry.includes('Para Holder'), entry);
});

test('a notice in the comment that opens an indented file is carried once, and one repeated in a file is carried once', () => {
  const root = fakeRepo({
    'node_modules/once/package.json': pkgJson('once', 'MIT'),
    'node_modules/once/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/once/lib/indented.js': '\n  /* Copyright (c) 2020 Open Holder\n   * Released under the MIT licence */\nx();\n',
    'node_modules/once/lib/repeated.js': '/* Copyright (c) 2021 Twice Holder */\nx();\n/* Copyright (c) 2021 Twice Holder */\n',
  });
  const entry = entryOf(thirdPartyNotices(root, bundle('node_modules/once/lib/indented.js', 'node_modules/once/lib/repeated.js')), 'once');
  assert.equal(count(entry, 'Notice in lib/indented.js:'), 1, entry);
  assert.equal(count(entry, 'Open Holder'), 1, entry);
  assert.equal(count(entry, 'Notice in lib/repeated.js:'), 1, entry);
  assert.equal(count(entry, 'Twice Holder'), 1, entry);
});

test('the notices say that a notice may be in any comment of a bundled file, not only the top', () => {
  const root = fakeRepo({
    'node_modules/words/package.json': pkgJson('words', 'MIT'),
    'node_modules/words/LICENSE': `Copyright (c) 2001 Root Author\n\n${MIT}`,
    'node_modules/words/index.js': 'module.exports = 1;\n',
  });
  const notices = thirdPartyNotices(root, bundle('node_modules/words/index.js'));
  const opening = notices.slice(0, notices.indexOf('Packages (')).replace(/\s+/g, ' ');
  assert.ok(!/at the top of one/.test(opening), opening);
  assert.match(opening, /in a comment of one of its bundled files/);
});

test('a bundled package with no licence file and a declared licence with no text in scripts/licenses/ stops the bundle', () => {
  const root = fakeRepo({
    'node_modules/wtfpl-pkg/package.json': pkgJson('wtfpl-pkg', 'WTFPL'),
    'node_modules/wtfpl-pkg/index.js': 'module.exports = 1;\n',
    'node_modules/wtfpl-pkg/README.md': '# wtfpl-pkg\n\n## License\n\nWTFPL, Copyright 2006 Someone\n',
  });
  assert.throws(
    () => thirdPartyNotices(root, bundle('node_modules/wtfpl-pkg/index.js')),
    (err: Error) => {
      assert.match(err.message, /wtfpl-pkg@1\.0\.0/);
      assert.match(err.message, /"WTFPL"/);
      assert.match(err.message, /scripts\/licenses\//);
      return true;
    },
  );
});
