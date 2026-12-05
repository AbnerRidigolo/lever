import { describe, expect, it, vi } from 'vitest';

import { createMetrics } from '../src/metrics.js';
import type { OnnxModel } from '../src/onnx/session.js';
import { buildCatalog, CatalogHolder, ModelCatalog } from '../src/registry/model-catalog.js';
import { ModelLoadError, type RegistryVersion } from '../src/registry/model-loader.js';
import {
  buildSnapshot,
  snapshotFingerprint,
  type RegistrySnapshot,
} from '../src/registry/model-registry.js';
import { silentLogger } from './helpers.js';

const version = (id: string, kind: 'two_tower' | 'ranker', label = id): RegistryVersion => ({
  id,
  kind,
  version: label,
  artifactUri: `s3://lever-models/${id}/model.onnx`,
  artifactSha256: 'a'.repeat(64),
});

const deployed = (
  environmentId: string,
  v: RegistryVersion,
  status: 'production' | 'in_experiment',
) => ({ ...v, environmentId, status });

function fakeModel(): OnnxModel & { released: number } {
  return {
    manifest: { inputName: 'i', outputName: 'o', featureNames: ['a'], dimensions: 1 },
    released: 0,
    run: () => Promise.resolve(new Float32Array([1])),
    release() {
      this.released += 1;
      return Promise.resolve();
    },
  };
}

const t1 = version('t1', 'two_tower');
const r1 = version('r1', 'ranker');
const t2 = version('t2', 'two_tower');
const r2 = version('r2', 'ranker');

describe('buildSnapshot', () => {
  it('003/AC-6.2: maps each variant association to its pair, the production pair as default', () => {
    const snapshot = buildSnapshot(
      [
        deployed('env', t1, 'production'),
        deployed('env', r1, 'production'),
        deployed('env', t2, 'in_experiment'),
        deployed('env', r2, 'in_experiment'),
      ],
      [
        { environmentId: 'env', twoTowerVersionId: 't2', rankerVersionId: 'r2' },
        // Same label again: the first association wins.
        { environmentId: 'env', twoTowerVersionId: 't2', rankerVersionId: 'r1' },
        // Versions not served in this environment are ignored.
        { environmentId: 'env', twoTowerVersionId: 'tx', rankerVersionId: 'r1' },
        { environmentId: 'other', twoTowerVersionId: 't1', rankerVersionId: 'r1' },
      ],
    );
    expect(snapshot.environments).toHaveLength(1);
    const [environment] = snapshot.environments;
    expect(environment?.defaultPair).toEqual({ label: 't1', twoTower: t1, ranker: r1 });
    expect(environment?.pairs).toEqual([
      { label: 't1', twoTower: t1, ranker: r1 },
      { label: 't2', twoTower: t2, ranker: r2 },
    ]);
  });

  it('has no default without a production ranker and two_tower, and checks the kinds', () => {
    const snapshot = buildSnapshot(
      [deployed('env', t1, 'production'), deployed('env', r1, 'in_experiment')],
      [{ environmentId: 'env', twoTowerVersionId: 'r1', rankerVersionId: 't1' }],
    );
    expect(snapshot.environments[0]).toEqual({
      environmentId: 'env',
      defaultPair: null,
      pairs: [],
    });
  });

  it('fingerprints equal snapshots equally', () => {
    const rows = [deployed('env', t1, 'production'), deployed('env', r1, 'production')];
    const a = buildSnapshot(rows, []);
    const b = buildSnapshot([...rows], []);
    const c = buildSnapshot(
      [deployed('env', t2, 'production'), deployed('env', r1, 'production')],
      [],
    );
    expect(snapshotFingerprint(a)).toBe(snapshotFingerprint(b));
    expect(snapshotFingerprint(a)).not.toBe(snapshotFingerprint(c));
  });
});

const snapshotOf = (
  pairs: [RegistryVersion, RegistryVersion][],
  defaultIndex = 0,
): RegistrySnapshot => {
  const served = pairs.map(([twoTower, ranker]) => ({ label: twoTower.version, twoTower, ranker }));
  return {
    environments: [
      { environmentId: 'env', defaultPair: served[defaultIndex] ?? null, pairs: served },
    ],
  };
};

describe('buildCatalog', () => {
  it('reuses the models of the previous catalog (immutable artifacts)', async () => {
    const load = vi.fn(() => Promise.resolve<OnnxModel>(fakeModel()));
    const first = await buildCatalog(snapshotOf([[t1, r1]]), ModelCatalog.empty(), load);
    expect(load).toHaveBeenCalledTimes(2);
    const second = await buildCatalog(
      snapshotOf([
        [t1, r1],
        [t2, r2],
      ]),
      first.catalog,
      load,
    );
    expect(load).toHaveBeenCalledTimes(4);
    expect(second.catalog.models.get('t1')).toBe(first.catalog.models.get('t1'));
  });

  it('003/AC-5.4: a pair whose model failed is known but not loaded', async () => {
    const load = (v: RegistryVersion) =>
      v.id === 'r2' ? Promise.reject(new Error('boom')) : Promise.resolve<OnnxModel>(fakeModel());
    const { catalog, failures } = await buildCatalog(
      snapshotOf([
        [t1, r1],
        [t2, r2],
      ]),
      ModelCatalog.empty(),
      load,
    );
    expect(failures).toHaveLength(1);
    expect(failures[0]).toBeInstanceOf(ModelLoadError);
    expect(failures[0]?.reason).toBe('session');
    expect(catalog.resolve('env', 't2')).toEqual({ kind: 'not_loaded', label: 't2' });
    expect(catalog.resolve('env', 't1').kind).toBe('pair');
    expect(catalog.resolve('env', 'nope')).toEqual({ kind: 'unknown' });
    expect(catalog.resolve('missing')).toEqual({ kind: 'not_loaded', label: null });
    expect(catalog.resolve('missing', 't1')).toEqual({ kind: 'unknown' });
  });

  it('keeps a ModelLoadError as it is', async () => {
    const load = (v: RegistryVersion) =>
      Promise.reject(new ModelLoadError('integrity', v, new Error('x')));
    const { failures } = await buildCatalog(snapshotOf([[t1, r1]]), ModelCatalog.empty(), load);
    expect(failures.map((failure) => failure.reason)).toEqual(['integrity', 'integrity']);
  });
});

describe('CatalogHolder', () => {
  it('003/AC-5.6: swaps atomically and releases retired models after the grace period', async () => {
    vi.useFakeTimers();
    try {
      const models = new Map<string, ReturnType<typeof fakeModel>>();
      const load = (v: RegistryVersion) => {
        const model = fakeModel();
        models.set(v.id, model);
        return Promise.resolve<OnnxModel>(model);
      };
      const metrics = createMetrics();
      const holder = new CatalogHolder({ metrics, logger: silentLogger, releaseGraceMs: 1_000 });
      const first = await buildCatalog(snapshotOf([[t1, r1]]), holder.current(), load);
      holder.swap(first.catalog);
      const inFlight = holder.current();

      const second = await buildCatalog(snapshotOf([[t2, r1]]), holder.current(), load);
      holder.swap(second.catalog);
      expect(holder.current()).toBe(second.catalog);
      // The request that started before the swap still resolves its pair, unreleased.
      expect(inFlight.resolve('env').kind).toBe('pair');
      expect(models.get('t1')?.released).toBe(0);

      vi.advanceTimersByTime(1_000);
      expect(models.get('t1')?.released).toBe(1);
      expect(models.get('r1')?.released).toBe(0);
      const gauge = await metrics.registry.getSingleMetricAsString('lever_reco_loaded_models');
      expect(gauge).toContain('version="t2"} 1');
      expect(gauge).not.toContain('version="t1"');

      await holder.close();
      expect(models.get('t2')?.released).toBe(1);
      expect(models.get('r1')?.released).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('logs a model that fails to release', async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.spyOn(silentLogger, 'warn');
      const holder = new CatalogHolder({
        metrics: createMetrics(),
        logger: silentLogger,
        releaseGraceMs: 10,
      });
      const failing: OnnxModel = {
        ...fakeModel(),
        release: () => Promise.reject(new Error('busy')),
      };
      const first = await buildCatalog(snapshotOf([[t1, r1]]), holder.current(), () =>
        Promise.resolve(failing),
      );
      holder.swap(first.catalog);
      holder.swap(ModelCatalog.empty());
      await vi.advanceTimersByTimeAsync(10);
      expect(warn).toHaveBeenCalled();
      await holder.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
