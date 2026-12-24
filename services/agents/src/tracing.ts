import { SpanKind, SpanStatusCode, trace, type Attributes, type Span } from '@opentelemetry/api';

const tracer = trace.getTracer('lever-agents');

export interface SpanOptions {
  attributes?: Attributes;
  kind?: SpanKind;
}

/** What a span may say about a failure: the class of the error, never its message. */
function errorType(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

/**
 * Runs `work` inside an active span, a child of the current one, and ends the span when it
 * settles. Failures are recorded and rethrown. Only the type of the error is recorded: messages
 * of database errors carry query parameters, such as the question of the user (section 8.3).
 */
export function withSpan<T>(
  name: string,
  options: SpanOptions,
  work: (span: Span) => Promise<T>,
): Promise<T> {
  return tracer.startActiveSpan(name, options, async (span) => {
    try {
      return await work(span);
    } catch (error) {
      const type = errorType(error);
      span.setAttribute('error.type', type);
      span.recordException({ name: type, message: type });
      span.setStatus({ code: SpanStatusCode.ERROR, message: type });
      throw error;
    } finally {
      span.end();
    }
  });
}

/** Span of a whole graph execution. */
export function withRunSpan<T>(
  run: { id: string; kind: string },
  work: (span: Span) => Promise<T>,
): Promise<T> {
  return withSpan(
    `agent.run ${run.kind}`,
    { attributes: { 'lever.run.id': run.id, 'lever.run.kind': run.kind } },
    work,
  );
}

/** Span of one graph node. */
export function withNodeSpan<T>(node: string, work: () => Promise<T>): Promise<T> {
  return withSpan(`agent.node ${node}`, { attributes: { 'lever.node': node } }, work);
}

/** Span of one tool call. */
export function withToolSpan<T>(tool: string, work: () => Promise<T>): Promise<T> {
  return withSpan(
    `execute_tool ${tool}`,
    { attributes: { 'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': tool } },
    work,
  );
}

export interface LlmSpanInput {
  node: string;
  model: string;
  /** Set only when recording content is allowed (AGENTS_TRACE_PROMPT_CONTENT, never in chat). */
  promptContent?: string;
}

export interface LlmSpanUsage {
  /** Every input token, cached or not, as the semantic conventions define it. */
  inputTokens: number;
  outputTokens: number;
}

/** Records token usage on the span of an LLM call, also when the call failed after a response. */
export function setLlmUsage(span: Span, usage: LlmSpanUsage): void {
  span.setAttributes({
    'gen_ai.usage.input_tokens': usage.inputTokens,
    'gen_ai.usage.output_tokens': usage.outputTokens,
  });
}

/** Span of one LLM call, with the `gen_ai.*` semantic attributes (NFR-008). */
export function withLlmSpan<T>(input: LlmSpanInput, work: (span: Span) => Promise<T>): Promise<T> {
  return withSpan(
    `chat ${input.model}`,
    {
      kind: SpanKind.CLIENT,
      attributes: {
        'gen_ai.operation.name': 'chat',
        'gen_ai.provider.name': 'anthropic',
        'gen_ai.request.model': input.model,
        'lever.node': input.node,
        ...(input.promptContent === undefined
          ? {}
          : { 'gen_ai.input.messages': input.promptContent }),
      },
    },
    work,
  );
}

/** Trace id of the active span, stored with the run (AC-6.1); null without a tracer. */
export function currentTraceId(): string | null {
  const traceId = trace.getActiveSpan()?.spanContext().traceId;
  return traceId === undefined || /^0+$/.test(traceId) ? null : traceId;
}
