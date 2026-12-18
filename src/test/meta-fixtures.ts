import { readFileSync } from 'node:fs';

/** The bytes of one Meta Lead Ads export variant in `src/test/fixtures/meta-leads/`. */
export const metaFixture = (name: string): Buffer =>
  readFileSync(new URL(`./fixtures/meta-leads/${name}`, import.meta.url));

/** Every export variant, by file. All dates and phones are made up. */
export const META_VARIANTS = [
  'ads-manager-snake.csv',
  'leads-center-title.csv',
  'utf16-tab.csv',
  'semicolon-first-last.csv',
] as const;
