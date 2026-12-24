import {
  callbackReference,
  mayContactNow,
  newReference,
  nextServiceTime,
  normalizePhoneNumber,
  outboundContactHoursFrom,
  phoneNumberVariants,
  prisma,
  withCitizenCallbackLock,
} from '@ace/database';
import { EMERGENCY_PREFIX } from './handoff-callback';
import { AceLogger } from '../config/logger';

const log = new AceLogger('CallbackScheduling');

const MAX_CALLBACK_MINUTES = 14 * 24 * 60;
const MIN_CALLBACK_MINUTES = 15;
const OPEN_CALLBACK_STATUSES = ['PENDING', 'DUE', 'IN_PROGRESS'] as const;

/** Nigeria / Plateau State operates on WAT (Africa/Lagos, fixed UTC+1, no DST). */
const LAGOS_OFFSET_MS = 60 * 60_000;

const DAY_NAMES: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

export interface ConvenientCallbackSchedule {
  targetTime: Date;
  preferredTime: string | null;
  promisedText: string;
}

function clampMinutes(raw: number | undefined): number {
  const n = Number(raw);
  if (raw === undefined || raw === null || !Number.isFinite(n) || n <= 0) return 60;
  return Math.max(1, Math.min(Math.round(n), MAX_CALLBACK_MINUTES));
}

export function defaultPromisedTextForMinutes(minutes: number): string {
  if (minutes <= 60) return 'Within the hour';
  if (minutes <= 240) return 'Later today';
  if (minutes <= 36 * 60) return 'Tomorrow';
  return `In ${Math.round(minutes / 1440)} days`;
}

/** Construct a UTC Date corresponding to a wall-clock time in Africa/Lagos (UTC+1). */
function lagosWallDate(year: number, monthIndex: number, day: number, hour: number, minute: number): Date {
  return new Date(Date.UTC(year, monthIndex, day, hour, minute, 0, 0) - LAGOS_OFFSET_MS);
}

/** Extract year/month/day/dow/hour/minute in Africa/Lagos (UTC+1). */
function lagosParts(d: Date) {
  const shifted = new Date(d.getTime() + LAGOS_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    dow: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
  };
}

/**
 * Best-effort parser for natural-language convenient callback times spoken by
 * callers in Nigeria (Africa/Lagos, UTC+1), e.g.:
 *   - "tomorrow at 10am", "tomorrow 2:30pm", "tomorrow morning"
 *   - "today at 4pm", "after 3pm", "at 11:30am"
 *   - "this afternoon", "this evening", "this morning"
 *   - "Friday at 10am", "Monday afternoon"
 *   - "in 2 hours", "in 45 minutes", "in 3 days"
 * Returns null if the phrase does not carry a recognisable time expression.
 */
export function parseNaturalPreferredTime(phrase: string, now: Date = new Date()): Date | null {
  const text = phrase.trim().toLowerCase();
  if (!text) return null;

  // 1. Relative durations: "in 2 hours", "in 30 minutes", "in 3 days"
  const rel = text.match(/\bin\s+(\d{1,3})\s*(min(?:ute)?s?|hr?s?|hours?|days?)\b/);
  if (rel) {
    const qty = Number(rel[1]);
    const unit = rel[2];
    if (Number.isFinite(qty) && qty > 0) {
      const mult = unit.startsWith('d') ? 24 * 60 : unit.startsWith('h') ? 60 : 1;
      const mins = Math.max(MIN_CALLBACK_MINUTES, Math.min(qty * mult, MAX_CALLBACK_MINUTES));
      return new Date(now.getTime() + mins * 60_000);
    }
  }

  // 2. Clock time extraction: "10am", "2:30 pm", "14:00", "at 4"
  let hour: number | null = null;
  let minute = 0;

  const ampm = text.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)\b/);
  if (ampm) {
    let h = Number(ampm[1]);
    minute = ampm[2] ? Number(ampm[2]) : 0;
    const mer = ampm[3].replace(/\./g, '');
    if (h >= 1 && h <= 12 && minute >= 0 && minute < 60) {
      if (mer === 'pm' && h < 12) h += 12;
      if (mer === 'am' && h === 12) h = 0;
      hour = h;
    }
  } else {
    const twentyFour = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
    if (twentyFour) {
      hour = Number(twentyFour[1]);
      minute = Number(twentyFour[2]);
    } else if (/\bmorning\b/.test(text)) {
      hour = 9;
    } else if (/\bnoon\b|\bmidday\b/.test(text)) {
      hour = 12;
    } else if (/\bafternoon\b/.test(text)) {
      hour = 14;
    } else if (/\bevening\b/.test(text)) {
      hour = 17;
    }
  }

  // 3. Day offset extraction: today / tomorrow / day of week
  const parts = lagosParts(now);
  let dayOffset: number | null = null;
  if (/\btomorrow\b/.test(text)) {
    dayOffset = 1;
  } else if (/\btoday\b|\bthis\s+(?:morning|afternoon|evening)\b/.test(text)) {
    dayOffset = 0;
  } else {
    for (const [name, targetDow] of Object.entries(DAY_NAMES)) {
      if (new RegExp(`\\b${name}\\b`).test(text)) {
        let diff = (targetDow - parts.dow + 7) % 7;
        if (diff === 0 && (hour === null || hour <= parts.hour)) diff = 7;
        dayOffset = diff;
        break;
      }
    }
  }

  if (hour === null && dayOffset === null) return null;

  const resolvedHour = hour ?? 10;
  let resolvedOffset = dayOffset ?? 0;
  let candidate = lagosWallDate(parts.year, parts.month, parts.day + resolvedOffset, resolvedHour, minute);

  // If the caller said "after 4pm" / "at 10am" without specifying a day and that
  // clock time has already passed today, schedule it for tomorrow at that time.
  if (dayOffset === null && candidate.getTime() <= now.getTime() + 5 * 60_000) {
    resolvedOffset = 1;
    candidate = lagosWallDate(parts.year, parts.month, parts.day + resolvedOffset, resolvedHour, minute);
  }

  const maxFuture = now.getTime() + MAX_CALLBACK_MINUTES * 60_000;
  if (candidate.getTime() <= now.getTime() + 5 * 60_000) {
    return new Date(now.getTime() + MIN_CALLBACK_MINUTES * 60_000);
  }
  if (candidate.getTime() > maxFuture) {
    return new Date(maxFuture);
  }
  return candidate;
}

/**
 * Resolves the target callback Date, human-readable preferredTime, and promisedText
 * from any combination of ISO `scheduledFor`, natural-language `preferredTime`,
 * and relative `whenMinutes`.
 */
export function parseConvenientCallbackTime(opts: {
  whenMinutes?: number;
  preferredTime?: string | null;
  scheduledFor?: string | null;
  now?: Date;
}): ConvenientCallbackSchedule {
  const now = opts.now ?? new Date();
  const cleanPref = opts.preferredTime?.trim().slice(0, 200) || null;
  const maxFutureMs = now.getTime() + MAX_CALLBACK_MINUTES * 60_000;

  // 1. Explicit ISO timestamp (`scheduledFor`) takes precedence when valid & future.
  if (opts.scheduledFor?.trim()) {
    const ms = Date.parse(opts.scheduledFor.trim());
    if (Number.isFinite(ms) && ms >= now.getTime() + 5 * 60_000 && ms <= maxFutureMs) {
      const targetTime = new Date(ms);
      const promisedText = cleanPref || defaultPromisedTextForMinutes(Math.round((ms - now.getTime()) / 60_000));
      return { targetTime, preferredTime: cleanPref, promisedText };
    }
  }

  // 2. Natural-language convenient time (`preferredTime`), e.g. "tomorrow at 10am".
  if (cleanPref) {
    const parsed = parseNaturalPreferredTime(cleanPref, now);
    if (parsed) {
      return {
        targetTime: parsed,
        preferredTime: cleanPref,
        promisedText: cleanPref,
      };
    }
  }

  // 3. Relative minutes fallback (`whenMinutes`).
  const minutes = clampMinutes(opts.whenMinutes);
  return {
    targetTime: new Date(now.getTime() + minutes * 60_000),
    preferredTime: cleanPref,
    promisedText: cleanPref || defaultPromisedTextForMinutes(minutes),
  };
}

export interface ResolutionCallbackSummary {
  id: string;
  reference: string;
  status: string;
  dueAt: string;
  preferredTime: string | null;
}

/** What a resolved case was about, from the reason below, in words that can be said to the enrollee; null for any other callback. */
export function resolvedCaseSubject(reason: string): string | null {
  return /^Case \S+ resolved — (.+?)(?:: |\n|$)/.exec(reason)?.[1] ?? null;
}

/**
 * Schedules (or updates/promotes an existing open) callback to notify an enrollee
 * when their case/ticket is marked RESOLVED.
 *
 * - Never blocks ticket resolution: logs and returns null on unexpected errors.
 * - Skips anonymous reports or contacts without a dialable phone number.
 * - Honours any preferred convenient time supplied at resolution or previously
 *   saved on the enrollee's contact record (`metadata.preferredCallbackTime`).
 * - Uses `withCitizenCallbackLock` so two concurrent resolutions never duplicate
 *   an open callback for the same enrollee.
 */
export async function scheduleResolutionCallback(input: {
  organizationId: string;
  ticketId: string;
  ticketNumber: string;
  subject: string;
  contactId: string;
  isAnonymous?: boolean | null;
  resolutionOutcome?: string | null;
  note?: string | null;
  preferredTime?: string | null;
  now?: Date;
}): Promise<ResolutionCallbackSummary | null> {
  if (input.isAnonymous) return null;

  try {
    const contact = await prisma.contact.findFirst({
      where: { id: input.contactId, organizationId: input.organizationId },
      select: { id: true, phoneNumber: true, metadata: true },
    });
    if (!contact?.phoneNumber?.trim()) return null;

    const normalized = normalizePhoneNumber(contact.phoneNumber);
    const digits = normalized.replace(/\D/g, '');
    if (digits.length < 7) return null;

    const now = input.now ?? new Date();
    const meta = (contact.metadata as Record<string, any>) || {};
    const pref =
      input.preferredTime?.trim().slice(0, 200) ||
      (typeof meta.preferredCallbackTime === 'string' && meta.preferredCallbackTime.trim()
        ? meta.preferredCallbackTime.trim().slice(0, 200)
        : null);

    const hours = await outboundContactHoursFrom(prisma, input.organizationId);
    const parsedPref = pref ? parseNaturalPreferredTime(pref, now) : null;
    const baseDue = parsedPref ?? now;
    const dueAt = nextServiceTime(baseDue, hours);
    const dueNow = dueAt.getTime() <= now.getTime() + 60_000 && mayContactNow(hours, now);
    const status = dueNow ? 'DUE' : 'PENDING';

    const detail = [input.resolutionOutcome?.trim(), input.note?.trim()].filter(Boolean).join(' — ');
    const reason = `Case ${input.ticketNumber} resolved — ${input.subject}${detail ? `: ${detail}` : ''}`.slice(0, 1000);
    // What the call says first. The note is staff's own and is never said; without this they would be told that
    // the information is not available yet.
    const outcome = input.resolutionOutcome?.trim();
    const updateNote = `Your case has been resolved.${outcome ? ` ${/[.!?]$/.test(outcome) ? outcome : `${outcome}.`}` : ''}`.slice(0, 1000);
    const promisedText = pref
      ? `case ${input.ticketNumber} resolved (${pref})`
      : `case ${input.ticketNumber} resolved`;

    const saved = await withCitizenCallbackLock(prisma, input.organizationId, contact.id, async (tx) => {
      const existing = await tx.callbackRequest.findFirst({
        where: {
          organizationId: input.organizationId,
          phoneNumber: { in: phoneNumberVariants(normalized) },
          status: { in: [...OPEN_CALLBACK_STATUSES] },
          // An emergency stays a person's to ring.
          NOT: { reason: { startsWith: EMERGENCY_PREFIX } },
        },
        orderBy: { dueAt: 'asc' },
      });

      if (existing) {
        return tx.callbackRequest.update({
          where: { id: existing.id },
          data: {
            // What they were already waiting to hear about stays on it, for staff.
            reason: (existing.reason && !resolvedCaseSubject(existing.reason) ? `${reason}\nAlso asked: ${existing.reason}` : reason).slice(0, 1000),
            promisedText,
            updateNote,
            attempts: 0,
            networkFailures: 0,
            dueAt,
            status: existing.status === 'IN_PROGRESS' ? 'IN_PROGRESS' : status,
            ...(pref ? { preferredTime: pref } : {}),
          },
        });
      }

      return tx.callbackRequest.create({
        data: {
          organizationId: input.organizationId,
          reference: await newReference(tx.callbackRequest, input.organizationId),
          contactId: contact.id,
          phoneNumber: normalized,
          reason,
          promisedText,
          updateNote,
          preferredTime: pref,
          dueAt,
          status,
        },
      });
    });

    const reference = callbackReference(saved);
    log.info('resolution_callback_scheduled', {
      organizationId: input.organizationId,
      ticketId: input.ticketId,
      ticketNumber: input.ticketNumber,
      callbackId: saved.id,
      reference,
      status: saved.status,
      preferredTime: saved.preferredTime ?? null,
    });

    return {
      id: saved.id,
      reference,
      status: saved.status,
      dueAt: saved.dueAt.toISOString(),
      preferredTime: saved.preferredTime ?? null,
    };
  } catch (err: any) {
    log.warn('resolution_callback_failed', {
      organizationId: input.organizationId,
      ticketId: input.ticketId,
      error: err?.message ?? String(err),
    });
    return null;
  }
}
