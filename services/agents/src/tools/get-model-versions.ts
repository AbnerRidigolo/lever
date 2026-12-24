import { experiments, experimentVariantModels, modelVersions } from '@lever/db';
import { and, asc, eq } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { iso, type ToolDefinition } from './tool.js';

interface ModelVersionData {
  version: string;
  offlineMetrics: Record<string, number>;
  trainedAt: string | null;
  dataThrough: string | null;
}

export interface ModelVersionsData {
  variants: { variantKey: string; twoTower: ModelVersionData; ranker: ModelVersionData }[];
  /** Numbers the text cannot repeat: `CITATION_FIELDS` has no source for them (plan D9). */
  notCitable: string[];
}

const twoTower = alias(modelVersions, 'two_tower');
const ranker = alias(modelVersions, 'ranker');

const columnsOf = (table: typeof twoTower | typeof ranker) => ({
  version: table.version,
  offlineMetrics: table.offlineMetrics,
  trainedAt: table.trainedAt,
  dataThrough: table.dataThrough,
});

export const getModelVersions: ToolDefinition<ModelVersionsData> = {
  description:
    'Reads the recommendation model versions served by each variant, with their stored offline metrics. Empty when the experiment does not compare models. Offline metrics cannot be cited.',
  async read({ db, scope, ledger }) {
    const rows = await db
      .select({
        variantKey: experimentVariantModels.variantKey,
        twoTower: columnsOf(twoTower),
        ranker: columnsOf(ranker),
      })
      .from(experimentVariantModels)
      .innerJoin(
        experiments,
        and(
          eq(experiments.id, experimentVariantModels.experimentId),
          eq(experiments.projectId, scope.projectId),
        ),
      )
      .innerJoin(twoTower, eq(twoTower.id, experimentVariantModels.twoTowerVersionId))
      .innerJoin(ranker, eq(ranker.id, experimentVariantModels.rankerVersionId))
      .where(eq(experimentVariantModels.experimentId, scope.experimentId))
      .orderBy(asc(experimentVariantModels.variantKey));

    const describe = (model: (typeof rows)[number]['ranker']): ModelVersionData => {
      ledger.recordIdentifiers(model.version);
      ledger.recordDates(model.trainedAt, model.dataThrough);
      return { ...model, trainedAt: iso(model.trainedAt), dataThrough: iso(model.dataThrough) };
    };
    return {
      variants: rows.map((row) => {
        ledger.recordIdentifiers(row.variantKey);
        return {
          variantKey: row.variantKey,
          twoTower: describe(row.twoTower),
          ranker: describe(row.ranker),
        };
      }),
      notCitable: ['variants.twoTower.offlineMetrics', 'variants.ranker.offlineMetrics'],
    };
  },
};
