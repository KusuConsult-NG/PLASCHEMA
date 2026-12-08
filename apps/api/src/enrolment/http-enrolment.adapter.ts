import { AceLogger } from '../config/logger';
import type {
  EnrolmentCardStatus,
  EnrolmentCoverStatus,
  EnrolmentCreateRequest,
  EnrolmentCreateResult,
  EnrolmentFinalizeRequest,
  EnrolmentStatusQuery,
  EnrolmentStatusResult,
  PlaschemaEnrolmentAdapter,
} from './enrolment-adapter.interface';

const log = new AceLogger('HttpPlaschemaEnrolmentAdapter');

const DEFAULT_TIMEOUT_MS = 10_000;

export interface HttpEnrolmentConfig {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  createPath?: string;
  statusPath?: string;
  activatePath?: string;
  fetchImpl?: typeof fetch;
}

function normalizePath(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? '').trim() || fallback;
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`;
}

function normalizeCoverStatus(raw: unknown): EnrolmentCoverStatus {
  const upper = String(raw ?? '').trim().toUpperCase();
  const allowed: EnrolmentCoverStatus[] = [
    'ACTIVE',
    'INACTIVE',
    'EXPIRED',
    'PENDING_PAYMENT',
    'PENDING_VERIFICATION',
    'PENDING_EQUITY_REVIEW',
    'SUSPENDED',
  ];
  return allowed.includes(upper as EnrolmentCoverStatus)
    ? (upper as EnrolmentCoverStatus)
    : 'PENDING_VERIFICATION';
}

function normalizeCardStatus(raw: unknown): EnrolmentCardStatus | undefined {
  const upper = String(raw ?? '').trim().toUpperCase();
  if (upper === 'DIGITAL_ISSUED' || upper === 'PENDING_PHOTO' || upper === 'PENDING_COLLECTION') {
    return upper;
  }
  return undefined;
}

/**
 * Live HTTP adapter for PLASCHEMA's external enrolment system.
 *
 * Driven by `PLASCHEMA_ENROLMENT_API_URL` and `PLASCHEMA_ENROLMENT_API_KEY`
 * (with optional path overrides `PLASCHEMA_ENROLMENT_CREATE_PATH`,
 * `PLASCHEMA_ENROLMENT_STATUS_PATH`, and `PLASCHEMA_ENROLMENT_ACTIVATE_PATH`).
 * Every network/timeout/5xx failure returns `{ ok: false, unavailable: true }`
 * so the helpline degrades cleanly to the local `enrollment-pending` queue and
 * desk-officer callback flow without dropping a call.
 */
export class HttpPlaschemaEnrolmentAdapter implements PlaschemaEnrolmentAdapter {
  readonly mode = 'http' as const;
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly createPath: string;
  private readonly statusPath: string;
  private readonly activatePath: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: HttpEnrolmentConfig) {
    this.baseUrl = config.baseUrl.replace(/\/+$/, '');
    this.apiKey = config.apiKey.trim();
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.createPath = normalizePath(config.createPath, '/enrolments');
    this.statusPath = normalizePath(config.statusPath, '/enrolments/status');
    this.activatePath = normalizePath(config.activatePath, '/enrolments/activate');
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.baseUrl && this.apiKey);
  }

  private headers(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      'X-API-Key': this.apiKey,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  async createEnrolment(req: EnrolmentCreateRequest): Promise<EnrolmentCreateResult> {
    if (!this.isConfigured()) {
      return { ok: false, unavailable: true, error: 'PLASCHEMA enrolment API is not configured.' };
    }
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${this.createPath}`, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          phoneNumber: req.phoneNumber,
          fullName: req.fullName,
          lga: req.lga,
          planType: req.planType,
          residentialAddress: req.residentialAddress,
          ageOrDob: req.ageOrDob,
          nin: req.nin,
          preferredHospital: req.preferredHospital,
          notes: req.notes,
          isEquity: Boolean(req.isEquity),
          paymentReference: req.paymentReference,
          paymentStatus: req.paymentStatus ?? (req.isEquity ? 'WAIVED_SUBSIDIZED' : 'PENDING'),
          externalContactId: req.contactId,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body) {
        const unavailable = res.status >= 500 || res.status === 429 || res.status === 408 || !body;
        const msg = body?.message || body?.error || `HTTP ${res.status}`;
        log.warn('plaschema_enrolment_create_failed', { status: res.status, unavailable, error: msg });
        return { ok: false, unavailable, error: String(msg) };
      }

      const data = body.data ?? body;
      const enrolleeId = String(data.enrolleeId ?? data.policyId ?? data.id ?? '').trim();
      if (!enrolleeId) {
        log.warn('plaschema_enrolment_create_missing_id', { status: res.status });
        return { ok: false, unavailable: true, error: 'Enrolment API did not return an enrollee ID.' };
      }

      return {
        ok: true,
        enrolleeId,
        coverStatus: normalizeCoverStatus(data.coverStatus ?? data.status),
        facility: data.facility ?? data.preferredHospital ?? req.preferredHospital ?? null,
        planType: String(data.planType ?? req.planType),
        cardStatus: normalizeCardStatus(data.cardStatus),
        effectiveFrom: data.effectiveFrom ? String(data.effectiveFrom) : undefined,
        expiresAt: data.expiresAt ? String(data.expiresAt) : undefined,
        externalRef: data.externalRef ? String(data.externalRef) : enrolleeId,
      };
    } catch (err: any) {
      log.warn('plaschema_enrolment_create_unavailable', { error: err?.message ?? String(err) });
      return {
        ok: false,
        unavailable: true,
        error: err?.message ?? 'Failed to reach PLASCHEMA enrolment API.',
      };
    }
  }

  async checkStatus(query: EnrolmentStatusQuery): Promise<EnrolmentStatusResult> {
    if (!this.isConfigured()) {
      return { ok: false, unavailable: true, error: 'PLASCHEMA enrolment API is not configured.' };
    }
    const qs = new URLSearchParams();
    if (query.enrolleeId?.trim()) qs.set('enrolleeId', query.enrolleeId.trim());
    if (query.phoneNumber?.trim()) qs.set('phoneNumber', query.phoneNumber.trim());
    if (query.nin?.trim()) qs.set('nin', query.nin.trim());
    if (![...qs.keys()].length) {
      return { ok: true, found: false };
    }

    try {
      const res = await this.fetchImpl(`${this.baseUrl}${this.statusPath}?${qs.toString()}`, {
        method: 'GET',
        headers: this.headers(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      if (res.status === 404) {
        return { ok: true, found: false };
      }

      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body) {
        const unavailable = res.status >= 500 || res.status === 429 || res.status === 408 || !body;
        const msg = body?.message || body?.error || `HTTP ${res.status}`;
        log.warn('plaschema_enrolment_status_failed', { status: res.status, unavailable, error: msg });
        return { ok: false, unavailable, error: String(msg) };
      }

      if (body.found === false || body.data === null) {
        return { ok: true, found: false };
      }

      const data = body.data ?? body.record ?? body;
      const enrolleeId = String(data.enrolleeId ?? data.policyId ?? '').trim();
      if (!enrolleeId) {
        return { ok: true, found: false };
      }

      return {
        ok: true,
        found: true,
        record: {
          enrolleeId,
          fullName: String(data.fullName ?? ''),
          phoneNumber: data.phoneNumber ? String(data.phoneNumber) : undefined,
          coverStatus: normalizeCoverStatus(data.coverStatus ?? data.status),
          planType: String(data.planType ?? 'PLASCHEMA Plan'),
          facility: data.facility ?? data.preferredHospital ?? null,
          lga: data.lga ?? null,
          effectiveFrom: data.effectiveFrom ? String(data.effectiveFrom) : undefined,
          expiresAt: data.expiresAt ? String(data.expiresAt) : undefined,
          cardNumber: data.cardNumber ? String(data.cardNumber) : undefined,
          paymentStatus: data.paymentStatus ? String(data.paymentStatus) : undefined,
        },
      };
    } catch (err: any) {
      log.warn('plaschema_enrolment_status_unavailable', { error: err?.message ?? String(err) });
      return {
        ok: false,
        unavailable: true,
        error: err?.message ?? 'Failed to reach PLASCHEMA enrolment API.',
      };
    }
  }

  async confirmPaymentAndActivate(req: EnrolmentFinalizeRequest): Promise<EnrolmentCreateResult> {
    if (!this.isConfigured()) {
      return { ok: false, unavailable: true, error: 'PLASCHEMA enrolment API is not configured.' };
    }
    try {
      const endpoint =
        req.enrolleeId && this.activatePath === '/enrolments/activate'
          ? `${this.baseUrl}${this.createPath}/${encodeURIComponent(req.enrolleeId)}/confirm-payment`
          : `${this.baseUrl}${this.activatePath}`;

      const res = await this.fetchImpl(endpoint, {
        method: 'POST',
        headers: this.headers(),
        body: JSON.stringify({
          enrolleeId: req.enrolleeId,
          phoneNumber: req.phoneNumber,
          fullName: req.fullName,
          lga: req.lga,
          planType: req.planType,
          residentialAddress: req.residentialAddress,
          ageOrDob: req.ageOrDob,
          nin: req.nin,
          preferredHospital: req.preferredHospital,
          paymentReference: req.paymentReference,
          amountNaira: req.amountNaira,
          paidAt: req.paidAt ?? new Date().toISOString(),
          externalContactId: req.contactId,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body) {
        const unavailable = res.status >= 500 || res.status === 429 || res.status === 408 || !body;
        const msg = body?.message || body?.error || `HTTP ${res.status}`;
        log.warn('plaschema_enrolment_activate_failed', { status: res.status, unavailable, error: msg });
        return { ok: false, unavailable, error: String(msg) };
      }

      const data = body.data ?? body;
      const enrolleeId = String(data.enrolleeId ?? data.policyId ?? req.enrolleeId ?? '').trim();
      if (!enrolleeId) {
        return { ok: false, unavailable: true, error: 'Activation response missing enrollee ID.' };
      }

      return {
        ok: true,
        enrolleeId,
        coverStatus: normalizeCoverStatus(data.coverStatus ?? data.status ?? 'ACTIVE'),
        facility: data.facility ?? data.preferredHospital ?? req.preferredHospital ?? null,
        planType: String(data.planType ?? req.planType),
        cardStatus: normalizeCardStatus(data.cardStatus) ?? 'DIGITAL_ISSUED',
        effectiveFrom: data.effectiveFrom ? String(data.effectiveFrom) : undefined,
        expiresAt: data.expiresAt ? String(data.expiresAt) : undefined,
        externalRef: data.externalRef ? String(data.externalRef) : enrolleeId,
      };
    } catch (err: any) {
      log.warn('plaschema_enrolment_activate_unavailable', { error: err?.message ?? String(err) });
      return {
        ok: false,
        unavailable: true,
        error: err?.message ?? 'Failed to reach PLASCHEMA enrolment API.',
      };
    }
  }
}

/**
 * Returned when no external enrolment API URL/key (and no mock adapter) is configured.
 */
export class UnconfiguredPlaschemaEnrolmentAdapter implements PlaschemaEnrolmentAdapter {
  readonly mode = 'unconfigured' as const;

  isConfigured(): boolean {
    return false;
  }

  async createEnrolment(): Promise<EnrolmentCreateResult> {
    return {
      ok: false,
      unavailable: true,
      error: 'PLASCHEMA enrolment API is not configured (set PLASCHEMA_ENROLMENT_API_URL and PLASCHEMA_ENROLMENT_API_KEY).',
    };
  }

  async checkStatus(): Promise<EnrolmentStatusResult> {
    return {
      ok: false,
      unavailable: true,
      error: 'PLASCHEMA enrolment API is not configured.',
    };
  }

  async confirmPaymentAndActivate(): Promise<EnrolmentCreateResult> {
    return {
      ok: false,
      unavailable: true,
      error: 'PLASCHEMA enrolment API is not configured.',
    };
  }
}
