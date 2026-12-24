import type { AIMessage } from '@langchain/core/messages';
import { z } from 'zod';

import { LlmError, type LlmRequest, type LlmResponse, type LlmUsage } from './types.js';

const count = z.int().min(0);
const cacheCount = count.nullish().transform((value) => value ?? 0);

/** The fields of a Messages API response that LangChain keeps in `response_metadata`. */
const responseMetadataSchema = z.object({
  stop_reason: z.string(),
  usage: z
    .object({
      input_tokens: count,
      cache_read_input_tokens: cacheCount,
      cache_creation_input_tokens: cacheCount,
      output_tokens: count,
    })
    // `usage_metadata` of LangChain adds the cache to the input; the raw counts do not overlap.
    .transform((usage): LlmUsage => ({
      inputTokens: usage.input_tokens,
      cacheReadTokens: usage.cache_read_input_tokens,
      cacheWriteTokens: usage.cache_creation_input_tokens,
      outputTokens: usage.output_tokens,
    })),
});

function textOf(message: AIMessage): string {
  if (typeof message.content === 'string') return message.content;
  return message.content
    .map((block) => (block.type === 'text' && typeof block.text === 'string' ? block.text : ''))
    .join('');
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Turns a provider message into a response. The stop reason is checked before any content: a
 * refused, truncated or schema-breaking message is never used. The output is validated again
 * with Zod because the API does not enforce length or range limits.
 */
export function interpretMessage<T>(message: AIMessage, request: LlmRequest<T>): LlmResponse<T> {
  const metadata = responseMetadataSchema.safeParse(message.response_metadata);
  if (!metadata.success) {
    throw new LlmError('provider_error', 'response without stop reason or usage', undefined, true);
  }
  const { stop_reason: stopReason, usage } = metadata.data;

  switch (stopReason) {
    case 'tool_use': {
      const toolCalls = message.tool_calls ?? [];
      if (toolCalls.length === 0) {
        throw new LlmError('invalid_output', 'tool_use without tool calls', usage);
      }
      return { kind: 'tool_calls', toolCalls, usage, message };
    }
    case 'end_turn':
    case 'stop_sequence': {
      const output = request.output.schema.safeParse(parseJson(textOf(message)));
      if (!output.success) {
        throw new LlmError('invalid_output', `does not match ${request.output.name}`, usage);
      }
      return { kind: 'output', output: output.data, usage, message };
    }
    case 'refusal':
      throw new LlmError('refusal', 'the model declined to answer', usage);
    case 'max_tokens':
    case 'model_context_window_exceeded':
      throw new LlmError('truncated', stopReason, usage);
    default:
      // Includes `schema_enforcement_failed`.
      throw new LlmError('invalid_output', `unexpected stop reason ${stopReason}`, usage);
  }
}
