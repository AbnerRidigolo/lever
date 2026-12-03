import Link from 'next/link';

import { ENVIRONMENT_KEYS, resultsQuerySchema, type EnvironmentKey } from '@lever/schemas';

import { MetricBlock } from '@/components/results/metric-block';
import { Badge, Card, PageTitle } from '@/components/ui';
import { formatDateTime, formatPercent, formatUsers } from '@/lib/format-results';
import { loadOrDeny, pageContext } from '@/server/action';
import { getExperimentResults, type EmptyResults } from '@/server/results';

const ROLE_TITLES = {
  primary: 'Métrica primária',
  secondary: 'Métricas secundárias',
  guardrail: 'Métricas de proteção',
} as const;

type SearchParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function EnvironmentSelector({
  base,
  active,
  adjust,
}: {
  base: string;
  active: EnvironmentKey;
  adjust: 'cuped' | 'none';
}) {
  return (
    <nav aria-label="Ambiente" className="flex flex-wrap items-center gap-2 text-sm">
      {ENVIRONMENT_KEYS.map((key) => (
        <Link
          key={key}
          href={`${base}?env=${key}&adjust=${adjust}`}
          aria-current={key === active ? 'page' : undefined}
          className={key === active ? 'font-semibold underline' : 'underline'}
        >
          {key}
        </Link>
      ))}
      {active === 'development' ? <Badge tone="amber">ambiente de teste</Badge> : null}
    </nav>
  );
}

function FailureNotice({ date }: { date: Date }) {
  return (
    <p role="status" className="rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950">
      A última análise falhou em {formatDateTime(date)} (UTC). Mostrando o último resultado com
      sucesso.
    </p>
  );
}

function EmptyState({ empty, selector }: { empty: EmptyResults; selector: React.ReactNode }) {
  const { plan } = empty;
  return (
    <>
      {selector}
      {empty.lastFailure === undefined ? null : <FailureNotice date={empty.lastFailure} />}
      <Card>
        <p className="text-sm">Ainda sem resultados neste ambiente.</p>
      </Card>
      <Card title="Plano">
        <dl className="flex flex-col gap-1 text-sm">
          <div>
            Tamanho planejado por variante:{' '}
            {plan.plannedSampleSize === null ? 'não definido' : formatUsers(plan.plannedSampleSize)}
          </div>
          <div>Alfa: {plan.alpha}</div>
          <div>Poder: {plan.power}</div>
        </dl>
      </Card>
    </>
  );
}

export default async function ResultsPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string; id: string }>;
  searchParams: Promise<SearchParams>;
}) {
  const { slug, id } = await params;
  const raw = await searchParams;
  const query = { env: first(raw.env), adjust: first(raw.adjust) };
  const { adjust } = resultsQuerySchema.parse(query);
  const ctx = await pageContext();
  const view = await loadOrDeny(() => getExperimentResults(ctx, { slug }, id, query));
  const base = `/projects/${slug}/experiments/${id}/results`;
  const selector = (
    <EnvironmentSelector base={base} active={view.environment.key} adjust={adjust} />
  );
  const controlKey = view.controlKey;

  return (
    <main className="flex flex-col gap-4">
      <PageTitle>Resultados: {view.experimentKey}</PageTitle>
      {'empty' in view ? (
        <EmptyState empty={view} selector={selector} />
      ) : (
        <>
          {view.srmAlert ? (
            <p role="alert" className="rounded-md bg-red-100 p-3 text-sm dark:bg-red-950">
              Alerta de SRM: a divisão de usuários entre as variantes difere do esperado. Os
              resultados não são confiáveis e nada é marcado como significativo.
            </p>
          ) : null}
          {selector}
          {view.lastFailure === undefined ? null : <FailureNotice date={view.lastFailure} />}
          {view.hasPlan ? null : (
            <p role="note" className="rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950">
              Defina o plano do experimento para saber quando há significância.{' '}
              <Link className="underline" href={`/projects/${slug}/experiments/${id}`}>
                Abrir o experimento
              </Link>
            </p>
          )}
          <Card>
            <dl className="flex flex-col gap-1 text-sm">
              <div>Dados até: {formatDateTime(view.dataThrough)} (UTC)</div>
              {view.hasPlan ? (
                <div>Progresso do tamanho planejado: {formatPercent(view.progress, 0)}</div>
              ) : null}
              <div>Usuários excluídos: {formatUsers(view.excludedUsers)}</div>
            </dl>
          </Card>
          {view.plannedReached || !view.hasPlan ? null : (
            <p role="note" className="rounded-md bg-amber-50 p-2 text-sm dark:bg-amber-950">
              Olhar antes do fim: o tamanho planejado ainda não foi atingido, então nenhum resultado
              é marcado como significativo.
            </p>
          )}
          {view.sections.map((section) => (
            <Card key={section.role} title={ROLE_TITLES[section.role]}>
              {section.exploratory ? (
                <p className="mb-3 text-sm text-neutral-500">
                  Resultados exploratórios: use com cautela.
                </p>
              ) : null}
              <div className="flex flex-col gap-3">
                {section.metrics.map((row) => (
                  <MetricBlock
                    key={row.metric.id}
                    row={row}
                    adjust={adjust}
                    controlKey={controlKey}
                    guardrail={section.role === 'guardrail'}
                  />
                ))}
              </div>
            </Card>
          ))}
          {view.removedMetrics.length === 0 ? null : (
            <Card title="Métricas removidas">
              <p className="mb-3 text-sm text-neutral-500">
                Estas métricas já não fazem parte do experimento e não têm papel.
              </p>
              <div className="flex flex-col gap-3">
                {view.removedMetrics.map((row) => (
                  <MetricBlock
                    key={row.metric.id}
                    row={row}
                    adjust={adjust}
                    controlKey={controlKey}
                    removed
                  />
                ))}
              </div>
            </Card>
          )}
          <nav aria-label="Ajuste" className="flex gap-3 text-sm">
            <Link
              className={adjust === 'cuped' ? 'font-semibold underline' : 'underline'}
              href={`${base}?env=${view.environment.key}&adjust=cuped`}
            >
              com CUPED
            </Link>
            <Link
              className={adjust === 'none' ? 'font-semibold underline' : 'underline'}
              href={`${base}?env=${view.environment.key}&adjust=none`}
            >
              sem ajuste
            </Link>
          </nav>
        </>
      )}
    </main>
  );
}
