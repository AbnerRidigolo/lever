import { environments, experimentResults, metrics } from '@lever/db';
import type { ResultMethod } from '@lever/schemas';
import { and, asc, eq } from 'drizzle-orm';

import { finite, type ToolDefinition } from './tool.js';
import { effectUnit, metricUnit } from './units.js';

export interface ResultData {
  /** Id for citations of source `experiment_result`. */
  resultId: string;
  metricKey: string;
  variantKey: string;
  users: number;
  value: number | null;
  /** Effect fields are null on the control. */
  deltaAbs: number | null;
  deltaRel: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  pValue: number | null;
  pValueAdjusted: number | null;
  cuped: boolean;
  method: ResultMethod;
}

export const getLatestResults: ToolDefinition<ResultData[]> = {
  description:
    'Reads the stored statistical results per metric and variant. Rates, absolute effects and intervals of conversion and ratio metrics are fractions (0.012 is 1.2 p.p.). Cite with source experiment_result and resultId.',
  async read({ db, scope, ledger }) {
    const rows = await db
      .select({
        resultId: experimentResults.id,
        metricKey: metrics.key,
        metricName: metrics.name,
        metricType: metrics.type,
        variantKey: experimentResults.variantKey,
        users: experimentResults.users,
        value: experimentResults.value,
        deltaAbs: experimentResults.deltaAbs,
        deltaRel: experimentResults.deltaRel,
        ciLow: experimentResults.ciLow,
        ciHigh: experimentResults.ciHigh,
        pValue: experimentResults.pValue,
        pValueAdjusted: experimentResults.pValueAdjusted,
        cuped: experimentResults.cuped,
        method: experimentResults.method,
      })
      .from(experimentResults)
      .innerJoin(
        metrics,
        and(eq(metrics.id, experimentResults.metricId), eq(metrics.projectId, scope.projectId)),
      )
      .innerJoin(
        environments,
        and(
          eq(environments.id, experimentResults.environmentId),
          eq(environments.projectId, scope.projectId),
        ),
      )
      .where(
        and(
          eq(experimentResults.analysisRunId, scope.analysisRunId),
          eq(experimentResults.experimentId, scope.experimentId),
          eq(experimentResults.environmentId, scope.environmentId),
        ),
      )
      .orderBy(asc(metrics.key), asc(experimentResults.variantKey), asc(experimentResults.cuped));

    return rows.map(({ metricName, metricType, ...row }) => {
      const effect = effectUnit(metricType);
      ledger.recordIdentifiers(row.metricKey, metricName, row.variantKey);
      ledger.recordValues('experiment_result', row.resultId, {
        users: { value: row.users, unit: 'count' },
        value: { value: row.value, unit: metricUnit(metricType) },
        deltaAbs: { value: row.deltaAbs, unit: effect },
        deltaRel: { value: row.deltaRel, unit: 'relative' },
        ciLow: { value: row.ciLow, unit: effect },
        ciHigh: { value: row.ciHigh, unit: effect },
        pValue: { value: row.pValue, unit: 'p_value' },
        pValueAdjusted: { value: row.pValueAdjusted, unit: 'p_value' },
      });
      return {
        ...row,
        value: finite(row.value),
        deltaAbs: finite(row.deltaAbs),
        deltaRel: finite(row.deltaRel),
        ciLow: finite(row.ciLow),
        ciHigh: finite(row.ciHigh),
        pValue: finite(row.pValue),
        pValueAdjusted: finite(row.pValueAdjusted),
      };
    });
  },
};
