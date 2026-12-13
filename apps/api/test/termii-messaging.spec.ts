import {
  TermiiService,
  prepareTermiiSmsText,
  sanitizeTermiiSenderId,
  toTermiiPhone,
} from '../src/messaging/termii.service';

describe('Termii Messaging Integration (SMS, Bulk SMS, WhatsApp & Special Characters)', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  beforeEach(() => {
    process.env.TERMII_API_KEY = 'tlv_test_key_123';
    process.env.TERMII_BASE_URL = 'https://v3.api.termii.com';
    process.env.TERMII_SENDER_ID = 'PLASCHEMA';
    process.env.TERMII_SMS_CHANNEL = 'dnd';
    process.env.TERMII_WHATSAPP_DEVICE_ID = 'dev-uuid-123';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
  });

  it('normalizes Nigerian and international phone numbers and rejects placeholders', () => {
    expect(toTermiiPhone('08031234567')).toBe('2348031234567');
    expect(toTermiiPhone('+234 803-123-4567')).toBe('2348031234567');
    expect(toTermiiPhone('8031234567')).toBe('2348031234567');
    expect(toTermiiPhone('00000000000')).toBeNull();
    expect(toTermiiPhone('')).toBeNull();
    expect(toTermiiPhone('12345')).toBeNull();
  });

  it('enforces Termii 3-11 char alphanumeric Sender ID rules', () => {
    expect(sanitizeTermiiSenderId('PLASCHEMA')).toBe('PLASCHEMA');
    expect(sanitizeTermiiSenderId('PLASCHEMA-NG 2026')).toBe('PLASCHEMANG');
    expect(sanitizeTermiiSenderId('ab')).toBe('PLASCHEMA');
  });

  it('normalizes PLASCHEMA non-GSM special characters (₦, —, •, emojis) to GSM-7 plain SMS', () => {
    const raw = '📷 PLASCHEMA Receipt — Amount: ₦12,000 • Helpline: 0800-000-0779';
    const prepared = prepareTermiiSmsText(raw);
    expect(prepared.type).toBe('plain');
    expect(prepared.text).toBe('PLASCHEMA Receipt - Amount: NGN 12,000 - Helpline: 0800-000-0779');
    expect(prepared.replacedChars).toEqual(
      expect.arrayContaining(['₦ -> NGN', '—/– -> -', '•/· -> -', 'emoji stripped']),
    );
    expect(prepared.estimatedSegments).toBe(1);
  });

  it('auto-switches to unicode when preserveUnicode=true and non-GSM characters are present', () => {
    const prepared = prepareTermiiSmsText('Amount: ₦12,000', { preserveUnicode: true });
    expect(prepared.type).toBe('unicode');
    expect(prepared.text).toBe('Amount: ₦12,000');
  });

  it('sends single SMS to POST /api/sms/send with Termii payload shape', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    global.fetch = (async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 'ok', message_id: 'msg-1', balance: 29.5 }),
      } as any;
    }) as any;

    const svc = new TermiiService();
    const res = await svc.sendSms({
      to: '08031234567',
      message: 'Amount Paid: ₦12,000 — PLASCHEMA',
    });

    expect(res.ok).toBe(true);
    expect(res.messageId).toBe('msg-1');
    expect(res.encoding).toBe('plain');
    expect(calls[0].url).toBe('https://v3.api.termii.com/api/sms/send');
    expect(calls[0].body).toMatchObject({
      api_key: 'tlv_test_key_123',
      to: '2348031234567',
      from: 'PLASCHEMA',
      sms: 'Amount Paid: NGN 12,000 - PLASCHEMA',
      type: 'plain',
      channel: 'dnd',
    });
  });

  it('deduplicates, drops invalid numbers, and chunks Bulk SMS to POST /api/sms/send/bulk', async () => {
    const batches: any[] = [];
    global.fetch = (async (url: any, init: any) => {
      batches.push({ url: String(url), body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 'ok', message_id: `bulk-${batches.length}` }),
      } as any;
    }) as any;

    const svc = new TermiiService();
    const res = await svc.sendBulkSms({
      to: ['08031234567', '+2348031234567', '00000000000', '08061112222', '07031112222'],
      message: 'PLASCHEMA renewal reminder',
      batchSize: 2,
    });

    expect(res.ok).toBe(true);
    expect(res.totalSent).toBe(3);
    expect(res.skippedInvalid).toBe(1);
    expect(res.batches).toBe(2);
    expect(batches[0].url).toBe('https://v3.api.termii.com/api/sms/send/bulk');
    expect(batches[0].body.to).toEqual(['2348031234567', '2348061112222']);
    expect(batches[1].body.to).toEqual(['2347031112222']);
  });

  it('sends WhatsApp template messages to POST /api/send/template', async () => {
    const calls: Array<{ url: string; body: any }> = [];
    global.fetch = (async (url: any, init: any) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return {
        ok: true,
        status: 200,
        json: async () => ({ code: 'ok', message_id: 'wa-tpl-1' }),
      } as any;
    }) as any;

    const svc = new TermiiService();
    const res = await svc.sendWhatsAppTemplate({
      to: '08031234567',
      templateId: 'tpl-abc-123',
      data: { '1': 'Steven', '2': 'Active' },
    });

    expect(res.ok).toBe(true);
    expect(res.messageId).toBe('wa-tpl-1');
    expect(calls[0].url).toBe('https://v3.api.termii.com/api/send/template');
    expect(calls[0].body).toEqual({
      api_key: 'tlv_test_key_123',
      phone_number: '2348031234567',
      device_id: 'dev-uuid-123',
      template_id: 'tpl-abc-123',
      data: { '1': 'Steven', '2': 'Active' },
    });
  });
});
