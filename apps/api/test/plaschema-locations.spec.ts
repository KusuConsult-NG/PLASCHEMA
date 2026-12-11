import { lgaOnlyPlace, resolveCommunityToLocation, splitLgaFromPlace } from '../src/agent-tools/plaschema-locations';

/**
 * PHASE 2 asks only for the caller's community; update-caller-profile maps it
 * to its ward and LGA with resolveCommunityToLocation. A wrong match is read
 * back to the caller as their location and saved, so these pin what it must
 * NOT match as much as what it must.
 */
describe('resolveCommunityToLocation (community → postal code, ward, LGA)', () => {
  it('maps a known community', () => {
    expect(resolveCommunityToLocation('Rantya')).toEqual({ community: 'Rantya', postalCode: '930103', ward: 'Gyel B', lga: 'Jos South' });
    expect(resolveCommunityToLocation('angwan rukuba')).toMatchObject({ lga: 'Jos North', ward: 'Naraguta B' });
  });

  it('never maps an LGA name to a community in another LGA (11 Dec 2026: "Jos South" became Jos North)', () => {
    for (const said of ['Jos South', 'Jos East', 'Jos North', 'I live in Jos South', 'Langtang South', 'Langtang North', 'Jos']) {
      expect(resolveCommunityToLocation(said)).toBeNull();
    }
  });

  it('takes a named LGA out before matching, and refuses a community in a different LGA', () => {
    expect(resolveCommunityToLocation('Bukuru, Jos South')).toMatchObject({ community: 'Bukuru', lga: 'Jos South' });
    expect(resolveCommunityToLocation("Namu, Qua'an Pan")).toMatchObject({ community: 'Namu', lga: "Qua'an Pan" });
    expect(resolveCommunityToLocation('Bukuru, Jos North')).toBeNull();
    expect(resolveCommunityToLocation('Hwolshe Jos North')).toBeNull();
  });

  it('still maps a town that shares its LGA\'s name', () => {
    expect(resolveCommunityToLocation('Mangu')).toMatchObject({ community: 'Mangu', lga: 'Mangu' });
    expect(resolveCommunityToLocation('Barkin Ladi')).toMatchObject({ community: 'Barkin Ladi', lga: 'Barkin Ladi' });
  });

  it('returns null for a place it does not know, rather than the nearest guess', () => {
    expect(resolveCommunityToLocation('Kafanchan')).toBeNull();
    expect(resolveCommunityToLocation('')).toBeNull();
  });
});

describe('lgaOnlyPlace / splitLgaFromPlace', () => {
  it('finds an LGA said on its own, in whole words only', () => {
    expect(lgaOnlyPlace('Jos South')).toBe('Jos South');
    expect(lgaOnlyPlace("I'm in Jos East LGA")).toBe('Jos East');
    expect(lgaOnlyPlace('Bukuru, Jos South')).toBeNull();
    expect(lgaOnlyPlace('Jos')).toBeNull();
    expect(splitLgaFromPlace('Rantya, Jos South')).toEqual({ lgas: ['Jos South'], rest: 'rantya' });
  });
});
