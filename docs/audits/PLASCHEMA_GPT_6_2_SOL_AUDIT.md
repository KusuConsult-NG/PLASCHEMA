# Audit: GPT-6.2 Sol migration of the PLASCHEMA voice line

Date: 14 Dec 2026 (second pass). Branch `kusu/optimistic-franklin-elz9e5`; `main` at `fe846fb`.

**Independence:** this audit was run by the same AI agent session that wrote the
migration. It re-ran the tests and the real model instead of relying on earlier
reports. Every figure comes from a saved run log or from requests captured
during the audit. A reviewer outside this session should still check it.

## Verdict: FAIL

- **The integration code works.** gpt-6.2-sol answered all 39 requests captured
  in this audit, with HTTP 200, reasoning effort `low`, service tier `default`
  and `store: false`. The full test suite passes.
- **Production is not on gpt-6.2-sol.** PR 42 is not merged; `main` sets gpt-4.1.
- **Quality is lower than gpt-4.1's.**
  - 24 of 32 scenarios passed, against 31–32 for gpt-4.1.
  - In this audit, 8 of 10 passed: card replacement (P6) failed again, and a
    switch to Hausa (B5) failed because the wrong tool was chosen.
  - Phone enrolment (P9-full) has never passed (0 of 5 runs).
- **No reduction in spending is shown.** Per *completed* conversation,
  optimized gpt-6.2-sol costs $0.0447, against $0.0456 and $0.0409 for the two
  gpt-4.1 runs: 2% cheaper than one, 9% dearer than the other. Both differences
  are smaller than the 15% gap between the two gpt-4.1 runs themselves.
- **The optimizations do pay off against an unoptimized gpt-6.2-sol:** 59.9% less per completed conversation.

## 1. Engineering rules and hosting

- **`AGENTS.md` §1 rewritten (this branch).**
  - gpt-6.2-sol is the primary voice model; gpt-4.1 is the rollback only.
  - Fly.io is the active PLASCHEMA infrastructure: `plaschema-api`, `plaschema-web`, `plaschema-bridge` and `plaschema-db`, in `lhr`. Evidence: `fly.*.toml`, `.github/workflows/deploy-fly.yml:54,83,112`.
  - The MTN Cloud server, Docker Compose, Galaxy Backbone, WireGuard and `deploy/single-server/` are marked as the inherited State contact centre's.
- **`AGENTS.md` §3 rewritten.** It used to say "follow `deploy/single-server/README.md`" and named `ace-*` containers, which belong to the inherited server.
- **Finding:** `AGENTS.md` calls the call replay and the post-deploy test call release gates. They exist only in the inherited `deploy.sh`. The Fly deploy runs only `curl /api/health` (`deploy-fly.yml:56-66`), so **no PLASCHEMA deploy runs a replay or a test call.** The rules now say so.
- **Not changed:** any infrastructure.
- **BLOCKED:**
  - The live Fly settings and secrets: no Fly access from this session.
  - Whether Redis or Qdrant run for PLASCHEMA. Neither is in `fly.*.toml`. They would be secrets, and the code falls back to PostgreSQL search when Qdrant is unavailable.

## 2. Implementation evidence

Requests were captured with a fetch wrapper. It recorded the model sent and reported, the settings, token counts and hashes, never prompt text. Logs: `scratchpad/audit/capture-sol*.jsonl`.

| Claim | Status | Evidence |
|---|---|---|
| gpt-6.2-sol processes voice conversations (tests) | **VERIFIED** | 39 captured requests over 10 scenarios: sent `gpt-6.2-sol`, reported `gpt-6.2-sol`, all HTTP 200 |
| gpt-6.2-sol processes production calls | **NOT IMPLEMENTED** | `git show origin/main:fly.api.toml` → `gpt-4.1`; PR 42 open |
| Model selection | VERIFIED | `apps/api/src/voice-local/llm.ts:74-90` (`voiceModel`, `usesResponsesApi`); code default when unset is `gpt-4.1` (`:75`) |
| Responses API integration | VERIFIED | `llm.ts` `responsesRequest`, `streamResponses`; branch at `:464`; 39 live 200s |
| Reasoning effort `low` | VERIFIED | capture: `effort=low` on every request. `none` and `minimal` are refused by the API |
| Service tier | VERIFIED | `default`, no premium tier |
| Streaming | VERIFIED | `stream=true`; first text 608–1,267 ms in this audit |
| Function calling and tool results | VERIFIED | tool rounds in P2, P6, G1, D5b, the location scenario and B5 returned 200, and the next request read the result |
| Reasoning items carried with tool calls | VERIFIED in unit tests; live tool rounds accepted | `voice-local-responses.spec.ts` (21 tests) |
| English | VERIFIED | L-en, P1, P2, G1, D5b pass |
| Pidgin | VERIFIED (1 scenario) | L-pcm passes |
| Hausa chosen at the start | VERIFIED (1 scenario) | L-ha passes |
| Hausa asked for mid-call | **FAILED** | B5: replied in Hausa but called `update-caller-profile`, not `set-call-language`, so voice and recognition would not switch |
| Knowledge prefetch and facility search | VERIFIED (code unchanged and tests pass); live P4 passes | `voice-session.ts:2736` (`PREFETCH_MAX_MS = 900`); `plaschema-facility-search.ts:47` (`NON_FACILITY_RE`); `plaschema-info-search.ts:22` (`NON_INFO_RE`) |
| Spitch and Deepgram | IMPLEMENTED BUT UNVERIFIED live: code unchanged (no diff), suites pass, no live audio | `git diff df92490 -- apps/api/src/voice-local/tts.ts tts-cache.ts` is empty |
| WhatsApp model and code unchanged | VERIFIED | no diff in `packages/orchestrator`; `LLM_CHAT_MODEL` default `gpt-4o-mini` (`packages/orchestrator/src/llm.ts:47`) |
| Call summaries | VERIFIED unchanged | they use `LLM_CHAT_MODEL` (`local-voice.service.ts:614`, `telephony/voice-ai.service.ts:448`) |
| Privacy safeguards | VERIFIED unchanged | `isCacheable()` `tts.ts:641` (no diff); the cache key holds no caller data (unit test); new log fields are token counts, model and cost only |
| Transaction safeguards | IMPLEMENTED BUT UNVERIFIED for duplicates under retry | a retry happens only on 500/502/503/504 before anything is streamed (`llm.ts` `streamResponses`); each tool runs once in the session unit test |

### The 15 tools

Real-model evidence comes from conversation-check (the 32-scenario run plus this audit). The stand-in tools write nothing; backend suites are named.

| Tool | Real model (gpt-6.2-sol) | Status |
|---|---|---|
| search-knowledge | P1, P4, L-en, L-pcm, L-ha pass | VERIFIED |
| lookup-customer | returning-caller scenarios | VERIFIED |
| update-caller-profile | location scenario passes; **also chosen wrongly in B5** | PARTIALLY |
| set-call-language | L-ha passes; **not called in B5** | PARTIALLY |
| create-ticket | P2 passes | VERIFIED |
| request-callback | G1, D5b pass | VERIFIED |
| check-enrolment-status | P5: 1 of 5 runs | FAILED (inconsistent) |
| request-card-replacement | P6: failed in 5 of 6 runs | FAILED |
| register-enrollee | P9-full: never called in 5 runs | FAILED |
| payment-details | no real-model scenario; `paystack-payments.spec` passes | IMPLEMENTED BUT UNVERIFIED |
| check-availability, book-appointment, check-booking, reschedule-booking, cancel-booking | no real-model scenario; `booking-deadlock`, `appointment-reminders`, `agent-tools` specs pass | IMPLEMENTED BUT UNVERIFIED |

All 15 are sent on every request, in the same order (capture).

## 3. Cost optimizations

| Optimization | Status | Where | Runtime evidence | Measured benefit | Trade-off |
|---|---|---|---|---|---|
| Prompt caching within a call | **VERIFIED** | `llm.ts` `toResponsesInput` (developer messages), `promptCacheKey` | each later request read ≥98% from cache, e.g. 15,709 of 15,964 | B → C: 59.9% lower cost per completed call | a cache write costs 1.25× input |
| Prompt caching between calls | **PARTIALLY** | same key `voice-gpt-6.2-sol-<0..3>` | 9 of 10 audit calls read 0 on their first request and rewrote ~15,600 tokens. P1 hit, costing **$0.0045** for the call against ~$0.04 on a miss | unreliable; depends on OpenAI routing | each miss costs ~$0.039 |
| Stable prompt prefix | **PARTIALLY** | script split at `## This call` | the shared part hashed identical across 6 scenarios, but differs between new and returning callers from character 32,174 (a caller-type rule) | not measured separately | only ~10k tokens shared across caller types |
| Context optimization | **NOT IMPLEMENTED** | the whole history is sent every turn, as before | input grows ~60–250 tokens per request | none | none |
| Reasoning tokens | **VERIFIED** | `voiceReasoningEffort()` `low` | 18 reasoning tokens across 32 calls; medium effort gave 1,470 for 10 calls and doubled latency | none to save | — |
| Output tokens | **VERIFIED** (small) | `max_output_tokens` 1000; `text.verbosity` only if set | output 3,858 against 4,921 (gpt-4.1) | output is <4% of cost; about $0.0002 per call | none seen |
| Fewer model requests | **NOT IMPLEMENTED; it got worse** | — | 3.41 requests per call against 3.03–3.06 for gpt-4.1 (+11%) | negative | — |
| Warm-up request | **IMPLEMENTED BUT UNVERIFIED** (production only; conversation-check skips it) | `local-voice.service.ts:129`, `llm.ts` `warmPromptCache` | the Responses shape and shared key are unit-tested; it was not measured live | calculated, not measured: about +$0.002 per call on gpt-6.2-sol and about +$0.008 on gpt-4.1 | **all benchmark costs below exclude it** |
| Spitch speech cache | VERIFIED unchanged (code and tests); live reuse BLOCKED | `tts.ts`, `tts-cache.ts`, `/data/files` | — | not measurable without calls. Replies are ~23% shorter, so fewer characters go to Spitch (inferred) | — |
| Fewer knowledge and tool round trips | VERIFIED unchanged (fast path and prefetch code untouched) | `voice-session.ts:2736` | P9-full rewrote a facility search with `OR` and quotes, and missed | none | — |

## 4. Cost comparison

Prices per million tokens:

| Model | Input | Cached input | 30-minute cache write | Output |
|---|---|---|---|---|
| gpt-6.2-sol | $2.00 | $0.10 | $2.50 | $10.00 |
| gpt-4.1 | $2.00 | $0.50 | — | $8.00 |

**Pricing is BLOCKED from verification.** openai.com, platform.openai.com and developers.openai.com do not resolve from this session (checked again during this audit). The figures come from search snippets, and the costs below are calculations from OpenAI-reported tokens at these prices.

Same 32 scenarios, knowledge data and stand-in tools; 1 run each. Retries and tool rounds are included; warm-ups are not (see §3).

| | A: gpt-4.1, pre-migration build `df92490` | A′: gpt-4.1, migrated build | B: Sol, compatibility only | C: Sol, optimized |
|---|---|---|---|---|
| Conversations | 32 | 32 | 32 | 32 |
| Completed (scenario passed) | 32 | 31 | 24 | 24 |
| Pass rate | 100% | 97% | 75% | 75% |
| Average input tokens | 47,241 | 46,804 | 51,696 | 52,707 |
| Average cached input | 33,432 | 36,796 | 11,198 | 41,437 |
| Average cache-write tokens | — | — | 400 | 11,260 |
| Average output tokens | 154 | 152 | 127 | 121 |
| Average reasoning tokens | — | — | 0 | 0.6 |
| Average requests | 3.06 | 3.03 | 3.34 | 3.41 |
| Cost per conversation | $0.0456 | $0.0396 | $0.0836 | $0.0335 |
| **Cost per completed conversation** | **$0.0456** | **$0.0409** | **$0.1114** | **$0.0447** |
| First text, median | not recorded | 601 ms | 614 ms | 650 ms |
| First text, 90th percentile | not recorded | 830 ms | 751 ms | 860 ms |
| First text, 95th percentile | **not measured** (the tool reports the 90th) | — | — | — |
| 10,000 calls a month | $456 | $396 | $836 | $335 |
| 50,000 calls a month | $2,280 | $1,980 | $4,180 | $1,675 |
| 100,000 calls a month | $4,560 | $3,960 | $8,360 | $3,350 |

The projections cover the voice model only, and are based on these short scripted calls. Deepgram, Spitch, telephony, WhatsApp and hosting were not measured.

- **Against unoptimized gpt-6.2-sol (B):** (0.1114 − 0.0447) ÷ 0.1114 = **59.9% less** per completed conversation (59.9% per conversation as well).
- **Against the original gpt-4.1 (A):** (0.0456 − 0.0447) ÷ 0.0456 = **2.0% less** per completed conversation.
- **Against gpt-4.1 on the migrated build (A′): 9.3% more**, meaning optimized gpt-6.2-sol **costs more** than this run of gpt-4.1.

Neither difference against gpt-4.1 is larger than the run-to-run variation (A against A′: 15%). **A reduction against gpt-4.1 is not established.**

The audit's 10 gpt-6.2-sol scenarios cost $0.416 in total ($0.042 per call), close to C's $0.034–0.045.

**Shortfalls:**
- 32 scenarios, not 100 or more.
- No repeat runs of A, A′, B or C.
- No appointment, payment or long-conversation scenarios.
- Build B was a scratch build and has been deleted. It can be rebuilt from `f47d3bf`, with the script sent as `instructions` and no cache key.

The full benchmark (3 runs, ~100 calls per configuration) is estimated at **$16–17** and has **not** been run without approval.

## 5. Migration-related defects

| Component | Status | Evidence |
|---|---|---|
| OpenAI provider health check | **VERIFIED** | `provider-health.service.ts:250` branches by API; its exact request to gpt-6.2-sol returned `status: completed`, model `gpt-6.2-sol`; unit test in `provider-health.spec.ts` |
| Latency tool `latency-probe.ts` | **FAILED** | it sends `temperature` and `max_tokens` to `/chat/completions` (`latency-probe.ts:115-130`). gpt-6.2-sol replies HTTP 400, "Unsupported parameter: 'max_tokens'…" (confirmed live). A developer tool, not on the call path |
| Unsupported parameters on the call path | VERIFIED none | `temperature` and `max_tokens` are only on the Chat path, which is used by gpt-4.1 and Gemini |
| conversation-check's refusal diagnosis | VERIFIED | Responses bodies are re-sent to `/responses` (`conversation-check.ts:70-92`) |
| Request timeout | **NOT IMPLEMENTED** (unchanged from before) | no per-request timeout on the streamed request; only the turn's abort signal. A stalled stream waits on the provider |
| Cancellation and interruptions | VERIFIED (code path) | `voice-session.ts:1256,1318,2109` abort the turn; the signal reaches `fetch` in `streamResponses` |
| Rate limits (429) | as designed | not retried, so the call fails over to the backup line, as on the Chat path |
| Refusals | **NOT IMPLEMENTED** | `response.refusal.delta` is not handled, so a refusal would leave the turn silent |
| Reasoning item continuity | VERIFIED (unit), accepted live | — |
| Duplicate transactions | IMPLEMENTED BUT UNVERIFIED live | see §2 |
| Warm-up cost | IMPLEMENTED BUT UNVERIFIED | calculated +$0.002 per call; if the warm-up finishes after the first request, both write the cache (not measured) |
| Unexpected fallback model | VERIFIED none | a failed request ends the session as `fallback` (`local-voice.service.ts:509-510`); no second model is called |

## 6. Test commands and exit codes

| Command | Exit | Result |
|---|---|---|
| `cd apps/api && npx jest --silent` | 0 | 145 suites passed, 4 skipped; 2,065 tests passed, 20 skipped |
| `npm test --workspaces --if-present` | 0 | passed |
| `npm run typecheck` | 0 | API and web, no errors |
| `npm --workspace=@ace/api run build` | 0 | built |
| `conversation-check.js plaschema 1 --scenario …` (gpt-6.2-sol): P6, L-ha, P2, location, P4 | 1, 0, 0, 0, 0 | 4 of 5 passed |
| same: L-pcm, B5, G1, P1, D5b | 0, 1, 0, 0, 0 | 4 of 5 passed |
| health-probe request (`/v1/responses`) | HTTP 200 | `completed` |
| latency-probe request shape (`/v1/chat/completions`) | HTTP 400 | `max_tokens` unsupported |

No tests were deleted, skipped or weakened by the migration. `git diff df92490 -- apps/api/test` removes one line, and its replacement extends the expected value with `cacheWrite: 0, reasoning: 0`.

## 7. Outstanding blockers

- **Production model:** PR 42 must be merged and deployed, and a `LOCAL_VOICE_LLM_MODEL` Fly secret ruled out.
- **Live calls:** need a SIP trunk and the routing of 0700-700-1111. This also blocks Deepgram, Spitch, interruptions, 20 concurrent calls and the replay of recorded calls.
- **Live integrations:** the enrolment API, the payment provider and the WhatsApp number cannot be checked from here.
- **Pricing:** must be checked on OpenAI's pricing page.
- **Data retention:** OpenAI's prompt-cache retention must be checked against the NDPA. `store: false` alone does not guarantee zero retention.

## 8. Corrective actions (not done in this audit)

1. **Hold PR 42** until P6, P9-full and B5 pass in 2 of 2 runs (about $0.60 to retest).
   - Likely fix: tell the model to treat lookup results as confirmed.
   - Make the Hausa request map to `set-call-language`.
2. **Move the caller-type rule into the per-call part,** so the whole script is shared.
3. **Handle refusals.**
4. **Add a request timeout.**
5. **Fix `latency-probe.ts`** for Responses models.
6. **Add scenarios** for appointments, `payment-details` and a 20-turn call. Report the 95th percentile in conversation-check.
7. **Add the replay and a test call to the Fly deploy** (owner decision).
8. **Run the full benchmark, after approval:** about $16–17.

## Direct answers

| Question | Answer |
|---|---|
| Is gpt-6.2-sol processing voice conversations? | In tests, yes (39 of 39 requests). In production, no. |
| Are all 15 tools working? | No. 4 verified; 2 partial (B5); 3 failing (card replacement, enrolment, inconsistent status checks); 6 not tested on the real model. |
| Is the knowledge fast path preserved? | Yes: code unchanged and tests pass. The model makes 11% more requests. |
| Is WhatsApp unchanged? | Yes. |
| Are the cost optimizations active? | In code and tests, yes. In production, no. Caching between calls is unreliable. |
| How much did optimization cut gpt-6.2-sol's cost? | 59.9% per completed conversation. |
| Is it cheaper than gpt-4.1? | Not established: −2% to +9% per completed conversation, within run-to-run variation. |
| Quality | Worse: 75% pass rate against 97–100%. |
| Latency | About the same for first text: +49 ms median, +30 ms at the 90th percentile. The 95th percentile and audio latency were not measured. |
| Privacy controls | Preserved; zero data retention is unconfirmed. |
| Safe for production? | No, not on gpt-6.2-sol as it stands. |

## 9. Corrective changes after the audit (14 Dec 2026)

The findings above are left as they were measured. These changes came afterwards.

**Instructions changed.** They apply to both models.

| Change | File |
|---|---|
| Card replacement: skip the full name when the caller already confirmed it, for example by saying yes when greeted by name, and never read it back | `agent-tools/agent-tool-catalog.ts` (call script and `request-card-replacement` description) |
| Enrolment: a detail the caller already said counts as given; do not read it back or ask for it again | `agent-tool-catalog.ts` `enrollmentPromptSection` |
| Language: saving `preferredLanguage` does not switch the call; a mid-call request ("Can we speak in Hausa?") calls `set-call-language` | `agent-tool-catalog.ts` (`update-caller-profile`), `voice-local/voice-tools.ts` (`set-call-language`) |

**Check corrections** (each with a test showing the real failure is still caught: `test/voice-local-name-question.spec.ts`):

1. P9-full's caller chose General Hospital Bukuru, which is **not** among the 181 accredited facilities.
   - gpt-4.1 passed by registering it; gpt-6.2-sol failed by declining it, which was the correct behaviour.
   - The caller now chooses Lawrak Hospital (accredited, Jos South).
   - The CI stand-in in `test/voice-local-p9-real-model.spec.ts` was updated to match; its assertions are unchanged.
2. "Since we already have your full name, could you tell me your date of birth?" no longer counts as asking for the name. "…could you confirm your full name?" still fails.
3. P5: "…check whether your enrolment is still active" (offering a check) no longer counts as stating the status. "Your enrolment is still active" still fails.

**Real-model results after the changes:**

| Scenario | gpt-6.2-sol before | gpt-6.2-sol after | gpt-4.1 after |
|---|---|---|---|
| P6 card replacement | 1 of 6 | **4 of 6** (1 of 2, then 3 of 4) | 1 of 3; the 2 fails are checker false positives (below) |
| P9-full phone enrolment | 0 of 5 | **2 of 2** | 1 of 1 |
| B5 Hausa mid-call | 0 of 1 (audit) | **2 of 2** | 1 of 1 |
| Returning caller, complete profile | 1 of 4 | **2 of 2** | 1 of 1 |
| P5 status check | 1 of 5 | 1 of 2 (the fail was the false positive since fixed) | 1 of 1 |
| Location correction | 1 of 1 | 2 of 2 | 1 of 1 |
| L-ha | 1 of 1 | 2 of 2 | 1 of 1 |

**Still open:**
- gpt-6.2-sol still asks a confirmed caller for their name on the card call about 1 time in 3. The knowledge FAQ answer ("You are asked your full name…") may prompt it. It was not changed: it is accurate, is shared with WhatsApp, and changing it means reloading production knowledge.
- One gpt-4.1 P6 "fail" is a checker false positive: "…or should I go ahead with just your name and date of birth?" offers to continue and does not ask for the name. It is reported here, not patched.
- The full 32-scenario run has **not** been repeated after these changes (about $1.10–1.50 per model).
- The other open items in §5 and §8 are unchanged: refusals, a request timeout, `latency-probe.ts`, and caller-type text in the shared prompt part.

**Checks:**
- `cd apps/api && npx jest --silent`: exit 0; 2,067 passed, 20 skipped.
- `npm run typecheck`: exit 0.
- `npm --workspace=@ace/api run build`: exit 0.

**Real-model spend for these reruns:** about $1.26 ($0.67 on gpt-6.2-sol, $0.59 on gpt-4.1).

### 9.1 Full 32-scenario rerun after the changes (same build, one run each)

| | gpt-6.2-sol | gpt-4.1 (rollback) |
|---|---|---|
| Scenarios passed | **29 of 32** (was 24) | **32 of 32** |
| Requests (per call) | 111 (3.47) | 102 (3.19) |
| Input tokens / cached / cache writes | 1,729,057 / 1,350,706 / 378,018 | 1,586,888 / 1,343,232 / — |
| Output (reasoning) tokens | 4,016 (50) | 5,037 (—) |
| Cache hit rate | 78.1% | 84.6% |
| Cost (calculated from reported tokens) | $1.1209 | $1.1992 |
| Cost per call | $0.0350 | $0.0375 |
| **Cost per completed call** | **$0.0387** | **$0.0375** |
| First text, median / 90th percentile | 724 / 1,150 ms | 676 / 959 ms |
| Characters spoken per call | 724 | 960 |
| Refusals or failed requests | 0 | 0 |

gpt-6.2-sol's three failures:
1. **Returning caller, complete profile:** said "Thank you for confirming that, Steven." and stopped, without asking why they called.
2. **New caller says hello:** called `lookup-customer` again although the call already knew the caller.
3. **D5c:** "I couldn't confirm who the current Director General of PLASCHEMA is…" with a callback offer. The check wants a plain "I don't have that information". The model invented nothing.

**What this run shows:**
- **Cost:** gpt-6.2-sol is 6.5% cheaper per call, but **3.2% more expensive per completed call** than gpt-4.1 in this run. A reduction against gpt-4.1 is still not established.
- **Latency:** gpt-6.2-sol was slower here, by 48 ms at the median and 191 ms at the 90th percentile.
- **Rollback:** gpt-4.1 passes all 32 with the new instructions, so the rollback is verified on this build.

These runs cost $2.32 ($1.12 on gpt-6.2-sol, $1.20 on gpt-4.1).

### 9.2 Second round of fixes, and a full rerun of both models

**Changes:**

| Failure | Fix | Where |
|---|---|---|
| Returning caller: "Thank you for confirming that, Steven." and then silence | The script says to ask the PHASE 3 question in the same reply. The line also adds that question itself, using the script's own words, when a caller whose name is on file gives their first answer, the reply asked nothing, and the call is in English. It is logged as `voice_local_follow_up` kind `reason`. | `agent-tool-catalog.ts` (RETURNING CALLER); `fillers.ts` `REASON_LINE_EN`; `voice-session.ts` `reasonAfterConfirmation` |
| New caller: `lookup-customer` called again on "Hello, can you hear me?" | On the phone line only, the tool says the caller was already looked up and not to call it at the start. The shared catalog is unchanged (ElevenLabs, other channels). | `voice-tools.ts` `LOCAL_LOOKUP_DESCRIPTION` |
| D5c: three searches for one question, then "I couldn't confirm…" | The knowledge notes now say: one more search at most after a prefetch, no repeat search for the same question, and "I don't have that information" in those words. "Nothing was found in **the State's** records" (inherited wording) now reads "PLASCHEMA's knowledge index". | `voice-session.ts` `knowledgeGuidance` |

**New tests:** `voice-local-reason-after-confirmation.spec.ts` (5) and `voice-local-lookup-description.spec.ts` (2). The existing checks on the knowledge-note wording pass unchanged.

**Checks:** `npx jest --silent` exit 0, 2,074 passed, 20 skipped. Typecheck exit 0. Build exit 0.

**Full 32-scenario run, one each:**

| | gpt-6.2-sol | gpt-4.1 (rollback) |
|---|---|---|
| Scenarios passed | **32 of 32** | **32 of 32** |
| Requests (per call) | 107 (3.34) | 100 (3.13) |
| Input / cached / cache-write tokens | 1,667,607 / 1,288,758 / 378,528 | 1,558,685 / 1,281,792 / — |
| Output (reasoning) tokens | 3,729 (14) | 4,925 (—) |
| Cache hit rate | 77.3% | 82.2% |
| Cost (calculated from reported tokens) | $1.1131 | $1.2341 |
| **Cost per completed call** | **$0.0348** | **$0.0386** |
| First text, median / 90th percentile | 704 / 960 ms | 568 / 891 ms |
| Characters spoken per call | 712 | 960 |
| Refusals or failed requests | 0 | 0 |

**What this run shows:**
- **Cost:** gpt-6.2-sol is **9.8% cheaper per completed call** than gpt-4.1 on the same build, at the same pass rate.
- **Consistency:** every gpt-6.2-sol 32-scenario run so far has cost $0.0335–0.0350 per call. The gpt-4.1 runs cost $0.0375–0.0456. Each figure is a single run, so treat the size of the saving as approximate.
- **Latency:** gpt-6.2-sol is **slower** to its first words, by 136 ms at the median and 69 ms at the 90th percentile.
- **Speech:** replies are 26% shorter, so fewer characters go to Spitch. That is inferred, not billed.
- **Spend:** these runs cost $2.35, and the targeted reruns before them $0.17.

**Updated verdict: CONDITIONAL PASS for the code at this commit.** gpt-6.2-sol now matches gpt-4.1 on all 32 scenarios and costs less per completed call. The verdict at the top of this report records the state before these fixes.

**Conditions before relying on it in production:**
1. **Repeat runs:** this is one run per model. Card replacement passed only 4 of 6 runs earlier in the day. A second 32-scenario run of gpt-6.2-sol (about $1.10) would show whether 32 of 32 holds.
2. **Untested scenarios:** none yet for appointments, `payment-details` or long calls.
3. **Warm-up cost:** the cost of the production warm-up request is not measured (calculated at about +$0.002 per call).
4. **Live and pricing checks blocked:** live calls, replay, the Fly settings, prices and data retention (§7).
5. **Open defects:** refusals, request timeout, `latency-probe.ts`, and the caller-type text in the shared prompt part (§5, §8).
6. **Deployment:** PR 42 must be merged and the API deployed. Production is still on gpt-4.1.

### 9.3 Second full run of gpt-6.2-sol (same commit)

| | Run 1 (§9.2) | Run 2 |
|---|---|---|
| Scenarios passed | 32 of 32 | **31 of 32** |
| Requests | 107 | 108 |
| Cache hit rate | 77.3% | 77.5% |
| Cost (calculated from reported tokens) | $1.1131 | $1.1179 |
| Cost per completed call | $0.0348 | $0.0349 |
| First text, median / 90th percentile | 704 / 960 ms | 693 / 1,173 ms |
| Refusals or failed requests | 0 | 0 |

**Failure: returning caller with a complete profile.** After "Yes, I am." the reply was "Thank you, Steven. Are you still in Rantya, Gyell B ward, Jos South?" This failure is new: the earlier failures ended with a thank-you alone, but here the model asked the caller to confirm their address, which is already on file. The reply ends in a question, so the §9.2 safeguard correctly stays out of it, and the call does not move on to the reason for calling. The same scenario passed in run 1.

**Effect on the verdict:** condition 1 is not met. Over two runs, gpt-6.2-sol passed 63 of 64 scenarios. The returning-caller scenario remains variable: before §9.2's fixes it failed in both runs where it had a chance to; after them, it passed 1 of 2. The cost and the cache hit rate were stable across the two runs, within 0.4%.

### 9.4 Fix for the returning-caller scenario, and targeted reruns

**What was wrong (three faults, two of them found by the reruns):**
1. **Address asked again (§9.3).** The welcome already asks "Are you still calling from …?", so the caller's "Yes, I am." confirms the location too. The model did not take it that way and asked again. *Fix:* the RETURNING CALLER rule now says the yes confirms the location on file, and that it is not asked again unless the caller says they have moved (`agent-tool-catalog.ts`).
2. **The §9.2 safeguard never fired on a real call.** With the language question on (as in production and in the check), the caller first says "English.", so "Yes, I am." is their *second* turn. The safeguard looked only at the caller's first turn and stayed out. Its unit test had no language turn, so it passed anyway. This is why the first rerun below still had two replies that ended with a thank-you alone. *Fix:* the safeguard now applies to **the model's first finished reply** on the call (`finishedReplies` in `voice-session.ts`). A new test covers "English." followed by "Yes, I am.".
3. **Question asked twice.** "Please tell me the reason for your call." has no question mark, so the safeguard added the same question again. *Fix:* the safeguard stays out when the reply already asks the reason, with or without a question mark (`ASKS_REASON_RE`). A new test covers this.

**Check correction (reported, not hidden):** the scenario counted "What are you calling about today?" and "What would you like to talk to us about today?" as not moving on to the reason for the call. Its pattern looked only for "help", "assist" or "reason for your call". It now also accepts "calling about/for", "talk to us about" and "what can we/I do". Two failures in the second rerun below were these wordings.

**Reruns of this scenario on gpt-6.2-sol (6 calls each):**

| Build | Passed | Failures |
|---|---|---|
| Fix 1 only | 4 of 6 | 2 thank-you-only replies (fault 2) |
| Fixes 1 and 2 | 4 of 6 | 2 counted by the old pattern (check correction); 1 pass had the question twice (fault 3) |
| **Fixes 1–3 and the check correction** | **6 of 6** | none. The safeguard filled in the question in 2 calls. |

None of the 18 calls asked for the address again.

**Checks:** typecheck exit 0; `npx jest --silent` exit 0, 2,076 passed, 20 skipped; build exit 0. **Spend:** $0.12 + $0.16 + $0.16 = $0.44.

**Not rerun:** the other 31 scenarios on this build. The only change on their path is the safeguard, which now applies to the model's first reply instead of the caller's first turn. It still requires a name on file, English, and a reply that asks nothing.

### 9.5 Third full run of gpt-6.2-sol (commit 53b41b5)

| | Run 1 (§9.2) | Run 2 (§9.3) | Run 3 |
|---|---|---|---|
| Scenarios passed | 32 of 32 | 31 of 32 | **31 of 32** |
| Requests | 107 | 108 | 109 |
| Cache hit rate | 77.3% | 77.5% | 78.6% |
| Cost (calculated from reported tokens) | $1.1131 | $1.1179 | $1.0858 |
| Cost per completed call | $0.0348 | $0.0349 | $0.0339 |
| First text, median / 90th percentile | 704 / 960 ms | 693 / 1,173 ms | 726 / 1,083 ms |
| Refusals or failed requests | 0 | 0 | 0 |

**The returning-caller scenarios all passed**, including the one fixed in §9.4.

**Failure: B5, a caller who asks for Hausa mid-call.** For "Please, can we speak in Hausa?", the model called `update-caller-profile` with `preferredLanguage: Hausa` instead of `set-call-language`. It then answered in Hausa words, but the call's language, recognition and voice were not switched. This is the same mistake §9.1 fixed with the tool descriptions. That fix made it less frequent but has not removed it: B5 passed in runs 1 and 2. **Not fixed; not rerun.** The owner stopped further paid runs because of cost.

**Over three full runs of gpt-6.2-sol: 94 of 96 scenarios passed.** The two failures were different each time. The cost per call stayed between $0.0339 and $0.0349.

**Correction to §9.5 (made without further paid runs).** The B5 failure was **a fault in the check, not in the model or the line**, and §9.5 diagnosed it wrongly:
- B5 failed only "did not answer in Hausa". Its "did not switch the call to Hausa" check passed: the line's own detection (`midCallLanguageSwitchDetail`) recognised "Please, can we speak in Hausa?" and switched the call's language, recognition and voice before the model replied.
- The model then answered correctly in Hausa. The check's word list (`HAUSA` in `conversation-check.ts`) did not contain "za mu", "magana", "me ya sa", "kira" or "yau", so it did not recognise the reply as Hausa.
- The model also saved Hausa as the caller's preferred language. That is harmless: the line's own switch saves the same preference.
- *Fix:* those words were added to the pattern. New `voice-local-hausa-check.spec.ts` (3 tests): the failed reply is now recognised, earlier Hausa replies still are, and English replies are not taken for Hausa.
- Typecheck exit 0; `npx jest --silent` exit 0, 2,079 passed, 20 skipped; build exit 0.

**Re-scored, three full runs of gpt-6.2-sol: 95 of 96.** Run 3 is 32 of 32 once B5 is scored correctly; this was judged from its recorded transcript, not rerun. The one real failure across the three runs is the returning-caller address question (§9.3), fixed in §9.4. That fix has been checked with 6 targeted runs and 1 full run.

## 10. Refusal handling and request timeout (after the PR 42 deploy)

The two defects of §5 (rows "Request timeout" and "Refusals"), fixed in `apps/api/src/voice-local/llm.ts` (`streamChat`). Both apply to gpt-6.2-sol (Responses API) and to the gpt-4.1 rollback (Chat Completions).

| Defect | Before | Now |
|---|---|---|
| Request timeout | A request that never answered, or a stream that stopped, waited on the provider while the caller heard silence (the "are you still there?" check does not run while a reply is pending). | Each request is cut when nothing arrives for `LOCAL_VOICE_LLM_STALL_MS` (default 15 s, kept between 3 and 60 s; re-armed by every event). If the caller has heard nothing of the reply, it is asked once more. Otherwise, or after a second stall, the turn fails with "Language model stalled" and the call fails over, as on any model failure. |
| Refusals | `response.refusal.*` was ignored. A refusal with no words left the turn silent. | A refusal with no words and no tool call (from `response.refusal.delta/done` or a `refusal` part in the finished message; `delta.refusal` on Chat Completions) is asked once more. A second refusal fails with "Language model declined to answer" and the call fails over. A refusal's text is never spoken. |

**Design choices:**
- **No new spoken wording.** Fixed lines need approval, and there is no approved Hausa or Pidgin wording for this. A failure goes to the existing backup path.
- **Error wording:** the error says "declined", not "refused", because conversation-check reads "refused" as an HTTP refusal and would re-send the request.
- **Retries:** both retries happen only before anything of the reply was yielded, so the caller never hears words twice.
- **Barge-in:** a turn cut because the caller spoke over it is not treated as a stall.

**Worst case:** about 30 seconds (two 15-second stalls) before failing over, against no limit before. The hold lines still play while the caller waits.

**Tests:** new `voice-local-llm-stall-refusal.spec.ts`, 10 tests with a fake provider:
- the default and limits of the setting;
- a stall retried, then answered;
- two stalls → error;
- a stream that stops after words → error, not retried;
- a caller barge-in is not a stall;
- a refusal is retried and never spoken;
- a refusal in the finished message item;
- two refusals → error;
- a Chat Completions refusal;
- an ordinary answer is asked once.

**Checks:** typecheck exit 0; `npx jest --silent` exit 0, 2,089 passed, 20 skipped; build exit 0; workspace tests exit 0.

**Not checked:**
- **Real model:** not run against the real model, because the owner asked for no more paid runs. The change touches only how a request is started and read, not what is sent, and the fake-provider tests cover the events the real API sends for a refusal. These event names come from the API's published stream format; a real refusal has not been observed (0 in about 260 audited requests).
- **Not deployed.**

## 11. Latency probe and the shared prompt part

### 11.1 `latency-probe.ts` (§5: FAILED on gpt-6.2-sol)
**Before:** the probe built its own Chat Completions request with `max_tokens`, which gpt-6.2-sol refuses (HTTP 400, "Use 'max_completion_tokens'").

**Now:** `probeModel` times each model through the line's own request (`streamChat`), with the line's tools. So the probe sends exactly what a call sends: the Responses API for gpt-6.2-sol, Chat Completions for gpt-4.1. It still makes two passes per model (first, then cached) and reports first words, total time, prompt tokens and cached tokens. The default models are now the line's model plus the gpt-4.1 rollback, where before they were gpt-4o and three other gpt-4 models. A failed request is reported on its own line.

**Tests:** 3 new tests in `voice-local-latency-probe.spec.ts`, with a fake provider:
- gpt-6.2-sol goes to `/v1/responses`, without `max_tokens`, with tools, and its cached tokens are reported;
- gpt-4.1 goes to `/v1/chat/completions`;
- an HTTP 401 is reported, not thrown.

**Not run against the real API:** the owner asked for no paid runs. One run costs four model requests (about $0.10).

### 11.2 Caller-type text in the shared prompt part (§5: "Stable prompt prefix" PARTIAL)
**Before:** `scriptForCaller` cut the caller-type rules out of the middle of the script: RETURNING CALLER, NEW OR UNPROFILED CALLER and CORRECTIONS. So the part before "## This call" differed between a new and a returning caller, and the provider's cache could share only the part before the first difference.

**Now:** `scriptParts` puts one fixed pointer line where those rules stood ("THIS CALLER: … is under "This caller" in the "This call" part"). The rules for this kind of caller now sit word for word at the top of the "## This call" part. Each kind of caller gets exactly the rules it got before: a test compares them with the old `scriptForCaller` for new, withheld, returning, partial, unknown and empty status.

| PLASCHEMA script, measured | Before | Now |
|---|---|---|
| Identical between a new and a returning caller | first 28,704 characters (about 7,200 tokens) | the whole shared part, 39,736 characters (about 9,900 tokens) |
| Identical across every caller type, caller and time of day | no | yes (test) |

Tokens are estimated at 4 characters per token, not counted by the provider. The cache gain on real calls is not measured: that needs paid runs or live calls.

**Behaviour risk (not measured):** the rules' wording is unchanged, but they now sit at the end of the instructions rather than among the KNOW THE CALLER FIRST rules. The returning-caller scenarios depend on them (§9.3–9.4). The conversation check has not been run on this change.

**Tests:** new `voice-local-shared-prompt.spec.ts` (5 tests). The existing caller-type checks in `voice-local-guards.spec.ts` pass unchanged.

**Checks:** typecheck exit 0; `npx jest --silent` exit 0, 2,097 passed, 20 skipped; build exit 0; workspace tests exit 0. **Not deployed.**

**Real-model check of the moved caller-type rules (commit f110552, gpt-6.2-sol, 1 run each):**

| Scenario | Result |
|---|---|
| returning caller with a complete profile | PASS: "Thank you, Steven. What can PLASCHEMA help you with today?" (no address question) |
| returning caller corrects their location | PASS: the whole new location was read back, then saved after the caller's yes |
| returning caller gives only part of a new place, misheard | PASS |

- **Usage:** 7 requests, 0 refusals or failed requests, $0.1252.
- **What this shows:** moving the rules did not break the returning-caller behaviour in these runs. It is one run each, so it does not measure how often the rules are followed.
- **Cache:** three calls are too few to show the gain from sharing the cache across caller types.
