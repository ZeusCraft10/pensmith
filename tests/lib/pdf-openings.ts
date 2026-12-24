// tests/lib/pdf-openings.ts — the first pages in tests/fixtures/pdf-openings, as pdf.js reads them, and a hand-written page that two test files read.

import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Opening {
  work: { title: string; families: string[]; doi?: string; arxiv?: string };
  lines: string[];
}

export const opening = (name: string): Opening =>
  JSON.parse(readFileSync(fileURLToPath(new URL(`../fixtures/pdf-openings/${name}.json`, import.meta.url)), 'utf8')) as Opening;

/** The names of the openings in tests/fixtures/pdf-openings, as `opening` takes them. */
export const openingNames = (): string[] =>
  readdirSync(fileURLToPath(new URL('../fixtures/pdf-openings/', import.meta.url)))
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''));

/**
 * The first page of a work whose title and byline pdf.js ran together, the
 * byline over many lines with one affiliation mark to a line (words written
 * for the tests). Crossref holds one work of that title.
 */
export const SOIL_PAGE: readonly string[] = [
  'RESEARCHARTICLE', 'Soilmoisturememoryandcropyieldinsemi', 'aridfarmlandovertwoseasons',
  'IlsaVelmora', '1,2*', ', JorenQuillan', '3*', ', MirelDanthorpe', '4',
  '1Departmentof SoilScience,Universityof Examples,Exampleton,Freeland', 'Abstract', 'Wemeasuredsoilmoistureoverfarmlandinastand-intest.',
];
