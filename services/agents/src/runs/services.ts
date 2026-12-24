import type { Database } from '@lever/db';
import type { AgentRunKind } from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import type { FastifyBaseLogger } from 'fastify';

import { DailyBudget, type AgentModels } from '../budget/daily-budget.js';
import { describeError } from '../errors.js';
import type { GraphRunners } from '../graphs.js';
import type { LlmClient } from '../llm/types.js';
import type { Metrics } from '../metrics.js';
import { ActiveRuns } from './background.js';
import type { RunContextDeps } from './run-context.js';
import { RunStore, type AdmittedRun } from './run-store.js';
import { StaleRuns } from './stale-runs.js';

/** Deadlines of a run. The console gives up on a chat after 30 s without events (plan D4). */
export const RUN_DEADLINES_MS: Record<AgentRunKind, number> = {
  report: 4 * 60_000,
  guardian: 4 * 60_000,
  chat: 25_000,
};

export interface RunServicesOptions {
  db: Database;
  llm: LlmClient;
  models: AgentModels;
  dailyBudgetUsd: number;
  tracePromptContent: boolean;
  /** Null until `agents-graphs`: the routes that need a graph answer 503. */
  graphs: GraphRunners | null;
  deadlinesMs?: Partial<Record<AgentRunKind, number>>;
  now?: () => Date;
}

/** What the routes share. */
export interface RunServices {
  db: Database;
  metrics: Metrics;
  store: RunStore;
  active: ActiveRuns;
  stale: StaleRuns;
  context: RunContextDeps;
  deadlinesMs: Record<AgentRunKind, number>;
  /** Throws `service_unavailable` when there are no graphs. */
  graphs: () => GraphRunners;
  /**
   * Handler for a run whose ending could not be stored, because the database is down. It is
   * logged here and ended later by `StaleRuns`.
   */
  onLostRun: (run: AdmittedRun) => (error: unknown) => void;
}

export function createRunServices(
  options: RunServicesOptions,
  metrics: Metrics,
  logger: FastifyBaseLogger,
): RunServices {
  const { db, llm, models, tracePromptContent, graphs } = options;
  const now = options.now ?? (() => new Date());
  const dailyBudget = new DailyBudget({ limitUsd: options.dailyBudgetUsd, models });
  const store = new RunStore({ db, dailyBudget, models, metrics, now });
  return {
    db,
    metrics,
    store,
    active: new ActiveRuns(),
    stale: new StaleRuns({ db, store, logger, now }),
    context: { db, llm, metrics, store, logger, tracePromptContent },
    deadlinesMs: { ...RUN_DEADLINES_MS, ...options.deadlinesMs },
    graphs: () => {
      if (graphs === null) {
        throw new HttpError('service_unavailable', 'The agent graphs are not available');
      }
      return graphs;
    },
    onLostRun: (run) => (error) => {
      logger.error(
        { runId: run.id, kind: run.kind, error: describeError(error) },
        'could not store the end of an agent run',
      );
    },
  };
}
