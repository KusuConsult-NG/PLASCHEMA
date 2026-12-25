import { chatCompletionsUrl, llmConfig } from '@ace/orchestrator';
import type { OpenAiTool } from './voice-tools';

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /** Provider-specific metadata (e.g. Gemini 3.x `google.thought_signature`) that must be echoed back on the next turn. */
  extra_content?: Record<string, unknown>;
  /**
   * Responses API only: the model's reasoning items (encrypted, opaque) that
   * came before this call, held on the first call of a round. With store=false
   * the provider keeps nothing, so they are sent back before the call on the
   * next request for the model to carry on from them. Never spoken or logged.
   */
  reasoning?: unknown[];
}

export type LlmEvent = { type: 'text'; delta: string } | { type: 'tool_calls'; calls: ToolCall[] };

/**
 * Tokens one model request used, as the provider reports them: `cached` is the
 * part of `prompt` served from the provider's prompt cache (billed at a
 * discount). Measured since 1 Dec 2026, when the account's credit ran out
 * faster than expected and nothing on the line said where the tokens went.
 */
export interface LlmUsage {
  prompt: number;
  cached: number;
  output: number;
  /**
   * Responses API only. `cacheWrite`: the part of `prompt` written to the
   * provider's cache (billed above the plain input rate on gpt-5.6 and later).
   * `reasoning`: the part of `output` the model spent reasoning; already
   * inside `output`, so never added to it again.
   */
  cacheWrite?: number;
  reasoning?: number;
}
export type OnUsage = (usage: LlmUsage) => void;

/**
 * The provider's usage object: Chat Completions' shape (Gemini's compatible
 * endpoint uses the same names) or the Responses API's (`input_tokens`,
 * `output_tokens`, with cache writes and reasoning reported too).
 */
export function readUsage(u: any): LlmUsage | null {
  if (!u || typeof u !== 'object') return null;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  if ('input_tokens' in u || 'output_tokens' in u) {
    return {
      prompt: n(u.input_tokens),
      cached: n(u.input_tokens_details?.cached_tokens),
      output: n(u.output_tokens),
      cacheWrite: n(u.input_tokens_details?.cache_write_tokens),
      reasoning: n(u.output_tokens_details?.reasoning_tokens),
    };
  }
  return { prompt: n(u.prompt_tokens), cached: n(u.prompt_tokens_details?.cached_tokens), output: n(u.completion_tokens) };
}

/**
 * The model the phone line uses: gpt-4.1 by default, chosen by the owner on
 * 28 Nov 2026 after the latency probe on the server measured its first words
 * at 0.86–0.90 s with the real script, against gpt-4o's 1.03 s cached and 1.45 s
 * uncached (gpt-4o-mini: about 2.1 s). LOCAL_VOICE_LLM_MODEL overrides it;
 * compare models on the server with conversation-check.ts.
 */
export function voiceModel(): string {
  return process.env.LOCAL_VOICE_LLM_MODEL?.trim() || 'gpt-4.1';
}

/**
 * Whether the voice model is asked through the Responses API. gpt-5 and later
 * (and the o-series) are: gpt-6.2-sol refuses function tools with reasoning on
 * /v1/chat/completions (HTTP 400, checked against the real API, 14 Dec 2026).
 * gpt-4.1, the rollback model, and Gemini stay on Chat Completions, unchanged.
 * LOCAL_VOICE_LLM_API=responses|chat overrides.
 */
export function usesResponsesApi(model = voiceModel()): boolean {
  const forced = process.env.LOCAL_VOICE_LLM_API?.trim().toLowerCase();
  if (forced === 'responses') return true;
  if (forced === 'chat') return false;
  return /^(gpt-5|gpt-6|o\d)/i.test(model);
}

/**
 * Reasoning effort for the voice model on the Responses API: `low`, the
 * lowest gpt-6.2-sol accepts ("none" and "minimal" are refused, checked
 * 14 Dec 2026). LOCAL_VOICE_REASONING_EFFORT raises it, only after
 * conversation-check shows a need.
 */
export function voiceReasoningEffort(): string {
  return process.env.LOCAL_VOICE_REASONING_EFFORT?.trim() || 'low';
}

/**
 * The most a reply may use, reasoning included (the Responses API counts both
 * against `max_output_tokens`). Most replies are 25-50 words, but a full list
 * (COMPLETE ANSWERS) runs to several hundred, more in Hausa, and a budget that
 * runs out part-way leaves the caller with half of it.
 */
export function voiceMaxOutputTokens(): number {
  const n = Number(process.env.LOCAL_VOICE_MAX_OUTPUT_TOKENS);
  return Number.isInteger(n) && n >= 64 ? n : 2500;
}

/**
 * One streamed chat completion. Text is yielded as it arrives, so the first
 * sentence is being spoken while the rest is still being written; tool calls
 * are assembled from their fragments and yielded once, complete.
 */
/**
 * Gemini's OpenAI-compatible endpoint strictly rejects:
 * - requests ending with an `assistant` turn ("Requests ending with a model turn are not supported")
 * - consecutive `user` or `assistant` turns, or empty `assistant` stubs ("Request contains an invalid argument")
 * - orphaned `tool` responses or dangling `assistant.tool_calls` without matching `tool` responses
 * - `assistant.tool_calls[].function.arguments` that are not a valid JSON object
 *   (caught on 29 Nov 2026 in `conversation-check` L-ha: Gemini streamed invalid JSON
 *   arguments, VoiceSession replied "The arguments were not valid JSON. Try again.",
 *   and echoing the malformed arguments back in history caused Gemini to reject the
 *   retry turn with HTTP 400 INVALID_ARGUMENT)
 * Normalize those before sending to any `gemini-*` model without altering OpenAI payloads.
 */
function validGeminiToolArgs(raw: string | undefined): string {
  try {
    const parsed = JSON.parse(raw || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return raw || '{}';
  } catch {
    /* malformed JSON from a streamed tool call */
  }
  return '{}';
}

export function prepareGeminiMessages(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let pendingCallStart = -1;
  let pendingCallIds = new Set<string>();

  const dropIncompleteToolRound = () => {
    if (pendingCallIds.size > 0 && pendingCallStart >= 0) {
      out.length = pendingCallStart;
    }
    pendingCallStart = -1;
    pendingCallIds = new Set();
  };

  for (const m of messages) {
    if (m.role === 'tool') {
      if (!pendingCallIds.has(m.tool_call_id)) continue;
      pendingCallIds.delete(m.tool_call_id);
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: m.content?.trim() ? m.content : '{}' });
      if (pendingCallIds.size === 0) pendingCallStart = -1;
      continue;
    }
    dropIncompleteToolRound();
    if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content.trim() : '';
      const hasTools = !!m.tool_calls?.length;
      if (!text && !hasTools) continue;
      const prev = out[out.length - 1];
      if (prev && prev.role === 'assistant' && !prev.tool_calls?.length && !hasTools) {
        prev.content = [prev.content, text].filter(Boolean).join(' ');
        continue;
      }
      if (hasTools) {
        pendingCallStart = out.length;
        pendingCallIds = new Set(m.tool_calls!.map((tc) => tc.id));
      }
      out.push({
        role: 'assistant',
        content: text || null,
        ...(hasTools
          ? {
              tool_calls: m.tool_calls!.map((tc) => ({
                ...tc,
                function: { ...tc.function, arguments: validGeminiToolArgs(tc.function.arguments) },
              })),
            }
          : {}),
      });
      continue;
    }
    if (m.role === 'user') {
      const text = (m.content ?? '').trim();
      if (!text) continue;
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user') {
        prev.content = `${prev.content}\n${text}`;
        continue;
      }
      out.push({ role: 'user', content: text });
      continue;
    }
    out.push(m);
  }
  dropIncompleteToolRound();
  while (out.length > 1 && out[out.length - 1].role === 'assistant') {
    out.pop();
  }
  return out;
}

const TRANSIENT_LLM_STATUSES = new Set([500, 502, 503, 504]);
/** Codes OpenAI sends in a failed stream when the fault is on its side, and asking again may well succeed. */
const PROVIDER_BUSY_CODES = new Set(['server_is_overloaded', 'server_error']);
const BUSY_RETRY_WAIT_MS = 300;
/** A full per-minute allowance frees a little at a time: asked up to this often, for no longer than a caller will wait. */
const LIMITED_TRIES = 4;
const LIMITED_MAX_MS = 5_000;

/** A reply the provider gave up on because it was overloaded, over its per-minute limit, or failed on its side. */
class ProviderBusyError extends Error {
  /** Set when it was the per-minute allowance: how long to wait before asking again. */
  readonly limitedMs: number | null;
  constructor(readonly code: string, message: string, detail = message) {
    super(message);
    this.limitedMs = rateLimitWaitMs(detail);
  }
}

/**
 * How long to wait before asking again after a full per-minute allowance, or null when asking again is no use: no
 * credit left, or a wait no caller should sit through. OpenAI names the wait ("Please try again in 10ms").
 */
function rateLimitWaitMs(text: string): number | null {
  if (!/rate_limit_exceeded|rate limit reached/i.test(text)) return null;
  const m = /try again in\s+(?:(\d+)m(?!s))?\s*(?:([\d.]+)(ms|s))?/i.exec(text);
  const named = m ? Number(m[1] ?? 0) * 60_000 + Number(m[2] ?? 0) * (m[3]?.toLowerCase() === 's' ? 1_000 : 1) : 0;
  return named > 1_500 ? null : named + BUSY_RETRY_WAIT_MS;
}

/** The error fetch throws when the connection broke before any answer came: a reset, or a kept-alive connection the provider had closed. */
export function isConnectionError(err: any): boolean {
  const code = String(err?.cause?.code ?? err?.code ?? '');
  return /^(ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CLOSED)$/.test(code);
}

/**
 * One request, asked once more on a fresh connection when the connection
 * broke before anything came back. Connections are now kept open between a
 * caller's turns (config/http-keep-alive.ts); one the provider closed while
 * idle fails at once, and failing the call over for that would be wrong.
 */
export async function withReconnect(doFetch: () => Promise<Response>, signal: AbortSignal, model: string): Promise<Response> {
  try {
    return await doFetch();
  } catch (err) {
    if (signal.aborted || !isConnectionError(err)) throw err;
    // eslint-disable-next-line no-console
    console.warn(`voice_local_llm_reconnect model=${model} code=${String((err as any)?.cause?.code ?? (err as any)?.code)}`);
    return doFetch();
  }
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * The history as OpenAI accepts it: an assistant message with neither words
 * nor tool calls is dropped (OpenAI refuses `content: null` without
 * tool_calls with HTTP 400, and the caller goes to the backup line: replay
 * baseline, 2 Dec 2026). VoiceSession no longer writes one; this is the last
 * line of defence for any path that still might. Nothing else is changed.
 */
export function withoutEmptyReplies(messages: ChatMessage[]): ChatMessage[] {
  return messages.filter((m) => !(m.role === 'assistant' && !(typeof m.content === 'string' && m.content.trim()) && !m.tool_calls?.length));
}

// ── Responses API (gpt-5 and later) ───────────────────────────────────────────

/** `POST` target for the Responses API on the configured provider. */
export function responsesUrl(): string {
  return `${llmConfig().baseUrl}/responses`;
}

/** Where the call's own details begin in the script (call-setup.ts). Everything before it is the same on every call. */
const THIS_CALL_HEADING = '\n\n## This call\n';

/**
 * The call's history as Responses API input items. Same words, same order;
 * only the packaging changes:
 *  - the script is sent as developer messages, not `instructions`: the real
 *    API cached nothing sent as `instructions` and ~10,800 tokens of the same
 *    text sent as a developer message (checked 14 Dec 2026);
 *  - the script is split at "## This call" into two developer messages, so the
 *    part every call shares is a cacheable block of its own and the caller's
 *    details sit after it, never inside the shared prefix;
 *  - a tool round becomes its reasoning items, `function_call` items and their
 *    `function_call_output`s. A call without an output (or an output without its
 *    call) is left out, as the API refuses either.
 */
export function toResponsesInput(messages: ChatMessage[]): any[] {
  const answered = new Set<string>();
  const asked = new Set<string>();
  for (const m of messages) {
    if (m.role === 'tool') answered.add(m.tool_call_id);
    if (m.role === 'assistant') for (const c of m.tool_calls ?? []) asked.add(c.id);
  }
  const out: any[] = [];
  for (const m of withoutEmptyReplies(messages)) {
    if (m.role === 'system') {
      const at = m.content.indexOf(THIS_CALL_HEADING);
      if (at > 0) {
        out.push({ role: 'developer', content: m.content.slice(0, at) });
        out.push({ role: 'developer', content: m.content.slice(at + 2) });
      } else {
        out.push({ role: 'developer', content: m.content });
      }
    } else if (m.role === 'user') {
      if (m.content?.trim()) out.push({ role: 'user', content: m.content });
    } else if (m.role === 'assistant') {
      const text = typeof m.content === 'string' ? m.content.trim() : '';
      if (text) out.push({ role: 'assistant', content: text });
      const calls = (m.tool_calls ?? []).filter((c) => answered.has(c.id));
      if (calls.length) for (const r of m.tool_calls?.[0]?.reasoning ?? []) out.push(r);
      for (const c of calls) {
        out.push({ type: 'function_call', call_id: c.id, name: c.function.name, arguments: validGeminiToolArgs(c.function.arguments) });
      }
    } else if (m.role === 'tool') {
      if (asked.has(m.tool_call_id)) out.push({ type: 'function_call_output', call_id: m.tool_call_id, output: m.content?.trim() ? m.content : '{}' });
    }
  }
  return out;
}

/**
 * Typographic quotes as plain ones. gpt-6.2-sol writes "don’t" and "can’t"
 * with U+2019 where gpt-4.1 wrote "don't"; the line's guards and checks match
 * the plain apostrophe ("don't have", "can't see"), so with the curly one a
 * decline read as no decline (conversation-check, 14 Dec 2026: D5, D5b, D5c,
 * D7 and P5 failed on this alone). Speech is the same either way.
 */
export function plainQuotes(text: string): string {
  return text.replace(/[‘’‛′]/g, "'").replace(/[“”‟″]/g, '"');
}

/** The line's tools in the Responses API's shape. `strict: false` keeps their schemas as Chat Completions read them. */
export function toResponsesTools(tools: OpenAiTool[]): any[] {
  return tools.map((t) => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters, strict: false }));
}

/**
 * Which of a few prompt-cache routing keys a call uses, fixed for the call.
 * The key routes requests that share a prefix to the same cache; OpenAI's
 * guide warns that one prefix-and-key pair above ~15 requests a minute
 * overflows to other machines and misses. A handful of keys shares the long
 * script across calls without one key taking the whole line's traffic. The key
 * holds nothing about the caller or the call: the model and a shard number.
 */
const cacheShards = new WeakMap<ChatMessage[], number>();
export function promptCacheKey(messages: ChatMessage[], model = voiceModel()): string {
  const n = Math.max(1, Math.min(32, Number.parseInt(process.env.LOCAL_VOICE_CACHE_SHARDS ?? '', 10) || 4));
  let shard = cacheShards.get(messages);
  if (shard === undefined) {
    shard = Math.floor(Math.random() * n);
    cacheShards.set(messages, shard);
  }
  return `voice-${model}-${shard % n}`;
}

/**
 * The request body, minus `stream`. Settings chosen 14 Dec 2026:
 *  - store=false: the provider keeps no copy of the conversation as a stored
 *    response (the Responses API's default is to store). The reasoning the next
 *    request needs comes back encrypted instead (`include`). This is not Zero
 *    Data Retention, which is an account agreement.
 *  - reasoning effort `low` (see voiceReasoningEffort), standard processing
 *    (`service_tier: "default"`).
 *  - no temperature: gpt-6.2-sol refuses it.
 *  - prompt caching is the model's default (implicit, 30 minutes, the only
 *    lifetime it accepts); the 12-hour and 24-hour options are not used.
 */
export function responsesRequest(messages: ChatMessage[], tools: OpenAiTool[], keyFrom: ChatMessage[] = messages): Record<string, unknown> {
  const model = voiceModel();
  const verbosity = process.env.LOCAL_VOICE_VERBOSITY?.trim();
  return {
    model,
    input: toResponsesInput(messages),
    tools: toResponsesTools(tools),
    tool_choice: 'auto',
    reasoning: { effort: voiceReasoningEffort() },
    service_tier: 'default',
    store: false,
    include: ['reasoning.encrypted_content'],
    max_output_tokens: voiceMaxOutputTokens(),
    prompt_cache_key: promptCacheKey(keyFrom, model),
    ...(verbosity ? { text: { verbosity } } : {}),
  };
}

/**
 * How long one model request may go without sending anything (no response, or no event for that long once it
 * streams) before the line cuts it. Before this, a stalled request left the caller in silence until the provider
 * gave up (audit of 14 Dec 2026). LOCAL_VOICE_LLM_STALL_MS, 3,000 to 60,000; 15,000 by default, far above the
 * slowest first words measured (about 2 seconds) and a tool-call round.
 */
export function llmStallMs(): number {
  const raw = Number(process.env.LOCAL_VOICE_LLM_STALL_MS?.trim());
  if (!Number.isFinite(raw) || raw <= 0) return 15_000;
  return Math.min(60_000, Math.max(3_000, Math.round(raw)));
}

/** The request's own signal: aborts with the turn's, or when nothing arrives for `ms` (re-armed by `touch`). */
type StallGuard = { signal: AbortSignal; touch: () => void; stalled: () => boolean; done: () => void };
function stallGuard(outer: AbortSignal, ms: number): StallGuard {
  const ctl = new AbortController();
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const onOuter = () => ctl.abort();
  if (outer.aborted) ctl.abort();
  else outer.addEventListener('abort', onOuter, { once: true });
  const touch = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      ctl.abort();
    }, ms);
  };
  touch();
  return {
    signal: ctl.signal,
    touch,
    stalled: () => stalled,
    done: () => {
      if (timer) clearTimeout(timer);
      outer.removeEventListener('abort', onOuter);
    },
  };
}

/**
 * One streamed Responses API turn, yielding the same events as the Chat
 * Completions path: words as they arrive (only `output_text` deltas: never
 * reasoning, never a refusal's text, never tool arguments), then the round's
 * tool calls once each is complete, carrying the reasoning that came before
 * them. Usage is read from the final event only, so it is counted once.
 */
async function* streamResponses(
  messages: ChatMessage[],
  tools: OpenAiTool[],
  guard: StallGuard,
  fetchImpl: typeof fetch,
  onUsage: OnUsage | undefined,
  onRefusal: () => void,
): AsyncGenerator<LlmEvent> {
  const signal = guard.signal;
  const { apiKey } = llmConfig();
  const model = voiceModel();
  const body = JSON.stringify({ ...responsesRequest(messages, tools), stream: true });
  const doFetch = () =>
    fetchImpl(responsesUrl(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body,
      signal,
    });
  let res = await withReconnect(doFetch, signal, model);
  // The same single fast retry as Chat Completions, before anything is heard and before any tool runs.
  if (!res.ok && !signal.aborted) {
    const status = res.status;
    const text = await res.text().catch(() => '');
    // Over the per-minute allowance: streamChat asks again, more than once.
    if (status === 429 && rateLimitWaitMs(text) !== null) throw new ProviderBusyError('rate_limit_exceeded', `Language model refused (HTTP 429) ${text.slice(0, 200)}`, text);
    if (TRANSIENT_LLM_STATUSES.has(status)) {
      // eslint-disable-next-line no-console
      console.warn(`voice_local_llm_retry status=${status} model=${model} reason=${text.replace(/\s+/g, ' ').slice(0, 120)}`);
      await waitAbortable(BUSY_RETRY_WAIT_MS, signal);
      if (!signal.aborted) res = await doFetch();
    } else {
      res = new Response(text, { status, statusText: res.statusText });
    }
  }
  guard.touch();
  if (!res.ok || !res.body) {
    throw new Error(`Language model refused (HTTP ${res.status}) ${(await res.text().catch(() => '')).slice(0, 200)}`);
  }

  const calls: ToolCall[] = [];
  const reasoning: unknown[] = [];
  const decoder = new TextDecoder();
  let buffered = '';
  const reader = (res.body as any).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    guard.touch();
    buffered += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, nl).trim();
      buffered = buffered.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      let ev: any;
      try {
        ev = JSON.parse(data);
      } catch {
        continue;
      }
      switch (ev?.type) {
        case 'response.output_text.delta':
          if (typeof ev.delta === 'string' && ev.delta) yield { type: 'text', delta: plainQuotes(ev.delta) };
          break;
        // A refusal: its text is never spoken (streamChat asks once more, then fails over).
        case 'response.refusal.delta':
        case 'response.refusal.done':
          onRefusal();
          break;
        case 'response.output_item.done': {
          const item = ev.item;
          if (item?.type === 'message' && Array.isArray(item.content) && item.content.some((c: any) => c?.type === 'refusal')) onRefusal();
          if (item?.type === 'function_call' && item.name) {
            calls.push({ id: item.call_id || `call_${calls.length}`, type: 'function', function: { name: item.name, arguments: item.arguments || '{}' } });
          } else if (item?.type === 'reasoning') {
            reasoning.push(item);
          }
          break;
        }
        case 'response.completed':
        case 'response.incomplete': {
          const u = readUsage(ev.response?.usage);
          if (u && onUsage) onUsage(u);
          break;
        }
        case 'response.failed':
        case 'error': {
          const u = readUsage(ev.response?.usage);
          if (u && onUsage) onUsage(u);
          const err = ev.response?.error ?? ev.error ?? ev;
          const code = String(err?.code ?? '');
          const message = `Language model failed: ${code} ${String(err?.message ?? '').slice(0, 200)}`.trim();
          if (PROVIDER_BUSY_CODES.has(code) || rateLimitWaitMs(message) !== null) throw new ProviderBusyError(code, message);
          throw new Error(message);
        }
        default:
          break;
      }
    }
  }
  if (calls.length) {
    if (reasoning.length) calls[0].reasoning = reasoning;
    yield { type: 'tool_calls', calls };
  }
}

/**
 * One model turn, on the Responses API or Chat Completions as the model needs. Three failures that used to leave the
 * caller in silence (audit of 14 Dec 2026) are handled here, each by asking once more while the caller has heard
 * nothing of this reply, then by an error (the call fails over, as on any model failure):
 * - a request that sends nothing for llmStallMs() (no response, or a stream that stops);
 * - a refusal with no words and no tool call (its text is never spoken);
 * - a reply OpenAI gives up on because it is busy or over its per-minute limit (24 Dec 2026).
 */
export async function* streamChat(
  messages: ChatMessage[],
  tools: OpenAiTool[],
  signal: AbortSignal,
  fetchImpl: typeof fetch = fetch,
  onUsage?: OnUsage,
): AsyncGenerator<LlmEvent> {
  const { apiKey } = llmConfig();
  if (!apiKey) throw new Error('No language model key is configured');
  const model = voiceModel();
  const ms = llmStallMs();
  const started = Date.now();
  let limitedTimes = 0;
  for (let attempt = 1; ; attempt++) {
    let yielded = false;
    let refused = false;
    const onRefusal = () => {
      refused = true;
    };
    const guard = stallGuard(signal, ms);
    try {
      const events = usesResponsesApi(model)
        ? streamResponses(messages, tools, guard, fetchImpl, onUsage, onRefusal)
        : streamChatCompletions(messages, tools, guard, fetchImpl, onUsage, onRefusal);
      for await (const ev of events) {
        yielded = true;
        yield ev;
      }
    } catch (err) {
      if (guard.stalled() && !signal.aborted) {
        if (!yielded && attempt === 1) {
          // eslint-disable-next-line no-console
          console.warn(`voice_local_llm_retry reason=stalled ms=${ms} model=${model}`);
          continue;
        }
        throw new Error(`Language model stalled: nothing for ${ms} ms`);
      }
      if (err instanceof ProviderBusyError && err.limitedMs !== null && !yielded && !signal.aborted) {
        // A little longer each time, so that calls turned away together do not all come back together.
        const pause = err.limitedMs + limitedTimes * BUSY_RETRY_WAIT_MS;
        if (++limitedTimes < LIMITED_TRIES && Date.now() - started + pause < LIMITED_MAX_MS) {
          // eslint-disable-next-line no-console
          console.warn(`voice_local_llm_busy_retry model=${model} code=${err.code} try=${limitedTimes} wait_ms=${pause}`);
          await waitAbortable(pause, signal);
          // Not one of the tries a stalled or refused reply has.
          attempt--;
          if (!signal.aborted) continue;
        }
      } else if (err instanceof ProviderBusyError && !yielded && attempt === 1 && !signal.aborted) {
        // eslint-disable-next-line no-console
        console.warn(`voice_local_llm_busy_retry model=${model} code=${err.code}`);
        await waitAbortable(BUSY_RETRY_WAIT_MS, signal);
        if (!signal.aborted) continue;
      }
      throw err;
    } finally {
      guard.done();
    }
    if (refused && !yielded && !signal.aborted) {
      if (attempt === 1) {
        // eslint-disable-next-line no-console
        console.warn(`voice_local_llm_retry reason=refusal model=${model}`);
        continue;
      }
      // "declined", not "refused": conversation-check reads "refused" as an HTTP refusal and re-sends the request.
      throw new Error('Language model declined to answer (a refusal, twice)');
    }
    return;
  }
}

async function* streamChatCompletions(
  messages: ChatMessage[],
  tools: OpenAiTool[],
  guard: StallGuard,
  fetchImpl: typeof fetch,
  onUsage: OnUsage | undefined,
  onRefusal: () => void,
): AsyncGenerator<LlmEvent> {
  const signal = guard.signal;
  const { apiKey } = llmConfig();
  const model = voiceModel();
  const isGemini = model.toLowerCase().startsWith('gemini-');
  const body = JSON.stringify({
    model,
    messages: isGemini ? prepareGeminiMessages(messages) : withoutEmptyReplies(messages),
    tools,
    tool_choice: 'auto',
    stream: true,
    temperature: 0.4,
    max_tokens: 1500,
    // The token counts arrive in a last chunk with no choices (OpenAI). Not sent to Gemini: its
    // endpoint's acceptance of it has not been checked against the real model (AGENTS.md).
    ...(isGemini ? { reasoning_effort: 'none' } : { stream_options: { include_usage: true } }),
  });
  const doFetch = () =>
    fetchImpl(chatCompletionsUrl(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body,
      signal,
    });
  let res = await withReconnect(doFetch, signal, model);
  // One fast retry before failing over to the backup line: on a transient
  // 5xx/503, and, for Gemini, on a 400 INVALID_ARGUMENT. On 29 Nov 2026 the
  // deploy's model check saw Gemini refuse a Pidgin call with "Request contains
  // an invalid argument" while the same request shape in Hausa was accepted a
  // moment later. Asking once more costs about a second; failing over costs
  // the caller the call. A refusal that repeats is still a refusal.
  if (!res.ok && !signal.aborted) {
    const status = res.status;
    const body = await res.text().catch(() => '');
    const retry = TRANSIENT_LLM_STATUSES.has(status) || (isGemini && status === 400 && /INVALID_ARGUMENT/.test(body));
    if (retry) {
      // eslint-disable-next-line no-console
      console.warn(`voice_local_llm_retry status=${status} model=${model} reason=${body.replace(/\s+/g, ' ').slice(0, 120)}`);
      await waitAbortable(300, signal);
      if (!signal.aborted) res = await doFetch();
    } else {
      res = new Response(body, { status, statusText: res.statusText });
    }
  }
  guard.touch();
  if (!res.ok || !res.body) {
    throw new Error(`Language model refused (HTTP ${res.status}) ${(await res.text().catch(() => '')).slice(0, 200)}`);
  }

  const calls: Array<{ id: string; name: string; args: string; extra_content?: Record<string, unknown> }> = [];
  const decoder = new TextDecoder();
  let buffered = '';
  const reader = (res.body as any).getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    guard.touch();
    buffered += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffered.indexOf('\n')) >= 0) {
      const line = buffered.slice(0, nl).trim();
      buffered = buffered.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let chunk: any;
      try {
        chunk = JSON.parse(data);
      } catch {
        continue;
      }
      if (chunk?.usage && onUsage) {
        const u = readUsage(chunk.usage);
        if (u) onUsage(u);
      }
      const delta = chunk?.choices?.[0]?.delta ?? {};
      if (typeof delta.refusal === 'string' && delta.refusal) onRefusal();
      if (typeof delta.content === 'string' && delta.content) yield { type: 'text', delta: delta.content };
      for (const tc of delta.tool_calls ?? []) {
        const i = tc.index ?? 0;
        calls[i] ??= { id: '', name: '', args: '' };
        if (tc.id) calls[i].id = tc.id;
        if (tc.function?.name) calls[i].name += tc.function.name;
        if (tc.function?.arguments) calls[i].args += tc.function.arguments;
        if (tc.extra_content) calls[i].extra_content = tc.extra_content;
        else if (i === 0 && delta.extra_content && !calls[i].extra_content) calls[i].extra_content = delta.extra_content;
      }
    }
  }
  const complete = calls.filter(Boolean).filter((c) => c.name);
  if (complete.length) {
    yield {
      type: 'tool_calls',
      calls: complete.map((c, i) => ({
        id: c.id || `call_${i}`,
        type: 'function',
        function: { name: c.name, arguments: c.args || '{}' },
        ...(c.extra_content ? { extra_content: c.extra_content } : {}),
      })),
    };
  }
}

/**
 * Ask for one token with the call's script and tools, while the opening is
 * still playing, so the provider caches the long shared beginning (~12,000
 * tokens) before the caller's first question. Best effort: a failure only
 * means the first reply reads the prompt uncached, as it did before.
 */
export async function warmPromptCache(messages: ChatMessage[], tools: OpenAiTool[], fetchImpl: typeof fetch = fetch, onUsage?: OnUsage): Promise<void> {
  const { apiKey } = llmConfig();
  if (!apiKey) return;
  const model = voiceModel();
  if (usesResponsesApi(model)) {
    await fetchImpl(responsesUrl(), {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      // 16 is the smallest max_output_tokens the Responses API accepts.
      body: JSON.stringify({
        // Keyed by the call's own history, so the warm-up and the call's requests share one cache key.
        ...responsesRequest([...messages, { role: 'user', content: '(The call has just connected.)' }], tools, messages),
        stream: false,
        max_output_tokens: 16,
      }),
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (r) => {
        const json: any = await r.json().catch(() => null);
        const u = readUsage(json?.usage);
        if (u && onUsage) onUsage(u);
      })
      .catch(() => undefined);
    return;
  }
  await fetchImpl(chatCompletionsUrl(), {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages: [...messages, { role: 'user', content: '(The call has just connected.)' }],
      tools,
      tool_choice: 'auto',
      max_tokens: 1,
      ...(model.toLowerCase().startsWith('gemini-') ? { reasoning_effort: 'none' } : {}),
    }),
    signal: AbortSignal.timeout(10_000),
  })
    .then(async (r) => {
      const json: any = await r.json().catch(() => null);
      const u = readUsage(json?.usage);
      if (u && onUsage) onUsage(u);
    })
    .catch(() => undefined);
}

/**
 * Titles and abbreviations written with a full stop that never end a sentence
 * here: "Dr. Nicholas Ba'amlong", "Rt. Hon. Joyce Ramnap". Cut after the full
 * stop, the voice paused between the title and the name.
 */
export const TITLE_ABBREVIATIONS = new Set([
  'dr', 'mr', 'mrs', 'ms', 'hon', 'rt', 'engr', 'arc', 'barr', 'prof', 'comr', 'pharm', 'bldr', 'brig', 'gen', 'col', 'capt',
  'lt', 'maj', 'sgt', 'rev', 'fr', 'pst', 'sen', 'gov', 'st', 'vs', 'esq', 'surv', 'amb', 'alh', 'hrh',
]);

/**
 * An initial in a titled name: "Honourable Peter I. Gwom", "Mr. J. B. Dakup". Cut there, the caller heard "is Honourable
 * Peter I." and never the surname (22 Dec 2026). Only after a title: "You are in Gyel B." (a ward) ends its sentence.
 */
const INITIAL_IN_NAME = new RegExp(
  `(?:^|\\s)(?:${[...TITLE_ABBREVIATIONS].join('|')}|honou?rable|doctor|engineer|mister|professor|barrister|comrade|architect|pharmacist|governor|chief|sir|lady)\\.?\\s` +
    `(?:\\p{L}[\\p{L}'’-]*\\.?\\s){0,3}\\p{L}$`,
  'iu',
);

/** Initials in a place's name: "from D. B. Zang Junction", "through F. S. Atahiru Drive". Not a spelled "dot N G." */
const INITIAL_IN_PLACE = /(?:\b(?:from|through|to|at|along|by|near|of|on|in|the|and|with)|(?:^|\s)\p{Lu}\.)\s\p{Lu}$/u;

/**
 * Where the first sentence in `buf` ends (the index just past its . ! or ?),
 * when whitespace follows it; -1 when none has ended yet. A full stop after a
 * title or an initial is not an end.
 */
export function sentenceEnd(buf: string): number {
  const re = /[.!?](?=\s)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(buf))) {
    if (buf[m.index] === '.') {
      const word = /([\p{L}]+)$/u.exec(buf.slice(0, m.index))?.[1]?.toLowerCase();
      if (word && TITLE_ABBREVIATIONS.has(word)) continue;
      if (/(?:^|\s)\p{Lu}$/u.test(buf.slice(0, m.index)) && (INITIAL_IN_NAME.test(buf.slice(0, m.index)) || INITIAL_IN_PLACE.test(buf.slice(0, m.index)))) continue;
    }
    return m.index + 1;
  }
  return -1;
}

/**
 * Cuts streamed text into sentences worth speaking on their own. Short
 * fragments wait for more, so "Yes." is not a separate synthesis call.
 */
export class SentenceSplitter {
  private buf = '';
  /**
   * With `firstAtComma`, the FIRST piece may end at a comma once it holds a
   * few words ("Yes, the Jos Carnival opens on…" → "Yes, the Jos Carnival
   * opens on the twentieth," then the rest). Speech synthesis takes longer
   * the longer the text, and the first piece is what the caller waits for.
   */
  constructor(private readonly opts: { firstAtComma?: boolean } = {}) {}
  private emitted = 0;
  push(delta: string): string[] {
    this.buf += delta;
    const out: string[] = [];
    if (this.opts.firstAtComma && this.emitted === 0) {
      // Only where a real clause follows the comma: at least three words
      // already received with no sentence end among them. "Thank you for
      // confirming that, Steven. Now…" must not become "…that" / "Steven." —
      // a pause before the caller's own name.
      const c = this.buf.match(/^([^.!?]{24,}?,)(\s+)([\s\S]*)$/);
      if (c && c[1].trim().split(/\s+/).length >= 4) {
        const after = c[3].split(/\s+/).filter(Boolean);
        const clause = after.length >= 3 && !after.slice(0, 3).some((w) => /[.!?]/.test(w));
        if (clause) {
          out.push(c[1].trim());
          this.buf = c[3];
          this.emitted++;
        }
      }
    }
    for (;;) {
      const end = sentenceEnd(this.buf);
      if (end < 0) break;
      const sentence = this.buf.slice(0, end).trim();
      if (sentence.length < 12 && this.buf.length <= 200) break;
      out.push(sentence);
      this.buf = this.buf.slice(end).replace(/^\s+/, '');
    }
    this.emitted += out.length;
    return out;
  }
  flush(): string | null {
    const rest = this.buf.trim();
    this.buf = '';
    return rest || null;
  }
}
