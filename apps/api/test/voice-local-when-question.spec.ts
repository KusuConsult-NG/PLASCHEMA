/**
 * P2, conversation check, Dec 2026: a caller who said "...made me pay five
 * thousand naira for drugs yesterday" was still asked "When did this incident
 * occur?" in about one run in five, although the prompt says not to.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChatMessage, LlmEvent } from '../src/voice-local/llm';
import { CachedSpeech } from '../src/voice-local/tts';
import { TtsCache } from '../src/voice-local/tts-cache';
import { VoiceSession, isWhenItHappenedQuestion, timeAlreadyGiven } from '../src/voice-local/voice-session';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('timeAlreadyGiven', () => {
  it('finds when it happened in the caller\'s words', () => {
    expect(timeAlreadyGiven('The General Hospital in Pankshin made me pay five thousand naira for drugs yesterday.')).toBe('yesterday');
    expect(timeAlreadyGiven('It happened two days ago at the clinic')).toBe('two days ago');
    expect(timeAlreadyGiven('I went there last Monday')).toBe('last Monday');
    expect(timeAlreadyGiven('on the 3rd of December')).toBe('3rd of December');
    expect(timeAlreadyGiven('Sun karbi kudi jiya')).toBe('jiya');
  });

  it('finds nothing when no time was given', () => {
    expect(timeAlreadyGiven('The hospital made me pay for drugs even though I showed my card.')).toBeNull();
    expect(timeAlreadyGiven('Yes, I am.')).toBeNull();
  });
});

describe('isWhenItHappenedQuestion', () => {
  it('knows the question in its usual forms', () => {
    expect(isWhenItHappenedQuestion('When did this incident occur?')).toBe(true);
    expect(isWhenItHappenedQuestion('Could you tell me when this happened?')).toBe(true);
    expect(isWhenItHappenedQuestion('When were you asked to pay?')).toBe(true);
    expect(isWhenItHappenedQuestion('Yaushe abin ya faru?')).toBe(true);
  });

  it('leaves other questions alone', () => {
    expect(isWhenItHappenedQuestion('Were you asked to pay any money? If so, how much, and for what?')).toBe(false);
    expect(isWhenItHappenedQuestion('Do you have your PLASCHEMA ID number with you?')).toBe(false);
    expect(isWhenItHappenedQuestion('When would you like us to call you back?')).toBe(false);
    expect(isWhenItHappenedQuestion('This happened yesterday.')).toBe(false);
  });
});

/** One caller line to a session whose model says each of `rounds` in turn. */
async function call(first: string, rounds: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-whenq-'));
  const said: string[] = [];
  const voice = new CachedSpeech({ name: 't', voice: 'v', synthesize: async (t: string) => (said.push(t), Buffer.alloc(3200, 1)) } as any, new TtsCache(dir));
  const logs: string[] = [];
  const seen: ChatMessage[][] = [];
  let stt: any = null;
  let n = 0;
  const s = new VoiceSession(
    {
      sendAudio: () => undefined,
      close: () => undefined,
      stt: async (ev: any) => {
        stt = ev;
        return { send: () => undefined, close: () => undefined };
      },
      assistantVoice: voice,
      hausaVoice: voice,
      llm: async function* (m: ChatMessage[]): AsyncGenerator<LlmEvent> {
        seen.push([...m]);
        const r = rounds[n++];
        if (r) yield { type: 'text', delta: r };
      },
      tools: [],
      runTool: async () => ({ ok: true, data: {} }),
      log: (e: string) => void logs.push(e),
    } as any,
    { systemPrompt: 'test', opening: 'How may I help you today?', personal: [], nameOnFile: true },
  );
  await s.start();
  await wait(400);
  said.length = 0;
  stt.onFinal(first, true);
  await wait(2_500);
  await s.finish('completed');
  fs.rmSync(dir, { recursive: true, force: true });
  return { heard: said.join(' '), logs, seen };
}

describe('P2: a caller who said when it happened is not asked again', () => {
  const complaint = 'The General Hospital in Pankshin made me pay five thousand naira for drugs yesterday, even though I showed my PLASCHEMA card.';

  it('holds the question and asks the next one instead', async () => {
    const t = await call(complaint, [
      'Thank you for telling us about this. When did this incident occur?',
      'Do you have your PLASCHEMA ID number with you?',
    ]);
    expect(t.heard).not.toMatch(/When did this incident occur/);
    expect(t.heard).toMatch(/Thank you for telling us about this\./);
    expect(t.heard).toMatch(/Do you have your \S+ ID number with you\?/);
    expect(t.logs).toContain('voice_local_when_question_held');
    const note = t.seen[1].map((m) => String(m.content ?? '')).find((c) => c.includes('already said when it happened'));
    expect(note).toMatch(/"yesterday"/);
  });

  it('asks it when the caller never said when', async () => {
    const t = await call('The General Hospital in Pankshin made me pay for drugs even though I showed my card.', [
      'Thank you for telling us about this. When did this incident occur?',
    ]);
    expect(t.heard).toMatch(/When did this incident occur\?/);
    expect(t.logs).not.toContain('voice_local_when_question_held');
  });

  it('only drops it when another question is already asked', async () => {
    const t = await call(complaint, ['When did this incident occur? Do you have your PLASCHEMA ID number with you?', 'Should not be needed.']);
    expect(t.heard).not.toMatch(/When did this incident occur/);
    expect(t.heard).toMatch(/ID number with you\?/);
    expect(t.heard).not.toMatch(/Should not be needed/);
  });
});
