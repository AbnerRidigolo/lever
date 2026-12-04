import { randomUUID } from 'node:crypto';

import { EMBEDDING_DIMENSIONS } from '@lever/schemas';
import { and, cosineDistance, eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';

import type { Database } from '../src/client.js';
import {
  experiments,
  experimentVariantModels,
  modelDeployments,
  modelVersions,
  productEmbeddings,
  products,
  userFeaturesOnline,
} from '../src/schema/index.js';
import {
  createTestProject,
  pgErrorCode,
  PG_FOREIGN_KEY_VIOLATION,
  PG_UNIQUE_VIOLATION,
  useTestDb,
} from './helpers.js';

const db = useTestDb();

type Kind = 'two_tower' | 'ranker';

async function createModelVersion(
  database: Database,
  projectId: string,
  kind: Kind,
  version = `v-${randomUUID().slice(0, 8)}`,
) {
  const [row] = await database
    .insert(modelVersions)
    .values({
      projectId,
      kind,
      version,
      artifactUri: `s3://lever-models/${kind}/${version}/model.onnx`,
      artifactSha256: 'b'.repeat(64),
      featureSchemaVersion: 'fs-1',
      offlineMetrics: { recallAt200: 0.4 },
      dataThrough: new Date('2026-12-01T00:00:00Z'),
      trainedAt: new Date('2026-12-02T00:00:00Z'),
    })
    .returning();
  if (row === undefined) throw new Error('insert returned no row');
  return row;
}

async function createProducts(database: Database, projectId: string, count: number) {
  return database
    .insert(products)
    .values(
      Array.from({ length: count }, (_, index) => ({
        projectId,
        productId: `prd-${String(index + 1).padStart(4, '0')}`,
        name: `Produto ${index + 1}`,
        description: 'Produto sintético de teste.',
        category: 'casa',
        priceCents: 1990,
        display: { hue: 10, shape: 'circle' as const },
      })),
    )
    .returning();
}

function unitVector(axis: number): number[] {
  return Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) => (index === axis ? 1 : 0));
}

describe('pgvector', () => {
  it('003/AC-4.4: migrations enable the vector extension on a fresh database', async () => {
    const rows = await db.execute<{ extname: string }>(
      sql`SELECT extname FROM pg_extension WHERE extname = 'vector'`,
    );
    expect(rows).toHaveLength(1);
  });

  it('003/AC-4.1: product_embeddings rejects a vector with dimension other than 64', async () => {
    const project = await createTestProject(db);
    const model = await createModelVersion(db, project.projectId, 'two_tower');
    const [product] = await createProducts(db, project.projectId, 1);
    if (product === undefined) throw new Error('no product');

    await db
      .insert(productEmbeddings)
      .values({ modelVersionId: model.id, productId: product.id, embedding: unitVector(0) });
    const code = await pgErrorCode(
      db.execute(
        sql`INSERT INTO product_embeddings (model_version_id, product_id, embedding)
            VALUES (${model.id}, ${product.id}, ${'[' + Array(63).fill(0).join(',') + ']'}::vector)`,
      ),
    );
    expect(code).toBe('22000');
  });

  it('003/AC-4.1: the hnsw index with vector_cosine_ops exists', async () => {
    const rows = await db.execute<{ indexdef: string }>(sql`
      SELECT indexdef FROM pg_indexes
      WHERE tablename = 'product_embeddings' AND indexname = 'product_embeddings_hnsw_idx'
    `);
    expect(rows[0]?.indexdef).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
  });

  it('003/AC-4.2: embeddings of two two_tower versions coexist and a query by version returns only its own', async () => {
    const project = await createTestProject(db);
    const first = await createModelVersion(db, project.projectId, 'two_tower', 'v1');
    const second = await createModelVersion(db, project.projectId, 'two_tower', 'v2');
    const items = await createProducts(db, project.projectId, 3);
    await db.insert(productEmbeddings).values([
      ...items.map((item, index) => ({
        modelVersionId: first.id,
        productId: item.id,
        embedding: unitVector(index),
      })),
      ...items.slice(0, 2).map((item, index) => ({
        modelVersionId: second.id,
        productId: item.id,
        embedding: unitVector(index + 10),
      })),
    ]);

    const query = unitVector(0);
    const nearest = await db
      .select({
        modelVersionId: productEmbeddings.modelVersionId,
        productId: productEmbeddings.productId,
      })
      .from(productEmbeddings)
      .where(eq(productEmbeddings.modelVersionId, second.id))
      .orderBy(cosineDistance(productEmbeddings.embedding, query))
      .limit(200);
    expect(nearest).toHaveLength(2);
    expect(nearest.every((row) => row.modelVersionId === second.id)).toBe(true);

    const own = await db
      .select({ productId: productEmbeddings.productId })
      .from(productEmbeddings)
      .where(eq(productEmbeddings.modelVersionId, first.id))
      .orderBy(cosineDistance(productEmbeddings.embedding, query))
      .limit(1);
    expect(own[0]?.productId).toBe(items[0]?.id);
  });
});

describe('model registry', () => {
  it('003/AC-3.1: model version is unique per project, kind and version', async () => {
    const project = await createTestProject(db);
    await createModelVersion(db, project.projectId, 'two_tower', 'v1');
    await createModelVersion(db, project.projectId, 'ranker', 'v1');
    expect(await pgErrorCode(createModelVersion(db, project.projectId, 'two_tower', 'v1'))).toBe(
      PG_UNIQUE_VIOLATION,
    );
  });

  it('003/AC-3.2: a second production deployment of the same kind and environment is rejected', async () => {
    const project = await createTestProject(db);
    const first = await createModelVersion(db, project.projectId, 'ranker');
    const second = await createModelVersion(db, project.projectId, 'ranker');
    await db.insert(modelDeployments).values({
      modelVersionId: first.id,
      kind: 'ranker',
      environmentId: project.productionId,
      status: 'production',
    });
    expect(
      await pgErrorCode(
        db.insert(modelDeployments).values({
          modelVersionId: second.id,
          kind: 'ranker',
          environmentId: project.productionId,
          status: 'production',
        }),
      ),
    ).toBe(PG_UNIQUE_VIOLATION);

    // One status row per version and environment.
    expect(
      await pgErrorCode(
        db.insert(modelDeployments).values({
          modelVersionId: first.id,
          kind: 'ranker',
          environmentId: project.productionId,
          status: 'archived',
        }),
      ),
    ).toBe(PG_UNIQUE_VIOLATION);

    // The denormalized kind must match the version's kind.
    expect(
      await pgErrorCode(
        db.insert(modelDeployments).values({
          modelVersionId: second.id,
          kind: 'two_tower',
          environmentId: project.developmentId,
          status: 'candidate',
        }),
      ),
    ).toBe(PG_FOREIGN_KEY_VIOLATION);
  });

  it('003/AC-3.2: production of different kinds or environments coexist', async () => {
    const project = await createTestProject(db);
    const twoTower = await createModelVersion(db, project.projectId, 'two_tower');
    const ranker = await createModelVersion(db, project.projectId, 'ranker');
    const otherRanker = await createModelVersion(db, project.projectId, 'ranker');
    await db.insert(modelDeployments).values([
      {
        modelVersionId: twoTower.id,
        kind: 'two_tower',
        environmentId: project.productionId,
        status: 'production',
      },
      {
        modelVersionId: ranker.id,
        kind: 'ranker',
        environmentId: project.productionId,
        status: 'production',
      },
      {
        modelVersionId: otherRanker.id,
        kind: 'ranker',
        environmentId: project.developmentId,
        status: 'production',
      },
      {
        modelVersionId: otherRanker.id,
        kind: 'ranker',
        environmentId: project.productionId,
        status: 'archived',
      },
    ]);
    const rows = await db
      .select()
      .from(modelDeployments)
      .where(
        and(
          eq(modelDeployments.status, 'production'),
          eq(modelDeployments.environmentId, project.productionId),
        ),
      );
    expect(rows).toHaveLength(2);
  });

  it('003/AC-6.1: experiment_variant_models has one row per experiment and variant', async () => {
    const project = await createTestProject(db);
    const twoTower = await createModelVersion(db, project.projectId, 'two_tower');
    const ranker = await createModelVersion(db, project.projectId, 'ranker');
    const [experiment] = await db
      .insert(experiments)
      .values({
        projectId: project.projectId,
        key: 'reco-model',
        hypothesis: 'Reco',
        salt: 'salt-reco-model',
      })
      .returning();
    if (experiment === undefined) throw new Error('no experiment');
    const row = {
      experimentId: experiment.id,
      variantKey: 'v1',
      twoTowerVersionId: twoTower.id,
      rankerVersionId: ranker.id,
    };
    await db.insert(experimentVariantModels).values(row);
    expect(await pgErrorCode(db.insert(experimentVariantModels).values(row))).toBe(
      PG_UNIQUE_VIOLATION,
    );
    await db.insert(experimentVariantModels).values({ ...row, variantKey: 'v2' });
  });
});

describe('online features', () => {
  it('003/AC-1.4: online features are unique per environment and user and keep data_through', async () => {
    const project = await createTestProject(db);
    const dataThrough = new Date('2026-12-03T00:00:00Z');
    const row = {
      environmentId: project.developmentId,
      userId: 'user-1',
      features: { f1: 0.5 },
      featureSchemaVersion: 'fs-1',
      dataThrough,
    };
    await db.insert(userFeaturesOnline).values(row);
    expect(await pgErrorCode(db.insert(userFeaturesOnline).values(row))).toBe(PG_UNIQUE_VIOLATION);
    await db.insert(userFeaturesOnline).values({ ...row, environmentId: project.productionId });
    const [stored] = await db
      .select()
      .from(userFeaturesOnline)
      .where(eq(userFeaturesOnline.environmentId, project.developmentId));
    expect(stored?.dataThrough.toISOString()).toBe(dataThrough.toISOString());
    expect(stored?.features).toEqual({ f1: 0.5 });
  });
});
