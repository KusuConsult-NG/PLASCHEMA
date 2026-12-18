# Voice model: GPT-6.2 Sol migration (14 Dec 2026)

**Status: the line runs gpt-6.2-sol** (`fly.api.toml`, owner decision, 14 Dec
2026), accepting the open failures below. gpt-6.2-sol passed fewer of the
conversation-check scenarios than gpt-4.1; watch card replacement (P6) and
phone enrolment (P9-full) on live calls. Rollback: `LOCAL_VOICE_LLM_MODEL = "gpt-4.1"`.

## What changed in the code

| File | Change |
|---|---|
| `apps/api/src/voice-local/llm.ts` | gpt-5 and later (and the o-series) are asked through the Responses API (`usesResponsesApi`). gpt-4.1 and Gemini keep the Chat Completions path, unchanged. Streams only `output_text` deltas to the voice; tool calls are yielded once, complete, with their call ids; reasoning items are kept encrypted (`store: false`, `include: ["reasoning.encrypted_content"]`) and sent back before the calls they led to. Curly quotes become plain ones (`plainQuotes`). Usage reads cache writes and reasoning tokens. |
| `apps/api/src/voice-local/llm-pricing.ts` | New. Price table and `llmCostUsd`: each input token priced once (cached, written or plain), reasoning not added to output twice. |
| `apps/api/src/voice-local/voice-session.ts` | The call's usage also sums cache writes and reasoning tokens. |
| `apps/api/src/voice-local/local-voice.service.ts` | `voice_local_call_ended` adds `llm_cache_write_tokens`, `llm_reasoning_tokens`, `llm_model`, `llm_cost_usd`. |
| `apps/api/src/voice-local/conversation-check.ts` | Prints a `COST_REPORT` line (tokens, cache hit rate, cost per call, first-word latency, characters sent to the voice); diagnoses refusals of Responses API requests. |
| `apps/api/src/diagnostics/provider-health.service.ts` | System Health checks a Responses API model on `/responses` (a Chat Completions check would have shown gpt-6.2-sol as dead). |
| Tests | `voice-local-responses.spec.ts` (new, 21 tests), `voice-local-usage.spec.ts`, `provider-health.spec.ts`. |

Unchanged: the call script and rules, the 15 tools and their schemas, knowledge
prefetch (900 ms) and the fast paths, `isCacheable()`, Spitch, Deepgram,
WhatsApp (`LLM_CHAT_MODEL`), embeddings, media understanding, infrastructure.

### Request settings for gpt-6.2-sol (checked against the real API)

`reasoning.effort: "low"` (the lowest accepted: `none` and `minimal` are refused),
`service_tier: "default"`, `store: false`, `max_output_tokens: 1000` (reasoning
counts against it), `tool_choice: "auto"`, tools with `strict: false`, no
`temperature` (refused). Chat Completions refuses this model's function tools
with reasoning (HTTP 400). Environment overrides: `LOCAL_VOICE_REASONING_EFFORT`,
`LOCAL_VOICE_MAX_OUTPUT_TOKENS`, `LOCAL_VOICE_VERBOSITY`, `LOCAL_VOICE_LLM_API`,
`LOCAL_VOICE_CACHE_SHARDS`, `LOCAL_VOICE_LLM_PRICES`.

### Prompt caching

- Sent as `instructions`, the script was **never cached** (0 of ~10,800 tokens,
  three requests). Sent as a developer message, it was (10,803 of 10,808).
- The script is split at `## This call` into two developer messages: the part
  every call shares first, the caller's details after it. Same text, same order.
- `prompt_cache_key` is `voice-<model>-<0..3>`, fixed per call, with no caller data.
- gpt-6.2-sol caches for 30 minutes (the only lifetime it accepts; the 12-hour
  and 24-hour options are not used). Writes cost 1.25 × input.

## Measured: 32 conversation-check scenarios, one run each

Real models, scripted callers (test data only), stand-in tools that write nothing.

| | gpt-4.1 (current) | gpt-6.2-sol, unoptimized | gpt-6.2-sol, optimized |
|---|---|---|---|
| Scenarios passed | 31/32 (1 not judged: stream cut by the network) | 24/32 | 24/32 (before the quote fix) |
| Model requests | 97 | 107 | 109 |
| Prompt tokens / from cache | 1,497,737 / 1,177,472 | 1,654,277 / 358,349 | 1,686,627 / 1,325,970 |
| Cache hit rate | 78.6% | 21.7% | 78.6% |
| Cache-write tokens | n/a | 12,800 | 360,330 |
| Output tokens (reasoning) | 4,853 | 4,050 (0) | 3,858 (18) |
| Cost, 32 calls | $1.27 | $2.67 | $1.07 |
| **Cost per call** | **$0.0396** | **$0.0836** | **$0.0335** |
| First words, median / 90th | 601 / 830 ms | 614 / 751 ms | 650 / 860 ms |
| Characters sent to the voice per call | 949 | 758 | 733 |

"Unoptimized" is gpt-6.2-sol through the Responses API with the script as
`instructions` and no cache key: a straight swap. The optimized request costs
60% less than that and 15% less than gpt-4.1. Its replies are 23% shorter
(fewer Spitch characters). Prices: gpt-6.2-sol $2.00 input, $0.10 cached,
$2.50 cache write (30 minutes), $10.00 output; gpt-4.1 $2.00, $0.50, $8.00, per
million tokens. They come from OpenAI's pricing and caching pages as quoted by
search: the pages could not be opened from the session that measured. Check them
before relying on the figures.

Earlier gpt-4.1 run, same day, older build (no latency figure): 32/32 passed,
1,511,713 prompt tokens (1,069,824 cached), 4,921 output.

### After the quote fix: the 8 failing scenarios, twice each (low effort)

gpt-6.2-sol writes "don’t" with a curly apostrophe; the line's guards and checks
match "don't". `plainQuotes` fixes that. Then:

| Scenario | Low effort | Medium effort |
|---|---|---|
| D5, D5b, D7 | 2/2, 2/2, 2/2 | not run |
| D5c | 1/2 | 2/2 |
| returning caller, complete profile | 1/2 | 0/2 |
| P5 enrolment status | 1/2 | 0/2 (see note) |
| **P6 lost card replaced** | **1/2** | **0/2** |
| **P9-full phone enrolment** | **0/2** | **0/2** |
| First words, median | 665 ms | 1,346 ms |

Medium effort did not help and doubled the wait, so effort stays `low`.

**Open failures (why it is not switched on):**
- **P6:** asks a caller whose name is on file to give or confirm it again,
  turn after turn, and does not call `request-card-replacement`.
- **P9-full:** re-confirms the name repeatedly; rewrote a facility search with
  `OR` and quotes, found nothing for General Hospital Bukuru, and never called
  `register-enrollee`.
- **P5:** the check flags "a callback ... to check whether your enrolment is
  still active" as telling the caller their status. That reads as a false
  positive of the check, but it was not changed here.
- Returning caller: sometimes asks again for a location already on file, or
  asks the caller to repeat.

A test with the script sent with the `system` role was cut short: the OpenAI
account ran out of credit mid-run (`credit_balance_exhausted`), so it has no result.

## Not verified here

- **Call replay** (`replay.js`): needs the production recordings, which are on the server only.
- **Live calls and 20 concurrent calls:** no SIP trunk yet.
- **Enrolment API, payments, WhatsApp line:** test adapters only (out of scope).
- **Hausa and Pidgin on gpt-6.2-sol:** passed L-ha, L-pcm and B5 in the 32-scenario runs, scripted only.

## To switch, once the failures pass

1. Run `node apps/api/dist/voice-local/conversation-check.js plaschema 2` with
   `LOCAL_VOICE_LLM_MODEL=gpt-6.2-sol`, and read every failure.
2. Set `LOCAL_VOICE_LLM_MODEL = "gpt-6.2-sol"` in `fly.api.toml`, through a
   pull request, and deploy with the `deploy-fly` workflow (target `api`).
   A Fly secret of the same name overrides `fly.api.toml`: check `flyctl secrets list --app plaschema-api`.
3. Watch `voice_local_call_ended` (`llm_cost_usd`, `llm_cached_tokens`) and `voice_local_turn` (`model_ms`).

## Rollback

`LOCAL_VOICE_LLM_MODEL = "gpt-4.1"` (or unset: gpt-4.1 is the code default),
then deploy `api`. gpt-4.1 uses the unchanged Chat Completions path and was
available on the account on 14 Dec 2026. No data migration is involved.
