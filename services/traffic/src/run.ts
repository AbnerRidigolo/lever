import { writeFile } from 'node:fs/promises';

import type { LeverLogger } from '@lever/sdk';
import { z } from 'zod';

import { createTrafficClient } from './client.js';
import { RECO_PHASES, runRecoDriver, type RecoPhase } from './drivers/reco.js';
import { runSdkDriver, TrafficRunError, type DriverClient } from './drivers/sdk.js';
import { runRecoStoreDriver } from './drivers/reco-store.js';
import { runStoreDriver, type StoreDriverResult } from './drivers/store.js';
import type { FetchLike } from './drivers/http.js';
import type { TrafficEnv } from './env.js';
import type { TrafficMetrics } from './metrics.js';
import { loadCatalog as loadCatalogFromDb, type Catalog } from './catalog.js';
import { buildRecoReport, buildReport, type TrafficReport } from './report.js';
import {
  createRecommendationClient as createDefaultRecommendationClient,
  type RecommendationClient,
} from './recommendation-client.js';
import type { RecoScenario, TrafficScenario } from './scenario.js';

/**
 * `--scenario <file> [--mode sdk|store] [--report <file>] [--phase history|experiment]`, validated
 * with Zod. `--phase` is required by the reco-model scenario (003, plan-traffic D4).
 */
export const cliArgsSchema = z.object({
  scenario: z.string().min(1),
  mode: z.enum(['sdk', 'store']).default('sdk'),
  report: z.string().min(1).optional(),
  phase: z.enum(RECO_PHASES).optional(),
});
export type CliArgs = z.infer<typeof cliArgsSchema>;

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const raw: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--') continue;
    const match = /^--(scenario|mode|report|phase)(?:=(.*))?$/.exec(arg);
    if (match?.[1] === undefined) throw new TrafficRunError(`unknown argument ${arg}`);
    const value = match[2] ?? argv[++i];
    if (value === undefined) throw new TrafficRunError(`missing value for --${match[1]}`);
    raw[match[1]] = value;
  }
  const result = cliArgsSchema.safeParse(raw);
  if (!result.success) {
    throw new TrafficRunError(
      `invalid arguments: ${result.error.issues.map((i) => `--${i.path.map(String).join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  return result.data;
}

export interface RunDeps {
  env: TrafficEnv;
  logger: LeverLogger;
  metrics: TrafficMetrics;
  createClient?: (
    env: TrafficEnv,
    logger: LeverLogger,
  ) => DriverClient & {
    ready(options?: { timeoutMs?: number }): Promise<string>;
  };
  storeDriver?: typeof runStoreDriver;
  /** Store mode of reco-model: the HTTP client of the synthetic browsers (tests use a fake). */
  storeFetch?: FetchLike;
  /** reco-model: the catalog source; defaults to Postgres at `DATABASE_URL` (D1). */
  loadCatalog?: (env: TrafficEnv) => Promise<Catalog>;
  createRecommendationClient?: (env: TrafficEnv) => RecommendationClient;
  clock?: () => Date;
}

const defaultClient: NonNullable<RunDeps['createClient']> = (env, logger) =>
  createTrafficClient({
    apiKey: env.LEVER_API_KEY,
    decisionUrl: env.LEVER_DECISION_URL,
    collectorUrl: env.LEVER_COLLECTOR_URL,
    logger,
  });

/** Runs a scenario in the chosen mode and returns the report of the injected truth. */
export async function runTraffic(
  scenario: TrafficScenario,
  mode: CliArgs['mode'],
  deps: RunDeps,
  phase?: RecoPhase,
): Promise<TrafficReport> {
  if (scenario.experimentKey === 'reco-model') return runReco(scenario, mode, deps, phase);
  const onUser = (variantKey: string | null): void => {
    deps.metrics.users.inc({ variant: variantKey ?? 'none' });
  };

  if (mode === 'store') {
    const storeUrl = deps.env.LEVER_STORE_URL;
    if (storeUrl === undefined)
      throw new TrafficRunError('LEVER_STORE_URL is required in store mode');
    const result: StoreDriverResult = await (deps.storeDriver ?? runStoreDriver)(
      scenario,
      storeUrl,
      {
        onUser,
      },
    );
    deps.logger.info({ ordersPlaced: result.ordersPlaced }, 'store run finished');
    return buildReport(scenario, result, null, 'store');
  }

  const client = await readyClient(deps);
  const result = await runSdkDriver(scenario, client, { onUser });
  return buildReport(scenario, result, client.getMetrics().events);
}

const defaultLoadCatalog = (env: TrafficEnv): Promise<Catalog> => {
  if (env.DATABASE_URL === undefined) {
    throw new TrafficRunError('DATABASE_URL is required by the reco-model scenario');
  }
  return loadCatalogFromDb(env.DATABASE_URL, env.LEVER_API_KEY);
};

/**
 * The reco-model scenario, one phase per run (D4). The history phase runs in sdk mode only (the
 * store cannot backdate events); the experiment phase runs in sdk mode or against the store's
 * pages (plan-quality D3).
 */
async function runReco(
  scenario: RecoScenario,
  mode: CliArgs['mode'],
  deps: RunDeps,
  phase: RecoPhase | undefined,
): Promise<TrafficReport> {
  if (phase === undefined) {
    throw new TrafficRunError('the reco-model scenario needs --phase history|experiment');
  }
  const clock = deps.clock ?? (() => new Date());
  if (mode === 'store') {
    if (phase === 'history') {
      throw new TrafficRunError('the reco-model history phase runs in sdk mode only');
    }
    const storeUrl = deps.env.LEVER_STORE_URL;
    if (storeUrl === undefined)
      throw new TrafficRunError('LEVER_STORE_URL is required in store mode');
    const catalog = await (deps.loadCatalog ?? defaultLoadCatalog)(deps.env);
    const startedAt = clock();
    const result = await runRecoStoreDriver(scenario, storeUrl, {
      catalog,
      ...(deps.storeFetch === undefined ? {} : { fetch: deps.storeFetch }),
      onUser: (variantKey) => {
        deps.metrics.users.inc({ variant: variantKey ?? 'none' });
      },
    });
    const finishedAt = clock();
    deps.logger.info(
      { phase, omitted: result.showcasesOmitted, ordersPlaced: result.ordersPlaced },
      'reco-model store run finished',
    );
    return buildRecoReport(
      scenario,
      phase,
      result,
      null,
      { startedAt, finishedAt },
      {
        mode: 'store',
        responsesByFallback: { unknown: result.tally.sessions, omitted: result.showcasesOmitted },
        ordersPlaced: result.ordersPlaced,
      },
    );
  }
  const catalog = await (deps.loadCatalog ?? defaultLoadCatalog)(deps.env);
  const recommendations =
    phase === 'experiment'
      ? (
          deps.createRecommendationClient ??
          ((env: TrafficEnv) =>
            createDefaultRecommendationClient({
              baseUrl: env.LEVER_RECOMMENDATION_URL,
              apiKey: env.LEVER_API_KEY,
            }))
        )(deps.env)
      : undefined;

  const client = await readyClient(deps);
  const startedAt = clock();
  const result = await runRecoDriver(scenario, phase, client, {
    catalog,
    ...(recommendations === undefined ? {} : { recommendations }),
    onUser: (variantKey) => {
      deps.metrics.users.inc({ variant: variantKey ?? 'none' });
    },
    onResponse: (fallback) => {
      deps.metrics.recoResponses.inc({ fallback });
    },
  });
  const finishedAt = clock();
  deps.logger.info({ phase, cutoff: finishedAt.toISOString() }, 'reco-model phase finished');
  return buildRecoReport(scenario, phase, result, client.getMetrics().events, {
    startedAt,
    finishedAt,
  });
}

/** Creates the SDK client and waits until it is ready; closes it if it is not. */
async function readyClient(deps: RunDeps): Promise<DriverClient> {
  const client = (deps.createClient ?? defaultClient)(deps.env, deps.logger);
  deps.metrics.watchSdk(() => client.getMetrics().events);
  const ready = await client.ready({ timeoutMs: 10_000 });
  if (ready !== 'ready') {
    await client.close();
    throw new TrafficRunError(`the sdk is not ready: ${ready}`);
  }
  return client;
}

export async function writeReport(
  report: TrafficReport,
  path: string | undefined,
): Promise<string> {
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (path !== undefined) await writeFile(path, text);
  return text;
}
