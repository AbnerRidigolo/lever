import { healthRoutes, metricsPlugin, registerErrorHandlers } from '@lever/service-kit';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';

import { createMetrics, type Metrics } from './metrics.js';
import { conversationRoutes } from './routes/conversations.js';
import { guardianRoutes } from './routes/guardian.js';
import { reportRoutes } from './routes/reports.js';
import { createRunServices, type RunServicesOptions } from './runs/services.js';

export interface AppDeps extends RunServicesOptions {
  logger: FastifyBaseLogger;
  serviceToken: string;
  /** How long shutdown waits for the runs in progress. */
  shutdownGraceMs: number;
  /** Interval of the comments in a chat stream that is waiting for the answer. */
  keepAliveMs?: number;
  /** Created when omitted. */
  metrics?: Metrics;
}

/** Builds the Fastify app. Dependencies are created by `main.ts` (or by the tests). */
export function buildApp(deps: AppDeps): FastifyInstance {
  const { logger, serviceToken } = deps;
  const metrics = deps.metrics ?? createMetrics();
  const services = createRunServices(deps, metrics, logger);
  const app = Fastify({
    loggerInstance: logger,
    // `preClose` waits for the runs and their streams: what is left are idle connections, which
    // would hold the shutdown.
    forceCloseConnections: true,
  });

  registerErrorHandlers(app);
  app.decorateRequest('consoleUserId', null);
  app.addHook('onReady', () => services.stale.start());
  app.addHook('preClose', async () => {
    services.stale.stop();
    await services.active.close(deps.shutdownGraceMs);
  });
  // Admitted by a request that was still open when `preClose` ended.
  app.addHook('onClose', () => services.active.close(0));
  app.register(metricsPlugin, { metrics });
  app.register(healthRoutes);
  app.register(reportRoutes, { services, serviceToken });
  app.register(guardianRoutes, { services, serviceToken });
  app.register(conversationRoutes, {
    services,
    serviceToken,
    ...(deps.keepAliveMs === undefined ? {} : { keepAliveMs: deps.keepAliveMs }),
  });

  return app;
}
