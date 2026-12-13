# Retargeting the fork to PLASCHEMA

This repository started as a copy of the Plateau State Government Citizen Contact Centre
(`KusuConsult-NG/customer-assistant@1cad67d`). The client is **PLASCHEMA**, the Plateau State
Contributory Healthcare Management Agency, not the State Government. This file lists what is
still state-government-specific and the order in which it is being changed.

## Done

- `CLAUDE.md`, `AGENTS.md`: identity is the PLASCHEMA Helpline. State-only invariants (Governor
  greeting, 58 MDAs, 545 projects, 200 personas) are removed or marked as inherited.
- `.github/workflows/keep-warm.yml`: the fallback URL `contact.plateaustate.gov.ng` is removed.
  Since 12 Dec 2026 it holds the production monitor too (production-monitor.yml was never
  registered by GitHub, so it never ran) and runs every 5 minutes against PLASCHEMA's own
  `https://plaschema-api.fly.dev`, which the `API_BASE_URL` repository variable can override.
- `scripts/setup-plaschema.js`: now the primary setup script (it still writes only after a report
  and `--apply`, and refuses a non-local database unless told otherwise).
- The Jest cache that was committed upstream (`apps/api/.jest-cache`) is not copied, and is ignored.
- **Spitch-only voice stack & env-configurable integrations (PR #4, 3 Dec 2026):** Removed ElevenLabs and prohibited Microsoft Azure configuration from the SIP bridge, env templates/validation, TTS auto-selection, `VoiceReadinessService`, `ProviderHealthService`, and `AGENTS.md`. Added health probes for Paystack, PLASCHEMA Enrolment API, and Twilio SMS; made enrolment paths, informal premiums, and Paystack fallback email domain env-configurable; cleaned State-government STT vocabulary and stale Supabase metadata flags.
- **Live human takeover, full-call WAV playback, convenient-time & resolution callbacks (PR #5, 3 Dec 2026):**
  - Active Spitch/Asterisk calls appear in the live Agent Console feed with zero ElevenLabs config.
  - Clicking "Transfer to a person" speaks a language-aware Spitch handoff announcement (`en`/`ha`/`pcm`) and transfers the call to PLASCHEMA's human agent queue over Asterisk `PJSIP`.
  - Asterisk `MixMonitor` records full-call WAV audio (including post-takeover human audio) and uploads it to `/api/voice-local/recording/:uuid` for playback on Call History and Cases.
  - AI agent (`request-callback`) and dashboard (`/callbacks`) support booking and rescheduling callbacks at the enrollee's convenient time (`preferredTime` natural WAT phrases or explicit `scheduledFor`/`dueAt`) and remember it on `contact.metadata.preferredCallbackTime`.
  - Resolving a case (`POST /api/cases/:id/stage`) or CRM ticket (`PATCH /api/crm/tickets/:id/status`) automatically queues a resolution callback (without duplicating open callbacks, honouring saved convenient times, skipping anonymous/withheld callers).
- **Last state-government content removed (12 Dec 2026):**
  - Every case is marked for a PLASCHEMA team. The fallback to State ministries for non-PLASCHEMA
    organisations (Ministry of Works / JMDB, SUBEB, the Central Citizen Desk) is gone. An emergency
    still in progress is marked for the Enrollee Support Desk, not the police, fire service or SEMA.
    The caller is still told on the call to ring 112 or the right emergency line.
  - Model prompts: the WhatsApp photo reader no longer calls the line "a State government help line".
    The WhatsApp welcome names Sarah, not the old persona. The prompts' "citizen" now reads "enrollee".
  - "Contact the Ministry of Information" on a suspended account and "the ministry" in the dashboard's
    platform console and activity log now say "the platform operator".
  - The post-deploy test call asks about PLASCHEMA's plans, not the Commissioner for Information.
  - The VPS service files are named for the PLASCHEMA Helpline.
  - Left on purpose: the emergency lines read out on the call (112 and the State emergency services),
    which refer a caller elsewhere and do not answer for them. Also left: the office-holder guard in
    `voice-session.ts`, which stops the model from naming an office holder it was not given, and the
    test fixtures that exercise it with State examples. Internal names (`mdaName`, `responsibleMda`,
    the `mda` route) are unchanged, to avoid a schema migration.
- **GitHub branch protection on `main` (3 Dec 2026):** Enforced PR-only merges (`enforce_admins: true`, `strict: true`) requiring both `build-and-test` and `disaster-recovery-drill` CI checks.

## Still state-government-specific

### 1. What the assistant says — done in step 1, needs a real-model check

Done:

- `apps/api/src/helpline.ts` holds the line's name (`PLASCHEMA Helpline`), number, farewells (English,
  Pidgin, Hausa), the Hausa welcome, the queue recording's words and the complaint closing. The
  farewells, queue message, report read-back and create-ticket instruction all read from it.
- The call script (`agent-tool-catalog.ts`, PHASE 3 to 10) now runs PLASCHEMA flows: plan and benefit
  questions, enrolment, finding a facility, enrolment status (offered as a callback, since the line
  cannot see enrolment records), lost cards, complaints about facilities (word-for-word questions
  held by `test/plaschema-script-wording.spec.ts`), medical emergencies, and a referral for matters
  that are not PLASCHEMA's.
- `isPlaschemaOrg()` identifies PLASCHEMA, which answers as Sarah (`personaFor()`). Enrolment and
  appointment booking stay in the script, and the local line offers every tool.
- The knowledge rule, the Hausa vocabulary rule, the NDPA notice ("enrollee support system") and the
  pre-rendered script lines follow the new script.
- `scripts/setup-plaschema.js`: the persona no longer contradicts the script (it had said Hausa
  could not be spoken, used "let me look that up", promised live transfers and logged complaints
  before the read-back). The greeting now carries the NDPA notice.
- The State's recorded Hausa welcome (`data/voice-assets/hausa/welcome.wav`) is removed: it named the
  State line. Until PLASCHEMA records its own, the Hausa welcome is synthesised.

- **Enrolment, payments, photo links & P9 test mode (completed 3 Dec 2026, PR #2):**
  - Typed PLASCHEMA Enrolment Service adapter (`apps/api/src/enrolment/`): HTTP adapter (`PLASCHEMA_ENROLMENT_API_URL` + `PLASCHEMA_ENROLMENT_API_KEY`), mock adapter (`PLASCHEMA_ENROLMENT_ADAPTER=mock`), and graceful fallback to `enrollment-pending` + callback when unconfigured or unreachable, plus the `check-enrolment-status` agent/local voice tool.
  - Paystack payment collection behind a swap-ready `PaymentProvider` interface (`apps/api/src/payments/`): checkout link generation during enrolment, HMAC-SHA512 webhook verification (`POST /api/webhooks/paystack`), status check endpoints, and idempotent `PENDING` → `PAID` transition triggering enrolment finalization.
  - HMAC-SHA256 signed, expiring web photo-upload links delivered via Meta WhatsApp Cloud API when configured, with automatic Twilio SMS fallback when no WhatsApp number is set, and channel-aware Sarah prompts/tool replies (`WHATSAPP` → "WhatsApp link", `SMS` → "SMS link", `NONE` → never promises a link).
  - Real-model integration mode (`RUN_REAL_MODEL_TESTS=1`, `test/voice-local-p9-real-model.spec.ts`), `P9-full` scenario, `--scenario <pattern>` filter in `conversation-check.ts`, `scripts/test-live-call-p9.js`, and `docs/LIVE_CALL_P9_CHECKLIST.md`.
- **PLASCHEMA complaint team routing (completed 3 Dec 2026):** `create-ticket` now routes PLASCHEMA complaints to PLASCHEMA's own teams (`Quality Assurance & Standards`, `Enrolment & ID Cards`, `Claims & Billing`, `Provider Network`, `Enrollee Support Desk`) via `apps/api/src/agent-tools/plaschema-routing.ts` instead of State MDAs (`JMDB`, `SUBEB`, `Central Citizen Desk`).

Still to do before any live call:

- **Real-model check.** `AGENTS.md` requires `conversation-check.js` (and `RUN_REAL_MODEL_TESTS=1` for `P9` / `P9-full`, see `docs/LIVE_CALL_P9_CHECKLIST.md`) against the real configured LLM once `OPENAI_API_KEY` is in place.
- **Native-speaker review** of the Hausa and Pidgin lines in `helpline.ts`, and of the Hausa and Pidgin caller lines in the conversation check's language scenarios (`L-ha`, `L-pcm`).
- **Fixed 3 Dec 2026:** three State lines a caller still heard or read: the PHASE 3 question after a
  profile save ("how may the Plateau State Government assist you"), the WhatsApp closing message
  (State website and social accounts, now PLASCHEMA's website, helpline and email), and the line's
  note to the model about its own search ("the State's records").
- **Removed in the clean-up:** the 100-name rotation (`PLATEAU_MALE_NAMES`, `PLATEAU_FEMALE_NAMES`,
  `plateau-name-rotation.ts`, the dashboard's rotation panel), the State-only prompt and tool cut
  (`isPlateauStateOrg`, `CONTACT_CENTRE_TOOLS`), and `scripts/update-state-info-center.js`. The tests
  that used the State's greeting and persona now use `scripts/setup-plaschema.js`. Every call names
  one assistant (Sarah), so `LOCAL_VOICE_ASSISTANT_GENDER` no longer picks a name; the voice follows
  the persona.
- **Governor greeting removed:** the `<governor>` part of the opening, the approved recordings
  (`data/voice-assets/governor/`, `StaticGovernorAudio`), the take-picking tool (`governor-takes.ts`),
  the Governor lines in the pre-render, and the ElevenLabs Governor voice (a sync now sends no extra
  voice, which clears it from a live agent). The whole opening is in the assistant's voice. Leftover
  `<governor>` tags in stored text are not spoken. With no override from the conversation-start
  webhook, the local line renders the agency's welcome at the call's clock ("Good morning").
  `deploy/*/PHASE3.md` now describes rendering the assistant's own lines in its Spitch voice.

### 2. Knowledge and seed data

| Where | What |
|---|---|
**Removed in the clean-up:** the State's MDA knowledge (`data/mda-knowledge/`, `data/plateau-mdas*.json`,
`data/verified-leadership.json`), the scripts that loaded it (`seed-plateau-mdas.js`, `seed-state-faqs.js`,
`build-mda-knowledge.js`, `enrich-mda-projects.js`, `apply-verified-leadership.js`,
`fix-stale-leadership.js`, `update-state-info-center.js`) and their npm scripts. The retrieval tests that
used the State's events list now use a test fixture (`apps/api/test/fixtures/long-events-lineup.md`).
The inherited State contact-centre call IDs in `data/voice-replay-cases.json` have been removed (`bootstrapPendingFirstCalls: true`); add PLASCHEMA's own recorded calls there once the line takes live calls.

The PLASCHEMA knowledge base is `scripts/plaschema-knowledge-base/` (5 files) plus the FAQs in
`setup-plaschema.js` (`npm run plaschema:setup`). Its facts must be checked against `plaschema.pl.gov.ng`
and by PLASCHEMA staff before going live (premiums, covered services, office hours, facility list).

### 3. Dashboard (`apps/web`)

Done in the clean-up:

- The sign-in, register and home pages, the page title and the sidebar name the PLASCHEMA Helpline
  and the agency (`apps/web/src/lib/brand.ts`), not the State Government.
- The Budget & Projects page, its menu entry and its API calls are removed.
- "Citizen" reads "enrollee" across the dashboard, and case referrals, liaisons and knowledge owners
  say "team" in place of "MDA". The data fields underneath (`mdaName`, `responsibleMda`,
  `citizenNotifiedAt`, the `citizens` metric) are unchanged.
- Case referral form (`apps/web/src/app/cases/page.tsx`) now offers PLASCHEMA's teams (`Quality Assurance & Standards`, `Enrolment & ID Cards`, `Claims & Billing`, `Provider Network`, `Enrollee Support Desk`) via quick-select chips and datalist while still allowing custom team names.

Also done:

- **Budget back end removed:** the budget and project-register API (`apps/api/src/budget`), its CSV
  importer, the database helpers (`packages/database/src/budget.ts`), the WhatsApp answers about budgets
  and projects (`packages/orchestrator/src/budget-answers.ts`) and the four tables. A database that
  already has the tables needs
  `packages/database/prisma/migrations/20261202000000_drop_budget_and_project_register/migration.sql`
  run before the next `db push` (check the row counts it lists first).

Still to do:

- Confirm final PLASCHEMA team names with PLASCHEMA staff before launch.

### 4. Deployment

**Owner's rule (3 Dec 2026): PLASCHEMA uses none of the customer-care project's resources.** Its
servers (the MTN Cloud VPS), domain (`contact.plateaustate.gov.ng`), database, API keys, ElevenLabs
agents, voices and pronunciation dictionaries, PBX extension and toll-free number, WhatsApp line and
monitoring belong to that project. PLASCHEMA's infrastructure is being set up separately; until it
exists a value stays unset or a placeholder. The rule is in `AGENTS.md` and `CLAUDE.md`.

Removed from the code and config the same day:
- the customer-care ElevenLabs IDs: the cloned "Nanpan" voice (persona and `NANPAN_VOICE_ID`), the
  remapping of five old dictionary ids to its pronunciation dictionary (the dictionary now comes only
  from `ELEVENLABS_PRONUNCIATION_DICT_ID` / `_VER_ID`, and the export and review tools no longer
  fall back to it), and the agent id `scripts/setup-plaschema.js` printed;
- its PBX host, IP and extension and its toll-free number from `infra/sip-bridge/bridge.env.example`
  (now blank; `render.sh` refuses to run until PLASCHEMA's are filled in);
- its domain and server paths from the deploy kits (`/opt/plaschema`, `helpline.example.gov.ng` as
  a placeholder) and the MTN server's address from `deploy/vps/README.md`;
- the keep-warm workflow's schedule (it pinged whatever `API_BASE_URL` named every 30 minutes); like
  the production monitor, it now runs only by hand until PLASCHEMA's address is set.

Render and Supabase removed (3 Dec 2026): `render.yaml`, the Supabase migration and storage
scripts (`migrate-from-supabase.sh` in both kits, `migrate.env.example`, `copy-supabase-storage.js`,
`ensure-storage-buckets.js` and `npm run storage:buckets`, the three `supabase-*.sql` files), and
the API's Supabase storage driver. Files now live only on the server's disk (`STORAGE_DIR`), and the
health check tests that disk. The env-accounting test reads `deploy/single-server/server.env.example`
(and `docker-compose.yml`) instead of `render.yaml`; the optional variables are listed, commented,
at the end of that template.

The customer-care project's own documents were removed on 3 Dec 2026: `docs/reliability/`,
`docs/HANDOFF.md` and `PRODUCTION_SIGNOFF.md` (its MTN server, Alphatech line, numbers, and Render
and Supabase history). The test fixtures that used the State line's number `+2348000000456` now use
`+2340000000001`, which cannot be a real Nigerian number. `AGENTS.md` and `infra/sip-bridge/README.md`
no longer name the State line, its toll-free number or its ElevenLabs agent; the bridge README now
describes PLASCHEMA's own (not yet set up) line. The bridge config still uses the inherited
`ALPHATECH_*` / `alphatech-reg` names, which work for any PBX.
PLASCHEMA needs its own host, domain, PBX line, phone number and WhatsApp number before any deploy.

## Facts PLASCHEMA must confirm

The full checklist to send PLASCHEMA, with the assistant's current wording and the lines that look
wrong, is `docs/PLASCHEMA_CONFIRMATION_CHECKLIST.md`.

The assistant answers only from the knowledge index, so these must be correct before launch:

- Helpline number (the existing material says `0700-700-1111`, 24/7) and whether the AI answers it
- Premiums: informal sector ₦12,000 per person per year, ₦50,000 per family of 6; formal sector 5%
  of basic salary (1.75% employee, 3.25% employer)
- Plans offered (Formal, Informal, BHCPF, Equity, TISHIP) and who is eligible for each
- Covered services, drug cost-sharing (10%), referral rules
- Accredited facility list by LGA (the material says 400+)
- Office address, hours (Mon–Fri 8:00–16:00), emails, enrolment portal (`enrollments.plaschema.app`)
- Complaint escalation path and turnaround times
- Assistant name ("Sarah"), languages, and the hosting, telephony and WhatsApp providers
