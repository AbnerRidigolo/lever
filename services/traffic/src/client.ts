import { createLeverClient, type LeverClient, type LeverLogger } from '@lever/sdk';

/** Batch and queue sizes for bulk traffic (plan-traffic, D6). */
export const TRAFFIC_MAX_BATCH_SIZE = 500;
export const TRAFFIC_MAX_QUEUE_SIZE = 200_000;

export interface TrafficClientConfig {
  apiKey: string;
  decisionUrl: string;
  collectorUrl: string;
  logger?: LeverLogger;
}

/** One `LeverClient` per run, sending events to the collector. */
export function createTrafficClient(config: TrafficClientConfig): LeverClient {
  return createLeverClient({
    apiKey: config.apiKey,
    baseUrl: config.decisionUrl,
    ...(config.logger === undefined ? {} : { logger: config.logger }),
    events: {
      url: config.collectorUrl,
      maxBatchSize: TRAFFIC_MAX_BATCH_SIZE,
      maxQueueSize: TRAFFIC_MAX_QUEUE_SIZE,
      flushIntervalMs: 1000,
      closeTimeoutMs: 30_000,
    },
  });
}
