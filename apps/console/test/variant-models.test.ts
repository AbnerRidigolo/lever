import { auditLog, experimentVariantModels } from '@lever/db';
import { and, asc, eq } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';

import { createExperiment, transitionExperiment } from '@/server/experiments';
import { getVariantModels, setVariantModels } from '@/server/models';

import {
  connectTestDb,
  createTestProject,
  expectCode,
  insertModelVersion,
  insertOnlineFeatures,
  memberWith,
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
