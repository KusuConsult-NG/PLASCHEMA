import { createHmac, timingSafeEqual } from 'crypto';
import type {
  InitializePaymentRequest,
  InitializePaymentResult,
  PaymentProvider,
  PaymentTransactionStatus,
  PaymentWebhookEvent,
  VerifyPaymentResult,
} from './payment-provider.interface';

interface MockTransaction {
  reference: string;
  amountKobo: number;
  currency: string;
  status: PaymentTransactionStatus;
  paidAt?: string;
  channel?: string;
  metadata?: Record<string, unknown>;
}

/**
 * Local/mock `PaymentProvider` for development and automated tests.
 * Activated via `PAYMENT_PROVIDER=mock` or injected directly in tests.
 */
export class MockPaymentProvider implements PaymentProvider {
  readonly name = 'mock';
  private readonly webhookSecret: string;
  private readonly transactions = new Map<string, MockTransaction>();

  constructor(webhookSecret = 'mock-paystack-webhook-secret') {
    this.webhookSecret = webhookSecret;
  }

  isConfigured(): boolean {
    return true;
  }

  reset(): void {
    this.transactions.clear();
  }

  /** Helper for tests/dev to mark a mock reference paid or failed before verifying. */
  setTransactionStatus(
    reference: string,
    status: PaymentTransactionStatus,
    opts?: { amountKobo?: number; channel?: string; paidAt?: string },
  ): void {
    const existing = this.transactions.get(reference);
    this.transactions.set(reference, {
      reference,
      amountKobo: opts?.amountKobo ?? existing?.amountKobo ?? 1_200_000,
      currency: existing?.currency ?? 'NGN',
      status,
      paidAt: status === 'PAID' ? (opts?.paidAt ?? new Date().toISOString()) : undefined,
      channel: opts?.channel ?? existing?.channel ?? 'card',
      metadata: existing?.metadata,
    });
  }

  signWebhook(rawBody: Buffer | string): string {
    return createHmac('sha512', this.webhookSecret).update(rawBody).digest('hex');
  }

  async initializePayment(req: InitializePaymentRequest): Promise<InitializePaymentResult> {
    const base = (process.env.API_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');
    this.transactions.set(req.reference, {
      reference: req.reference,
      amountKobo: Math.round(req.amountKobo),
      currency: req.currency ?? 'NGN',
      status: 'PENDING',
      metadata: req.metadata,
    });
    return {
      ok: true,
      provider: this.name,
      reference: req.reference,
      authorizationUrl: `${base}/api/public/payments/verify/${encodeURIComponent(req.reference)}`,
      accessCode: `mock_${req.reference}`,
      amountKobo: Math.round(req.amountKobo),
      currency: req.currency ?? 'NGN',
    };
  }

  async verifyPayment(reference: string): Promise<VerifyPaymentResult> {
    const tx = this.transactions.get(reference);
    if (!tx) {
      return { ok: false, provider: this.name, unavailable: false, error: `Transaction ${reference} not found.` };
    }
    return {
      ok: true,
      provider: this.name,
      reference: tx.reference,
      status: tx.status,
      amountKobo: tx.amountKobo,
      currency: tx.currency,
      paidAt: tx.paidAt,
      channel: tx.channel,
      rawStatus: tx.status.toLowerCase(),
      metadata: tx.metadata,
    };
  }

  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    if (!signature?.trim()) return false;
    const expected = this.signWebhook(rawBody);
    const gotBuf = Buffer.from(signature.trim().toLowerCase(), 'utf8');
    const expBuf = Buffer.from(expected.toLowerCase(), 'utf8');
    return gotBuf.length === expBuf.length && timingSafeEqual(gotBuf, expBuf);
  }

  parseWebhookEvent(payload: unknown): PaymentWebhookEvent | null {
    if (!payload || typeof payload !== 'object') return null;
    const obj = payload as Record<string, any>;
    const data = obj.data;
    if (!data || typeof data !== 'object' || !data.reference) return null;
    if (obj.event === 'charge.success') {
      return {
        event: 'charge.success',
        reference: String(data.reference),
        status: 'PAID',
        amountKobo: Number(data.amount ?? 0),
        currency: String(data.currency ?? 'NGN'),
        paidAt: data.paid_at ? String(data.paid_at) : new Date().toISOString(),
        channel: data.channel ? String(data.channel) : 'card',
        metadata: data.metadata,
      };
    }
    if (obj.event === 'charge.failed') {
      return {
        event: 'charge.failed',
        reference: String(data.reference),
        status: 'FAILED',
        amountKobo: Number(data.amount ?? 0),
        currency: String(data.currency ?? 'NGN'),
        channel: data.channel ? String(data.channel) : undefined,
        metadata: data.metadata,
      };
    }
    return null;
  }
}
