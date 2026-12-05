import { randomUUID } from 'node:crypto';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { createMetrics } from '../src/metrics.js';
import { loadOnnxModel, type OnnxModel } from '../src/onnx/session.js';
import { CatalogHolder } from '../src/registry/model-catalog.js';
import { createModelLoader, type RegistryVersion } from '../src/registry/model-loader.js';
import {
  createDbModelRegistry,
  type ModelRegistry,
  type RegistrySnapshot,
} from '../src/registry/model-registry.js';
import { Reloader } from '../src/registry/reloader.js';
import type { ArtifactStore } from '../src/registry/artifact-store.js';
import { buildRanker, buildUserTower, type FixtureModel } from './fixtures/build-models.js';
import { AUTH, ENV, flowHarness } from './flow-fakes.js';
import { seededEnvironment, silentLogger, useTestDb } from './helpers.js';
import { clearModels, deploy, registerVersion } from './registry-helpers.js';

const version = (id: string, kind: 'two_tower' | 'ranker'): RegistryVersion => ({
  id,
  kind,
  version: id,
  artifactUri: `s3://lever-models/${id}/model.onnx`,
  artifactSha256: 'a'.repeat(64),
});

/** Snapshot whose `production` pair is `tower` + `ranker`. */
function productionSnapshot(tower: string, ranker: string): RegistrySnapshot {
  const pair = {
    label: tower,
    twoTower: version(tower, 'two_tower'),
    ranker: version(ranker, 'ranker'),
  };
  return { environments: [{ environmentId: ENV, defaultPair: pair, pairs: [pair] }] };
}

const FIXTURES: Record<string, FixtureModel> = {
  v1: buildUserTower(1),
  r1: buildRanker(2),
  v2: buildUserTower(3),
  r2: buildRanker(4),
};

interface Setup {
  registry: ModelRegistry & { current: RegistrySnapshot | Error };
  holder: CatalogHolder;
  reloader: Reloader;
  metrics: ReturnType<typeof createMetrics>;
  failing: Set<string>;
  refreshes: { features: number; popularity: number };
}

function setup(releaseGraceMs = 30_000): Setup {
  const failing = new Set<string>();
  const registry = {
    current: productionSnapshot('v1', 'r1') as RegistrySnapshot | Error,
    snapshot() {
      return this.current instanceof Error
        ? Promise.reject(this.current)
        : Promise.resolve(this.current);
    },
  };
  const metrics = createMetrics();
  const holder = new CatalogHolder({ metrics, logger: silentLogger, releaseGraceMs });
  const refreshes = { features: 0, popularity: 0 };
  let clock = 0;
  const reloader = new Reloader({
    registry,
    holder,
    loadVersion: (v): Promise<OnnxModel> => {
      if (failing.has(v.id)) return Promise.reject(new Error(`cannot load ${v.id}`));
      const fixture = FIXTURES[v.id];
      if (fixture === undefined) return Promise.reject(new Error(`no fixture ${v.id}`));
      return loadOnnxModel(fixture.onnx, fixture.manifest);
    },
    productFeatures: {
      refresh: () => {
        refreshes.features += 1;
        return Promise.resolve();
      },
    },
    popularity: {
      refresh: () => {
        refreshes.popularity += 1;
        return Promise.resolve();
      },
    },
    metrics,
    logger: silentLogger,
    pollMs: 20,
    popularityRefreshMs: 1_000,
    now: () => (clock += 400),
  });
  return { registry, holder, reloader, metrics, failing, refreshes };
}

/** Success paths must not depend on runner speed: only generous budgets, never tight ones. */
const GENEROUS_MS = 30_000;
const WAIT = { timeout: GENEROUS_MS, interval: 10 };

const request = { userId: 'user-1', slot: 'home' as const, limit: 4 };

describe('hot swap of model versions', () => {
  it('003/AC-5.6: a new production version is served without restart', async () => {
    const { registry, holder, reloader, refreshes } = setup();
    await reloader.start();
    const live = flowHarness(holder.current(), { catalog: () => holder.current() });
    expect((await live.recommend(AUTH, request)).modelVersion).toBe('v1');

    registry.current = productionSnapshot('v2', 'r2');
    await vi.waitFor(() => {
      expect(holder.current().resolve(ENV)).toMatchObject({ pair: { label: 'v2' } });
    }, WAIT);
    expect((await live.recommend(AUTH, request)).modelVersion).toBe('v2');
    expect(refreshes.features).toBeGreaterThan(1);
    expect(refreshes.popularity).toBeGreaterThanOrEqual(1);
    await reloader.stop();
    await holder.close();
  });

  it('003/AC-5.6: in-flight requests finish on the previous catalog', async () => {
    // Grace period far longer than any runner stall: the retired models must still be open when the
    // in-flight request resumes (holder.close() clears the timer and releases everything).
    const { registry, holder, reloader } = setup();
    await reloader.refreshModels();
    let release: () => void = () => undefined;
    let searching = false;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const harness = flowHarness(holder.current(), {
      catalog: () => holder.current(),
      timeoutMs: GENEROUS_MS,
      candidates: async (_id, _embedding, k) => {
        searching = true;
        await gate;
        return Array.from({ length: k }, (_, index) => ({
          productId: `prd-${String(index + 1).padStart(4, '0')}`,
          distance: index,
        }));
      },
    });
    const inFlight = harness.recommend(AUTH, request);
    await vi.waitFor(() => {
      expect(searching).toBe(true);
    }, WAIT);

    registry.current = productionSnapshot('v2', 'r2');
    expect(await reloader.refreshModels()).toBe(true);
    release();
    const response = await inFlight;
    // Finished on v1, with v1's ranker still open: no error, no fallback.
    expect(response).toMatchObject({ modelVersion: 'v1', fallback: null });
    expect(response.items).toHaveLength(4);
    await holder.close();
  });

  it('003/AC-5.6: a failed reload keeps the previous catalog and counts the error', async () => {
    const { registry, holder, reloader, metrics, failing } = setup();
    await reloader.refreshModels();
    const before = holder.current();

    failing.add('r2');
    registry.current = productionSnapshot('v2', 'r2');
    expect(await reloader.refreshModels()).toBe(false);
    expect(holder.current()).toBe(before);
    expect(
      await metrics.registry.getSingleMetricAsString('lever_reco_model_load_errors_total'),
    ).toContain('reason="session"} 1');

    registry.current = new Error('postgres down');
    expect(await reloader.refreshModels()).toBe(false);
    expect(holder.current()).toBe(before);
    expect(
      await metrics.registry.getSingleMetricAsString('lever_reco_registry_errors_total'),
    ).toContain('lever_reco_registry_errors_total 1');

    // Once the artifact loads, the next poll swaps.
    failing.clear();
    registry.current = productionSnapshot('v2', 'r2');
    expect(await reloader.refreshModels()).toBe(true);
    expect(holder.current().resolve(ENV)).toMatchObject({ pair: { label: 'v2' } });
    // An unchanged registry does not reload.
    expect(await reloader.refreshModels()).toBe(false);
    await holder.close();
  });

  it('starts with the healthy pairs and keeps polling when a refresh throws', async () => {
    const { registry, holder, reloader, failing } = setup();
    failing.add('r1');
    const pair = productionSnapshot('v2', 'r2').environments[0]?.defaultPair;
    const broken = productionSnapshot('v1', 'r1').environments[0];
    if (pair == null || broken === undefined) throw new Error('fixture');
    registry.current = { environments: [{ ...broken, pairs: [...broken.pairs, pair] }] };
    expect(await reloader.refreshModels()).toBe(true);
    expect(holder.current().resolve(ENV, 'v2').kind).toBe('pair');
    expect(holder.current().resolve(ENV).kind).toBe('not_loaded');

    const error = vi.spyOn(silentLogger, 'error');
    const throwing = new Reloader({
      registry,
      holder,
      loadVersion: () => Promise.reject(new Error('x')),
      productFeatures: { refresh: () => Promise.reject(new Error('features down')) },
      popularity: { refresh: () => Promise.reject(new Error('popularity down')) },
      metrics: createMetrics(),
      logger: silentLogger,
      pollMs: 1_000,
      popularityRefreshMs: 1_000,
    });
    await throwing.tick();
    expect(error).toHaveBeenCalledWith(expect.anything(), 'failed to refresh the product features');
    expect(error).toHaveBeenCalledWith(expect.anything(), 'failed to refresh the popularity lists');
    await throwing.stop();
    await holder.close();
  });
});

describe('hot swap against the registry in Postgres', () => {
  const db = useTestDb();
  let environmentId: string;
  let projectId: string;

  beforeAll(async () => {
    ({ environmentId, projectId } = await seededEnvironment(db, 'development'));
  });
  afterEach(() => clearModels(db));
  afterAll(() => clearModels(db));

  it('003/AC-5.6: promoting a version in the registry switches the production pair', async () => {
    const artifacts = new Map<string, FixtureModel>();
    const publish = async (kind: 'two_tower' | 'ranker', model: FixtureModel) => {
      const label = `v-${randomUUID().slice(0, 8)}`;
      artifacts.set(`s3://lever-models/${kind}/${label}/model.onnx`, model);
      return registerVersion(db, { projectId, kind, version: label, artifactSha256: model.sha256 });
    };
    const store: ArtifactStore = {
      read(uri) {
        const model = artifacts.get(uri.replace('manifest.json', 'model.onnx'));
        if (model === undefined) return Promise.reject(new Error(`missing ${uri}`));
        return Promise.resolve(
          uri.endsWith('.json') ? Buffer.from(JSON.stringify(model.manifest)) : model.onnx,
        );
      },
    };
    const metrics = createMetrics();
    const holder = new CatalogHolder({ metrics, logger: silentLogger, releaseGraceMs: 10 });
    const reloader = new Reloader({
      registry: createDbModelRegistry(db),
      loadVersion: createModelLoader(store),
      holder,
      productFeatures: { refresh: () => Promise.resolve() },
      popularity: { refresh: () => Promise.resolve() },
      metrics,
      logger: silentLogger,
      pollMs: 1_000,
      popularityRefreshMs: 60_000,
    });

    const v1 = await publish('two_tower', buildUserTower(1));
    const ranker = await publish('ranker', buildRanker(2));
    await deploy(db, v1, environmentId, 'production');
    await deploy(db, ranker, environmentId, 'production');
    await reloader.refreshModels();
    expect(holder.current().resolve(environmentId)).toMatchObject({ pair: { label: v1.version } });

    const v2 = await publish('two_tower', buildUserTower(3));
    await deploy(db, v1, environmentId, 'archived');
    await deploy(db, v2, environmentId, 'production');
    expect(await reloader.refreshModels()).toBe(true);
    expect(holder.current().resolve(environmentId)).toMatchObject({ pair: { label: v2.version } });
    expect(holder.current().resolve(environmentId, v1.version)).toEqual({ kind: 'unknown' });
    await holder.close();
  });
});
