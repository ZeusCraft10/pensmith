// The guide's pages, for every test that holds them to something.

import { readdirSync } from 'node:fs';

/** The guide pages, which hold what the README leaves out, as paths from the repository's root. */
export const GUIDE_PAGES = readdirSync(new URL('../../docs/guide/', import.meta.url)).filter((f) => f.endsWith('.md')).sort().map((f) => `docs/guide/${f}`);
