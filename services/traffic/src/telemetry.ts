// Preloaded with `node --import ./dist/telemetry.js` so the HTTP calls of the run (SDK to the
// decision service and the collector, store mode) are traced. Exported only when
// OTEL_EXPORTER_OTLP_ENDPOINT is set, as in the other services.
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { parseEnv } from '@lever/schemas';

import { trafficEnvSchema } from './env.js';

const env = parseEnv(
  trafficEnvSchema.pick({ OTEL_EXPORTER_OTLP_ENDPOINT: true, OTEL_SERVICE_NAME: true }),
  process.env,
);

if (env.OTEL_EXPORTER_OTLP_ENDPOINT !== undefined) {
  const endpoint = env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/, '');
  const sdk = new NodeSDK({
    serviceName: env.OTEL_SERVICE_NAME,
    traceExporter: new OTLPTraceExporter({ url: `${endpoint}/v1/traces` }),
    instrumentations: [
      new HttpInstrumentation({
        ignoreIncomingRequestHook: (request) =>
          request.url === '/metrics' || request.url === '/healthz',
      }),
    ],
  });
  sdk.start();
  process.once('beforeExit', () => {
    sdk.shutdown().catch((error: unknown) => {
      process.stderr.write(`failed to flush traces: ${String(error)}\n`);
    });
  });
}
