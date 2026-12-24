import { SpanStatusCode } from '@opentelemetry/api';
import { beforeEach, describe, expect, it } from 'vitest';

import {
  currentTraceId,
  setLlmUsage,
  withLlmSpan,
  withNodeSpan,
  withRunSpan,
  withToolSpan,
} from '../src/tracing.js';
import { spans } from './span-recorder.js';

beforeEach(() => {
  spans.reset();
});

const llmCall = (promptContent?: string) =>
  withLlmSpan(
    {
      node: 'draft',
      model: 'claude-sonnet-5-5',
      ...(promptContent === undefined ? {} : { promptContent }),
    },
    (span) => {
      setLlmUsage(span, { inputTokens: 1200, outputTokens: 300 });
      return Promise.resolve('ok');
    },
  );

describe('tracing', () => {
  it('004/NFR-008: a run produces nested spans for node, tool and LLM call', async () => {
    let traceId: string | null = null;
    await withRunSpan({ id: 'run-1', kind: 'report' }, async () => {
      traceId = currentTraceId();
      await withNodeSpan('loadContext', () =>
        withToolSpan('getExperiment', () => Promise.resolve()),
      );
      await withNodeSpan('draft', () => llmCall());
    });

    const run = spans.named('agent.run report');
    const load = spans.named('agent.node loadContext');
    const draft = spans.named('agent.node draft');
    expect(run.attributes).toMatchObject({ 'lever.run.id': 'run-1', 'lever.run.kind': 'report' });
    expect(load.parentSpanContext?.spanId).toBe(run.spanContext().spanId);
    expect(draft.parentSpanContext?.spanId).toBe(run.spanContext().spanId);
    expect(spans.named('execute_tool getExperiment').parentSpanContext?.spanId).toBe(
      load.spanContext().spanId,
    );
    expect(spans.named('chat claude-sonnet-5-5').parentSpanContext?.spanId).toBe(
      draft.spanContext().spanId,
    );
    expect(traceId).toBe(run.spanContext().traceId);
    expect(currentTraceId()).toBeNull();
  });

  it('004/NFR-008: LLM spans carry gen_ai attributes and no prompt content by default', async () => {
    await llmCall();
    expect(spans.named('chat claude-sonnet-5-5').attributes).toEqual({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-5-5',
      'gen_ai.usage.input_tokens': 1200,
      'gen_ai.usage.output_tokens': 300,
      'lever.node': 'draft',
    });

    spans.reset();
    await llmCall('[{"role":"user"}]');
    expect(spans.named('chat claude-sonnet-5-5').attributes['gen_ai.input.messages']).toBe(
      '[{"role":"user"}]',
    );
  });

  it('004/NFR-008: a failing span records the error and rethrows it', async () => {
    const failure = new TypeError('params: the question of the user');
    await expect(withNodeSpan('draft', () => Promise.reject(failure))).rejects.toBe(failure);

    const span = spans.named('agent.node draft');
    expect(span.status).toEqual({ code: SpanStatusCode.ERROR, message: 'TypeError' });
    expect(span.attributes['error.type']).toBe('TypeError');
    expect(span.events.map((event) => event.name)).toEqual(['exception']);
    // The message may carry user text (NFR-007).
    expect(JSON.stringify(span.events)).not.toContain('question');
  });
});
