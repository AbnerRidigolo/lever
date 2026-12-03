import {
  analysisRuns,
  createDb,
  environments,
  experimentResults,
  experiments,
  metrics,
  projectMembers,
  projects,
  runMigrations,
  seed,
  srmChecks,
  users,
  type Database,
} from '@lever/db';
import { and, eq } from 'drizzle-orm';
import postgres from 'postgres';

import { ADMIN_DATABASE_URL, E2E_DATABASE_URL, EDITOR_EMAIL, VIEWER_EMAIL } from './env';

type StoredResult = typeof experimentResults.$inferInsert;

/**
 * Synthetic results of `checkout-layout` in production, as the analysis job would store them:
 * both variants are above the planned size (14,748) and the primary metric has a very small
 * adjusted p-value, so only the SRM alert (p = 0.00003) keeps it from being significant.
 * The primary metric has CUPED rows (+1.10 p.p.) and unadjusted rows (+1.20 p.p.); the other
 * metrics have unadjusted rows only.
 */
async function seedResults(db: Database, projectId: string): Promise<void> {
  const [environment] = await db
    .select()
    .from(environments)
    .where(and(eq(environments.projectId, projectId), eq(environments.key, 'production')));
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
      users: 15_000,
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
      users: 15_100,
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

  await db.insert(srmChecks).values({
    analysisRunId: run.id,
    experimentId: experiment.id,
    environmentId: environment.id,
    observed: { 'one-page': 15_000, 'multi-step': 15_100 },
    expected: { 'one-page': 15_050, 'multi-step': 15_050 },
    pValue: 0.00003,
    excludedUsers: 12,
  });
}

// Recreates the E2E database: migrations, seed, plus an editor and a viewer in the demo project
// and synthetic analysis results for `checkout-layout`.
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
await seedResults(db, project.id);
await close();
