// Run by `telemetry.test.ts` with the real `telemetry.ts` preloaded. Like `main.ts`, it goes on
// working after SIGTERM and exits when nothing is left to do.
import { trace } from '@opentelemetry/api';

const keepAlive = setInterval(() => undefined, 1_000);
process.once('SIGTERM', () => {
  setTimeout(() => {
    trace.getTracer('test').startSpan('ended-after-sigterm').end();
    clearInterval(keepAlive);
  }, 200);
});
process.stdout.write('ready\n');
