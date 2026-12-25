/**
 * Case lifecycle and complaint classification (PRD §10).
 *
 * Shared by the conversation engine (which opens cases) and the API (which
 * moves them), so both agree on what a stage means and which moves are legal.
 *
 * ── The rules the lifecycle enforces ────────────────────────────────────────
 *
 *  - Stages move along RECEIVED → CLASSIFIED → ASSIGNED → UNDER_REVIEW →
 *    ACTION_IN_PROGRESS → RESOLVED → CLOSED, may skip FORWARD (a case can be
 *    assigned straight from received), and may be REOPENED from resolved or
 *    closed. Nothing moves backwards except through REOPENED, so the history
 *    always reads as what happened.
 *  - RESOLVED needs an outcome. "Referral is not resolution": a case handed to
 *    an MDA is still open until somebody records what was actually done.
 *  - CLOSED needs RESOLVED first. A case cannot be closed unresolved.
 */

export const CASE_STAGES = [
  'RECEIVED',
  'CLASSIFIED',
  'ASSIGNED',
  'UNDER_REVIEW',
  'ACTION_IN_PROGRESS',
  'RESOLVED',
  'CLOSED',
  'REOPENED',
] as const;
export type CaseStageName = (typeof CASE_STAGES)[number];

const ORDER: Record<CaseStageName, number> = {
  RECEIVED: 0,
  REOPENED: 0,
  CLASSIFIED: 1,
  ASSIGNED: 2,
  UNDER_REVIEW: 3,
  ACTION_IN_PROGRESS: 4,
  RESOLVED: 5,
  CLOSED: 6,
};

/** null when the move is allowed, otherwise the reason it is not. */
export function caseTransitionProblem(
  from: CaseStageName,
  to: CaseStageName,
  opts: { outcome?: string | null } = {},
): string | null {
  if (from === to) return `The case is already ${to.toLowerCase().replace(/_/g, ' ')}.`;
  if (to === 'REOPENED') {
    return from === 'RESOLVED' || from === 'CLOSED' ? null : 'Only a resolved or closed case can be reopened.';
  }
  if (to === 'CLOSED' && from !== 'RESOLVED') return 'A case must be resolved, with its outcome recorded, before it is closed.';
  if (to === 'RESOLVED' && !(opts.outcome ?? '').trim()) {
    return 'Record what was actually done to resolve it. A referral to an MDA is not a resolution.';
  }
  if (from === 'CLOSED') return 'A closed case must be reopened first.';
  if (ORDER[to] < ORDER[from]) return `A case cannot move back from ${from.toLowerCase()} to ${to.toLowerCase()}; reopen it instead.`;
  return null;
}

/** The legacy TicketStatus a stage corresponds to, so older screens agree. */
export function ticketStatusForStage(stage: CaseStageName): 'OPEN' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' {
  switch (stage) {
    case 'RECEIVED':
    case 'CLASSIFIED':
    case 'REOPENED':
      return 'OPEN';
    case 'RESOLVED':
      return 'RESOLVED';
    case 'CLOSED':
      return 'CLOSED';
    default:
      return 'IN_PROGRESS';
  }
}

export interface ComplaintClass {
  category: string;
  sensitive: boolean;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  /** Service deadline in days for this category, before an officer sets one. */
  serviceDays: number;
}

/**
 * What enrollees report about their cover, in their own words. Tighter than the
 * `health` words below: "My doctor said I should not eat salt" reports nothing.
 */
const PLACE = String.raw`(?:hospital|clinic|health cent(?:er|re)|facility|pharmacy|dispensary|phc)`;
const SUPPLY = String.raw`(?:drugs?|medicines?|medication|doctors?|nurses?|staff|lab|laboratory)`;
const KIN = String.raw`(?:wife|husband|son|daughter|child(?:ren)?|baby|mother|father|mum|dad|brother|sister|family|parents?|relative|grand\w+|uncle|aunt|patient)`;
/** Whoever should have given the care, in English or Pidgin. */
const CARER = String.raw`(?:${PLACE}s?|nurses?|doctors?|staff|they|dem)`;
/** Paying to join or renew, and "pay attention", are not being charged for care. */
const NOT_TO_JOIN = String.raw`(?! attention)(?!.{0,40}\b(?:premium|contribution|renew\w*|enrol\w*|plans?|scheme|registration)\b)`;
const SERVICE_PROBLEMS = [
  new RegExp(String.raw`\b(?:no|not enough) ${SUPPLY}\b.{0,30}\b${PLACE}\b`, 'i'),
  new RegExp(String.raw`\b${PLACE}\b.{0,20}\b(?:has|have|had|get) no ${SUPPLY}\b`, 'i'),
  new RegExp(String.raw`\b(?:ran|run|running|is|are) out of ${SUPPLY}\b`, 'i'),
  new RegExp(String.raw`(?<!\bi )\brefus(?:e|ed|es|ing) (?:to (?:treat|attend|see|accept|take|give|admit|help|serve)\b|(?:my|our|the|his|her) (?:plaschema )?card\b|(?:me|us)\b|(?:my|his|her|our) ${KIN}\b|my \w+ (?:treatment|care|drugs))`, 'i'),
  // "did not attend to", "has still not treated", "won't admit", "nobody attended to me", "I was not attended to".
  new RegExp(String.raw`\b${CARER}\b.{0,30}\b(?:(?:did|do|does|will|would|has|have|is|are)(?: still| yet| even)*(?: ?n[o']?t)|won'?t|never|no (?:gree|wan|want|fit|dey))(?: still| yet| even| been| want to)* (?:attend|treat|admit)(?:ed|ing)?\b`, 'i'),
  /\b(?:nobody|no one|no doctor|no nurse)\b.{0,15}\battend(?:ed|s|ing)?\b/i,
  /\b(?:was|were|been|am|is|are) (?:still |yet )?(?:not|never) (?:yet |been )*(?:attended to|treated|admitted)\b(?! with\b)/i,
  // Paid for what the cover should pay; what is paid to join is not that.
  new RegExp(
    String.raw`\b${CARER}\b.{0,20}\b(?:(?:charg|collect|demand)(?:e|ed|es|s|ing)? (?:money|cash|payment|me|us|(?:my|his|her|our) \w+)|(?:ask(?:ed|s|ing)?|want(?:s|ed)?|insist(?:s|ed|ing)?)(?: on)?(?: me| us| him| her| my \w+)? ?(?:for )?(?:money|cash|payment|(?:to|make \w+) pay)|(?:said|say|says|insist\w*)(?: that)? (?:i|we|he|she|make (?:i|we)) (?:must |should |have to |has to |go )?pay)\b${NOT_TO_JOIN}`,
    'i'
  ),
  /\bcard (?:(?:is|has|does) ?)?(?:not|n'?t)(?: yet)?(?: been)? (?:work(?:ing)?|activated|accepted|ready|printed)\b/i,
  new RegExp(String.raw`\b${CARER}\b.{0,20}\b(?:charged|collected|demanded|took) (?:n|₦)?\d[\d,.]*k?\b${NOT_TO_JOIN}`, 'i'),
  new RegExp(String.raw`\b(?:was|were) (?:asked|told|made|forced) to pay\b${NOT_TO_JOIN}`, 'i'),
  /\bcard (?:was|is|has been|got|don) (?:refused|rejected|declined|invalid|not valid)\b/i,
  /\brejected (?:my|our|his|her|the) (?:plaschema )?card\b/i,
  // Sent away, detained, or treated without respect.
  /\b(?:sent|turned|drove|chased) (?:me|us|him|her|my \w+) (?:away|back|out)\b/i,
  new RegExp(String.raw`\b${CARER}\b.{0,15}\b(?:detained|insulted|abused|slapped|shouted at|(?:was|were|is|are) (?:very |so )?rude)\b`, 'i'),
  new RegExp(String.raw`\bwaiting (?:at|in) (?:the |your |this )?(?:\w+ )?${PLACE}\b.{0,15}\bsince\b`, 'i'),
  // Hausa: they refused me; they asked for money.
  /\bsun (?:ki|ƙi) (?:kar[bɓ]a\w*|duba|kula|yi)\b/i,
  /\bsun (?:nemi|tambayi|karbi|karɓi) (?:ku[dɗ]i|ku[dɗ]in)\b/i,
];
/** A complaint about a facility or the card, which is PLASCHEMA's to act on. */
export const isServiceProblem = (text: string) => SERVICE_PROBLEMS.some((r) => r.test(text));

const CATEGORIES: Array<{ category: string; re: RegExp; sensitive?: boolean; priority?: ComplaintClass['priority']; days?: number }> = [
  { category: 'misconduct', re: /\b(bribe|bribery|extort\w*|corrupt\w*|misconduct|harass\w*|asked (me )?for money|demanded money|abuse of office)\b/i, sensitive: true, priority: 'HIGH', days: 14 },
  { category: 'security', re: /\b(security|insecurity|thieves|theft|robbery|attack|cult(ists)?|gunmen|kidnap\w*|vigilante)\b/i, sensitive: true, priority: 'HIGH', days: 3 },
  { category: 'environment', re: /\b(erosion|gully|deforest\w*|pollution|oil spill|mining pit|flooding|drainage blocked|blocked drain)\b/i, priority: 'HIGH', days: 7 },
  { category: 'water', re: /\b(no water|water shortage|water supply|borehole|pipe burst|burst pipe|tap water|water board)\b/i, priority: 'MEDIUM', days: 7 },
  { category: 'roads', re: /\b(pot ?holes?|damaged road|bad road|road (is|has) (damaged|collapsed|broken|washed)|bridge (collapsed|broken|damaged)|road repair)\b/i, priority: 'MEDIUM', days: 30 },
  { category: 'waste', re: /\b((?<!\b(?:they|dem|nurses?|doctors?|staff|hospital|clinic|always|still|i|we|you) )refuse(?! (?:to|me|us|him|her|them|my|our|his|the|treatment|care))|waste|rubbish|garbage|dump(site|ing)?|sanitation)\b/i, priority: 'MEDIUM', days: 7 },
  { category: 'electricity', re: /\b(no light|power outage|transformer|electricity|street ?lights?)\b/i, priority: 'MEDIUM', days: 14 },
  { category: 'project', re: /\b(abandoned project|project (was |has been )?abandoned|uncompleted project|contractor (left|abandoned))\b/i, priority: 'MEDIUM', days: 30 },
  { category: 'health', re: /\b(hospital|clinic|health cent(er|re)|no drugs|nurses?|doctors?) .*(not|no|never|refus|closed|absent)/i, priority: 'HIGH', days: 7 },
  { category: 'education', re: /\b(school|teachers?|classroom) .*(not|no|never|closed|absent|collapsed|leaking)/i, priority: 'MEDIUM', days: 14 },
  { category: 'service_delay', re: /\b(delay(ed)?|still waiting|waited for|no response|have not (been )?(attended|responded)|since (last )?(month|week|year))\b/i, priority: 'MEDIUM', days: 14 },
];

/** Classify a citizen's report from their own words. Defaults to 'other'. */
export function classifyComplaint(text: string): ComplaintClass {
  // "They refuse to treat my wife" is about care, whatever other word is in it; only misconduct comes before it.
  const care = !CATEGORIES[0].re.test(text) && isServiceProblem(text);
  if (care) return { category: 'health', sensitive: false, priority: 'HIGH', serviceDays: 7 };
  for (const c of CATEGORIES) {
    if (c.re.test(text)) {
      return { category: c.category, sensitive: !!c.sensitive, priority: c.priority ?? 'MEDIUM', serviceDays: c.days ?? 14 };
    }
  }
  return { category: 'other', sensitive: false, priority: 'MEDIUM', serviceDays: 14 };
}

/**
 * Matters PLASCHEMA cannot act on, however real: the phone line says so and
 * logs nothing, and so does WhatsApp. "No water at our hospital" is about care.
 */
const NOT_PLASCHEMA = new Set(['security', 'environment', 'water', 'roads', 'waste', 'electricity', 'project', 'education']);
const CARE_OR_COVER =
  /\b(hospitals?|clinics?|health|facilit(?:y|ies)|pharmac(?:y|ies)|dispensary|phc|wards?|maternity|labou?r room|theatre|laborator(?:y|ies)|patients?|treatment|drugs?|medicines?|doctors?|nurses?|midwi(?:fe|ves)|plaschema|cards?|enrol\w*|premiums?|insurance|cover(?:age)?)\b/i;
export const isAboutCare = (text: string) => CARE_OR_COVER.test(text);
export function isNotPlaschemas(text: string): boolean {
  return NOT_PLASCHEMA.has(classifyComplaint(text).category) && !CARE_OR_COVER.test(text);
}

/** Words that mean "do not use my name". */
export function wantsAnonymity(text: string): boolean {
  return /\b(anonymous(ly)?|don'?t (use|mention|reveal|give) my name|do not (use|mention|reveal|give) my name|keep my name|without my name|hide my (name|identity))\b/i.test(text);
}

/** Is this message a report that should become a case? */
export function looksLikeComplaint(text: string): boolean {
  if (/\b(file a complaint|make a complaint|lodge a complaint|i want to complain|report (a|an|the)\b|complaint|petition)\b/i.test(text)) return true;
  if (isServiceProblem(text)) return true;
  return CATEGORIES.slice(0, 8).some((c) => c.re.test(text)) && /\b(there is|there's|we have|our|my|in (our|my)|since|for (\d+|two|three|many) (days|weeks|months))\b/i.test(text);
}
