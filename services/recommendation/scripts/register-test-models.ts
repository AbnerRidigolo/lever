// Registers the hand-written ONNX test models as versions `test-v1` and `test-v2` (plan-quality
// D4): for end-to-end runs (infra/lakehouse/reco-e2e.sh) and the k6 bench (infra/k6) only, while
// ml/ does not exist. Never used by the service. Entry point:
// infra/lakehouse/reco-register-test-models.ts.
//
// What it writes, idempotently: the artifacts and manifests in the models bucket, the
// model_versions rows, one deterministic vector(64) embedding per active product for each
// two-tower version, the reco-model association (v1 → test-v1, v2 → test-v2) and the deployment
// status in one environment (`in_experiment` by default), with audit rows for each change
// (003/AC-3.4). The AC-3.6 feature schema check is the console's; these test versions skip it.
import { HeadObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import {
  auditLog,
  configVersions,
  createDb,
  environments,
  experimentEnvironments,
  experimentVariantModels,
  experiments,
  modelDeployments,
  modelVersions,
  productEmbeddings,
  products,
  projects,
  users,
  type Database,
} from '@lever/db';
import {
  EMBEDDING_DIMENSIONS,
  environmentKeySchema,
  modelStatusSchema,
  type EnvironmentKey,
  type ModelKind,
  type ModelStatus,
} from '@lever/schemas';
import { and, asc, eq, inArray, max } from 'drizzle-orm';

import { loadRecommendationEnv } from '../src/env.js';
import { createS3Client, ensureBucket } from '../src/registry/artifact-store.js';
import {
  buildRanker,
  buildUserTower,
  seededRandom,
  type FixtureModel,
} from '../test/fixtures/build-models.js';

export const TEST_MODEL_VERSIONS = ['test-v1', 'test-v2'] as const;
export type TestModelVersion = (typeof TEST_MODEL_VERSIONS)[number];

/** Variant of the seeded reco-model experiment that each test version serves. */
const VARIANT_OF: Record<TestModelVersion, string> = { 'test-v1': 'v1', 'test-v2': 'v2' };
/** Seeds of the fixture weights; different per version so the two models differ. */
const SEEDS: Record<TestModelVersion, { tower: number; ranker: number }> = {
  'test-v1': { tower: 101, ranker: 102 },
  'test-v2': { tower: 201, ranker: 202 },
};
const FEATURE_SCHEMA_VERSION = 'test-fixture';
const DATA_THROUGH = new Date('2026-12-01T00:00:00Z');
const TRAINED_AT = new Date('2026-12-02T00:00:00Z');
const PROJECT_SLUG = 'demo-store';
const ACTOR_EMAIL = 'admin@lever.local';

export interface RegisterTestModelsOptions {
  db: Database;
  s3: S3Client;
  bucket: string;
  environment: EnvironmentKey;
  status?: Extract<ModelStatus, 'candidate' | 'in_experiment' | 'production'>;
}

export interface RegisterTestModelsResult {
  /** `kind:version` → model_versions.id. */
  versions: Record<string, string>;
  /** Embeddings written by this run (0 when they were already there). */
  embeddings: number;
  /** Whether anything in the database changed. */
  changed: boolean;
}

/** Deterministic unit vector for a product and a version. */
function embeddingOf(productId: string, version: TestModelVersion): number[] {
  let hash = SEEDS[version].tower;
  for (const char of productId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
  const random = seededRandom(hash);
  const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, () => random() * 2 - 1);
  const norm = Math.hypot(...vector);
  return vector.map((value) => value / norm);
}

async function putIfMissing(
  s3: S3Client,
  bucket: string,
  key: string,
  body: Uint8Array | string,
): Promise<void> {
  try {
    await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return;
  } catch (error) {
    const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
    if (status !== 404) throw error;
  }
  await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }));
}

/** Registers the test models; see the file comment. Throws when a version clashes. */
export async function registerTestModels(
  options: RegisterTestModelsOptions,
): Promise<RegisterTestModelsResult> {
  const { db, s3, bucket } = options;
  const status = options.status ?? 'in_experiment';
  const models = new Map<
    string,
    { kind: ModelKind; version: TestModelVersion; model: FixtureModel }
  >();
  for (const version of TEST_MODEL_VERSIONS) {
    models.set(`two_tower:${version}`, {
      kind: 'two_tower',
      version,
      model: buildUserTower(SEEDS[version].tower),
    });
    models.set(`ranker:${version}`, {
      kind: 'ranker',
      version,
      model: buildRanker(SEEDS[version].ranker),
    });
  }

  // Artifacts first: they are immutable and content-addressed by version, so a rerun skips them.
  for (const { kind, version, model } of models.values()) {
    await putIfMissing(s3, bucket, `${kind}/${version}/model.onnx`, model.onnx);
    await putIfMissing(
      s3,
      bucket,
      `${kind}/${version}/manifest.json`,
      JSON.stringify(model.manifest),
    );
  }

  return db.transaction(async (tx) => {
    const [project] = await tx.select().from(projects).where(eq(projects.slug, PROJECT_SLUG));
    if (project === undefined) throw new Error(`project ${PROJECT_SLUG} not found (run db:seed)`);
    const [environment] = await tx
      .select()
      .from(environments)
      .where(
        and(eq(environments.projectId, project.id), eq(environments.key, options.environment)),
      );
    if (environment === undefined) throw new Error(`environment ${options.environment} not found`);
    const [actor] = await tx.select().from(users).where(eq(users.email, ACTOR_EMAIL));
    if (actor === undefined) throw new Error(`seed user ${ACTOR_EMAIL} not found (run db:seed)`);
    const [experiment] = await tx
      .select()
      .from(experiments)
      .where(and(eq(experiments.projectId, project.id), eq(experiments.key, 'reco-model')));
    if (experiment === undefined) throw new Error('reco-model experiment not found (run db:seed)');

    const audits: (typeof auditLog.$inferInsert)[] = [];
    const audit = (
      resourceType: 'model_version' | 'experiment',
      resourceId: string,
      before: unknown,
      after: unknown,
    ): void => {
      audits.push({
        projectId: project.id,
        actorId: actor.id,
        action: 'update',
        resourceType,
        resourceId,
        before,
        after,
      });
    };

    // model_versions
    const ids: Record<string, string> = {};
    for (const [key, { kind, version, model }] of models) {
      const artifactUri = `s3://${bucket}/${kind}/${version}/model.onnx`;
      const [existing] = await tx
        .select()
        .from(modelVersions)
        .where(
          and(
            eq(modelVersions.projectId, project.id),
            eq(modelVersions.kind, kind),
            eq(modelVersions.version, version),
          ),
        );
      if (existing !== undefined) {
        if (existing.artifactSha256 !== model.sha256 || existing.artifactUri !== artifactUri) {
          throw new Error(`${kind} ${version} is already registered with another artifact`);
        }
        ids[key] = existing.id;
        continue;
      }
      const [row] = await tx
        .insert(modelVersions)
        .values({
          projectId: project.id,
          kind,
          version,
          artifactUri,
          artifactSha256: model.sha256,
          featureSchemaVersion: FEATURE_SCHEMA_VERSION,
          offlineMetrics: {},
          dataThrough: DATA_THROUGH,
          trainedAt: TRAINED_AT,
        })
        .returning();
      if (row === undefined) throw new Error(`${kind} ${version} not inserted`);
      ids[key] = row.id;
      audits.push({
        projectId: project.id,
        actorId: actor.id,
        action: 'create',
        resourceType: 'model_version',
        resourceId: row.id,
        before: null,
        after: { kind, version, artifactSha256: model.sha256 },
      });
    }

    // Embeddings of each two-tower version, for every active product of the project.
    const catalog = await tx
      .select({ id: products.id, productId: products.productId })
      .from(products)
      .where(and(eq(products.projectId, project.id), eq(products.active, true)))
      .orderBy(asc(products.productId));
    let embeddings = 0;
    for (const version of TEST_MODEL_VERSIONS) {
      const versionId = ids[`two_tower:${version}`] ?? '';
      const present = new Set(
        (
          await tx
            .select({ productId: productEmbeddings.productId })
            .from(productEmbeddings)
            .where(eq(productEmbeddings.modelVersionId, versionId))
        ).map((row) => row.productId),
      );
      const missing = catalog.filter((product) => !present.has(product.id));
      for (let start = 0; start < missing.length; start += 500) {
        await tx.insert(productEmbeddings).values(
          missing.slice(start, start + 500).map((product) => ({
            modelVersionId: versionId,
            productId: product.id,
            embedding: embeddingOf(product.productId, version),
          })),
        );
      }
      if (missing.length > 0) {
        audit(
          'model_version',
          versionId,
          { embeddings: present.size },
          {
            embeddings: present.size + missing.length,
          },
        );
      }
      embeddings += missing.length;
    }

    // Deployment status in the environment.
    for (const [key, { kind }] of models) {
      const versionId = ids[key] ?? '';
      const [deployment] = await tx
        .select()
        .from(modelDeployments)
        .where(
          and(
            eq(modelDeployments.modelVersionId, versionId),
            eq(modelDeployments.environmentId, environment.id),
          ),
        );
      const previous: ModelStatus = deployment?.status ?? 'candidate';
      if (previous === status) continue;
      await tx
        .insert(modelDeployments)
        .values({ modelVersionId: versionId, kind, environmentId: environment.id, status })
        .onConflictDoUpdate({
          target: [modelDeployments.modelVersionId, modelDeployments.environmentId],
          set: { status, updatedAt: new Date() },
        });
      audit(
        'model_version',
        versionId,
        { environment: environment.key, status: previous },
        { environment: environment.key, status },
      );
    }

    // reco-model association, as the console stores it (AC-6.1).
    const wanted = TEST_MODEL_VERSIONS.map((version) => ({
      variantKey: VARIANT_OF[version],
      twoTowerVersion: version,
      rankerVersion: version,
      twoTowerVersionId: ids[`two_tower:${version}`] ?? '',
      rankerVersionId: ids[`ranker:${version}`] ?? '',
    }));
    const current = await tx
      .select()
      .from(experimentVariantModels)
      .where(eq(experimentVariantModels.experimentId, experiment.id));
    const same =
      current.length === wanted.length &&
      wanted.every((w) =>
        current.some(
          (c) =>
            c.variantKey === w.variantKey &&
            c.twoTowerVersionId === w.twoTowerVersionId &&
            c.rankerVersionId === w.rankerVersionId,
        ),
      );
    if (!same) {
      const running = await tx
        .select({ status: experimentEnvironments.status })
        .from(experimentEnvironments)
        .where(
          and(
            eq(experimentEnvironments.experimentId, experiment.id),
            eq(experimentEnvironments.status, 'running'),
          ),
        );
      if (running.length > 0) {
        throw new Error('reco-model is running: its model association is frozen (FR-007)');
      }
      const labels = new Map(
        (
          await tx
            .select({ id: modelVersions.id, version: modelVersions.version })
            .from(modelVersions)
            .where(
              inArray(
                modelVersions.id,
                current.flatMap((row) => [row.twoTowerVersionId, row.rankerVersionId]),
              ),
            )
        ).map((row) => [row.id, row.version]),
      );
      const before = current
        .map((row) => ({
          variantKey: row.variantKey,
          twoTowerVersion: labels.get(row.twoTowerVersionId) ?? '',
          rankerVersion: labels.get(row.rankerVersionId) ?? '',
        }))
        .sort((a, b) => a.variantKey.localeCompare(b.variantKey));
      await tx
        .delete(experimentVariantModels)
        .where(eq(experimentVariantModels.experimentId, experiment.id));
      await tx.insert(experimentVariantModels).values(
        wanted.map((w) => ({
          experimentId: experiment.id,
          variantKey: w.variantKey,
          twoTowerVersionId: w.twoTowerVersionId,
          rankerVersionId: w.rankerVersionId,
        })),
      );
      audit(
        'experiment',
        experiment.id,
        { variantModels: before },
        {
          variantModels: wanted.map(({ variantKey, twoTowerVersion, rankerVersion }) => ({
            variantKey,
            twoTowerVersion,
            rankerVersion,
          })),
        },
      );
    }

    if (audits.length > 0) await tx.insert(auditLog).values(audits);
    return { versions: ids, embeddings, changed: audits.length > 0 };
  });
}

/**
 * Puts reco-model in `running` in one environment the way the console does (experiment and
 * environment status, audit row, new config version for the decision service). Only for test
 * runs: the console checks the feature schema first (AC-3.6), which the test models cannot pass
 * while the online features are empty. Returns false when it was already running.
 */
export async function startRecoModel(
  db: Database,
  environmentKey: EnvironmentKey,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({
        experimentId: experiments.id,
        projectId: experiments.projectId,
        startedAt: experiments.startedAt,
        environmentId: environments.id,
        status: experimentEnvironments.status,
      })
      .from(experiments)
      .innerJoin(projects, eq(projects.id, experiments.projectId))
      .innerJoin(experimentEnvironments, eq(experimentEnvironments.experimentId, experiments.id))
      .innerJoin(environments, eq(environments.id, experimentEnvironments.environmentId))
      .where(
        and(
          eq(projects.slug, PROJECT_SLUG),
          eq(experiments.key, 'reco-model'),
          eq(environments.key, environmentKey),
        ),
      );
    if (row === undefined) throw new Error('reco-model experiment not found (run db:seed)');
    if (row.status === 'running') return false;
    if (row.status === 'completed') throw new Error('reco-model is completed');
    const [actor] = await tx.select().from(users).where(eq(users.email, ACTOR_EMAIL));
    if (actor === undefined) throw new Error(`seed user ${ACTOR_EMAIL} not found (run db:seed)`);
    await tx
      .update(experimentEnvironments)
      .set({ status: 'running' })
      .where(
        and(
          eq(experimentEnvironments.experimentId, row.experimentId),
          eq(experimentEnvironments.environmentId, row.environmentId),
        ),
      );
    await tx
      .update(experiments)
      .set({ status: 'running', startedAt: row.startedAt ?? new Date(), endedAt: null })
      .where(eq(experiments.id, row.experimentId));
    await tx.insert(auditLog).values({
      projectId: row.projectId,
      actorId: actor.id,
      action: 'update',
      resourceType: 'experiment',
      resourceId: row.experimentId,
      before: { environment: environmentKey, status: row.status },
      after: { environment: environmentKey, status: 'running' },
    });
    const [latest] = await tx
      .select({ version: max(configVersions.version) })
      .from(configVersions)
      .where(eq(configVersions.environmentId, row.environmentId));
    await tx
      .insert(configVersions)
      .values({ environmentId: row.environmentId, version: (latest?.version ?? 0) + 1 });
    return true;
  });
}

/** `[environment] [status] [--start]`, with the service's environment variables (see the infra entry). */
export async function runRegisterTestModelsCli(argv: readonly string[]): Promise<void> {
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  const environment = environmentKeySchema.parse(positional[0] ?? 'development');
  const status = modelStatusSchema
    .extract(['candidate', 'in_experiment', 'production'])
    .parse(positional[1] ?? 'in_experiment');
  const env = loadRecommendationEnv();
  const s3 = createS3Client({
    endpoint: env.LAKE_S3_ENDPOINT,
    region: env.LAKE_S3_REGION,
    accessKeyId: env.LAKE_S3_ACCESS_KEY,
    secretAccessKey: env.LAKE_S3_SECRET_KEY,
  });
  const { db, close } = createDb(env.DATABASE_URL, { maxConnections: 1 });
  try {
    await ensureBucket(s3, env.LEVER_MODELS_BUCKET);
    const result = await registerTestModels({
      db,
      s3,
      bucket: env.LEVER_MODELS_BUCKET,
      environment,
      status,
    });
    const started = argv.includes('--start') ? await startRecoModel(db, environment) : false;
    process.stdout.write(`${JSON.stringify({ environment, status, started, ...result })}\n`);
  } finally {
    await close();
    s3.destroy();
  }
}
