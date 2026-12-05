import {
  experimentEnvironments,
  experimentVariantModels,
  modelDeployments,
  modelVersions,
  type Database,
} from '@lever/db';
import type { ModelKind, ModelStatus } from '@lever/schemas';
import { asc, eq, inArray } from 'drizzle-orm';

import type { RegistryVersion } from './model-loader.js';

/** Statuses the service loads (AC-5.6). */
export const SERVED_STATUSES = ['production', 'in_experiment'] as const satisfies ModelStatus[];

/** A two-tower + ranker pair, named by the two-tower version (plan D7). */
export interface ServedPair {
  label: string;
  twoTower: RegistryVersion;
  ranker: RegistryVersion;
}

export interface EnvironmentRegistry {
  environmentId: string;
  /** The `production` pair, used when the request has no `modelVersion` (D7). */
  defaultPair: ServedPair | null;
  /** Pairs a `modelVersion` can name: variant associations first, then the `production` pair. */
  pairs: ServedPair[];
}

export interface RegistrySnapshot {
  environments: EnvironmentRegistry[];
}

export interface ModelRegistry {
  snapshot(): Promise<RegistrySnapshot>;
}

interface DeployedVersion extends RegistryVersion {
  environmentId: string;
  status: ModelStatus;
}

/**
 * Reads what each environment serves: the `production` pair, plus every variant association
 * (`experiment_variant_models`) whose two versions are `production` or `in_experiment` there.
 */
export function createDbModelRegistry(db: Database): ModelRegistry {
  return {
    async snapshot() {
      const deployed: DeployedVersion[] = await db
        .select({
          environmentId: modelDeployments.environmentId,
          status: modelDeployments.status,
          id: modelVersions.id,
          kind: modelVersions.kind,
          version: modelVersions.version,
          artifactUri: modelVersions.artifactUri,
          artifactSha256: modelVersions.artifactSha256,
        })
        .from(modelDeployments)
        .innerJoin(modelVersions, eq(modelVersions.id, modelDeployments.modelVersionId))
        .where(inArray(modelDeployments.status, SERVED_STATUSES))
        .orderBy(asc(modelDeployments.environmentId), asc(modelVersions.id));

      const associations = await db
        .select({
          environmentId: experimentEnvironments.environmentId,
          twoTowerVersionId: experimentVariantModels.twoTowerVersionId,
          rankerVersionId: experimentVariantModels.rankerVersionId,
        })
        .from(experimentVariantModels)
        .innerJoin(
          experimentEnvironments,
          eq(experimentEnvironments.experimentId, experimentVariantModels.experimentId),
        )
        .orderBy(asc(experimentVariantModels.createdAt), asc(experimentVariantModels.id));

      return buildSnapshot(deployed, associations);
    },
  };
}

interface Association {
  environmentId: string;
  twoTowerVersionId: string;
  rankerVersionId: string;
}

const toVersion = ({ id, kind, version, artifactUri, artifactSha256 }: DeployedVersion) => ({
  id,
  kind,
  version,
  artifactUri,
  artifactSha256,
});

/** Groups the rows by environment; the first association of a label wins (deterministic). */
export function buildSnapshot(
  deployed: readonly DeployedVersion[],
  associations: readonly Association[],
): RegistrySnapshot {
  const byEnvironment = new Map<string, Map<string, DeployedVersion>>();
  for (const row of deployed) {
    const versions = byEnvironment.get(row.environmentId) ?? new Map<string, DeployedVersion>();
    versions.set(row.id, row);
    byEnvironment.set(row.environmentId, versions);
  }

  const environments: EnvironmentRegistry[] = [];
  for (const [environmentId, versions] of byEnvironment) {
    const pairs = new Map<string, ServedPair>();
    const ofKind = (id: string, kind: ModelKind) => {
      const found = versions.get(id);
      return found?.kind === kind ? toVersion(found) : undefined;
    };

    for (const association of associations) {
      if (association.environmentId !== environmentId) continue;
      const twoTower = ofKind(association.twoTowerVersionId, 'two_tower');
      const ranker = ofKind(association.rankerVersionId, 'ranker');
      if (twoTower === undefined || ranker === undefined || pairs.has(twoTower.version)) continue;
      pairs.set(twoTower.version, { label: twoTower.version, twoTower, ranker });
    }

    const production = (kind: ModelKind) =>
      [...versions.values()].find((row) => row.kind === kind && row.status === 'production');
    const twoTower = production('two_tower');
    const ranker = production('ranker');
    let defaultPair: ServedPair | null = null;
    if (twoTower !== undefined && ranker !== undefined) {
      defaultPair = {
        label: twoTower.version,
        twoTower: toVersion(twoTower),
        ranker: toVersion(ranker),
      };
      if (!pairs.has(defaultPair.label)) pairs.set(defaultPair.label, defaultPair);
    }

    environments.push({
      environmentId,
      defaultPair,
      pairs: [...pairs.values()].sort((a, b) => a.label.localeCompare(b.label)),
    });
  }
  return { environments };
}

/** Same snapshot, same string: the reloader swaps only when this changes (plan D3). */
export function snapshotFingerprint(snapshot: RegistrySnapshot): string {
  return JSON.stringify(snapshot);
}
