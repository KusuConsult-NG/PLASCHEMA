import { StaticDgAudio, dgWelcomeDir, dgWelcomeRecording, resetDgWelcomeRecording } from '../src/voice-local/dg-welcome';
import { openingSegments, openingSentences, plain, VoiceSession } from '../src/voice-local/voice-session';
import { CachedSpeech } from '../src/voice-local/tts';

describe('DG welcome recording & <dg> opening segment', () => {
  afterEach(() => resetDgWelcomeRecording());

  it('loads the trimmed Dr. Kwande Solomon Dawal welcome.wav from data/voice-assets/dg', async () => {
    expect(dgWelcomeDir()).not.toBeNull();
    const pcm = dgWelcomeRecording();
    expect(pcm).not.toBeNull();
    expect(pcm!.length).toBeGreaterThan(16_000 * 10); // > 10s of 8 kHz 16-bit slin
    const engine = StaticDgAudio.fromDisk()!;
    expect(engine).toBeInstanceOf(StaticDgAudio);
    expect(await engine.synthesize()).toEqual(pcm);
  });

  it('parses <dg>...</dg> as a single DG segment and strips tags in plain()', () => {
    const opening =
      'Good morning! Thank you for calling the Plass-chema Helpline. Here is a welcome message from our Director General, Doctor Kwande Solomon Dawal. ' +
      '<dg>My name is Kwande Solomon Dawal. Thank you.</dg> <break time="0.5s" /> My name is Sarah. How can I help you today?';

    const segs = openingSegments(opening);
    expect(segs).toEqual([
      {
        kind: 'assistant',
        text: 'Good morning! Thank you for calling the Plass-chema Helpline. Here is a welcome message from our Director General, Doctor Kwande Solomon Dawal.',
      },
      { kind: 'dg', text: 'My name is Kwande Solomon Dawal. Thank you.' },
      { kind: 'break', ms: 500 },
      { kind: 'assistant', text: 'My name is Sarah. How can I help you today?' },
    ]);

    const sents = openingSentences(opening);
    // DG recording stays one whole segment; assistant text is split per sentence.
    expect(sents.filter((s) => s.kind === 'dg')).toEqual([
      { kind: 'dg', text: 'My name is Kwande Solomon Dawal. Thank you.' },
    ]);
    expect(sents.filter((s) => s.kind === 'assistant').length).toBe(5);
    expect(plain(opening)).not.toContain('<dg>');
    expect(plain(opening)).not.toContain('</dg>');
  });

  it('plays the <dg> segment using dgVoice instead of assistantVoice', async () => {
    const assistantCalls: string[] = [];
    const dgCalls: string[] = [];
    const toneA = Buffer.alloc(1600, 1);
    const toneD = Buffer.alloc(1600, 2);
    const assistantVoice = new CachedSpeech(
      {
        name: 'spitch',
        voice: 'lucy',
        synthesize: async (t) => {
          assistantCalls.push(t);
          return toneA;
        },
      },
      null,
    );
    const dgVoice = new CachedSpeech(
      {
        name: 'dg-approved-wav',
        voice: 'approved-dg',
        synthesize: async (t) => {
          dgCalls.push(t);
          return toneD;
        },
      },
      null,
    );
    const session = new VoiceSession(
      {
        sendAudio: () => undefined,
        close: () => undefined,
        stt: async () => ({ send: () => undefined, close: () => undefined }),
        assistantVoice,
        dgVoice,
        llm: async function* () {},
        tools: [],
        runTool: async () => ({ ok: true }),
        log: () => undefined,
      },
      {
        systemPrompt: 'test',
        opening: 'Good morning! <dg>My name is Kwande Solomon Dawal.</dg> How can I help you today?',
        personal: [],
      },
    );

    await session.start();
    await new Promise((r) => setTimeout(r, 150));
    await session.finish('completed');

    expect(dgCalls).toEqual(['My name is Kwande Solomon Dawal.']);
    expect(assistantCalls).toEqual(expect.arrayContaining(['Good morning!', 'How can I help you today?']));
    expect(assistantCalls).not.toContain('My name is Kwande Solomon Dawal.');
  });
});
