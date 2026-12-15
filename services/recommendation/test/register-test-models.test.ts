import { GetObjectCommand } from '@aws-sdk/client-s3';
import {
  auditLog,
  configVersions,
  createDb,
  experimentEnvironments,
  experimentVariantModels,
  experiments,
  modelDeployments,
  modelVersions,
  productEmbeddings,
  products,
  type DbConnection,
} from '@lever/db';
import { EMBEDDING_DIMENSIONS } from '@lever/schemas';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';

import {
  registerTestModels,
  startRecoModel,
  TEST_MODEL_VERSIONS,
  type RegisterTestModelsResult,
} from '../scripts/register-test-models.js';
import { createS3ArtifactStore, sha256Hex } from '../src/registry/artifact-store.js';
import { createModelLoader } from '../src/registry/model-loader.js';
import { clearModels, RECO_MODEL_EXPERIMENT_ID } from './registry-helpers.js';
import { startSeaweedfs, type TestSeaweedfs } from './seaweedfs.js';

// infra/lakehouse/reco-register-test-models.ts (plan-quality D4, T5): two hand-written ONNX pairs
// registered as test-v1 and test-v2 for end-to-end runs and benchmarks, without ml/.

const DEV_ENV = '00000000-0000-4000-8000-000000000020';
const PROJECT = '00000000-0000-4000-8000-000000000010';

let connection: DbConnection;
let s3: TestSeaweedfs;
let first: RegisterTestModelsResult;

beforeAll(async () => {
  connection = createDb(inject('databaseUrl'), { maxConnections: 2 });
  await connection.db.delete(productEmbeddings);
  await clearModels(connection.db);
  s3 = await startSeaweedfs();
  first = await registerTestModels({
    db: connection.db,
    s3: s3.client,
    bucket: s3.bucket,
    environment: 'development',
  });
});

afterAll(async () => {
  await connection.db.delete(productEmbeddings);
  await clearModels(connection.db);
  await connection.close();
  await s3.close();
});

async function readObject(uri: string): Promise<Uint8Array> {
  const [, bucket = '', key = ''] = /^s3:\/\/([^/]+)\/(.+)$/.exec(uri) ?? [];
  const object = await s3.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  return object.Body?.transformToByteArray() ?? new Uint8Array();
}

describe('registerTestModels', () => {
  it('003/AC-6.4 (support): registers test-v1 and test-v2 of both kinds with the hash of the stored artifact', async () => {
    const rows = await connection.db
      .select()
      .from(modelVersions)
      .where(eq(modelVersions.projectId, PROJECT));
    expect(rows.map((row) => `${row.kind}:${row.version}`).sort()).toEqual([
      'ranker:test-v1',
      'ranker:test-v2',
      'two_tower:test-v1',
      'two_tower:test-v2',
    ]);
    expect(TEST_MODEL_VERSIONS).toEqual(['test-v1', 'test-v2']);
    for (const row of rows) {
      expect(sha256Hex(await readObject(row.artifactUri)), row.version).toBe(row.artifactSha256);
    }
    // The two versions are different models.
    const towers = rows.filter((row) => row.kind === 'two_tower');
    expect(new Set(towers.map((row) => row.artifactSha256)).size).toBe(2);
  });

  it('003/AC-3.3 (support): the service loader accepts every registered artifact and its manifest', async () => {
    const load = createModelLoader(createS3ArtifactStore(s3.client));
    const rows = await connection.db.select().from(modelVersions);
    for (const row of rows) {
      const model = await load({
        id: row.id,
        kind: row.kind,
        version: row.version,
        artifactUri: row.artifactUri,
        artifactSha256: row.artifactSha256,
      });
      expect(model).toBeDefined();
    }
  });

  it('003/AC-4.1 (support): publishes one vector(64) embedding per active product for each two-tower version', async () => {
    const [counted] = await connection.db
      .select({ count: sql<number>`count(*)::int` })
      .from(products)
      .where(and(eq(products.projectId, PROJECT), eq(products.active, true)));
    const productCount = counted?.count ?? 0;
    expect(productCount).toBeGreaterThan(0);
    const towers = await connection.db
      .select({ id: modelVersions.id })
      .from(modelVersions)
      .where(eq(modelVersions.kind, 'two_tower'));
    for (const tower of towers) {
      const [stats] = await connection.db
        .select({
          count: sql<number>`count(*)::int`,
          dims: sql<number>`min(vector_dims(${productEmbeddings.embedding}))::int`,
        })
        .from(productEmbeddings)
        .where(eq(productEmbeddings.modelVersionId, tower.id));
      expect(stats?.count).toBe(productCount);
      expect(stats?.dims).toBe(EMBEDDING_DIMENSIONS);
    }
    expect(first.embeddings).toBe(productCount * 2);
  });

  it('003/AC-6.1 (support): associates v1 with test-v1 and v2 with test-v2, in_experiment in the chosen environment', async () => {
    const experimentId = await RECO_MODEL_EXPERIMENT_ID(connection.db);
    const associations = await connection.db
      .select({
        variant: experimentVariantModels.variantKey,
        tower: modelVersions.version,
      })
      .from(experimentVariantModels)
      .innerJoin(modelVersions, eq(modelVersions.id, experimentVariantModels.twoTowerVersionId))
      .where(eq(experimentVariantModels.experimentId, experimentId));
    expect(associations.sort((a, b) => a.variant.localeCompare(b.variant))).toEqual([
      { variant: 'v1', tower: 'test-v1' },
      { variant: 'v2', tower: 'test-v2' },
    ]);
    const deployments = await connection.db.select().from(modelDeployments);
    expect(deployments).toHaveLength(4);
    expect(deployments.every((row) => row.environmentId === DEV_ENV)).toBe(true);
    expect(deployments.every((row) => row.status === 'in_experiment')).toBe(true);
  });

  it('003/AC-3.4: status changes, the association and the embeddings are audited', async () => {
    const ids = (await connection.db.select({ id: modelVersions.id }).from(modelVersions)).map(
      (row) => row.id,
    );
    const experimentId = await RECO_MODEL_EXPERIMENT_ID(connection.db);
    const versionAudit = await connection.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.resourceType, 'model_version'), inArray(auditLog.resourceId, ids)));
    const afters = versionAudit.map((row) => JSON.stringify(row.after));
    expect(afters.filter((after) => after.includes('"status":"in_experiment"'))).toHaveLength(4);
    expect(afters.filter((after) => after.includes('"embeddings"'))).toHaveLength(2);
    const experimentAudit = await connection.db
      .select()
      .from(auditLog)
      .where(and(eq(auditLog.resourceType, 'experiment'), eq(auditLog.resourceId, experimentId)));
    expect(experimentAudit.some((row) => JSON.stringify(row.after).includes('test-v2'))).toBe(true);
  });

  it('003/AC-3.4: is idempotent: a second run changes nothing and writes no audit row', async () => {
    const before = await connection.db.select({ count: sql<number>`count(*)::int` }).from(auditLog);
    const again = await registerTestModels({
      db: connection.db,
      s3: s3.client,
      bucket: s3.bucket,
      environment: 'development',
    });
    const after = await connection.db.select({ count: sql<number>`count(*)::int` }).from(auditLog);
    expect(after).toEqual(before);
    expect(again.versions).toEqual(first.versions);
    expect(again.changed).toBe(false);
    expect(first.changed).toBe(true);
  });

  it('003/AC-6.5 (support): starts reco-model in one environment once, with a new config version', async () => {
    const experimentId = await RECO_MODEL_EXPERIMENT_ID(connection.db);
    const versions = async () =>
      (
        await connection.db
          .select({ version: configVersions.version })
          .from(configVersions)
          .where(eq(configVersions.environmentId, DEV_ENV))
      ).length;
    const before = await versions();
    expect(await startRecoModel(connection.db, 'development')).toBe(true);
    expect(await startRecoModel(connection.db, 'development')).toBe(false);
    expect(await versions()).toBe(before + 1);
    const states = await connection.db
      .select({ status: experimentEnvironments.status })
      .from(experimentEnvironments)
      .where(
        and(
          eq(experimentEnvironments.experimentId, experimentId),
          eq(experimentEnvironments.environmentId, DEV_ENV),
        ),
      );
    expect(states).toEqual([{ status: 'running' }]);
    // While it runs, the association is frozen: same association passes, another one fails.
    await expect(
      registerTestModels({
        db: connection.db,
        s3: s3.client,
        bucket: s3.bucket,
        environment: 'development',
      }),
    ).resolves.toMatchObject({ changed: false });
    await connection.db.delete(experimentVariantModels);
    await expect(
      registerTestModels({
        db: connection.db,
        s3: s3.client,
        bucket: s3.bucket,
        environment: 'development',
      }),
    ).rejects.toThrow(/frozen/);
    // Back to the seeded state for the other test files.
    await connection.db
      .update(experimentEnvironments)
      .set({ status: 'draft' })
      .where(eq(experimentEnvironments.experimentId, experimentId));
    await connection.db
      .update(experiments)
      .set({ status: 'draft', startedAt: null })
      .where(eq(experiments.id, experimentId));
  });

  it('003/AC-3.3: refuses a registered version whose artifact hash differs from the test model', async () => {
    await connection.db
      .update(modelVersions)
      .set({ artifactSha256: 'b'.repeat(64) })
      .where(and(eq(modelVersions.kind, 'ranker'), eq(modelVersions.version, 'test-v1')));
    await expect(
      registerTestModels({
        db: connection.db,
        s3: s3.client,
        bucket: s3.bucket,
        environment: 'development',
      }),
    ).rejects.toThrow(/ranker test-v1 is already registered with another artifact/);
  });
});
