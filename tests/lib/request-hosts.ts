// tests/lib/request-hosts.ts — the hosts the engine's code names in a request.
//
// Every request goes through bin/lib/http.ts, and a module that asks a
// registry or a service writes that service's address as an https:// string.
// So the hosts are read from the code: the host of each https:// address a
// string in bin/ or hooks/ starts with, and the agencies' metadata services
// that doi.org may redirect a lookup to. The hosts no list can name are not
// here: the page `pensmith add <url>` is given, the publisher of an
// open-access PDF, and a model endpoint the user configures. Not a test file
// (the runner collects only *.test.ts).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENCY_METADATA_HOSTS } from '../../bin/lib/sources/doi-content.js';
import { filesUnder } from './files.js';

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

/** Hosts the code writes as an https:// address and sends nothing to, each with what it is there for. */
export const NAMED_NOT_REQUESTED: ReadonlyMap<string, string> = new Map([
  ['dx.doi.org', 'an old spelling of doi.org, taken off a DOI that is typed as a link'],
  ['duckduckgo.com', 'the address a DuckDuckGo result link is read against'],
]);

/** Each host the code names in a request, mapped to the files that name it (repo-relative). */
export function requestHosts(): Map<string, string[]> {
  const hosts = new Map<string, string[]>();
  const add = (host: string, file: string): void => {
    if (NAMED_NOT_REQUESTED.has(host)) return;
    const files = hosts.get(host) ?? [];
    if (!files.includes(file)) files.push(file);
    hosts.set(host, files);
  };
  for (const dir of ['bin', 'hooks']) {
    for (const file of filesUnder(path.join(repoRoot, dir), { keep: (n) => n.endsWith('.ts') })) {
      const code = readFileSync(file, 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .replace(/\s\/\/ .*$/gm, '');
      for (const m of code.matchAll(/['"`]https:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) {
        add(m[1]!.toLowerCase(), path.relative(repoRoot, file).split(path.sep).join('/'));
      }
    }
  }
  for (const host of AGENCY_METADATA_HOSTS) add(host, 'bin/lib/sources/doi-content.ts');
  return hosts;
}
