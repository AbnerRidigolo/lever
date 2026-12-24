import { environments, type Database } from '@lever/db';
import type { EnvironmentKey } from '@lever/schemas';
import { HttpError } from '@lever/service-kit';
import { and, eq } from 'drizzle-orm';

import { findLatestAnalysisRun, type ToolContext } from '../tools/context.js';

export async function requireEnvironmentId(
  db: Database,
  projectId: string,
  key: EnvironmentKey,
): Promise<string> {
  const [environment] = await db
    .select({ id: environments.id })
    .from(environments)
    .where(and(eq(environments.projectId, projectId), eq(environments.key, key)));
  if (environment === undefined) throw new HttpError('not_found', 'Environment not found');
  return environment.id;
}

/** The scope over the latest analysis run; 409 when there is none (AC-1.5). */
export async function requireAnalysisScope(
  db: Database,
  where: Omit<ToolContext, 'analysisRunId'>,
): Promise<ToolContext> {
  const analysisRunId = await findLatestAnalysisRun(db, where);
  if (analysisRunId === null) {
    throw new HttpError(
      'no_analysis_run',
      'The experiment has no succeeded analysis run in this environment',
    );
  }
  return { ...where, analysisRunId };
}
