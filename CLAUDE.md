# CLAUDE.md — Engineering & Operational Rules

This project is the **PLASCHEMA Helpline**: the AI customer assistant (voice and WhatsApp) for the
**Plateau State Contributory Healthcare Management Agency** (`https://plaschema.pl.gov.ng`, helpline
`0700-700-1111` or `0700-257-4222`, email `info@plaschema.pl.gov.ng`).

It serves PLASCHEMA's **enrollees and prospective enrollees**: enrolment, plans and premiums,
accredited facilities, ID cards, status checks, and complaints about facilities. It is **not** the
Plateau State Government Citizen Contact Centre (`contact.plateaustate.gov.ng`). This repository was
forked from that platform (`KusuConsult-NG/customer-assistant@1cad67d`), and some state-government
code, data and wording is still being removed. `docs/PLASCHEMA_RETARGET_PLAN.md` tracks what is left.

Read and obey **`AGENTS.md`** in full before making any code, infrastructure, or documentation change.

## Quick Mandatory Checklist Before Every Change

- [ ] **Scope:** Answer health-insurance questions for PLASCHEMA only. Never add state-government content (MDAs, the Governor, state projects, budget) to the assistant's knowledge or prompts. Refer callers with non-PLASCHEMA matters elsewhere instead of answering them.
- [ ] **Branch isolation:** Work on a dedicated branch; never push untested edits directly to `main`.
- [ ] **Separate infrastructure:** Never use the customer-care project's resources (its servers, domain, database, keys, ElevenLabs agents, voices or dictionaries, phone numbers, SIP trunk, WhatsApp line). PLASCHEMA's infrastructure is set up separately; leave a value unset until PLASCHEMA's own exists.
- [ ] **No banned providers:** Never introduce Microsoft Azure, Africa's Talking, DigitalOcean, Render, or Supabase (inherited rule; confirm with the owner before relaxing it).
- [ ] **Enrollee privacy:** Health and enrolment data is sensitive personal data under the NDPA. Never log, cache or commit enrollee names, NINs, enrollee IDs, phone numbers or medical details. `isCacheable()` in `voice-local/tts.ts` must keep personalised text out of `tts-cache`.
- [ ] **Official facts:** change a price, plan, phone number, email or opening hour only in its record (`data/plaschema-official-facts.json`), always with a source, then the copies `npm run facts:check` names. See `AGENTS.md`, "Official facts".
- [ ] **Every answer at once:** all of the answers in one reply; more than 15 are summed up with ten and one narrowing question. Never "Shall I continue?". One rule, in `agent-tools/full-answers.ts` only.
- [ ] **Grounded answers only:** Plans, premiums, covered services and facility lists come from the PLASCHEMA knowledge index (`scripts/plaschema-knowledge-base/`), never from the model's memory. If the index has nothing, say so and offer a callback.
- [ ] **Protect voice invariants:** call ceiling, Spitch punctuation stripping, `SpitchTts` semaphore and circuit breaker, filler rule (see `AGENTS.md` §2).
- [ ] **Protect Docker builds & secrets:** Never commit `server.env`, `bridge.env`, or credentials.
- [ ] **Model changes:** never change `LOCAL_VOICE_LLM_MODEL` / `LLM_BASE_URL` / the model key without running `conversation-check.js` against the real model.
- [ ] **Caller details (24 Dec 2026):** a name, a place or a phone number is saved as heard and NEVER read back, confirmed or spelled. "Where are you calling from?" is one question, word for word. Callbacks go to the number they are calling from, never read out. The promise is within 48 hours, at most two tries each, on PLASCHEMA's own line only; staff correct mistakes on `/call-review`. A woman is "ma", never "madam". See `AGENTS.md` §2.
- [ ] **Staff accounts (24 Dec 2026):** by invitation only; `PUBLIC_SIGNUP=on` is for the first account on an empty server and the test tools, never production. No list of cases or members may carry a password hash (`audit-access.spec.ts`).
- [ ] **Verify before claiming done:** Run `npm --workspace=@ace/api run build` and the Jest suites, and confirm green CI before recommending deployment or live test calls.
- [ ] **Honest reporting:** Never fabricate test outputs, figures, premiums, facility lists or vendor claims. Separate what was verified from what PLASCHEMA must confirm.
