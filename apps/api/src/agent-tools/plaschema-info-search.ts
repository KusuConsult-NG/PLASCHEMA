/**
 * Deterministic In-Memory PLASCHEMA Directory & Policy Index (Fast-Path).
 *
 * Answers core PLASCHEMA informational questions (plans, premiums, drug co-pay,
 * enrolment steps, helpline/offices) in < 5 ms ahead of Qdrant vector RAG,
 * using verified facts from scripts/plaschema-knowledge-base/*.md.
 */

import { HELPLINE_NUMBERS } from '../helpline';
import { normalizePlaschemaAsrQuery } from './plaschema-asr-normalizer';

export interface PlaschemaInfoFastPathResult {
  matched: boolean;
  topic: string;
  speak: string;
}

/**
 * Mandatory NON_INFO_RE exclusion guard.
 * Never hijack complaints, emergencies, personal enrolment status checks,
 * lost cards, or facility directory queries.
 */
export const NON_INFO_RE =
  /\b(complain|complaint|extort|extortion|refused\s+to\s+treat|turned\s+(?:me|us)\s+away|bleeding|unconscious|accident|dying|emergency|check\s+(?:my\s+)?(?:enrol(?:l)?ment\s+)?status|my\s+enrol(?:l)?ment\s+status|lost\s+(?:my\s+)?(?:plaschema\s+|id\s+|insurance\s+)?card|stolen\s+card|which\s+(?:hospitals?|clinics?|pharmac(?:y|ies)|facilit(?:y|ies))|list\s+of\s+(?:hospitals?|clinics?|pharmac(?:y|ies)|facilit(?:y|ies))|accredited\s+(?:hospitals?|clinics?|pharmac(?:y|ies)|facilit(?:y|ies))|facilities\s+in|hospitals\s+in|pharmacies\s+in)\b/i;

interface InfoEntry {
  topic: string;
  matchRe: RegExp;
  speak: string;
}

const INFO_ENTRIES: readonly InfoEntry[] = [
  {
    topic: 'informal_plan',
    matchRe: /\b(informal\s+sector|self[\s-]employed|trader|artisan|farmer|market\s+vendor|12,?000|50,?000)\b/i,
    speak:
      'The PLASCHEMA Informal Sector Plan is for traders, artisans, farmers, transport workers, and self-employed residents. It costs 12,000 naira per individual per year, or 50,000 naira per year for a family of six covering the principal, spouse, and up to four biological children under 18. It covers outpatient care, inpatient admissions, maternity and delivery, diagnostics, emergency care, and essential medicines across accredited facilities in all 17 LGAs. You can enrol online at enrollments.plaschema.app or through this helpline.',
  },
  {
    topic: 'formal_plan',
    matchRe: /\b(formal\s+sector|civil\s+servant|government\s+worker|private\s+company|salary\s+deduction|1\.75|3\.25)\b/i,
    speak:
      'The PLASCHEMA Formal Sector Plan covers civil servants, state and local government workers, and employees of registered private organisations in Plateau State. The total monthly contribution is 5 percent of basic salary: 1.75 percent from the employee and 3.25 percent from the employer. It covers the principal, spouse, and up to four biological children under 18 for comprehensive outpatient, inpatient, maternity, diagnostic, and pharmacy services. Enrolment is handled through your HR or payroll office, or at PLASCHEMA headquarters in Jos.',
  },
  {
    topic: 'bhcpf_plan',
    matchRe: /\b(bhcpf|basic\s+healthcare\s+provision\s+fund)\b/i,
    speak:
      'The Basic Healthcare Provision Fund, or BHCPF, is a free government-funded plan for vulnerable and very low-income households identified through community-based targeting. It provides free basic outpatient care, maternal and child health services, essential medicines, and referrals from designated Primary Healthcare Centres across all 17 LGAs. Contact your LGA office or PLASCHEMA headquarters on 0700-700-1111 to check eligibility.',
  },
  {
    topic: 'equity_plan',
    matchRe: /\b(equity\s+plan|equity\s+program|vulnerable\s+group|vgship|pregnant\s+women\s+free|children\s+under\s+5|elderly\s+above\s+65|persons\s+with\s+disabilities)\b/i,
    speak:
      'The PLASCHEMA Equity Program is completely free, funded by the Plateau State Government and partners for the poorest and most vulnerable residents — including pregnant women from low-income households, children under five, elderly persons over 65, and persons with disabilities. It covers essential healthcare, maternity care, and approved essential medicines across accredited facilities. Eligibility is determined through community-based targeting; call 0700-700-1111 or visit your LGA office to verify.',
  },
  {
    topic: 'tiship_plan',
    matchRe: /\b(tiship|tertiary\s+institution|university\s+student|polytechnic\s+student|student\s+plan)\b/i,
    speak:
      'TISHIP is the Tertiary Institutions Social Health Insurance Programme for students in accredited universities, polytechnics, and colleges of education in Plateau State. Registration and annual contributions are handled through your institution health centre, covering basic outpatient care, essential medicines, and referrals.',
  },
  {
    topic: 'all_plans_pricing',
    matchRe: /\b(how\s+much|premium|premiums|cost|price|pricing|what\s+plans|health\s+plans|schemes\s+do\s+you\s+offer|types\s+of\s+plan)\b/i,
    speak:
      'PLASCHEMA offers four main health plans in Plateau State. First, the Informal Sector Plan costs 12,000 naira per individual per year or 50,000 naira per year for a family of six. Second, the Formal Sector Plan is 5 percent of basic salary per month, split as 1.75 percent from the employee and 3.25 percent from the employer. Third, the BHCPF plan and fourth, the Equity Program, are both free for eligible vulnerable residents. Students in tertiary schools can enrol through TISHIP. Which plan would you like more details on?',
  },
  {
    topic: 'drug_copay',
    matchRe: /\b(co-?pay|copayment|10\s*percent|10%|drug\s+policy|out\s+of\s+stock|medicine\s+cost|pay\s+for\s+drugs|prescribed\s+medicines)\b/i,
    speak:
      'Under PLASCHEMA, where drug cost-sharing applies, enrollees pay only 10 percent of the cost of prescribed formulary medicines and PLASCHEMA covers the remaining 90 percent. For BHCPF and Equity enrollees, approved essential medicines are free. If your hospital pharmacy is out of stock, take your doctor prescription and a photocopy of your PLASCHEMA ID card to any PLASCHEMA-accredited pharmacy.',
  },
  {
    topic: 'enrolment_steps',
    matchRe: /\b(how\s+(?:do\s+i|to)\s+enrol|how\s+(?:do\s+i|to)\s+register|requirements\s+for\s+enrol|documents\s+needed\s+to\s+enrol|what\s+do\s+i\s+need\s+to\s+enrol)\b/i,
    speak:
      'To enrol in PLASCHEMA, you need a passport photograph, a valid ID such as your National Identity Number, Voter Card, International Passport, Driver License, or Work ID, your chosen primary healthcare facility, and next-of-kin details. For the Informal Sector Plan, you can enrol online at enrollments.plaschema.app, pay 12,000 naira for an individual or 50,000 naira for a family of six, and receive your PLASCHEMA ID card. Would you like me to start your enrolment now?',
  },
  {
    topic: 'contact_and_hours',
    matchRe: /\b(office\s+hours|opening\s+hours|when\s+are\s+you\s+open|helpline\s+number|phone\s+number|headquarters|office\s+address|email\s+address|website|how\s+to\s+contact\s+plaschema)\b/i,
    speak:
      `PLASCHEMA headquarters is in Jos, Plateau State, with office hours Monday to Friday from 8:00 AM to 4:00 PM West Africa Time. The helpline (not free to call) is ${HELPLINE_NUMBERS}, open 24 hours a day, seven days a week. You can also email info@plaschema.pl.gov.ng, visit plaschema.pl.gov.ng, or enrol online at enrollments.plaschema.app.`,
  },
];

/**
 * Deterministic fast-path lookup for PLASCHEMA plans, premiums, policies, and agency info.
 * Returns null if blocked by NON_INFO_RE or if no structured entry matches (falls through to RAG).
 */
export function searchPlaschemaInfoFastPath(rawQuery: string): PlaschemaInfoFastPathResult | null {
  const normalized = normalizePlaschemaAsrQuery(rawQuery);
  if (!normalized || NON_INFO_RE.test(normalized)) return null;

  for (const entry of INFO_ENTRIES) {
    if (entry.matchRe.test(normalized)) {
      return {
        matched: true,
        topic: entry.topic,
        speak: entry.speak,
      };
    }
  }
  return null;
}
