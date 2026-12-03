import type { MetricRole, MetricType } from '@lever/schemas';

// Not in a "use client" module: Server Components read these maps, and a value exported from a
// client module is only a reference on the server.
export const METRIC_TYPE_LABELS: Record<MetricType, string> = {
  conversion: 'Conversão',
  mean: 'Média',
  ratio: 'Razão',
};

export const METRIC_DIRECTION_LABELS = {
  increase: 'Aumentar',
  decrease: 'Diminuir',
} as const;

export const ROLE_LABELS: Record<MetricRole, string> = {
  primary: 'Principal',
  secondary: 'Secundária',
  guardrail: 'Proteção',
};
