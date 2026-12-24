import type { AIMessage, BaseMessage } from '@langchain/core/messages';
import type { ToolCall } from '@langchain/core/messages/tool';
import type { z } from 'zod';

export const LLM_ERROR_REASONS = [
  'timeout',
  'rate_limited',
  'provider_error',
  'refusal',
  'truncated',
  'invalid_output',
  'recording_missing',
] as const;
export type LlmErrorReason = (typeof LLM_ERROR_REASONS)[number];

/** Tokens of one call; the three input counts never overlap (AC-6.1). */
export interface LlmUsage {
  /** Input that neither came from the cache nor was written to it. */
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
}

/** What the model sees of a tool. */
export interface AgentTool {
  name: string;
  description: string;
  schema: z.ZodType;
}

export interface LlmRequest<T> {
  /** Graph node that makes the call: key of the fake scripts and name in spans. */
  node: string;
  model: string;
  effort: 'low' | 'medium' | 'high';
  /** `between_tools` turns thinking off and exists only in claude-sonnet-5-5. */
  thinking?: 'adaptive' | 'between_tools' | undefined;
  /** Append-only: thinking blocks are valid only after the messages that produced them. */
  messages: BaseMessage[];
  tools?: readonly AgentTool[] | undefined;
  output: { name: string; schema: z.ZodType<T> };
  maxOutputTokens: number;
  signal: AbortSignal;
}

/** `message` goes back whole in the next request, thinking blocks included. */
export type LlmResponse<T> = { usage: LlmUsage; message: AIMessage } & (
  { kind: 'output'; output: T } | { kind: 'tool_calls'; toolCalls: readonly ToolCall[] }
);

export interface LlmClient {
  /** Throws `LlmError`; an aborted `signal` rethrows its own reason. */
  complete<T>(request: LlmRequest<T>): Promise<LlmResponse<T>>;
}

/**
 * Failure of an LLM call. The message never carries prompt or response content, so it can be
 * logged. When the provider answered, `usage` is set: the call was charged even though it failed.
 * `unanswered` means that the request may have been sent and no answer came: the provider may
 * have charged it, and nobody knows how much.
 */
export class LlmError extends Error {
  readonly reason: LlmErrorReason;
  readonly usage: LlmUsage | undefined;
  readonly unanswered: boolean;

  constructor(
    reason: LlmErrorReason,
    detail: string,
    usage?: LlmUsage,
    unanswered = reason === 'timeout',
  ) {
    super(`LLM call failed (${reason}): ${detail}`);
    this.name = 'LlmError';
    this.reason = reason;
    this.usage = usage;
    this.unanswered = unanswered;
  }
}
