import { afterAll, describe, expect, it } from 'vitest';

import { HOOK_TIMEOUT_MS, useServiceDb } from './helpers.js';
import { createTestApp } from './test-app.js';

const app = createTestApp(useServiceDb());
afterAll(() => app.close(), HOOK_TIMEOUT_MS);

describe('health and metrics', () => {
  it('004/FR-001: healthz answers ok and metrics exposes the series of section 11', async () => {
    const health = await app.inject({ method: 'GET', url: '/healthz' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ status: 'ok' });

    const metrics = await app.inject({ method: 'GET', url: '/metrics' });
    expect(metrics.statusCode).toBe(200);
    for (const series of [
      'agents_runs_total counter',
      'agents_run_duration_seconds histogram',
      'agents_llm_tokens_total counter',
      'agents_llm_cost_usd_total counter',
      'agents_grounding_failures_total counter',
      'agents_rule_overrides_total counter',
      'agents_tool_calls_total counter',
      'agents_action_requests_total counter',
      'agents_llm_errors_total counter',
      'agents_http_requests_total counter',
    ]) {
      expect(metrics.body).toContain(`# TYPE ${series}`);
    }
  });
});
