import { ENVIRONMENT_KEYS } from '@lever/schemas';
import Link from 'next/link';

import { archiveModelAction } from '@/app/actions/models';
import { ActionForm, SubmitButton } from '@/components/action-form';
import { History } from '@/components/history';
import { PromoteForm } from '@/components/promote-form';
import { Badge, Card, PageTitle } from '@/components/ui';
import { MODEL_KIND_LABELS, MODEL_STATUS_TONES, formatOfflineMetrics } from '@/lib/model-labels';
import { loadOrDeny, pageContext } from '@/server/action';
import { listAuditEntries } from '@/server/audit';
import { hasRole, requireRole } from '@/server/authz';
import { getModelVersion, listModelVersions } from '@/server/models';

export default async function ModelVersionPage({
  params,
}: {
  params: Promise<{ slug: string; id: string }>;
}) {
  const { slug, id } = await params;
  const ctx = await pageContext();
  const [access, version, history] = await loadOrDeny(() =>
    Promise.all([
      requireRole(ctx, { slug }, 'viewer'),
      getModelVersion(ctx, { slug }, id),
      listAuditEntries(ctx, { slug }, { resourceType: 'model_version', resourceId: id }),
    ]),
  );
  const canEdit = hasRole(access.role, 'editor');
  const sameKind = canEdit ? await listModelVersions(ctx, { slug }, { kind: version.kind }) : [];
  const productionIn = (environment: (typeof ENVIRONMENT_KEYS)[number]) =>
    sameKind.find((other) => other.statuses[environment] === 'production')?.version ?? null;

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
            {canEdit && version.statuses[environment] === 'in_experiment' ? (
              <div className="mt-3">
                <PromoteForm
                  slug={slug}
                  versionId={id}
                  version={version.version}
                  environment={environment}
                  current={productionIn(environment)}
                />
              </div>
            ) : null}
            {canEdit && version.statuses[environment] === 'candidate' ? (
              <div className="mt-3">
                <ActionForm
                  action={archiveModelAction.bind(null, slug, id, environment)}
                  confirm={`Arquivar ${version.version} em ${environment}? Não há volta.`}
                >
                  <div>
                    <SubmitButton variant="danger">Arquivar em {environment}</SubmitButton>
                  </div>
                </ActionForm>
              </div>
            ) : null}
            {version.statuses[environment] === 'production' ? (
              <p className="mt-3 text-sm text-neutral-500">
                Para tirar esta versão de production, promova outra do mesmo tipo.
              </p>
            ) : null}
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
