import { agentReports, agentRuns, type Database } from '@lever/db';
import type { AgentRunKind, AgentRunOutcome, AgentRunStatus } from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import { and, eq, sql } from 'drizzle-orm';

import type { AgentModels, DailyBudget, Transaction } from '../budget/daily-budget.js';
import { costOf } from '../llm/pricing.js';
import type { LlmUsage } from '../llm/types.js';
import type { Metrics } from '../metrics.js';

export interface NewRun {
  projectId: string;
  environmentId: string;
  kind: AgentRunKind;
  promptVersion: string;
}

export interface AdmittedRun extends NewRun {
  id: string;
  /** False only for a guardian admitted with the daily budget exhausted (AC-3.5, AC-6.3). */
  llmAllowed: boolean;
}

export interface RunEnding {
  status: Exclude<AgentRunStatus, 'running'>;
  failureReason?: string;
  /** Guardian runs only. */
  outcome?: AgentRunOutcome;
}

/** Life cycle of `agent_runs`: admission, usage after every call and a single ending. */
export class RunStore {
  private readonly db: Database;
  private readonly dailyBudget: DailyBudget;
  private readonly models: AgentModels;
  private readonly metrics: Metrics;
  private readonly now: () => Date;

  constructor(deps: {
    db: Database;
    dailyBudget: DailyBudget;
    models: AgentModels;
    metrics: Metrics;
    now: () => Date;
  }) {
    this.db = deps.db;
    this.dailyBudget = deps.dailyBudget;
    this.models = deps.models;
    this.metrics = deps.metrics;
    this.now = deps.now;
  }

  /**
   * Checks the daily budget and inserts the run as `running` in one transaction, together with
   * the rows written by `alongside`. Throws `budget_exhausted`, except for the guardian, which
   * goes on without the LLM.
   */
  async admit(
    run: NewRun,
    alongside: (tx: Transaction, runId: string) => Promise<void> = () => Promise.resolve(),
  ): Promise<AdmittedRun> {
    return this.db.transaction(async (tx) => {
      const now = this.now();
      const llmAllowed = await this.dailyBudget.fits(tx, { ...run, now });
      if (!llmAllowed && run.kind !== 'guardian') {
        throw new HttpError('budget_exhausted', 'The daily LLM budget of the project is exhausted');
      }
      const mainModel = run.kind === 'guardian' ? this.models.fast : this.models.report;
      const [inserted] = await tx
        .insert(agentRuns)
        .values({
          projectId: run.projectId,
          environmentId: run.environmentId,
          kind: run.kind,
          promptVersion: run.promptVersion,
          status: 'running',
          model: llmAllowed ? mainModel : null,
          startedAt: now,
        })
        .returning({ id: agentRuns.id });
      if (inserted === undefined) throw new Error('agent run was not inserted');
      await alongside(tx, inserted.id);
      return { ...run, id: inserted.id, llmAllowed };
    });
  }

  async attachTrace(runId: string, traceId: string | null): Promise<void> {
    if (traceId === null) return;
    await this.db.update(agentRuns).set({ traceId }).where(eq(agentRuns.id, runId));
  }

  /**
   * Adds the usage of one call. It ignores the status on purpose: tokens charged by the provider
   * count for the day even if the run was already given up as interrupted.
   */
  async recordCall(
    run: Pick<AdmittedRun, 'id' | 'kind' | 'projectId'>,
    model: string,
    usage: LlmUsage,
  ): Promise<void> {
    const micros = costOf(model, usage);
    const { kind, projectId: project } = run;
    this.metrics.llmTokens.inc({ kind, type: 'input' }, usage.inputTokens);
    this.metrics.llmTokens.inc({ kind, type: 'output' }, usage.outputTokens);
    this.metrics.llmTokens.inc({ kind, type: 'cache_read' }, usage.cacheReadTokens);
    this.metrics.llmTokens.inc({ kind, type: 'cache_write' }, usage.cacheWriteTokens);
    this.metrics.llmCostUsd.inc({ project }, micros / 1_000_000);
    await this.db
      .update(agentRuns)
      .set({
        inputTokens: sql`${agentRuns.inputTokens} + ${usage.inputTokens}`,
        outputTokens: sql`${agentRuns.outputTokens} + ${usage.outputTokens}`,
        cacheTokens: sql`${agentRuns.cacheTokens} + ${usage.cacheReadTokens + usage.cacheWriteTokens}`,
        costUsdMicros: sql`${agentRuns.costUsdMicros} + ${micros}`,
        // `finish` clears the model of a run without usage: this one arrived later.
        model: sql`coalesce(${agentRuns.model}, ${model})`,
      })
      .where(eq(agentRuns.id, run.id));
  }

  /**
   * Ends a run that is still `running`, together with the rows written by `alongside`. A run
   * that did not succeed takes its pending report with it. Returns false, and writes nothing,
   * when the run had already ended: a late process cannot revive it (D10).
   */
  async finish(
    runId: string,
    ending: RunEnding,
    alongside: (tx: Transaction) => Promise<void> = () => Promise.resolve(),
  ): Promise<boolean> {
    const finishedAt = this.now();
    const ended = await this.db.transaction(async (tx) => {
      const [row] = await tx
        .update(agentRuns)
        .set({
          status: ending.status,
          failureReason: ending.failureReason ?? null,
          outcome: ending.outcome ?? null,
          finishedAt,
          // Null when no LLM was called, as the column documents.
          model: sql`CASE WHEN ${agentRuns.inputTokens} + ${agentRuns.outputTokens} + ${agentRuns.cacheTokens} = 0
            THEN NULL ELSE ${agentRuns.model} END`,
        })
        .where(and(eq(agentRuns.id, runId), eq(agentRuns.status, 'running')))
        .returning({ kind: agentRuns.kind, startedAt: agentRuns.startedAt });
      if (row === undefined) return undefined;
      if (ending.status !== 'succeeded') {
        await tx
          .update(agentReports)
          .set({ status: 'failed' })
          .where(and(eq(agentReports.agentRunId, runId), eq(agentReports.status, 'pending')));
      }
      await alongside(tx);
      return row;
    });
    if (ended === undefined) return false;
    const { kind, startedAt } = ended;
    this.metrics.runs.inc({ kind, status: ending.status });
    this.metrics.runDuration.observe(
      { kind },
      Math.max(0, finishedAt.getTime() - startedAt.getTime()) / 1_000,
    );
    return true;
  }
}
