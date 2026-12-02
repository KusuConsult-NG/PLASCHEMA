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

### 1. What the assistant says (highest priority)

| Where | What |
|---|---|
| `apps/api/src/agent-tools/agent-tool-catalog.ts` | The phone script (PHASE 1–10) is the State contact centre's: sector questions for infrastructure, education and public administration, `targetMda` routing, "how may the Plateau State Government assist you", security numbers (OPEP, Operation Rainbow, Police, Fire, SEMA), "plateaustate.gov.ng for the latest updates". `isPlateauStateOrg()` treats `slug: 'plaschema'` as the State contact centre and strips the enrolment/appointment section. That is the opposite of what PLASCHEMA needs. |
| `apps/api/src/voice-local/voice-session.ts`, `prerender.ts`, `queue-sounds.ts`, `voice-samples.ts`, `pronunciation-takes.ts`, `agent-tools/spoken-replies.ts`, `agent-tools.service.ts` | Hard-coded "Thank you for calling the Plateau State Government Citizen Contact Centre" farewells, queue messages and report read-backs. |
| `apps/api/src/voice-local/call-setup.ts`, `local-voice.service.ts`, `tts.ts`, `prerender.ts` | Governor greeting (`<governor>`, `StaticGovernorAudio`, `data/voice-assets/governor/`). |
| `agent-tool-catalog.ts` (`pickPlateauMaleName`, 100 Plateau names) | The rotating agent name of the State line. PLASCHEMA's persona in `setup-plaschema.js` is "Sarah". |

About 25 test files in `apps/api/test/` assert the State wording (for example
`state-script-wording.spec.ts`, `voice-local-governor-takes.spec.ts`, `plateau-name-rotation.spec.ts`).
They change in the same pull requests as the code they cover. They are not deleted to get a green build.

**Plan:** put the helpline name, farewell and queue lines in one place, read from the organization.
Then replace the PHASE script with PLASCHEMA flows: enrol, check status, find a facility,
complain about a facility (refused care, illegal charges, drugs out of stock), lost card, and
plan and benefit questions. Keep the enrolment and appointment tools for PLASCHEMA. Remove the
Governor greeting. Per `AGENTS.md`, every voice-script change is checked against the real model
with `conversation-check.js` and the call replay before it is deployed.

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
