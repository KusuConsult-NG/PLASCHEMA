import { createHmac } from 'crypto';
import { prisma } from '@ace/database';
import { PaystackPaymentProvider } from '../src/payments/paystack.provider';
import { MockPaymentProvider } from '../src/payments/mock-payment.provider';
import {
  INFORMAL_FAMILY_KOBO,
  INFORMAL_INDIVIDUAL_KOBO,
  PaymentsService,
  resolvePlanAmountKobo,
} from '../src/payments/payments.service';
import type { PaymentProvider } from '../src/payments/payment-provider.interface';
import { PlaschemaEnrolmentService } from '../src/enrolment/enrolment.service';
import { MockPlaschemaEnrolmentAdapter } from '../src/enrolment/mock-enrolment.adapter';

describe('Payment Collection (Paystack behind PaymentProvider interface)', () => {
  const savedEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
  });

  describe('resolvePlanAmountKobo', () => {
    it('maps Informal Individual (₦12,000), Informal Family (₦50,000), and zero-cost/payroll plans', () => {
      expect(resolvePlanAmountKobo('Informal Sector Plan')).toBe(INFORMAL_INDIVIDUAL_KOBO);
      expect(resolvePlanAmountKobo('Informal Sector Plan', { notes: 'family of 6' })).toBe(INFORMAL_FAMILY_KOBO);
      expect(resolvePlanAmountKobo('Equity Program', { isEquity: true })).toBe(0);
      expect(resolvePlanAmountKobo('BHCPF')).toBe(0);
      expect(resolvePlanAmountKobo('Formal Sector Plan')).toBe(0);
    });
  });

  describe('PaystackPaymentProvider', () => {
    it('initializes checkout, verifies transaction, and enforces HMAC-SHA512 webhook signatures', async () => {
      const fetchImpl = (async (url: string) => {
        if (url.endsWith('/transaction/initialize')) {
          return new Response(
            JSON.stringify({
              status: true,
              data: {
                authorization_url: 'https://checkout.paystack.com/xyz123',
                access_code: 'xyz123',
                reference: 'PLAS-REF-100',
              },
            }),
            { status: 200 },
          );
        }
        return new Response(
          JSON.stringify({
            status: true,
            data: {
              reference: 'PLAS-REF-100',
              status: 'success',
              amount: 1_200_000,
              currency: 'NGN',
              paid_at: '2026-12-03T10:00:00Z',
              channel: 'bank_transfer',
            },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const provider = new PaystackPaymentProvider({
        secretKey: 'sk_test_secret',
        webhookSecret: 'whsec_test_secret',
        baseUrl: 'https://api.paystack.test',
        fetchImpl,
      });

      const init = await provider.initializePayment({
        reference: 'PLAS-REF-100',
        amountKobo: 1_200_000,
        email: 'joy@example.test',
        phoneNumber: '+2348031234567',
        fullName: 'Joy Sunday',
      });
      expect(init).toEqual({
        ok: true,
        provider: 'paystack',
        reference: 'PLAS-REF-100',
        authorizationUrl: 'https://checkout.paystack.com/xyz123',
        accessCode: 'xyz123',
        amountKobo: 1_200_000,
        currency: 'NGN',
      });

      const verified = await provider.verifyPayment('PLAS-REF-100');
      expect(verified).toMatchObject({
        ok: true,
        provider: 'paystack',
        reference: 'PLAS-REF-100',
        status: 'PAID',
        amountKobo: 1_200_000,
        channel: 'bank_transfer',
      });

      const raw = JSON.stringify({
        event: 'charge.success',
        data: { reference: 'PLAS-REF-100', amount: 1_200_000, currency: 'NGN', channel: 'card' },
      });
      const validSig = createHmac('sha512', 'whsec_test_secret').update(raw).digest('hex');

      expect(provider.verifyWebhookSignature(raw, validSig)).toBe(true);
      expect(provider.verifyWebhookSignature(raw, 'bad-signature')).toBe(false);
      expect(provider.verifyWebhookSignature(raw, undefined)).toBe(false);
      expect(provider.parseWebhookEvent(JSON.parse(raw))).toMatchObject({
        event: 'charge.success',
        reference: 'PLAS-REF-100',
        status: 'PAID',
        amountKobo: 1_200_000,
      });
    });
  });

  describe('PaymentsService end-to-end pending → paid → enrolment finalization', () => {
    it('generates link, rejects bad webhook signature, transitions pending→paid via webhook, and activates enrolment idempotently', async () => {
      // In-memory contact record backed by spies on prisma.contact & prisma.note
      let contactRow: any = {
        id: '11111111-2222-3333-4444-555555555555',
        organizationId: 'org-plaschema',
        phoneNumber: '+2348091234567',
        fullName: 'Joy Sunday',
        email: null,
        city: 'Jos South',
        address: '14 Rayfield Road',
        tags: ['enrollment-pending'],
        metadata: {
          lga: 'Jos South',
          planType: 'Informal Sector Plan',
          preferredHospital: 'General Hospital Bukuru',
          enrollmentStatus: 'PENDING_SELFIE',
          paymentStatus: 'PENDING',
        },
      };
      const notes: string[] = [];

      jest.spyOn(prisma.contact, 'findFirst').mockImplementation((async () => contactRow) as any);
      jest.spyOn(prisma.contact, 'update').mockImplementation((async (args: any) => {
        contactRow = { ...contactRow, ...args.data };
        return contactRow;
      }) as any);
      jest.spyOn(prisma.note, 'create').mockImplementation((async (args: any) => {
        notes.push(args.data.content);
        return { id: `note-${notes.length}`, ...args.data };
      }) as any);

      const enrolment = new PlaschemaEnrolmentService();
      const mockEnrolment = new MockPlaschemaEnrolmentAdapter();
      enrolment.setAdapter(mockEnrolment);

      const mockPay = new MockPaymentProvider('test-webhook-secret');
      const payments = new PaymentsService(enrolment);
      payments.setProvider(mockPay);

      // 1. Initiate payment during enrolment
      const initiated = await payments.initiateEnrolmentPayment('org-plaschema', contactRow.id, {
        planType: 'Informal Sector Plan',
      });
      expect(initiated.ok).toBe(true);
      if (!initiated.ok) return;
      expect(initiated.amountNaira).toBe(12000);
      expect(contactRow.metadata.paymentStatus).toBe('PENDING');
      expect(contactRow.metadata.paymentReference).toBe(initiated.reference);

      // 2. Invalid webhook signature is rejected
      const webhookPayload = {
        event: 'charge.success',
        data: {
          reference: initiated.reference,
          amount: 1_200_000,
          currency: 'NGN',
          channel: 'card',
          paid_at: '2026-12-03T11:00:00Z',
        },
      };
      const rawBody = Buffer.from(JSON.stringify(webhookPayload));
      await expect(payments.handleWebhook(rawBody, 'invalid-sig', webhookPayload)).rejects.toThrow(/Invalid payment webhook signature/);
      expect(contactRow.metadata.paymentStatus).toBe('PENDING');

      // 3. Valid webhook transitions PENDING → PAID and triggers enrolment finalization
      const validSig = mockPay.signWebhook(rawBody);
      const hookResult = await payments.handleWebhook(rawBody, validSig, webhookPayload);
      expect(hookResult.received).toBe(true);
      expect(hookResult.processed).toBe(true);
      expect(hookResult.outcome?.status).toBe('PAID');
      expect(hookResult.outcome?.enrolment?.liveSynced).toBe(true);
      expect(hookResult.outcome?.enrolment?.enrolleeId).toMatch(/^PLASCHEMA\/\d{4}\//);
      expect(contactRow.metadata.paymentStatus).toBe('PAID');
      expect(contactRow.metadata.enrollmentStatus).toBe('ENROLLED_ACTIVE');
      expect(contactRow.tags).toContain('enrolled-active');
      expect(contactRow.tags).toContain('payment-verified');
      expect(contactRow.tags).not.toContain('enrollment-pending');

      // 4. Duplicate webhook or status check is idempotent (alreadyPaid=true)
      const dup = await payments.verifyAndProcessPayment(initiated.reference);
      expect(dup.ok).toBe(true);
      expect(dup.alreadyPaid).toBe(true);
      expect(dup.status).toBe('PAID');
    });

    it('accepts any swapped PaymentProvider implementation (e.g. Remita/Flutterwave)', async () => {
      const remitaStub: PaymentProvider = {
        name: 'remita',
        isConfigured: () => true,
        initializePayment: async (req) => ({
          ok: true,
          provider: 'remita',
          reference: req.reference,
          authorizationUrl: `https://remita.example/rrr/${req.reference}`,
          amountKobo: req.amountKobo,
          currency: 'NGN',
        }),
        verifyPayment: async (reference) => ({
          ok: true,
          provider: 'remita',
          reference,
          status: 'PAID',
          amountKobo: 1_200_000,
          currency: 'NGN',
        }),
        verifyWebhookSignature: () => true,
        parseWebhookEvent: () => null,
      };

      const contactRow: any = {
        id: '22222222-2222-3333-4444-555555555555',
        organizationId: 'org-plaschema',
        phoneNumber: '+2348091234567',
        fullName: 'Joy Sunday',
        email: null,
        tags: ['enrollment-pending'],
        metadata: { paymentStatus: 'PENDING' },
      };
      jest.spyOn(prisma.contact, 'findFirst').mockResolvedValue(contactRow);
      jest.spyOn(prisma.contact, 'update').mockResolvedValue(contactRow);
      jest.spyOn(prisma.note, 'create').mockResolvedValue({ id: 'n1' } as any);

      const payments = new PaymentsService(new PlaschemaEnrolmentService());
      payments.setProvider(remitaStub);

      const res = await payments.initiateEnrolmentPayment('org-plaschema', contactRow.id, {
        planType: 'Informal Sector Plan',
      });
      expect(res).toMatchObject({
        ok: true,
        provider: 'remita',
        amountNaira: 12000,
      });
    });

    it('honours PLASCHEMA_INFORMAL_*_NAIRA and PAYSTACK_FALLBACK_EMAIL_DOMAIN env overrides', async () => {
      process.env.PLASCHEMA_INFORMAL_INDIVIDUAL_NAIRA = '15000';
      process.env.PLASCHEMA_INFORMAL_FAMILY_NAIRA = '60000';
      process.env.PAYSTACK_FALLBACK_EMAIL_DOMAIN = 'receipts.plaschema.org';

      expect(resolvePlanAmountKobo('Informal Sector Plan')).toBe(1_500_000);
      expect(resolvePlanAmountKobo('Informal Sector Family Plan')).toBe(6_000_000);

      let capturedEmail = '';
      const spyProvider: PaymentProvider = {
        name: 'paystack',
        isConfigured: () => true,
        initializePayment: async (req) => {
          capturedEmail = req.email;
          return {
            ok: true,
            provider: 'paystack',
            reference: req.reference,
            authorizationUrl: `https://checkout.paystack.com/${req.reference}`,
            amountKobo: req.amountKobo,
            currency: 'NGN',
          };
        },
        verifyPayment: async (reference) => ({
          ok: true,
          provider: 'paystack',
          reference,
          status: 'PENDING',
          amountKobo: 1_500_000,
          currency: 'NGN',
        }),
        verifyWebhookSignature: () => true,
        parseWebhookEvent: () => null,
      };

      const contactRow: any = {
        id: '33333333-3333-3333-4444-555555555555',
        organizationId: 'org-plaschema',
        phoneNumber: '+2348091239999',
        fullName: 'Daniel Dung',
        email: null,
        tags: ['enrollment-pending'],
        metadata: { paymentStatus: 'PENDING' },
      };
      jest.spyOn(prisma.contact, 'findFirst').mockResolvedValue(contactRow);
      jest.spyOn(prisma.contact, 'update').mockResolvedValue(contactRow);
      jest.spyOn(prisma.note, 'create').mockResolvedValue({ id: 'n2' } as any);

      const payments = new PaymentsService(new PlaschemaEnrolmentService());
      payments.setProvider(spyProvider);

      const res = await payments.initiateEnrolmentPayment('org-plaschema', contactRow.id, {
        planType: 'Informal Sector Plan',
      });
      expect(res).toMatchObject({ ok: true, amountNaira: 15000 });
      expect(capturedEmail).toBe('enrollee-33333333@receipts.plaschema.org');
    });
  });
});
