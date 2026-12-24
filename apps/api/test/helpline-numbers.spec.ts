/**
 * The helpline's two numbers (owner, 24 Dec 2026: "0700-700-1111 and 0700-257-4222 are the correct one").
 * Kept in src/helpline.ts; what cannot import it (documents, the setup script, the portal page) is checked here.
 */
import * as fs from 'fs';
import * as path from 'path';
import { HELPLINE_NUMBER, HELPLINE_NUMBER_2, HELPLINE_NUMBERS } from '../src/helpline';
import { searchPlaschemaInfoFastPath } from '../src/agent-tools/plaschema-info-search';

const root = path.resolve(__dirname, '../../..');
const read = (f: string) => fs.readFileSync(path.join(root, f), 'utf8');
const filesUnder = (dir: string): string[] =>
  fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? (e.name === 'node_modules' ? [] : filesUnder(`${dir}/${e.name}`)) : [`${dir}/${e.name}`],
  );

it('the owner\'s two numbers', () => {
  expect(HELPLINE_NUMBER).toBe('0700-700-1111');
  expect(HELPLINE_NUMBER_2).toBe('0700-257-4222');
  expect(HELPLINE_NUMBERS).toBe('0700-700-1111 or 0700-257-4222');
});

it('a caller who asks for the number is given both', () => {
  const said = searchPlaschemaInfoFastPath('What is the PLASCHEMA helpline number?')?.speak ?? '';
  expect(said).toContain(HELPLINE_NUMBERS);
});

it.each([
  ['scripts/plaschema-knowledge-base/01-about-plaschema.md', 2],
  ['scripts/plaschema-knowledge-base/04-faqs.md', 2],
  ['scripts/plaschema-knowledge-base/05-grievance-complaints.md', 2],
  ['scripts/setup-plaschema.js', 3],
  ['apps/web/src/app/portal/page.tsx', 2],
])('%s gives both wherever it lists how to reach us', (file, times) => {
  expect(read(file).split(HELPLINE_NUMBERS).length - 1).toBeGreaterThanOrEqual(times);
});

it('no other 0700, 0800 or 0900 number is given out anywhere', () => {
  const files = [...filesUnder('scripts/plaschema-knowledge-base'), 'scripts/setup-plaschema.js', ...filesUnder('apps/api/src'), ...filesUnder('apps/web/src')].filter((f) => /\.(ts|tsx|js|md|json)$/.test(f));
  const other: string[] = [];
  for (const f of files)
    for (const m of read(f).matchAll(/\b0[789]00[- ]\d{3}[- ]\d{4}\b/g)) if (![HELPLINE_NUMBER, HELPLINE_NUMBER_2].includes(m[0])) other.push(`${f}: ${m[0]}`);
  expect(other).toEqual([]);
});
