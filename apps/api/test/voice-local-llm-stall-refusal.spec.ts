/**
 * Audit of 14 Dec 2026: a model request that stalled, or a refusal, left the
 * caller in silence. streamChat now cuts a request that sends nothing for
 * llmStallMs() and asks once more while the caller has heard nothing of the
 * reply; a refusal with no words and no tool call is asked once more too. A
 * second stall or refusal is an error (the call fails over, as on any model
 * failure). A refusal's own text is never spoken. Fake provider: no API calls.
 */
import { llmStallMs, streamChat, type LlmEvent } from '../src/voice-local/llm';

const enc = new TextEncoder();
const sse = (lines: string[]) => lines.map((l) => `data: ${l}\n\n`).join('');
const responses = (events: any[]) => sse(events.map((e) => JSON.stringify(e)));
const done = { type: 'response.completed', response: { usage: { input_tokens: 10, output_tokens: 2 } } };
const textReply = (t: string) => responses([{ type: 'response.output_text.delta', delta: t }, done]);
const refusalReply = responses([
  { type: 'response.refusal.delta', delta: 'I cannot help with that.' },
  { type: 'response.refusal.done', refusal: 'I cannot help with that.' },
  done,
]);

/** A body sent whole, or one that sends `first` and then nothing until the request is aborted. */
function body(text: string, hangAfter = false, signal?: AbortSignal): Response {
  return new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(enc.encode(text));
        if (!hangAfter) return c.close();
        signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
      },
    }),
    { status: 200 },
  );
}
/** A request that never answers until aborted. */
const hang = (signal?: AbortSignal | null) =>
  new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));

/** A fake provider that answers request i with `plan[i]`. */
function provider(plan: Array<'hang' | 'hang-after-text' | string>) {
  let n = 0;
  const fetchImpl = (async (_url: any, init: any) => {
    const step = plan[Math.min(n++, plan.length - 1)];
    if (step === 'hang') return hang(init.signal);
    if (step === 'hang-after-text') return body(textReply('Hello there.').replace(/data: \{"type":"response.completed".*\n\n/, ''), true, init.signal);
    return body(step);
  }) as unknown as typeof fetch;
  return { fetchImpl, count: () => n };
}

async function collect(fetchImpl: typeof fetch, signal = new AbortController().signal) {
  const events: LlmEvent[] = [];
  for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], signal, fetchImpl)) events.push(ev);
  return events;
}
const words = (events: LlmEvent[]) => events.map((e) => (e.type === 'text' ? e.delta : '')).join('');

const ENV = ['OPENAI_API_KEY', 'LOCAL_VOICE_LLM_MODEL', 'LOCAL_VOICE_LLM_STALL_MS', 'LLM_BASE_URL'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
let warn: jest.SpyInstance;
beforeEach(() => {
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.LOCAL_VOICE_LLM_MODEL = 'gpt-6.2-sol';
  process.env.LOCAL_VOICE_LLM_STALL_MS = '3000';
  delete process.env.LLM_BASE_URL;
  warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => warn.mockRestore());
afterAll(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('llmStallMs', () => {
  it('is 15 seconds by default and kept between 3 and 60 seconds', () => {
    delete process.env.LOCAL_VOICE_LLM_STALL_MS;
    expect(llmStallMs()).toBe(15_000);
    process.env.LOCAL_VOICE_LLM_STALL_MS = '100';
    expect(llmStallMs()).toBe(3_000);
    process.env.LOCAL_VOICE_LLM_STALL_MS = '999999';
    expect(llmStallMs()).toBe(60_000);
    process.env.LOCAL_VOICE_LLM_STALL_MS = 'nonsense';
    expect(llmStallMs()).toBe(15_000);
  });
});

describe('a stalled request', () => {
  it('is cut and asked once more when nothing was said yet', async () => {
    const p = provider(['hang', textReply('Hello there.')]);
    expect(words(await collect(p.fetchImpl))).toBe('Hello there.');
    expect(p.count()).toBe(2);
    expect(warn.mock.calls.join(' ')).toMatch(/reason=stalled/);
  }, 15_000);

  it('stalling twice is an error, so the call fails over instead of waiting in silence', async () => {
    const p = provider(['hang', 'hang']);
    await expect(collect(p.fetchImpl)).rejects.toThrow(/stalled: nothing for 3000 ms/);
    expect(p.count()).toBe(2);
  }, 15_000);

  it('a stream that stops after words were said is an error, not asked again (the caller would hear them twice)', async () => {
    const p = provider(['hang-after-text', textReply('Never asked.')]);
    const got: LlmEvent[] = [];
    await expect(
      (async () => {
        for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, p.fetchImpl)) got.push(ev);
      })(),
    ).rejects.toThrow(/stalled/);
    expect(words(got)).toBe('Hello there.');
    expect(p.count()).toBe(1);
  }, 15_000);

  it('the turn being cut (the caller spoke over it) is not taken for a stall', async () => {
    const p = provider(['hang', textReply('Never asked.')]);
    const turn = new AbortController();
    setTimeout(() => turn.abort(), 200);
    await expect(collect(p.fetchImpl, turn.signal)).rejects.toThrow();
    expect(p.count()).toBe(1);
    expect(warn.mock.calls.join(' ')).not.toMatch(/stalled/);
  }, 15_000);
});

describe('a refusal', () => {
  it('is never spoken, and is asked once more', async () => {
    const p = provider([refusalReply, textReply('The Informal Sector Plan is twelve thousand naira.')]);
    const events = await collect(p.fetchImpl);
    expect(words(events)).toBe('The Informal Sector Plan is twelve thousand naira.');
    expect(words(events)).not.toMatch(/cannot help/);
    expect(p.count()).toBe(2);
    expect(warn.mock.calls.join(' ')).toMatch(/reason=refusal/);
  });

  it('a refusal in the finished message item counts too', async () => {
    const asItem = responses([{ type: 'response.output_item.done', item: { type: 'message', content: [{ type: 'refusal', refusal: 'No.' }] } }, done]);
    const p = provider([asItem, textReply('Yes.')]);
    expect(words(await collect(p.fetchImpl))).toBe('Yes.');
    expect(p.count()).toBe(2);
  });

  it('refusing twice is an error, so the call fails over instead of staying silent', async () => {
    const p = provider([refusalReply, refusalReply]);
    await expect(collect(p.fetchImpl)).rejects.toThrow(/declined to answer/);
    expect(p.count()).toBe(2);
  });

  it('on the gpt-4.1 rollback (Chat Completions) too', async () => {
    process.env.LOCAL_VOICE_LLM_MODEL = 'gpt-4.1';
    const refusal = sse([JSON.stringify({ choices: [{ delta: { refusal: 'I cannot help with that.' } }] }), '[DONE]']);
    const answer = sse([JSON.stringify({ choices: [{ delta: { content: 'Hello.' } }] }), '[DONE]']);
    const p = provider([refusal, answer]);
    expect(words(await collect(p.fetchImpl))).toBe('Hello.');
    expect(p.count()).toBe(2);
  });

  it('an ordinary answer is asked once only', async () => {
    const p = provider([textReply('Hello.'), textReply('Never asked.')]);
    expect(words(await collect(p.fetchImpl))).toBe('Hello.');
    expect(p.count()).toBe(1);
  });
});
