import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createClient, defaultDeps, type LeverClient } from '../src/client.js';
import { fakeEvaluator } from '../test/client-helpers.js';
import { FakeCollector } from '../test/fake-collector.js';
import { FakeDecision } from '../test/fake-decision.js';
import { testConfig } from '../test/fixtures.js';
import { capturingLogger, TEST_API_KEY } from '../test/helpers.js';

// NFR-004 (sdk-events plan, T5): `pnpm --filter @lever/sdk bench` reports the latency of `track()`
// with events enabled. `track()` only validates and queues; the HTTP send happens off the call.
// The target (p99 below 0.1 ms) is printed and recorded in the README; it does not fail the suite
// on a slow machine, so the assertion below is a loose sanity bound.
let decision: FakeDecision;
let collector: FakeCollector;
let client: LeverClient;

beforeAll(async () => {
  decision = await FakeDecision.start({ config: testConfig(1) });
  collector = await FakeCollector.start();
  client = createClient(
    {
      apiKey: TEST_API_KEY,
      baseUrl: decision.url,
      logger: capturingLogger(),
      events: { url: collector.url, maxQueueSize: 10_000 },
    },
    { ...defaultDeps, evaluator: fakeEvaluator },
  );
  await client.ready();
});

afterAll(async () => {
  await client.close();
  await collector.stop();
  await decision.stop();
});

let counter = 0;
let iterations = 0;
/** Lets the sender run between iterations (macrotask), so the bench measures steady-state sending. */
async function yieldSometimes(): Promise<void> {
  iterations += 1;
  if (iterations % 256 === 0) await new Promise((resolve) => setImmediate(resolve));
}
function nextUser() {
  counter += 1;
  return { id: `user-${counter}`, attributes: { country: 'BR', device: 'mobile' } };
}

describe('track benchmark (NFR-004)', () => {
  it('NFR-004: p99 of track below 0.1 ms', async ({ bench }) => {
    const results = await bench.compare(
      bench('track (no properties)', async () => {
        client.track('page_view', nextUser());
        await yieldSometimes();
      }),
      bench('track (3 properties)', async () => {
        client.track('add_to_cart', nextUser(), { sku: 'sku-1', quantity: 2, gift: false });
        await yieldSometimes();
      }),
    );
    for (const name of ['track (no properties)', 'track (3 properties)'] as const) {
      const { latency } = results.get(name);
      console.info(
        `${name}: p99 = ${latency.p99.toFixed(5)} ms, mean = ${latency.mean.toFixed(5)} ms, samples = ${latency.samplesCount}`,
      );
      expect(latency.p99).toBeLessThan(1);
    }
    // What was measured: how many events were queued, sent and dropped during the run.
    console.info(`events after the run: ${JSON.stringify(client.getMetrics().events)}`);
  });
});
