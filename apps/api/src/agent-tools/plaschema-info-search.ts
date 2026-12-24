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
  /** Words that show the question is about something else. */
  notRe?: RegExp;
  speak: string;
}

const INFO_ENTRIES: readonly InfoEntry[] = [
  {
    topic: 'informal_plan',
    matchRe: /\b(informal\s+(?:sector|plan)|family\s+(?:plan|package|cover)|self[\s-]employed|trader|artisan|farmer|market\s+vendor|12,?000|50,?000)\b/i,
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
      'The Basic Healthcare Provision Fund, or BHCPF, is a free government-funded plan for vulnerable and very low-income households identified through community-based targeting. It provides free basic outpatient care, maternal and child health services, essential medicines, and referrals from designated Primary Healthcare Centres across all 17 LGAs. Eligibility is decided by government targeting: PLASCHEMA\'s team or your LGA office can confirm it.',
  },
  {
    topic: 'equity_plan',
    matchRe: /\b(equity\s+plan|equity\s+program|vulnerable\s+group|vgship|pregnant\s+women\s+free|children\s+under\s+5|elderly\s+above\s+65|persons\s+with\s+disabilities)\b/i,
    speak:
      'The PLASCHEMA Equity Program is completely free, funded by the Plateau State Government and partners for the poorest and most vulnerable residents — including pregnant women from low-income households, children under five, elderly persons over 65, and persons with disabilities. It covers essential healthcare, maternity care, and approved essential medicines across accredited facilities. Eligibility is decided through community-based targeting: PLASCHEMA\'s team or your LGA office can confirm it.',
  },
  {
    topic: 'tiship_plan',
    matchRe: /\b(tiship|students?|tertiary\s+institution|university\s+student|polytechnic\s+student|student\s+plan)\b/i,
    speak:
      'TISHIP is the Tertiary Institutions Social Health Insurance Programme for students in accredited universities, polytechnics, and colleges of education in Plateau State. Registration and the yearly contribution are handled through your institution health centre. Ask your institution\'s health office for the exact amount. It covers basic outpatient care, essential medicines, and referrals.',
  },
  {
    topic: 'drug_copay',
    matchRe: /\b(co-?pay|copayment|10\s*percent|10%|drug\s+policy|out\s+of\s+stock|medicine\s+cost|pay\s+for\s+drugs|prescribed\s+medicines)\b/i,
    speak:
      'For Formal and Informal Sector enrollees, covered medicines are given at no cost at the facility. For BHCPF and Equity enrollees, approved essential medicines are free. Where cost-sharing applies to a medicine, the enrollee pays only 10 percent and PLASCHEMA pays the remaining 90 percent. If your hospital pharmacy is out of stock, take your doctor prescription and a photocopy of your PLASCHEMA ID card to any PLASCHEMA-accredited pharmacy.',
  },
  {
    topic: 'enrolment_steps',
    matchRe: /\b(how\s+(?:do\s+i|to)\s+enrol|how\s+(?:do\s+i|to)\s+register|requirements\s+for\s+enrol|documents\s+needed\s+to\s+enrol|what\s+do\s+i\s+need\s+to\s+enrol)\b/i,
    speak:
      "To enrol in PLASCHEMA, you need a passport photograph, a valid ID card such as a NIN slip, voter's card, driver's licence or international passport, your National Identification Number, proof of residence, and birth certificates for any children under 18. You also choose your primary healthcare facility, and your fingerprints and photograph are taken. For the Informal Sector Plan, you can enrol online at enrollments.plaschema.app and pay 12,000 naira for one person or 50,000 naira for a family of six. I can also start your enrolment on this call.",
  },
  {
    topic: 'all_plans_pricing',
    matchRe:
      /\b(how\s+much|premiums?|cost|price|pricing|health\s+plans|types?\s+of\s+(?:plan|scheme)|(?:what|which|list|all|any|different|available|other|your|the)\b[^?.]{0,30}\b(?:plans|schemes|packages))\b/i,
    // The price of a treatment is not the price of a plan.
    notRe: /\b(malaria|typhoid|treatment|treat|test|scan|x-?ray|surgery|operation|admission|delivery|caesarean|consultation|bill|charged?|teaching\s+hospital|juth)\b/i,
    speak:
      'PLASCHEMA has five plans. First, the Formal Sector Plan, for civil servants and staff of registered organisations: 5 percent of basic salary each month, 1.75 percent from the employee and 3.25 percent from the employer. Second, the Informal Sector Plan, for traders, artisans, farmers and the self-employed: 12,000 naira a year for one person, or 50,000 naira a year for a family of six. Third, the Basic Healthcare Provision Fund, BHCPF, free for vulnerable people. Fourth, the Equity Program, free for the poorest households, pregnant women, children under five, people over 65 and persons with disabilities among them. Fifth, TISHIP, for students of tertiary institutions, who pay a yearly contribution through their school.',
  },
  {
    topic: 'contact_and_hours',
    matchRe: /\b(office\s+hours|where\s+(?:is|are)\s+(?:your|the|plaschema)\b.{0,20}\b(?:offices?|located|headquarters)|your\s+offices?|opening\s+hours|when\s+are\s+you\s+open|helpline\s+number|phone\s+number|headquarters|office\s+address|email\s+address|website|how\s+to\s+contact\s+plaschema)\b/i,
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
    if (entry.matchRe.test(normalized) && !entry.notRe?.test(normalized)) {
      return {
        matched: true,
        topic: entry.topic,
        speak: entry.speak,
      };
    }
  }
  return null;
}
