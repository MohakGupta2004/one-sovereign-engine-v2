import type { Usage } from './openai-client';

// USD per 1 million tokens. Source: OpenAI pricing page (checked 2026-12-12).
// Add a line here when an extractor starts using a new model.
const PRICES_PER_MILLION: {
  [model: string]: { input: number; cachedInput: number; output: number };
} = {
  'gpt-5.4-mini': { input: 0.75, cachedInput: 0.075, output: 4.5 },
};
const TOKENS_PER_PRICE_UNIT = 1_000_000;

// USD cost of one call. Cached tokens are part of input_tokens but billed at the cached price.
export function calculateCost(model: string, usage: Usage): number {
  const price = PRICES_PER_MILLION[model];
  if (!price) throw new Error(`No price for model ${model}`);

  const cached = usage.cached_input_tokens ?? 0;
  const uncached = usage.input_tokens - cached;
  const total =
    uncached * price.input + cached * price.cachedInput + usage.output_tokens * price.output;
  return total / TOKENS_PER_PRICE_UNIT;
}
