import { readFileSync } from 'node:fs';

import { Registry } from 'prom-client';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createStoreMetrics } from '@/server/metrics';

// The showcase panels of "Lever / Recomendação" (spec 003 section 11; plan-quality T1): every
// store_* series and label they query must be registered by the store.
const DASHBOARD_URL = new URL(
  '../../../infra/grafana/dashboards/lever-recommendation.json',
  import.meta.url,
);

const dashboardSchema = z.object({
  panels: z.array(
    z.object({
      title: z.string(),
      targets: z.array(z.object({ expr: z.string() })).optional(),
    }),
  ),
});

const exposed = new Map<string, Set<string>>();
let expressions: { title: string; expr: string }[] = [];

function metricNames(expr: string): string[] {
  return [...expr.matchAll(/\b(store_\w+)\b/g)].map((match) => match[1] ?? '');
}

function labelNames(expr: string): string[] {
  const labels: string[] = [];
  for (const [, matchers = ''] of expr.matchAll(/store_\w+\{([^}]*)\}/g)) {
    labels.push(
      ...[...matchers.matchAll(/(\w+)\s*(?:=~|!~|!=|=)/g)].map((match) => match[1] ?? ''),
    );
  }
  for (const [, grouping = ''] of expr.matchAll(/\bby\s*\(([^)]*)\)/g)) {
    labels.push(...grouping.split(',').map((label) => label.trim()));
  }
  return labels.filter((label) => label !== 'le');
}

beforeAll(async () => {
  const dashboard = dashboardSchema.parse(JSON.parse(readFileSync(DASHBOARD_URL, 'utf8')));
  expressions = dashboard.panels.flatMap((panel) =>
    (panel.targets ?? [])
      .filter((target) => metricNames(target.expr).length > 0)
      .map((target) => ({ title: panel.title, expr: target.expr })),
  );

  const metrics = createStoreMetrics(new Registry(), { defaultMetrics: false });
  metrics.recommendationRequest('home', 'ok', 0.01);
  metrics.showcaseOmitted('home', 'timeout');
  for (const line of (await metrics.registry.metrics()).split('\n')) {
    const match = /^(\w+)(?:\{(.*)\})? /.exec(line);
    if (match === null) continue;
    const [, name = '', rawLabels = ''] = match;
    const names = exposed.get(name) ?? new Set<string>();
    for (const [, label = ''] of rawLabels.matchAll(/(\w+)="/g)) names.add(label);
    exposed.set(name, names);
  }
});

describe('Grafana dashboard "Lever / Recomendação": showcase panels', () => {
  it('003/AC-6.6: covers the calls, their duration and the omitted showcases', () => {
    const used = new Set(expressions.flatMap(({ expr }) => metricNames(expr)));
    expect([...used]).toEqual(
      expect.arrayContaining([
        'store_recommendation_requests_total',
        'store_recommendation_duration_seconds_bucket',
        'store_showcase_omitted_total',
      ]),
    );
  });

  it('003/section 11: every store_* metric and label in the dashboard is registered by the store', () => {
    for (const { title, expr } of expressions) {
      const available = new Set<string>();
      for (const name of metricNames(expr)) {
        expect(exposed.has(name), `${title}: ${name}`).toBe(true);
        for (const label of exposed.get(name) ?? []) available.add(label);
      }
      for (const label of labelNames(expr)) {
        expect(available.has(label), `${title}: label "${label}"`).toBe(true);
      }
    }
  });
});
