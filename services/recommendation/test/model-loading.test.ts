import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { createMetrics } from '../src/metrics.js';
import {
  createS3ArtifactStore,
  ensureBucket,
  manifestUriOf,
  parseS3Uri,
} from '../src/registry/artifact-store.js';
import { buildCatalog, ModelCatalog, reportLoadFailures } from '../src/registry/model-catalog.js';
import { createModelLoader } from '../src/registry/model-loader.js';
import { createDbModelRegistry } from '../src/registry/model-registry.js';
import { buildRanker, buildUserTower } from './fixtures/build-models.js';
import { seededEnvironment, useTestDb } from './helpers.js';
import { captureLogger } from './log-capture.js';
import {
  associate,
  clearModels,
  deploy,
  publishFixture,
  RECO_MODEL_EXPERIMENT_ID,
} from './registry-helpers.js';
import { startSeaweedfs, type TestSeaweedfs } from './seaweedfs.js';

const db = useTestDb();
let s3: TestSeaweedfs;

beforeAll(async () => {
  s3 = await startSeaweedfs();
});
afterAll(() => s3.close());
afterEach(() => clearModels(db));

describe('artifact URIs', () => {
  it('parses s3 URIs and places the manifest next to the artifact', () => {
    expect(parseS3Uri('s3://lever-models/two_tower/v1/model.onnx')).toEqual({
      bucket: 'lever-models',
      key: 'two_tower/v1/model.onnx',
    });
    expect(manifestUriOf('s3://lever-models/two_tower/v1/model.onnx')).toBe(
      's3://lever-models/two_tower/v1/manifest.json',
    );
    expect(manifestUriOf('s3://lever-models/model.onnx')).toBe('s3://lever-models/manifest.json');
    expect(() => parseS3Uri('http://x/y')).toThrow('not an s3://');
  });

  it('creates the models bucket idempotently (plan D9)', async () => {
    await ensureBucket(s3.client, s3.bucket);
    await ensureBucket(s3.client, 'lever-models-extra');
    await ensureBucket(s3.client, 'lever-models-extra');
  });
});

describe('model loading', () => {
  it('003/AC-3.3: a model whose sha256 does not match is refused and logged', async () => {
    const { projectId, environmentId } = await seededEnvironment(db, 'development');
    const twoTower = await publishFixture(db, s3, {
      projectId,
      kind: 'two_tower',
      model: buildUserTower(),
      sha256: 'b'.repeat(64),
    });
    const ranker = await publishFixture(db, s3, {
      projectId,
      kind: 'ranker',
      model: buildRanker(),
    });
    await deploy(db, twoTower, environmentId, 'production');
    await deploy(db, ranker, environmentId, 'production');

    const snapshot = await createDbModelRegistry(db).snapshot();
    const loader = createModelLoader(createS3ArtifactStore(s3.client));
    const { catalog, failures } = await buildCatalog(snapshot, ModelCatalog.empty(), loader);

    expect(failures).toHaveLength(1);
    expect(failures[0]?.reason).toBe('integrity');
    expect(catalog.resolve(environmentId)).toEqual({
      kind: 'not_loaded',
      label: twoTower.version,
    });

    const metrics = createMetrics();
    const { logger, lines } = captureLogger();
    reportLoadFailures(failures, metrics, logger);
    expect(lines).toContainEqual(
      expect.objectContaining({
        msg: 'model version refused',
        reason: 'integrity',
        version: twoTower.version,
      }),
    );
    expect(
      await metrics.registry.getSingleMetricAsString('lever_reco_model_load_errors_total'),
    ).toContain('reason="integrity"} 1');
  });

  it('003/AC-5.6: production and in_experiment versions are loaded at startup', async () => {
    const { projectId, environmentId } = await seededEnvironment(db, 'development');
    const experimentId = await RECO_MODEL_EXPERIMENT_ID(db);
    const v1Tower = await publishFixture(db, s3, {
      projectId,
      kind: 'two_tower',
      model: buildUserTower(1),
    });
    const v1Ranker = await publishFixture(db, s3, {
      projectId,
      kind: 'ranker',
      model: buildRanker(2),
    });
    const v2Tower = await publishFixture(db, s3, {
      projectId,
      kind: 'two_tower',
      model: buildUserTower(3),
    });
    const v2Ranker = await publishFixture(db, s3, {
      projectId,
      kind: 'ranker',
      model: buildRanker(4),
    });
    await deploy(db, v1Tower, environmentId, 'production');
    await deploy(db, v1Ranker, environmentId, 'production');
    await deploy(db, v2Tower, environmentId, 'in_experiment');
    await deploy(db, v2Ranker, environmentId, 'in_experiment');
    await associate(db, experimentId, 'v1', v1Tower, v1Ranker);
    await associate(db, experimentId, 'v2', v2Tower, v2Ranker);

    const snapshot = await createDbModelRegistry(db).snapshot();
    const loader = createModelLoader(createS3ArtifactStore(s3.client));
    const { catalog, failures } = await buildCatalog(snapshot, ModelCatalog.empty(), loader);

    expect(failures).toEqual([]);
    const byDefault = catalog.resolve(environmentId);
    expect(byDefault.kind === 'pair' && byDefault.pair.label).toBe(v1Tower.version);
    const v2 = catalog.resolve(environmentId, v2Tower.version);
    expect(v2.kind === 'pair' && v2.pair.ranker.id).toBe(v2Ranker.id);
    expect(catalog.models.size).toBe(4);
    // The other environment serves nothing.
    const production = await seededEnvironment(db, 'production');
    expect(catalog.resolve(production.environmentId, v2Tower.version)).toEqual({ kind: 'unknown' });
  });

  it('an invalid manifest is refused', async () => {
    const model = buildRanker();
    const artifactUri = await s3.put('ranker/bad/model.onnx', model.onnx);
    await s3.put('ranker/bad/manifest.json', JSON.stringify({ inputName: 'x' }));
    const loader = createModelLoader(createS3ArtifactStore(s3.client));
    const version = {
      id: 'id',
      kind: 'ranker' as const,
      version: 'bad',
      artifactUri,
      artifactSha256: model.sha256,
    };
    await expect(loader(version)).rejects.toMatchObject({ reason: 'manifest' });
    await expect(
      loader({ ...version, artifactUri: 's3://lever-models/missing/model.onnx' }),
    ).rejects.toMatchObject({
      reason: 'download',
    });
  });
});
