import Link from 'next/link';

import { createMetricAction } from '@/app/actions/metrics';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { MetricFields } from '@/components/metric-fields';
import { METRIC_DIRECTION_LABELS, METRIC_TYPE_LABELS } from '@/lib/metric-labels';
import { Card, PageTitle } from '@/components/ui';
import { loadOrDeny, pageContext } from '@/server/action';
import { hasRole, requireRole } from '@/server/authz';
import { listMetrics } from '@/server/metrics';

export default async function MetricsPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await pageContext();
  const [access, metrics] = await loadOrDeny(() =>
    Promise.all([requireRole(ctx, { slug }, 'viewer'), listMetrics(ctx, { slug })]),
  );

  return (
    <main className="flex flex-col gap-4">
      <PageTitle>Métricas</PageTitle>
      <Card>
        {metrics.length === 0 ? (
          <p className="text-sm text-neutral-500">Nenhuma métrica ainda.</p>
        ) : (
          <ul className="flex flex-col gap-2 text-sm">
            {metrics.map((metric) => (
              <li key={metric.id}>
                <Link
                  className="font-medium underline"
                  href={`/projects/${slug}/metrics/${metric.id}`}
                >
                  {metric.key}
                </Link>{' '}
                — {metric.name} · {METRIC_TYPE_LABELS[metric.type]} ·{' '}
                {METRIC_DIRECTION_LABELS[metric.direction]}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {hasRole(access.role, 'editor') ? (
        <Card title="Nova métrica">
          <ActionForm action={createMetricAction.bind(null, slug)}>
            <MetricFields />
            <div>
              <SubmitButton>Criar métrica</SubmitButton>
            </div>
          </ActionForm>
        </Card>
      ) : null}
    </main>
  );
}
