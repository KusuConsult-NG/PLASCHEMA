import { HttpPlaschemaEnrolmentAdapter, UnconfiguredPlaschemaEnrolmentAdapter } from '../src/enrolment/http-enrolment.adapter';
import { MockPlaschemaEnrolmentAdapter } from '../src/enrolment/mock-enrolment.adapter';
import { PlaschemaEnrolmentService } from '../src/enrolment/enrolment.service';
import { AgentToolsService } from '../src/agent-tools/agent-tools.service';

describe('PLASCHEMA Enrolment Service Adapter', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
  });

  describe('HttpPlaschemaEnrolmentAdapter', () => {
    it('creates a live enrolment and returns official enrollee ID and cover status', async () => {
      const seen: Array<{ url: string; init: RequestInit }> = [];
      const fetchImpl = (async (url: string, init: RequestInit) => {
        seen.push({ url, init });
        return new Response(
          JSON.stringify({
            data: {
              enrolleeId: 'PLASCHEMA/2026/LIVE9901',
              coverStatus: 'ACTIVE',
              facility: 'General Hospital Bukuru',
              planType: 'Informal Sector Plan',
              cardStatus: 'DIGITAL_ISSUED',
              effectiveFrom: '2026-12-03',
              expiresAt: '2027-12-02',
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        );
      }) as unknown as typeof fetch;

      const adapter = new HttpPlaschemaEnrolmentAdapter({
        baseUrl: 'https://enrolment.plaschema.test/v1/',
        apiKey: 'secret-api-key',
        fetchImpl,
      });

      expect(adapter.isConfigured()).toBe(true);
      const res = await adapter.createEnrolment({
        organizationId: 'org-1',
        contactId: 'contact-1',
        phoneNumber: '+2348031234567',
        fullName: 'Joy Sunday',
        lga: 'Jos South',
        planType: 'Informal Sector Plan',
        preferredHospital: 'General Hospital Bukuru',
      });

      expect(seen[0].url).toBe('https://enrolment.plaschema.test/v1/enrolments');
      expect((seen[0].init.headers as Record<string, string>).Authorization).toBe('Bearer secret-api-key');
      expect(res).toEqual({
        ok: true,
        enrolleeId: 'PLASCHEMA/2026/LIVE9901',
        coverStatus: 'ACTIVE',
        facility: 'General Hospital Bukuru',
        planType: 'Informal Sector Plan',
        cardStatus: 'DIGITAL_ISSUED',
        effectiveFrom: '2026-12-03',
        expiresAt: '2027-12-02',
        externalRef: 'PLASCHEMA/2026/LIVE9901',
      });
    });

    it('checks live enrolment status and handles 404 as not found', async () => {
      const fetchImpl = (async (url: string) => {
        if (url.includes('08030000000')) {
          return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
        }
        return new Response(
          JSON.stringify({
            data: {
              enrolleeId: 'PLASCHEMA/2026/00100421',
              fullName: 'Steven Gyang',
              coverStatus: 'ACTIVE',
              planType: 'Informal Sector Plan',
              facility: 'General Hospital Bukuru',
              lga: 'Jos South',
              expiresAt: '2027-01-14',
            },
          }),
          { status: 200 },
        );
      }) as unknown as typeof fetch;

      const adapter = new HttpPlaschemaEnrolmentAdapter({
        baseUrl: 'https://enrolment.plaschema.test/v1',
        apiKey: 'secret-api-key',
        fetchImpl,
      });

      const found = await adapter.checkStatus({ phoneNumber: '+2348031234500' });
      expect(found).toMatchObject({
        ok: true,
        found: true,
        record: {
          enrolleeId: 'PLASCHEMA/2026/00100421',
          coverStatus: 'ACTIVE',
          facility: 'General Hospital Bukuru',
        },
      });

      const missing = await adapter.checkStatus({ phoneNumber: '08030000000' });
      expect(missing).toEqual({ ok: true, found: false });
    });

    it('returns unavailable=true on 503 or network error so callers fall back cleanly', async () => {
      const serverDown = new HttpPlaschemaEnrolmentAdapter({
        baseUrl: 'https://enrolment.plaschema.test/v1',
        apiKey: 'secret-api-key',
        fetchImpl: (async () => new Response('down', { status: 503 })) as unknown as typeof fetch,
      });
      const res503 = await serverDown.checkStatus({ phoneNumber: '+2348031234500' });
      expect(res503).toMatchObject({ ok: false, unavailable: true });

      const networkErr = new HttpPlaschemaEnrolmentAdapter({
        baseUrl: 'https://enrolment.plaschema.test/v1',
        apiKey: 'secret-api-key',
        fetchImpl: (async () => {
          throw new Error('ECONNREFUSED');
        }) as unknown as typeof fetch,
      });
      const resErr = await networkErr.createEnrolment({
        organizationId: 'org-1',
        phoneNumber: '+2348031234500',
        fullName: 'Joy Sunday',
        lga: 'Jos South',
        planType: 'Informal Sector Plan',
      });
      expect(resErr).toMatchObject({ ok: false, unavailable: true });
    });
  });

  describe('MockPlaschemaEnrolmentAdapter', () => {
    it('supports pre-seeded status checks, dynamic creation, and payment-triggered activation', async () => {
      const mock = new MockPlaschemaEnrolmentAdapter();

      const preSeeded = await mock.checkStatus({ phoneNumber: '+2348031234500' });
      expect(preSeeded).toMatchObject({
        ok: true,
        found: true,
        record: {
          enrolleeId: 'PLASCHEMA/2026/00100421',
          coverStatus: 'ACTIVE',
          facility: 'General Hospital Bukuru',
        },
      });

      const created = await mock.createEnrolment({
        organizationId: 'org-1',
        phoneNumber: '+2348091112222',
        fullName: 'Joy Sunday',
        lga: 'Jos South',
        planType: 'Informal Sector Plan',
        preferredHospital: 'General Hospital Bukuru',
        paymentStatus: 'PENDING',
      });
      expect(created.ok).toBe(true);
      if (!created.ok) return;
      expect(created.enrolleeId).toMatch(/^PLASCHEMA\/\d{4}\/[A-F0-9]{8}$/);
      expect(created.coverStatus).toBe('PENDING_PAYMENT');

      const activated = await mock.confirmPaymentAndActivate({
        organizationId: 'org-1',
        enrolleeId: created.enrolleeId,
        phoneNumber: '+2348091112222',
        fullName: 'Joy Sunday',
        lga: 'Jos South',
        planType: 'Informal Sector Plan',
        preferredHospital: 'General Hospital Bukuru',
        paymentReference: 'PLAS-REF-1',
        amountNaira: 12000,
      });
      expect(activated).toMatchObject({
        ok: true,
        enrolleeId: created.enrolleeId,
        coverStatus: 'ACTIVE',
        cardStatus: 'DIGITAL_ISSUED',
      });

      const statusAfter = await mock.checkStatus({ enrolleeId: created.enrolleeId });
      expect(statusAfter).toMatchObject({
        ok: true,
        found: true,
        record: { coverStatus: 'ACTIVE', paymentStatus: 'PAID' },
      });
    });
  });

  describe('PlaschemaEnrolmentService env selection & AgentToolsService.checkEnrolmentStatus', () => {
    it('selects unconfigured, mock, or http adapter purely from env', () => {
      const svc = new PlaschemaEnrolmentService();

      delete process.env.PLASCHEMA_ENROLMENT_ADAPTER;
      delete process.env.PLASCHEMA_ENROLMENT_API_URL;
      delete process.env.PLASCHEMA_ENROLMENT_API_KEY;
      expect(svc.mode()).toBe('unconfigured');
      expect(svc.isLiveEnabled()).toBe(false);

      process.env.PLASCHEMA_ENROLMENT_ADAPTER = 'mock';
      expect(svc.mode()).toBe('mock');
      expect(svc.isLiveEnabled()).toBe(true);

      delete process.env.PLASCHEMA_ENROLMENT_ADAPTER;
      process.env.PLASCHEMA_ENROLMENT_API_URL = 'https://enrolment.plaschema.test';
      process.env.PLASCHEMA_ENROLMENT_API_KEY = 'key-123';
      expect(svc.mode()).toBe('http');
      expect(svc.isLiveEnabled()).toBe(true);
    });

    it('falls back to desk-officer callback when unconfigured, and speaks live status when configured', async () => {
      const enrolment = new PlaschemaEnrolmentService();
      const tools = new AgentToolsService(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        enrolment,
      );

      // 1. Unconfigured → graceful fallback
      enrolment.setAdapter(new UnconfiguredPlaschemaEnrolmentAdapter());
      const fallback = await tools.checkEnrolmentStatus('org-1', { phoneNumber: '+2348031234500' });
      expect(fallback.ok).toBe(false);
      expect(fallback.data).toMatchObject({ fallback: true, unavailable: true });
      expect(fallback.speak).toMatch(/cannot see enrolment records/i);
      expect(fallback.speak).toMatch(/callback/i);

      // 2. Mock/live → returns official enrollee ID and active cover
      enrolment.setAdapter(new MockPlaschemaEnrolmentAdapter());
      const live = await tools.checkEnrolmentStatus('org-1', { phoneNumber: '+2348031234500' });
      expect(live.ok).toBe(true);
      expect(live.data).toMatchObject({
        live: true,
        found: true,
        enrolleeId: 'PLASCHEMA/2026/00100421',
        coverStatus: 'ACTIVE',
      });
      expect(live.speak).toContain('PLASCHEMA/2026/00100421');
      expect(live.speak).toContain('General Hospital Bukuru');
    });

    it('honours custom PLASCHEMA_ENROLMENT_*_PATH overrides from env', async () => {
      const realFetch = global.fetch;
      const seenUrls: string[] = [];
      global.fetch = (async (input: any) => {
        seenUrls.push(String(input));
        return new Response(
          JSON.stringify({ enrolleeId: 'PLAS/2026/CUSTOM1', coverStatus: 'PENDING_PAYMENT', found: true }),
          { status: 200 },
        );
      }) as any;

      try {
        process.env.PLASCHEMA_ENROLMENT_API_URL = 'https://api.plaschema.pl.gov.ng/v2';
        process.env.PLASCHEMA_ENROLMENT_API_KEY = 'live-key';
        process.env.PLASCHEMA_ENROLMENT_CREATE_PATH = '/members/register';
        process.env.PLASCHEMA_ENROLMENT_STATUS_PATH = '/members/lookup';
        process.env.PLASCHEMA_ENROLMENT_ACTIVATE_PATH = '/members/confirm-payment';
        delete process.env.PLASCHEMA_ENROLMENT_ADAPTER;

        const svc = new PlaschemaEnrolmentService();
        const adapter = svc.getAdapter();
        await adapter.createEnrolment({
          organizationId: 'org-1',
          phoneNumber: '+2348030001111',
          fullName: 'Grace Pam',
          lga: 'Jos North',
          planType: 'Informal Sector Plan',
          preferredHospital: 'Plateau Specialist Hospital',
        });
        await adapter.checkStatus({ phoneNumber: '+2348030001111' });
        await adapter.confirmPaymentAndActivate({
          organizationId: 'org-1',
          phoneNumber: '+2348030001111',
          fullName: 'Grace Pam',
          lga: 'Jos North',
          planType: 'Informal Sector Plan',
          paymentReference: 'REF-1',
          amountNaira: 12000,
        });

        expect(seenUrls[0]).toBe('https://api.plaschema.pl.gov.ng/v2/members/register');
        expect(seenUrls[1]).toContain('https://api.plaschema.pl.gov.ng/v2/members/lookup?');
        expect(seenUrls[2]).toBe('https://api.plaschema.pl.gov.ng/v2/members/confirm-payment');
      } finally {
        global.fetch = realFetch;
      }
    });
  });
});
