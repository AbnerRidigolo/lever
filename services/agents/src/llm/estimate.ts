import { canonicalJson, describeRequest } from './request-hash.js';
import type { LlmRequest, LlmUsage } from './types.js';

/** Fewer bytes per token than any text the agents send, so the estimate stays above the truth. */
const BYTES_PER_TOKEN = 2;
/** Tokens the provider adds for tools and structured outputs. */
const PROVIDER_OVERHEAD_TOKENS = 500;

/**
 * Upper estimate of a call whose usage never came back: all the output it was allowed, and the
 * whole request written to the cache, which is the most expensive input.
 */
export function estimateMaxUsage<T>(request: LlmRequest<T>): LlmUsage {
  const bytes = Buffer.byteLength(canonicalJson(describeRequest(request)));
  return {
    inputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: Math.ceil(bytes / BYTES_PER_TOKEN) + PROVIDER_OVERHEAD_TOKENS,
    outputTokens: request.maxOutputTokens,
  };
}
