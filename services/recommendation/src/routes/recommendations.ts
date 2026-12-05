import {
  recommendationRequestSchema,
  recommendationResponseSchema,
  type RecommendationRequest,
  type RecommendationResponse,
} from '@lever/schemas';
import {
  HttpError,
  authOf,
  requireApiKey,
  type ApiKeyStore,
  type AuthenticatedKey,
} from '@lever/service-kit';
import type { FastifyPluginCallback } from 'fastify';

/** Answers one validated request for the environment of the API key. */
export type Recommender = (
  auth: AuthenticatedKey,
  request: RecommendationRequest,
) => Promise<RecommendationResponse>;

export interface RecommendationsRouteOptions {
  apiKeys: ApiKeyStore;
  recommend: Recommender;
}

/** `POST /v1/recommendations` (section 10): authenticated, Zod on the way in and out. */
export const recommendationsRoutes: FastifyPluginCallback<RecommendationsRouteOptions> = (
  app,
  options,
  done,
) => {
  app.post(
    '/v1/recommendations',
    { preHandler: requireApiKey(options.apiKeys) },
    async (request): Promise<RecommendationResponse> => {
      const parsed = recommendationRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        throw new HttpError(
          'bad_request',
          'Invalid recommendation request',
          parsed.error.issues.map((issue) => ({
            path: issue.path.map(String).join('.'),
            message: issue.message,
          })),
        );
      }
      const response = await options.recommend(authOf(request), parsed.data);
      return recommendationResponseSchema.parse(response);
    },
  );

  done();
};
