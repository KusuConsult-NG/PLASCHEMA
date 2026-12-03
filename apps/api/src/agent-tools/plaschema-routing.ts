/**
 * PLASCHEMA internal team routing for complaints and case referrals.
 *
 * Replaces Plateau State Government MDA routing (JMDB, SUBEB, Ministry of Works,
 * Central Citizen Desk) for PLASCHEMA organizations so every enrollee complaint
 * lands directly with the right PLASCHEMA directorate/team.
 */

export const PLASCHEMA_TEAMS = [
  'Quality Assurance & Standards',
  'Enrolment & ID Cards',
  'Claims & Billing',
  'Provider Network',
  'Enrollee Support Desk',
] as const;

export type PlaschemaTeam = (typeof PLASCHEMA_TEAMS)[number];

/**
 * Selects the PLASCHEMA team responsible for a complaint based on what the
 * enrollee reported.
 *
 * Priority order:
 *   1. Quality Assurance & Standards — clinical care, illegal charges at a
 *      facility, refused treatment, drug stockouts, poor/disrespectful staff.
 *   2. Claims & Billing — payment/Paystack/premium deductions, payroll or
 *      reimbursement disputes.
 *   3. Enrolment & ID Cards — registration, lost/damaged ID cards, facility
 *      change, Equity/BHCPF eligibility, photo/biometric capture.
 *   4. Provider Network — facility accreditation or directory issues.
 *   5. Enrollee Support Desk — general fallback for any other PLASCHEMA matter.
 */
export function plaschemaTeamForComplaint(
  text: string,
  opts?: { category?: string; impact?: string; institution?: string },
): PlaschemaTeam {
  const combined = [text, opts?.category, opts?.impact, opts?.institution]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  // Facility care / illegal payment demands / drug stockouts / treatment refusal
  if (
    /\b(refus\w*|deni\w*|turn\w*\s+away|illegal\s+charg\w*|made\s+me\s+pay|asked\s+(?:me\s+)?to\s+pay|demanded\s+(?:money|payment|cash)|out\s+of\s+stock|stockout|no\s+drugs?|shortage\s+of\s+(?:drugs?|medicine)|disrespect\w*|rude|mistreat\w*|negligen\w*|malpractice|poor\s+(?:care|service|treatment)|wait(?:ed|ing)\s+hours)\b/i.test(
      combined,
    )
  ) {
    return 'Quality Assurance & Standards';
  }

  // Payment / payroll / billing / claims
  if (
    /\b(paystack|premium|payroll|deduct\w*|refund|reimburs\w*|claim\w*|billing|invoice|receipt|overcharg\w*\s+(?:salary|deduction)|double\s+debit)\b/i.test(
      combined,
    )
  ) {
    return 'Claims & Billing';
  }

  // Provider accreditation / directory (check before general enrolment keywords
  // since accreditation complaints often mention "PLASCHEMA enrollees")
  if (
    /\b(accredit\w*|provider\s+list|provider\s+network|not\s+accepting\s+plaschema|stopped\s+accepting)\b/i.test(
      combined,
    )
  ) {
    return 'Provider Network';
  }

  // Enrolment / ID card / facility transfer / eligibility
  if (
    /\b(enrol(?:l)?ment|enrol(?:l)?ing|regist(?:er|ration)|id\s*card|plastic\s+card|lost\s+card|damaged\s+card|replace\w*\s+card|biometric|selfie|photo\s+link|(?:change|switch|transfer)\s+(?:my\s+)?(?:primary\s+)?(?:hospital|facility|clinic|phcp)|equity|bhcpf|dependant|dependent|spouse|not\s+active|inactive|expired)\b/i.test(
      combined,
    )
  ) {
    return 'Enrolment & ID Cards';
  }

  // Any remaining complaint naming a specific hospital/clinic/pharmacy goes to Quality Assurance
  if (
    opts?.institution?.trim() ||
    /\b(hospital|clinic|pharmacy|health\s+centre|health\s+center|phc|laboratory|doctor|nurse|ward)\b/i.test(
      combined,
    )
  ) {
    return 'Quality Assurance & Standards';
  }

  return 'Enrollee Support Desk';
}
