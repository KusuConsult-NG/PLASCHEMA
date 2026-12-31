/**
 * Tools a hosted conversational agent calls over HTTP.
 *
 * The platform's business logic stays here. The agent supplies the conversation
 * — turn-taking, speech, language — and calls these to do anything real.
 *
 * ── The contract, and why it is shaped this way ───────────────────────────────
 *
 * Every tool returns a `speak` string: the exact sentence the agent should say.
 * It is not decoration. When a hosted LLM drives the conversation, anything we
 * return as loose data is something it may paraphrase, round, or embellish —
 * and the things these tools return are booking times, reference numbers and
 * bank account details. Returning the finished sentence keeps the wording of
 * consequential facts in this repository, where it can be reviewed and tested,
 * instead of in a prompt.
 *
 * Every tool also FAILS SOFT: no method here throws. A thrown error inside a
 * live call is silence on the line, and the platform's rule is that a customer
 * always gets an honest reply. On failure the tool returns ok:false, a sentence
 * admitting the failure, and handoff:true. This mirrors `toolFailureReply()` in
 * the orchestrator, which exists because an uncaught throw once meant the
 * customer received nothing at all.
 *
 * Tenant scoping comes from the agent key (see agent-key.guard.ts) and is passed
 * in as organizationId — never read from the request body.
 */
import { FULL_ANSWER_NOTE } from './full-answers';
import { reportRegisteredReply, urgentReportReply, spokenReference } from './spoken-replies';
import { speakableHonours } from './spoken-names';
import { BadRequestException, HttpException, HttpStatus, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { plainSpokenText } from './spoken-text';
import { SPOKEN_FORM_INSTRUCTION } from './agent-tool-catalog';
import { relevantPassage } from './relevant-passage';
import { normalizePlaschemaAsrQuery } from './plaschema-asr-normalizer';
import { searchPlaschemaFacilitiesFastPath } from './plaschema-facility-search';
import { searchPlaschemaInfoFastPath } from './plaschema-info-search';
import { AgentKeyGuard } from './agent-key.guard';
import { caseClassFor } from './call-report';
import { checkedGender, genderFrom } from '../voice-local/voice-gender';
import { FILLER_INPUT, heardPlace, nameLooksWrong } from './plateau-vocabulary';
import { callReferenceText } from '../common/call-case-link';
import {
  CALLER_VARIABLE_DEFAULTS,
  callerNumberShown,
  callerVariablesFor,
  WHERE_CALLING_FROM,
  hasLocation,
  placeOnFile,
  sayableName,
  profileOf,
  type CallerVariables,
} from './caller-profile';
import {
  dynamicVariablesFor,
  renderWelcome,
  withoutDgMarks,
  welcomeBackMessageFor,
  type AgentOrganization,
  type TeamPersona,
} from './agent-tool-catalog';
import { plaschemaTeamForComplaint } from './plaschema-routing';
import { lgaOnlyPlace, resolveCommunityToLocation } from './plaschema-locations';
import { prisma, normalizePhoneNumber, phoneNumberVariants, ensureContactForPhone, isPlaceholderContactName, loadServiceCatalogue, locationsInLga, resolveLocation, resolveLga, upsertEnrollee, findAvailableSlots, serviceHoursFrom, formatLagos, BUSY_BOOKING_STATUSES, callbackReference, CALL_PROMISES, WITHIN_48_HOURS, callbackDueAt, callbackPromise, bookingReference, newReference, bestFaqMatch, combineFaqAndKnowledge, stitchChunks, nextServiceTime, outboundContactHoursFrom, OPEN_CALLBACK_STATUSES, wantsAnonymity, withCitizenCallbackLock } from '@ace/database';
import { TicketPriority } from '@ace/shared-types';
import { SchedulingService } from '../scheduling/scheduling.service';
import { ElevenLabsApi } from './elevenlabs-client';
import { CrmService } from '../crm/crm.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { ElevenLabsTakeoverService } from './elevenlabs-takeover.service';
import { OnboardingService, type PhotoDeliveryChannel } from '../onboarding/onboarding.service';
import { PlaschemaEnrolmentService } from '../enrolment/enrolment.service';
import { PaymentsService } from '../payments/payments.service';
import { HELPLINE_FAREWELL } from '../helpline';
import { EMERGENCY_PREFIX } from '../telephony/handoff-callback';
import { parseNaturalPreferredTime } from '../telephony/callback-scheduling';
import { QUEUE_CALLBACK_REASON } from '../telephony/callback-opening';

/**
 * The body ElevenLabs expects back from the conversation-start webhook — the
 * `conversation_initiation_client_data` shape, in ElevenLabs' own snake_case,
 * because this is read by their servers directly and no SDK converts it.
 */
export interface ConversationStartReply {
  type: 'conversation_initiation_client_data';
  dynamic_variables: Record<string, string>;
  conversation_config_override?: { agent: { first_message: string } };
}

/**
 * What `lookup-customer` tells the agent about a caller we do not know.
 *
 * The Contact Centre script, Phases 1–2. The name is optional — the script says
 * so outright — and nothing beyond the location and a follow-up number is
 * asked, because non-essential personal information is never compulsory.
 */
const NEW_CALLER_PROMPT =
  'NEW CALLER — follow PHASE 1 and PHASE 2 of the Contact Centre script: (1) ask for their full name if your greeting ' +
  'has not already (if they decline, say "That is perfectly fine. We can proceed with your report. However, providing ' +
  'your name may help us with subsequent communication and follow-up." and carry on — the name is optional); save it ' +
  'with update-caller-profile as soon as they say it, exactly as you heard it, and NEVER repeat it back or ask them to ' +
  'confirm or spell it; (2) ask, word for word, "Where ' +
  'are you calling from?" and save their answer as community, exactly as they said it, never read back and never ' +
  'followed by a ward, community or LGA question. Never ask about a phone number: we call back on the number they are ' +
  'calling from. Then ask the reason for their call (PHASE 3). Never ask for a home address, occupation ' +
  'or preferred language. Speak English only, whatever language they use. If they open with an active emergency, safety comes first.';

/**
 * Every case is marked for one of PLASCHEMA's own teams (`plaschema-routing.ts`).
 * An emergency still in progress goes to the Enrollee Support Desk, which calls
 * the caller back; the caller is told on the call to ring 112 or the right
 * emergency service themselves (`spoken-replies.ts`). No State ministry or
 * agency is ever named as the office a case is marked for.
 */
const EMERGENCY_TEAM = 'Enrollee Support Desk';

/**
 * A caller whose number does not show — withheld, or a forwarded call that
 * arrives as one of the agency's own lines. The script asks "are you
 * comfortable with us using the number you are calling from" only "if caller
 * ID is available"; here it is not, so the number to reach them on is ASKED
 * and becomes their record. Nothing can be looked up or saved by a number we
 * do not have.
 */
const NUMBER_NOT_SHOWN_PROMPT =
  'NUMBER NOT SHOWN — the number this call comes from is hidden, or is one of our own lines (a forwarded call), so it ' +
  'cannot reach the caller and nothing about them can be looked up by it. Follow PHASE 1 and PHASE 2 as for a new ' +
  'caller, and also ask once: "Could you please give me a telephone number we can reach you on?" Save it as ' +
  'alternativePhone with update-caller-profile as soon as they say it, exactly as you heard it, and pass it to ' +
  'create-ticket. Never read it back. Their details and any report are saved against that number. If they would rather not give one, ' +
  'say that is perfectly fine for an enquiry, but that a report can only be registered with a number to reach them on; ' +
  'they may call back from a number that shows, and they may ask for their name to be kept confidential.';

/** What every tool answers when it needs the caller's number and does not have it. */
const ASK_FOR_A_NUMBER =
  'The number this call comes from is not shown, so there is nothing to save this against yet. Ask: "Could you please ' +
  'give me a telephone number we can reach you on?" and call this tool again with it as alternativePhone, exactly as ' +
  'you heard it. Never read it back.';

export interface ToolResult {
  ok: boolean;
  /** The exact sentence the agent should say. Never null. */
  speak: string;
  /** Structured detail, for the agent's own reasoning and for our transcripts. */
  data?: Record<string, unknown>;
  /** True when a human needs to take over. */
  handoff?: boolean;
}

/**
 * Was this "that time is taken", or something actually broken?
 *
 * It used to be decided by regexing the exception's English message for
 * /conflict|already booked|overlap|not available/. SchedulingService throws
 * "That slot is already taken by …" and "That slot was just taken by another
 * booking" — none of which contain any of those four words. So every ordinary
 * slot clash was reported to the customer as "I could not complete that just
 * now. Let me put you through to a member of our team", and escalated to a
 * human, which is precisely the opposite of what the branch was written to do.
 *
 * Reproduced: booking the same slot twice through the tool handed the second
 * caller the failure reply and a handoff.
 *
 * Matching on the HTTP status instead. SchedulingService raises
 * ConflictException — and only for a slot conflict — in both the
 * application-level check and the translation of the database EXCLUDE
 * constraint, so 409 covers both without depending on wording that has already
 * changed once.
 */
function isSlotClash(err: unknown): boolean {
  return err instanceof HttpException && err.getStatus() === HttpStatus.CONFLICT;
}

/**
 * How much of the knowledge base search-knowledge hands the agent. Large
 * enough for the State's longest lists (the 14-event lineup is about 2,000
 * characters); relevantPassage still keeps only the lines that answer.
 */
// Was 4,000: the 30 Nov 2026 lineup (each event with its theme and venues) came within 160
// characters of it, and a little more detail would cut "what events are on" off part-way.
export const SEARCH_KNOWLEDGE_PASSAGE_CHARS = 8_000;

/** A matched document this short (in chunks) is read whole; the WhatsApp engine uses the same limit. */
const WHOLE_DOCUMENT_MAX_CHUNKS = 12;
/** Below this the closest section of the documents is about something else (measured on 21 questions, 24 Dec 2026). */
const CLOSE_ENOUGH = 0.35;

/** The furthest ahead a callback may be promised: 14 days. */
export const MAX_CALLBACK_MINUTES = 14 * 24 * 60;

/** The callback delay the model asked for, in minutes: 60 when missing, never below 1 or past 14 days. */
export function callbackMinutes(whenMinutes: unknown): number {
  const n = Number(whenMinutes);
  if (whenMinutes === undefined || whenMinutes === null || whenMinutes === '' || !Number.isFinite(n)) return 60;
  return Math.min(MAX_CALLBACK_MINUTES, Math.max(1, Math.round(n)));
}

/** Asked once a callback is booked; the answer is kept in the caller's words (`preferredTime`) for staff. */
export const ASK_CALLBACK_TIME = 'What day and time would suit you?';
export const ASK_CALLBACK_TIME_NOTE =
  `The callback is booked. Say the reference, and that we will call back within 48 hours, then ask "${ASK_CALLBACK_TIME}" once. When they answer, call request-callback again with the reason (and anything they have added since), ` +
  'preferredTime in their own words and whenMinutes: it is added to this booking. If any time suits them, or they would rather not say, use preferredTime "any time". ' +
  'Promise nothing sooner or more exact than "within 48 hours".';
export const WITHIN_48_LINE = 'We will call you back within 48 hours.';
export const NO_PROMISE_NOTE = 'Say that the time they asked for is noted. "Within 48 hours" is the only promise, and not when they asked for a later day: never promise that the call will come at an exact time.';

/** The caller's own words for when to ring them, or the window the model gave in minutes; null when none was given. */
export function callbackPreference(preferredTime: unknown, whenMinutes: unknown): string | null {
  const words = typeof preferredTime === 'string' ? preferredTime.trim().replace(/\s+/g, ' ').replace(/[.?!]+$/, '').slice(0, 200) : '';
  if (words) return words;
  const n = Number(whenMinutes);
  return whenMinutes !== undefined && whenMinutes !== null && whenMinutes !== '' && Number.isFinite(n) && n > 0 ? callbackPromisedText(callbackMinutes(n)).toLowerCase() : null;
}

/**
 * How many minutes from now the caller asked to be rung, or undefined when they named no time we can place ("any time").
 * A clock time in their own words ("tomorrow at 10am") is exact, so it comes first. For looser words ("tomorrow after
 * four", "next Friday") the model's sum is closer than the parser's guess, which is used only when there is no sum.
 */
export function askedMinutes(preferredTime: unknown, scheduledFor: unknown, whenMinutes: unknown, now = new Date()): number | undefined {
  const until = (at: number) => callbackMinutes((at - now.getTime()) / 60_000);
  const exact = typeof scheduledFor === 'string' && scheduledFor.trim() ? Date.parse(scheduledFor.trim()) : NaN;
  if (Number.isFinite(exact) && exact > now.getTime()) return until(exact);
  const words = typeof preferredTime === 'string' ? preferredTime : '';
  const parsed = words ? parseNaturalPreferredTime(words, now) : null;
  const clock = /\d\s*(?:am|pm|a\.m\.|p\.m\.)|\b\d{1,2}:\d{2}\b/i.test(words) && !/\bnext\b/i.test(words);
  if (parsed && clock) return until(parsed.getTime());
  if (Number(whenMinutes) > 0) return callbackMinutes(whenMinutes);
  return parsed ? until(parsed.getTime()) : undefined;
}

/**
 * The window a callback is promised in, as the caller hears it and the
 * dashboard shows it. Up to a day and a half stays "Tomorrow" as before;
 * further out is said in days, so 72 hours is "In 3 days", not "Tomorrow".
 */
export function callbackPromisedText(minutes: number): string {
  if (minutes <= 60) return 'Within the hour';
  if (minutes <= 240) return 'Later today';
  if (minutes <= 36 * 60) return 'Tomorrow';
  return `In ${Math.round(minutes / 1440)} days`;
}

/** Failed identity checks for a replacement card, per agency and calling number (in this process). */
const cardReplacementTries = new Map<string, { fails: number; until: number }>();

// Whole words: "mob" is not "mobile", "raid" is not "afraid", "armed" is not
// "farmed", "stab" is not "stable", and a labour office is nobody in labour.
const SECURITY =
  /(?<!heart )\battack\w*|\b(?:gunm[ae]n|bandit\w*|kidnap\w*|abduct\w*|shoot\w*|shot|kill\w*|robber\w*|robb(?:ed|ing)|armed|raid\w*|riot\w*|violen\w*|clash\w*|mob|assault\w*|rap(?:e|ed|es|ing|ist|ists)|stab(?:s|bed|bing)?|burn(?:ed|t) down|arson\w*|invad\w*|invasion)\b/i;
const FIRE = /\bfires?\b(?!\s+(?:service|station|department|brigade|safety|extinguishers?|certificate))|\bburning\b|\bexplo(?:sions?|ded?|ding)\b|\bgas leak\w*|\binferno\b/i;
const DISASTER = /\b(?:flood\w*|collaps\w*|landslides?|mudslides?|(?:wind|rain|thunder)?storms?|erosion)\b/i;
const MEDICAL =
  /\b(?:bleeding|unconscious|not breathing|in(?:to)? labou?r|labou?r pains?|accidents?|crash\w*|injur\w*|dying|poison\w*|snake ?bit\w*|heart attack)\b/i;

/** "No injuries", "no one was injured": a farm destroyed by herders was filed as a medical emergency (practice caller, 24 Dec 2026). */
const NOBODY_HURT =
  /\b(?:no|without|zero)\s+(?:any\s+|reported\s+|known\s+)?(?:casualt\w+\s+(?:or|and)\s+)?injur\w*|\b(?:nobody|no ?one|no person|none|not)\s+(?:was|were|is|got|has been|have been|been|wound|dey)?\s*(?:hurt\s+(?:or|and)\s+)?injur\w*/gi;

/** The kind of emergency the caller's words describe, or null. */
export function incidentKind(text: string): 'security' | 'fire' | 'disaster' | 'medical' | null {
  return SECURITY.test(text) ? 'security' : FIRE.test(text) ? 'fire' : DISASTER.test(text) ? 'disaster' : MEDICAL.test(text.replace(NOBODY_HURT, ' ')) ? 'medical' : null;
}

// "Refuse has not been collected" is about rubbish and "my payment was not
// received" is about a pension: neither accuses an officer of anything.
const INTEGRITY =
  /\b(?:extort\w*|brib(?:e|es|ed|ery|ing)|mistreat\w*|maltreat\w*|stock ?outs?)\b|\billegal(?:ly)?\s+(?:fees?|charg\w*|lev(?:y|ies)|payments?|collect\w*|demand\w*)\b|\b(?:demand\w*|ask\w*|collect\w*|request\w*|want\w*|forc\w*|charg\w*|insist\w*)\b[^.?!]{0,50}\b(?:money|cash|pay|payment|naira|\d[\d,]{2,})\b|\brefus(?:ed|es|ing|al)\b|\brefuse\s+to\b|\bden(?:y|ied|ies|ying)\b/i;

/** Whether a report is about being asked for money, refused a service or mistreated. */
export function isIntegrityReport(text: string, category: string): boolean {
  return category === 'misconduct' || INTEGRITY.test(text);
}

@Injectable()
export class AgentToolsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AgentTools');
  private keepAliveTimer: NodeJS.Timeout | null = null;

  constructor(
    private scheduling: SchedulingService,
    private crm: CrmService,
    private knowledge: KnowledgeService,
    // One implementation of "move the call", shared with the console's takeover
    // button. A second would be a second thing that can silently stop moving it.
    private takeover: ElevenLabsTakeoverService,
    private onboarding: OnboardingService,
    // The ONE place a workspace key is chosen (the tenant's own, decrypted, or
    // the shared one only where the deployment allows it).
    private elevenlabs: ElevenLabsApi,
    @Optional() private enrolment?: PlaschemaEnrolmentService,
    @Optional() private payments?: PaymentsService,
  ) {}

  /** Returns which outbound photo-link delivery channel is currently active for this org. */
  async photoDeliveryChannel(organizationId: string): Promise<PhotoDeliveryChannel> {
    return this.onboarding.availablePhotoDeliveryChannel(organizationId);
  }

  onModuleInit(): void {
    if (process.env.NODE_ENV === 'test') return;
    void this.warmActiveAgentOrgs();
    // Keep the database connection pool warm and tenant variables cached so the
    // first inbound call after hours of silence never blocks on a dead socket.
    this.keepAliveTimer = setInterval(() => void this.warmActiveAgentOrgs(), 45_000);
    this.keepAliveTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.keepAliveTimer) clearInterval(this.keepAliveTimer);
    this.keepAliveTimer = null;
  }

  private async warmActiveAgentOrgs(): Promise<void> {
    try {
      await AgentKeyGuard.warmCache();
      const configs = await prisma.hostedAgentConfig.findMany({
        where: { isActive: true },
        select: { organizationId: true },
      });
      if (!configs.length) return;
      const orgs = await prisma.organization.findMany({
        where: { id: { in: configs.map((c) => c.organizationId) } },
        select: { id: true, name: true, slug: true, timezone: true, welcomeMessage: true, aiPersonaPrompt: true },
      });
      for (const org of orgs) {
        this.orgVariables.set(org.id, { org, variables: dynamicVariablesFor(org) });
      }
    } catch {
      // Best-effort pool warm-up.
    }
  }

  /**
   * The single place a tool failure becomes words. Keeping it here means no
   * endpoint can invent a cheerier story about what just went wrong.
   */
  private failed(tool: string, err: unknown): ToolResult {
    const message = err instanceof Error ? err.message : String(err);
    this.log.error(`tool_failed tool=${tool} error=${message}`);
    return {
      ok: false,
      speak:
        "I'm sorry — I could not complete that just now. Let me put you through to a member of our team who can help.",
      handoff: true,
      data: { tool, error: message },
    };
  }

  /**
   * The caller's contact record, so tools have someone to attach to.
   *
   * Delegates to the shared helper rather than carrying its own copy. The copy
   * that used to live here differed in three ways that each cost something: it
   * created a row for a withheld number (one record shared by every withheld
   * caller in the State), it had no retry when two first calls arrived at once
   * (so a booking failed and the caller was handed to a human), and it wrote a
   * fourth placeholder format. It also never wrote the name the caller gave
   * back to the record the greeting is read from.
   */
  private async contactFor(organizationId: string, phoneNumber: string, fullName?: string, givenNumber?: string) {
    // The agency's own numbers are never a citizen: a forwarded call arrives as
    // one, and unguarded every caller on that line would share one record.
    const agency = await this.agencyNumbers(organizationId);
    const number = callerNumberShown(phoneNumber, agency) ? phoneNumber : givenNumber;
    const contact = number ? await ensureContactForPhone(prisma, organizationId, number, fullName, agency) : null;
    if (!contact) {
      // Withheld number. Say so rather than filing against a shared row.
      throw new BadRequestException(
        'I could not tell what number you are calling from, so I cannot look up or save your record. ' +
        'Let me put you through to a colleague.'
      );
    }
    return contact;
  }

  /** The agency's own lines and their forwarding targets — never a citizen's number. */
  private async agencyNumbers(organizationId: string): Promise<string[]> {
    const rows = await prisma.telephonyConfig.findMany({
      where: { organizationId },
      select: { phoneNumber: true, forwardingNumber: true },
    });
    return rows.flatMap((r) => [r.phoneNumber, r.forwardingNumber]).filter((n): n is string => !!n);
  }

  // ── Identify the caller ────────────────────────────────────────────────────
  /**
   * Who is calling, and what we already owe them.
   *
   * ── What was wrong ──────────────────────────────────────────────────────────
   *
   * This returned the name and nothing else. So a citizen with an appointment
   * the next morning, an open complaint and a callback we had promised rang in
   * and was asked "how can I help you today?" — by a system that had just read
   * her record and knew all three. The caller then has to explain, from memory,
   * business the agency is already holding, and an agency that cannot recall
   * its own promise is the thing a care line exists to stop being.
   *
   * It is one query per kind of pending business, for the record we already
   * found, and the result is SAID rather than only returned: anything handed
   * over as loose data is something the model may leave out.
   *
   * Nothing here is inferred. An absent appointment is reported as none, never
   * softened into "I think you had something with us".
   */
  async lookupCustomer(organizationId: string, phoneNumber: string): Promise<ToolResult> {
    try {
      // A hidden number, or our own line on a forwarded call, identifies
      // nobody — and looking it up would find whoever was saved against it
      // last, and greet the next caller by their name.
      if (!callerNumberShown(phoneNumber, await this.agencyNumbers(organizationId))) {
        return {
          ok: true,
          speak: 'To get started, may I kindly know your full name?',
          data: {
            known: false,
            numberShown: false,
            profileComplete: false,
            missingProfileFields: profileOf(null).missing,
            prompt: NUMBER_NOT_SHOWN_PROMPT,
          },
        };
      }
      const contact = await prisma.contact.findFirst({
        where: { organizationId, phoneNumber: { in: phoneNumberVariants(phoneNumber) } },
        select: { id: true, fullName: true, email: true, city: true, address: true, preferredLanguage: true, metadata: true },
      });
      if (!contact) {
        const profile = profileOf(null);
        return {
          ok: true,
          // Phase 1 ends by asking for the name; the agent's greeting has
          // usually done so already, so this is only said if it has not.
          speak: 'To get started, may I kindly know your full name?',
          data: {
            known: false,
            profileComplete: false,
            missingProfileFields: profile.missing,
            prompt: NEW_CALLER_PROMPT,
          },
        };
      }

      const now = new Date();
      const [upcoming, openCallback, openTickets, pastCalls] = await Promise.all([
        // Only a booking that is still standing and still ahead of us. A
        // cancelled or past one read out as "your appointment" sends somebody
        // to an office on a day nobody expects them.
        prisma.booking.findFirst({
          where: {
            organizationId,
            contactId: contact.id,
            status: { in: BUSY_BOOKING_STATUSES as unknown as string[] } as any,
            startTime: { gte: now },
          },
          orderBy: { startTime: 'asc' },
          select: { id: true, reference: true, serviceName: true, startTime: true, staffName: true },
        }),
        prisma.callbackRequest.findFirst({
          where: {
            organizationId,
            contactId: contact.id,
            status: { in: [...OPEN_CALLBACK_STATUSES] },
          },
          orderBy: { dueAt: 'asc' },
          select: { id: true, reference: true, preferredTime: true, reason: true },
        }),
        prisma.ticket.count({
          where: {
            organizationId,
            contactId: contact.id,
            status: { in: ['OPEN', 'IN_PROGRESS', 'PENDING_CUSTOMER'] as any },
          },
        }),
        prisma.callLog.findMany({
          where: { organizationId, contactId: contact.id },
          orderBy: { startedAt: 'desc' },
          take: 2,
          select: { startedAt: true, summary: true, durationSeconds: true },
        }),
      ]);

      const recentCallSummary = pastCalls
        .map((c) => c.summary?.trim())
        .filter(Boolean)
        .join('; ');

      const contactMeta = (contact.metadata as Record<string, any>) || {};
      const occupation = (contactMeta.occupation as string) ?? null;
      const ward = (contactMeta.ward as string) ?? null;
      const community = (contactMeta.community as string) ?? null;
      const alternativePhone = (contactMeta.alternativePhone as string) ?? null;
      const phoneConfirmedForFollowUp = contactMeta.phoneConfirmedForFollowUp ?? null;
      const ours = isPlaceholderContactName(contact.fullName);

      const profile = profileOf(contact);
      const sayName = sayableName(profile);

      let greetingSentence: string;
      if (ours) {
        greetingSentence = 'To get started, may I kindly know your full name?';
      } else {
        // "Welcome back", not "Thank you": they were recognised by the number they always ring from. Their
        // name only once it is safe to say (a name that looks wrong waits for a staff check).
        greetingSentence = sayName ? `Welcome back, ${sayName}. It is a pleasure speaking with you again.` : 'Welcome back. It is a pleasure speaking with you again.';
      }

      const sentences: string[] = [greetingSentence];

      if (upcoming) {
        sentences.push(
          `You have ${upcoming.serviceName} booked for ${formatLagos(upcoming.startTime)}.`
        );
      }
      if (openCallback) {
        sentences.push(
          `We have your request for a call back about ${openCallback.reason.trim()}, reference ` +
          `${spokenReference(callbackReference(openCallback))}${openCallback.preferredTime ? `, and that ${openCallback.preferredTime} would suit you` : ''}.`
        );
      }
      if (openTickets > 0) {
        sentences.push(
          openTickets === 1
            ? 'You have one open case with us as well.'
            : `You have ${openTickets} open cases with us as well.`
        );
      }

      return {
        ok: true,
        speak: sentences.join(' '),
        data: {
          known: !ours,
          contactId: contact.id,
          fullName: ours ? null : sayName,
          ...(profile.nameUnchecked ? { nameUnchecked: true, nameNote: 'A name is on file but may have been misheard: never say it and never ask for it.' } : {}),
          nameIsPlaceholder: ours,
          lga: contact.city ?? null,
          ward,
          community,
          homeAddress: contact.address ?? null,
          occupation,
          preferredLanguage: contact.preferredLanguage ?? null,
          addressAs: checkedGender(contactMeta) === 'male' ? 'sir' : checkedGender(contactMeta) === 'female' ? 'ma' : null,
          alternativePhone,
          phoneConfirmedForFollowUp,
          recentCallSummary: recentCallSummary || null,
          profileComplete: profile.status === 'returning',
          missingProfileFields: profile.missing,
          prompt: ours
            ? NEW_CALLER_PROMPT
            : !hasLocation(profile)
              ? `KNOWN CALLER, NO LOCATION ON FILE: welcome them back${sayName ? ` by name (${sayName})` : ', without a name'} and ask, word for word: ` +
                `"${WHERE_CALLING_FROM}" Save their answer with update-caller-profile as community, exactly as they say it, never read back. ` +
                'Then go to the reason for the call. Never ask for their name or about a phone number.'
              : `KNOWN RETURNING CALLER — do not ask for their name again. Welcome them back${sayName ? ` by name (${sayName})` : ', without a name'} and ask ` +
                `in ONE question: "Are you still calling from ${placeOnFile(profile)}?" If they say no, ask "${WHERE_CALLING_FROM}" and save ` +
                'their answer with update-caller-profile as community, exactly as they say it, never read back. Then go straight to the reason for their call. ' +
                'Speak English only.',
          upcomingBooking: upcoming
            ? {
                bookingId: upcoming.id,
                serviceName: upcoming.serviceName,
                startTime: upcoming.startTime.toISOString(),
                label: formatLagos(upcoming.startTime),
                staffName: upcoming.staffName ?? null,
              }
            : null,
          openCallback: openCallback
            ? {
                callbackId: openCallback.id,
                reference: callbackReference(openCallback),
                preferredTime: openCallback.preferredTime,
              }
            : null,
          openTickets,
        },
      };
    } catch (e) {
      return this.failed('lookup_customer', e);
    }
  }

  /**
   * ElevenLabs asks this as each call CONNECTS: who is calling?
   *
   * ── Why this exists ──────────────────────────────────────────────────────
   *
   * Knowing a caller used to depend on the agent choosing to call
   * `lookup-customer` on its first turn — and in the calls that skipped
   * profiling, it did not. Its greeting had already asked "How can I help you
   * today?", the caller answered with their topic, and the model went straight
   * to it. Nothing that depends on the model remembering to look somebody up
   * can promise that a returning caller is recognised.
   *
   * So the answer is fetched before the agent says a word, and put where the
   * model cannot miss it: the prompt's own variables (`{{sip_callerstatus}}`,
   * `{{sip_callername}}` …), and — for a caller we know by name — a first message
   * that greets them by it.
   *
   * ── Why it never fails ───────────────────────────────────────────────────
   *
   * ElevenLabs' documentation: "A failed or timed-out webhook can prevent the
   * conversation from starting." A lookup that fails must cost the caller their
   * personalised greeting, never the call. So every path returns 200 with every
   * variable the agent defines; the records are read inside a deadline; and
   * anything slower or broken answers `unknown`, which sends the agent to its
   * lookup tool exactly as before this existed.
   *
   * ── Which end is the citizen ─────────────────────────────────────────────
   *
   * Callbacks placed over the SIP trunk send no initiation data, so this runs
   * for them too — with `caller_id` set to the AGENCY's number and
   * `called_number` to the citizen. Treating our own number as the caller would
   * look up the agency. And an outbound call keeps its own first message:
   * "Welcome back" is what you say to somebody who rang you.
   */
  async conversationStart(
    organizationId: string,
    body: { caller_id?: string; called_number?: string; agent_id?: string; call_sid?: string; conversation_id?: string }
  ): Promise<ConversationStartReply> {
    const started = Date.now();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), AgentToolsService.CONVERSATION_START_BUDGET_MS);
    });

    let outcome: { reply: ConversationStartReply; status: string; outbound: boolean } | null = null;
    try {
      outcome = await Promise.race([this.lookUpCaller(organizationId, body).catch(() => null), deadline]);
    } finally {
      clearTimeout(timer);
    }

    if (!outcome) {
      this.log.warn(
        `conversation_start_fallback org=${organizationId} ms=${Date.now() - started} ` +
          `reason=${Date.now() - started >= AgentToolsService.CONVERSATION_START_BUDGET_MS ? 'deadline' : 'error'}`
      );
      // Even with no records, the agency's greeting can still say "Good
      // morning": the cached organization is all it needs.
      const cached = this.orgVariables.get(organizationId)?.org;
      return this.conversationStartReply(
        organizationId,
        { ...CALLER_VARIABLE_DEFAULTS },
        cached ? this.timedWelcome(cached) : undefined
      );
    }
    this.log.log(
      `conversation_start org=${organizationId} status=${outcome.status} outbound=${outcome.outbound} ms=${Date.now() - started}`
    );
    return outcome.reply;
  }

  /**
   * How long the records get. ElevenLabs reads this while the line is still
   * connecting, and publishes no timeout of its own — so this stays well inside
   * anything a phone network would call a delay, and a slow database costs the
   * greeting, not the call.
   */
  static CONVERSATION_START_BUDGET_MS = 1_500;

  /**
   * The agency's own name and persona, kept from the last successful read.
   *
   * Every reply must carry `organization_name` — it is one of the agent's
   * variables, and a reply missing one can stop the call starting. So when the
   * database cannot be read, the name comes from here rather than not at all.
   */
  private readonly orgVariables = new Map<string, { org: AgentOrganization; variables: Record<string, string> }>();

  /**
   * The agency's own greeting with "Good morning" etc. filled in — only when
   * its text asks for it (`{greeting}`). Otherwise the stored first message is
   * already exactly what would be said.
   */
  private timedWelcome(org: AgentOrganization): string | undefined {
    if (!org.welcomeMessage?.includes('{greeting}')) return undefined;
    return withoutDgMarks(renderWelcome(org, new Date()));
  }

  private conversationStartReply(
    organizationId: string,
    caller: CallerVariables,
    firstMessage?: string
  ): ConversationStartReply {
    const known = this.orgVariables.get(organizationId);
    return {
      type: 'conversation_initiation_client_data',
      dynamic_variables: {
        // Only if this organization has never been read: the agent's own
        // placeholder for these is the right value, and an empty string is
        // better than a missing key.
        organization_name: '',
        representative_name: '',
        ...(known?.variables ?? {}),
        ...caller,
      },
      ...(firstMessage ? { conversation_config_override: { agent: { first_message: firstMessage } } } : {}),
    };
  }

  private async lookUpCaller(
    organizationId: string,
    body: { caller_id?: string; called_number?: string }
  ): Promise<{ reply: ConversationStartReply; status: string; outbound: boolean }> {
    const [org, agency] = await Promise.all([
      prisma.organization.findUnique({
        where: { id: organizationId },
        // The same fields `ElevenLabsAgentService.tenant` reads, so these
        // variables match the placeholders the sync pushed to the agent.
        select: { name: true, slug: true, timezone: true, welcomeMessage: true, aiPersonaPrompt: true },
      }),
      this.agencyNumbers(organizationId),
    ]);
    if (org) this.orgVariables.set(organizationId, { org, variables: dynamicVariablesFor(org) });

    const callerId = (body.caller_id ?? '').trim();
    const calledNumber = (body.called_number ?? '').trim();

    const ourNumbers = agency.flatMap((n) => phoneNumberVariants(n));
    const isOurs = (n: string) => !!n && phoneNumberVariants(n).some((v) => ourNumbers.includes(v));

    const outbound = isOurs(callerId) && !isOurs(calledNumber);
    const citizen = outbound ? calledNumber : callerId;

    // A withheld number — or, on a forwarded call, one of our own lines — is a
    // caller we cannot look up and cannot save details against. Looking our
    // own number up would find whoever was last saved against it and welcome
    // the next caller back by their name.
    if (!callerNumberShown(citizen, outbound ? [] : agency)) {
      const variables = {
        ...callerVariablesFor(profileOf(null)),
        sip_callerstatus: 'withheld',
        sip_callerprofile: 'number not shown — ask for a number to reach them on',
      };
      return {
        reply: this.conversationStartReply(
          organizationId,
          variables,
          outbound || !org ? undefined : this.timedWelcome(org)
        ),
        status: 'withheld',
        outbound,
      };
    }

    const contact = await prisma.contact.findFirst({
      where: { organizationId, phoneNumber: { in: phoneNumberVariants(citizen) } },
      select: { fullName: true, city: true, address: true, preferredLanguage: true, metadata: true },
    });
    const profile = profileOf(contact);
    // The first thing said. Outbound calls keep their own: "welcome back" is for
    // somebody who rang us. A caller we know by name is greeted by it; anybody
    // else hears the agency's greeting with the time of day filled in.
    const firstMessage = outbound || !org
      ? undefined
      : profile.name
        ? welcomeBackMessageFor(org, profile, new Date())
        : this.timedWelcome(org);

    return {
      reply: this.conversationStartReply(organizationId, callerVariablesFor(profile), firstMessage),
      status: profile.status,
      outbound,
    };
  }

  /**
   * Save or update the caller's identity (name, LGA, ward, community, address, occupation, language, follow-up phone) in their contact record.
   */
  async updateCallerProfile(
    organizationId: string,
    body: {
      phoneNumber: string;
      fullName?: string;
      lga?: string;
      ward?: string;
      community?: string;
      /** No longer required (owner, 24 Dec 2026: nothing is read back); accepted from older agents and ignored. */
      alternativePhoneConfirmed?: boolean | string;
      /** No longer required (owner, 24 Dec 2026: nothing is read back); accepted from older agents and ignored. */
      locationConfirmed?: boolean | string;
      homeAddress?: string;
      occupation?: string;
      preferredLanguage?: string;
      /** How the caller is addressed: 'male'/'female' (sir, ma…). From the caller's words, or from their voice (genderSource 'voice'). */
      gender?: string;
      genderSource?: string;
      alternativePhone?: string;
      phoneConfirmedForFollowUp?: boolean | string;
      notes?: string;
    }
  ): Promise<ToolResult> {
    try {
      const phone = (body?.phoneNumber || '').trim();
      const rawName = (body?.fullName || '').trim();
      if (rawName && FILLER_INPUT.test(rawName)) {
        return {
          ok: false,
          speak: '',
          data: {
            rejectedName: rawName,
            instruction:
              `"${rawName}" is a conversational filler, not a person's name. Do NOT save it or ask "is your name ${rawName}?". ` +
              'Politely ask the caller for their actual first and last name (or continue without a name if they prefer not to give one).',
          },
        };
      }
      // Saved as heard, never read back (owner, 24 Dec 2026). A name that looks wrong (a place, one word) is marked,
      // and is not said in the next call's welcome until a person has checked it.
      const nameNeedsCheck = rawName ? nameLooksWrong(rawName) : false;
      // "Jaws" is Jos misheard; the word as heard stays in the call's transcript.
      if (body?.community) body = { ...body, community: heardPlace(body.community) };
      if (body?.lga) body = { ...body, lga: heardPlace(body.lga) };
      const rawCommunity = (body?.community || '').trim();
      if (rawCommunity && FILLER_INPUT.test(rawCommunity)) {
        return {
          ok: false,
          speak: '',
          data: {
            rejectedCommunity: rawCommunity,
            instruction:
              `"${rawCommunity}" is not a valid community name. Politely ask the caller to state the name of their community in Plateau State.`,
          },
        };
      }

      // Another number the caller gave is saved as heard, never read back (owner, 24 Dec 2026).
      const yes = (v: unknown) => v === true || /^(true|yes)$/i.test(String(v));
      const alternative = (body.alternativePhone ?? '').trim();

      // When the number this call comes from does not show, the number the
      // caller GAVE is their record.
      const agency = await this.agencyNumbers(organizationId);
      const shown = callerNumberShown(phone, agency);
      if (!shown && !alternative) {
        return { ok: false, speak: '', data: { saved: false, numberShown: false, instruction: `Nothing was saved. ${ASK_FOR_A_NUMBER}` } };
      }
      const found = await ensureContactForPhone(prisma, organizationId, shown ? phone : alternative, rawName, agency);
      if (!found) {
        return { ok: false, speak: '', data: { saved: false, instruction: `Nothing was saved. ${ASK_FOR_A_NUMBER}` } };
      }

      // One save at a time for this caller, each starting from what the last one left: saved together, the voice check
      // and the caller's place overwrote each other.
      const updated = await prisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM contacts WHERE id = ${found.id} FOR UPDATE`;
        const contact = await tx.contact.findUniqueOrThrow({ where: { id: found.id } });

        const prevMeta = (contact.metadata as Record<string, any>) || {};
        const metaUpdates: Record<string, any> = {};

        // Where they are calling from is saved as they said it, never read back (owner, 24 Dec 2026: "Where are you
        // calling from?", one question), and mapped here to its ward and LGA (plaschema-locations.ts).
        const same = (a: unknown, b: unknown) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
        const givenCommunity = rawCommunity;
        // "Jos South" passed as a community is the LGA the caller named, not a
        // community: it is saved as the LGA and the community is still asked.
        const lgaFromCommunity =
          givenCommunity && !resolveCommunityToLocation(givenCommunity) ? lgaOnlyPlace(givenCommunity) : null;
        const communityWords = lgaFromCommunity ? '' : givenCommunity;
        const lgaWords = body.lga?.trim() || lgaFromCommunity || '';
        const statedLga = lgaWords ? resolveLga(lgaWords) ?? lgaWords : '';
        const mapped = communityWords ? resolveCommunityToLocation(communityWords) : null;
        // A mapped ward belongs to the mapped LGA: when the caller named another
        // LGA in this same save, the map is not used and nothing is guessed.
        const communityMatch = mapped && (!statedLga || same(mapped.lga, statedLga)) ? mapped : null;

        // A NEW place replaces the old location whole: the ward and LGA come from it (or are left empty), never kept
        // from the old place, and the old one is kept in previousLocation for staff.
        const onFile = !!(prevMeta.community || prevMeta.ward || contact.city);
        const movedTo =
          onFile &&
          ((!!communityWords && !same(communityWords, prevMeta.community) && !(!prevMeta.community && !!communityMatch && same(communityMatch.lga, contact.city))) ||
            (!communityWords && !!statedLga && !!contact.city && !same(statedLga, contact.city)));
        if (movedTo) {
          metaUpdates.previousLocation = {
            community: prevMeta.community ?? null,
            ward: prevMeta.ward ?? null,
            lga: contact.city ?? null,
            until: new Date().toISOString(),
          };
          metaUpdates.community = null;
          metaUpdates.ward = null;
          metaUpdates.postalCode = null;
        }
        const next = {
          community: communityWords || (movedTo ? '' : prevMeta.community) || '',
          ward: body.ward?.trim() || communityMatch?.ward || (movedTo ? '' : prevMeta.ward) || '',
          lga: statedLga || communityMatch?.lga || (movedTo ? '' : contact.city) || '',
        };
        const updateData: any = {};
        if (rawName && !isPlaceholderContactName(rawName)) {
          updateData.fullName = rawName;
          metaUpdates.nameNeedsCheck = nameNeedsCheck;
          metaUpdates.nameSource = 'agent';
        }
        if (movedTo && !next.lga) updateData.city = null;
        if (statedLga || communityMatch) {
          // The State's spelling when the words name an LGA, so the dashboard and
          // every report count the same place once; the caller's words otherwise.
          updateData.city = next.lga;
        }
        if (body.ward?.trim() || communityMatch) {
          metaUpdates.ward = next.ward;
        }
        if (communityWords) {
          metaUpdates.community = communityWords;
          // The postal code belongs to the community it was mapped from, so a new
          // community the map does not know leaves none behind.
          metaUpdates.postalCode = communityMatch?.postalCode ?? null;
        }
        if (!shown) {
          // The record IS the number they gave, so that is the one to use.
          metaUpdates.phoneConfirmedForFollowUp = true;
          metaUpdates.alternativePhone = null;
        } else if (alternative) {
          // The caller asked to be reached on another number: that one is used.
          metaUpdates.alternativePhone = normalizePhoneNumber(alternative) || alternative;
          metaUpdates.phoneConfirmedForFollowUp = false;
        } else if (body.phoneConfirmedForFollowUp !== undefined) {
          metaUpdates.phoneConfirmedForFollowUp = yes(body.phoneConfirmedForFollowUp);
          if (metaUpdates.phoneConfirmedForFollowUp) metaUpdates.alternativePhone = null;
        } else if (prevMeta.phoneConfirmedForFollowUp === undefined && !prevMeta.alternativePhone) {
          // Never asked (owner, 24 Dec 2026): the number they are calling from is the one we call back on.
          metaUpdates.phoneConfirmedForFollowUp = true;
        }
        const composedAddress = [
          body.homeAddress?.trim(),
          communityWords && !body.homeAddress?.toLowerCase().includes(communityWords.toLowerCase())
            ? communityWords
            : null,
          body.ward?.trim() && !body.homeAddress?.toLowerCase().includes(body.ward.trim().toLowerCase())
            ? `Ward: ${body.ward.trim()}`
            : null,
        ]
          .filter(Boolean)
          .join(', ');
        // A place they are calling from is not their home address: it fills an empty
        // one, or replaces one this line itself put together from an earlier place.
        const fromPlace = [prevMeta.community, prevMeta.ward ? `Ward: ${prevMeta.ward}` : null].filter(Boolean).join(', ');
        const addressIsOurs = !contact.address || contact.address === fromPlace || contact.address === prevMeta.community;
        if (composedAddress && (body.homeAddress?.trim() || addressIsOurs)) {
          updateData.address = composedAddress;
        }
        if (body.occupation?.trim()) {
          metaUpdates.occupation = body.occupation.trim();
        }
        if (body.preferredLanguage?.trim()) {
          updateData.preferredLanguage = body.preferredLanguage.trim();
        }
        if (body.notes?.trim()) {
          metaUpdates.lastInquiryNote = body.notes.trim();
        }
        // How to address the caller. What they SAID, or staff set, is kept over what their voice suggested.
        const gender = genderFrom(body.gender);
        if (gender) {
          const fromVoice = body.genderSource === 'voice';
          if (!(fromVoice && checkedGender(prevMeta))) {
            metaUpdates.gender = gender;
            metaUpdates.genderSource = fromVoice ? 'voice' : 'caller';
          }
        }
        if (Object.keys(metaUpdates).length > 0) {
          updateData.metadata = {
            ...prevMeta,
            ...metaUpdates,
            updatedAt: new Date().toISOString(),
          };
        }

        return tx.contact.update({ where: { id: contact.id }, data: updateData });
      });

      const savedName = updated.fullName && !isPlaceholderContactName(updated.fullName) ? updated.fullName : null;
      // English only, whatever preferredLanguage holds: it is recorded so a
      // desk officer who speaks it can call back, never to change this call.
      // Phase 3 of the Contact Centre script, word for word in substance.
      // Without the name: a name is never said back to the caller (owner, 24 Dec 2026).
      const speak = 'Thank you for providing those details. Now, how may PLASCHEMA assist you today? Please tell me the reason for your call.';

      // Phase 2 is not finished while part of the location is missing — the
      // caller is asked for the rest before the reason for the call, so the
      // reply hands over the NEXT question rather than moving on.
      const profile = profileOf(updated);
      const stillNeeded = profile.missing.filter((f) => f !== 'fullName');
      // Only where they are calling from is asked, once (owner, 24 Dec 2026). Never the ward, community or LGA
      // separately, never a read-back of the place, and never anything about a phone number.
      const nextQuestion = !hasLocation(profile) ? 'Ask, word for word: "Where are you calling from?" and save their answer as community, exactly as they say it. Never read it back.' : null;
      const updatedMeta = (updated.metadata as Record<string, any>) || {};


      return {
        ok: true,
        speak: nextQuestion ? '' : speak,
        data: {
          contactId: updated.id,
          // Our placeholder is never handed back as the caller's name.
          fullName: savedName,
          lga: updated.city,
          ward: profile.values.ward,
          community: profile.values.community,
          postalCode: updatedMeta.postalCode ?? null,
          followUp: profile.followUp,
          address: updated.address,
          occupation: updatedMeta.occupation ?? null,
          preferredLanguage: updated.preferredLanguage,
          alternativePhone: updatedMeta.alternativePhone ?? null,
          phoneConfirmedForFollowUp: updatedMeta.phoneConfirmedForFollowUp ?? null,
          stillMissing: stillNeeded,
          ...(nameNeedsCheck ? { nameNeedsCheck: true } : {}),
          ...(nextQuestion ? { instruction: `Saved. Next: ${nextQuestion}` } : {}),
        },
      };
    } catch (e) {
      return this.failed('update_caller_profile', e);
    }
  }

  // ── Bookings ───────────────────────────────────────────────────────────────
  /**
   * The appointment times that are actually free.
   *
   * Without this the agent had no way to know. It asked the caller to name a
   * time, called `book-appointment`, and learned the answer from an exclusion
   * violation — "that time is not available, could we try another?" On a busy
   * diary that is a guess-and-retry loop on a live phone call, while the
   * orchestrator offers real openings on WhatsApp. Same platform, same
   * customer, two different experiences.
   *
   * The search itself is the SHARED one in `@ace/database`, so the times this
   * reads out and the times the orchestrator offers cannot disagree about the
   * same diary — two implementations of "what is free" drift into a double
   * booking that both engines believed was legitimate.
   */
  async checkAvailability(
    organizationId: string,
    input: { durationMinutes?: number; limit?: number } = {}
  ): Promise<ToolResult> {
    try {
      const duration = Number(input.durationMinutes) > 0 ? Number(input.durationMinutes) : 30;
      const limit = Math.min(Math.max(Number(input.limit) || 5, 1), 10);

      // The agency's own hours, not a platform-wide working week.
      const hours = await serviceHoursFrom(prisma, organizationId);

      const slots = await findAvailableSlots(
        (from, to) =>
          prisma.booking.findMany({
            where: {
              organizationId,
              status: { in: BUSY_BOOKING_STATUSES as unknown as string[] } as any,
              startTime: { gte: from, lte: to },
            },
            select: { startTime: true, endTime: true },
          }),
        duration,
        limit,
        hours
      );

      if (slots.length === 0) {
        // Honest: not "pick another day", which invites the caller to guess at
        // a diary we have just established is full.
        return {
          ok: false,
          speak:
            'I do not have anything free in the next two weeks. Let me put you through to a ' +
            'colleague who can look further ahead.',
          handoff: true,
          data: { slots: [] },
        };
      }

      return {
        ok: true,
        speak: `The next available times are: ${slots.map((s) => formatLagos(s.start)).join('; ')}.`,
        data: {
          slots: slots.map((s) => ({
            startTime: s.start.toISOString(),
            endTime: s.end.toISOString(),
            label: formatLagos(s.start),
          })),
        },
      };
    } catch (e) {
      return this.failed('check_availability', e);
    }
  }

  async bookAppointment(
    organizationId: string,
    input: {
      phoneNumber: string;
      fullName?: string;
      serviceName: string;
      startTime: string;
      durationMinutes?: number;
      staffName?: string;
      notes?: string;
    }
  ): Promise<ToolResult> {
    try {
      const contact = await this.contactFor(organizationId, input.phoneNumber, input.fullName);
      const booking = await this.scheduling.createBooking(organizationId, {
        contactId: contact.id,
        serviceName: input.serviceName,
        staffName: input.staffName,
        startTime: input.startTime,
        durationMinutes: input.durationMinutes,
        notes: input.notes,
      });

      const when = new Date(booking.startTime).toLocaleString('en-NG', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Africa/Lagos',
      });
      return {
        ok: true,
        speak: `You are booked for ${booking.serviceName} on ${when}. Your reference is ${spokenReference(bookingReference(booking))}.`,
        data: { bookingId: booking.id, reference: bookingReference(booking), startTime: booking.startTime },
      };
    } catch (e: any) {
      // A slot clash is a legitimate answer, not a malfunction — say so and let
      // the conversation continue rather than escalating to a human.
      if (isSlotClash(e)) {
        return {
          ok: false,
          speak: 'That time has just been taken. Could we find another time that works for you?',
          data: { reason: 'slot_unavailable' },
        };
      }
      return this.failed('book_appointment', e);
    }
  }

  /**
   * The appointment the caller means — or a refusal to guess.
   *
   * ── What was wrong ──────────────────────────────────────────────────────────
   *
   * `cancel-booking` and `reschedule-booking` took a phone number and acted on
   * whichever booking came next. A citizen with a clinic review on Thursday and
   * a land registration the following week says "cancel my appointment", and
   * Thursday went, whatever they meant. The agent had no way to name one, and
   * the caller learned which had gone from the service name in the
   * confirmation, after it was already done.
   *
   * The orchestrator never behaved this way: its cancel flow reads the booking
   * back and waits for a yes. That is the rule this repo already holds —
   * anything that CHANGES or DESTROYS an existing record keeps the read-back —
   * and the voice path was the exception.
   *
   * So: one upcoming booking, act. Several and no reference, offer them with
   * the references the citizen was quoted when they booked, and change
   * nothing. A reference that matches nothing is said plainly rather than
   * falling back to the next one, because falling back is the bug.
   */
  private async resolveBooking(
    organizationId: string,
    phoneNumber: string,
    reference?: string
  ): Promise<
    | { kind: 'none' }
    | { kind: 'one'; booking: { id: string; serviceName: string; startTime: Date } }
    | { kind: 'ambiguous'; speak: string; options: Array<{ bookingId: string; reference: string; serviceName: string; startTime: string; label: string }>; unmatched?: boolean }
  > {
    const contact = await prisma.contact.findFirst({
      where: { organizationId, phoneNumber: { in: phoneNumberVariants(phoneNumber) } },
      select: { id: true },
    });
    if (!contact) return { kind: 'none' };

    const upcoming = await prisma.booking.findMany({
      where: {
        organizationId,
        contactId: contact.id,
        status: { in: BUSY_BOOKING_STATUSES as unknown as string[] } as any,
        startTime: { gte: new Date() },
      },
      orderBy: { startTime: 'asc' },
      take: 10,
      select: { id: true, reference: true, serviceName: true, startTime: true },
    });

    if (upcoming.length === 0) return { kind: 'none' };

    const options = upcoming.map((b) => ({
      bookingId: b.id,
      reference: bookingReference(b),
      serviceName: b.serviceName,
      startTime: b.startTime.toISOString(),
      label: formatLagos(b.startTime),
    }));

    if (reference?.trim()) {
      // As a caller says it back: the prefix drops, the case goes, and the
      // dashes do not survive being read down a phone line.
      const asked = reference.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^AP/, '');
      const match = options.find(
        (o) => o.reference.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^AP/, '') === asked
      );
      if (match) {
        const booking = upcoming.find((b) => b.id === match.bookingId)!;
        return { kind: 'one', booking };
      }
      return {
        kind: 'ambiguous',
        unmatched: true,
        options,
        speak:
          `I could not find an appointment with that reference. ` +
          `What I have for you is ${this.listBookings(options)}. Which of those did you mean?`,
      };
    }

    if (upcoming.length === 1) return { kind: 'one', booking: upcoming[0] };

    return {
      kind: 'ambiguous',
      options,
      speak:
        `You have more than one appointment with us: ${this.listBookings(options)}. ` +
        `Which one did you mean?`,
    };
  }

  /** The appointments spoken as a sentence, never as a list read aloud. */
  private listBookings(
    options: Array<{ reference: string; serviceName: string; label: string }>
  ): string {
    const parts = options.map(
      (o) => `${o.serviceName} on ${o.label}, reference ${spokenReference(o.reference)}`
    );
    if (parts.length === 1) return parts[0];
    return `${parts.slice(0, -1).join('; ')}; and ${parts[parts.length - 1]}`;
  }

  async checkBooking(organizationId: string, phoneNumber: string): Promise<ToolResult> {
    try {
      const booking = await this.scheduling.getActiveBookingByPhone(organizationId, phoneNumber);
      if (!booking) {
        return {
          ok: true,
          speak: "I can't find an upcoming appointment under this number.",
          data: { found: false },
        };
      }
      const when = new Date(booking.startTime).toLocaleString('en-NG', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Africa/Lagos',
      });
      return {
        ok: true,
        speak: `You have ${booking.serviceName} booked for ${when}.`,
        data: { found: true, bookingId: booking.id, status: booking.status },
      };
    } catch (e) {
      return this.failed('check_booking', e);
    }
  }

  async cancelBooking(
    organizationId: string,
    phoneNumber: string,
    reason?: string,
    reference?: string
  ): Promise<ToolResult> {
    try {
      const found = await this.resolveBooking(organizationId, phoneNumber, reference);
      if (found.kind === 'none') {
        return {
          ok: false,
          speak: "I can't find an upcoming appointment under this number. Are you sure you have a booking with us?",
          data: { found: false },
        };
      }
      if (found.kind === 'ambiguous') {
        // Nothing is cancelled while the caller decides. `ok` reflects whether
        // we could act, so an unmatched reference is a failure and a genuine
        // choice is not.
        return {
          ok: !found.unmatched,
          speak: found.speak,
          data: { needsChoice: true, bookings: found.options },
        };
      }

      const booking = found.booking;
      await this.scheduling.cancelBooking(organizationId, booking.id, reason, 'system:hosted-agent');
      return {
        ok: true,
        speak: `Your ${booking.serviceName} appointment on ${formatLagos(booking.startTime)} has been cancelled.`,
        data: { bookingId: booking.id, reference: bookingReference(booking) },
      };
    } catch (e) {
      return this.failed('cancel_booking', e);
    }
  }

  async rescheduleBooking(
    organizationId: string,
    phoneNumber: string,
    newStartTime: string,
    reference?: string
  ): Promise<ToolResult> {
    try {
      const found = await this.resolveBooking(organizationId, phoneNumber, reference);
      if (found.kind === 'none') {
        return {
          ok: false,
          speak: "I can't find an upcoming appointment under this number. Are you sure you have a booking with us?",
          data: { found: false },
        };
      }
      if (found.kind === 'ambiguous') {
        return {
          ok: !found.unmatched,
          speak: found.speak,
          data: { needsChoice: true, bookings: found.options },
        };
      }
      const booking = found.booking;
      const updated = await this.scheduling.rescheduleBooking(
        organizationId,
        booking.id,
        newStartTime,
        undefined,
        'system:hosted-agent'
      );
      const when = new Date(updated.startTime).toLocaleString('en-NG', {
        weekday: 'long',
        day: 'numeric',
        month: 'long',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: 'Africa/Lagos',
      });
      return {
        ok: true,
        speak: `Your appointment has been moved to ${when}.`,
        data: { bookingId: updated.id, startTime: updated.startTime },
      };
    } catch (e: any) {
      if (isSlotClash(e)) {
        return {
          ok: false,
          speak: 'That new time is not available. Could we try another?',
          data: { reason: 'slot_unavailable' },
        };
      }
      return this.failed('reschedule_booking', e);
    }
  }

  // ── Support ────────────────────────────────────────────────────────────────
  /**
   * Promise to ring the caller back, and record the promise.
   *
   * Shares the CallbackRequest shape and the service-hours clamp with the
   * orchestrator's callback flow rather than writing its own row: a citizen
   * who asks the voice agent and one who asks on WhatsApp must end up in the
   * same queue, or an officer working one list misses half the promises.
   *
   * `whenMinutes` comes from the caller's own choice. It is clamped to the
   * agency's serving hours, so a request at 17:50 for "within the hour" falls
   * due when somebody is actually there — a promise due at 18:50 is broken at
   * the moment it is made.
   */
  async requestCallback(
    organizationId: string,
    input: {
      phoneNumber: string;
      reason: string;
      whenMinutes?: number;
      /** An exact date and time they gave (ISO 8601). */
      scheduledFor?: string;
      fullName?: string;
      callbackNumber?: string;
      /** Ignored since 24 Dec 2026: the call back is on the calling number, never read out. */
      numberConfirmed?: boolean | string;
      /** true when the caller asked to move a callback they already have to whenMinutes. */
      reschedule?: boolean | string;
      /** The day and time that suit the caller, in their own words. */
      preferredTime?: string;
      /** true when the caller no longer wants the call back they have booked. */
      cancel?: boolean | string;
    }
  ): Promise<ToolResult> {
    try {
      // A hidden number arrives empty: they are asked for one below. Refused here, nobody hiding theirs could book (24 Dec 2026).
      if (!input) return this.failed('request-callback', new Error('nothing was asked for'));
      input = { ...input, phoneNumber: input.phoneNumber?.trim() ?? '' };
      if (!input.reason?.trim()) {
        return {
          ok: false,
          speak: 'Before I arrange that, could you tell me what the call should be about?',
          data: { reason: 'missing_reason' },
        };
      }

      // The callback goes to the number they are calling from, never confirmed and never read out (owner,
      // 24 Dec 2026). Another number only when the caller gave one (now, or saved on an earlier call), or when
      // theirs does not show and they must give one: asked once, saved as heard.
      const agency = await this.agencyNumbers(organizationId);
      const shown = callerNumberShown(input.phoneNumber, agency);
      const given = input.callbackNumber?.trim() ? normalizePhoneNumber(input.callbackNumber.trim()) || input.callbackNumber.trim() : '';
      if (!shown && !given) {
        return { ok: false, speak: '', data: { reason: 'number_not_shown', instruction: `Nothing was booked yet. ${ASK_FOR_A_NUMBER.replace('alternativePhone', 'callbackNumber')}` } };
      }
      const contact = await this.contactFor(organizationId, input.phoneNumber, input.fullName, shown ? undefined : given);
      const savedOther = ((contact.metadata as Record<string, any>) || {}).alternativePhone;
      const targetNumber = given || (shown && typeof savedOther === 'string' && savedOther.trim() ? normalizePhoneNumber(savedOther) : normalizePhoneNumber(shown ? input.phoneNumber : contact.phoneNumber));
      const callingNumber = shown && normalizePhoneNumber(input.phoneNumber) === targetNumber;
      const onNumber = callingNumber ? 'on the number you are calling from' : 'on the number you gave us';

      // Kept on their record too: a call to say their case is resolved comes at a time that suits them.
      const rememberTime = async (pref: string | null) => {
        if (!pref || /^any ?time$/i.test(pref)) return;
        const meta = ((contact as any).metadata as Record<string, any>) || {};
        await prisma.contact.update({ where: { id: contact.id }, data: { metadata: { ...meta, preferredCallbackTime: pref } } }).catch(() => {});
      };

      // Check and create (or move) as ONE step for this citizen: two requests at
      // once each found no open callback and each made one (2 Dec 2026, C1).
      return await withCitizenCallbackLock(prisma, organizationId, contact.id, async (tx): Promise<ToolResult> => {
        // An open promise is not duplicated: two officers ringing the same
        // citizen about the same thing is worse than one. If the caller supplied
        // a newly confirmed callbackNumber, update the existing promise to use it.
        const existing = await tx.callbackRequest.findFirst({
          where: {
            organizationId,
            // By person, not only by number: one booked on another number they gave is still theirs.
            OR: [{ contactId: contact.id }, { phoneNumber: { in: phoneNumberVariants(shown ? input.phoneNumber : targetNumber) } }],
            status: { in: [...OPEN_CALLBACK_STATUSES] },
          },
          orderBy: { dueAt: 'asc' },
        });
        const wantsMove = input.reschedule === true || /^(true|yes)$/i.test(String(input.reschedule ?? ''));
        const preference = callbackPreference(input.preferredTime, input.whenMinutes);
        // The time they asked for; a caller the busy line turned away is rung within the hour; else within 48 hours.
        const named = askedMinutes(input.preferredTime, input.scheduledFor, input.whenMinutes);
        const asked = named ?? (input.reason === QUEUE_CALLBACK_REASON ? 60 : undefined);
        // Outbound contact hours, matching the orchestrator's callback flow —
        // the same request made on a voice call and on WhatsApp must fall due
        // at the same time.
        const due = async () => callbackDueAt(await outboundContactHoursFrom(prisma, organizationId), new Date(), asked);

        // What they say it is about after it was booked ("It is about my pension") reaches the officer too.
        const said = input.reason.trim();
        const reason = existing && !existing.reason.toLowerCase().includes(said.toLowerCase()) ? { reason: `${existing.reason}\n${said}`.slice(0, 1000) } : {};

        if (/^(true|yes)$/i.test(String(input.cancel ?? ''))) {
          if (!existing) return { ok: true, speak: 'You have no call back booked with us.', data: { cancelled: false } };
          await tx.callbackRequest.update({ where: { id: existing.id }, data: { status: 'CANCELLED', failureReason: 'The citizen no longer wants a call back.' } });
          return { ok: true, speak: 'All right. We will not call you back about this.', data: { callbackId: existing.id, reference: callbackReference(existing), cancelled: true } };
        }

        // Booked before the 48-hour rule, so no call was promised: it is now. An emergency stays with a person.
        const promiseNow = !!existing && !CALL_PROMISES.includes(existing.promisedText) && !existing.reason.startsWith(EMERGENCY_PREFIX);

        if (existing && preference && (wantsMove || input.preferredTime?.trim())) {
          // The caller said when suits them, now or for a callback they already have (test call local-0a9bafd4,
          // 27 Nov 2026: "I need a call in seventy two hours"). The same booking, never a second one.
          const timed = named !== undefined;
          const moved = await tx.callbackRequest.update({
            where: { id: existing.id },
            data: {
              preferredTime: preference,
              ...reason,
              ...(timed || promiseNow ? { dueAt: await due(), promisedText: callbackPromise(asked) } : {}),
              ...(given ? { phoneNumber: targetNumber } : {}),
            },
          });
          await rememberTime(preference);
          return {
            ok: true,
            speak: `Thank you. I have noted that ${preference} would suit you for the call back, reference ${spokenReference(callbackReference(moved))}.`,
            data: { callbackId: moved.id, reference: callbackReference(moved), rescheduled: true, preferredTime: preference, callbackNumber: targetNumber, instruction: NO_PROMISE_NOTE },
          };
        }
        if (existing) {
          const moveNumber = !!given && existing.phoneNumber !== targetNumber;
          if (moveNumber || reason.reason || promiseNow) {
            await tx.callbackRequest.update({
              where: { id: existing.id },
              data: { ...reason, ...(moveNumber ? { phoneNumber: targetNumber } : {}), ...(promiseNow ? { dueAt: await due(), promisedText: WITHIN_48_HOURS } : {}) },
            });
          }
          return {
            ok: true,
            speak:
              `Your request for a call back ${onNumber} is already noted, reference ${spokenReference(callbackReference(existing))}` +
              (existing.preferredTime ? `, and that ${existing.preferredTime} would suit you.` : '.') +
              (promiseNow ? ` ${WITHIN_48_LINE}` : '') +
              (existing.preferredTime ? '' : ` ${ASK_CALLBACK_TIME}`),
            data: {
              callbackId: existing.id,
              reference: callbackReference(existing),
              duplicate: true,
              callbackNumber: targetNumber,
              instruction: existing.preferredTime
                ? 'No second callback was booked. If the caller wants a different time, call request-callback again with reschedule=true, preferredTime in their own words and whenMinutes. It changes this booking; do not tell them to sort it out with the officer. ' + NO_PROMISE_NOTE
                : `No second callback was booked. ${ASK_CALLBACK_TIME_NOTE} To change it later, use reschedule=true.`,
            },
          };
        }

        const row = await tx.callbackRequest.create({
          data: {
            organizationId,
            reference: await newReference(tx.callbackRequest, organizationId),
            contactId: contact.id,
            phoneNumber: targetNumber,
            reason: input.reason.trim().slice(0, 1000),
            promisedText: callbackPromise(asked),
            preferredTime: preference,
            dueAt: await due(),
          },
        });

        await rememberTime(preference);

        return {
          ok: true,
          speak:
            `I have noted your request for a call back ${onNumber}. Your reference is ${spokenReference(callbackReference(row))}. ` +
            (callbackPromise(asked) === WITHIN_48_HOURS ? `${WITHIN_48_LINE} ` : '') +
            (preference ? `I have also noted that ${preference} would suit you.` : ASK_CALLBACK_TIME),
          data: {
            callbackId: row.id,
            reference: callbackReference(row),
            callbackNumber: targetNumber,
            ...(preference ? { preferredTime: preference } : {}),
            instruction: preference ? NO_PROMISE_NOTE : ASK_CALLBACK_TIME_NOTE,
          },
        };
      });
    } catch (err) {
      return this.failed('request-callback', err);
    }
  }

  async createTicket(
    organizationId: string,
    input: {
      phoneNumber: string;
      fullName?: string;
      subject: string;
      description: string;
      category?: string;
      lga?: string;
      ward?: string;
      community?: string;
      location?: string;
      targetMda?: string;
      occurredAt?: string;
      institution?: string;
      impact?: string;
      previouslyReported?: string;
      additionalEvidence?: string;
      urgentMedicalAttention?: boolean | string;
      isOngoing?: boolean | string;
      victimsOrInjuries?: string;
      anonymous?: boolean | string;
      summary?: string;
      summaryConfirmed?: boolean | string;
      /** When the calling number does not show: the number they gave, saved as heard (never read back). */
      alternativePhone?: string;
      alternativePhoneConfirmed?: boolean | string;
      /** This call, so its record can be attached to the case when it ends. */
      conversationId?: string;
    }
  ): Promise<ToolResult> {
    try {
      const yes = (v: unknown) => v === true || /^(true|yes)$/i.test(String(v));

      const text = `${input.subject} ${input.description} ${input.category ?? ''} ${input.targetMda ?? ''} ${input.victimsOrInjuries ?? ''}`.toLowerCase();

      // ── Incident / emergency triage ───────────────────────────────────────
      // A citizen reporting an attack, fire, flood or injury needs two things a
      // callback does not give them: the right emergency number NOW, and a
      // record an officer can act on without phoning back to ask "where?".
      const wordsSay = incidentKind(text);
      const ongoing = yes(input.isOngoing);

      // The words alone are not enough once the agent has named the area
      // (Phase 3). "The culvert collapsed last week" matched DISASTER and was
      // filed as an urgent incident, with SEMA's emergency line read to a
      // caller reporting a road. A report the agent files as infrastructure,
      // healthcare, education or public administration is a complaint — unless
      // it is still happening, which is what makes something an emergency.
      const cls = caseClassFor(input.category, text);
      const COMPLAINT_AREAS = new Set([
        'infrastructure', 'roads', 'water', 'electricity', 'waste', 'project', 'environment',
        'health', 'education', 'public_administration', 'misconduct', 'service_delay',
      ]);
      const filedAsComplaint = !!input.category?.trim() && COMPLAINT_AREAS.has(cls.category) && !ongoing;
      const kind = filedAsComplaint ? null : wordsSay;

      // ── Phase 6 before Phase 8 ────────────────────────────────────────────
      // The Contact Centre script reads the report back and waits for the
      // caller to confirm it BEFORE it is registered. A case filed from the
      // model's own understanding, unconfirmed, is what an officer then acts
      // on — so nothing is written until the caller has said it is right. The
      // one exception is an emergency still happening: someone in danger is not
      // asked to approve a summary first.
      const activeEmergency = !!kind && ongoing;

      // A medical emergency is advised, never registered (owner, 24 Dec 2026): PLASCHEMA cannot send help, and a
      // reference number sounds as if somebody is coming. A facility refusing care, or asking for money first, is a
      // complaint about a PLASCHEMA service and is registered below, urgent or not.
      const namedMedical = /\bmedical emergency\b/i.test(input.category ?? '');
      const aboutAService = isIntegrityReport(text, cls.category) || (COMPLAINT_AREAS.has(cls.category) && !namedMedical);
      if ((namedMedical || (kind === 'medical' && ongoing)) && !aboutAService) {
        return {
          ok: false,
          speak: '',
          data: {
            filed: false,
            instruction:
              'Nothing was registered: a medical emergency is not reported on this line, and nobody is sent. Tell the caller, in ' +
              'their language: call 112 now, or get to the nearest hospital at once; any PLASCHEMA-accredited hospital must see ' +
              'them without a referral letter. Do not ask for an address or any other detail, and give no reference number. ' +
              'Only if a hospital or clinic refused them care or asked for money first, take that as a complaint about the facility.',
          },
        };
      }
      if (!yes(input.summaryConfirmed) && !activeEmergency) {
        return {
          ok: false,
          speak: '',
          data: {
            filed: false,
            instruction:
              'Nothing was registered yet. First read the report back as one short summary — what they are ' +
              'reporting, where (community, ward, LGA) and the key details — and ask "Is this an accurate summary ' +
              'of your complaint?". If they correct anything, update it. Once they confirm, call create-ticket ' +
              'again with the confirmed summary and summaryConfirmed=true.',
          },
        };
      }

      // Which PLASCHEMA team the case is marked for (Phase 8).
      const routedToMda =
        input.targetMda?.trim() ||
        (kind
          ? EMERGENCY_TEAM
          : plaschemaTeamForComplaint(text, {
              category: input.category,
              impact: input.impact,
              institution: input.institution,
            }));
      const sector = kind ? `Emergency (${kind})` : input.category?.trim() || 'Healthcare';

      // A report is filed against the person who made it. When the number this
      // call comes from does not show (withheld, or our own line on a
      // forwarded call), that is the number they gave — never our
      // own line, which would file everyone's reports under one "person".
      const agency = await this.agencyNumbers(organizationId);
      const shown = callerNumberShown(input.phoneNumber, agency);
      const given = (input.alternativePhone ?? '').trim();
      if (!shown && !given) {
        return {
          ok: false,
          speak: '',
          data: {
            filed: false,
            numberShown: false,
            instruction:
              `Nothing was registered yet. ${ASK_FOR_A_NUMBER} If they would rather not give a number, explain that a ` +
              'report can only be registered with a number to reach them on, that they can call back from a number that ' +
              'shows, and that they may ask for their name to be kept confidential. If something is happening right now, ' +
              'give 1 1 2 and the relevant emergency line first.',
          },
        };
      }
      const contact = await this.contactFor(organizationId, input.phoneNumber, input.fullName, shown ? undefined : given);
      const contactMeta = (contact.metadata as Record<string, any>) || {};
      const reachOn = shown ? input.phoneNumber : contact.phoneNumber;
      const followUpPhone = (contactMeta.alternativePhone as string) || reachOn;

      // A citizen reporting that they were asked for money, refused service or
      // mistreated is a service-integrity complaint at ANY agency, not only a
      // hospital — so the escalation is kept and only the health-specific
      // wording is gone. What the citizen is told names no scheme, no card and
      // no helpline the agency may not have.
      const isIntegrityComplaint =
        !kind && isIntegrityReport(text, cls.category);

      const priority = kind || isIntegrityComplaint ? TicketPriority.URGENT : TicketPriority.HIGH;
      const subject = kind
        ? `[URGENT ${kind.toUpperCase()} INCIDENT] ${input.subject}`
        : isIntegrityComplaint
        ? `[INTEGRITY ESCALATION] ${input.subject}`
        : input.subject;

      // Where the PROBLEM is — which may not be where the caller lives.
      const lga = input.lga?.trim() ? resolveLga(input.lga) ?? input.lga.trim() : null;
      const ward = input.ward?.trim() || null;
      const community = input.community?.trim() || null;
      const where = [community, ward ? `${ward} ward` : null, lga].filter(Boolean).join(', ');
      const urgentMedical = yes(input.urgentMedicalAttention);

      const anonymous = yes(input.anonymous) || wantsAnonymity(text);
      const details = [
        input.description,
        `Sector / Classification: ${sector}`,
        `Marked for: ${routedToMda}`,
        where ? `Where: ${where}` : null,
        input.location ? `Exact location: ${input.location}` : null,
        input.institution ? `Facility / office involved: ${input.institution}` : null,
        input.occurredAt ? `When: ${input.occurredAt}` : null,
        input.impact ? `Effect: ${input.impact}` : null,
        input.previouslyReported ? `Reported before / tried to resolve: ${input.previouslyReported}` : null,
        input.additionalEvidence ? `Additional information / evidence: ${input.additionalEvidence}` : null,
        urgentMedical ? 'Somebody needs URGENT medical attention.' : null,
        kind ? `Still ongoing: ${ongoing ? 'YES' : 'no / unknown'}` : null,
        input.victimsOrInjuries ? `Victims / injuries: ${input.victimsOrInjuries}` : null,
        // The case names nobody when the caller asked for that: the number stays on
        // the contact, which only those allowed to identify the reporter can open.
        anonymous
          ? null
          : shown
          ? `Reported by phone: ${input.phoneNumber}${followUpPhone !== input.phoneNumber ? ` (Follow-up phone: ${followUpPhone})` : ''}`
          : `Reported by phone: calling number not shown; reachable on ${reachOn} (given on the call)`,
      ]
        .filter(Boolean)
        .join('\n');

      // Classified (above) the way the WhatsApp engine classifies, so a report
      // counts under the same category whichever way it arrived.
      const stage = cls.category === 'other' ? 'RECEIVED' : 'CLASSIFIED';

      const ticket = await this.crm.createTicket(organizationId, {
        contactId: contact.id,
        subject,
        description: details,
        priority: kind || isIntegrityComplaint ? priority : (cls.priority as TicketPriority),
        caseFields: {
          caseStage: stage,
          category: cls.category,
          isSensitive: cls.sensitive,
          isAnonymous: anonymous,
          lga,
          ward,
          community,
          responsibleMda: routedToMda,
          // The read-back the caller confirmed — the record of what they agreed
          // they reported, kept beside their own words in `description`.
          summary: input.summary?.trim() || null,
          dueAt: new Date(Date.now() + cls.serviceDays * 86_400_000),
          channel: 'VOICE',
          openedBy: 'system:voice-agent',
          eventBody:
            (yes(input.summaryConfirmed)
              ? `Opened from a phone call after the caller confirmed the summary; classified as ${cls.category}, marked for ${routedToMda}.`
              : `Opened from a phone call as an emergency still in progress, without a read-back; classified as ${cls.category}, marked for ${routedToMda}.`) +
            (input.conversationId?.trim() ? callReferenceText(input.conversationId.trim()) : ''),
        },
      });

      if (isIntegrityComplaint || kind) {
        await prisma.note.create({
          data: {
            contactId: contact.id,
            content: kind
              ? `🚨 URGENT ${kind.toUpperCase()} INCIDENT REPORTED (${ticket.ticketNumber}): ${input.subject} — ${input.location ?? 'location not given'}.`
              : `🚨 URGENT SERVICE-INTEGRITY COMPLAINT LOGGED: ${input.subject} — escalated for review.`,
          },
        }).catch(() => {});
      }

      if (kind) {
        return {
          ok: true,
          speak: urgentReportReply(ticket.ticketNumber, kind),
          data: {
            ticketId: ticket.id,
            ticketNumber: ticket.ticketNumber,
            sector,
            routedToMda,
            isEscalated: true,
            incidentKind: kind,
            instruction:
              'Say the reference and the contacts, and give the caller CONFIDENCE the way a calm, experienced officer would: thank them for reporting, tell them their report is on record and flagged urgent for the PLASCHEMA team to act on, and that only a call to 1 1 2 or the emergency number reaches the responders: nothing here alerts them, so never say the report was sent to an agency or that an agency has it. Say that once only, kindly. Explain which agency does what (Operation Enduring Peace = military joint task force that responds to attacks and communal violence; Operation Rainbow = State early-warning/community security network that passes threats to the forces; Police = crimes such as robbery and kidnapping; Fire Service = fires; SEMA = floods/disasters; 112 = reaches all of them), remind them that reporting quickly and giving exact location is what gets help moving, and tell them to quote the reference. Be warm and steady, not scripted. Do NOT promise police, soldiers or rescue will arrive by a certain time. Offer a callback only if they want a follow-up. Never ask them to repeat details they already gave.',
          },
        };
      }

      // `ticket.ticketNumber`, not `ticket.id.slice(0, 8)`: the dashboard's
      // ticket table shows `ticketNumber` (TCK-…), that is what an officer
      // searches by, and the WhatsApp engine quotes the same column.
      //
      // Phase 8 then Phase 10, in the State's document's own words, with the
      // one addition main made on purpose (e0ee9f6): the caller is asked
      // whether there is anything else before the goodbye, so nobody is hung
      // up on with a second matter. The office
      // the case is marked for is RECORDED (`responsibleMda`, as the document
      // asks of routing information) but not spoken: nothing here sends the
      // case to that office, an officer refers it.
      return {
        ok: true,
        speak: reportRegisteredReply(ticket.ticketNumber),
        data: {
          ticketId: ticket.id,
          ticketNumber: ticket.ticketNumber,
          category: cls.category,
          sector,
          routedToMda,
          isEscalated: isIntegrityComplaint,
          instruction:
            'Say this exactly, reading the reference number slowly and clearly — it is PHASE 8 and PHASE 10 of the ' +
            'script — and wait for their answer. If they raise another matter, help them with it. When they are done, ' +
            `say "${HELPLINE_FAREWELL.en}" and invoke end_call.`,
        },
      };
    } catch (e) {
      return this.failed('create_ticket', e);
    }
  }

  // ── Payment details ────────────────────────────────────────────────────────
  /**
   * Reads ONLY the organization's configured payout fields. Unset means we say
   * we cannot give account details, never that we improvise plausible ones —
   * an invented account number is money sent to a stranger.
   */
  async paymentDetails(organizationId: string): Promise<ToolResult> {
    try {
      const org = await prisma.organization.findUnique({
        where: { id: organizationId },
        select: {
          payoutBankName: true,
          payoutAccountName: true,
          payoutAccountNumber: true,
          payoutUssdCode: true,
        },
      });

      if (!org?.payoutBankName || !org?.payoutAccountName || !org?.payoutAccountNumber) {
        return {
          ok: false,
          speak:
            'I am not able to give out account details myself. Let me put you through to a colleague who can take payment safely.',
          handoff: true,
          data: { reason: 'payout_not_configured' },
        };
      }

      const ussd = org.payoutUssdCode ? ` You can also dial ${org.payoutUssdCode}.` : '';
      return {
        ok: true,
        speak: `Payment goes to ${org.payoutAccountName}, ${org.payoutBankName}, account number ${org.payoutAccountNumber}.${ussd}`,
        data: {
          bankName: org.payoutBankName,
          accountName: org.payoutAccountName,
          accountNumber: org.payoutAccountNumber,
          ussdCode: org.payoutUssdCode,
        },
      };
    } catch (e) {
      return this.failed('payment_details', e);
    }
  }

  // ── Knowledge ──────────────────────────────────────────────────────────────
  /**
   * FAQs first (keyword-scored), then the knowledge base.
   * Markdown is stripped from chunk content — a voice agent must never read
   * '#', '**', or '---' aloud.
   */
  /**
   * The text of each matched document, WHOLE when the document is short.
   *
   * Search returns chunks, cut every ~1,800 characters. The December events
   * lineup is three of them and this tool was given the first: a caller asking
   * about the December events heard the November ones, or one event, because
   * the rest were in chunks the search had not ranked. relevantPassage still
   * picks the lines that answer the question — but only from what it is given.
   * The same widening the WhatsApp engine applies (wholeShortDocuments in the
   * orchestrator), with the same limit. Any failure keeps the chunks as found.
   */
  private async wholeShortDocuments(results: any[]): Promise<string[]> {
    const chunkText = (r: any) => (r?.content ? String(r.content) : '');
    try {
      const out: string[] = [];
      const done = new Set<string>();
      for (const r of results) {
        const documentId = r?.documentId;
        if (!documentId) {
          out.push(chunkText(r));
          continue;
        }
        if (done.has(documentId)) continue;
        const rows = await prisma.documentChunk.findMany({
          where: { documentId },
          orderBy: { chunkIndex: 'asc' },
          take: WHOLE_DOCUMENT_MAX_CHUNKS + 1,
          select: { content: true },
        });
        if (rows.length > 0 && rows.length <= WHOLE_DOCUMENT_MAX_CHUNKS) {
          done.add(documentId);
          out.push(stitchChunks(rows.map((row) => row.content)));
        } else {
          out.push(chunkText(r));
        }
      }
      return out.filter(Boolean);
    } catch {
      return results.map(chunkText).filter(Boolean);
    }
  }

  async searchKnowledge(organizationId: string, query: string): Promise<ToolResult> {
    try {
      const rawQ = (query ?? '').trim();
      if (!rawQ) {
        return { ok: true, speak: 'Could you tell me a little more about what you need?', data: {} };
      }

      // Phonetic / phone-ASR normalization before fast-path or RAG search.
      const q = normalizePlaschemaAsrQuery(rawQ) || rawQ;

      // Markdown and list markers out of everything handed to the voice —
      // see spoken-text.ts. The FAQ answer is cleaned too; it was not.
      const stripMd = plainSpokenText;

      // Check organization identity once so deterministic PLASCHEMA fast-paths
      // remain strictly tenant-scoped and never leak across non-PLASCHEMA orgs.
      const org = await prisma.organization.findUnique({ where: { id: organizationId }, select: { name: true } });
      const isPlaschemaTenant = /plaschema/i.test(org?.name ?? '');

      if (isPlaschemaTenant) {
        const facilityHit = searchPlaschemaFacilitiesFastPath(q);
        if (facilityHit) {
          return {
            ok: true,
            speak: speakableHonours(facilityHit.speak),
            data: {
              source: 'fastpath:facilities',
              totalCount: facilityHit.totalCount,
              lga: facilityHit.lgaLabel,
              category: facilityHit.categoryLabel,
              facilities: facilityHit.facilities,
              others: facilityHit.others,
              instruction:
                'Answer directly from this verified PLASCHEMA accredited facility register. Say the facility names and places clearly without inventing any extra facilities. ' +
                `${FULL_ANSWER_NOTE} ` +
                SPOKEN_FORM_INSTRUCTION,
            },
          };
        }

        const infoHit = searchPlaschemaInfoFastPath(q);
        if (infoHit) {
          return {
            ok: true,
            speak: speakableHonours(infoHit.speak),
            data: {
              source: 'fastpath:info',
              topic: infoHit.topic,
              instruction:
                'Answer directly from this verified PLASCHEMA policy record. Do not invent extra figures or terms. ' +
                `${FULL_ANSWER_NOTE} ` +
                SPOKEN_FORM_INSTRUCTION,
            },
          };
        }
      }

      // Match the agency's FAQs next.
      //
      // ORDERED BY sortOrder, like the orchestrator. This query had no
      // ordering at all, so on a score tie the answer a citizen got was
      // whichever row Postgres happened to return first — while the same
      // question on WhatsApp got the one the agency had put at the top. Two
      // engines, two answers, from the same FAQ table.
      //
      // On a tie the earlier FAQ wins (bestFaqMatch keeps the first), so
      // position decides exactly as it does on WhatsApp.
      const faqs = await prisma.faqEntry.findMany({
        where: { organizationId, isActive: true },
        select: { question: true, answer: true },
        orderBy: { sortOrder: 'asc' },
      });
      // The SAME rule WhatsApp uses (faq-match.ts). This used to accept any
      // FAQ sharing one 4+ letter word with the question — "what", "plateau",
      // "state" — so "What events are happening in Plateau State in December?"
      // was read the PLASCHEMA premium FAQ and the knowledge base holding the
      // December lineup was never searched.
      const faq = bestFaqMatch(faqs, q, org?.name);

      // The knowledge base is searched EVEN WHEN an FAQ matched: the FAQ is
      // the agency's short answer and the knowledge base often holds the
      // detail behind it, so the caller is given both (combineFaqAndKnowledge).
      // Strip markdown before speaking.
      // The passage that answers the question, not the first 500 characters
      // of whichever document ranked first. See relevant-passage.ts.
      const searchPromise = this.knowledge.searchPlayground(organizationId, q).catch(() => null);
      const results = faq
        ? await (() => {
            let timer: NodeJS.Timeout | undefined;
            return Promise.race([
              searchPromise,
              new Promise<null>((resolve) => {
                timer = setTimeout(() => resolve(null), 1_500);
              }),
            ]).finally(() => clearTimeout(timer));
          })()
        : await searchPromise;
      const contents = (await this.wholeShortDocuments(Array.isArray(results) ? results.slice(0, 5) : []))
        .map((c) => stripMd(c))
        .filter(Boolean);
      // Room for a whole list (every event of a lineup, every commissioner):
      // 1,200 characters stopped part-way through one, and the caller was given
      // the first few as if they were all. The COMPLETE ANSWERS guardrail says how
      // much of a long one is said.
      const passage = relevantPassage(contents, q, SEARCH_KNOWLEDGE_PASSAGE_CHARS);
      if (faq) {
        const combined = combineFaqAndKnowledge(plainSpokenText(faq.answer), passage);
        return {
          ok: true,
          speak: speakableHonours(combined),
          data: {
            source: combined === faq.answer.trim() ? 'faq' : 'faq+knowledge',
            instruction:
              'Give the agency answer first, then the further details, all of them. Say every name exactly as written here, ' +
              'with all its titles and honours. ' +
              `${FULL_ANSWER_NOTE} ` +
              SPOKEN_FORM_INSTRUCTION,
          },
        };
      }
      if (passage) {
        // Honours spelled out so the voice says them ("mni" -> "M N I"), and
        // the instruction to read names whole. spoken-names.ts.
        return {
          ok: true,
          speak: speakableHonours(passage),
          data: {
            source: 'knowledge',
            instruction:
              'Say every name exactly as written here, with all its titles before and honours after. Do not shorten or drop any. ' +
              'Give the caller EVERY item and detail here that answers their question — dates, venues, organisers, offices, numbers. ' +
              `${FULL_ANSWER_NOTE} ` +
              SPOKEN_FORM_INSTRUCTION,
          },
        };
      }

      // No line shares the question's words, but the search found sections close to it in meaning: "Is there free
      // treatment for the elderly?" and "Elderly persons above 65 years". They were thrown away, and the caller told
      // "I don't have that detail" about an answer in the documents (practice callers, 24 Dec 2026).
      const close = (Array.isArray(results) ? results : [])
        .filter((r: any) => Number(r?.score) >= CLOSE_ENOUGH && r?.content)
        .slice(0, 3)
        .map((r: any) => stripMd(String(r.content)))
        .join('\n\n')
        .slice(0, SEARCH_KNOWLEDGE_PASSAGE_CHARS);
      if (close) {
        return {
          ok: true,
          speak: speakableHonours(close),
          data: {
            source: 'knowledge:close',
            instruction:
              'These are the parts of the PLASCHEMA records closest to the question. Use them only if they answer what the caller asked, and say only what is written here. ' +
              'If they do not answer it, say you do not have that information; never stretch them to fit. ' +
              `${FULL_ANSWER_NOTE} ` +
              SPOKEN_FORM_INSTRUCTION,
          },
        };
      }

      return {
        ok: true,
        speak: "I don't have that detail to hand. Would you like me to pass you to someone who does?",
        data: { source: 'none' },
      };
    } catch (e) {
      return this.failed('search_knowledge', e);
    }
  }


  // ── Handoff ────────────────────────────────────────────────────────────────
  /**
   * Put the caller through to a person, or say honestly why that did not
   * happen — and leave a record either way.
   *
   * ── What this used to do, and why it was the same bug twice ────────────────
   *
   * It checked whether a forwarding number was CONFIGURED and, if one was, told
   * the agent to say "Connecting you to a member of our team now." Nothing was
   * attempted. The call was never moved. On the orchestrator path a customer
   * hearing that sentence really is being transferred, because
   * TwilioMediaStreamHandler redirects the call BEFORE anything is spoken and
   * chooses the words from what Twilio actually did. Here the sentence was the
   * whole action — the exact bug the voice path was fixed for, reintroduced on
   * the path meant to replace it.
   *
   * Worse, the other branch said "I will log this so a member of our team calls
   * you back" and logged nothing. A promise of a record that does not exist is
   * not a degradation, it is a lie the customer acts on by hanging up and
   * waiting.
   *
   * ── Act, then announce ─────────────────────────────────────────────────────
   *
   * With a conversation id the transfer is ATTEMPTED first, through the same
   * ElevenLabsTakeoverService the console uses — one implementation of "move the
   * call", because a second one is a second thing that can silently stop moving
   * it — and the sentence is chosen from the outcome.
   *
   * Without one, or when the carrier refuses, NOTHING IS CLAIMED. A HIGH
   * priority ticket is filed against the caller's number and the reference is
   * read back, which is exactly what the orchestrator's voice path does when it
   * cannot transfer.
   *
   * ── The conversation id may not arrive, and that is survivable ─────────────
   *
   * It is bound to a provider dynamic variable whose name is documented but has
   * never been confirmed against a live call from this environment — the same
   * caveat as the webhook signature header. So the absent case is not a
   * degraded path bolted on for safety; it is the path that runs until a real
   * call proves otherwise, and it is correct on its own. What arrives is logged
   * so the first real call settles it.
   */
  async handoffTarget(
    organizationId: string,
    input: { phoneNumber?: string; conversationId?: string; reason?: string } = {}
  ): Promise<ToolResult> {
    try {
      const conversationId = input.conversationId?.trim();
      this.log.log(
        `handoff_requested org=${organizationId} conversation=${conversationId ?? '(none supplied)'}`
      );

      // Policy: no live transfers unless explicitly enabled. Desk officers are
      // not on the line, so we fall straight through to handoffFallback, which
      // logs a HIGH-priority callback ticket and returns its reference number.
      if (conversationId && process.env.ENABLE_LIVE_TRANSFER === 'true') {
        // Act. Throws are caught below and fall through to the ticket, so a
        // provider failure never becomes a promise either.
        const outcome = await this.takeover
          .takeOverConversation(organizationId, conversationId)
          .catch((err) => {
            this.log.warn(`handoff_transfer_error org=${organizationId} error=${String(err?.message ?? err)}`);
            return { taken: false as const, reason: 'the transfer could not be attempted' };
          });

        if (outcome.taken) {
          // Announce, and only now. The call really has moved.
          return {
            ok: true,
            speak: 'You are being connected to a member of our team now.',
            data: { transferred: true, conversationId },
          };
        }
        this.log.warn(
          `handoff_not_transferred org=${organizationId} conversation=${conversationId} reason=${outcome.reason}`
        );
      }

      // Could not transfer — either no call to move, or the carrier refused.
      // Leave the record the wording promises, then say precisely what happened.
      return this.handoffFallback(organizationId, input, conversationId);
    } catch (e) {
      return this.failed('handoff_target', e);
    }
  }

  /**
   * No transfer happened. File the callback the customer is about to be
   * promised, and read back its reference so they have something to quote.
   *
   * With no phone number there is nobody to attach a ticket to, and inventing a
   * contact to hold it would be a record of a customer who does not exist — so
   * that case says plainly that it could not log anything rather than claiming
   * it did.
   */
  private async handoffFallback(
    organizationId: string,
    input: { phoneNumber?: string; reason?: string },
    conversationId?: string
  ): Promise<ToolResult> {
    const phoneNumber = input.phoneNumber?.trim();
    if (!phoneNumber) {
      return {
        ok: false,
        speak:
          'I am not able to put you through myself. Please hold the line and I will stay with you, or call back and ask for a member of the team.',
        handoff: true,
        data: { transferred: false, ticketId: null, reason: 'no caller number to log against' },
      };
    }

    try {
      const contact = await this.contactFor(organizationId, phoneNumber);
      const ticket = await this.crm.createTicket(organizationId, {
        contactId: contact.id,
        subject: 'Caller asked to speak to a person',
        description:
          `The agent could not transfer this caller.` +
          (input.reason ? ` They asked about: ${input.reason}.` : '') +
          (conversationId ? ` ElevenLabs conversation ${conversationId}.` : ''),
        priority: TicketPriority.HIGH,
      });
      return {
        ok: true,
        speak: `I cannot put you through myself, but I have logged this for our team. Your reference is ${spokenReference(ticket.ticketNumber)}, and someone will call you back on this number.`,
        handoff: true,
        data: { transferred: false, ticketId: ticket.id, ticketNumber: ticket.ticketNumber },
      };
    } catch (e) {
      // The ticket is what makes the sentence true, so if it could not be
      // written the sentence must not be said.
      this.log.error(`handoff_ticket_failed org=${organizationId} error=${String((e as any)?.message ?? e)}`);
      return {
        ok: false,
        speak:
          'I am not able to put you through, and I could not log a callback either. Please call back and ask for a member of the team — I am sorry.',
        handoff: true,
        data: { transferred: false, ticketId: null },
      };
    }
  }

  // ── Service registration ───────────────────────────────────────────────────
  /**
   * Creates (or updates) a contact record with enrollment details collected
   * during the call, then fires the selfie-capture link to their WhatsApp.
   *
   * The agent calls this once it has collected: full name, LGA, phone (the
   * caller's number is injected by the platform, never supplied by the model),
   * NIN, and plan type. The record itself is written by `upsertEnrollee` in
   * `@ace/database` — the SAME function the WhatsApp flow calls — because a
   * citizen who registers by phone and one who registers by message must end up
   * as the same shape of record. This method keeps only what is specific to a
   * voice call: the guards that tell the agent which field to ask for next, the
   * selfie request, and what is said back.
   */
  async registerEnrollee(
    organizationId: string,
    input: {
      phoneNumber?: string;
      fullName: string;
      residentialAddress?: string;
      lga: string;
      ageOrDob?: string;
      nin?: string;
      planType: string;
      preferredHospital?: string;
      notes?: string;
    }
  ): Promise<ToolResult> {
    try {
      // Guard: fullName must be a non-empty string.
      if (!input.fullName?.trim()) {
        return {
          ok: false,
          speak: 'I still need your full name to complete your registration. Could you tell me your full name please?',
          data: { reason: 'missing_full_name' },
        };
      }

      // Guard: ageOrDob must be provided
      if (!input.ageOrDob?.trim()) {
        return {
          ok: false,
          speak: 'Could you tell me your age or date of birth so we can include it on your registration?',
          data: { reason: 'missing_age_or_dob' },
        };
      }

      // Guard: residentialAddress must be provided
      if (!input.residentialAddress?.trim() || input.residentialAddress.trim().length < 3) {
        return {
          ok: false,
          speak: 'Could you tell me your residential street address or area where you live in Plateau State?',
          data: { reason: 'missing_residential_address' },
        };
      }

      // Guard: lga must be provided
      if (!input.lga?.trim()) {
        return {
          ok: false,
          speak: 'Which Local Government Area in Plateau State do you reside in?',
          data: { reason: 'missing_lga' },
        };
      }

      // The agency's own services and locations, read once. Everything below
      // checks against these rather than against a directory compiled into
      // the platform.
      const catalogue = await loadServiceCatalogue(prisma, organizationId);
      const lgaFacilities = locationsInLga(catalogue, input.lga);

      // Guard: planType must be provided.
      //
      // This read "Formal Sector, Informal Sector, BHCPF, or the free Equity
      // Programme" — one health scheme's four plans, spoken to the caller of
      // whichever agency the agent was answering for. The catalogue is loaded
      // above now so this names what the agency actually offers, the same way
      // the location guard below already did.
      if (!input.planType?.trim()) {
        const offered = catalogue.options.slice(0, 4).map((o) => o.name).join(', ');
        return {
          ok: false,
          speak: offered
            ? `Which of these would you like to register for? ${offered}.`
            : 'Which service would you like to register for?',
          data: { reason: 'missing_plan_type' },
        };
      }

      // Guard: a location must be provided, where the agency has any here.
      if (!input.preferredHospital?.trim() && lgaFacilities.length > 0) {
        const facs = lgaFacilities.slice(0, 3).map((f) => f.name).join(', ');
        return {
          ok: false,
          speak: `Which of our locations in ${input.lga} would you prefer? For example: ${facs}.`,
          data: { reason: 'missing_preferred_hospital' },
        };
      }

      // Guard: we must know who is calling.
      //
      // This used to invent one — `+23480${8 random digits}` — when the caller's
      // number was missing, which writes a fabricated phone number into a real
      // CRM: staff ring it and reach a stranger, and it can collide with an
      // actual enrollee's number, at which point one person's health record
      // hangs off another person's phone. The number is injected by the
      // platform from the call itself, so absent means something upstream broke
      // and the right move is to say so.
      if (!input.phoneNumber?.trim()) {
        return {
          ok: false,
          speak:
            'I could not read the number you are calling from. Could you tell me the phone number to register you with?',
          data: { reason: 'missing_phone_number' },
        };
      }

      // Guard: the LGA has to be a real one. Checked against the State's own
      // list, not against this agency's coverage — an LGA where the agency has
      // no office is still where somebody lives, and they can still register.
      if (!resolveLga(input.lga)) {
        return {
          ok: false,
          speak:
            `I could not match ${input.lga} to a Plateau State Local Government Area. ` +
            `Which LGA do you live in?`,
          data: { reason: 'unknown_lga' },
        };
      }

      // Guard: where the agency HAS locations in that LGA, the one named must
      // be among them. A record against a location that does not serve them is
      // a wasted journey, found out on arrival.
      //
      // Awaited, and that matters: this was `if (!resolveFacility(...))` after
      // the function became async, so the condition tested a Promise — always
      // truthy, so the guard never fired and any name at all was accepted.
      if (lgaFacilities.length > 0 && !resolveLocation(catalogue, input.lga, input.preferredHospital)) {
        const options = lgaFacilities.slice(0, 3).map((f) => f.name).join(', ');
        return {
          ok: false,
          speak:
            `That is not one of our locations in ${input.lga}. ` +
            `The options there include: ${options}. Which would you prefer?`,
          data: { reason: 'unaccredited_facility' },
        };
      }

      const enrolled = await upsertEnrollee(organizationId, {
        phoneNumber: input.phoneNumber,
        fullName: input.fullName,
        lga: input.lga,
        planType: input.planType,
        residentialAddress: input.residentialAddress,
        ageOrDob: input.ageOrDob,
        nin: input.nin,
        preferredHospital: input.preferredHospital,
        notes: input.notes,
      });
      const contact = { id: enrolled.contactId };
      const selectedFacility = enrolled.facility;
      const normalizedPlan = enrolled.planType;
      const isEquity = enrolled.isEquity;

      // 1. Payment collection (Paystack or configured PaymentProvider) for paid plans.
      // Falls back gracefully to paymentStatus=PENDING if unconfigured or unavailable.
      const paymentResult = !isEquity && this.payments
        ? await this.payments
            .initiateEnrolmentPayment(organizationId, contact.id, {
              planType: normalizedPlan,
              isEquity,
              notes: input.notes,
            })
            .catch(() => ({ ok: false as const, fallback: true as const, reason: 'payment_init_error' }))
        : { ok: false as const, fallback: true as const, reason: isEquity ? 'no_payment_required' : 'payments_service_absent' };

      const paymentLink = paymentResult.ok
        ? {
            url: paymentResult.paymentUrl,
            amountNaira: paymentResult.amountNaira,
            reference: paymentResult.reference,
          }
        : undefined;

      // 2. Live PLASCHEMA enrolment API creation (returns enrollee ID / cover status).
      // Gracefully falls back to the local enrollment-pending queue when unconfigured or unavailable.
      const liveEnrolment = this.enrolment
        ? await this.enrolment
            .createOrSyncEnrolment(organizationId, contact.id, {
              phoneNumber: input.phoneNumber,
              fullName: input.fullName,
              lga: input.lga,
              planType: normalizedPlan,
              residentialAddress: input.residentialAddress,
              ageOrDob: input.ageOrDob,
              nin: input.nin,
              preferredHospital: selectedFacility,
              notes: input.notes,
              isEquity,
              paymentReference: paymentLink?.reference,
              paymentStatus: isEquity ? 'WAIVED_SUBSIDIZED' : 'PENDING',
            })
            .catch(() => ({ live: false as const, fallback: true as const, reason: 'enrolment_sync_error' }))
        : { live: false as const, fallback: true as const, reason: 'enrolment_service_absent' };

      // 3. Signed, expiring web photo-upload link delivered via WhatsApp Cloud API
      // when configured, with automatic SMS fallback when no WhatsApp number is set.
      const selfieResult = await this.onboarding.requestSelfie(organizationId, {
        contactId: contact.id,
        channel: 'VOICE',
        purpose: isEquity ? 'Eligibility verification for a no-cost service' : 'PLASCHEMA enrolment',
        expiresInHours: 48,
        paymentLink,
      });

      const refId = liveEnrolment.live ? liveEnrolment.enrolleeId : enrolled.refId;
      const firstName = input.fullName.split(' ')[0];
      const delivery = selfieResult.delivery;

      // Channel-aware photo & payment link sentence — NEVER promises a link that was not sent.
      let linkSentence: string;
      if (delivery.delivered && delivery.via === 'WHATSAPP') {
        linkSentence = paymentLink
          ? `I have sent a secure WhatsApp link to your phone to upload your photograph and complete your ${paymentLink.amountNaira.toLocaleString()} naira payment.`
          : 'I have sent a secure WhatsApp link to your phone to upload your photograph.';
      } else if (delivery.delivered && delivery.via === 'SMS') {
        linkSentence = paymentLink
          ? `I have sent a secure SMS link to your phone to upload your photograph and complete your ${paymentLink.amountNaira.toLocaleString()} naira payment.`
          : 'I have sent a secure SMS link to your phone to upload your photograph.';
      } else {
        linkSentence =
          'Our automated photo link messaging is not available right now, so please keep your reference safe and visit any PLASCHEMA LGA office or wait for a desk officer to reach you on this number to finish your photo capture' +
          (paymentLink ? ' and payment.' : '.');
      }

      const idPhrase = liveEnrolment.live
        ? liveEnrolment.coverStatus === 'ACTIVE'
          ? `Your PLASCHEMA enrollee ID is ${liveEnrolment.enrolleeId} and your cover is now active.`
          : `Your PLASCHEMA enrollee ID is ${liveEnrolment.enrolleeId}, currently ${liveEnrolment.coverStatus.toLowerCase().replace(/_/g, ' ')}.`
        : `Your reference number is ${refId} — please keep it safe. Our enrolment team will complete your PLASCHEMA registration and confirm your cover.`;

      const facilityPart = selectedFacility ? ` with ${selectedFacility} as your chosen facility` : '';

      if (isEquity) {
        return {
          ok: true,
          speak: `You are registered, ${firstName}. I have recorded you in ${input.lga}${facilityPart}, and there is no payment required for this. ${idPhrase} ${linkSentence} Is there anything else I can help you with?`,
          data: {
            contactId: contact.id,
            refId: enrolled.refId,
            enrolleeId: liveEnrolment.live ? liveEnrolment.enrolleeId : null,
            coverStatus: liveEnrolment.live ? liveEnrolment.coverStatus : 'PENDING_EQUITY_REVIEW',
            liveEnrolment: liveEnrolment.live,
            selfieRequestId: selfieResult.id,
            uploadUrl: selfieResult.uploadUrl,
            delivery,
            postCallSmsScheduled: !delivery.delivered,
            isEquity: true,
          },
        };
      }

      return {
        ok: true,
        speak: `You are registered, ${firstName}. Your ${normalizedPlan} record has been created in ${input.lga}${facilityPart}. ${idPhrase} ${linkSentence} Is there anything else I can help you with today?`,
        data: {
          contactId: contact.id,
          refId: enrolled.refId,
          enrolleeId: liveEnrolment.live ? liveEnrolment.enrolleeId : null,
          coverStatus: liveEnrolment.live ? liveEnrolment.coverStatus : 'PENDING_VERIFICATION',
          liveEnrolment: liveEnrolment.live,
          paymentReference: paymentLink?.reference ?? null,
          paymentUrl: paymentLink?.url ?? null,
          paymentAmountNaira: paymentLink?.amountNaira ?? null,
          paymentStatus: 'PENDING',
          selfieRequestId: selfieResult.id,
          uploadUrl: selfieResult.uploadUrl,
          delivery,
          postCallSmsScheduled: !delivery.delivered,
        },
      };
    } catch (e) {
      return this.failed('register_enrollee', e);
    }
  }

  // ── Live PLASCHEMA Enrolment Status Check ──────────────────────────────────
  /**
   * Queries PLASCHEMA's live enrolment system when configured (`PLASCHEMA_ENROLMENT_API_URL`
   * + API key, or mock adapter). Gracefully falls back to the honest "cannot see
   * enrolment records + desk-officer callback" response when unconfigured or unreachable.
   */
  async checkEnrolmentStatus(
    organizationId: string,
    input: { phoneNumber?: string; enrolleeId?: string; nin?: string },
  ): Promise<ToolResult> {
    try {
      if (!this.enrolment) {
        return {
          ok: false,
          speak:
            'I cannot see enrolment records on this line right now. Would you like me to arrange a callback from a desk officer to check your enrolment status?',
          data: { fallback: true, unavailable: true, reason: 'enrolment_service_absent' },
        };
      }

      const outcome = await this.enrolment.checkEnrolmentStatus(
        {
          phoneNumber: input.phoneNumber,
          enrolleeId: input.enrolleeId,
          nin: input.nin,
        },
        organizationId,
      );

      if (!outcome.live) {
        return {
          ok: false,
          speak:
            'I cannot see enrolment records on this line right now. Would you like me to arrange a callback from a desk officer to check your enrolment status?',
          data: {
            fallback: true,
            unavailable: true,
            reason: outcome.reason,
            organizationId,
          },
        };
      }

      if (!outcome.found) {
        return {
          ok: true,
          speak:
            'I checked PLASCHEMA\'s enrolment records and could not find an enrolment under those details. Would you like me to register you now, or arrange a callback from a desk officer to check further?',
          data: { live: true, found: false },
        };
      }

      const r = outcome.record;
      const statusWords = r.coverStatus.toLowerCase().replace(/_/g, ' ');
      const facilityPart = r.facility ? ` at ${r.facility}` : '';
      const expiryPart = r.expiresAt ? `, valid until ${r.expiresAt}` : '';

      return {
        ok: true,
        speak: `Your PLASCHEMA enrolment ${r.enrolleeId} on the ${r.planType} is ${statusWords}${facilityPart}${expiryPart}.`,
        data: {
          live: true,
          found: true,
          enrolleeId: r.enrolleeId,
          coverStatus: r.coverStatus,
          planType: r.planType,
          facility: r.facility,
          lga: r.lga,
          effectiveFrom: r.effectiveFrom ?? null,
          expiresAt: r.expiresAt ?? null,
          paymentStatus: r.paymentStatus ?? null,
        },
      };
    } catch (e) {
      return this.failed('check_enrolment_status', e);
    }
  }

  /**
   * A lost or damaged ID card, settled on the call (owner, 12 Dec 2026): the
   * caller's name and date of birth are checked against the register PLASCHEMA
   * lodged, found by their enrolment ID, NIN or calling number, and a matching
   * caller's replacement request is registered with a reference. Two
   * mismatches on one number stop further tries for 30 minutes, so the line
   * cannot be used to guess another person's details; the caller is offered a
   * desk-officer callback instead. Nothing the caller said is logged, and the
   * request text holds no NIN or date of birth.
   */
  async requestCardReplacement(
    organizationId: string,
    input: { phoneNumber: string; fullName?: string; dateOfBirth?: string; enrolleeId?: string; nin?: string; conversationId?: string },
  ): Promise<ToolResult> {
    const CALLBACK = 'Would you like a PLASCHEMA desk officer to call you back to arrange your replacement card?';
    try {
      if (!input.fullName?.trim() || !input.dateOfBirth?.trim()) {
        return {
          ok: false,
          speak: '',
          data: {
            verified: false,
            instruction: 'Nothing was checked. Ask the caller, one question at a time, for what is missing: their full name and their date of birth. Then call this again.',
          },
        };
      }
      if (!this.enrolment) {
        return { ok: false, speak: `I cannot check enrolment records on this line right now. ${CALLBACK}`, data: { verified: false, unavailable: true } };
      }
      const key = `${organizationId}:${String(input.phoneNumber ?? '').replace(/\D/g, '')}`;
      const tries = cardReplacementTries.get(key);
      if (tries && tries.until > Date.now() && tries.fails >= 2) {
        return { ok: false, speak: `I'm sorry, I could not confirm those details on this call. ${CALLBACK}`, data: { verified: false, locked: true } };
      }
      const outcome = await this.enrolment.verifyEnrolleeIdentity(organizationId, input);
      if (!outcome.registry) {
        return { ok: false, speak: `I cannot check enrolment records on this line right now. ${CALLBACK}`, data: { verified: false, unavailable: true } };
      }
      if (!outcome.verified) {
        const fails = (tries && tries.until > Date.now() ? tries.fails : 0) + 1;
        cardReplacementTries.set(key, { fails, until: Date.now() + 30 * 60_000 });
        return fails >= 2
          ? { ok: false, speak: `I'm sorry, I could not confirm those details on this call. ${CALLBACK}`, data: { verified: false, locked: true } }
          : {
              ok: false,
              speak: "I'm sorry, those details do not match our records. Could you tell me your date of birth again, and your PLASCHEMA enrolment number or your NIN?",
              data: {
                verified: false,
                instruction: 'Never tell the caller which detail did not match, and never read any record detail to them. Ask again as said, then call this again with what they tell you.',
              },
            };
      }
      cardReplacementTries.delete(key);
      const contact = await this.contactFor(organizationId, input.phoneNumber, input.fullName);
      if (!contact) {
        return { ok: false, speak: `I'm sorry, I could not register the request just now. ${CALLBACK}`, data: { verified: true } };
      }
      const ticket = await this.crm.createTicket(organizationId, {
        contactId: contact.id,
        subject: 'Replacement ID card',
        description:
          'Replacement PLASCHEMA ID card requested on a phone call. The caller confirmed their name and date of birth against ' +
          `the enrollee register (record ${outcome.recordId}${outcome.enrolleeId ? `, enrolment ${outcome.enrolleeId}` : ''}).`,
        priority: TicketPriority.MEDIUM,
        caseFields: {
          caseStage: 'CLASSIFIED',
          category: 'id_card_replacement',
          isSensitive: false,
          isAnonymous: false,
          lga: null,
          ward: null,
          community: null,
          summary: null,
          dueAt: new Date(Date.now() + 7 * 86_400_000),
          channel: 'VOICE',
          openedBy: 'system:voice-agent',
          eventBody:
            'Opened from a phone call after the caller was matched to the enrollee register.' +
            (input.conversationId?.trim() ? callReferenceText(input.conversationId.trim()) : ''),
        },
      });
      const ref = spokenReference(ticket.ticketNumber);
      return {
        ok: true,
        speak:
          `Thank you. I have confirmed your details and registered your request for a replacement PLASCHEMA ID card. ` +
          `Your reference number is ${ref}. I repeat, ${ref}. A PLASCHEMA officer will contact you about your new card. Is there anything else I can help you with?`,
        data: {
          verified: true,
          ticketNumber: ticket.ticketNumber,
          instruction: 'Say this exactly, reading the reference slowly, and wait for their answer. Do not name a fee, a date or a place to collect the card: PLASCHEMA will tell them.',
        },
      };
    } catch (e) {
      return this.failed('request_card_replacement', e);
    }
  }
}
