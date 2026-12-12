import { Injectable } from '@nestjs/common';
import { prisma } from '@ace/database';
import { AceLogger } from '../config/logger';
import type {
  EnrolmentAdapterMode,
  EnrolmentCoverStatus,
  EnrolmentCreateRequest,
  EnrolmentStatusQuery,
  LiveEnrolmentRecord,
  PlaschemaEnrolmentAdapter,
} from './enrolment-adapter.interface';
import {
  HttpPlaschemaEnrolmentAdapter,
  UnconfiguredPlaschemaEnrolmentAdapter,
} from './http-enrolment.adapter';
import { MockPlaschemaEnrolmentAdapter } from './mock-enrolment.adapter';
import { enrolmentIdForms, localPhone, sameDate, sameName } from './identity-match';

const log = new AceLogger('PlaschemaEnrolmentService');

export type CreateOrSyncOutcome =
  | {
      live: true;
      fallback: false;
      enrolleeId: string;
      coverStatus: EnrolmentCoverStatus;
      facility: string | null;
      planType: string;
      cardStatus?: string;
      effectiveFrom?: string;
      expiresAt?: string;
    }
  | {
      live: false;
      fallback: true;
      reason: string;
    };

export type StatusCheckOutcome =
  | {
      live: true;
      fallback: false;
      found: true;
      record: LiveEnrolmentRecord;
    }
  | {
      live: true;
      fallback: false;
      found: false;
    }
  | {
      live: false;
      fallback: true;
      reason: string;
    };

export type FinalizeOutcome = {
  contactId: string;
  paymentStatus: 'PAID';
  liveSynced: boolean;
  enrolleeId?: string;
  coverStatus?: EnrolmentCoverStatus;
  enrollmentStatus: string;
  fallbackReason?: string;
};

/**
 * Coordinates live PLASCHEMA enrolment system calls with the local CRM record.
 *
 * - Reads env config dynamically unless an adapter is explicitly injected (so
 *   tests and runtime env changes behave predictably).
 * - When the external API is configured and reachable, updates the local
 *   Contact with the authoritative enrollee ID and cover status.
 * - When unconfigured or unavailable, leaves the Contact safely in the
 *   `enrollment-pending` queue so staff can enrol manually and callers are
 *   offered a desk-officer callback.
 */
@Injectable()
export class PlaschemaEnrolmentService {
  private overrideAdapter: PlaschemaEnrolmentAdapter | null = null;
  private sharedMockAdapter: MockPlaschemaEnrolmentAdapter | null = null;

  /** Override the adapter (used in tests or custom wiring). Pass null to restore env resolution. */
  setAdapter(adapter: PlaschemaEnrolmentAdapter | null): void {
    this.overrideAdapter = adapter;
  }

  getAdapter(): PlaschemaEnrolmentAdapter {
    if (this.overrideAdapter) return this.overrideAdapter;

    const mode = (process.env.PLASCHEMA_ENROLMENT_ADAPTER ?? '').trim().toLowerCase();
    if (mode === 'mock') {
      if (!this.sharedMockAdapter) {
        this.sharedMockAdapter = new MockPlaschemaEnrolmentAdapter();
      }
      return this.sharedMockAdapter;
    }

    const url = process.env.PLASCHEMA_ENROLMENT_API_URL?.trim();
    const key = process.env.PLASCHEMA_ENROLMENT_API_KEY?.trim();
    if (url && key) {
      const timeoutMs = Number(process.env.PLASCHEMA_ENROLMENT_TIMEOUT_MS) || undefined;
      return new HttpPlaschemaEnrolmentAdapter({
        baseUrl: url,
        apiKey: key,
        timeoutMs,
        createPath: process.env.PLASCHEMA_ENROLMENT_CREATE_PATH,
        statusPath: process.env.PLASCHEMA_ENROLMENT_STATUS_PATH,
        activatePath: process.env.PLASCHEMA_ENROLMENT_ACTIVATE_PATH,
      });
    }

    return new UnconfiguredPlaschemaEnrolmentAdapter();
  }

  mode(): EnrolmentAdapterMode {
    return this.getAdapter().mode;
  }

  isLiveEnabled(): boolean {
    return this.getAdapter().isConfigured();
  }

  /**
   * Attempts live enrolment creation in PLASCHEMA's external system.
   * On success, mirrors the official enrollee ID and cover status onto the
   * Contact record; on unavailability, keeps the local `enrollment-pending` queue.
   */
  async createOrSyncEnrolment(
    organizationId: string,
    contactId: string,
    input: Omit<EnrolmentCreateRequest, 'organizationId' | 'contactId'>,
  ): Promise<CreateOrSyncOutcome> {
    const adapter = this.getAdapter();
    if (!adapter.isConfigured()) {
      return {
        live: false,
        fallback: true,
        reason: 'enrolment_api_not_configured',
      };
    }

    const result = await adapter.createEnrolment({
      ...input,
      organizationId,
      contactId,
    });

    if (!result.ok) {
      log.warn('enrolment_live_create_fallback', {
        organizationId,
        contactId,
        unavailable: result.unavailable,
        error: result.error,
      });
      return {
        live: false,
        fallback: true,
        reason: result.unavailable ? 'enrolment_api_unavailable' : result.error,
      };
    }

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
      select: { id: true, metadata: true, tags: true },
    });

    if (contact) {
      const prevMeta = (contact.metadata as Record<string, any>) || {};
      const isActive = result.coverStatus === 'ACTIVE';
      const nextTags = isActive
        ? [...contact.tags.filter((t) => t !== 'enrollment-pending'), ...(contact.tags.includes('enrolled-active') ? [] : ['enrolled-active'])]
        : contact.tags;

      await prisma.contact.update({
        where: { id: contact.id },
        data: {
          metadata: {
            ...prevMeta,
            policyId: result.enrolleeId,
            externalEnrolmentId: result.externalRef ?? result.enrolleeId,
            coverStatus: result.coverStatus,
            cardStatus: result.cardStatus ?? prevMeta.cardStatus ?? null,
            effectiveFrom: result.effectiveFrom ?? prevMeta.effectiveFrom ?? null,
            expiresAt: result.expiresAt ?? prevMeta.expiresAt ?? null,
            enrollmentStatus: isActive ? 'ENROLLED_ACTIVE' : prevMeta.enrollmentStatus ?? result.coverStatus,
            ...(isActive ? { approvedAt: new Date().toISOString() } : {}),
            enrolmentSyncedAt: new Date().toISOString(),
          },
          tags: nextTags,
        },
      });

      await prisma.note
        .create({
          data: {
            contactId: contact.id,
            content:
              `Synced with PLASCHEMA enrolment system (${adapter.mode}). ` +
              `Enrollee ID: ${result.enrolleeId} | Cover: ${result.coverStatus}` +
              (result.facility ? ` | Facility: ${result.facility}` : ''),
          },
        })
        .catch(() => {});
    }

    return {
      live: true,
      fallback: false,
      enrolleeId: result.enrolleeId,
      coverStatus: result.coverStatus,
      facility: result.facility,
      planType: result.planType,
      cardStatus: result.cardStatus,
      effectiveFrom: result.effectiveFrom,
      expiresAt: result.expiresAt,
    };
  }

  /**
   * Checks live enrolment status from PLASCHEMA's external system when configured,
   * or from the local indexed `enrollee_records` registry (330k+ imported enrollees).
   * Falls back cleanly (`fallback: true`) when neither source is populated so
   * Sarah never guesses or invents cover status.
   */
  /**
   * Whether the caller is the enrollee they say they are, against the register
   * PLASCHEMA lodged (enrollee_records): their name and date of birth must
   * match a record found by their enrolment ID, their NIN or the number they
   * are calling from. Returns no detail of any record that does not match.
   */
  async verifyEnrolleeIdentity(
    organizationId: string,
    q: { phoneNumber?: string; enrolleeId?: string; nin?: string; fullName?: string; dateOfBirth?: string },
  ): Promise<{ registry: false } | { registry: true; verified: false } | { registry: true; verified: true; recordId: string; enrolleeId: string | null }> {
    const hasRegistry = await prisma.enrolleeRecord.findFirst({ where: { organizationId }, select: { id: true } }).catch(() => null);
    if (!hasRegistry) return { registry: false };
    const or: any[] = [];
    const eid = q.enrolleeId?.trim();
    // Spoken, the number arrives as "PLASCHEMA 2026 00100421" or "... slash 2026 ..."; the register writes "PLASCHEMA/2026/00100421".
    if (eid) or.push({ enrollmentId: { in: enrolmentIdForms(eid), mode: 'insensitive' } });
    const nin = q.nin?.replace(/\D/g, '');
    if (nin && nin.length === 11) or.push({ nin });
    const phone = localPhone(q.phoneNumber);
    if (phone) or.push({ phoneNumber: phone });
    if (!or.length || !q.fullName?.trim() || !q.dateOfBirth?.trim()) return { registry: true, verified: false };
    const candidates = await prisma.enrolleeRecord
      .findMany({ where: { organizationId, OR: or }, select: { id: true, enrollmentId: true, fullName: true, dateOfBirth: true }, take: 25 })
      .catch(() => []);
    const match = candidates.find((r) => sameName(q.fullName, r.fullName) && sameDate(q.dateOfBirth, r.dateOfBirth));
    return match ? { registry: true, verified: true, recordId: match.id, enrolleeId: match.enrollmentId ?? null } : { registry: true, verified: false };
  }

  async checkEnrolmentStatus(
    query: EnrolmentStatusQuery,
    organizationId?: string,
  ): Promise<StatusCheckOutcome> {
    const adapter = this.getAdapter();
    if (adapter.isConfigured()) {
      const res = await adapter.checkStatus(query);
      if (res.ok && res.found) {
        return {
          live: true,
          fallback: false,
          found: true,
          record: res.record,
        };
      }
      if (!res.ok) {
        log.warn('enrolment_status_check_fallback', {
          unavailable: res.unavailable,
          error: res.error,
        });
      }
      if (res.ok && !res.found && !organizationId) {
        return { live: true, fallback: false, found: false };
      }
    }

    // Local indexed EnrolleeRecord registry lookup (< 10 ms across 330k+ rows).
    if (organizationId) {
      const orClauses: any[] = [];
      const eid = query.enrolleeId?.trim();
      if (eid) {
        orClauses.push({ enrollmentId: { equals: eid, mode: 'insensitive' } });
      }
      const rawPhone = query.phoneNumber?.trim();
      if (rawPhone) {
        const digits = rawPhone.replace(/\D/g, '');
        const local0 =
          digits.length === 13 && digits.startsWith('234')
            ? `0${digits.slice(3)}`
            : digits.length === 10 && /^[789]/.test(digits)
              ? `0${digits}`
              : digits;
        if (local0.length >= 10) orClauses.push({ phoneNumber: local0 });
      }
      const nin = query.nin?.trim().replace(/\D/g, '');
      if (nin && nin.length >= 10) {
        orClauses.push({ nin });
      }

      if (orClauses.length > 0) {
        const reg = await prisma.enrolleeRecord
          .findFirst({ where: { organizationId, OR: orClauses } })
          .catch(() => null);
        if (reg) {
          const schemeLabel =
            reg.scheme === 'BHCPF'
              ? 'BHCPF Plan'
              : reg.scheme === 'EQUITY'
                ? 'Equity Program'
                : reg.scheme === 'FORMAL'
                  ? 'Formal Sector Plan'
                  : 'Informal Sector Plan';
          return {
            live: true,
            fallback: false,
            found: true,
            record: {
              enrolleeId: reg.enrollmentId || `REG-${reg.id.slice(0, 8).toUpperCase()}`,
              fullName: reg.fullName,
              coverStatus: (reg.status || 'PENDING') as any,
              planType: schemeLabel,
              facility: reg.facilityName ?? null,
              lga: reg.lga ?? null,
              effectiveFrom: reg.enrolledAt ? reg.enrolledAt.slice(0, 10) : undefined,
              paymentStatus: reg.status === 'ACTIVE' ? 'PAID' : 'UNPAID',
            },
          };
        }
        // Only report "not found" from the local registry if the org has imported records.
        const hasRegistry = await prisma.enrolleeRecord
          .findFirst({ where: { organizationId }, select: { id: true } })
          .catch(() => null);
        if (hasRegistry) {
          return { live: true, fallback: false, found: false };
        }
      }
    }

    if (adapter.isConfigured()) {
      return { live: true, fallback: false, found: false };
    }

    return {
      live: false,
      fallback: true,
      reason: 'enrolment_api_not_configured',
    };
  }

  /**
   * Triggered automatically when a Paystack (or other provider) payment
   * transitions from pending → paid. Activates cover in PLASCHEMA's external
   * enrolment system when available, or marks the local record paid & ready for
   * desk sync when the external API is unavailable.
   */
  async finalizeAfterPayment(
    organizationId: string,
    contactId: string,
    payment: {
      reference: string;
      amountNaira: number;
      paidAt?: string;
      provider: string;
      channel?: string;
    },
  ): Promise<FinalizeOutcome> {
    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
    });
    if (!contact) {
      throw new Error(`Contact ${contactId} not found for enrolment finalization.`);
    }

    const meta = (contact.metadata as Record<string, any>) || {};
    const paidAt = payment.paidAt ?? new Date().toISOString();
    const adapter = this.getAdapter();

    if (adapter.isConfigured()) {
      const activated = await adapter.confirmPaymentAndActivate({
        organizationId,
        contactId: contact.id,
        enrolleeId: meta.policyId || meta.externalEnrolmentId || undefined,
        phoneNumber: contact.phoneNumber,
        fullName: contact.fullName,
        lga: meta.lga || contact.city || '',
        planType: meta.planType || 'Informal Sector Plan',
        residentialAddress: meta.residentialAddress || contact.address || undefined,
        ageOrDob: meta.ageOrDob || undefined,
        nin: meta.nin || undefined,
        preferredHospital: meta.preferredHospital || null,
        paymentReference: payment.reference,
        amountNaira: payment.amountNaira,
        paidAt,
      });

      if (activated.ok) {
        const isActive = activated.coverStatus === 'ACTIVE';
        const nextStatus = isActive ? 'ENROLLED_ACTIVE' : activated.coverStatus;
        const baseTags = contact.tags.filter((t) => t !== 'enrollment-pending');
        const nextTags = [...new Set([...baseTags, 'payment-verified', ...(isActive ? ['enrolled-active'] : ['enrollment-pending'])])];

        await prisma.contact.update({
          where: { id: contact.id },
          data: {
            metadata: {
              ...meta,
              paymentStatus: 'PAID',
              paymentReference: payment.reference,
              paymentProvider: payment.provider,
              paymentAmountNaira: payment.amountNaira,
              paymentChannel: payment.channel ?? meta.paymentChannel ?? null,
              paidAt,
              policyId: activated.enrolleeId,
              externalEnrolmentId: activated.externalRef ?? activated.enrolleeId,
              coverStatus: activated.coverStatus,
              cardStatus: activated.cardStatus ?? 'DIGITAL_ISSUED',
              effectiveFrom: activated.effectiveFrom ?? meta.effectiveFrom ?? null,
              expiresAt: activated.expiresAt ?? meta.expiresAt ?? null,
              enrollmentStatus: nextStatus,
              ...(isActive ? { approvedAt: paidAt } : {}),
              enrolmentSyncedAt: new Date().toISOString(),
            },
            tags: nextTags,
          },
        });

        await prisma.note
          .create({
            data: {
              contactId: contact.id,
              content:
                `Payment confirmed (${payment.provider}, ref ${payment.reference}, ₦${payment.amountNaira.toLocaleString()}). ` +
                `Enrolment finalized via PLASCHEMA API: Enrollee ID ${activated.enrolleeId}, Cover ${activated.coverStatus}.`,
            },
          })
          .catch(() => {});

        return {
          contactId: contact.id,
          paymentStatus: 'PAID',
          liveSynced: true,
          enrolleeId: activated.enrolleeId,
          coverStatus: activated.coverStatus,
          enrollmentStatus: nextStatus,
        };
      }

      log.warn('enrolment_finalize_api_unavailable', {
        organizationId,
        contactId: contact.id,
        reference: payment.reference,
        error: activated.error,
      });

      // Fallback: mark payment PAID locally, keep enrollment-pending + payment-verified for desk sync.
      return this.markPaidPendingDeskSync(contact, meta, payment, paidAt, activated.error);
    }

    return this.markPaidPendingDeskSync(
      contact,
      meta,
      payment,
      paidAt,
      'enrolment_api_not_configured',
    );
  }

  private async markPaidPendingDeskSync(
    contact: { id: string; tags: string[] },
    meta: Record<string, any>,
    payment: { reference: string; amountNaira: number; provider: string; channel?: string },
    paidAt: string,
    fallbackReason: string,
  ): Promise<FinalizeOutcome> {
    const nextTags = [...new Set([...contact.tags, 'enrollment-pending', 'payment-verified'])];
    const enrollmentStatus = 'PAID_PENDING_SYNC';

    await prisma.contact.update({
      where: { id: contact.id },
      data: {
        metadata: {
          ...meta,
          paymentStatus: 'PAID',
          paymentReference: payment.reference,
          paymentProvider: payment.provider,
          paymentAmountNaira: payment.amountNaira,
          paymentChannel: payment.channel ?? meta.paymentChannel ?? null,
          paidAt,
          enrollmentStatus,
          enrolmentSyncPendingReason: fallbackReason,
        },
        tags: nextTags,
      },
    });

    await prisma.note
      .create({
        data: {
          contactId: contact.id,
          content:
            `Payment confirmed (${payment.provider}, ref ${payment.reference}, ₦${payment.amountNaira.toLocaleString()}). ` +
            `Queued in Enrollees & Contacts for PLASCHEMA enrolment issuance (${fallbackReason}).`,
        },
      })
      .catch(() => {});

    return {
      contactId: contact.id,
      paymentStatus: 'PAID',
      liveSynced: false,
      enrolleeId: meta.policyId || undefined,
      enrollmentStatus,
      fallbackReason,
    };
  }
}
