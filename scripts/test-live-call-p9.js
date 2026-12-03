#!/usr/bin/env node
/**
 * PLASCHEMA P9 Live Call Readiness & Real-Model Runner
 *
 * Usage:
 *   node scripts/test-live-call-p9.js                # Preflight check + live call checklist
 *   node scripts/test-live-call-p9.js --real-model   # Run P9 & P9-full Jest suite against the real LLM
 *   node scripts/test-live-call-p9.js --slug plaschema --conversation-check
 *                                                    # Run conversation-check.js filtered to P9
 *
 * Never prints secret values — only reports whether each capability is LIVE or FALLBACK.
 */

const { spawnSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// Load .env if built helper exists
try {
  require(path.join(ROOT, 'apps', 'api', 'dist', 'config', 'load-env.js'));
} catch {
  // Optional when running before build
}

const args = process.argv.slice(2);
const runRealModel = args.includes('--real-model');
const runConvCheck = args.includes('--conversation-check');
const slugIdx = args.indexOf('--slug');
const slug = slugIdx >= 0 && args[slugIdx + 1] ? args[slugIdx + 1] : (process.env.LOCAL_VOICE_ORGANIZATION_SLUG || 'plaschema');

function has(name) {
  return Boolean(process.env[name] && String(process.env[name]).trim().length > 0);
}

function statusLine(label, ok, detail) {
  const badge = ok ? 'LIVE    ' : 'FALLBACK';
  console.log(`  [${badge}] ${label}: ${detail}`);
}

console.log('\n=== PLASCHEMA Helpline — P9 Enrolment Live Call Preflight ===\n');

const llmOk = has('OPENAI_API_KEY');
statusLine(
  'Voice LLM',
  llmOk,
  llmOk
    ? `configured (model=${process.env.LOCAL_VOICE_LLM_MODEL || 'gpt-4.1'}, base=${process.env.LLM_BASE_URL || 'https://api.openai.com/v1'})`
    : 'OPENAI_API_KEY not set — real-model P9 check cannot run',
);

const sttOk = has('DEEPGRAM_API_KEY');
statusLine('Speech-to-Text (Deepgram)', sttOk, sttOk ? 'DEEPGRAM_API_KEY set' : 'DEEPGRAM_API_KEY not set');

const ttsOk = has('SPITCH_API_KEY') || has('ELEVENLABS_API_KEY');
statusLine(
  'Text-to-Speech (Spitch / Backup)',
  ttsOk,
  has('SPITCH_API_KEY') ? 'SPITCH_API_KEY set (primary Nigerian voices)' : has('ELEVENLABS_API_KEY') ? 'ELEVENLABS_API_KEY set (backup only)' : 'no TTS key set',
);

const telephonyOk = process.env.LOCAL_VOICE_PIPELINE === '1' && has('LOCAL_VOICE_SECRET');
statusLine(
  'Telephony / AudioSocket',
  telephonyOk,
  telephonyOk ? 'LOCAL_VOICE_PIPELINE=1 and LOCAL_VOICE_SECRET set' : 'not active (set LOCAL_VOICE_PIPELINE=1, LOCAL_VOICE_SECRET, and Asterisk bridge.env)',
);

const enrolmentMode = (process.env.PLASCHEMA_ENROLMENT_ADAPTER || '').trim().toLowerCase();
const enrolmentLive = enrolmentMode === 'mock' || (has('PLASCHEMA_ENROLMENT_API_URL') && has('PLASCHEMA_ENROLMENT_API_KEY'));
statusLine(
  'PLASCHEMA Enrolment API',
  enrolmentLive,
  enrolmentMode === 'mock'
    ? 'mock adapter active (PLASCHEMA_ENROLMENT_ADAPTER=mock)'
    : enrolmentLive
      ? `HTTP adapter configured (${process.env.PLASCHEMA_ENROLMENT_API_URL})`
      : 'unconfigured — graceful fallback to enrollment-pending queue + desk-officer callback',
);

const payMode = (process.env.PAYMENT_PROVIDER || '').trim().toLowerCase();
const payLive = payMode === 'mock' || has('PAYSTACK_SECRET_KEY');
statusLine(
  'Payment Provider (Paystack)',
  payLive,
  payMode === 'mock'
    ? 'mock payment provider active (PAYMENT_PROVIDER=mock)'
    : payLive
      ? 'Paystack configured (PAYSTACK_SECRET_KEY set)'
      : 'unconfigured — enrolments remain paymentStatus=PENDING',
);

const smsOk = has('TWILIO_ACCOUNT_SID') && has('TWILIO_AUTH_TOKEN') && has('TWILIO_PHONE_NUMBER');
statusLine(
  'Photo Link Delivery (SMS fallback)',
  smsOk,
  smsOk
    ? 'Twilio SMS credentials set (automatic fallback whenever org has no active WhatsApp Cloud API number)'
    : 'Twilio SMS not set — if org has no active WhatsApp number, Sarah will NOT promise a photo link',
);

console.log('\nLive Call Checklist: docs/LIVE_CALL_P9_CHECKLIST.md\n');

if (runRealModel) {
  if (!llmOk) {
    console.error('ERROR: --real-model requires OPENAI_API_KEY in the environment.');
    process.exit(1);
  }
  console.log('Running P9 + P9-full integration suite against the real configured LLM...\n');
  const res = spawnSync(
    'npm',
    ['--workspace=@ace/api', 'test', '--', '--runTestsByPath', 'test/voice-local-p9-real-model.spec.ts'],
    {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, RUN_REAL_MODEL_TESTS: '1' },
    },
  );
  process.exit(res.status ?? 1);
}

if (runConvCheck) {
  if (!llmOk) {
    console.error('ERROR: --conversation-check requires OPENAI_API_KEY in the environment.');
    process.exit(1);
  }
  console.log(`Running conversation-check.js --scenario P9 for org "${slug}"...\n`);
  const res = spawnSync(
    'node',
    ['apps/api/dist/voice-local/conversation-check.js', slug, '1', '--scenario', 'P9'],
    { cwd: ROOT, stdio: 'inherit', env: process.env },
  );
  process.exit(res.status ?? 1);
}

console.log('Next commands:');
console.log('  1. Run real-model P9 integration tests:');
console.log('     RUN_REAL_MODEL_TESTS=1 npm --workspace=@ace/api test -- --runTestsByPath test/voice-local-p9-real-model.spec.ts');
console.log('     (or: npm run plaschema:live-call-check -- --real-model)');
console.log('  2. Run full conversation-check filtered to P9 against the DB org:');
console.log(`     node apps/api/dist/voice-local/conversation-check.js ${slug} 1 --scenario P9`);
console.log('  3. Once telephony credentials are set, follow docs/LIVE_CALL_P9_CHECKLIST.md to place a live test call.\n');
