import { ENVIRONMENT_KEYS } from '@lever/schemas';
import Link from 'next/link';

import { History } from '@/components/history';
import { Badge, Card, PageTitle } from '@/components/ui';
import { MODEL_KIND_LABELS, MODEL_STATUS_TONES, formatOfflineMetrics } from '@/lib/model-labels';
import { loadOrDeny, pageContext } from '@/server/action';
import { listAuditEntries } from '@/server/audit';
import { getModelVersion } from '@/server/models';

export default async function ModelVersionPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const ctx = await pageContext();
  const [version, history] = await loadOrDeny(() =>
    Promise.all([
      getModelVersion(ctx, { slug }, id),
      listAuditEntries(ctx, { slug }, { resourceType: 'model_version', resourceId: id }),
    ]),
  );

  return (
    <main className="flex flex-col gap-4">
      <PageTitle>
        {MODEL_KIND_LABELS[version.kind]} {version.version}
      </PageTitle>
      <Card title="Artefato">
        <dl className="grid gap-1 text-sm sm:grid-cols-2">
          <div>URI: {version.artifactUri}</div>
          <div className="break-all">SHA-256: {version.artifactSha256}</div>
          <div>Schema de features: {version.featureSchemaVersion}</div>
          <div>Dados até: {version.dataThrough.toISOString()}</div>
          <div>Treinado em: {version.trainedAt.toISOString()}</div>
          <div>Métricas offline: {formatOfflineMetrics(version.offlineMetrics)}</div>
        </dl>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
        {ENVIRONMENT_KEYS.map((environment) => (
          <Card key={environment} title={environment}>
            <p className="text-sm">
              Status:{' '}
              <Badge tone={MODEL_STATUS_TONES[version.statuses[environment]]}>
                {version.statuses[environment]}
              </Badge>
            </p>
          </Card>
        ))}
      </div>

      <Card title="Experimentos">
        {version.associations.length === 0 ? (
          <p className="text-sm">Não está associada a nenhum experimento.</p>
        ) : (
          <ul className="flex flex-col gap-1 text-sm">
            {version.associations.map((association) => (
              <li key={`${association.experimentId}:${association.variantKey}`}>
                <Link
                  className="underline"
                  href={`/projects/${slug}/experiments/${association.experimentId}`}
                >
                  {association.experimentKey}
                </Link>{' '}
                — variante {association.variantKey}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Histórico">
        <History entries={history.entries} />
      </Card>
    </main>
  );
}
