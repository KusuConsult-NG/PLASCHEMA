/**
 * Faults found by PLASCHEMA's own practice callers (24 Dec 2026): 20 invented enrollees, played by a second model, spoke
 * to the real call code. Each test is one thing that went wrong in those conversations.
 */
import { INestApplication } from '@nestjs/common';
import { createTestApp } from './support/create-test-app';
import { createTenant, dropTenant, TestTenant } from './support/tenant';
import { prisma } from '@ace/database';
import { AgentToolsService } from '../src/agent-tools/agent-tools.service';
import { searchPlaschemaFacilitiesFastPath } from '../src/agent-tools/plaschema-facility-search';
import { searchPlaschemaInfoFastPath } from '../src/agent-tools/plaschema-info-search';
import { resolvePlateauLocation } from '../src/agent-tools/plaschema-locations';
import { agentPromptFor, SYSTEM_PROMPT } from '../src/agent-tools/agent-tool-catalog';
import { CachedSpeech } from '../src/voice-local/tts';
import { unbackedFacts, VoiceSession } from '../src/voice-local/voice-session';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
jest.setTimeout(60_000);

describe('a question about cover is not answered with a list of hospitals', () => {
  it.each([
    'Does it cover antenatal and caesarean section?',
    'Will the hospital pay be covered?',
    'Is dental covered? What about eye glasses?',
    'Can I use any hospital without a referral?',
    'Hospital refused my card, what are my rights?',
    'Can I change my registered clinic?',
  ])('%s', (q) => expect(searchPlaschemaFacilitiesFastPath(q)).toBeNull());

  it.each([
    ['Which hospitals in Bokkos are covered?', /in Bokkos/],
    ['Which dental clinics are covered?', /dental/i],
    ['Where can I get an x-ray that is covered?', /radiology/i],
    ['Is Wayep Specialist Hospital covered?', /Wayep/],
  ])('but where to go still is: %s', (q, said) => expect(searchPlaschemaFacilitiesFastPath(q)?.speak).toMatch(said));
});

describe('a hospital is named only when its own words were said', () => {
  it('"first" is not Katameya Firstcall, nor a Hausa sentence Godiya Hospital', () => {
    expect(searchPlaschemaFacilitiesFastPath('Bokkos first, which hospitals are there?')?.speak).not.toMatch(/Firstcall/i);
    expect(
      searchPlaschemaFacilitiesFastPath('To amma ba ni da kudi, idan na kai ta kuma suka ce mu biya fa, ba zan iya biya ba. Shin za ku iya taimaka mana da wani abu yanzu?'),
    ).toBeNull();
  });
  it('Godiya Hospital asked for is still found', () => expect(searchPlaschemaFacilitiesFastPath('Is Godiya hospital on the list?')?.speak).toMatch(/Godiya Hospital/));
});

describe('several places in one question', () => {
  it.each([
    ['Bokkos first, then kwan pan and Langtang South', ['Bokkos', "Qua'an Pan", 'Langtang South']],
    ['Langtang North and South', ['Langtang North', 'Langtang South']],
    ['Jos North or East', ['Jos North', 'Jos East']],
    ['Bukuru and Gindiri', ['Jos South', 'Mangu']],
    ['Bukuru and Bokkos', ['Bokkos', 'Jos South']],
  ])('%s', (q, lgas) => {
    const n = q.replace('kwan pan', "Qua'an Pan");
    expect([...resolvePlateauLocation(n).lgas].sort()).toEqual([...lgas].sort());
  });
  it('one place is still one place', () => {
    expect(resolvePlateauLocation('Rukuba, Bassa')).toMatchObject({ lgas: ['Bassa'] });
    expect(resolvePlateauLocation('Bukuru')).toMatchObject({ lgas: ['Jos South'], community: 'Bukuru' });
  });
  it('each is answered, by name, whatever the length of the list', () => {
    const r = searchPlaschemaFacilitiesFastPath('Which hospitals are in Bokkos, Wase and Mikang?')!;
    for (const lga of ['Bokkos', 'Wase', 'Mikang']) expect(r.speak).toMatch(new RegExp(`(?:In|listed in) ${lga}\\b`));
    const long = searchPlaschemaFacilitiesFastPath('Hospitals in Jos North, Jos South and Bokkos')!;
    for (const lga of ['Jos North', 'Jos South', 'Bokkos']) expect(long.speak).toMatch(new RegExp(`(?:In|listed in) ${lga}\\b`));
    expect(long.facilities.length + long.others.length).toBe(long.totalCount);
  });
});

describe('what the records say is said', () => {
  it.each([
    ['Is the helpline toll free?', /not free/],
    ['Will this call finish my airtime?', /not free/],
    ['How do I pay for the informal plan?', /enrollments\.plaschema\.app\/pay\/informal/],
    ['How do I pay for it?', /enrollments\.plaschema\.app\/pay\/informal/],
    ['I no get the information on how to pay', /enrollments\.plaschema\.app\/pay\/informal/],
    ['Does the family plan cover antenatal and caesarean?', /antenatal.*caesarean/],
    ['What does the plan cover?', /outpatient.*X-rays.*Not covered/],
    ['Will my hospital visit be covered?', /outpatient/],
    ['Are vaccines for my baby covered?', /immuni[sz]ation/],
    ['Is dental covered?', /not on either list/],
    ['Do I need a referral to go to any hospital?', /registered primary healthcare facility.*emergency/],
    ['Are drugs free?', /no cost/],
    ['What papers do I need to register?', /passport photograph/],
  ])('%s', (q, said) => expect(searchPlaschemaInfoFastPath(q)?.speak).toMatch(said));

  it.each(['Is there free treatment for the elderly?', 'Old people get free treatment, is it true?', 'My mother is 70, is there a free plan for her?', 'Is there free care for people with disabilities?'])(
    'both free plans: %s',
    (q) => {
      const said = searchPlaschemaInfoFastPath(q)?.speak;
      expect(said).toMatch(/Equity Program/);
      expect(said).toMatch(/over 65/);
      expect(said).toMatch(/Basic Healthcare Provision Fund/);
    },
  );

  it.each(['Which medicine should I take and how much should I take?', 'How much paracetamol should I give my child?'])('a dose is not a price: %s', (q) => expect(searchPlaschemaInfoFastPath(q)).toBeNull());
});

describe('a facility refusing care to someone in pain (Hausa caller, 24 Dec 2026)', () => {
  // Seven replies running gave the 112 advice; the complaint, asked for three times, was never taken.
  const rules = `${agentPromptFor({ name: 'PLASCHEMA', slug: 'plaschema' } as any)}\n${SYSTEM_PROMPT}`;
  it('the advice is given once, and the complaint is then taken though the patient is still untreated', () => {
    expect(rules).toMatch(/REFUSING them care[^\n]*the same advice ONCE/);
    expect(rules).toMatch(/even while the patient is still in pain or untreated/);
    expect(rules).toMatch(/never tell them to call back/i);
    expect(rules).not.toMatch(/repeat the advice in a few words/);
  });
  it('every phase the emergency rule names is in the script', () => {
    const rule = /- MEDICAL EMERGENCIES: [^\n]*/.exec(rules)![0];
    for (const [phase] of rule.matchAll(/PHASE \d+/g)) expect(SYSTEM_PROMPT).toContain(`### ${phase} `);
  });
});

describe('the line does not hold back what it knows', () => {
  it('the 48 hours it promises are not a made-up figure', () => {
    expect(unbackedFacts('We will call you back within 48 hours.', 'about plans', '')).toBeNull();
    expect(unbackedFacts('Za mu kira ka cikin awa 48.', 'about plans', '')).toBeNull();
    expect(unbackedFacts('There are 48 hospitals there.', 'about plans', '')).toEqual(['48']);
  });

  it('a booking in the same reply as a search: the reference and the promise are both heard', async () => {
    let stt: any = null;
    let round = 0;
    const said: string[] = [];
    const s = new VoiceSession(
      {
        sendAudio: () => undefined,
        close: () => undefined,
        stt: async (ev: any) => {
          stt = ev;
          return { send: () => undefined, close: () => undefined };
        },
        assistantVoice: new CachedSpeech({ name: 't', synthesize: async (t: string) => (said.push(t), Buffer.alloc(320)) } as any, null),
        llm: async function* () {
          if (round++ === 0) yield { type: 'tool_calls' as const, calls: [{ id: 'c1', type: 'function', function: { name: 'request-callback', arguments: '{"reason":"adding a baby"}' } }] };
          else yield { type: 'text' as const, delta: 'Your callback is booked. Your reference is 73194. We will call you back within 48 hours.' };
        },
        tools: [],
        runTool: async (name: string) =>
          name === 'search-knowledge'
            ? { ok: true, speak: 'The family plan covers up to four children under 18.', data: { source: 'faq' } }
            : { ok: true, speak: 'Booked. The reference is 73194. We will call back within 48 hours.', data: { reference: '73194' } },
        log: () => undefined,
      } as any,
      { systemPrompt: 'test', opening: 'Hello.', personal: [] },
    );
    await s.start();
    await wait(300);
    stt.onFinal('When will you call me back about adding my new baby?', true);
    await wait(700);
    const heard = said.join(' ');
    await s.finish('completed');
    expect(heard).toMatch(/7\W*3\W*1\W*9\W*4/);
    expect(heard).toMatch(/within 48 hours/i);
  });
});

describe('an answer written in the documents in other words', () => {
  let app: INestApplication;
  let t: TestTenant;
  let tools: AgentToolsService;
  const found = (score: number) => [{ content: '**Q: Are vaccines covered?**\nA: Immunisation is part of maternal and child health services.', documentId: null, score }];
  beforeAll(async () => {
    app = await createTestApp();
    t = await createTenant(app, 'plaschema', { role: 'OWNER', industry: 'GOVERNMENT' });
    tools = app.get(AgentToolsService);
  });
  afterAll(async () => {
    await dropTenant(t?.orgId);
    await prisma.$disconnect();
    await app?.close();
  });
  afterEach(() => jest.restoreAllMocks());
  const search = async (score: number) => {
    jest.spyOn((tools as any).knowledge, 'searchPlayground').mockResolvedValue(found(score));
    return tools.searchKnowledge(t.orgId, 'Will my little one get her injections?');
  };

  it('is given to the assistant, told to use it only if it answers', async () => {
    const r = await search(0.42);
    expect(r.speak).toMatch(/Immunisation is part of maternal/);
    expect((r.data as any).instruction).toMatch(/only if/i);
  });
  it('nothing close: it does not have the detail', async () => expect((await search(0.2)).data).toMatchObject({ source: 'none' }));
});
