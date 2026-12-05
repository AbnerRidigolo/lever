import type { ModelKind, ModelStatus } from '@lever/schemas';

export const MODEL_KIND_LABELS: Record<ModelKind, string> = {
  two_tower: 'Two-tower',
  ranker: 'Ranqueador',
};

export const MODEL_STATUS_TONES: Record<ModelStatus, 'neutral' | 'green' | 'amber' | 'red'> = {
  candidate: 'neutral',
  in_experiment: 'amber',
  production: 'green',
  archived: 'neutral',
};

/** Offline metrics as `name value` pairs, in a stable order. */
export function formatOfflineMetrics(metrics: Record<string, number>): string {
  const entries = Object.entries(metrics).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) return '—';
  return entries.map(([name, value]) => `${name} ${String(value)}`).join(' · ');
}
