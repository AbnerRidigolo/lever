import { environments, srmChecks } from '@lever/db';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

import { finite, type ToolDefinition } from './tool.js';

const usersByVariantSchema = z.record(z.string(), z.number());

export interface SrmCheckData {
  /** Id for citations of source `srm_check`. */
  srmCheckId: string;
  observed: Record<string, number>;
  expected: Record<string, number>;
  pValue: number | null;
  excludedUsers: number;
  /** Numbers the text cannot repeat: `CITATION_FIELDS` has no source for them (plan D9). */
  notCitable: string[];
}

export const getSrmCheck: ToolDefinition<SrmCheckData | null> = {
  description:
    'Reads the sample ratio mismatch check: observed and expected users per variant, p-value and excluded users. Cite pValue and excludedUsers with source srm_check and srmCheckId; observed and expected cannot be cited.',
  async read({ db, scope, ledger }) {
    const [row] = await db
      .select({
        srmCheckId: srmChecks.id,
        observed: srmChecks.observed,
        expected: srmChecks.expected,
        pValue: srmChecks.pValue,
        excludedUsers: srmChecks.excludedUsers,
      })
      .from(srmChecks)
      .innerJoin(
        environments,
        and(
          eq(environments.id, srmChecks.environmentId),
          eq(environments.projectId, scope.projectId),
        ),
      )
      .where(
        and(
          eq(srmChecks.analysisRunId, scope.analysisRunId),
          eq(srmChecks.experimentId, scope.experimentId),
          eq(srmChecks.environmentId, scope.environmentId),
        ),
      );
    if (row === undefined) return null;

    ledger.recordValues('srm_check', row.srmCheckId, {
      pValue: { value: row.pValue, unit: 'p_value' },
      excludedUsers: { value: row.excludedUsers, unit: 'count' },
    });
    return {
      ...row,
      observed: usersByVariantSchema.parse(row.observed),
      expected: usersByVariantSchema.parse(row.expected),
      pValue: finite(row.pValue),
      notCitable: ['observed', 'expected'],
    };
  },
};
