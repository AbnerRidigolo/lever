import type { MetricType } from '@lever/schemas';

import { Badge } from '@/components/ui';
import {
  formatInterval,
  formatMetricEffect,
  formatMetricValue,
  formatPValue,
  formatRelative,
  formatUsers,
} from '@/lib/format-results';
import type { MetricRow, VariantRow } from '@/server/results';

function EffectCell({
  row,
  type,
  guardrail,
}: {
  row: VariantRow;
  type: MetricType;
  guardrail: boolean;
}) {
  return (
    <>
      <td className="px-2 py-1.5">{formatMetricEffect(type, row.deltaAbs)}</td>
      <td className="px-2 py-1.5">{formatRelative(row.deltaRel)}</td>
      <td className="px-2 py-1.5">{formatInterval(type, row.ciLow, row.ciHigh)}</td>
      <td className="px-2 py-1.5">{formatPValue(guardrail ? row.pValue : row.pValueAdjusted)}</td>
    </>
  );
}

/** Variants of one metric. The control row has no effect, interval or p-value. */
export function ResultsTable({
  row,
  rows,
  controlKey,
  guardrail = false,
}: {
  row: MetricRow;
  rows: VariantRow[];
  controlKey: string | null;
  /** A guardrail shows the unadjusted p, the one its "proteção piorou" flag uses (D3). */
  guardrail?: boolean;
}) {
  const type = row.metric.type;
  const control = rows.find((candidate) => candidate.variantKey === controlKey);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-neutral-500">
          <tr>
            <th className="px-2 py-1.5">Variante</th>
            <th className="px-2 py-1.5">Usuários</th>
            <th className="px-2 py-1.5">Controle</th>
            <th className="px-2 py-1.5">Variante</th>
            <th className="px-2 py-1.5">Efeito absoluto</th>
            <th className="px-2 py-1.5">Efeito relativo</th>
            <th className="px-2 py-1.5">IC 95%</th>
            <th className="px-2 py-1.5">{guardrail ? 'p (não ajustado)' : 'p-valor'}</th>
            <th className="px-2 py-1.5">Situação</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((variant) => {
            if (variant === control) {
              return (
                <tr
                  key={variant.variantKey}
                  className="border-t border-neutral-200 dark:border-neutral-800"
                >
                  <td className="px-2 py-1.5 font-medium">{variant.variantKey} (controle)</td>
                  <td className="px-2 py-1.5">{formatUsers(variant.users)}</td>
                  <td className="px-2 py-1.5">{formatMetricValue(type, variant.value)}</td>
                  <td className="px-2 py-1.5" colSpan={6} />
                </tr>
              );
            }
            return (
              <tr
                key={variant.variantKey}
                className="border-t border-neutral-200 dark:border-neutral-800"
              >
                <td className="px-2 py-1.5 font-medium">{variant.variantKey}</td>
                <td className="px-2 py-1.5">{formatUsers(variant.users)}</td>
                <td className="px-2 py-1.5">{formatMetricValue(type, control?.value ?? null)}</td>
                <td className="px-2 py-1.5">{formatMetricValue(type, variant.value)}</td>
                <EffectCell row={variant} type={type} guardrail={guardrail} />
                <td className="px-2 py-1.5">
                  <span className="flex flex-wrap gap-1">
                    {variant.significant ? (
                      <Badge tone={variant.desiredDirection === false ? 'amber' : 'green'}>
                        significativo
                      </Badge>
                    ) : null}
                    {variant.significant && variant.desiredDirection !== null ? (
                      variant.desiredDirection ? (
                        <Badge tone="green">na direção desejada</Badge>
                      ) : (
                        <Badge tone="amber">contra a direção desejada</Badge>
                      )
                    ) : null}
                    {variant.guardrailWorse ? <Badge tone="red">proteção piorou</Badge> : null}
                  </span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
