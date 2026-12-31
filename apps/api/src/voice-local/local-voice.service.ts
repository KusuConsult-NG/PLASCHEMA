import { QUEUE_CALLBACK_REASON } from '../telephony/callback-opening';
export { QUEUE_CALLBACK_REASON };
import { outgoingCalls, type OutgoingWords } from '../telephony/outgoing-calls';
import { dgRecordings, type DgRecording } from './dg-greeting';
import { HAUSA_WELCOME_FILE, hausaWelcomeRecording } from './hausa-welcome';
import { recordFailover, recordSystemEvent } from '../monitoring/system-events';
import { callFlags } from './call-quality';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { randomUUID, timingSafeEqual } from 'crypto';
import * as net from 'net';
import * as path from 'path';
import { decryptSecret, prisma, phoneNumberVariants } from '@ace/database';
import { chatCompletionsUrl, llmConfig } from '@ace/orchestrator';
import {
  personaFor,
  type AgentOrganization,
} from '../agent-tools/agent-tool-catalog';
import { AgentToolsService } from '../agent-tools/agent-tools.service';
import type { LiveConversation } from '../agent-tools/elevenlabs-live.service';
import type { TakeoverOutcome } from '../agent-tools/elevenlabs-takeover.service';
import { ElevenLabsWebhookService, type PostCallPayload } from '../agent-tools/elevenlabs-webhook.service';
import {
  VOICE_MODEL_ID,
  VOICE_SETTINGS,
} from '../agent-tools/elevenlabs-contracts';
import { localRecordingRef } from '../common/call-recording';
import { organizationForDialledNumber } from '../common/dialled-number';
import { CALL_RECORDING_BUCKET, storageDriver, uploadObject } from '../common/object-storage';
import { FRAME_BYTES, FrameReader, KIND, encodeFrame, uuidFromPayload } from './audiosocket';
import { mulawBufferToSlin, warmResampler } from './pcm';
import { askLanguageEnabled, callOpening, outgoingSetup, callSystemPrompt, callWelcome, returningOpening, shortReturningOpeningEnabled } from './call-setup';
import { loadSmartTurn, type SmartTurnJudge } from './smart-turn';
import { checkedGender } from './voice-gender';
import { streamChat, voiceModel, warmPromptCache, type OnUsage } from './llm';
import { llmCostUsd } from './llm-pricing';
import { createSpitchHausaTranscriber, deepgramStt, spitchHausaSttEnabled, type SttFactory } from './stt';
import {
  assistantTtsFromEnv,
  CachedSpeech,
  ElevenLabsTts,
  hausaTtsFromEnv,
  spitchCircuitState,
  SpitchTts,
  speedFromEnv,
  type SpeechEngine,
} from './tts';
import { TtsCache } from './tts-cache';
import { clipCheckFromEnv, type ClipCheck } from './speech-check';
import { localToolDefinitions, runLocalTool } from './voice-tools';
import { VoiceSession, type Outcome } from './voice-session';

/**
 * The phone line answered on THIS server, by Asterisk's AudioSocket, instead of
 * by ElevenLabs. OFF unless `LOCAL_VOICE_PIPELINE=1`.
 *
 * ── How a call reaches it ──────────────────────────────────────────────────
 *
 *  1. Asterisk POSTs /api/voice-local/register (caller, dialled number, the
 *     shared secret). The answer is `ok <uuid>` or `fallback <reason>`.
 *     `fallback` sends the call straight to the ElevenLabs agent, exactly as
 *     today — so a missing key, an unknown number or a switched-off pipeline
 *     never costs a call.
 *  2. On `ok`, Asterisk opens AudioSocket(uuid, 127.0.0.1:<port>) and the call
 *     runs as a VoiceSession.
 *  3. When that leg ends, Asterisk GETs /api/voice-local/outcome/<uuid>:
 *     `fallback` → the call goes on to ElevenLabs (the session failed);
 *     anything else → hang up.
 *
 * The AudioSocket port listens on 127.0.0.1 only: it carries raw call audio
 * with no authentication of its own, which is acceptable only because nothing
 * but Asterisk on the same machine can reach it.
 */

const REGISTRATION_TTL_MS = 30_000;

/** What the waiting room may report (anything else is ignored). */
const QUEUE_EVENTS = new Set(['joined', 'admitted', 'abandoned', 'timeout', 'full']);

/**
 * End the AudioSocket leg with an explicit HANGUP frame, then close. Tested on
 * Asterisk 20.6: a bare close is only noticed when audio happens to be
 * flowing, so a silent caller would sit on a dead leg and never reach the
 * ElevenLabs fallback. The frame is noticed at once.
 */
function hangUp(socket: net.Socket): void {
  if (socket.destroyed) return;
  try {
    socket.end(encodeFrame(KIND.HANGUP));
  } catch {
    socket.destroy();
  }
  setTimeout(() => socket.destroy(), 2_000).unref?.();
}
const OUTCOME_TTL_MS = 10 * 60_000;

interface Registration {
  uuid: string;
  organizationId: string;
  callerNumber: string;
  calledNumber: string;
  at: number;
  /**
   * The test call deploy.sh places after a release (post-deploy-call.ts).
   * Answered exactly like a citizen's call, but nothing about it is kept: no
   * call log, no contact, no fail-over count, no quality record. Its caller
   * number is empty, so the tools treat it as withheld and save nothing.
   */
  testCall?: boolean;
  /** We placed this call: the words to say, or null for a plain test call. */
  outgoing?: { words: OutgoingWords | null };
}

export interface Readiness {
  enabled: boolean;
  ready: boolean;
  missing: string[];
}

@Injectable()
export class LocalVoiceService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(LocalVoiceService.name);
  private server: net.Server | null = null;
  private readonly pending = new Map<string, Registration>();
  private readonly outcomes = new Map<string, { outcome: Outcome; at: number }>();
  private readonly transferTargets = new Map<string, { target: string; at: number }>();
  private readonly pendingFullRecordings = new Map<string, { audio: Buffer; at: number }>();
  private readonly live = new Set<VoiceSession>();
  private readonly liveMeta = new Map<string, { reg: Registration; session: VoiceSession }>();
  private cache: TtsCache | null = null;
  /** Replaceable in tests: the provider each part talks to. */
  stt: SttFactory = deepgramStt;
  /** Smart Turn, loaded when the line starts listening (smart-turn.ts); null until then, or when off or unavailable. */
  smartTurn: SmartTurnJudge | null = null;
  /** The Director General's recordings, read once; null: the assistant says that part of the greeting itself. */
  dgRecording: DgRecording | null = dgRecordings();
  llm = streamChat;
  warmLlm: ((m: any[], t: any[], u?: OnUsage) => Promise<void>) | undefined = (m, t, u) => warmPromptCache(m, t, fetch, u);
  assistantEngine: (gender?: 'male' | 'female') => SpeechEngine | null = (gender) => assistantTtsFromEnv(gender);

  constructor(
    private readonly tools: AgentToolsService,
    private readonly ingestion: ElevenLabsWebhookService,
  ) {}

  // ── Configuration ─────────────────────────────────────────────────────────

  static enabled(): boolean {
    return process.env.LOCAL_VOICE_PIPELINE === '1';
  }

  readiness(): Readiness {
    const missing: string[] = [];
    if (!process.env.LOCAL_VOICE_SECRET?.trim()) missing.push('LOCAL_VOICE_SECRET');
    if (!process.env.DEEPGRAM_API_KEY?.trim()) missing.push('DEEPGRAM_API_KEY');
    if (!this.assistantEngine()) missing.push('SPITCH_API_KEY / YARNGPT_API_KEY / OPENAI_API_KEY / DEEPGRAM_API_KEY');
    if (!llmConfig().apiKey) missing.push('OPENAI_API_KEY');
    const enabled = LocalVoiceService.enabled();
    return { enabled, ready: enabled && missing.length === 0 && !!this.server, missing };
  }

  private cacheDir(): string {
    return process.env.VOICE_CACHE_DIR?.trim() || path.join(process.env.STORAGE_DIR?.trim() || process.cwd(), 'tts-cache');
  }

  onModuleInit(): void {
    if (!LocalVoiceService.enabled() || process.env.NODE_ENV === 'test') return;
    this.listen();
  }

  /** The API is being stopped (main.ts asks to be told): calls in progress go to the backup line, and are saved first. */
  async onModuleDestroy(): Promise<void> {
    this.server?.close();
    this.server = null;
    await Promise.all([...this.live].map((s) => s.finish('fallback')));
    // Fly allows 30 s in all (kill_timeout in fly.api.toml).
    const late = new Promise<void>((r) => setTimeout(r, 20_000).unref());
    await Promise.race([Promise.allSettled([...this.saving]), late]);
  }
  /** Calls that have ended and are being saved. */
  private readonly saving = new Set<Promise<void>>();

  // 127.0.0.1 on a plain server; 0.0.0.0 INSIDE a container, whose port is
  // then published on the host's 127.0.0.1 only (deploy/single-server).
  listen(port = Number(process.env.AUDIOSOCKET_PORT || 9092), host = process.env.AUDIOSOCKET_HOST?.trim() || '127.0.0.1'): Promise<number> {
    warmResampler();
    // Loaded in the background: calls before it is ready end their turns as before.
    if (process.env.NODE_ENV !== 'test') {
      this.log.log(`voice_local_dg_recordings ${this.dgRecording ? 'ready' : 'missing: the assistant says the Director General\'s part of the greeting'}`);
      void loadSmartTurn((event, detail) => this.log.log(`${event} ${detail ? JSON.stringify(detail) : ''}`)).then((j) => (this.smartTurn = j));
    }
    const maxMb = Number(process.env.VOICE_CACHE_MAX_MB || 2048);
    this.cache = new TtsCache(this.cacheDir(), maxMb * 1024 * 1024);
    this.server = net.createServer((socket) => this.accept(socket));
    this.server.maxConnections = Number(process.env.LOCAL_VOICE_MAX_CALLS || 30);
    return new Promise((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(port, host, () => {
        const actual = (this.server!.address() as net.AddressInfo).port;
        this.log.log(`voice_local_listening ${host}:${actual}`);
        resolve(actual);
      });
    });
  }

  // ── Step 1: register ──────────────────────────────────────────────────────

  secretMatches(given: string | undefined): boolean {
    const want = process.env.LOCAL_VOICE_SECRET?.trim();
    if (!want || !given) return false;
    const a = Buffer.from(want);
    const b = Buffer.from(given);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  /** `ok <uuid>` to answer locally, `fallback <reason>` to send the call to ElevenLabs. */
  async register(callerNumber: string, calledNumber: string, opts: { testCall?: boolean } = {}): Promise<string> {
    const r = this.readiness();
    if (!r.enabled) return 'fallback disabled';
    if (!r.ready) {
      this.log.warn(`voice_local_not_ready missing=${r.missing.join(',') || 'listener'}`);
      void recordFailover('register', 'fallback not-ready');
      return 'fallback not-ready';
    }
    const primaryTts = this.assistantEngine();
    if (primaryTts instanceof SpitchTts) {
      const cb = spitchCircuitState();
      if (cb.open) {
        this.log.warn(`voice_local_spitch_circuit_open failures=${cb.consecutiveFailures} retryAfterMs=${cb.retryAfterMs}`);
        void recordFailover('register', 'fallback spitch-circuit-open');
        return 'fallback spitch-circuit-open';
      }
    }
    if (this.live.size >= (this.server?.maxConnections ?? 30)) {
      void recordFailover('register', 'fallback busy');
      return 'fallback busy';
    }
    const organizationId = await this.organizationFor(calledNumber).catch(() => null);
    if (!organizationId) {
      this.log.warn(`voice_local_unknown_number called=${calledNumber}`);
      void recordFailover('register', 'fallback unknown-number');
      return 'fallback unknown-number';
    }
    this.sweep();
    const uuid = randomUUID();
    this.pending.set(uuid, {
      uuid,
      organizationId,
      callerNumber: opts.testCall ? '' : callerNumber.trim(),
      calledNumber: calledNumber.trim(),
      at: Date.now(),
      ...(opts.testCall ? { testCall: true } : {}),
    });
    return `ok ${uuid}`;
  }

  /**
   * The agency that owns the dialled number: its TelephonyConfig line first,
   * then `LOCAL_VOICE_ORGANIZATION_SLUG` for a bridge whose carrier delivers
   * every call to one extension whatever number was dialled.
   */
  async organizationFor(calledNumber: string): Promise<string | null> {
    return organizationForDialledNumber(calledNumber, process.env.LOCAL_VOICE_ORGANIZATION_SLUG);
  }


  // ── Outgoing calls (telephony/outgoing-calls.ts) ──────────────────────────

  /** The bridge asks for a call to place. Not while the line could not hold the conversation: nobody is rung to hear silence. */
  nextOutgoing(maxCalls: number): string {
    if (!this.readiness().ready) return 'none';
    if (this.assistantEngine() instanceof SpitchTts && spitchCircuitState().open) return 'none';
    const call = outgoingCalls.next(maxCalls, this.live.size);
    if (!call) return 'none';
    this.log.log(`voice_local_outgoing_dialling uuid=${call.uuid}`);
    return `dial ${call.uuid} ${call.to}`;
  }

  private outgoingRegistration(uuid: string): Registration | undefined {
    const call = outgoingCalls.take(uuid);
    return call
      ? { uuid, organizationId: call.organizationId, callerNumber: call.to, calledNumber: call.from, at: Date.now(), outgoing: { words: call.words } }
      : undefined;
  }

  // ── The waiting room (extensions.conf [queue]) ────────────────────────────

  /** One step of a caller in the waiting room, for the System Health page. Never a caller's number. */
  async queueEvent(body: { event?: string; ticket?: string; wait?: string; waiting?: string }): Promise<string> {
    const event = String(body.event ?? '').trim();
    if (!QUEUE_EVENTS.has(event)) return 'ignored';
    // Small whole numbers only (a ticket, seconds, a count): nothing that could be a phone number.
    const num = (v: unknown) => (/^[0-9]{1,6}$/.test(String(v ?? '').trim()) ? Number(v) : undefined);
    const detail: Record<string, unknown> = {};
    for (const [k, v] of [['ticket', num(body.ticket)], ['waitSeconds', num(body.wait)], ['waiting', num(body.waiting)]] as const) {
      if (v !== undefined) detail[k] = v;
    }
    this.log.log(`voice_queue_${event} ${Object.entries(detail).map(([k, v]) => `${k}=${v}`).join(' ')}`.trim());
    void recordSystemEvent('voice_queue', event, detail);
    return 'ok';
  }

  /**
   * Every line stayed busy for the caller's whole wait (or the waiting room
   * was full): a callback request for the number they called from, so a desk
   * officer rings them back. Only for a number that can be called back.
   */
  async queueCallback(callerNumber: string, calledNumber: string): Promise<string> {
    const from = callerNumber.trim();
    if (!/^\+?[0-9]{10,15}$/.test(from)) {
      void recordSystemEvent('voice_queue', 'callback_none', { why: 'withheld' });
      return 'none withheld';
    }
    const organizationId = await this.organizationFor(calledNumber).catch(() => null);
    if (!organizationId) {
      void recordSystemEvent('voice_queue', 'callback_none', { why: 'unknown_number' });
      return 'none unknown-number';
    }
    const r = await this.tools.requestCallback(organizationId, {
      phoneNumber: from,
      reason: QUEUE_CALLBACK_REASON,
      // The number Asterisk received is the one to ring; there was no
      // conversation in which to read it back.
      numberConfirmed: true,
    });
    if (!r.ok) {
      this.log.warn(`voice_queue_callback_failed ${String((r.data as any)?.reason ?? r.speak ?? '').slice(0, 120)}`);
      void recordSystemEvent('voice_queue', 'callback_failed', {});
      return 'none failed';
    }
    const d = (r.data ?? {}) as { reference?: string; duplicate?: boolean };
    void recordSystemEvent('voice_queue', 'callback', { duplicate: d.duplicate === true });
    return `ok ${d.reference || '-'}`;
  }

  // ── Step 3: what happened ─────────────────────────────────────────────────

  outcomeOf(uuid: string): string {
    const o = this.outcomes.get(uuid);
    if (o) {
      if (o.outcome === 'transfer') {
        const target = this.transferTargets.get(uuid)?.target;
        return target ? `transfer ${target}` : 'completed';
      }
      return o.outcome;
    }
    // Registered but the audio never arrived: Asterisk could not connect.
    if (this.pending.has(uuid)) return 'fallback';
    return 'unknown';
  }

  private sweep(): void {
    const now = Date.now();
    for (const [k, v] of this.pending) if (now - v.at > REGISTRATION_TTL_MS) this.pending.delete(k);
    for (const [k, v] of this.outcomes) if (now - v.at > OUTCOME_TTL_MS) this.outcomes.delete(k);
    for (const [k, v] of this.transferTargets) if (now - v.at > OUTCOME_TTL_MS) this.transferTargets.delete(k);
    for (const [k, v] of this.pendingFullRecordings) if (now - v.at > OUTCOME_TTL_MS) this.pendingFullRecordings.delete(k);
  }

  // ── Step 2: the call ──────────────────────────────────────────────────────

  private accept(socket: net.Socket): void {
    socket.setNoDelay(true);
    const reader = new FrameReader();
    let session: VoiceSession | null = null;
    let uuid = '';
    let opening = false;
    let ulawLogged = false;
    const early: Buffer[] = [];

    const end = () => {
      if (session) session.callerHungUp();
      else if (uuid) this.outcomes.set(uuid, { outcome: 'fallback', at: Date.now() });
    };
    socket.on('close', end);
    socket.on('error', end);
    socket.on('data', (chunk) => {
      for (const frame of reader.push(chunk)) {
        if (frame.kind === KIND.UUID && !uuid) {
          uuid = uuidFromPayload(frame.payload);
          const reg = this.pending.get(uuid) ?? this.outgoingRegistration(uuid);
          this.pending.delete(uuid);
          if (!reg) {
            this.log.warn(`voice_local_unregistered uuid=${uuid}`);
            this.outcomes.set(uuid, { outcome: 'fallback', at: Date.now() });
            hangUp(socket);
            return;
          }
          opening = true;
          // The session is handed over as soon as it EXISTS, not when the
          // opening has been synthesised: until then the caller's audio was
          // kept for one second and the rest dropped, so a slow opening (a
          // cold speech cache, a slow provider) starved Deepgram, which closes
          // after ~10 s without audio (1011) — and the call failed over.
          void this.begin(reg, socket, (s) => {
            session = s;
            for (const f of early.splice(0)) s.onCallerAudio(f);
          })
            .catch((err) => {
              this.log.warn(`voice_local_setup_failed uuid=${uuid} error=${err?.message}`);
              this.outcomes.set(uuid, { outcome: 'fallback', at: Date.now() });
              if (reg.outgoing) void this.outgoingBroke(uuid);
              hangUp(socket);
            });
        } else if (frame.kind === KIND.AUDIO) {
          // 160 bytes per 20 ms is G.711 µ-law, not the 16-bit linear the
          // voice line reads (320 bytes). It is what Asterisk sends when the
          // AudioSocket leg is dialled without c(slin): it takes the caller's
          // codec. Read as 16-bit it is noise, and recognition hears no words
          // at all, so it is converted rather than passed on.
          let audio = frame.payload;
          if (audio.length === FRAME_BYTES / 2) {
            if (!ulawLogged) {
              ulawLogged = true;
              this.log.warn(`voice_local_caller_ulaw uuid=${uuid} — the bridge sends µ-law; its dialplan should dial AudioSocket with c(slin)`);
            }
            audio = mulawBufferToSlin(audio);
          }
          if (session) session.onCallerAudio(audio);
          else if (opening && early.length < 50) early.push(audio);
        } else if (frame.kind === KIND.HANGUP) {
          end();
        } else if (frame.kind === KIND.ERROR) {
          this.log.warn(`voice_local_asterisk_error uuid=${uuid} code=${frame.payload.toString('hex')}`);
        }
      }
    });
  }

  async begin(reg: Registration, socket: net.Socket, onSession?: (s: VoiceSession) => void): Promise<VoiceSession> {
    const org = await prisma.organization.findUnique({
      where: { id: reg.organizationId },
      select: { name: true, slug: true, timezone: true, welcomeMessage: true, aiPersonaPrompt: true },
    });
    if (!org) throw new Error('organization not found');
    const agentOrg: AgentOrganization = org;

    // Who is calling, exactly as the ElevenLabs conversation-start webhook
    // answers it: the same caller status, profile and per-call assistant name.
    const start = await this.tools.conversationStart(reg.organizationId, {
      caller_id: reg.callerNumber,
      called_number: reg.calledNumber,
      conversation_id: `local-${reg.uuid}`,
    });
    const vars = start.dynamic_variables;
    // One assistant (PLASCHEMA: Sarah); the voice follows the persona's gender.
    const persona = personaFor(agentOrg);
    vars.representative_name ||= persona.name;
    vars.organization_name ||= org.name;
    const now = new Date();
    // Every caller is asked the language at the end of the opening, returning callers too (owner,
    // 30 Nov 2026: a caller must be able to choose again after the introduction). Starting a
    // returning caller in their saved language instead also started recognition in it, and a
    // caller who then spoke English was not heard. The record is still read for how to address them.
    const savedContact = reg.callerNumber
      ? await prisma.contact
          .findFirst({
            where: { organizationId: reg.organizationId, phoneNumber: { in: phoneNumberVariants(reg.callerNumber) } },
            select: { preferredLanguage: true, metadata: true },
          })
          .catch(() => null)
      : null;
    // Only what the caller or staff said; an earlier call's reading of a voice is not trusted (22 Dec 2026).
    const callerGender = checkedGender(savedContact?.metadata) ?? undefined;
    const askLanguage = askLanguageEnabled();
    const photoLinkChannel = await this.tools.photoDeliveryChannel(reg.organizationId).catch(() => 'NONE' as const);
    const systemPrompt = callSystemPrompt(agentOrg, persona, vars, now, { photoLinkChannel });
    const welcome = callWelcome(agentOrg, persona, vars, now, start.conversation_config_override?.agent.first_message);
    // A caller known by name is welcomed back first, in a short opening; anyone else hears the full one.
    const short = shortReturningOpeningEnabled() ? returningOpening(persona, welcome, { askLanguage, org: agentOrg, now }) : null;
    const outgoing = reg.outgoing ? outgoingSetup(agentOrg, reg.outgoing.words, now, { askLanguage }) : null;
    const opening = outgoing?.opening ?? short ?? callOpening(agentOrg, persona, vars, now, start.conversation_config_override?.agent.first_message, { askLanguage });

    const speechEngine = this.assistantEngine(persona.gender);
    if (!speechEngine) throw new Error('speech is not configured');
    const assistantVoice = this.spoken(speechEngine);
    const hausaEngine = hausaTtsFromEnv();
    const hausaVoice = hausaEngine ? this.spoken(hausaEngine) : null;

    // They hung up while their record was looked up: an opening would be spoken to nobody.
    if (socket.destroyed) throw new Error('the caller hung up before the call was set up');

    const callerNumber = reg.callerNumber;
    const conversationId = `local-${reg.uuid}`;
    const session = new VoiceSession(
      {
        sendAudio: (frame) => {
          if (!socket.destroyed) socket.write(encodeFrame(KIND.AUDIO, frame));
        },
        close: () => hangUp(socket),
        stt: this.stt,
        hausaStt: spitchHausaSttEnabled() ? createSpitchHausaTranscriber() : null,
        assistantVoice,
        hausaVoice,
        // Owner rule (2 Dec 2026): new Hausa callers are asked for their full name right after
        // language choice (pre-rendered Amina clips), instead of the older "how can I help" WAV.
        hausaWelcome: null,
        dgRecording: this.dgRecording,
        llm: (m, t, s, u) => this.llm(m, t, s, fetch, u),
        warm: this.warmLlm,
        tools: localToolDefinitions(),
        runTool: (name, args) => runLocalTool(this.tools, name, args, { organizationId: reg.organizationId, callerNumber, conversationId }),
        log: (event, detail) => this.log.log(`${event} uuid=${reg.uuid} ${detail ? JSON.stringify(detail) : ''}`),
        smartTurn: this.smartTurn,
      },
      {
        systemPrompt: outgoing ? `${systemPrompt}\n\n${outgoing.rule}` : systemPrompt,
        opening,
        // The words the script gives when there is no name to say are not a name.
        personal: [/^(?:not )?on file\b/.test(vars.sip_callername ?? '') ? '' : vars.sip_callername, ...(reg.outgoing?.words?.personal ?? [])].filter(Boolean) as string[],
        nameOnFile: !!outgoing || vars.sip_callerstatus === 'returning' || vars.sip_callerstatus === 'partial',
        askLanguage,
        callerGender,
        welcome: outgoing?.message ?? welcome,
        greetedByName: !outgoing && short !== null,
        ...(outgoing ? { outgoingMessage: outgoing.message } : {}),
      },
    );
    this.live.add(session);
    if (!reg.testCall) {
      this.liveMeta.set(`local-${reg.uuid}`, { reg, session });
    }
    const saved: Promise<void> = session.done.then(() => this.after(reg, session)).finally(() => this.saving.delete(saved));
    this.saving.add(saved);
    onSession?.(session);
    await session.start();
    return session;
  }

  /** The owner's recording of the Hausa welcome; logged once when missing (the welcome is then synthesised). */
  private hausaWelcomeMissingLogged = false;
  private hausaWelcome(): Buffer | null {
    const audio = hausaWelcomeRecording();
    if (!audio && !this.hausaWelcomeMissingLogged) {
      this.hausaWelcomeMissingLogged = true;
      this.log.error(`voice_local_hausa_welcome_recording_missing: data/voice-assets/hausa/${HAUSA_WELCOME_FILE} was not found, so the Hausa welcome is synthesised in the Hausa voice`);
    }
    return audio;
  }

  private clipCheck: ClipCheck | null | undefined;
  /**
   * An engine in front of the cache, with every new clip HEARD before it is
   * kept (speech-check.ts): Spitch sometimes reads punctuation aloud, and a
   * clip on disk is replayed on every call after.
   */
  private spoken(engine: SpeechEngine & { voice?: string; voiceId?: string; rate?: string }): CachedSpeech {
    if (this.clipCheck === undefined) this.clipCheck = clipCheckFromEnv();
    return new CachedSpeech(engine, this.cache, this.clipCheck, (text, verdict) =>
      this.log.warn(
        `voice_local_clip_not_kept ${'extras' in verdict ? `said=${JSON.stringify(verdict.extras)}` : `unchecked=${JSON.stringify(verdict.error)}`} chars=${text.length}`,
      ),
    );
  }

  // ── After the call: the record, through the one ingestion path ───────────

  private async after(reg: Registration, session: VoiceSession): Promise<void> {
    this.live.delete(session);
    this.liveMeta.delete(`local-${reg.uuid}`);
    const outcome = session.outcome ?? 'completed';
    // Counted for the system health page: why calls fail over.
    if (outcome === 'fallback' && !reg.testCall && !reg.outgoing) void recordFailover('session', session.failure ?? 'unknown');
    // The check on every finished call (call-quality.ts): the release gate's
    // rules plus a caller saying they were not heard. Rule codes and turns are
    // stored, never the caller's words; the call itself holds those.
    if (!reg.testCall && session.transcript.some((t) => t.role === 'user')) {
      const flags = callFlags(session.transcript, session.languageSwitches, session.startLanguage, outcome === 'fallback' ? session.failure ?? 'fallback' : null, {
        callerHungUpAt: outcome === 'caller_hung_up' ? Math.round((Date.now() - session.startedAt) / 1000) : undefined,
      });
      void recordSystemEvent('call_quality', flags.length ? 'flagged' : 'ok', { callSid: `local-${reg.uuid}`, flags });
      if (flags.length) this.log.warn(`voice_local_call_flagged uuid=${reg.uuid} flags=${flags.map((f) => `${f.code}@${f.turn}`).join(',')}`);
    }
    this.outcomes.set(reg.uuid, { outcome, at: Date.now() });
    // What reached us from the caller: tells "no audio from the line",
    // "audio but silent" and "voice but no words" apart (CallerHearing).
    const h = session.hearing;
    this.log.log(
      `voice_local_call_ended uuid=${reg.uuid}${reg.testCall ? ' test_call=1' : ''} outcome=${outcome} secs=${Math.round((Date.now() - session.startedAt) / 1000)}` +
        ` caller_audio_secs=${h.audioSecs} caller_voice_secs=${h.voiceSecs} caller_peak=${h.peak} heard_interim=${h.interims} heard_final=${h.finals}` +
        ` talked_over_agent=${h.bargeIns} carried_on=${h.continuations}` +
        // What the model cost on this call: requests (and the warm-up), tokens sent, the part of them served
        // from the provider's cache (billed at a discount), tokens written.
        ` llm_requests=${session.llmUsage.requests} llm_warmups=${session.llmUsage.warmups} llm_prompt_tokens=${session.llmUsage.prompt}` +
        ` llm_cached_tokens=${session.llmUsage.cached} llm_output_tokens=${session.llmUsage.output}` +
        // Parts of the two counts above (Responses API models only), and the call's model cost from the price table.
        ` llm_cache_write_tokens=${session.llmUsage.cacheWrite} llm_reasoning_tokens=${session.llmUsage.reasoning}` +
        ` llm_model=${voiceModel()} llm_cost_usd=${llmCostUsd(voiceModel(), session.llmUsage)?.toFixed(5) ?? 'unpriced'}` +
        (session.failure ? ` failure=${JSON.stringify(session.failure)}` : ''),
    );
    // The deploy's test call is answered like any other and kept nowhere.
    if (reg.testCall) return;
    try {
      await this.record(reg, session);
    } catch (err: any) {
      this.log.error(`voice_local_record_failed uuid=${reg.uuid} error=${err?.message}`);
    } finally {
      if (reg.outgoing) outgoingCalls.done(reg.uuid);
    }
  }

  /** They answered and the line could not start the conversation: the call failed, and staff ring them (a length says they picked up). */
  private async outgoingBroke(uuid: string): Promise<void> {
    outgoingCalls.done(uuid);
    await prisma.callLog.updateMany({ where: { callSid: `local-${uuid}`, endedAt: null }, data: { status: 'FAILED', endedAt: new Date(), durationSeconds: 1 } }).catch(() => undefined);
  }

  async record(reg: Registration, session: VoiceSession): Promise<void> {
    const durationSecs = Math.round((Date.now() - session.startedAt) / 1000);
    const conversationId = `local-${reg.uuid}`;
    const handedOver = session.outcome === 'fallback';
    const transferred = session.outcome === 'transfer';
    const summary = handedOver && reg.outgoing
      ? `The enrollee answered, but the platform's voice line broke down during the call (${session.failure ?? 'provider failure'}).`
      : handedOver
      ? `Started on the platform's own voice line and ended due to a provider error (${session.failure ?? 'provider failure'}).`
      : await this.summarise(session).catch(() => null);

    const payload: PostCallPayload = {
      type: 'post_call_transcription',
      data: {
        agent_id: 'local-voice',
        conversation_id: conversationId,
        status: handedOver && reg.outgoing ? 'failed' : 'done',
        has_audio: false,
        transcript: session.transcript.map((t) => ({
          role: t.role,
          message: t.message || null,
          time_in_call_secs: t.atSecs,
          ...(t.toolCalls?.length ? { tool_calls: t.toolCalls.map((c) => ({ tool_name: c.name, params_as_json: c.arguments })) } : {}),
        })),
        metadata: {
          start_time_unix_secs: Math.floor(session.startedAt / 1000),
          call_duration_secs: durationSecs,
          termination_reason: transferred
            ? 'transferred to human officer'
            : handedOver
              ? 'provider failure'
              : session.outcome ?? 'completed',
          phone_call: {
            type: 'sip_trunking',
            direction: reg.outgoing ? 'outbound' : 'inbound',
            call_sid: conversationId,
            agent_number: reg.calledNumber,
            external_number: reg.callerNumber,
          },
        },
        analysis: summary ? { transcript_summary: summary } : undefined,
      },
    } as PostCallPayload;

    const outcome = await this.ingestion.ingestForOrganization(reg.organizationId, payload, `local:${reg.uuid}`);
    if (!outcome.handled) {
      this.log.warn(`voice_local_not_recorded uuid=${reg.uuid} reason=${(outcome as any).reason}`);
      return;
    }

    // Prefer a full-call MixMonitor WAV if Asterisk already uploaded it; otherwise
    // save the AudioSocket WAV now (attachFullRecording replaces it once the full
    // bridged call — including any human agent takeover — ends).
    if (storageDriver() !== 'none') {
      const pendingFull = this.pendingFullRecordings.get(reg.uuid);
      if (pendingFull) {
        this.pendingFullRecordings.delete(reg.uuid);
        const stored = await uploadObject(CALL_RECORDING_BUCKET, reg.organizationId, `${reg.uuid}-full.wav`, pendingFull.audio, 'audio/wav');
        await prisma.callLog.update({ where: { callSid: conversationId }, data: { recordingUrl: localRecordingRef(stored) } });
      } else if (session.recorder.frames > 0) {
        const stored = await uploadObject(CALL_RECORDING_BUCKET, reg.organizationId, `${reg.uuid}.wav`, session.recorder.toWav(), 'audio/wav');
        await prisma.callLog.update({ where: { callSid: conversationId }, data: { recordingUrl: localRecordingRef(stored) } });
      }
    }
  }

  /** One sentence for the call list. Best effort. */
  private async summarise(session: VoiceSession): Promise<string | null> {
    const req = callSummaryRequest(session.transcript, session.issuedReferences);
    if ('fixed' in req) return req.fixed;
    if (!llmConfig().apiKey) return null;
    const res = await fetch(chatCompletionsUrl(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${llmConfig().apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: llmConfig().chatModel, temperature: 0, max_tokens: 160, messages: req.messages }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    return data?.choices?.[0]?.message?.content?.trim() || null;
  }

  // ── Live console feed, human takeover & full-call recordings ──────────────

  /** Active Spitch/Asterisk voice calls for one organization, for the Agent Console. */
  liveConversationsFor(organizationId: string): LiveConversation[] {
    const now = Date.now();
    const out: LiveConversation[] = [];
    for (const [conversationId, { reg, session }] of this.liveMeta) {
      if (reg.organizationId !== organizationId) continue;
      const turns = session.transcript
        .filter((t) => t.message?.trim())
        .map((t) => ({
          role: t.role,
          message: t.message.trim(),
          timeInCallSecs: t.atSecs,
        }));
      out.push({
        conversationId,
        agentId: 'local-voice',
        status: session.outcome ? 'processing' : 'in-progress',
        startedAt: new Date(session.startedAt).toISOString(),
        durationSecs: Math.max(0, Math.round((now - session.startedAt) / 1000)),
        channel: 'voice',
        customerNumber: reg.callerNumber || null,
        turns,
        turnCount: turns.length,
      });
    }
    return out;
  }

  /**
   * Sanitizes a dial target (PBX extension, ring group, or E.164 phone number)
   * so nothing passed to Asterisk's `Dial(PJSIP/<target>@...)` can inject dialplan syntax.
   */
  static sanitizeTransferTarget(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const cleaned = raw.trim().replace(/[\s()-]+/g, '');
    if (!/^[+0-9*#a-zA-Z_-]{2,32}$/.test(cleaned)) return null;
    return cleaned;
  }

  /**
   * Resolves the human-agent destination for live takeover:
   * 1) explicit target passed by the operator,
   * 2) organization's TelephonyConfig.forwardingNumber (Settings → Voice & Telephony),
   * 3) deployment-level LOCAL_VOICE_TRANSFER_TARGET.
   */
  async resolveTransferTarget(organizationId: string, explicitTarget?: string): Promise<string | null> {
    const explicit = LocalVoiceService.sanitizeTransferTarget(explicitTarget);
    if (explicit) return explicit;

    const line = await prisma.telephonyConfig
      .findFirst({
        where: { organizationId, forwardingNumber: { not: null } },
        orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
        select: { forwardingNumber: true },
      })
      .catch(() => null);
    const fromOrg = LocalVoiceService.sanitizeTransferTarget(line?.forwardingNumber);
    if (fromOrg) return fromOrg;

    return LocalVoiceService.sanitizeTransferTarget(process.env.LOCAL_VOICE_TRANSFER_TARGET);
  }

  /**
   * Live human agent takeover for an active Spitch/Asterisk voice call.
   *
   * Resolves and validates the transfer target BEFORE touching the call. Once
   * confirmed, records `transfer <target>` for Asterisk's outcome check, plays
   * a brief language-aware handoff announcement in Spitch, and closes the
   * AudioSocket leg so Asterisk bridges the live caller straight to the officer.
   */
  async takeOverCall(
    organizationId: string,
    conversationId: string,
    opts: { target?: string; announcement?: string } = {},
  ): Promise<TakeoverOutcome> {
    const entry = this.liveMeta.get(conversationId);
    if (!entry) {
      return { taken: false, reason: 'That call has already ended.' };
    }
    if (entry.reg.organizationId !== organizationId) {
      return { taken: false, reason: 'That call does not belong to this organization.' };
    }

    const target = await this.resolveTransferTarget(organizationId, opts.target);
    if (!target) {
      return {
        taken: false,
        reason:
          'No human-agent transfer destination is configured. Save a Forwarding Number under Settings → Voice & Telephony (or set LOCAL_VOICE_TRANSFER_TARGET on the server).',
      };
    }

    this.transferTargets.set(entry.reg.uuid, { target, at: Date.now() });
    const started = await entry.session.requestTransfer(opts.announcement);
    if (!started) {
      return { taken: false, reason: 'That call is already ending or being transferred.' };
    }

    this.log.log(`voice_local_takeover_initiated org=${organizationId} call=${conversationId} target=${target}`);
    return {
      taken: true,
      channel: 'voice',
      message: `Transferring caller to ${target}. The AI assistant is dropping off and the call remains recorded.`,
    };
  }

  /**
   * Attaches the full-call Asterisk MixMonitor WAV recording (covering BOTH the
   * AI conversation and any live human agent takeover) to the CallLog so staff
   * can play back the entire call in the dashboard.
   */
  async attachFullRecording(uuid: string, audio: Buffer): Promise<boolean> {
    if (!/^[0-9a-f-]{36}$/i.test(uuid)) return false;
    if (audio.length <= 44 || audio.length > 60 * 1024 * 1024) return false;
    // Basic WAV container check (RIFF .... WAVE).
    if (audio.subarray(0, 4).toString('ascii') !== 'RIFF' || audio.subarray(8, 12).toString('ascii') !== 'WAVE') {
      this.log.warn(`voice_local_full_recording_invalid_wav uuid=${uuid} bytes=${audio.length}`);
      return false;
    }
    if (storageDriver() === 'none') return false;

    const callSid = `local-${uuid}`;
    const call = await prisma.callLog
      .findUnique({ where: { callSid }, select: { id: true, organizationId: true } })
      .catch(() => null);

    if (!call) {
      // Asterisk can finish uploading while `record()` is still generating the summary.
      // Buffer briefly so `record()` attaches this full WAV as soon as the CallLog is written.
      this.pendingFullRecordings.set(uuid, { audio, at: Date.now() });
      this.log.log(`voice_local_full_recording_buffered uuid=${uuid} bytes=${audio.length}`);
      return true;
    }

    const stored = await uploadObject(CALL_RECORDING_BUCKET, call.organizationId, `${uuid}-full.wav`, audio, 'audio/wav');
    await prisma.callLog.update({
      where: { id: call.id },
      data: { recordingUrl: localRecordingRef(stored) },
    });
    this.log.log(`voice_local_full_recording_attached org=${call.organizationId} call=${call.id} bytes=${audio.length}`);
    return true;
  }

  /** For the readiness screen and tests. */
  liveCalls(): number {
    return this.live.size;
  }
}

/** Said of a call in which nothing the caller said was heard. */
export const NO_CALLER_SPEECH_SUMMARY = 'No caller speech was received on this call, so nothing was reported or done.';

/**
 * What the call list's one-line summary is made from. A call of 27 Nov had no
 * caller words at all (their audio never reached the line) and its summary
 * read "The caller inquired about … a government grant … reference number
 * 123456 … under review": the model invented a conversation from the
 * assistant's lines alone. With no caller words there is nothing to
 * summarise, so the record says so plainly; otherwise the model is told to
 * use only what the transcript says.
 */
export function callSummaryRequest(
  transcript: Array<{ role: string; message: string }>,
  /** As the tools issued them: spelt from Hausa speech, 89777 became "87977773" (practice caller, 24 Dec 2026). */
  references: readonly string[] = [],
): { fixed: string } | { messages: Array<{ role: 'system' | 'user'; content: string }> } {
  const turns = transcript.filter((t) => t.message?.trim());
  if (!turns.some((t) => t.role === 'user')) return { fixed: NO_CALLER_SPEECH_SUMMARY };
  const text = turns
    .map((t) => `${t.role === 'user' ? 'Caller' : 'Assistant'}: ${t.message}`)
    .join('\n')
    .slice(0, 12_000);
  return {
    messages: [
      {
        role: 'system',
        content:
          'Summarise this government contact-centre call in two sentences for an officer: what the caller wanted and what was done (reference numbers included). ' +
          'Use ONLY what the transcript says. Never add a request, reference number, status, date or outcome that is not in it; ' +
          'if the caller\'s request is unclear or the call ended before anything was done, say exactly that. No names of the caller.',
      },
      { role: 'user', content: references.length ? `${text}\n\nReference numbers issued on this call, exactly: ${references.join(', ')}. Write them like this, never as spoken.` : text },
    ],
  };
}
