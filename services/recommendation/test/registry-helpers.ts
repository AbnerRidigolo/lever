import { randomUUID } from 'node:crypto';

import { experimentVariantModels, modelDeployments, modelVersions, type Database } from '@lever/db';
import type { ModelKind, ModelStatus } from '@lever/schemas';

import type { RegistryVersion } from '../src/registry/model-loader.js';
import type { FixtureModel } from './fixtures/build-models.js';
import type { TestSeaweedfs } from './seaweedfs.js';

/** Id of the seeded `reco-model` experiment (variants v1 and v2). */
export const RECO_MODEL_EXPERIMENT_ID = async (db: Database): Promise<string> => {
  const row = await db.query.experiments.findFirst({
    where: (table, { eq }) => eq(table.key, 'reco-model'),
  });
  if (row === undefined) throw new Error('seeded reco-model experiment not found');
  return row.id;
};

export interface RegisterOptions {
  projectId: string;
  kind: ModelKind;
  version?: string;
  artifactUri?: string;
  artifactSha256?: string;
}

/** Inserts a model version; artifact fields default to a placeholder that is never loaded. */
export async function registerVersion(
  db: Database,
  options: RegisterOptions,
): Promise<RegistryVersion> {
  const version = options.version ?? `v-${randomUUID().slice(0, 8)}`;
  const [row] = await db
    .insert(modelVersions)
    .values({
      projectId: options.projectId,
      kind: options.kind,
      version,
      artifactUri: options.artifactUri ?? `s3://lever-models/${options.kind}/${version}/model.onnx`,
      artifactSha256: options.artifactSha256 ?? 'a'.repeat(64),
      featureSchemaVersion: 'fs-1',
      offlineMetrics: {},
      dataThrough: new Date('2026-12-01T00:00:00Z'),
      trainedAt: new Date('2026-12-02T00:00:00Z'),
    })
    .returning();
  if (row === undefined) throw new Error('model version not inserted');
  return {
    id: row.id,
    kind: row.kind,
    version: row.version,
    artifactUri: row.artifactUri,
    artifactSha256: row.artifactSha256,
  };
}

/** Uploads a fixture model and its manifest, then registers it with the right hash. */
export async function publishFixture(
  db: Database,
  s3: TestSeaweedfs,
  options: { projectId: string; kind: ModelKind; model: FixtureModel; sha256?: string },
): Promise<RegistryVersion> {
  const version = `v-${randomUUID().slice(0, 8)}`;
  const prefix = `${options.kind}/${version}`;
  const artifactUri = await s3.put(`${prefix}/model.onnx`, options.model.onnx);
  await s3.put(`${prefix}/manifest.json`, JSON.stringify(options.model.manifest));
  return registerVersion(db, {
    projectId: options.projectId,
    kind: options.kind,
    version,
    artifactUri,
    artifactSha256: options.sha256 ?? options.model.sha256,
  });
}

export async function deploy(
  db: Database,
  version: RegistryVersion,
  environmentId: string,
  status: ModelStatus,
): Promise<void> {
  await db
    .insert(modelDeployments)
    .values({ modelVersionId: version.id, kind: version.kind, environmentId, status })
    .onConflictDoUpdate({
      target: [modelDeployments.modelVersionId, modelDeployments.environmentId],
      set: { status, updatedAt: new Date() },
    });
}

export async function associate(
  db: Database,
  experimentId: string,
  variantKey: string,
  twoTower: RegistryVersion,
  ranker: RegistryVersion,
): Promise<void> {
  await db.insert(experimentVariantModels).values({
    experimentId,
    variantKey,
    twoTowerVersionId: twoTower.id,
    rankerVersionId: ranker.id,
  });
}

/** Removes every association and version (the test database only). */
export async function clearModels(db: Database): Promise<void> {
  await db.delete(experimentVariantModels);
  await db.delete(modelVersions);
}
