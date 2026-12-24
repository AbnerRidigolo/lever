import { analysisRuns, experimentResults, type Database } from '@lever/db';
import { and, desc, eq, exists } from 'drizzle-orm';

/** Scope of a run, set by the server from the request; the LLM never chooses an id (AC-5.3). */
export interface ToolContext {
  projectId: string;
  environmentId: string;
  experimentId: string;
  analysisRunId: string;
}

/**
 * The analysis run a report or a chat reads: the last succeeded run of the environment, by
 * `started_at`, that has results for this experiment. Same rule as the results page of the
 * console (`apps/console/src/server/results.ts`).
 */
export async function findLatestAnalysisRun(
  db: Database,
  where: { environmentId: string; experimentId: string },
): Promise<string | null> {
  const [run] = await db
    .select({ id: analysisRuns.id })
    .from(analysisRuns)
    .where(
      and(
        eq(analysisRuns.environmentId, where.environmentId),
        eq(analysisRuns.status, 'succeeded'),
        exists(
          db
            .select({ id: experimentResults.id })
            .from(experimentResults)
            .where(
              and(
                eq(experimentResults.analysisRunId, analysisRuns.id),
                eq(experimentResults.experimentId, where.experimentId),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(analysisRuns.startedAt))
    .limit(1);
  return run?.id ?? null;
}
