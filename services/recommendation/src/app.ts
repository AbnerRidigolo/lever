import {
  healthRoutes,
  metricsPlugin,
  registerErrorHandlers,
  type ApiKeyStore,
} from '@lever/service-kit';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';

import { createMetrics, type Metrics } from './metrics.js';
import { recommendationsRoutes, type Recommender } from './routes/recommendations.js';

export interface AppDeps {
  logger: FastifyBaseLogger;
  apiKeys: ApiKeyStore;
  recommend: Recommender;
  /** Created when omitted. */
  metrics?: Metrics;
}

/** Builds the Fastify app. Dependencies are created by `main.ts` (or by the tests). */
export function buildApp(deps: AppDeps): FastifyInstance {
  const metrics = deps.metrics ?? createMetrics();
  const app = Fastify({ loggerInstance: deps.logger });

  app.decorateRequest('auth', null);
  registerErrorHandlers(app);
  app.register(metricsPlugin, { metrics });
  app.register(healthRoutes);
  app.register(recommendationsRoutes, { apiKeys: deps.apiKeys, recommend: deps.recommend });

  return app;
}
