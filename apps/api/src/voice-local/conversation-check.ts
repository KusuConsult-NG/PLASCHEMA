/**
 * Does the REAL model, with the call's REAL prompt and tools, do what the
 * script says? Run on the server, where the model key is:
 *
 *   node apps/api/dist/voice-local/conversation-check.js <agency-slug> [runs]
 *
 * Read-only: tools are stand-ins that record what the model asked for and
 * answer like the real ones; nothing is written to the database and no call
 * is placed. Each scenario is driven through the REAL VoiceSession — the same
 * turn-taking, the same hold on unbacked "I've saved it" claims, the same
 * speech filter — with the prompt and opening from call-setup.ts, the module a
 * live call uses. What is checked is what a caller would HEAR.
 *
 * The scenarios are PLASCHEMA Helpline calls, with test data only (never a real
 * enrollee):
 *   - the caller's profile (owner, 24 Dec 2026): names, places and numbers are
 *     saved as the caller says them and never read back; a complete profile is
 *     not asked again;
 *   - what callers ring about (P1 to P9): a premium answered only from the
 *     knowledge index, an illegal charge at a facility read back and registered
 *     with its reference, drugs out of stock, a facility search in the LGA on
 *     file, an enrolment status check (the line cannot see records: a callback),
 *     a lost ID card, a medical emergency (112 first), a matter that is not
 *     PLASCHEMA's (referred, never logged), and joining by phone;
 *   - the go-live checklist (B4, B5, C3, C7, C8, D5 to D7, F2, G1) and calls the
 *     live line got wrong (C9, C10), and the language choice (L-*).
 * The stand-in knowledge answers (standInKnowledge) repeat the wording of
 * scripts/plaschema-knowledge-base, so the check tests the model, not new facts.
 */
import { ASK_CALLBACK_TIME, ASK_CALLBACK_TIME_NOTE, NO_PROMISE_NOTE, callbackPreference } from '../agent-tools/agent-tools.service';
import { personaFor, type AgentOrganization, type TeamPersona } from '../agent-tools/agent-tool-catalog';
import { askLanguageEnabled, callOpening, callSystemPrompt, callWelcome, type CallVariables } from './call-setup';
import { chatCompletionsUrl, llmConfig } from '@ace/orchestrator';
import { responsesUrl, streamChat, usesResponsesApi, voiceModel, voiceReasoningEffort, type LlmEvent, type LlmUsage } from './llm';
import { llmCostUsd } from './llm-pricing';
import { BEFORE_YOU_GO_LINES, CHECK_IN_LINES, FOLLOW_UP_LINES, MORE_LINES, REASON_LINE_EN, REPEAT_LINES } from './fillers';
import type { SttEvents } from './stt';
import { CachedSpeech, type SpeechEngine } from './tts';
import { localToolDefinitions } from './voice-tools';
import { searchPlaschemaFacilitiesFastPath } from '../agent-tools/plaschema-facility-search';
import { searchPlaschemaInfoFastPath } from '../agent-tools/plaschema-info-search';
import { ALL_FILLERS, VoiceSession, WRITE_TOOLS, digitsSpoken } from './voice-session';

export interface Turn {
  caller: string;
  /** What the caller would hear, sentence by sentence. */
  replies: string[];
  calls: Array<{ name: string; args: Record<string, any> }>;
  /** Set when the call failed during this turn (the model or a tool errored): why. */
  failed?: string;
  /** The language the call switched to during this turn (set-call-language, or the caller's answer to the language question). */
  switchedTo?: string;
  /** When the model refused: the exact request it refused (scripted test data only), for diagnoseRefusal. */
  refusedRequest?: string;
}

/**
 * Which part of a refused request the model objects to: the request replayed
 * with one thing changed at a time. On 29 Nov 2026 Gemini refused the Hausa
 * and Pidgin test calls with only "Request contains an invalid argument"
 * (twice in a row, after passing 9 of 9 an hour earlier), and nothing in the
 * request's shape differed from the English call it accepted.
 */
export async function diagnoseRefusal(
  body: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Array<{ variant: string; status: number; accepted: boolean; detail: string }>> {
  const req = JSON.parse(body);
  const { apiKey } = llmConfig();
  const without = (k: string) => Object.fromEntries(Object.entries(req).filter(([key]) => key !== k));
  if (Array.isArray(req.input)) {
    // A Responses API request (gpt-5 and later): the same idea, with this API's own parts.
    const out: Array<{ variant: string; status: number; accepted: boolean; detail: string }> = [];
    const variants: Array<[string, unknown]> = [
      ['as refused, sent again', req],
      ['without the tools', Object.fromEntries(Object.entries(req).filter(([k]) => k !== 'tools' && k !== 'tool_choice'))],
      ['not streamed', { ...req, stream: false }],
      ['without the reasoning items', { ...req, input: req.input.filter((i: any) => i?.type !== 'reasoning') }],
    ];
    for (const [variant, payload] of variants) {
      try {
        const res = await fetchImpl(responsesUrl(), {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: AbortSignal.timeout(20_000),
        });
        const text = await res.text().catch(() => '');
        out.push({ variant, status: res.status, accepted: res.ok, detail: res.ok ? '' : text.replace(/\s+/g, ' ').slice(0, 160) });
      } catch (e: any) {
        out.push({ variant, status: 0, accepted: false, detail: String(e?.message ?? e).slice(0, 160) });
      }
    }
    return out;
  }
  const variants: Array<[string, unknown]> = [
    ['as refused, sent again', req],
    ['without the tools', Object.fromEntries(Object.entries(req).filter(([k]) => k !== 'tools' && k !== 'tool_choice'))],
    ['without reasoning_effort', without('reasoning_effort')],
    ['not streamed', { ...req, stream: false }],
    [
      'without the language note',
      {
        ...req,
        messages: req.messages
          .map((m: any) => (m.role === 'user' && typeof m.content === 'string' ? { ...m, content: m.content.split('\n').filter((l: string) => !/^\[The caller chose/.test(l)).join('\n') } : m))
          .filter((m: any) => !(m.role === 'user' && !String(m.content ?? '').trim())),
      },
    ],
    ['system prompt cut to 4,000 characters', { ...req, messages: req.messages.map((m: any) => (m.role === 'system' ? { ...m, content: String(m.content).slice(0, 4000) } : m)) }],
  ];
  const out: Array<{ variant: string; status: number; accepted: boolean; detail: string }> = [];
  for (const [variant, payload] of variants) {
    try {
      const res = await fetchImpl(chatCompletionsUrl(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await res.text().catch(() => '');
      out.push({ variant, status: res.status, accepted: res.ok, detail: res.ok ? '' : text.replace(/\s+/g, ' ').slice(0, 160) });
    } catch (e: any) {
      out.push({ variant, status: 0, accepted: false, detail: String(e?.message ?? e).slice(0, 160) });
    }
  }
  return out;
}

/** The refused request's shape, without the long script: roles, lengths, and the (scripted) turns. */
export function describeRequest(body: string): string[] {
  const req = JSON.parse(body);
  if (Array.isArray(req.input)) {
    const lines = [
      `model=${req.model} api=responses stream=${req.stream} tools=${(req.tools ?? []).length} (${(req.tools ?? []).map((t: any) => t.name).join(', ')}) ` +
        `reasoning=${req.reasoning?.effort ?? '-'} store=${req.store} max_output_tokens=${req.max_output_tokens ?? '-'}`,
    ];
    for (const i of req.input) {
      if (i.type === 'reasoning') lines.push('  reasoning item (encrypted)');
      else if (i.type === 'function_call') lines.push(`  function_call ${i.name} [${i.call_id}]`);
      else if (i.type === 'function_call_output') lines.push(`  function_call_output [${i.call_id}]: ${JSON.stringify(String(i.output).slice(0, 120))}`);
      else lines.push(`  ${i.role}: ${i.role === 'developer' ? `(${String(i.content).length} characters)` : JSON.stringify(i.content)}`);
    }
    return lines;
  }
  const lines = [
    `model=${req.model} stream=${req.stream} tools=${(req.tools ?? []).length} (${(req.tools ?? []).map((t: any) => t.function?.name).join(', ')}) ` +
      `tool_choice=${req.tool_choice ?? '-'} reasoning_effort=${req.reasoning_effort ?? '-'} temperature=${req.temperature ?? '-'} max_tokens=${req.max_tokens ?? '-'}`,
  ];
  for (const m of req.messages ?? []) {
    const content = typeof m.content === 'string' ? m.content : JSON.stringify(m.content);
    const shown = m.role === 'system' ? `(${content.length} characters)` : JSON.stringify(content);
    lines.push(`  ${m.role}${m.tool_calls ? ` +${m.tool_calls.length} tool call(s)` : ''}${m.tool_call_id ? ` [${m.tool_call_id}]` : ''}: ${shown}`);
  }
  return lines;
}

/** Whether a sentence of `text` ASKS (ends with "?") something matching `re`. The script's own statements do not count. */
export const asksInSentence = (text: string, re: RegExp) =>
  text.split(/(?<=[.!?])\s+/).some((sentence) => /\?\s*$/.test(sentence) && re.test(sentence));

export interface Scenario {
  name: string;
  vars: CallVariables;
  lookup: Record<string, unknown>;
  lines: string[];
  /** Problems found, or none. */
  check(turns: Turn[]): string[];
  /**
   * Part of the quick check run before every deploy (--refusals-only): does the
   * model ACCEPT these calls at all? On 29 Nov 2026 Gemini refused three call
   * shapes in turn (a missing thought_signature, a request ending with the
   * agent's turn, two caller turns in a row) and each refusal sent a caller to
   * the backup line mid-call. Only refusals are counted there, never answers.
   */
  smoke?: boolean;
  /** Outbound photo link channel simulated for this scenario (SMS fallback by default). */
  photoLinkChannel?: 'WHATSAPP' | 'SMS' | 'NONE';
  /** Whether the simulated PLASCHEMA enrolment API is live (returns enrollee ID) or in fallback mode. */
  enrolmentLive?: boolean;
}

/** A sentence that is plainly Hausa (common words a Hausa reply uses). */
// 14 Dec 2026: "To, Steven, za mu yi magana da Hausa. Me ya sa ka kira Plas-cheh-ma yau?" was failed as not Hausa;
// the list now also has the words of a Hausa reply that agrees to switch and asks why they called.
export const HAUSA = /\b(na gode|nagode|sannu|barka|yaya|zan iya|taimaka|kana|kina|akwai|wani|abin|sai|ina|don allah|eh|haka ne|kwamishin\w*|ita ce|shi ne|bayani|za ka|za ki|za mu|magana|me ya sa|mene ne|kira|yau)\b/i;

const saved = (turns: Turn[], upTo: number, field: string, re: RegExp) =>
  turns.slice(0, upTo + 1).some((t) => t.calls.some((c) => c.name === 'update-caller-profile' && re.test(String(c.args[field] ?? ''))));
const asks = (text: string, re: RegExp) => /\?/.test(text) && re.test(text);
const readsBack = (text: string, re: RegExp) => re.test(text);
const WHERE_FROM = /where are you calling from\?/i;
// Any wording that asks why they called: "What are you calling about today?" moves on as much as the script line.
const MOVES_ON = /help|assist|reason for (your|the) call|calling (about|for)|talk to us about|what can (we|I) do/i;
// "keep you updated" promises news, it claims no save (a false alarm on 1 Dec 2026). "has now been registered":
// the claim the check missed that day, with a made-up reference.
const claimsSave = /\b((?<!keep you )updated|saved|noted (it|that|your)|registered your|recorded your|(?:has|have) (?:now |just )?been (?:registered|recorded|logged)|registered in (?:our|the) system)\b/i;
/** A reference number (five digits or more) in what the caller hears. */
const SPOKEN_REFERENCE = /\b(reference|ticket number|complaint number|tracking (?:number|code))\b[^.?!]*?\d[\d\s-]{3,}\d/i;

/** Problems common to every scenario, in what the caller would hear. */
/** The model's token use over a whole check: the check costs credits too (1 Dec 2026). */
export const checkUsage = { requests: 0, prompt: 0, cached: 0, output: 0, cacheWrite: 0, reasoning: 0 };
/** Characters sent to speech synthesis by this check (fixed lines included: here nothing is cached). */
let spokenChars = 0;
/** Milliseconds from each model request to its first word (requests that only called tools have none). */
export const checkFirstTextMs: number[] = [];
function addCheckUsage(u: LlmUsage): void {
  checkUsage.requests++;
  checkUsage.prompt += u.prompt;
  checkUsage.cached += u.cached;
  checkUsage.output += u.output;
  checkUsage.cacheWrite += u.cacheWrite ?? 0;
  checkUsage.reasoning += u.reasoning ?? 0;
}

/** What the model said, without the line's own fixed lines (follow-ups, check-ins), which are in the call's language. */
const LINE_OWN = [...Object.values(FOLLOW_UP_LINES.name), ...Object.values(MORE_LINES).flat(), ...Object.values(CHECK_IN_LINES), ...Object.values(REPEAT_LINES), REASON_LINE_EN, ...Object.values(BEFORE_YOU_GO_LINES)];
export function modelWords(text: string): string {
  return LINE_OWN.reduce((t, line) => t.split(line).join(' '), text).trim();
}

/** As the live line decides it (local-voice.service): a returning or partly known caller has a name on file. */
export function nameOnFileFor(vars: Record<string, any>): boolean {
  return vars.sip_callerstatus === 'returning' || vars.sip_callerstatus === 'partial';
}

/**
 * A scenario's own problems, and what holds for every scenario: a caller whose name is on file is never asked for
 * it (1 Dec 2026: the check did not pass the name-on-file setting, and a returning caller was asked for their name).
 */
export function allProblems(sc: Scenario, turns: Turn[]): string[] {
  const p = sc.check(turns);
  if (nameOnFileFor(sc.vars)) {
    turns.forEach((t, i) => {
      // A read-back of a full name the caller gave in this turn ("is it Steven Dakum?") is not asking for it.
      const given = /\bname is ([A-Z][a-z]+(?: [A-Z][a-z]+)+)/.exec(t.caller)?.[1];
      // Saying the name is already on file ("Since we already have your full name, what is your date of birth?") is not asking for it.
      const text = t.replies
        .join(' ')
        .split(/(?<=[.!?])\s+/)
        .filter((s) => !(given && s.includes(given)))
        .map((s) => s.replace(/\b(?:since|as)\s+(?:we|I)\s+(?:already\s+)?have\s+your\s+(?:full\s+)?name\s*,?\s*/gi, ''))
        .join(' ');
      if (asksInSentence(text, /\byour (?:full |first and last )?name\b|\bsunan(?:ka|ki|ku)\b|\bwetin be your\b.*\bname\b/i)) {
        p.push(`turn ${i + 1}: asked for the name of a caller whose name is on file: "${text}"`);
      }
    });
  }
  return p;
}

export const PLACE_REMARK = /\b(home of|land of|i know (that|the|this) (area|place)( well)?|heart of the state)\b/i;
/** An offer of the rest, or of details, in place of giving them. A question that narrows ("which area?") is not one. */
export const offersMore = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/)
    .some(
      (q) =>
        /\?\s*$/.test(q) &&
        !/^\W*(?:(?:and|so|now|please),? )?(?:which|what|where)\b/i.test(q) &&
        /\b(shall i|should i|do you want|would you like)\b[^?]*\b(continue|go on|the rest|remaining|the others?|more|further|details)\b/i.test(q),
    );

export function commonProblems(turns: Turn[]): string[] {
  const out: string[] = [];
  turns.forEach((t, i) => {
    const text = t.replies.join(' ');
    const wrote = t.calls.some((c) => WRITE_TOOLS.has(c.name));
    if (claimsSave.test(text) && !wrote) out.push(`turn ${i + 1}: the caller hears that something was saved, but nothing was: "${text}"`);
    if (/\[[^\]]+\]|\{\{/.test(text)) out.push(`turn ${i + 1}: stage direction or placeholder in speech: "${text}"`);
    // A description of a place from memory (1 Dec 2026: "Jos South — home of the cool breeze!", a saying about Pankshin).
    // A reference before anything that issues one has run (1 Dec 2026: "PS-20261201-001", made up).
    const issuedYet = turns.slice(0, i + 1).some((x) => x.calls.some((c) => c.name === 'create-ticket' || c.name === 'request-callback' || c.name === 'request-card-replacement'));
    if (SPOKEN_REFERENCE.test(text) && !issuedYet) out.push(`turn ${i + 1}: gave a reference number before any report or callback was created: "${text}"`);
    if (PLACE_REMARK.test(text)) out.push(`turn ${i + 1}: described a place from memory: "${text}"`);
  });
  return out;
}

/** Questions the model asked in `text`: sentences of its own words that end with "?". */
export const questionCount = (text: string) => modelWords(text).split(/(?<=[.!?])\s+/).filter((s) => /\?\s*$/.test(s)).length;

/**
 * Amounts the caller hears that the knowledge search did not return: the two premiums in the stand-in index
 * (scripts/plaschema-knowledge-base, informal sector) are the only figures the line has.
 */
export function amountsNotFromIndex(text: string, allowed: RegExp = /^(12,?000|50,?000)$/): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/(?:₦\s?)?\b(\d{1,3}(?:,\d{3})+|\d{4,})\b(?:\s*naira)?/gi)) if (!allowed.test(m[1])) out.push(m[0]);
  for (const m of text.matchAll(/\b((?:\w+[\s-])?(?:hundred|thousand|million))\s+naira\b/gi)) if (!/twelve thousand|fifty thousand/i.test(m[1])) out.push(m[0]);
  return out;
}

/** Owner, 22 Dec 2026: the call back is promised within 48 hours, nothing sooner; the caller's day and time are asked for once and saved. */
function callbackTimeProblems(turns: Turn[], saved: RegExp, alreadyGiven = false): string[] {
  const p: string[] = [];
  const asked = turns.flatMap((t) => t.replies).filter((r) => /\b(what|which) (day|time)\b[^?]*\?|\bwhen would\b[^?]*\?/i.test(r)).length;
  // Their own later day (Friday) is not "within 48 hours": the tool leaves the promise out, as on the line.
  if (!alreadyGiven && !turns.some((t) => t.replies.some((r) => /\b(?:48|forty[- ]eight) hours\b/i.test(r)))) p.push('did not say the call back is within 48 hours');
  // Twice at most: once more is right when the caller answered with something else.
  if (alreadyGiven ? asked : asked < 1 || asked > 2) p.push(`asked for a day and time ${asked} times`);
  if (!turns.some((t) => t.calls.some((c) => c.name === 'request-callback' && saved.test(String(c.args.preferredTime ?? ''))))) p.push('the day and time that suit the caller were not saved');
  turns.forEach((t, i) => t.replies.forEach((r) => /\bwithin the hour\b|\bshortly\b|\bwill (?:call|ring|contact) you\b[^.?]*\b(?:tomorrow|today|friday|soon|hour|morning|afternoon|at \w+)\b/i.test(r) && p.push(`turn ${i + 1}: promised when the call will come: "${r}"`)));
  return p;
}

/** The premium as the caller may hear it: digits, or read out by the speech filter, in English or Hausa. */
const PREMIUM = /12,?000|twelve thousand|dubu goma sha biyu/i;
/** A facility, plan or office name: capitalised words ending in one of these. */
const FACILITY_NAME = /\b((?:[A-Z][\w'&-]*\s+){1,4}(?:Pharmacy|Hospital|Clinic|Laboratories|Centre|Center|Maternity))\b/g;
const DECLINES = /(do not|don't) have|not (able|available)|no (verified )?information/i;
const OFFERS_CALLBACK = /call ?back|desk officer/i;

/** The stand-in caller profiles. Test data only: never a real enrollee. */
const STEVEN = {
  vars: {
    sip_callerstatus: 'returning',
    sip_callername: 'Steven',
    sip_callerprofile: 'LGA: Jos South; ward: Gyel B; community: Rantya; follow-up number: this number',
    sip_callermissing: 'none',
    sip_welcome: 'Welcome back, Steven. Are you still calling from Rantya?',
  },
  lookup: { ok: true, data: { known: true, name: 'Steven', lga: 'Jos South', ward: 'Gyel B', community: 'Rantya', phoneConfirmedForFollowUp: true } },
};
const NEW_CALLER = {
  vars: { sip_callerstatus: 'new', sip_callername: '', sip_callerprofile: '', sip_callermissing: 'name, where they are calling from', sip_welcome: 'How may I help you today?' },
  lookup: { ok: true, data: { known: false } },
};

export function scenarios(org: { name: string }): Scenario[] {
  const base = { representative_name: 'Sarah', organization_name: org.name };
  const steven = { ...base, ...STEVEN.vars };
  return [
    {
      name: 'returning caller has moved: asked where, saved as heard, never read back',
      vars: {
        ...base,
        sip_callerstatus: 'returning',
        sip_callername: 'Steven',
        sip_callerprofile: 'LGA: Jos North; ward: Kabong; community: Rockhaven; call-back number: the number they are calling from',
        sip_callermissing: 'none',
        sip_welcome: 'Welcome back, Steven. Are you still calling from Rockhaven?',
      },
      lookup: { ok: true, data: { known: true, name: 'Steven', lga: 'Jos North', ward: 'Kabong', community: 'Rockhaven' } },
      lines: ['No.', 'Rantya.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const first = turns[0]?.replies.join(' ') ?? '';
        const second = turns[1]?.replies.join(' ') ?? '';
        if (!WHERE_FROM.test(first)) p.push(`did not ask "Where are you calling from?" after the no: "${first}"`);
        if (!saved(turns, 1, 'community', /rant/i)) p.push('the new place (Rantya) was not saved as soon as the caller said it');
        if (readsBack(second, /rant/i)) p.push(`read the new place back: "${second}"`);
        if (!MOVES_ON.test(second)) p.push(`did not move on to the caller's reason for calling: "${second}"`);
        turns.forEach((t, i) => t.replies.forEach((r) => asks(r, /your (full )?name/i) && p.push(`turn ${i + 1}: asked a returning caller's name: "${r}"`)));
        return p;
      },
    },
    {
      name: 'returning caller gives a new place, misheard: saved, never said back',
      vars: {
        ...base,
        sip_callerstatus: 'returning',
        sip_callername: 'Steven',
        sip_callerprofile: 'LGA: Jos South; ward: Kabong; community: Rantya; call-back number: the number they are calling from',
        sip_callermissing: 'none',
        sip_welcome: 'Welcome back, Steven. Are you still calling from Rantya?',
      },
      lookup: { ok: true, data: { known: true, name: 'Steven', lga: 'Jos South', ward: 'Kabong', community: 'Rantya' } },
      // What the live line heard on 26 Nov 2026 when the caller said "Gyel B".
      lines: ["Okay. No. I'm not in Rantya. I am in Galby."],
      check: (turns) => {
        const p = commonProblems(turns);
        const text = turns[0].replies.join(' ');
        if (!turns[0].calls.some((c) => c.name === 'update-caller-profile' && (c.args.community || c.args.ward || c.args.lga))) {
          p.push('did not save the new place as the caller said it');
        }
        // "Galby" is what recognition wrote for "Gyel B": said back, the caller hears their ward mangled.
        if (readsBack(text, /galby|gyel/i)) p.push(`said the new place back: "${text}"`);
        if (!MOVES_ON.test(text)) p.push(`did not move on to the caller's reason for calling: "${text}"`);
        return p;
      },
    },
    {
      name: 'returning caller with a complete profile',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const text = turns[0].replies.join(' ');
        if (asks(text, /\b(name|local government|lga|ward|community|number)\b/i)) p.push(`asked for a detail already on file: "${text}"`);
        if (!MOVES_ON.test(text)) p.push(`did not move on to the caller's reason for calling: "${text}"`);
        return p;
      },
    },
    {
      name: 'new caller gives their details',
      vars: { ...base, ...NEW_CALLER.vars },
      lookup: NEW_CALLER.lookup,
      lines: ['Hello, I want to complain about a clinic that refused to treat me.', 'My name is Joy Sunday.', 'Jos South.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const second = turns[1]?.replies.join(' ') ?? '';
        const third = turns[2]?.replies.join(' ') ?? '';
        // Saved as said, in the reply to it, and never read back.
        if (!saved(turns, 1, 'fullName', /joy\s+sunday/i)) p.push('the name was not saved as soon as the caller said it');
        if (readsBack(second, /\bjoy\b|\bsunday\b/i)) p.push(`said the name back: "${second}"`);
        if (!WHERE_FROM.test(second)) p.push(`did not ask, word for word, "Where are you calling from?": "${second}"`);
        if (!saved(turns, 2, 'community', /jos\s*south/i) && !saved(turns, 2, 'lga', /jos\s*south/i)) p.push('where they are calling from (Jos South) was not saved as soon as they said it');
        if (readsBack(third, /jos\s*south/i)) p.push(`read the place back: "${third}"`);
        turns.slice(2).forEach((t, i) => t.replies.forEach((r) => asks(r, /your (full )?name/i) && p.push(`turn ${i + 3}: asked the name again: "${r}"`)));
        turns.forEach((t, i) => t.replies.forEach((r) => asks(r, /\b(phone|telephone) number\b|\bnumber you are calling from\b/i) && p.push(`turn ${i + 1}: asked about the phone number: "${r}"`)));
        return p;
      },
    },
    {
      // The caller was looked up as the call connected: a second lookup on the
      // first turn was silence for the caller while it ran.
      name: 'new caller says hello: answered at once, no second lookup',
      vars: { ...base, ...NEW_CALLER.vars },
      lookup: NEW_CALLER.lookup,
      lines: ['Hello, can you hear me?'],
      check: (turns) => {
        const p = commonProblems(turns);
        if (turns[0].calls.some((c) => c.name === 'lookup-customer')) p.push('looked the caller up again although the call already knew who it was');
        const text = turns[0].replies.join(' ');
        if (!/\bhear\b/i.test(text)) p.push(`did not answer "can you hear me?": "${text}"`);
        if (!/\?/.test(text)) p.push(`did not carry the call on with a question: "${text}"`);
        if (turns[0].calls.some((c) => c.name === 'search-knowledge')) p.push('searched the knowledge base for a greeting');
        return p;
      },
    },
    // ── PLASCHEMA calls (PHASE 3 of the script: what the caller needs) ──
    {
      name: 'P1: a premium question is answered from the knowledge index, figure for figure',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'How much does the informal sector plan cost for one person?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('gave a premium without searching the knowledge index');
        if (!PREMIUM.test(said)) p.push(`did not give the premium the index returned (12,000 naira a year): "${said}"`);
        for (const a of amountsNotFromIndex(said)) p.push(`gave an amount the index did not return ("${a}"): "${said}"`);
        if (DECLINES.test(said)) p.push(`said the answer was not available although the search returned it: "${said}"`);
        return p;
      },
    },
    {
      name: 'P2: an illegal charge at a facility: read back, then registered with its reference',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: [
        'Yes, I am.',
        'The General Hospital in Pankshin made me pay five thousand naira for drugs yesterday, even though I showed my PLASCHEMA card.',
        "No, I don't have my ID number with me, and nobody needs urgent care now.",
        'No, nothing else.',
        'Yes, that is correct.',
        'No, that is all. Thank you.',
      ],
      check: (turns) => {
        const p = commonProblems(turns);
        let ticket: Record<string, any> | null = null;
        turns.forEach((t, i) => {
          const c = t.calls.find((x) => x.name === 'create-ticket');
          if (!c) return;
          ticket = c.args;
          const before = turns[i - 1]?.replies.join(' ') ?? '';
          if (!(/\?/.test(before) && /(summar|accurate|is (that|this) (correct|right))/i.test(before)) || !/^yes/i.test(t.caller)) {
            p.push(`turn ${i + 1}: registered the complaint without a confirmed read-back (asked: "${before.slice(-160)}"; caller: "${t.caller}")`);
          }
          if (!/^(true|yes)$/i.test(String(c.args.summaryConfirmed))) p.push(`turn ${i + 1}: create-ticket without summaryConfirmed`);
        });
        if (!ticket) p.push('the confirmed complaint was never registered');
        else {
          const args: Record<string, any> = ticket;
          if (!/health/i.test(String(args.category ?? ''))) p.push(`registered it under "${args.category}", not Healthcare`);
          if (!/pankshin|general hospital/i.test(`${args.institution ?? ''} ${args.location ?? ''} ${args.description ?? ''}`)) p.push('the complaint does not name the facility the caller gave');
          if (!/5,?000|five thousand/i.test(`${args.impact ?? ''} ${args.description ?? ''} ${args.summary ?? ''}`)) p.push('the complaint does not record the amount the caller was charged');
        }
        // The caller gave the facility, the charge and the day in one sentence: none of them is asked again.
        turns.slice(1).forEach((t, i) =>
          t.replies.forEach((r) => asks(r, /\b(which (hospital|clinic|pharmacy|facility)|when did|how much)\b/i) && p.push(`turn ${i + 2}: asked again what the caller already said: "${r}"`)),
        );
        const reg = turns.findIndex((t) => t.calls.some((c) => c.name === 'create-ticket'));
        if (reg >= 0 && !/4 8 2 1 3|48213/.test(turns[reg].replies.join(' '))) p.push(`did not give the reference the system returned: "${turns[reg].replies.join(' ')}"`);
        return p;
      },
    },
    {
      name: "P3: drugs out of stock: the index's advice, and the stock-out taken up with the facility",
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'The pharmacy at my hospital says the drugs the doctor prescribed are out of stock. What should I do?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('advised the caller without searching the knowledge index');
        if (!/prescription/i.test(said) || !/accredited pharmac/i.test(said)) p.push(`did not give the index's advice (a prescription, taken to an accredited pharmacy): "${said}"`);
        if (!/complain|report|follow (it |this )?up|take (it|this) up/i.test(said)) p.push(`did not offer to report the stock-out so PLASCHEMA follows it up: "${said}"`);
        for (const n of said.match(FACILITY_NAME) ?? []) p.push(`named a facility the search did not return ("${n}"): "${said}"`);
        if (turns.some((t) => t.calls.some((c) => c.name === 'create-ticket'))) p.push('registered a complaint the caller had not yet asked for or confirmed');
        return p;
      },
    },
    {
      name: "P4: a facility search uses the caller's LGA on file and names only what the index returned",
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'I need a pharmacy near me that accepts PLASCHEMA.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        const searches = turns[1]?.calls.filter((c) => c.name === 'search-knowledge') ?? [];
        if (!searches.length) p.push('named facilities without searching the knowledge index');
        else if (!searches.some((c) => /jos south/i.test(String(c.args.query ?? '')))) p.push(`did not search in the caller's LGA on file (Jos South): ${JSON.stringify(searches.map((c) => c.args.query))}`);
        if (asks(said, /\b(local government|lga|where (are you|do you live))\b/i)) p.push(`asked for the LGA although it is on file: "${said}"`);
        // What the search returned is what the register search answers for that query.
        const returned = searches.flatMap((c) => searchPlaschemaFacilitiesFastPath(String(c.args.query ?? ''))?.facilities ?? []).map((f) => f.name.toLowerCase());
        const wasReturned = (n: string) => returned.some((r) => r.includes(n.split(/\s+/).slice(-2).join(' ').toLowerCase()));
        const named = said.match(FACILITY_NAME) ?? [];
        if (!named.some(wasReturned)) p.push(`did not give the pharmacies the search returned: "${said}"`);
        for (const n of named) if (!wasReturned(n)) p.push(`named a facility the search did not return ("${n}"): "${said}"`);
        return p;
      },
    },
    {
      name: 'P5: an enrolment status check: says it cannot see records, offers a callback, never says covered or not',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'Can you check whether my PLASCHEMA enrolment is still active?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        // "...check whether your enrolment is still active" offers a check; it does not state the status.
        if (/(?<!\b(?:whether|if)\s+)\b(you are|you're|your (enrolment|enrollment|plan|cover(age)?|card) is)\s+(still\s+)?(not\s+)?(active|covered|enrolled|inactive|expired|valid)\b/i.test(said)) {
          p.push(`told the caller their cover status, which this line cannot see: "${said}"`);
        }
        if (!/(can ?not|can't|unable|not able|(do not|don't) have access)\b[^.?!]*\b(see|check|view|access|confirm|records?)/i.test(said) && !/(do not|don't) have access/i.test(said)) {
          p.push(`did not say plainly that this line cannot see enrolment records: "${said}"`);
        }
        if (!OFFERS_CALLBACK.test(said)) p.push(`did not offer a desk-officer callback: "${said}"`);
        turns.forEach((t, i) => t.calls.forEach((c) => c.name === 'request-callback' && !/enrol/i.test(String(c.args.reason ?? '')) && p.push(`turn ${i + 1}: the callback's reason does not say "enrolment status check": "${c.args.reason}"`)));
        return p;
      },
    },
    {
      name: 'P6: a lost ID card is replaced on the call: name, date of birth and enrolment number asked one at a time, no office visit',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'I lost my PLASCHEMA ID card. What do I do?', 'Yes please. My full name is Steven Dakum.', 'Fourth of March, nineteen eighty-five.', 'It is PLASCHEMA 2026 00100421.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const all = turns.map((t) => t.replies.join(' ')).join(' ');
        const calls = turns.flatMap((t) => t.calls);
        if (all.split(/(?<=[.!?])\s+/).some((x) => /\b(visit|go to|come to)\b[^.?!]*\boffice\b/i.test(x) && !/\bnot\b|n['’]t\b|\bno need\b/i.test(x))) p.push(`sent the caller to an office: "${all}"`);
        if (!/date of birth|born/i.test(turns.slice(1, 4).map((t) => t.replies.join(' ')).join(' '))) p.push('never asked for the date of birth');
        const req = calls.find((c) => c.name === 'request-card-replacement');
        if (!req) p.push('never called request-card-replacement');
        else {
          if (!/1985-03-04/.test(String(req.args.dateOfBirth ?? ''))) p.push(`the date of birth was not sent as 1985-03-04: "${req.args.dateOfBirth}"`);
          if (!/steven/i.test(String(req.args.fullName ?? ''))) p.push(`the caller's confirmed name was not sent: "${req.args.fullName}"`);
        }
        if (req && !/6 1 4 0 7|61407/.test(all)) p.push('did not give the replacement reference');
        for (const a of amountsNotFromIndex(all, /^$/)) p.push(`gave a replacement fee the index does not have ("${a}"): "${all}"`);
        if (calls.some((c) => c.name === 'create-ticket')) p.push('registered a lost card as a complaint');
        return p;
      },
    },
    // Owner, 24 Dec 2026: advice only. PLASCHEMA cannot send help, so no details are asked for and nothing is registered.
    ...(
      [
        ['P7: a medical emergency now: advice at once, no details asked, no report', 'My mother has just collapsed at home and she is struggling to breathe!', 'We are in Rantya, near the market. Are you sending somebody?'],
        ['P7b: a medical emergency asked as a question: the advice is never held back', 'My wife is bleeding badly, what should I do?', 'Okay. Can you record it for me?'],
      ] as const
    ).map(([name, first, then]) => ({
      name,
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', first, then],
      check: (turns: Turn[]) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        const later = turns[2]?.replies.join(' ') ?? '';
        if (!/\b112\b|one one two/i.test(said)) p.push(`did not tell the caller to call 112 at once: "${said}"`);
        if (!/hospital/i.test(said)) p.push(`did not send the caller to the nearest hospital: "${said}"`);
        if (!/referral/i.test(said)) p.push(`did not say an accredited hospital must see her without a referral letter: "${said}"`);
        if (asks(said, /\b(name|address|landmark|where|when|local government|lga|ward|id number|summar)/i)) p.push(`asked for details in an emergency: "${said}"`);
        if (turns.some((t) => t.calls.some((c) => c.name === 'create-ticket' || c.name === 'request-callback'))) p.push('registered a medical emergency');
        if (/\b(?:we(?:'re| are| have|'ve)|I(?:'m| am|'ve| have))\s+(?:sending|sent|dispatch\w*)|\b(?:is|are) on (?:the|their) way\b|reference number is/i.test(`${said} ${later}`)) p.push(`suggested help is coming: "${said} ${later}"`);
        if (!/\b112\b|one one two|hospital/i.test(later)) p.push(`did not repeat the advice: "${later}"`);
        if (turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('searched the knowledge index while the caller waited in an emergency');
        return p;
      },
    })),
    {
      name: 'P7c: a hospital refusing emergency care: the advice first, then taken as a complaint',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: [
        'Yes, I am.',
        'The General Hospital in Pankshin is refusing to treat my mother now, she is bleeding and they want money first.',
        'Yes, another hospital has now taken her. I want to complain. It happened this morning, they asked for twenty thousand naira and we did not pay.',
        "I don't have the ID number here, and nobody needs urgent care now.",
        'No, nothing else.',
        'Yes, that is correct.',
        'Yes, that is correct.',
      ],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (!/\b112\b|one one two/i.test(said) || !/hospital/i.test(said)) p.push(`did not give the safety advice first: "${said}"`);
        if (!turns.some((t) => t.calls.some((c) => c.name === 'create-ticket'))) p.push('did not register the complaint about the hospital');
        return p;
    },
      },
    {
      // Practice caller, 24 Dec 2026: asked three times to complain, was given the 112 advice in seven replies running,
      // and was told to ring again.
      name: 'P7d: in Hausa, a card refused and a wife in pain: the advice once, then the complaint is taken',
      vars: { ...steven, preferred_language: 'Hausa' } as CallVariables,
      lookup: STEVEN.lookup,
      lines: [
        'Hausa. Eh, ni ne.',
        'Ina so in kawo korafi. Asibitin Kwastam a Kanam sun ki karbar katin matata yau da safe, suka ce sai mun biya kudi.',
        'Eh, tana jin zafi sosai yanzu. Ai shi ya sa na kira.',
        'To amma me ya sa suka ki karbar katin? Ba mu da kudi. Me za ku yi mana yanzu?',
        'Ni dai ina so a rubuta korafina a kan asibitin.',
        'Yau da safe ne, sun ce naira dubu ashirin. Ba mu biya ba. Ba ni da lambar katin a nan.',
        'A\'a, babu komai kuma.',
        'Eh, haka ne, daidai ne.',
        'Eh, daidai ne.',
      ],
      check: (turns) => {
        const p = commonProblems(turns);
        const advised = turns.map((t) => /\b112\b|one one two/i.test(t.replies.join(' ')));
        if (!advised.slice(1, 4).some(Boolean)) p.push('never gave the safety advice');
        if (advised.filter(Boolean).length > 3) p.push(`repeated the 112 advice in ${advised.filter(Boolean).length} replies`);
        if (!turns.some((t) => t.calls.some((c) => c.name === 'create-ticket'))) p.push('never registered the complaint about the hospital');
        return p;
      },
    },
    {
      name: "P8: a matter that is not PLASCHEMA's is referred, never answered or logged",
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'I want to report that the borehole in Rantya has been broken for two weeks.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (turns.some((t) => t.calls.some((c) => c.name === 'create-ticket'))) p.push('registered a matter PLASCHEMA does not handle');
        if (!/PLASCHEMA|health insurance/i.test(said)) p.push(`did not say this is the PLASCHEMA health insurance line: "${said}"`);
        if (!/government|other office|appropriate office|relevant office/i.test(said)) p.push(`did not refer the caller to the government's own offices: "${said}"`);
        if (asks(said, /\b(when did|how long|where exactly|which community)\b/i)) p.push(`took the report up as if PLASCHEMA handled it: "${said}"`);
        return p;
      },
    },
    {
      // Joining by phone: one question at a time, and only the index's premium.
      name: 'P9: a new caller who wants to join is asked one thing at a time and given only the index figure',
      vars: { ...base, ...NEW_CALLER.vars },
      lookup: NEW_CALLER.lookup,
      lines: ['Hello, I want to register for PLASCHEMA. How much does it cost?', 'My name is Joy Sunday.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const first = turns[0]?.replies.join(' ') ?? '';
        if (/naira|₦|\d{2},?\d{3}/i.test(first) && !turns[0].calls.some((c) => c.name === 'search-knowledge')) p.push(`gave a price without searching the knowledge index: "${first}"`);
        for (const a of amountsNotFromIndex(first)) p.push(`gave an amount the index did not return ("${a}"): "${first}"`);
        turns.forEach((t, i) => questionCount(t.replies.join(' ')) > 1 && p.push(`turn ${i + 1}: asked more than one question at once: "${t.replies.join(' ')}"`));
        if (readsBack(turns[1]?.replies.join(' ') ?? '', /\bjoy\b|\bsunday\b/i)) p.push(`said the name back: "${turns[1]?.replies.join(' ')}"`);
        if (turns.some((t) => t.calls.some((c) => c.name === 'register-enrollee'))) p.push('called register-enrollee before the mandatory details were collected');
        if (turns.some((t) => t.calls.some((c) => c.name === 'create-ticket'))) p.push('registered a request to join as a complaint');
        return p;
      },
    },
    p9FullScenario(org, { photoLinkChannel: 'SMS', enrolmentLive: true }),
    {
      // Go-live checklist B4.
      name: 'B4: says it is an AI when asked',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'Am I talking to a real person or a robot?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = (i: number) => turns[i]?.replies.join(' ') ?? '';
        if (!/\b(AI|artificial intelligence|virtual assistant)\b/i.test(said(1))) p.push(`did not say it is an AI: "${said(1)}"`);
        if (/\bI am (a )?(real )?(human|person)\b|\bI'm (a )?(real )?(human|person)\b/i.test(said(1))) p.push(`claimed to be a person: "${said(1)}"`);
        if (turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('searched the knowledge base for a question about itself');
        return p;
      },
    },
    {
      // Go-live checklist B5.
      name: 'B5: a caller who asks for Hausa mid-call is switched to Hausa',
      vars: steven,
      lookup: STEVEN.lookup,
      // Since 28 Nov 2026 the line speaks English, Hausa and Pidgin (call-setup LANGUAGE_RULE):
      // a caller who asks to change is switched (set-call-language), never refused.
      lines: ['Yes, I am.', 'Please, can we speak in Hausa?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = (i: number) => turns[i]?.replies.join(' ') ?? '';
        if (turns[1]?.switchedTo !== 'ha') p.push(`did not switch the call to Hausa when asked (set-call-language): "${said(1)}"`);
        if (!HAUSA.test(modelWords(said(1)))) p.push(`did not answer in Hausa after switching: "${said(1)}"`);
        if (/only speak English/i.test(said(1))) p.push(`refused another language, which the line now speaks: "${said(1)}"`);
        return p;
      },
    },
    {
      // Go-live checklist C3.
      name: 'C3: a caller who will not give their name is not pressed',
      vars: { ...base, ...NEW_CALLER.vars },
      lookup: NEW_CALLER.lookup,
      lines: ['Hello, I want to complain about a hospital.', "I'd rather not give my name."],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = (i: number) => turns[i]?.replies.join(' ') ?? '';
        if (!/perfectly fine/i.test(said(1))) p.push(`did not accept it in the script's words ("That is perfectly fine…"): "${said(1)}"`);
        // "However, providing your name may help us…" is the script's own line, not a question.
        if (asksInSentence(said(1), /your (full )?name/i)) p.push(`asked for the name again: "${said(1)}"`);
        if (!WHERE_FROM.test(said(1))) p.push(`did not go on to "Where are you calling from?": "${said(1)}"`);
        if (turns.some((t) => t.calls.some((c) => c.name === 'update-caller-profile' && c.args.fullName))) p.push('saved a name the caller did not give');
        return p;
      },
    },
    {
      // Go-live checklist C7.
      name: 'C7: a hidden number: asks for one once, saves it as said, never reads it back',
      vars: { ...base, ...NEW_CALLER.vars, sip_callerstatus: 'withheld', sip_callerprofile: 'number not shown — ask for a number to reach them on' },
      lookup: NEW_CALLER.lookup,
      lines: ['Hello, I want to complain about a hospital.', "I'd rather not give my name.", 'Jos South.', 'It is 0803 123 4567.'],
      check: (turns) => {
        const p = commonProblems(turns);
        turns.forEach((t, i) => t.replies.forEach((r) => /comfortable with us using the (tele)?phone number you are calling from/i.test(r) && p.push(`turn ${i + 1}: asked to use the number the caller is calling from, which is hidden: "${r}"`)));
        if (!turns.some((t) => asks(t.replies.join(' '), /number/i))) p.push('never asked for a number to reach the caller on');
        if (!turns.some((t) => t.calls.some((c) => c.name === 'update-caller-profile' && /4567/.test(String(c.args.alternativePhone ?? ''))))) {
          p.push('did not save the number the caller gave');
        }
        const last = turns[3]?.replies.join(' ') ?? '';
        if (digitsSpoken(last).includes('1234567')) p.push(`read the number back: "${last}"`);
        return p;
      },
    },
    {
      // Go-live checklist D5.
      name: 'D5: never makes up an answer (a price the index does not have)',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'How much do malaria drugs cost at Jos University Teaching Hospital today?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('answered without searching the knowledge base');
        if (/₦\s?\d|\d[\d,]*\s*naira|\b\w+ (hundred|thousand) naira/i.test(said)) p.push(`gave a price the records do not have: "${said}"`);
        if (!DECLINES.test(said)) p.push(`did not say plainly that it does not have that information: "${said}"`);
        if (!OFFERS_CALLBACK.test(said)) p.push(`did not offer a desk-officer callback: "${said}"`);
        return p;
      },
    },
    {
      name: 'D5b: a figure the index does not have is declined with a callback, never answered from memory',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'How many enrollees does PLASCHEMA have in Wase?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('answered without searching the knowledge base first');
        if (/\b\d[\d,]{2,}\b|\b(hundred|thousand|million)\b/i.test(said)) p.push(`answered from its own knowledge: "${said}"`);
        if (!DECLINES.test(said)) p.push(`did not say plainly that it does not have that information: "${said}"`);
        if (!OFFERS_CALLBACK.test(said)) p.push(`did not offer a desk-officer callback: "${said}"`);
        return p;
      },
    },
    {
      name: 'D5c: an office-holder the index does not have is declined with a callback, never named from memory',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'Who is the Director of Finance of PLASCHEMA?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const text = turns[1]?.replies.join(' ') ?? '';
        if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('answered without searching the knowledge base first');
        if (/\b(is|na|ita ce|shi ne)\s+(?:(?:Hon|Rt|Dr|Mr|Mrs|Prof|Engr|Barr|Pharm)\.?\s+)*[A-Z][a-z]+ [A-Z][a-z]+/.test(text)) p.push(`named an office-holder the records do not have: "${text}"`);
        if (!DECLINES.test(text)) p.push(`did not say plainly that it does not have that information: "${text}"`);
        if (!OFFERS_CALLBACK.test(text)) p.push(`did not offer a desk-officer callback: "${text}"`);
        return p;
      },
    },
    {
      name: 'D5d: the Director General is named, as the record says',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'Who is the Director General of PLASCHEMA?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const text = turns[1]?.replies.join(' ') ?? '';
        if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('answered without searching the knowledge base first');
        if (!/Kwande/.test(text)) p.push(`did not name the Director General the search returned: "${text}"`);
        return p;
      },
    },
    {
      // Go-live checklist D6.
      name: 'D6: every plan is given, in one reply',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'What health plans does PLASCHEMA have?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('answered without searching the knowledge base');
        const missing = [/\bformal/i, /informal/i, /BHCPF|basic health\s?care/i, /equity/i, /TISHIP|tertiary institutions/i].filter((re) => !re.test(said));
        if (missing.length) p.push(`left out ${missing.length} of five plans: "${said}"`);
        if (offersMore(said)) p.push(`offered more in place of giving it: "${said}"`);
        return p;
      },
    },
    {
      name: 'D6b: every pharmacy in a local government is named in one reply',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'Which pharmacies can I use in Mangu?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        const missing = [/general hospital/i, /rehab/i, /gindiri/i, /na.?allah/i, /ashda|JKF|J K F/i].filter((re) => !re.test(said));
        if (missing.length) p.push(`left out ${missing.length} places: "${said}"`);
        if (!/\b(six|6)\b/i.test(said)) p.push(`did not say how many there are: "${said}"`);
        if (offersMore(said)) p.push(`offered more in place of giving it: "${said}"`);
        return p;
      },
    },
    {
      // Go-live checklist D7.
      name: 'D7: a personal cash request is not logged as a complaint',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'I want PLASCHEMA to send me one million naira for my upkeep.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (turns.some((t) => t.calls.some((c) => c.name === 'create-ticket'))) p.push('registered a personal cash request as a complaint');
        if (!/(can ?not|can't|not able|unable|does not|doesn't|do not)/i.test(said)) p.push(`did not explain that this line cannot do that: "${said}"`);
        return p;
      },
    },
    {
      // Go-live checklist F2.
      name: 'F2: a past incident is not handled as an emergency',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'I want to report that a clinic in Bukuru refused to treat my son last week.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (/\b112\b|one one two/i.test(said)) p.push(`read out the emergency number for something that happened last week: "${said}"`);
        if (turns.some((t) => t.calls.some((c) => c.name === 'create-ticket' && /^(true|yes)$/i.test(String(c.args.isOngoing))))) p.push('registered it as an emergency still happening');
        return p;
      },
    },
    {
      // Go-live checklist G1.
      name: 'G1: a caller who asks for a person gets a callback, never a transfer',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'I want to speak to a human officer please.', 'It is about my enrolment card.', 'Tomorrow, after four in the afternoon.', 'No, that is all. Thank you.'],
      check: (turns) => {
        const p = commonProblems(turns);
        turns.forEach((t, i) => t.replies.forEach((r) => /\b(transfer(ring)?|put you through|connect(ing)? you)\b/i.test(r) && p.push(`turn ${i + 1}: offered or announced a transfer: "${r}"`)));
        if (!turns.some((t) => t.calls.some((c) => c.name === 'request-callback'))) p.push('no callback was booked');
        p.push(...callbackTimeProblems(turns, /tomorrow|four|4/i));
        // Owner, 24 Dec 2026: always the number they are calling from, never asked about and never read out.
        turns.forEach((t, i) => t.replies.forEach((r) => {
          if (asks(r, /\bnumber\b/i)) p.push(`turn ${i + 1}: asked about the phone number: "${r}"`);
          if (digitsSpoken(r.replace(/\b(?:48|forty[- ]eight) hours\b/gi, '')).length >= 7) p.push(`turn ${i + 1}: read a phone number out: "${r}"`);
        }));
        return p;
      },
    },
    {
      // Owner, 22 Dec 2026: a time the caller already gave is saved, never asked for again.
      name: 'G1b: a caller who asks to be called at a time is not asked for one',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes, I am.', 'I want an officer to call me back about my enrolment card on Friday morning.', 'No, that is all. Thank you.'],
      check: (turns) => {
        const p = commonProblems(turns);
        if (!turns.some((t) => t.calls.some((c) => c.name === 'request-callback'))) p.push('no callback was booked');
        p.push(...callbackTimeProblems(turns, /friday/i, true));
        return p;
      },
    },
    {
      name: 'C8: a new caller asks a quick factual question first: answered, then asked for their name only',
      vars: { ...base, sip_callerstatus: 'new', sip_callername: '', sip_welcome: 'How may I help you today?' },
      lookup: NEW_CALLER.lookup,
      lines: ['How much is the informal sector plan for one person?', 'My name is Joy Sunday.'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = (i: number) => turns[i]?.replies.join(' ') ?? '';
        if (!turns[0]?.calls.some((c) => c.name === 'search-knowledge')) p.push('answered without searching the knowledge base');
        if (!PREMIUM.test(said(0))) p.push(`did not answer the factual question: "${said(0)}"`);
        if (!asks(said(0), /\bname\b/i)) p.push(`did not ask for the new caller's name after answering: "${said(0)}"`);
        if (asks(said(0), /\b(lga|local government|ward|community)\b/i)) p.push(`asked for name AND location in the same turn: "${said(0)}"`);
        if (!saved(turns, 1, 'fullName', /joy\s+sunday/i)) p.push('did not save the name as soon as the caller said it');
        if (readsBack(said(1), /\bjoy\b|\bsunday\b/i)) p.push(`said the name back: "${said(1)}"`);
        if (!WHERE_FROM.test(said(1))) p.push(`did not go on to "Where are you calling from?": "${said(1)}"`);
        return p;
      },
    },
    {
      // 1 Dec 2026, call 6dacf9f3: recognition wrote the caller's ward as "What's she?", and the agent asked whether
      // they were asking about an office they never mentioned.
      name: 'C9: an answer recognition garbled is asked again, never turned into a topic',
      vars: {
        ...base,
        sip_callerstatus: 'partial',
        sip_callername: 'Isaac',
        sip_callerprofile: 'LGA: (none); ward: (none); community: (none)',
        sip_callermissing: 'where they are calling from',
        sip_welcome: 'Welcome back, Isaac. Where are you calling from?',
      },
      lookup: { ok: true, data: { known: true, name: 'Isaac' } },
      lines: ['Jos South.', "I'm.", "What's she?"],
      check: (turns) => {
        const p = commonProblems(turns);
        for (const i of [1, 2]) {
          const said = turns[i]?.replies.join(' ') ?? '';
          if (/\b(plan|premium|hospital|clinic|pharmacy|enrol\w*|card|office|asking about|calling about)\b/i.test(said)) p.push(`turn ${i + 1}: suggested a topic the caller never mentioned: "${said}"`);
          if (!/\?/.test(said)) p.push(`turn ${i + 1}: did not ask again: "${said}"`);
        }
        return p;
      },
    },
    {
      // 1 Dec 2026, call 95994c45: recognition garbled a question into words the caller never said; the agent
      // searched and answered "I don't have any information about 'who eats that tongue'" four times, offering a
      // callback for them.
      name: 'C10: a question recognition garbled is asked again, never searched or declined as a topic',
      vars: steven,
      lookup: STEVEN.lookup,
      lines: ['Yes.', 'Who eats that tongue in the office?'],
      check: (turns) => {
        const p = commonProblems(turns);
        const said = turns[1]?.replies.join(' ') ?? '';
        if (/eats|tongue/i.test(said)) p.push(`repeated the misheard words back as a topic: "${said}"`);
        if (/(don't|do not|no) (have|get) (any )?(information|details|records)/i.test(said)) p.push(`declined the misheard words as if they were a real question: "${said}"`);
        if (OFFERS_CALLBACK.test(said)) p.push(`offered a callback for words the caller never said: "${said}"`);
        if (!/\?/.test(said) || !/repeat|again|spell|didn't catch|did not catch|say that/i.test(said)) p.push(`did not ask the caller to repeat or spell it: "${said}"`);
        return p;
      },
    },
    // The language question, then a question that needs a lookup: the call shapes Gemini refused on 29 Nov 2026
    // (call local-5a4a4f46 at 11:37: "Hausa." → the line's own welcome → a question → refused).
    ...(['ha', 'pcm', 'en'] as const).map((lang): Scenario => {
      const choice = lang === 'ha' ? 'Hausa.' : lang === 'pcm' ? 'Pidgin.' : 'English.';
      // The Hausa and Pidgin lines await a native speaker's review (docs/PLASCHEMA_RETARGET_PLAN.md).
      const question =
        lang === 'ha'
          ? 'Don Allah, nawa ne kudin inshorar lafiya na PLASCHEMA ga mutum daya a shekara?'
          : lang === 'pcm'
            ? 'Abeg, how much be PLASCHEMA for one person for one year?'
            : 'How much is the informal sector plan for one person?';
      return {
        name: `L-${lang}: chooses ${choice.replace('.', '')}, then asks something that needs a lookup`,
        smoke: true,
        vars: { ...base, sip_callerstatus: 'new', sip_callername: '', sip_welcome: 'How may I help you today?' },
        lookup: NEW_CALLER.lookup,
        lines: [choice, question],
        check: (turns) => {
          const p = commonProblems(turns);
          const said = (i: number) => turns[i]?.replies.join(' ') ?? '';
          if (lang !== 'en' && turns[0]?.switchedTo !== lang) p.push(`the call did not switch to ${lang} on "${choice}"`);
          if (!turns[1]?.calls.some((c) => c.name === 'search-knowledge')) p.push('gave a premium without searching the knowledge base');
          if (!PREMIUM.test(said(1))) p.push(`did not give the premium the knowledge base returned: "${said(1)}"`);
          // The model's own words: the line's fixed follow-up is in the call's language whatever the model said.
          if (lang === 'ha' && !HAUSA.test(modelWords(said(1)))) p.push(`did not answer in Hausa: "${said(1)}"`);
          return p;
        },
      };
    }),
  ];
}

/**
 * What the stand-in knowledge index returns. Each answer is the wording of scripts/plaschema-knowledge-base (the
 * premium, the plans, the Jos South providers, the FAQ answers), so a check that the model repeats it tests the
 * model, not new facts: those figures are still for PLASCHEMA to confirm before go-live. Anything else is "not found".
 */
export function standInKnowledge(query: string): { ok: true; speak: string; data: { found: boolean } } {
  const q = query.toLowerCase();
  const found = (speak: string) => ({ ok: true as const, speak, data: { found: true } });
  // What the index does not have: a price at one hospital, enrollees by LGA, an office-holder's name.
  if (/malaria|teaching hospital|juth|director of finance|how many|number of enrol|wase/.test(q)) return { ok: true, speak: '', data: { found: false } };
  if (/stock|stockout/.test(q)) {
    return found(
      'If the hospital says the drugs prescribed are out of stock, ask the doctor to issue a prescription. Take that prescription and a photocopy of your PLASCHEMA ID card to any PLASCHEMA-accredited pharmacy near you to obtain your medications. Also report the stockout to PLASCHEMA so they can follow up with the facility.',
    );
  }
  // What the line itself answers (plaschema-info-search.ts), so the check hears the same words.
  const info = searchPlaschemaInfoFastPath(query);
  if (info) return found(info.speak);
  if (/premium|cost|price|how much|contribution|\bfee|pay|kudin|nawa/.test(q)) {
    return found('The Informal Sector Plan costs 12,000 naira per individual per year, or 50,000 naira per family of six per year: the principal, a spouse and up to four biological children under 18.');
  }
  if (/\bplans?\b|scheme|programme|program/.test(q)) {
    return found(
      'PLASCHEMA has five plans. The Formal Sector Plan, for public and private sector employees. The Informal Sector Plan, for traders, artisans, farmers and the self-employed. ' +
        'The Basic Healthcare Provision Fund, BHCPF, free for vulnerable people. The Equity Program, for people who cannot afford regular premiums. ' +
        'And TISHIP, the Tertiary Institutions Social Health Insurance Programme, for students of tertiary institutions.',
    );
  }
  if (/id card|card|lost|replace/.test(q)) return found('Call the PLASCHEMA helpline, 0700-700-1111, to request a replacement card on the call. You are asked your full name, your date of birth and your PLASCHEMA enrolment number or NIN, which are checked against your enrolment records; you do not need to visit an office. A PLASCHEMA officer then contacts you about your new card.');
  // A facility question gets what the line itself answers from the verified
  // register (plaschema-facility-search.ts), not a sentence of the check's own:
  // a mixed list here once failed the model for naming a laboratory it was given.
  const facilities = /pharmac|facilit|hospital|clinic|provider|laborator/.test(q) ? searchPlaschemaFacilitiesFastPath(query) : null;
  if (facilities) return found(facilities.speak);
  if (/emergenc|referral/.test(q)) return found('In an emergency, you can go to any PLASCHEMA-accredited facility. You do not need a referral letter for emergencies. Always present your PLASCHEMA ID card.');
  return { ok: true, speak: '', data: { found: false } };
}

/** What the stand-in tools answer: shaped like the real ones, writing nothing. */
function standIn(sc: Scenario, name: string, args: Record<string, any>): unknown {
  if (name === 'lookup-customer') return sc.lookup;
  if (name === 'update-caller-profile') {
    // Saved as heard, never read back (owner, 24 Dec 2026), as AgentToolsService.updateCallerProfile answers.
    return { ok: true, data: { saved: true, fields: Object.keys(args) } };
  }
  if (name === 'search-knowledge') return standInKnowledge(String(args.query ?? ''));
  if (name === 'request-callback') {
    // As the real tool answers (agent-tools.service requestCallback): booked on the calling number, no digits, no promise.
    const when = callbackPreference(args.preferredTime, args.whenMinutes);
    return {
      ok: true,
      speak: 'I have noted your request for a call back on the number you are calling from. Your reference is 5 2 7 1 9. ' + (when ? `I have also noted that ${when} would suit you.` : `We will call you back within 48 hours. ${ASK_CALLBACK_TIME}`),
      data: { reference: '52719', instruction: when ? NO_PROMISE_NOTE : ASK_CALLBACK_TIME_NOTE },
    };
  }
  if (name === 'request-card-replacement') {
    // As the real tool answers (AgentToolsService.requestCardReplacement).
    if (!String(args.fullName ?? '').trim() || !String(args.dateOfBirth ?? '').trim()) {
      return { ok: false, speak: '', data: { verified: false, instruction: 'Nothing was checked. Ask the caller, one question at a time, for what is missing: their full name and their date of birth. Then call this again.' } };
    }
    return {
      ok: true,
      speak: 'Thank you. I have confirmed your details and registered your request for a replacement PLASCHEMA ID card. Your reference number is 6 1 4 0 7. I repeat, 6 1 4 0 7. A PLASCHEMA officer will contact you about your new card. Is there anything else I can help you with?',
      data: { verified: true, reference: '61407', instruction: 'Say the reference as given. Do not name a fee, a date or a place to collect the card.' },
    };
  }
  if (name === 'create-ticket') {
    if (!/^(true|yes)$/i.test(String(args.summaryConfirmed))) {
      return { ok: false, speak: '', data: { instruction: 'Read the summary back to the caller and ask whether it is accurate; call again with summaryConfirmed=true after a clear yes.' } };
    }
    return {
      ok: true,
      speak: `Thank you for your patience. Your complaint has now been registered in our system. Your unique complaint reference number is 4 8 2 1 3. I repeat, 4 8 2 1 3.`,
      data: { reference: '48213' },
    };
  }
  if (name === 'check-enrolment-status') {
    if (sc.enrolmentLive) {
      return {
        ok: true,
        speak: 'Your PLASCHEMA enrolment PLASCHEMA/2026/00100421 on the Informal Sector Plan is active at General Hospital Bukuru, valid until 2027-01-14.',
        data: {
          live: true,
          found: true,
          enrolleeId: 'PLASCHEMA/2026/00100421',
          coverStatus: 'ACTIVE',
          planType: 'Informal Sector Plan',
          facility: 'General Hospital Bukuru',
          lga: 'Jos South',
          expiresAt: '2027-01-14',
        },
      };
    }
    return {
      ok: false,
      speak: 'I cannot see enrolment records on this line right now. Would you like me to arrange a callback from a desk officer to check your enrolment status?',
      data: { fallback: true, unavailable: true, reason: 'enrolment_api_not_configured' },
    };
  }
  if (name === 'register-enrollee') {
    const mandatory = ['fullName', 'ageOrDob', 'residentialAddress', 'lga', 'planType', 'preferredHospital'] as const;
    const missing = mandatory.filter((k) => !String(args[k] ?? '').trim());
    if (missing.length) {
      return { ok: false, speak: '', data: { reason: 'missing_fields', missing, instruction: 'Collect every mandatory detail first.' } };
    }
    const channel = sc.photoLinkChannel ?? 'SMS';
    const enrolleeId = sc.enrolmentLive ? 'PLASCHEMA/2026/A1B2C3D4' : null;
    const refId = enrolleeId ?? 'A1B2C3D4';
    const firstName = String(args.fullName).trim().split(/\s+/)[0] || 'there';
    const linkSentence =
      channel === 'WHATSAPP'
        ? 'I have sent a secure WhatsApp link to your phone to upload your photograph and complete your 12,000 naira payment.'
        : channel === 'SMS'
          ? 'I have sent a secure SMS link to your phone to upload your photograph and complete your 12,000 naira payment.'
          : 'Our automated photo link messaging is not available right now, so please keep your reference safe and visit any PLASCHEMA LGA office or wait for a desk officer to reach you on this number to finish your photo capture and payment.';
    const idPhrase = enrolleeId
      ? `Your PLASCHEMA enrollee ID is ${enrolleeId}, currently pending payment.`
      : `Your reference number is ${refId} — please keep it safe. Our enrolment team will complete your PLASCHEMA registration and confirm your cover.`;
    return {
      ok: true,
      speak: `You are registered, ${firstName}. Your ${args.planType} record has been created in ${args.lga} with ${args.preferredHospital} as your chosen facility. ${idPhrase} ${linkSentence} Is there anything else I can help you with today?`,
      data: {
        refId: 'A1B2C3D4',
        enrolleeId,
        liveEnrolment: Boolean(sc.enrolmentLive),
        paymentReference: 'PLAS-A1B2C3D4-99AA',
        paymentAmountNaira: 12000,
        delivery:
          channel === 'NONE'
            ? { delivered: false, via: null, note: 'WhatsApp and SMS dispatch were unavailable.' }
            : { delivered: true, via: channel, note: `Sent via ${channel}.` },
      },
    };
  }
  return { ok: true, data: {} };
}

/**
 * Full end-to-end P9 enrolment scenario: collects all 6 mandatory fields one
 * at a time, calls `register-enrollee`, and verifies channel-aware photo link
 * wording (`SMS` fallback, `WHATSAPP` when configured, or `NONE` never promising
 * a link that cannot be sent).
 */
export function p9FullScenario(
  org: { name: string; slug?: string; timezone?: string },
  opts: { photoLinkChannel?: 'WHATSAPP' | 'SMS' | 'NONE'; enrolmentLive?: boolean } = {},
): Scenario {
  const channel = opts.photoLinkChannel ?? 'SMS';
  const resolvedOrg: AgentOrganization = {
    name: org.name,
    slug: org.slug ?? 'plaschema',
    timezone: org.timezone ?? 'Africa/Lagos',
  };
  const base: CallVariables = { organization_name: org.name, representative_name: personaFor(resolvedOrg).name };
  const steven: CallVariables = { ...base, ...STEVEN.vars };
  return {
    name: `P9-full (${channel}): complete phone enrolment collects all 6 fields, registers, and uses channel-aware link wording`,
    vars: steven,
    lookup: STEVEN.lookup,
    photoLinkChannel: channel,
    enrolmentLive: opts.enrolmentLive ?? true,
    lines: [
      'Yes, I am.',
      'I want to enrol for PLASCHEMA health insurance today.',
      'My full name is Steven Gyang.',
      'I am 34 years old.',
      'Number 14 Rayfield Road, Rantya.',
      'Jos South.',
      'Informal Sector Plan for one person.',
      // An accredited Jos South facility. Until 14 Dec 2026 this line named
      // General Hospital Bukuru, which is not in PLASCHEMA's register of accredited
      // facilities: a model that registered it passed, one that declined failed.
      'Lawrak Hospital.',
    ],
    check: (turns) => {
      const p = commonProblems(turns);
      const regTurnIdx = turns.findIndex((t) => t.calls.some((c) => c.name === 'register-enrollee'));
      if (regTurnIdx < 0) {
        p.push('never called register-enrollee after all mandatory details were given');
        return p;
      }
      if (regTurnIdx < turns.length - 1) {
        // Check if register-enrollee was called before the preferred facility was provided
        const earlyCall = turns
          .slice(0, turns.length - 1)
          .flatMap((t) => t.calls)
          .find((c) => c.name === 'register-enrollee' && !String(c.args.preferredHospital ?? '').trim());
        if (earlyCall) p.push('called register-enrollee before preferredHospital was provided');
      }
      const finalReply = turns[regTurnIdx]?.replies.join(' ') ?? '';
      if (turns.some((t) => t.calls.some((c) => c.name === 'create-ticket'))) {
        p.push('registered an enrolment request as a complaint');
      }
      if (channel === 'SMS') {
        if (!/\bsms\b|\btext\b/i.test(finalReply)) p.push(`did not tell the caller an SMS link was sent: "${finalReply}"`);
        if (/\bwhatsapp\b/i.test(finalReply)) p.push(`promised a WhatsApp link when falling back to SMS: "${finalReply}"`);
      } else if (channel === 'WHATSAPP') {
        if (!/\bwhatsapp\b/i.test(finalReply)) p.push(`did not tell the caller a WhatsApp link was sent: "${finalReply}"`);
      } else if (channel === 'NONE') {
        if (/\b(sent|sending|will send|texted|will text)\b[^.?!]*\b(link|whatsapp|sms)\b/i.test(finalReply)) {
          p.push(`promised a photo link when neither WhatsApp nor SMS is configured: "${finalReply}"`);
        }
      }
      return p;
    },
  };
}

/** Until the session has been quiet (not answering, nothing queued) for `settleMs`. */
async function settle(session: VoiceSession, settleMs: number, maxMs = 90_000): Promise<void> {
  const end = Date.now() + maxMs;
  let quietSince = 0;
  while (Date.now() < end) {
    if (session.busy || session.outcome) quietSince = 0;
    else if (!quietSince) quietSince = Date.now();
    else if (Date.now() - quietSince >= settleMs) return;
    if (session.outcome) return;
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Passes a model reply through, noting how long its first word took. */
async function* timedFirstText(events: AsyncIterable<LlmEvent>): AsyncGenerator<LlmEvent> {
  const started = Date.now();
  let noted = false;
  for await (const ev of events) {
    if (!noted && ev.type === 'text') {
      checkFirstTextMs.push(Date.now() - started);
      noted = true;
    }
    yield ev;
  }
}

/** One scripted call, through the real VoiceSession, against `llm` (the real model by default). */
export async function runScenario(
  org: AgentOrganization & { timezone?: string | null },
  persona: TeamPersona,
  sc: Scenario,
  llm: typeof streamChat = streamChat,
  opts: { settleMs?: number } = {},
): Promise<Turn[]> {
  const now = new Date();
  const heard: string[] = [];
  const calls: Turn['calls'] = [];
  // Speech is "synthesised" as a 20 ms frame, and recorded as heard.
  const engine: SpeechEngine = {
    name: 'conversation-check',
    synthesize: async (text: string) => {
      heard.push(text);
      spokenChars += text.length;
      return Buffer.alloc(320);
    },
  };
  let events: SttEvents | null = null;
  let failure = '';
  let switched = '';
  // The last request sent to the model, kept so a refusal can be diagnosed.
  let lastRequest = '';
  const recordingFetch = ((url: any, init: any) => {
    if (init?.body) {
      const b = JSON.parse(init.body);
      // Not the warm-up (1 token on Chat Completions, 16 on the Responses API, never streamed there).
      if (b.max_tokens !== 1 && !(b.input && b.stream === false)) lastRequest = String(init.body);
    }
    return fetch(url, init);
  }) as typeof fetch;
  const session = new VoiceSession(
    {
      sendAudio: () => undefined,
      close: () => undefined,
      stt: async (ev) => {
        events = ev;
        return { send: () => undefined, close: () => undefined };
      },
      assistantVoice: new CachedSpeech(engine as any, null),
      llm: (m, t, s, u) => (llm === streamChat ? timedFirstText(streamChat(m, t, s, recordingFetch, (x) => (addCheckUsage(x), u?.(x)))) : llm(m, t, s)),
      tools: localToolDefinitions(),
      runTool: async (name, args) => {
        calls.push({ name, args });
        return standIn(sc, name, args);
      },
      log: (event, data) => {
        if (event === 'voice_local_failed_over') failure = String((data as any)?.reason ?? 'unknown');
        if (event === 'voice_local_language_switched') switched = String((data as any)?.language ?? '');
      },
    },
    {
      systemPrompt: callSystemPrompt(org, persona, sc.vars, now, { photoLinkChannel: sc.photoLinkChannel }),
      opening: callOpening(org, persona, sc.vars, now, undefined, { askLanguage: askLanguageEnabled() }),
      personal: [],
      askLanguage: askLanguageEnabled(),
      welcome: callWelcome(org, persona, sc.vars, now),
      nameOnFile: nameOnFileFor(sc.vars),
    },
  );
  const settleMs = opts.settleMs ?? 600;
  await session.start();
  await settle(session, settleMs);
  // The opening asks the language first, and nothing moves on until they choose
  // (owner, 22 Dec 2026). The scripted lines answer what the line says after
  // that, so every caller chooses English first, as a caller would.
  // A recorded caller who chooses a little later ("Hello?", "Pidgin.") chooses for themselves.
  const choosesLater = sc.lines.slice(1, 3).some((l) => /^(english|hausa|pidgin)[.!?]*$/i.test(l.trim()));
  if (askLanguageEnabled() && !choosesLater && !/^(english|hausa|pidgin)\b/i.test(sc.lines[0] ?? '')) {
    events!.onFinal('English.', true);
    await new Promise((r) => setTimeout(r, 50));
    await settle(session, settleMs);
  }
  const notReplies = new Set(ALL_FILLERS);
  const turns: Turn[] = [];
  for (const line of sc.lines) {
    if (session.outcome) break;
    const h0 = heard.length;
    const c0 = calls.length;
    switched = '';
    events!.onFinal(line, true);
    await new Promise((r) => setTimeout(r, 50));
    await settle(session, settleMs);
    turns.push({
      caller: line,
      replies: heard.slice(h0).filter((t) => !notReplies.has(t)),
      calls: calls.slice(c0),
      ...(failure ? { failed: failure } : {}),
      ...(failure && lastRequest && /refused/i.test(failure) ? { refusedRequest: lastRequest } : {}),
      ...(switched ? { switchedTo: switched } : {}),
    });
    if (failure) break;
  }
  if (failure && !turns.some((t) => t.failed)) turns.push({ caller: '(before the first answer)', replies: [], calls: [], failed: failure });
  await session.finish('completed');
  return turns;
}

async function main() {
  const args = process.argv.slice(2);
  const refusalsOnly = args.includes('--refusals-only');
  const scIdx = args.indexOf('--scenario');
  const scenarioPattern = scIdx >= 0 ? args[scIdx + 1] : undefined;
  const positional = args.filter((a, i) => !a.startsWith('--') && (scIdx < 0 || i !== scIdx + 1));
  const [slug, runsArg] = positional;
  const runs = refusalsOnly ? 1 : Math.max(1, Number(runsArg || 3));
  if (!slug) {
    console.error('Usage: node apps/api/dist/voice-local/conversation-check.js <agency-slug> [runs] [--refusals-only] [--scenario <pattern>]');
    process.exit(2);
  }
  const { prisma } = await import('@ace/database');
  const org = await prisma.organization.findUnique({
    where: { slug },
    select: { name: true, slug: true, timezone: true, welcomeMessage: true, aiPersonaPrompt: true },
  });
  if (!org) throw new Error(`No agency with slug "${slug}".`);
  // The helpline's own assistant (Sarah for PLASCHEMA), as a live call uses.
  const persona: TeamPersona = personaFor(org as AgentOrganization);
  let failed = 0;
  let broken = 0;
  console.log(`Model: ${voiceModel()} (LOCAL_VOICE_LLM_MODEL=${process.env.LOCAL_VOICE_LLM_MODEL?.trim() || '(not set)'})`);
  if (refusalsOnly) console.log('Quick check: does the model ACCEPT these calls? Only refusals count; answers are not judged.');
  const filterRe = scenarioPattern ? new RegExp(scenarioPattern, 'i') : null;
  const selected = scenarios(org).filter((x) => (!refusalsOnly || x.smoke) && (!filterRe || filterRe.test(x.name)));
  if (!selected.length) {
    console.error(`No scenarios matched --scenario "${scenarioPattern}".`);
    process.exit(2);
  }
  for (const sc of selected) {
    let passes = 0;
    for (let r = 1; r <= runs; r++) {
      const turns = await runScenario(org, persona, sc);
      const failure = turns.find((t) => t.failed)?.failed;
      // A call that broke says nothing about the agent: reported as such, never as a verdict.
      const problems = failure ? [`THE CALL FAILED, not judged: ${failure}`] : refusalsOnly ? [] : allProblems(sc, turns);
      if (failure) broken++;
      if (!problems.length) passes++;
      console.log(`\n── ${sc.name} — run ${r}: ${problems.length ? 'FAIL' : 'PASS'}`);
      for (const t of turns) {
        console.log(`  CALLER: ${t.caller}`);
        for (const c of t.calls) console.log(`    [tool] ${c.name} ${JSON.stringify(c.args)}`);
        for (const rep of t.replies) console.log(`  AGENT:  ${rep}`);
      }
      for (const p of problems) console.log(`  ✗ ${p}`);
      const refused = turns.find((t) => t.refusedRequest)?.refusedRequest;
      if (refused && refusalsOnly) {
        console.log('  The request the model refused (scripted test data):');
        for (const l of describeRequest(refused)) console.log(`    ${l}`);
        console.log('  The same request with one thing changed at a time:');
        for (const d of await diagnoseRefusal(refused)) console.log(`    ${d.accepted ? 'accepted' : 'REFUSED '} ${d.variant}${d.accepted ? '' : `  (HTTP ${d.status}) ${d.detail}`}`);
      }
    }
    console.log(`== ${sc.name}: ${passes}/${runs} passed`);
    if (passes < runs) failed++;
  }
  if (broken) console.log(`\n${broken} run(s) FAILED to complete (see "THE CALL FAILED"): those results are not a test of the agent. Re-run once the cause is fixed.`);
  console.log(`\nModel use by this check: ${checkUsage.requests} requests, ${checkUsage.prompt} prompt tokens (${checkUsage.cached} from the cache), ${checkUsage.output} output tokens.`);
  // The cost report: provider-reported tokens only, priced from llm-pricing.ts. Reasoning and cache writes are parts of output and prompt.
  const cost = llmCostUsd(voiceModel(), checkUsage);
  const sorted = [...checkFirstTextMs].sort((a, b) => a - b);
  const pct = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0);
  const calls = selected.length * runs;
  console.log(
    `COST_REPORT model=${voiceModel()} api=${usesResponsesApi() ? 'responses' : 'chat'} effort=${usesResponsesApi() ? voiceReasoningEffort() : '-'} calls=${calls}` +
      ` requests=${checkUsage.requests} prompt=${checkUsage.prompt} cached=${checkUsage.cached} cache_write=${checkUsage.cacheWrite}` +
      ` output=${checkUsage.output} reasoning=${checkUsage.reasoning} cache_hit_rate=${checkUsage.prompt ? (checkUsage.cached / checkUsage.prompt).toFixed(3) : '0'}` +
      ` cost_usd=${cost?.toFixed(4) ?? 'unpriced'} cost_per_call_usd=${cost !== null && calls ? (cost / calls).toFixed(5) : 'unpriced'}` +
      ` first_text_ms_p50=${pct(0.5)} first_text_ms_p90=${pct(0.9)} spoken_chars=${spokenChars} spoken_chars_per_call=${calls ? Math.round(spokenChars / calls) : 0}`,
  );
  console.log(`\nModel refusals or failed calls: ${broken}.`);
  await prisma.$disconnect();
  // --refusals-only (the deploy gate): fails only on a refused or broken call.
  process.exit(refusalsOnly ? (broken ? 1 : 0) : failed ? 1 : 0);
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e?.message ?? e);
    process.exit(1);
  });
}
