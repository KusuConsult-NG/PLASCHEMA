import { agentPromptFor, TEAM_PERSONAS } from '../src/agent-tools/agent-tool-catalog';
import { FULL_ANSWER_NOTE, FULL_ANSWER_RULE } from '../src/agent-tools/full-answers';
import { loadPlaschemaFacilities, searchPlaschemaFacilitiesFastPath } from '../src/agent-tools/plaschema-facility-search';
import { searchPlaschemaInfoFastPath } from '../src/agent-tools/plaschema-info-search';
import { CachedSpeech } from '../src/voice-local/tts';
import { SentenceSplitter, type LlmEvent } from '../src/voice-local/llm';
import { knowledgeGuidance, VoiceSession } from '../src/voice-local/voice-session';
import { callSystemPrompt } from '../src/voice-local/call-setup';

/** The old rule, in any of the words it was given in. */
const MORE_LATER =
  /three (?:items )?at a time|two or three (?:names|at a time)|first three|here are the first|ask whether to continue|offer to share more|like to hear more|more details on|most important thing|one at a time\.$/im;

const spoken = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const says = (text: string, name: string) => spoken(text).includes(spoken(name));

describe('a facility question is answered with every facility, at once', () => {
  it('up to five: each with where it is, and nothing offered for later', () => {
    const r = searchPlaschemaFacilitiesFastPath('facilities in Wase')!;
    expect(r.totalCount).toBe(3);
    expect(r.facilities).toHaveLength(3);
    for (const f of r.facilities) expect(says(r.speak, f.name)).toBe(true);
    expect(r.speak).not.toMatch(MORE_LATER);
  });

  it('six to fifteen: how many, then every one named', () => {
    const r = searchPlaschemaFacilitiesFastPath('pharmacy in Mangu')!;
    expect(r.totalCount).toBe(6);
    expect(r.speak).toMatch(/\b6\b/);
    const all = loadPlaschemaFacilities().filter((f) => f.lga === 'Mangu' && f.services.includes('PHARMACY'));
    for (const f of all) expect(says(r.speak, f.name)).toBe(true);
    expect(r.speak).not.toMatch(MORE_LATER);
  });

  it('more than fifteen: the total, ten of them, one narrowing question, and the rest kept for the next turn', () => {
    const r = searchPlaschemaFacilitiesFastPath('pharmacy in Jos South')!;
    expect(r.totalCount).toBeGreaterThan(15);
    expect(r.speak).toContain(String(r.totalCount));
    expect(r.facilities).toHaveLength(10);
    for (const f of r.facilities) expect(says(r.speak, f.name)).toBe(true);
    expect(r.speak.match(/\?/g)).toHaveLength(1);
    expect(r.speak).toMatch(/which (?:part|area|town)/i);
    expect(r.others).toHaveLength(r.totalCount - 10);
    expect(r.speak).not.toMatch(MORE_LATER);
  });

  it('a caller asking for a hospital is not given pharmacies and laboratories', () => {
    const r = searchPlaschemaFacilitiesFastPath('hospitals in Jos South')!;
    expect(r.speak).toMatch(/hospitals and clinics/);
    const only = /^(PHARMACY|LABORATORY|RADIOLOGY)$/;
    for (const f of r.facilities) expect(f.services.every((s) => only.test(s))).toBe(false);
    expect(r.totalCount).toBeLessThan(loadPlaschemaFacilities().filter((f) => f.lga === 'Jos South').length);
    // Asked about facilities in general, all of them count.
    expect(searchPlaschemaFacilitiesFastPath('accredited facilities in Jos South')!.totalCount).toBe(57);
  });

  it('a place in the question is not taken for the name of one facility, but a named facility is found', () => {
    // The third place there is a pharmacy.
    expect(searchPlaschemaFacilitiesFastPath('accredited hospital Wase')!.totalCount).toBe(2);
    const dental = loadPlaschemaFacilities().filter((f) => f.services.includes('DENTAL')).length;
    expect(searchPlaschemaFacilitiesFastPath('dental clinic')!.totalCount).toBe(dental);
    for (const q of ['Is General Hospital Wase accredited?', 'General Hospital in Wase']) {
      const one = searchPlaschemaFacilitiesFastPath(q)!;
      expect(one.facilities.map((f) => f.name)).toEqual(['GENERAL HOSPITAL WASE']);
    }
  });

  it('two kinds asked for together are both given', () => {
    const both = searchPlaschemaFacilitiesFastPath('Which pharmacies and laboratories are in Mangu?')!;
    const count = (re: RegExp) => loadPlaschemaFacilities().filter((f) => f.lga === 'Mangu' && f.services.some((s) => re.test(s))).length;
    expect(both.totalCount).toBe(count(/PHARMACY|LABORATORY/));
    const all = searchPlaschemaFacilitiesFastPath('Which hospitals and pharmacies are in Mangu?')!;
    expect(all.totalCount).toBe(12);
  });

  it('a community is answered with its own, and the others in the LGA are counted', () => {
    const r = searchPlaschemaFacilitiesFastPath('pharmacy near Bukuru')!;
    for (const f of r.facilities) expect(`${f.name} ${f.address}`).toMatch(/bukuru/i);
    expect(r.speak).toMatch(/Another \d+ are elsewhere in Jos South/);
  });

  it('a list too long to say fits what the model is given', () => {
    const r = searchPlaschemaFacilitiesFastPath('pharmacies')!;
    expect(r.totalCount).toBe(r.facilities.length + r.others.length);
    expect(JSON.stringify(r).length).toBeLessThan(11_000);
  });

  it('a name shared by several facilities gives all of them', () => {
    const many = searchPlaschemaFacilitiesFastPath('Is ECWA accredited?');
    if (many) expect(many.facilities).toHaveLength(many.totalCount);
  });
});

it('every plan is given, with its price, and no offer of more', () => {
  for (const q of ['What health plans does PLASCHEMA have?', 'Which plans are there?', 'What plans do you offer?']) {
    const said = searchPlaschemaInfoFastPath(q)!.speak;
    expect(said).toMatch(/five/i);
    for (const plan of [/formal sector/i, /informal sector/i, /BHCPF/, /equity/i, /TISHIP/, /12,000/, /50,000/, /1\.75/, /3\.25/]) expect(said).toMatch(plan);
    expect(said).not.toMatch(MORE_LATER);
    expect(said).not.toMatch(/\?/);
  }
});

describe('one rule for how much to say', () => {
  const org = { name: 'PLASCHEMA', slug: 'plaschema', timezone: 'Africa/Lagos', welcomeMessage: null, aiPersonaPrompt: null } as any;
  const local = (o: any) => callSystemPrompt(o, Object.values(TEAM_PERSONAS)[0] as any, {} as any, new Date('2026-12-24T09:00:00Z'));
  it.each([
    ['the agency script', () => agentPromptFor(org)],
    ['the phone line', () => local(org)],
    ['a search result', () => knowledgeGuidance({ ok: true, speak: 'Five plans', data: { found: true } })],
  ])('%s says all at once, and never a few and then more', (_name, text) => {
    expect(text()).toMatch(/COMPLETE ANSWERS/);
    expect(text()).not.toMatch(MORE_LATER);
  });

  it('is written for PLASCHEMA: no projects or events of the State', () => {
    expect(`${FULL_ANSWER_RULE} ${FULL_ANSWER_NOTE}`).not.toMatch(/project|event|governor/i);
  });
});

it.each([
  ['The clinic is on D. B. Zang Junction road. It is open.', ['The clinic is on D. B. Zang Junction road.', 'It is open.']],
  ['The address ends with dot N G. Is there anything else?', ['The address ends with dot N G.', 'Is there anything else?']],
])("initials in a road's name are not the end of a sentence: %s", (text, pieces) => {
  const s = new SentenceSplitter();
  const out = [...text].flatMap((c) => s.push(c));
  expect([...out, s.flush()].filter(Boolean)).toEqual(pieces);
});

it('a caller quietly listening to a long answer is not hung up on', async () => {
  let offset = 0;
  let closed = false;
  let sent = 0;
  const s = new VoiceSession(
    {
      sendAudio: (f: Buffer) => void (sent += f.some((b) => b !== 0) ? 1 : 0),
      close: () => (closed = true),
      stt: async () => ({ send: () => undefined, close: () => undefined }),
      assistantVoice: new CachedSpeech({ name: 't', synthesize: async () => Buffer.alloc(8_000 * 16, 1) } as any, null),
      governorVoice: null,
      now: () => Date.now() + offset,
      llm: async function* (): AsyncGenerator<LlmEvent> {},
      tools: [],
      runTool: async () => ({ ok: true }),
      log: () => undefined,
    } as any,
    { systemPrompt: 'test', opening: 'Hello.', personal: [] } as any,
  );
  await s.start();
  await new Promise((r) => setTimeout(r, 300));
  offset += 200_000; // over three minutes since the caller last spoke, and the assistant is still speaking
  await new Promise((r) => setTimeout(r, 1_500));
  expect(sent).toBeGreaterThan(20);
  expect(closed).toBe(false);
  await s.finish('completed');
}, 15_000);
