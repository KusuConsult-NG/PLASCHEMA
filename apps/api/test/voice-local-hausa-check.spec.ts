/**
 * 14 Dec 2026, conversation check on gpt-6.2-sol: B5 failed a correct Hausa
 * reply as "did not answer in Hausa", because the check's word list was too
 * short. A check that fails a right answer hides real failures among false ones.
 */
import { HAUSA } from '../src/voice-local/conversation-check';

describe("the conversation check's Hausa pattern", () => {
  it('recognises the Hausa reply that was failed', () => {
    expect(HAUSA.test('To, Steven, za mu yi magana da Hausa. Me ya sa ka kira Plas-cheh-ma yau?')).toBe(true);
  });

  it('still recognises the replies it did before', () => {
    expect(HAUSA.test('Sannu, yaya zan iya taimaka maka?')).toBe(true);
  });

  it('does not take English replies for Hausa', () => {
    for (const en of [
      'Thank you for confirming that, Steven. Please tell me the reason for your call.',
      'The Informal Sector Plan costs twelve thousand naira per year for one person.',
      'I can switch to Hausa for you. What would you like help with today?',
    ]) expect(HAUSA.test(en)).toBe(false);
  });
});
