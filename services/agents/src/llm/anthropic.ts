import { ChatAnthropic } from '@langchain/anthropic';
import type { AIMessage } from '@langchain/core/messages';

import { toProviderSchema } from './json-schema.js';
import { interpretMessage } from './response.js';
import { LlmError, type LlmClient, type LlmRequest, type LlmResponse } from './types.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com';
const MAX_RETRIES = 1;

export interface AnthropicLlmClientOptions {
  apiKey: string;
  /** Total time of a call, retry included. */
  timeoutMs: number;
  /** Local server in tests. */
  baseUrl?: string;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('status' in error)) return undefined;
  return typeof error.status === 'number' ? error.status : undefined;
}

/** Failures that happen before the request leaves. */
const NOT_SENT_CODES: ReadonlySet<unknown> = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN']);

function wasNotSent(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('code' in error && NOT_SENT_CODES.has(error.code)) return true;
  return 'cause' in error && wasNotSent(error.cause);
}

/** Claude through `@langchain/anthropic` (spec 004, Q1; plan D14; ADR-018). */
export class AnthropicLlmClient implements LlmClient {
  private readonly options: AnthropicLlmClientOptions;

  constructor(options: AnthropicLlmClientOptions) {
    this.options = options;
  }

  async complete<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
    request.signal.throwIfAborted();
    const deadline = AbortSignal.timeout(this.options.timeoutMs);
    const signal = AbortSignal.any([request.signal, deadline]);

    let message: AIMessage;
    try {
      message = await this.invoke(request, signal);
    } catch (error) {
      request.signal.throwIfAborted();
      if (deadline.aborted) {
        throw new LlmError('timeout', `no answer in ${this.options.timeoutMs} ms`);
      }
      // The provider error is not attached: its message may quote the request.
      const status = statusOf(error);
      const detail = status === undefined ? 'connection failed' : `HTTP ${status}`;
      throw new LlmError(
        status === 429 ? 'rate_limited' : 'provider_error',
        detail,
        undefined,
        // An HTTP error is an answer without a charge; a lost connection says nothing.
        status === undefined && !wasNotSent(error),
      );
    }
    return interpretMessage(message, request);
  }

  private invoke<T>(request: LlmRequest<T>, signal: AbortSignal): Promise<AIMessage> {
    // One instance per call: `maxTokens` given to `withConfig` is ignored.
    const model = new ChatAnthropic({
      model: request.model,
      apiKey: this.options.apiKey,
      // Always explicit, so no environment variable can redirect prompts to another host.
      anthropicApiUrl: this.options.baseUrl ?? ANTHROPIC_API_URL,
      maxTokens: request.maxOutputTokens,
      maxRetries: MAX_RETRIES,
      ...(request.thinking === undefined ? {} : { thinking: { type: request.thinking } }),
      // Spans of the SDK would duplicate the ones of `tracing.ts`.
      clientOptions: { openTelemetry: false, authToken: null },
    });
    return model.invoke(request.messages, {
      signal,
      // Not `withStructuredOutput`: by default it forces a tool, which these models reject.
      outputConfig: {
        effort: request.effort,
        format: { type: 'json_schema', schema: toProviderSchema(request.output.schema) },
      },
      ...(request.tools === undefined || request.tools.length === 0
        ? {}
        : {
            tools: request.tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              input_schema: { ...toProviderSchema(tool.schema), type: 'object' as const },
              strict: true,
            })),
          }),
    });
  }
}
