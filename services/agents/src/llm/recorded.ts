import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { AIMessage } from '@langchain/core/messages';
import { z } from 'zod';

import { describeRequest, hashRequest } from './request-hash.js';
import { interpretMessage } from './response.js';
import { LlmError, type LlmClient, type LlmRequest, type LlmResponse } from './types.js';

/** `services/agents/evals/recordings`, from `src/llm` and from `dist/llm`. */
export const RECORDINGS_DIR = fileURLToPath(new URL('../../evals/recordings', import.meta.url));

const recordingSchema = z.object({
  hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** What was asked, for review and for the scan of recorded prompts (NFR-007). */
  request: z.record(z.string(), z.unknown()),
  response: z.object({
    content: z.union([z.string(), z.array(z.looseObject({ type: z.string() }))]),
    toolCalls: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        args: z.record(z.string(), z.unknown()),
        type: z.literal('tool_call'),
      }),
    ),
    stopReason: z.string(),
    usage: z.object({
      input_tokens: z.int(),
      cache_read_input_tokens: z.int(),
      cache_creation_input_tokens: z.int(),
      output_tokens: z.int(),
    }),
  }),
});
export type Recording = z.infer<typeof recordingSchema>;

const isMissingFile = (error: unknown): boolean =>
  error instanceof Error && 'code' in error && error.code === 'ENOENT';

/** Replays recorded answers by request hash. A missing recording never reaches the network. */
export class RecordedLlmClient implements LlmClient {
  private readonly directory: string;

  constructor(directory: string = RECORDINGS_DIR) {
    this.directory = directory;
  }

  async complete<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
    request.signal.throwIfAborted();
    const hash = hashRequest(request);
    let text: string;
    try {
      text = await readFile(join(this.directory, `${hash}.json`), 'utf8');
    } catch (error) {
      if (!isMissingFile(error)) throw error;
      throw new LlmError('recording_missing', `node ${request.node}, hash ${hash}`);
    }
    const { response } = recordingSchema.parse(JSON.parse(text));
    const message = new AIMessage({
      content: response.content,
      tool_calls: response.toolCalls,
      response_metadata: { stop_reason: response.stopReason, usage: response.usage },
    });
    return interpretMessage(message, request);
  }
}

/** Calls another client (the real one) and saves its answers. Only used to record again. */
export class RecordingLlmClient implements LlmClient {
  private readonly inner: LlmClient;
  private readonly directory: string;

  constructor(inner: LlmClient, directory: string = RECORDINGS_DIR) {
    this.inner = inner;
    this.directory = directory;
  }

  async complete<T>(request: LlmRequest<T>): Promise<LlmResponse<T>> {
    const response = await this.inner.complete(request);
    const { message, usage } = response;
    const recording = recordingSchema.parse({
      hash: hashRequest(request),
      request: describeRequest(request),
      response: {
        content: message.content,
        toolCalls: (message.tool_calls ?? []).map(({ id, name, args }) => ({
          id,
          name,
          args,
          type: 'tool_call',
        })),
        stopReason: message.response_metadata.stop_reason,
        usage: {
          input_tokens: usage.inputTokens,
          cache_read_input_tokens: usage.cacheReadTokens,
          cache_creation_input_tokens: usage.cacheWriteTokens,
          output_tokens: usage.outputTokens,
        },
      },
    } satisfies Record<keyof Recording, unknown>);
    await mkdir(this.directory, { recursive: true });
    const path = join(this.directory, `${recording.hash}.json`);
    await writeFile(path, `${JSON.stringify(recording, null, 2)}\n`, 'utf8');
    return response;
  }
}
