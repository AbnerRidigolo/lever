import { readFileSync } from 'node:fs';

import { Registry } from 'prom-client';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createFeatureStatMetrics } from '../src/feature-stats.js';
import { DEV_ENV } from './feature-fixtures.js';

// The drift panels of "Lever / Recomendação" (spec 003 section 11; plan-quality D1 and T2) read
// the online feature statistics this package publishes; the other series are checked by the
// services that register them.
const DASHBOARD_URL = new URL(
  '../../../infra/grafana/dashboards/lever-recommendation.json',
  import.meta.url,
);
const SERIES = 'lever_reco_online_feature_stat';

const dashboardSchema = z.object({
  panels: z.array(
    z.object({ title: z.string(), targets: z.array(z.object({ expr: z.string() })).optional() }),
  ),
});

let expressions: { title: string; expr: string }[] = [];
const exposedLabels = new Set<string>();
const exposedStats = new Set<string>();

beforeAll(async () => {
  const dashboard = dashboardSchema.parse(JSON.parse(readFileSync(DASHBOARD_URL, 'utf8')));
  expressions = dashboard.panels.flatMap((panel) =>
    (panel.targets ?? [])
      .filter((target) => target.expr.includes(SERIES))
      .map((target) => ({ title: panel.title, expr: target.expr })),
  );
  const registry = new Registry();
  createFeatureStatMetrics(registry).record('user', [
    { environment_id: DEV_ENV, features: { fixture_a: 1 } },
  ]);
  for (const line of (await registry.metrics()).split('\n')) {
    const match = new RegExp(`^${SERIES}\\{(.*)\\} `).exec(line);
    if (match === null) continue;
    for (const [, label = '', value = ''] of (match[1] ?? '').matchAll(/(\w+)="([^"]*)"/g)) {
      exposedLabels.add(label);
      if (label === 'stat') exposedStats.add(value);
    }
  }
});

describe('Grafana dashboard "Lever / Recomendação": drift panels', () => {
  it('003/section 11: has mean and stddev drift panels', () => {
    const stats = expressions.flatMap(({ expr }) =>
      [...expr.matchAll(/stat="(\w+)"/g)].map((match) => match[1]),
    );
    expect(new Set(stats)).toEqual(new Set(['mean', 'stddev']));
  });

  it('003/section 11: every label and stat the drift panels use is published by features-sync', () => {
    for (const { title, expr } of expressions) {
      for (const [, matchers = ''] of expr.matchAll(new RegExp(`${SERIES}\\{([^}]*)\\}`, 'g'))) {
        for (const [, label = ''] of matchers.matchAll(/(\w+)\s*(?:=~|!~|!=|=)/g)) {
          expect(exposedLabels.has(label), `${title}: label "${label}"`).toBe(true);
        }
      }
      for (const [, grouping = ''] of expr.matchAll(/\bby\s*\(([^)]*)\)/g)) {
        for (const label of grouping.split(',').map((item) => item.trim())) {
          expect(exposedLabels.has(label), `${title}: label "${label}"`).toBe(true);
        }
      }
      for (const [, stat = ''] of expr.matchAll(/stat="(\w+)"/g)) {
        expect(exposedStats.has(stat), `${title}: stat "${stat}"`).toBe(true);
      }
    }
  });
});
