/**
 * Two script rules tightened on the customer-care line after its gpt-6.2-sol
 * conversation check (14 Dec 2026), carried over to PLASCHEMA: the decline
 * wording, and a number choice that is not a confirmation.
 */
import { KNOWLEDGE_RULE } from '../src/voice-local/call-setup';
import { localToolDefinitions } from '../src/voice-local/voice-tools';

const tool = (name: string) => localToolDefinitions().find((t) => t.function.name === name)!;

describe('script rules tightened on 14 Dec 2026', () => {
  it("a question the records do not answer is declined in the script's own words", () => {
    expect(KNOWLEDGE_RULE).toMatch(/in these words in English: "I don't have that information"/);
    expect(KNOWLEDGE_RULE).toMatch(/never "I couldn't verify" or "I couldn't find"/);
  });

  it('saying which number to use is not the yes that books a callback', () => {
    expect(tool('request-callback').function.description).toMatch(/"use the number I am calling from"\) is not that yes/);
  });

  it('the tools keep their order (part of the cached prefix)', () => {
    const names = localToolDefinitions().map((t) => t.function.name);
    expect(names[names.length - 1]).toBe('end_call');
    expect(new Set(names).size).toBe(names.length);
  });
});
