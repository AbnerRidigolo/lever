import pino from 'pino';

import { loadTrafficEnv } from './env.js';
import { createTrafficMetrics, startMetricsServer } from './metrics.js';
import { parseCliArgs, runTraffic, writeReport } from './run.js';
import { loadScenario } from './scenario.js';

// `pnpm traffic:run --scenario <file> [--mode sdk|store] [--report <file>]
//   [--phase history|experiment]` (plan-traffic 002 T6, 003 T5).
// Logs go to stderr so stdout carries only the report JSON.
const env = loadTrafficEnv();
const logger = pino({ name: 'lever-traffic', level: env.LOG_LEVEL }, pino.destination(2));
const metrics = createTrafficMetrics();
const server = await startMetricsServer(metrics, env.TRAFFIC_METRICS_PORT);

try {
  const args = parseCliArgs(process.argv.slice(2));
  const scenario = await loadScenario(args.scenario);
  logger.info(
    {
      mode: args.mode,
      users: scenario.users,
      experimentKey: scenario.experimentKey,
      metricsPort: server.port,
    },
    'traffic run started',
  );
  const report = await runTraffic(scenario, args.mode, { env, logger, metrics }, args.phase);
  process.stdout.write(await writeReport(report, args.report));
  logger.info({ users: report.users }, 'traffic run finished');
} catch (error) {
  logger.error({ err: error }, 'traffic run failed');
  process.exitCode = 1;
} finally {
  await server.close();
}
