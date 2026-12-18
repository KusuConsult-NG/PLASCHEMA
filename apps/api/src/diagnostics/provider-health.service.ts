import { Injectable } from '@nestjs/common';
import { usesResponsesApi, voiceReasoningEffort } from '../voice-local/llm';
import { prisma, withWhatsAppCredentials } from '@ace/database';
import { resolveEmailProvider, emailProviderProblem, verifyEmailProvider } from '../common/mailer';
import { storageDriver, storageRoot } from '../common/object-storage';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Does each provider actually answer us?
 *
 * ── Why "configured" was not an answer ──────────────────────────────────────
 *
 * Every readiness surface in this codebase reported a provider as working
 * because an environment variable was NOT EMPTY. `voice-readiness` said
 * "Text to speech (ElevenLabs): configured" on the strength of
 * `!!process.env.ELEVENLABS_API_KEY`, and the deployment check does the same
 * for the rest. A key that is revoked, mistyped, out of credit, or belongs to
 * a different account is indistinguishable from a working one — every screen
 * is green, and the first thing that discovers the truth is a citizen on the
 * phone hearing silence.
 *
 * That exact failure already happened once on the carrier: the deployment held
 * a valid Twilio SID and token beside a phone number from a different account,
 * and the voice report said "A call will connect and be answered" when no call
 * could ever arrive.
 *
 * So this ASKS each provider. One cheap, read-only request per provider —
 * listing projects, fetching models, naming the authenticated user — never a
 * request that sends a message or places a call.
 *
 * Two checks DO spend a fraction of a cent, because nothing free can tell a
 * funded account from an empty one: on 28 Nov 2026 OpenAI's model list
 * answered 200 while every phone call failed over with "You have no credits
 * remaining". So the language model is asked for ONE token, and Spitch for
 * one word of speech. Each result is reused for CHECK_CACHE_MS, so opening a
 * page repeatedly does not repeat the spend.
 *
 * ── Three states, and the middle one is the point ───────────────────────────
 *
 *  - `ok`         the provider answered us and accepted the credential;
 *  - `failed`     it answered and REFUSED, or could not be reached. The reason
 *                 is reported verbatim, because "check your configuration" is
 *                 what somebody reads instead of the actual cause;
 *  - `not_configured` no credential is set. Not a fault on its own: this
 *                 platform serves citizens on WhatsApp and by phone, and most
 *                 of these are optional. What each one costs when absent is
 *                 stated rather than left to be discovered.
 *
 * Nothing here returns a credential, and no check writes anything anywhere.
 */

export type ProviderState = 'ok' | 'failed' | 'not_configured';

export interface ProviderCheck {
  id: string;
  label: string;
  state: ProviderState;
  /** What the provider said, or why it was not asked. Never a credential. */
  detail: string;
  /** What stops working while this is not ok. */
  consequence: string;
}

const TIMEOUT_MS = 8_000;
/** How long a check that spends credit (the model's one token, Spitch's one word) is reused. */
export const CHECK_CACHE_MS = 5 * 60_000;
const spendCache = new Map<string, { at: number; result: ProviderCheck }>();
async function cached(key: string, run: () => Promise<ProviderCheck>, now = Date.now()): Promise<ProviderCheck> {
  const hit = spendCache.get(key);
  if (hit && now - hit.at < CHECK_CACHE_MS) return hit.result;
  const result = await run();
  spendCache.set(key, { at: now, result });
  return result;
}
/** For tests. */
export function clearProviderCheckCache(): void {
  spendCache.clear();
}

/**
 * Who answers for the language model: LLM_BASE_URL names it. The check used
 * to say "OpenAI" whatever it checked; on 29 Nov 2026 it reported "Could not
 * reach OpenAI" while the line ran on Gemini.
 */
export function modelProviderName(baseUrl = process.env.LLM_BASE_URL || 'https://api.openai.com/v1'): string {
  const host = (() => {
    try {
      return new URL(baseUrl).host;
    } catch {
      return baseUrl;
    }
  })();
  if (/generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com/.test(host)) return 'Gemini';
  if (/(^|\.)openai\.com$/.test(host)) return 'OpenAI';
  return host;
}

/** What an HTTP refusal from the model provider means for the phone line. */
export function modelRefusal(status: number | undefined, body: string, provider = 'OpenAI'): string {
  const b = body.toLowerCase();
  // Gemini's free tier (29 Nov 2026): 20 requests a day per model, then 429
  // "You exceeded your current quota, please check your plan and billing
  // details" — which read as "no credit" here, while the cause was the tier.
  if (/free_tier|freetier|per ?day|perday/.test(b)) {
    return `The ${provider} project is on the FREE tier and has used its daily requests: every phone call fails over to the backup line until the daily reset. Use a key from a project with billing enabled.`;
  }
  if (/insufficient_quota|no credits|billing/.test(b)) return `The ${provider} account has NO CREDIT: every phone call fails over to the backup line. Add credit under Billing.`;
  if (status === 429 && /tokens per min|request too large/.test(b)) return 'The account\'s tokens-per-minute limit is too low for the call script: calls fail over. Raise it under Limits.';
  if (status === 429) return 'The account is being rate limited: calls may fail over.';
  if (status === 401 || status === 403) return 'The key was refused.';
  return `HTTP ${status ?? '?'}.`;
}

/**
 * A provider answered, or it did not. Never throws — a failed check is data.
 * Includes a 1-retry guard on transient network/5xx/timeout blips so 1-second
 * vendor hiccups do not trigger false uptime alerts.
 */
async function probe(
  url: string,
  init: RequestInit & { headers?: Record<string, string> }
): Promise<{ ok: boolean; status?: number; body?: string; error?: string }> {
  const attempt = async () => {
    try {
      const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (res.ok) return { ok: true, status: res.status };
      const body = await res.text().catch(() => '');
      // Long enough to read the reason (Gemini puts "free_tier" ~600 characters in).
      return { ok: false, status: res.status, body: body.slice(0, 2000) };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  };

  const first = await attempt();
  if (first.ok) return first;
  // Retry once only on transient network errors or 5xx/429 (never on 400/401/403/404).
  const transient = !first.status || first.status >= 500 || first.status === 429;
  if (!transient) return first;
  await new Promise((r) => setTimeout(r, 300));
  return attempt();
}

@Injectable()
export class ProviderHealthService {
  async check(organizationId: string): Promise<{
    checkedAt: string;
    summary: string;
    providers: ProviderCheck[];
  }> {
    const providers: ProviderCheck[] = [];

    providers.push(await this.speechToText());
    providers.push(await this.spitch());
    providers.push(await this.languageModel());
    providers.push(await this.vectorSearch());
    providers.push(await this.objectStorage());
    providers.push(await this.email());
    providers.push(await this.whatsapp(organizationId));
    providers.push(await this.paystack());
    providers.push(await this.plaschemaEnrolment());
    providers.push(await this.twilioSms());

    const failed = providers.filter((p) => p.state === 'failed');
    const absent = providers.filter((p) => p.state === 'not_configured');

    return {
      checkedAt: new Date().toISOString(),
      summary:
        failed.length > 0
          ? `${failed.length} provider(s) answered with a refusal or could not be reached: ${failed
              .map((p) => p.label)
              .join(', ')}.`
          : absent.length > 0
            ? `Every configured provider answered. ${absent.length} is/are not configured: ${absent
                .map((p) => p.label)
                .join(', ')}.`
            : 'Every provider answered and accepted its credential.',
      providers,
    };
  }

  /** Deepgram. Without it a caller is never transcribed. */
  private async speechToText(): Promise<ProviderCheck> {
    const key = process.env.DEEPGRAM_API_KEY;
    const base = {
      id: 'deepgram',
      label: 'Speech to text (Deepgram)',
      consequence:
        'A caller hears the greeting, speaks, and nothing answers — they are never transcribed.',
    };
    if (!key) {
      return { ...base, state: 'not_configured', detail: 'DEEPGRAM_API_KEY is not set.' };
    }
    // Listing projects is the cheapest authenticated read Deepgram offers.
    const r = await probe('https://api.deepgram.com/v1/projects', {
      headers: { Authorization: `Token ${key}` },
    });
    return {
      ...base,
      state: r.ok ? 'ok' : 'failed',
      detail: r.ok
        ? 'Deepgram accepted the key.'
        : r.error
          ? `Could not reach Deepgram: ${r.error}`
          : `Deepgram refused the key (HTTP ${r.status}). ${r.body ?? ''}`,
    };
  }

  /** OpenAI. Without it, unmatched questions fall back to a fixed reply. */
  private async languageModel(): Promise<ProviderCheck> {
    const key = process.env.OPENAI_API_KEY;
    const base = {
      // The id stays 'openai' (alerts and the page key on it); the label names who answers.
      id: 'openai',
      label: `Answer synthesis (${modelProviderName()})`,
      consequence:
        'Keyword intents and flows still work — bookings, tickets, callbacks. Anything ' +
        'unmatched falls back to a fixed reply instead of an answer from the knowledge base.',
    };
    if (!key) {
      return { ...base, state: 'not_configured', detail: 'OPENAI_API_KEY is not set.' };
    }
    const root = process.env.LLM_BASE_URL || 'https://api.openai.com/v1';
    const name = modelProviderName(root);
    const r = await probe(`${root}/models`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    if (!r.ok) {
      return {
        ...base,
        state: 'failed',
        detail: r.error ? `Could not reach ${name}: ${r.error}` : `${name} refused the key (HTTP ${r.status}). ${modelRefusal(r.status, r.body ?? '', name)}`,
      };
    }
    // The model list answers even with no credit: ask for one token of the
    // model the phone line uses, which does not.
    const model = process.env.LOCAL_VOICE_LLM_MODEL?.trim() || 'gpt-4.1';
    return cached(`openai:${root}:${model}`, async () => {
      // The same API a call uses: gpt-5 and later go through the Responses API
      // (gpt-6.2-sol on Chat Completions with max_tokens is refused, and would
      // read here as a dead model); 16 is the least output it accepts.
      const c = usesResponsesApi(model)
        ? await probe(`${root}/responses`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ model, input: 'ok', max_output_tokens: 16, reasoning: { effort: voiceReasoningEffort() }, store: false }),
          })
        : await probe(`${root}/chat/completions`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            // The same request shape a call sends: without reasoning_effort "none"
            // a Gemini model may think first and outrun the check's time limit.
            body: JSON.stringify({ model, messages: [{ role: 'user', content: 'ok' }], max_tokens: 1, ...(model.toLowerCase().startsWith('gemini-') ? { reasoning_effort: 'none' } : {}) }),
          });
      return {
        ...base,
        consequence: base.consequence + ' On the phone line, every call fails over to the backup line.',
        state: c.ok ? 'ok' : 'failed',
        detail: c.ok
          ? `${name} accepted the key and answered with ${model} (the account has credit).`
          : c.error
            ? `Could not reach ${name}: ${c.error}`
            : `${model} refused a one-token request (HTTP ${c.status}). ${modelRefusal(c.status, c.body ?? '', name)}`,
      };
    });
  }

  /** Spitch, the PLASCHEMA phone line's voice (lucy / jude / amina). */
  private async spitch(): Promise<ProviderCheck> {
    const key = process.env.SPITCH_API_KEY?.trim();
    const base = {
      id: 'spitch',
      label: 'Text to speech (Spitch)',
      consequence: 'The phone line cannot speak: callers hear silence or the unavailable prompt until Spitch is configured.',
    };
    if (!key) return { ...base, state: 'not_configured', detail: 'SPITCH_API_KEY is not set.' };
    const voice = process.env.SPITCH_FEMALE_VOICE?.trim() || process.env.SPITCH_VOICE?.trim() || 'lucy';
    const url = `${(process.env.SPITCH_API_URL?.trim() || 'https://api.spitch.app').replace(/\/+$/, '')}/v1/speech`;
    return cached(`spitch:${url}:${voice}`, async () => {
      // Spitch offers no free account endpoint: one word of speech is the check.
      const r = await probe(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: 'Okay', language: process.env.SPITCH_LANGUAGE?.trim() || 'en', voice, format: 'wav' }),
      });
      return {
        ...base,
        state: r.ok ? 'ok' : 'failed',
        detail: r.ok
          ? `Spitch spoke with the ${voice} voice.`
          : r.error
            ? `Could not reach Spitch: ${r.error}`
            : `Spitch refused (HTTP ${r.status}). ${r.body ?? ''}`,
      };
    });
  }

  /** Qdrant. Without it RAG falls back to a Postgres ILIKE scan. */
  private async vectorSearch(): Promise<ProviderCheck> {
    const url = process.env.QDRANT_URL;
    const base = {
      id: 'qdrant',
      label: 'Knowledge search (Qdrant)',
      consequence:
        'Retrieval falls back to a Postgres ILIKE scan — it still answers, but on literal ' +
        'word matches rather than meaning, so a question phrased differently finds nothing.',
    };
    if (!url) {
      return { ...base, state: 'not_configured', detail: 'QDRANT_URL is not set; the ILIKE fallback is in use.' };
    }
    const headers: Record<string, string> = {};
    if (process.env.QDRANT_API_KEY) headers['api-key'] = process.env.QDRANT_API_KEY;
    const r = await probe(`${url.replace(/\/+$/, '')}/collections`, { headers });
    return {
      ...base,
      state: r.ok ? 'ok' : 'failed',
      detail: r.ok
        ? 'Qdrant answered.'
        : r.error
          ? `Could not reach Qdrant: ${r.error}`
          : `Qdrant refused (HTTP ${r.status}). ${r.body ?? ''}`,
    };
  }

  /** File storage: this server's own disk (STORAGE_DIR), the only driver. */
  private async objectStorage(): Promise<ProviderCheck> {
    return this.localStorageCheck();
  }

  /**
   * This server's own disk, when files are kept there (STORAGE_DIR). Asked the
   * same way the others are: by DOING the thing — writing, reading back and
   * removing a probe file — not by noticing the variable is set. A directory
   * that is read-only, full or missing fails here, not on an officer's upload.
   */
  private localStorageCheck(): ProviderCheck {
    const base = {
      id: 'file-storage',
      label: 'File storage (this server)',
      consequence:
        'Knowledge uploads and citizen selfies cannot be stored. An upload is refused with the ' +
        'reason rather than written somewhere it would be lost.',
    };
    if (storageDriver() === 'none') {
      return {
        ...base,
        state: 'not_configured',
        detail:
          'STORAGE_DIR is not set, so uploads are refused. ' +
          'Set STORAGE_DIR to a persistent, backed-up directory.',
      };
    }
    const root = storageRoot();
    const probeFile = path.join(root, `.health-${process.pid}-${Date.now()}`);
    try {
      fs.mkdirSync(root, { recursive: true });
      fs.writeFileSync(probeFile, 'ok');
      const back = fs.readFileSync(probeFile, 'utf8');
      fs.unlinkSync(probeFile);
      if (back !== 'ok') throw new Error('a file written there read back differently');
    } catch (e: any) {
      return { ...base, state: 'failed', detail: `Files cannot be written to ${root}: ${e?.message ?? e}` };
    }

    let space = '';
    try {
      const st = fs.statfsSync(root);
      const freeGb = (st.bavail * st.bsize) / 1024 ** 3;
      space = ` ${freeGb.toFixed(1)} GB free.`;
      if (freeGb < 1) {
        return { ...base, state: 'failed', detail: `${root} has only${space} Uploads will start failing when it is full.` };
      }
    } catch {
      // statfs is informational; a disk that accepted the write is working.
    }
    const where = process.env.STORAGE_DIR?.trim()
      ? `${root}.`
      : `${root} (the development default — set STORAGE_DIR on a server).`;
    return { ...base, state: 'ok', detail: `Files are written to and read back from ${where}${space}` };
  }

  /** Whichever email provider is configured. Every route into a staff account is an email. */
  private async email(): Promise<ProviderCheck> {
    const provider = resolveEmailProvider();
    const base = {
      id: 'email',
      label: provider ? `Email delivery (${provider.id})` : 'Email delivery',
      consequence:
        'No staff invitation, email verification or password reset can be delivered, and ' +
        'those endpoints still answer 200. Recovery is then npm run user:password, which ' +
        'needs database credentials.',
    };
    if (!provider) {
      return {
        ...base,
        state: 'not_configured',
        detail: emailProviderProblem() ?? 'No email provider is configured.',
      };
    }

    // Asks the provider, whichever it is. Reading an env var cannot tell a
    // working key from a revoked one — this deployment's Resend key is present
    // and answers "API key is invalid".
    const verified = await verifyEmailProvider();

    // A WARNING here is not a lesser finding — it means the key was accepted
    // and a send will still be refused, which costs exactly what a bad key
    // costs: no invitation, no verification, no password reset. Reporting it
    // as `ok` with a note beside it is how a screen stays green on a
    // deployment where nothing can be delivered.
    const blocked = !verified.ok || !!verified.warning;
    return {
      ...base,
      state: blocked ? 'failed' : 'ok',
      detail: verified.warning
        ? verified.warning
        : verified.ok
          ? `${provider.id} accepted the credential.`
          : verified.error ?? `${provider.id} refused the credential.`,
    };
  }

  /** Meta WhatsApp, per line, with the tenant's own stored token. */
  private async whatsapp(organizationId: string): Promise<ProviderCheck> {
    const base = {
      id: 'whatsapp',
      label: 'WhatsApp (Meta)',
      consequence:
        'Citizens cannot reach this agency on WhatsApp, and nothing sent to it is received. ' +
        'It is one of the two channels this platform exists to answer.',
    };

    const rows = (
      await prisma.whatsAppConfig.findMany({ where: { organizationId, isActive: true } }).catch(() => [])
    ).map((r) => withWhatsAppCredentials(r)!);

    if (rows.length === 0) {
      // Naming the trap, because the deployment-level variables LOOK like the
      // line. `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and
      // `WHATSAPP_BUSINESS_ID` are read NOWHERE:
      // sending always uses the agency's own stored row, and inbound messages
      // are resolved by Meta's `phoneNumberId` against that same table. So a
      // deployment can hold all three, show them set in the Render dashboard,
      // and still log "no config found" for every message a citizen sends.
      // Only WHATSAPP_APP_SECRET and WHATSAPP_VERIFY_TOKEN are used, and both
      // are for verifying the webhook rather than for being reachable on it.
      const inertEnv = ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_BUSINESS_ID']
        .filter((k) => !!process.env[k]?.trim());
      return {
        ...base,
        state: 'not_configured',
        detail:
          'This agency has no WhatsApp line configured. Store one at Settings → WhatsApp ' +
          '(POST /api/organizations/whatsapp-config), which is the only place the platform ' +
          'reads a line from.' +
          (inertEnv.length
            ? ` This deployment sets ${inertEnv.join(', ')}, and nothing reads ${
                inertEnv.length === 1 ? 'it' : 'them'
              } — a deployment-level token does not make any agency reachable.`
            : ''),
      };
    }

    const results: string[] = [];
    let anyFailed = false;
    for (const row of rows) {
      if (!row.accessToken || !row.phoneNumberId) {
        anyFailed = true;
        results.push(`${row.displayPhoneNumber || row.phoneNumberId}: no stored access token`);
        continue;
      }
      // Reading the phone number's own record proves the token AND that it can
      // still see that number — an expired token is the usual cause of a line
      // the dashboard shows as connected and that answers nobody.
      const r = await probe(`https://graph.facebook.com/v21.0/${row.phoneNumberId}`, {
        headers: { Authorization: `Bearer ${row.accessToken}` },
      });
      if (r.ok) {
        results.push(`${row.displayPhoneNumber || row.phoneNumberId}: Meta accepted the token`);
      } else {
        anyFailed = true;
        results.push(
          `${row.displayPhoneNumber || row.phoneNumberId}: ${
            r.error ? `unreachable (${r.error})` : `refused (HTTP ${r.status}) ${r.body ?? ''}`
          }`
        );
      }
    }

    return {
      ...base,
      state: anyFailed ? 'failed' : 'ok',
      detail: results.join('; '),
    };
  }

  /** Paystack (enrolment premium collection). */
  private async paystack(): Promise<ProviderCheck> {
    const mode = process.env.PAYMENT_PROVIDER?.trim().toLowerCase();
    const key = process.env.PAYSTACK_SECRET_KEY?.trim();
    const base = {
      id: 'paystack',
      label: 'Enrolment payments (Paystack)',
      consequence:
        'Online payment links cannot be generated during enrolment; records stay paymentStatus=PENDING until reconciled manually.',
    };
    if (mode === 'mock') {
      return { ...base, state: 'ok', detail: 'Mock payment provider active (PAYMENT_PROVIDER=mock).' };
    }
    if (!key) {
      return { ...base, state: 'not_configured', detail: 'PAYSTACK_SECRET_KEY is not set.' };
    }
    const root = (process.env.PAYSTACK_BASE_URL?.trim() || 'https://api.paystack.co').replace(/\/+$/, '');
    const r = await probe(`${root}/bank?perPage=1`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    return {
      ...base,
      state: r.ok ? 'ok' : 'failed',
      detail: r.ok
        ? 'Paystack accepted the secret key.'
        : r.error
          ? `Could not reach Paystack: ${r.error}`
          : `Paystack refused the key (HTTP ${r.status}). ${r.body ?? ''}`,
    };
  }

  /** PLASCHEMA live enrolment & cover status API. */
  private async plaschemaEnrolment(): Promise<ProviderCheck> {
    const mode = process.env.PLASCHEMA_ENROLMENT_ADAPTER?.trim().toLowerCase();
    const apiUrl = process.env.PLASCHEMA_ENROLMENT_API_URL?.trim();
    const apiKey = process.env.PLASCHEMA_ENROLMENT_API_KEY?.trim();
    const base = {
      id: 'plaschema-enrolment',
      label: 'PLASCHEMA Enrolment API',
      consequence:
        'New enrolments stay in the local enrollment-pending queue and live enrolment status checks are offered as desk-officer callbacks.',
    };
    if (mode === 'mock') {
      return { ...base, state: 'ok', detail: 'Mock enrolment adapter active (PLASCHEMA_ENROLMENT_ADAPTER=mock).' };
    }
    if (!apiUrl || !apiKey) {
      return {
        ...base,
        state: 'not_configured',
        detail: 'PLASCHEMA_ENROLMENT_API_URL / PLASCHEMA_ENROLMENT_API_KEY not set (using graceful local queue fallback).',
      };
    }
    const statusPath = (process.env.PLASCHEMA_ENROLMENT_STATUS_PATH?.trim() || '/enrolments/status').replace(/^\/?/, '/');
    const url = `${apiUrl.replace(/\/+$/, '')}${statusPath}?enrolleeId=__health_probe__`;
    const r = await probe(url, {
      headers: { Authorization: `Bearer ${apiKey}`, 'X-API-Key': apiKey },
    });
    // A 404 for the synthetic probe ID still proves reachability and accepted auth.
    const reachableAndAuthed = r.ok || r.status === 404;
    return {
      ...base,
      state: reachableAndAuthed ? 'ok' : 'failed',
      detail: reachableAndAuthed
        ? 'PLASCHEMA Enrolment API is reachable and accepted credentials.'
        : r.error
          ? `Could not reach PLASCHEMA Enrolment API: ${r.error}`
          : `PLASCHEMA Enrolment API refused request (HTTP ${r.status}). ${r.body ?? ''}`,
    };
  }

  /** Twilio SMS (automatic fallback for photo-upload links when no WhatsApp number is configured). */
  private async twilioSms(): Promise<ProviderCheck> {
    const sid = process.env.TWILIO_ACCOUNT_SID?.trim();
    const token = process.env.TWILIO_AUTH_TOKEN?.trim();
    const from = process.env.TWILIO_PHONE_NUMBER?.trim();
    const base = {
      id: 'twilio-sms',
      label: 'SMS photo-link fallback (Twilio)',
      consequence:
        'When an organization has no active WhatsApp number, photo-upload links cannot be dispatched by SMS automatically.',
    };
    if (!sid || !token || !from) {
      return {
        ...base,
        state: 'not_configured',
        detail: 'TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, and TWILIO_PHONE_NUMBER are not all set.',
      };
    }
    const auth = 'Basic ' + Buffer.from(`${sid}:${token}`).toString('base64');
    const r = await probe(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}.json`, {
      headers: { Authorization: auth },
    });
    return {
      ...base,
      state: r.ok ? 'ok' : 'failed',
      detail: r.ok
        ? 'Twilio accepted the SMS credentials.'
        : r.error
          ? `Could not reach Twilio: ${r.error}`
          : `Twilio refused the credentials (HTTP ${r.status}). ${r.body ?? ''}`,
    };
  }
}
