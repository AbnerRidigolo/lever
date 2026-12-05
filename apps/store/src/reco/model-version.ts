import {
  experimentVariantModels,
  experiments,
  modelVersions,
  projects,
  type Database,
} from '@lever/db';
import type { UserContext } from '@lever/schemas';
import { and, eq } from 'drizzle-orm';
import type { Logger } from 'pino';

import type { LeverAdapter } from '@/lever/adapter';
import { safeErrorInfo } from '@/server/error-info';

// Variant → model version (003/AC-6.2, Q4, store-003 D2 and D3): the store reads its variant
// of `reco-model` through the SDK and sends the version associated with it. The store never
// picks a model on its own: without an association it sends none and the service serves the
// `production` one.

export const RECO_MODEL_EXPERIMENT = 'reco-model';
/** Control of `reco-model`: also the SDK fallback when the user is not in the experiment. */
export const RECO_MODEL_CONTROL = 'v1';
/** How long a variant's association is reused; it is frozen while `running` (AC-6.1). */
export const MODEL_VERSION_CACHE_MS = 30_000;

/**
 * `version` of the two-tower model associated with a variant of the project's `reco-model`
 * (the label that names the pair, plan-recommendation D7). Undefined when the experiment is
 * not `running` or the variant has no association (D3).
 */
export async function findVariantModelVersion(
  db: Database,
  projectSlug: string,
  variantKey: string,
): Promise<string | undefined> {
  const [row] = await db
    .select({ version: modelVersions.version })
    .from(experimentVariantModels)
    .innerJoin(experiments, eq(experiments.id, experimentVariantModels.experimentId))
    .innerJoin(projects, eq(projects.id, experiments.projectId))
    .innerJoin(modelVersions, eq(modelVersions.id, experimentVariantModels.twoTowerVersionId))
    .where(
      and(
        eq(projects.slug, projectSlug),
        eq(experiments.key, RECO_MODEL_EXPERIMENT),
        eq(experiments.status, 'running'),
        eq(experimentVariantModels.variantKey, variantKey),
      ),
    )
    .limit(1);
  return row?.version;
}

export type VariantModelLookup = (variantKey: string) => Promise<string | undefined>;

/**
 * Caches the lookup per variant for `ttlMs`. A failed lookup is logged and answers undefined
 * (the service then uses `production`), so it never breaks the page; failures are not cached.
 */
export function createModelVersionResolver(options: {
  lookup: VariantModelLookup;
  logger: Logger;
  ttlMs?: number;
  now?: () => number;
}): VariantModelLookup {
  const ttlMs = options.ttlMs ?? MODEL_VERSION_CACHE_MS;
  const now = options.now ?? Date.now;
  const cache = new Map<string, { version: string | undefined; expiresAt: number }>();

  return async (variantKey) => {
    const cached = cache.get(variantKey);
    if (cached !== undefined && cached.expiresAt > now()) return cached.version;
    try {
      const version = await options.lookup(variantKey);
      cache.set(variantKey, { version, expiresAt: now() + ttlMs });
      return version;
    } catch (error) {
      options.logger.warn(
        { experimentKey: RECO_MODEL_EXPERIMENT, variantKey, ...safeErrorInfo(error) },
        'model version lookup failed, requesting without modelVersion',
      );
      return undefined;
    }
  };
}

/**
 * Reads the user's variant through the adapter (which records the exposure, 002/AC-1.2) and
 * resolves it to the model version to request, if any.
 */
export async function resolveModelVersion(deps: {
  lever: Pick<LeverAdapter, 'getVariant'>;
  user: UserContext;
  resolve: VariantModelLookup;
}): Promise<{ variantKey: string; modelVersion: string | undefined }> {
  const variantKey = await deps.lever.getVariant(
    RECO_MODEL_EXPERIMENT,
    deps.user,
    RECO_MODEL_CONTROL,
  );
  return { variantKey, modelVersion: await deps.resolve(variantKey) };
}
