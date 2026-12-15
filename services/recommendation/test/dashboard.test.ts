import { readFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { createMetrics } from '../src/metrics.js';

// The "Lever / Recomendação" dashboard (spec 003 section 11; plan-quality T1). This test keeps the
// PromQL of the lever_reco_* series in sync with the metrics this service registers, without
// Grafana. The store_* panels are checked in apps/store and the online feature statistics, which
// the pipeline publishes (plan-quality D1), in services/pipeline.
const DASHBOARD_URL = new URL(
  '../../../infra/grafana/dashboards/lever-recommendation.json',
  import.meta.url,
);
const PROMETHEUS_DATASOURCE = { type: 'prometheus', uid: 'prometheus' };
/** Series of this dashboard that other packages register. */
const FOREIGN_SERIES = new Set(['lever_reco_online_feature_stat']);

const datasourceSchema = z.object({ type: z.string(), uid: z.string() });
const panelSchema = z.object({
  id: z.number().int(),
  type: z.string(),
  title: z.string().min(1),
  datasource: datasourceSchema.optional(),
  targets: z
    .array(z.object({ refId: z.string(), datasource: datasourceSchema, expr: z.string().min(1) }))
    .optional(),
});
const dashboardSchema = z.object({
  uid: z.string(),
  title: z.string(),
  id: z.null(),
  panels: z.array(panelSchema).min(1),
});
type Dashboard = z.infer<typeof dashboardSchema>;

let dashboard: Dashboard;
const exposed = new Map<string, Set<string>>();

function metricNames(expr: string): string[] {
  return [...expr.matchAll(/\b(lever_reco_\w+)\b/g)]
    .map((match) => match[1] ?? '')
    .filter((name) => !FOREIGN_SERIES.has(name));
}

/** Label names an expression filters on or groups by (only on this service's series). */
function labelNames(expr: string): string[] {
  const labels: string[] = [];
  for (const [, name = '', matchers = ''] of expr.matchAll(/(lever_reco_\w+)\{([^}]*)\}/g)) {
    if (FOREIGN_SERIES.has(name)) continue;
    labels.push(
      ...[...matchers.matchAll(/(\w+)\s*(?:=~|!~|!=|=)/g)].map((match) => match[1] ?? ''),
    );
  }
  for (const [, grouping = ''] of expr.matchAll(/\b(?:by|ignoring)\s*\(([^)]*)\)/g)) {
    labels.push(...grouping.split(',').map((label) => label.trim()));
  }
  return labels.filter((label) => label !== 'le');
}

function expressions(): { title: string; expr: string }[] {
  return dashboard.panels.flatMap((panel) =>
    (panel.targets ?? [])
      .filter((target) => /\blever_reco_/.test(target.expr))
      .filter((target) => metricNames(target.expr).length > 0)
      .map((target) => ({ title: panel.title, expr: target.expr })),
  );
}

beforeAll(async () => {
  dashboard = dashboardSchema.parse(JSON.parse(readFileSync(DASHBOARD_URL, 'utf8')));

  const metrics = createMetrics();
  const labels = { method: 'POST', route: '/v1/recommendations', status_code: '200' };
  metrics.httpRequests.inc(labels);
  metrics.httpRequestDuration.observe(labels, 0.001);
  metrics.stageDuration.observe({ stage: 'total' }, 0.01);
  metrics.fallbacks.inc({ reason: 'error', cause: 'timeout' });
  metrics.loadedModels.set({ kind: 'two_tower', version: 'v1' }, 1);
  metrics.modelLoadErrors.inc({ reason: 'integrity' });
  metrics.registryErrors.inc();
  metrics.featureAge.set({ kind: 'user', environment_id: 'environment-1' }, 10);
  metrics.scores.observe({ model_version: 'v1' }, 0.5);

  for (const line of (await metrics.registry.metrics()).split('\n')) {
    const match = /^(\w+)(?:\{(.*)\})? /.exec(line);
    if (match === null) continue;
    const [, name = '', rawLabels = ''] = match;
    const names = exposed.get(name) ?? new Set<string>();
    for (const [, label = ''] of rawLabels.matchAll(/(\w+)="/g)) names.add(label);
    exposed.set(name, names);
  }
});

describe('Grafana dashboard "Lever / Recomendação"', () => {
  it('003/section 11: is the provisioned "Recomendação" dashboard with a fixed uid', () => {
    expect(dashboard.uid).toBe('lever-recommendation');
    expect(dashboard.title).toBe('Recomendação');
  });

  it('003/section 11: every panel uses the provisioned Prometheus datasource and ids are unique', () => {
    for (const panel of dashboard.panels.filter((panel) => panel.type !== 'row')) {
      expect(panel.datasource, panel.title).toEqual(PROMETHEUS_DATASOURCE);
      for (const target of panel.targets ?? []) {
        expect(target.datasource, panel.title).toEqual(PROMETHEUS_DATASOURCE);
      }
    }
    const ids = dashboard.panels.map((panel) => panel.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('003/AC-1.4: covers stage latency, fallbacks, loaded models, load errors, feature age and scores', () => {
    const used = new Set(expressions().flatMap(({ expr }) => metricNames(expr)));
    expect([...used]).toEqual(
      expect.arrayContaining([
        'lever_reco_http_requests_total',
        'lever_reco_stage_duration_seconds_bucket',
        'lever_reco_fallbacks_total',
        'lever_reco_loaded_models',
        'lever_reco_model_load_errors_total',
        'lever_reco_registry_errors_total',
        'lever_reco_feature_age_seconds',
        'lever_reco_scores_bucket',
      ]),
    );
  });

  it('003/section 11: every lever_reco_* metric in the dashboard is registered by the service', () => {
    for (const { title, expr } of expressions()) {
      for (const name of metricNames(expr)) {
        expect(exposed.has(name), `${title}: ${name}`).toBe(true);
      }
    }
  });

  it('003/section 11: every label in the dashboard exists on the lever_reco_* metrics it queries', () => {
    for (const { title, expr } of expressions()) {
      const available = new Set(
        metricNames(expr).flatMap((name) => [...(exposed.get(name) ?? [])]),
      );
      for (const label of labelNames(expr)) {
        expect(available.has(label), `${title}: label "${label}"`).toBe(true);
      }
    }
  });
});
