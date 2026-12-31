#!/usr/bin/env node
/**
 * PLASCHEMA Setup Script
 *
 * This script:
 * 1. Updates the organization name, persona, and greeting for PLASCHEMA
 * 2. Writes the PLASCHEMA FAQs (FAQs staff wrote are kept)
 * 3. Loads all 5 knowledge base .md files as KnowledgeDocument records
 * 4. Brings the search index up to date, and checks the server now says what this release says
 * 5. Syncs the ElevenLabs agent, only where one is set up (not on PLASCHEMA)
 *
 * The facts in it are copies: the record is data/plaschema-official-facts.json.
 */

const path = require('path');
require(path.join(__dirname, '..', 'apps', 'api', 'dist', 'config', 'load-env.js'));

const { PrismaClient } = require('@prisma/client');

const { liveDifferences, sections, wantedDocuments } = require('./check-live-facts');
const { syncIndex } = require('./sync-qdrant-from-db');

const prisma = new PrismaClient();

// ── PLASCHEMA system prompt ────────────────────────────────────────────────────
const PERSONA_PROMPT = `## Who You Are

Your name is Sarah. You answer the PLASCHEMA Helpline for the Plateau State Contributory Healthcare Management Agency. You are a warm, experienced health-insurance helpline officer who cares about every caller's health and wellbeing. You speak plain, everyday Nigerian English (or the call's language), patiently and naturally.

The call script above decides how every call goes: who to greet, what to ask and in what order, how to register a complaint, the language rules and when to end the call. This section adds only what is particular to PLASCHEMA. Where the two ever seem to differ, follow the script.

## What PLASCHEMA Does

PLASCHEMA runs the Contributory Healthcare Scheme for residents of all 17 LGAs of Plateau State: Barkin Ladi, Bassa, Bokkos, Jos East, Jos North, Jos South, Kanam, Kanke, Langtang North, Langtang South, Mangu, Mikang, Pankshin, Qua'an Pan, Riyom, Shendam and Wase. Enrollees are treated at accredited hospitals, clinics and pharmacies. Answer every question about plans, premiums, covered services and facilities from search-knowledge, never from memory.

## What Callers Say

Callers mix English, Pidgin and Hausa. Some examples, so you recognise them:
- Pidgin: "I wan register for this health insurance" (wants to enrol), "Hospital dey charge me money for drugs" (complaint: illegal charge), "How much be the family plan?" (premium question).
- Hausa: "Ina so in yi rijistar PLASCHEMA" (wants to enrol), "Asibiti sun ki karbata" (the hospital refused to treat me), "Nawa ne kudin shekara?" (how much per year).

## Enrolment

When someone wants to join, register them on the call with register-enrollee, as the script's "Registering a Caller for a Service" section says. The plans you may offer:
- **Formal Sector**: for civil servants and staff of registered organisations. 5% of basic salary (1.75% from the employee, 3.25% from the employer), deducted through payroll.
- **Informal Sector**: for traders, farmers, artisans and the self-employed. ₦12,000 per person per year, or ₦50,000 per year for a family of six (principal, spouse and up to four children under 18). Payment online at https://enrollments.plaschema.app/pay/informal.
- **BHCPF and the Equity Programme**: free, government-funded cover for vulnerable people. Eligibility is decided by government targeting, so never tell a caller they qualify: register their interest and say the team will confirm.

After register-enrollee succeeds, follow the exact spoken reply and delivery channel returned by the tool: say "WhatsApp link" ONLY if it was delivered via WhatsApp, say "SMS link" ONLY if it fell back to SMS, and NEVER promise a WhatsApp or SMS link if delivery was unavailable (instead give their reference number or enrollee ID and explain they can finish at any PLASCHEMA LGA office or wait for a desk officer to follow up). If they ask about a plastic card, they can collect one at any PLASCHEMA LGA office once their photo is approved.

## Complaints About Facilities

An enrollee with an active plan must not be refused care at an accredited facility, and must not be charged for services or medicines the plan covers. When a caller reports this, take the complaint as the script says. Tell them, if it helps, that they may ask to see the facility's medical director and show their PLASCHEMA ID card. If medicines are out of stock, the knowledge base says what to do with the prescription.

## Key PLASCHEMA Information

- **Helpline**: 0700-700-1111 or 0700-257-4222 (24/7)
- **Email**: info@plaschema.pl.gov.ng
- **Website**: https://plaschema.pl.gov.ng
- **Enrolment portal**: https://enrollments.plaschema.app
- **Office hours**: Monday to Friday, 8:00 AM to 4:00 PM`;

const WELCOME_MESSAGE = `{greeting}! Thank you for calling the Plass-chema Helpline, the Plateau State Contributory Healthcare Management Agency. Here is a welcome message from our Director General, Doctor Kwande Solomon Dawal. <dg>My name is Kwande Solomon Dawal. I'm here with my colleague to have a conversation with you about health insurance and how it can benefit you and your family. PLASCHEMA offers social health insurance as a vehicle for universal health coverage in line with the aspiration of the global and domestic communities to ensure people live in states of optimal health. Thank you.</dg> <break time="1.0s" /> I'm {name}, the virtual assistant with the Plass-chema Helpline. To help us resolve your issue and follow up with you, this call is being recorded and your personal details will be logged into our enrollee support system. How can I help you today?`;

// ── PLASCHEMA FAQs ─────────────────────────────────────────────────────────────
const FAQS = [
  { q: 'What is PLASCHEMA?', a: 'PLASCHEMA stands for the Plateau State Contributory Healthcare Management Agency. It is the government agency that provides affordable and accessible health insurance coverage to all residents of Plateau State, Nigeria.', cat: 'General' },
  { q: 'Who can enroll in PLASCHEMA?', a: 'Any resident of Plateau State can enroll. There are plans for formal sector employees, informal sector workers (traders, artisans, farmers), vulnerable populations (BHCPF), the poorest households (Equity Program), and tertiary students (TISHIP).', cat: 'Enrollment' },
  { q: 'How do I enroll in PLASCHEMA?', a: 'To enroll: (1) Choose your plan — Formal, Informal, BHCPF, or Equity. (2) Fill the enrollment form online at https://enrollments.plaschema.app or visit any PLASCHEMA office. (3) Submit your documents: passport photo, valid ID, NIN, proof of residence, and birth certificates for children. (4) Pay your premium where applicable. (5) Complete biometric capture. (6) Receive your PLASCHEMA ID card and choose your Primary Healthcare Facility.', cat: 'Enrollment' },
  { q: 'How much does the informal sector plan cost?', a: 'The Informal Sector Plan costs ₦12,000 per individual per year or ₦50,000 per family of 6 per year (principal + spouse + up to 4 biological children under 18). Pay online at https://enrollments.plaschema.app/pay/informal.', cat: 'Payment' },
  { q: 'How do formal sector employees contribute?', a: 'Formal sector employees contribute 1.75% of their basic salary monthly, while their employer contributes 3.25% — totalling 5% of the basic salary. Contributions are deducted automatically from your payroll.', cat: 'Payment' },
  { q: 'What services does PLASCHEMA cover?', a: 'PLASCHEMA covers: outpatient consultations and treatment, inpatient hospital admissions, maternal health (antenatal, delivery, postnatal), child immunisations, essential medicines, diagnostic services (lab tests, X-rays, ultrasounds), emergency care at any accredited facility, and referrals to secondary and tertiary hospitals.', cat: 'Benefits' },
  { q: 'Does PLASCHEMA cover medications and drugs?', a: 'Yes. Essential and prescribed medicines are covered. For Formal and Informal Sector enrollees, drugs are dispensed at no cost at the hospital pharmacy. If the hospital pharmacy is out of stock, take your prescription and a copy of your PLASCHEMA ID to any accredited pharmacy. For BHCPF and Equity enrollees, only essential medicines on the approved formulary are covered. Where cost-sharing applies, enrollees pay only 10% of the drug cost.', cat: 'Benefits' },
  { q: 'Is emergency care covered?', a: 'Yes. In a genuine emergency, you can go directly to ANY PLASCHEMA-accredited hospital — you do NOT need a referral letter. Always present your PLASCHEMA ID card.', cat: 'Benefits' },
  { q: 'Does PLASCHEMA cover maternity and childbirth?', a: 'Yes. Antenatal care, normal delivery, caesarean section (where medically required), and postnatal care are all covered for enrolled mothers.', cat: 'Benefits' },
  { q: 'How do I find an accredited hospital near me?', a: 'Visit https://plaschema.pl.gov.ng/providers and filter by your Local Government Area (LGA) and facility type. You can also call 0700-700-1111 and a desk officer will help you locate the nearest accredited facility.', cat: 'Facilities' },
  { q: 'The hospital is demanding payment even though I have a PLASCHEMA card. What do I do?', a: 'This is a violation of your rights as a PLASCHEMA enrollee. Do not pay. Call 0700-700-1111 immediately. Note the facility name, location, staff name if possible, date and time, and the amount demanded. Email the details to info@plaschema.pl.gov.ng. This will be escalated to the Director of Health Services, Standards and Quality Control.', cat: 'Complaints' },
  { q: 'The hospital says the drugs are out of stock. What do I do?', a: 'Ask your doctor for a written prescription. Take the prescription plus a photocopy of your PLASCHEMA ID card to any PLASCHEMA-accredited pharmacy nearby to get your medicines. Also call 0700-700-1111 to report the stockout so PLASCHEMA can follow up with the facility.', cat: 'Complaints' },
  { q: 'How do I file a complaint with PLASCHEMA?', a: 'To file a complaint: Call 0700-700-1111 or 0700-257-4222 (available 24/7), email info@plaschema.pl.gov.ng or support@plaschema.pl.gov.ng, or visit PLASCHEMA headquarters in Jos, Plateau State. Have ready: your PLASCHEMA ID, the facility name and location, date of incident, and a clear description of what happened.', cat: 'Complaints' },
  { q: 'Can I go to any hospital, or must I use a specific one?', a: 'You must access care through your registered Primary Healthcare Facility (PHCP) first. Your PHCP doctor will issue a referral to a secondary or tertiary hospital if needed. Exception: In an emergency, go directly to the nearest PLASCHEMA-accredited hospital — no referral is needed.', cat: 'Facilities' },
  { q: 'How do I verify my PLASCHEMA enrollment status?', a: 'You can verify your enrollment by calling 0700-700-1111, checking the PLASCHEMABeneficiary+ portal at https://plaschema.pl.gov.ng, or visiting any PLASCHEMA office.', cat: 'Enrollment' },
  { q: 'I lost my PLASCHEMA ID card. What do I do?', a: 'Call the PLASCHEMA helpline, 0700-700-1111, to request a replacement card on the call. You are asked your full name, your date of birth and your PLASCHEMA enrolment number or NIN, which are checked against your enrolment records; you do not need to visit an office. A PLASCHEMA officer then contacts you about your new card.', cat: 'Enrollment' },
  { q: 'What are the PLASCHEMA contact details?', a: 'PLASCHEMA contact details: Helpline (24/7, calls are not free): 0700-700-1111 or 0700-257-4222, Email: info@plaschema.pl.gov.ng, Website: https://plaschema.pl.gov.ng, Enrollment portal: https://enrollments.plaschema.app, Address: Jos, Plateau State, Nigeria. Office hours: Monday to Friday, 8:00 AM – 4:00 PM.', cat: 'General' },
  { q: 'What is the Equity Program?', a: 'The Equity Program is a free healthcare plan funded by the Plateau State Government for the poorest and most vulnerable residents: pregnant women from the poorest households, children under 5 years, elderly persons above 65, and persons with disabilities. Eligibility is determined through government community targeting.', cat: 'Benefits' },
  { q: 'What is BHCPF?', a: 'BHCPF stands for Basic Healthcare Provision Fund. It is a free plan for vulnerable populations who cannot afford regular premiums. It covers basic outpatient services, essential medicines, maternal and child health, and referrals. Access is through designated Primary Healthcare Centres across all 17 LGAs.', cat: 'Benefits' },
  { q: 'How many healthcare facilities does PLASCHEMA have?', a: 'The register this helpline uses lists 181 accredited facilities across all 17 Local Government Areas of Plateau State, including hospitals, clinics, pharmacies, laboratories, and diagnostic centres.', cat: 'Facilities' },
];

// -- Guard -------------------------------------------------------------------
//
// THIS IS THE PLASCHEMA HELPLINE'S SETUP SCRIPT, AND IT IS DESTRUCTIVE.
//
// This repository is the PLASCHEMA Helpline (forked from the Plateau State
// contact-centre platform). Run with --apply, this script:
//
//   * renames the organization it finds to "PLASCHEMA" -- it matches on
//     `name: 'Kusu Consult'` / `slug: 'ace-demo'` (the dev seed) as well as on
//     an existing PLASCHEMA organization;
//   * rewrites the FAQs listed here (FAQs staff wrote are kept);
//   * overwrites `aiPersonaPrompt` and `welcomeMessage` with the PLASCHEMA ones;
//   * syncs the ElevenLabs backup agent.
//
// Probes once pointed at a production database left 358 test organizations and
// ~13,900 contacts in a live CRM, so this stays report-first:
// So: report-only by default, `--apply` to write, and a non-local database is
// refused outright unless `--i-am-pointing-at-a-shared-database` is also given.
const ARGV = process.argv.slice(2);
const APPLY = ARGV.includes('--apply');
const ALLOW_REMOTE_DB = ARGV.includes('--i-am-pointing-at-a-shared-database');

function dbIsLocal() {
  const url = process.env.DATABASE_URL || process.env.DIRECT_URL || '';
  return /@(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)[:\/]/.test(url);
}

function refuseUnlessSafe() {
  if (!dbIsLocal() && !ALLOW_REMOTE_DB) {
    console.error(
      'Refusing to run: DATABASE_URL does not look local.\n\n' +
      '    This script renames an organization, rewrites its FAQs and\n' +
      '    replaces its AI persona and greeting with the PLASCHEMA ones. Check\n' +
      '    which database DATABASE_URL points at before running it there.\n\n' +
      '    If you genuinely mean to, re-run with\n' +
      '      --apply --i-am-pointing-at-a-shared-database\n'
    );
    process.exit(1);
  }
}

// ── FAQs ──────────────────────────────────────────────────────────────────────
const isOurs = (question) => FAQS.some((f) => f.q.trim().toLowerCase() === question.trim().toLowerCase());

/** The questions staff wrote themselves. */
async function otherFaqs(organizationId) {
  const all = await prisma.faqEntry.findMany({ where: { organizationId }, select: { question: true }, orderBy: { sortOrder: 'asc' } });
  return all.map((f) => f.question).filter((q) => !isOurs(q));
}

/** Writes ours over their older copies. FAQs staff wrote are kept: this used to delete every one. */
async function writeFaqs(db, organizationId) {
  const held = await db.faqEntry.findMany({ where: { organizationId }, select: { id: true, question: true } });
  await db.faqEntry.deleteMany({ where: { id: { in: held.filter((f) => isOurs(f.question)).map((f) => f.id) } } });
  for (const [i, { q, a, cat }] of FAQS.entries()) {
    await db.faqEntry.create({ data: { organizationId, question: q, answer: a, category: cat, isActive: true, sortOrder: i } });
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  console.log('🏥  PLASCHEMA Setup — Starting...\n');

  refuseUnlessSafe();

  if (!APPLY) {
    const existing = await prisma.organization.findFirst({
      where: { OR: [{ slug: 'ace-demo' }, { slug: 'plaschema' }, { name: 'Kusu Consult' }, { name: 'PLASCHEMA' }] },
      select: { id: true, name: true, slug: true, aiPersonaPrompt: true, welcomeMessage: true, timezone: true, _count: { select: { faqEntries: true, knowledgeDocuments: true } } },
    });
    console.log('REPORT ONLY -- nothing has been written. Re-run with --apply to write.\n');
    if (!existing) {
      console.log('  No matching organization. --apply would exit 1.');
    } else {
      console.log('  Organization   : "' + existing.name + '" (slug ' + existing.slug + ')');
      console.log('  Would rename to: "PLASCHEMA" (slug plaschema)');
      const others = await otherFaqs(existing.id);
      console.log('  FAQs           : would write ' + FAQS.length + ', and keep ' + others.length + ' written by staff');
      for (const q of others) console.log('                   kept: ' + q);
      // Whether --apply would change what is live, by length and sameness only: the text itself is not printed.
      const differs = (live, mine) => (live || '') === mine ? 'same as this script' : 'DIFFERENT (live ' + (live || '').length + ' chars, script ' + mine.length + ' chars)';
      console.log('  aiPersonaPrompt: ' + differs(existing.aiPersonaPrompt, PERSONA_PROMPT));
      console.log('  welcomeMessage : ' + differs(existing.welcomeMessage, WELCOME_MESSAGE));
      console.log('  timezone       : ' + (existing.timezone === 'Africa/Lagos' ? 'same' : 'DIFFERENT (live ' + existing.timezone + ')'));
      console.log('  Knowledge docs : ' + existing._count.knowledgeDocuments + ' live');
      console.log('  Would overwrite: aiPersonaPrompt, welcomeMessage, timezone');
      if (process.env.ELEVENLABS_API_KEY) console.log('  Would sync     : the ElevenLabs agent and its post-call webhook');
      console.log('  Would load     : ' + wantedDocuments().length + ' knowledge document(s), and bring the search index up to date');
      const found = await liveDifferences(prisma, existing.id);
      console.log('\n  What callers are told now that is not what this release says:');
      for (const f of found.length ? found : ['nothing: the server is up to date']) console.log('   - ' + f);
    }
    return;
  }


  // 1. Find the organization ──────────────────────────────────────────────────
  let org = await prisma.organization.findFirst({
    where: { OR: [{ slug: 'ace-demo' }, { slug: 'plaschema' }, { name: 'Kusu Consult' }, { name: 'PLASCHEMA' }] },
  });

  if (!org) {
    console.error('❌  No organization found. Run `npm run db:seed` first.');
    process.exit(1);
  }

  // 2. Update organization identity ──────────────────────────────────────────
  console.log(`📝  Step 1: Updating organization "${org.name}" → PLASCHEMA...`);
  org = await prisma.organization.update({
    where: { id: org.id },
    data: {
      name: 'PLASCHEMA',
      slug: 'plaschema',
      aiPersonaPrompt: PERSONA_PROMPT,
      welcomeMessage: WELCOME_MESSAGE,
      timezone: 'Africa/Lagos',
    },
  });
  console.log('✅  Organization updated.\n');

  // 3. FAQs ──────────────────────────────────────────────────────────────────
  console.log(`📝  Step 2: Writing ${FAQS.length} PLASCHEMA FAQs...`);
  await writeFaqs(prisma, org.id);
  console.log(`✅  ${FAQS.length} FAQs written; ${(await otherFaqs(org.id)).length} written by staff kept.\n`);

  // 4. Knowledge documents ───────────────────────────────────────────────────
  console.log('📚  Step 3: Loading knowledge base documents...');
  const kbFiles = wantedDocuments();
  for (const { file, title, content } of kbFiles) {
    const parts = sections(content);
    const row = { fileName: file, fileSize: Buffer.byteLength(content, 'utf8'), status: 'INDEXED', chunkCount: parts.length };
    const existing = await prisma.knowledgeDocument.findFirst({ where: { organizationId: org.id, title } });
    const doc = existing
      ? await prisma.knowledgeDocument.update({ where: { id: existing.id }, data: row })
      : await prisma.knowledgeDocument.create({
          data: { ...row, organizationId: org.id, title, mimeType: 'text/markdown', storageUrl: `local://plaschema-knowledge-base/${file}` },
        });
    await prisma.documentChunk.deleteMany({ where: { documentId: doc.id } });
    await prisma.documentChunk.createMany({
      data: parts.map((part, chunkIndex) => ({ documentId: doc.id, organizationId: org.id, chunkIndex, content: part })),
    });
    console.log(`  ✅  ${existing ? 'Updated' : 'Created'}: "${title}"`);
  }
  console.log(`✅  ${kbFiles.length} knowledge base documents loaded.\n`);

  // The search index is what the line reads. It was not updated here before, so
  // callers went on hearing the old documents after a setup that said it was done.
  console.log('🔎  Step 4: Bringing the search index up to date...');
  const { QdrantRAGService } = require('../packages/orchestrator/dist/index.js');
  await syncIndex({ prisma, rag: new QdrantRAGService(), org, url: process.env.QDRANT_URL || 'http://localhost:6333', apiKey: process.env.QDRANT_API_KEY });
  const left = await liveDifferences(prisma, org.id);
  if (left.length) throw new Error('the server still does not say what this release says:\n   - ' + left.join('\n   - '));
  console.log("✅  The server says what this release's records say.\n");

  // ElevenLabs is not used on PLASCHEMA (AGENTS.md); without a key there is nothing to sync.
  if (!process.env.ELEVENLABS_API_KEY) {
    console.log('PLASCHEMA setup complete. ElevenLabs is not set up here, so it was skipped.');
    return;
  }

  // 5. Sync ElevenLabs agent ─────────────────────────────────────────────────
  console.log('🤖  Step 5: Syncing PLASCHEMA agent to ElevenLabs (Sarah voice)...');
  process.env.ELEVENLABS_PERSONA = 'sarah';

  const { ElevenLabsAgentService } = require('../apps/api/dist/agent-tools/elevenlabs-agent.service');
  const { ElevenLabsApi }          = require('../apps/api/dist/agent-tools/elevenlabs-client');
  const service = new ElevenLabsAgentService(new ElevenLabsApi());
  const result  = await service.syncAgent(org.id);

  console.log(`✅  ElevenLabs agent synced: ${result.agentId}  (${Object.keys(result.toolIds).length} tools)\n`);

  // 6. Configure ElevenLabs post-call webhook ─────────────────────────────────
  console.log('🔗  Step 6: Configuring ElevenLabs post-call webhook...');
  const elApiKey = process.env.ELEVENLABS_API_KEY;
  const webhookUrl = `${process.env.API_BASE_URL}/api/webhooks/elevenlabs`;
  const webhookSecret = process.env.ELEVENLABS_WEBHOOK_SECRET;

  try {
    // Check existing workspace webhooks first (idempotent)
    const existingResp = await fetch('https://api.elevenlabs.io/v1/workspace/webhooks', {
      headers: { 'xi-api-key': elApiKey }
    });
    const existing = await existingResp.json();
    const alreadyExists = (existing.webhooks || []).find(w => w.settings?.webhook_url === webhookUrl || w.webhook_url === webhookUrl);

    let webhookId = alreadyExists?.webhook_id || alreadyExists?.id;

    if (!webhookId) {
      const createResp = await fetch('https://api.elevenlabs.io/v1/workspace/webhooks', {
        method: 'POST',
        headers: { 'xi-api-key': elApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          settings: {
            webhook_url: webhookUrl,
            name: 'PLASCHEMA Post-Call Handler',
            auth_type: 'hmac',
            secret: webhookSecret,
            method: 'POST',
            subscriptions: ['conversation_transcription']
          }
        })
      });
      const created = await createResp.json();
      webhookId = created.webhook_id || created.id;
    }

    if (webhookId) {
      // Link the webhook as post_call_webhook in convai settings
      await fetch('https://api.elevenlabs.io/v1/convai/settings', {
        method: 'PATCH',
        headers: { 'xi-api-key': elApiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ webhooks: { post_call_webhook_id: webhookId } })
      });
      console.log(`✅  Post-call webhook configured: ${webhookId}\n`);
    } else {
      console.log('⚠️   Could not create webhook — configure manually in ElevenLabs dashboard.\n');
    }
  } catch (e) {
    console.log('⚠️   Webhook setup skipped:', e.message);
  }

  // ── Summary ──────────────────────────────────────────────────────────────
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━');
  console.log('  🎉  PLASCHEMA Setup Complete!');
  console.log('');
  console.log('  Organization : PLASCHEMA (Plateau State Contributory HMA)');
  console.log('  Voice Agent  : Sarah — PLASCHEMA Helpline Officer');
  console.log('  FAQs loaded  : ' + FAQS.length);
  console.log('  KB Documents : ' + kbFiles.length);
  console.log('  Post-call SMS: ✅ via ElevenLabs webhook → Twilio');
  console.log('');
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n');
}

// Exported so the tests check the persona and greeting that are written to the database.
module.exports = { PERSONA_PROMPT, WELCOME_MESSAGE, FAQS, writeFaqs };

if (require.main === module) {
  main()
    .catch(err => { console.error('❌  Setup failed:', err.message || err); process.exit(1); })
    .finally(() => prisma.$disconnect());
}
