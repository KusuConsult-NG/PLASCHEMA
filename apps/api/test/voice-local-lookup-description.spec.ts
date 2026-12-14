/**
 * 14 Dec 2026: gpt-6.2-sol looked a new caller up again on "Hello, can you hear
 * me?" because the catalog says "Look up the caller at the start of EVERY
 * conversation". The phone line looks the caller up before answering, so its
 * own description says not to; the catalog the other channels use is unchanged.
 */
import { agentToolCatalog } from '../src/agent-tools/agent-tool-catalog';
import { LOCAL_LOOKUP_DESCRIPTION, localToolDefinitions } from '../src/voice-local/voice-tools';

describe('lookup-customer on the phone line', () => {
  it('the voice line says the caller is already looked up; the shared catalog keeps its wording', () => {
    const local = localToolDefinitions().find((t) => t.function.name === 'lookup-customer')!;
    expect(local.function.description).toBe(LOCAL_LOOKUP_DESCRIPTION);
    expect(local.function.description).toMatch(/Do NOT call this at the start of the call/);
    const shared: any = (agentToolCatalog({ baseUrl: 'http://x.invalid', authorization: 'x' }) as any)['lookup-customer'].toolConfig;
    expect(shared.description).toMatch(/at the start of EVERY conversation/);
  });

  it('only lookup-customer is reworded', () => {
    const shared: any = agentToolCatalog({ baseUrl: 'http://x.invalid', authorization: 'x' });
    for (const t of localToolDefinitions()) {
      if (t.function.name === 'lookup-customer' || !shared[t.function.name]) continue;
      expect(t.function.description).toBe(shared[t.function.name].toolConfig.description);
    }
  });
});
