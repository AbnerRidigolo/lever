import type { FastifyBaseLogger } from 'fastify';

import type { Metrics } from '../metrics.js';
import { buildCatalog, reportLoadFailures, type CatalogHolder } from './model-catalog.js';
import type { LoadVersionFn } from './model-loader.js';
import { snapshotFingerprint, type ModelRegistry } from './model-registry.js';

interface Refreshable {
  refresh(): Promise<void>;
}

export interface ReloaderOptions {
  registry: ModelRegistry;
  loadVersion: LoadVersionFn;
  holder: CatalogHolder;
  productFeatures: Refreshable;
  popularity: Refreshable;
  metrics: Pick<Metrics, 'modelLoadErrors' | 'registryErrors'>;
  logger: FastifyBaseLogger;
  /** Registry polling interval (plan D3). */
  pollMs: number;
  /** Popularity recomputation interval. */
  popularityRefreshMs: number;
  now?: () => number;
}

/**
 * Polls the registry and swaps the catalog when it changes (AC-5.6, plan D3). A new catalog is
 * swapped in only once every model it needs is loaded and verified; if any fails, the previous
 * catalog stays and the next poll tries again. The first load swaps whatever loaded, so the
 * service starts with the healthy pairs.
 */
export class Reloader {
  private fingerprint: string | null = null;
  private loadedOnce = false;
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private popularityAt = Number.NEGATIVE_INFINITY;
  private readonly now: () => number;

  constructor(private readonly options: ReloaderOptions) {
    this.now = options.now ?? Date.now;
  }

  /** Checks the registry once; true when a new catalog was swapped in. */
  async refreshModels(): Promise<boolean> {
    const { registry, holder, loadVersion, metrics, logger } = this.options;
    let snapshot;
    try {
      snapshot = await registry.snapshot();
    } catch (error) {
      metrics.registryErrors.inc();
      logger.error({ err: error }, 'failed to read the model registry, keeping the current models');
      return false;
    }

    const fingerprint = snapshotFingerprint(snapshot);
    if (fingerprint === this.fingerprint) return false;

    const current = holder.current();
    const { catalog, failures } = await buildCatalog(snapshot, current, loadVersion);
    reportLoadFailures(failures, metrics, logger);
    if (failures.length > 0 && this.loadedOnce) {
      // Release what this attempt opened; the current catalog keeps its own models.
      await Promise.all(
        [...catalog.models.entries()]
          .filter(([id]) => !current.models.has(id))
          .map(([, { model }]) => model.release()),
      );
      logger.warn({ failures: failures.length }, 'model reload failed, keeping the current models');
      return false;
    }

    holder.swap(catalog);
    this.loadedOnce = true;
    if (failures.length === 0) this.fingerprint = fingerprint;
    logger.info({ models: catalog.models.size }, 'model catalog loaded');
    return true;
  }

  /** One poll: models, product features and, when due, the popularity lists. */
  tick(): Promise<void> {
    this.running ??= this.poll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async poll(): Promise<void> {
    const { productFeatures, popularity, popularityRefreshMs, logger } = this.options;
    try {
      await this.refreshModels();
    } catch (error) {
      logger.error({ err: error }, 'model reload failed, keeping the current models');
    }
    try {
      await productFeatures.refresh();
    } catch (error) {
      logger.error({ err: error }, 'failed to refresh the product features');
    }
    if (this.now() - this.popularityAt >= popularityRefreshMs) {
      this.popularityAt = this.now();
      try {
        await popularity.refresh();
      } catch (error) {
        logger.error({ err: error }, 'failed to refresh the popularity lists');
      }
    }
  }

  /** Loads everything once (startup, AC-5.6), then polls. */
  async start(): Promise<void> {
    await this.tick();
    this.timer = setInterval(() => {
      void this.tick();
    }, this.options.pollMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }
}
