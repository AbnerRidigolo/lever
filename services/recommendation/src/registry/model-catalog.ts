import type { FastifyBaseLogger } from 'fastify';

import type { Metrics } from '../metrics.js';
import type { OnnxModel } from '../onnx/session.js';
import { ModelLoadError, type LoadVersionFn, type RegistryVersion } from './model-loader.js';
import type { RegistrySnapshot, ServedPair } from './model-registry.js';

/** A pair whose two models are loaded and ready. */
export interface LoadedPair {
  label: string;
  twoTower: RegistryVersion;
  ranker: RegistryVersion;
  userTower: OnnxModel;
  rankerModel: OnnxModel;
}

export type Resolution =
  | { kind: 'pair'; pair: LoadedPair }
  /** The label is not served in this environment: unknown or `archived` (AC-5.7). */
  | { kind: 'unknown' }
  /** The registry serves it, but its models are not loaded (AC-5.4). */
  | { kind: 'not_loaded'; label: string | null };

interface EnvironmentModels {
  defaultLabel: string | null;
  /** Labels the registry serves, loaded or not. */
  known: ReadonlySet<string>;
  loaded: ReadonlyMap<string, LoadedPair>;
  defaultPair: LoadedPair | null;
}

export interface LoadedVersion {
  version: RegistryVersion;
  model: OnnxModel;
}

/**
 * Immutable view of the loaded models. The reloader builds a new one and swaps the reference, so
 * a request keeps the catalog it started with (AC-5.6, plan D3).
 */
export class ModelCatalog {
  static empty(): ModelCatalog {
    return new ModelCatalog(new Map(), new Map());
  }

  constructor(
    private readonly environments: ReadonlyMap<string, EnvironmentModels>,
    /** Loaded models by version id, shared by every pair that uses them. */
    readonly models: ReadonlyMap<string, LoadedVersion>,
  ) {}

  /** The pair for `label` (or the `production` pair when it is omitted) in an environment. */
  resolve(environmentId: string, label?: string): Resolution {
    const environment = this.environments.get(environmentId);
    if (label === undefined) {
      if (environment?.defaultPair) return { kind: 'pair', pair: environment.defaultPair };
      return { kind: 'not_loaded', label: environment?.defaultLabel ?? null };
    }
    if (environment?.known.has(label) !== true) return { kind: 'unknown' };
    const pair = environment.loaded.get(label);
    return pair === undefined ? { kind: 'not_loaded', label } : { kind: 'pair', pair };
  }
}

export interface BuildCatalogResult {
  catalog: ModelCatalog;
  /** Versions that failed to load; their pairs are left out of the catalog. */
  failures: ModelLoadError[];
}

/**
 * Loads every version the snapshot needs, reusing the models `previous` already has (artifacts
 * are immutable, AC-3.3). A version that fails leaves its pairs out; the rest still loads.
 */
export async function buildCatalog(
  snapshot: RegistrySnapshot,
  previous: ModelCatalog,
  loadVersion: LoadVersionFn,
): Promise<BuildCatalogResult> {
  const needed = new Map<string, RegistryVersion>();
  for (const environment of snapshot.environments) {
    for (const pair of environment.pairs) {
      needed.set(pair.twoTower.id, pair.twoTower);
      needed.set(pair.ranker.id, pair.ranker);
    }
  }

  const models = new Map<string, LoadedVersion>();
  const failures: ModelLoadError[] = [];
  await Promise.all(
    [...needed.values()].map(async (version) => {
      const reused = previous.models.get(version.id);
      if (reused !== undefined) {
        models.set(version.id, reused);
        return;
      }
      try {
        models.set(version.id, { version, model: await loadVersion(version) });
      } catch (error) {
        failures.push(
          error instanceof ModelLoadError ? error : new ModelLoadError('session', version, error),
        );
      }
    }),
  );

  const loadPair = (pair: ServedPair): LoadedPair | undefined => {
    const userTower = models.get(pair.twoTower.id)?.model;
    const rankerModel = models.get(pair.ranker.id)?.model;
    if (userTower === undefined || rankerModel === undefined) return undefined;
    return {
      label: pair.label,
      twoTower: pair.twoTower,
      ranker: pair.ranker,
      userTower,
      rankerModel,
    };
  };

  const environments = new Map<string, EnvironmentModels>();
  for (const environment of snapshot.environments) {
    const loaded = new Map<string, LoadedPair>();
    for (const pair of environment.pairs) {
      const ready = loadPair(pair);
      if (ready !== undefined) loaded.set(pair.label, ready);
    }
    const defaultPair =
      environment.defaultPair === null ? null : (loadPair(environment.defaultPair) ?? null);
    environments.set(environment.environmentId, {
      defaultLabel: environment.defaultPair?.label ?? null,
      known: new Set(environment.pairs.map((pair) => pair.label)),
      loaded,
      defaultPair,
    });
  }

  return { catalog: new ModelCatalog(environments, models), failures };
}

export interface CatalogHolderOptions {
  metrics: Pick<Metrics, 'loadedModels'>;
  logger: FastifyBaseLogger;
  /** How long a replaced model stays open for in-flight requests before it is released. */
  releaseGraceMs: number;
}

/** Holds the current catalog; `swap` is atomic for requests (a single reference assignment). */
export class CatalogHolder {
  private catalog = ModelCatalog.empty();
  private readonly timers = new Set<NodeJS.Timeout>();

  constructor(private readonly options: CatalogHolderOptions) {}

  current(): ModelCatalog {
    return this.catalog;
  }

  swap(next: ModelCatalog): void {
    const previous = this.catalog;
    this.catalog = next;

    const { loadedModels } = this.options.metrics;
    loadedModels.reset();
    for (const { version } of next.models.values()) {
      loadedModels.set({ kind: version.kind, version: version.version }, 1);
    }

    const retired = [...previous.models.entries()]
      .filter(([id]) => !next.models.has(id))
      .map(([, loaded]) => loaded);
    if (retired.length === 0) return;
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      for (const { version, model } of retired) {
        model.release().catch((error: unknown) => {
          this.options.logger.warn(
            { err: error, kind: version.kind, version: version.version },
            'failed to release a retired model',
          );
        });
      }
    }, this.options.releaseGraceMs);
    timer.unref();
    this.timers.add(timer);
  }

  /** Releases every model now (shutdown). */
  async close(): Promise<void> {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
    await Promise.all([...this.catalog.models.values()].map(({ model }) => model.release()));
    this.catalog = ModelCatalog.empty();
  }
}

/** Logs and counts each version that could not be loaded (AC-3.3). */
export function reportLoadFailures(
  failures: readonly ModelLoadError[],
  metrics: Pick<Metrics, 'modelLoadErrors'>,
  logger: FastifyBaseLogger,
): void {
  for (const failure of failures) {
    metrics.modelLoadErrors.inc({ reason: failure.reason });
    logger.error(
      {
        err: failure,
        reason: failure.reason,
        kind: failure.version.kind,
        version: failure.version.version,
        artifactUri: failure.version.artifactUri,
      },
      'model version refused',
    );
  }
}
