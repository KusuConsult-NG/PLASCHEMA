/**
 * The Director General opens every call the helpline answers (owner, 31 Dec
 * 2026), from three approved files in the DG's voice (cloned on Spitch, with
 * the DG's authorisation); without them the assistant says the same words in
 * its own voice. Nothing is made in the DG's voice on a call.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { firstMessageFor, personaFor, renderWelcome } from '../src/agent-tools/agent-tool-catalog';
import { callerVariablesFor, profileOf } from '../src/agent-tools/caller-profile';
import { renderedWelcome } from '../src/common/welcome-message';
import { callOpening, callWelcome, LANGUAGE_QUESTION, returningOpening } from '../src/voice-local/call-setup';
import { DG_LINES, dgRecordings } from '../src/voice-local/dg-greeting';
import { wavFile } from '../src/voice-local/pcm';
import { assistantStaticLines } from '../src/voice-local/prerender';
import { CachedSpeech } from '../src/voice-local/tts';
import { openingSentences, VoiceSession } from '../src/voice-local/voice-session';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { WELCOME_MESSAGE, PERSONA_PROMPT } = require('../../../scripts/setup-plaschema.js');

const org: any = { name: 'PLASCHEMA', slug: 'plaschema', timezone: 'Africa/Lagos', welcomeMessage: WELCOME_MESSAGE, aiPersonaPrompt: PERSONA_PROMPT };
const MORNING = new Date('2026-12-31T07:00:00Z');
const DG = 'Good morning, and welcome to the Plass-chema customer support helpline. Our virtual assistant is here to help you.';
const NAME_AND_PLACE = 'May I have your full name and where you are calling from?';
const newCaller = callerVariablesFor(profileOf(null)) as any;
const persona = personaFor(org);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const folder = (names: string[], fill = 7) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dg-'));
  for (const n of names) fs.writeFileSync(path.join(dir, `${n}.wav`), wavFile(Buffer.alloc(1600, fill), 1, 8000));
  return dir;
};
const ALL = ['good-morning', 'good-afternoon', 'good-evening'];

describe('the words', () => {
  it('are the owner\'s, with the DG\'s part marked', () => {
    expect(renderWelcome(org, MORNING)).toBe(
      `<dg>${DG}</dg> <break time="1.0s" /> I'm Sarah, the virtual assistant with the Plass-chema. To help us resolve your issue and follow up with you, ` +
        `this call is being recorded and your personal details will be logged into our customer support system. ${NAME_AND_PLACE}`,
    );
  });

  it('a new caller: the DG, a pause, the assistant, the language, then the name and place', () => {
    const opening = callOpening(org, persona, newCaller, MORNING, undefined, { askLanguage: true });
    expect(openingSentences(opening)).toEqual([
      { kind: 'dg', text: DG },
      { kind: 'break', ms: 1000 },
      { kind: 'assistant', text: "I'm Sarah, the virtual assistant with the Plass-chema." },
      { kind: 'assistant', text: expect.stringMatching(/^To help us resolve .* customer support system\.$/) },
      { kind: 'assistant', text: LANGUAGE_QUESTION },
    ]);
    expect(callWelcome(org, persona, newCaller, MORNING)).toBe(NAME_AND_PLACE);
  });

  it('the conversation-start greeting, which has no marks, does not remove the DG', () => {
    const opening = callOpening(org, persona, newCaller, MORNING, 'Good morning, Ada, welcome back.', { askLanguage: true });
    expect(openingSentences(opening)[0]).toEqual({ kind: 'dg', text: DG });
  });

  it('a returning caller hears the DG too, is not welcomed twice, and is never asked their name', () => {
    const o = returningOpening(persona, 'Welcome back, Ada Musa. Are you still calling from Bukuru?', { askLanguage: true, org, now: MORNING })!;
    expect(o).toBe(`<dg>${DG}</dg> <break time="1.0s" /> It's good to hear from you again, Ada Musa. I'm Sarah. This call is recorded. ${LANGUAGE_QUESTION}`);
  });

  it('nowhere else are the marks seen or read out', () => {
    expect(firstMessageFor(org)).not.toMatch(/<\/?dg>/);
    const other = renderedWelcome(org, MORNING);
    expect(other).toMatch(/^Good morning, and welcome to the Plass-chema customer support helpline\./);
    expect(other).not.toMatch(/[<>{}]/);
    expect(other).toMatch(/How can I help you today\?$/);
  });
});

describe('the recordings', () => {
  it('the three files are in the project, for the phone line, each a few seconds long', () => {
    const rec = dgRecordings()!;
    for (const line of DG_LINES) {
      const seconds = rec(line)!.length / 16_000;
      expect(seconds).toBeGreaterThan(4);
      expect(seconds).toBeLessThan(9);
    }
  });

  it('each time of day plays its own', () => {
    const rec = dgRecordings(folder(ALL))!;
    for (const line of DG_LINES) expect(rec(line)!.length).toBeGreaterThan(0);
  });

  it('are used only when all three are there', () => {
    expect(dgRecordings(folder(['good-morning']))).toBeNull();
    expect(dgRecordings(path.join(os.tmpdir(), 'no-such-dg'))).toBeNull();
  });

  it('a damaged file is not played, and does not stop calls', () => {
    const dir = folder(ALL);
    fs.writeFileSync(path.join(dir, 'good-evening.wav'), 'not a wav');
    expect(dgRecordings(dir)).toBeNull();
  });

  it('are not played for words the DG did not record', () => {
    expect(dgRecordings(folder(ALL))!('Good morning, and welcome to another office.')).toBeNull();
  });

  it('the greeting the server holds is one the DG recorded, at every time of day', () => {
    const at = ['07:00', '12:30', '18:00'].map((t) => new Date(`2026-12-31T${t}:00Z`));
    const said = at.map((d) => (openingSentences(renderWelcome(org, d))[0] as any).text);
    expect(said).toEqual([...DG_LINES]);
  });
});

describe('on the call', () => {
  async function opening(dg: ((t: string) => Buffer | null) | null) {
    const made: string[] = [];
    const frames: Buffer[] = [];
    const s = new VoiceSession(
      {
        sendAudio: (f: Buffer) => frames.push(f),
        close: () => undefined,
        stt: async () => ({ send: () => undefined, close: () => undefined }),
        assistantVoice: new CachedSpeech({ name: 't', voice: 'v', synthesize: async (t: string) => (made.push(t), Buffer.alloc(320, 1)) } as any, null),
        dgRecording: dg,
        llm: async function* () {},
        tools: [],
        runTool: async () => ({ ok: true }),
        log: () => undefined,
      } as any,
      { systemPrompt: 'test', opening: callOpening(org, persona, newCaller, MORNING, undefined, { askLanguage: true }), personal: [], nameOnFile: false, askLanguage: true },
    );
    await s.start();
    await wait(200);
    const transcript = (s as any).transcript.map((t: any) => t.message).join(' ');
    await s.finish('completed');
    return { made, frames, transcript };
  }

  it('plays the recording, and the assistant\'s voice never says the DG\'s words', async () => {
    const r = await opening(dgRecordings(folder(ALL)));
    expect(r.made.join(' ')).not.toMatch(/welcome to the Plass-chema/);
    expect(r.made[0]).toMatch(/^I'm Sarah/);
    expect(r.frames.some((f) => f.includes(Buffer.alloc(16, 7)))).toBe(true);
    expect(r.transcript).toContain('Our virtual assistant is here to help you.');
  });

  it('without recordings the assistant says them', async () => {
    expect((await opening(null)).made).toContain(DG);
  });
});

it('without recordings, the assistant\'s own reading is ready on disk for every time of day', () => {
  for (const line of DG_LINES) expect(assistantStaticLines(org)).toContain(line);
});
