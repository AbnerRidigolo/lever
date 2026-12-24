import { experimentMetrics, metrics } from '@lever/db';
import type { MetricDirection, MetricRole, MetricType } from '@lever/schemas';
import { and, asc, eq } from 'drizzle-orm';

import type { ToolDefinition } from './tool.js';

export interface MetricData {
  key: string;
  name: string;
  type: MetricType;
  role: MetricRole;
  /** The direction that is good for the product. */
  direction: MetricDirection;
}

export const getMetrics: ToolDefinition<MetricData[]> = {
  description:
    'Reads the metrics of the experiment with their role (primary, secondary or guardrail) and the desired direction.',
  async read({ db, scope, ledger }) {
    const rows = await db
      .select({
        key: metrics.key,
        name: metrics.name,
        type: metrics.type,
        role: experimentMetrics.role,
        direction: metrics.direction,
      })
      .from(experimentMetrics)
      .innerJoin(
        metrics,
        and(eq(metrics.id, experimentMetrics.metricId), eq(metrics.projectId, scope.projectId)),
      )
      .where(eq(experimentMetrics.experimentId, scope.experimentId))
      .orderBy(asc(experimentMetrics.role), asc(metrics.key));
    ledger.recordIdentifiers(...rows.flatMap((row) => [row.key, row.name]));
    return rows;
  },
};
