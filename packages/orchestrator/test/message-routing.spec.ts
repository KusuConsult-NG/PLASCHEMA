/**
 * What an ordinary WhatsApp message reaches: a person, a form, a case, or an
 * answer. Each of these went to the wrong one (25 Dec 2026), as it had on the
 * contact centre this code came from.
 *
 * Prisma is mocked, so these run without a database.
 */

const mockPrisma = {
  organization: { findUnique: jest.fn() },
  conversation: { findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn(), upsert: jest.fn() },
  booking: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  reservation: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  contact: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn(), findUnique: jest.fn() },
  ticket: { create: jest.fn(), findMany: jest.fn() },
  caseEvent: { create: jest.fn() },
  callbackRequest: { findFirst: jest.fn() },
  deal: { findMany: jest.fn() },
  documentChunk: { findMany: jest.fn() },
  faqEntry: { findMany: jest.fn() },
};

jest.mock('@ace/database', () => ({
  ...jest.requireActual('../../database/src/cases'),
  ...jest.requireActual('../../database/src/knowledge-gaps'),
  ...jest.requireActual('../../database/src/state-geography'),
  ...jest.requireActual('../../database/src/phone-number'),
  ...jest.requireActual('../../database/src/callback'),
  ...jest.requireActual('../../database/src/credentials'),
  ...jest.requireActual('../../database/src/ticket-number'),
  ...jest.requireActual('../../database/src/faq-match'),
  ...jest.requireActual('../../database/src/document-chunks'),
  ...jest.requireActual('../../database/src/outbound-hours'),
  // `ensureContactForPhone` lives here, and these suites replace the whole
  // module: leaving it out makes it `undefined`, the flow throws where it
  // creates the citizen's record, and every booking test fails as a silent
  // fallback to BOOK_APPOINTMENT rather than as a missing import.
  ...jest.requireActual('../../database/src/contact-identity'),
  ...jest.requireActual('../../database/src/availability'),
  ...jest.requireActual('../../database/src/service-hours'),
  ...jest.requireActual('../../database/src/service-catalogue'),
  ...jest.requireActual('../../database/src/state-geography'),
  ...jest.requireActual('../../database/src/service-locations'),
  ...jest.requireActual('../../database/src/booking-conflicts'),
  prisma: mockPrisma,
  // Stubbed, not required actual: audit.ts imports the real prisma client
  // from ./index, and these suites exist to avoid constructing one.
  recordAgencyAuditBestEffort: jest.fn(),
  // selfie-request.ts imports the real prisma client from ./index, which is
  // the thing these suites exist to avoid — so it is stubbed, like audit.
  createSelfieRequest: jest.fn(),
  selfieUploadUrl: jest.fn(),
  upsertEnrollee: jest.fn(),
  Prisma: { DbNull: null },
}));

import { ConversationOrchestrator, QdrantRAGService } from '../src/index';
import { ChannelType } from '@ace/shared-types';

const CALLER = '+2348031234567';
const CONV = 'conv_routing_1';
const ctx = () => ({
  conversationId: CONV,
  organizationId: 'org_1',
  customerPhoneNumber: CALLER as string | undefined,
  channel: ChannelType.WHATSAPP,
  history: [],
  slots: {},
  isHumanHandoffActive: false,
});

let flowState: any = null;
const say = (text: string) => new ConversationOrchestrator().processIncomingMessage(ctx(), text);
const knows = (content: string) =>
  mockPrisma.documentChunk.findMany.mockResolvedValue([
    { id: 'c1', documentId: 'd1', chunkIndex: 0, content, document: { title: 'Handbook' } },
  ]);

beforeEach(() => {
  jest.clearAllMocks();
  // Empty, not deleted: a deleted key can be put back from a local .env.
  process.env.OPENAI_API_KEY = '';
  flowState = null;
  mockPrisma.organization.findUnique.mockResolvedValue({ name: 'Test Agency', defaultLanguage: 'en', welcomeMessage: 'WELCOME' });
  mockPrisma.contact.findFirst.mockResolvedValue({ id: 'c1', fullName: 'Test Citizen', phoneNumber: CALLER, preferredLanguage: null });
  mockPrisma.contact.update.mockResolvedValue({});
  mockPrisma.conversation.findUnique.mockImplementation(async () => ({ id: CONV, flowState }));
  mockPrisma.conversation.upsert.mockResolvedValue({ id: CONV });
  mockPrisma.conversation.update.mockImplementation(async ({ data }: any) => {
    flowState = data.flowState ?? null;
    return {};
  });
  mockPrisma.booking.findMany.mockResolvedValue([]);
  mockPrisma.reservation.findMany.mockResolvedValue([]);
  mockPrisma.callbackRequest.findFirst.mockResolvedValue(null);
  mockPrisma.deal.findMany.mockResolvedValue([]);
  mockPrisma.documentChunk.findMany.mockResolvedValue([]);
  mockPrisma.faqEntry.findMany.mockResolvedValue([]);
  mockPrisma.ticket.findMany.mockResolvedValue([]);
  mockPrisma.ticket.create.mockImplementation(async ({ data }: any) => ({ id: 't1', ...data }));
});

describe('asking for a person, in the words the bot itself suggests', () => {
  it.each([
    'speak to an agent',
    'I want to speak to an agent',
    'let me talk to an agent please',
    'can I speak to a person',
    'I want to speak to someone',
    'connect me to a representative',
    'customer service representative',
  ])('%j reaches a person', async (text) => {
    expect((await say(text)).intentDetected).toBe('HUMAN_HANDOFF');
  });

  it('wins over the callback form, and is never saved as a name', async () => {
    await say('call me back');
    expect(flowState?.awaiting).toBe('fullName');
    const res = await say('I want to speak to an agent');
    expect(res.intentDetected).toBe('HUMAN_HANDOFF');
    expect(flowState?.collected?.fullName).toBeUndefined();
  });

  it.each([
    'Who is the PLASCHEMA representative in Mangu?',
    'I was told to speak to someone at the hospital, which office is it?',
  ])('%j is a question, not a request for an agent', async (text) => {
    expect((await say(text)).intentDetected).not.toBe('HUMAN_HANDOFF');
  });
});

describe('asking about a case already reported', () => {
  const mine = (over: any = {}) => ({
    ticketNumber: '48213', caseStage: 'UNDER_REVIEW', isAnonymous: false, assignedUserId: 'u1', ...over,
  });

  it.each([
    'What is the update on my complaint 48213?',
    'case 48213',
    '48213',
    'any update on 48213',
    'My complaint number is 48213, the hospital is still refusing my card',
  ])('%j gives the stage and opens nothing', async (text) => {
    mockPrisma.ticket.findMany.mockResolvedValue([mine()]);
    const res = await say(text);
    expect(res.intentDetected).toBe('CASE_STATUS');
    expect(res.replyText).toContain('48213');
    expect(res.replyText).toMatch(/under review/i);
    expect(res.shouldHandoff).toBe(false);
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it('looks only at this organisation and this phone number', async () => {
    await say('status of case 48213');
    const { where } = mockPrisma.ticket.findMany.mock.calls[0][0];
    expect(where.organizationId).toBe('org_1');
    expect(where.contact.phoneNumber.in).toEqual(expect.arrayContaining([CALLER, '2348031234567']));
    expect(where.ticketNumber.in).toEqual(['48213']);
  });

  it("says the same for somebody else's case as for one that does not exist", async () => {
    const res = await say('What is the update on my complaint 48213?');
    expect(res.intentDetected).toBe('CASE_STATUS');
    expect(res.replyText).toMatch(/can't find/i);
    expect(res.replyText).not.toMatch(/anonymous|officer|belongs/i);
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it('finds their cases when they give no number', async () => {
    mockPrisma.ticket.findMany.mockResolvedValue([mine(), mine({ ticketNumber: '51877', caseStage: 'RESOLVED' })]);
    const res = await say('any news about my complaint?');
    expect(res.replyText).toMatch(/48213[\s\S]*under review/i);
    expect(res.replyText).toMatch(/51877[\s\S]*resolved/i);
  });

  it('names no officer and does not mention that a report was anonymous', async () => {
    mockPrisma.ticket.findMany.mockResolvedValue([mine({ isAnonymous: true, caseStage: 'ASSIGNED' })]);
    const res = await say('status of my complaint');
    expect(res.replyText).not.toMatch(/anonymous|officer|u1/i);
    const { select } = mockPrisma.ticket.findMany.mock.calls[0][0];
    expect(Object.keys(select).sort()).toEqual(['caseStage', 'ticketNumber']);
  });

  it('does not open a second case when the model calls the question a complaint', async () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"intent":"CREATE_TICKET","confidence":0.95}' } }],
    }), { status: 200 })) as any;
    mockPrisma.ticket.findMany.mockResolvedValue([mine()]);
    try {
      expect((await say('Ina labarin korafina 48213')).intentDetected).toBe('CASE_STATUS');
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it.each([
    'How do I file a complaint?',
    'Can I make a complaint?',
    'Where can I report a hospital that refused my card?',
  ])('%j opens no case', async (text) => {
    await say(text);
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it.each([
    'I want to file a complaint, there are no drugs at my clinic',
    'I want to report a nurse who demanded 15000 naira from me',
    'My complaint is that my card has not been activated',
    'Why are there no drugs at our clinic for three weeks?',
    'Why has my card not been activated?',
    'The scanning machine at our clinic is not working',
    'Good morning. How are you? There are no drugs at our clinic since last week',
  ])('%j still opens one', async (text) => {
    expect((await say(text)).intentDetected).toBe('CREATE_TICKET');
    expect(mockPrisma.ticket.create).toHaveBeenCalledTimes(1);
  });
});

// A review of 25 Dec 2026 sent each of these in: the caller was given advice, a status or a form, and nobody saw the complaint.
describe('a complaint is never lost', () => {
  it.each([
    'The hospital is asking for money before they treat my wife, she is bleeding heavily',
    'The hospital is demanding money first and my wife is bleeding heavily',
    'The hospital will not treat my son, he is unconscious, they want money first',
    'They refuse to treat my son and he is unconscious',
    'Dem dey ask for money before dem go treat my wife, blood dey commot',
    'The nurses no gree attend to my brother, im don faint',
    'The hospital did not attend to my wife while she was dying. I want to lodge a complaint',
    'My father was in a car accident last month and the hospital has still not treated him. I want to file a complaint',
  ])('%j gets the 112 advice and is recorded', async (text) => {
    const res = await say(text);
    expect(res).toMatchObject({ intentDetected: 'EMERGENCY', shouldHandoff: false });
    expect(res.replyText).toMatch(/112/);
    expect(mockPrisma.ticket.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.ticket.create.mock.calls[0][0].data.category).toMatch(/health|misconduct/);
  });

  it.each(['My wife is bleeding heavily', 'There was a car accident on our road', 'My son fainted and he is not breathing, the hospital is far'])(
    '%j is advice only', async (text) => {
      expect((await say(text)).intentDetected).toBe('EMERGENCY');
      expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
    });

  it('the same complaint sent again in an emergency is added to the first, not opened twice', async () => {
    const text = 'The hospital refused to treat my wife. She is bleeding heavily';
    await say(text);
    mockPrisma.ticket.findMany.mockResolvedValue([{ id: 't1', ticketNumber: '48213', caseStage: 'CLASSIFIED' }]);
    const res = await say(text + ' please');
    expect(mockPrisma.ticket.create).toHaveBeenCalledTimes(1);
    expect(res.replyText).toMatch(/48213/);
    expect(mockPrisma.caseEvent.create.mock.calls[0][0].data).toMatchObject({ ticketId: 't1', type: 'NOTE', body: expect.stringContaining('please') });
    const { where } = mockPrisma.ticket.findMany.mock.calls.at(-1)![0];
    expect(where).toMatchObject({ organizationId: 'org_1', createdAt: { gte: expect.any(Date) } });
    expect(where.contact.phoneNumber.in).toContain(CALLER);
  });

  it.each([
    'They refuse to attend to my wife since morning',
    'They refuse my wife because we have no money',
    'They refuse to accept me since last month',
    'The nurses refuse to treat my wife at Bukuru',
    'I want to make my complaint: the nurse treated me badly at Plateau Hospital',
    'My complaint is the hospital has not attended to me since morning',
    'Here is my complaint. I went to Bukuru hospital and nobody attended to me',
    'The hospital lost my case file and I was not attended to',
    'Why did the hospital refuse to treat my wife?',
    'Why did the hospital charge me 5000 naira when I have a card?',
    'Why did the clinic ask me to pay for my drugs?',
    'I want to register a complaint about Plateau Hospital',
    'I want to register my complaint. The hospital charged me money',
    'My enrolment card was refused at the hospital',
  ])('%j opens one', async (text) => {
    expect((await say(text)).intentDetected).toBe('CREATE_TICKET');
    expect(mockPrisma.ticket.create).toHaveBeenCalledTimes(1);
    expect(mockPrisma.ticket.create.mock.calls[0][0].data.category).not.toBe('waste');
  });

  it.each([
    'Has my complaint been attended to?',
    'Did you receive my complaint?',
    'Please check my complaint',
    'My complaint has not been treated',
    'What is the result of my complaint?',
    'My complaint was not attended to',
  ])('%j still asks about the one they have', async (text) => {
    expect((await say(text)).intentDetected).toBe('CASE_STATUS');
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it.each(['I want to register', 'I want to enrol my wife and children', 'Please register me for the informal plan'])('%j still starts the form', async (text) => {
    await say(text);
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });
  it.each([
    'They no gree treat my pikin',
    'Doctor no dey attend to us since morning',
    'We were asked to pay before treatment at the clinic',
    'I was asked to pay for drugs at General Hospital Pankshin',
    'The pharmacy collected 3000 naira from me',
    'The hospital said I must pay',
    'Hospital say make I pay first',
    'They sent me away from the hospital',
    'They turned us back at the clinic',
    'The hospital rejected my card',
    'They said my card is not valid',
    'The nurse insulted my mother',
    'They shouted at me at the hospital',
    'Asibiti sun ki karbar ni',
    'Sun nemi kudi a asibiti',
    'The doctor was rude to me',
    'I have been waiting at the hospital since 7am',
    'They detained my wife because we have not paid the bill',
  ])('%j opens one without the model', async (text) => {
    expect((await say(text)).intentDetected).toBe('CREATE_TICKET');
  });

  it.each([
    'Do hospitals charge money?',
    'Will the hospital ask me to pay?',
    'They want me to pay the premium, how do I do it?',
    'My office said they want me to pay my contribution',
    'I want to pay for my wife',
    'The doctor asked me to pay attention to my diet',
    'They asked me to pay 12000 for the plan',
    'Can the doctor admit me without a card?',
    'I have never been admitted',
    'My mother is not treated with malaria drugs',
    'Does the clinic treat children?',
    'What happens if a hospital refuses to treat me?',
    'Can a hospital refuse me?',
    'The staff were very helpful, they attended to me quickly',
    'I want my family to be attended to at Bukuru',
    'How do I collect my card?',
    'I need money for my wife',
    'Is there a doctor who will see me today?',
    'My son has never had malaria',
    'They ask me for my NIN',
    'The nurse asked me for my card',
    'The hospital wants my enrolment number',
    'She did not get admission to the university',
  ])('%j reports nothing, and opens none', async (text) => {
    await say(text);
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });
});

describe('a matter that is not PLASCHEMA\'s (the phone line\'s rule, now on WhatsApp too)', () => {
  it.each([
    'There is no water in our area in Jos South for three weeks now',
    'I want to report a bad road in our village',
    'I want to file a complaint about refuse in our street',
    'The transformer in my area is broken',
    'I want to complain, teachers in our school have not come for two weeks',
    'Report a case of thieves in our area',
  ])('%j opens no case and says who can help', async (text) => {
    const res = await say(text);
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
    expect(res).toMatchObject({ intentDetected: 'NOT_PLASCHEMA', shouldHandoff: false });
    expect(res.replyText).toMatch(/PLASCHEMA health insurance helpline/);
    expect(res.replyText).toMatch(/Plateau State Government/);
  });

  it.each([
    'There is no water at our hospital since last week',
    'There is no light in the maternity ward, my wife delivered in the dark',
    'I want to complain, my PLASCHEMA card was taken by thieves',
    'I want to report the school that has not paid our health insurance premium',
  ])('%j is about care or cover, and still opens one', async (text) => {
    expect((await say(text)).intentDetected).toBe('CREATE_TICKET');
    expect(mockPrisma.ticket.create).toHaveBeenCalledTimes(1);
  });

  it('opens no case when the model calls it a complaint either', async () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({
      choices: [{ message: { content: '{"intent":"CREATE_TICKET","confidence":0.95}' } }],
    }), { status: 200 })) as any;
    try {
      expect((await say('Potholes everywhere, NEPA street lights dead')).intentDetected).toBe('NOT_PLASCHEMA');
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });
});

describe('questions go to the knowledge base, requests go to the tool', () => {
  it.each([
    'Who is the PLASCHEMA representative in Mangu?',
    'What is the cost of the informal plan?',
    'I want to know the cost of the informal plan',
    'Tell me about the appointment of the new Director General',
    'Where is the office for complaints in my area?',
    'Is there a hospital that takes the card in my community?',
    'How do I register my hospital with you?',
    'How much for the informal plan?',
  ])('%j is answered from the knowledge base', async (text) => {
    knows('cost informal plan appointment Director General representative office complaints hospital card community register: THE ANSWER');
    const res = await say(text);
    expect(res.replyText).toContain('THE ANSWER');
    expect(res.shouldHandoff).toBe(false);
    expect(flowState).toBeNull();
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it.each([
    'What is the cost of the informal plan?',
    'Where is the office for complaints in my area?',
    'How do I register my hospital with you?',
    'Tell me about the appointment of the new Director General',
  ])('%j starts no form, case or quote even when nothing is known', async (text) => {
    const res = await say(text);
    expect(res.intentDetected).toBe('AI_UNAVAILABLE');
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it.each([
    ['I want a quote', 'REQUEST_QUOTATION'],
    ['Can I get a quote for 50 staff?', 'REQUEST_QUOTATION'],
    ['book an appointment', 'FLOW_COLLECTING'],
    ['How do I book an appointment?', 'FLOW_COLLECTING'],
    ['When can I get an appointment?', 'FLOW_COLLECTING'],
    ['there are no drugs at my clinic', 'CREATE_TICKET'],
  ])('%j still works as a request', async (text, intent) => {
    knows('quote appointment drugs clinic THE ANSWER');
    expect((await say(text)).intentDetected).toBe(intent);
  });
});

describe('an emergency on WhatsApp is advised, never reported (owner, 25 Dec 2026)', () => {
  it.each([
    'My mother is not breathing',
    'There is a fire outbreak in my street',
    'Gunmen attacked our village',
    'There is a serious accident on the road, people are injured',
    'please this is an emergency',
  ])('%j: 112 at once, no officer alerted, nothing registered', async (text) => {
    const res = await say(text);
    expect(res.intentDetected).toBe('EMERGENCY');
    expect(res.replyText).toMatch(/112/);
    expect(res.replyText).not.toMatch(/officer|flagged|alerted|tell me where/i);
    expect(res.shouldHandoff).toBe(false);
    expect(res.handoffReason).toBeUndefined();
    expect(mockPrisma.ticket.create).not.toHaveBeenCalled();
  });

  it('somebody ill or hurt is sent to the nearest hospital too, and nobody else is', async () => {
    expect((await say('My mother is not breathing')).replyText).toMatch(/nearest hospital[\s\S]*without a referral letter/i);
    expect((await say('Gunmen attacked our village')).replyText).not.toMatch(/hospital/i);
  });

  it.each([
    'The hospital refused to treat my mother and she is bleeding heavily',
    'They refused my card and my wife is unconscious',
    'The nurse asked for money first and my son is having a seizure',
  ])('%j: the advice first, and the complaint about the hospital is still registered', async (text) => {
    const res = await say(text);
    expect(res.replyText).toMatch(/112[\s\S]*nearest hospital/i);
    expect(mockPrisma.ticket.create).toHaveBeenCalledTimes(1);
    expect(res.replyText).toContain(mockPrisma.ticket.create.mock.calls[0][0].data.ticketNumber);
    expect(res.shouldHandoff).toBe(false);
  });

  it('the advice still goes out when the complaint cannot be saved, and does not claim it was', async () => {
    mockPrisma.ticket.create.mockRejectedValue(new Error('database down'));
    const res = await say('The hospital refused to treat my mother and she is bleeding heavily');
    expect(res.replyText).toMatch(/112/);
    expect(res.replyText).not.toMatch(/reference|registered/i);
  });

  it('a phone call is unchanged', async () => {
    const res = await new ConversationOrchestrator().processIncomingMessage({ ...ctx(), channel: ChannelType.VOICE }, 'There is a fire outbreak in my street');
    expect(res.shouldHandoff).toBe(true);
  });
});

describe('a greeting is only a greeting', () => {
  it.each(['hello', 'Hi there!', 'Good morning sir', 'hey, good evening', 'Hello, how are you?', 'Hello 👋'])('%j is welcomed', async (text) => {
    expect((await say(text)).intentDetected).toBe('GREETING');
  });

  it.each(['Hello, who is the Director General?', 'History of PLASCHEMA', 'Hi, opening hours please'])('%j is answered', async (text) => {
    knows('Director General history plaschema opening hours THE ANSWER');
    expect((await say(text)).replyText).toContain('THE ANSWER');
  });
});

describe('a slot taken mid-booking', () => {
  it('is offered again for the same service', async () => {
    await say('I want to book a dental appointment');
    const service = flowState.collected._service;
    expect(service).toMatch(/dental/i);
    mockPrisma.booking.create.mockRejectedValue(
      Object.assign(new Error('conflicting key value violates exclusion constraint "bookings_no_overlap"'), { code: 'P2004' })
    );
    const res = await say('1');
    expect(res.replyText).toMatch(/someone took/i);
    expect(flowState.collected._service).toBe(service);
  });
});

describe('a stalled search provider', () => {
  const realFetch = globalThis.fetch;
  const realTimeout = AbortSignal.timeout;
  afterEach(() => {
    globalThis.fetch = realFetch;
    AbortSignal.timeout = realTimeout;
  });

  it.each(['embeddings', 'points/search'])('is given up on at %s, and the database search answers', async (stalled) => {
    process.env.OPENAI_API_KEY = 'sk-test';
    const limits: number[] = [];
    AbortSignal.timeout = ((ms: number) => {
      limits.push(ms);
      return realTimeout.call(AbortSignal, 20);
    }) as any;
    globalThis.fetch = ((url: any, init: any) => {
      if (!String(url).includes(stalled)) {
        return Promise.resolve(new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1] }] }), { status: 200 }));
      }
      return new Promise((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(init.signal.reason));
      });
    }) as any;
    knows('enrolment office THE ANSWER');

    const found = await new QdrantRAGService().searchKnowledgeBase('org_1', 'enrolment office');
    expect(found[0].content).toContain('THE ANSWER');
    expect(limits.length).toBeGreaterThan(0);
    expect(Math.max(...limits)).toBeLessThanOrEqual(3_000);
  }, 3_000);

  it('gives a batch of documents longer', async () => {
    process.env.OPENAI_API_KEY = 'sk-test';
    const limits: number[] = [];
    AbortSignal.timeout = ((ms: number) => {
      limits.push(ms);
      return realTimeout.call(AbortSignal, 5_000);
    }) as any;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1] }] }), { status: 200 })) as any;
    await new QdrantRAGService().upsertChunks('org_1', [{ chunkId: 'c', documentId: 'd', chunkIndex: 0, content: 'x' }]);
    expect(Math.min(...limits)).toBeGreaterThan(3_000);
  });
});

describe('emergency words', () => {
  it.each(['my child is convulsing', 'My son is having convulsions', 'Emergency! my wife is bleeding', 'He is having seizures', 'She has been bitten by a snake'])('%j is one', async (text) => {
    expect((await say(text)).intentDetected).toBe('EMERGENCY');
  });

  it.each(['Is seizure covered?', 'Does the plan cover road accident?', 'Does my insurance cover snake bite?'])('%j is a question about cover, and is answered', async (text) => {
    knows('seizure road accident snake bite plan cover insurance covered: THE ANSWER');
    const res = await say(text);
    expect(res.intentDetected).not.toBe('EMERGENCY');
  });

  it.each(['Is it covered, my wife is bleeding heavily?', 'Does the plan cover this, he is unconscious?', 'Is seizure covered? My son is having a seizure now'])('%j is still an emergency', async (text) => {
    expect((await say(text)).intentDetected).toBe('EMERGENCY');
  });
});
