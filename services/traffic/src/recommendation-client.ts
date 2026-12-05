import {
  recommendationRequestSchema,
  recommendationResponseSchema,
  type RecommendationResponse,
} from '@lever/schemas';
import type { z } from 'zod';

import { TrafficRunError } from './drivers/sdk.js';
import type { FetchLike } from './drivers/http.js';

export interface RecommendationClientConfig {
  baseUrl: string;
  apiKey: string;
  timeoutMs?: number;
  fetch?: FetchLike;
}

export interface RecommendationClient {
  recommend(request: z.input<typeof recommendationRequestSchema>): Promise<RecommendationResponse>;
}

/**
 * `POST /v1/recommendations` with the run's API key (003, plan-traffic D7). Request and response
 * are validated with the shared schemas; any failure is a `TrafficRunError`, never swallowed.
 */
export function createRecommendationClient(
  config: RecommendationClientConfig,
): RecommendationClient {
  const doFetch: FetchLike = config.fetch ?? ((input, init) => fetch(input, init));
  const url = new URL('/v1/recommendations', config.baseUrl).toString();
  return {
    async recommend(input) {
      const request = recommendationRequestSchema.safeParse(input);
      if (!request.success) {
        throw new TrafficRunError(`invalid recommendation request: ${request.error.message}`);
      }
      let response: Response;
      let body: unknown;
      try {
        response = await doFetch(url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.apiKey}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(request.data),
          signal: AbortSignal.timeout(config.timeoutMs ?? 5_000),
        });
        body = await response.json();
      } catch (error) {
        throw new TrafficRunError(`recommendation request failed: ${(error as Error).message}`, {
          cause: error,
        });
      }
      if (!response.ok) {
        throw new TrafficRunError(
          `recommendation service answered ${String(response.status)}: ${JSON.stringify(body)}`,
        );
      }
      const parsed = recommendationResponseSchema.safeParse(body);
      if (!parsed.success) {
        throw new TrafficRunError(`invalid recommendation response: ${parsed.error.message}`);
      }
      return parsed.data;
    },
  };
}
