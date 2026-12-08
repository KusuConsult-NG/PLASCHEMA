# Live Test Call Checklist — PLASCHEMA P9 Enrolment Flow

Use this checklist once PLASCHEMA's telephony credentials (PBX/SIP trunk + helpline number) are in place to verify end-to-end phone enrolment (P9) against the live stack.

## 1. Pre-flight Verification (Before Dialing)

Run the preflight checker (it never prints secret values):

```bash
npm run plaschema:live-call-check
```

Confirm each integration's expected mode:

- [ ] **Voice LLM (`OPENAI_API_KEY`, `LOCAL_VOICE_LLM_MODEL`)**: `LIVE`
- [ ] **Speech-to-Text (`DEEPGRAM_API_KEY`)** & **TTS (`SPITCH_API_KEY`)**: `LIVE`
- [ ] **Telephony (`LOCAL_VOICE_PIPELINE=1`, `LOCAL_VOICE_SECRET`, `infra/sip-bridge/bridge.env`)**: `LIVE` and Asterisk registered (`asterisk -rx "pjsip show registrations"`)
- [ ] **PLASCHEMA Enrolment API (`PLASCHEMA_ENROLMENT_API_URL` + `PLASCHEMA_ENROLMENT_API_KEY`, or `PLASCHEMA_ENROLMENT_ADAPTER=mock` in staging)**: `LIVE` (or explicitly verify fallback behaviour when unset)
- [ ] **Payment Provider (`PAYSTACK_SECRET_KEY` + webhook pointing to `POST https://<DOMAIN>/api/webhooks/paystack`, or `PAYMENT_PROVIDER=mock` in staging)**: `LIVE`
- [ ] **Photo Link Delivery**:
  - Active `WhatsAppConfig` in DB → Sarah must say **"WhatsApp link"**
  - No WhatsApp number yet, Twilio SMS env set (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`) → Sarah must say **"SMS link"**
  - Neither configured → Sarah must **never** promise a WhatsApp or SMS link

## 2. Real-Model Integration Test (No Phone Call Needed)

Run P9 and P9-full against the real configured LLM before dialing:

```bash
npm run plaschema:live-call-check -- --real-model
```

Or run the database-backed conversation check filtered to P9:

```bash
npm --workspace=@ace/api run build
node apps/api/dist/voice-local/conversation-check.js plaschema 1 --scenario P9
```

- [ ] `P9` passes (searches knowledge index for premium, asks one question at a time, reads back caller name, does not call `register-enrollee` early)
- [ ] `P9-full` passes across `SMS`, `WHATSAPP`, and `NONE` photo-link channels

## 3. Live Phone Call Script (P9 End-to-End)

Dial PLASCHEMA's helpline from a Nigerian mobile number (or test handset) and check off each step:

1. **Opening & NDPA Notice**
   - [ ] Sarah greets as the PLASCHEMA Helpline, plays the NDPA recording disclosure, and asks language preference (`English, Hausa, or Pidgin?`).
2. **Choose Language & Ask Premium**
   - [ ] Say: *"English."* → *"Hello, I want to enrol for PLASCHEMA. How much does the informal sector plan cost?"*
   - [ ] Confirm Sarah answers from the knowledge index (`₦12,000` individual / `₦50,000` family of 6) and asks **one** question at a time.
3. **Provide All 6 Mandatory Fields One at a Time**
   - [ ] Full name (confirm read-back)
   - [ ] Age or date of birth
   - [ ] Residential address
   - [ ] Plateau State LGA (e.g. *Jos South*)
   - [ ] Plan type (e.g. *Informal Sector Plan, individual*)
   - [ ] Accredited facility in that LGA
   - [ ] Confirm Sarah never calls `register-enrollee` early and never files a complaint ticket.
4. **Registration Confirmation & Channel-Aware Link Promise**
   - [ ] If Enrolment API is live: Sarah reads back the official PLASCHEMA enrollee ID and current cover status.
   - [ ] If Enrolment API is unset/down: Sarah gives the local reference ID and states honestly that staff will complete registration.
   - [ ] Sarah states **"WhatsApp link"** ONLY if WhatsApp Cloud API delivered it, **"SMS link"** ONLY if SMS fallback delivered it, and promises **no link** if neither is configured.

## 4. Post-Call Verification (Photo Upload, Paystack & Enrolment Activation)

- [ ] **Signed Photo Upload Link**: Open the received WhatsApp/SMS URL (`/selfie/<token>?exp=...&sig=...`), confirm it loads the camera screen, test that modifying `sig` or `exp` is rejected, then upload a test selfie.
- [ ] **Paystack Payment Link & Webhook**:
  - [ ] Complete checkout via the Paystack link (test card in Paystack test mode).
  - [ ] Confirm `POST /api/webhooks/paystack` returns `200` (with valid `X-Paystack-Signature`).
  - [ ] Or verify via `GET /api/payments/status/<reference>` / `GET /api/public/payments/verify/<reference>`.
  - [ ] Confirm the Contact's `metadata.paymentStatus` transitioned automatically from `PENDING` → `PAID`.
  - [ ] Confirm enrolment finalization ran (`enrolled-active` tag + `policyId` when Enrolment API is live, or `payment-verified` + `PAID_PENDING_SYNC` when in fallback mode).
- [ ] **Live Status Check (P5)**: Call back and ask *"Can you check whether my PLASCHEMA enrolment is active?"*:
  - [ ] With Enrolment API live: Sarah calls `check-enrolment-status` and reports the real enrollee ID, status, and facility.
  - [ ] With Enrolment API unset: Sarah says honestly she cannot see enrolment records and offers a desk-officer callback.
- [ ] **Clean up test data** or tag the test contact in Enrollees & Contacts once verified.
