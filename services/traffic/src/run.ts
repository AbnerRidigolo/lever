import { writeFile } from 'node:fs/promises';

import type { LeverLogger } from '@lever/sdk';
import { z } from 'zod';

import { createTrafficClient } from './client.js';
import { runSdkDriver, TrafficRunError, type DriverClient } from './drivers/sdk.js';
import { runStoreDriver, type StoreDriverResult } from './drivers/store.js';
import type { TrafficEnv } from './env.js';
import type { TrafficMetrics } from './metrics.js';
import { buildReport, type TrafficReport } from './report.js';
import type { TrafficScenario } from './scenario.js';

/** `--scenario <file> [--mode sdk|store] [--report <file>]`, validated with Zod. */
export const cliArgsSchema = z.object({
  scenario: z.string().min(1),
  mode: z.enum(['sdk', 'store']).default('sdk'),
  report: z.string().min(1).optional(),
});
export type CliArgs = z.infer<typeof cliArgsSchema>;

export function parseCliArgs(argv: readonly string[]): CliArgs {
  const raw: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--') continue;
    const match = /^--(scenario|mode|report)(?:=(.*))?$/.exec(arg);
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
): Promise<TrafficReport> {
  if (scenario.experimentKey === 'reco-model') {
    throw new TrafficRunError('the reco-model scenario is not supported yet');
  }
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

  const client = (deps.createClient ?? defaultClient)(deps.env, deps.logger);
  deps.metrics.watchSdk(() => client.getMetrics().events);
  const ready = await client.ready({ timeoutMs: 10_000 });
  if (ready !== 'ready') {
    await client.close();
    throw new TrafficRunError(`the sdk is not ready: ${ready}`);
  }
  const result = await runSdkDriver(scenario, client, { onUser });
  return buildReport(scenario, result, client.getMetrics().events);
}

export async function writeReport(
  report: TrafficReport,
  path: string | undefined,
): Promise<string> {
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (path !== undefined) await writeFile(path, text);
  return text;
}
