import type { LlmUsage } from './types.js';

/** Thousandths of a micro-dollar per token, so every price is an integer. */
interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

/** Dollars per million tokens, which is the same as micro-dollars per token. */
const usdPerMillion = (
  input: number,
  cacheWrite: number,
  cacheRead: number,
  output: number,
): Price => ({
  input: Math.round(input * 1_000),
  cacheWrite: Math.round(cacheWrite * 1_000),
  cacheRead: Math.round(cacheRead * 1_000),
  output: Math.round(output * 1_000),
});

/**
 * Prices of the Claude API checked on 2026-12-23 (plan T8), with the 5-minute cache. The price of
 * Haiku is the one of prompts up to 100 thousand tokens, far above the ceiling of any run.
 */
const PRICES: Readonly<Record<string, Price>> = {
  'claude-sonnet-5-5': usdPerMillion(2, 2.5, 0.1, 10),
  'claude-sonnet-5-6': usdPerMillion(2, 2.5, 0.1, 10),
  'claude-haiku-5-5': usdPerMillion(0.1, 0.125, 0.01, 0.5),
  'claude-opus-5-5': usdPerMillion(4, 5, 0.2, 20),
};

function priceOf(model: string): Price {
  const price = Object.hasOwn(PRICES, model) ? PRICES[model] : undefined;
  if (price === undefined) {
    throw new Error(`No price for model "${model}": add it to src/llm/pricing.ts`);
  }
  return price;
}

/** Called at boot: a model without a price would spend without being counted. */
export function assertPriced(models: Iterable<string>): void {
  for (const model of models) priceOf(model);
}

/** Cost of one call in micro-dollars, rounded up. */
export function costOf(model: string, usage: LlmUsage): number {
  const price = priceOf(model);
  return Math.ceil(
    (usage.inputTokens * price.input +
      usage.cacheWriteTokens * price.cacheWrite +
      usage.cacheReadTokens * price.cacheRead +
      usage.outputTokens * price.output) /
      1_000,
  );
}

/** Most a run can cost within its ceiling: all the input written to the cache. */
export function maxCostOf(
  model: string,
  ceiling: { inputTokens: number; outputTokens: number },
): number {
  return costOf(model, {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: ceiling.inputTokens,
    outputTokens: ceiling.outputTokens,
  });
}
