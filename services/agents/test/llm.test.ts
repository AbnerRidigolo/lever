import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AIMessage, HumanMessage, SystemMessage, ToolMessage } from '@langchain/core/messages';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

import { AnthropicLlmClient } from '../src/llm/anthropic.js';
import { createLlmClient } from '../src/llm/create.js';
import { FAKE_USAGE, FakeLlmClient } from '../src/llm/fake.js';
import { RecordedLlmClient, RecordingLlmClient } from '../src/llm/recorded.js';
import { hashRequest } from '../src/llm/request-hash.js';
import { LlmError, type LlmRequest } from '../src/llm/types.js';
import { messageBody, startAnthropicStub, type AnthropicStub } from './anthropic-stub.js';
import { HOOK_TIMEOUT_MS } from './helpers.js';
import { spans } from './span-recorder.js';

const answerSchema = z.object({ text: z.string().min(1).max(20) });
type Answer = z.infer<typeof answerSchema>;

const request = (overrides: Partial<LlmRequest<Answer>> = {}): LlmRequest<Answer> => ({
  node: 'draft',
  model: 'claude-sonnet-5-5',
  effort: 'low',
  thinking: 'between_tools',
  messages: [new SystemMessage('You write reports.'), new HumanMessage('Go.')],
  output: { name: 'answer', schema: answerSchema },
  maxOutputTokens: 321,
  signal: new AbortController().signal,
  ...overrides,
});

const lookup = { name: 'lookup', description: 'Reads data.', schema: z.strictObject({}) };
const text = (value: unknown) => ({ type: 'text', text: JSON.stringify(value) });
const DEADLINE_MS = 60_000;

let stub: AnthropicStub;
let directory: string;

beforeAll(async () => {
  stub = await startAnthropicStub();
  directory = await mkdtemp(join(tmpdir(), 'lever-recordings-'));
}, HOOK_TIMEOUT_MS);

afterAll(async () => {
  await stub.close();
  await rm(directory, { recursive: true, force: true });
}, HOOK_TIMEOUT_MS);

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const anthropic = (timeoutMs = DEADLINE_MS) =>
  new AnthropicLlmClient({ apiKey: 'sk-ant-fictitious', timeoutMs, baseUrl: stub.baseUrl });

async function failure(work: Promise<unknown>): Promise<LlmError> {
  const error: unknown = await work.then(
    () => new Error('expected a failure'),
    (reason: unknown) => reason,
  );
  if (!(error instanceof LlmError)) throw error;
  return error;
}

describe('createLlmClient', () => {
  it('004/FR-012: the client is chosen by AGENTS_LLM_MODE', () => {
    const env = { AGENTS_LLM_TIMEOUT_MS: 1_000, ANTHROPIC_API_KEY: 'sk-ant-fictitious' };
    expect(createLlmClient({ ...env, AGENTS_LLM_MODE: 'fake' })).toBeInstanceOf(FakeLlmClient);
    expect(createLlmClient({ ...env, AGENTS_LLM_MODE: 'recorded' })).toBeInstanceOf(
      RecordedLlmClient,
    );
    expect(createLlmClient({ ...env, AGENTS_LLM_MODE: 'live' })).toBeInstanceOf(AnthropicLlmClient);
    expect(() =>
      createLlmClient({
        AGENTS_LLM_TIMEOUT_MS: 1_000,
        AGENTS_LLM_MODE: 'live',
        ANTHROPIC_API_KEY: undefined,
      }),
    ).toThrow(/ANTHROPIC_API_KEY/);
  });
});

describe('AnthropicLlmClient', () => {
  it('004/FR-012: structured output is sent as output_config.format without tool_choice or sampling parameters', async () => {
    // Variables that LangChain would use to redirect the prompts.
    vi.stubEnv('LANGSMITH_GATEWAY', 'http://127.0.0.1:1');
    vi.stubEnv('ANTHROPIC_BASE_URL', 'http://127.0.0.1:1');
    stub.reply({ body: messageBody([text({ text: 'ok' })]) });
    spans.reset();
    const response = await anthropic().complete(request({ tools: [lookup] }));

    expect(response).toMatchObject({ kind: 'output', output: { text: 'ok' } });
    expect(stub.requests).toHaveLength(1);
    const [sent] = stub.requests;
    expect(sent?.headers.authorization).toBe('Bearer sk-ant-fictitious');
    expect(sent?.body).toMatchObject({
      model: 'claude-sonnet-5-5',
      max_tokens: 321,
      thinking: { type: 'between_tools' },
      system: 'You write reports.',
      output_config: {
        effort: 'low',
        format: {
          type: 'json_schema',
          schema: { type: 'object', additionalProperties: false, required: ['text'] },
        },
      },
      tools: [
        {
          name: 'lookup',
          strict: true,
          input_schema: { type: 'object', properties: {}, additionalProperties: false },
        },
      ],
    });
    for (const name of ['tool_choice', 'temperature', 'top_p', 'top_k']) {
      expect(sent?.body).not.toHaveProperty(name);
    }
    // The SDK adds no span of its own; `tracing.ts` creates it.
    expect(spans.all()).toEqual([]);
  });

  it('004/FR-012: thinking blocks are sent back unchanged with tool results', async () => {
    const content = [
      { type: 'thinking', thinking: '', signature: 'signed-by-the-provider' },
      { type: 'tool_use', id: 'toolu_1', name: 'lookup', input: {} },
    ];
    stub.reply({ body: messageBody(content, { stop_reason: 'tool_use' }) });
    const first = request({ tools: [lookup], thinking: 'adaptive' });
    const response = await anthropic().complete(first);
    if (response.kind !== 'tool_calls') throw new Error('expected tool calls');
    expect(response.toolCalls).toMatchObject([{ id: 'toolu_1', name: 'lookup', args: {} }]);

    stub.reply({ body: messageBody([text({ text: 'ok' })]) });
    await anthropic().complete({
      ...first,
      messages: [
        ...first.messages,
        response.message,
        new ToolMessage({ content: '{"users":10}', tool_call_id: 'toolu_1' }),
      ],
    });
    expect(stub.requests[0]?.body.messages).toEqual([
      { role: 'user', content: expect.anything() as unknown },
      { role: 'assistant', content },
      {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: '{"users":10}' }],
      },
    ]);
  });

  it('004/AC-6.1: usage separates uncached input, cache read, cache write and output tokens', async () => {
    stub.reply({
      body: messageBody([text({ text: 'ok' })], {
        usage: {
          input_tokens: 11,
          cache_read_input_tokens: 2_000,
          cache_creation_input_tokens: 300,
          output_tokens: 7,
        },
      }),
    });
    expect((await anthropic().complete(request())).usage).toEqual({
      inputTokens: 11,
      cacheReadTokens: 2_000,
      cacheWriteTokens: 300,
      outputTokens: 7,
    });
    stub.reply({
      body: messageBody([text({ text: 'ok' })], {
        usage: { input_tokens: 11, cache_read_input_tokens: null, output_tokens: 7 },
      }),
    });
    expect((await anthropic().complete(request())).usage).toEqual({
      inputTokens: 11,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 7,
    });
  });

  it('004/NFR-010: timeout, 429, 5xx, refusal, truncation and invalid output map to LlmError reasons', async () => {
    const apiError = (status: number, type: string) => ({
      status,
      body: { type: 'error', error: { type, message: 'quoted prompt' } },
    });
    const ok = (content: unknown[], stopReason?: string) => ({
      body: messageBody(content, stopReason === undefined ? {} : { stop_reason: stopReason }),
    });
    const cases = [
      [apiError(429, 'rate_limit_error'), 'rate_limited'],
      [apiError(500, 'api_error'), 'provider_error'],
      [apiError(529, 'overloaded_error'), 'provider_error'],
      [apiError(400, 'invalid_request_error'), 'provider_error'],
      [ok([], 'refusal'), 'refusal'],
      [ok([{ type: 'text', text: '{"text":"o' }], 'max_tokens'), 'truncated'],
      [ok([text({ text: 'ok' })], 'schema_enforcement_failed'), 'invalid_output'],
      [ok([], 'tool_use'), 'invalid_output'],
      [ok([{ type: 'text', text: 'not json' }]), 'invalid_output'],
      // Valid for the API, which ignores length limits, and invalid for Zod.
      [ok([text({ text: 'x'.repeat(21) })]), 'invalid_output'],
      [{ body: { ...messageBody([text({ text: 'ok' })]), usage: null } }, 'provider_error'],
    ] as const;
    for (const [reply, reason] of cases) {
      stub.reply(reply);
      const error = await failure(anthropic().complete(request()));
      expect(error.reason).toBe(reason);
      expect(error.message).not.toContain('quoted prompt');
      expect(error.cause).toBeUndefined();
    }

    // The server never answers, so the outcome does not depend on the speed of the machine.
    stub.reply('hang');
    expect((await failure(anthropic(50).complete(request()))).reason).toBe('timeout');
  });

  it('004/AC-6.3: an error says whether the provider may have charged a call without usage', async () => {
    stub.reply('hang');
    expect(await failure(anthropic(50).complete(request()))).toMatchObject({ unanswered: true });
    stub.reply({ body: { ...messageBody([text({ text: 'ok' })]), usage: null } });
    expect(await failure(anthropic().complete(request()))).toMatchObject({ unanswered: true });
    stub.reply({ status: 400, body: { type: 'error', error: { type: 'x', message: 'x' } } });
    expect(await failure(anthropic().complete(request()))).toMatchObject({ unanswered: false });
    // Nobody listens on this port any more: nothing was sent.
    const closed = await startAnthropicStub();
    await closed.close();
    const nobody = new AnthropicLlmClient({
      apiKey: 'sk-ant-fictitious',
      timeoutMs: DEADLINE_MS,
      baseUrl: closed.baseUrl,
    });
    expect(await failure(nobody.complete(request()))).toMatchObject({
      reason: 'provider_error',
      unanswered: false,
    });
    stub.reply('drop');
    expect(await failure(anthropic().complete(request()))).toMatchObject({
      reason: 'provider_error',
      unanswered: true,
    });
  });

  it('004/NFR-010: a transient failure is retried once', async () => {
    stub.reply(
      { status: 500, body: { type: 'error', error: { type: 'api_error', message: 'x' } } },
      { body: messageBody([text({ text: 'ok' })]) },
    );
    expect(await anthropic().complete(request())).toMatchObject({ output: { text: 'ok' } });
    expect(stub.requests).toHaveLength(2);
  });

  it('004/NFR-010: an aborted run rethrows the reason of its signal', async () => {
    const controller = new AbortController();
    const reason = new Error('run deadline');
    stub.reply('hang');
    const pending = anthropic().complete(request({ signal: controller.signal }));
    const settled = expect(pending).rejects.toBe(reason);
    await vi.waitFor(() => {
      expect(stub.requests).toHaveLength(1);
    }, DEADLINE_MS);
    controller.abort(reason);
    await settled;
  });

  it('004/AC-6.1: a refused or invalid response still reports its usage', async () => {
    for (const [content, stopReason] of [
      [[], 'refusal'],
      [[{ type: 'text', text: '{' }], 'max_tokens'],
      [[{ type: 'text', text: 'not json' }], 'end_turn'],
      [[], 'schema_enforcement_failed'],
    ] as const) {
      stub.reply({
        body: messageBody([...content], {
          stop_reason: stopReason,
          usage: { input_tokens: 40, output_tokens: 9 },
        }),
      });
      const error = await failure(anthropic().complete(request()));
      expect(error.usage).toEqual({
        inputTokens: 40,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 9,
      });
    }
  });
});

describe('FakeLlmClient', () => {
  it('004/FR-012: the fake client follows its script per node', async () => {
    const refusal = new LlmError('refusal', 'scripted', FAKE_USAGE);
    const fake = new FakeLlmClient({
      draft: [
        { toolCalls: [{ id: 'c1', name: 'lookup', args: {}, type: 'tool_call' }] },
        (received) => ({ output: { text: received.model.slice(0, 6) } }),
        refusal,
        { output: { wrong: true } },
      ],
      revise: [{ output: { text: 'revised' } }],
    });
    expect(await fake.complete(request())).toMatchObject({
      kind: 'tool_calls',
      toolCalls: [{ id: 'c1' }],
      usage: FAKE_USAGE,
    });
    expect(await fake.complete(request({ node: 'revise' }))).toMatchObject({
      output: { text: 'revised' },
    });
    expect(await fake.complete(request())).toMatchObject({ output: { text: 'claude' } });
    await expect(fake.complete(request())).rejects.toBe(refusal);
    expect((await failure(fake.complete(request()))).reason).toBe('invalid_output');
    await expect(fake.complete(request())).rejects.toThrow(/no step 5/);
    expect(fake.requests).toHaveLength(6);
  });
});

describe('recordings', () => {
  it('004/FR-011: a recorded response is replayed by request hash', async () => {
    const content = [
      { type: 'thinking', thinking: '', signature: 'signed' },
      { type: 'tool_use', id: 'toolu_1', name: 'lookup', input: {} },
    ];
    stub.reply(
      { body: messageBody(content, { stop_reason: 'tool_use' }) },
      { body: messageBody([text({ text: 'ok' })]) },
    );
    const recorder = new RecordingLlmClient(anthropic(), directory);
    const withTools = request({ tools: [lookup] });
    const live = [await recorder.complete(withTools), await recorder.complete(request())];
    expect((await readdir(directory)).sort()).toEqual(
      [`${hashRequest(withTools)}.json`, `${hashRequest(request())}.json`].sort(),
    );

    const replay = new RecordedLlmClient(directory);
    const replayed = [await replay.complete(withTools), await replay.complete(request())];
    expect(stub.requests).toHaveLength(2);
    for (const [index, response] of replayed.entries()) {
      expect(response.kind).toBe(live[index]?.kind);
      expect(response.usage).toEqual(live[index]?.usage);
      expect(response.message.content).toEqual(live[index]?.message.content);
    }
    // The prompt is kept for review; the API key is not.
    const saved = await readFile(join(directory, `${hashRequest(request())}.json`), 'utf8');
    expect(saved).toContain('You write reports.');
    expect(saved).not.toContain('sk-ant');
  });

  it('004/FR-011: a missing recording fails without any network call', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const missing = request({ messages: [new HumanMessage('Never recorded.')] });
    const error = await failure(new RecordedLlmClient(directory).complete(missing));
    expect(error.reason).toBe('recording_missing');
    expect(error.message).toContain(hashRequest(missing));
    expect(fetchSpy).not.toHaveBeenCalled();
    await expect(
      new RecordedLlmClient(join(directory, `${hashRequest(request())}.json`)).complete(request()),
    ).rejects.not.toBeInstanceOf(LlmError);
  });

  it('004/FR-011: the hash ignores key order and output limit and changes with prompt, model or schema', () => {
    const withArgs = (args: Record<string, unknown>, id?: string) =>
      request({
        messages: [
          new AIMessage({
            ...(id === undefined ? {} : { id }),
            content: '',
            tool_calls: [{ id: 't', name: 'lookup', args, type: 'tool_call' }],
          }),
          new ToolMessage({ content: 'x', tool_call_id: 't' }),
        ],
      });
    expect(hashRequest(withArgs({ a: 1, b: 2 }, 'run-1'))).toBe(
      hashRequest(withArgs({ b: 2, a: 1 }, 'run-2')),
    );

    const base = hashRequest(request());
    expect(
      hashRequest(request({ maxOutputTokens: 1, signal: AbortSignal.abort(), node: 'other' })),
    ).toBe(base);
    const different = [
      request({ messages: [new HumanMessage('Go.')] }),
      request({ model: 'claude-haiku-5-5' }),
      request({ effort: 'high' }),
      request({ thinking: 'adaptive' }),
      request({ tools: [lookup] }),
      request({
        output: { name: 'answer', schema: answerSchema.extend({ extra: z.string().optional() }) },
      }),
    ].map(hashRequest);
    expect(new Set([base, ...different]).size).toBe(different.length + 1);
  });
});
