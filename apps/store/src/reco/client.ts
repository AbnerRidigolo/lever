import { SpanStatusCode, trace } from '@opentelemetry/api';
import {
  recommendationResponseSchema,
  type RecommendationRequest,
  type RecommendationResponse,
} from '@lever/schemas';

// Client of `POST /v1/recommendations` (store-003 D4). It never throws: every failure becomes
// an outcome the showcase turns into a fallback, so the page always renders (AC-6.6).

export type RecommendationFailure = 'timeout' | 'error' | 'invalid_response' | 'not_found';

export type RecommendationOutcome =
  | { kind: 'ok'; response: RecommendationResponse }
  | { kind: RecommendationFailure; status?: number };

export interface RecommendationClientOptions {
  baseUrl: string;
  /** Same API key as the SDK; the service resolves the environment from it. */
  apiKey: string | undefined;
  timeoutMs: number;
  fetch?: typeof fetch;
}

export type RecommendationRequestInput = Omit<RecommendationRequest, 'limit'> & { limit: number };

export type RecommendationClient = (
  request: RecommendationRequestInput,
) => Promise<RecommendationOutcome>;

const tracer = trace.getTracer('lever-store');

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

export function createRecommendationClient(
  options: RecommendationClientOptions,
): RecommendationClient {
  const doFetch = options.fetch ?? fetch;
  const url = `${options.baseUrl.replace(/\/$/, '')}/v1/recommendations`;

  return (request) =>
    tracer.startActiveSpan('recommendation.request', async (span) => {
      span.setAttribute('lever.reco.slot', request.slot);
      try {
        const outcome = await call(request);
        span.setAttribute('lever.reco.outcome', outcome.kind);
        if (outcome.kind !== 'ok')
          span.setStatus({ code: SpanStatusCode.ERROR, message: outcome.kind });
        return outcome;
      } finally {
        span.end();
      }
    });

  async function call(request: RecommendationRequestInput): Promise<RecommendationOutcome> {
    const signal = AbortSignal.timeout(options.timeoutMs);
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (options.apiKey !== undefined) headers.authorization = `Bearer ${options.apiKey}`;
    try {
      const response = await doFetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(request),
        signal,
      });
      if (response.status === 404) {
        void response.body?.cancel().catch(() => undefined);
        return { kind: 'not_found', status: 404 };
      }
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        return { kind: 'error', status: response.status };
      }
      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (isTimeout(error)) return { kind: 'timeout' };
        return { kind: 'invalid_response', status: response.status };
      }
      const parsed = recommendationResponseSchema.safeParse(body);
      return parsed.success
        ? { kind: 'ok', response: parsed.data }
        : { kind: 'invalid_response', status: response.status };
    } catch (error) {
      return isTimeout(error) ? { kind: 'timeout' } : { kind: 'error' };
    }
  }
}
