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

const CONTACT_AND_HOURS =
  `PLASCHEMA headquarters is in Jos, Plateau State, with office hours Monday to Friday from 8:00 AM to 4:00 PM West Africa Time. The helpline (not free to call) is ${HELPLINE_NUMBERS}, open 24 hours a day, seven days a week. You can also email info@plaschema.gov.ng, visit plaschema.pl.gov.ng, or enrol online at enrollments.plaschema.app.`;

const INFO_ENTRIES: readonly InfoEntry[] = [
  {
    topic: 'director_general',
    // Only the question who it is: a wish to speak to them, or to report them, is not that question.
    matchRe:
      /(?:\b(?:who|name|know|tell\s+me\s+about|wane\s*ne|wanene|wacece|wace\s*ce|suna\w*)\b[^?.]{0,40}\b(?:director[\s-]+general|dg|head|heads|boss|ceo|leads|runs|in\s+charge|shugaba\w*)\b|^\W*(?:the\s+)?(?:director[\s-]+general|dg)(?:\s+of\s+plaschema)?\W*$)/i,
    // Another person, another agency, or something else about them.
    notRe:
      /\b(former|previous|last|past|old|before|deputy|assistant|was|complain\w*|report|speak|talk|meet|phone|number|email|appoint\w*|salary|qualif\w*|department|unit|team|hospitals?|clinics?|pharmac(?:y|ies)|centre)\b|\b(?:director[\s-]+general|dg|head|heads|boss|ceo|leads|runs|in\s+charge)\s+(?:(?:of|for|at)\s+)?(?:the\s+)?(?!of\b|for\b|at\b|the\b|plaschema\b|plass?-?chema\b|(?:this|your|our)\b|agency\b|scheme\b|plateau\s+state\s+contributory\b|please\b|now\b|there\b|today\b|currently\b|is\b)[a-z]/i,
    speak: 'The Director General of PLASCHEMA is Dr. Dawal Solomon Kwande.',
  },
  {
    // Practice callers, 24 Dec 2026: "How do I pay for it?" was answered with prices, or "I don't have that information".
    topic: 'how_to_pay',
    matchRe: /\b(?:how\s+(?:do|can|will|should|to|i\s+go|i\s+fit|we\s+go)\b[^?.]{0,15}\bpay|where\s+(?:do|can|will|should)\s+(?:i|we)\s+pay|payment\s+(?:method|platform|link|page)|(?:plaschema|mobile|online)\s+pay(?:ment)?|pay\s+(?:online|with\s+my\s+phone|at\s+(?:the|a)\s+bank))\b/i,
    notRe: /\b(hospital|clinic|pharmacy|drugs?|medicines?|treatment|surgery|operation|bill|formal\s+sector\s+employees)\b/i,
    speak:
      'The Informal Sector Plan is paid online, on the PLASCHEMA Pay page at enrollments.plaschema.app/pay/informal: 12,000 naira a year for one person, or 50,000 naira a year for a family of six. For the Formal Sector Plan nothing is paid by hand: it is deducted from salary every month. Students pay through their school. Cash is also taken at PLASCHEMA offices. The Basic Healthcare Provision Fund and the Equity Program are free.',
  },
  {
    topic: 'informal_plan',
    matchRe: /\b(informal\s+(?:sector|plan)|family\s+(?:plan|package|cover)|self[\s-]employed|trader|artisan|farmer|market\s+vendor|12,?000|50,?000)\b/i,
    speak:
      'The PLASCHEMA Informal Sector Plan is for traders, artisans, farmers, transport workers, and self-employed residents. It costs 12,000 naira per individual per year, or 50,000 naira per year for a family of six covering the principal, spouse, and up to four biological children under 18. It covers outpatient care, inpatient admissions, antenatal care, delivery including caesarean section where it is medically required, care after birth, diagnostics, emergency care, and essential medicines across accredited facilities in all 17 LGAs. Dental care is included in the family cover, not in the cover for one person. Eye care is not included. You can enrol through this helpline or online, and it is paid online at enrollments.plaschema.app/pay/informal.',
  },
  {
    topic: 'formal_plan',
    matchRe: /\b(formal\s+sector|civil\s+servant|government\s+worker|private\s+company|salary\s+deduction|1\.75|3\.25)\b/i,
    speak:
      'The PLASCHEMA Formal Sector Plan covers civil servants, state and local government workers, and employees of registered private organisations in Plateau State. The total monthly contribution is 5 percent of basic salary: 1.75 percent from the employee and 3.25 percent from the employer. It covers the principal, spouse, and up to four biological children under 18 for comprehensive outpatient, inpatient, maternity, diagnostic, pharmacy, dental and eye services. Enrolment is handled through your HR or payroll office, or at PLASCHEMA headquarters in Jos.',
  },
  {
    // Asked about old people, the line gave one free plan and not the one that names them (24 Dec 2026).
    topic: 'free_plans',
    matchRe:
      /\b(?:free\s+(?:plan|scheme|treatment|care|health\s*care|medical|insurance)|(?:treatment|care|plan|insurance)\b[^?.]{0,20}\bfree|(?:elderly|old\s+(?:people|person|man|woman)|aged|disab\w+|widows?|cannot\s+afford|can'?t\s+afford)\b[^?.]{0,60}\b(?:free|plan|scheme|cover\w*|insurance|enrol\w*|register)|(?:free|plan|scheme|cover\w*|insurance|enrol\w*|register)\b[^?.]{0,60}\b(?:elderly|old\s+(?:people|person|man|woman)|aged|disab\w+|widows?|pregnant)|(?:(?:i\s+am|i'm|is|aged?)\s+(?:6[5-9]|[7-9]\d)|pensioners?|retired|retirees?)\b[^?.]{0,60}\b(?:free|plan|scheme|cover\w*|insurance|enrol\w*|register|join))\b/i,
    notRe: /\b(bhcpf|basic\s+healthcare\s+provision|equity|tiship|informal|formal|family\s+(?:plan|package|cover)|toll[\s-]*free)\b/i,
    speak:
      'PLASCHEMA has two free plans. The Equity Program is for the poorest and most vulnerable: pregnant women from the poorest households, children under five, people over 65 and persons with disabilities. The Basic Healthcare Provision Fund, or BHCPF, is for very low-income households and people who cannot afford regular premiums. Both give basic care, mother and child care, essential medicines and referrals at no cost. Neither is automatic: who qualifies is decided through community-based targeting, and PLASCHEMA\'s team or the LGA office can confirm it. Anyone who does not qualify can join the Informal Sector Plan, 12,000 naira a year for one person.',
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
      'The student plan, also called TISHIP, the Tertiary Institutions Social Health Insurance Programme, is for students in tertiary and secondary institutions in Plateau State. It starts from 5,000 naira a year. Registration and payment are handled through your institution health centre, which gives the exact amount. It covers outpatient care, hospital admission, emergency care, prescribed medicines, referrals, eye care and a yearly health check. It does not cover maternity or dental care.',
  },
  {
    topic: 'drug_copay',
    matchRe: /\b((?:drugs?|medicines?|medications?|prescriptions?)\b[^?.]{0,30}\b(?:free|cover\w*|pay|cost)|(?:free|cover\w*|pay\s+for)\b[^?.]{0,30}\b(?:drugs?|medicines?|medications?|prescriptions?)|co-?pay|copayment|10\s*percent|10%|drug\s+policy|out\s+of\s+stock|medicine\s+cost|pay\s+for\s+drugs|prescribed\s+medicines)\b/i,
    speak:
      'For Formal and Informal Sector enrollees, covered medicines are given at no cost at the facility. For BHCPF and Equity enrollees, approved essential medicines are free. Where cost-sharing applies to a medicine, the enrollee pays only 10 percent and PLASCHEMA pays the remaining 90 percent. If your hospital pharmacy is out of stock, take your doctor prescription and a photocopy of your PLASCHEMA ID card to any PLASCHEMA-accredited pharmacy.',
  },
  {
    // Every question about cover, whatever treatment is named: the two lists, and what to say about one on neither.
    topic: 'what_is_covered',
    matchRe: /\b(cover(?:s|ed|age)?|benefits?|benefit\s+package|referral|without\s+(?:a\s+)?(?:referral|going\s+to\s+my\s+clinic))\b/i,
    notRe: /\b(children|spouse|husband|wife|family|parents?|students?|start|begin|expir\w+|laps\w+|active|letter)\b/i,
    speak:
      'PLASCHEMA covers outpatient consultations and treatment, hospital admission, antenatal care, delivery including caesarean section where it is medically required, care after birth, immunizations and treatment of childhood illnesses, essential and prescribed medicines, laboratory tests, X-rays and ultrasounds, surgery that is medically necessary, emergency care, and referral to bigger hospitals. BHCPF and the Equity Program give basic care and essential medicines. Dental care is covered on the Formal Sector Plan and the family plan, and eye care on the Formal Sector Plan and the student plan. The student plan does not cover maternity care. Not covered on any plan: Cosmetic or aesthetic procedures, experimental treatment, specialized implants that are not on the approved list, treatment abroad, self-inflicted injuries, and conditions arising from criminal activity. For a treatment that is not on either list, PLASCHEMA\'s team has to confirm whether it is covered. Care starts at the registered primary healthcare facility, whose doctor refers the patient to a bigger hospital when it is needed. In an emergency, any accredited hospital can be used without a referral.',
  },
  {
    topic: 'enrolment_steps',
    matchRe: /\b(how\s+(?:do\s+i|to)\s+enrol|how\s+(?:do\s+i|to)\s+register|requirements\s+for\s+enrol|(?:what|which)\s+(?:documents?|papers?|things)\b[^?.]{0,40}\b(?:enrol\w*|register|join|need|bring)|documents\s+needed\s+to\s+enrol|what\s+do\s+i\s+need\s+to\s+enrol)\b/i,
    speak:
      "To enrol in PLASCHEMA, you need a passport photograph, a valid ID card such as a NIN slip, voter's card, driver's licence or international passport, your National Identification Number, proof of residence, and birth certificates for any children under 18. You also choose your primary healthcare facility, and your fingerprints and photograph are taken. For the Informal Sector Plan, you can enrol online at enrollments.plaschema.app and pay 12,000 naira for one person or 50,000 naira for a family of six. I can also start your enrolment on this call.",
  },
  {
    topic: 'all_plans_pricing',
    matchRe:
      /\b(how\s+much|premiums?|cost|price|pricing|health\s+plans|types?\s+of\s+(?:plan|scheme)|(?:what|which|list|all|any|different|available|other|your|the)\b[^?.]{0,30}\b(?:plans|schemes|packages))\b/i,
    // The price of a treatment is not the price of a plan, nor is a dose ("how much should I take?").
    notRe: /\b((?:should|can|do|must)\s+(?:i|he|she|we|they)\s+(?:take|give)|malaria|typhoid|treatment|treat|test|scan|x-?ray|surgery|operation|admission|delivery|caesarean|consultation|bill|charged?|teaching\s+hospital|juth)\b/i,
    speak:
      'PLASCHEMA has five plans. First, the Formal Sector Plan, for civil servants and staff of registered organisations: 5 percent of basic salary each month, 1.75 percent from the employee and 3.25 percent from the employer. Second, the Informal Sector Plan, for traders, artisans, farmers and the self-employed: 12,000 naira a year for one person, or 50,000 naira a year for a family of six. Third, the Basic Healthcare Provision Fund, BHCPF, free for vulnerable people. Fourth, the Equity Program, free for the poorest households, pregnant women, children under five, people over 65 and persons with disabilities among them. Fifth, the student plan, TISHIP, for students of tertiary and secondary institutions, from 5,000 naira a year, paid through their school.',
  },
  {
    topic: 'opening_times',
    matchRe: /\b(?:(?:what\s+time|when|what\s+days?)\b[^?.]{0,20}\b(?:open|close)|(?:open|closed?)\s+(?:on\s+|at\s+|during\s+)?(?:the\s+)?(?:mondays?|tuesdays?|wednesdays?|thursdays?|fridays?|saturdays?|sundays?|weekends?|today|tomorrow|now)|your\s+(?:office\s+)?address)\b/i,
    notRe: /\b(hospitals?|clinics?|pharmac(?:y|ies)|facilit(?:y|ies)|medical\s+centre|phc|laborator(?:y|ies)|email|e-mail|portal|enrol\w*)\b/i,
    speak: CONTACT_AND_HOURS,
  },
  {
    topic: 'contact_and_hours',
    matchRe: /\b(toll[\s-]*free|free\s+(?:to\s+)?call|(?:call|line|number)\s+(?:is\s+)?free|airtime|call\s+credit|charged\s+for\s+(?:this|the)\s+call|office\s+hours|where\s+(?:is|are)\s+(?:your|the|plaschema)\b.{0,20}\b(?:offices?|located|headquarters)|your\s+offices?|opening\s+hours|when\s+are\s+you\s+open|helpline\s+number|phone\s+number|headquarters|office\s+address|email\s+address|website|how\s+to\s+contact\s+plaschema)\b/i,
    speak: CONTACT_AND_HOURS,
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
