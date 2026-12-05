import { experimentVariantModels } from '@lever/db';
import { beforeAll, describe, expect, it } from 'vitest';

import { createExperiment } from '@/server/experiments';
import { getModelVersion, listModelVersions } from '@/server/models';

import {
  connectTestDb,
  createTestProject,
  createUser,
  expectCode,
  insertModelVersion,
  memberWith,
  setDeployment,
  type TestProject,
} from './helpers';

const db = connectTestDb();
let project: TestProject;
let ref: { projectId: string };
let twoTowerV1: string;
let rankerV1: string;
let twoTowerV2: string;
let experimentId: string;

beforeAll(async () => {
  project = await createTestProject(db);
  ref = { projectId: project.projectId };
  twoTowerV1 = await insertModelVersion(db, project.projectId, {
    kind: 'two_tower',
    version: 'v1',
    offlineMetrics: { 'recall@200': 0.41 },
  });
  rankerV1 = await insertModelVersion(db, project.projectId, {
    kind: 'ranker',
    version: 'v1',
    offlineMetrics: { 'ndcg@8': 0.32 },
  });
  twoTowerV2 = await insertModelVersion(db, project.projectId, {
    kind: 'two_tower',
    version: 'v2',
  });
  await setDeployment(db, project.projectId, twoTowerV1, 'production', 'production');
  await setDeployment(db, project.projectId, twoTowerV2, 'production', 'in_experiment');

  const experiment = await createExperiment(project.admin, ref, {
    key: 'reco-test',
    hypothesis: 'v2 beats v1',
    variants: [
      { key: 'control', weightBps: 5_000, isControl: true },
      { key: 'treatment', weightBps: 5_000, isControl: false },
    ],
    segmentKey: null,
  });
  experimentId = experiment.id;
  await db.insert(experimentVariantModels).values([
    {
      experimentId,
      variantKey: 'control',
      twoTowerVersionId: twoTowerV1,
      rankerVersionId: rankerV1,
    },
    {
      experimentId,
      variantKey: 'treatment',
      twoTowerVersionId: twoTowerV2,
      rankerVersionId: rankerV1,
    },
  ]);
});

describe('model registry', () => {
  it('003/AC-3.5: lists versions with offline metrics and status per environment', async () => {
    const versions = await listModelVersions(project.admin, ref);
    expect(versions.map((v) => `${v.kind}:${v.version}`)).toEqual([
      'two_tower:v1',
      'two_tower:v2',
      'ranker:v1',
    ]);
    const v1 = versions.find((v) => v.id === twoTowerV1);
    expect(v1?.offlineMetrics).toEqual({ 'recall@200': 0.41 });
    expect(v1?.dataThrough).toEqual(new Date('2026-11-30T00:00:00Z'));
    expect(v1?.statuses).toEqual({ development: 'candidate', production: 'production' });
    const v2 = versions.find((v) => v.id === twoTowerV2);
    expect(v2?.statuses).toEqual({ development: 'candidate', production: 'in_experiment' });

    const rankers = await listModelVersions(project.admin, ref, { kind: 'ranker' });
    expect(rankers.map((v) => v.id)).toEqual([rankerV1]);
  });

  it('003/AC-3.5: shows the experiment and variant each version is associated with', async () => {
    const ranker = await getModelVersion(project.admin, ref, rankerV1);
    expect(ranker.associations).toEqual([
      { experimentId, experimentKey: 'reco-test', variantKey: 'control' },
      { experimentId, experimentKey: 'reco-test', variantKey: 'treatment' },
    ]);
    const versions = await listModelVersions(project.admin, ref);
    expect(versions.find((v) => v.id === twoTowerV2)?.associations).toEqual([
      { experimentId, experimentKey: 'reco-test', variantKey: 'treatment' },
    ]);
    expect(ranker.artifactUri).toContain('ranker/v1');
    await expectCode(getModelVersion(project.admin, ref, crypto.randomUUID()), 'not_found');
  });

  it('003/AC-3.5: a viewer can read the registry', async () => {
    const viewer = await memberWith(project, 'viewer');
    expect(await listModelVersions(viewer, ref)).toHaveLength(3);
    expect((await getModelVersion(viewer, ref, twoTowerV1)).version).toBe('v1');
  });

  it('non-members get not_found for the registry', async () => {
    const stranger = await createUser(db);
    await expectCode(listModelVersions(stranger, ref), 'not_found');
    await expectCode(getModelVersion(stranger, ref, twoTowerV1), 'not_found');
  });

  it('003/AC-3.5: versions of another project are not visible', async () => {
    const other = await createTestProject(db);
    await expectCode(
      getModelVersion(other.admin, { projectId: other.projectId }, twoTowerV1),
      'not_found',
    );
    expect(await listModelVersions(other.admin, { projectId: other.projectId })).toEqual([]);
  });
});
