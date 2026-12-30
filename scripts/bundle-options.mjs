// scripts/bundle-options.mjs — the esbuild options the plugin bundles are
// built with (scripts/bundle.mjs), shared with the tests that build one again:
// to check the bundles' third-party notices against the packages esbuild
// inlines, and to check that the guard the plugin ships is what its source
// builds today.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ESM output has no require/__dirname/__filename. Bundled CommonJS packages
// still reference them, so give the bundle real ones under private names and
// point the free identifiers at them (esbuild `define` only rewrites unbound
// references, so modules that declare their own __dirname are unaffected).
const ESM_SHIMS = [
  "import { createRequire as __pensmithCreateRequire } from 'node:module';",
  "import { fileURLToPath as __pensmithFileURLToPath } from 'node:url';",
  "import { dirname as __pensmithDirname } from 'node:path';",
  'const require = __pensmithCreateRequire(import.meta.url);',
  'const __pensmithFilename = __pensmithFileURLToPath(import.meta.url);',
  'const __pensmithDirnameValue = __pensmithDirname(__pensmithFilename);',
].join('\n');

// pdf-parse picks its pdf.js build with a template-literal require, which
// would make esbuild inline all four bundled pdf.js versions (about 11 MB).
// pensmith always uses the library default, so pin that one.
const PDF_JS_DEFAULT = 'v1.10.100';
const pdfParsePin = {
  name: 'pin-pdf-parse-pdfjs',
  setup(b) {
    b.onLoad({ filter: /[\\/]pdf-parse[\\/]lib[\\/]pdf-parse\.js$/ }, (args) => {
      const src = readFileSync(args.path, 'utf8');
      const dynamic = 'require(`./pdf.js/${options.version}/build/pdf.js`)';
      if (!src.includes(dynamic) || !src.includes(`version: '${PDF_JS_DEFAULT}'`)) {
        throw new Error(`pdf-parse changed shape; update the pdf.js pin in scripts/bundle-options.mjs (${args.path})`);
      }
      return { contents: src.replace(dynamic, `require('./pdf.js/${PDF_JS_DEFAULT}/build/pdf.js')`), loader: 'js' };
    });
  },
};

// Node prints a DEP0005 warning for every `new Buffer()` called from outside
// node_modules, and in the bundle nothing is under node_modules any more. Each
// patch rewrites one bundled package's calls to the Buffer.from / Buffer.alloc
// call with the same result. Every edit must match exactly once, so a package
// that changes shape fails the bundle instead of silently warning again.
const BUFFER_PATCHES = [
  {
    // pdf.js copies typed arrays it posts to its in-process worker with
    // `new value.constructor(...)`. pdf-parse hands it a Buffer, so that is
    // `new Buffer(buffer)` on every PDF parse. Buffer.from(buffer) copies, like
    // the constructor did; Buffer.from(arrayBuffer, offset, length) shares the
    // memory, like the three-argument constructor did.
    file: /[\\/]pdf-parse[\\/]lib[\\/]pdf\.js[\\/]v1\.10\.100[\\/]build[\\/]pdf\.js$/,
    edits: [
      [
        'result = new value.constructor(buffer, value.byteOffset, value.byteLength);',
        'result = Buffer.isBuffer(value) ? Buffer.from(buffer, value.byteOffset, value.byteLength) : new value.constructor(buffer, value.byteOffset, value.byteLength);',
      ],
      ['result = new value.constructor(value);', 'result = Buffer.isBuffer(value) ? Buffer.from(value) : new value.constructor(value);'],
      // Node < 8 fallback; a Uint8Array copy either way.
      ['input = new Buffer(literals);', 'input = Buffer.from(literals);'],
    ],
  },
  {
    // Fallbacks for runtimes without Buffer.from / Buffer.alloc.
    file: /[\\/]jszip[\\/]lib[\\/]nodejsUtils\.js$/,
    edits: [
      ['return new Buffer(data, encoding);', 'return Buffer.from(data, encoding);'],
      ['var buf = new Buffer(size);', 'var buf = Buffer.alloc(size);'],
    ],
  },
  {
    // URL percent-encoding; every argument is a string or a byte array.
    file: /[\\/]whatwg-url[\\/]lib[\\/]url-state-machine\.js$/,
    edits: [
      ['const buf = new Buffer(c);', 'const buf = Buffer.from(c);'],
      ['const input = new Buffer(str);', 'const input = Buffer.from(str);'],
      ['return new Buffer(output).toString();', 'return Buffer.from(output).toString();'],
      ['const buffer = new Buffer(this.buffer);', 'const buffer = Buffer.from(this.buffer);'],
    ],
  },
];
// citation-js's core fetches a URL input itself, through these two packages:
// outside bin/lib/http.ts, so with no SSRF check, offline mode or cassettes.
// bin/lib/citations.ts drops that input and names every input's type; the
// bundle carries a stub in their place that refuses, so no fetch code from
// citation-js ships at all.
const REFUSE = "'pensmith does not fetch through citation-js: every request goes through its own HTTP module'";
const CITATION_FETCH_STUBS = {
  // A function that fetches when called, with a Headers class on it.
  'sync-fetch': `function syncFetch() { throw new Error(${REFUSE}); }\nsyncFetch.Headers = class Headers {};\nmodule.exports = syncFetch;\n`,
  // A factory, called when the core loads, that returns { fetch, Headers }.
  'fetch-ponyfill': `module.exports = function () { return { fetch() { return Promise.reject(new Error(${REFUSE})); }, Headers: class Headers {} }; };\n`,
};
// The packages stubbed, matched by exact name.
const NO_CITATION_FETCH = new RegExp(`^(?:${Object.keys(CITATION_FETCH_STUBS).join('|')})$`);
const noCitationFetch = {
  name: 'no-citation-fetch',
  setup(b) {
    b.onResolve({ filter: NO_CITATION_FETCH }, (args) => ({ path: args.path, namespace: 'no-citation-fetch' }));
    b.onLoad({ filter: /.*/, namespace: 'no-citation-fetch' }, (args) => ({ contents: CITATION_FETCH_STUBS[args.path], loader: 'js' }));
  },
};
const noBufferConstructor = {
  name: 'no-buffer-constructor',
  setup(b) {
    for (const patch of BUFFER_PATCHES) {
      b.onLoad({ filter: patch.file }, (args) => {
        let src = readFileSync(args.path, 'utf8');
        for (const [from, to] of patch.edits) {
          if (src.split(from).length !== 2) {
            throw new Error(`${args.path} changed shape; update BUFFER_PATCHES in scripts/bundle-options.mjs (${from})`);
          }
          src = src.replace(from, to);
        }
        // Checked per file as well as on the whole bundle: minifying prints a
        // zero-argument `new Buffer()` as `new Buffer`, which the bundle-wide
        // check below cannot see.
        if (src.includes('new Buffer(')) {
          throw new Error(`${args.path} still calls new Buffer(); add it to BUFFER_PATCHES in scripts/bundle-options.mjs`);
        }
        return { contents: src, loader: 'js' };
      });
    }
  },
};

export const BUILD_OPTIONS = {
  absWorkingDir: repoRoot,
  bundle: true,
  // Every release commits the payload to the release branch, so keep it small.
  // keepNames keeps function and class names (and so stack traces) readable.
  // legalComments keeps, at the end of each bundle, the few comments packages
  // mark as legal; every inlined package's licence is in THIRD-PARTY-NOTICES
  // (third-party-notices.mjs).
  minify: true,
  keepNames: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  charset: 'utf8',
  legalComments: 'eof',
  write: false,
  // third-party-notices.mjs reads the inputs.
  metafile: true,
  logLevel: 'warning',
  // Should a dependency require Node's deprecated punycode core module (old
  // whatwg-url/tr46 did, under citation-js's fetch, now stubbed out), bundle
  // the userland package of the same API instead: no DEP0040 on every run.
  alias: { punycode: 'punycode/' },
  define: { __dirname: '__pensmithDirnameValue', __filename: '__pensmithFilename' },
  banner: { js: ESM_SHIMS },
  plugins: [pdfParsePin, noBufferConstructor, noCitationFetch],
};

/**
 * What changes for a bundle that ships readable (`readable` in
 * scripts/release-tree.mjs): no minifying, and the CommonJS shims only where
 * it inlines a CommonJS package that needs them (`commonjs` there). esbuild
 * drops comments either way, so the header says where the commented source is.
 */
function readableOptions({ entry, commonjs }) {
  const header = `// Built from ${entry} in pensmith's source. Not minified, so that it can be read as shipped.`;
  return {
    minify: false,
    keepNames: false,
    ...(commonjs ? {} : { define: {} }),
    banner: { js: commonjs ? `${header}\n${ESM_SHIMS}` : header },
  };
}

/**
 * The session-start hook takes yaml's ES module build: Node is given its
 * CommonJS one, which esbuild can only inline whole, writer and all, and the
 * hook runs at the start of every session.
 */
function hookOptions({ entry }) {
  if (entry !== 'hooks/session-start.ts') return {};
  return { alias: { ...BUILD_OPTIONS.alias, yaml: path.join(repoRoot, 'node_modules/yaml/browser/index.js') } };
}

/** The options one entry `b` of BUNDLES (scripts/release-tree.mjs) is built with. The caller adds `outfile`. */
export function bundleOptions(b) {
  return { ...BUILD_OPTIONS, ...hookOptions(b), ...(b.readable ? readableOptions(b) : {}), entryPoints: [b.entry] };
}
