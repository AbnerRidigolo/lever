import {
  environments,
  experiments,
  experimentVariants,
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

import { variantModelsInputSchema, type VariantModelsInput } from '@/lib/form';

import { requireRole, type ProjectRef } from './authz';
import type { ServiceContext, Transaction } from './context';
import { DomainError } from './errors';
import { isRunningAnywhere, loadForChange } from './experiments';
import { runMutation } from './mutation';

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

type VariantModels = VariantModelsInput['variants'];

/** Current association of an experiment, as version labels, ordered by variant. */
async function readVariantModels(
  db: Pick<Transaction, 'select'>,
  experimentId: string,
): Promise<VariantModels> {
  const rows = await db
    .select({
      variantKey: experimentVariantModels.variantKey,
      twoTowerVersionId: experimentVariantModels.twoTowerVersionId,
      rankerVersionId: experimentVariantModels.rankerVersionId,
    })
    .from(experimentVariantModels)
    .where(eq(experimentVariantModels.experimentId, experimentId))
    .orderBy(asc(experimentVariantModels.variantKey));
  const ids = [...new Set(rows.flatMap((row) => [row.twoTowerVersionId, row.rankerVersionId]))];
  const labels = new Map<string, string>();
  if (ids.length > 0) {
    const versions = await db
      .select({ id: modelVersions.id, version: modelVersions.version })
      .from(modelVersions)
      .where(inArray(modelVersions.id, ids));
    for (const version of versions) labels.set(version.id, version.version);
  }
  return rows.map((row) => ({
    variantKey: row.variantKey,
    twoTowerVersion: labels.get(row.twoTowerVersionId) ?? '',
    rankerVersion: labels.get(row.rankerVersionId) ?? '',
  }));
}

/** Variant → model versions of an experiment (AC-6.1). */
export async function getVariantModels(
  ctx: ServiceContext,
  where: ProjectRef,
  experimentId: string,
): Promise<VariantModels> {
  const access = await requireRole(ctx, where, 'viewer');
  const [experiment] = await ctx.db
    .select({ id: experiments.id })
    .from(experiments)
    .where(and(eq(experiments.id, experimentId), eq(experiments.projectId, access.projectId)));
  if (experiment === undefined) throw new DomainError('not_found', 'Experimento não encontrado');
  return readVariantModels(ctx.db, experimentId);
}

function invalid(path: string, message: string): DomainError {
  return new DomainError('validation_failed', message, [{ path, message }]);
}

/**
 * Replaces the variant → model association of an experiment (AC-6.1). Every version must belong
 * to the project and fit its slot; the association is frozen while the experiment runs in any
 * environment (FR-007) and once it is completed.
 */
export async function setVariantModels(
  ctx: ServiceContext,
  where: ProjectRef,
  experimentId: string,
  input: unknown,
): Promise<void> {
  const { variants } = variantModelsInputSchema.parse(input);
  await runMutation(ctx, where, 'editor', async (m) => {
    const { experiment, states } = await loadForChange(m.tx, m.access.projectId, experimentId);
    if (experiment.status === 'completed') {
      throw new DomainError('conflict', 'Um experimento concluído não pode ser alterado');
    }
    if (isRunningAnywhere(states)) {
      throw new DomainError(
        'conflict',
        'A associação de modelos não muda com o experimento em execução. Pause-o em todos os ambientes',
      );
    }

    const variantKeys = new Set(
      (
        await m.tx
          .select({ key: experimentVariants.key })
          .from(experimentVariants)
          .where(eq(experimentVariants.experimentId, experimentId))
      ).map((row) => row.key),
    );
    const versions = await m.tx
      .select({ id: modelVersions.id, kind: modelVersions.kind, version: modelVersions.version })
      .from(modelVersions)
      .where(eq(modelVersions.projectId, m.access.projectId));
    const idOf = (kind: ModelKind, label: string) =>
      versions.find((version) => version.kind === kind && version.version === label)?.id;

    const seen = new Set<string>();
    const rows = variants.map((variant, index) => {
      if (!variantKeys.has(variant.variantKey)) {
        throw invalid(
          `variants.${String(index)}.variantKey`,
          `Variante "${variant.variantKey}" não existe`,
        );
      }
      if (seen.has(variant.variantKey)) {
        throw invalid(
          `variants.${String(index)}.variantKey`,
          `Variante "${variant.variantKey}" repetida`,
        );
      }
      seen.add(variant.variantKey);
      const twoTowerVersionId = idOf('two_tower', variant.twoTowerVersion);
      if (twoTowerVersionId === undefined) {
        throw invalid(
          `variants.${String(index)}.twoTowerVersion`,
          `Não há versão two-tower "${variant.twoTowerVersion}" neste projeto`,
        );
      }
      const rankerVersionId = idOf('ranker', variant.rankerVersion);
      if (rankerVersionId === undefined) {
        throw invalid(
          `variants.${String(index)}.rankerVersion`,
          `Não há versão de ranqueador "${variant.rankerVersion}" neste projeto`,
        );
      }
      return { experimentId, variantKey: variant.variantKey, twoTowerVersionId, rankerVersionId };
    });

    const before = await readVariantModels(m.tx, experimentId);
    await m.tx
      .delete(experimentVariantModels)
      .where(eq(experimentVariantModels.experimentId, experimentId));
    if (rows.length > 0) await m.tx.insert(experimentVariantModels).values(rows);
    const after = await readVariantModels(m.tx, experimentId);

    m.audit({
      action: 'update',
      resourceType: 'experiment',
      resourceId: experimentId,
      before: { variantModels: before },
      after: { variantModels: after },
    });
  });
}
