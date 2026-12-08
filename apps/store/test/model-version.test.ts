import {
  experimentVariantModels,
  experiments,
  modelVersions,
  projects,
  seed,
  type Database,
} from '@lever/db';
import type { ExposureEvent, ModelKind } from '@lever/schemas';
import { and, eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';

import { createStubAdapter } from '@/lever/stub-adapter';
import {
  createModelVersionResolver,
  findVariantModelVersion,
  resolveModelVersion,
} from '@/reco/model-version';

import { startTestDb } from './db';
import { USER, captureLogger } from './helpers';

const database = startTestDb();
const DEMO = 'demo-store';

async function recoExperimentId(db: Database): Promise<string> {
  const [row] = await db
    .select({ id: experiments.id })
    .from(experiments)
    .innerJoin(projects, eq(projects.id, experiments.projectId))
    .where(and(eq(projects.slug, DEMO), eq(experiments.key, 'reco-model')));
  if (row === undefined) throw new Error('reco-model missing from the seed');
  return row.id;
}

async function insertVersion(db: Database, kind: ModelKind, version: string): Promise<string> {
  const [project] = await db.select().from(projects).where(eq(projects.slug, DEMO));
  if (project === undefined) throw new Error('seed project missing');
  const [row] = await db
    .insert(modelVersions)
    .values({
      projectId: project.id,
      kind,
      version,
      artifactUri: `s3://lever-models/${kind}/${version}`,
      artifactSha256: 'a'.repeat(64),
      featureSchemaVersion: 'f1',
      offlineMetrics: {},
      dataThrough: new Date('2026-12-01T00:00:00Z'),
      trainedAt: new Date('2026-12-02T00:00:00Z'),
    })
    .returning({ id: modelVersions.id });
  if (row === undefined) throw new Error('insert failed');
  return row.id;
}

describe('reco-model variant → model version', () => {
  beforeAll(async () => {
    const db = database.db();
    await seed(db);
    const experimentId = await recoExperimentId(db);
    for (const variant of ['v1', 'v2']) {
      const twoTower = await insertVersion(db, 'two_tower', `tt-${variant}`);
      const ranker = await insertVersion(db, 'ranker', `rk-${variant}`);
      await db.insert(experimentVariantModels).values({
        experimentId,
        variantKey: variant,
        twoTowerVersionId: twoTower,
        rankerVersionId: ranker,
      });
    }
  }, 120_000);

  it("003/AC-6.2: the store sends the modelVersion associated with the user's variant", async () => {
    const db = database.db();
    await db
      .update(experiments)
      .set({ status: 'running' })
      .where(eq(experiments.key, 'reco-model'));
    expect(await findVariantModelVersion(db, DEMO, 'v1')).toBe('tt-v1');
    expect(await findVariantModelVersion(db, DEMO, 'v2')).toBe('tt-v2');
    expect(await findVariantModelVersion(db, 'other-project', 'v2')).toBeUndefined();

    const { logger } = captureLogger();
    const lever = createStubAdapter({
      overrides: { flags: {}, experiments: { 'reco-model': 'v2' } },
      onExposure: () => undefined,
    });
    const resolve = createModelVersionResolver({
      lookup: (variant) => findVariantModelVersion(db, DEMO, variant),
      logger,
    });
    expect(await resolveModelVersion({ lever, user: USER, resolve })).toEqual({
      variantKey: 'v2',
      modelVersion: 'tt-v2',
    });
  });

  it('003/AC-6.2: the variant is read through the SDK and an exposure is recorded', async () => {
    const exposures: ExposureEvent[] = [];
    const lever = createStubAdapter({
      overrides: { flags: {}, experiments: {} },
      onExposure: (event) => exposures.push(event),
    });
    const result = await resolveModelVersion({
      lever,
      user: USER,
      resolve: () => Promise.resolve('tt-v1'),
    });
    expect(result).toEqual({ variantKey: 'v1', modelVersion: 'tt-v1' });
    expect(exposures).toEqual([
      expect.objectContaining({ experimentKey: 'reco-model', variantKey: 'v1', userId: USER.id }),
    ]);
  });

  it('003/AC-6.2: without an association the request has no modelVersion', async () => {
    const db = database.db();
    await db
      .update(experiments)
      .set({ status: 'running' })
      .where(eq(experiments.key, 'reco-model'));
    expect(await findVariantModelVersion(db, DEMO, 'v3')).toBeUndefined();
    // Outside `running`, the association is not used either (D3).
    await db.update(experiments).set({ status: 'draft' }).where(eq(experiments.key, 'reco-model'));
    expect(await findVariantModelVersion(db, DEMO, 'v1')).toBeUndefined();
  });

  it('003/AC-6.2: the lookup is cached per variant and a failure answers no modelVersion', async () => {
    const { logger, lines } = captureLogger();
    let calls = 0;
    let clock = 0;
    const resolve = createModelVersionResolver({
      lookup: (variant) => {
        calls += 1;
        return variant === 'boom' ? Promise.reject(new Error('db down')) : Promise.resolve('tt');
      },
      logger,
      ttlMs: 1_000,
      now: () => clock,
    });
    expect(await resolve('v1')).toBe('tt');
    expect(await resolve('v1')).toBe('tt');
    expect(calls).toBe(1);
    clock = 1_001;
    await resolve('v1');
    expect(calls).toBe(2);
    expect(await resolve('boom')).toBeUndefined();
    expect(await resolve('boom')).toBeUndefined();
    expect(calls).toBe(4);
    expect(lines.some((l) => l.variantKey === 'boom' && l.msg !== undefined)).toBe(true);
    expect(JSON.stringify(lines)).not.toContain('db down');
  });
});
