import { analysisRuns, environments, srmChecks } from '@lever/db';
import type { AnalysisRunStatus } from '@lever/schemas';
import { and, eq } from 'drizzle-orm';

import { iso, type ToolDefinition } from './tool.js';

export interface AnalysisRunData {
  /** Id for citations of source `analysis_run`. */
  analysisRunId: string;
  status: AnalysisRunStatus;
  startedAt: string | null;
  finishedAt: string | null;
  dataThrough: string | null;
  excludedUsers: number | null;
}

export const getAnalysisRun: ToolDefinition<AnalysisRunData | null> = {
  description:
    'Reads the analysis run behind the results: status, dates, the day the data goes up to and the users excluded from this experiment. Cite excludedUsers with source analysis_run and analysisRunId.',
  async read({ db, scope, ledger }) {
    const [row] = await db
      .select({
        analysisRunId: analysisRuns.id,
        status: analysisRuns.status,
        startedAt: analysisRuns.startedAt,
        finishedAt: analysisRuns.finishedAt,
        dataThrough: analysisRuns.dataThrough,
        // `analysis_runs` has no such column: the value is the one of the SRM check of the same
        // run and experiment (plan D7).
        excludedUsers: srmChecks.excludedUsers,
      })
      .from(analysisRuns)
      .innerJoin(
        environments,
        and(
          eq(environments.id, analysisRuns.environmentId),
          eq(environments.projectId, scope.projectId),
        ),
      )
      .leftJoin(
        srmChecks,
        and(
          eq(srmChecks.analysisRunId, analysisRuns.id),
          eq(srmChecks.experimentId, scope.experimentId),
        ),
      )
      .where(
        and(
          eq(analysisRuns.id, scope.analysisRunId),
          eq(analysisRuns.environmentId, scope.environmentId),
        ),
      );
    if (row === undefined) return null;

    ledger.recordValues('analysis_run', row.analysisRunId, {
      excludedUsers: { value: row.excludedUsers, unit: 'count' },
    });
    ledger.recordDates(row.startedAt, row.finishedAt, row.dataThrough);
    return {
      ...row,
      startedAt: iso(row.startedAt),
      finishedAt: iso(row.finishedAt),
      dataThrough: iso(row.dataThrough),
    };
  },
};
