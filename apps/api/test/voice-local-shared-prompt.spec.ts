/**
 * Audit of 14 Dec 2026: the part of the script sent before "## This call" (the
 * part the provider's prompt cache can share between calls) differed between
 * a new and a returning caller from about the 32,000th character on, because
 * the caller-type rules were cut out of its middle. It is now the same for
 * every call; the rules for this kind of caller are in the per-call part,
 * word for word, and each kind of caller still gets exactly the rules it got.
 */
import { personaFor } from '../src/agent-tools/agent-tool-catalog';
import { callSystemPrompt, CALLER_TYPE_POINTER, multilingualScript, scriptForCaller, scriptParts } from '../src/voice-local/call-setup';
import { agentPromptFor } from '../src/agent-tools/agent-tool-catalog';

const org: any = { name: 'Plateau State Contributory Healthcare Management Agency', slug: 'plaschema', timezone: 'Africa/Lagos', welcomeMessage: 'x' };
const persona = personaFor(org);
const HEADING = '\n\n## This call\n';
const prompt = (status: string, vars: Record<string, string> = {}, at = '2026-12-15T10:00:00Z') =>
  callSystemPrompt(org, persona, { sip_callerstatus: status, ...vars } as any, new Date(at));
const shared = (p: string) => p.slice(0, p.indexOf(HEADING));
const perCall = (p: string) => p.slice(p.indexOf(HEADING));
const RULE = /^ {2}- (RETURNING CALLER|NEW OR UNPROFILED CALLER|CORRECTIONS:)/;
const rules = (text: string) => text.split('\n').filter((l) => RULE.test(l));

describe('the shared part of the script', () => {
  it('is the same for every kind of caller, every caller and every time of day', () => {
    const all = [
      prompt('new'),
      prompt('withheld'),
      prompt('returning', { sip_callername: 'Steven', sip_callerlga: 'Jos South' }),
      prompt('partial', { sip_callername: 'Joy' }),
      prompt('unknown', {}, '2026-12-15T21:30:00Z'),
      prompt(''),
    ].map(shared);
    expect(new Set(all).size).toBe(1);
    expect(all[0].length).toBeGreaterThan(30_000);
  });

  it('holds no caller-type rule, only the pointer to it, once', () => {
    for (const status of ['new', 'returning', 'unknown']) {
      const s = shared(prompt(status));
      expect(rules(s)).toEqual([]);
      expect(s.split(CALLER_TYPE_POINTER).length - 1).toBe(1);
      expect(s).not.toMatch(/WHEN WE CALLED THEM/);
    }
  });
});

describe('the rules for this kind of caller', () => {
  it('are in the per-call part, and each kind of caller gets exactly the rules it got before, word for word', () => {
    const template = agentPromptFor(org, persona);
    for (const status of ['new', 'withheld', 'returning', 'partial', 'unknown', '']) {
      const before = rules(multilingualScript(scriptForCaller(template, status)));
      const now = rules(perCall(prompt(status)));
      expect({ status, now }).toEqual({ status, now: before });
    }
  });

  it('a new caller gets the new-caller steps only; a returning caller the returning and correction rules', () => {
    expect(rules(perCall(prompt('new'))).map((l) => l.slice(4, 20))).toEqual(['NEW OR UNPROFILE']);
    expect(rules(perCall(prompt('returning'))).map((l) => l.slice(4, 20))).toEqual(['RETURNING CALLER', 'CORRECTIONS: whe']);
  });

  it('scriptParts leaves out the rule for a call this line never places', () => {
    const t = 'a\n  - RETURNING CALLER r\n  - NEW OR UNPROFILED CALLER n\n- WHEN WE CALLED THEM x\n  - CORRECTIONS: c\nb';
    expect(scriptParts(t, 'returning')).toEqual({ shared: `a\n${CALLER_TYPE_POINTER}\nb`, thisCaller: ['  - RETURNING CALLER r', '  - CORRECTIONS: c'] });
    expect(scriptParts(t, 'new').thisCaller).toEqual(['  - NEW OR UNPROFILED CALLER n']);
  });
});
