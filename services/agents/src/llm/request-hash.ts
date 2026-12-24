import { createHash } from 'node:crypto';

import { AIMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages';

import { toProviderSchema } from './json-schema.js';
import type { LlmRequest } from './types.js';

/** JSON with the keys of every object sorted, so equal values have equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, current: unknown) =>
    typeof current === 'object' && current !== null && !Array.isArray(current)
      ? Object.fromEntries(
          Object.entries(current).sort(([left], [right]) => (left < right ? -1 : 1)),
        )
      : current,
  );
}

function describeMessage(message: BaseMessage): Record<string, unknown> {
  return {
    type: message.type,
    content: message.content,
    ...(message instanceof AIMessage && (message.tool_calls ?? []).length > 0
      ? { toolCalls: message.tool_calls?.map(({ id, name, args }) => ({ id, name, args })) }
      : {}),
    ...(message instanceof ToolMessage ? { toolCallId: message.tool_call_id } : {}),
  };
}

/**
 * The parts of a request that decide the answer. The output limit, the signal and the node stay
 * out: the limit depends on what the run has already spent.
 */
export function describeRequest<T>(request: LlmRequest<T>): Record<string, unknown> {
  return {
    model: request.model,
    effort: request.effort,
    thinking: request.thinking ?? null,
    messages: request.messages.map(describeMessage),
    tools: (request.tools ?? []).map((tool) => ({
      name: tool.name,
      description: tool.description,
      schema: toProviderSchema(tool.schema),
    })),
    output: { name: request.output.name, schema: toProviderSchema(request.output.schema) },
  };
}

/** Name of the recording of a request (FR-011). */
export function hashRequest<T>(request: LlmRequest<T>): string {
  return createHash('sha256')
    .update(canonicalJson(describeRequest(request)))
    .digest('hex');
}
