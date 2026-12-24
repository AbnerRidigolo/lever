import { agentRuns, type Database } from '@lever/db';
import type { AgentRunKind } from '@lever/schemas';
import { and, eq, gte, isNotNull, or, sql } from 'drizzle-orm';

import { maxCostOf } from '../llm/pricing.js';
import { RUN_CEILINGS } from './run-budget.js';

export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

export interface AgentModels {
  /** Reports and chat answers. */
  report: string;
  /** Chat supervisor and guardian justification. */
  fast: string;
}

/** Midnight UTC of the day of `now`. */
export function startOfUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Daily ceiling of a project (AC-6.3, plan D6). A run is admitted only if what the project spent
 * today, plus the most every running run can cost, plus the most the new one can cost, fits.
 */
export class DailyBudget {
  private readonly limitMicros: number;
  private readonly reservations: Record<AgentRunKind, number>;

  constructor(options: { limitUsd: number; models: AgentModels }) {
    const { report, fast } = options.models;
    this.limitMicros = Math.floor(options.limitUsd * 1_000_000);
    this.reservations = {
      report: maxCostOf(report, RUN_CEILINGS.report),
      chat: Math.max(maxCostOf(report, RUN_CEILINGS.chat), maxCostOf(fast, RUN_CEILINGS.chat)),
      guardian: maxCostOf(fast, RUN_CEILINGS.guardian),
    };
  }

  /**
   * Whether a new run fits. The project stays locked until the transaction ends, so the caller
   * must insert the run in the same transaction.
   */
  async fits(
    tx: Transaction,
    run: { projectId: string; kind: AgentRunKind; now: Date },
  ): Promise<boolean> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`agents:daily-budget:${run.projectId}`}, 0))`,
    );
    // A statement of its own: it must see what was committed while this one waited for the lock.
    const [row] = await tx
      .select({
        // A running run counts as its reservation, which already covers what it has spent.
        micros: sql<string>`coalesce(sum(CASE
          WHEN ${agentRuns.status} = 'running' AND ${agentRuns.model} IS NOT NULL
          THEN greatest(${agentRuns.costUsdMicros}, CASE ${agentRuns.kind}
            WHEN 'report' THEN ${this.reservations.report}::bigint
            WHEN 'chat' THEN ${this.reservations.chat}::bigint
            ELSE ${this.reservations.guardian}::bigint END)
          ELSE ${agentRuns.costUsdMicros} END), 0)`,
      })
      .from(agentRuns)
      .where(
        and(
          eq(agentRuns.projectId, run.projectId),
          or(
            gte(agentRuns.startedAt, startOfUtcDay(run.now)),
            // Still spending, even if it started before midnight.
            and(eq(agentRuns.status, 'running'), isNotNull(agentRuns.model)),
          ),
        ),
      );
    return Number(row?.micros ?? 0) + this.reservations[run.kind] <= this.limitMicros;
  }
}
