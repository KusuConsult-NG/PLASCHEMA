import * as db from '@ace/database';
import { OnboardingService } from '../src/onboarding/onboarding.service';
import { AgentToolsService } from '../src/agent-tools/agent-tools.service';
import {
  agentPromptFor,
  photoLinkChannelGuidance,
} from '../src/agent-tools/agent-tool-catalog';
import { callSystemPrompt } from '../src/voice-local/call-setup';

describe('Signed expiring photo upload link & channel-aware Sarah', () => {
  const savedEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
  });

  describe('Signed expiring web photo upload URL', () => {
    it('mints an HMAC-signed expiring URL and rejects tampered or expired signatures', () => {
      process.env.STORAGE_LINK_SECRET = 'test-signing-secret-0123456789abcdef';
      process.env.API_BASE_URL = 'https://helpline.plaschema.test';

      const token = 'abcdefghijklmnopqrstuvwxyz0123456789';
      const future = new Date(Date.now() + 3600 * 1000);
      const url = new URL(db.selfieUploadUrl(token, future));

      expect(url.pathname).toBe(`/selfie/${token}`);
      const exp = url.searchParams.get('exp');
      const sig = url.searchParams.get('sig');
      expect(exp).toBeTruthy();
      expect(sig).toBeTruthy();

      // Valid signature passes
      expect(db.verifySelfieLinkSignature(token, exp!, sig!)).toEqual({ valid: true });

      // Tampered signature fails
      expect(db.verifySelfieLinkSignature(token, exp!, sig! + 'X')).toEqual({
        valid: false,
        reason: 'invalid',
      });

      // Tampered expiry fails
      expect(db.verifySelfieLinkSignature(token, String(Number(exp) + 60), sig!)).toEqual({
        valid: false,
        reason: 'invalid',
      });

      // Expired signature fails
      const past = new Date(Date.now() - 120 * 1000);
      const expired = db.signSelfieLink(token, past);
      expect(db.verifySelfieLinkSignature(token, expired.exp, expired.sig)).toEqual({
        valid: false,
        reason: 'expired',
      });
    });
  });

  describe('OnboardingService.availablePhotoDeliveryChannel', () => {
    it('returns WHATSAPP when active WhatsApp Cloud API config exists, SMS when only Twilio SMS is set, and NONE when neither is set', async () => {
      const onboarding = new OnboardingService();

      // 1. WhatsApp configured
      jest.spyOn(db.prisma.whatsAppConfig, 'findFirst').mockResolvedValue({
        id: 'wa-1',
        organizationId: 'org-1',
        phoneNumberId: '123456789',
        accessToken: 'token-abc',
        isActive: true,
      } as any);
      expect(await onboarding.availablePhotoDeliveryChannel('org-1')).toBe('WHATSAPP');

      // 2. No WhatsApp config, Twilio SMS configured -> automatic SMS fallback
      jest.spyOn(db.prisma.whatsAppConfig, 'findFirst').mockResolvedValue(null);
      process.env.TWILIO_ACCOUNT_SID = 'AC123';
      process.env.TWILIO_AUTH_TOKEN = 'auth-token';
      process.env.TWILIO_PHONE_NUMBER = '+15551234567';
      expect(await onboarding.availablePhotoDeliveryChannel('org-1')).toBe('SMS');

      // 3. Neither configured -> NONE
      delete process.env.TWILIO_ACCOUNT_SID;
      delete process.env.TWILIO_AUTH_TOKEN;
      delete process.env.TWILIO_PHONE_NUMBER;
      expect(await onboarding.availablePhotoDeliveryChannel('org-1')).toBe('NONE');
    });
  });

  describe('Channel-aware Sarah prompt & registerEnrollee replies', () => {
    const plaschemaOrg = {
      name: 'PLASCHEMA',
      slug: 'plaschema',
      timezone: 'Africa/Lagos',
      welcomeMessage: '{greeting}! Welcome to PLASCHEMA.',
      aiPersonaPrompt: 'Your name is Sarah.',
    };

    it('injects channel-specific photo link instructions into agentPromptFor and callSystemPrompt', () => {
      expect(photoLinkChannelGuidance('WHATSAPP')).toContain('WhatsApp link');
      expect(photoLinkChannelGuidance('SMS')).toContain('SMS link');
      expect(photoLinkChannelGuidance('SMS')).toContain('do NOT say WhatsApp link');
      expect(photoLinkChannelGuidance('NONE')).toContain('NEVER promise to send a WhatsApp link or SMS link');

      const smsPrompt = agentPromptFor(plaschemaOrg, undefined, { photoLinkChannel: 'SMS' });
      expect(smsPrompt).toContain('PHOTO UPLOAD LINK CHANNEL (SMS fallback');

      const nonePrompt = callSystemPrompt(
        plaschemaOrg,
        { id: 'sarah', name: 'Sarah', gender: 'female', voiceId: 'v', greetingPhrase: 'my name is Sarah', description: '' },
        { sip_callerstatus: 'returning' },
        new Date(),
        { photoLinkChannel: 'NONE' },
      );
      expect(nonePrompt).toContain('PHOTO UPLOAD LINK CHANNEL (UNAVAILABLE');
    });

    it('says "WhatsApp link" when delivered via WhatsApp, "SMS link" when via SMS, and never promises a link when undelivered', async () => {
      jest.spyOn(db.prisma.serviceOption, 'findMany').mockResolvedValue([
        { id: '1', name: 'Informal Sector Plan', matchPhrases: ['informal'], isNoCost: false, requiresReview: false, sortOrder: 0, isActive: true } as any,
      ]);
      jest.spyOn(db.prisma.serviceLocation, 'findMany').mockResolvedValue([
        { id: 'loc-1', lga: 'Jos South', name: 'General Hospital Bukuru', isActive: true, sortOrder: 0 } as any,
      ]);
      jest.spyOn(db.prisma.contact, 'findFirst').mockResolvedValue(null);
      jest.spyOn(db.prisma.contact, 'create').mockResolvedValue({
        id: 'ref12345-0000-0000-0000-000000000000',
        organizationId: 'org-1',
        phoneNumber: '+2348031234567',
        fullName: 'Joy Sunday',
        tags: ['enrollment-pending'],
        metadata: {},
      } as any);
      jest.spyOn(db.prisma.note, 'create').mockResolvedValue({ id: 'note-1' } as any);

      const baseInput = {
        phoneNumber: '+2348031234567',
        fullName: 'Joy Sunday',
        ageOrDob: '32',
        residentialAddress: '14 Rayfield Road',
        lga: 'Jos South',
        planType: 'Informal Sector Plan',
        preferredHospital: 'General Hospital Bukuru',
      };

      const runWithDelivery = async (delivery: { delivered: boolean; via: 'WHATSAPP' | 'SMS' | null; note: string }) => {
        const fakeOnboarding = {
          requestSelfie: jest.fn().mockResolvedValue({
            id: 'selfie-1',
            uploadUrl: 'https://helpline.plaschema.test/selfie/tok?exp=999&sig=abc',
            delivery,
          }),
          availablePhotoDeliveryChannel: jest.fn(),
        } as unknown as OnboardingService;
        const tools = new AgentToolsService(
          {} as any,
          {} as any,
          {} as any,
          {} as any,
          fakeOnboarding,
          {} as any,
        );
        return tools.registerEnrollee('org-1', baseInput);
      };

      // WhatsApp active
      const waRes = await runWithDelivery({ delivered: true, via: 'WHATSAPP', note: 'Sent via WhatsApp.' });
      expect(waRes.ok).toBe(true);
      expect(waRes.speak).toContain('WhatsApp link');
      expect(waRes.speak).not.toContain('SMS link');

      // SMS fallback
      const smsRes = await runWithDelivery({ delivered: true, via: 'SMS', note: 'Sent via SMS.' });
      expect(smsRes.ok).toBe(true);
      expect(smsRes.speak).toContain('SMS link');
      expect(smsRes.speak).not.toContain('WhatsApp link');

      // Neither configured / delivery failed
      const noneRes = await runWithDelivery({ delivered: false, via: null, note: 'Unavailable.' });
      expect(noneRes.ok).toBe(true);
      expect(noneRes.speak).not.toMatch(/sent a secure (WhatsApp|SMS) link/i);
      expect(noneRes.speak).not.toMatch(/will text you a/i);
      expect(noneRes.speak).toMatch(/not available right now/i);
    });
  });
});
