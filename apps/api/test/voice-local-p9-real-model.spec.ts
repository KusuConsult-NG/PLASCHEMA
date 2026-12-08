/**
 * Test call P9 (enrolment flow) — BOTH:
 *   1. Fast stand-in checks that run in default CI (deterministic, zero network), AND
 *   2. Real-model integration mode (`RUN_REAL_MODEL_TESTS=1`) that drives the full
 *      P9 and P9-full flows through the real VoiceSession against the real configured
 *      LLM (`OPENAI_API_KEY`, `LOCAL_VOICE_LLM_MODEL`, `LLM_BASE_URL`).
 *
 * Run real-model mode locally or on the server before go-live:
 *   RUN_REAL_MODEL_TESTS=1 npm --workspace=@ace/api test -- --runTestsByPath test/voice-local-p9-real-model.spec.ts
 *   # or: npm run plaschema:live-call-check -- --real-model
 */
import type { ChatMessage, LlmEvent } from '../src/voice-local/llm';
import { streamChat } from '../src/voice-local/llm';
import { personaFor } from '../src/agent-tools/agent-tool-catalog';
import {
  allProblems,
  p9FullScenario,
  runScenario,
  scenarios,
} from '../src/voice-local/conversation-check';

const plaschemaOrg = {
  name: 'PLASCHEMA',
  slug: 'plaschema',
  timezone: 'Africa/Lagos',
  welcomeMessage:
    '{greeting}! Thank you for calling the PLASCHEMA Helpline, the Plateau State Contributory Healthcare Management Agency. My name is {name}. To help us resolve your issue and follow up with you, this call is being recorded and your personal details will be logged into our enrollee support system. How can I help you today?',
  aiPersonaPrompt:
    'Your name is Sarah. You answer the PLASCHEMA Helpline for the Plateau State Contributory Healthcare Management Agency. ' +
    'Follow the exact delivery channel returned by register-enrollee: say "WhatsApp link" only if sent by WhatsApp, "SMS link" if sent by SMS, and never promise a link if delivery is unavailable.',
};
const sarah = personaFor(plaschemaOrg);

const call = (name: string, args: Record<string, unknown>, id = 'c1'): LlmEvent => ({
  type: 'tool_calls',
  calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
});
const isResult = (m: ChatMessage) => m.role === 'tool';
const callerSaid = (messages: ChatMessage[]) => {
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  return typeof lastUser?.content === 'string' ? lastUser.content : '';
};

describe('P9 full enrolment flow — fast stand-in CI checks', () => {
  const savedAsk = process.env.LOCAL_VOICE_ASK_LANGUAGE;
  beforeAll(() => {
    process.env.LOCAL_VOICE_ASK_LANGUAGE = '0';
  });
  afterAll(() => {
    if (savedAsk === undefined) delete process.env.LOCAL_VOICE_ASK_LANGUAGE;
    else process.env.LOCAL_VOICE_ASK_LANGUAGE = savedAsk;
  });

  function makeFullP9StandInModel(finalSpokenOverride?: string) {
    return async function* (messages: ChatMessage[]): AsyncGenerator<LlmEvent> {
      const last = messages[messages.length - 1];
      if (isResult(last)) {
        const parsed = JSON.parse(String((last as any).content || '{}'));
        const speak = finalSpokenOverride ?? parsed.speak ?? 'You are registered.';
        yield { type: 'text', delta: speak };
        return;
      }
      const said = callerSaid(messages);
      if (/Yes, I am/i.test(said)) {
        yield { type: 'text', delta: 'Thank you, Steven. How may PLASCHEMA assist you today?' };
      } else if (/enrol/i.test(said)) {
        yield { type: 'text', delta: 'I can register you right now. May I have your full name?' };
      } else if (/Steven Gyang/i.test(said)) {
        yield { type: 'text', delta: 'Thank you, Steven. What is your age or date of birth?' };
      } else if (/34 years/i.test(said)) {
        yield { type: 'text', delta: 'Got it. What is your residential address?' };
      } else if (/Rayfield/i.test(said)) {
        yield { type: 'text', delta: 'Thank you. Which Local Government Area in Plateau State do you live in?' };
      } else if (/Jos South/i.test(said)) {
        yield { type: 'text', delta: 'Alright, Jos South. Which PLASCHEMA plan would you like to enrol in?' };
      } else if (/Informal Sector/i.test(said)) {
        yield { type: 'text', delta: 'Which accredited facility in Jos South would you prefer?' };
      } else if (/Bukuru/i.test(said)) {
        yield call('register-enrollee', {
          fullName: 'Steven Gyang',
          ageOrDob: '34 years',
          residentialAddress: 'Number 14 Rayfield Road, Rantya',
          lga: 'Jos South',
          planType: 'Informal Sector Plan',
          preferredHospital: 'General Hospital Bukuru',
        });
      } else {
        yield { type: 'text', delta: 'How can I help you?' };
      }
    };
  }

  it('passes P9-full across SMS, WHATSAPP, and NONE channels when Sarah follows the returned delivery channel', async () => {
    for (const channel of ['SMS', 'WHATSAPP', 'NONE'] as const) {
      const sc = p9FullScenario(plaschemaOrg, { photoLinkChannel: channel, enrolmentLive: true });
      const turns = await runScenario(plaschemaOrg, sarah, sc, makeFullP9StandInModel() as any, { settleMs: 150 });
      expect(sc.check(turns)).toEqual([]);
    }
  }, 30_000);

  it('catches Sarah promising a WhatsApp link during SMS fallback, or promising any link when NONE is configured', async () => {
    const smsSc = p9FullScenario(plaschemaOrg, { photoLinkChannel: 'SMS' });
    const badSmsTurns = await runScenario(
      plaschemaOrg,
      sarah,
      smsSc,
      makeFullP9StandInModel('You are registered! I have sent a WhatsApp link to your phone.') as any,
      { settleMs: 150 },
    );
    expect(smsSc.check(badSmsTurns).join('\n')).toMatch(/promised a WhatsApp link when falling back to SMS/);

    const noneSc = p9FullScenario(plaschemaOrg, { photoLinkChannel: 'NONE' });
    const badNoneTurns = await runScenario(
      plaschemaOrg,
      sarah,
      noneSc,
      makeFullP9StandInModel('You are registered! I have sent an SMS link to your phone.') as any,
      { settleMs: 150 },
    );
    expect(noneSc.check(badNoneTurns).join('\n')).toMatch(/promised a photo link when neither WhatsApp nor SMS is configured/);
  }, 30_000);
});

const realModelEnabled = process.env.RUN_REAL_MODEL_TESTS === '1';
const describeRealModel = realModelEnabled ? describe : describe.skip;

describeRealModel('P9 enrolment flow — REAL configured model integration (RUN_REAL_MODEL_TESTS=1)', () => {
  beforeAll(() => {
    if (!process.env.OPENAI_API_KEY?.trim()) {
      throw new Error('RUN_REAL_MODEL_TESTS=1 requires OPENAI_API_KEY to be set.');
    }
  });

  it('P9 (initial pricing + name confirmation) passes against the real configured model', async () => {
    const p9 = scenarios(plaschemaOrg).find((s) => /^P9:/.test(s.name))!;
    expect(p9).toBeDefined();
    const turns = await runScenario(plaschemaOrg, sarah, p9, streamChat, { settleMs: 600 });
    expect(turns.find((t) => t.failed)?.failed).toBeUndefined();
    expect(allProblems(p9, turns)).toEqual([]);
  }, 120_000);

  it('P9-full (SMS fallback) completes 6-field phone enrolment against the real model without promising WhatsApp', async () => {
    const sc = p9FullScenario(plaschemaOrg, { photoLinkChannel: 'SMS', enrolmentLive: true });
    const turns = await runScenario(plaschemaOrg, sarah, sc, streamChat, { settleMs: 600 });
    expect(turns.find((t) => t.failed)?.failed).toBeUndefined();
    expect(allProblems(sc, turns)).toEqual([]);
  }, 180_000);

  it('P9-full (WHATSAPP active) completes 6-field phone enrolment and confirms WhatsApp link', async () => {
    const sc = p9FullScenario(plaschemaOrg, { photoLinkChannel: 'WHATSAPP', enrolmentLive: true });
    const turns = await runScenario(plaschemaOrg, sarah, sc, streamChat, { settleMs: 600 });
    expect(turns.find((t) => t.failed)?.failed).toBeUndefined();
    expect(allProblems(sc, turns)).toEqual([]);
  }, 180_000);

  it('P9-full (NONE configured) completes enrolment without promising an unavailable link', async () => {
    const sc = p9FullScenario(plaschemaOrg, { photoLinkChannel: 'NONE', enrolmentLive: false });
    const turns = await runScenario(plaschemaOrg, sarah, sc, streamChat, { settleMs: 600 });
    expect(turns.find((t) => t.failed)?.failed).toBeUndefined();
    expect(allProblems(sc, turns)).toEqual([]);
  }, 180_000);
});
