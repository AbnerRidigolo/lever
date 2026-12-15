import { expect, test, type APIRequestContext } from '@playwright/test';

import { FAKE_RECO_URL } from './env';

// NFR-002 (plan-quality D8): p95 of the home page with and without the showcase. The showcase is
// switched off with the fake service's `down` mode (the store renders the page without it). The
// numbers are only annotated: CI runners have no stable timing, so the 20 ms budget is asserted
// only in a manual measurement, with MEASURE_NFR=1 (results in the README).

const SAMPLES = 50;
const WARM_UP = 5;
const BUDGET_MS = 20;

async function setFakeMode(mode: 'up' | 'down'): Promise<void> {
  const response = await fetch(`${FAKE_RECO_URL}/__mode`, { method: 'POST', body: mode });
  expect(response.status).toBe(204);
}

function p95(samples: readonly number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? Number.NaN;
}

/** Wall time of full home page loads (the streamed showcase included), after a warm-up. */
async function homeTimes(request: APIRequestContext, withShowcase: boolean): Promise<number[]> {
  const times: number[] = [];
  for (let i = 0; i < WARM_UP + SAMPLES; i++) {
    const started = performance.now();
    const response = await request.get('/');
    const html = await response.text();
    const elapsed = performance.now() - started;
    expect(response.status()).toBe(200);
    // Each sample is the page it claims to be: with or without the showcase.
    expect(html.includes('data-testid="reco-card"')).toBe(withShowcase);
    if (i >= WARM_UP) times.push(elapsed);
  }
  return times;
}

test.afterEach(async () => {
  await setFakeMode('up');
});

test('003/NFR-002: home p95 with and without the showcase', async ({ request }, testInfo) => {
  test.setTimeout(180_000);
  await setFakeMode('up');
  const withShowcase = p95(await homeTimes(request, true));
  await setFakeMode('down');
  const withoutShowcase = p95(await homeTimes(request, false));
  const delta = withShowcase - withoutShowcase;

  const description = `home p95 with showcase ${withShowcase.toFixed(1)} ms, without ${withoutShowcase.toFixed(1)} ms, delta ${delta.toFixed(1)} ms (n=${String(SAMPLES)} each, budget ${String(BUDGET_MS)} ms)`;
  testInfo.annotations.push({ type: 'NFR-002', description });
  console.log(`NFR-002: ${description}`);
  expect(Number.isFinite(withShowcase) && Number.isFinite(withoutShowcase)).toBe(true);
  if (process.env.MEASURE_NFR === '1') expect(delta).toBeLessThan(BUDGET_MS);
});
