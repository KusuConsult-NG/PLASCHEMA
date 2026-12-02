# Retargeting the fork to PLASCHEMA

This repository started as a copy of the Plateau State Government Citizen Contact Centre
(`KusuConsult-NG/customer-assistant@1cad67d`). The client is **PLASCHEMA**, the Plateau State
Contributory Healthcare Management Agency, not the State Government. This file lists what is
still state-government-specific and the order in which it is being changed.

## Done

- `CLAUDE.md`, `AGENTS.md`: identity is the PLASCHEMA Helpline. State-only invariants (Governor
  greeting, 58 MDAs, 545 projects, 200 personas) are removed or marked as inherited.
- `.github/workflows/production-monitor.yml` and `keep-warm.yml`: the schedules are off and the
  fallback URL `contact.plateaustate.gov.ng` is removed. Before this, the fork would have pinged
  the State's live server every 5 and 30 minutes and opened alert issues in this repository. Set
  the `API_BASE_URL` repository variable and restore the schedules once PLASCHEMA is deployed.
- `scripts/setup-plaschema.js`: now the primary setup script (it still writes only after a report
  and `--apply`, and refuses a non-local database unless told otherwise).
- The Jest cache that was committed upstream (`apps/api/.jest-cache`) is not copied, and is ignored.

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
- `isPlaschemaOrg()` separates PLASCHEMA from the State: PLASCHEMA keeps enrolment and appointment
  booking, gets every tool on the local line, and answers as Sarah (`personaFor()`).
- The knowledge rule, the Hausa vocabulary rule, the NDPA notice ("enrollee support system") and the
  pre-rendered script lines follow the new script.
- `scripts/setup-plaschema.js`: the persona no longer contradicts the script (it had said Hausa
  could not be spoken, used "let me look that up", promised live transfers and logged complaints
  before the read-back). The greeting now carries the NDPA notice.
- The State's recorded Hausa welcome (`data/voice-assets/hausa/welcome.wav`) is removed: it named the
  State line. Until PLASCHEMA records its own, the Hausa welcome is synthesised.

Still to do before any live call:

- **Real-model check.** `AGENTS.md` requires `conversation-check.js` and the call replay against the
  real model before a script change goes live. CI uses a fake model. The scenarios in
  `apps/api/src/voice-local/conversation-check.ts` and the cases in `data/voice-replay-cases.json` are
  State calls and need PLASCHEMA ones (enrolment, facility search, illegal charge, drugs out of stock).
- **Native-speaker review** of the Hausa and Pidgin lines in `helpline.ts`.
- **Remove the State-only code paths** that PLASCHEMA no longer reaches: the Governor greeting
  (`<governor>`, `StaticGovernorAudio`, `data/voice-assets/governor/`), the 100-name rotation
  (`PLATEAU_MALE_NAMES`, `plateau-name-rotation.ts`), `CONTACT_CENTRE_TOOLS`, and the State fixtures in
  the tests that cover them.
- The `create-ticket` back end still classifies and routes by State sector and MDA
  (`routedToMda`, `caseClassFor`). PLASCHEMA complaints arrive as `Healthcare`; routing them to
  PLASCHEMA's own teams (quality assurance, enrolment) is a follow-up.

### 2. Knowledge and seed data

| Where | What |
|---|---|
| `data/mda-knowledge/` (65 files), `data/plateau-mdas*.json`, `data/verified-leadership.json` | Knowledge of every State ministry, department and agency, its leadership and the Governor's projects. |
| `scripts/seed-plateau-mdas.js`, `seed-state-faqs.js`, `build-mda-knowledge.js`, `enrich-mda-projects.js`, `apply-verified-leadership.js`, `fix-stale-leadership.js`, `update-state-info-center.js` (and the `mdas:seed`, `faqs:seed` npm scripts) | The scripts that load that data. |
| `data/voice-replay-cases.json` | Replay cases are real State contact-centre calls. PLASCHEMA needs its own cases once it takes calls. |

**Plan:** the PLASCHEMA knowledge base is `scripts/plaschema-knowledge-base/` (5 files) plus the
FAQs in `setup-plaschema.js`. Its facts must be checked against `plaschema.pl.gov.ng` and by PLASCHEMA
staff before going live (premiums, covered services, office hours, facility list). Then remove the
State data and scripts and their tests.

### 3. Dashboard (`apps/web`)

Pages such as `budget`, `cases`, `analytics`, `knowledge`, `login`, `register` and the home page
use State-government wording or features (the State budget, MDA routing). Rebrand to PLASCHEMA and
remove the State-only pages.

### 4. Deployment

`deploy/`, `infra/sip-bridge/`, `kubernetes/`, `render.yaml`, `docker-compose.yml` and
`scripts/monitor/` describe the State's production server (MTN Cloud VPS, AlphaTech trunk
`+2348000000456`, `contact.plateaustate.gov.ng`). PLASCHEMA needs its own host, domain, phone number
and WhatsApp number. Nothing here should be deployed until those are decided.

## Facts PLASCHEMA must confirm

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
