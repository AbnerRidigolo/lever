import type { AgentsEnv } from '../env.js';
import { AnthropicLlmClient } from './anthropic.js';
import { FakeLlmClient, type FakeScript } from './fake.js';
import { RecordedLlmClient } from './recorded.js';
import type { LlmClient } from './types.js';

/** The client of AGENTS_LLM_MODE (FR-012). */
export function createLlmClient(
  env: Pick<AgentsEnv, 'AGENTS_LLM_MODE' | 'ANTHROPIC_API_KEY' | 'AGENTS_LLM_TIMEOUT_MS'>,
  options: { fakeScript?: FakeScript } = {},
): LlmClient {
  switch (env.AGENTS_LLM_MODE) {
    case 'fake':
      return new FakeLlmClient(options.fakeScript);
    case 'recorded':
      return new RecordedLlmClient();
    case 'live':
      if (env.ANTHROPIC_API_KEY === undefined) throw new Error('ANTHROPIC_API_KEY is not set');
      return new AnthropicLlmClient({
        apiKey: env.ANTHROPIC_API_KEY,
        timeoutMs: env.AGENTS_LLM_TIMEOUT_MS,
      });
  }
}
