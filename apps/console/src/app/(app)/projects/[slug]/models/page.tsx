import { ENVIRONMENT_KEYS, MODEL_KINDS, type EnvironmentKey, type ModelKind } from '@lever/schemas';
import Link from 'next/link';

import { Badge, Card, PageTitle } from '@/components/ui';
import { MODEL_KIND_LABELS, MODEL_STATUS_TONES, formatOfflineMetrics } from '@/lib/model-labels';
import { loadOrDeny, pageContext } from '@/server/action';
import { listModelVersions } from '@/server/models';

interface Search {
  kind?: string;
  environment?: string;
}

function isKind(value: string | undefined): value is ModelKind {
  return MODEL_KINDS.some((kind) => kind === value);
}

function isEnvironment(value: string | undefined): value is EnvironmentKey {
  return ENVIRONMENT_KEYS.some((key) => key === value);
}

/** Model registry: versions, offline metrics, status per environment and experiments (AC-3.5). */
export default async function ModelsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Search>;
}) {
  const { slug } = await params;
  const search = await searchParams;
  const kind = isKind(search.kind) ? search.kind : undefined;
  const environment = isEnvironment(search.environment) ? search.environment : undefined;
  const ctx = await pageContext();
  const versions = await loadOrDeny(() =>
    listModelVersions(ctx, { slug }, kind === undefined ? {} : { kind }),
  );
  const shownEnvironments = environment === undefined ? ENVIRONMENT_KEYS : [environment];
  const base = `/projects/${slug}/models`;
  const hrefWith = (next: { kind?: string | undefined; environment?: string | undefined }) => {
    const query = new URLSearchParams();
    const k = 'kind' in next ? next.kind : kind;
    const e = 'environment' in next ? next.environment : environment;
    if (k !== undefined) query.set('kind', k);
    if (e !== undefined) query.set('environment', e);
    const text = query.toString();
    return text === '' ? base : `${base}?${text}`;
  };

  return (
    <main className="flex flex-col gap-4">
      <PageTitle>Modelos</PageTitle>
      <nav aria-label="Filtros" className="flex flex-wrap gap-3 text-sm">
        <span>Tipo:</span>
        <Link className="underline" href={hrefWith({ kind: undefined })}>
          todos
        </Link>
        {MODEL_KINDS.map((option) => (
          <Link key={option} className="underline" href={hrefWith({ kind: option })}>
            {MODEL_KIND_LABELS[option]}
          </Link>
        ))}
        <span className="ml-4">Ambiente:</span>
        <Link className="underline" href={hrefWith({ environment: undefined })}>
          todos
        </Link>
        {ENVIRONMENT_KEYS.map((option) => (
          <Link key={option} className="underline" href={hrefWith({ environment: option })}>
            {option}
          </Link>
        ))}
      </nav>
      <Card>
        {versions.length === 0 ? (
          <p className="text-sm text-neutral-500">Nenhuma versão de modelo registrada.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="py-1">Versão</th>
                <th>Tipo</th>
                <th>Métricas offline</th>
                {shownEnvironments.map((key) => (
                  <th key={key}>{key}</th>
                ))}
                <th>Experimentos</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((version) => (
                <tr
                  key={version.id}
                  data-testid={`model-${version.kind}-${version.version}`}
                  className="border-t border-neutral-200 dark:border-neutral-800"
                >
                  <td className="py-1">
                    <Link className="font-medium underline" href={`${base}/${version.id}`}>
                      {version.version}
                    </Link>
                  </td>
                  <td>{MODEL_KIND_LABELS[version.kind]}</td>
                  <td>{formatOfflineMetrics(version.offlineMetrics)}</td>
                  {shownEnvironments.map((key) => (
                    <td key={key}>
                      <Badge tone={MODEL_STATUS_TONES[version.statuses[key]]}>
                        {version.statuses[key]}
                      </Badge>
                    </td>
                  ))}
                  <td>
                    {version.associations.length === 0
                      ? '—'
                      : version.associations
                          .map((a) => `${a.experimentKey} (${a.variantKey})`)
                          .join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </main>
  );
}
