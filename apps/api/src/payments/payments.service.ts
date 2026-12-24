import { HELPLINE_NUMBERS } from '../helpline';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'crypto';
import { prisma, withWhatsAppCredentials } from '@ace/database';
import { WhatsAppCloudClient } from '@ace/whatsapp-sdk';
import { AceLogger } from '../config/logger';
import { TermiiService } from '../messaging/termii.service';
import { PlaschemaEnrolmentService, type FinalizeOutcome } from '../enrolment/enrolment.service';
import type { PaymentProvider, PaymentTransactionStatus } from './payment-provider.interface';
import { PaystackPaymentProvider, UnconfiguredPaymentProvider } from './paystack.provider';
import { MockPaymentProvider } from './mock-payment.provider';

const log = new AceLogger('PaymentsService');

/** Default PLASCHEMA informal-sector premiums in kobo (overridable via env without a code change). */
export const INFORMAL_INDIVIDUAL_KOBO = 12_000 * 100;
export const INFORMAL_FAMILY_KOBO = 50_000 * 100;

function envNairaToKobo(key: string, fallbackKobo: number): number {
  const raw = Number(process.env[key]?.trim());
  return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 100) : fallbackKobo;
}

/**
 * Computes the expected premium in kobo for a plan.
 * Honours `PLASCHEMA_INFORMAL_INDIVIDUAL_NAIRA` and `PLASCHEMA_INFORMAL_FAMILY_NAIRA`
 * when set so fee updates never require a code deploy.
 * Returns 0 for no-cost schemes (Equity, BHCPF) and payroll-deducted Formal Sector.
 */
export function resolvePlanAmountKobo(
  planType: string,
  opts?: { isEquity?: boolean; notes?: string; amountNaira?: number },
): number {
  if (opts?.amountNaira !== undefined && Number.isFinite(opts.amountNaira) && opts.amountNaira >= 0) {
    return Math.round(opts.amountNaira * 100);
  }
  if (opts?.isEquity) return 0;

  const text = `${planType} ${opts?.notes ?? ''}`.toLowerCase();
  if (/equity|bhcpf|vulnerable|free/.test(text)) return 0;
  // Formal Sector is deducted via payroll (1.75% employee + 3.25% employer), not paid via checkout link.
  if (/\bformal\b/.test(text) && !/\binformal\b/.test(text)) return 0;
  if (/family|household|spouse|children|dependents?/.test(text)) {
    return envNairaToKobo('PLASCHEMA_INFORMAL_FAMILY_NAIRA', INFORMAL_FAMILY_KOBO);
  }
  return envNairaToKobo('PLASCHEMA_INFORMAL_INDIVIDUAL_NAIRA', INFORMAL_INDIVIDUAL_KOBO);
}

export type InitiatePaymentOutcome =
  | {
      ok: true;
      provider: string;
      reference: string;
      paymentUrl: string;
      amountNaira: number;
      amountKobo: number;
      currency: string;
    }
  | {
      ok: false;
      fallback: true;
      reason: string;
    };

export interface PaymentVerificationOutcome {
  ok: boolean;
  reference: string;
  status: PaymentTransactionStatus | 'UNKNOWN';
  amountNaira?: number;
  provider?: string;
  contactId?: string;
  alreadyPaid?: boolean;
  enrolment?: FinalizeOutcome;
  error?: string;
}

/**
 * Payment collection & reconciliation service for PLASCHEMA enrolments.
 *
 * Wraps a pluggable `PaymentProvider` (Paystack by default, mock for tests,
 * easy to swap for Remita or Flutterwave later). Generates payment links during
 * enrolment, verifies payments via webhook and status-check APIs, idempotently
 * transitions `Contact.metadata.paymentStatus` from `PENDING` → `PAID`, and
 * automatically invokes `PlaschemaEnrolmentService.finalizeAfterPayment()`.
 */
@Injectable()
export class PaymentsService {
  private overrideProvider: PaymentProvider | null = null;
  private sharedMockProvider: MockPaymentProvider | null = null;

  constructor(private readonly enrolment: PlaschemaEnrolmentService) {}

  /** Override the provider (used in tests or custom wiring). Pass null to restore env resolution. */
  setProvider(provider: PaymentProvider | null): void {
    this.overrideProvider = provider;
  }

  getProvider(): PaymentProvider {
    if (this.overrideProvider) return this.overrideProvider;

    const configured = (process.env.PAYMENT_PROVIDER ?? '').trim().toLowerCase();
    if (configured === 'mock') {
      if (!this.sharedMockProvider) {
        this.sharedMockProvider = new MockPaymentProvider(
          process.env.PAYSTACK_WEBHOOK_SECRET?.trim() || 'mock-paystack-webhook-secret',
        );
      }
      return this.sharedMockProvider;
    }

    const paystackKey = process.env.PAYSTACK_SECRET_KEY?.trim();
    if (paystackKey && (!configured || configured === 'paystack')) {
      return new PaystackPaymentProvider({
        secretKey: paystackKey,
        webhookSecret: process.env.PAYSTACK_WEBHOOK_SECRET?.trim() || undefined,
        baseUrl: process.env.PAYSTACK_BASE_URL?.trim() || undefined,
      });
    }

    return new UnconfiguredPaymentProvider();
  }

  isConfigured(): boolean {
    return this.getProvider().isConfigured();
  }

  /**
   * Generates a payment reference + checkout link for a pending enrolment and
   * persists it onto `Contact.metadata` while keeping `paymentStatus: 'PENDING'`.
   */
  async initiateEnrolmentPayment(
    organizationId: string,
    contactId: string,
    opts: {
      planType: string;
      isEquity?: boolean;
      notes?: string;
      amountNaira?: number;
      email?: string;
      callbackUrl?: string;
    },
  ): Promise<InitiatePaymentOutcome> {
    const amountKobo = resolvePlanAmountKobo(opts.planType, {
      isEquity: opts.isEquity,
      notes: opts.notes,
      amountNaira: opts.amountNaira,
    });
    if (amountKobo <= 0) {
      return { ok: false, fallback: true, reason: 'no_payment_required' };
    }

    const provider = this.getProvider();
    if (!provider.isConfigured()) {
      return { ok: false, fallback: true, reason: 'payment_provider_not_configured' };
    }

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, organizationId },
    });
    if (!contact) throw new NotFoundException('Contact not found');

    const reference = `PLAS-${contact.id.slice(0, 8).toUpperCase()}-${randomBytes(4).toString('hex').toUpperCase()}`;
    const emailDomain = (process.env.PAYSTACK_FALLBACK_EMAIL_DOMAIN?.trim() || 'payments.plaschema.pl.gov.ng').replace(/^@+/, '');
    const fallbackEmail = `enrollee-${contact.id.slice(0, 8).toLowerCase()}@${emailDomain}`;
    const email = opts.email?.trim() || contact.email?.trim() || fallbackEmail;
    const base = (process.env.API_BASE_URL || process.env.WEB_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
    const callbackUrl = opts.callbackUrl ?? `${base}/api/public/payments/verify/${encodeURIComponent(reference)}`;

    const init = await provider.initializePayment({
      reference,
      amountKobo,
      currency: 'NGN',
      email,
      phoneNumber: contact.phoneNumber,
      fullName: contact.fullName,
      callbackUrl,
      metadata: {
        organizationId,
        contactId: contact.id,
        planType: opts.planType,
      },
    });

    if (!init.ok) {
      log.warn('payment_initiate_fallback', {
        organizationId,
        contactId: contact.id,
        provider: provider.name,
        error: init.error,
      });
      return {
        ok: false,
        fallback: true,
        reason: init.unavailable ? 'payment_provider_unavailable' : init.error,
      };
    }

    const amountNaira = Math.round(init.amountKobo / 100);
    const prevMeta = (contact.metadata as Record<string, any>) || {};
    await prisma.contact.update({
      where: { id: contact.id },
      data: {
        metadata: {
          ...prevMeta,
          paymentStatus: 'PENDING',
          paymentReference: init.reference,
          paymentProvider: init.provider,
          paymentUrl: init.authorizationUrl,
          paymentAmountNaira: amountNaira,
          paymentAmountKobo: init.amountKobo,
          paymentCurrency: init.currency,
          paymentInitiatedAt: new Date().toISOString(),
        },
      },
    });

    await prisma.note
      .create({
        data: {
          contactId: contact.id,
          content: `Payment link generated (${init.provider}): ₦${amountNaira.toLocaleString()} | Ref: ${init.reference}`,
        },
      })
      .catch(() => {});

    return {
      ok: true,
      provider: init.provider,
      reference: init.reference,
      paymentUrl: init.authorizationUrl,
      amountNaira,
      amountKobo: init.amountKobo,
      currency: init.currency,
    };
  }

  /**
   * Verifies a payment reference with the active provider and, if paid,
   * idempotently transitions `PENDING` → `PAID` and finalizes enrolment.
   */
  async verifyAndProcessPayment(
    reference: string,
    opts?: { organizationId?: string },
  ): Promise<PaymentVerificationOutcome> {
    const cleanRef = reference?.trim();
    if (!cleanRef) throw new BadRequestException('Payment reference is required.');

    const contact = await this.findContactByReference(cleanRef, opts?.organizationId);
    if (!contact) {
      throw new NotFoundException(`No enrolment payment found for reference ${cleanRef}.`);
    }

    const meta = (contact.metadata as Record<string, any>) || {};
    if (meta.paymentStatus === 'PAID') {
      return {
        ok: true,
        reference: cleanRef,
        status: 'PAID',
        amountNaira: Number(meta.paymentAmountNaira ?? 0) || undefined,
        provider: meta.paymentProvider || undefined,
        contactId: contact.id,
        alreadyPaid: true,
        enrolment: {
          contactId: contact.id,
          paymentStatus: 'PAID',
          liveSynced: Boolean(meta.enrolmentSyncedAt),
          enrolleeId: meta.policyId || undefined,
          coverStatus: meta.coverStatus || undefined,
          enrollmentStatus: meta.enrollmentStatus || 'ENROLLED_ACTIVE',
        },
      };
    }

    const provider = this.getProvider();
    if (!provider.isConfigured()) {
      return {
        ok: false,
        reference: cleanRef,
        status: 'PENDING',
        contactId: contact.id,
        error: 'Payment provider is not configured.',
      };
    }

    const verified = await provider.verifyPayment(cleanRef);
    if (!verified.ok) {
      return {
        ok: false,
        reference: cleanRef,
        status: 'PENDING',
        provider: verified.provider,
        contactId: contact.id,
        error: verified.error,
      };
    }

    if (verified.status === 'PAID') {
      return this.transitionToPaid(contact, {
        reference: verified.reference,
        provider: verified.provider,
        amountKobo: verified.amountKobo,
        paidAt: verified.paidAt,
        channel: verified.channel,
      });
    }

    if (verified.status === 'FAILED' || verified.status === 'ABANDONED') {
      await prisma.contact.update({
        where: { id: contact.id },
        data: {
          metadata: {
            ...meta,
            paymentStatus: verified.status,
            paymentVerifiedAt: new Date().toISOString(),
          },
        },
      });
    }

    return {
      ok: true,
      reference: verified.reference,
      status: verified.status,
      amountNaira: Math.round(verified.amountKobo / 100),
      provider: verified.provider,
      contactId: contact.id,
    };
  }

  /**
   * Handles a signed provider webhook (e.g. Paystack `charge.success`).
   * Strictly verifies the HMAC signature before trusting any field.
   */
  async handleWebhook(
    rawBody: Buffer | string | undefined,
    signature: string | undefined,
    payload: unknown,
  ): Promise<{ received: true; processed: boolean; outcome?: PaymentVerificationOutcome }> {
    const provider = this.getProvider();
    if (!provider.isConfigured()) {
      throw new UnauthorizedException('Payment provider webhook is not configured.');
    }
    const raw = rawBody ?? JSON.stringify(payload ?? {});
    if (!provider.verifyWebhookSignature(raw, signature)) {
      log.warn('payment_webhook_invalid_signature', { provider: provider.name });
      throw new UnauthorizedException('Invalid payment webhook signature.');
    }

    const event = provider.parseWebhookEvent(payload);
    if (!event) {
      return { received: true, processed: false };
    }

    const contact = await this.findContactByReference(event.reference);
    if (!contact) {
      log.warn('payment_webhook_unknown_reference', { provider: provider.name, reference: event.reference });
      return { received: true, processed: false };
    }

    if (event.status === 'PAID') {
      const outcome = await this.transitionToPaid(contact, {
        reference: event.reference,
        provider: provider.name,
        amountKobo: event.amountKobo,
        paidAt: event.paidAt,
        channel: event.channel,
      });
      return { received: true, processed: true, outcome };
    }

    const meta = (contact.metadata as Record<string, any>) || {};
    if (meta.paymentStatus !== 'PAID') {
      await prisma.contact.update({
        where: { id: contact.id },
        data: {
          metadata: {
            ...meta,
            paymentStatus: 'FAILED',
            paymentVerifiedAt: new Date().toISOString(),
          },
        },
      });
    }

    return {
      received: true,
      processed: true,
      outcome: {
        ok: true,
        reference: event.reference,
        status: 'FAILED',
        amountNaira: Math.round(event.amountKobo / 100),
        provider: provider.name,
        contactId: contact.id,
      },
    };
  }

  private async transitionToPaid(
    contact: { id: string; organizationId: string; metadata: any },
    verified: {
      reference: string;
      provider: string;
      amountKobo: number;
      paidAt?: string;
      channel?: string;
    },
  ): Promise<PaymentVerificationOutcome> {
    const meta = (contact.metadata as Record<string, any>) || {};

    // Idempotency: if already PAID, never re-trigger finalization.
    if (meta.paymentStatus === 'PAID') {
      return {
        ok: true,
        reference: verified.reference,
        status: 'PAID',
        amountNaira: Number(meta.paymentAmountNaira ?? Math.round(verified.amountKobo / 100)),
        provider: meta.paymentProvider || verified.provider,
        contactId: contact.id,
        alreadyPaid: true,
        enrolment: {
          contactId: contact.id,
          paymentStatus: 'PAID',
          liveSynced: Boolean(meta.enrolmentSyncedAt),
          enrolleeId: meta.policyId || undefined,
          coverStatus: meta.coverStatus || undefined,
          enrollmentStatus: meta.enrollmentStatus || 'ENROLLED_ACTIVE',
        },
      };
    }

    const expectedKobo = Number(meta.paymentAmountKobo ?? 0);
    if (expectedKobo > 0 && verified.amountKobo > 0 && verified.amountKobo < expectedKobo) {
      log.warn('payment_amount_mismatch', {
        contactId: contact.id,
        reference: verified.reference,
        expectedKobo,
        receivedKobo: verified.amountKobo,
      });
      return {
        ok: false,
        reference: verified.reference,
        status: 'PENDING',
        provider: verified.provider,
        contactId: contact.id,
        error: `Paid amount (${verified.amountKobo} kobo) is less than expected (${expectedKobo} kobo).`,
      };
    }

    const amountNaira = Math.round((verified.amountKobo || expectedKobo) / 100);
    const enrolment = await this.enrolment.finalizeAfterPayment(
      contact.organizationId,
      contact.id,
      {
        reference: verified.reference,
        amountNaira,
        paidAt: verified.paidAt,
        provider: verified.provider,
        channel: verified.channel,
      },
    );

    // Issue a persistent electronic receipt number and best-effort WhatsApp acknowledgement.
    const receiptNumber = this.generateReceiptNumber();
    const receiptIssuedAt = new Date().toISOString();
    try {
      const fresh = await prisma.contact.findUnique({ where: { id: contact.id } });
      if (fresh) {
        const freshMeta = (fresh.metadata as Record<string, any>) || {};
        await prisma.contact.update({
          where: { id: contact.id },
          data: {
            metadata: {
              ...freshMeta,
              paymentReceiptNumber: freshMeta.paymentReceiptNumber || receiptNumber,
              paymentReceiptIssuedAt: freshMeta.paymentReceiptIssuedAt || receiptIssuedAt,
              paymentPaidAt: freshMeta.paymentPaidAt || verified.paidAt || receiptIssuedAt,
              paymentChannel: verified.channel || freshMeta.paymentChannel || 'checkout',
            },
          },
        });
        await this.sendReceiptNotification(contact.organizationId, fresh, {
          receiptNumber: freshMeta.paymentReceiptNumber || receiptNumber,
          reference: verified.reference,
          amountNaira,
          planType: String(freshMeta.planType || 'Informal Sector Plan'),
          enrolleeId: enrolment.enrolleeId,
        });
      }
    } catch (err) {
      log.warn('payment_receipt_post_process_failed', {
        contactId: contact.id,
        reference: verified.reference,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    log.info('payment_transitioned_to_paid', {
      organizationId: contact.organizationId,
      contactId: contact.id,
      reference: verified.reference,
      amountNaira,
      receiptNumber,
      liveSynced: enrolment.liveSynced,
      enrolleeId: enrolment.enrolleeId,
    });

    return {
      ok: true,
      reference: verified.reference,
      status: 'PAID',
      amountNaira,
      provider: verified.provider,
      contactId: contact.id,
      alreadyPaid: false,
      enrolment,
    };
  }

  /**
   * Lists all payment transactions for an agency with summary totals.
   */
  async listPayments(
    organizationId: string,
    filters?: { status?: string; search?: string },
  ) {
    const contacts = await prisma.contact.findMany({
      where: { organizationId },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    });

    const all = contacts
      .map((c) => {
        const m = (c.metadata as Record<string, any>) || {};
        if (!m.paymentReference && !m.paymentStatus) return null;
        return {
          contactId: c.id,
          fullName: c.fullName,
          phoneNumber: c.phoneNumber,
          email: c.email,
          lga: c.city || m.lga || null,
          reference: String(m.paymentReference || ''),
          receiptNumber: m.paymentReceiptNumber ? String(m.paymentReceiptNumber) : null,
          status: String(m.paymentStatus || 'PENDING').toUpperCase(),
          amountNaira: Number(m.paymentAmountNaira ?? 0),
          currency: String(m.paymentCurrency || 'NGN'),
          planType: String(m.planType || 'Informal Sector'),
          provider: String(m.paymentProvider || 'paystack'),
          channel: m.paymentChannel ? String(m.paymentChannel) : null,
          paymentUrl: m.paymentUrl ? String(m.paymentUrl) : null,
          enrolleeId: m.policyId ? String(m.policyId) : null,
          initiatedAt: m.paymentInitiatedAt || c.createdAt.toISOString(),
          paidAt: m.paymentPaidAt || null,
          receiptIssuedAt: m.paymentReceiptIssuedAt || null,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    const summary = {
      totalCollectedNaira: all
        .filter((t) => t.status === 'PAID')
        .reduce((sum, t) => sum + (t.amountNaira || 0), 0),
      paidCount: all.filter((t) => t.status === 'PAID').length,
      pendingCount: all.filter((t) => t.status === 'PENDING').length,
      failedCount: all.filter((t) => t.status === 'FAILED' || t.status === 'ABANDONED').length,
      totalCount: all.length,
    };

    const statusFilter = filters?.status?.trim().toUpperCase();
    const q = filters?.search?.trim().toLowerCase();
    const transactions = all.filter((t) => {
      if (statusFilter && statusFilter !== 'ALL' && t.status !== statusFilter) return false;
      if (q) {
        const hay = `${t.fullName} ${t.phoneNumber} ${t.reference} ${t.receiptNumber ?? ''} ${t.planType} ${t.lga ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return { summary, transactions };
  }

  /**
   * Returns a structured electronic payment receipt for a given reference.
   */
  async getReceipt(organizationId: string, reference: string) {
    const contact = await this.findContactByReference(reference.trim(), organizationId);
    if (!contact) {
      throw new NotFoundException(`No payment record found for reference ${reference}.`);
    }
    const m = (contact.metadata as Record<string, any>) || {};
    return {
      receiptNumber: m.paymentReceiptNumber || `PL-RCP-${reference.slice(-8).toUpperCase()}`,
      reference: String(m.paymentReference || reference),
      status: String(m.paymentStatus || 'PENDING').toUpperCase(),
      enrolleeName: contact.fullName,
      phoneNumber: contact.phoneNumber,
      email: contact.email,
      lga: contact.city || m.lga || null,
      enrolleeId: m.policyId || null,
      planType: String(m.planType || 'Informal Sector'),
      amountNaira: Number(m.paymentAmountNaira ?? 0),
      currency: String(m.paymentCurrency || 'NGN'),
      provider: String(m.paymentProvider || 'paystack'),
      channel: m.paymentChannel || 'Online checkout',
      paidAt: m.paymentPaidAt || m.paymentVerifiedAt || null,
      issuedAt: m.paymentReceiptIssuedAt || new Date().toISOString(),
      coverStatus: m.coverStatus || (m.paymentStatus === 'PAID' ? 'ACTIVE' : 'PENDING'),
      expiresAt: m.expiresAt || null,
    };
  }

  private generateReceiptNumber(): string {
    const datePart = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const suffix = randomBytes(2).toString('hex').toUpperCase();
    return `PL-RCP-${datePart}-${suffix}`;
  }

  private async sendReceiptNotification(
    organizationId: string,
    contact: { id: string; fullName: string; phoneNumber: string },
    details: {
      receiptNumber: string;
      reference: string;
      amountNaira: number;
      planType: string;
      enrolleeId?: string;
    },
  ) {
    const lines = [
      `PLASCHEMA Electronic Payment Receipt`,
      `Receipt No: ${details.receiptNumber}`,
      `Enrollee: ${contact.fullName}`,
      `Plan: ${details.planType}`,
      `Amount Paid: ₦${details.amountNaira.toLocaleString()}`,
      `Reference: ${details.reference}`,
      ...(details.enrolleeId ? [`Enrollee ID: ${details.enrolleeId}`] : []),
      `Thank you for contributing to the Plateau State Contributory Healthcare Scheme. Helpline: ${HELPLINE_NUMBERS}.`,
    ];

    const rawConfig = await prisma.whatsAppConfig.findFirst({ where: { organizationId } });
    const config = rawConfig ? withWhatsAppCredentials(rawConfig) : null;
    const to = contact.phoneNumber ? contact.phoneNumber.replace(/[^0-9]/g, '') : '';

    if (config?.phoneNumberId && config?.accessToken && to) {
      const client = new WhatsAppCloudClient({
        phoneNumberId: config.phoneNumberId,
        accessToken: config.accessToken,
        verifyToken: config.webhookVerifyToken ?? '',
      });
      await client.sendTextMessage(to, lines.join('\n')).catch(() => {});
      return;
    }

    // Fallback to Termii DND SMS when Meta WhatsApp is not configured (₦ -> NGN auto-normalized)
    const termii = new TermiiService();
    if (termii.isConfigured() && contact.phoneNumber) {
      await termii.sendSms({
        to: contact.phoneNumber,
        message: lines.join('\n'),
        channel: 'dnd',
      });
    }
  }

  private async findContactByReference(reference: string, organizationId?: string) {
    return prisma.contact.findFirst({
      where: {
        ...(organizationId ? { organizationId } : {}),
        metadata: {
          path: ['paymentReference'],
          equals: reference,
        },
      },
    });
  }

  /**
   * Minimal non-PII card/receipt summary returned to the enrollee's own browser
   * after Paystack checkout redirect (no phone number, email, or home address).
   */
  async getPublicCardSummary(reference: string) {
    const contact = await this.findContactByReference(reference.trim());
    if (!contact) return null;
    const m = (contact.metadata as Record<string, any>) || {};
    return {
      enrolleeId: m.policyId ? String(m.policyId) : null,
      coverStatus: m.coverStatus ? String(m.coverStatus) : null,
      receiptNumber: m.paymentReceiptNumber ? String(m.paymentReceiptNumber) : null,
      planType: m.planType ? String(m.planType) : null,
      primaryFacility: m.facility ? String(m.facility) : null,
      lga: contact.city || (m.lga ? String(m.lga) : null),
      effectiveFrom: m.effectiveFrom ? String(m.effectiveFrom) : null,
      expiresAt: m.expiresAt ? String(m.expiresAt) : null,
      amountNaira: Number(m.paymentAmountNaira ?? 0) || null,
    };
  }
}
