/**
 * Whether each provider ANSWERS, rather than whether a variable is set.
 *
 * Every readiness surface in this codebase reported a provider as working
 * because its key was non-empty. A key that is revoked, mistyped, out of
 * credit, or belongs to a different account looks identical — every screen is
 * green and the first thing that discovers the truth is a citizen on the
 * phone. That exact failure already happened on the carrier: a valid Twilio
 * SID and token beside a number from a different account, with the voice
 * report saying "A call will connect and be answered".
 *
 * So the assertions here are about the three states and the honesty of each:
 * a refusal is reported verbatim, an unreachable provider is a failure and not
 * a pass, "not configured" is distinct from "broken", and no credential value
 * ever appears in a response.
 */
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomBytes } from 'crypto';
import * as bcrypt from 'bcryptjs';
import { prisma, encryptSecret } from '@ace/database';
import { clearProviderCheckCache } from '../src/diagnostics/provider-health.service';
import { createTestApp } from './support/create-test-app';

describe('provider health', () => {
  let app: INestApplication;
  let orgId: string;
  let ownerToken: string;
  let operatorToken: string;
  let agentToken: string;

  jest.setTimeout(60000);

  const DEEPGRAM = 'dg_live_key_000000000000';
  const SPITCH = 'sp_live_key_000000000000';
  const OPENAI = 'sk_live_key_000000000000';
  const RESEND = 're_live_key_000000000000';
  const PAYSTACK = 'sk_live_paystack_0000000';
  const ENROLMENT_KEY = 'enrol_live_key_00000000';
  const TWILIO_SID = 'AC_live_sid_00000000000';
  const TWILIO_TOKEN = 'tw_live_token_000000000';
  const META = 'EAAmeta_token_0000000000';

  const saved: Record<string, string | undefined> = {};
  const setEnv = (k: string, v: string | undefined) => {
    if (!(k in saved)) saved[k] = process.env[k];
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  };

  let realFetch: typeof globalThis.fetch;
  let seen: string[] = [];

  /**
   * Answers per host. The default is the happy path; `refuse` and `down` set
   * what one named provider does, so each test changes exactly one thing.
   */
  const providersRespond = (
    opts: { refuse?: string; down?: string } = {}
  ) => {
    globalThis.fetch = (async (input: any) => {
      const url = String(input);
      seen.push(url);
      const host = new URL(url).host;
      if (opts.down && host.includes(opts.down)) throw new Error('ECONNREFUSED');
      if (opts.refuse && host.includes(opts.refuse)) {
        return new Response('{"error":"invalid api key"}', { status: 401 });
      }
      return new Response('{"ok":true}', { status: 200 });
    }) as any;
  };

  beforeAll(async () => {
    process.env.JWT_SECRET ??= 'test_jwt_secret_that_is_at_least_32_chars_long';
    process.env.JWT_REFRESH_SECRET ??= 'test_jwt_refresh_secret_at_least_32_chars';
    process.env.ENCRYPTION_KEY ??= randomBytes(32).toString('base64');
    realFetch = globalThis.fetch;

    app = await createTestApp();

    const org = await prisma.organization.create({
      data: { name: 'Provider Agency', slug: `prov-${randomBytes(4).toString('hex')}`, industry: 'GOVERNMENT' },
    });
    orgId = org.id;

    const mk = async (role: 'OWNER' | 'AGENT', isPlatformAdmin = false) => {
      const email = `prov.${role.toLowerCase()}.${randomBytes(4).toString('hex')}@prov.test`;
      const password = 'ProviderPassw0rd!';
      await prisma.user.create({
        data: {
          organizationId: orgId, email, fullName: `${role}`, role,
          passwordHash: await bcrypt.hash(password, 10), isPlatformAdmin, emailVerifiedAt: new Date(),
        },
      });
      const res = await request(app.getHttpServer()).post('/api/auth/login').send({ email, password });
      return res.body.accessToken as string;
    };
    ownerToken = await mk('OWNER');
    operatorToken = await mk('OWNER', true);
    agentToken = await mk('AGENT');
  });

  afterAll(async () => {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
    await prisma.whatsAppConfig.deleteMany({ where: { organizationId: orgId } });
    await prisma.hostedAgentConfig.deleteMany({ where: { organizationId: orgId } });
    await prisma.user.deleteMany({ where: { organizationId: orgId } });
    await prisma.organization.delete({ where: { id: orgId } }).catch(() => undefined);
    await app.close();
  });

  beforeEach(async () => {
    clearProviderCheckCache();
    seen = [];
    setEnv('DEEPGRAM_API_KEY', DEEPGRAM);
    setEnv('SPITCH_API_KEY', SPITCH);
    setEnv('OPENAI_API_KEY', OPENAI);
    setEnv('RESEND_API_KEY', RESEND);
    setEnv('EMAIL_PROVIDER', 'resend');
    setEnv('EMAIL_FROM', undefined);
    setEnv('BREVO_API_KEY', undefined);
    setEnv('SENDGRID_API_KEY', undefined);
    setEnv('POSTMARK_SERVER_TOKEN', undefined);
    setEnv('MAILGUN_API_KEY', undefined);
    setEnv('SUPABASE_URL', undefined);
    setEnv('SUPABASE_SERVICE_ROLE_KEY', undefined);
    setEnv('STORAGE_DIR', require('path').join(require('os').tmpdir(), `provider-health-${process.pid}`));
    setEnv('QDRANT_URL', 'https://qdrant.example');
    setEnv('QDRANT_API_KEY', undefined);
    setEnv('WHATSAPP_ACCESS_TOKEN', undefined);
    setEnv('WHATSAPP_PHONE_NUMBER_ID', undefined);
    setEnv('WHATSAPP_BUSINESS_ID', undefined);
    setEnv('LLM_BASE_URL', undefined);
    setEnv('PAYSTACK_SECRET_KEY', undefined);
    setEnv('PAYMENT_PROVIDER', undefined);
    setEnv('PLASCHEMA_ENROLMENT_API_URL', undefined);
    setEnv('PLASCHEMA_ENROLMENT_API_KEY', undefined);
    setEnv('PLASCHEMA_ENROLMENT_ADAPTER', undefined);
    setEnv('TWILIO_ACCOUNT_SID', undefined);
    setEnv('TWILIO_AUTH_TOKEN', undefined);
    setEnv('TWILIO_PHONE_NUMBER', undefined);
    providersRespond();
    await prisma.whatsAppConfig.deleteMany({ where: { organizationId: orgId } });
    await prisma.hostedAgentConfig.deleteMany({ where: { organizationId: orgId } });
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const get = (token = operatorToken) =>
    request(app.getHttpServer()).get('/api/diagnostics/providers').set('Authorization', `Bearer ${token}`);

  const find = (body: any, id: string) => body.providers.find((p: any) => p.id === id);

  it('is OWNER/ADMIN only', async () => {
    expect((await get(agentToken)).status).toBe(403);
    expect((await get(ownerToken)).status).toBe(200);
  });

  it('actually asks every configured provider (Spitch, not ElevenLabs)', async () => {
    await get();
    expect(seen.some((u) => u.includes('api.deepgram.com'))).toBe(true);
    expect(seen.some((u) => u.includes('api.spitch.app'))).toBe(true);
    expect(seen.some((u) => u.includes('api.elevenlabs.io'))).toBe(false);
    expect(seen.some((u) => u.includes('api.openai.com'))).toBe(true);
    expect(seen.some((u) => u.includes('qdrant.example'))).toBe(true);
    expect(seen.some((u) => u.includes('api.resend.com'))).toBe(true);
  });

  it('reports ok when every core provider accepts its credential', async () => {
    const { body } = await get();
    for (const id of ['deepgram', 'spitch', 'openai', 'qdrant', 'file-storage', 'email']) {
      expect(find(body, id).state).toBe('ok');
    }
    expect(find(body, 'elevenlabs')).toBeUndefined();
    expect(find(body, 'whatsapp').state).toBe('not_configured');
    expect(find(body, 'paystack').state).toBe('not_configured');
    expect(find(body, 'plaschema-enrolment').state).toBe('not_configured');
    expect(find(body, 'twilio-sms').state).toBe('not_configured');
    expect(body.summary).toMatch(/not configured/i);
  });

  it('checks a Responses API voice model (gpt-6.2-sol) on /responses, and gpt-4.1 on /chat/completions', async () => {
    setEnv('LOCAL_VOICE_LLM_MODEL', 'gpt-6.2-sol');
    let res = await get();
    expect(find(res.body, 'openai').state).toBe('ok');
    expect(seen.some((u) => u.endsWith('/v1/responses'))).toBe(true);
    expect(seen.some((u) => u.endsWith('/chat/completions'))).toBe(false);
    clearProviderCheckCache();
    seen = [];
    setEnv('LOCAL_VOICE_LLM_MODEL', 'gpt-4.1');
    res = await get();
    expect(find(res.body, 'openai').state).toBe('ok');
    expect(seen.some((u) => u.endsWith('/chat/completions'))).toBe(true);
    setEnv('LOCAL_VOICE_LLM_MODEL', undefined);
  });

  it('reports a REFUSED key as failed, quoting the provider', async () => {
    providersRespond({ refuse: 'api.deepgram.com' });
    const { body } = await get();
    const dg = find(body, 'deepgram');
    expect(dg.state).toBe('failed');
    expect(dg.detail).toMatch(/HTTP 401/);
    expect(dg.detail).toMatch(/invalid api key/);
    expect(body.summary).toMatch(/refusal/i);
  });

  it('reports an UNREACHABLE provider as failed, not as working', async () => {
    providersRespond({ down: 'api.openai.com' });
    const { body } = await get();
    const openai = find(body, 'openai');
    expect(openai.state).toBe('failed');
    expect(openai.detail).toMatch(/Could not reach OpenAI/);
    expect(openai.consequence).toMatch(/falls back to a fixed reply/);
  });

  it('separates NOT CONFIGURED from broken', async () => {
    setEnv('RESEND_API_KEY', undefined);
    setEnv('BREVO_API_KEY', undefined);
    setEnv('SENDGRID_API_KEY', undefined);
    setEnv('POSTMARK_SERVER_TOKEN', undefined);
    setEnv('MAILGUN_API_KEY', undefined);
    setEnv('EMAIL_PROVIDER', undefined);

    const { body } = await get();
    const email = find(body, 'email');
    expect(email.state).toBe('not_configured');
    expect(email.detail).toMatch(/RESEND_API_KEY/);
    expect(email.detail).toMatch(/BREVO_API_KEY/);
    expect(email.consequence).toMatch(/invitation|password reset/i);
    expect(seen.some((u) => u.includes('api.resend.com'))).toBe(false);
  });

  it('checks file storage on this server\'s disk, the only storage there is', async () => {
    const { body } = await get();
    expect(find(body, 'file-storage').state).toBe('ok');
    expect(find(body, 'supabase-storage')).toBeUndefined();
  });

  it('probes Paystack, PLASCHEMA Enrolment API, and Twilio SMS when configured', async () => {
    setEnv('PAYSTACK_SECRET_KEY', PAYSTACK);
    setEnv('PLASCHEMA_ENROLMENT_API_URL', 'https://enrol.plaschema.test');
    setEnv('PLASCHEMA_ENROLMENT_API_KEY', ENROLMENT_KEY);
    setEnv('TWILIO_ACCOUNT_SID', TWILIO_SID);
    setEnv('TWILIO_AUTH_TOKEN', TWILIO_TOKEN);
    setEnv('TWILIO_PHONE_NUMBER', '+12025550199');

    const { body } = await get();
    expect(find(body, 'paystack').state).toBe('ok');
    expect(find(body, 'plaschema-enrolment').state).toBe('ok');
    expect(find(body, 'twilio-sms').state).toBe('ok');
    expect(seen.some((u) => u.includes('api.paystack.co'))).toBe(true);
    expect(seen.some((u) => u.includes('enrol.plaschema.test'))).toBe(true);
    expect(seen.some((u) => u.includes('api.twilio.com'))).toBe(true);
  });

  it('checks each WhatsApp line with its own stored token', async () => {
    await prisma.whatsAppConfig.create({
      data: {
        organizationId: orgId, phoneNumberId: 'pnid_live', whatsappBusinessId: 'waba_live',
        accessToken: encryptSecret(META), displayPhoneNumber: '+234 803 000 1111',
        webhookVerifyToken: encryptSecret('verify'), isActive: true,
      },
    });
    const { body } = await get();
    expect(find(body, 'whatsapp').state).toBe('ok');
    expect(seen.some((u) => u.includes('graph.facebook.com/v21.0/pnid_live'))).toBe(true);
  });

  it('reports an expired Meta token as failed, naming the line', async () => {
    await prisma.whatsAppConfig.create({
      data: {
        organizationId: orgId, phoneNumberId: 'pnid_expired', whatsappBusinessId: 'waba_live',
        accessToken: encryptSecret(META), displayPhoneNumber: '+234 803 000 2222',
        webhookVerifyToken: encryptSecret('verify'), isActive: true,
      },
    });
    providersRespond({ refuse: 'graph.facebook.com' });
    const { body } = await get();
    const wa = find(body, 'whatsapp');
    expect(wa.state).toBe('failed');
    expect(wa.detail).toMatch(/\+234 803 000 2222/);
    expect(wa.detail).toMatch(/refused/);
  });

  it('never returns a credential value', async () => {
    setEnv('PAYSTACK_SECRET_KEY', PAYSTACK);
    setEnv('PLASCHEMA_ENROLMENT_API_URL', 'https://enrol.plaschema.test');
    setEnv('PLASCHEMA_ENROLMENT_API_KEY', ENROLMENT_KEY);
    setEnv('TWILIO_ACCOUNT_SID', TWILIO_SID);
    setEnv('TWILIO_AUTH_TOKEN', TWILIO_TOKEN);
    setEnv('TWILIO_PHONE_NUMBER', '+12025550199');
    await prisma.whatsAppConfig.create({
      data: {
        organizationId: orgId, phoneNumberId: 'pnid_live', whatsappBusinessId: 'waba_live',
        accessToken: encryptSecret(META), displayPhoneNumber: '+234 803 000 1111',
        webhookVerifyToken: encryptSecret('verify'), isActive: true,
      },
    });

    const raw = JSON.stringify((await get()).body);
    for (const secret of [DEEPGRAM, SPITCH, OPENAI, RESEND, PAYSTACK, ENROLMENT_KEY, TWILIO_TOKEN, META]) {
      expect(raw).not.toContain(secret);
    }
    expect(raw).not.toContain('v1.');
  });
  /**
   * A deployment-level Meta token makes NO agency reachable.
   *
   * `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and
   * `WHATSAPP_BUSINESS_ID` are read nowhere:
   * sending uses the agency's own stored row, and inbound is resolved by
   * Meta's `phoneNumberId` against that same table. So all three can be set,
   * visibly, while every message a citizen sends logs "no config found" — and
   * the operator has no reason to look past a dashboard that shows them set.
   */
  it('says a deployment-level Meta token does not connect any agency', async () => {
    setEnv('WHATSAPP_ACCESS_TOKEN', META);
    setEnv('WHATSAPP_PHONE_NUMBER_ID', '1319842031202307');
    setEnv('WHATSAPP_BUSINESS_ID', '1568175338085648');

    const check = find((await get()).body, 'whatsapp');
    expect(check.state).toBe('not_configured');
    // Where a line IS stored, so the reader is not left to find out.
    expect(check.detail).toContain('/api/organizations/whatsapp-config');
    expect(check.detail).toMatch(/nothing reads them/i);
    expect(check.detail).toContain('WHATSAPP_ACCESS_TOKEN');
    // Never the token itself, which is the whole point of reporting by name.
    expect(JSON.stringify((await get()).body)).not.toContain(META);
  });

  it('does not invent that warning when the deployment sets nothing', async () => {
    setEnv('WHATSAPP_ACCESS_TOKEN', undefined);
    setEnv('WHATSAPP_PHONE_NUMBER_ID', undefined);
    setEnv('WHATSAPP_BUSINESS_ID', undefined);

    const check = find((await get()).body, 'whatsapp');
    expect(check.state).toBe('not_configured');
    expect(check.detail).toContain('/api/organizations/whatsapp-config');
    expect(check.detail).not.toMatch(/nothing reads/i);
  });

  /**
   * Brevo takes a key AND a sender, and the two fail separately.
   *
   * `/v3/account` accepts any valid key, so a probe that stopped there
   * reported "Brevo accepted the credential" on an account that refuses every
   * send because EMAIL_FROM is not one of its verified senders. The cost is
   * identical to a bad key — no invitation, no verification, no password reset
   * — so it is reported as a BLOCKER, not as a note beside a green row.
   */
  describe('Brevo, where the key and the sender fail separately', () => {
    const BREVO = 'xkeysib_live_000000000000';

    /** Default: key accepted, and `senders` holds whatever is passed. */
    const brevoRespond = (senders: any) => {
      globalThis.fetch = (async (input: any) => {
        const url = String(input);
        seen.push(url);
        if (url === 'https://api.brevo.com/v3/senders') {
          if (senders === 'refused') return new Response('{"code":"unauthorized"}', { status: 403 });
          if (senders === 'threw') throw new Error('ECONNRESET');
          if (senders === 'odd-shape') return new Response('{"unexpected":true}', { status: 200 });
          return new Response(JSON.stringify({ senders }), { status: 200 });
        }
        if (url.includes('/storage/v1/bucket')) {
          return new Response(
            JSON.stringify([
              { name: 'knowledge-documents', public: false },
              { name: 'onboarding-selfies', public: false },
            ]),
            { status: 200 }
          );
        }
        return new Response('{"ok":true}', { status: 200 });
      }) as any;
    };

    beforeEach(() => {
      setEnv('RESEND_API_KEY', undefined);
      setEnv('BREVO_API_KEY', BREVO);
      setEnv('EMAIL_PROVIDER', 'brevo');
      setEnv('EMAIL_FROM', 'Care <noreply@plateaustate.gov.ng>');
    });

    it('asks Brevo whether it will accept the address we send FROM', async () => {
      brevoRespond([{ email: 'noreply@plateaustate.gov.ng', active: true }]);
      const res = await get();
      expect(seen).toContain('https://api.brevo.com/v3/account');
      expect(seen).toContain('https://api.brevo.com/v3/senders');
      expect(find(res.body, 'email').state).toBe('ok');
    });

    it('is a FAILURE when EMAIL_FROM is not a sender on the account', async () => {
      brevoRespond([{ email: 'someone.else@example.org', active: true }]);
      const check = find((await get()).body, 'email');
      // Not `ok`: the key works and no invitation can be delivered.
      expect(check.state).toBe('failed');
      expect(check.detail).toContain('noreply@plateaustate.gov.ng');
      expect(check.detail).toMatch(/not a sender on this account/i);
      // The account has just answered, so what it DOES hold is the answer
      // rather than a dead end.
      expect(check.detail).toContain('someone.else@example.org');
    });

    it('is a FAILURE when the sender exists but is not verified yet', async () => {
      brevoRespond([{ email: 'noreply@plateaustate.gov.ng', active: false }]);
      const check = find((await get()).body, 'email');
      expect(check.state).toBe('failed');
      expect(check.detail).toMatch(/not verified yet/i);
    });

    it('says the account holds NO senders rather than naming none', async () => {
      brevoRespond([]);
      expect(find((await get()).body, 'email').detail).toMatch(/holds none/i);
    });

    for (const [label, senders] of [
      ['the senders list is refused', 'refused'],
      ['the request fails outright', 'threw'],
      ['the body is not the documented shape', 'odd-shape'],
    ] as const) {
      it(`gives NO verdict when ${label}`, async () => {
        brevoRespond(senders);
        const check = find((await get()).body, 'email');
        // "Could not check" must not become "broken": a restricted key can be
        // refused at /v3/senders and send perfectly well, and inventing a
        // blocker is how the real ones stop being read.
        expect(check.state).toBe('ok');
        expect(check.detail).toMatch(/accepted the credential/i);
      });
    }

    it('never returns the Brevo key', async () => {
      brevoRespond([{ email: 'someone.else@example.org', active: true }]);
      expect(JSON.stringify((await get()).body)).not.toContain(BREVO);
    });
  });
});
