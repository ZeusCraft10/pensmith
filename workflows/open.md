# pensmith open

> Record a paper from the global registry as the active one, by name. No
> other verb reads that pointer yet: each works on the paper in the current
> folder, so `cd` to the folder `open` prints.

<capability_check>
required:
  - (none required)

degrade_if_missing:
  - (no degradation needed — `pensmith open` reads the global registry index and writes the active-paper pointer through the atomic-write chokepoint)
</capability_check>

## Overview

`pensmith open <name>` is the second library verb (list / **open** / sketch /
add). It looks the named paper up in the global registry
(`pensmithDataDir()/library/index.json`) and, if the paper exists and its
`folderPath` is still present on disk, writes the active-paper pointer at
`pensmithDataDir()/active.json`. Nothing reads that pointer yet; every verb
still works on the paper in the current folder.

The implementation lives in `bin/cli/open.ts` (`openCommand`) delegating to
`bin/lib/global-library.ts` (`loadGlobalLibrary`) + `bin/lib/paths.ts`
(`pensmithActivePointerPath`) + the `atomicWriteFile` chokepoint. Both
Tier 1 (plugin) and Tier 2 (CLI) run the same `bin/cli/open.ts` path; there
is no MCP tool.

## Outputs

- `pensmithDataDir()/active.json` — the active-paper pointer
  `{ paperId, folderPath, openedAt }`, written via `atomicWriteFile` (never
  raw `fs.writeFile`). It lives in `pensmithDataDir()`, never inside a
  `.paper/`.
- stdout — `recorded "<name>" as the active paper`, followed by the folder to
  run the other commands in, on success; a clear not-found / folder-missing
  message otherwise.

## Body

1. **Resolve by name**: call `loadGlobalLibrary()` and find the entry whose
   `name` exactly matches the `<name>` arg. The untrusted `<name>` is used
   only for an exact-match registry lookup — it never reaches `path.join`, so
   there is no path-traversal surface.

2. **Not-found guard**: if no entry matches, print
   `no paper named "<name>". Run \`pensmith list\` to see papers.` and exit 2.
   No pointer is written.

3. **Folder-present guard**: `fs.existsSync(entry.folderPath)` before
   recording it — never point at a missing or relocated folder. A missing
   folder prints a clear message and exits 2.

4. **Write the pointer**: `mkdir -p` the `pensmithDataDir()` (it may not
   exist yet), then `atomicWriteFile` the `{ paperId, folderPath, openedAt }`
   pointer.

5. **Shell fallback**: `pensmith open <name>`. The positional `<name>` is
   required; no other flags.
