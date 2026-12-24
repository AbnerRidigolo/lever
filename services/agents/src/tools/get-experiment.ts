import { environments, experimentEnvironments, experiments, experimentVariants } from '@lever/db';
import { and, asc, eq } from 'drizzle-orm';

import { iso, type ToolDefinition } from './tool.js';

export interface ExperimentData {
  key: string;
  hypothesis: string;
  environment: string;
  /** Status in the environment of the run. */
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  variants: { key: string; isControl: boolean; weightBps: number }[];
  /** Numbers the text cannot repeat: `CITATION_FIELDS` has no source for them (plan D9). */
  notCitable: string[];
}

export const getExperiment: ToolDefinition<ExperimentData | null> = {
  description:
    'Reads the experiment: key, hypothesis, status in the environment, dates and variants with their traffic weights in basis points. Weights cannot be cited.',
  async read({ db, scope, ledger }) {
    const [row] = await db
      .select({
        key: experiments.key,
        hypothesis: experiments.hypothesis,
        environment: environments.key,
        status: experimentEnvironments.status,
        startedAt: experiments.startedAt,
        endedAt: experiments.endedAt,
      })
      .from(experiments)
      .innerJoin(
        experimentEnvironments,
        and(
          eq(experimentEnvironments.experimentId, experiments.id),
          eq(experimentEnvironments.environmentId, scope.environmentId),
        ),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.id, experimentEnvironments.environmentId),
          eq(environments.projectId, scope.projectId),
        ),
      )
      .where(
        and(eq(experiments.id, scope.experimentId), eq(experiments.projectId, scope.projectId)),
      );
    if (row === undefined) return null;

    const variants = await db
      .select({
        key: experimentVariants.key,
        isControl: experimentVariants.isControl,
        weightBps: experimentVariants.weightBps,
      })
      .from(experimentVariants)
      .where(eq(experimentVariants.experimentId, scope.experimentId))
      .orderBy(asc(experimentVariants.key));

    ledger.recordIdentifiers(row.key, ...variants.map((variant) => variant.key));
    ledger.recordDates(row.startedAt, row.endedAt);
    return {
      ...row,
      startedAt: iso(row.startedAt),
      endedAt: iso(row.endedAt),
      variants,
      notCitable: ['variants.weightBps'],
    };
  },
};
