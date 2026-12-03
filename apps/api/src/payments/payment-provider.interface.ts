/**
 * Provider-agnostic payment interface.
 *
 * Paystack is the default implementation (`PaystackPaymentProvider`), while
 * swapping to Remita, Flutterwave, or any other Nigerian payment gateway only
 * requires implementing this interface and selecting it via `PAYMENT_PROVIDER`.
 */

export type PaymentTransactionStatus = 'PAID' | 'PENDING' | 'FAILED' | 'ABANDONED';

export interface InitializePaymentRequest {
  reference: string;
  /** Amount in minor units (kobo for NGN: ₦12,000 = 1_200_000 kobo). */
  amountKobo: number;
  currency?: 'NGN';
  email: string;
  phoneNumber: string;
  fullName: string;
  callbackUrl?: string;
  metadata?: Record<string, unknown>;
}

export type InitializePaymentResult =
  | {
      ok: true;
      provider: string;
      reference: string;
      authorizationUrl: string;
      accessCode?: string;
      amountKobo: number;
      currency: string;
    }
  | {
      ok: false;
      provider: string;
      unavailable: boolean;
      error: string;
    };

export type VerifyPaymentResult =
  | {
      ok: true;
      provider: string;
      reference: string;
      status: PaymentTransactionStatus;
      amountKobo: number;
      currency: string;
      paidAt?: string;
      channel?: string;
      rawStatus?: string;
      metadata?: Record<string, unknown>;
    }
  | {
      ok: false;
      provider: string;
      unavailable: boolean;
      error: string;
    };

export interface PaymentWebhookEvent {
  event: string;
  reference: string;
  status: 'PAID' | 'FAILED';
  amountKobo: number;
  currency: string;
  paidAt?: string;
  channel?: string;
  metadata?: Record<string, unknown>;
}

export interface PaymentProvider {
  readonly name: string;
  isConfigured(): boolean;
  initializePayment(req: InitializePaymentRequest): Promise<InitializePaymentResult>;
  verifyPayment(reference: string): Promise<VerifyPaymentResult>;
  verifyWebhookSignature(rawBody: Buffer | string, signature: string | undefined): boolean;
  parseWebhookEvent(payload: unknown): PaymentWebhookEvent | null;
}
