import {
  environments,
  experiments,
  experimentVariantModels,
  modelDeployments,
  modelVersions,
} from '@lever/db';
import {
  modelKindSchema,
  type EnvironmentKey,
  type ModelKind,
  type ModelStatus,
} from '@lever/schemas';
import { and, asc, eq, inArray, or } from 'drizzle-orm';
import { z } from 'zod';

import { requireRole, type ProjectRef } from './authz';
import type { ServiceContext } from './context';
import { DomainError } from './errors';

export interface ModelAssociation {
  experimentId: string;
  experimentKey: string;
  variantKey: string;
}

export type ModelVersionRow = typeof modelVersions.$inferSelect;

export interface ModelVersionView extends ModelVersionRow {
  /** Status per environment; a version without a deployment row is `candidate` there (D2). */
  statuses: Record<EnvironmentKey, ModelStatus>;
  associations: ModelAssociation[];
}

const listFilterSchema = z.object({ kind: modelKindSchema.optional() });

type Reader = ServiceContext['db'];

/** Status of each version in each environment of the project (D2). */
async function statusesOf(
  db: Reader,
  versionIds: readonly string[],
): Promise<Map<string, Record<EnvironmentKey, ModelStatus>>> {
  const result = new Map<string, Record<EnvironmentKey, ModelStatus>>();
  for (const id of versionIds) {
    result.set(id, { development: 'candidate', production: 'candidate' });
  }
  if (versionIds.length === 0) return result;
  const rows = await db
    .select({
      versionId: modelDeployments.modelVersionId,
      environment: environments.key,
      status: modelDeployments.status,
    })
    .from(modelDeployments)
    .innerJoin(environments, eq(environments.id, modelDeployments.environmentId))
    .where(inArray(modelDeployments.modelVersionId, [...versionIds]));
  for (const row of rows) {
    const statuses = result.get(row.versionId);
    if (statuses !== undefined) statuses[row.environment] = row.status;
  }
  return result;
}

/** Experiment variants each version is associated with, in either slot (AC-3.5). */
async function associationsOf(
  db: Reader,
  versionIds: readonly string[],
): Promise<Map<string, ModelAssociation[]>> {
  const result = new Map<string, ModelAssociation[]>();
  for (const id of versionIds) result.set(id, []);
  if (versionIds.length === 0) return result;
  const rows = await db
    .select({
      twoTowerVersionId: experimentVariantModels.twoTowerVersionId,
      rankerVersionId: experimentVariantModels.rankerVersionId,
      experimentId: experiments.id,
      experimentKey: experiments.key,
      variantKey: experimentVariantModels.variantKey,
    })
    .from(experimentVariantModels)
    .innerJoin(experiments, eq(experiments.id, experimentVariantModels.experimentId))
    .where(
      or(
        inArray(experimentVariantModels.twoTowerVersionId, [...versionIds]),
        inArray(experimentVariantModels.rankerVersionId, [...versionIds]),
      ),
    )
    .orderBy(asc(experiments.key), asc(experimentVariantModels.variantKey));
  for (const row of rows) {
    const association = {
      experimentId: row.experimentId,
      experimentKey: row.experimentKey,
      variantKey: row.variantKey,
    };
    for (const id of new Set([row.twoTowerVersionId, row.rankerVersionId])) {
      result.get(id)?.push(association);
    }
  }
  return result;
}

async function withDetails(db: Reader, rows: ModelVersionRow[]): Promise<ModelVersionView[]> {
  const ids = rows.map((row) => row.id);
  const [statuses, associations] = await Promise.all([
    statusesOf(db, ids),
    associationsOf(db, ids),
  ]);
  return rows.map((row) => ({
    ...row,
    statuses: statuses.get(row.id) ?? { development: 'candidate', production: 'candidate' },
    associations: associations.get(row.id) ?? [],
  }));
}

/** Model versions of the project with offline metrics, status and associations (AC-3.5). */
export async function listModelVersions(
  ctx: ServiceContext,
  where: ProjectRef,
  filter: { kind?: ModelKind } = {},
): Promise<ModelVersionView[]> {
  const access = await requireRole(ctx, where, 'viewer');
  const { kind } = listFilterSchema.parse(filter);
  const rows = await ctx.db
    .select()
    .from(modelVersions)
    .where(
      and(
        eq(modelVersions.projectId, access.projectId),
        kind === undefined ? undefined : eq(modelVersions.kind, kind),
      ),
    )
    .orderBy(asc(modelVersions.kind), asc(modelVersions.version));
  return withDetails(ctx.db, rows);
}

export async function getModelVersion(
  ctx: ServiceContext,
  where: ProjectRef,
  versionId: string,
): Promise<ModelVersionView> {
  const access = await requireRole(ctx, where, 'viewer');
  const parsed = z.uuid().safeParse(versionId);
  if (!parsed.success) throw new DomainError('not_found', 'Versão de modelo não encontrada');
  const [row] = await ctx.db
    .select()
    .from(modelVersions)
    .where(and(eq(modelVersions.id, parsed.data), eq(modelVersions.projectId, access.projectId)));
  if (row === undefined) throw new DomainError('not_found', 'Versão de modelo não encontrada');
  const [view] = await withDetails(ctx.db, [row]);
  if (view === undefined) throw new Error('model version vanished');
  return view;
}
