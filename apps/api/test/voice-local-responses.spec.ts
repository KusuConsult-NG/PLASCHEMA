/**
 * The voice line on the Responses API (gpt-6.2-sol, 14 Dec 2026).
 *
 * gpt-6.2-sol refuses function tools with reasoning on Chat Completions, so the
 * line asks it through /v1/responses. These tests hold the request's shape (as
 * the real API accepted it), the streamed events the line speaks or acts on,
 * the reasoning carried between requests with store=false, and the cost sums.
 * Real-model behaviour is checked separately, by conversation-check.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  promptCacheKey,
  readUsage,
  streamChat,
  toResponsesInput,
  toResponsesTools,
  usesResponsesApi,
  voiceReasoningEffort,
  warmPromptCache,
  type ChatMessage,
  type LlmEvent,
  type LlmUsage,
} from '../src/voice-local/llm';
import { llmCostUsd } from '../src/voice-local/llm-pricing';
import { CachedSpeech } from '../src/voice-local/tts';
import { TtsCache } from '../src/voice-local/tts-cache';
import { localToolDefinitions } from '../src/voice-local/voice-tools';
import { VoiceSession } from '../src/voice-local/voice-session';

const enc = new TextEncoder();
/** A Responses API event stream, as the real API sends it (event + data lines). */
const responsesStream = (events: any[]) =>
  new Response(
    new ReadableStream({
      start(c) {
        c.enqueue(enc.encode(events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('')));
        c.close();
      },
    }),
    { status: 200 },
  );
const USAGE = {
  input_tokens: 12_000,
  input_tokens_details: { cached_tokens: 11_500, cache_write_tokens: 500, cache_write_tokens_details: { ttl_30m_tokens: 500, ttl_12h_tokens: 0 } },
  output_tokens: 60,
  output_tokens_details: { reasoning_tokens: 20 },
  total_tokens: 12_060,
};
const REASONING = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'The caller wants plans; search first.' }], encrypted_content: 'gAAAA-opaque' };
const toolCallEvents = (name: string, args: string, callId = 'call_abc') => [
  { type: 'response.created', response: {} },
  { type: 'response.output_item.added', item: { type: 'reasoning', id: 'rs_1' } },
  { type: 'response.reasoning_summary_text.delta', delta: 'The caller wants plans' },
  { type: 'response.output_item.done', item: REASONING },
  { type: 'response.output_item.added', item: { type: 'function_call', name, call_id: callId, arguments: '' } },
  { type: 'response.function_call_arguments.delta', delta: args.slice(0, 5) },
  { type: 'response.function_call_arguments.delta', delta: args.slice(5) },
  { type: 'response.function_call_arguments.done', arguments: args },
  { type: 'response.output_item.done', item: { type: 'function_call', id: 'fc_1', name, call_id: callId, arguments: args } },
  { type: 'response.completed', response: { usage: USAGE } },
];
const textEvents = (...deltas: string[]) => [
  { type: 'response.created', response: {} },
  ...deltas.map((delta) => ({ type: 'response.output_text.delta', delta })),
  { type: 'response.output_text.done', text: deltas.join('') },
  { type: 'response.completed', response: { usage: { ...USAGE, output_tokens: 30, output_tokens_details: { reasoning_tokens: 0 } } } },
];

const ENV_KEYS = ['LOCAL_VOICE_LLM_MODEL', 'OPENAI_API_KEY', 'LOCAL_VOICE_LLM_API', 'LOCAL_VOICE_REASONING_EFFORT', 'LOCAL_VOICE_VERBOSITY', 'LLM_BASE_URL'] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
beforeEach(() => {
  process.env.OPENAI_API_KEY = 'sk-test';
  process.env.LOCAL_VOICE_LLM_MODEL = 'gpt-6.2-sol';
  for (const k of ['LOCAL_VOICE_LLM_API', 'LOCAL_VOICE_REASONING_EFFORT', 'LOCAL_VOICE_VERBOSITY', 'LLM_BASE_URL'] as const) delete process.env[k];
});
afterAll(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe('which API the voice model is asked through', () => {
  it('gpt-5 and later use the Responses API; gpt-4.1 (the rollback) and Gemini keep Chat Completions', () => {
    expect(usesResponsesApi('gpt-6.2-sol')).toBe(true);
    expect(usesResponsesApi('gpt-5.4-mini')).toBe(true);
    expect(usesResponsesApi('gpt-4.1')).toBe(false);
    expect(usesResponsesApi('gemini-3.8-flash')).toBe(false);
    process.env.LOCAL_VOICE_LLM_API = 'chat';
    expect(usesResponsesApi('gpt-6.2-sol')).toBe(false);
    process.env.LOCAL_VOICE_LLM_API = 'responses';
    expect(usesResponsesApi('gpt-4.1')).toBe(true);
  });

  it('reasoning effort is low unless set', () => {
    expect(voiceReasoningEffort()).toBe('low');
    process.env.LOCAL_VOICE_REASONING_EFFORT = 'medium';
    expect(voiceReasoningEffort()).toBe('medium');
  });

  it('gpt-4.1 still goes to /chat/completions with its old body', async () => {
    process.env.LOCAL_VOICE_LLM_MODEL = 'gpt-4.1';
    const urls: string[] = [];
    const fetchImpl = (async (u: any, init: any) => {
      urls.push(String(u));
      const b = JSON.parse(init.body);
      expect(b.messages).toBeDefined();
      expect(b.temperature).toBe(0.4);
      return new Response('data: {"choices":[{"delta":{"content":"Hi."}}]}\n\ndata: [DONE]\n\n', { status: 200 });
    }) as any;
    for await (const _ of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, fetchImpl)) void _;
    expect(urls[0]).toMatch(/\/chat\/completions$/);
  });
});

describe('the Responses API request', () => {
  const tools = localToolDefinitions();
  const history: ChatMessage[] = [
    { role: 'system', content: 'You are Sarah of PLASCHEMA.\n\n## This call\n\n- {{caller_name}} = "Test Caller"' },
    { role: 'assistant', content: 'Hello. How can I help you?' },
    { role: 'user', content: 'What plans do you have?' },
  ];

  it('has the settings the real API accepted, and no temperature', async () => {
    const reqs: Array<{ url: string; body: any }> = [];
    const fetchImpl = (async (u: any, init: any) => {
      reqs.push({ url: String(u), body: JSON.parse(init.body) });
      return responsesStream(textEvents('We have three plans.'));
    }) as any;
    for await (const _ of streamChat(history, tools, new AbortController().signal, fetchImpl)) void _;
    const { url, body } = reqs[0];
    expect(url).toMatch(/\/responses$/);
    expect(body).toMatchObject({
      model: 'gpt-6.2-sol',
      stream: true,
      store: false,
      include: ['reasoning.encrypted_content'],
      reasoning: { effort: 'low' },
      service_tier: 'default',
      tool_choice: 'auto',
      max_output_tokens: 2500,
    });
    for (const k of ['temperature', 'max_tokens', 'messages', 'instructions', 'prompt_cache_retention', 'text']) expect(body).not.toHaveProperty(k);
  });

  it('keeps every tool, in the same order, with its schema unchanged and strict off', () => {
    const out = toResponsesTools(tools);
    expect(out.map((t) => t.name)).toEqual(tools.map((t) => t.function.name));
    expect(out.length).toBe(tools.length);
    out.forEach((t, i) => {
      expect(t).toEqual({ type: 'function', name: tools[i].function.name, description: tools[i].function.description, parameters: tools[i].function.parameters, strict: false });
    });
    for (const name of [
      'search-knowledge', 'lookup-customer', 'set-call-language', 'update-caller-profile', 'check-enrolment-status', 'register-enrollee',
      'request-card-replacement', 'payment-details', 'create-ticket', 'request-callback', 'check-availability', 'book-appointment',
      'check-booking', 'reschedule-booking', 'cancel-booking',
    ]) {
      expect(out.map((t) => t.name)).toContain(name);
    }
  });

  it('sends the shared script first and the caller details after it, as two developer messages', () => {
    const input = toResponsesInput(history);
    expect(input[0]).toEqual({ role: 'developer', content: 'You are Sarah of PLASCHEMA.' });
    expect(input[1]).toEqual({ role: 'developer', content: '## This call\n\n- {{caller_name}} = "Test Caller"' });
    expect(input[0].content + '\n\n' + input[1].content).toBe(history[0].content);
    expect(input.slice(2)).toEqual([
      { role: 'assistant', content: 'Hello. How can I help you?' },
      { role: 'user', content: 'What plans do you have?' },
    ]);
  });

  it('the prompt cache key names no caller and stays the same for the whole call', () => {
    const a = promptCacheKey(history);
    expect(promptCacheKey(history)).toBe(a);
    expect(a).toMatch(/^voice-gpt-6\.2-sol-\d+$/);
    expect(a).not.toMatch(/Test|Caller/);
  });

  it('a tool round goes back as reasoning, function_call and function_call_output; unanswered or orphaned parts are left out', () => {
    const input = toResponsesInput([
      { role: 'system', content: 'S' },
      { role: 'user', content: 'Plans?' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'search-knowledge', arguments: '{"query":"plans"}' }, reasoning: [REASONING] }] },
      { role: 'tool', tool_call_id: 'c1', content: '{"found":true}' },
      { role: 'tool', tool_call_id: 'nobody-asked', content: '{}' },
      { role: 'assistant', content: 'Let me', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'request-callback', arguments: 'not json' } }] },
      { role: 'assistant', content: '' },
    ]);
    expect(input).toEqual([
      { role: 'developer', content: 'S' },
      { role: 'user', content: 'Plans?' },
      REASONING,
      { type: 'function_call', call_id: 'c1', name: 'search-knowledge', arguments: '{"query":"plans"}' },
      { type: 'function_call_output', call_id: 'c1', output: '{"found":true}' },
      { role: 'assistant', content: 'Let me' },
    ]);
  });

  it('verbosity is sent only when set', async () => {
    process.env.LOCAL_VOICE_VERBOSITY = 'low';
    let body: any;
    const fetchImpl = (async (_u: any, init: any) => ((body = JSON.parse(init.body)), responsesStream(textEvents('Yes.')))) as any;
    for await (const _ of streamChat(history, [], new AbortController().signal, fetchImpl)) void _;
    expect(body.text).toEqual({ verbosity: 'low' });
  });
});

describe('the Responses API stream', () => {
  it('speaks only the answer text: never reasoning, never tool arguments', async () => {
    const fetchImpl = (async () => responsesStream(textEvents('We have ', 'three plans.'))) as any;
    const events: LlmEvent[] = [];
    for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, fetchImpl)) events.push(ev);
    expect(events).toEqual([
      { type: 'text', delta: 'We have ' },
      { type: 'text', delta: 'three plans.' },
    ]);
  });

  it('typographic quotes reach the line as plain ones, so its guards read "don\'t have" as a decline', async () => {
    const fetchImpl = (async () => responsesStream(textEvents('I don\u2019t have that, but \u201Cyes\u201D I can\u2019t.'))) as any;
    const events: LlmEvent[] = [];
    for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, fetchImpl)) events.push(ev);
    expect(events).toEqual([{ type: 'text', delta: 'I don\'t have that, but "yes" I can\'t.' }]);
  });

  it('a tool call is yielded once, complete, with its call id and the reasoning before it; nothing is spoken', async () => {
    const fetchImpl = (async () => responsesStream(toolCallEvents('search-knowledge', '{"query":"plans"}'))) as any;
    const events: LlmEvent[] = [];
    const usage: LlmUsage[] = [];
    for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, fetchImpl, (u) => usage.push(u))) events.push(ev);
    expect(events).toEqual([
      {
        type: 'tool_calls',
        calls: [{ id: 'call_abc', type: 'function', function: { name: 'search-knowledge', arguments: '{"query":"plans"}' }, reasoning: [REASONING] }],
      },
    ]);
    expect(JSON.stringify(events)).not.toMatch(/"type":"text"/);
    expect(usage).toEqual([{ prompt: 12_000, cached: 11_500, output: 60, cacheWrite: 500, reasoning: 20 }]);
  });

  it('several tool calls in one reply all come back, in order', async () => {
    const events = [
      { type: 'response.output_item.done', item: { type: 'function_call', name: 'lookup-customer', call_id: 'a', arguments: '{}' } },
      { type: 'response.output_item.done', item: { type: 'function_call', name: 'search-knowledge', call_id: 'b', arguments: '{"query":"Bukuru"}' } },
      { type: 'response.completed', response: { usage: USAGE } },
    ];
    const out: LlmEvent[] = [];
    for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, (async () => responsesStream(events)) as any)) out.push(ev);
    expect(out).toHaveLength(1);
    expect((out[0] as any).calls.map((c: any) => [c.id, c.function.name])).toEqual([
      ['a', 'lookup-customer'],
      ['b', 'search-knowledge'],
    ]);
  });

  it('usage is counted once per request, from the final event only', async () => {
    const usage: LlmUsage[] = [];
    for await (const _ of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, (async () => responsesStream(textEvents('A', 'B', 'C.'))) as any, (u) => usage.push(u))) void _;
    expect(usage).toHaveLength(1);
  });

  it('a reply cut short by the output budget keeps what was said and reports usage', async () => {
    const events = [
      { type: 'response.output_text.delta', delta: 'Formal sector plan covers' },
      { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' }, usage: USAGE } },
    ];
    const out: LlmEvent[] = [];
    const usage: LlmUsage[] = [];
    for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, (async () => responsesStream(events)) as any, (u) => usage.push(u))) out.push(ev);
    expect(out).toEqual([{ type: 'text', delta: 'Formal sector plan covers' }]);
    expect(usage).toHaveLength(1);
  });

  it('a failed response is an error the call can fail over on', async () => {
    const events = [{ type: 'response.failed', response: { error: { code: 'server_error', message: 'boom' } } }];
    await expect(
      (async () => {
        for await (const _ of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, (async () => responsesStream(events)) as any)) void _;
      })(),
    ).rejects.toThrow(/server_error/);
  });

  it('retries once on a transient 503, never on a 400', async () => {
    let n = 0;
    const flaky = (async () => (++n === 1 ? new Response('busy', { status: 503 }) : responsesStream(textEvents('Hello.')))) as any;
    const out: LlmEvent[] = [];
    for await (const ev of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, flaky)) out.push(ev);
    expect(n).toBe(2);
    expect(out).toEqual([{ type: 'text', delta: 'Hello.' }]);

    let m = 0;
    const refusing = (async () => (m++, new Response('{"error":{"message":"bad"}}', { status: 400 }))) as any;
    await expect(
      (async () => {
        for await (const _ of streamChat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, refusing)) void _;
      })(),
    ).rejects.toThrow(/HTTP 400/);
    expect(m).toBe(1);
  });

  it('the warm-up is a short, unstreamed request on the same prefix and key, and reports its usage', async () => {
    const history: ChatMessage[] = [{ role: 'system', content: 'S' }];
    let body: any;
    const usage: LlmUsage[] = [];
    await warmPromptCache(
      history,
      [],
      (async (_u: any, init: any) => ((body = JSON.parse(init.body)), new Response(JSON.stringify({ usage: USAGE }), { status: 200 }))) as any,
      (u) => usage.push(u),
    );
    expect(body.stream).toBe(false);
    expect(body.max_output_tokens).toBe(16);
    expect(body.store).toBe(false);
    expect(body.prompt_cache_key).toBe(promptCacheKey(history));
    expect(body.input[0]).toEqual({ role: 'developer', content: 'S' });
    expect(usage).toHaveLength(1);
  });
});

describe('the cost of a request', () => {
  it('prices each input token once, and does not add reasoning to output again', () => {
    // 11,500 cached at $0.10, 500 written at $2.50, 0 plain; 60 output at $10.
    expect(llmCostUsd('gpt-6.2-sol', { prompt: 12_000, cached: 11_500, cacheWrite: 500, output: 60, reasoning: 20 })).toBeCloseTo(
      (11_500 * 0.1 + 500 * 2.5 + 60 * 10) / 1e6,
      10,
    );
    // gpt-4.1: no write charge; uncached at $2, cached at $0.50, output $8.
    expect(llmCostUsd('gpt-4.1', { prompt: 10_000, cached: 8_000, output: 100 })).toBeCloseTo((2_000 * 2 + 8_000 * 0.5 + 100 * 8) / 1e6, 10);
    expect(llmCostUsd('some-other-model', { prompt: 1, cached: 0, output: 1 })).toBeNull();
  });

  it('readUsage reads the Responses API shape', () => {
    expect(readUsage(USAGE)).toEqual({ prompt: 12_000, cached: 11_500, output: 60, cacheWrite: 500, reasoning: 20 });
  });
});

describe('a call on the Responses API, through the real VoiceSession', () => {
  it('runs a tool once, sends its reasoning and result back, and speaks only the answer', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ace-responses-'));
    const spoken: string[] = [];
    const voice = new CachedSpeech(
      {
        name: 't',
        voice: 'v',
        synthesize: async (t: string) => {
          spoken.push(t);
          return Buffer.alloc(3200, 1);
        },
      } as any,
      new TtsCache(dir),
    );
    const bodies: any[] = [];
    const fetchImpl = (async (_u: any, init: any) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (body.stream === false) return new Response(JSON.stringify({ usage: USAGE }), { status: 200 });
      const lastIsOutput = body.input[body.input.length - 1]?.type === 'function_call_output';
      return responsesStream(lastIsOutput ? textEvents('Yes, a slot is free on Monday at ten.') : toolCallEvents('check-availability', '{"date":"2026-12-21"}', 'call_av'));
    }) as any;
    const ran: string[] = [];
    let stt: any = null;
    const s = new VoiceSession(
      {
        sendAudio: () => undefined,
        close: () => undefined,
        stt: async (ev: any) => {
          stt = ev;
          return { send: () => undefined, close: () => undefined };
        },
        assistantVoice: voice,
        llm: (m: ChatMessage[], t: any[], sig: AbortSignal, u?: (x: LlmUsage) => void) => streamChat(m, t, sig, fetchImpl, u),
        warm: (m: ChatMessage[], t: any[], u?: (x: LlmUsage) => void) => warmPromptCache(m, t, fetchImpl, u),
        tools: localToolDefinitions(),
        runTool: async (name: string) => {
          ran.push(name);
          return { ok: true, available: true, slots: ['Monday 10:00'] };
        },
        log: () => undefined,
      } as any,
      { systemPrompt: 'You are Sarah.\n\n## This call\n\n- {{x}} = "y"', opening: 'Hello. How can I help you?', personal: [] },
    );
    await s.start();
    await new Promise((r) => setTimeout(r, 400));
    stt.onFinal('Is there an appointment free on Monday?', true);
    await new Promise((r) => setTimeout(r, 2_000));

    expect(ran.filter((n) => n === 'check-availability')).toHaveLength(1);
    const followUp = bodies.find((b) => b.stream === true && b.input.some((i: any) => i.type === 'function_call_output'));
    expect(followUp).toBeDefined();
    const types = followUp.input.map((i: any) => i.type ?? i.role);
    const at = types.indexOf('function_call');
    expect(types[at - 1]).toBe('reasoning');
    expect(followUp.input[at - 1].encrypted_content).toBe('gAAAA-opaque');
    expect(followUp.input[at].call_id).toBe('call_av');
    expect(followUp.input.find((i: any) => i.type === 'function_call_output').call_id).toBe('call_av');
    // Every request on the call shares one cache key.
    expect(new Set(bodies.map((b) => b.prompt_cache_key)).size).toBe(1);
    // Spoken: the opening and the answer, never the reasoning summary or the tool arguments.
    const all = spoken.join(' ');
    expect(all).toMatch(/Monday at ten/);
    expect(all).not.toMatch(/search first|caller wants|2026-12-21/);
    expect(s.llmUsage.cacheWrite).toBeGreaterThan(0);
    expect(s.llmUsage.reasoning).toBeGreaterThan(0);
    await s.finish('completed');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
