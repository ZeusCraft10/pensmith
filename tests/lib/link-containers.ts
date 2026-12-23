// tests/lib/link-containers.ts — the blocks a link's lines may stand in, and
// the quotation the tests of a link that runs over a line break hide in it.
// Pandoc reads the paragraph of a list item, a block quote or a definition
// with its indentation and its `>` marks taken off, so the same lines are a
// link there and text in a plain paragraph. The grammar's own tests and the
// Pandoc cross-check wrap the same shapes, so a way to wrap one is changed here.
//
// Not a test file (the runner collects only *.test.ts).

/** A made-up quotation that no source holds. */
export const QUOTE = 'a made-up finding about islands';

/** A block: its name, and `md` (lines of one paragraph) as that block holds it. */
export type Container = readonly [name: string, wrap: (md: string) => string];

export const LIST_ITEM: Container = ['a list item', (md) => `- ${md.replaceAll('\n', '\n  ')}`];
export const BLOCK_QUOTE: Container = ['a block quote', (md) => `> ${md.replaceAll('\n', '\n> ')}`];

/** Every block but a plain paragraph. */
export const CONTAINERS: readonly Container[] = [
  LIST_ITEM,
  ['an ordered list item', (md) => `1. ${md.replaceAll('\n', '\n   ')}`],
  BLOCK_QUOTE,
  ['a list item in a block quote', (md) => `> - ${md.replaceAll('\n', '\n>   ')}`],
  ['a block quote in a block quote', (md) => `> > ${md.replaceAll('\n', '\n> > ')}`],
  ['a definition', (md) => `Term\n\n:   ${md.replaceAll('\n', '\n    ')}`],
];
