import { createHash } from 'crypto';
import { normalizePhoneNumber } from '@ace/database';
import type {
  EnrolmentCoverStatus,
  EnrolmentCreateRequest,
  EnrolmentCreateResult,
  EnrolmentFinalizeRequest,
  EnrolmentStatusQuery,
  EnrolmentStatusResult,
  LiveEnrolmentRecord,
  PlaschemaEnrolmentAdapter,
} from './enrolment-adapter.interface';

interface MockRecord extends LiveEnrolmentRecord {
  nin?: string;
  paymentReference?: string;
}

const DEFAULT_SEED_RECORDS: MockRecord[] = [
  {
    enrolleeId: 'PLASCHEMA/2026/00100421',
    fullName: 'Steven Gyang',
    phoneNumber: '+2348031234500',
    coverStatus: 'ACTIVE',
    planType: 'Informal Sector Plan',
    facility: 'General Hospital Bukuru',
    lga: 'Jos South',
    effectiveFrom: '2026-01-15',
    expiresAt: '2027-01-14',
    cardNumber: 'PL-JS-00100421',
    paymentStatus: 'PAID',
  },
  {
    enrolleeId: 'PLASCHEMA/2026/00100892',
    fullName: 'Grace Pam',
    phoneNumber: '+2348095550199',
    coverStatus: 'EXPIRED',
    planType: 'Informal Sector Plan',
    facility: 'Plateau State Specialist Hospital',
    lga: 'Jos North',
    effectiveFrom: '2025-02-01',
    expiresAt: '2026-01-31',
    cardNumber: 'PL-JN-00100892',
    paymentStatus: 'EXPIRED',
  },
];

function canonicalPhone(raw?: string): string {
  if (!raw?.trim()) return '';
  try {
    return normalizePhoneNumber(raw);
  } catch {
    return raw.replace(/\s+/g, '');
  }
}

/**
 * Realistic local/mock PLASCHEMA enrolment adapter for development and testing.
 *
 * Activated when `PLASCHEMA_ENROLMENT_ADAPTER=mock` or instantiated directly in
 * tests. Simulates official `PLASCHEMA/YYYY/XXXXXXXX` enrollee IDs, live status
 * lookups by phone/enrolleeId/NIN, and payment-triggered cover activation.
 */
export class MockPlaschemaEnrolmentAdapter implements PlaschemaEnrolmentAdapter {
  readonly mode = 'mock' as const;
  private records = new Map<string, MockRecord>();
  private seq = 101000;

  constructor(seed: MockRecord[] = DEFAULT_SEED_RECORDS) {
    this.seed(seed);
  }

  isConfigured(): boolean {
    return true;
  }

  reset(seed: MockRecord[] = DEFAULT_SEED_RECORDS): void {
    this.records.clear();
    this.seq = 101000;
    this.seed(seed);
  }

  seed(rows: MockRecord[]): void {
    for (const r of rows) {
      this.records.set(r.enrolleeId.toUpperCase(), {
        ...r,
        phoneNumber: r.phoneNumber ? canonicalPhone(r.phoneNumber) : undefined,
      });
    }
  }

  private mintEnrolleeId(phone: string): string {
    const year = new Date().getFullYear();
    const hash = createHash('sha256')
      .update(`${phone}:${++this.seq}`)
      .digest('hex')
      .slice(0, 8)
      .toUpperCase();
    return `PLASCHEMA/${year}/${hash}`;
  }

  async createEnrolment(req: EnrolmentCreateRequest): Promise<EnrolmentCreateResult> {
    const phone = canonicalPhone(req.phoneNumber);
    const existing = [...this.records.values()].find((r) => r.phoneNumber && r.phoneNumber === phone);
    const enrolleeId = existing?.enrolleeId ?? this.mintEnrolleeId(phone);

    const isFormal = /formal/i.test(req.planType) && !/informal/i.test(req.planType);
    const isPaid = req.paymentStatus === 'PAID';
    const coverStatus: EnrolmentCoverStatus = req.isEquity
      ? 'PENDING_EQUITY_REVIEW'
      : isPaid || isFormal
        ? 'ACTIVE'
        : 'PENDING_PAYMENT';

    const now = new Date();
    const effectiveFrom = now.toISOString().slice(0, 10);
    const expiresAt = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const record: MockRecord = {
      enrolleeId,
      fullName: req.fullName.trim(),
      phoneNumber: phone,
      coverStatus,
      planType: req.planType,
      facility: req.preferredHospital ?? null,
      lga: req.lga,
      nin: req.nin?.trim() || undefined,
      effectiveFrom,
      expiresAt,
      cardNumber: `PL-${enrolleeId.slice(-8)}`,
      paymentReference: req.paymentReference,
      paymentStatus: req.paymentStatus ?? (req.isEquity ? 'WAIVED_SUBSIDIZED' : isFormal ? 'PAYROLL' : 'PENDING'),
    };
    this.records.set(enrolleeId.toUpperCase(), record);

    return {
      ok: true,
      enrolleeId,
      coverStatus,
      facility: record.facility,
      planType: record.planType,
      cardStatus: coverStatus === 'ACTIVE' ? 'DIGITAL_ISSUED' : 'PENDING_PHOTO',
      effectiveFrom,
      expiresAt,
      externalRef: enrolleeId,
    };
  }

  async checkStatus(query: EnrolmentStatusQuery): Promise<EnrolmentStatusResult> {
    const wantedId = query.enrolleeId?.trim().toUpperCase();
    const wantedPhone = canonicalPhone(query.phoneNumber);
    const wantedNin = query.nin?.trim();

    let match: MockRecord | undefined;
    if (wantedId) {
      match = this.records.get(wantedId);
    }
    if (!match && wantedPhone) {
      match = [...this.records.values()].find((r) => r.phoneNumber === wantedPhone);
    }
    if (!match && wantedNin) {
      match = [...this.records.values()].find((r) => r.nin && r.nin === wantedNin);
    }

    if (!match) {
      return { ok: true, found: false };
    }

    const { nin: _nin, paymentReference: _ref, ...publicRecord } = match;
    return { ok: true, found: true, record: { ...publicRecord } };
  }

  async confirmPaymentAndActivate(req: EnrolmentFinalizeRequest): Promise<EnrolmentCreateResult> {
    const phone = canonicalPhone(req.phoneNumber);
    const existing =
      (req.enrolleeId ? this.records.get(req.enrolleeId.toUpperCase()) : undefined) ??
      [...this.records.values()].find((r) => r.phoneNumber === phone);

    const enrolleeId = existing?.enrolleeId ?? req.enrolleeId ?? this.mintEnrolleeId(phone);
    const now = new Date();
    const effectiveFrom = now.toISOString().slice(0, 10);
    const expiresAt = new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const updated: MockRecord = {
      enrolleeId,
      fullName: existing?.fullName || req.fullName,
      phoneNumber: phone,
      coverStatus: 'ACTIVE',
      planType: existing?.planType || req.planType,
      facility: existing?.facility ?? req.preferredHospital ?? null,
      lga: existing?.lga ?? req.lga,
      nin: existing?.nin ?? req.nin,
      effectiveFrom,
      expiresAt,
      cardNumber: existing?.cardNumber ?? `PL-${enrolleeId.slice(-8)}`,
      paymentReference: req.paymentReference,
      paymentStatus: 'PAID',
    };
    this.records.set(enrolleeId.toUpperCase(), updated);

    return {
      ok: true,
      enrolleeId,
      coverStatus: 'ACTIVE',
      facility: updated.facility,
      planType: updated.planType,
      cardStatus: 'DIGITAL_ISSUED',
      effectiveFrom,
      expiresAt,
      externalRef: enrolleeId,
    };
  }
}
