import type { LlmUsage } from './llm';

/**
 * US dollars per million tokens, Standard processing, short context.
 *
 * gpt-6.2-sol: $2.00 input, $0.10 cached input, $2.50 cache write (30-minute
 * lifetime, 1.25 × input), $10.00 output. gpt-4.1: $2.00 input, $0.50 cached
 * input, $8.00 output, no write charge. Read from OpenAI's pricing and
 * prompt-caching pages (as quoted by search, 14 Dec 2026: the pages themselves
 * were not reachable from the session that wrote this). Check them again
 * before relying on a figure; LOCAL_VOICE_LLM_PRICES (JSON of the same shape,
 * keyed by model) replaces these without a release.
 */
export interface LlmPrices {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
}

const PRICES: Record<string, LlmPrices> = {
  'gpt-6.2-sol': { input: 2.0, cached: 0.1, cacheWrite: 2.5, output: 10.0 },
  'gpt-4.1': { input: 2.0, cached: 0.5, cacheWrite: 2.0, output: 8.0 },
};

export function llmPrices(model: string): LlmPrices | null {
  const raw = process.env.LOCAL_VOICE_LLM_PRICES?.trim();
  if (raw) {
    try {
      const p = JSON.parse(raw)?.[model];
      if (p && ['input', 'cached', 'cacheWrite', 'output'].every((k) => typeof p[k] === 'number' && p[k] >= 0)) return p;
    } catch {
      /* fall back to the built-in table */
    }
  }
  return PRICES[model] ?? null;
}

/**
 * What a request (or a sum of requests) cost, from the provider's own token
 * counts. Each input token is counted once: cached at the cached rate, written
 * at the write rate, the rest at the input rate. Reasoning tokens are already
 * inside `output`, so they are not added again. Null for a model with no price.
 */
export function llmCostUsd(model: string, u: LlmUsage): number | null {
  const p = llmPrices(model);
  if (!p) return null;
  const cached = Math.min(u.cached, u.prompt);
  const written = Math.min(u.cacheWrite ?? 0, u.prompt - cached);
  const plain = Math.max(0, u.prompt - cached - written);
  return (plain * p.input + cached * p.cached + written * p.cacheWrite + u.output * p.output) / 1_000_000;
}
