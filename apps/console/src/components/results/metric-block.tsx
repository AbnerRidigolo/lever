import { Badge } from '@/components/ui';
import type { MetricRow } from '@/server/results';

import { ResultsTable } from './results-table';

/** One metric: the CUPED rows when asked for and available, otherwise the unadjusted ones. */
export function MetricBlock({
  row,
  adjust,
  controlKey,
  removed = false,
  guardrail = false,
}: {
  row: MetricRow;
  adjust: 'cuped' | 'none';
  controlKey: string | null;
  removed?: boolean;
  guardrail?: boolean;
}) {
  const useCuped = adjust === 'cuped' && row.adjusted !== null;
  const rows = useCuped && row.adjusted !== null ? row.adjusted : row.unadjusted;
  const worse = rows.some((variant) => variant.guardrailWorse);
  return (
    <div
      className={
        worse
          ? 'rounded-md border-2 border-red-600 p-3 dark:border-red-500'
          : 'rounded-md border border-neutral-200 p-3 dark:border-neutral-800'
      }
    >
      <h3 className="mb-2 flex flex-wrap items-center gap-2 text-sm font-semibold">
        {row.metric.name} <span className="font-mono text-xs font-normal">{row.metric.key}</span>
        <Badge>{useCuped ? 'com CUPED' : 'sem ajuste'}</Badge>
        {adjust === 'cuped' && !useCuped && !removed && row.metric.type !== 'ratio' ? (
          <Badge tone="amber">sem CUPED disponível</Badge>
        ) : null}
      </h3>
      {rows.length === 0 ? (
        <p className="text-sm text-neutral-500">Sem dados para esta métrica.</p>
      ) : (
        <ResultsTable row={row} rows={rows} controlKey={controlKey} guardrail={guardrail} />
      )}
    </div>
  );
}
