import { deleteMetricAction, updateMetricAction } from '@/app/actions/metrics';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { History } from '@/components/history';
import { MetricFields } from '@/components/metric-fields';
import { METRIC_DIRECTION_LABELS, METRIC_TYPE_LABELS } from '@/lib/metric-labels';
import { Card, PageTitle } from '@/components/ui';
import { loadOrDeny, pageContext } from '@/server/action';
import { listAuditEntries } from '@/server/audit';
import { hasRole, requireRole } from '@/server/authz';
import { getMetric } from '@/server/metrics';

export default async function MetricPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const ctx = await pageContext();
  const [access, metric, history] = await loadOrDeny(() =>
    Promise.all([
      requireRole(ctx, { slug }, 'viewer'),
      getMetric(ctx, { slug }, id),
      listAuditEntries(ctx, { slug }, { resourceId: id }),
    ]),
  );
  const canEdit = hasRole(access.role, 'editor');

  return (
    <main className="flex flex-col gap-4">
      <PageTitle>{metric.key}</PageTitle>
      <Card title="Definição">
        {canEdit ? (
          <ActionForm action={updateMetricAction.bind(null, slug, id)}>
            <MetricFields initial={metric} />
            <div>
              <SubmitButton>Salvar métrica</SubmitButton>
            </div>
          </ActionForm>
        ) : (
          <dl className="grid gap-1 text-sm sm:grid-cols-2">
            <dt className="font-medium">Nome</dt>
            <dd>{metric.name}</dd>
            <dt className="font-medium">Tipo</dt>
            <dd>{METRIC_TYPE_LABELS[metric.type]}</dd>
            <dt className="font-medium">Direção desejada</dt>
            <dd>{METRIC_DIRECTION_LABELS[metric.direction]}</dd>
            <dt className="font-medium">Evento</dt>
            <dd>{metric.eventName}</dd>
            {metric.valueProperty === null ? null : (
              <>
                <dt className="font-medium">Propriedade do valor</dt>
                <dd>{metric.valueProperty}</dd>
              </>
            )}
            {metric.denominatorEventName === null ? null : (
              <>
                <dt className="font-medium">Evento do denominador</dt>
                <dd>{metric.denominatorEventName}</dd>
              </>
            )}
          </dl>
        )}
      </Card>
      <Card title="Histórico">
        <History entries={history.entries} />
      </Card>
      {canEdit ? (
        <ActionForm
          action={deleteMetricAction.bind(null, slug, id)}
          confirm={`Apagar a métrica ${metric.key}? Esta ação não pode ser desfeita.`}
        >
          <div>
            <SubmitButton variant="danger">Apagar métrica</SubmitButton>
          </div>
        </ActionForm>
      ) : null}
    </main>
  );
}
