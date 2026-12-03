import {
  PLASCHEMA_TEAMS,
  plaschemaTeamForComplaint,
} from '../src/agent-tools/plaschema-routing';

describe('PLASCHEMA internal complaint routing', () => {
  it('routes facility care, illegal charges, and drug stockouts to Quality Assurance & Standards', () => {
    expect(
      plaschemaTeamForComplaint('General Hospital Pankshin made me pay 5,000 naira for covered drugs yesterday.', {
        category: 'Healthcare',
        institution: 'General Hospital Pankshin',
      }),
    ).toBe('Quality Assurance & Standards');

    expect(
      plaschemaTeamForComplaint('The hospital pharmacy told me my prescribed drugs are out of stock.'),
    ).toBe('Quality Assurance & Standards');

    expect(
      plaschemaTeamForComplaint('The nurse refused to treat my child even though we showed our card.'),
    ).toBe('Quality Assurance & Standards');
  });

  it('routes payment, Paystack, payroll deduction, and claim issues to Claims & Billing', () => {
    expect(
      plaschemaTeamForComplaint('My Paystack payment was debited twice for my Informal Sector premium.'),
    ).toBe('Claims & Billing');

    expect(
      plaschemaTeamForComplaint('My formal sector payroll deduction was wrong this month.'),
    ).toBe('Claims & Billing');
  });

  it('routes enrolment, ID card, facility transfer, and eligibility issues to Enrolment & ID Cards', () => {
    expect(
      plaschemaTeamForComplaint('I lost my PLASCHEMA plastic ID card and need a replacement.'),
    ).toBe('Enrolment & ID Cards');

    expect(
      plaschemaTeamForComplaint('I want to change my primary hospital from Bukuru to Vom.'),
    ).toBe('Enrolment & ID Cards');

    expect(
      plaschemaTeamForComplaint('My enrolment still shows inactive even though I completed biometric capture.'),
    ).toBe('Enrolment & ID Cards');
  });

  it('routes provider accreditation complaints to Provider Network', () => {
    expect(
      plaschemaTeamForComplaint('This clinic stopped accepting PLASCHEMA enrollees even though it is on the accredited provider list.'),
    ).toBe('Provider Network');
  });

  it('falls back to Enrollee Support Desk and never returns a Plateau State MDA', () => {
    const team = plaschemaTeamForComplaint('I have a general question about my case follow-up.');
    expect(team).toBe('Enrollee Support Desk');
    for (const t of PLASCHEMA_TEAMS) {
      expect(t).not.toMatch(/Ministry|JMDB|SUBEB|Central Citizen Desk/i);
    }
  });
});
