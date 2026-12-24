import { healthRoutes, metricsPlugin, registerErrorHandlers } from '@lever/service-kit';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';

import { createMetrics, type Metrics } from './metrics.js';

export interface AppDeps {
  logger: FastifyBaseLogger;
  /** Created when omitted. */
  metrics?: Metrics;
}

/** Builds the Fastify app. Dependencies are created by `main.ts` (or by the tests). */
export function buildApp(deps: AppDeps): FastifyInstance {
  const metrics = deps.metrics ?? createMetrics();
  const app = Fastify({ loggerInstance: deps.logger });

  registerErrorHandlers(app);
  app.register(metricsPlugin, { metrics });
  app.register(healthRoutes);

  return app;
}
