/**
 * One enrollee is on the line, but the model slips into the Hausa plural "you" ("sunanku", "muku"). The line speaks to
 * one person, and to a woman as a woman.
 */
import * as fillers from '../src/voice-local/fillers';
import { enforceHausaSingular } from '../src/voice-local/voice-session';

it('enforces singular Hausa 2nd-person pronouns matching caller gender', () => {
  expect(enforceHausaSingular('Don Allah, mene ne cikakken sunanku? Za ku iya taimaka muku?', null)).toBe(
    'Don Allah, mene ne cikakken sunanka? Za ka iya taimaka maka?',
  );
  expect(enforceHausaSingular('Don Allah, mene ne cikakken sunanku? Kuna lafiya? Ku yi haƙuri.', 'female')).toBe(
    'Don Allah, mene ne cikakken sunanki? Kina lafiya? Ki yi haƙuri.',
  );
});

it('changes nothing else, and never a word that only contains one of them', () => {
  for (const s of ['Kula da lafiyarka yana da muhimmanci.', 'Kunar wuta tana bukatar asibiti.', 'Katin PLASCHEMA naka ya shirya.']) {
    expect(enforceHausaSingular(s, null)).toBe(s);
  }
});

/** Every string under a Hausa key anywhere in what fillers.ts keeps. */
const hausaIn = (v: unknown, hausa = false): string[] =>
  typeof v === 'string' ? (hausa ? [v] : [])
    : v && typeof v === 'object' ? Object.entries(v).flatMap(([k, x]) => hausaIn(x, hausa || /^ha$|_HA$|HAUSA/.test(k)))
      : [];

it('every Hausa line the call keeps on disk is already in the singular, so the stored clip is the one played', () => {
  const lines = hausaIn({ ...fillers });
  expect(lines).toContain(fillers.REPEAT_LINES.ha);
  expect(lines.length).toBeGreaterThan(5);
  for (const line of lines) expect(enforceHausaSingular(line, null)).toBe(line);
});

it.each([
  ['Don Allah ku je asibiti mafi kusa yanzu.', 'Don Allah ka je asibiti mafi kusa yanzu.', 'Don Allah ki je asibiti mafi kusa yanzu.'],
  ['Ku tafi asibiti nan take.', 'Ka tafi asibiti nan take.', 'Ki tafi asibiti nan take.'],
  ['Kun biya kudi?', 'Ka biya kudi?', 'Kin biya kudi?'],
  ['Za mu kira ku nan ba da jimawa ba.', 'Za mu kira ka nan ba da jimawa ba.', 'Za mu kira ki nan ba da jimawa ba.'],
  ['Katinku bai yi aiki ba?', 'Katinka bai yi aiki ba?', 'Katinki bai yi aiki ba?'],
  ['Asibitinku yana Wase.', 'Asibitinka yana Wase.', 'Asibitinki yana Wase.'],
])('"%s" is said to one person', (plural, man, woman) => {
  expect(enforceHausaSingular(plural, null)).toBe(man);
  expect(enforceHausaSingular(plural, 'female')).toBe(woman);
});

it('"all of you" and "two of you" stay plural', () => {
  for (const s of ['Ku duka kuna da kati.', 'Ku biyu.']) expect(enforceHausaSingular(s, null)).toMatch(/^Ku /);
});
