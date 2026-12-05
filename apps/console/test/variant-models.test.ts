import { auditLog, experimentVariantModels } from '@lever/db';
import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createExperiment, getExperiment, transitionExperiment } from '@/server/experiments';
import { getVariantModels, listModelVersions, setVariantModels } from '@/server/models';

import {
  connectTestDb,
  createTestProject,
  expectCode,
  insertModelVersion,
  insertOnlineFeatures,
  memberWith,
  setDeployment,
  type TestProject,
} from './helpers';

const db = connectTestDb();
let project: TestProject;
let ref: { projectId: string };
let experimentId: string;

beforeEach(async () => {
  project = await createTestProject(db);
  ref = { projectId: project.projectId };
  for (const version of ['v1', 'v2']) {
    await insertModelVersion(db, project.projectId, { kind: 'two_tower', version });
    await insertModelVersion(db, project.projectId, { kind: 'ranker', version });
  }
  const experiment = await createExperiment(project.admin, ref, {
    key: 'reco-model',
    hypothesis: 'v2 beats v1',
    variants: [
      { key: 'v1', weightBps: 5_000, isControl: true },
      { key: 'v2', weightBps: 5_000, isControl: false },
    ],
    segmentKey: null,
  });
  experimentId = experiment.id;
});

const fullAssociation = {
  variants: [
    { variantKey: 'v1', twoTowerVersion: 'v1', rankerVersion: 'v1' },
    { variantKey: 'v2', twoTowerVersion: 'v2', rankerVersion: 'v2' },
  ],
};

describe('variant → model association', () => {
  it('003/AC-6.1: an editor associates each variant with a two_tower and a ranker version', async () => {
    const editor = await memberWith(project, 'editor');
    await setVariantModels(editor, ref, experimentId, fullAssociation);

    const stored = await getVariantModels(editor, ref, experimentId);
    expect(stored).toEqual([
      { variantKey: 'v1', twoTowerVersion: 'v1', rankerVersion: 'v1' },
      { variantKey: 'v2', twoTowerVersion: 'v2', rankerVersion: 'v2' },
    ]);
    const rows = await db
      .select()
      .from(experimentVariantModels)
      .where(eq(experimentVariantModels.experimentId, experimentId));
    expect(rows).toHaveLength(2);

    // Replacing the set keeps one row per variant; an empty set clears it.
    await setVariantModels(editor, ref, experimentId, {
      variants: [{ variantKey: 'v1', twoTowerVersion: 'v2', rankerVersion: 'v1' }],
    });
    expect(await getVariantModels(editor, ref, experimentId)).toEqual([
      { variantKey: 'v1', twoTowerVersion: 'v2', rankerVersion: 'v1' },
    ]);
    await setVariantModels(editor, ref, experimentId, { variants: [] });
    expect(await getVariantModels(editor, ref, experimentId)).toEqual([]);
  });

  it('003/AC-6.1: a ranker version in the two_tower slot is rejected', async () => {
    await insertModelVersion(db, project.projectId, { kind: 'ranker', version: 'only-ranker' });
    await expectCode(
      setVariantModels(project.admin, ref, experimentId, {
        variants: [{ variantKey: 'v1', twoTowerVersion: 'only-ranker', rankerVersion: 'v1' }],
      }),
      'validation_failed',
    );
    await expectCode(
      setVariantModels(project.admin, ref, experimentId, {
        variants: [{ variantKey: 'nope', twoTowerVersion: 'v1', rankerVersion: 'v1' }],
      }),
      'validation_failed',
    );
    await expectCode(
      setVariantModels(project.admin, ref, experimentId, {
        variants: [
          { variantKey: 'v1', twoTowerVersion: 'v1', rankerVersion: 'v1' },
          { variantKey: 'v1', twoTowerVersion: 'v2', rankerVersion: 'v2' },
        ],
      }),
      'validation_failed',
    );
    expect(await getVariantModels(project.admin, ref, experimentId)).toEqual([]);
  });

  it('003/AC-6.1: versions of another project cannot be associated', async () => {
    const other = await createTestProject(db);
    await insertModelVersion(db, other.projectId, { kind: 'two_tower', version: 'foreign' });
    await expectCode(
      setVariantModels(project.admin, ref, experimentId, {
        variants: [{ variantKey: 'v1', twoTowerVersion: 'foreign', rankerVersion: 'v1' }],
      }),
      'validation_failed',
    );
  });

  it('003/AC-6.1: the association cannot change while the experiment is running', async () => {
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await transitionExperiment(project.admin, ref, experimentId, {
      environment: 'development',
      to: 'running',
    });
    await expectCode(
      setVariantModels(project.admin, ref, experimentId, { variants: [] }),
      'conflict',
    );
    expect(await getVariantModels(project.admin, ref, experimentId)).toHaveLength(2);

    await transitionExperiment(project.admin, ref, experimentId, {
      environment: 'development',
      to: 'paused',
    });
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
  });

  it('003/AC-3.4: changing an association writes an audit entry', async () => {
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    const entries = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'experiment'),
          eq(auditLog.resourceId, experimentId),
          eq(auditLog.action, 'update'),
        ),
      )
      .orderBy(asc(auditLog.createdAt));
    expect(entries).toHaveLength(1);
    expect(entries[0]?.actorId).toBe(project.admin.userId);
    expect(entries[0]?.before).toEqual({ variantModels: [] });
    expect(entries[0]?.after).toEqual({ variantModels: fullAssociation.variants });
  });

  it('003/AC-6.1: a viewer cannot change the association (forbidden)', async () => {
    const viewer = await memberWith(project, 'viewer');
    await expectCode(setVariantModels(viewer, ref, experimentId, fullAssociation), 'forbidden');
    expect(await getVariantModels(viewer, ref, experimentId)).toEqual([]);
  });
});

describe('model status follows the experiment lifecycle', () => {
  async function statusesOf(version: string) {
    const versions = await listModelVersions(project.admin, ref);
    return versions
      .filter((row) => row.version === version)
      .map((row) => `${row.kind}:${row.statuses.development}:${row.statuses.production}`);
  }

  const start = (environment: 'development' | 'production') =>
    transitionExperiment(project.admin, ref, experimentId, { environment, to: 'running' });

  it('003/AC-6.1: starting the experiment moves associated versions to in_experiment in that environment', async () => {
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await start('development');
    expect(await statusesOf('v1')).toEqual([
      'two_tower:in_experiment:candidate',
      'ranker:in_experiment:candidate',
    ]);
    expect(await statusesOf('v2')).toEqual([
      'two_tower:in_experiment:candidate',
      'ranker:in_experiment:candidate',
    ]);
  });

  it('003/AC-6.1: a production version used by a variant stays in production', async () => {
    const v1 = (await listModelVersions(project.admin, ref)).filter((r) => r.version === 'v1');
    for (const row of v1)
      await setDeployment(db, project.projectId, row.id, 'development', 'production');
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await start('development');
    expect(await statusesOf('v1')).toEqual([
      'two_tower:production:candidate',
      'ranker:production:candidate',
    ]);
  });

  it('003/AC-6.1: an incomplete association cannot start (D1)', async () => {
    await setVariantModels(project.admin, ref, experimentId, {
      variants: [fullAssociation.variants[0]],
    });
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await expectCode(start('development'), 'conflict');
    const [state] = (await getExperiment(project.admin, ref, experimentId)).environments;
    expect(state?.status).toBe('draft');
  });

  it('003/AC-3.2: completing without promotion moves in_experiment versions back to candidate', async () => {
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await start('development');
    await transitionExperiment(project.admin, ref, experimentId, {
      environment: 'development',
      to: 'completed',
    });
    expect(await statusesOf('v2')).toEqual([
      'two_tower:candidate:candidate',
      'ranker:candidate:candidate',
    ]);
  });

  it('003/AC-3.2: a version still used by another active experiment stays in_experiment', async () => {
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    const other = await createExperiment(project.admin, ref, {
      key: 'reco-other',
      hypothesis: 'v2 again',
      variants: [
        { key: 'a', weightBps: 5_000, isControl: true },
        { key: 'b', weightBps: 5_000, isControl: false },
      ],
      segmentKey: null,
    });
    await setVariantModels(project.admin, ref, other.id, {
      variants: [
        { variantKey: 'a', twoTowerVersion: 'v1', rankerVersion: 'v1' },
        { variantKey: 'b', twoTowerVersion: 'v2', rankerVersion: 'v2' },
      ],
    });
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await start('development');
    await transitionExperiment(project.admin, ref, other.id, {
      environment: 'development',
      to: 'running',
    });
    await transitionExperiment(project.admin, ref, experimentId, {
      environment: 'development',
      to: 'completed',
    });
    expect(await statusesOf('v2')).toEqual([
      'two_tower:in_experiment:candidate',
      'ranker:in_experiment:candidate',
    ]);
  });

  it('003/AC-3.6: a version whose feature schema differs from the online features cannot leave candidate', async () => {
    await insertModelVersion(db, project.projectId, {
      kind: 'two_tower',
      version: 'v3',
      featureSchemaVersion: 'fs-2',
    });
    await setVariantModels(project.admin, ref, experimentId, {
      variants: [
        fullAssociation.variants[0],
        { variantKey: 'v2', twoTowerVersion: 'v3', rankerVersion: 'v2' },
      ],
    });
    // No online features at all: refused too (D5).
    await expectCode(start('development'), 'conflict');
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await expectCode(start('development'), 'conflict');
    expect(await statusesOf('v3')).toEqual(['two_tower:candidate:candidate']);
    expect(await statusesOf('v1')).toEqual([
      'two_tower:candidate:candidate',
      'ranker:candidate:candidate',
    ]);
  });

  it('003/AC-3.6: online features with more than one schema version block leaving candidate', async () => {
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-2');
    await expectCode(start('development'), 'conflict');
    expect(await statusesOf('v1')).toEqual([
      'two_tower:candidate:candidate',
      'ranker:candidate:candidate',
    ]);
  });

  it('003/AC-3.4: automatic status changes write audit entries', async () => {
    await setVariantModels(project.admin, ref, experimentId, fullAssociation);
    await insertOnlineFeatures(db, project.projectId, 'development', 'fs-1');
    await start('development');
    await transitionExperiment(project.admin, ref, experimentId, {
      environment: 'development',
      to: 'completed',
    });
    const [twoTowerV2] = (
      await listModelVersions(project.admin, ref, { kind: 'two_tower' })
    ).filter((row) => row.version === 'v2');
    const entries = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.resourceType, 'model_version'),
          eq(auditLog.resourceId, twoTowerV2?.id ?? ''),
        ),
      )
      .orderBy(asc(auditLog.createdAt));
    expect(entries.map((entry) => [entry.action, entry.before, entry.after])).toEqual([
      [
        'update',
        { environment: 'development', status: 'candidate' },
        { environment: 'development', status: 'in_experiment' },
      ],
      [
        'update',
        { environment: 'development', status: 'in_experiment' },
        { environment: 'development', status: 'candidate' },
      ],
    ]);
  });

  it('an experiment without associations starts as in spec 001', async () => {
    await start('development');
    await start('production');
    await transitionExperiment(project.admin, ref, experimentId, {
      environment: 'development',
      to: 'completed',
    });
    const states = (await getExperiment(project.admin, ref, experimentId)).environments;
    expect(states.map((state) => state.status)).toEqual(['completed', 'running']);
    const versions = await listModelVersions(project.admin, ref);
    expect(versions.every((row) => row.statuses.development === 'candidate')).toBe(true);
  });
});
