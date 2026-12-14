import { median, timeBody } from '../src/voice-local/latency-probe';

describe('latency probe', () => {
  it('times a streamed body to its first byte, its first 4 KB and its end', async () => {
    let t = 1_000;
    const chunks = [Buffer.alloc(44), Buffer.alloc(5_000), Buffer.alloc(5_000)];
    const stamps = [1_100, 1_400, 1_900, 1_900];
    let i = 0;
    const res = { body: { getReader: () => ({ read: async () => { t = stamps[i]; const c = chunks[i++]; return c ? { done: false, value: c } : { done: true }; } }) } } as any;
    expect(await timeBody(1_000, res, () => t)).toEqual({ firstByteMs: 100, first4kMs: 400, lastByteMs: 900, bytes: 10_044 });
  });

  it('reports the end when the body never reaches 4 KB', async () => {
    let t = 0;
    const stamps = [50, 80];
    let i = 0;
    const res = { body: { getReader: () => ({ read: async () => { t = stamps[i]; return i++ === 0 ? { done: false, value: Buffer.alloc(10) } : { done: true }; } }) } } as any;
    expect(await timeBody(0, res, () => t)).toEqual({ firstByteMs: 50, first4kMs: 80, lastByteMs: 80, bytes: 10 });
  });

  it('takes the middle run', () => {
    expect(median([900, 100, 400])).toBe(400);
    expect(median([300, 100])).toBe(100);
  });
});

/**
 * Audit of 14 Dec 2026: the probe built its own Chat Completions request with
 * max_tokens, which gpt-6.2-sol refuses (HTTP 400), so it could not time the
 * line's own model. It now times each model through the line's request.
 * Fake provider: no API calls.
 */
describe("latency probe: the model through the line's own request", () => {
  const enc = new TextEncoder();
  const stream = (text: string) => new Response(new ReadableStream({ start: (c) => (c.enqueue(enc.encode(text)), c.close()) }), { status: 200 });
  const ENV = ['OPENAI_API_KEY', 'LOCAL_VOICE_LLM_MODEL', 'LLM_BASE_URL'] as const;
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  beforeEach(() => {
    process.env.OPENAI_API_KEY = 'sk-test';
    process.env.LOCAL_VOICE_LLM_MODEL = 'gpt-4.1';
    delete process.env.LLM_BASE_URL;
  });
  afterAll(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it('times gpt-6.2-sol on the Responses API, with no max_tokens, and reports the cached tokens', async () => {
    const { probeModel } = await import('../src/voice-local/latency-probe');
    const sent: Array<{ url: string; body: any }> = [];
    const fetchImpl = (async (url: any, init: any) => {
      sent.push({ url: String(url), body: JSON.parse(init.body) });
      const cached = sent.length === 1 ? 0 : 9_000;
      return stream(
        [
          { type: 'response.output_text.delta', delta: 'Which community?' },
          { type: 'response.completed', response: { usage: { input_tokens: 10_000, input_tokens_details: { cached_tokens: cached }, output_tokens: 5 } } },
        ]
          .map((e) => `data: ${JSON.stringify(e)}\n\n`)
          .join(''),
      );
    }) as unknown as typeof fetch;
    const out = await probeModel('gpt-6.2-sol', fetchImpl);
    expect(sent.map((r) => new URL(r.url).pathname)).toEqual(['/v1/responses', '/v1/responses']);
    for (const r of sent) {
      expect(r.body.model).toBe('gpt-6.2-sol');
      expect(r.body).not.toHaveProperty('max_tokens');
      expect(r.body.tools.length).toBeGreaterThan(0);
    }
    expect(out[0]).toMatch(/^first: first words \d+ ms, total \d+ ms, 10000 prompt tokens \(0 cached\), responses$/);
    expect(out[1]).toMatch(/^cached: .*\(9000 cached\), responses$/);
    // The line's own setting is left as it was.
    expect(process.env.LOCAL_VOICE_LLM_MODEL).toBe('gpt-4.1');
  });

  it('times gpt-4.1 on Chat Completions, as the rollback line would send it', async () => {
    const { probeModel } = await import('../src/voice-local/latency-probe');
    const paths: string[] = [];
    const fetchImpl = (async (url: any) => {
      paths.push(new URL(String(url)).pathname);
      return stream(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Which community?' } }] })}\n\ndata: [DONE]\n\n`);
    }) as unknown as typeof fetch;
    const out = await probeModel('gpt-4.1', fetchImpl);
    expect(paths).toEqual(['/v1/chat/completions', '/v1/chat/completions']);
    expect(out[0]).toMatch(/, chat$/);
  });

  it('reports a failed request in its line instead of stopping the probe', async () => {
    const { probeModel } = await import('../src/voice-local/latency-probe');
    const fetchImpl = (async () => new Response('{"error":{"message":"bad key"}}', { status: 401 })) as unknown as typeof fetch;
    const out = await probeModel('gpt-6.2-sol', fetchImpl);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^first: Language model refused \(HTTP 401\)/);
  });
});
