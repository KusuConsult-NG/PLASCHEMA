# Repository Engineering Rules — PLASCHEMA Helpline

This repository powers the **PLASCHEMA Helpline**: the AI voice and WhatsApp assistant for the **Plateau State Contributory Healthcare Management Agency** (`https://plaschema.pl.gov.ng`, helpline `0700-700-1111`). It serves PLASCHEMA enrollees and prospective enrollees across the **17 LGAs** of Plateau State: enrolment, plans and premiums, accredited facilities, ID cards, enrolment status and complaints about facilities.

It is **not** the Plateau State Government Citizen Contact Centre. The code was forked from that platform (`KusuConsult-NG/customer-assistant@1cad67d`). Rules below marked **(inherited)** describe that platform's production setup and must be confirmed for PLASCHEMA before they are relied on; `docs/PLASCHEMA_RETARGET_PLAN.md` tracks the state-government code and data still to be removed.

Treat this codebase as **health-sector production infrastructure**. Every change must preserve service continuity, enrollee privacy, and previously verified behaviour.

---

## 1. Non-Negotiable Architecture & Provider Invariants

1. **Approved Production Stack (inherited — confirm PLASCHEMA's hosting, number and trunk with the owner):**
   - **Host:** MTN Cloud Nigeria VPS (Docker Compose: Caddy, Next.js `web`, NestJS `api`, Asterisk 20 `bridge`, PostgreSQL 17, Redis 7.4 + BullMQ, Qdrant).
   - **Telephony:** PLASCHEMA's own PBX line and SIP trunk (to be set up; never the customer-care project's) → Asterisk 20 → local AudioSocket (`127.0.0.1:9092`).
   - **Primary Voice AI Pipeline (`LOCAL_VOICE_PIPELINE=1`):** Deepgram Nova-3 (STT) → OpenAI `gpt-6.2-sol` through the Responses API (the voice line's model since 14 Dec 2026, owner decision; `gpt-4.1` is the rollback; `LOCAL_VOICE_LLM_MODEL` on the server decides, and a change is compared on the server with `conversation-check.js` first) → Spitch (Nigerian TTS, `lucy` / `jude` / `amina`, and Hausa STT). ElevenLabs is **not** used on PLASCHEMA (removed per owner decision, 3 Dec 2026). There is no Governor's greeting on the PLASCHEMA line.
   - **Messaging:** Meta WhatsApp Cloud API (with automatic Twilio SMS fallback for photo-upload links when no WhatsApp number is configured).
   - **Networking:** Galaxy Backbone DNS + Caddy TLS + WireGuard administrative VPN.
2. **Prohibited Providers (Do NOT Introduce Without Explicit Written Approval):**
   - **Do NOT** reintroduce retired hosting providers: **DigitalOcean**, **Render**, or **Supabase**.
   - **Do NOT** introduce **Microsoft Azure** or **Africa's Talking**.
   - **Do NOT use the customer-care project's resources.** The Customer-Assistant platform (`KusuConsult-NG/customer-assistant`, the State contact centre) is another project. Its servers (including the MTN Cloud server), domain (`contact.plateaustate.gov.ng`), database, API keys, ElevenLabs agents, voices and pronunciation dictionaries, phone numbers, SIP trunk, WhatsApp line and monitoring belong to it. PLASCHEMA's infrastructure is being set up separately; until it exists, leave a value unset or as a placeholder, never borrow one of the customer-care project's.
3. **Hard Capacity Ceiling:**
   - Production enforces a 20-call ceiling (Asterisk `GROUP_COUNT(inbound) > ${MAX_CONCURRENT_CALLS}` with `MAX_CONCURRENT_CALLS=20` in `bridge.env`, and `LocalVoiceService` `LOCAL_VOICE_MAX_CALLS=20` in `server.env`; code default is `30` when unset). Do not raise or bypass this ceiling without verified load-test evidence and upgraded upstream concurrency limits.
4. **Asset Preservation:**
   - Do **not** silently delete, truncate, or replace enrollee records, call recordings (`/data/files`), transcripts, tickets or indexed PLASCHEMA knowledge documents in any deployed database.
   - State-government content in this repository (MDA knowledge, leadership, projects, the Governor's recordings) is not PLASCHEMA's and is being removed from the code and seed data; that is not a breach of this rule, which protects deployed data.
   - Never run destructive database migrations (`DROP TABLE`, `TRUNCATE`, irreversible column drops) without a verified backup and rollback plan.

---

## 2. Voice & Knowledge Base Invariants

1. **No Governor Greeting:**
   - The State Governor's greeting (the `<governor>` markup, his recordings and his ElevenLabs voice) has been removed from the code. Do not add any recorded or synthesised voice of a real person. The opening is the PLASCHEMA greeting only, in the assistant's voice.
2. **No Synthetic Fillers or Robotic Punctuation:**
   - `SpitchTts.synthesize()` strips commas and sentence-final periods/colons so Spitch never speaks `"comma"` or `"full stop"` aloud. `SPITCH_KEEP_COMMAS=1` keeps commas in sentences of at most 120 characters; switch it on only after listening to it on the line.
   - Keep the breathing room in replies (`voice-session.ts`): `SENTENCE_GAP_MS` of silence between sentences, and sentences over `LONG_SENTENCE_CHARS` sent to the voice in parts split at a comma. Without them sentences ran into each other 0.16 s apart.
   - A word the voice says wrongly is fixed in `voice-local/pronounce.ts` (replies only, never the opening), with who confirmed it by ear and when, or on the server with `LOCAL_VOICE_PRONOUNCE="Word=Spelling"` in `server.env`. Listen first: `pronunciation-takes.js <word> <spelling…>` prints links to the line's own voices saying each spelling. `pronunciations-export.js` prints the old ElevenLabs dictionary as a starting point.
   - `LOCAL_VOICE_PREBUFFER_WAIT_MS` (default 2500) is how long a reply's first sentence waits for the rest: lower means less silence after the caller, at the risk of a pause between sentences. Tune it from the `voice_local_turn` / `voice_local_playback_underrun` log lines, not by guess.
   - A report is registered only after a clear yes to the PHASE 6 read-back: `create-ticket` with `summaryConfirmed` is refused in `VoiceSession` when the caller's last words begin with "No" (an ongoing emergency excepted).
   - **Fillers (owner's rule, 2 Dec 2026, replacing the 28 Nov rule): one thank-you, only after the caller has answered a question the agent asked.** The only lines played are `THANKS_LINES` in `voice-local/fillers.ts` (English, Hausa, Pidgin), at most one per reply, played from disk when the reply is not ready `LOCAL_VOICE_ACK_AFTER_MS` (default 1500) after the caller stops, and only when the agent's last words ended with a question. No lookup lines, no hold lines, no warm line, no other acknowledgements, and none on words of distress. Never the same line twice in a call. The owner's words: "only use 1 filler per response and it should be relevant… Use the thank you fillers only after the caller respond to the agent." Change this only with the owner's approval. Still never add `"Let me check"` / `"One second, please"` instructions to `agent-tool-catalog.ts` (RC-02). `LOCAL_VOICE_ACK_AFTER_MS=0` switches fillers off.
   - **Never put a language model or provider into production untested against the real model.** On 29 Nov 2026 the move to Gemini was deployed after CI alone (whose tests use a fake model), and Gemini refused three call shapes in turn: each refusal sent a caller to the backup line mid-call. `deploy.sh` now runs `conversation-check.js --refusals-only` (Hausa, Pidgin and English calls, each with a lookup) in the new image before replacing anything, and stops on any refusal. A change of `LOCAL_VOICE_LLM_MODEL`, `LLM_BASE_URL` or the model key also needs the full conversation check (`conversation-check.js <slug>`) read by a person. `voice-local-gemini-contract.spec.ts` holds every rule Gemini has enforced; add each new one there.
   - One rule per topic in the voice instructions. Contradictory rules (thank the caller by name / read the name back first; never say "let me check" / a persona suggesting it) made the model take a different side on different calls. The caller is looked up as the call connects, so `lookup-customer` runs on the first turn only when the caller status is unknown. The contact centre's model is given only `CONTACT_CENTRE_TOOLS`.
2. **Anti-Hallucination & Grounded Knowledge:**
   - **Knowledge rule (owner's decision, 29 Nov 2026): the knowledge index ONLY.** The assistant always searches first (`search-knowledge`) and answers only from what it returns, never from the model's own knowledge. If the index has nothing, it says it does not have that information and, in the same reply, offers a desk-officer callback. It never invents a name, figure, date or office. Enforced in code too: a sentence naming an office-holder is held until the index has been searched (`isOfficeClaim`). The same rule covers premiums, covered services and accredited facilities: never quote a naira amount or a facility that the index did not return. (Briefly replaced the same day by "own knowledge when confident"; reverted after the model named office-holders from memory, one not in the records.) Wording: `call-setup.ts` `KNOWLEDGE_RULE`, `knowledgeGuidance()`; change only with the owner's approval.
   - **Tiered Deterministic Fast-Path Ahead of Vector RAG (5–50 ms):** Before hitting Qdrant/vector search, `searchKnowledge` runs tenant-scoped in-memory indexes (`plaschema-asr-normalizer.ts` → `plaschema-facility-search.ts` over `data/plaschema-facilities.json` + `plaschema-locations.ts` → `plaschema-info-search.ts`). Every fast-path MUST enforce a `NON_*_RE` exclusion guard (`NON_FACILITY_RE`, `NON_INFO_RE`) so complaints, emergencies, lost cards, and personal status checks are never hijacked by a directory lookup, and MUST be scoped to PLASCHEMA tenants only.
   - **Speculative Prefetch + In-Flight Promise Reuse:** `VoiceSession` starts `search-knowledge` before the LLM turn (`PREFETCH_MAX_MS = 900` ms). Fast-paths resolve well within 900 ms so the LLM replies in 1 call; if a slower RAG search exceeds 900 ms, its in-flight promise is retained and reused if the LLM invokes `search-knowledge` rather than firing a duplicate search.
   - Never leak internal URLs into knowledge docs or prompts.
3. **Enrollee Privacy & TTS Cache Isolation:**
   - `isCacheable()` in `apps/api/src/voice-local/tts.ts` MUST prevent caching any utterance containing enrollee names, NINs, enrollee IDs, phone numbers, reference numbers, medical details or personalised text in the shared `tts-cache` directory. Only static generic prompts (greetings, NDPA disclosure, busy/fallback clips) may be cached on disk.
4. **NDPA Disclosure & Data Sovereignty Honesty:**
   - Every inbound call must play the NDPA recording/privacy disclosure before conversational capture.
   - Never claim that all AI inference occurs inside Nigeria when live audio/text traverses Deepgram, OpenAI, Spitch, or Meta. Document cross-border data flows honestly in PLASCHEMA's data protection documentation.

---

## 3. Change Control, Testing & Deployment Discipline

1. **Branching & Parallel Agents:**
   - Never allow two coding agents to modify the same production server or branch simultaneously.
   - Perform all stabilisation and feature work on dedicated branches (e.g. `stabilisation/*`, `fix/*`) and merge via reviewed pull requests.
   - **The voice line has ONE merge queue (owner-approved, 2 Dec 2026).** A pull request that touches `apps/api/src/voice-local/`, `apps/api/src/agent-tools/agent-tool-catalog.ts`, `apps/api/src/agent-tools/plateau-vocabulary.ts`, `infra/sip-bridge/` or `data/voice-replay-cases.json` is merged only when no other such pull request is open: one session at a time. Before merging, bring it up to date with `main` and run the call replay on top of it (`replay.js <slug>`, see §2). In the week to 1 Dec 2026 there were 208 commits and 68 merges into `main`, `voice-session.ts` changed 64 times in 14 days, and the defects callers met came from changes that each passed their own tests and broke each other (1 Dec: a recognition boost and a language rule turned "PICTDA" into a switch to Pidgin).
   - **Every defect found on a live call adds that call to `data/voice-replay-cases.json`** (call id, language, and why) in the pull request that fixes it, so it is replayed on every release after.
2. **Mandatory Pre-Deploy Verification:**
   - Every change MUST pass `npm --workspace=@ace/api run build`, all relevant Jest unit/regression suites, and **100% green GitHub Actions CI** before any production deployment or live call recommendation.
   - **What every push and every deploy must pass (owner-approved, 3 Dec 2026):**
     - **CI runs on every push to every branch and on every pull request** (`.github/workflows/ci.yml`): the full build, an explicit typecheck of the API and the dashboard, all package suites, the API Jest suite against real PostgreSQL and Redis, the Playwright browser suite against the booted stack (`build-and-test`), and the backup, restore, deploy and rollback drills (`disaster-recovery-drill`). Run the matching checks locally before pushing.
     - **Only merged code is deployed.** `deploy.sh` stops before changing anything unless the commit is on `main` as GitHub has it (`require_on_main` in `release.sh`), so work goes live only through a reviewed pull request.
     - **Every required CI job must have run and passed** for that exact commit (`require_green_ci`): `build-and-test` and `disaster-recovery-drill` (`REQUIRED_CI_CHECKS`). A required job that is missing, skipped, still running or failed stops the deploy, as do uncommitted changes. Renaming a CI job means updating `REQUIRED_CI_CHECKS` in the same pull request.
     - The overrides (`DEPLOY_ALLOW_UNMERGED=1`, `DEPLOY_ALLOW_RED_CI=1`) are for emergencies only, need the owner's go-ahead, and are printed as warnings by the deploy. Never use them to ship a change whose CI failed.
   - Never disable or skip failing tests merely to achieve a green CI build.
   - Never replace real integration checks with mocks and claim live production verification.
   - **The call replay is a release gate.** `deploy.sh` replays the calls in `data/voice-replay-cases.json` through the new release's recognition and real model (`apps/api/src/voice-local/replay.ts`) before any container is replaced, and stops on a rule a caller would hear broken. CI cannot see these failures: it uses a fake model and clean text. `DEPLOY_SKIP_REPLAY=1` is for emergencies only, and the reason is recorded in the release log.
   - **Every deploy ends with a test call, and rolls back when it fails (owner-approved, 2 Dec 2026).** After the new containers start, `deploy.sh` places one real call into the running api (`apps/api/src/voice-local/post-deploy-call.ts`, through `post_deploy_call` in `release.sh`). The opening must play, "English." (synthesised, so it goes through live recognition) must be answered, a real question must get more than a filler, and the line must not hand the call to the backup line. When it fails, `./rollback.sh --yes` runs at once, `test-call-failed` and `rolled-back` are recorded in `releases.log`, and the deploy fails. The test call is answered like any other but kept nowhere: no call log, contact, fail-over or quality record. `DEPLOY_SKIP_TEST_CALL=1` needs `DEPLOY_SKIP_REASON`, which is recorded.
   - **Every finished call is checked** against the same rules (`voice-local/call-quality.ts`); flagged calls are listed on System Health by rule code and turn, never by what was said. A flagged call is a candidate replay case.
3. **Production Deployment Safety:**
   - Do **not** restart production containers (`ace-api-1`, `ace-bridge-1`, `ace-postgres-1`) indiscriminately during active call hours.
   - Check active calls (`asterisk -rx "core show channels count"`) before restarting `bridge` or `api`.
   - Always follow the deploy and rollback steps in `deploy/single-server/README.md` (`release.sh`, `rollback.sh`).
4. **Secrets & Logs:**
   - Never commit `server.env`, `bridge.env`, API keys, passwords, JWT secrets, or enrollee PII to Git, documentation, or build contexts (`.dockerignore` must exclude `deploy/single-server/server.env` and `deploy/single-server/backups`).
   - Never fabricate test results, uptime metrics, or vendor capacity claims. State clearly what was directly verified vs. what requires external vendor/account confirmation.
