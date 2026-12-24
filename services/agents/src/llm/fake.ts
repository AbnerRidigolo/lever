import { AIMessage } from '@langchain/core/messages';
import type { ToolCall } from '@langchain/core/messages/tool';

import { interpretMessage } from './response.js';
import {
  LlmError,
  type LlmClient,
  type LlmRequest,
  type LlmResponse,
  type LlmUsage,
} from './types.js';

type FakeResult =
  { output: unknown; usage?: LlmUsage } | { toolCalls: ToolCall[]; usage?: LlmUsage } | LlmError;

/** A scripted answer, a scripted failure, or a function of the request that returns one. */
export type FakeStep =
  FakeResult | ((request: LlmRequest<unknown>) => FakeResult | Promise<FakeResult>);

/** Steps by graph node, consumed in order. */
export type FakeScript = Readonly<Record<string, readonly FakeStep[]>>;

export const FAKE_USAGE: LlmUsage = {
  inputTokens: 100,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 20,
};

function toMessage(result: Exclude<FakeResult, LlmError>): AIMessage {
  const usage = result.usage ?? FAKE_USAGE;
  const calls = 'toolCalls' in result ? result.toolCalls : [];
  return new AIMessage({
    content: 'output' in result ? JSON.stringify(result.output) : '',
    tool_calls: calls,
    response_metadata: {
      stop_reason: calls.length > 0 ? 'tool_use' : 'end_turn',
      usage: {
        input_tokens: usage.inputTokens,
        cache_read_input_tokens: usage.cacheReadTokens,
        cache_creation_input_tokens: usage.cacheWriteTokens,
        output_tokens: usage.outputTokens,
      },
    },
  });
}

/** Deterministic client that follows a script; used by tests and by AGENTS_LLM_MODE=fake. */
export class FakeLlmClient implements LlmClient {
  /** Every request received, in order. */
  readonly requests: LlmRequest<unknown>[] = [];
  private readonly script: FakeScript;
  private readonly position = new Map<string, number>();

  constructor(script: FakeScript = {}) {
    this.script = script;
  }

  async complete<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
    request.signal.throwIfAborted();
    this.requests.push(request);
    const index = this.position.get(request.node) ?? 0;
    this.position.set(request.node, index + 1);
    const step = this.script[request.node]?.[index];
    // A bug of the script, not a failure of the provider: never an LlmError.
    if (step === undefined) {
      throw new Error(`fake script of node "${request.node}" has no step ${index + 1}`);
    }
    const result = typeof step === 'function' ? await step(request) : step;
    request.signal.throwIfAborted();
    if (result instanceof LlmError) throw result;
    return interpretMessage(toMessage(result), request);
  }
}
