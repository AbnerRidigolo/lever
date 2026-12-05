import { environments, type Database } from '@lever/db';
import { RECO_LIMIT_MAX } from '@lever/schemas';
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

  /** The last list computed for the environment and limit; empty until one succeeds. */
  get(environmentId: string, limit: number): RankedList {
    return this.lists.get(`${environmentId}:${limit}`) ?? [];
  }

  /** Recomputes every environment and limit (1..20); one that fails keeps its previous list. */
  async refresh(): Promise<void> {
    const { db, compute, logger } = this.options;
    const rows = await db.select({ id: environments.id }).from(environments);
    const next = new Map(this.lists);
    await Promise.all(
      rows.flatMap(({ id }) =>
        Array.from({ length: RECO_LIMIT_MAX }, async (_, index) => {
          const limit = index + 1;
          try {
            next.set(
              `${id}:${limit}`,
              await compute({ environmentId: id, now: this.now(), db, limit }),
            );
          } catch (error) {
            logger.error(
              { err: error, environmentId: id, limit },
              'failed to compute the popularity list',
            );
          }
        }),
      ),
    );
    this.lists = next;
  }
}
