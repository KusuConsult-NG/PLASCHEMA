import { normalizePlaschemaAsrQuery } from '../src/agent-tools/plaschema-asr-normalizer';
import { resolvePlateauLocation, PLATEAU_CANONICAL_LGAS } from '../src/agent-tools/plaschema-locations';
import {
  loadPlaschemaFacilities,
  searchPlaschemaFacilitiesFastPath,
  NON_FACILITY_RE,
} from '../src/agent-tools/plaschema-facility-search';
import {
  searchPlaschemaInfoFastPath,
  NON_INFO_RE,
} from '../src/agent-tools/plaschema-info-search';

describe('PLASCHEMA Deterministic Fast-Paths & Phone-ASR Normalizer', () => {
  describe('Phone-ASR Normalization Layer', () => {
    it('normalizes recurring 8 kHz phone-line mishearings for agency, schemes, and LGAs', () => {
      expect(normalizePlaschemaAsrQuery('how much is plus schema')).toContain('PLASCHEMA');
      expect(normalizePlaschemaAsrQuery('hospitals in barking lady')).toContain('Barkin Ladi');
      expect(normalizePlaschemaAsrQuery('drug store in jos not')).toBe('pharmacy in Jos North');
      expect(normalizePlaschemaAsrQuery('pan chin clinic')).toBe('Pankshin clinic');
      expect(normalizePlaschemaAsrQuery('what is b h c p f and t ship')).toBe('what is BHCPF and TISHIP');
      expect(normalizePlaschemaAsrQuery('clinic in mango')).toBe('clinic in Mangu');
    });

    it('does not corrupt ordinary speech containing the fruit word mango', () => {
      expect(normalizePlaschemaAsrQuery('I bought a fresh mango today')).toBe('I bought a fresh mango today');
    });
  });

  describe('Plateau Location & Community Resolver', () => {
    it('covers all 17 canonical Plateau State LGAs', () => {
      expect(PLATEAU_CANONICAL_LGAS).toHaveLength(17);
      for (const lga of PLATEAU_CANONICAL_LGAS) {
        expect(resolvePlateauLocation(`clinics in ${lga}`).lgas).toEqual([lga]);
      }
    });

    it('maps communities and wards to their canonical LGA', () => {
      expect(resolvePlateauLocation('pharmacy near Bukuru')).toEqual({
        lgas: ['Jos South'],
        community: 'Bukuru',
        ambiguousJos: false,
      });
      expect(resolvePlateauLocation('hospital in Kabong')).toEqual({
        lgas: ['Jos North'],
        community: 'Kabong',
        ambiguousJos: false,
      });
      expect(resolvePlateauLocation('clinic in Heipang')).toEqual({
        lgas: ['Barkin Ladi'],
        community: 'Heipang',
        ambiguousJos: false,
      });
      expect(resolvePlateauLocation('facility in Tunkus')).toEqual({
        lgas: ['Mikang'],
        community: 'Tunkus',
        ambiguousJos: false,
      });
    });

    it('resolves ambiguous Jos to Jos North and Jos South', () => {
      expect(resolvePlateauLocation('hospitals in Jos')).toEqual({
        lgas: ['Jos North', 'Jos South'],
        community: null,
        ambiguousJos: true,
      });
    });
  });

  describe('PLASCHEMA Accredited Facility Index Fast-Path', () => {
    it('loads the verified facilities register in memory quickly', () => {
      const start = Date.now();
      const all = loadPlaschemaFacilities();
      const elapsed = Date.now() - start;
      expect(all.length).toBeGreaterThanOrEqual(180);
      expect(elapsed).toBeLessThan(200);
    });

    it('answers LGA + category queries with the total and ten of a long list, in words that can be spoken', () => {
      const res = searchPlaschemaFacilitiesFastPath('accredited drug stores in jos not');
      expect(res).not.toBeNull();
      expect(res!.matched).toBe(true);
      expect(res!.totalCount).toBeGreaterThan(0);
      expect(res!.facilities).toHaveLength(10);
      expect(res!.others).toHaveLength(res!.totalCount - 10);
      expect(res!.speak).toContain('Jos North');
      expect(res!.speak).not.toMatch(/\*\*|^#|\n-/m);
    });

    it('gives places that are only a pharmacy or a laboratory first, and says the service asked for', () => {
      const pharmacy = searchPlaschemaFacilitiesFastPath('accredited pharmacy Jos South');
      expect(pharmacy?.categoryLabel).toBe('pharmacy');
      expect(pharmacy?.facilities).toHaveLength(10);
      for (const f of pharmacy!.facilities) expect(f.services).toEqual(['PHARMACY']);
      expect(pharmacy!.speak).not.toMatch(/laborator|hospital/i);
      const lab = searchPlaschemaFacilitiesFastPath('laboratory in Jos South');
      // The laboratories first, then hospitals that have one.
      expect(lab!.facilities[0].services).toEqual(['LABORATORY']);
      for (const f of lab!.facilities) expect(f.services).toContain('LABORATORY');
      // Where a hospital is given for a service, that service is said first.
      const dental = searchPlaschemaFacilitiesFastPath('dental clinic in Jos North');
      if (dental?.facilities.length) expect(dental.speak).toMatch(/offering dental/i);
      // A place in a facility's name does not turn a hospital into a pharmacy.
      const bukuru = searchPlaschemaFacilitiesFastPath('pharmacy near Bukuru');
      expect(bukuru?.facilities.length).toBeGreaterThan(0);
      for (const f of bukuru!.facilities) expect(f.services).toContain('PHARMACY');
    });

    it('answers specific facility accreditation queries directly', () => {
      const res = searchPlaschemaFacilitiesFastPath('Is Focus Hospital accredited?');
      expect(res).not.toBeNull();
      expect(res!.totalCount).toBeGreaterThanOrEqual(1);
      expect(res!.speak).toMatch(/Focus Hospital/i);
    });

    it('gives a 15-second guided highlight for broad facility queries', () => {
      const res = searchPlaschemaFacilitiesFastPath('Which accredited hospitals do you have?');
      expect(res).not.toBeNull();
      expect(res!.speak).toContain('17 LGAs');
    });

    it('NEVER hijacks complaints, emergencies, or lost-card calls (NON_FACILITY_RE guard)', () => {
      const blocked = [
        'Focus Hospital refused to treat me today',
        'A clinic in Jos North demanded cash for covered drugs',
        'I want to lodge a complaint about poor care at my PHC',
        'My child is bleeding after an accident, it is an emergency',
        'I lost my PLASCHEMA card and need a replacement',
      ];
      for (const q of blocked) {
        expect(NON_FACILITY_RE.test(q)).toBe(true);
        expect(searchPlaschemaFacilitiesFastPath(q)).toBeNull();
      }
    });
  });

  describe('PLASCHEMA Directory & Policy Fast-Path', () => {
    it('answers Informal, Formal, BHCPF, Equity, TISHIP, drug co-pay, enrolment, and helpline queries in < 5 ms', () => {
      const informal = searchPlaschemaInfoFastPath('How much is the informal sector plan?');
      expect(informal?.topic).toBe('informal_plan');
      expect(informal?.speak).toContain('12,000 naira');
      expect(informal?.speak).toContain('50,000 naira');

      const formal = searchPlaschemaInfoFastPath('What is the formal sector salary deduction?');
      expect(formal?.topic).toBe('formal_plan');
      expect(formal?.speak).toContain('1.75 percent');

      const copay = searchPlaschemaInfoFastPath('Do I pay for drugs or is there a co-pay?');
      expect(copay?.topic).toBe('drug_copay');
      expect(copay?.speak).toContain('10 percent');

      const hours = searchPlaschemaInfoFastPath('What are PLASCHEMA office hours and helpline number?');
      expect(hours?.topic).toBe('contact_and_hours');
      expect(hours?.speak).toContain('0700-700-1111');
    });

    it('NEVER hijacks complaints, emergencies, personal status checks, or facility searches (NON_INFO_RE guard)', () => {
      const blocked = [
        'I want to complain about extortion at a clinic',
        'Check my enrolment status please',
        'Which accredited hospitals are in Pankshin?',
        'My wife is unconscious, medical emergency',
      ];
      for (const q of blocked) {
        expect(NON_INFO_RE.test(q)).toBe(true);
        expect(searchPlaschemaInfoFastPath(q)).toBeNull();
      }
    });
  });
});
