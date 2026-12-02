/**
 * The PLASCHEMA Helpline's call script: what it asks, and what it must never
 * carry over from the State contact centre it was forked from.
 *
 * Replaces state-script-wording.spec.ts, which held the State document's
 * sector questions (roads, schools, government offices). The same discipline
 * applies: the complaint questions are held word for word, so a reword or a
 * dropped question fails here instead of passing unnoticed.
 */
import {
  SYSTEM_PROMPT,
  agentPromptFor,
  isPlaschemaOrg,
  isPlateauStateOrg,
  personaFor,
} from '../src/agent-tools/agent-tool-catalog';
import { HELPLINE_FAREWELL, HELPLINE_NAME } from '../src/helpline';

const COMPLAINT_QUESTIONS = [
  'Which hospital, clinic or pharmacy is involved, and where is it?',
  'Could you explain what happened?',
  'When did this incident occur?',
  'Were you asked to pay any money? If so, how much, and for what?',
  'Do you have your PLASCHEMA ID number with you?',
  'Is anyone currently in need of urgent medical attention?',
];
const GENERAL_FOLLOW_UP =
  'Is there any additional information, evidence or detail you would like us to include in your complaint?';

const plaschema = {
  name: 'PLASCHEMA',
  slug: 'plaschema',
  timezone: 'Africa/Lagos',
  welcomeMessage: '{greeting}! Thank you for calling the PLASCHEMA Helpline. My name is {name}. How can I help you today?',
  aiPersonaPrompt: 'Your name is Sarah. You answer the PLASCHEMA Helpline.',
};
const prompt = agentPromptFor(plaschema);
const quoted = (q: string) => `"${q}"`;

describe('the PLASCHEMA call script', () => {
  it('asks the complaint questions word for word, in order', () => {
    let from = 0;
    for (const q of COMPLAINT_QUESTIONS) {
      const at = SYSTEM_PROMPT.indexOf(quoted(q), from);
      expect(at).toBeGreaterThan(-1);
      from = at;
    }
    expect(SYSTEM_PROMPT).toContain(quoted(GENERAL_FOLLOW_UP));
  });

  it('skips what the caller has already said', () => {
    expect(SYSTEM_PROMPT).toMatch(/ONLY the questions below that the caller has not already answered/);
  });

  it('covers every kind of PLASCHEMA call', () => {
    for (const kind of ['plans, benefits or the scheme', 'enrolment', 'Finding a hospital, clinic or pharmacy', 'enrolment is active', 'lost or damaged PLASCHEMA ID card', 'complaint about a facility', 'medical emergency']) {
      expect(SYSTEM_PROMPT).toContain(kind);
    }
  });

  it('never says a caller is or is not covered: the line cannot see enrolment records', () => {
    expect(SYSTEM_PROMPT).toContain('Never say a caller is or is not covered.');
  });

  it('closes with the helpline name', () => {
    expect(SYSTEM_PROMPT).toContain(`"${HELPLINE_FAREWELL.en}"`);
    expect(HELPLINE_FAREWELL.en).toContain(HELPLINE_NAME);
  });
});

describe('PLASCHEMA is not the State contact centre', () => {
  it('is recognised as PLASCHEMA, not as the State', () => {
    expect(isPlaschemaOrg(plaschema)).toBe(true);
    expect(isPlateauStateOrg(plaschema)).toBe(false);
    expect(isPlateauStateOrg({ name: 'Plateau State Government Citizen Contact Centre', slug: 'plateau-state', welcomeMessage: null })).toBe(true);
  });

  it('answers as Sarah', () => {
    expect(personaFor(plaschema).name).toBe('Sarah');
  });

  it('keeps enrolment and appointment booking, which the State line removes', () => {
    expect(prompt).toContain('## Registering a Caller for a Service');
    expect(prompt).toMatch(/Before proposing ANY appointment time/);
  });

  it('carries none of the State contact centre in its prompt', () => {
    for (const state of [
      'Citizen Contact Centre',
      'how may the Plateau State Government assist you',
      'plateaustate.gov.ng',
      'December Tourism Month',
      'Ramnap',
      'State team',
      'targetMda,',
      'PICTDA',
    ]) {
      expect(prompt).not.toContain(state);
    }
  });
});
