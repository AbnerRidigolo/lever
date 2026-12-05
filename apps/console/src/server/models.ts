import {
  environments,
  experimentEnvironments,
  experiments,
  experimentVariants,
  experimentVariantModels,
  modelDeployments,
  modelVersions,
  productFeaturesOnline,
  userFeaturesOnline,
} from '@lever/db';
import {
  canTransitionModelStatus,
  modelKindSchema,
  type EnvironmentKey,
  type ExperimentStatus,
  type ModelKind,
  type ModelStatus,
} from '@lever/schemas';
import { and, asc, eq, inArray, ne, or } from 'drizzle-orm';
import { z } from 'zod';

import {
  archiveModelInputSchema,
  promoteModelInputSchema,
  variantModelsInputSchema,
  type VariantModelsInput,
} from '@/lib/form';

import { requireRole, type ProjectRef } from './authz';
import type { ServiceContext, Transaction } from './context';
import { DomainError, isUniqueViolation } from './errors';
import { isRunningAnywhere, loadForChange } from './experiments';
import { runMutation, type Mutation } from './mutation';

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

export interface EnvironmentRef {
  id: string;
  key: EnvironmentKey;
}

interface LockedVersion {
  id: string;
  kind: ModelKind;
  version: string;
  featureSchemaVersion: string;
  /** Status in the environment; `candidate` when there is no deployment row (D2). */
  status: ModelStatus;
}

/** Versions with their status in one environment, deployment rows locked for the transaction. */
async function lockVersionsIn(
  tx: Transaction,
  versionIds: readonly string[],
  environmentId: string,
): Promise<LockedVersion[]> {
  if (versionIds.length === 0) return [];
  const versions = await tx
    .select({
      id: modelVersions.id,
      kind: modelVersions.kind,
      version: modelVersions.version,
      featureSchemaVersion: modelVersions.featureSchemaVersion,
    })
    .from(modelVersions)
    .where(inArray(modelVersions.id, [...versionIds]))
    .orderBy(asc(modelVersions.id));
  const deployments = await tx
    .select({ versionId: modelDeployments.modelVersionId, status: modelDeployments.status })
    .from(modelDeployments)
    .where(
      and(
        inArray(modelDeployments.modelVersionId, [...versionIds]),
        eq(modelDeployments.environmentId, environmentId),
      ),
    )
    .orderBy(asc(modelDeployments.id))
    .for('update');
  return versions.map((version) => ({
    ...version,
    status: deployments.find((row) => row.versionId === version.id)?.status ?? 'candidate',
  }));
}

/** Writes a status change of one version in one environment, with its audit entry (D3). */
async function changeStatus(
  m: Mutation,
  version: Pick<LockedVersion, 'id' | 'kind' | 'status'>,
  environment: EnvironmentRef,
  to: ModelStatus,
): Promise<void> {
  if (!canTransitionModelStatus(version.status, to)) {
    throw new DomainError('conflict', `Não é possível ir de ${version.status} para ${to}`);
  }
  await m.tx
    .insert(modelDeployments)
    .values({
      modelVersionId: version.id,
      kind: version.kind,
      environmentId: environment.id,
      status: to,
    })
    .onConflictDoUpdate({
      target: [modelDeployments.modelVersionId, modelDeployments.environmentId],
      set: { status: to, updatedAt: new Date() },
    });
  m.audit({
    action: 'update',
    resourceType: 'model_version',
    resourceId: version.id,
    before: { environment: environment.key, status: version.status },
    after: { environment: environment.key, status: to },
  });
}

/** Feature schema versions of the online features in use in an environment (AC-3.6, D5). */
async function onlineFeatureSchemas(tx: Transaction, environmentId: string): Promise<Set<string>> {
  const [users, products] = await Promise.all([
    tx
      .selectDistinct({ version: userFeaturesOnline.featureSchemaVersion })
      .from(userFeaturesOnline)
      .where(eq(userFeaturesOnline.environmentId, environmentId)),
    tx
      .selectDistinct({ version: productFeaturesOnline.featureSchemaVersion })
      .from(productFeaturesOnline)
      .where(eq(productFeaturesOnline.environmentId, environmentId)),
  ]);
  return new Set([...users, ...products].map((row) => row.version));
}

/**
 * Keeps the status of the associated model versions in step with an experiment that changes
 * status in one environment (section 8.4). Called by `transitionExperiment` inside its mutation,
 * after the experiment row is locked:
 * - to `running`: every variant must be associated (D1) and each `candidate` version, whose
 *   feature schema must match the online features (AC-3.6, D5), becomes `in_experiment`;
 * - to `completed`: versions still `in_experiment` and not used by another running or paused
 *   experiment in the environment go back to `candidate`.
 * An experiment without associations is left alone, as in spec 001.
 */
export async function syncVariantModelStatuses(
  m: Mutation,
  experimentId: string,
  environment: EnvironmentRef,
  to: ExperimentStatus,
): Promise<void> {
  if (to !== 'running' && to !== 'completed') return;
  const associations = await m.tx
    .select({
      variantKey: experimentVariantModels.variantKey,
      twoTowerVersionId: experimentVariantModels.twoTowerVersionId,
      rankerVersionId: experimentVariantModels.rankerVersionId,
    })
    .from(experimentVariantModels)
    .where(eq(experimentVariantModels.experimentId, experimentId));
  if (associations.length === 0) return;
  const versionIds = [
    ...new Set(associations.flatMap((row) => [row.twoTowerVersionId, row.rankerVersionId])),
  ];

  if (to === 'running') {
    const variants = await m.tx
      .select({ key: experimentVariants.key })
      .from(experimentVariants)
      .where(eq(experimentVariants.experimentId, experimentId));
    const missing = variants
      .map((variant) => variant.key)
      .filter((key) => !associations.some((row) => row.variantKey === key))
      .sort();
    if (missing.length > 0) {
      throw new DomainError(
        'conflict',
        `Associe modelos a todas as variantes antes de iniciar: falta ${missing.join(', ')}`,
      );
    }

    const versions = await lockVersionsIn(m.tx, versionIds, environment.id);
    const archived = versions.filter((version) => version.status === 'archived');
    if (archived.length > 0) {
      const labels = archived.map((version) => `${version.kind} ${version.version}`).join(', ');
      throw new DomainError('conflict', `Versões arquivadas não entram em experimento: ${labels}`);
    }
    const candidates = versions.filter((version) => version.status === 'candidate');
    if (candidates.length === 0) return;

    const schemas = await onlineFeatureSchemas(m.tx, environment.id);
    if (schemas.size === 0) {
      throw new DomainError(
        'conflict',
        `Não há features online em ${environment.key}; nenhuma versão pode sair de candidate`,
      );
    }
    for (const version of candidates) {
      if (schemas.size !== 1 || !schemas.has(version.featureSchemaVersion)) {
        throw new DomainError(
          'conflict',
          `O schema de features de ${version.kind} ${version.version} (${version.featureSchemaVersion}) não bate com o das features online em ${environment.key} (${[...schemas].sort().join(', ')})`,
        );
      }
    }
    for (const version of candidates) await changeStatus(m, version, environment, 'in_experiment');
    return;
  }

  const versions = await lockVersionsIn(m.tx, versionIds, environment.id);
  const inExperiment = versions.filter((version) => version.status === 'in_experiment');
  if (inExperiment.length === 0) return;
  const stillUsed = await m.tx
    .select({
      twoTowerVersionId: experimentVariantModels.twoTowerVersionId,
      rankerVersionId: experimentVariantModels.rankerVersionId,
    })
    .from(experimentVariantModels)
    .innerJoin(
      experimentEnvironments,
      eq(experimentEnvironments.experimentId, experimentVariantModels.experimentId),
    )
    .where(
      and(
        ne(experimentVariantModels.experimentId, experimentId),
        eq(experimentEnvironments.environmentId, environment.id),
        inArray(experimentEnvironments.status, ['running', 'paused']),
      ),
    );
  const used = new Set(stillUsed.flatMap((row) => [row.twoTowerVersionId, row.rankerVersionId]));
  for (const version of inExperiment) {
    if (!used.has(version.id)) await changeStatus(m, version, environment, 'candidate');
  }
}

/** A version of the project and an environment, both loaded for a status change. */
async function loadVersionAndEnvironment(
  m: Mutation,
  versionId: string,
  environment: EnvironmentKey,
): Promise<{ version: ModelVersionRow; env: EnvironmentRef }> {
  const parsed = z.uuid().safeParse(versionId);
  const [version] = parsed.success
    ? await m.tx
        .select()
        .from(modelVersions)
        .where(
          and(eq(modelVersions.id, parsed.data), eq(modelVersions.projectId, m.access.projectId)),
        )
    : [];
  if (version === undefined) throw new DomainError('not_found', 'Versão de modelo não encontrada');
  const [env] = await m.tx
    .select({ id: environments.id, key: environments.key })
    .from(environments)
    .where(and(eq(environments.projectId, m.access.projectId), eq(environments.key, environment)));
  if (env === undefined)
    throw new DomainError('not_found', `Ambiente ${environment} não encontrado`);
  return { version, env };
}

/**
 * Promotes an `in_experiment` version to `production` in one environment (AC-3.7). The editor
 * confirms by typing the version label (D4). The previous `production` of the same kind and
 * environment is archived first, in the same transaction, so the partial unique index holds;
 * the deployment rows are locked like `loadForChange` does, and a concurrent promotion that
 * still collides on the index comes back as `conflict` (AC-3.2).
 */
export async function promoteModelVersion(
  ctx: ServiceContext,
  where: ProjectRef,
  versionId: string,
  input: unknown,
): Promise<{ archived: string | null }> {
  const { environment, confirm } = promoteModelInputSchema.parse(input);
  try {
    return await runMutation(ctx, where, 'editor', async (m) => {
      const { version, env } = await loadVersionAndEnvironment(m, versionId, environment);
      z.literal(version.version, {
        error: `Digite ${version.version} para confirmar a promoção`,
      }).parse(confirm);

      const locked = await m.tx
        .select({
          versionId: modelDeployments.modelVersionId,
          status: modelDeployments.status,
          label: modelVersions.version,
        })
        .from(modelDeployments)
        .innerJoin(modelVersions, eq(modelVersions.id, modelDeployments.modelVersionId))
        .where(
          and(
            eq(modelDeployments.environmentId, env.id),
            eq(modelDeployments.kind, version.kind),
            or(
              eq(modelDeployments.status, 'production'),
              eq(modelDeployments.modelVersionId, version.id),
            ),
          ),
        )
        .orderBy(asc(modelDeployments.id))
        .for('update', { of: modelDeployments });
      const status = locked.find((row) => row.versionId === version.id)?.status ?? 'candidate';
      if (!canTransitionModelStatus(status, 'production')) {
        throw new DomainError(
          'conflict',
          `Só uma versão in_experiment pode ser promovida; ${version.version} está ${status} em ${environment}`,
        );
      }

      const previous = locked.filter(
        (row) => row.status === 'production' && row.versionId !== version.id,
      );
      for (const row of previous) {
        await changeStatus(
          m,
          { id: row.versionId, kind: version.kind, status: 'production' },
          env,
          'archived',
        );
      }
      await changeStatus(m, { id: version.id, kind: version.kind, status }, env, 'production');
      return { archived: previous[0]?.label ?? null };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new DomainError(
        'conflict',
        'Outra promoção aconteceu ao mesmo tempo neste ambiente. Recarregue e tente de novo',
      );
    }
    throw error;
  }
}

/**
 * Archives a version in one environment (section 8.4, D6). A `candidate` can be archived; the
 * `production` one cannot, since there is never another `production` of the same kind there:
 * promote a replacement instead, which archives it.
 */
export async function archiveModelVersion(
  ctx: ServiceContext,
  where: ProjectRef,
  versionId: string,
  input: unknown,
): Promise<void> {
  const { environment } = archiveModelInputSchema.parse(input);
  await runMutation(ctx, where, 'editor', async (m) => {
    const { version, env } = await loadVersionAndEnvironment(m, versionId, environment);
    const [current] = await lockVersionsIn(m.tx, [version.id], env.id);
    if (current === undefined) throw new Error('model version vanished');
    if (current.status === 'production') {
      throw new DomainError(
        'conflict',
        `${version.version} é a única versão em production em ${environment}. Promova outra versão para arquivá-la`,
      );
    }
    if (current.status !== 'candidate') {
      throw new DomainError(
        'conflict',
        `Só uma versão candidate pode ser arquivada; ${version.version} está ${current.status} em ${environment}`,
      );
    }
    await changeStatus(m, current, env, 'archived');
  });
}
