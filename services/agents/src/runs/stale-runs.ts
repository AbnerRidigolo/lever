import { agentMessages, agentReports, agentRuns, type Database } from '@lever/db';
import { and, eq, exists, lt } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';

import { describeError } from '../errors.js';
import type { RunStore } from './run-store.js';

/** A run has a deadline of four minutes: past five, its process died (plan D10). */
export const STALE_AFTER_MS = 5 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

/** Ends the runs left `running` by a crash, which frees their budget and their reports. */
export class StaleRuns {
  private readonly db: Database;
  private readonly store: RunStore;
  private readonly logger: FastifyBaseLogger;
  private readonly now: () => Date;
  private timer: NodeJS.Timeout | undefined;

  constructor(deps: { db: Database; store: RunStore; logger: FastifyBaseLogger; now: () => Date }) {
    this.db = deps.db;
    this.store = deps.store;
    this.logger = deps.logger;
    this.now = deps.now;
  }

  /** Ends the stale runs: all, those that write reports of an experiment, or a conversation's. */
  async sweep(only: { experimentId?: string; conversationId?: string } = {}): Promise<void> {
    const { experimentId, conversationId } = only;
    const stale = await this.db
      .select({ id: agentRuns.id, kind: agentRuns.kind })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.status, 'running'),
          lt(agentRuns.startedAt, new Date(this.now().getTime() - STALE_AFTER_MS)),
          experimentId === undefined
            ? undefined
            : exists(
                this.db
                  .select({ id: agentReports.id })
                  .from(agentReports)
                  .where(
                    and(
                      eq(agentReports.agentRunId, agentRuns.id),
                      eq(agentReports.experimentId, experimentId),
                    ),
                  ),
              ),
          conversationId === undefined
            ? undefined
            : exists(
                this.db
                  .select({ id: agentMessages.id })
                  .from(agentMessages)
                  .where(
                    and(
                      eq(agentMessages.agentRunId, agentRuns.id),
                      eq(agentMessages.conversationId, conversationId),
                    ),
                  ),
              ),
        ),
      );
    for (const { id, kind } of stale) {
      const ended = await this.store.finish(id, {
        status: 'failed',
        failureReason: 'interrupted',
      });
      if (ended) this.logger.warn({ runId: id, kind }, 'stale agent run marked as interrupted');
    }
  }

  /** Sweeps now and every minute. A failed sweep is logged and tried again. */
  async start(): Promise<void> {
    const sweep = async (): Promise<void> => {
      try {
        await this.sweep();
      } catch (error) {
        this.logger.error({ error: describeError(error) }, 'could not end stale agent runs');
      }
    };
    this.timer = setInterval(() => void sweep(), SWEEP_INTERVAL_MS);
    this.timer.unref();
    await sweep();
  }

  stop(): void {
    clearInterval(this.timer);
  }
}
