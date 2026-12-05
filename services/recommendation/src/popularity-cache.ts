import { environments, type Database } from '@lever/db';
import type { FastifyBaseLogger } from 'fastify';

import type { PopularityFn } from './popularity.js';
import type { RankedList } from './ranking.js';

export interface PopularityCacheOptions {
  db: Database;
  compute: PopularityFn;
  logger: FastifyBaseLogger;
  now?: () => Date;
}

/**
 * Popularity list of each environment, kept in memory so the fallback never waits on Postgres
 * (AC-5.3, AC-5.4). The list itself comes from the author's `computePopularity`.
 */
export class PopularityCache {
  private lists = new Map<string, RankedList>();
  private readonly now: () => Date;

  constructor(private readonly options: PopularityCacheOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** The last list computed for the environment; empty until one succeeds. */
  get(environmentId: string): RankedList {
    return this.lists.get(environmentId) ?? [];
  }

  /** Recomputes every environment; one that fails keeps its previous list. */
  async refresh(): Promise<void> {
    const { db, compute, logger } = this.options;
    const rows = await db.select({ id: environments.id }).from(environments);
    const next = new Map(this.lists);
    await Promise.all(
      rows.map(async ({ id }) => {
        try {
          next.set(id, await compute({ environmentId: id, now: this.now(), db }));
        } catch (error) {
          logger.error({ err: error, environmentId: id }, 'failed to compute the popularity list');
        }
      }),
    );
    this.lists = next;
  }
}
