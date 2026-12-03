import { METRIC_ROLES, type MetricRole } from '@lever/schemas';

import { ActionForm, SubmitButton } from '@/components/action-form';
import { METRIC_TYPE_LABELS } from '@/components/metric-fields';
import { Card, Select } from '@/components/ui';
import type { ExperimentSetup } from '@/server/experiment-metrics';
import type { Metric } from '@/server/metrics';

import { setExperimentMetricsAction } from './actions';

export const ROLE_LABELS: Record<MetricRole, string> = {
  primary: 'Principal',
  secondary: 'Secundária',
  guardrail: 'Proteção',
};

export function LockNotice() {
  return (
    <p role="note" className="rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950">
      O experimento está em execução. Para mudar métricas, papéis ou plano, pause-o em todos os
      ambientes.
    </p>
  );
}

export function MetricsSection({
  slug,
  experimentId,
  setup,
  catalog,
  canEdit,
}: {
  slug: string;
  experimentId: string;
  setup: ExperimentSetup;
  catalog: Metric[];
  canEdit: boolean;
}) {
  const roleOf = new Map(setup.metrics.map((row) => [row.metric.id, row.role]));

  if (!canEdit) {
    return (
      <Card title="Métricas">
        {setup.metrics.length === 0 ? (
          <p className="text-sm">Nenhuma métrica definida.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {setup.metrics.map(({ metric, role }) => (
              <li key={metric.id}>
                {ROLE_LABELS[role]}: {metric.name} ({metric.key})
              </li>
            ))}
          </ul>
        )}
      </Card>
    );
  }

  return (
    <Card title="Métricas">
      {catalog.length === 0 ? (
        <p className="text-sm">
          O projeto ainda não tem métricas. Crie uma em{' '}
          <a className="underline" href={`/projects/${slug}/metrics`}>
            Métricas
          </a>
          .
        </p>
      ) : (
        <ActionForm action={setExperimentMetricsAction.bind(null, slug, experimentId)}>
          {setup.locked ? <LockNotice /> : null}
          <p className="text-sm">
            Exatamente uma principal, até 10 secundárias e quantas proteções quiser.
          </p>
          <ul className="flex flex-col gap-2">
            {catalog.map((metric) => (
              <li key={metric.id} className="flex items-center justify-between gap-3 text-sm">
                <span>
                  {metric.name} <span className="opacity-60">({metric.key})</span>{' '}
                  <span className="opacity-60">{METRIC_TYPE_LABELS[metric.type]}</span>
                </span>
                <Select
                  name={`role:${metric.key}`}
                  aria-label={`Papel de ${metric.name}`}
                  defaultValue={roleOf.get(metric.id) ?? ''}
                  disabled={setup.locked}
                >
                  <option value="">Não usar</option>
                  {METRIC_ROLES.map((role) => (
                    <option key={role} value={role}>
                      {ROLE_LABELS[role]}
                    </option>
                  ))}
                </Select>
              </li>
            ))}
          </ul>
          <div>
            <SubmitButton>Salvar métricas</SubmitButton>
          </div>
        </ActionForm>
      )}
    </Card>
  );
}
