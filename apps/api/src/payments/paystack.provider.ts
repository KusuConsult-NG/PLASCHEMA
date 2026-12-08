import { createHmac, timingSafeEqual } from 'crypto';
import { AceLogger } from '../config/logger';
import type {
  InitializePaymentRequest,
  InitializePaymentResult,
  PaymentProvider,
  PaymentTransactionStatus,
  PaymentWebhookEvent,
  VerifyPaymentResult,
} from './payment-provider.interface';

const log = new AceLogger('PaystackPaymentProvider');

const DEFAULT_PAYSTACK_BASE_URL = 'https://api.paystack.co';
const DEFAULT_TIMEOUT_MS = 12_000;

export interface PaystackProviderConfig {
  secretKey: string;
  webhookSecret?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

function mapPaystackStatus(raw: unknown): PaymentTransactionStatus {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'success') return 'PAID';
  if (s === 'failed' || s === 'reversed') return 'FAILED';
  if (s === 'abandoned') return 'ABANDONED';
  return 'PENDING';
}

/**
 * Paystack implementation of `PaymentProvider`.
 *
 * Uses Paystack's standard REST API:
 *   - POST /transaction/initialize
 *   - GET  /transaction/verify/:reference
 *   - Webhook signature: HMAC-SHA512 over raw JSON body (`x-paystack-signature`)
 */
export class PaystackPaymentProvider implements PaymentProvider {
  readonly name = 'paystack';
  private readonly secretKey: string;
  private readonly webhookSecret: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: PaystackProviderConfig) {
    this.secretKey = config.secretKey.trim();
    this.webhookSecret = (config.webhookSecret?.trim() || this.secretKey);
    this.baseUrl = (config.baseUrl?.trim() || DEFAULT_PAYSTACK_BASE_URL).replace(/\/+$/, '');
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  isConfigured(): boolean {
    return Boolean(this.secretKey);
  }

  async initializePayment(req: InitializePaymentRequest): Promise<InitializePaymentResult> {
    if (!this.isConfigured()) {
      return { ok: false, provider: this.name, unavailable: true, error: 'Paystack secret key is not configured.' };
    }
    try {
      const res = await this.fetchImpl(`${this.baseUrl}/transaction/initialize`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.secretKey}`,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({
          email: req.email,
          amount: Math.round(req.amountKobo),
          reference: req.reference,
          currency: req.currency ?? 'NGN',
          ...(req.callbackUrl ? { callback_url: req.callbackUrl } : {}),
          metadata: {
            fullName: req.fullName,
            phoneNumber: req.phoneNumber,
            ...(req.metadata ?? {}),
          },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body?.status || !body?.data?.authorization_url) {
        const unavailable = res.status >= 500 || res.status === 429 || res.status === 408 || !body;
        const msg = body?.message || `Paystack initialize failed (HTTP ${res.status})`;
        log.warn('paystack_initialize_failed', { status: res.status, reference: req.reference, error: msg });
        return { ok: false, provider: this.name, unavailable, error: String(msg) };
      }

      return {
        ok: true,
        provider: this.name,
        reference: String(body.data.reference || req.reference),
        authorizationUrl: String(body.data.authorization_url),
        accessCode: body.data.access_code ? String(body.data.access_code) : undefined,
        amountKobo: Math.round(req.amountKobo),
        currency: req.currency ?? 'NGN',
      };
    } catch (err: any) {
      log.warn('paystack_initialize_unavailable', { reference: req.reference, error: err?.message ?? String(err) });
      return {
        ok: false,
        provider: this.name,
        unavailable: true,
        error: err?.message ?? 'Could not reach Paystack.',
      };
    }
  }

  async verifyPayment(reference: string): Promise<VerifyPaymentResult> {
    if (!this.isConfigured()) {
      return { ok: false, provider: this.name, unavailable: true, error: 'Paystack secret key is not configured.' };
    }
    try {
      const res = await this.fetchImpl(
        `${this.baseUrl}/transaction/verify/${encodeURIComponent(reference)}`,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${this.secretKey}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        },
      );

      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body?.status || !body?.data) {
        const unavailable = res.status >= 500 || res.status === 429 || res.status === 408 || !body;
        const msg = body?.message || `Paystack verify failed (HTTP ${res.status})`;
        log.warn('paystack_verify_failed', { status: res.status, reference, error: msg });
        return { ok: false, provider: this.name, unavailable, error: String(msg) };
      }

      const data = body.data;
      return {
        ok: true,
        provider: this.name,
        reference: String(data.reference || reference),
        status: mapPaystackStatus(data.status),
        amountKobo: Number(data.amount ?? 0),
        currency: String(data.currency ?? 'NGN'),
        paidAt: data.paid_at ? String(data.paid_at) : undefined,
        channel: data.channel ? String(data.channel) : undefined,
        rawStatus: data.status ? String(data.status) : undefined,
        metadata: typeof data.metadata === 'object' && data.metadata !== null ? data.metadata : undefined,
      };
    } catch (err: any) {
      log.warn('paystack_verify_unavailable', { reference, error: err?.message ?? String(err) });
      return {
        ok: false,
        provider: this.name,
        unavailable: true,
        error: err?.message ?? 'Could not reach Paystack.',
      };
    }
  }

  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean {
    if (!this.webhookSecret || !signature?.trim()) return false;
    const expected = createHmac('sha512', this.webhookSecret)
      .update(rawBody)
      .digest('hex');
    const gotBuf = Buffer.from(signature.trim().toLowerCase(), 'utf8');
    const expBuf = Buffer.from(expected.toLowerCase(), 'utf8');
    if (gotBuf.length !== expBuf.length) return false;
    return timingSafeEqual(gotBuf, expBuf);
  }

  parseWebhookEvent(payload: unknown): PaymentWebhookEvent | null {
    if (!payload || typeof payload !== 'object') return null;
    const obj = payload as Record<string, any>;
    const event = String(obj.event ?? '').trim();
    const data = obj.data;
    if (!data || typeof data !== 'object') return null;

    const reference = String(data.reference ?? '').trim();
    if (!reference) return null;

    if (event === 'charge.success' || (event === '' && String(data.status).toLowerCase() === 'success')) {
      return {
        event: event || 'charge.success',
        reference,
        status: 'PAID',
        amountKobo: Number(data.amount ?? 0),
        currency: String(data.currency ?? 'NGN'),
        paidAt: data.paid_at ? String(data.paid_at) : new Date().toISOString(),
        channel: data.channel ? String(data.channel) : undefined,
        metadata: typeof data.metadata === 'object' && data.metadata !== null ? data.metadata : undefined,
      };
    }

    if (event === 'charge.failed') {
      return {
        event,
        reference,
        status: 'FAILED',
        amountKobo: Number(data.amount ?? 0),
        currency: String(data.currency ?? 'NGN'),
        channel: data.channel ? String(data.channel) : undefined,
        metadata: typeof data.metadata === 'object' && data.metadata !== null ? data.metadata : undefined,
      };
    }

    return null;
  }
}

export class UnconfiguredPaymentProvider implements PaymentProvider {
  readonly name = 'unconfigured';

  isConfigured(): boolean {
    return false;
  }

  async initializePayment(): Promise<InitializePaymentResult> {
    return {
      ok: false,
      provider: this.name,
      unavailable: true,
      error: 'Payment provider is not configured (set PAYSTACK_SECRET_KEY or PAYMENT_PROVIDER=mock).',
    };
  }

  async verifyPayment(): Promise<VerifyPaymentResult> {
    return {
      ok: false,
      provider: this.name,
      unavailable: true,
      error: 'Payment provider is not configured.',
    };
  }

  verifyWebhookSignature(): boolean {
    return false;
  }

  parseWebhookEvent(): PaymentWebhookEvent | null {
    return null;
  }
}
