// tests/lib/pdf-openings.ts — the real first pages in tests/fixtures/pdf-openings, as pdf.js reads them.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Opening {
  work: { title: string; families: string[]; doi?: string; arxiv?: string };
  lines: string[];
}

export const opening = (name: string): Opening =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/pdf-openings/${name}.json`, import.meta.url)), 'utf8')) as Opening;
