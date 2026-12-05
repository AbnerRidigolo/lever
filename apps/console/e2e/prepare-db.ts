import {
  analysisRuns,
  createDb,
  environments,
  experimentEnvironments,
  experimentResults,
  experiments,
  experimentVariantModels,
  metrics,
  modelDeployments,
  modelVersions,
  productFeaturesOnline,
  projectMembers,
  projects,
  runMigrations,
  seed,
  srmChecks,
  userFeaturesOnline,
  users,
  type Database,
} from '@lever/db';
import { and, eq } from 'drizzle-orm';
import postgres from 'postgres';

import { ADMIN_DATABASE_URL, E2E_DATABASE_URL, EDITOR_EMAIL, VIEWER_EMAIL } from './env';

type StoredResult = typeof experimentResults.$inferInsert;

/**
 * Synthetic results of `checkout-layout` in one environment, as the analysis job would store
 * them. Both variants are above the planned size (14,748) and the primary metric has a very
 * small adjusted p-value. With `skewed` the split is 14,900 / 16,100 and the SRM p-value is
 * 0.00003, so only the SRM alert keeps the primary metric from being significant; without it
 * there is no SRM row and the results are significant. The primary metric has CUPED rows
 * (+1.10 p.p.) and unadjusted rows (+1.20 p.p.); the other metrics have unadjusted rows only.
 *
 * Every number is made up. The SRM p-value is injected for display, not computed from the
 * observed counts, and `pValueAdjusted = pValue` is synthetic, not a real Holm correction.
 */
async function seedResults(
  db: Database,
  projectId: string,
  environmentKey: 'production' | 'development',
  skewed: boolean,
): Promise<void> {
  const controlUsers = skewed ? 14_900 : 15_000;
  const variantUsers = skewed ? 16_100 : 15_100;
  const [environment] = await db
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, projectId), eq(environments.key, environmentKey)));
  const [experiment] = await db
    .select()
    .from(experiments)
    .where(and(eq(experiments.projectId, projectId), eq(experiments.key, 'checkout-layout')));
  if (environment === undefined || experiment === undefined) throw new Error('seed rows missing');
  const catalog = await db.select().from(metrics).where(eq(metrics.projectId, projectId));
  const metricId = (key: string): string => {
    const found = catalog.find((metric) => metric.key === key);
    if (found === undefined) throw new Error(`seed metric ${key} missing`);
    return found.id;
  };

  const [run] = await db
    .insert(analysisRuns)
    .values({
      environmentId: environment.id,
      startedAt: new Date('2026-11-20T15:00:00Z'),
      finishedAt: new Date('2026-11-20T15:05:00Z'),
      status: 'succeeded',
      dataThrough: new Date('2026-11-20T14:30:00Z'),
    })
    .returning();
  if (run === undefined) throw new Error('analysis run was not inserted');

  const rows = (
    key: string,
    method: StoredResult['method'],
    control: number,
    variant: number,
    effect: { deltaAbs: number; deltaRel: number; ciLow: number; ciHigh: number; p: number },
    cuped: boolean,
  ): StoredResult[] => [
    {
      analysisRunId: run.id,
      experimentId: experiment.id,
      environmentId: environment.id,
      metricId: metricId(key),
      variantKey: 'one-page',
      users: controlUsers,
      value: control,
      cuped,
      method,
    },
    {
      analysisRunId: run.id,
      experimentId: experiment.id,
      environmentId: environment.id,
      metricId: metricId(key),
      variantKey: 'multi-step',
      users: variantUsers,
      value: variant,
      deltaAbs: effect.deltaAbs,
      deltaRel: effect.deltaRel,
      ciLow: effect.ciLow,
      ciHigh: effect.ciHigh,
      pValue: effect.p,
      pValueAdjusted: effect.p,
      cuped,
      method,
    },
  ];

  await db
    .insert(experimentResults)
    .values([
      ...rows(
        'checkout-conversion',
        'z_test_proportions',
        0.1,
        0.112,
        { deltaAbs: 0.012, deltaRel: 0.12, ciLow: 0.006, ciHigh: 0.018, p: 0.0004 },
        false,
      ),
      ...rows(
        'checkout-conversion',
        'z_test_proportions',
        0.1,
        0.111,
        { deltaAbs: 0.011, deltaRel: 0.11, ciLow: 0.007, ciHigh: 0.015, p: 0.0003 },
        true,
      ),
      ...rows(
        'revenue-per-user',
        'welch_t_test',
        41.5,
        43.2,
        { deltaAbs: 1.7, deltaRel: 0.041, ciLow: -0.4, ciHigh: 3.8, p: 0.21 },
        false,
      ),
      ...rows(
        'add-to-cart-rate',
        'delta_method',
        0.31,
        0.33,
        { deltaAbs: 0.02, deltaRel: 0.0645, ciLow: 0.005, ciHigh: 0.035, p: 0.04 },
        false,
      ),
      ...rows(
        'checkout-error-rate',
        'z_test_proportions',
        0.02,
        0.021,
        { deltaAbs: 0.001, deltaRel: 0.05, ciLow: -0.002, ciHigh: 0.004, p: 0.7 },
        false,
      ),
    ]);

  if (!skewed) return;
  await db.insert(srmChecks).values({
    analysisRunId: run.id,
    experimentId: experiment.id,
    environmentId: environment.id,
    observed: { 'one-page': controlUsers, 'multi-step': variantUsers },
    expected: { 'one-page': 15_500, 'multi-step': 15_500 },
    pValue: 0.00003,
    excludedUsers: 12,
  });
}

const FEATURE_SCHEMA = 'fs-e2e-1';

/**
 * Synthetic model registry for `reco-model` (003/AC-3.5, AC-3.7): two-tower and ranker `v1` and
 * `v2`, with made-up hashes, URIs and offline metrics. `v1` is in production in both environments;
 * `reco-model` runs in production with v1 (control) against v2, so `v2` is `in_experiment` there.
 * One user and one product row of online features carry the same feature schema version.
 */
async function seedModels(db: Database, projectId: string): Promise<void> {
  const envs = await db.select().from(environments).where(eq(environments.projectId, projectId));
  const [experiment] = await db
    .select()
    .from(experiments)
    .where(and(eq(experiments.projectId, projectId), eq(experiments.key, 'reco-model')));
  if (experiment === undefined) throw new Error('seed experiment reco-model missing');

  const ids: Record<string, string> = {};
  for (const kind of ['two_tower', 'ranker'] as const) {
    for (const [index, version] of (['v1', 'v2'] as const).entries()) {
      const [row] = await db
        .insert(modelVersions)
        .values({
          projectId,
          kind,
          version,
          artifactUri: `s3://lever-models-e2e/${kind}/${version}/model.bin`,
          artifactSha256: (index === 0 ? '1' : '2').repeat(64),
          featureSchemaVersion: FEATURE_SCHEMA,
          offlineMetrics:
            kind === 'two_tower'
              ? { 'recall@200': index === 0 ? 0.41 : 0.47 }
              : { 'ndcg@8': index === 0 ? 0.32 : 0.36 },
          dataThrough: new Date('2026-11-30T00:00:00Z'),
          trainedAt: new Date('2026-12-01T03:00:00Z'),
        })
        .returning();
      if (row === undefined) throw new Error('model version was not inserted');
      ids[`${kind}:${version}`] = row.id;
    }
  }
  const id = (key: string): string => {
    const found = ids[key];
    if (found === undefined) throw new Error(`model ${key} missing`);
    return found;
  };

  for (const env of envs) {
    for (const kind of ['two_tower', 'ranker'] as const) {
      await db.insert(modelDeployments).values({
        modelVersionId: id(`${kind}:v1`),
        kind,
        environmentId: env.id,
        status: 'production',
      });
      if (env.key === 'production') {
        await db.insert(modelDeployments).values({
          modelVersionId: id(`${kind}:v2`),
          kind,
          environmentId: env.id,
          status: 'in_experiment',
        });
      }
    }
    const dataThrough = new Date('2026-11-30T00:00:00Z');
    await db.insert(userFeaturesOnline).values({
      environmentId: env.id,
      userId: 'user-e2e-0001',
      features: { orders_30d: 2 },
      featureSchemaVersion: FEATURE_SCHEMA,
      dataThrough,
    });
    await db.insert(productFeaturesOnline).values({
      environmentId: env.id,
      productId: 'prd-0001',
      features: { price: 129.9 },
      featureSchemaVersion: FEATURE_SCHEMA,
      dataThrough,
    });
  }

  await db.insert(experimentVariantModels).values(
    (['v1', 'v2'] as const).map((variant) => ({
      experimentId: experiment.id,
      variantKey: variant,
      twoTowerVersionId: id(`two_tower:${variant}`),
      rankerVersionId: id(`ranker:${variant}`),
    })),
  );
  const production = envs.find((env) => env.key === 'production');
  if (production === undefined) throw new Error('production environment missing');
  await db
    .update(experimentEnvironments)
    .set({ status: 'running' })
    .where(
      and(
        eq(experimentEnvironments.experimentId, experiment.id),
        eq(experimentEnvironments.environmentId, production.id),
      ),
    );
  await db
    .update(experiments)
    .set({ status: 'running', startedAt: new Date('2026-12-02T12:00:00Z') })
    .where(eq(experiments.id, experiment.id));
}

// Recreates the E2E database: migrations, seed, plus an editor and a viewer in the demo project
// and synthetic analysis results for `checkout-layout`
// (production with an SRM alert, development without), plus the synthetic model registry of
// `reco-model`.
const admin = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => undefined });
await admin.unsafe('DROP DATABASE IF EXISTS lever_e2e WITH (FORCE)');
await admin.unsafe('CREATE DATABASE lever_e2e');
await admin.end();

const { db, close } = createDb(E2E_DATABASE_URL, { maxConnections: 1 });
await runMigrations(db);
await seed(db);

const [project] = await db.select().from(projects).where(eq(projects.slug, 'demo-store'));
if (project === undefined) throw new Error('seed project missing');

const members = [
  { email: EDITOR_EMAIL, role: 'editor' as const },
  { email: VIEWER_EMAIL, role: 'viewer' as const },
];
for (const { email, role } of members) {
  const [user] = await db.insert(users).values({ email }).returning();
  if (user === undefined) throw new Error('user was not inserted');
  await db.insert(projectMembers).values({ projectId: project.id, userId: user.id, role });
}
await seedResults(db, project.id, 'production', true);
await seedResults(db, project.id, 'development', false);
await seedModels(db, project.id);
await close();
