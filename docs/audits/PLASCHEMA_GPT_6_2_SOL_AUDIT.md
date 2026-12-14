# Audit: GPT-6.2 Sol migration of the PLASCHEMA voice line

Date: 14 Dec 2026. Branch `kusu/optimistic-franklin-elz9e5` at `b3b61b1`; `main` at `fe846fb`.

**Independence:** this audit was run by the same AI agent session that wrote the
migration. It re-ran the tests and the real model rather than relying on earlier
reports, and every figure below comes from a saved run log or a request captured
during this audit. A reviewer outside this session should still check it.

## 1. Executive summary

**Verdict: FAIL.**

The code works. gpt-6.2-sol answers through the Responses API, with all 15 tools,
low reasoning effort, `store: false` and the default service tier. The full test
suite passes. But the migration does not meet its own requirements:

1. **Production is not on gpt-6.2-sol.** `main` still sets `LOCAL_VOICE_LLM_MODEL = "gpt-4.1"`.
   The switch is in PR 42, which is not merged.
2. **Quality got worse.** gpt-6.2-sol passed 24 of 32 scripted calls; gpt-4.1
   passed 32 and 31 in two runs. Card replacement (P6) and phone enrolment
   (P9-full) still fail. P6 failed again in this audit.
3. **No real saving.** Per *successfully completed* call, optimized gpt-6.2-sol
   costs $0.0447 against $0.0456 for the original gpt-4.1 build: 2%, which is
   less than the 15% difference between two gpt-4.1 runs. Against the second
   gpt-4.1 run it is 9% **more** expensive.
4. **Sample too small.** The benchmark used 32 scenarios, one run each, not the
   100+ required. Appointments and payment details are not covered by any
   real-model scenario.

## 2. Actual model verification

Requests captured during this audit (wrapper `capture.js`, model names and token counts only, no prompt text):

| What was checked | Result | Evidence |
|---|---|---|
| Model configured in production (`main`) | **gpt-4.1** | `git show origin/main:fly.api.toml` → `LOCAL_VOICE_LLM_MODEL = "gpt-4.1"` |
| Model configured on the branch (PR 42) | gpt-6.2-sol | `fly.api.toml:23` |
| Fly secret that could override it | **BLOCKED** | flyctl is not available in this session; run `flyctl secrets list --app plaschema-api` |
| Model sent to OpenAI | gpt-6.2-sol, all 22 requests | `capture-sol.jsonl` (5 scenarios) |
| Model reported by OpenAI | gpt-6.2-sol, all 22 responses | same, `reported` field |
| Model during tool rounds | gpt-6.2-sol (one `voiceModel()` read for every request) | `llm.ts:74-76`, `:464` |
| Model during retries | the same request body is re-sent | `llm.ts` `streamResponses`, `doFetch` |
| Model after a switch to Hausa | gpt-6.2-sol (L-ha) | capture |
| Unexpected fallback model | none in the code. A failed request ends the session as `fallback` (the inherited backup line) and does not call another model | `local-voice.service.ts:509-510` |
| gpt-4.1 used by mistake | no. gpt-4.1 is the code default when the setting is unset (`llm.ts:75`), which is the intended rollback | — |
| Official documentation | **BLOCKED.** developers.openai.com could not be reached (DNS). Parameters were checked directly against the live API instead (see §5) | — |

Long conversations (20–30 turns) were **not** tested on the real model.

## 3. Implementation completeness matrix

| Requirement | Status | Evidence |
|---|---|---|
| gpt-6.2-sol as the primary voice model | **NOT IMPLEMENTED in production** (PR 42 open) | §2 |
| Responses API for tool calling | VERIFIED | `llm.ts:85-90`, `streamResponses`; 22 live requests returned 200 |
| Reasoning effort low (none/minimal are refused by the API) | VERIFIED | capture: `effort=low` |
| `service_tier: default`, no premium tier | VERIFIED | capture: `tier=default` |
| Streaming | VERIFIED | capture: `stream=true`; first words 679–1033 ms |
| `store:false` with encrypted reasoning carried between turns | VERIFIED (unit test, plus live tool rounds returning 200) | `voice-local-responses.spec.ts` |
| All 15 tools kept, same order | VERIFIED | capture lists all 15 plus `end_call`, unchanged order |
| All 15 tools *work* on gpt-6.2-sol | **PARTIALLY.** See §5 | — |
| No duplicate transactions | IMPLEMENTED BUT UNVERIFIED on the real model (each call yielded once in a unit test) | `voice-local-responses.spec.ts` "runs a tool once" |
| Prompt caching: stable part first, no caller data in the key | VERIFIED | §8 |
| Prompt caching saves money | **PARTIALLY.** Works within a call, unreliable between calls | §8 |
| Cost logging per call | IMPLEMENTED BUT UNVERIFIED in production (not deployed with gpt-6.2-sol; the log fields are tested) | `local-voice.service.ts` `llm_cost_usd` |
| 3-way cost benchmark | **PARTIALLY.** 32 scenarios, not 100+; no appointment or payment scenarios | §12 |
| Quality preserved | **FAILED** | §14 |
| WhatsApp model unchanged | VERIFIED | §4 |
| No new providers, models or infrastructure | VERIFIED | §4 |
| Replay of recorded calls | BLOCKED: the recordings are only on the server | — |
| Live calls, 20 concurrent calls | BLOCKED: no SIP trunk | — |

Checked for hidden problems:
- **Settings with no effect:** none. Each new setting is read where it is used: `LOCAL_VOICE_LLM_API`, `_REASONING_EFFORT`, `_MAX_OUTPUT_TOKENS`, `_VERBOSITY`, `_CACHE_SHARDS`, `_LLM_PRICES`.
- **Placeholders or hardcoded test answers:** none.
- **Disabled tests:** none. No `.skip` or `.only` was added. One test line was changed, and its expected value was extended with `cacheWrite: 0, reasoning: 0`; nothing was loosened.
- **Unsupported parameters:** none. `temperature` is left out because the model refuses it.
- **Gap:** the Responses API's `refusal` content is not handled. A refusal would leave the turn silent rather than be spoken. This is not tested.

## 4. Git changes reviewed

- Last gpt-4.1 implementation before the migration: `df92490` (PR 39 merge).
- Migration commits: `f47d3bf` (Responses API) and `a0896dd` (curly quotes, docs), merged as `fe846fb` (PR 41). `b3b61b1` switches the model (PR 42, unmerged).
- 13 files changed, +1021 / −20 (`git diff --stat df92490 b3b61b1`).
- Dependencies: **none** added, removed or updated (no `package.json` or lock file in the diff).
- Not touched: `packages/orchestrator` (WhatsApp), `LLM_CHAT_MODEL` (default `gpt-4o-mini`, `orchestrator/src/llm.ts:47`), `EMBEDDING_MODEL`, the media models, `tts.ts`, `tts-cache.ts`, Spitch, Deepgram, Prisma.
- Removed source lines: only the old Chat-only health probe, now branched by API, and type and usage fields that were extended. No behaviour was removed for gpt-4.1.

## 5. The 15 tools

Real-model evidence comes from conversation-check scenarios (32-scenario runs plus 5 scenarios in this audit). Backend behaviour comes from the existing Jest suites listed. All scenario tools are stand-ins that write nothing.

| Tool | gpt-6.2-sol, real model | Backend tests |
|---|---|---|
| search-knowledge | used (P1, P4, L-ha/en/pcm); passed | `plaschema-fast-path`, `knowledge-*` |
| lookup-customer | used (returning-caller scenarios) | `agent-tools.spec` |
| set-call-language | used (L-ha, B5); passed | `voice-local-*` |
| update-caller-profile | used ("corrects their location"); passed in the audit | `agent-tools.spec` |
| check-enrolment-status | P5: inconsistent (1/2 low, 0/2 medium) | `plaschema-enrolment-adapter.spec` |
| register-enrollee | **P9-full failed 0/5 runs: never called** | same |
| request-card-replacement | **P6 failed in 5 of 6 runs, including the audit** | same |
| payment-details | **not covered by any scenario** | `paystack-payments.spec` |
| create-ticket | P2 passed in the audit; D7 now passes | `agent-tools.spec` |
| request-callback | G1, D5b passed | `callbacks*.spec` |
| check-availability | **not covered** | `booking-deadlock`, `appointment-reminders` |
| book-appointment | **not covered** | same |
| check-booking | **not covered** | same |
| reschedule-booking | **not covered** | same |
| cancel-booking | **not covered** | same |

Duplicate transactions were not seen in any run, but the scenarios do not test duplicates under retry. The retry happens only on 5xx, before any tool runs (`llm.ts` `streamResponses`).

## 6. Functional regression results

| Command | Exit | Result |
|---|---|---|
| `cd apps/api && npx jest --silent` | 0 | 145 suites passed, 4 skipped; 2065 tests passed, 20 skipped |
| `npm test --workspaces --if-present` | 0 | the same API suites, plus package tests |
| `npm run typecheck` (API and web) | 0 | no errors |
| `npm --workspace=@ace/api run build` | 0 | built |
| conversation-check, gpt-6.2-sol, 5 scenarios (audit) | 1 (P6), 0 for the other four | 4 of 5 passed |

The automated suites cover the AudioSocket handling, Deepgram and Spitch adapters, the speech cache, caller lookup, the knowledge guards, callbacks, booking, enrolment adapters, Paystack, WhatsApp, privacy and the dashboards. **Not verified live:** Asterisk, real Deepgram and Spitch audio, the portals in a browser, 20 concurrent calls, and replay.

## 7. Knowledge fast path

Unchanged by the migration (no diff in these files):
- 900 ms prefetch: `voice-session.ts:2736`.
- Facility search and its guard: `NON_FACILITY_RE` at `plaschema-facility-search.ts:47`.
- Information guard: `NON_INFO_RE` at `plaschema-info-search.ts:22`.

The suites `plaschema-fast-path` and `voice-local-prefetch` pass.

**Finding:** gpt-6.2-sol made more model requests per call than gpt-4.1: 107–109 against 97–98 for the same 32 scenarios, about 11% more. In P9-full it rewrote a facility search with `OR` and quotes and missed General Hospital Bukuru. No invented facility or premium was seen; D5 and D5b, which check for invented figures, pass after the quote fix.

## 8. Prompt caching

Checked in the requests:
- The tools and their order are the same on every request.
- The stable script comes first, as a developer message; the caller's details follow in a second one.
- The key is `voice-gpt-6.2-sol-<0..3>` and holds no caller data.
- No timestamps or session ids are in the shared part. Its text was identical across the P2, P6, P4 and location-correction scenarios when hashed and compared.
- **Finding:** the shared part differs between new and returning callers from character 32,174 (a caller-type rule). Only the first ~10,000 tokens are common to both.

Cache tests on the real model:
- **Within a call (VERIFIED):** each request after the first read 99–100% of the previous prompt from cache. For example, 15,215 of 15,559 tokens.
- **Between calls (unreliable):**
  - Two consecutive calls on the same key: the second read 15,211 of 15,596 tokens.
  - But in the audit's five scenarios, every call's first request read 0. P2 then the location scenario, on the same key a few minutes apart, still read 0.
  - In the 32-call run, cache writes came to 360,330 tokens, about 11,300 per call. So most calls paid to write the prefix again.
- **Cost effect:** a cache write costs 1.25× normal input. Each call's first request costs about $0.039, against $0.031 with no caching at all. The saving comes only from the later requests in the call.
- **Net effect (measured):** optimized C cost $1.07 against $2.67 for B, which used no developer split and no key. Net caching saving: 60%.
- **Retention:** the 30-minute cache only. The 12-hour and 24-hour options are not used. `store: false`. Zero Data Retention is **not** implied by `store: false`; check it with OpenAI against the NDPA requirements.

## 9. Conversation context

The whole call history is sent each turn, as before; there is no summarising and no extra summary requests. Reasoning items are passed back before the function calls they belong to, and orphaned calls or outputs are dropped (unit tests).

**Not done:** 5, 10, 20 and 30-turn conversation tests. The scripted calls are 1–7 requests long. **Finding:** gpt-6.2-sol forgets what is on file. It asks callers to confirm a name the lookup already returned (P6, P9-full, the returning caller), which is the requirement this item tests.

## 10. Reasoning and output tokens (32-scenario runs)

| | A gpt-4.1 | B Sol unoptimized | C Sol optimized | C, medium effort (5 scenarios ×2) |
|---|---|---|---|---|
| Output tokens | 4,921 | 4,050 | 3,858 | 3,369 |
| Reasoning tokens | — | 0 | 18 | 1,470 |
| Requests per call | 3.06 | 3.34 | 3.41 | 5.4 |
| Characters spoken per call | (old build: not measured) / 949 | 758 | 733 | 820 |

Low effort produces almost no reasoning, so the output cost is small. Replies are about 23% shorter than gpt-4.1's. The quality failures are about forgotten facts, not missing information in short answers.

## 11. Spitch

No speech code changed (`tts.ts`, `tts-cache.ts` and the Spitch adapter are not in the diff). Their suites pass (`voice-local-tts.spec`, `tts-models.spec`). `isCacheable()` is unchanged (`tts.ts:641`). Synthesis volume was **not measured** (no live calls). Shorter replies should mean about 23% fewer characters sent to Spitch per call. That is an inference from the scripted runs, not a billed figure.

## 12. Comparative cost benchmark (voice model only)

Same 32 scenarios, knowledge data and stand-in tools; 1 run each; prices per million tokens:

| Model | Input | Cached input | 30-minute cache write | Output |
|---|---|---|---|---|
| gpt-6.2-sol | $2.00 | $0.10 | $2.50 | $10.00 |
| gpt-4.1 | $2.00 | $0.50 | — | $8.00 |

These prices come from search snippets; the official page was unreachable, so they are **unverified**.

| | A gpt-4.1, pre-migration build | A′ gpt-4.1, migrated build | B Sol, compatibility only | C Sol, optimized |
|---|---|---|---|---|
| Conversations | 32 | 32 | 32 | 32 |
| Completed (passed) | 32 | 31 | 24 | 24 |
| Requests (per conversation) | 98 (3.06) | 97 (3.03) | 107 (3.34) | 109 (3.41) |
| Input tokens | 1,511,713 | 1,497,737 | 1,654,277 | 1,686,627 |
| Cached input | 1,069,824 | 1,177,472 | 358,349 | 1,325,970 |
| Cache-write tokens | — | — | 12,800 | 360,330 |
| Output (reasoning) | 4,921 (—) | 4,853 (—) | 4,050 (0) | 3,858 (18) |
| Input / output per conversation | 47,241 / 154 | 46,804 / 152 | 51,696 / 127 | 52,707 / 121 |
| Cost (calculated from reported tokens) | $1.458 | $1.268 | $2.675 | $1.073 |
| **Cost per conversation** | $0.0456 | $0.0396 | $0.0836 | $0.0335 |
| **Cost per completed conversation** | **$0.0456** | **$0.0409** | **$0.1114** | **$0.0447** |

Token counts are as OpenAI reported them; costs are calculated from those counts. Retries and warm-ups are included in the counts.

- **Optimization saving** (per completed conversation): (B − C) ÷ B = (0.1114 − 0.0447) ÷ 0.1114 = **59.9%**.
- **Migration saving** (per completed conversation): (A − C) ÷ A = (0.0456 − 0.0447) ÷ 0.0456 = **2.0%**. Against A′ it is **−9.3%**, meaning C costs more. Both are within the 15% difference between the two gpt-4.1 runs, so **no saving is shown**.

The audit's own 5 gpt-6.2-sol scenarios cost $0.234, or $0.047 per call.

Shortfall against the brief:
- 32 scenarios rather than 100+, with no repeats except the 8 failing scenarios.
- No appointment, payment-details or long-conversation scenarios.
- Configuration B was a scratch build that has since been deleted.

## 13. Monthly projections (voice model only, cost per scripted conversation)

| Calls per month | A $0.0456 | B $0.0836 | C $0.0335 |
|---|---|---|---|
| 10,000 | $456 | $836 | $335 |
| 50,000 | $2,280 | $4,180 | $1,675 |
| 100,000 | $4,560 | $8,360 | $3,350 |
| 200,000 | $9,120 | $16,720 | $6,700 |

Multiply by 12 for a year. Real calls are longer than the scripted ones, so expect higher figures. Deepgram, Spitch, telephony, WhatsApp and hosting were **not measured**; no total operating saving is claimed.

## 14. Accuracy and latency

| | A | A′ | B | C | C after the quote fix, 8 failing scenarios ×2 |
|---|---|---|---|---|---|
| Scenarios passed | 32/32 | 31/32 (1 network cut-off) | 24/32 | 24/32 | 10 of 16 runs |
| First words, median / 90th percentile | not measured | 601 / 830 ms | 614 / 751 ms | 650 / 860 ms | 665 / 979 ms |

- **Accuracy:** no invented figures were seen in any configuration. The failures are tasks left undone and repeated questions.
- **Latency:** first model text is the same within about 50 ms.
- **Not measured:**
  - first sentence, first audio and 95th-percentile latency, since there were no live calls;
  - separate quality ratings for Hausa and Pidgin (L-ha, L-pcm and B5 pass);
  - grading by a human: the pass marks are rules written in the checker, and one P5 failure looks like a false positive of the checker.

## 15. Privacy

- **Not weakened.** `isCacheable()` and the speech cache are unchanged.
- **New log fields** carry token counts, the model name and cost only. No new logging of prompts or replies.
- **The cache key** holds no caller data; a unit test checks it.
- **Storage:** `store: false`; only the 30-minute prompt cache, no extended retention.
- **Data sent to OpenAI:** caller details still go in the per-call part of each request, as before the migration.
- **Not checked:** Zero Data Retention or the NDPA position of OpenAI's prompt cache. That needs OpenAI's terms.
- **This audit's records:** the request capture stored hashes and lengths only. Scenario data is synthetic.

## 16. Test commands and exit codes

The commands and exit codes are listed in §6. The run logs are in the session scratchpad: `audit/jest-api.txt`, `audit/exits.txt`, `audit/cc-smoke-sol.txt`, `audit/capture-sol.jsonl`, `cc-*.txt`.

## 17. Failures and missing functionality

1. P6: the card replacement is not completed.
2. P9-full: the enrollee is never registered.
3. The model re-asks for facts already on file.
4. P5 is inconsistent.
5. The cache write repeats on almost every call.
6. The shared prompt part is split by caller type.
7. Refusals are not handled.
8. No appointment or payment scenarios exist.
9. The 100-scenario benchmark is not done.
10. Long conversations are not tested.
11. Production is still on gpt-4.1.

## 18. External integrations

None of the following could be checked from this session (no Fly access, and the API host is blocked):
- SIP trunk;
- routing of 0700-700-1111;
- production WhatsApp number;
- enrolment API credentials;
- payment provider.

`fly.api.toml` names none of them; they would be Fly secrets. All are **BLOCKED** for live checks. Their code was tested through test adapters only.

ElevenLabs was removed from PLASCHEMA on 3 Dec 2026 (`AGENTS.md`) and is not required.

## 19. Corrective actions

1. **Do not merge PR 42** until P6 and P9-full pass in at least 2 of 2 runs, and repeated name confirmation is fixed.
   - Fix it in the prompt: tell the model to use the lookup result as confirmed.
   - Retest only those scenarios, for about $0.50.
2. **Put the caller-type rule in the per-call part of the prompt,** so the whole script is shared by new and returning callers.
3. **Handle `response.refusal.delta`** by speaking a fixed reply, and add a test.
4. **Add scenarios for the 5 appointment tools, `payment-details` and a 20-turn call.**
5. **Run the full benchmark once approved:** 3 runs of each configuration, about 100 calls each, rebuilding B from `f47d3bf`.
   - Estimated cost: A about $4.40, B about $8.00, C about $3.50–4.80. **Total about $16–17.** Not run without approval.
6. **Check the prices on OpenAI's pricing page,** and ask OpenAI about prompt-cache retention under the NDPA.
7. **Check for a Fly secret named `LOCAL_VOICE_LLM_MODEL`** with `flyctl secrets list --app plaschema-api`.

## Direct answers

| Question | Answer |
|---|---|
| Is gpt-6.2-sol processing voice conversations? | In tests, yes: every captured request was answered by gpt-6.2-sol. In production, no: `main` is on gpt-4.1. |
| Are all 15 tools working? | No. 7 work on the real model (check-enrolment-status inconsistently); register-enrollee and request-card-replacement fail; payment-details and the 5 appointment tools were not tested on the real model. |
| Is the knowledge fast path preserved? | Yes. The code is unchanged and its tests pass. The model makes about 11% more requests. |
| Is WhatsApp unchanged? | Yes: no changes to `packages/orchestrator` or `LLM_CHAT_MODEL`. |
| Are all cost optimizations active? | In the code, yes. In production, no. Caching between calls is unreliable. |
| How much did optimization cut gpt-6.2-sol's cost? | 59.9% per completed call (60% per call). |
| Is it cheaper than gpt-4.1? | Not shown: 2% cheaper or 9% dearer per completed call, depending on the gpt-4.1 run, which is within run-to-run variation. |
| Quality? | Worse: 24/32 against 31–32/32. |
| Latency? | About the same for first text (+50 ms median). Audio latency was not measured. |
| Privacy controls preserved? | Yes. Zero Data Retention under the NDPA is unconfirmed. |
| Safe for production? | No, not as gpt-6.2-sol. The code is safe to keep on gpt-4.1. |
| Unverified integrations? | SIP trunk, number routing, WhatsApp number, enrolment API, payments, Fly secrets, call replay, 20 concurrent calls. |
