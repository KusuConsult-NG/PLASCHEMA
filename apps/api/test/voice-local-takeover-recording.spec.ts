import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { prisma } from '@ace/database';
import { LocalVoiceService } from '../src/voice-local/local-voice.service';
import { VoiceSession } from '../src/voice-local/voice-session';
import { CachedSpeech, type SpeechEngine } from '../src/voice-local/tts';
import { wavFile } from '../src/voice-local/pcm';
import { ElevenLabsLiveService } from '../src/agent-tools/elevenlabs-live.service';

class StubVoice implements SpeechEngine {
  readonly name = 'spitch';
  readonly spoken: string[] = [];
  async synthesize(text: string): Promise<Buffer> {
    this.spoken.push(text);
    // 40 ms of silent 8 kHz 16-bit mono PCM (fast drain in unit tests)
    return Buffer.alloc(640);
  }
}

function makeSession(voice: StubVoice, initialLanguage: 'en' | 'ha' | 'pcm' = 'en') {
  const closed = { value: false };
  const session = new VoiceSession(
    {
      sendAudio: () => undefined,
      close: () => {
        closed.value = true;
      },
      stt: async () => ({ send: () => undefined, close: () => undefined }),
      assistantVoice: new CachedSpeech(voice, null),
      hausaVoice: new CachedSpeech(voice, null),
      llm: async function* () {
        /* unused in takeover tests */
      },
      tools: [],
      runTool: async () => ({}),
      log: () => undefined,
    },
    {
      systemPrompt: 'Test',
      opening: 'Hello',
      personal: [],
      initialLanguage,
    },
  );
  return { session, closed };
}

function validWavBuffer(): Buffer {
  const pcm = Buffer.alloc(1600); // 100 ms of 8 kHz 16-bit mono PCM
  return wavFile(pcm, 1, 8000);
}

describe('Spitch/Asterisk live call feed, human agent takeover & full-call recording', () => {
  const savedEnv = { ...process.env };
  let storageDir: string;

  beforeEach(() => {
    storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plaschema-rec-test-'));
    process.env.STORAGE_DIR = storageDir;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.LOCAL_VOICE_TRANSFER_TARGET;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    jest.restoreAllMocks();
    fs.rmSync(storageDir, { recursive: true, force: true });
  });

  it('sanitizes transfer targets and rejects Asterisk dialplan/shell metacharacters', () => {
    expect(LocalVoiceService.sanitizeTransferTarget('1002')).toBe('1002');
    expect(LocalVoiceService.sanitizeTransferTarget('+234 803 123 4567')).toBe('+2348031234567');
    expect(LocalVoiceService.sanitizeTransferTarget('*600')).toBe('*600');
    expect(LocalVoiceService.sanitizeTransferTarget('1002;rm -rf /')).toBeNull();
    expect(LocalVoiceService.sanitizeTransferTarget('1002@evil.com')).toBeNull();
    expect(LocalVoiceService.sanitizeTransferTarget('1002&foo')).toBeNull();
    expect(LocalVoiceService.sanitizeTransferTarget('1')).toBeNull();
    expect(LocalVoiceService.sanitizeTransferTarget('')).toBeNull();
  });

  it('exposes active Spitch calls on the live console feed (tenant-isolated) even with no ElevenLabs config', async () => {
    const svc = new LocalVoiceService({} as any, {} as any);
    const voice = new StubVoice();
    const { session } = makeSession(voice, 'en');
    session.transcript.push(
      { role: 'agent', message: 'Welcome to PLASCHEMA Helpline.', atSecs: 0 },
      { role: 'user', message: 'I want to speak with an officer.', atSecs: 4 },
    );

    const uuid = '11111111-2222-3333-4444-555555555555';
    (svc as any).liveMeta.set(`local-${uuid}`, {
      reg: { uuid, organizationId: 'org-plaschema', callerNumber: '+2348031234567', calledNumber: '+2347007001111', at: Date.now() },
      session,
    });

    // Direct lookup
    const ownLive = svc.liveConversationsFor('org-plaschema');
    expect(ownLive).toHaveLength(1);
    expect(ownLive[0]).toMatchObject({
      conversationId: `local-${uuid}`,
      agentId: 'local-voice',
      channel: 'voice',
      customerNumber: '+2348031234567',
      turnCount: 2,
    });
    expect(svc.liveConversationsFor('org-other')).toEqual([]);

    // Through ElevenLabsLiveService (Agent Console Socket.IO & GET /live feed) with NO HostedAgentConfig
    jest.spyOn(prisma.hostedAgentConfig, 'findUnique').mockResolvedValue(null);
    const liveFeed = new ElevenLabsLiveService({} as any, svc);
    const merged = await liveFeed.fetchLive('org-plaschema');
    expect(merged).toHaveLength(1);
    expect(merged[0].conversationId).toBe(`local-${uuid}`);
  });

  it('refuses takeover cleanly without dropping the caller when no transfer target is configured', async () => {
    jest.spyOn(prisma.telephonyConfig, 'findFirst').mockResolvedValue(null);
    const svc = new LocalVoiceService({} as any, {} as any);
    const voice = new StubVoice();
    const { session, closed } = makeSession(voice, 'en');
    const uuid = '22222222-2222-3333-4444-555555555555';
    (svc as any).liveMeta.set(`local-${uuid}`, {
      reg: { uuid, organizationId: 'org-plaschema', callerNumber: '+2348031234567', calledNumber: '+2347007001111', at: Date.now() },
      session,
    });

    const outcome = await svc.takeOverCall('org-plaschema', `local-${uuid}`);
    expect(outcome.taken).toBe(false);
    if (!outcome.taken) expect(outcome.reason).toMatch(/No human-agent transfer destination/i);
    expect(session.outcome).toBeNull();
    expect(closed.value).toBe(false);
  });

  it('announces handoff in Spitch, ends AudioSocket with outcome "transfer", and returns "transfer <target>" to Asterisk', async () => {
    jest.spyOn(prisma.telephonyConfig, 'findFirst').mockResolvedValue({ forwardingNumber: '+2348090001122' } as any);
    const svc = new LocalVoiceService({} as any, {} as any);
    const voice = new StubVoice();
    const { session, closed } = makeSession(voice, 'ha');
    await session.start();
    const uuid = '33333333-2222-3333-4444-555555555555';
    const reg = { uuid, organizationId: 'org-plaschema', callerNumber: '+2348031234567', calledNumber: '+2347007001111', at: Date.now() };
    (svc as any).liveMeta.set(`local-${uuid}`, { reg, session });

    // Cross-tenant takeover is refused
    const wrongOrg = await svc.takeOverCall('org-attacker', `local-${uuid}`);
    expect(wrongOrg.taken).toBe(false);

    const outcome = await svc.takeOverCall('org-plaschema', `local-${uuid}`);
    expect(outcome).toMatchObject({
      taken: true,
      channel: 'voice',
    });
    if (outcome.taken) expect(outcome.message).toContain('+2348090001122');

    // Spoke Hausa handoff announcement, closed AudioSocket, recorded outcome='transfer'
    expect(voice.spoken.some((line) => /PLASCHEMA/.test(line))).toBe(true);
    expect(session.outcome).toBe('transfer');
    expect(closed.value).toBe(true);

    // Simulate after() recording the outcome, then Asterisk polling GET /api/voice-local/outcome/:uuid
    (svc as any).outcomes.set(uuid, { outcome: session.outcome, at: Date.now() });
    expect(svc.outcomeOf(uuid)).toBe('transfer +2348090001122');
  });

  it('attaches full-call Asterisk MixMonitor WAV recordings (both after CallLog exists and when buffered early)', async () => {
    const svc = new LocalVoiceService({} as any, {
      ingestForOrganization: jest.fn().mockResolvedValue({ handled: true }),
    } as any);
    const wav = validWavBuffer();

    // 1. Rejects invalid UUID or non-WAV payload
    expect(await svc.attachFullRecording('not-a-uuid', wav)).toBe(false);
    expect(await svc.attachFullRecording('44444444-2222-3333-4444-555555555555', Buffer.from('not-a-wav-file-at-all-123456789012345678901234567890'))).toBe(false);

    // 2. Existing CallLog → writes WAV to disk storage and updates recordingUrl = local:...
    const uuid1 = '44444444-2222-3333-4444-555555555555';
    jest.spyOn(prisma.callLog, 'findUnique').mockResolvedValueOnce({ id: 'call-1', organizationId: 'org-plaschema' } as any);
    const updateSpy = jest.spyOn(prisma.callLog, 'update').mockResolvedValue({} as any);

    expect(await svc.attachFullRecording(uuid1, wav)).toBe(true);
    expect(updateSpy).toHaveBeenCalledWith({
      where: { id: 'call-1' },
      data: { recordingUrl: expect.stringMatching(/^local:org-plaschema\/.*44444444-2222-3333-4444-555555555555-full\.wav$/) },
    });

    // 3. Arrives BEFORE record() creates CallLog → buffered and attached inside record()
    const uuid2 = '55555555-2222-3333-4444-555555555555';
    jest.spyOn(prisma.callLog, 'findUnique').mockResolvedValueOnce(null);
    expect(await svc.attachFullRecording(uuid2, wav)).toBe(true);

    const { session } = makeSession(new StubVoice(), 'en');
    session.outcome = 'transfer';
    await svc.record(
      { uuid: uuid2, organizationId: 'org-plaschema', callerNumber: '+2348031234567', calledNumber: '+2347007001111', at: Date.now() },
      session,
    );
    expect(updateSpy).toHaveBeenCalledWith({
      where: { callSid: `local-${uuid2}` },
      data: { recordingUrl: expect.stringMatching(/^local:org-plaschema\/.*55555555-2222-3333-4444-555555555555-full\.wav$/) },
    });
  });
});
