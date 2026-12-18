import { Injectable, Logger } from '@nestjs/common';

/**
 * Official GSM 03.38 7-bit basic + extension character set supported by
 * Termii `type: "plain"` SMS without falling back to 70-char Unicode segments.
 *
 * Notice what is NOT in GSM-7 (and IS used in PLASCHEMA copy):
 *   - ₦ (U+20A6 Naira sign) -> must normalize to "NGN " for plain SMS
 *   - — / – (em/en dash)    -> normalize to "-"
 *   - • / · (bullets/dot)   -> normalize to "-"
 *   - ‘ ’ “ ” …             -> normalize to ASCII ' " ...
 *   - Emojis (📷 ✅ 📅)      -> strip for plain SMS (or use type: "unicode")
 */
const GSM7_ALLOWED_RE =
  /^[\n\r\x20-\x7E£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà€^{}\\[~\]|]*$/;

export type TermiiSmsChannel = 'dnd' | 'generic' | 'whatsapp';
export type TermiiMessageType = 'plain' | 'unicode';

export interface PreparedTermiiText {
  text: string;
  type: TermiiMessageType;
  replacedChars: string[];
  estimatedSegments: number;
}

export interface TermiiSendResult {
  ok: boolean;
  messageId?: string;
  balance?: number;
  encoding?: TermiiMessageType;
  replacedChars?: string[];
  error?: string;
}

export interface TermiiBulkSendResult {
  ok: boolean;
  totalRequested: number;
  totalSent: number;
  skippedInvalid: number;
  batches: number;
  encoding: TermiiMessageType;
  estimatedSegmentsPerRecipient: number;
  replacedChars: string[];
  messageIds: string[];
  errors: string[];
}

/**
 * Normalize a Nigerian or international phone number to Termii's required format:
 * digits only in international format WITHOUT a leading "+" (e.g. "2348031234567").
 * Returns null for blank, short, or placeholder numbers like "00000000000".
 */
export function toTermiiPhone(raw?: string | null): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/\D/g, '');
  if (!digits) return null;
  // Reject all-zero placeholders (common in legacy Formal CSV rows)
  if (/^0+$/.test(digits)) return null;
  // Nigerian local format: 08031234567 -> 2348031234567
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = '234' + digits.slice(1);
  } else if (digits.length === 10 && /^[789]\d{9}$/.test(digits)) {
    digits = '234' + digits;
  } else if (digits.startsWith('00') && digits.length > 10) {
    digits = digits.slice(2);
  }
  // E.164 international phone numbers are 10–15 digits
  if (digits.length < 10 || digits.length > 15) return null;
  return digits;
}

/**
 * Validate a Termii Sender ID per official Termii docs:
 * alphanumeric (or numeric) 3 to 11 characters, no spaces or special symbols.
 */
export function sanitizeTermiiSenderId(raw?: string | null): string {
  const cleaned = String(raw ?? 'PLASCHEMA')
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(0, 11);
  return cleaned.length >= 3 ? cleaned : 'PLASCHEMA';
}

/**
 * Prepare a PLASCHEMA message for Termii SMS per Termii's GSM-7 vs Unicode rules.
 *
 * When `preserveUnicode` is false (default for transactional & bulk SMS):
 *   - Replaces Nigerian Naira sign `₦` -> `NGN `
 *   - Replaces typographic dashes/bullets/smart quotes/ellipsis with GSM-7 ASCII
 *   - Strips emojis so messages stay 160 chars/segment (`type: "plain"`)
 *   - Auto-switches to `type: "unicode"` if any non-GSM character still remains
 */
export function prepareTermiiSmsText(
  raw: string,
  opts?: { preserveUnicode?: boolean },
): PreparedTermiiText {
  const replaced = new Set<string>();
  let text = String(raw ?? '').replace(/\r\n/g, '\n').trim();

  if (!opts?.preserveUnicode) {
    const replacements: Array<[RegExp, string, string]> = [
      [/₦\s*/g, 'NGN ', '₦ -> NGN'],
      [/[—–]/g, '-', '—/– -> -'],
      [/[•·]/g, '-', '•/· -> -'],
      [/[‘’]/g, "'", "‘/’ -> '"],
      [/[“”]/g, '"', '“/” -> "'],
      [/…/g, '...', '… -> ...'],
      [/\u00A0/g, ' ', 'NBSP -> space'],
      // Strip emojis / pictographs that force 70-char Unicode segments on SMS
      [/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, '', 'emoji stripped'],
    ];
    for (const [re, sub, label] of replacements) {
      if (re.test(text)) {
        replaced.add(label);
        text = text.replace(re, sub);
      }
    }
    text = text.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  const isGsm = GSM7_ALLOWED_RE.test(text);
  const type: TermiiMessageType = isGsm ? 'plain' : 'unicode';
  const singleLimit = type === 'plain' ? 160 : 70;
  const multiLimit = type === 'plain' ? 153 : 67;
  const estimatedSegments =
    text.length === 0
      ? 0
      : text.length <= singleLimit
        ? 1
        : Math.ceil(text.length / multiLimit);

  return {
    text,
    type,
    replacedChars: [...replaced],
    estimatedSegments,
  };
}

@Injectable()
export class TermiiService {
  private readonly logger = new Logger(TermiiService.name);

  get apiKey(): string {
    return (process.env.TERMII_API_KEY || '').trim();
  }

  get baseUrl(): string {
    return (process.env.TERMII_BASE_URL || 'https://v3.api.termii.com')
      .trim()
      .replace(/\/+$/, '');
  }

  get defaultSenderId(): string {
    return sanitizeTermiiSenderId(process.env.TERMII_SENDER_ID || 'PLASCHEMA');
  }

  get defaultSmsChannel(): TermiiSmsChannel {
    const ch = (process.env.TERMII_SMS_CHANNEL || 'dnd').trim().toLowerCase();
    return ch === 'generic' || ch === 'dnd' || ch === 'whatsapp' ? ch : 'dnd';
  }

  get whatsappDeviceId(): string {
    return (process.env.TERMII_WHATSAPP_DEVICE_ID || '').trim();
  }

  isConfigured(): boolean {
    return this.apiKey.length > 0;
  }

  /**
   * Read-only Termii account status (wallet balance + approved sender IDs).
   * Never exposes the API key.
   */
  async getStatus(): Promise<{
    configured: boolean;
    baseUrl: string;
    defaultSenderId: string;
    defaultChannel: TermiiSmsChannel;
    whatsappDeviceConfigured: boolean;
    balance?: number;
    currency?: string;
    approvedSenderIds: Array<{ senderId: string; status: string; company?: string }>;
    senderIdApproved: boolean;
    error?: string;
  }> {
    if (!this.isConfigured()) {
      return {
        configured: false,
        baseUrl: this.baseUrl,
        defaultSenderId: this.defaultSenderId,
        defaultChannel: this.defaultSmsChannel,
        whatsappDeviceConfigured: Boolean(this.whatsappDeviceId),
        approvedSenderIds: [],
        senderIdApproved: false,
        error: 'TERMII_API_KEY is not configured.',
      };
    }

    try {
      const [balRes, sidRes] = await Promise.all([
        fetch(`${this.baseUrl}/api/get-balance?api_key=${encodeURIComponent(this.apiKey)}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        }),
        fetch(`${this.baseUrl}/api/sender-id?api_key=${encodeURIComponent(this.apiKey)}`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(10_000),
        }),
      ]);

      const balJson: any = await balRes.json().catch(() => ({}));
      const sidJson: any = await sidRes.json().catch(() => ({}));
      const content = Array.isArray(sidJson?.content) ? sidJson.content : [];
      const approvedSenderIds: Array<{ senderId: string; status: string; company?: string }> = content.map((item: any) => ({
        senderId: String(item.sender_id ?? item.senderId ?? ''),
        status: String(item.status ?? 'unknown'),
        company: item.company ? String(item.company) : undefined,
      }));
      const senderIdApproved = approvedSenderIds.some(
        (s) =>
          s.senderId.toLowerCase() === this.defaultSenderId.toLowerCase() &&
          /active|approved/i.test(s.status),
      );

      return {
        configured: true,
        baseUrl: this.baseUrl,
        defaultSenderId: this.defaultSenderId,
        defaultChannel: this.defaultSmsChannel,
        whatsappDeviceConfigured: Boolean(this.whatsappDeviceId),
        balance: typeof balJson?.balance === 'number' ? balJson.balance : undefined,
        currency: balJson?.currency ? String(balJson.currency) : undefined,
        approvedSenderIds,
        senderIdApproved,
        ...(!balRes.ok ? { error: balJson?.message || `HTTP ${balRes.status}` } : {}),
      };
    } catch (err: any) {
      return {
        configured: true,
        baseUrl: this.baseUrl,
        defaultSenderId: this.defaultSenderId,
        defaultChannel: this.defaultSmsChannel,
        whatsappDeviceConfigured: Boolean(this.whatsappDeviceId),
        approvedSenderIds: [],
        senderIdApproved: false,
        error: err?.message || String(err),
      };
    }
  }

  /**
   * Send a single SMS via Termii Messaging API (`POST /api/sms/send`).
   */
  async sendSms(params: {
    to: string;
    message: string;
    from?: string;
    channel?: TermiiSmsChannel;
    preserveUnicode?: boolean;
  }): Promise<TermiiSendResult> {
    if (!this.isConfigured()) {
      return { ok: false, error: 'TERMII_API_KEY is not configured.' };
    }
    const phone = toTermiiPhone(params.to);
    if (!phone) {
      return { ok: false, error: `Invalid recipient phone number: ${params.to}` };
    }
    const prepared = prepareTermiiSmsText(params.message, {
      preserveUnicode: params.preserveUnicode,
    });
    if (!prepared.text) {
      return { ok: false, error: 'SMS message body is empty.' };
    }

    const payload = {
      api_key: this.apiKey,
      to: phone,
      from: sanitizeTermiiSenderId(params.from || this.defaultSenderId),
      sms: prepared.text,
      type: prepared.type,
      channel: params.channel || this.defaultSmsChannel,
    };

    try {
      const res = await fetch(`${this.baseUrl}/api/sms/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      const json: any = await res.json().catch(() => ({}));
      if (res.ok && (json?.code === 'ok' || json?.message_id)) {
        return {
          ok: true,
          messageId: json.message_id ? String(json.message_id) : undefined,
          balance: typeof json.balance === 'number' ? json.balance : undefined,
          encoding: prepared.type,
          replacedChars: prepared.replacedChars,
        };
      }
      const errMsg = json?.message || `Termii HTTP ${res.status}`;
      this.logger.warn(`termii_sms_failed to=${phone} status=${res.status} error=${errMsg}`);
      return {
        ok: false,
        encoding: prepared.type,
        replacedChars: prepared.replacedChars,
        error: String(errMsg),
      };
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      this.logger.warn(`termii_sms_exception to=${phone} error=${errMsg}`);
      return { ok: false, encoding: prepared.type, error: errMsg };
    }
  }

  /**
   * Send Bulk SMS via Termii Bulk Messaging API (`POST /api/sms/send/bulk`).
   * Automatically deduplicates, drops invalid/placeholder numbers (e.g. 00000000000),
   * sanitizes non-GSM characters, and sends in safe batches of up to 100 recipients.
   */
  async sendBulkSms(params: {
    to: string[];
    message: string;
    from?: string;
    channel?: 'dnd' | 'generic';
    preserveUnicode?: boolean;
    batchSize?: number;
  }): Promise<TermiiBulkSendResult> {
    const prepared = prepareTermiiSmsText(params.message, {
      preserveUnicode: params.preserveUnicode,
    });
    const uniquePhones: string[] = [];
    const seen = new Set<string>();
    let skippedInvalid = 0;

    for (const raw of params.to || []) {
      const norm = toTermiiPhone(raw);
      if (!norm) {
        skippedInvalid++;
        continue;
      }
      if (!seen.has(norm)) {
        seen.add(norm);
        uniquePhones.push(norm);
      }
    }

    if (!this.isConfigured()) {
      return {
        ok: false,
        totalRequested: (params.to || []).length,
        totalSent: 0,
        skippedInvalid,
        batches: 0,
        encoding: prepared.type,
        estimatedSegmentsPerRecipient: prepared.estimatedSegments,
        replacedChars: prepared.replacedChars,
        messageIds: [],
        errors: ['TERMII_API_KEY is not configured.'],
      };
    }

    if (uniquePhones.length === 0 || !prepared.text) {
      return {
        ok: false,
        totalRequested: (params.to || []).length,
        totalSent: 0,
        skippedInvalid,
        batches: 0,
        encoding: prepared.type,
        estimatedSegmentsPerRecipient: prepared.estimatedSegments,
        replacedChars: prepared.replacedChars,
        messageIds: [],
        errors: [uniquePhones.length === 0 ? 'No valid recipient phone numbers.' : 'SMS message body is empty.'],
      };
    }

    // Termii allows up to 10,000 per bulk call; default 100/batch avoids timeouts and isolates failures.
    const chunkSize = Math.min(Math.max(1, params.batchSize ?? 100), 10_000);
    const sender = sanitizeTermiiSenderId(params.from || this.defaultSenderId);
    const channel = params.channel || (this.defaultSmsChannel === 'whatsapp' ? 'dnd' : this.defaultSmsChannel);
    const messageIds: string[] = [];
    const errors: string[] = [];
    let totalSent = 0;
    let batches = 0;

    for (let i = 0; i < uniquePhones.length; i += chunkSize) {
      const chunk = uniquePhones.slice(i, i + chunkSize);
      batches++;
      try {
        const res = await fetch(`${this.baseUrl}/api/sms/send/bulk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            api_key: this.apiKey,
            to: chunk,
            from: sender,
            sms: prepared.text,
            type: prepared.type,
            channel,
          }),
          signal: AbortSignal.timeout(25_000),
        });
        const json: any = await res.json().catch(() => ({}));
        if (res.ok && (json?.code === 'ok' || json?.message_id)) {
          totalSent += chunk.length;
          if (json.message_id) messageIds.push(String(json.message_id));
        } else {
          errors.push(`Batch ${batches}: ${json?.message || `HTTP ${res.status}`}`);
        }
      } catch (err: any) {
        errors.push(`Batch ${batches}: ${err?.message || String(err)}`);
      }
    }

    return {
      ok: totalSent > 0 && errors.length === 0,
      totalRequested: (params.to || []).length,
      totalSent,
      skippedInvalid,
      batches,
      encoding: prepared.type,
      estimatedSegmentsPerRecipient: prepared.estimatedSegments,
      replacedChars: prepared.replacedChars,
      messageIds,
      errors,
    };
  }

  /**
   * Send a WhatsApp message via Termii's Messaging API (`POST /api/sms/send`, `channel: "whatsapp"`).
   * Preserves full Unicode (₦, emojis, formatting) since WhatsApp supports UTF-8 natively.
   */
  async sendWhatsAppText(params: {
    to: string;
    message: string;
    from?: string;
    mediaUrl?: string;
    mediaCaption?: string;
  }): Promise<TermiiSendResult> {
    if (!this.isConfigured()) {
      return { ok: false, error: 'TERMII_API_KEY is not configured.' };
    }
    const phone = toTermiiPhone(params.to);
    if (!phone) {
      return { ok: false, error: `Invalid WhatsApp phone number: ${params.to}` };
    }
    const payload: Record<string, unknown> = {
      api_key: this.apiKey,
      to: phone,
      from: sanitizeTermiiSenderId(params.from || this.defaultSenderId),
      sms: params.message,
      type: 'plain',
      channel: 'whatsapp',
    };
    if (params.mediaUrl) {
      payload.media = {
        url: params.mediaUrl,
        ...(params.mediaCaption ? { caption: params.mediaCaption } : {}),
      };
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/sms/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      const json: any = await res.json().catch(() => ({}));
      if (res.ok && (json?.code === 'ok' || json?.message_id)) {
        return {
          ok: true,
          messageId: json.message_id ? String(json.message_id) : undefined,
          balance: typeof json.balance === 'number' ? json.balance : undefined,
        };
      }
      return { ok: false, error: String(json?.message || `Termii WhatsApp HTTP ${res.status}`) };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  }

  /**
   * Send a Meta-approved WhatsApp Template message via Termii High-Volume WhatsApp API
   * (`POST /api/send/template`). Required for business-initiated WhatsApp outreach.
   */
  async sendWhatsAppTemplate(params: {
    to: string;
    templateId: string;
    data: Record<string, string | number>;
    deviceId?: string;
    mediaUrl?: string;
    mediaCaption?: string;
  }): Promise<TermiiSendResult> {
    if (!this.isConfigured()) {
      return { ok: false, error: 'TERMII_API_KEY is not configured.' };
    }
    const phone = toTermiiPhone(params.to);
    if (!phone) {
      return { ok: false, error: `Invalid WhatsApp phone number: ${params.to}` };
    }
    const deviceId = (params.deviceId || this.whatsappDeviceId).trim();
    if (!deviceId) {
      return {
        ok: false,
        error: 'TERMII_WHATSAPP_DEVICE_ID is not set (required by Termii /api/send/template).',
      };
    }
    if (!params.templateId?.trim()) {
      return { ok: false, error: 'templateId is required for Termii WhatsApp template messages.' };
    }

    const payload: Record<string, unknown> = {
      api_key: this.apiKey,
      phone_number: phone,
      device_id: deviceId,
      template_id: params.templateId.trim(),
      data: params.data || {},
    };
    if (params.mediaUrl) {
      payload.media = {
        url: params.mediaUrl,
        ...(params.mediaCaption ? { caption: params.mediaCaption } : {}),
      };
    }

    try {
      const res = await fetch(`${this.baseUrl}/api/send/template`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      const json: any = await res.json().catch(() => ({}));
      if (res.ok && (json?.code === 'ok' || json?.message_id)) {
        return {
          ok: true,
          messageId: json.message_id ? String(json.message_id) : undefined,
          balance: typeof json.balance === 'number' ? json.balance : undefined,
        };
      }
      return { ok: false, error: String(json?.message || `Termii Template HTTP ${res.status}`) };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  }
}
