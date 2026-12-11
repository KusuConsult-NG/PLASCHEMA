import { COMMUNITY_POSTAL_MAP, lgaOnlyPlace, resolveCommunityToLocation, splitLgaFromPlace } from '../src/agent-tools/plaschema-locations';

/**
 * PHASE 2 asks only for the caller's community; update-caller-profile maps it
 * to its ward and LGA with resolveCommunityToLocation. A wrong match is read
 * back to the caller as their location and saved, so these pin what it must
 * NOT match as much as what it must.
 */
describe('resolveCommunityToLocation (community → postal code, ward, LGA)', () => {
  it('maps a known community', () => {
    expect(resolveCommunityToLocation('Rantya')).toEqual({ community: 'Rantya', postalCode: '930104', ward: 'Gyel B', lga: 'Jos South' });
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

/**
 * Postal codes are NIPOST's, as published per LGA (zipcode.com.ng, 11 Dec 2026).
 * Before that, a third of the table carried another LGA's code (Bokkos had
 * Panyam's 932104, Wase had Dengi's 942101) and Tudun Wada had rural Gwong's.
 */
describe('community postal codes follow NIPOST', () => {
  it('uses the code NIPOST gives the place', () => {
    const code = (said: string) => resolveCommunityToLocation(said)?.postalCode;
    expect(code('Tudun Wada')).toBe('930271');
    expect(code('Angwan Rogo')).toBe('930222');
    expect(code('Rayfield')).toBe('930252');
    expect(code('Vom')).toBe('930103');
    expect(code('Bokkos')).toBe('932112');
    expect(code('Wase')).toBe('942105');
    expect(code('Mabudi')).toBe('941109');
  });

  it('leaves the postal code empty rather than guessing, and still maps ward and LGA', () => {
    expect(resolveCommunityToLocation('Rock Haven')).toEqual({
      community: 'Rock Haven',
      postalCode: null,
      ward: 'Tudun Wada / Kabong',
      lga: 'Jos North',
    });
  });

  // NIPOST's ranges per LGA. The Jos town series 930211–930281 spans Jos North
  // and the Jos South neighbourhoods of the city (Rayfield, Anglo Jos, Bukuru).
  const JOS_TOWN: [number, number] = [930211, 930281];
  const RANGES: Record<string, Array<[number, number]>> = {
    'Barkin Ladi': [[931102, 931241]],
    Bassa: [[930111, 930119]],
    Bokkos: [[932109, 932116]],
    'Jos East': [[930106, 930110]],
    'Jos North': [[930105, 930105], JOS_TOWN],
    'Jos South': [[930101, 930104], JOS_TOWN],
    Kanam: [[942101, 942104]],
    Kanke: [[933107, 933112]],
    'Langtang North': [[941101, 941112]],
    'Langtang South': [[941104, 941111]],
    Mangu: [[932101, 932108]],
    Mikang: [[940105, 940108]],
    Pankshin: [[933101, 933106]],
    "Qua'an Pan": [[940109, 940116]],
    Riyom: [[931107, 931108]],
    Shendam: [[940101, 940107]],
    Wase: [[942105, 942108]],
  };

  it("puts every code inside its LGA's NIPOST range", () => {
    const outside = Object.entries(COMMUNITY_POSTAL_MAP)
      .filter(([, loc]) => loc.postalCode !== null)
      .filter(([, loc]) => {
        const n = Number(loc.postalCode);
        return !(RANGES[loc.lga] ?? []).some(([lo, hi]) => n >= lo && n <= hi);
      })
      .map(([key, loc]) => `${key}: ${loc.postalCode} (${loc.lga})`);
    expect(outside).toEqual([]);
  });
});
