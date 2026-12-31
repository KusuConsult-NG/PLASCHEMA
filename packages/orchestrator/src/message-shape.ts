import { isServiceProblem } from '@ace/database';

/**
 * What KIND of message this is: a question to look up, or something to act on.
 *
 * The tool branches match on topic words ("appointment", "complaint", "cost
 * of"), and a topic word is in a question as often as in a request. "How do I
 * file a complaint?" opened one; "What is the cost of the informal plan?" handed
 * the enrollee to a queue. These helpers look
 * at the shape of the sentence, and the tool branches ask them first.
 */

/** "Good morning. Please, ..." says nothing about what the sentence is. */
const OPENING =
  /^(?:\W|\b(?:hello|hi|hey|good (?:day|morning|afternoon|evening)|please|pls|kindly|abeg|sir|ma|madam|ok|okay|so|and|but)\b)+/i;

const QUESTION = [
  /^(?:who|whose|whom|what|what'?s|where'?s|why|which|how)\b/i,
  // "When it rains the drain in our street floods" is a report.
  /^(?:where|when) (?:is|are|was|were|will|do|does|did|can|could|would|should|has|have|exactly)\b/i,
  /^(?:(?:is|are|was|were|does|did|has) (?!not\b)|(?:do|have) (?:you|we|i|they|people|the)\b)/i,
  // "Do hospitals charge money?" asks for the rule.
  /^(?:do|does|will|would|can|could|should|must|may) (?:an?|the|any|all|every|they|hospitals?|clinics?|doctors?|nurses?|pharmac(?:y|ies)|facilit(?:y|ies))\b[^.]*\?$/i,
  /^(?:can|could|would|will) (?:you|someone) (?:please |kindly )?(?:tell|explain|let me know|give me (?:information|details))\b/i,
  /^(?:tell|remind) (?:me|us) (?:about|more|who|what|where|when|why|which|how|if|whether|the)\b/i,
  /^(?:i|we)(?: want|'?d like| would like| need) to (?:know|find out|ask)\b/i,
  /^(?:i|we)(?: want|'?d like| would like| need) (?:the |your |some |more )?(?:address|location|directions?|contact|phone number|information|info|details|opening hours)\b/i,
];

/** "Can I make a complaint?" says nothing yet for a case to hold. */
const MAY_I_COMPLAIN =
  /^(?:can|could|may) (?:i|we) (?:file|make|lodge|report|open|submit) (?:an? )?(?:complaint|petition|ticket|case|report)\W*$/i;

const sentencesOf = (text: string): string[] =>
  text
    .split(/(?<=[.?!])\s+|\n+/)
    .map((s) => s.replace(OPENING, '').trim())
    .filter(Boolean);

const isQuestionSentence = (s: string) => MAY_I_COMPLAIN.test(s) || QUESTION.some((r) => r.test(s));

/** Every sentence of it asks for information; none states or requests anything. */
export function isInformationQuestion(text: string): boolean {
  const sentences = sentencesOf(text);
  return sentences.length > 0 && sentences.every(isQuestionSentence);
}

/** Something is wrong, whether it is stated or asked: "Why is there no light?" */
const PROBLEM =
  /\b(?:no (?:water|light|power|electricity|drugs|response|teachers?|doctors?|nurses?)|not working|broken|burst|leaking|blocked|damaged|abandoned|uncompleted|collapsed|shortage|outage|pot ?holes?|bad road|erosion|flooding|demand(?:ed|ing) money|bribe|extort\w*|harass\w*|refus(?:ed|ing) (?:to|my|our)|still waiting|not (?:yet )?(?:been )?(?:activated|accepted|cleared|collected|fixed|repaired|paid|attended))\b/i;

/** "How do I report…", "Where can I complain…": asking the way, not reporting. */
const HOW_TO = /^(?:how|where|who|when) (?:do|can|could|should|would|may|must) (?:i|we|someone|one)\b/i;

/**
 * The part of a message that may open a case: everything except the questions
 * that only ask for information or for the way. Empty when that is all it is.
 */
export function reportedPart(text: string): string {
  return sentencesOf(text)
    .filter((s) => !isQuestionSentence(s) || (!HOW_TO.test(s) && PROBLEM.test(s)) || (/^why\b/i.test(s) && isServiceProblem(s)))
    .join(' ');
}

/** "appointment", meaning a visit to book rather than somebody being appointed. */
export function asksForAnAppointment(text: string): boolean {
  if (/\bappointments? of\b/i.test(text)) return false;
  if (!isInformationQuestion(text)) return true;
  return (
    /\b(?:book|get|make|schedule|have|need|want|fix|arrange|reserve)\b[^.?!]{0,20}\bappointments?\b/i.test(text) ||
    (/\bappointments?\b/i.test(text) && /\b(?:available|free|open|slots?)\b/i.test(text))
  );
}

/** A question that is itself the request to join: "How do I register?" */
export function asksToRegister(text: string): boolean {
  return (
    /\bhow (?:do|can) (?:i|we) (?:register|join|enrol|enroll|sign up)\b/i.test(text) &&
    !/\b(?:register|enrol|enroll) (?:my|our|a|an|the) (?!self|child|children|family|wife|husband|mother|father|parents?|son|daughter)/i.test(text)
  );
}

// ── Asking for a person ──────────────────────────────────────────────────────

const PERSON_REQUEST = [
  /\b(?:speak|talk|chat) (?:to|with) (?:an? |the |your )?(?:(?:real|live|human|customer (?:care|service)) )*(?:agent|person|human|representative|operator|colleague)\b/i,
  // "I was told to speak to someone at the ministry" is not a request, so
  // "someone" needs the citizen to be the one asking.
  /(?:^\W*|\b(?:i|we) (?:want|need|would like|wish) to |\b(?:i|we)'?d like to |\b(?:can|could|may) (?:i|we) |\blet me |\bplease )(?:speak|talk|chat) (?:to|with) (?:someone|somebody)\b/i,
  /\b(?:connect|transfer|put) (?:me|us)(?: through)? (?:to|with) (?:an? |the |your )?(?:(?:real|live|human|customer (?:care|service)) )*(?:agent|person|human|representative|operator|someone|somebody)\b/i,
  /\bcustomer (?:care|service) (?:agent|representative)\b/i,
  /^\W*(?:an? )?(?:agent|representative)(?: please)?\W*$/i,
  /\bhuman agent\b|\bagent please\b|\brepresentative please\b|\bi (?:need|want) (?:a|an) (?:real )?(?:person|human|agent|representative)\b|\bget me a human\b|\bspeak to human\b/i,
];

/** Asking for a person, in any of the ways the bot's own messages suggest. */
export const wantsAPerson = (text: string): boolean => PERSON_REQUEST.some((r) => r.test(text));

// ── Greetings ────────────────────────────────────────────────────────────────

const GREETING = /\b(?:hello|hi|hiya|hey|greetings|good (?:day|morning|afternoon|evening))\b/gi;
const GREETING_EXTRAS = /\b(?:there|sir|ma|madam|dear|all|everyone|please|to you|how are you(?: doing)?(?: today)?|sarah)\b/gi;

/** Nothing but a greeting. "Hello, who is the governor?" is a question. */
export function isOnlyGreeting(text: string): boolean {
  if (text.search(GREETING) === -1) return false;
  return !/[\p{L}\p{N}]/u.test(text.replace(GREETING, ' ').replace(GREETING_EXTRAS, ' '));
}

// ── A case already reported ──────────────────────────────────────────────────

/** A reference as `generateTicketNumber` writes it, not an amount of money. */
const REFERENCE = String.raw`(?:REF-(?:BK|RS)-)?(?<![\da-z₦#,.])#?(?:[1-9]\d{4,5})(?!\d|[.,]\d|\s*(?:naira|people|persons|households|litres|k\b))`;
const CASE_WORD = String.raw`(?:complaints?|petitions?|tickets?|case|report)`;
const UPDATE =
  /\b(?:updates?|status|progress|news|outcome|result|stage|track|follow(?:ing)?[- ]?up|feedback|heard|how far|what (?:has )?happen(?:ed|ing)|what about|resolved|solved|assigned|looked into)\b/i;
/**
 * Words that ask after a case only beside it: "has my complaint been attended
 * to". "The nurse treated me badly" and "nobody attended to me" are complaints.
 */
const UPDATE_BESIDE = new RegExp(
  String.raw`\b${CASE_WORD}(?: (?:that |which )?(?:i|we) \w+)?(?: (?:has|have|is|was|been|being|not|yet|still|never|be|hasn'?t|isn'?t|wasn'?t))+ (?:treated|attended|received|handled)\b|` +
    String.raw`\b(?:check(?:ing)?|results?|receive[ds]?|treat(?:ed|ing)?|attend(?:ed|ing)?|handl(?:e|ed|ing))\b(?: \w+){0,2} (?:my|our|the) (?:\w+ )?${CASE_WORD}\b`,
  'i'
);
/** Making one now: "I want to make my complaint: ...", "My complaint is the hospital ...". */
const MAKING_ONE =
  /\b(?:to|please|let me|can i) (?:make|file|lodge|register|submit|open|log|send|drop) (?:my|our|this|a|an) (?:\w+ )?(?:complaint|petition|report|case)\b|\bhere is (?:my|our) (?:complaint|report|case)\b|\bmy (?:complaint|report|case) is (?!not|still|yet|pending|open|closed|resolved|solved|treated|under|with|being|delayed|assigned)/i;

const digitsOf = (s: string) => s.replace('#', '').toUpperCase();

/** Every number in the message that could be a case reference. */
export const caseReferencesIn = (text: string): string[] => [
  ...new Set((text.match(new RegExp(REFERENCE, 'gi')) ?? []).map(digitsOf)),
];

/** Is this about a case they have already reported, rather than a new one? */
export function asksAboutExistingCase(text: string): boolean {
  if (/\b(?:another|new|second) (?:complaint|petition|ticket|case|report)\b/i.test(text)) return false;

  const ref = new RegExp(REFERENCE, 'i');
  if (ref.test(text)) {
    // The number on its own, the number of a case, or "any update on 48213".
    if (new RegExp(`^\\W*${REFERENCE}\\W*$`, 'i').test(text)) return true;
    if (
      new RegExp(
        String.raw`\b(?:${CASE_WORD}|reference|ref)(?:\s+(?:reference|ref|number|no\.?|id|is))*[\s:#*.]*${REFERENCE}`,
        'i'
      ).test(text)
    ) return true;
    if (UPDATE.test(text) && new RegExp(String.raw`\b(?:on|for|of|about)\s+${REFERENCE}\W*$`, 'i').test(text)) return true;
  }

  if (MAKING_ONE.test(text) || !(UPDATE.test(text) || UPDATE_BESIDE.test(text))) return false;
  return (
    // "my complaint", "our last petition"; never "my court case", "my police report".
    /\b(?<!\bin )(?:my|our) (?:(?:last|earlier|previous|first|water|road|refund) )*(?:complaints?|petitions?|tickets?|case|report|refund(?: request)?)\b(?! (?:card|sheet|file)\b)/i.test(text) ||
    /\b(?:complaint|petition|ticket|case|report) (?:that |which )?(?:i|we) (?:made|filed|sent|lodged|submitted|raised|gave|opened|reported)\b/i.test(text)
  );
}

/** "Does the plan cover snake bite?" asks what is covered. Nobody in it is ill now. */
export function asksWhatIsCovered(text: string): boolean {
  return (
    isInformationQuestion(text) &&
    /\b(?:cover(?:s|ed|age)?|plans?|benefits?|insurance)\b/i.test(text) &&
    !/\b(?:(?:my|our) (?!plans?\b|cover\b|card\b|insurance\b|scheme\b|benefits?\b)\w+|he|she|him|her|they|someone|somebody|i am|i'm|now|just)\b/i.test(text)
  );
}
