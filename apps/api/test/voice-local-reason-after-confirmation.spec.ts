/**
 * 14 Dec 2026, conversation check on gpt-6.2-sol: a returning caller answered
 * "Yes, I am." and the reply was "Thank you for confirming that, Steven." and
 * then silence. The line adds the script's PHASE 3 question when the caller's
 * name is on file, it is their first answer, the reply asked nothing, and the
 * call is in English. Nowhere else.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ChatMessage, LlmEvent } from '../src/voice-local/llm';
import { CachedSpeech } from '../src/voice-local/tts';
import { TtsCache } from '../src/voice-local/tts-cache';
import { REASON_LINE_EN } from '../src/voice-local/fillers';
import { VoiceSession } from '../src/voice-local/voice-session';

const REASON = /reason for your call/;
void REASON_LINE_EN;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A call whose model says `replies[i]` on its i-th request and never searches. */
async function call(opts: { replies: string[]; callerSays: string[]; nameOnFile: boolean; lang?: 'ha' | 'pcm'; askLanguage?: boolean }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-reason-'));
  const said: string[] = [];
  const voice = new CachedSpeech({ name: 't', voice: 'v', synthesize: async (t: string) => (said.push(t), Buffer.alloc(3200, 1)) } as any, new TtsCache(dir));
  const logs: string[] = [];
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
      llm: async function* (_m: ChatMessage[]): AsyncGenerator<LlmEvent> {
        const r = opts.replies[n++];
        if (r) yield { type: 'text', delta: r };
      },
      tools: [],
      runTool: async () => ({ ok: true, speak: '', data: {} }),
      log: (e: string) => void logs.push(e),
    } as any,
    {
      systemPrompt: 'test',
      opening: opts.askLanguage ? 'Which language would you like: English, Hausa or Pidgin?' : 'Welcome back. Am I speaking with Steven?',
      personal: [],
      nameOnFile: opts.nameOnFile,
      ...(opts.askLanguage ? { askLanguage: true, welcome: 'Welcome back, Steven. Are you still calling from Rantya?' } : {}),
      ...(opts.lang ? { initialLanguage: opts.lang } : {}),
    },
  );
  await s.start();
  await wait(400);
  for (const words of opts.callerSays) {
    said.length = 0;
    stt.onFinal(words, true);
    await wait(2_000);
  }
  await s.finish('completed');
  fs.rmSync(dir, { recursive: true, force: true });
  return { heard: said.join(' '), logs };
}

describe('the reason-for-call question after a returning caller confirms who they are', () => {
  it('a thank-you alone gets the script question', async () => {
    const t = await call({ replies: ['Thank you for confirming that, Steven.'], callerSays: ['Yes, I am.'], nameOnFile: true });
    // Spoken with the line's pronunciation of PLASCHEMA.
    expect(t.heard).toMatch(/Thank you for confirming that, Steven\. Now, how may Plas-cheh-ma assist you today\? Please tell me the reason for your call\./);
    expect(t.logs).toContain('voice_local_follow_up');
  });

  it('also after the caller first chose English: their language answer is not a reply of the model', async () => {
    // 14 Dec 2026, conversation check: "English." then "Yes, I am." — the safeguard counted the caller's turns and
    // stayed out, so "Thank you, Steven." was left in silence.
    const t = await call({ replies: ['Thank you, Steven.'], callerSays: ['English.', 'Yes, I am.'], nameOnFile: true, askLanguage: true });
    // Since 24 Dec 2026 the line answers this "yes" itself, with the script's own words and no wait for the model.
    expect(t.heard).toBe('Thank you for confirming that. Now, how may Plas-cheh-ma assist you today? Please tell me the reason for your call.');
  });

  it('a reply that already asks something gets nothing added', async () => {
    const t = await call({ replies: ['Thank you, Steven. How may I help you today?'], callerSays: ['Yes, I am.'], nameOnFile: true });
    expect(t.heard).not.toMatch(REASON);
  });

  it('a reply that asks for the reason without a question mark gets nothing added', async () => {
    // 14 Dec 2026, conversation check: "Please tell me the reason for your call." was followed by the same question.
    const t = await call({ replies: ['Thank you, Steven. Please tell me the reason for your call.'], callerSays: ['Yes, I am.'], nameOnFile: true });
    expect(t.heard).not.toMatch(/Now, how may/);
  });

  it('a caller with no name on file gets nothing added', async () => {
    const t = await call({ replies: ['Thank you.'], callerSays: ['Hello.'], nameOnFile: false });
    expect(t.heard).not.toMatch(REASON);
  });

  it('only on the first answer: a later thank-you gets nothing added', async () => {
    const t = await call({ replies: ['Thank you, Steven. How may I help you today?', 'Thank you for that.'], callerSays: ['Yes, I am.', 'I want to complain.'], nameOnFile: true });
    expect(t.heard).not.toMatch(REASON);
  });

  it('not in Hausa: there is no approved Hausa wording', async () => {
    const t = await call({ replies: ['Na gode, Steven.'], callerSays: ['Eh, ni ne.'], nameOnFile: true, lang: 'ha' });
    expect(t.heard).not.toMatch(REASON);
  });
});
